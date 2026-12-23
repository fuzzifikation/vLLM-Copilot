/**
 * Running the dsh CLI the same way the supervisor runs the harness: `node`
 * plus the package's own launcher, no shell. `dsh plugin add` and
 * `--dump-default-config` are the two calls the bridge needs before a boot, and both
 * must fail loudly with the CLI's own words, because a silently missing bundle
 * row means the harness answers with a different provider than configured.
 *
 * Async on purpose, and this is the bug that earned the ruling: these calls
 * used to be `spawnSync` on the extension host's event loop, so a first boot
 * (npm installing ~300 packages, then plugin add, then dump-config) froze the
 * entire window for tens of seconds while the user watched unrelated spinners
 * like "Initializing 'tsconfig.json'" stall. An extension host that blocks
 * stops every other extension AND the UI protocol messages routed through it.
 */
import { exec, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { resolveHarnessNode } from './supervisor.js'
import { deletableWithin } from './disk.js'
import { installerLines } from './install-log.js'
import type { InstallerChatter } from './runtime.js'

export interface DshResult {
  code: number
  stdout: string
  stderr: string
}

export interface DshRunOptions {
  binPath: string
  dshHome: string
  args: string[]
  timeoutMs?: number
  /**
   * The CLI's own output, line by line, WHILE it runs. The two long calls
   * (`--from-default-profile` and `plugin add`, the latter being a pnpm install
   * with a ten-minute budget) are minutes of silence otherwise, and silence
   * during an install reads as a hang. The full buffers below stay exactly as
   * they were: this is a second reader, and the failure message still quotes
   * the CLI's own words.
   */
  onLine?: InstallerChatter
}

const MAX_OUTPUT_CHARS = 64 * 1024 * 1024

/** Shell, not spawn: pnpm and npm are `.cmd` shims on Windows (TG16). */
const execAsync = promisify(exec)

export async function runDsh(opts: DshRunOptions): Promise<DshResult> {
  const timeoutMs = opts.timeoutMs ?? 180_000
  return new Promise<DshResult>((resolve, reject) => {
    // Same law as the harness spawn: a REAL node, never the editor's Electron.
    // dsh's launcher fingerprints V8 and refuses Electron builds, and leaving
    // ELECTRON_RUN_AS_NODE in the environment of a real node binary is a
    // suggestion no node should receive.
    const env = { ...process.env, DSH_HOME: opts.dshHome } as NodeJS.ProcessEnv
    delete env.ELECTRON_RUN_AS_NODE
    const child = spawn(resolveHarnessNode(), [opts.binPath, ...opts.args], {
      cwd: opts.dshHome,
      env,
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const kill = (): void => {
      try {
        child.kill('SIGKILL')
      } catch {
        /* already dead */
      }
    }
    // Rejecting without killing leaves a child writing into pipes nobody
    // reads: a chatty dsh keeps running forever behind a failed prepare.
    const failRun = (message: string): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      kill()
      reject(new Error(message))
    }
    const timer = setTimeout(() => {
      failRun(`dsh ${opts.args.join(' ')} did not finish within ${timeoutMs} ms and was killed`)
    }, timeoutMs)
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    const chatter = opts.onLine ? installerLines(opts.onLine) : undefined
    child.stdout?.on('data', (chunk: string) => {
      chatter?.push(chunk)
      stdout += chunk
      if (stdout.length > MAX_OUTPUT_CHARS) failRun(`dsh ${opts.args.join(' ')} produced more output than the bridge will buffer`)
    })
    child.stderr?.on('data', (chunk: string) => {
      chatter?.push(chunk)
      stderr += chunk
      if (stderr.length > MAX_OUTPUT_CHARS) failRun(`dsh ${opts.args.join(' ')} produced more output than the bridge will buffer`)
    })
    child.on('error', (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(new Error(`dsh ${opts.args.join(' ')} could not run: ${err.message}`))
    })
    child.on('close', () => {
      // Also on the killed path: a run that timed out has a last line worth
      // reading, and it is the last one the user will ever see from this child.
      chatter?.flush()
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code: code ?? -1, stdout, stderr })
    })
  })
}

/** Run and throw with the CLI's own diagnostics attached. */
export async function requireDsh(opts: DshRunOptions): Promise<DshResult> {
  const result = await runDsh(opts)
  if (result.code !== 0) {
    const detail = `${result.stderr.trim() || result.stdout.trim()}`.slice(-1200)
    throw new Error(`dsh ${opts.args.slice(0, 3).join(' ')} failed (exit ${result.code}): ${detail || 'no output'}`)
  }
  return result
}

/**
 * Create the bridge profile from the shipped `web` template. The profile IS
 * the entry mode in dsh 0.2.x: `dsh web --profile x` is rejected outright, and
 * a profile built from `headless` has no web server at all, so this template
 * choice is what makes "Open harness" possible.
 *
 * The manifest must PARSE to count as created: a window closed mid-creation
 * can leave a half-written directory, and trusting its mere existence wedges
 * every later prepare on a profile nothing can load.
 */
export async function ensureProfile(opts: {
  binPath: string
  dshHome: string
  profile: string
  manifestFile: string
  onLine?: InstallerChatter
  /** Injectable for the tests, the same way `ensureAdapterInstalled` takes one. */
  run?: (o: DshRunOptions) => DshResult | Promise<DshResult>
}): Promise<void> {
  if (profileManifestUsable(opts.manifestFile)) return
  if (existsSync(opts.manifestFile)) {
    // Present but broken: rebuild from scratch rather than build on rubble -
    // but only rubble inside the harness home. A junction planted at the
    // profile directory is not ours to delete recursively.
    const profileDir = path.dirname(opts.manifestFile)
    if (!deletableWithin(profileDir, opts.dshHome)) {
      throw new Error(`refusing to rebuild ${profileDir}: it does not resolve inside the harness home`)
    }
    salvageProfile(opts.profile, profileDir, opts.dshHome, opts.onLine)
    rmSync(profileDir, { recursive: true, force: true })
  }
  const run = opts.run ?? requireDsh
  await run({
    binPath: opts.binPath,
    dshHome: opts.dshHome,
    args: ['--profile', opts.profile, '--from-default-profile', 'web', '--dump-default-config'],
    timeoutMs: 300_000,
    ...(opts.onLine ? { onLine: opts.onLine } : {}),
  })
}

function profileManifestUsable(manifestFile: string): boolean {
  try {
    const parsed = JSON.parse(readFileSync(manifestFile, 'utf8')) as unknown
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
  } catch {
    return false
  }
}

/**
 * What the rebuild is about to destroy that the user cannot regenerate: the
 * profile manifest carries the bundle list and the pins of every plugin they
 * installed by hand, and the patch file carries those plugins' configuration,
 * including any API key they pasted into one. Both are small text files, so copy
 * them out of the way and say out loud what is being lost. `node_modules` is not
 * saved: it is hundreds of megabytes pnpm can fetch again, and the whole reason
 * for the rebuild is to stop trusting it.
 *
 * This exists because a torn manifest used to cost the user somebody else's
 * product in silence. Since the harness's own First Steps page tells people to
 * install a plugin market, that silence stopped being acceptable.
 */
function salvageProfile(profile: string, profileDir: string, dshHome: string, onLine?: InstallerChatter): void {
  const candidates = ['package.json', 'cordis.patch.yml']
  const target = path.join(dshHome, 'recovered', `${profile}-${new Date().toISOString().replace(/[:.]/g, '-')}`)
  const kept: string[] = []
  const failed: string[] = []
  for (const name of candidates) {
    const from = path.join(profileDir, name)
    if (!existsSync(from)) continue
    try {
      const text = readFileSync(from, 'utf8')
      mkdirSync(target, { recursive: true })
      writeFileSync(path.join(target, name), text)
      kept.push(name)
    } catch {
      // Recovery is a courtesy inside a recovery. A refused read or a full disk
      // must never talk the rebuild out of happening.
      failed.push(name)
    }
  }
  const named = kept.includes('package.json') ? bundlesNamedIn(path.join(target, 'package.json')) : []
  const parts = ['the profile manifest is unreadable, so the profile is rebuilt from scratch']
  if (kept.length) parts.push(`kept a copy of ${kept.join(' and ')} in ${target}`)
  if (failed.length) parts.push(`could not copy ${failed.join(' and ')}`)
  parts.push(named.length ? `the torn file still names ${named.join(', ')}, reinstall those to get them back` : 'nothing in it named an installed plugin')
  onLine?.(`${parts.join('; ')}.`)
}

const MANIFEST_FIELDS = new Set([
  'name', 'private', 'version', 'description', 'license', 'dependencies', 'devDependencies',
  'optionalDependencies', 'peerDependencies', 'scripts', 'dsh', 'profile', 'bundles', 'patch',
  'client', 'inject', 'platform', 'manifestVersion', 'exports', 'files', 'type',
])

/**
 * Package names a torn manifest still makes legible. Deliberately crude, because
 * a torn file is exactly what this reads: any quoted key whose value starts a
 * string or a range, minus the manifest's own field names, plus the strings of a
 * readable `bundles` array.
 */
function bundlesNamedIn(file: string): string[] {
  let text = ''
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return []
  }
  const names = new Set<string>()
  const NAME = '([A-Za-z0-9._~-]+(?:/[A-Za-z0-9._~-]+)?|@[A-Za-z0-9._-]+/[A-Za-z0-9._~-]+)'
  for (const match of text.matchAll(new RegExp(`"${NAME}"\\s*:\\s*(?:"|[\\^~0-9])`, 'g'))) {
    if (!MANIFEST_FIELDS.has(match[1])) names.add(match[1])
  }
  for (const block of text.matchAll(/"bundles"\s*:\s*\[([\s\S]*?)\]/g)) {
    for (const item of block[1].matchAll(/"([^"\s]+)"/g)) names.add(item[1])
  }
  return [...names].slice(0, 12)
}

/**
 * Install (or refresh) the staged adapter into the profile's pnpm tree.
 *
 * The version stamp alone cannot be trusted as the whole truth: pnpm does
 * not re-copy a `file:` directory dependency whose version did not change,
 * so `plugin add` on a bridge update (plugin stays 0.0.1) is a silent no-op
 * that leaves the profile holding the PREVIOUS plugin build while vendor/
 * is current. Observed in the wild: the profile kept a copy without
 * `terminal.js`, the preset child `vllmc-terminal` answered
 * `agent-preset/invalid: ... never started`, session creation died, and the
 * Preview Notice acknowledgement stopped persisting. The copy set is
 * therefore compared against vendor/ on every prepare, a stale copy is
 * deleted before the reinstall (the only thing that makes pnpm re-materialise
 * it), and the result is re-verified or the boot stops.
 *
 * A tree left behind by another pnpm major is also this step's business, and it
 * is checked even when the adapter is current: see `healPnpmMajorDrift`.
 *
 * Profiles from before the package dropped its @fuzzifikation scope can also
 * register BOTH names. Updating the unscoped copy leaves the scoped 0.0.4
 * bundle on an old dsh-llm peer requirement, and dsh then skips it at startup.
 * Remove that retired bundle through the plugin manager before installing.
 */
export async function ensureAdapterInstalled(opts: {
  binPath: string
  dshHome: string
  profile: string
  adapterDir: string
  coreDir: string
  profileModules: string
  stampFile: string
  onLine?: InstallerChatter
  run?: (o: DshRunOptions) => DshResult | Promise<DshResult>
  /** Injectable for the tests: what the machine's pnpm says about itself. */
  probePnpmVersion?: () => Promise<string | undefined>
}): Promise<void> {
  const stagedVersion = readStagedAdapterVersion(opts.adapterDir)
  const stamp = readStamp(opts.stampFile)
  const copies = profileCopies(opts.profileModules, opts.adapterDir, opts.coreDir)
  const legacyDir = path.join(opts.profileModules, '@fuzzifikation', ADAPTER_PACKAGE)
  const legacyRegistered = hasLegacyAdapter(opts.profileModules)
  // runDsh, not requireDsh: the drift check below needs the FULL output, and
  // requireDsh throws with the last 1200 characters only, which is exactly the
  // truncation that can cut the error code off the first line of a long pnpm
  // report. The exit code stays in the message either way.
  const run = opts.run ?? runDsh
  // One plugin call with pnpm's layout-drift refusal handled. After a pnpm
  // major upgrade (or a store-dir move) the profile's node_modules is linked
  // from the OLD store, and pnpm refuses every mutation with
  // ERR_PNPM_UNEXPECTED_STORE (its sibling drift codes share the cure)
  // because the proof lives in node_modules/.modules.yaml. dsh forwards
  // remaining arguments to pnpm verbatim, so `dsh plugin --profile x install
  // --force` is pnpm's own documented cure: --force recreates a modules
  // directory built by a non-compatible pnpm version. Run that once, then
  // retry the original call. Plain `pnpm install` is NOT enough on a default
  // store (measured: "Already up to date", then the add still fails). Any
  // other failure keeps its original loud message.
  const runPlugin = async (args: string[], timeoutMs: number, what: string): Promise<DshResult> => {
    const attempt = async (): Promise<{ result?: DshResult; detail?: string; output?: string }> => {
      try {
        const result = await run({ binPath: opts.binPath, dshHome: opts.dshHome, args, timeoutMs, onLine: opts.onLine })
        if (result.code === 0) return { result }
        const tail = (result.stderr.trim() || result.stdout.trim()).slice(-800)
        return {
          detail: tail ? `${tail} (exit ${result.code})` : `exit ${result.code}`,
          // The whole stream, not the 800-char tail: pnpm prints the error
          // code on its FIRST line, which a long help text pushes out of the tail.
          output: `${result.stderr}\n${result.stdout}`,
        }
      } catch (err) {
        return { detail: (err as Error).message }
      }
    }
    let outcome = await attempt()
    if (!outcome.result && isPnpmLayoutDrift(outcome.output ?? outcome.detail ?? '')) {
      opts.onLine?.('pnpm reported the profile tree is linked from a different store; recreating it with pnpm install --force and retrying')
      let repaired: DshResult
      try {
        repaired = await run({
          binPath: opts.binPath,
          dshHome: opts.dshHome,
          args: ['plugin', '--profile', opts.profile, 'install', '--force'],
          timeoutMs,
          onLine: opts.onLine,
        })
      } catch (err) {
        repaired = { code: 1, stdout: '', stderr: (err as Error).message }
      }
      if (repaired.code === 0) outcome = await attempt()
    }
    if (outcome.result) return outcome.result
    throw new Error(`${what}: ${outcome.detail || 'no output'}`)
  }
  // Nothing of ours is stale AND the profile tree was built by the pnpm now on
  // PATH: the fast way out. A drift repair says otherwise, because `--force`
  // recreated the copies and they must be re-added and re-verified below.
  if (
    !legacyRegistered &&
    !existsSync(legacyDir) &&
    stamp === stagedVersion &&
    copies.every((c) => manifestsMatch(c.vendorDir, c.copyDir)) &&
    !(await healPnpmMajorDrift(opts, runPlugin))
  ) return
  if (legacyRegistered) {
    await runPlugin(['plugin', '--profile', opts.profile, 'remove', LEGACY_ADAPTER_PACKAGE], 120_000, `could not remove the retired ${LEGACY_ADAPTER_PACKAGE} bundle from profile ${opts.profile}`)
  }
  if (existsSync(legacyDir)) rmSync(legacyDir, { recursive: true, force: true })
  if (hasLegacyAdapter(opts.profileModules)) {
    throw new Error(`profile ${opts.profile} still registers the retired ${LEGACY_ADAPTER_PACKAGE} bundle; refusing to start beside the current adapter`)
  }
  for (const c of copies) {
    // Only ours: the guard refuses to delete anything not named for our pair.
    if (existsSync(c.copyDir)) rmSync(c.copyDir, { recursive: true, force: true })
  }
  // A custom runner's nonzero exit must not be mistaken for success: runPlugin throws on it.
  await runPlugin(['plugin', '--profile', opts.profile, 'add', `file:${toPosix(opts.adapterDir)}`], 600_000, 'dsh plugin add failed')
  for (const c of copies) {
    if (!manifestsMatch(c.vendorDir, c.copyDir)) {
      throw new Error(
        `after reinstalling the adapter, the profile's copy of ${path.basename(c.copyDir)} still differs from the staged vendor tree; refusing to boot a harness whose plugin tree is stale`,
      )
    }
  }
  writeStamp(opts.stampFile, stagedVersion)
}

const ADAPTER_PACKAGE = 'dsh-adapter-vllmc'
const LEGACY_ADAPTER_PACKAGE = '@fuzzifikation/dsh-adapter-vllmc'

/**
 * pnpm's own error codes for a node_modules directory that disagrees with the
 * configured store/layout (UNEXPECTED_STORE, UNEXPECTED_VIRTUAL_STORE,
 * MODULES_BREAKING_CHANGE, NODE_LINKER_DIFF, the hoist-pattern diffs and
 * VIRTUAL_STORE_DIR_MAX_LENGTH_DIFF). Every one of them tells the user to run
 * `pnpm install` to recreate the modules directory. The codes are the stable
 * interface; the human phrase is a fallback for a message whose code line
 * was trimmed away.
 */
function isPnpmLayoutDrift(message: string): boolean {
  return (
    /ERR_PNPM_(?:UNEXPECTED_STORE|UNEXPECTED_VIRTUAL_STORE|MODULES_BREAKING_CHANGE|NODE_LINKER_DIFF|HOIST_PATTERN_DIFF|PUBLIC_HOIST_PATTERN_DIFF|VIRTUAL_STORE_DIR_MAX_LENGTH_DIFF)\b/i.test(
      message,
    ) || /Unexpected store location/i.test(message)
  )
}

/**
 * Recreate the profile's package tree when a different pnpm major built it, and
 * report whether that happened, because the caller's "everything is current"
 * shortcut is then a lie.
 *
 * The drift is a property of the tree, not of the call that notices it: pnpm
 * refuses EVERY mutation of a `node_modules` directory linked from another
 * major's store, including the ones dsh's own plugin manager makes from inside
 * the harness web UI. Observed 2026-12-23: a profile built by pnpm 10 booted
 * perfectly, stayed current for the bridge (so no `plugin add` ever ran and no
 * recovery ever fired), and the user's attempt to install a plugin from the
 * market died on `ERR_PNPM_UNEXPECTED_STORE` naming store v10 against v11, with
 * advice about running pnpm by hand. That is why this check is on the
 * fully-current path rather than only beside the add.
 *
 * The cure is the one pnpm itself prints. The verdict compares MAJORS, and both
 * sides come from the same binary: pnpm writes the version that built the tree
 * into `node_modules/.modules.yaml`, and the pnpm on PATH answers once per window
 * (see `pnpmOnPath`). Relinking rewrites that record, so the answer cannot
 * oscillate and no stamp is needed to stop a repair repeating itself. The
 * error-driven recovery in `runPlugin` stays for drift that appears between a
 * prepare and an add, or for the drift kinds a version compare cannot see.
 */
async function healPnpmMajorDrift(
  opts: {
    profile: string
    profileModules: string
    onLine?: InstallerChatter
    probePnpmVersion?: () => Promise<string | undefined>
  },
  runPlugin: (args: string[], timeoutMs: number, what: string) => Promise<DshResult>,
): Promise<boolean> {
  const builtBy = recordedPnpmVersion(opts.profileModules)
  if (!builtBy) return false
  const active = await (opts.probePnpmVersion ?? activePnpmVersion)()
  const built = majorOf(builtBy)
  const current = active ? majorOf(active) : undefined
  if (!built || !current || built === current) return false
  opts.onLine?.(
    `the profile's package tree was built by pnpm ${builtBy}, but the pnpm on PATH is ${active}; recreating the tree with pnpm install --force, because every plugin install inside the harness otherwise keeps refusing to run`,
  )
  await runPlugin(
    ['plugin', '--profile', opts.profile, 'install', '--force'],
    600_000,
    `the profile's package tree is linked from a pnpm ${built} store that the current pnpm ${current} refuses to reuse, and recreating it failed`,
  )
  return true
}

/**
 * The pnpm that built the profile's tree, as pnpm recorded it in that tree.
 * Undefined when the tree says nothing, which claims no drift and leaves the
 * call that needs pnpm to fail loudly on its own.
 */
function recordedPnpmVersion(profileModules: string): string | undefined {
  let text: string
  try {
    text = readFileSync(path.join(profileModules, '.modules.yaml'), 'utf8')
  } catch {
    return undefined
  }
  return modulesField(text, 'packageManager')
}

/**
 * One scalar field of pnpm's own record of the modules directory. pnpm 10 wrote
 * that file as plain YAML and pnpm 12 as pretty-printed JSON, and a drifted tree
 * is exactly the case where the OLD format is the one sitting on disk, so the
 * reader takes either.
 */
function modulesField(text: string, key: string): string | undefined {
  const raw = new RegExp(`^\\s*"?${key}"?\\s*:\\s*(.*)$`, 'im').exec(text)?.[1]?.trim().replace(/,+$/, '')
  if (!raw) return undefined
  if (!raw.startsWith('"')) return raw
  try {
    const value = JSON.parse(raw)
    return typeof value === 'string' && value ? value : undefined
  } catch {
    return undefined
  }
}

/**
 * The answered probe, `''` for never asked. One per extension-host process,
 * because PATH does not move under a running window: a pnpm installed or
 * upgraded mid-session reaches a harness only through a new editor launch, the
 * same recovery every other part of this home already assumes. A second probe
 * in the same window would buy a subprocess and no new fact, and a start is
 * where a user who hit a broken plugin install goes looking anyway.
 *
 * Only an ANSWER is cached, so a start after a failed probe or a failed relink
 * still finds the same drift and tries again in this window: what the tree was
 * built by is re-read every time (`recordedPnpmVersion`), and that is a file
 * read, not a subprocess.
 */
let pnpmOnPath = ''

/**
 * What the pnpm dsh will find says about itself. A probe that cannot answer
 * claims nothing and stays uncached, so one bad shell does not run the rest of
 * the session blind; a missing pnpm is the prerequisite check's news to tell,
 * not a reason to tear down a tree.
 */
async function activePnpmVersion(): Promise<string | undefined> {
  if (pnpmOnPath) return pnpmOnPath
  try {
    // The shell is on purpose, same law as the prerequisite probe: pnpm is a
    // `.cmd` shim on Windows and the runtime refuses to spawn one directly.
    const { stdout } = await execAsync('pnpm --version', { timeout: 20_000 })
    pnpmOnPath = stdout.trim()
  } catch {
    // Uncached on purpose: the next start asks again.
  }
  return pnpmOnPath || undefined
}

/** The leading number of `10.28.2` or `pnpm@12.30.1`: pnpm's store version follows the major. */
function majorOf(version: string): string | undefined {
  return /(\d+)/.exec(version.replace(/^pnpm@/i, ''))?.[1]
}

/** The retired scoped name predates the unscoped package and used a stale dsh peer range. */
function hasLegacyAdapter(profileModules: string): boolean {
  try {
    return readFileSync(path.join(path.dirname(profileModules), 'package.json'), 'utf8').includes(LEGACY_ADAPTER_PACKAGE)
  } catch {
    return false
  }
}

/** Our two `file:` trees inside the profile's node_modules, beside their vendor sources. */
function profileCopies(profileModules: string, adapterDir: string, coreDir: string): Array<{ vendorDir: string; copyDir: string }> {
  return [
    { vendorDir: adapterDir, copyDir: path.join(profileModules, ADAPTER_PACKAGE) },
    { vendorDir: coreDir, copyDir: path.join(profileModules, 'vllm-copilot-core') },
  ]
}

/** Sorted name, size, and content digest for every file, excluding nested `node_modules`. */
function fileManifest(dir: string): string[] {
  const out: string[] = []
  const walk = (d: string, rel: string): void => {
    for (const entry of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name === 'node_modules') continue
      const full = path.join(d, entry.name)
      if (entry.isDirectory()) walk(full, `${rel}${entry.name}/`)
      else {
        const digest = createHash('sha256').update(readFileSync(full)).digest('hex')
        out.push(`${rel}${entry.name}:${statSync(full).size}:${digest}`)
      }
    }
  }
  if (existsSync(dir)) walk(dir, '')
  return out
}

function manifestsMatch(vendorDir: string, copyDir: string): boolean {
  return fileManifest(vendorDir).join('\n') === fileManifest(copyDir).join('\n')
}

function toPosix(p: string): string {
  // dsh accepts a `file:` specifier; forward slashes avoid cmd-style escapes
  // on Windows without altering literal backslashes in POSIX paths.
  return process.platform === 'win32' ? p.replace(/\\/g, '/') : p
}

function readStagedAdapterVersion(dir: string): string {
  try {
    return String((JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as { version?: string }).version ?? 'unknown')
  } catch {
    throw new Error(`staged adapter at ${dir} has no readable package.json`)
  }
}

function readStamp(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8').trim() || undefined
  } catch {
    return undefined
  }
}

function writeStamp(file: string, value: string): void {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, `${value}\n`)
}
