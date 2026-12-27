/**
 * The editor tools the harness sees through MCP: state, diagnostics,
 * open/diff, notify/ask, and a visible terminal runner. This is tool
 * implementation; `activate()` only wires the result into the control
 * server, which is why the module takes its disposables instead of a
 * context. Like `settings.ts`, this file touches the vscode API and is
 * therefore exercised on the extension-host rail, not in plain node.
 */
import * as vscode from 'vscode'
import * as path from 'node:path'
import type { McpTool } from './mcp.js'

export interface OpenFileRequest {
  path: string
  line?: number
  diff?: boolean
}

export interface OpenFileResult {
  ok: boolean
  path?: string
  error?: string
}

export interface EditorTools {
  /** Built lazily per tools/list and per call, so bodies always close over live editor state. */
  tools(): McpTool[]
  /** Open a file (or its Git working-tree diff) in this VS Code window for the user. */
  openFile(req: OpenFileRequest): Promise<OpenFileResult>
}

/** Trims tool output to a size a model context can swallow without revolt. */
function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n[... clipped, ${text.length - max} more characters]` : text
}

const TERMINAL_OUTPUT_LIMIT = 60_000
const TERMINAL_HEAD_LIMIT = 20_000
// Raw caps absorb control sequences, which stripping removes before formatting.
const TERMINAL_RAW_HEAD = 160_000
const TERMINAL_RAW_TAIL = 240_000
const SHELL_INTEGRATION_TIMEOUT =
  'the editor terminal did not attach shell integration within 10 s; ' +
  'verify terminal.integrated.shellIntegration.enabled is on and that your default shell supports it. ' +
  'After correcting it, close the "DSH Harness" terminal so the next call can start a fresh one.'

// OSC, CSI, DCS and the other string controls carry terminal styling and shell
// integration metadata, not command output. Their payloads are dropped whole;
// BEL, backspace and the remaining C0 controls are not model-readable text.
function stripTerminalControl(raw: string): string {
  let output = ''
  let index = 0
  const length = raw.length
  const skipCsi = (from: number): number => {
    let at = from
    while (at < length) {
      const code = raw.charCodeAt(at)
      if (code >= 0x40 && code <= 0x7e) return at + 1
      if (code === 0x0a || code === 0x0d || code === 0x1b) return at
      at++
    }
    return at
  }
  const skipString = (from: number, belTerminates: boolean): number => {
    let at = from
    while (at < length) {
      const code = raw.charCodeAt(at)
      if (belTerminates && code === 0x07) return at + 1
      if (code === 0x9c) return at + 1
      if (code === 0x1b && raw.charCodeAt(at + 1) === 0x5c) return at + 2
      if (code === 0x0a || code === 0x0d) return at
      at++
    }
    return at
  }
  while (index < length) {
    const code = raw.charCodeAt(index)
    if (code === 0x1b) {
      const next = raw.charCodeAt(index + 1)
      if (next === 0x5b) {
        index = skipCsi(index + 2)
        continue
      }
      if (next === 0x5d) {
        index = skipString(index + 2, true)
        continue
      }
      if (next === 0x50 || next === 0x58 || next === 0x5e || next === 0x5f) {
        index = skipString(index + 2, false)
        continue
      }
      index++
      while (index < length && raw.charCodeAt(index) >= 0x20 && raw.charCodeAt(index) <= 0x2f) index++
      if (index < length && raw.charCodeAt(index) >= 0x30 && raw.charCodeAt(index) <= 0x7e) index++
      continue
    }
    if (code === 0x9b) {
      index = skipCsi(index + 1)
      continue
    }
    if (code === 0x9d || code === 0x90 || code === 0x98 || code === 0x9e || code === 0x9f) {
      index = skipString(index + 1, code === 0x9d)
      continue
    }
    if (code === 0x0d) {
      if (raw.charCodeAt(index + 1) !== 0x0a) output += '\n'
      index++
      continue
    }
    if (code === 0x08) {
      if (output.length > 0 && !output.endsWith('\n')) output = output.slice(0, -1)
      index++
      continue
    }
    if (code === 0x09 || code === 0x0a || (code >= 0x20 && code !== 0x7f && !(code >= 0x80 && code <= 0x9f))) {
      output += raw[index]
    }
    index++
  }
  return output
}

function omissionMarker(count: number): string {
  return `\n[... ${count} characters omitted ...]\n`
}

/**
 * Accumulates terminal output in bounded memory, then returns readable text
 * with a bounded head and tail. Keeping the tail preserves build and test
 * failures, which arrive after a long prefix of logs.
 */
class BoundedTerminalOutput {
  private head = ''
  private tail = ''
  private total = 0

  append(chunk: string): void {
    if (!chunk) return
    this.total += chunk.length
    let rest = chunk
    if (this.head.length < TERMINAL_RAW_HEAD) {
      const take = Math.min(TERMINAL_RAW_HEAD - this.head.length, rest.length)
      this.head += rest.slice(0, take)
      rest = rest.slice(take)
    }
    if (!rest) return
    if (rest.length >= TERMINAL_RAW_TAIL) {
      this.tail = rest.slice(-TERMINAL_RAW_TAIL)
      return
    }
    this.tail += rest
    if (this.tail.length > TERMINAL_RAW_TAIL * 2) this.tail = this.tail.slice(-TERMINAL_RAW_TAIL)
  }

  text(): string {
    const rawTail = this.tail.length > TERMINAL_RAW_TAIL ? this.tail.slice(-TERMINAL_RAW_TAIL) : this.tail
    const omittedAtRead = Math.max(0, this.total - this.head.length - rawTail.length)
    let head = stripTerminalControl(this.head)
    let tail = stripTerminalControl(rawTail)
    if (omittedAtRead === 0) {
      const whole = head + tail
      if (whole.length <= TERMINAL_OUTPUT_LIMIT) return whole
      head = whole.slice(0, TERMINAL_HEAD_LIMIT)
      tail = whole.slice(TERMINAL_HEAD_LIMIT)
    }
    const reserve = omissionMarker(omittedAtRead + head.length + tail.length).length
    const available = TERMINAL_OUTPUT_LIMIT - reserve
    let keepHead = Math.min(head.length, TERMINAL_HEAD_LIMIT, Math.max(0, available))
    const tailBudget = Math.max(0, available - keepHead)
    const keepTail = Math.min(tail.length, tailBudget)
    const spare = tailBudget - keepTail
    if (spare > 0) keepHead = Math.min(head.length, keepHead + spare)
    const omitted = omittedAtRead + (head.length - keepHead) + (tail.length - keepTail)
    return head.slice(0, keepHead) + omissionMarker(omitted) + tail.slice(tail.length - keepTail)
  }
}

/**
 * Resolves when the turn that asked for a tool is cancelled, the same shape
 * `runInEditorTerminal` races on. A prompt already on screen cannot be recalled
 * from code (VS Code offers no API for it), so a cancelled turn settles the tool
 * and leaves the stale prompt to the user rather than holding the turn open for
 * an answer that would reach a dead socket.
 */
const CANCELLED = Symbol('cancelled')

function cancelled(signal: AbortSignal): Promise<typeof CANCELLED> {
  return new Promise<typeof CANCELLED>((resolve) => {
    if (signal.aborted) resolve(CANCELLED)
    else signal.addEventListener('abort', () => resolve(CANCELLED), { once: true })
  })
}

/** Resolves a model-supplied path against the first workspace folder. */
function resolveEditorPath(p: string): string {
  const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
  return path.isAbsolute(p) || !root ? p : path.resolve(root, p)
}

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  ts: 'typescript', tsx: 'typescriptreact', js: 'javascript', jsx: 'javascriptreact',
  json: 'json', md: 'markdown', py: 'python', rs: 'rust', go: 'go', css: 'css',
  html: 'html', yml: 'yaml', yaml: 'yaml', toml: 'toml', c: 'c', h: 'cpp',
  cc: 'cpp', hpp: 'cpp', java: 'java', cs: 'csharp', sh: 'shellscript', ps1: 'powershell',
}

interface TerminalResult {
  output: string
  exitCode: number | null
  timedOut: boolean
  closed: boolean
}

/** The one wording for a harness that hung up before its command could run. */
const CONTROL_CLOSED = 'the harness closed the control channel while waiting for the editor terminal'
const TERMINAL_CLOSED = Symbol('terminal closed')
const GRACE_EXPIRED = Symbol('shell execution end grace expired')

export interface EditorToolsDeps {
  disposables: vscode.Disposable[]
  /** View columns currently holding a visible DSH harness panel so files open beside DSH instead of covering it. */
  getHarnessViewColumns?: () => ReadonlySet<vscode.ViewColumn>
}

export interface TabGroupLike {
  readonly viewColumn: vscode.ViewColumn
  readonly activeTab?: { readonly label?: string; readonly input?: unknown }
  readonly tabs: readonly { readonly input?: unknown }[]
}

function sameFilePath(a: string, b: string): boolean {
  const na = path.resolve(a)
  const nb = path.resolve(b)
  return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb
}

function tabFilePath(tab: { readonly input?: unknown }): string | undefined {
  const input = tab.input as { uri?: { fsPath?: string }; modified?: { fsPath?: string } } | undefined
  if (typeof input?.uri?.fsPath === 'string') return input.uri.fsPath
  if (typeof input?.modified?.fsPath === 'string') return input.modified.fsPath
  return undefined
}

function isHarnessTabGroup(group: TabGroupLike, harnessColumns: ReadonlySet<vscode.ViewColumn>): boolean {
  if (harnessColumns.has(group.viewColumn)) return true
  const input = group.activeTab?.input as { viewType?: unknown } | undefined
  if (typeof input?.viewType === 'string' && (input.viewType.includes('vllm-copilot.harnessPanel') || input.viewType.includes('simpleBrowser'))) {
    return true
  }
  const label = group.activeTab?.label
  if (typeof label === 'string' && /^(DSH\b|DeepSeek Harness)/i.test(label) && !tabFilePath(group.activeTab ?? {})) {
    return true
  }
  return false
}

/**
 * Pick the editor column for opening a file from DSH so we never cover a visible
 * DSH panel:
 *   1. If the file is already open in a non-DSH group, reuse that group.
 *   2. If the active group is not showing DSH, use `ViewColumn.Active`.
 *   3. If another non-DSH group already exists, reuse it (no runaway splits).
 *   4. Otherwise split `ViewColumn.Beside` so DSH and the file sit side-by-side.
 */
export function pickFileOpenViewColumn(
  filePath: string,
  tabGroups: { readonly all: readonly TabGroupLike[]; readonly activeTabGroup?: TabGroupLike } | undefined,
  harnessColumns: ReadonlySet<vscode.ViewColumn>,
  viewColumns: { readonly Active: vscode.ViewColumn; readonly Beside: vscode.ViewColumn } = vscode.ViewColumn,
): vscode.ViewColumn {
  const all = tabGroups?.all ?? []
  const nonHarnessGroups = all.filter((g) => !isHarnessTabGroup(g, harnessColumns))

  for (const group of nonHarnessGroups) {
    if (group.tabs.some((tab) => {
      const p = tabFilePath(tab)
      return p !== undefined && sameFilePath(p, filePath)
    })) {
      return group.viewColumn
    }
  }

  const active = tabGroups?.activeTabGroup
  if (!active || !isHarnessTabGroup(active, harnessColumns)) {
    return viewColumns.Active
  }

  if (nonHarnessGroups.length > 0) {
    return nonHarnessGroups[0].viewColumn
  }
  return viewColumns.Beside
}

export function createEditorTools(deps: EditorToolsDeps): EditorTools {
  let harnessTerminal: vscode.Terminal | undefined
  let shellIntegrationTimedOutFor: vscode.Terminal | undefined
  // One shared VS Code terminal cannot execute two commands simultaneously:
  // serialize concurrent callers so parallel agents never interleave on it.
  let terminalQueue: Promise<void> = Promise.resolve()
  deps.disposables.push(
    vscode.window.onDidCloseTerminal((closed) => {
      if (closed === harnessTerminal) harnessTerminal = undefined
      if (closed === shellIntegrationTimedOutFor) shellIntegrationTimedOutFor = undefined
    }),
  )

  async function runInEditorTerminal(command: string, requestedTimeout: number | undefined, signal: AbortSignal): Promise<TerminalResult> {
    let terminalCloseSubscription: vscode.Disposable | undefined
    let endSubscription: vscode.Disposable | undefined
    const prev = terminalQueue
    let release!: () => void
    const ownTurn = new Promise<void>((resolve) => {
      release = resolve
    })
    // Chain invariant: a turn ends only at its own `release()`, so a caller that
    // aborts while queued still takes its turn rather than jumping the queue.
    terminalQueue = prev.then(() => ownTurn)
    try {
      // Wait our turn, but bail the moment the harness hangs up — even mid-queue,
      // so a caller nobody is waiting for any more never touches the terminal.
      // `prev` never rejects, and the listener comes off with the turn, so an
      // abort DURING the command stays the read loop's business below.
      await new Promise<void>((resolve, reject) => {
        const hangup = () => reject(new Error(CONTROL_CLOSED))
        signal.addEventListener('abort', hangup, { once: true })
        if (signal.aborted) return hangup()
        prev.then(() => {
          signal.removeEventListener('abort', hangup)
          resolve()
        })
      })
      if (!harnessTerminal || !vscode.window.terminals.includes(harnessTerminal)) {
        harnessTerminal = vscode.window.createTerminal({ name: 'DSH Harness' })
      }
      const terminal = harnessTerminal
      let shell = terminal.shellIntegration
      if (!shell && !signal.aborted) {
        if (shellIntegrationTimedOutFor === terminal) throw new Error(SHELL_INTEGRATION_TIMEOUT)
        // A freshly created terminal starts its shell asynchronously (~0.5-2 s
        // for PowerShell/bash to attach shell integration). Wait for the event
        // instead of failing every first call with an immediate retry error.
        shell = await new Promise<vscode.TerminalShellIntegration | undefined>((resolve) => {
          let settled = false
          const finish = (value: vscode.TerminalShellIntegration | undefined) => {
            if (settled) return
            settled = true
            clearTimeout(waitTimer)
            subChange.dispose()
            subClose.dispose()
            signal.removeEventListener('abort', onAbort)
            resolve(value)
          }
          const onAbort = () => finish(undefined)
          const subChange = vscode.window.onDidChangeTerminalShellIntegration((event) => {
            if (event.terminal === terminal) finish(event.shellIntegration)
          })
          const subClose = vscode.window.onDidCloseTerminal((closed) => {
            if (closed === terminal) finish(undefined)
          })
          signal.addEventListener('abort', onAbort, { once: true })
          const waitTimer = setTimeout(() => finish(terminal.shellIntegration), 10_000)
          // Re-check after subscribing in case shell integration attached synchronously.
          if (terminal.shellIntegration) finish(terminal.shellIntegration)
        })
      }
      // Hung up during the waits above: never run a command nobody awaits.
      if (signal.aborted) throw new Error(CONTROL_CLOSED)
      if (shell) shellIntegrationTimedOutFor = undefined
      if (!shell) {
        // One ten-second diagnosis per terminal. Repeating it on every call
        // cannot make an unsupported shell attach sooner.
        if (vscode.window.terminals.includes(terminal)) shellIntegrationTimedOutFor = terminal
        throw new Error(SHELL_INTEGRATION_TIMEOUT)
      }
      const execution = shell.executeCommand(command)
      // Do NOT call terminal.show(): even with preserveFocus=true, VS Code
      // switches the active terminal tab to "DSH Harness" (yanking keyboard
      // input when the user is working in another terminal) and pops the panel
      // open on every call. The "DSH Harness" terminal stays in the terminal
      // list for the user to inspect or interrupt whenever they want.
      const timeoutMs = requestedTimeout ?? 120_000
      const deadline = Date.now() + timeoutMs
      const terminalClosed = new Promise<typeof TERMINAL_CLOSED>((resolve) => {
        terminalCloseSubscription = vscode.window.onDidCloseTerminal((closed) => {
          if (closed === terminal) resolve(TERMINAL_CLOSED)
        })
      })
      // The exit code only exists on the end event (documented contract); the
      // read stream says nothing about it.
      const ended = new Promise<number | undefined>((resolve) => {
        const sub = vscode.window.onDidEndTerminalShellExecution((event) => {
          if (event.execution === execution) {
            resolve(event.exitCode)
            sub.dispose()
          }
        })
        endSubscription = sub
      })
      const iterator = execution.read()[Symbol.asyncIterator]()
      const output = new BoundedTerminalOutput()
      let timedOut = false
      let closed = false
      // The abort promise is built once for the whole command: registering a
      // listener per read iteration would pile up one permanent listener per
      // output chunk on a signal that outlives them all.
      let settleAborted: (value: 'aborted') => void = () => {}
      const aborted = new Promise<'aborted'>((resolve) => {
        settleAborted = resolve
      })
      signal.addEventListener('abort', () => settleAborted('aborted'), { once: true })
      if (signal.aborted) settleAborted('aborted')
      for (;;) {
        const remaining = deadline - Date.now()
        if (remaining <= 0) {
          timedOut = true
          break
        }
        let timer: ReturnType<typeof setTimeout> | undefined
        const next: IteratorResult<string> | 'timeout' | 'aborted' | typeof TERMINAL_CLOSED = await Promise.race([
          iterator.next(),
          new Promise<'timeout'>((resolve) => {
            timer = setTimeout(() => resolve('timeout'), remaining)
          }),
          aborted,
          terminalClosed,
        ]).finally(() => {
          // One live timer per command, not one orphan per chunk.
          if (timer) clearTimeout(timer)
        })
        if (next === 'timeout') {
          timedOut = true
          // No orphan listener, no dangling stream: an abandoned build command
          // must not leave this machinery attached to the terminal forever.
          endSubscription?.dispose()
          void iterator.return?.()
          break
        }
        if (next === 'aborted') {
          endSubscription?.dispose()
          void iterator.return?.()
          throw new Error('the harness closed the control channel while the command was still running')
        }
        if (next === TERMINAL_CLOSED) {
          closed = true
          endSubscription?.dispose()
          void iterator.return?.()
          break
        }
        if (next.done) break
        output.append(next.value)
      }
      let exitCode: number | null = null
      if (!timedOut && !closed) {
        // The end event trails the stream by a moment; a lost race means "no
        // exit code", which the tool reports honestly rather than guessing 0.
        let graceTimer: ReturnType<typeof setTimeout> | undefined
        const grace = await Promise.race([
          ended,
          terminalClosed,
          new Promise<typeof GRACE_EXPIRED>((resolve) => {
            graceTimer = setTimeout(() => resolve(GRACE_EXPIRED), 5000)
          }),
        ]).finally(() => {
          if (graceTimer) clearTimeout(graceTimer)
        })
        if (grace === TERMINAL_CLOSED) closed = true
        else if (grace !== GRACE_EXPIRED) exitCode = grace ?? null
      }
      // The resolve path disposes its own listener; this covers the lost race.
      endSubscription?.dispose()
      return { output: output.text(), exitCode: closed ? null : exitCode, timedOut, closed }
    } finally {
      terminalCloseSubscription?.dispose()
      endSubscription?.dispose()
      release()
    }
  }

  function targetColumnFor(filePath: string): vscode.ViewColumn {
    const harnessCols = deps.getHarnessViewColumns?.() ?? new Set<vscode.ViewColumn>()
    return pickFileOpenViewColumn(filePath, vscode.window.tabGroups, harnessCols)
  }

  async function openFileInEditor(rawPath: string, line?: number, viewColumn?: vscode.ViewColumn): Promise<string> {
    const trimmed = rawPath.trim()
    if (!trimmed || trimmed.includes('\0')) throw new Error('path is required')
    const file = resolveEditorPath(trimmed)
    const column = viewColumn ?? targetColumnFor(file)
    try {
      const doc = await vscode.workspace.openTextDocument(file)
      const shown = await vscode.window.showTextDocument(doc, { viewColumn: column, preview: false })
      if (typeof line === 'number' && Number.isFinite(line) && line >= 1) {
        const row = Math.min(Math.trunc(line) - 1, Math.max(doc.lineCount - 1, 0))
        const target = new vscode.Range(row, 0, row, 0)
        shown.revealRange(target, vscode.TextEditorRevealType.InCenterIfOutsideViewport)
        shown.selection = new vscode.Selection(target.start, target.start)
      }
      return doc.uri.fsPath
    } catch (textErr) {
      // Binary / media / custom-editor files fail openTextDocument; hand them
      // to VS Code's generic opener when no line jump was requested.
      if (typeof line === 'number' && Number.isFinite(line) && line >= 1) throw textErr
      await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(file), { viewColumn: column, preview: false })
      return file
    }
  }

  async function openFile(req: OpenFileRequest): Promise<OpenFileResult> {
    const trimmed = typeof req.path === 'string' ? req.path.trim() : ''
    if (!trimmed || trimmed.includes('\0')) return { ok: false, error: 'path is required' }
    const file = resolveEditorPath(trimmed)
    const column = targetColumnFor(file)
    try {
      if (req.diff === true) {
        // Focus/create the non-DSH editor column first so `git.openChange` opens
        // its diff tab beside DSH instead of covering the DSH panel.
        await openFileInEditor(file, req.line, column)
        try {
          await vscode.commands.executeCommand('git.openChange', vscode.Uri.file(file))
        } catch {
          // Not a git repo or no working-tree diff: file is already open beside DSH.
        }
        return { ok: true, path: file }
      }
      const opened = await openFileInEditor(file, req.line, column)
      return { ok: true, path: opened }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  return {
    openFile,
    tools: () => [
      {
        name: 'editor_state',
        description:
          'Report what the user has open in the editor right now: workspace folders, every visible tab, and the active file with its selection text. Call this before editing so work lands where the user is looking.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        run: async () => {
          const lines: string[] = []
          const folders = vscode.workspace.workspaceFolders ?? []
          lines.push(`workspace folders: ${folders.length ? folders.map((f) => f.uri.fsPath).join(' | ') : '(none: this window has no open folder)'}`)
          const tabs: string[] = []
          for (const group of vscode.window.tabGroups.all) {
            for (const tab of group.tabs) {
              const input = tab.input as { uri?: { fsPath?: string }; terminal?: { name?: string } } | undefined
              const where = input?.uri?.fsPath ?? (input?.terminal ? `terminal: ${input.terminal.name ?? 'unnamed'}` : tab.label ?? 'unknown tab')
              tabs.push(`${group.isActive && tab.isActive ? '* ' : '  '}${where}`)
            }
          }
          lines.push(tabs.length ? `open tabs (* = active):\n${tabs.join('\n')}` : 'open tabs: (none)')
          const editor = vscode.window.activeTextEditor
          if (editor) {
            const sel = editor.selection
            lines.push(`active: ${editor.document.uri.fsPath} (${editor.document.lineCount} lines, ${editor.document.languageId}, ${editor.document.isDirty ? 'unsaved changes' : 'saved'})`)
            if (!sel.isEmpty) lines.push(`selection L${sel.start.line + 1}-L${sel.end.line + 1}:\n${clip(editor.document.getText(sel), 4000)}`)
            else lines.push(`cursor at L${sel.active.line + 1}`)
          } else {
            lines.push('active: no text editor is focused')
          }
          return { text: lines.join('\n') }
        },
      },
      {
        name: 'editor_diagnostics',
        description:
          'Read the editor problem panel: the errors and warnings VS Code reports for one file or for the whole window. Call this after editing code; it is the same feedback the user sees in real time.',
        inputSchema: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'File to report on (absolute, or relative to the first workspace folder). Omit to summarize every file with recorded problems.' },
          },
          additionalProperties: false,
        },
        run: async (args) => {
          const severity = ['error', 'warning', 'info', 'hint']
          const format = (d: vscode.Diagnostic) =>
            `  L${d.range.start.line + 1} [${severity[d.severity] ?? 'unknown'}] ${d.message.split('\n')[0]}${d.source ? ` (${d.source})` : ''}`
          const file = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : undefined
          if (file) {
            const target = vscode.Uri.file(resolveEditorPath(file))
            const found = vscode.languages.getDiagnostics(target)
            return { text: found.length ? `${target.fsPath}:\n${found.map(format).join('\n')}` : `${target.fsPath}: no problems recorded.` }
          }
          const entries = vscode.languages.getDiagnostics().filter(([, list]) => list.length > 0)
          if (entries.length === 0) return { text: 'the problem panel is empty: no diagnostics recorded in this window.' }
          const errorsOf = (list: vscode.Diagnostic[]) => list.filter((d) => d.severity === vscode.DiagnosticSeverity.Error).length
          const files = entries
            .sort((a, b) => errorsOf(b[1]) - errorsOf(a[1]))
            .slice(0, 40)
            .map(([uri, list]) => `${uri.fsPath}: ${errorsOf(list)} error(s), ${list.length - errorsOf(list)} other\n${list.slice(0, 5).map(format).join('\n')}`)
          return { text: `${entries.length} file(s) carry diagnostics (first 40, error-heavy first):\n${files.join('\n')}` }
        },
      },
      {
        name: 'editor_open_file',
        description: 'Open a file in the editor and focus it, optionally jumping to a 1-based line. Use it after edits so the user sees what changed.',
        inputSchema: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'File to open (absolute, or relative to the first workspace folder).' },
            line: { type: 'number', description: '1-based line to reveal and place the cursor on.' },
          },
          required: ['path'],
          additionalProperties: false,
        },
        run: async (args) => {
          const raw = typeof args.path === 'string' ? args.path : ''
          const line = typeof args.line === 'number' && Number.isFinite(args.line) && args.line >= 1 ? args.line : undefined
          const opened = await openFileInEditor(raw, line)
          return { text: `opened ${opened} for the user.` }
        },
      },
      {
        name: 'editor_open_diff',
        description:
          'Show a diff editor: the content you provide on the left, the file as it is on disk on the right. Use it before overwriting a file you did not read in full, so the human sees the change instead of discovering it.',
        inputSchema: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'File on disk (right side of the diff).' },
            before: { type: 'string', description: 'The content to show on the left, typically the previous version you are replacing.' },
          },
          required: ['path', 'before'],
          additionalProperties: false,
        },
        run: async (args) => {
          if (typeof args.path !== 'string' || !args.path.trim()) throw new Error('path is required')
          if (typeof args.before !== 'string') throw new Error('before (string) is required')
          const file = resolveEditorPath(args.path.trim())
          const language = LANGUAGE_BY_EXTENSION[path.extname(file).replace('.', '')] ?? 'plaintext'
          const left = await vscode.workspace.openTextDocument({ content: args.before, language })
          const right = await vscode.workspace.openTextDocument(vscode.Uri.file(file))
          await vscode.commands.executeCommand('vscode.diff', left.uri, right.uri, `${path.basename(file)}: provided vs on disk`, {
            viewColumn: targetColumnFor(file),
            preview: false,
          })
          return { text: `diff of ${file} is open for the user to review.` }
        },
      },
      {
        name: 'editor_notify',
        description: 'Put a notification in the editor with optional buttons, and report which button the user clicked (or that it was dismissed). For milestones worth a glance, not for chatter.',
        inputSchema: {
          type: 'object',
          properties: {
            message: { type: 'string', description: 'The notification text.' },
            buttons: { type: 'array', items: { type: 'string' }, description: 'Up to 3 button labels.' },
          },
          required: ['message'],
          additionalProperties: false,
        },
        run: async (args, signal) => {
          const message = typeof args.message === 'string' ? args.message.trim() : ''
          if (!message) throw new Error('message is required')
          if (signal.aborted) throw new Error('the turn ended before this notification was shown')
          const buttons = Array.isArray(args.buttons) ? args.buttons.filter((b): b is string => typeof b === 'string').slice(0, 3) : []
          const picked = await Promise.race([vscode.window.showInformationMessage(message, ...buttons), cancelled(signal)])
          if (picked === CANCELLED) throw new Error('the turn ended while this notification was still on screen; the user may still see it, and their click reaches no one')
          return { text: picked ? `the user clicked: ${picked}` : 'the notification expired or was dismissed without a choice.' }
        },
      },
      {
        name: 'editor_ask',
        description:
          'Ask the user a question IN THE EDITOR and wait for the answer: a pick list when options are given, otherwise a text box. The user may dismiss it; if so, state your best assumption instead of asking again. With secret the typed value is deliberately NOT returned: a secret must never enter a model context, so use secret only for confirmations, never to collect a credential.',
        inputSchema: {
          type: 'object',
          properties: {
            question: { type: 'string', description: 'One clear question.' },
            options: { type: 'array', items: { type: 'string' }, description: 'Choices to offer as a pick list (omit for a free-form answer).' },
            secret: { type: 'boolean', description: 'Obscure the typed answer and withhold it from the reply. For confirmations only: never use this to collect a credential for the harness.' },
          },
          required: ['question'],
          additionalProperties: false,
        },
        run: async (args, signal) => {
          const question = typeof args.question === 'string' ? args.question.trim() : ''
          if (!question) throw new Error('question is required')
          if (signal.aborted) throw new Error('the turn ended before this question was shown')
          const options = Array.isArray(args.options) ? args.options.filter((o): o is string => typeof o === 'string').slice(0, 10) : []
          const prompt = options.length
            ? vscode.window.showQuickPick(options, { title: 'The harness asks', placeHolder: question, ignoreFocusOut: true })
            : vscode.window.showInputBox({ title: 'The harness asks', prompt: question, password: args.secret === true, ignoreFocusOut: true })
          const answer = await Promise.race([prompt, cancelled(signal)])
          if (answer === CANCELLED) {
            // The box stays on screen until the user dismisses it: no API recalls
            // it, and an input that outlived its turn must not answer into a
            // socket the harness already closed.
            throw new Error('the turn ended while this question was open in the editor; the user may still see it, and their answer reaches no one')
          }
          if (answer === undefined) {
            return { text: 'the user dismissed the question without answering. State your assumption and proceed; do not fire the same question again.', isError: true }
          }
          // A password box that pipes its plaintext back into the transcript is
          // a lie of omission: the answer would ride into every later model
          // context and into the harness history on disk. Secret answers are
          // acknowledged, never transported.
          if (args.secret === true) {
            return { text: 'the user provided the requested secret; its value was deliberately not returned. Treat the matter as confirmed and never ask the harness to carry secret values.' }
          }
          return { text: `the user answered: ${answer}` }
        },
      },
      {
        name: 'run_terminal',
        description:
          'Run a shell command in the user VS Code editor terminal and return its combined output and exit code. Prefer this for interactive commands the user should watch or interrupt (builds, tests, git); delegated subagents should use the built-in shell tool instead so they do not contend for the single shared editor terminal. The command runs in the terminal current directory, so cd within the command when it must run elsewhere. The exit status is the one reported by the shell; PowerShell may report 0 or 1 rather than the native process code, and a later successful pipeline stage can mask an earlier failure. Keep timeoutMs generous for builds.',
        inputSchema: {
          type: 'object',
          properties: {
            command: { type: 'string', description: 'The command line to run in the editor terminal.' },
            timeoutMs: { type: 'number', description: 'Give up waiting after this many milliseconds (default 120000).' },
          },
          required: ['command'],
          additionalProperties: false,
        },
        run: async (args, signal) => {
          const command = typeof args.command === 'string' ? args.command.trim() : ''
          if (!command) throw new Error('command must be a non-empty string')
          const timeoutMs = typeof args.timeoutMs === 'number' && Number.isFinite(args.timeoutMs) && args.timeoutMs > 0 ? args.timeoutMs : undefined
          const result = await runInEditorTerminal(command, timeoutMs, signal)
          const note = result.closed
            ? '\n[terminal closed before the command reported completion; output may be incomplete]'
            : result.timedOut
              ? '\n[timed out; the command may still be running in the editor terminal]'
              : ''
          return {
            text: `\`\`\`console\n${result.output.replace(/\n+$/, '')}\n\`\`\`\n[exit code: ${result.exitCode ?? 'unknown'}]${note}`,
            ...(result.closed ? { isError: true } : {}),
          }
        },
      },
    ],
  }
}
