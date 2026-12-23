/**
 * Harness supervision: one clean dsh web process, no matter how the previous
 * window ended.
 *
 * Two facts drive the design. First, dispose() does not run when the extension
 * host dies (window closed hard, VS Code crash, machine sleep-kill), so a
 * pid file plus a reap at activation is the only way to guarantee a single
 * instance. Second, on Windows a child outlives its parent, so an orphaned
 * harness keeps holding the port and the model.
 *
 * No `vscode` import: the whole file runs under plain node, which is what makes
 * the reap path testable with a real live process instead of a mock.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { drainActiveRequests, isProcessAlive } from './ingest.js'

export interface SupervisorLog {
  info(message: string): void
  warn(message: string): void
  /** Optional verbosity tier: every harness line is mirrored here when present. */
  debug?(message: string): void
}

export interface PidRecord {
  pid: number
  startedAt: string
  profile: string
  dshVersion: string
  /**
   * The URL the announcing window read from stdout, token included. It is what
   * lets a second window recognise the record as a live harness it can reuse
   * instead of an orphan to destroy.
   */
  url: string
}

const isWindows = process.platform === 'win32'

/**
 * The harness needs a REAL Node. Inside the extension host `process.execPath`
 * is the editor's own Electron binary, and dsh's native loader fingerprints
 * V8, sees `...-electron.0`, and dies with "unsupported Electron runtime
 * fingerprint" before it can report a URL (observed in production, not in any
 * node-run rail, because rails are never Electron). So: plain-Node callers
 * keep their own binary; inside Electron, the first `node` on PATH wins.
 */
export function findNodeOnPath(envPath: string | undefined, platform: NodeJS.Platform = process.platform): string | undefined {
  const exe = platform === 'win32' ? 'node.exe' : 'node'
  for (const dir of (envPath ?? '').split(path.delimiter)) {
    if (!dir) continue
    const candidate = path.join(dir, exe)
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

export function resolveHarnessNode(): string {
  if (!process.versions.electron) return process.execPath
  const found = findNodeOnPath(process.env.PATH)
  if (!found) {
    throw new Error(
      // No version number here on purpose: this fires when PATH has no node at
      // all, and the version a given certified dsh wants is preflight's to say,
      // read from the certified metadata rather than remembered in two files.
      'the DeepSeek Harness needs a real Node.js on PATH; the editor\'s embedded runtime is an Electron build and dsh refuses to run on it. Install Node.js from https://nodejs.org and restart the editor.',
    )
  }
  return found
}

export function readPidRecord(pidFile: string): PidRecord | undefined {
  try {
    const raw = JSON.parse(readFileSync(pidFile, 'utf8')) as Partial<PidRecord>
    return typeof raw.pid === 'number' && Number.isInteger(raw.pid) && raw.pid > 0
      ? {
          pid: raw.pid,
          startedAt: String(raw.startedAt ?? ''),
          profile: String(raw.profile ?? ''),
          dshVersion: String(raw.dshVersion ?? ''),
          url: String(raw.url ?? ''),
        }
      : undefined
  } catch {
    return undefined
  }
}

export function writePidRecord(pidFile: string, record: PidRecord): void {
  mkdirSync(path.dirname(pidFile), { recursive: true })
  // tmp + rename: a torn pid file is worse than none, because the next window
  // cannot tell which pid to reap and may leave the orphan running. The mode
  // bit matters on POSIX: the record carries the harness UI token.
  writeFileSync(`${pidFile}.tmp`, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 })
  renameSync(`${pidFile}.tmp`, pidFile)
}

export function clearPidRecord(pidFile: string): void {
  try {
    unlinkSync(pidFile)
  } catch {
    /* already gone */
  }
}

/**
 * The editor phonebook: one file per OPEN EDITOR WINDOW, beside the pid record
 * and readable by the dsh process (`dsh/plugin/editor-registry.js` consumes it).
 * One shared harness serves every window, so a harness-side editor action needs
 * to know which window to ask, and the answer changes with the user's focus and
 * with the folder a session runs in. The window that wrote the file is alive by
 * construction, which is also what makes a stale entry detectable: a dead pid is
 * a window that closed without getting to unregister itself.
 */
export interface EditorWindowEntry {
  pid: number
  /** Loopback control URL of this window, no trailing slash. */
  url: string
  /** Bearer token of this window's control channel. */
  token: string
  /** Workspace folders as the editor reports them (may be empty: no folder open). */
  folders: string[]
  /** When this window last had the user's attention; routing ties break on it. */
  focusedAt: number
}

/** Publish (or refresh) this window's phonebook entry. Atomic: a reader never sees a half file. */
export function registerEditorWindow(editorsDir: string, windowId: string, entry: EditorWindowEntry): void {
  mkdirSync(editorsDir, { recursive: true })
  const file = path.join(editorsDir, `${windowId}.json`)
  const tmp = `${file}.tmp`
  try {
    // The token is a credential: owner-only, where the platform honors the mode.
    writeFileSync(tmp, `${JSON.stringify(entry, null, 2)}\n`, isWindows ? undefined : { mode: 0o600 })
    renameSync(tmp, file)
  } catch (err) {
    // A failed rename leaves the tmp holding a live bearer token for a port
    // nothing will ever serve again. Readers skip it — it is not a `.json` name —
    // but a credential rotting in the harness home because this window gave up
    // halfway is not how a phonebook is allowed to fail.
    try {
      unlinkSync(tmp)
    } catch {
      /* nothing was written, or somebody else cleared it */
    }
    throw err
  }
}

/** Take this window out of the phonebook. Called from dispose(); a crash leaves the pid prune to do it. */
export function unregisterEditorWindow(editorsDir: string, windowId: string): void {
  try {
    unlinkSync(path.join(editorsDir, `${windowId}.json`))
  } catch {
    /* never published, or already pruned */
  }
}

/**
 * Every window still able to serve an editor request, `excludeWindowId` aside.
 * Files whose pid died are unlinked on the way through: they hold a token for a
 * port nobody owns any more, and this is the only pass that ever looks at them.
 *
 * A directory that does not exist is an honest empty phonebook. A directory this
 * window cannot READ (`EPERM`/`EACCES`, a scanner holding the tree, a network
 * home mid-disconnect) THROWS, because the caller decides with this list whether
 * it is the last window out: mistaking "I could not look" for "nobody else is
 * here" is how a window tree-kills the harness another window is serving its
 * user with.
 */
export function listLiveEditorWindows(editorsDir: string, excludeWindowId?: string): Array<{ id: string; entry: EditorWindowEntry }> {
  let names: string[]
  try {
    names = readdirSync(editorsDir).filter((name) => name.endsWith('.json'))
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  }
  const live: Array<{ id: string; entry: EditorWindowEntry }> = []
  for (const name of names) {
    const id = name.slice(0, -'.json'.length)
    const file = path.join(editorsDir, name)
    let entry: EditorWindowEntry | undefined
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<EditorWindowEntry>
      if (Number.isInteger(raw.pid) && (raw.pid ?? 0) > 0 && typeof raw.url === 'string' && raw.url && typeof raw.token === 'string' && raw.token) {
        entry = {
          pid: raw.pid as number,
          url: raw.url,
          token: raw.token,
          folders: Array.isArray(raw.folders) ? raw.folders.filter((f): f is string => typeof f === 'string') : [],
          focusedAt: typeof raw.focusedAt === 'number' ? raw.focusedAt : 0,
        }
      }
    } catch {
      /* torn or hand-edited file: treated exactly like a dead window */
    }
    if (entry === undefined || !isProcessAlive(entry.pid)) {
      try {
        unlinkSync(file)
      } catch {
        /* somebody else is pruning too */
      }
      continue
    }
    if (id !== excludeWindowId) live.push({ id, entry })
  }
  return live
}

function terminateOnce(pid: number, force: boolean): boolean {
  try {
    if (isWindows) {
      // Tree kill: the harness can leave grandchildren behind, and an orphaned
      // grandchild still holds the model and the port.
      //
      // Windows gets no polite version. `taskkill` without `/F` posts a
      // close message to a window, and a console host has none, so the polite
      // attempt just burns the timeout and forces anyway. Gracefulness lives in
      // the drain that runs before this call: by the time we terminate, the
      // in-flight requests are already finished or reported as cut.
      const args = ['/pid', String(pid), '/T', '/F']
      return spawnSyncTaskkill(args) === 0
    }
    process.kill(pid, force ? 'SIGKILL' : 'SIGTERM')
    return true
  } catch {
    return false
  }
}

function spawnSyncTaskkill(args: string[]): number {
  // taskkill is a system .exe (not a .cmd shim), so it spawns without a shell.
  try {
    return spawnSync('taskkill.exe', args, { windowsHide: true }).status ?? 1
  } catch {
    return 1
  }
}

/** Await a best-effort helper process: resolves on close, kills at the timeout, never rejects. */
function waitForProcess(child: ChildProcess, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {
        /* already gone */
      }
      resolve()
    }, timeoutMs)
    timer.unref?.()
    child.once('close', () => {
      clearTimeout(timer)
      resolve()
    })
    child.once('error', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

/** A live process that names the harness home, with the image it really runs. */
export type HarnessProcess = { pid: number; name: string }

/**
 * The processes whose command line names this DSH_HOME, each with its image name.
 *
 * The pid record cannot answer the question "is anything running under this
 * home". It names one launcher; it is deliberately cleared BEFORE the kill that
 * launcher authorises; and dsh servers and session processes detach from the
 * launcher, so a home can be full of live processes no record mentions. Windows
 * then denies deleting the folder while an uninstall stands there insisting
 * nothing runs. That question needs the process table, not the record.
 *
 * Two limits, both measured on this OS rather than assumed. A command-line match
 * also catches any program merely handed this path as an argument, so a hit is a
 * candidate and not a verdict - which is exactly why the image name travels with
 * the pid instead of the caller guessing "harness process". And a process parked
 * INSIDE the folder blocks the delete while staying invisible here, because a
 * working directory never appears in a command line and Windows exposes none
 * without native calls.
 *
 * Best effort, like the sweep built on it: an unparseable home, a missing tool,
 * or a hung query all answer "nothing found", because a caller that cannot see
 * the holders must never be allowed to conclude they are gone.
 */
export async function findHarnessProcesses(dshHome: string): Promise<HarnessProcess[]> {
  // The home no longer travels inside a command line (see the Windows query
  // below), so a username carrying an apostrophe or any non-ASCII character gets a
  // real scan again. The old character class made this query AND the detached
  // sweep answer "nothing names that folder" for those users, which is a lie with
  // teeth: the zombie sweep silently did nothing on every restart.
  // The floor stays because an empty pattern is not "no match": a zero-length
  // substring is contained in every command line, and a scan that answered "every
  // node process on this machine" would hand an uninstall a kill list.
  if (dshHome.length < 4 || /[\u0000\r\n]/.test(dshHome)) return []
  // One door for every query here: best effort means a missing tool or a hung
  // helper answers "no lines", never an exception and never a wait.
  const lines = async (file: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string[]> => {
    const text = await new Promise<string>((resolve) => {
      let child: ReturnType<typeof spawn>
      try {
        child = spawn(file, args, { windowsHide: true, ...(env ? { env } : {}) })
      } catch {
        resolve('')
        return
      }
      let out = ''
      child.stdout?.on('data', (chunk: Buffer) => {
        out += chunk.toString()
      })
      child.on('error', () => {
        out = ''
      })
      // The helper owns the timeout and the kill, exactly as the sweep had it.
      void waitForProcess(child, 20_000).then(() => resolve(out))
    })
    return text.split(/[\r\n]+/).map((line) => line.trim()).filter(Boolean)
  }
  const found: HarnessProcess[] = []
  if (isWindows) {
    // `pid|name` per match: the CIM filter is already scoped to processes that
    // can only be ours, and the name is what lets a caller show a person WHAT it
    // found. Not just `node.exe`: since 0.3.0-rc.2 Computer Use is on by default
    // and its helper is `dsh-cua-windows.exe`, so a node-only filter reports
    // "nothing names that folder" while a helper still holds a file in it and the
    // uninstall's delete answers EPERM. Anything whose command line quotes THIS
    // home and whose image is node or a `dsh-*` helper is ours by construction;
    // a stranger's process does not run out of our globalStorage tree.
    for (const row of await lines('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '$h = $env:VLLMC_DSH_HOME; Get-CimInstance Win32_Process -Filter "Name=\'node.exe\' OR Name LIKE \'dsh-%.exe\'" | Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($h, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 } | ForEach-Object { "$($_.ProcessId)|$($_.Name)" }',
    ], { ...process.env, VLLMC_DSH_HOME: dshHome })) {
      const [pid, name] = row.split('|')
      found.push({ pid: Number.parseInt(pid ?? '', 10), name: (name ?? '').trim() })
    }
  } else {
    // Escape ERE metacharacters and scope to `node` so pgrep never matches on
    // regex characters in the path or reports processes merely viewing logs.
    const pids = (await lines('pgrep', ['-f', `node .*${dshHome.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`]))
      .map((row) => Number.parseInt(row, 10))
      .filter((pid) => Number.isFinite(pid) && pid > 0)
    const names = new Map<number, string>()
    if (pids.length) {
      for (const row of await lines('ps', ['-o', 'pid=,comm=', '-p', pids.join(',')])) {
        const [rawPid, ...rest] = row.split(/\s+/)
        const pid = Number.parseInt(rawPid ?? '', 10)
        if (Number.isFinite(pid) && pid > 0) names.set(pid, rest.join(' ').trim())
      }
    }
    for (const pid of pids) found.push({ pid, name: names.get(pid) ?? '' })
  }
  // Deduplicated, and never the caller's own process: on POSIX the extension host
  // is a node process too, and a self-match would have an uninstall kill its host.
  const unique = new Map<number, HarnessProcess>()
  for (const proc of found) {
    if (proc.pid > 0 && proc.pid !== process.pid) unique.set(proc.pid, proc)
  }
  return [...unique.values()]
}

/**
 * Kill every leftover process whose command line references this DSH_HOME.
 *
 * dsh server and session processes detach from the launcher, so a launcher
 * tree kill can leave them holding the model, the port, and the PREVIOUS
 * plugin build (observed: nine survivors across restart cycles, serving a
 * stale composition after the vendor tree was updated). Called after the
 * owned pid is gone: nothing under this home should live. Best effort: a
 * failed sweep never fails the stop. Awaited async: the CIM scan is a full
 * process-table query and must not run synchronously on the extension host.
 */
export async function sweepDetachedHarnesses(dshHome: string): Promise<void> {
  const pids = (await findHarnessProcesses(dshHome)).map((proc) => proc.pid)
  if (!pids.length) return
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // Already gone: the next query will not list it either.
    }
  }
  // A kill is a request, not a completion. Windows marks the process for death and
  // drops its handles afterwards, so a caller that deletes the harness home the
  // instant this returns can still meet EPERM from a corpse. Wait for the pids,
  // bounded: a process this window cannot kill must make the sweep slow, never
  // make it stall, and `removeTree`'s own retries carry that case from here.
  const deadline = Date.now() + 5_000
  while (Date.now() < deadline && pids.some((pid) => isProcessAlive(pid))) {
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
}

/**
 * What the pid file is telling us, without touching anything.
 *
 * Deliberately not a killer. The pid file is shared by every editor window, so
 * a live pid there usually means "another window is happily serving the same
 * harness", not "orphan". A window that killed live pids on activation would
 * make two windows kick each other's harness off the same port forever. And a
 * pid we did not spawn could have been recycled by an unrelated program at any
 * moment, which is how a bridge ends up terminating the user's browser.
 */
export type PidRecordState = { kind: 'none' } | { kind: 'stale'; pid: number } | { kind: 'live'; record: PidRecord }

export function classifyPidRecord(pidFile: string, log?: SupervisorLog): PidRecordState {
  const record = readPidRecord(pidFile)
  if (!record) {
    // Absent or unreadable: either way nothing may trust it, and leaving a
    // corrupt file behind would wedge every later start.
    clearPidRecord(pidFile)
    return { kind: 'none' }
  }
  if (!isProcessAlive(record.pid)) {
    log?.info(`clearing pid file of harness ${record.pid} that is no longer running`)
    clearPidRecord(pidFile)
    return { kind: 'stale', pid: record.pid }
  }
  return { kind: 'live', record }
}

/**
 * Positive identification of a live harness: only something answering on the
 * recorded port with an HTTP response is treated as ours. An `error` status is
 * still an answer; a refused connection or timeout is not.
 */
export async function probeHarness(url: string, timeoutMs = 1500): Promise<boolean> {
  if (!url) return false
  // The bridge only ever talks to a harness it launched, on loopback. A pid
  // record or stdout line naming any other host is a bug or a hostile dsh
  // build; probing it would hand a stranger our tokens and liveness.
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' || (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost')) return false
  } catch {
    return false
  }
  try {
    await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' })
    return true
  } catch {
    // A non-2xx answer arrives as a response, so anything thrown here is a
    // transport failure: nothing is listening there.
    return false
  }
}

/** `dsh web: http://127.0.0.1:58370/?token=<secret>` on stdout. Loopback
 * hosts only: a build announcing some other origin gets no URL, and the
 * start fails like the harness never reported one. */
const URL_LINE = /dsh web:\s*(http:\/\/(?:127\.0\.0\.1|localhost)(?::\d{1,5})?(?:\/\S*)?)/

/** dsh's own words for a composition that is not the one it was handed. */
const COMPOSITION_WARNING = /entries did not activate|is incompatible with dsh/

/** The token authenticates the harness UI, so it never goes near a log. */
export function redactUrl(url: string): string {
  try {
    const parsed = new URL(url)
    return parsed.search ? `${parsed.origin}${parsed.pathname}<redacted query>` : url
  } catch {
    return '<unparseable url>'
  }
}

/**
 * A dead boot's output is the only answer to "exited before reporting a URL",
 * and opening the same file with 'w' erased it: every retry destroyed the
 * evidence the failure message had just promised (measured 2026-12-20, when a
 * failed restart left nothing behind but one line in the log panel). Rename
 * the previous boot's log aside before a new spawn truncates it. Best effort:
 * a survivor still holding the file keeps the old behavior - a fresh
 * truncation.
 */
function rotateBootLog(file: string): void {
  try {
    renameSync(file, `${file}.prev`)
  } catch {
    /* no previous boot, or something still holds it open */
  }
}

/**
 * Marks the one boot failure a second attempt can honestly fix: the child
 * died before ever announcing a URL. A boot that hangs instead (the URL
 * timeout path) is not this, and retrying a 120 s hang would only double the
 * wait for an honest verdict.
 */
interface EarlyBootExitError extends Error {
  readonly earlyBootExit: true
}

function isEarlyBootExitError(err: unknown): err is EarlyBootExitError {
  return err instanceof Error && (err as Partial<EarlyBootExitError>).earlyBootExit === true
}

export interface SupervisorOptions {
  binPath: string
  dshHome: string
  profile: string
  pidFile: string
  activeDir: string
  /**
   * Exact dsh version, or a reader of it. A thunk lets a settings edit take
   * effect on the next restart without rebuilding the supervisor, and the pid
   * record then states the version the harness was actually launched with.
   */
  dshVersion: string | (() => string)
  log: SupervisorLog
  /**
   * One line the harness said about its own composition that a user can act on: a
   * plugin that refuses to load, or profile rows that no longer activate. Fired at
   * most once per boot, because a boot that repeats the warning should repeat it in
   * the log and not in the window.
   */
  onCompositionWarning?(line: string): void
  /** Fired when the process exits without `stop()` having been called. */
  onUnexpectedExit?(info: { code: number | null; signal: string | null }): void
  urlTimeoutMs?: number
  nodePath?: string
  env?: Record<string, string> | (() => Record<string, string>)
  /** Process sweep for this home; injectable so tests never touch the process table. */
  sweep?: (dshHome: string) => void | Promise<void>
}

export class Supervisor {
  private child: ChildProcess | undefined
  /**
   * `{ code, signal, owned }`: `owned` is whether the pid record still named
   * this child at the moment the exit handler unlinked it. The crash witness
   * below needs that fact, and only the unlinker can know it: anyone reading
   * the file afterwards sees only the hole the handler left.
   */
  private exitPromise: Promise<{ code: number | null; signal: string | null; owned: boolean }> | undefined
  private stopping = false
  private adoptedPid: number | undefined
  private tail = ''
  private stopTailing: (() => void) | undefined

  constructor(private readonly opts: SupervisorOptions) {}

  get running(): boolean {
    if (this.child) return this.child.exitCode === null && !this.child.killed
    return this.adoptedPid !== undefined && isProcessAlive(this.adoptedPid)
  }

  /** True when this window borrowed another window's harness instead of spawning one. */
  get adopted(): boolean {
    return this.child === undefined && this.adoptedPid !== undefined
  }

  url: string | undefined

  /**
   * Take over a harness another window announced. The caller has already proven
   * it is alive by probing its URL, which is as close to positive process
   * identity as a shared pid file ever gets.
   */
  adopt(record: PidRecord): void {
    if (this.child) throw new Error('this supervisor already owns a harness process')
    this.adoptedPid = record.pid
    this.url = record.url || undefined
    this.opts.log.info(`reusing the harness already running as pid ${record.pid} from another window`)
  }

  /** Forget an adoption whose process turned out to be unreachable. */
  dropAdoption(): void {
    this.adoptedPid = undefined
    this.url = undefined
    clearPidRecord(this.opts.pidFile)
  }

  /**
   * Forget the harness this window holds WITHOUT touching it: no kill, no pid
   * clear, no sweep. Both owners use it. A borrowing window never spawned the
   * process, so sweeping the home would kill the owner's detached server just
   * because a borrower closed. The window that SPAWNED it uses this too, when it
   * is closing while another window is still listed: the harness is shared, and
   * shutting one window is not a shutdown order for somebody else's agent.
   *
   * Everything this window owned around the process goes: the state that
   * makes `running`/`adopted` claim a process this supervisor no longer answers
   * for. `stopping` is set so a later exit of a spawned child is a deliberate
   * handover, never the "exited on its own" alarm at a window that already left.
   */
  release(): void {
    this.stopping = true
    this.stopTailing?.()
    this.stopTailing = undefined
    this.child = undefined
    this.adoptedPid = undefined
    this.url = undefined
  }

  /**
   * The launcher path is only known once the runtime install has resolved it,
   * which can happen again after an upgrade, so it stays mutable rather than
   * being frozen into a supervisor built at activation.
   */
  setBinPath(binPath: string): void {
    if (this.running) throw new Error('cannot change the launcher while the harness is running')
    this.opts.binPath = binPath
  }

  /**
   * Boot the harness and resolve once it reports its URL. Rejects with the
   * captured stderr tail, which is the only diagnostic a user can act on.
   *
   * One automatic second attempt covers the boot that dies beside a dying
   * predecessor (observed 2026-12-20: a personality-triggered drained restart
   * spawned while the previous process family was still dying, its child
   * exited code 1 inside a second, and a manual Start a minute later booted
   * without complaint). The retry re-runs the pre-spawn sweep, so the second
   * attempt starts against an empty home, and the dead boot's output survives
   * under `.prev` names. A second early death rejects with that second boot's
   * tail; a hang (the timeout path) never retries - doubling a 120 s wait
   * would only delay the honest verdict.
   */
  async start(): Promise<string> {
    if (this.running && this.url) return this.url
    try {
      return await this.boot()
    } catch (err) {
      if (!isEarlyBootExitError(err) || this.stopping) throw err
      const o = this.opts
      o.log.warn(
        `the harness died as it booted; sweeping the home and starting it once more (the dead boot's output moves to ${path.join(o.dshHome, 'harness.stdout.log.prev')} and harness.stderr.log.prev)`,
      )
      return await this.boot()
    }
  }

  private async boot(): Promise<string> {
    const o = this.opts
    mkdirSync(o.dshHome, { recursive: true })
    // Reap before spawn, always: when this window decides to spawn, the pid
    // record is already gone (adopt path returns earlier), so anything still
    // running under this home is a detached survivor of a launcher the editor
    // killed on the last close or reload. Left alone it holds its port and
    // serves its stale composition forever (observed: nine survivors).
    await (o.sweep ?? sweepDetachedHarnesses)(o.dshHome)
    const node = o.nodePath ?? resolveHarnessNode()
    // ELECTRON_RUN_AS_NODE leaks in from the extension host's environment. It
    // is meaningless to a real node binary, and a harness must never inherit
    // the suggestion that it may behave like an editor helper process.
    const env: Record<string, string | undefined> = { ...process.env, DSH_HOME: o.dshHome, ...(typeof o.env === 'function' ? o.env() : o.env) }
    delete env.ELECTRON_RUN_AS_NODE
    // The active-request ledger survives the process that wrote it. A spawn
    // happens only when no harness lives, so every record still in the
    // directory belongs to a process that died mid-turn (reload, crash,
    // kill): ghosts that haunt the pill with phantom "running requests" and
    // make the next drain wait on dead pids forever. A fresh start starts
    // with an honest ledger.
    try {
      const ghosts = readdirSync(o.activeDir)
      if (ghosts.length > 0) {
        for (const ghost of ghosts) {
          try {
            unlinkSync(path.join(o.activeDir, ghost))
          } catch {
            /* vanished mid-delete or not a file: either way, not a live request */
          }
        }
        o.log.info(`cleared ${ghosts.length} stale active-request record(s) left by a dead harness`)
      }
    } catch {
      /* no active directory yet: nothing to inherit */
    }
    // Generated rows live in the profile's own cordis.patch.yml between
    // sentinel comments, so the harness boots with --profile and no --patch.
    //
    // Detached + file-backed stdio: one shared harness serves every open editor
    // window. Spawning with anonymous pipes or attached to the extension host
    // kills the harness the moment its spawning window closes (either VS Code's
    // host teardown takes the child tree with it, or the broken pipe hits EPIPE
    // on the next log line). Redirecting to log files and detaching lets the
    // process outlive the window that started it when `release()` hands it off.
    this.stopTailing?.()
    this.stopTailing = undefined
    const stdoutLog = path.join(o.dshHome, 'harness.stdout.log')
    const stderrLog = path.join(o.dshHome, 'harness.stderr.log')
    rotateBootLog(stdoutLog)
    rotateBootLog(stderrLog)
    const stdoutFd = openSync(stdoutLog, 'w')
    let stderrFd: number
    try {
      stderrFd = openSync(stderrLog, 'w')
    } catch (err) {
      closeSync(stdoutFd)
      throw err
    }
    let child: ChildProcess
    try {
      child = spawn(
        node,
        [o.binPath, '--profile', o.profile, '--no-open', '--port', '0'],
        {
          cwd: o.dshHome,
          env: env as NodeJS.ProcessEnv,
          stdio: ['ignore', stdoutFd, stderrFd],
          detached: true,
          windowsHide: true,
        },
      )
    } finally {
      closeSync(stdoutFd)
      closeSync(stderrFd)
    }
    child.unref()
    this.child = child
    this.stopping = false
    this.adoptedPid = undefined
    this.url = undefined
    this.tail = ''

    // Only clear the pid record while it still names THIS child. After a
    // forced stop the exit event can land after a replacement harness has
    // written a fresh record, and erasing that would blind the next window
    // to a live harness (and a spawn that never got a pid must not clear
    // whatever record another window legitimately owns). The answer doubles
    // as the crash witness below: once this unlink runs, the record can
    // never again tell anyone whose child it was.
    const clearOwnPidRecord = (): boolean => {
      const record = readPidRecord(o.pidFile)
      const owned = record !== undefined && child.pid !== undefined && record.pid === child.pid
      if (owned) clearPidRecord(o.pidFile)
      return owned
    }

    const exited = new Promise<{ code: number | null; signal: string | null; owned: boolean }>((resolve) => {
      // Only this generation's fields: after `release()` this window may own a
      // different child, and the old process dying afterwards must not blind it.
      const settle = (code: number | null, signal: string | null): void => {
        const owned = clearOwnPidRecord()
        if (this.child === child) {
          this.child = undefined
          this.url = undefined
        }
        resolve({ code, signal, owned })
      }
      child.on('exit', (code, signal) => settle(code, signal))
      child.on('error', () => settle(-1, 'spawn-error'))
    })
    this.exitPromise = exited

    if (child.pid === undefined) throw new Error('dsh process did not start (no pid)')
    const dshVersion = typeof o.dshVersion === 'function' ? o.dshVersion() : o.dshVersion
    writePidRecord(o.pidFile, { pid: child.pid, startedAt: new Date().toISOString(), profile: o.profile, dshVersion, url: '' })

    const urlFound = new Promise<string>((resolve, reject) => {
      // The timeout handle lives here so the URL that does arrive cancels it.
      let timer: NodeJS.Timeout | undefined
      const win = (url: string): void => {
        clearTimeout(timer)
        slowTailing()
        resolve(url)
      }
      const fail = (err: Error): void => {
        clearTimeout(timer)
        reject(err)
      }
      let compositionWarned = false
      const settle = (line: string, source: 'stdout' | 'stderr'): void => {
        this.tail = `${this.tail}${line}\n`.slice(-8000)
        // Mirror EVERY line at debug: launcher boot chatter, plugin activation
        // notes, and HMR events are the only window into a harness that is
        // alive but misbehaving, and they used to vanish unless the line
        // literally said "error". Gating is the channel level's job, not ours -
        // except on the URL line, whose query is the harness UI's bearer token.
        const mirrored = line.replace(URL_LINE, (_match, announced: string) => `dsh web: ${redactUrl(announced)}`)
        const mirror = mirrored.trim()
        if (mirror) o.log.debug?.(`[harness ${source}] ${mirror}`)
        const match = URL_LINE.exec(line)
        if (match?.[1]) {
          this.url = match[1]
          o.log.info(`harness listening at ${redactUrl(match[1])}`)
          win(match[1])
          return
        }
        if (source === 'stderr' && /\b(error|Error:)\b/.test(line)) o.log.warn(line.trim())
        // Two sentences dsh says when the composition it was handed is not the one
        // it expected, both measured in a real boot: `dsh: warning: 2 entries did
        // not activate` and `Plugin <x> is incompatible with dsh <version>`. Each
        // one is a plugin or a profile row the user has that silently does nothing,
        // which is exactly the case a version change produces and the log panel is
        // the only place it used to appear.
        if (source === 'stderr' && !compositionWarned && COMPOSITION_WARNING.test(line)) {
          compositionWarned = true
          o.onCompositionWarning?.(line.trim())
        }
      }
      const streamStates = {
        stdout: { file: stdoutLog, offset: 0, buffer: '', decoder: new StringDecoder('utf8') },
        stderr: { file: stderrLog, offset: 0, buffer: '', decoder: new StringDecoder('utf8') },
      }
      const chunkBuf = Buffer.allocUnsafe(4096)
      const drainStream = (source: 'stdout' | 'stderr', flush: boolean): void => {
        const s = streamStates[source]
        let fd: number | undefined
        try {
          if (statSync(s.file).size > s.offset) {
            fd = openSync(s.file, 'r')
            for (;;) {
              const bytes = readSync(fd, chunkBuf, 0, chunkBuf.length, s.offset)
              if (bytes <= 0) break
              s.offset += bytes
              s.buffer += s.decoder.write(chunkBuf.subarray(0, bytes))
            }
          }
        } catch {
          /* log file vanished or temporarily busy: retry on next tick */
        } finally {
          if (fd !== undefined) {
            try {
              closeSync(fd)
            } catch {
              /* ignore */
            }
          }
        }
        if (flush) s.buffer += s.decoder.end()
        const lines = s.buffer.split('\n')
        s.buffer = flush ? '' : (lines.pop() ?? '')
        for (const line of lines) {
          const clean = line.replace(/\r$/, '')
          if (clean || !flush) settle(clean, source)
        }
      }
      const drainLogs = (flush = false): void => {
        drainStream('stdout', flush)
        drainStream('stderr', flush)
      }
      let poll: NodeJS.Timeout | undefined = setInterval(() => drainLogs(false), 50)
      poll.unref?.()
      const stopTailing = (): void => {
        if (poll !== undefined) {
          clearInterval(poll)
          poll = undefined
        }
      }
      const slowTailing = (): void => {
        if (poll === undefined) return
        clearInterval(poll)
        poll = setInterval(() => drainLogs(false), 500)
        poll.unref?.()
      }
      this.stopTailing = stopTailing
      drainLogs(false)
      void exited.then((info) => {
        // The URL line can be the last bytes ever written, with no trailing
        // newline to trigger the split: flush the held log buffers before
        // declaring failure, or a harness that announced itself correctly
        // dies as "exited before reporting a URL".
        stopTailing()
        if (this.stopTailing === stopTailing) this.stopTailing = undefined
        drainLogs(true)
        if (!this.url) {
          // Named files, not just the tail: the tail is 1500 characters of a
          // merged stream and the reason a boot dies routinely sits above the
          // cut. The retry below preserves this boot's output under .prev.
          fail(
            Object.assign(
              new Error(
                `harness exited before reporting a URL (code ${info.code}, signal ${info.signal})\n${this.tail.slice(-1500)}\nfull output: ${stdoutLog} / ${stderrLog}`,
              ),
              { earlyBootExit: true as const },
            ),
          )
        }
      })
      timer = setTimeout(
        () => {
          stopTailing()
          if (this.stopTailing === stopTailing) this.stopTailing = undefined
          fail(new Error(`harness did not report a URL within ${o.urlTimeoutMs ?? 120_000} ms\n${this.tail.slice(-1500)}`))
          // Silent and alive is the worst ending: this window has nothing to
          // show, and the next one refuses to spawn because the record names a
          // live pid whose `url` is empty. End it and drop the record.
          if (child.pid !== undefined) terminateOnce(child.pid, true)
          clearOwnPidRecord()
        },
        o.urlTimeoutMs ?? 120_000,
      )
      timer.unref?.()
    })

    const url = await urlFound
    // Second half of the record: the URL only exists once dsh announces it, and
    // it is what lets the next window adopt this harness instead of replacing it.
    writePidRecord(o.pidFile, { pid: child.pid, startedAt: new Date().toISOString(), profile: o.profile, dshVersion, url })
    // A process that dies right after announcing itself must be reported, not
    // shown as a healthy status bar.
    void exited.then((info) => {
      if (this.stopping || info.code === 0) return
      // Another window's Stop clears (or replaces) the pid record while our
      // child dies: that exit is deliberate, and screaming "exited on its
      // own" at the owning window is a lie. A real crash leaves the record
      // naming our pid, so the warning keeps its teeth. The verdict was taken
      // inside the exit handler, before its own unlink: re-reading the file
      // here would find the hole we just dug and mute every genuine crash.
      if (!info.owned) {
        o.log.info('harness exited after the pid record moved on; treating it as a deliberate stop from another window')
        return
      }
      o.onUnexpectedExit?.({ code: info.code, signal: info.signal })
    })
    return url
  }

  /**
   * Stop the harness, optionally waiting for in-flight requests first. The
   * caller must surface an undrained stop: silently truncating a user's turn is
   * the failure mode this whole path exists to avoid.
   *
   * Ownership law: this stops the harness this window SPAWNED or the one it
   * ADOPTED (either on the user's explicit request, or on last-window teardown
   * after proving the pid record's URL still answers). A window that did
   * neither stops nothing it did not make — a live pid record names another
   * window's harness, and this call leaves the process, the record, and the
   * detached servers under this home running. Only `release()` belongs to a
   * window closing while other windows remain.
   */
  async stop(opts: { drainMs?: number } = {}): Promise<{ drained: boolean; remaining: number }> {
    const o = this.opts
    const drain = await drainActiveRequests(o.activeDir, opts.drainMs ?? 0)
    this.stopping = true
    const adopted = this.adoptedPid
    this.adoptedPid = undefined
    const child = this.child
    if (!child || child.exitCode !== null) {
      const fresh = readPidRecord(o.pidFile)
      if (adopted === undefined) {
        // Nothing was ever ours to stop: this window neither spawned a child nor
        // adopted a record. A LIVE record then belongs to another window, and
        // this call is a teardown, not an order — clearing the record or
        // sweeping this home would end a running agent and its detached servers
        // because a second window closed or reloaded (the second-window
        // shutdown bug: deactivate ran `stop()` unconditionally, and every
        // borrowing window killed the owner's harness on its way out).
        if (fresh !== undefined && isProcessAlive(fresh.pid)) {
          o.log.info(`another window owns the running harness (pid ${fresh.pid}); this window leaves it, its record, and its servers alone`)
          return drain
        }
        // No record, or its pid is dead: nothing lives under this home, and the
        // sweep below is the honest reap of detached survivors.
      } else if (fresh !== undefined && fresh.pid !== adopted) {
        // An adopted harness belongs to another window. Stopping it here is the
        // user's explicit request, and a tree kill is honest ONLY while the pid
        // record still names the very pid we adopted: minutes can pass between
        // adopt and Stop, the owner may have replaced the harness in that time,
        // and /F /T on a recycled pid is how unrelated processes die.
        o.log.info('the borrowed harness was already replaced by its owning window; leaving the replacement running')
        return drain
      }
      // Clear the record BEFORE the kill: the owning window's exit handler
      // reads it to tell a deliberate stop from a crash, and a record still
      // naming its child at exit time would scream a false alarm at it.
      clearPidRecord(o.pidFile)
      if (adopted !== undefined && isProcessAlive(adopted)) {
        terminateOnce(adopted, false)
        const deadline = Date.now() + 10_000
        while (Date.now() < deadline && isProcessAlive(adopted)) await new Promise((r) => setTimeout(r, 150))
        if (isProcessAlive(adopted)) {
          terminateOnce(adopted, true)
          o.log.warn('adopted harness did not exit within 10 s, forced')
        }
      }
      this.child = undefined
      this.url = undefined
      // The sweep may not burn a replacement harness either; the early return
      // above already covered the replaced case.
      await (o.sweep ?? sweepDetachedHarnesses)(o.dshHome)
      return drain
    }
    const pid = child.pid
    if (pid !== undefined) terminateOnce(pid, false)
    const exited = this.exitPromise ?? Promise.resolve({ code: 0, signal: null, owned: false })
    const timer = new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 10_000).unref?.())
    const result = await Promise.race([exited, timer])
    if (result === 'timeout') {
      if (pid !== undefined) terminateOnce(pid, true)
      o.log.warn('harness did not exit within 10 s, forced')
    }
    // Same ownership law as the adopted branch: while we drained, the record
    // may have come to name another window's replacement. Clearing or sweeping
    // it down would blind or kill it.
    const freshOwn = readPidRecord(o.pidFile)
    const ownsRecord = freshOwn === undefined || (pid !== undefined && freshOwn.pid === pid)
    if (ownsRecord) clearPidRecord(o.pidFile)
    this.stopTailing?.()
    this.stopTailing = undefined
    this.child = undefined
    this.url = undefined
    if (ownsRecord) await (o.sweep ?? sweepDetachedHarnesses)(o.dshHome)
    return drain
  }
}
