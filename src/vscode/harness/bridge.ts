/**
 * The bridge controller: everything that must be true before the harness can
 * serve a turn, in the order it must be true.
 *
 * Order matters and is not arbitrary. Staging must precede `dsh plugin add`
 * (the profile installs the staged directory), the profile must precede
 * `--dump-default-config` (the dump is the profile's bundle layers without
 * `cordis.patch.yml`, so our own previous fence never echoes stale preset rows
 * back into the next prepare), and the dump must precede the overlay (every
 * emitted row id is verified against it). The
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
import { ensureDshRuntime, installedRuntimeVersion, isExactVersionSpec, type DshRuntime } from './runtime.js'
import { ensureAdapterInstalled, ensureProfile, requireDsh } from './dsh-cli.js'
import { buildSnapshot, harnessRecordingFileFor, type AuxChoice, type ServedVerdict } from './snapshot.js'
import { writeSnapshot } from './snapshot-writer.js'
import { loadOverlay, loadPluginSnapshotModule, loadStaging, type OverlayModule } from './shared-modules.js'
import { classifyPidRecord, probeHarness, redactUrl, Supervisor, type PidRecord } from './supervisor.js'
import { acquireStartLock } from './start-lock.js'
import { ingestOutbox, type IngestOutcome } from './ingest.js'
import type { BridgePaths } from './paths.js'
import type { HarnessPersonaConfig } from './harnessPersonalities.js'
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
   * The harness's own NATIVE persona template (prefix/suffix for dsh's persona
   * slots), resolved from `vllm-copilot.harness.personality` or a user persona
   * file by the editor glue. The persona plugin writes it during dsh's
   * `system-prompt/assemble` waterfall, which every provider's prompt goes
   * through - so a `github-copilot` session gets the same voice as a vLLM one
   * even though its bytes never reach us. Absent = the upstream prompt
   * untouched, which is Default, not a failure. Copilot's per-model
   * personalities are NOT the source and never re-enter through here.
   */
  persona?: HarnessPersonaConfig
  /**
   * The dormant wire-side layer: an absolute find/replace rules file from
   * `vllm-copilot.harness.personalityFile`, applied to request bodies on the
   * way out. It therefore shapes only traffic crossing our transport, never a
   * Copilot-protocol request. Kept for deep prompt surgery with rule JSON; off
   * unless such a file is set.
   */
  personalityFile?: string
}

/**
 * What the extension's settings still decide about the harness. The list is short
 * on purpose: a choice dsh's own UI offers belongs to dsh (standing ruling 12), so
 * `defaultModelId`, the title model and budget, the subagent authorization
 * default and computer use all left this list and stopped being restated in the
 * profile. What remains has no dsh equivalent to defer to.
 */
export interface BridgeChoices {
  compaction?: AuxChoice
  drainTimeoutMs: number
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
   * The editor's primary folder, when there is one. Handed to the harness over
   * its own HTTP surface (`dsh/plugin/workspace-handoff.js`) once a URL answers,
   * so dsh registers it in its own registry and a new session starts where the
   * user is working instead of in dsh's own corner.
   */
  editorWorkspaceFolder?: () => string | undefined
  /**
   * Editor control channel (loopback URL + bearer token), read when the overlay
   * is built and at every spawn for the child's `VLLMC_EDITOR_URL`/`VLLMC_EDITOR_TOKEN`
   * environment. NOTHING of it is written into the profile any more: the window
   * publishes itself into the editor phonebook and dsh resolves the target per
   * request, so the composed profile is the same whoever prepared it.
   *
   * What the hook's PRESENCE decides is whether this caller is an editor at all:
   * the overlay mounts the editor tool child for any caller that supplies the
   * hook, even when this window's own listener transiently failed to bind (the
   * phonebook has the other windows, and so does the tool child). The headless
   * rails omit the hook and still compose a harness without editor tools.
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
  /**
   * The harness said something about its own composition that leaves a plugin or a
   * profile row doing nothing (a plugin built for another dsh, rows a newer release
   * dropped). Once per boot, and the editor decides whether the user hears it.
   */
  onCompositionWarning?(line: string): void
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

/** `MAJOR.MINOR.PATCH` with an optional `-prerelease`; `+build` metadata is dropped. */
function parseVersion(text: string): { core: [number, number, number]; pre: string } | undefined {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(text.trim())
  if (!m) return undefined
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ?? '' }
}

/**
 * Is the version this window runs OLDER than the one that last staged the
 * vendor trees? A window restored from a previous install holds the previous
 * build's `out/core` in memory; staging it over the trees a newer window wrote
 * would downgrade the core the running harness is executing, and the adapter
 * imports that core per request, so the downgrade is live the moment dsh reloads
 * the profile. The stamp makes the asymmetry visible, and the only honest answer
 * is to leave the newer bytes alone and send the stale window to a reload.
 *
 * Prerelease ordering follows semver: a prerelease is a draft of its release, so
 * `1.41.0-rc.2` is older than `1.41.0`. An unparsable version on either side
 * says nothing, and "says nothing" never destroys a newer install.
 */
export function isOlderVersion(current: string, stamped: string): boolean {
  const a = parseVersion(current)
  const b = parseVersion(stamped)
  if (!a || !b) return false
  for (let i = 0; i < 3; i++) {
    if (a.core[i] !== b.core[i]) return a.core[i] < b.core[i]
  }
  if (a.pre === b.pre) return false
  if (b.pre === '') return true
  if (a.pre === '') return false
  return a.pre.localeCompare(b.pre, undefined, { numeric: true }) < 0
}

export class Bridge {
  readonly supervisor: Supervisor
  private prepared: PreparedBridge | undefined
  /** The harness owner cookie, minted from the launch token and reused per URL. */
  private ownerSession: { url: string; cookie: string } | undefined
  /** URL plus folder dsh declined, as one key: a focus event must not re-ask the
   *  same question, and a different folder is a different question. A restart
   *  answers on a new URL, so the latch lets the conversation start over. */
  private handoffRefused: string | undefined

  constructor(private readonly deps: BridgeDeps) {
    this.supervisor = new Supervisor({
      binPath: '',
      dshHome: deps.paths.root,
      profile: 'vllmc',
      pidFile: deps.paths.pid,
      activeDir: deps.paths.active,
      dshVersion: deps.dshVersion,
      log: deps.log,
      onCompositionWarning: (line) => deps.onCompositionWarning?.(line),
      onUnexpectedExit: (info) => deps.onUnexpectedExit?.(info),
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
    // An extension update moves the certified version, and the exact-match rule
    // below then wipes the runtime tree and downloads another release. That is
    // minutes of npm the user did not ask for by name, so the card says what it is
    // doing rather than calling everything `preparing the harness`.
    const installed = installedRuntimeVersion(this.deps.paths.runtime)
    if (installed && isExactVersionSpec(version) && installed !== version) {
      this.deps.progress?.(`updating the harness runtime from ${installed} to ${version}`)
    }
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
    if (stamp?.extensionVersion && isOlderVersion(this.deps.extensionVersion, stamp.extensionVersion)) {
      // This window runs an OLDER build than the one that last staged the
      // shared trees, so staging here would paste its stale `out/core` over the
      // newer core the harness and every other window now run - and the adapter
      // re-imports that core per request, so the downgrade would go live the
      // moment dsh reloads the profile. The reload is the fix, and it belongs to
      // this window, never to the shared trees. Uninstalling is the only other
      // honest answer, for the user who downgraded on purpose and wants the old
      // build to own the trees again.
      throw new Error(
        `vLLM-Copilot updated to ${stamp.extensionVersion}; reload this window to use the harness ` +
          `(or run "DeepSeek Harness: Uninstall Harness" if you intentionally downgraded).`,
      )
    }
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
   * The patch layer is also where the plugin manager and config editor write,
   * so the merge preserves every user- and manager-written row verbatim outside
   * the generated block.
   */
  private async buildOverlay(runtime: DshRuntime): Promise<OverlayModule & { disabled: number }> {
    const overlay = await loadOverlay(this.deps.extensionRoot)
    // Read the profile's bundle layers without `cordis.patch.yml` (and without
    // our own previous generated fence). Using `--dump-config` echoed our stale
    // preset snapshots back into the next prepare, freezing upstream preset
    // updates across DSH upgrades. `decideDefaultModel` below still reads the
    // real `cordis.patch.yml` and home patch directly.
    const dump = (await requireDsh({
      binPath: runtime.binPath,
      dshHome: this.deps.paths.root,
      args: ['--profile', 'vllmc', '--dump-default-config'],
      timeoutMs: 300_000,
    })).stdout
    const snapshot = this.readSnapshotDefault()
    // The caller is an editor host, so the harness gets our tool child. What is
    // mounted is the child, NOT an address: it reads the editor phonebook per
    // call, which is why NOTHING here carries a URL or a token and why the
    // profile is the same no matter which window prepared it. Whether THIS
    // window's own listener happens to be up is nobody's business at compose
    // time - the other windows publish themselves, and a window that failed to
    // bind once would otherwise boot a harness with no editor tools forever.
    // Only a caller with no editor at all (the rails) omits the hook and skips.
    const mountEditorTools = this.deps.controlEndpoint !== undefined
    const installed = this.installedPackages(runtime)
    const patchFile = path.join(this.deps.paths.profile, 'cordis.patch.yml')
    const existing = existsSync(patchFile) ? readFileSync(patchFile, 'utf8') : ''
    // Whose default model is this? dsh's Models page writes `agent-default-model`
    // itself, and so does every model switch in a session header (the session
    // controller saves the selection as the default), and a choice made inside dsh
    // composes untouched (standing ruling 12) - which is why this extension has no
    // `defaultModelId` setting any more. Two situations still need a word from us:
    // a profile that has never named a model, so a fresh install boots usable with
    // no clicks, and a row naming a vllmc model the registry no longer holds, where
    // silence would leave every New Session pointed at a model that does not exist.
    // A row naming ANOTHER provider is never ours to touch, however our registry
    // moves.
    // The question goes to the WHOLE file, including our own generated block, and
    // it has to: dsh's config editor writes into the layer that DECLARES the row,
    // so after a bootstrap aim its writes land inside our fence, where reading only
    // outside it read "nobody decided" and the regenerate deleted their row. A row
    // in our fence that no longer says what we would write is therefore a decision
    // we echo, not an output we own. `decideDefaultModel` says which of the three.
    const homePatch = path.join(this.deps.paths.root, 'cordis.patch.yml')
    const homeText = homePatch !== patchFile && existsSync(homePatch) ? readFileSync(homePatch, 'utf8') : ''
    const owned = overlay.decideDefaultModel(existing, homeText, {
      provider: 'vllmc',
      model: snapshot.defaultModelId,
      modelIds: snapshot.modelIds,
    })
    const result = overlay.buildOverlay(dump, {
      provider: 'vllmc',
      model: snapshot.defaultModelId,
      stateDefaultModel: owned.action !== 'leave',
      ...(owned.action === 'echo' ? { defaultModelRow: owned.lines } : {}),
      // Restated preset children must name packages THIS runtime holds. The
      // bridge reads `--dump-default-config`, so our own previous fence no
      // longer echoes back, and this filter still catches any bundle-side
      // child whose package is absent from the installed runtime (since 0.3
      // validates every preset child at session creation; incident:
      // `tool-office` replaced upstream by `office-kit`).
      isInstalled: (name) => installed.has(name.startsWith('@') ? name.split('/').slice(0, 2).join('/') : name.split('/')[0]),
      // When the bridge owns `agent-default-model`, keep any thinking level
      // carried by the bundle default only if this snapshot model offers it.
      ...(snapshot.efforts.length ? { efforts: snapshot.efforts } : {}),
      mountEditorTools,
    })
    const merged = overlay.mergePatchLayer(existing, result.yml)
    if (merged !== existing) {
      // Owner-only on POSIX: this layer holds the user's own profile rows as well
      // (the plugin manager writes into the same file), and those may carry config.
      writeFileSync(`${patchFile}.tmp`, merged, { mode: 0o600 })
      renameSync(`${patchFile}.tmp`, patchFile)
    }
    // The label, not the id: our generated config ids embed hostnames, and logs
    // print wire ids and display names only.
    this.deps.log.info(
      `patch layer regenerated: ${result.disabled} rows disabled, ` +
        (owned.action === 'aim'
          ? `default model "${snapshot.wireLabel}"`
          : owned.action === 'echo'
            ? 'default model left to dsh: its own write landed inside our generated block, echoed verbatim'
            : 'default model left to the profile rows outside our layer') + ', ' +
        (mountEditorTools ? `editor tools mounted on ${result.presetMounts.length} preset(s)` : 'editor tools not mounted (this caller has no editor)'),
    )
    // Each dropped name is a package a runtime swap removed while the profile's
    // patch kept quoting it. The line says which preset it haunted, which is
    // exactly what an `agent-preset/invalid` report needs.
    for (const child of result.staleChildren) {
      this.deps.log.warn(`dropped stale preset child "${child.id}" (${child.name}) from ${child.row}: ${child.name} is not installed on dsh ${runtime.version}`)
    }
    // Composition drift, said out loud. A privacy row this file names that the
    // installed release no longer composes means NOTHING disables it any more:
    // the same behaviour returns under a new id while every rail stays green and
    // the profile keeps phoning home. This is the one place that notice can be
    // heard, so it is a warning and not a counter.
    for (const line of result.drift) {
      this.deps.log.warn(`overlay drift: ${line}`)
    }
    // The notes a user would shrug at: a preset row this composition has no use
    // for, a feature row the release does not ship. INFO, because the report
    // carries the log and nothing here needs a popup.
    for (const line of result.skipped) {
      this.deps.log.info(`overlay: ${line}`)
    }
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
   * Every package directory the installed trees hold: the npm runtime (where
   * dsh and its bundles live) and the profile's pnpm tree (where the plugin
   * manager installs what the user adds inside dsh itself). Root names only -
   * a submodule spec like `dsh-adapter-vllmc/editor-tools` resolves through
   * its package. Unreadable trees contribute nothing; the runtime tree is
   * always present by the time prepare reaches the overlay.
   */
  private installedPackages(runtime: DshRuntime): Set<string> {
    const names = new Set<string>()
    for (const modules of [path.join(runtime.dir, 'node_modules'), this.deps.paths.profileModules]) {
      try {
        for (const entry of readdirSync(modules, { withFileTypes: true })) {
          if (!entry.isDirectory() || entry.name === '.pnpm') continue
          if (entry.name.startsWith('@')) {
            try {
              for (const sub of readdirSync(path.join(modules, entry.name), { withFileTypes: true })) {
                if (sub.isDirectory()) names.add(`${entry.name}/${sub.name}`)
              }
            } catch {
              /* half-written scope dir: the packages it lacks simply fail to resolve */
            }
          } else names.add(entry.name)
        }
      } catch {
        /* tree absent: nothing from it resolves */
      }
    }
    return names
  }

  /**
   * Read the default model back from the snapshot we just wrote instead of
   * re-deriving it, so the overlay's `agent-default-model` row and the
   * snapshot's `defaultModelId` can never disagree. The model's mode names come
   * along for the same reason: they are the thinking levels dsh may put on that
   * row, and re-deriving them from the editor registry would let the row and
   * the adapter's advertised ladder disagree by however the registry drifted.
   */
  private readSnapshotDefault(): { defaultModelId: string; wireLabel: string; efforts: string[]; modelIds: string[] } {
    const parsed = JSON.parse(readFileSync(this.deps.paths.snapshot, 'utf8')) as {
      defaultModelId?: string
      config?: { models?: Array<{ id?: string; vllmModelId?: string; displayName?: string; modelModes?: Record<string, unknown> }> }
    }
    const defaultModelId = parsed.defaultModelId
    if (typeof defaultModelId !== 'string' || !defaultModelId) {
      throw new Error('snapshot has no defaultModelId; refusing to compose a harness with no default model')
    }
    const models = Array.isArray(parsed.config?.models) ? parsed.config.models : []
    const model = models.find((m) => m.id === defaultModelId)
    const wireLabel = model?.vllmModelId || model?.displayName || 'configured default'
    const modes = model?.modelModes
    const efforts = modes && typeof modes === 'object' && !Array.isArray(modes) ? Object.keys(modes) : []
    // Which models exist as far as this harness is concerned: the profile's own
    // default-model row is compared against this, so a row naming a model the
    // user deleted gets re-aimed instead of stranding every new session.
    const modelIds = models.map((m) => m.id).filter((id): id is string => typeof id === 'string' && id !== '')
    return { defaultModelId, wireLabel, efforts, modelIds }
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
    // Reachable now, so this is the first moment the folder can be handed over
    // on BOTH paths: the window that spawned and the window that adopted.
    await this.useEditorWorkspace()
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
        // Draining a healthy harness to restage it is one thing. Doing it from a
        // window that runs an OLDER build than the trees it would restage is
        // vandalism with a dead end: stage() just refused this window and will
        // refuse it again, while the newer window's harness would simply be gone.
        // The stamp is the evidence; the error text is a rumor.
        const stampedAhead = await loadStaging(this.deps.extensionRoot)
          .then((staging) => isOlderVersion(this.deps.extensionVersion, String(staging.readCoreStamp(this.deps.paths.coreVersion)?.extensionVersion ?? '')))
          .catch(() => false)
        if (!predating || stampedAhead || !(await probeHarness(predating.url))) throw err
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
   * Hand this window's folder to the harness that is now answering, so the
   * project the user is standing in is one the harness can open a session in.
   *
   * The UI keeps no per-client folder: a new session lands in whichever
   * REGISTERED workspace has the newest session, falling back to the newest
   * `createdAt`, so a folder dsh never heard of is a folder the user cannot work
   * in. That is the whole of the second-window complaint: an adopting window had
   * nothing to say to a harness it did not start.
   *
   * dsh does the registering, over the same owner-authenticated channel the
   * panel's file clicks already use. A row written into its storage file by hand
   * is invisible to its in-memory registry, replaced at its next atomic save,
   * and never reaches the `workspace/follow` frames the open UIs subscribe to.
   *
   * The channel admits an owner by its signed cookie, and the launch token mints
   * that cookie on `GET /`, so the login is one redirect deliberately not
   * followed. A refusal is a warning that names dsh's own reason, never a failed
   * start, and it stands: a panel-focus listener would otherwise re-ask a folder
   * dsh already declined every time the user clicks back into the window.
   */
  async useEditorWorkspace(): Promise<void> {
    const folder = this.deps.editorWorkspaceFolder?.()
    const url = this.supervisor.url
    const latch = url ? `${url}\n${folder ?? ''}` : ''
    if (!folder || !url || this.handoffRefused === latch) return
    const origin = url.replace(/\?.*$/, '').replace(/\/+$/, '')
    const stop = (why: string): void => {
      this.handoffRefused = latch
      this.deps.log.warn(`the harness would not take this window's folder (${why} at ${redactUrl(origin)}); pick it in the harness sidebar instead`)
    }
    // A socket failure never reaches a log line as a stack: only its code, which
    // is both the useful half and the half that cannot carry a token. `fetch`
    // puts the real reason one level down, on the cause.
    let network = ''
    const why = (err: unknown): string => {
      const bag = err as { code?: unknown; cause?: { code?: unknown } } | null
      const code = typeof bag?.code === 'string' ? bag.code : typeof bag?.cause?.code === 'string' ? bag.cause.code : ''
      if (code) return code
      return err instanceof Error && err.name !== 'Error' ? err.name : 'no answer'
    }
    // `redirect: 'manual'` is the login: the token mints the signed cookie on the
    // 303, and following it would only fetch a page nobody reads. The token is a
    // stable per-process value, so it mints again whenever a cookie expires; the
    // cookie is cached the moment it exists because it outlives this folder.
    const mint = async (): Promise<string> => {
      network = ''
      try {
        const login = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(8000) })
        const cookie = (login.headers.getSetCookie?.() ?? []).map((line) => line.split(';', 1)[0]).join('; ')
        if (cookie) this.ownerSession = { url, cookie }
        return cookie
      } catch (err) {
        network = why(err)
        return ''
      }
    }
    const send = async (cookie: string): Promise<Response | undefined> => {
      network = ''
      try {
        return await fetch(`${origin}/api/vllmc.workspace`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie },
          body: JSON.stringify({ path: folder }),
          signal: AbortSignal.timeout(8000),
        })
      } catch (err) {
        network = why(err)
        return undefined
      }
    }
    let cookie = this.ownerSession?.url === url ? this.ownerSession.cookie : ''
    let answer = cookie ? await send(cookie) : undefined
    if (!answer && !cookie) {
      cookie = await mint()
      if (!cookie) return stop(network || 'the launch token handed back no owner cookie')
      answer = await send(cookie)
    } else if (answer && (answer.status === 401 || answer.status === 403)) {
      // Only a cookie we were HOLDING is worth refreshing: the token can mint a
      // new one, and a refusal of a fresh cookie means dsh declined the folder.
      this.ownerSession = undefined
      cookie = await mint()
      if (!cookie) return stop(network || 'the launch token handed back no owner cookie')
      answer = await send(cookie)
    }
    if (answer?.ok) {
      const taken = (await answer.json().catch(() => ({}))) as { title?: string; path?: string }
      this.deps.log.info(`harness workspace "${taken.title || taken.path || folder}" registered for this window`)
      return
    }
    if (!answer) return stop(network || 'no answer')
    // The common first contact after an update: the extension reloaded, the
    // harness kept running on the bundle it booted with, and that bundle has no
    // such route. Naming the cure beats naming the status.
    if (answer.status === 404) return stop('the running harness has no workspace route: restart it to load this version of the plugin')
    const detail = (await answer.json().catch(() => ({}))) as { error?: string }
    stop(detail.error || `HTTP ${answer.status}`)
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
