/**
 * The bridge controller: everything that must be true before the harness can
 * serve a turn, in the order it must be true.
 *
 * Order matters and is not arbitrary. Staging must precede `dsh plugin add`
 * (the profile installs the staged directory), the profile must precede
 * `--dump-config` (the dump is the composed tree of that profile), and the dump
 * must precede the overlay (every emitted row id is verified against it). The
 * snapshot is written last-but-one so a failed prepare never leaves the harness
 * pointing at half-updated config, and the stale-pid reap happens immediately
 * before spawn so exactly one instance can hold the port.
 *
 * No `vscode` import: the editor glue lives in `harness.ts`.
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { resolveServedModels, writeCaptureConsent } from '../../core/index.js'
import type { ExternalRequestOutcome, ExternalRequestRecord, ModelConfig, ServerEntry } from '../../core/index.js'
import { ensureDshRuntime, type DshRuntime } from './runtime.js'
import { ensureAdapterInstalled, ensureProfile, requireDsh } from './dsh-cli.js'
import { buildSnapshot, harnessRecordingFileFor, type AuxChoice, type ServedVerdict } from './snapshot.js'
import { writeSnapshot } from './snapshot-writer.js'
import { loadOverlay, loadPluginSnapshotModule, loadStaging, type OverlayModule } from './shared-modules.js'
import { classifyPidRecord, probeHarness, Supervisor, type PidRecord } from './supervisor.js'
import { acquireStartLock } from './start-lock.js'
import { ingestOutbox, type IngestOutcome } from './ingest.js'
import { registerDefaultWorkspace } from './workspace.js'
import type { BridgePaths } from './paths.js'
import { ensureBridgeDirs } from './paths.js'
import { appendServedUrl, servedUrlsFile } from './served-urls.js'

export interface BridgeLog {
  info(message: string): void
  warn(message: string): void
  error(message: string): void
}

export interface RegistryView {
  servers: ServerEntry[]
  models: ModelConfig[]
  /** Mirrored from `vllm-copilot.fixEmptyToolParameters`. */
  fixEmptyToolParameters?: boolean
  /**
   * The harness's own personality file (absolute, readable), resolved from
   * `vllm-copilot.harness.personalityFile` by the editor glue. Without it the
   * snapshot carries no `personalityFile` and the harness runs the upstream
   * prompt untouched - which is Default, not a failure. Copilot's per-model
   * personalities are NOT the source and never re-enter through here.
   */
  personalityFile?: string
}

export interface BridgeChoices {
  defaultModelId?: string
  title?: AuxChoice
  compaction?: AuxChoice
  drainTimeoutMs: number
  subagentAllowAllByDefault?: boolean
}

export interface BridgeDeps {
  /** Extension install root: holds `out/core`, `dsh/shared/` and `dsh/plugin/`. */
  extensionRoot: string
  extensionVersion: string
  paths: BridgePaths
  log: BridgeLog
  /**
   * Exact dsh version to install and launch, or a reader of it. The editor
   * passes a reader so the `dshVersion` setting takes effect on the next
   * restart instead of being frozen at activation.
   */
  dshVersion: string | (() => string)
  registry: () => Promise<RegistryView>
  choices: () => BridgeChoices
  /**
   * Reader of `vllm-copilot.harness.captureSystemMessages`. Both `start()`
   * (before any adoption or spawn) and `prepare()` push it into the on-disk
   * consent marker (`capture.flag`), so neither a fresh boot nor an ADOPTED
   * survivor can outlive an OFF issued after its own start, and a boot after
   * a toggle reads exactly the setting's truth. When the marker write fails,
   * the start/prepare FAILS: proceeding on a stale ON while the setting says
   * OFF is the one lie this boundary never tells. Without the hook (non-editor
   * rails) the marker is left untouched. The adapter re-reads the marker at
   * every capture; this is the only host consent write outside the commands.
   */
  captureEnabled?: () => boolean | Promise<boolean>
  /** The ledger's own handoff: `recordExternalRequests` from `state/externalUsage.ts`. */
  recordUsage: (records: readonly ExternalRequestRecord[]) => Promise<ExternalRequestOutcome>
  /**
   * The editor's primary folder, when there is one. Registered as the
   * harness's default workspace immediately before our own spawn, so dsh
   * sessions open where the user is working instead of dsh's own corner.
   */
  editorWorkspaceFolder?: () => string | undefined
  /**
   * The plugin manager rewrote a profile file while the harness runs.
   * The toggle persisted, but this dsh build cannot hot-apply it; the
   * extension turns this into a "restart to apply" notice.
   */
  onProfileEdit?: (file: string) => void
  /**
   * Editor control channel (loopback URL + bearer token), resolved when the
   * overlay is built and burned into the generated `dsh-mcp-client` row, so
   * the upstream plugin dials exactly this window's listener. Undefined means
   * the overlay emits no editor-tool row and the harness boots without them.
   */
  controlEndpoint?: () => { url: string; token: string } | undefined
  /**
   * Live narration of the slow prepare phases (first-start npm installs, the
   * profile plugin add, the harness boot). A cold start runs for minutes, and
   * a spinner that says nothing reads like a hang: the editor renders this
   * into a progress notification so the user watches real steps, not a guess.
   * Increments weight by measured duration, so the bar tracks elapsed time on
   * a cold start and races ahead on a warm one, which is the honest picture.
   */
  progress?(message: string, increment?: number): void
  /**
   * Ask the editor to reveal the log the installers are writing into, fired on
   * the FIRST line any installer prints. That moment is exactly when there is
   * something to look at — and on a warm prepare, where every install step
   * no-ops and no child is ever spawned, it never fires, so a two-second start
   * never disturbs the user's view.
   */
  onInstallerOutput?(): void
  onUnexpectedExit?(info: { code: number | null; signal: string | null }): void
}

export interface PreparedBridge {
  dshVersion: string
  coreVersion: string
  snapshotVersion: number
  rowsDisabled: number
  warnings: string[]
}

/**
 * Whether the staged trees on disk are the ones this bridge build will boot.
 * The single truth behind both the stage() skip and "may this window adopt the
 * running harness": a harness built by a different build serves a different
 * plugin, and reusing it quietly is how the stale-terminal-tool incident
 * happened even after the files on disk were current.
 */
export function compositionIsCurrent(
  stamp: { extensionVersion?: string; pluginFingerprint?: string } | undefined,
  current: { extensionVersion: string; pluginFingerprint: string; vendorCoreExists: boolean },
): boolean {
  return (
    stamp?.extensionVersion === current.extensionVersion &&
    stamp?.pluginFingerprint === current.pluginFingerprint &&
    current.vendorCoreExists
  )
}

export class Bridge {
  readonly supervisor: Supervisor
  private prepared: PreparedBridge | undefined

  constructor(private readonly deps: BridgeDeps) {
    this.supervisor = new Supervisor({
      binPath: '',
      dshHome: deps.paths.root,
      profile: 'vllmc',
      pidFile: deps.paths.pid,
      activeDir: deps.paths.active,
      dshVersion: deps.dshVersion,
      log: deps.log,
      onUnexpectedExit: (info) => deps.onUnexpectedExit?.(info),
      profileDir: deps.paths.profile,
      onProfileEdit: (file) => this.deps.onProfileEdit?.(file),
      env: (): Record<string, string> => {
        const ep = deps.controlEndpoint?.()
        return ep ? { VLLMC_EDITOR_URL: ep.url, VLLMC_EDITOR_TOKEN: ep.token } : {}
      },
    })
  }

  get preparedInfo(): PreparedBridge | undefined {
    return this.prepared
  }

  /**
   * The installers' own voice, piped into the log the editor shows in its
   * output panel. A cold prepare runs npm for the runtime tree and pnpm for the
   * profile — minutes of another program doing real work — and a progress card
   * repeating one sentence is what makes that look like a frozen window.
   *
   * At `info`, not the `debug` tier the harness's own boot chatter is mirrored
   * at: an install is a rare, user-requested, minutes-long event whose log IS
   * the progress indicator, not the standing noise of a live server. Redaction
   * happens in `installerLines`; volume is the installer's own (one line per
   * fetched package), so there is nothing here to invent and nothing to cap.
   */
  private installerVoice(phase: string): (line: string) => void {
    let revealed = false
    return (line) => {
      if (!revealed) {
        revealed = true
        this.deps.onInstallerOutput?.()
      }
      this.deps.log.info(`[${phase}] ${line}`)
    }
  }

  /** Installed dsh launcher, installing the package on first use. Awaited: a cold install must not block the event loop. */
  private async runtime(): Promise<DshRuntime> {
    const version = typeof this.deps.dshVersion === 'function' ? this.deps.dshVersion() : this.deps.dshVersion
    return ensureDshRuntime({
      runtimeDir: this.deps.paths.runtime,
      version,
      log: this.deps.log,
      onLine: this.installerVoice('npm'),
    })
  }

  /**
   * Copy this extension's compiled core out of its install directory and stage
   * the adapter beside it, so the profile's `file:../vllm-copilot-core`
   * resolves. Skipped when the stamp already matches this extension's version,
   * which is what keeps an editor restart from re-copying 2 MB of JavaScript.
   */
  private async stage(): Promise<{ coreVersion: string }> {
    const { paths, deps } = { paths: this.deps.paths, deps: this.deps }
    const staging = await loadStaging(this.deps.extensionRoot)
    const manifest = JSON.parse(readFileSync(path.join(this.deps.extensionRoot, 'package.json'), 'utf8')) as { version?: string }
    const stamp = staging.readCoreStamp(paths.coreVersion)
    const fingerprint = this.pluginFingerprint()
    if (
      compositionIsCurrent(stamp, {
        extensionVersion: this.deps.extensionVersion,
        pluginFingerprint: fingerprint,
        vendorCoreExists: existsSync(path.join(paths.vendor.core, 'core', 'index.js')),
      })
    ) {
      return { coreVersion: String(stamp?.coreVersion ?? this.deps.extensionVersion) }
    }
    this.deps.log.info(`staging the vLLM-Copilot core ${this.deps.extensionVersion} for the harness`)
    staging.stageCore({
      coreDir: path.join(this.deps.extensionRoot, 'out', 'core'),
      sourceManifest: manifest,
      targetDir: paths.vendor.core,
      docsDir: this.deps.extensionRoot,
      description: `vLLM-Copilot editor-free core (compiled out/core of vLLM-Copilot ${this.deps.extensionVersion}).`,
    })
    staging.stageAdapter({ pluginDir: path.join(this.deps.extensionRoot, 'dsh', 'plugin'), targetDir: paths.vendor.adapter })
    staging.writeCoreStamp(paths.coreVersion, {
      coreVersion: manifest.version ?? 'unknown',
      extensionVersion: this.deps.extensionVersion,
      pluginFingerprint: fingerprint,
      stagedAt: new Date().toISOString(),
    })
    // The profile pinned the previous adapter build; force a reinstall.
    rmSync(deps.paths.adapterStamp, { force: true })
    return { coreVersion: String(manifest.version ?? 'unknown') }
  }

  /**
   * Content fingerprint of the bundled plugin, recursively. A plugin-only
   * bridge update must restage even when the staged core stamp still matches,
   * or existing installs keep running the old plugin out of vendor/ forever.
   * Content, not mtime: an mtime that survives a reinstall (or a checkout
   * that restores one) would silently skip the restage, and mtime arithmetic
   * is not a change detector, it is a rumor.
   */
  private pluginFingerprint(): string {
    const dir = path.join(this.deps.extensionRoot, 'dsh', 'plugin')
    const hash = createHash('sha256')
    const walk = (current: string, rel: string): void => {
      for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const full = path.join(current, entry.name)
        if (entry.isDirectory()) {
          walk(full, `${rel}${entry.name}/`)
          continue
        }
        if (!entry.isFile()) continue
        hash.update(`${rel}${entry.name}\u0000`).update(createHash('sha256').update(readFileSync(full)).digest('hex')).update('\n')
      }
    }
    walk(dir, '')
    return hash.digest('hex')
  }

  /**
   * Ask the core which configured models their servers actually serve. The
   * resolver never throws for probe failures — that is what `unknown` exists
   * for — so anything landing in the catch is a misbehaving core, and the
   * answer is the certified no-verdict posture: offer everything. Same posture
   * a probe failure always had.
   */
  private async resolveServed(registry: RegistryView): Promise<Record<string, ServedVerdict>> {
    try {
      const served: Record<string, ServedVerdict> = {}
      for (const [id, verdict] of await resolveServedModels(registry.models, registry.servers)) {
        served[id] = verdict
      }
      return served
    } catch (err) {
      this.deps.log.warn(
        `the core could not resolve the served models (${(err as Error).message}); offering every model unfiltered`,
      )
      return {}
    }
  }

  /**
   * Where harness prompt recordings go: `.vllm\dsh-system-messages.json` in
   * THIS window's first workspace folder - the same first-folder rule the
   * Copilot capture uses, delivered to the plugin as an explicit snapshot
   * field instead of a cwd/home guess. No folder means no destination: the
   * plugin records nothing and says so, and there is deliberately no fallback
   * into the harness home. Ownership follows the last window to prepare -
   * an adopted harness keeps recording into the preparing window's workspace
   * until a re-prepare or fresh start rebinds the snapshot (one shared dsh,
   * one recording target at a time; said out loud, not silently rerouted).
   */
  private recordingTarget(): string | undefined {
    const folder = this.deps.editorWorkspaceFolder?.()
    if (folder) return harnessRecordingFileFor(folder)
    if (this.deps.captureEnabled?.()) {
      this.deps.log.warn('prompt recording is ON but this window has no workspace folder: the snapshot names no destination, so the harness records nothing (it never falls back to the harness home) - open a folder to give recordings a home')
    }
    return undefined
  }

  /**
   * Push the capture setting into the live consent marker. Shared by start()
   * and prepare() BEFORE any adoption or spawn: an adopted survivor must not
   * keep recording by the marker its own boot wrote while the user has since
   * switched recording off, and a fresh spawn must not boot under a stranger's
   * marker either. Consent is not best-effort: a failed write fails the start.
   */
  private async syncConsent(): Promise<void> {
    if (this.deps.captureEnabled === undefined) return
    try {
      writeCaptureConsent(this.deps.paths.captureFlag, await this.deps.captureEnabled())
    } catch (err) {
      // Consent is not best-effort. A marker the disk refuses leaves the
      // harness free to follow a stale ON while the setting says OFF - the
      // one lie this boundary exists to never tell. Refuse to launch.
      const message = err instanceof Error ? err.message : String(err);
      this.deps.log.error(`could not set the capture-consent marker: ${message}`);
      throw new Error(`Cannot start the harness: the recording consent marker could not be written (${message}). Fix disk space/permissions for ${this.deps.paths.captureFlag} and start again.`);
    }
  }

  /**
   * Bring everything up to date: runtime, vendor staging, profile, adapter
   * install, snapshot, overlay. Safe to call repeatedly; each step no-ops when
   * already current.
   */
  async prepare(): Promise<PreparedBridge> {
    ensureBridgeDirs(this.deps.paths)
    await this.syncConsent()
    this.deps.progress?.('installing the harness runtime, once per harness version - npm output streams to the DeepSeek Harness panel')
    const runtime = await this.runtime()
    this.deps.progress?.('staging the vLLM-Copilot core for the harness', 45)
    const { coreVersion } = await this.stage()

    this.deps.progress?.('creating the dsh profile (first start only)', 2)
    await ensureProfile({
      binPath: runtime.binPath,
      dshHome: this.deps.paths.root,
      profile: 'vllmc',
      manifestFile: path.join(this.deps.paths.profile, 'package.json'),
      onLine: this.installerVoice('dsh profile'),
    })
    this.deps.progress?.('installing the model adapter into the dsh profile', 18)
    await ensureAdapterInstalled({
      binPath: runtime.binPath,
      dshHome: this.deps.paths.root,
      profile: 'vllmc',
      adapterDir: this.deps.paths.vendor.adapter,
      coreDir: this.deps.paths.vendor.core,
      profileModules: this.deps.paths.profileModules,
      stampFile: this.deps.paths.adapterStamp,
      onLine: this.installerVoice('dsh plugin add'),
    })

    this.deps.progress?.('asking your servers which models they serve', 15)
    const registry = await this.deps.registry()
    const payload = buildSnapshot({
      ...registry,
      ...this.deps.choices(),
      captureFile: this.recordingTarget(),
      served: await this.resolveServed(registry),
      onWarning: (message) => this.deps.log.warn(message),
    })
    const plugin = await loadPluginSnapshotModule(this.deps.paths.vendor.adapter)
    const written = writeSnapshot({ snapshotFile: this.deps.paths.snapshot, payload, plugin })
    if (written.written) this.deps.log.info(`snapshot rewritten (v${written.version}, ${payload.config.models.length} model(s))`)
    this.deps.progress?.('composing the harness configuration', 3)
    const overlay = await this.buildOverlay(runtime)
    this.deps.progress?.('configuration ready', 4)
    this.prepared = {
      dshVersion: runtime.version,
      coreVersion,
      snapshotVersion: written.version,
      rowsDisabled: overlay.disabled,
      warnings: payload.warnings,
    }
    return this.prepared
  }

  /**
   * Compose the overlay from the profile's own composed tree. dsh's semver is
   * decorative, so the dump is the only honest input: rows that vanished or
   * renamed must stop the boot rather than compose a profile that keeps
   * phoning home.
   *
   * The rows are merged into the profile's own patch layer between markers.
   * They are never passed as --patch at boot: an include created with a
   * patches config is not recorded as the root Include entry, and every live
   * profile reload (every plugin toggle) then fails with "profile reload
   * requires the root Include entry" (docs/harness-upstream-issues.md). The patch
   * layer is also where the plugin manager writes, so the merge preserves
   * every row the user's toggles created outside the generated block.
   */
  private async buildOverlay(runtime: DshRuntime): Promise<OverlayModule & { disabled: number }> {
    const overlay = await loadOverlay(this.deps.extensionRoot)
    const dump = (await requireDsh({
      binPath: runtime.binPath,
      dshHome: this.deps.paths.root,
      args: ['--profile', 'vllmc', '--dump-config'],
      timeoutMs: 300_000,
    })).stdout
    const snapshot = this.readSnapshotDefault()
    const mcpEndpoint = this.deps.controlEndpoint?.()
    const result = overlay.buildOverlay(dump, {
      provider: 'vllmc',
      model: snapshot.defaultModelId,
      // The dump carries whatever thinking level the user last picked for
      // whatever model the harness aimed at then. The row is about to name THIS
      // model, so only this model's own modes may travel into it.
      ...(snapshot.efforts.length ? { efforts: snapshot.efforts } : {}),
      ...(mcpEndpoint ? { mcpEndpoint } : {}),
    })
    const patchFile = path.join(this.deps.paths.profile, 'cordis.patch.yml')
    const existing = existsSync(patchFile) ? readFileSync(patchFile, 'utf8') : ''
    const merged = overlay.mergePatchLayer(existing, result.yml)
    if (merged !== existing) {
      // Owner-only on POSIX: the generated layer embeds the control bearer token.
      writeFileSync(`${patchFile}.tmp`, merged, { mode: 0o600 })
      renameSync(`${patchFile}.tmp`, patchFile)
      // Our own regeneration is not a change to restart for; the watcher
      // must recognize the bytes.
      this.supervisor.recordOwnProfileWrite(patchFile, merged)
    }
    // The pre-patch-layer artifact: stale text with a stale token, and the one
    // file someone could still hand to --patch to undo this fix by accident.
    rmSync(this.deps.paths.overlay, { force: true })
    // The label, not the id: our generated config ids embed hostnames, and logs
    // print wire ids and display names only.
    this.deps.log.info(
      `patch layer regenerated: ${result.disabled} rows disabled, default model "${snapshot.wireLabel}", ` +
        (mcpEndpoint ? `editor tools mounted on ${result.presetMounts.length} preset(s)` : 'editor tools not mounted (no control channel)'),
    )
    // The invisible half of aiming a default model. Without the drop the user
    // meets the stale level as their first message of every new session:
    // `does not support reasoning effort "high"`, with a mode to pick by hand.
    if (result.effortDropped !== undefined) {
      this.deps.log.info(
        `default model "${snapshot.wireLabel}" does not offer the thinking mode "${result.effortDropped}" the profile carried, ` +
          `so new sessions start on its own default${snapshot.efforts.length ? ` (it offers: ${snapshot.efforts.join(', ')})` : ''}`,
      )
    }
    // A module namespace object is frozen, so the row count travels beside it
    // rather than being stamped onto it.
    return { ...overlay, disabled: result.disabled }
  }

  /**
   * Read the default model back from the snapshot we just wrote instead of
   * re-deriving it, so the overlay's `agent-default-model` row and the
   * snapshot's `defaultModelId` can never disagree. The model's mode names come
   * along for the same reason: they are the thinking levels dsh may put on that
   * row, and re-deriving them from the editor registry would let the row and
   * the adapter's advertised ladder disagree by however the registry drifted.
   */
  private readSnapshotDefault(): { defaultModelId: string; wireLabel: string; efforts: string[] } {
    const parsed = JSON.parse(readFileSync(this.deps.paths.snapshot, 'utf8')) as {
      defaultModelId?: string
      config?: { models?: Array<{ id?: string; vllmModelId?: string; displayName?: string; modelModes?: Record<string, unknown> }> }
    }
    const defaultModelId = parsed.defaultModelId
    if (typeof defaultModelId !== 'string' || !defaultModelId) {
      throw new Error('snapshot has no defaultModelId; refusing to compose a harness with no default model')
    }
    const model = parsed.config?.models?.find((m) => m.id === defaultModelId)
    const wireLabel = model?.vllmModelId || model?.displayName || 'configured default'
    const modes = model?.modelModes
    const efforts = modes && typeof modes === 'object' && !Array.isArray(modes) ? Object.keys(modes) : []
    return { defaultModelId, wireLabel, efforts }
  }

  /**
   * Boot the harness, or reuse the one another window already boots.
   *
   * Adoption needs more than a live pid: the running harness must have been
   * built by THIS composition, or the window silently serves the previous
   * bridge's plugin (the stale-`vscode_terminal` incident). A live harness
   * that predates the current build is drained and replaced, which is also
   * what makes "update the extension, reload the window" land on a fresh
   * composition instead of a borrowed stale one.
   *
   * The start lock serializes the rest across restored windows: one window
   * prepares and spawns while the others wait and adopt, so two windows can
   * never run concurrent npm installs into one runtime tree or spawn twice
   * and shoot each other's harness through the sweep.
   */
  async start(): Promise<string> {
    // The folders the harness writes into are created here, on the first path
    // that actually needs them: an extension that ships to everyone and sits
    // dormant must not leave a harness tree behind on a machine that never
    // installed one. Idempotent, and prepare() repeats it for its own callers.
    ensureBridgeDirs(this.deps.paths)
    // Consent BEFORE adoption or spawn: acquire() may adopt a survivor that
    // booted under a different marker, and a failed sync must stop it there.
    await this.syncConsent()
    const url = await this.acquire()
    // Remember every URL this harness answers on. Port and token die with
    // every boot, so the NEXT boot's restored browser tab points here, cannot
    // connect, and a fail-load browser view in VS Code 1.140 hides the
    // window's menus. The history is how the next window's stale-tab sweep
    // recognises its own zombies (served-urls.ts).
    appendServedUrl(servedUrlsFile(this.deps.paths.vllmc), url, this.deps.log)
    return url
  }

  private async acquire(): Promise<string> {
    const first = await this.adoptCandidate()
    if (first) return this.adopt(first)
    // Captured before prepare() restages the trees under the running harness.
    const predating = await this.liveRecord()
    const held = await acquireStartLock({
      lockFile: this.deps.paths.startLock,
      pidFile: this.deps.paths.pid,
      log: this.deps.log,
      // The waiting path obeys the same adoption law as the direct path:
      // never borrow a harness whose composition predates this build.
      isAdoptable: async () => !(await this.needsRestage()),
    })
    if (held.kind === 'adopt') return this.adopt(held.record)
    if (held.kind === 'busy') {
      throw new Error(
        'another editor window is still preparing the harness and did not finish within the wait budget; start again after it reports',
      )
    }
    try {
      // While this window queued for the lock, its holder may have produced a
      // harness worth adopting after all.
      const second = await this.adoptCandidate()
      if (second) return this.adopt(second)
      // A borrow this window made earlier may name a harness that stopped
      // answering (wedged): liveRecord refuses it, so nothing below drains it,
      // and the stale adoption would both block setBinPath and pretend the
      // home is busy. Forget it; the pre-spawn sweep reaps the corpse.
      if (this.supervisor.adopted) this.supervisor.dropAdoption()
      let prepared: PreparedBridge
      try {
        prepared = await this.prepare()
      } catch (err) {
        if (!predating || !(await probeHarness(predating.url))) throw err
        // Windows denies deleting files a live process is reading: a restage
        // under a running harness can fail on the runtime tree itself. Drain
        // the predating harness (its replacement was already decided when the
        // composition check refused to adopt it) and retry once.
        this.deps.log.info('prepare could not restage under the running harness; draining it and retrying')
        this.deps.progress?.('the previous harness is being drained so the update can restage (in-flight turns get their grace)')
        this.supervisor.adopt(predating)
        const drainedNow = await this.supervisor.stop({ drainMs: this.deps.choices().drainTimeoutMs })
        if (!drainedNow.drained) this.deps.log.warn(`${drainedNow.remaining} in-flight request(s) were cut restaging under the harness`)
        prepared = await this.prepare()
      }
      if (predating && (await probeHarness(predating.url))) {
        this.deps.log.info('restarting the running harness: its composition predates this bridge build')
        this.deps.progress?.('replacing the harness from before this build (in-flight turns get their grace)')
        this.supervisor.adopt(predating)
        const result = await this.supervisor.stop({ drainMs: this.deps.choices().drainTimeoutMs })
        if (!result.drained) this.deps.log.warn(`${result.remaining} in-flight request(s) were cut replacing the outdated harness`)
      }
      const runtime = await this.runtime()
      // The supervisor is constructed once, so point it at the launcher we have.
      this.supervisor.setBinPath(runtime.binPath)
      if (prepared.warnings.length) prepared.warnings.forEach((w) => this.deps.log.warn(w))
      // Only on the spawn path: a harness another window booted already knows
      // its workspace, and rewriting the registry under a running process would
      // race its in-memory copy.
      const folder = this.deps.editorWorkspaceFolder?.()
      if (folder) registerDefaultWorkspace(this.deps.paths.root, folder, this.deps.log)
      this.deps.progress?.('starting the harness and waiting for its address', 3)
      return await this.supervisor.start()
    } finally {
      held.lock.release()
    }
  }

  /** A harness this window may take over as-is: alive, answering, and current. */
  private async adoptCandidate(): Promise<PidRecord | undefined> {
    const record = await this.liveRecord()
    if (!record) return undefined
    return (await this.needsRestage()) ? undefined : record
  }

  private async liveRecord(): Promise<PidRecord | undefined> {
    const state = classifyPidRecord(this.deps.paths.pid, this.deps.log)
    if (state.kind === 'live' && (await probeHarness(state.record.url))) return state.record
    return undefined
  }

  /** Borrow a recorded harness. Every caller probed its URL first, so it answers. */
  private adopt(record: PidRecord): string {
    this.supervisor.adopt(record)
    return record.url
  }

  /**
   * Cheap check (two file reads and a hash, no dsh invocation) of whether the
   * staged trees match this build, which is exactly what decides whether the
   * running harness may be reused.
   */
  private async needsRestage(): Promise<boolean> {
    const staging = await loadStaging(this.deps.extensionRoot)
    return !compositionIsCurrent(staging.readCoreStamp(this.deps.paths.coreVersion), {
      extensionVersion: this.deps.extensionVersion,
      pluginFingerprint: this.pluginFingerprint(),
      vendorCoreExists: existsSync(path.join(this.deps.paths.vendor.core, 'core', 'index.js')),
    })
  }

  /**
   * Stop, draining in-flight harness requests first. `drained: false` means
   * live requests were cut, and the caller must say so.
   */
  async stop(opts: { force?: boolean } = {}): Promise<{ drained: boolean; remaining: number }> {
    const drainMs = opts.force ? 0 : this.deps.choices().drainTimeoutMs
    const result = await this.supervisor.stop({ drainMs })
    if (!result.drained) this.deps.log.warn(`${result.remaining} harness request(s) still in flight after the drain budget; they were cut`)
    return result
  }

  async restart(opts: { force?: boolean } = {}): Promise<{ url: string; drained: boolean; remaining: number }> {
    const stop = await this.stop(opts)
    const url = await this.start()
    // The caller must be able to say out loud that the restart cut live
    // requests; swallowing the drain verdict here is how turns vanish silently.
    return { url, drained: stop.drained, remaining: stop.remaining }
  }

  /** Fold completed harness requests into the usage ledger. */
  async ingest(): Promise<IngestOutcome> {
    return ingestOutbox({
      outboxDir: this.deps.paths.outbox,
      quarantineDir: this.deps.paths.quarantine,
      record: this.deps.recordUsage,
      log: this.deps.log,
    })
  }

  /** In-flight count for the status bar. */
  activeRequests(): number {
    try {
      return readdirSync(this.deps.paths.active).filter((n) => n.endsWith('.json')).length
    } catch {
      return 0
    }
  }
}
