/**
 * "DeepSeek Harness: Clean Sessions" - the janitor for the transcripts the
 * harness's own UI cannot remove, and for the scratch they leave behind.
 *
 * dsh's session context menu stops at Archive, and Archive is a registry flag
 * that hides and freezes a session while keeping every byte. There is no delete
 * on the session controller, none on the sessions service face, and
 * `workspace/delete` deregisters a sidebar folder while its transcripts stay.
 * The only in-product removal until now was Uninstall Harness, which takes the
 * runtime, the profile and every session with it. This is the missing middle.
 *
 * What the command owns is the choice and the confirmation; the reading and the
 * deleting live in `sessionStore.ts`, which is pure node and testable. Four
 * rules carry over from the Copilot twin (`commands/cleanSessions.ts`) because
 * they are what a destructive command gets wrong:
 *
 * - nothing runs while the harness is up. A live session holds its own log
 *   open, and a subagent still working writes into a transcript that is about
 *   to be gone; the harness is one process shared by every window, so its pid
 *   record is the whole answer to "is it running". Stopping it is NOT: only the
 *   window that spawned or adopted the process owns it, so `canStopHere` says
 *   whether the stop button here means anything. A window that only borrowed
 *   the harness names the other window instead of firing a command that ignores
 *   an unowned harness and then reporting a stop that never happened.
 * - everything past the sessions the user named is opt-in by name: orphaned
 *   projection rows, the SHARED OS temp root, this extension's own harness
 *   recordings, the attachment store. Each earns its own row only when it
 *   actually has bytes on disk, and the one modal spells each of them out with
 *   counts, sizes and paths - including what will NOT be deleted and why.
 * - an empty selection never opens a destructive modal, and a selection that
 *   cannot remove anything says so instead of confirming nothing.
 * - the report tells what happened, not what was attempted: refused ids and
 *   failed paths are named, and freed bytes come from the sizes measured
 *   before the delete.
 *
 * Titles and subagent labels come from dsh's projection cache and appear only
 * in the picker: this command's log lines carry session ids, paths and byte
 * counts, never prompt-derived text (docs/harness.md ruling 9).
 */
import * as vscode from 'vscode'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  cleanHarnessTemp,
  deleteHarnessAttachments,
  deleteHarnessRecordings,
  deleteHarnessSessions,
  purgeOrphanSessionCaches,
  scanHarnessAttachments,
  scanHarnessRecordings,
  scanHarnessSessions,
  scanHarnessTemp,
  type HarnessAttachmentDeleteReport,
  type HarnessAttachmentInventory,
  type HarnessCachePurgeReport,
  type HarnessRecordingDeleteReport,
  type HarnessRecordingInventory,
  type HarnessSessionDeleteReport,
  type HarnessSessionInventory,
  type HarnessTempCleanReport,
  type HarnessTempInventory,
} from './sessionStore.js'
import { formatBytes } from './disk.js'
import { probeHarness, readPidRecord } from './supervisor.js'
import { isProcessAlive } from './ingest.js'
import { workspaceRecordingFile } from './promptCommands.js'
import { HARNESS_RECORDING_FILENAME } from './snapshot.js'
import { readCaptureConsent } from '../../core/index.js'
import type { BridgePaths } from './paths.js'

export interface HarnessSessionCommandDeps {
  paths: BridgePaths
  log: { info(message: string): void; warn(message: string): void; error(message: string): void }
  /** Whether this window spawned or adopted the running harness (and so `harness.stop` will actually stop it). */
  canStopHere?: () => boolean
  /** Override OS tmpdir for isolated testing; defaults to os.tmpdir(). */
  tempRoot?: string
  /** Loopback liveness probe for an unowned pid record (prevents recycled-PID lockout); defaults to `probeHarness`. */
  probeLive?: (url: string) => Promise<boolean>
}

/** What the janitor works on: one harness home, the temp root to sweep, and who may stop it. */
interface Janitor {
  paths: BridgePaths
  log: HarnessSessionCommandDeps['log']
  tempRoot: string
  canStopHere?: () => boolean
  probeLive: (url: string) => Promise<boolean>
}

/** Everything one scan learned, kept together so no row is quoted from a stale read. */
interface Leftovers {
  inventory: HarnessSessionInventory
  temp: HarnessTempInventory
  recordings: HarnessRecordingInventory
  attachments: HarnessAttachmentInventory
}

type SessionPick = vscode.QuickPickItem & {
  /** The session this row names. */
  id?: string
  /** The "every session" row. */
  all?: boolean
  /** The opt-in sidebar-registry tidy. */
  tidy?: boolean
  /** The opt-in purge of projection rows whose sessions are already gone. */
  orphanCaches?: boolean
  /** The opt-in OS temp sweep (file-diff scratch, dead-process logs, orphan spills). */
  temp?: boolean
  /** The opt-in delete of THIS extension's harness prompt recordings. */
  recordings?: boolean
  /** The opt-in attachment sweep, gated on zero remaining sessions. */
  attachments?: boolean
}

/** How long to let a stopped harness disappear for before saying it is stuck. */
const STOP_SETTLE_MS = 4000
const STOP_POLL_MS = 250

/** What one cleanup pass was asked to do, after the picker and the modal. */
interface Selection {
  ids: string[]
  tidy: boolean
  orphanCaches: boolean
  temp: boolean
  recordings: boolean
  attachments: boolean
  /** Sessions that still exist afterwards - the attachment gate and the honest modal both read it. */
  willRemain: number
}

/** What one cleanup pass actually ran. Absent means the user never opted into it. */
interface CleanupRun {
  sessions?: HarnessSessionDeleteReport
  caches?: HarnessCachePurgeReport
  temp?: HarnessTempCleanReport
  recordings?: HarnessRecordingDeleteReport
  attachments?: HarnessAttachmentDeleteReport
}

/**
 * Register the harness session janitor.
 * @param deps The harness home to clean, the channel to report to, and which
 *   window is allowed to stop the harness.
 */
export function registerHarnessSessionCommands(deps: HarnessSessionCommandDeps): vscode.Disposable[] {
  const janitor: Janitor = {
    paths: deps.paths,
    log: deps.log,
    tempRoot: deps.tempRoot ?? tmpdir(),
    ...(deps.canStopHere ? { canStopHere: deps.canStopHere } : {}),
    probeLive: deps.probeLive ?? probeHarness,
  }
  return [
    vscode.commands.registerCommand('vllm-copilot.harness.cleanSessions', async () => {
      try {
        await runCleanSessions(janitor)
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        janitor.log.error(`harness session cleanup failed: ${message}`)
        void vscode.window
          .showErrorMessage(`DeepSeek Harness: cleaning sessions failed: ${message}`, 'Show Log')
          .then(choice => {
            if (choice === 'Show Log') void vscode.commands.executeCommand('vllm-copilot.harness.showLogs')
          })
      }
    }),
  ]
}

async function runCleanSessions(janitor: Janitor): Promise<void> {
  if (!(await harnessStopped(janitor))) return
  const { paths, log } = janitor
  const recordingPath = workspaceRecordingFile()

  const scan = await withProgress('Scanning DeepSeek Harness sessions…', async () => ({
    inventory: scanHarnessSessions(paths.root),
    temp: scanHarnessTemp(paths.root, janitor.tempRoot),
    recordings: scanHarnessRecordings(paths.root, recordingPath),
    attachments: scanHarnessAttachments(paths.root),
  }))
  // Counts and byte sizes only: a scan summary that repeated dsh's cached titles
  // would put prompt-derived text into the Output channel (ruling 9).
  log.info(
    `harness session scan: ${scan.inventory.sessionCount} session(s) (${scan.inventory.subagentRunCount} subagent run(s)) `
    + `in ${scan.inventory.groups.length} folder(s), ${formatBytes(scan.inventory.totalBytes)}`
    + `${scan.inventory.dangling.length ? `, ${scan.inventory.dangling.length} sidebar entr(ies) without files` : ''}`
    + `${scan.inventory.unreadable.length ? `, ${scan.inventory.unreadable.length} unreadable folder(s)` : ''}; `
    + `orphan cache ${scan.inventory.orphanCaches.length} file(s)/${formatBytes(orphanBytes(scan))}; `
    + `temp ${scan.temp.totalCount} item(s)/${formatBytes(scan.temp.totalBytes)}; `
    + `harness recordings ${scan.recordings.totalCount} file(s)/${formatBytes(scan.recordings.totalBytes)}; `
    + `attachments ${scan.attachments.fileCount} file(s)/${formatBytes(scan.attachments.bytes)}`,
  )

  const nothingFound = scan.inventory.sessionCount === 0
    && scan.inventory.orphanCaches.length === 0
    && scan.temp.totalCount === 0
    && scan.recordings.totalCount === 0
    && scan.attachments.fileCount === 0
    && (!scan.inventory.registry?.usable || scan.inventory.dangling.length === 0)
  if (nothingFound) {
    void vscode.window.showInformationMessage(
      existsSync(scan.inventory.sessionsRoot)
        ? 'No DeepSeek Harness sessions or leftover data found.'
        : `No DeepSeek Harness sessions or leftover data: nothing under ${scan.inventory.sessionsRoot}.`,
      'OK',
    )
    return
  }

  const picked = await vscode.window.showQuickPick<SessionPick>(pickList(scan), {
    canPickMany: true,
    ignoreFocusOut: true,
    matchOnDescription: true,
    matchOnDetail: true,
    placeHolder: scan.inventory.sessionCount > 0
      ? `Select harness sessions to delete (${scan.inventory.sessionCount} total, ${formatBytes(scan.inventory.totalBytes)})`
      : 'Select the leftover DeepSeek Harness data to clean',
  })
  if (!picked?.length) return

  const ids = [...new Set(picked.some(row => row.all)
    ? scan.inventory.groups.flatMap(group => group.sessions.map(session => session.id))
    : picked.map(row => row.id).filter((id): id is string => typeof id === 'string'))]
  const selection: Selection = {
    ids,
    tidy: picked.some(row => row.tidy),
    orphanCaches: picked.some(row => row.orphanCaches),
    temp: picked.some(row => row.temp),
    recordings: picked.some(row => row.recordings),
    attachments: picked.some(row => row.attachments),
    willRemain: Math.max(0, scan.inventory.sessionCount - ids.length),
  }
  const hasAction = selection.ids.length > 0
    || selection.orphanCaches
    || selection.temp
    || selection.recordings
    || (selection.tidy && scan.inventory.dangling.length > 0)
    || (selection.attachments && selection.willRemain === 0)
  if (!hasAction) {
    // Same rule the Copilot twin follows: a destructive modal over a selection
    // that cannot delete anything teaches the user that the buttons mean nothing.
    void vscode.window.showInformationMessage(
      selection.attachments && selection.willRemain > 0
        ? 'Attachments are only deleted when every session is removed (dsh has no per-session attachment index). Select every session or delete remaining sessions first.'
        : 'Nothing selected that would delete anything - nothing was changed.',
      'OK',
    )
    return
  }
  if (!(await confirm(paths, scan, selection))) return

  // Re-check liveness right before touching disk: another window may have
  // started the harness while the user was reading the picker or the modal.
  if (await isHarnessLive(janitor)) {
    log.warn('harness started while the cleanup dialog was open; aborting before touching disk')
    void vscode.window.showWarningMessage(
      'The DeepSeek Harness started while the dialog was open. Nothing was deleted - stop it and run Clean Sessions again.',
      'OK',
    )
    return
  }

  const run = await withProgress(
    selection.ids.length > 0
      ? `Deleting ${selection.ids.length} DeepSeek Harness session(s)…`
      : 'Cleaning DeepSeek Harness leftovers…',
    async () => execute(janitor, recordingPath, selection),
  )
  report(selection.ids.length, run, log)
}

/** Run every opted-in category, in the order that keeps each later gate honest. */
function execute(
  janitor: Janitor,
  recordingPath: string | undefined,
  selection: Selection,
): CleanupRun {
  const { paths } = janitor
  const run: CleanupRun = {}
  // Sessions first: the attachment sweep re-scans the home and refuses while ANY
  // session survives, and the temp sweep calls a spill orphaned by this delete.
  if (selection.ids.length > 0 || selection.tidy) {
    run.sessions = deleteHarnessSessions(paths.root, selection.ids, {
      tidyRegistry: selection.tidy,
      tempRoot: janitor.tempRoot,
    })
  }
  if (selection.orphanCaches) run.caches = purgeOrphanSessionCaches(paths.root)
  if (selection.temp) run.temp = cleanHarnessTemp(paths.root, janitor.tempRoot)
  if (selection.recordings) run.recordings = deleteHarnessRecordings(paths.root, recordingPath)
  if (selection.attachments) run.attachments = deleteHarnessAttachments(paths.root)
  return run
}

/**
 * Positive check that the pid record names a live harness, not a recycled pid.
 * When this window spawned or adopted it (`canStopHere`), liveness is known;
 * otherwise probe the recorded loopback URL so a dead harness whose pid the OS
 * reused never locks out cleanup permanently (supervisor.ts liveness law).
 */
async function isHarnessLive(janitor: Janitor): Promise<boolean> {
  const { paths, log } = janitor
  const record = readPidRecord(paths.pid)
  if (!record || !isProcessAlive(record.pid)) return false
  if (janitor.canStopHere?.()) return true
  if (record.url) {
    const alive = await janitor.probeLive(record.url)
    if (!alive) {
      log.warn(`pid record names pid ${record.pid} but nothing answered on its loopback port; treating as stale`)
      return false
    }
  }
  return true
}

/**
 * Refuse to delete under a running harness, and offer the stop that fixes it.
 * Only the window that spawned or adopted the process can stop it, so a window
 * that merely sees a live pid record sends the user to the one that owns it,
 * instead of firing a command that ignores an unowned harness and then acting on
 * a stop that never happened.
 * @returns whether the command may touch the disk.
 */
async function harnessStopped(janitor: Janitor): Promise<boolean> {
  const { paths, log } = janitor
  if (!(await isHarnessLive(janitor))) return true
  if (janitor.canStopHere && !janitor.canStopHere()) {
    log.warn('harness is owned by another window; session cleanup stopped before touching disk')
    await vscode.window.showWarningMessage(
      'The DeepSeek Harness is running in another window.',
      {
        modal: true,
        detail: 'Stop it from that window first, then run Clean Sessions again. Nothing was changed.',
      },
    )
    return false
  }
  const choice = await vscode.window.showWarningMessage(
    'The DeepSeek Harness is still running.',
    {
      modal: true,
      detail:
        'A running session holds its own transcript open, and a subagent that is still working writes into a log that is about to be deleted.\n\n'
        + 'Stop the harness (in-flight requests drain first), then pick what to delete.',
    },
    'Stop Harness and Continue',
  )
  if (choice !== 'Stop Harness and Continue') return false
  await vscode.commands.executeCommand('vllm-copilot.harness.stop')
  const deadline = Date.now() + STOP_SETTLE_MS
  for (;;) {
    const record = readPidRecord(paths.pid)
    if (!record || !isProcessAlive(record.pid)) return true
    if (Date.now() >= deadline) break
    await new Promise(resolve => setTimeout(resolve, STOP_POLL_MS))
  }
  log.warn('harness still running after Stop; session cleanup stopped before touching disk')
  void vscode.window.showWarningMessage(
    'The harness is still stopping. Nothing was deleted - run Clean Sessions again once it is down.',
    'OK',
  )
  return false
}

async function withProgress<T>(title: string, task: () => T | Promise<T>): Promise<T> {
  return vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title },
    async () => task(),
  )
}

/** Projection rows of already-deleted sessions, sized. */
function orphanBytes(scan: Leftovers): number {
  return scan.inventory.orphanCaches.reduce((sum, row) => sum + row.bytes, 0)
}

/** Sessions grouped by project folder, with every leftover that really exists underneath. */
function pickList(scan: Leftovers): SessionPick[] {
  const { inventory, temp, recordings, attachments } = scan
  const picks: SessionPick[] = []
  for (const group of inventory.groups) {
    const label = group.workspaceTitle ?? group.workspacePath ?? group.dir
    picks.push({
      kind: vscode.QuickPickItemKind.Separator,
      label: `$(folder) ${label} — ${group.sessions.length} session(s), ${formatBytes(group.bytes)}`,
    })
    for (const session of group.sessions) {
      const flags = [
        session.subagent ? 'subagent run' : null,
        session.archived ? 'archived' : null,
        session.pinned ? 'pinned' : null,
        session.blank ? 'never prompted' : null,
        session.logs.length > 1 ? `${session.logs.length} log generations` : null,
      ].filter((flag): flag is string => flag !== null)
      const when = session.lastPromptAt || session.modifiedAt
        ? new Date(session.lastPromptAt ?? session.modifiedAt).toLocaleString((vscode.env as { language?: string }).language, { month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' })
        : 'never used'
      const title = session.subagent
        ? session.subagent.label ?? 'Subagent run'
        : session.title ?? (session.blank ? 'Untitled empty session' : 'Untitled session')
      picks.push({
        label: `${session.subagent ? '$(tools)' : '$(comment-discussion)'} ${title}`,
        description: `${formatBytes(session.bytes)} · ${when}${session.turns !== undefined ? ` · ${session.turns} turn(s)` : ''}${flags.length ? ` · ${flags.join(', ')}` : ''}`,
        detail: session.id,
        id: session.id,
      })
    }
  }
  if (inventory.sessionCount > 0) {
    picks.push({ kind: vscode.QuickPickItemKind.Separator, label: 'Everything (careful)' })
    picks.push({
      label: '$(trash) Every session in every folder',
      description: `All ${inventory.sessionCount} session(s), ${formatBytes(inventory.totalBytes)} — cannot be undone`,
      all: true,
    })
  }

  // A row appears only when there is something on disk to take: an offer that is
  // always there is an offer the user learns to tick without reading.
  const optional: SessionPick[] = []
  if (inventory.orphanCaches.length > 0) {
    optional.push({
      label: '$(history) Orphaned projection-cache files',
      description: `${inventory.orphanCaches.length} file(s), ${formatBytes(orphanBytes(scan))} — plaintext snippets left by already-deleted sessions`,
      orphanCaches: true,
    })
  }
  if (temp.totalCount > 0) {
    const parts = [
      temp.workspaceChanges.length > 0 ? `${temp.workspaceChanges.length} file-diff snapshot(s)` : null,
      temp.subprocessLogs.length > 0 ? `${temp.subprocessLogs.length} dead-process log dir(s)` : null,
      temp.orphanSpills.length > 0 ? `${temp.orphanSpills.length} orphaned tool spill(s)` : null,
    ].filter((part): part is string => part !== null)
    optional.push({
      label: '$(folder) Harness temp snapshots & logs',
      description: `${parts.join(', ')}, ${formatBytes(temp.totalBytes)}`,
      detail: `Shared OS temp (${temp.tempRoot}) — never touches ACL locks`,
      temp: true,
    })
  }
  if (recordings.totalCount > 0) {
    const parts = [
      recordings.workspaceFile
        ? `.vllm/${HARNESS_RECORDING_FILENAME}${recordings.workspaceFile.locked ? ' (locked)' : ''}`
        : null,
      recordings.legacyFiles.length > 0
        ? `${recordings.legacyFiles.length} legacy recording(s) in harness storage`
        : null,
    ].filter((part): part is string => part !== null)
    optional.push({
      label: '$(output) Harness prompt recording(s)',
      description: `${parts.join(' + ')}, ${formatBytes(recordings.totalBytes)}`,
      detail: 'Harness recordings only — Copilot\'s .vllm/system-messages.json is untouched',
      recordings: true,
    })
  }
  if (attachments.fileCount > 0) {
    optional.push({
      label: '$(file-media) Pasted images & uploaded files',
      description: `${attachments.fileCount} file(s), ${formatBytes(attachments.bytes)} — only deleted when 0 sessions remain`,
      attachments: true,
    })
  }
  if (inventory.registry?.usable && (inventory.sessionCount > 0 || inventory.dangling.length > 0)) {
    optional.push({
      label: '$(gear) Tidy the harness sidebar registry',
      description: inventory.dangling.length > 0
        ? `Drops the deleted ids, plus ${inventory.dangling.length} entr(ies) whose files are already gone`
        : 'Drops the deleted ids from the sidebar folder listings (dsh tolerates them either way)',
      tidy: true,
    })
  }
  if (optional.length > 0) {
    picks.push({ kind: vscode.QuickPickItemKind.Separator, label: 'Also clean (optional)' })
    picks.push(...optional)
  }
  return picks
}

/** The one destructive modal, spelled out over every category it is about to hit. */
async function confirm(
  paths: BridgePaths,
  scan: Leftovers,
  selection: Selection,
): Promise<boolean> {
  const { inventory, temp, recordings, attachments } = scan
  const lines: string[] = []

  const chosen = new Set(selection.ids)
  const perFolder = inventory.groups
    .map(group => ({ title: group.workspaceTitle ?? group.workspacePath ?? group.dir, sessions: group.sessions.filter(s => chosen.has(s.id)) }))
    .filter(group => group.sessions.length > 0)
  if (perFolder.length > 0) {
    for (const group of perFolder) {
      const groupBytes = group.sessions.reduce((sum, session) => sum + session.bytes, 0)
      lines.push(`${group.title}: ${group.sessions.length} session(s), ${formatBytes(groupBytes)}`)
    }
    const bytes = perFolder.reduce((sum, group) => sum + group.sessions.reduce((s, x) => s + x.bytes, 0), 0)
    const runs = perFolder.reduce((sum, group) => sum + group.sessions.filter(s => s.subagent).length, 0)
    lines.push(`Total: ${selection.ids.length} session(s), ${formatBytes(bytes)}${runs ? ` (of which ${runs} are subagent runs)` : ''}`)
    lines.push('Each session goes with its cached projection row and the tool scratch it spilled under the OS temp root.')
    lines.push('Subagent runs are separate logs: deleting a session does not delete its runs, and a run whose session is gone is only dead weight.')
    lines.push('')
  }

  if (selection.orphanCaches) {
    lines.push(`Orphaned projection-cache files: ${inventory.orphanCaches.length} file(s), ${formatBytes(orphanBytes(scan))} — derived rows of sessions that are already gone.`)
  }
  if (selection.temp) {
    const parts = [
      temp.workspaceChanges.length > 0 ? `${temp.workspaceChanges.length} dsh-workspace-changes-* file-diff snapshot(s)` : null,
      temp.subprocessLogs.length > 0 ? `${temp.subprocessLogs.length} dsh-subprocess-* dir(s) of dead processes` : null,
      temp.orphanSpills.length > 0 ? `${temp.orphanSpills.length} orphaned dsh-spill-* tool scratch(es)` : null,
    ].filter((part): part is string => part !== null)
    lines.push(`OS temp sweep: ${temp.totalCount} item(s), ${formatBytes(temp.totalBytes)}${parts.length ? ` — ${parts.join(', ')}` : ''}.`)
    lines.push(`It deletes nothing but those names under ${temp.tempRoot}; dsh-acl-* locks and other programs stay put.`)
    lines.push('OS temp is shared: close DeepSeek Harness in any other editor (VS Code, VSCodium, standalone dsh) before continuing.')
  }
  if (selection.recordings) {
    const workspaceFile = recordings.workspaceFile
    if (workspaceFile) lines.push(`Harness prompt recording: ${workspaceFile.path} (${formatBytes(workspaceFile.bytes)}).${workspaceFile.locked ? ' REFUSED unless its .lock file goes first.' : ''}`)
    if (recordings.legacyFiles.length > 0) {
      const legacyDir = path.dirname(recordings.legacyFiles[0].path)
      const named = recordings.legacyFiles.slice(0, 3).map(file => `${file.name} (${formatBytes(file.bytes)})`)
      const rest = recordings.legacyFiles.length - named.length
      lines.push(`Legacy harness recordings: ${recordings.legacyFiles.length} file(s), ${formatBytes(recordings.legacyFiles.reduce((sum, file) => sum + file.bytes, 0))} in ${legacyDir}${named.length ? ` — ${named.join(', ')}` : ''}${rest > 0 ? `, and ${rest} more` : ''}.`)
    }
    if (workspaceFile && readCaptureConsent(paths.captureFlag).enabled) {
      lines.push('Heads-up: harness prompt recording is currently ON — the next harness request will create a new .vllm/dsh-system-messages.json until you toggle it off.')
    }
  }
  if (selection.attachments) {
    lines.push(selection.willRemain === 0
      ? `Pasted images & uploaded files: ${attachments.fileCount} file(s), ${formatBytes(attachments.bytes)} — no session will still reference them.`
      : `Attachments will be KEPT because ${selection.willRemain} session(s) remain and may still reference them.`)
  }
  if (selection.tidy) {
    lines.push(inventory.dangling.length > 0
      ? `The sidebar registry is rewritten (atomically): the deleted ids and ${inventory.dangling.length} id(s) whose files are already gone are dropped from it.`
      : 'The sidebar registry is rewritten (atomically) with the deleted ids removed.')
  }
  if (selection.ids.length > 0 || selection.orphanCaches) {
    lines.push('')
  }
  lines.push('Dashboard usage totals, settings, personality files, Copilot\'s .vllm/system-messages.json, and any other editor install stay untouched.')

  const choice = await vscode.window.showWarningMessage(
    selection.ids.length > 0
      ? `Delete ${selection.ids.length} DeepSeek Harness session(s)?`
      : 'Clean DeepSeek Harness leftovers?',
    { modal: true, detail: lines.join('\n') },
    selection.ids.length > 0 ? `Delete ${selection.ids.length} session(s)` : 'Clean leftovers',
  )
  return choice !== undefined
}

/** Tell the log first, then the user: what went, what stayed, what was refused. */
function report(attempted: number, run: CleanupRun, log: HarnessSessionCommandDeps['log']): void {
  const parts: string[] = []
  const errors: string[] = []
  let freed = 0
  let categories = 0

  const sessions = run.sessions
  if (sessions) {
    categories++
    for (const removed of sessions.removed) log.info(`deleted harness session ${removed.id} (${formatBytes(removed.bytes)})`)
    for (const refused of sessions.refused) log.warn(`refused to delete harness session ${refused.id}: ${refused.reason}`)
    for (const failure of sessions.errors) log.error(`harness session delete failed at ${failure.path}: ${failure.message}`)
    if (sessions.registry?.error) log.error(`harness sidebar registry not tidied: ${sessions.registry.error}`)
    freed += sessions.freedBytes
    errors.push(...sessions.errors.map(failure => failure.path))
    if (attempted > 0) {
      parts.push(sessions.removed.length > 0
        ? `Deleted ${sessions.removed.length} of ${attempted} session(s), freed ${formatBytes(sessions.freedBytes)}`
          + `${sessions.cachesRemoved ? `, ${sessions.cachesRemoved} cached row(s)` : ''}`
          + `${sessions.spillsRemoved ? ` and ${sessions.spillsRemoved} spill dir(s)` : ''} with them.`
        : 'No harness session was deleted - see the Output channel.')
    }
    if (sessions.refused.length > 0) parts.push(`${sessions.refused.length} refused - see the Output channel.`)
    if (sessions.errors.length > 0) parts.push(`${sessions.errors.length} delete(s) failed - see the Output channel.`)
    if (sessions.registry?.error) parts.push(`Sidebar registry NOT tidied: ${sessions.registry.error}.`)
    else if (sessions.registry && sessions.registry.removedIds.length > 0) parts.push(`Sidebar registry: ${sessions.registry.removedIds.length} entr(ies) removed.`)
  }

  const caches = run.caches
  if (caches) {
    categories++
    freed += caches.freedBytes
    log.info(`orphaned projection-cache purge: ${caches.removed} file(s), ${formatBytes(caches.freedBytes)}`)
    for (const failure of caches.errors) log.error(`orphaned cache left alone at ${failure.path}: ${failure.message}`)
    errors.push(...caches.errors.map(failure => failure.path))
    parts.push(caches.removed > 0
      ? `Orphaned cache rows: ${caches.removed} removed, ${formatBytes(caches.freedBytes)}.`
      : 'Orphaned cache rows: nothing to remove.')
    if (caches.errors.length > 0) parts.push(`${caches.errors.length} cache file(s) left alone - see the Output channel.`)
  }

  const temp = run.temp
  if (temp) {
    categories++
    freed += temp.freedBytes
    log.info(`harness temp sweep: ${temp.removed.length} item(s), ${formatBytes(temp.freedBytes)}`)
    for (const skipped of temp.skipped) log.warn(`temp item left alone at ${skipped.path}: ${skipped.reason}`)
    for (const failure of temp.errors) log.error(`harness temp clean failed at ${failure.path}: ${failure.message}`)
    errors.push(...temp.errors.map(failure => failure.path))
    parts.push(temp.removed.length > 0
      ? `OS temp: ${temp.removed.length} item(s) removed, ${formatBytes(temp.freedBytes)}.`
      : 'OS temp: nothing qualified.')
    if (temp.skipped.length > 0) parts.push(`${temp.skipped.length} temp item(s) skipped - see the Output channel.`)
    if (temp.errors.length > 0) parts.push(`${temp.errors.length} temp clean(s) failed - see the Output channel.`)
  }

  const recordings = run.recordings
  if (recordings) {
    categories++
    freed += recordings.freedBytes
    log.info(`harness prompt recordings: ${recordings.removed.length} file(s) removed, ${formatBytes(recordings.freedBytes)}`)
    for (const refused of recordings.refused) log.warn(`recording refused at ${refused.path}: ${refused.reason}`)
    for (const failure of recordings.errors) log.error(`recording left alone at ${failure.path}: ${failure.message}`)
    errors.push(...recordings.errors.map(failure => failure.path))
    parts.push(recordings.removed.length > 0
      ? `Harness recordings: ${recordings.removed.length} file(s) removed, ${formatBytes(recordings.freedBytes)}.`
      : 'Harness recordings: nothing removed.')
    if (recordings.refused.length > 0) parts.push(`${recordings.refused.length} recording(s) refused (capture lock) - see the Output channel.`)
    if (recordings.errors.length > 0) parts.push(`${recordings.errors.length} recording(s) left alone - see the Output channel.`)
  }

  const attachments = run.attachments
  if (attachments) {
    categories++
    freed += attachments.freedBytes
    errors.push(...attachments.errors.map(failure => failure.path))
    if (attachments.refusedReason) {
      log.warn(`attachment sweep refused: ${attachments.refusedReason}`)
      parts.push(`Attachments KEPT: ${attachments.refusedReason}.`)
    } else {
      log.info(`attachment store swept: ${attachments.removedDirs.length} dir(s), ${formatBytes(attachments.freedBytes)}`)
      parts.push(attachments.removedDirs.length > 0
        ? `Attachments: ${attachments.removedDirs.length} store dir(s) removed, ${formatBytes(attachments.freedBytes)}.`
        : 'Attachments: the store was already empty.')
    }
    if (attachments.errors.length > 0) parts.push(`${attachments.errors.length} attachment dir(s) not removed - see the Output channel.`)
  }

  if (categories > 1 && freed > 0) parts.push(`Total freed: ${formatBytes(freed)}.`)
  if (parts.length === 0) parts.push('Nothing to change.')
  log.info(`harness session cleanup result: ${parts.join(' ')}`)
  const detail = errors.length > 0 ? `${errors.length} path(s) reported in the Output channel.` : ''
  void vscode.window
    .showInformationMessage([parts.join('\n\n'), detail].filter(Boolean).join('\n\n'), 'Show Log')
    .then(choice => {
      if (choice === 'Show Log') void vscode.commands.executeCommand('vllm-copilot.harness.showLogs')
    })
}
