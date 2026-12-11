/**
 * The harness session janitor at its REAL seams: the registered command handler
 * (not its helpers), the picker rows it offers, the one destructive modal it may
 * open, and the bytes it is - and is not - allowed to cut.
 *
 * Two clauses decide most of what is here. FIRST, isolation: every path is a
 * fixture - a `dsh-home` under a temp dir, and a temp root of its own, so a unit
 * run can never sweep the machine's real `%TEMP%` or a real harness storage. The
 * decoys that must survive (`dsh-acl-locks`, Copilot's own
 * `.vllm/system-messages.json`) are seeded in the same folders, because a sweep
 * that only ever meets its own targets proves nothing. SECOND, ownership: the
 * harness is one process shared by every window, and only the window that
 * spawned or adopted it can stop it, so a window that cannot says so and touches
 * nothing rather than firing a stop that would be ignored.
 *
 * Titles and subagent labels are prompt-derived, so they are seeded here as
 * canaries: the picker may show them, the Output channel must never (docs/
 * harness.md ruling 9).
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as vscode from 'vscode'
import { registerHarnessSessionCommands } from '../../src/vscode/harness/sessionCommands.js'
import { bridgePaths, type BridgePaths } from '../../src/vscode/harness/paths.js'
import { spillSessionDirName } from '../../src/vscode/harness/sessionStore.js'

/** Let a toast's click handler run: the log channel is written synchronously,
 *  but a `Show Log` button lands one macrotask after the command resolved. */
const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

const w = vscode.window as any
const c = vscode.commands as any

const originals = {
  showQuickPick: w.showQuickPick,
  showInformationMessage: w.showInformationMessage,
  showWarningMessage: w.showWarningMessage,
  showErrorMessage: w.showErrorMessage,
  executeCommand: c.executeCommand,
  workspaceFolders: (vscode.workspace as any).workspaceFolders,
}

// ── Prompt-derived canaries ────────────────────────────────────────────────
// They appear in the picker by design and must never reach a log line or a
// summary toast, so they are distinctive enough to spot in one line of output.
const TITLE_ONE = 'TITLE-canary fix the overlay'
const LABEL_RUN = 'LABEL-canary inspect the runtime'
const PROMPT_TEXT = 'PROMPT-canary the users hidden instructions'

/** A pid this machine is not handing out: signal 0 answers "no such process".
 *  Probed, not assumed - a test must not depend on which pids the OS is reusing. */
function deadPid(): number {
  for (const candidate of [123456, 4_000_123, 2_147_483_646]) {
    try {
      process.kill(candidate, 0)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EPERM') return candidate
    }
  }
  throw new Error('this machine has no unused pid to test the subprocess sweep with')
}

const DEAD_PID = deadPid()
const PROJECT = '--G-repo--'

let root: string
let paths: BridgePaths
let tempRoot: string
let workspace: string
let recordingFile: string
let copilotFile: string

let infos: string[]
let warnings: { message: string; options: any; items: string[] }[]
let errors: string[]
let logInfo: string[]
let logWarn: string[]
let logError: string[]
let executed: string[]
/** The buttons the picker was offered with, and the rows this "user" ticked. */
let quickPickOpened: boolean
let quickPickItems: any[]
let quickPickResult: ((items: any[]) => any[] | undefined) | undefined
/** What the one destructive modal answers: the button clicked, or nothing. */
let confirmChoice: string | undefined
/** Whether THIS window owns the running harness. undefined = not wired at all. */
let canStopHere: (() => boolean) | undefined
/** Loopback liveness probe; defaults to answering live in tests. */
let probeLive: (url: string) => Promise<boolean>

function log() {
  return {
    info: (m: string) => { logInfo.push(m) },
    warn: (m: string) => { logWarn.push(m) },
    error: (m: string) => { logError.push(m) },
  }
}

function register() {
  c._registrations.length = 0
  registerHarnessSessionCommands({
    paths,
    log: log(),
    tempRoot,
    ...(canStopHere ? { canStopHere } : {}),
    probeLive: url => probeLive(url),
  })
}

// ── dsh-shaped fixtures (the shapes scanHarnessSessions actually reads) ─────

/** Make the harness READ as running: a live pid record. `process.pid` is this
 *  vitest worker, so the record means alive by construction. */
function makeRunning(pid = process.pid): void {
  mkdirSync(path.dirname(paths.pid), { recursive: true })
  writeFileSync(paths.pid, JSON.stringify({ pid, startedAt: 'now', profile: 'p', dshVersion: 'v', url: 'http://127.0.0.1:1' }), 'utf8')
}

function sessionDir(id: string, bytes = 100): string {
  const dir = path.join(paths.root, 'sessions', PROJECT, id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), PROMPT_TEXT.repeat(Math.max(1, Math.ceil(bytes / PROMPT_TEXT.length))).slice(0, bytes))
  return dir
}

function cacheRow(id: string, rows: Record<string, unknown>): string {
  const dir = path.join(paths.root, 'storages', 'session_projcache', 'sessions')
  mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `${id}.json`)
  writeFileSync(file, JSON.stringify({
    unit: { name: 'session_projcache', version: 1 },
    record: { identity: { formatVersion: 4, cwd: 'G:\\repo' }, rows },
  }))
  return file
}

const titleRow = (value: string) => ({ title: { val: value } })
const metaRow = (lastPromptAt: number) => ({ sessionListMetadata: { val: { blank: false, lastPromptAt } } })
const subagentRow = (label: string) => ({ subagent: { val: { identity: { mode: 'continuable', label } } } })

function writeRegistry(sessionIds: string[], dangling: string[] = []): string {
  mkdirSync(path.join(paths.root, 'storages'), { recursive: true })
  const file = path.join(paths.root, 'storages', 'workspace.json')
  writeFileSync(file, JSON.stringify({
    unit: { name: 'workspace', version: 2 },
    global: { initialized: true, archivedSessionIds: dangling, pinnedSessionIds: [] },
    tables: { workspaces: { 'ws-1': { path: 'G:\\repo', title: 'repo', sessionIds, createdAt: 1 } } },
  }, null, 2))
  return file
}

function put(file: string, bytes = 10): string {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, 'x'.repeat(bytes))
  return file
}

/** Harness recordings: ours in `.vllm`, Copilot's beside it, a legacy one in the home. */
function seedRecordings({ locked = false }: { locked?: boolean } = {}): { harness: string; legacy: string } {
  const harness = put(recordingFile, 4)
  put(copilotFile, 21)
  const legacy = put(path.join(paths.vllmc, 'system-messages-999.json'), 6)
  if (locked) put(path.join(path.dirname(recordingFile), '.dsh-system-messages.json.lock'), 4)
  return { harness, legacy }
}

/** A store full of blocks the sessions reference by content hash. */
function seedAttachments(): string[] {
  return [
    put(path.join(paths.root, 'attachments', 'v1', 'objects', 'ab', 'abcdef'), 100),
    put(path.join(paths.root, 'cache', 'attachments', 'thumb.png'), 20),
  ]
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'vllmc-scmd-'))
  paths = bridgePaths(root)
  tempRoot = mkdtempSync(path.join(tmpdir(), 'vllmc-scmd-temp-'))
  workspace = mkdtempSync(path.join(tmpdir(), 'vllmc-scmd-ws-'))
  recordingFile = path.join(workspace, '.vllm', 'dsh-system-messages.json')
  copilotFile = path.join(workspace, '.vllm', 'system-messages.json')

  infos = []
  warnings = []
  errors = []
  logInfo = []
  logWarn = []
  logError = []
  executed = []
  quickPickOpened = false
  quickPickItems = []
  quickPickResult = undefined
  confirmChoice = undefined
  canStopHere = undefined
  probeLive = async () => true

  ;(vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: workspace } }]
  c._registrations.length = 0
  w.showQuickPick = async (items: any[]) => {
    quickPickOpened = true
    quickPickItems = items
    return quickPickResult ? quickPickResult(items) : undefined
  }
  w.showInformationMessage = async (m: string) => { infos.push(m); return undefined }
  w.showWarningMessage = async (m: string, options?: any, ...items: string[]) => {
    const opts = typeof options === 'string' ? undefined : options
    const buttons = typeof options === 'string' ? [options, ...items] : items
    warnings.push({ message: m, options: opts, items: buttons })
    return confirmChoice
  }
  w.showErrorMessage = async (m: string) => { errors.push(m); return undefined }
  c.executeCommand = async (command: string) => { executed.push(command); return undefined }
})

afterEach(() => {
  Object.assign(w, {
    showQuickPick: originals.showQuickPick,
    showInformationMessage: originals.showInformationMessage,
    showWarningMessage: originals.showWarningMessage,
    showErrorMessage: originals.showErrorMessage,
  })
  c.executeCommand = originals.executeCommand
  ;(vscode.workspace as any).workspaceFolders = originals.workspaceFolders
  for (const dir of [root, tempRoot, workspace]) rmSync(dir, { recursive: true, force: true })
})

describe('Clean Sessions under a running harness', () => {
  it('names the other window when this one cannot stop the harness, and deletes nothing', async () => {
    makeRunning()
    canStopHere = () => false
    const session = sessionDir('session-one', 120)
    register()

    await c._run('vllm-copilot.harness.cleanSessions')
    await settled()

    expect(errors).toEqual([])
    expect(warnings).toHaveLength(1)
    expect(warnings[0].message).toBe('The DeepSeek Harness is running in another window.')
    expect(warnings[0].options.modal).toBe(true)
    expect(warnings[0].options.detail).toContain('Stop it from that window first, then run Clean Sessions again. Nothing was changed.')
    // The stop a borrowing window fires is ignored by the supervisor, so the
    // honest answer is not to fire it at all.
    expect(executed).not.toContain('vllm-copilot.harness.stop')
    expect(quickPickOpened).toBe(false)
    expect(existsSync(session)).toBe(true)
    expect(logWarn.join('\n')).toContain('owned by another window')
  })

  it('still offers the draining stop to the window that does own it', async () => {
    makeRunning()
    canStopHere = () => true
    const session = sessionDir('session-one', 120)
    register()

    // The user declines this time: the command must stop before the picker.
    await c._run('vllm-copilot.harness.cleanSessions')
    await settled()

    expect(warnings).toHaveLength(1)
    expect(warnings[0].message).toBe('The DeepSeek Harness is still running.')
    expect(warnings[0].items).toEqual(['Stop Harness and Continue'])
    expect(executed).not.toContain('vllm-copilot.harness.stop')
    expect(quickPickOpened).toBe(false)
    expect(existsSync(session)).toBe(true)
  })

  it('treats a recycled pid whose loopback port does not answer as stale instead of locking out cleanup', async () => {
    makeRunning(process.pid)
    canStopHere = () => false
    probeLive = async () => false
    sessionDir('session-one', 120)
    register()
    quickPickResult = undefined // cancel at picker; reaching it proves no false lockout

    await c._run('vllm-copilot.harness.cleanSessions')
    await settled()

    expect(warnings).toEqual([])
    expect(quickPickOpened).toBe(true)
    expect(logWarn.join('\n')).toContain('treating as stale')
  })
})

describe('Clean Sessions over sessions and every leftover', () => {
  /** A whole home: two sessions (one a subagent run), one orphan cache row, a
   *  temp root with real scratch AND the ACL decoy, harness recordings beside
   *  Copilot's, and a full attachment store. */
  function seedEverything(): {
    sessions: string[]
    caches: string[]
    spill: string
    scratch: string
    subprocess: string
    acl: string
    recordings: { harness: string; legacy: string }
  } {
    writeRegistry(['session-one', 'session-run'], ['session-gone'])
    const sessions = [sessionDir('session-one', 300), sessionDir('session-run', 200)]
    const caches = [
      cacheRow('session-one', { ...titleRow(TITLE_ONE), ...metaRow(1_700_000_300_000), sessionStats: { val: { turns: 7 } } }),
      cacheRow('session-run', { ...subagentRow(LABEL_RUN), ...metaRow(1_700_000_200_000) }),
      // No directory answers to this row: derived data of a session already gone.
      cacheRow('session-gone', titleRow('TITLE-canary the deleted one')),
    ]
    const scratch = put(path.join(tempRoot, 'dsh-workspace-changes-123456', 'objects', 'ab', 'abcdef'), 40)
    put(path.join(tempRoot, 'dsh-workspace-changes-123456', 'captures', 'before.txt'), 20)
    const subprocess = put(path.join(tempRoot, 'dsh-subprocess-123456', `dsh-subprocess-${DEAD_PID}-1-0123456789ab-run.log`), 70)
    const spill = put(path.join(tempRoot, 'dsh-spill-aaaa11', spillSessionDirName('session-one'), 'blob.txt'), 400)
    const acl = put(path.join(tempRoot, 'dsh-acl-locks', 'a1b2c3d4e5f6a7b8.lock'), 5)
    const recordings = seedRecordings()
    seedAttachments()
    // Recording is ON, so the modal owes the user the "it comes back" heads-up.
    writeFileSync(paths.captureFlag, 'on')
    return { sessions, caches, spill, scratch, subprocess, acl, recordings }
  }

  it('deletes every opted-in category and keeps every decoy', async () => {
    const seeded = seedEverything()
    const copilotBefore = readFileSync(copilotFile, 'utf8')
    register()
    quickPickResult = items => items.filter((item: any) => item.all || item.orphanCaches || item.temp || item.recordings || item.attachments || item.tidy)
    confirmChoice = 'Delete 2 session(s)'

    await c._run('vllm-copilot.harness.cleanSessions')
    await settled()

    expect(errors).toEqual([])
    // The picker spelled the leftovers out rather than hiding them in a modal.
    const rows = (name: string) => quickPickItems.find((item: any) => item[name])
    expect(rows('temp').description).toContain('1 file-diff snapshot(s)')
    expect(rows('temp').description).toContain('1 dead-process log dir(s)')
    expect(rows('temp').detail).toContain(tempRoot)
    expect(rows('recordings').description).toContain('.vllm/dsh-system-messages.json')
    expect(rows('recordings').description).toContain('1 legacy recording(s) in harness storage')
    expect(rows('orphanCaches').description).toContain('plaintext snippets left by already-deleted sessions')
    expect(rows('attachments').description).toContain('only deleted when 0 sessions remain')

    // The one modal said the shared temp root is shared, promised the recording
    // would come back while recording is ON, and promised nothing else went.
    expect(warnings).toHaveLength(1)
    const detail: string = warnings[0].options.detail
    expect(warnings[0].message).toBe('Delete 2 DeepSeek Harness session(s)?')
    expect(detail).toContain('OS temp is shared: close DeepSeek Harness in any other editor')
    expect(detail).toContain('Heads-up: harness prompt recording is currently ON')
    expect(detail).toContain('Each session goes with its cached projection row')
    expect(detail).toContain('Pasted images & uploaded files: 2 file(s)')
    expect(detail).not.toContain('Attachments will be KEPT')
    expect(detail).toContain("Copilot's .vllm/system-messages.json, and any other editor install stay untouched")

    // Sessions and the rows derived from them.
    for (const dir of seeded.sessions) expect(existsSync(dir)).toBe(false)
    for (const row of seeded.caches) expect(existsSync(row)).toBe(false)
    // Temp: the qualified scratch went, the ACL lock never was in scope, and a
    // spill ROOT survives because a live process may own it.
    expect(existsSync(seeded.scratch)).toBe(false)
    expect(existsSync(seeded.subprocess)).toBe(false)
    expect(existsSync(seeded.spill)).toBe(false)
    expect(existsSync(path.join(tempRoot, 'dsh-spill-aaaa11'))).toBe(true)
    expect(existsSync(seeded.acl)).toBe(true)
    // Recordings: ours and the legacy one, never Copilot's file.
    expect(existsSync(seeded.recordings.harness)).toBe(false)
    expect(existsSync(seeded.recordings.legacy)).toBe(false)
    expect(readFileSync(copilotFile, 'utf8')).toBe(copilotBefore)
    // Attachments: with the last session gone the store goes, its parents stay.
    expect(existsSync(path.join(paths.root, 'attachments', 'v1', 'objects'))).toBe(false)
    expect(existsSync(path.join(paths.root, 'cache', 'attachments'))).toBe(false)
    expect(existsSync(path.join(paths.root, 'attachments', 'v1'))).toBe(true)

    // The sidebar tidy dropped every id, and kept the keys it never heard of.
    const registry = JSON.parse(readFileSync(path.join(paths.root, 'storages', 'workspace.json'), 'utf8'))
    expect(registry.unit).toEqual({ name: 'workspace', version: 2 })
    expect(registry.tables.workspaces['ws-1'].sessionIds).toEqual([])
    expect(registry.global.archivedSessionIds).toEqual([])

    const summary = infos.join('\n')
    expect(summary).toContain('Deleted 2 of 2 session(s)')
    expect(summary).toContain('2 cached row(s)')
    expect(summary).toContain('1 spill dir(s)')
    expect(summary).toContain('Orphaned cache rows: 1 removed')
    expect(summary).toContain('OS temp: 2 item(s) removed')
    expect(summary).toContain('Harness recordings: 2 file(s) removed')
    expect(summary).toContain('Attachments: 2 store dir(s) removed')
    expect(summary).toContain('Sidebar registry: 3 entr(ies) removed')
    expect(summary).toContain('Total freed:')
    expect(logError).toEqual([])
    expect(logWarn).toEqual([])
    expect(logInfo.join('\n')).toContain('deleted harness session session-one')
    // Ruling 9: titles, labels and transcript text stay out of the log and the
    // summary toast, whatever the picker showed.
    const spoken = [...logInfo, ...logWarn, ...logError, ...infos].join('\n')
    expect(spoken).not.toContain(TITLE_ONE)
    expect(spoken).not.toContain(LABEL_RUN)
    expect(spoken).not.toContain(PROMPT_TEXT)
  })

  it('deletes nothing when the one modal is refused, and says so without a second toast', async () => {
    const seeded = seedEverything()
    register()
    quickPickResult = items => items.filter((item: any) => item.all)
    confirmChoice = undefined // the user hit Escape

    await c._run('vllm-copilot.harness.cleanSessions')
    await settled()

    expect(warnings).toHaveLength(1)
    expect(infos).toEqual([])
    expect(executed).toEqual([])
    for (const dir of seeded.sessions) expect(existsSync(dir)).toBe(true)
    expect(existsSync(seeded.recordings.harness)).toBe(true)
  })

  it('aborts before touching disk if another window starts the harness while the dialog is open', async () => {
    const seeded = seedEverything()
    register()
    quickPickResult = (items) => {
      // Simulate another window starting the harness while the user was choosing.
      makeRunning(process.pid)
      return items.filter((item: any) => item.all)
    }
    confirmChoice = 'Delete 2 session(s)'

    await c._run('vllm-copilot.harness.cleanSessions')
    await settled()

    expect(warnings.some(warn => warn.message.includes('started while the dialog was open'))).toBe(true)
    expect(logWarn.join('\n')).toContain('started while the cleanup dialog was open')
    expect(infos).toEqual([])
    for (const dir of seeded.sessions) expect(existsSync(dir)).toBe(true)
    expect(existsSync(seeded.recordings.harness)).toBe(true)
  })
})

describe('Clean Sessions over leftovers that need no session delete', () => {
  it('refuses attachments while sessions remain without ever opening the modal', async () => {
    writeRegistry(['session-one'])
    const session = sessionDir('session-one', 100)
    const attachment = put(path.join(paths.root, 'attachments', 'v1', 'objects', 'ab', 'abcdef'), 100)
    register()
    quickPickResult = items => items.filter((item: any) => item.attachments)

    await c._run('vllm-copilot.harness.cleanSessions')
    await settled()

    expect(quickPickOpened).toBe(true)
    // A destructive modal over a selection that cannot delete anything is the
    // exact thing this command may never do.
    expect(warnings).toEqual([])
    expect(infos.join('\n')).toContain('Attachments are only deleted when every session is removed')
    expect(executed).toEqual([])
    expect(existsSync(attachment)).toBe(true)
    expect(existsSync(session)).toBe(true)
  })

  it('refuses a recording whose capture lock exists and leaves the file alone', async () => {
    const { harness, legacy } = seedRecordings({ locked: true })
    const copilotBefore = readFileSync(copilotFile, 'utf8')
    register()
    quickPickResult = items => items.filter((item: any) => item.recordings)
    confirmChoice = 'Clean leftovers'

    await c._run('vllm-copilot.harness.cleanSessions')
    await settled()

    expect(quickPickItems.find((item: any) => item.recordings).description).toContain('(locked)')
    expect(existsSync(harness)).toBe(true)
    // The lock refuses one file, not the category: the legacy recording still goes.
    expect(existsSync(legacy)).toBe(false)
    expect(readFileSync(copilotFile, 'utf8')).toBe(copilotBefore)
    expect(infos.join('\n')).toContain('1 recording(s) refused (capture lock)')
    expect(logWarn.join('\n')).toContain('recording refused at')
    expect(logWarn.join('\n')).toContain('capture lock file exists')
  })

  it('opens the picker for leftovers when no session is left to delete', async () => {
    const scratch = put(path.join(tempRoot, 'dsh-workspace-changes-123456', 'objects', 'ab', 'abcdef'), 40)
    put(recordingFile, 4)
    register()
    quickPickResult = undefined // cancelled

    await c._run('vllm-copilot.harness.cleanSessions')
    await settled()

    expect(errors).toEqual([])
    expect(quickPickOpened).toBe(true)
    expect(quickPickItems.filter((item: any) => item.id)).toEqual([])
    expect(quickPickItems.filter((item: any) => item.all)).toEqual([])
    expect(quickPickItems.some((item: any) => item.temp)).toBe(true)
    expect(quickPickItems.some((item: any) => item.recordings)).toBe(true)
    // Cancelling the picker is the end of it.
    expect(warnings).toEqual([])
    expect(existsSync(scratch)).toBe(true)
    expect(existsSync(recordingFile)).toBe(true)
  })

  it('says nothing was found - without a picker - when the home and temp root hold nothing', async () => {
    register()
    await c._run('vllm-copilot.harness.cleanSessions')
    await settled()

    expect(quickPickOpened).toBe(false)
    expect(infos).toHaveLength(1)
    expect(infos[0]).toContain(`No DeepSeek Harness sessions or leftover data: nothing under ${paths.root}`)
    expect(warnings).toEqual([])
    expect(errors).toEqual([])

    // A sessions root that exists simply reads as an empty one.
    mkdirSync(path.join(paths.root, 'sessions'), { recursive: true })
    infos = []
    await c._run('vllm-copilot.harness.cleanSessions')
    await settled()
    expect(quickPickOpened).toBe(false)
    expect(infos).toEqual(['No DeepSeek Harness sessions or leftover data found.'])
  })
})
