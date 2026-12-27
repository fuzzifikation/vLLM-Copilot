/**
 * Tripwires for the installed-state half of the harness lifecycle, driven
 * through the exported activation entry so nothing internal is exported for the
 * test's benefit.
 *
 * Installed state is a file: the runtime stamp inside this extension's global
 * storage, which every window of this extension shares. Another window installs
 * or uninstalls while this one sits idle, and no command of this window runs.
 * The pill, the ingest timer and the sidebar rows only move when
 * `syncInstalledState()` runs, and the event that re-reads the stamp for an
 * already-active window is this window regaining focus. Delete that focus
 * listener in `activateHarness` and the focus cases go red.
 *
 * The same fixture carries the retired bridge gate: while that extension is
 * installed, every window answers the migration with a modal notice, and Start
 * and Install/Update must refuse before any prerequisite probe, progress card,
 * version picker or download. The configured-model gate is
 * verified the same way: Install, Start and Restart answer with one setup offer
 * before any probe, picker, progress card or download, and a configuration read
 * that fails mid-action is explained rather than swallowed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const mock = vi.hoisted(() => {
  const rec = {
    pill: { shown: false, text: '', tooltip: '', tooltipEntry: undefined, command: '' },
    refreshes: 0,
    treeProvider: undefined,
    listeners: {},
    commands: new Map(),
    /** Warnings the lifecycle showed, each with the buttons it offered. */
    warnings: [],
    /** Errors the lifecycle showed: a prerequisite complaint lands here, not in warnings. */
    errors: [],
    /** The next warning's answer, standing in for the user's click. */
    warningReply: undefined,
    /** The next error's answer, standing in for the user's click. */
    errorReply: undefined,
    quickPicks: 0,
    progress: 0,
    executed: [],
    /** The vLLM-Copilot registry the harness reads: what `getConfig` answers. */
    registry: { servers: [], models: [] },
    /** Stands in for the Add or Reconfigure Server/Model wizard's outcome. */
    wizard: undefined,
    /** Messages the lifecycle reported rather than complained about. */
    infos: [],
    /** Every settings write, so a flow that clears a setting can be held to it. */
    configWrites: [],
    /** When set, the settings store refuses to answer: a read that fails mid-action. */
    registryThrows: undefined,
    /** URIs passed to vscode.env.openExternal and asExternalUri. */
    openedExternal: [],
    clipboard: [],
    asExternalCalls: 0,
  }
  const listen = (name) => (fn) => {
    const list = (rec.listeners[name] = rec.listeners[name] ?? [])
    list.push(fn)
    return {
      dispose: () => {
        rec.listeners[name] = list.filter((f) => f !== fn)
      },
    }
  }
  const fire = (name, event) => {
    for (const fn of [...(rec.listeners[name] ?? [])]) fn(event)
  }
  const disposable = () => ({ dispose: () => {} })

  class EventEmitter {
    constructor() {
      this.handlers = []
      this.event = (listener) => {
        this.handlers.push(listener)
        return { dispose: () => { this.handlers = this.handlers.filter((h) => h !== listener) } }
      }
    }
    fire(...args) {
      for (const handler of [...this.handlers]) handler(...args)
    }
    dispose() {
      this.handlers = []
    }
  }
  class TreeItem {
    constructor(label, collapsibleState) {
      this.label = label
      this.collapsibleState = collapsibleState
    }
  }
  class MarkdownString {
    constructor(value) {
      this.value = value ?? ''
    }
    appendText(text) {
      this.value += text
      return this
    }
    appendMarkdown(text) {
      this.value += text
      return this
    }
  }
  class Position {
    constructor(line, character) {
      this.line = line
      this.character = character
    }
  }
  class Range {
    constructor(start, end) {
      this.start = start
      this.end = end
    }
  }
  class Selection extends Range {}
  class Diagnostic {
    constructor(range, message) {
      this.range = range
      this.message = message
    }
  }

  const createOutputChannel = (name) => ({
    name,
    logLevel: 2,
    appendLine: () => {},
    append: () => {},
    replace: () => {},
    clear: () => {},
    show: () => {},
    hide: () => {},
    dispose: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
    trace: () => {},
  })

  const window = {
    activeTextEditor: undefined,
    terminals: [],
    tabGroups: { all: [], activeTabGroup: undefined },
    createOutputChannel,
    createStatusBarItem: (id) => {
      rec.pill.id = id
      return {
        name: '',
      backgroundColor: undefined,
      get tooltip() {
        return rec.pill.tooltip
      },
      set tooltip(value) {
        // Both pills render a MarkdownString hover, so record the text an actual
        // hover shows rather than the object holding it. The object goes beside it
        // for the one claim only the object carries: whether the hover asked the
        // workbench to render its `$(codicon)` marks.
        rec.pill.tooltipEntry = value
        rec.pill.tooltip = typeof value === 'string' ? value : String(value?.value ?? value)
      },
      get command() {
        return rec.pill.command
      },
      set command(value) {
        rec.pill.command = value
      },
      get text() {
        return rec.pill.text
      },
      set text(value) {
        rec.pill.text = value
      },
      show: () => {
        rec.pill.shown = true
      },
      hide: () => {
        rec.pill.shown = false
      },
      dispose: () => {},
      }
    },
    createTreeView: (_id, options) => {
      rec.treeProvider = options.treeDataProvider
      options.treeDataProvider.onDidChangeTreeData(() => {
        rec.refreshes++
      })
      return { dispose: () => {}, reveal: async () => {} }
    },
    createTerminal: () => ({ show: () => {}, sendText: () => {}, dispose: () => {}, shellIntegration: undefined }),
    showInformationMessage: async (message) => {
      rec.infos.push(message)
      return undefined
    },
    // The real API takes `(message, ...items)` or `(message, options, ...items)`.
    // A modal notice arrives through `options`, so record it apart from the
    // buttons instead of reading the options object as one.
    showWarningMessage: async (message, ...args) => {
      const options = typeof args[0] === 'string' || args.length === 0 ? undefined : args[0]
      rec.warnings.push({ message, options, items: options ? args.slice(1) : args })
      // A case whose flow opens two modals in a row needs to answer each one
      // differently, so a function is asked per message; anything else is the
      // single answer every existing case uses.
      return typeof rec.warningReply === 'function' ? rec.warningReply(message, options) : rec.warningReply
    },
    showErrorMessage: async (message, ...items) => {
      rec.errors.push({ message, items })
      return typeof rec.errorReply === 'function' ? rec.errorReply(message, items) : rec.errorReply
    },
    showQuickPick: async () => {
      rec.quickPicks++
      return undefined
    },
    showInputBox: async () => undefined,
    withProgress: (_options, task) => {
      rec.progress++
      return Promise.resolve(
        task(
          { report: () => {} },
          { isCancellationRequested: false, onDidRequestCancel: listen('withProgressCancel') },
        ),
      )
    },
    registerWebviewPanelSerializer: () => disposable(),
    onDidCloseTerminal: listen('onDidCloseTerminal'),
    onDidEndTerminalShellExecution: listen('onDidEndTerminalShellExecution'),
    onDidChangeWindowState: listen('onDidChangeWindowState'),
    onDidChangeActiveTerminal: listen('onDidChangeActiveTerminal'),
    onDidChangeActiveTextEditor: listen('onDidChangeActiveTextEditor'),
    createWebviewPanel: () => {
      throw new Error('activation must not open a webview panel')
    },
  }

  const workspace = {
    workspaceFolders: undefined,
    textDocuments: [],
    getConfiguration: () => ({
      // `vllm-copilot.models` and `.servers` are the registry; every harness
      // setting falls through to its default, as it does on a fresh install.
      get: (key, fallback) => {
        if (rec.registryThrows) throw rec.registryThrows
        return key in rec.registry ? rec.registry[key] : fallback
      },
      update: async (key, value, target) => {
        rec.configWrites.push({ key, value, target })
      },
      has: () => false,
      inspect: () => undefined,
    }),
    onDidChangeConfiguration: listen('onDidChangeConfiguration'),
    onDidChangeWorkspaceFolders: listen('onDidChangeWorkspaceFolders'),
    onDidChangeTextDocument: listen('onDidChangeTextDocument'),
    onDidOpenTextDocument: listen('onDidOpenTextDocument'),
    onDidCloseTextDocument: listen('onDidCloseTextDocument'),
    openTextDocument: async () => {
      throw new Error('activation must not open a document')
    },
  }

  const vscode = {
    window,
    workspace,
    commands: {
      registerCommand: (name, fn) => {
        rec.commands.set(name, fn)
        return disposable()
      },
      executeCommand: async (name, ...args) => {
        rec.executed.push([name, ...args])
        // The setup guard launches the shipped wizard command by id; a case says
        // what the user leaves behind when it closes.
        if (name === 'vllm-copilot.addServerModel' && rec.wizard) await rec.wizard()
        return undefined
      },
      getCommands: async () => [],
    },
    extensions: {
      getExtension: () => undefined,
      all: [],
    },
    languages: {
      getDiagnostics: () => [],
      createDiagnosticCollection: () => ({ set: () => {}, delete: () => {}, clear: () => {}, dispose: () => {} }),
    },
    env: {
      clipboard: {
        writeText: async (text) => {
          rec.clipboard.push(text)
        },
      },
      openExternal: async (uri) => {
        rec.openedExternal.push(String(uri?.toString?.() ?? uri))
        return true
      },
      asExternalUri: async (uri) => {
        rec.asExternalCalls++
        return uri
      },
      appName: 'Test',
      language: 'en',
    },
    EventEmitter,
    TreeItem,
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    ThemeIcon: class ThemeIcon {
      constructor(id, color) {
        this.id = id
        this.color = color
      }
    },
    ThemeColor: class ThemeColor {
      constructor(id) {
        this.id = id
      }
    },
    MarkdownString,
    Uri: {
      file: (fsPath) => ({ fsPath, scheme: 'file', path: fsPath, with: (c) => ({ ...c }), toString: () => fsPath }),
      parse: (value) => ({ fsPath: value, scheme: 'file', path: value, toString: () => value }),
      joinPath: (base, ...parts) => ({ fsPath: path.join(base.fsPath, ...parts), scheme: 'file' }),
    },
    Position,
    Range,
    Selection,
    Diagnostic,
    DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
    Disposable: { from: (...items) => ({ dispose: () => items.forEach((item) => item?.dispose?.()) }) },
    StatusBarAlignment: { Left: 1, Right: 2 },
    LogLevel: { Trace: 0, Debug: 1, Info: 2, Warning: 3, Error: 4 },
    ProgressLocation: { Notification: 15, SourceControl: 1, Window: 10 },
    ViewColumn: { One: 1, Two: 2 },
    ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
    UIKind: { Desktop: 1, Web: 2 },
    __recorder: rec,
    __fire: fire,
  }
  return vscode
})

vi.mock('vscode', () => mock)

/**
 * The expensive edges, disarmed. The retired-bridge cases below prove the gate
 * answers before it probes or prepares anything. Should that gate ever be
 * deleted, the fall-through has to fail an assertion in milliseconds, not spend
 * minutes installing an npm runtime and launching a process under fake timers.
 * `importOriginal` keeps every other export, paths and stamp name included, the
 * real thing: the gate itself and its decision stay unmocked.
 */
const edges = vi.hoisted(() => ({
  preflight: vi.fn(async () => []),
  runtime: vi.fn(async () => {
    throw new Error('test tripwire: no harness runtime may be prepared while these cases run')
  }),
  started: vi.fn(async () => {
    throw new Error('test tripwire: no harness process may be launched while these cases run')
  }),
  /** Every stop a lifecycle action asked the supervisor for. */
  stopped: vi.fn(async () => ({ drained: true, remaining: 0 })),
  /** Every let-go of a borrowed harness. Only a borrowing window has one. */
  released: vi.fn(),
  /** Whether the disarmed supervisor pretends a harness is live (restart cases). */
  running: false,
  /** Live harness URL reported by the disarmed supervisor when set. */
  url: undefined,
  /** Whether it pretends that live harness belongs to ANOTHER window. */
  adopted: false,
  /** Pids the fake process table reports as running from the harness home. */
  holders: [],
  /** Every sweep an uninstall asked for, so the consent gate can be asserted. */
  swept: vi.fn(async () => {}),
  /**
   * A stand-in for the real tree delete, for the reporting cases: an uninstall
   * can be shown a walk that "failed" while the folder did or did not go, with
   * no real process parked anywhere (removeTree.test.ts owns that ground).
   * Null means the real walk.
   */
  removeTree: null,
}))

vi.mock('../../src/vscode/harness/preflight.js', async (importOriginal) => ({
  ...(await importOriginal()),
  runPreflight: (metadataDir) => edges.preflight(metadataDir),
}))

vi.mock('../../src/vscode/harness/runtime.js', async (importOriginal) => ({
  ...(await importOriginal()),
  ensureDshRuntime: (options) => edges.runtime(options),
}))

vi.mock('../../src/vscode/harness/supervisor.js', async (importOriginal) => {
  const real = await importOriginal()
  /**
   * Reads like a supervisor that has never launched anything. `start` is the
   * tripwire; `stop` and `release` are recorded answers, because the ownership
   * law the lifecycle disposer follows is exactly what the cases below assert:
   * which of the two, if either, a given window is allowed to call. Nothing here
   * pretends to work; it exists so a deleted gate is loud and instant instead of
   * slow and real.
   */
  class DisarmedSupervisor {
    get url() {
      return edges.url
    }
    get running() {
      return edges.running
    }
    get adopted() {
      return edges.adopted
    }
    setBinPath() {}
    adopt() {
      // Model what adoption does to the real supervisor's state, so the
      // uninstall take-over flow can be driven end to end: a window that
      // adopted sees the harness as running and as borrowed.
      edges.running = true
      edges.adopted = true
    }
    dropAdoption() {
      edges.running = false
      edges.adopted = false
    }
    release() {
      edges.running = false
      edges.adopted = false
      edges.released()
    }
    start() {
      return edges.started()
    }
    stop() {
      return edges.stopped()
    }
  }
  return {
    ...real,
    Supervisor: DisarmedSupervisor,
    // The real query walks the live process table through a shell; no suite may
    // run it, and an uninstall must still be testable with holders named.
    findHarnessProcesses: () => Promise.resolve(edges.holders),
    sweepDetachedHarnesses: (home) => {
      edges.swept(home)
      return Promise.resolve()
    },
  }
})

vi.mock('../../src/vscode/harness/disk.js', async (importOriginal) => {
  const real = await importOriginal()
  return {
    ...real,
    // Real walk by default; the reporting cases swap in a delete that fails
    // with the folder gone, emptied, or holding survivors.
    removeTree: (root, opts) => (edges.removeTree ?? real.removeTree)(root, opts),
  }
})

const { INSTALL_STAMP_FILE } = await import('../../src/vscode/harness/runtime.js')
// The real phonebook writer: the mock above keeps every other export, so a
// "another window is still here" entry is written exactly the way the extension
// writes it, and the disposal decision is taken from real bytes on disk.
const { registerEditorWindow, writePidRecord } = await import('../../src/vscode/harness/supervisor.js')
const { activateHarness } = await import('../../src/vscode/harness/harness.js')

const repo = path.resolve(import.meta.dirname, '..', '..')
const recorder = mock.__recorder
const fire = mock.__fire
/** Harness commands a row is built for, read from the manifest the lifecycle reads. */
const harnessCommands = JSON.parse(readFileSync(path.join(repo, 'package.json'), 'utf8')).contributes.commands.filter(
  (entry) => entry.command.startsWith('vllm-copilot.harness.'),
).length

/** What a completed install records in its stamp, read from the certified pin. */
const pinned = JSON.parse(readFileSync(path.join(repo, 'dsh', 'dsh.json'), 'utf8')).pinned

let storage
let context

/**
 * Writes or deletes the runtime stamp the way another window's install or
 * uninstall does: the installed version and a newline, tmp file then rename.
 */
function setInstalled(on) {
  const runtime = path.join(storage, 'dsh-home', 'runtime')
  rmSync(path.join(storage, 'dsh-home'), { recursive: true, force: true })
  if (!on) return
  mkdirSync(runtime, { recursive: true })
  const stamp = path.join(runtime, INSTALL_STAMP_FILE)
  writeFileSync(`${stamp}.tmp`, `${pinned}\n`, 'utf8')
  renameSync(`${stamp}.tmp`, stamp)
}

/** The notices of one command only, since activation may have spoken earlier. */
function clearNotices() {
  recorder.infos = []
  recorder.registry = { servers: [], models: [] }
  recorder.wizard = undefined
  recorder.registryThrows = undefined
  recorder.warnings = []
  recorder.errors = []
  recorder.quickPicks = 0
  recorder.progress = 0
  recorder.executed = []
  recorder.warningReply = undefined
  recorder.errorReply = undefined
  recorder.configWrites = []
  edges.preflight.mockClear()
  edges.runtime.mockClear()
  edges.started.mockClear()
  edges.stopped.mockClear()
  edges.released.mockClear()
}

/**
 * Runs a lifecycle command and swallows a rejection, so a broken gate still
 * reaches the assertions that explain the failure instead of the tripwire
 * throwing past them.
 */
async function runCommand(id) {
  await recorder.commands.get(id)().catch(() => undefined)
}

/** Lets an unawaited `showWarningMessage().then(...)` chain settle. */
async function settle() {
  for (let turn = 0; turn < 10; turn++) await Promise.resolve()
}

function focus() {
  recorder.refreshes = 0
  fire('onDidChangeWindowState', { focused: true })
}

/** Before installation the section offers Install, the live prerequisites row, and First Steps; the prompt controls belong to the installed control panel. */
const UNINSTALLED_ROWS = [
  'Install DeepSeek Harness\u2026',
  'Prerequisites',
  'First Steps\u2026',
]

function rows() {
  return recorder.treeProvider.getChildren().map((item) => String(item.label))
}

beforeEach(() => {
  vi.useFakeTimers()
  // Every case asks what one window said, so a window starts with an empty notice
  // log instead of inheriting an earlier window's.
  recorder.warnings = []
  // The supervisor runs only where a case says so; a leaked `true` would make
  // every later window believe it still owns a live harness.
  edges.running = false
  edges.url = undefined
  // And a leaked adoption would make it believe that harness belongs to someone
  // else, which silences every stop the cases below expect.
  edges.adopted = false
  // And a leaked process table would make every uninstall believe strangers
  // still live in its folder.
  edges.holders = []
  edges.swept.mockClear()
  recorder.openedExternal = []
  recorder.clipboard = []
  recorder.asExternalCalls = 0
  storage = mkdtempSync(path.join(tmpdir(), 'dsh-activation-'))
  context = {
    subscriptions: [],
    extensionPath: repo,
    extensionUri: { fsPath: repo },
    globalStorageUri: { fsPath: storage, scheme: 'file', path: storage },
    extension: {
      id: 'system-sciences.vllm-copilot',
      extensionUri: { fsPath: repo },
      packageJSON: JSON.parse(readFileSync(path.join(repo, 'package.json'), 'utf8')),
    },
    globalState: { get: () => undefined, update: async () => {} },
    workspaceState: { get: () => undefined, update: async () => {} },
  }
})

afterEach(() => {
  for (const item of context.subscriptions) item?.dispose?.()
  vi.useRealTimers()
  rmSync(storage, { recursive: true, force: true })
})

describe('a window that activated before the harness existed', () => {
  it('creates no harness folder, shows no pill, and arms no timer', async () => {
    await activateHarness(context)
    expect(existsSync(path.join(storage, 'dsh-home'))).toBe(false)
    expect(recorder.pill.shown).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    expect(rows()).toEqual(UNINSTALLED_ROWS)
    expect(recorder.treeProvider.getChildren().map((item) => item.command?.command)).toEqual([
      'vllm-copilot.harness.installOrUpdate',
      'vllm-copilot.harness.checkPrerequisites',
      'vllm-copilot.harness.firstSteps',
    ])
  })
  it('says nothing to a window whose retired bridge was never installed', async () => {
    await activateHarness(context)
    // The notice is driven by the bridge's presence alone. Absent, the window
    // stays silent, so no ordinary window ever meets a blocking dialog.
    expect(recorder.warnings).toEqual([])
  })

  it('shows another window install once this window regains focus', async () => {
    await activateHarness(context)
    setInstalled(true)
    focus()
    expect(recorder.refreshes).toBeGreaterThan(0)
    expect(recorder.pill.shown).toBe(true)
    expect(recorder.pill.text).toContain('DSH: stopped')
    // The stopped pill is wired to `open`, not `start`: one click gives the
    // user the harness WINDOW, starting it on the way. A pill that merely
    // connected left a second click for the prompt they had just asked for,
    // and the tooltip has to promise the same thing the click delivers.
    expect(recorder.pill.id).toBe('vllm-copilot.harnessPill')
    expect(recorder.pill.command).toBe('vllm-copilot.harness.open')
    expect(recorder.pill.tooltip).toContain('start it and open it')
    // Stopped installed sidebar: Open + Open in Browser + Start at top, 3 collapsed groups, Add GitHub Copilot Models at the very bottom.
    expect(rows()).toEqual(['Open Harness', 'Open in Browser', 'Start', 'First Steps', 'Prompts', 'Diagnostics', 'Maintenance', 'Add GitHub Copilot Models\u2026'])
    const topItems = recorder.treeProvider.getChildren()
    const groupItems = topItems.slice(4, 7)
    const groupChildren = groupItems.flatMap((g) => recorder.treeProvider.getChildren(g))
    const maintenanceGroup = groupItems.at(-1)
    const maintenanceChildren = recorder.treeProvider.getChildren(maintenanceGroup)
    expect(maintenanceChildren.at(-1).label).toBe('Uninstall')
    // Running-only commands (openNewView, restart, stop) swap in when running;
    // every manifest harness command + Report an Issue is reachable across both states.
    edges.running = true
    const runningTop = recorder.treeProvider.getChildren()
    expect(runningTop.map((i) => String(i.label))).toEqual([
      'Open Harness',
      'Open Another View',
      'Open in Browser',
      'Restart',
      'Stop',
      'First Steps',
      'Prompts',
      'Diagnostics',
      'Maintenance',
      'Add GitHub Copilot Models\u2026',
    ])
    const restartItem = runningTop.find((i) => i.label === 'Restart')
    expect(restartItem.iconPath.id).toBe('debug-restart')
    expect(restartItem.description).toBe('drains in-flight')
    const allIds = new Set([
      ...topItems.slice(0, 4).map((i) => i.command.command),
      ...runningTop.slice(0, 6).map((i) => i.command.command),
      topItems.at(-1).command.command,
      ...groupChildren.map((i) => i.command.command),
    ])
    expect(allIds.size).toBe(harnessCommands + 1)
    // An unknown future manifest command lands in Maintenance right above Uninstall.
    context.extension.packageJSON.contributes.commands.push({
      command: 'vllm-copilot.harness.futureTool',
      title: 'Future Tool',
    })
    const updatedMaint = recorder.treeProvider.getChildren(maintenanceGroup).map((i) => String(i.label))
    expect(updatedMaint.slice(-2)).toEqual(['Future Tool', 'Uninstall'])
    edges.running = false
    // Reading the stamp starts and installs nothing: no progress card, no
    // version picker, and the pill says stopped, not starting.
    expect(recorder.progress).toBe(0)
    expect(recorder.quickPicks).toBe(0)
    // A stopped harness schedules nothing: the sweep runs only while the harness
    // runs. Once it does, a second focus must not stack a second timer.
    expect(vi.getTimerCount()).toBe(0)
    edges.running = true
    focus()
    focus()
    expect(vi.getTimerCount()).toBe(1)
    edges.running = false
  })

  it('writes the pill hover with codicons the workbench is asked to render', async () => {
    await activateHarness(context)
    setInstalled(true)
    edges.running = true
    focus()
    // The hover text is authored with `$(tag)` and friends, and those are only
    // glyphs when the MarkdownString asks for them: without the flag the user
    // reads the marker verbatim, which is the scar class this pill was rewritten
    // to remove. Assert both halves, because a hover with no markers would pass a
    // flag-only check and prove nothing.
    expect(String(recorder.pill.tooltipEntry.value)).toContain('$(tag)')
    expect(recorder.pill.tooltipEntry.supportThemeIcons).toBe(true)
    // The blank lines are structure, not decoration: a hover that loses them
    // renders the whole card as one paragraph.
    expect(String(recorder.pill.tooltipEntry.value)).toContain('running**\n\nNo harness turn')
    edges.running = false
  })

  it('takes the sweep down with the harness when the user stops it', async () => {
    await activateHarness(context)
    setInstalled(true)
    edges.running = true
    focus()
    expect(vi.getTimerCount()).toBe(1)
    // Only syncInstalledState clears that timer, and a Stop handler that skips it
    // leaves an idle window polling a harness the user just brought down, which is
    // the wake-up the timer was narrowed to avoid. This fake reports whatever the
    // test last set, so state the transition here rather than change a fake one
    // case below depends on staying live after a stop.
    edges.stopped.mockImplementationOnce(async () => {
      edges.running = false
      return { drained: true, remaining: 0 }
    })
    await runCommand('vllm-copilot.harness.stop')
    await settle()
    expect(vi.getTimerCount()).toBe(0)
    edges.running = false
  })

  it('loses the pill and the ingest timer when the other window uninstalls', async () => {
    await activateHarness(context)
    setInstalled(true)
    focus()
    expect(recorder.pill.shown).toBe(true)
    setInstalled(false)
    focus()
    expect(recorder.pill.shown).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    expect(rows()).toEqual(UNINSTALLED_ROWS)
  })

  it('promises the tools it probes and no version of them', async () => {
    await activateHarness(context)
    const [install] = recorder.treeProvider.getChildren()
    const tooltip = String(install.tooltip.value)
    expect(tooltip).toMatch(/optional assistant.*files.*own editor tab.*model servers you configured/)
    expect(tooltip).toMatch(/Node\.js, npm and pnpm/)
    // The certified requirement is a vendor statement this product quotes in the
    // prerequisite line and enforces nowhere, so it has no business in a promise
    // (owner ruling 2026-12-17: never over-guard). A version number appearing
    // here means a gate came back without the reason it was removed for.
    expect(tooltip).not.toMatch(/\d+\.\d+/)
  })

  it('probes automatically when the uninstalled section renders and marks missing tools in place without opening a popup', async () => {
    await activateHarness(context)
    clearNotices()
    let finish
    const probe = new Promise((resolve) => {
      finish = resolve
    })
    edges.preflight.mockReturnValueOnce(probe)

    const before = recorder.treeProvider.getChildren().find((item) => item.command?.command === 'vllm-copilot.harness.checkPrerequisites')
    expect(before.label).toBe('Prerequisites')
    expect(before.description).toBe('checking\u2026')
    expect(before.iconPath.id).toBe('sync~spin')
    expect(edges.preflight).toHaveBeenCalledTimes(1)

    finish([
      { name: 'node', ok: true, version: 'v26.15.1', summary: 'v26.15.1 at C:\\nodejs\\node.exe, while the certified harness asks ^24.22.3 || >=26.13.1' },
      { name: 'npm', ok: true, version: '12.2.2', summary: 'npm 12.2.2' },
      { name: 'pnpm', ok: false, summary: 'no pnpm found on PATH', fix: 'Install pnpm separately.', command: 'npm install -g pnpm@latest' },
    ])
    await probe
    await settle()

    const after = recorder.treeProvider.getChildren().find((item) => item.command?.command === 'vllm-copilot.harness.checkPrerequisites')
    expect(after.description).toBe('missing pnpm')
    expect(after.iconPath.id).toBe('warning')
    expect(after.iconPath.color.id).toBe('list.warningForeground')
    // The sidebar warns by itself; no dialog or install/start happened.
    expect(recorder.warnings).toEqual([])
    expect(recorder.infos).toEqual([])
    expect(edges.runtime).not.toHaveBeenCalled()
    expect(edges.started).not.toHaveBeenCalled()
    // Further renders reuse the answer; pressing the row is what re-probes.
    recorder.treeProvider.getChildren()
    expect(edges.preflight).toHaveBeenCalledTimes(1)
  })

  it('moves the prerequisites row into Diagnostics after installation and puts a missing-tool warning on the collapsed group', async () => {
    setInstalled(true)
    await activateHarness(context)
    clearNotices()
    let finish
    const probe = new Promise((resolve) => {
      finish = resolve
    })
    edges.preflight.mockReturnValueOnce(probe)

    const initial = recorder.treeProvider.getChildren()
    expect(initial.some((item) => item.command?.command === 'vllm-copilot.harness.checkPrerequisites')).toBe(false)
    expect(edges.preflight).toHaveBeenCalledTimes(1)
    finish([
      { name: 'node', ok: true, version: 'v26.15.1', summary: 'v26.15.1 at C:\\nodejs\\node.exe, while the certified harness asks ^24.22.3 || >=26.13.1' },
      { name: 'npm', ok: true, version: '12.2.2', summary: 'npm 12.2.2' },
      { name: 'pnpm', ok: false, summary: 'no pnpm found on PATH', fix: 'Install pnpm separately.', command: 'npm install -g pnpm@latest' },
    ])
    await probe
    await settle()

    const top = recorder.treeProvider.getChildren()
    expect(top.some((item) => item.command?.command === 'vllm-copilot.harness.checkPrerequisites')).toBe(false)
    const diagnostics = top.find((item) => item.id === 'harness:group:diagnostics')
    expect(diagnostics.iconPath.id).toBe('warning')
    expect(diagnostics.iconPath.color.id).toBe('list.warningForeground')
    expect(diagnostics.description).toBe('prerequisites: missing pnpm')
    expect(String(diagnostics.tooltip.value)).toContain('Prerequisites need attention')
    const child = recorder.treeProvider.getChildren(diagnostics).find((item) => item.command?.command === 'vllm-copilot.harness.checkPrerequisites')
    expect(child.description).toBe('missing pnpm')
    expect(child.iconPath.id).toBe('warning')
    expect(recorder.warnings).toEqual([])

    clearNotices()
    edges.preflight.mockResolvedValueOnce([
      { name: 'node', ok: true, version: 'v26.15.1', summary: 'v26.15.1 at C:\\nodejs\\node.exe, while the certified harness asks ^24.22.3 || >=26.13.1' },
      { name: 'npm', ok: true, version: '12.2.2', summary: 'npm 12.2.2' },
      { name: 'pnpm', ok: true, version: '12.30.1', summary: 'pnpm 12.30.1' },
    ])
    await runCommand('vllm-copilot.harness.checkPrerequisites')
    expect(recorder.infos.some((message) => message.includes('prerequisites are ready') && message.includes('pnpm 12.30.1'))).toBe(true)
    const recovered = recorder.treeProvider.getChildren()
    expect(recovered.some((item) => item.command?.command === 'vllm-copilot.harness.checkPrerequisites')).toBe(false)
    const cleanDiagnostics = recovered.find((item) => item.id === 'harness:group:diagnostics')
    expect(cleanDiagnostics.iconPath.id).toBe('pulse')
    expect(cleanDiagnostics.description).toBeUndefined()
    const readyChild = recorder.treeProvider.getChildren(cleanDiagnostics).find((item) => item.command?.command === 'vllm-copilot.harness.checkPrerequisites')
    expect(readyChild.description).toBe('Node v26.15.1 \u00b7 npm 12.2.2 \u00b7 pnpm 12.30.1')
    expect(readyChild.iconPath.id).toBe('pass-filled')
  })

  it('Prerequisites reports ready tools and their versions without installing or starting anything', async () => {
    await activateHarness(context)
    clearNotices()
    edges.preflight.mockResolvedValueOnce([
      { name: 'node', ok: true, version: 'v26.15.1', summary: 'v26.15.1 at C:\\nodejs\\node.exe, while the certified harness asks ^24.22.3 || >=26.13.1' },
      { name: 'npm', ok: true, version: '12.2.2', summary: 'npm 12.2.2' },
      { name: 'pnpm', ok: true, version: '12.30.1', summary: 'pnpm 12.30.1' },
    ])

    await runCommand('vllm-copilot.harness.checkPrerequisites')

    expect(edges.preflight).toHaveBeenCalledTimes(1)
    expect(recorder.infos).toContain(
      'DeepSeek Harness prerequisites are ready. v26.15.1 at C:\\nodejs\\node.exe, while the certified harness asks ^24.22.3 || >=26.13.1; npm 12.2.2; pnpm 12.30.1.',
    )
    expect(recorder.warnings).toEqual([])
    expect(recorder.clipboard).toEqual([])
    expect(edges.runtime).not.toHaveBeenCalled()
    expect(edges.started).not.toHaveBeenCalled()
    const row = recorder.treeProvider.getChildren().find((item) => item.command?.command === 'vllm-copilot.harness.checkPrerequisites')
    expect(row.label).toBe('Prerequisites')
    expect(row.description).toBe('Node v26.15.1 \u00b7 npm 12.2.2 \u00b7 pnpm 12.30.1')
    expect(row.iconPath.id).toBe('pass-filled')
    expect(row.iconPath.color.id).toBe('testing.iconPassed')
    expect(String(row.tooltip.value)).toContain('Prerequisites ready')
    expect(String(row.tooltip.value)).toContain('Node v26.15.1 \u00b7 npm 12.2.2 \u00b7 pnpm 12.30.1')
  })

  it('Prerequisites names missing tools, offers only runnable copy commands first, and opens Node downloads on request', async () => {
    await activateHarness(context)
    clearNotices()
    const nodeCommand = 'winget install --id OpenJS.NodeJS.LTS --exact'
    const missing = [
      { name: 'node', ok: false, summary: 'no Node.js found on PATH', fix: 'Install Node.js from https://nodejs.org/en/download, or run winget.', command: nodeCommand },
      { name: 'npm', ok: false, summary: 'npm did not answer "npm --version"', fix: 'npm ships with official Node.js installers, so installing Node.js first supplies both. Restart the editor afterwards.' },
      { name: 'pnpm', ok: false, summary: 'no pnpm found on PATH', fix: 'pnpm is separate; after npm works run npm install -g pnpm@latest.', command: 'npm install -g pnpm@latest' },
    ]
    edges.preflight.mockResolvedValueOnce(missing)
    recorder.warningReply = `Copy: ${nodeCommand}`

    await runCommand('vllm-copilot.harness.checkPrerequisites')

    const warning = recorder.warnings.at(-1)
    expect(warning.message).toContain('DeepSeek Harness prerequisites need attention. no Node.js found on PATH.')
    expect(warning.message).toContain('npm did not answer')
    expect(warning.message).toContain('pnpm is separate')
    // The pnpm command is not offered until npm can run it.
    expect(warning.items).toEqual([`Copy: ${nodeCommand}`, 'Open Node.js Downloads', 'Show Log'])
    expect(recorder.clipboard).toEqual([nodeCommand])
    expect(recorder.infos.at(-1)).toMatch(/^Copied: winget install .* Run it in your own terminal, then check again\./)
    expect(edges.runtime).not.toHaveBeenCalled()
    expect(edges.started).not.toHaveBeenCalled()
    const attention = recorder.treeProvider.getChildren().find((item) => item.command?.command === 'vllm-copilot.harness.checkPrerequisites')
    expect(attention.description).toBe('missing Node.js, npm, pnpm')
    expect(attention.iconPath.id).toBe('warning')
    expect(attention.iconPath.color.id).toBe('list.warningForeground')

    clearNotices()
    edges.preflight.mockResolvedValueOnce(missing)
    recorder.warningReply = 'Open Node.js Downloads'
    await runCommand('vllm-copilot.harness.checkPrerequisites')
    expect(recorder.openedExternal).toEqual(['https://nodejs.org/en/download'])
  })

  it('Prerequisites re-probes, offers pnpm separately when only pnpm is missing, and reports recovery', async () => {
    await activateHarness(context)
    clearNotices()
    const pnpmCommand = 'npm install -g pnpm@latest'
    edges.preflight
      .mockResolvedValueOnce([
        { name: 'node', ok: true, version: 'v26.15.1', summary: 'v26.15.1 at C:\\nodejs\\node.exe, while the certified harness asks ^24.22.3 || >=26.13.1' },
        { name: 'npm', ok: true, version: '12.2.2', summary: 'npm 12.2.2' },
        { name: 'pnpm', ok: false, summary: 'no pnpm found on PATH', fix: 'pnpm is a separate package manager and is not installed with Node.js.', command: pnpmCommand },
      ])
      .mockResolvedValueOnce([
        { name: 'node', ok: true, version: 'v26.15.1', summary: 'v26.15.1 at C:\\nodejs\\node.exe, while the certified harness asks ^24.22.3 || >=26.13.1' },
        { name: 'npm', ok: true, version: '12.2.2', summary: 'npm 12.2.2' },
        { name: 'pnpm', ok: true, version: '12.30.1', summary: 'pnpm 12.30.1' },
      ])
    recorder.warningReply = `Copy: ${pnpmCommand}`

    await runCommand('vllm-copilot.harness.checkPrerequisites')

    expect(edges.preflight).toHaveBeenCalledTimes(1)
    const warning = recorder.warnings.at(-1)
    expect(warning.message).toContain('prerequisites need attention. Available: v26.15.1')
    expect(warning.items).toEqual([`Copy: ${pnpmCommand}`, 'Show Log'])
    expect(recorder.clipboard).toEqual([pnpmCommand])
    let row = recorder.treeProvider.getChildren().find((item) => item.command?.command === 'vllm-copilot.harness.checkPrerequisites')
    expect(row.description).toBe('missing pnpm')
    expect(row.iconPath.id).toBe('warning')

    clearNotices()
    await runCommand('vllm-copilot.harness.checkPrerequisites')
    expect(edges.preflight).toHaveBeenCalledTimes(1)
    expect(recorder.infos.some((message) => message.includes('prerequisites are ready') && message.includes('pnpm 12.30.1'))).toBe(true)
    expect(recorder.warnings).toEqual([])
    row = recorder.treeProvider.getChildren().find((item) => item.command?.command === 'vllm-copilot.harness.checkPrerequisites')
    expect(row.description).toBe('Node v26.15.1 \u00b7 npm 12.2.2 \u00b7 pnpm 12.30.1')
    expect(row.iconPath.id).toBe('pass-filled')
  })

  it('ignores a window that merely lost focus', async () => {
    await activateHarness(context)
    setInstalled(true)
    recorder.refreshes = 0
    fire('onDidChangeWindowState', { focused: false })
    expect(recorder.refreshes).toBe(0)
    expect(recorder.pill.shown).toBe(false)
  })

  it('stops listening once the window is deactivated', async () => {
    await activateHarness(context)
    edges.stopped.mockClear()
    edges.released.mockClear()
    for (const item of context.subscriptions) item?.dispose?.()
    await settle()
    expect(recorder.listeners.onDidChangeWindowState ?? []).toEqual([])
    // The honest law, asserted on the window that started nothing: this window
    // neither spawned a harness nor borrowed one, so its teardown asks the
    // supervisor to end NOTHING. The disposer used to call `stop()` here
    // unconditionally, and `stop()` clears the shared pid record and sweeps
    // DSH_HOME — so closing this perfectly idle window ended the session the
    // other window was still serving.
    expect(edges.stopped).not.toHaveBeenCalled()
    expect(edges.released).not.toHaveBeenCalled()
    setInstalled(true)
    focus()
    expect(recorder.pill.shown).toBe(false)
  })
})

/** One configured server and one model on it: what the harness needs to exist. */
const SERVER = { id: 'local', serverUrl: 'http://127.0.0.1:8001/v1' }
const MODEL = { id: 'm1', server: 'local', displayName: 'Test Model' }
/** The one button the setup offer gets, straight out of `harness.ts`. */
const SETUP = 'Configure a server and model…'
/** The one sentence the setup offer shows, asserted exactly so it cannot drift. */
const SETUP_MESSAGE = 'The DeepSeek Harness needs a model with a configured server. Configure one to continue.'

describe('a harness with nothing to run on', () => {
  beforeEach(async () => {
    await activateHarness(context)
  })

  /** Nothing at all may happen beyond the offer: no probe, no picker, no bytes. */
  function assertNoHarnessWork(errorsExpected = false) {
    expect(edges.preflight).not.toHaveBeenCalled()
    expect(edges.runtime).not.toHaveBeenCalled()
    expect(edges.started).not.toHaveBeenCalled()
    expect(recorder.quickPicks).toBe(0)
    expect(recorder.progress).toBe(0)
    if (!errorsExpected) expect(recorder.errors).toEqual([])
    expect(existsSync(path.join(storage, 'dsh-home'))).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    expect(recorder.pill.shown).toBe(false)
  }

  it('offers the existing setup wizard before it probes, asks or downloads', async () => {
    clearNotices()
    await runCommand('vllm-copilot.harness.installOrUpdate')
    expect(recorder.warnings).toEqual([{ message: SETUP_MESSAGE, items: [SETUP] }])
    assertNoHarnessWork()
  })

  it('does nothing when the offer is dismissed', async () => {
    clearNotices()
    await runCommand('vllm-copilot.harness.start')
    expect(recorder.warnings).toHaveLength(1)
    // No button clicked, so the shipped wizard was never launched.
    expect(recorder.executed.filter(([name]) => name === 'vllm-copilot.addServerModel')).toEqual([])
    assertNoHarnessWork()
  })

  it('answers a pill click with the same offer, since the pill opens through a start', async () => {
    // `open` is the pill's command in every state, so it must pass the same
    // model gate before it boots anything: opening a window on a registry with
    // nothing to run on opens a corpse, not a chat.
    clearNotices()
    await runCommand('vllm-copilot.harness.open')
    expect(recorder.warnings).toEqual([{ message: SETUP_MESSAGE, items: [SETUP] }])
    assertNoHarnessWork()
  })

  it('resumes the install it was asked for once the wizard configures a model', async () => {
    clearNotices()
    recorder.warningReply = SETUP
    recorder.wizard = async () => {
      recorder.registry = { servers: [SERVER], models: [MODEL] }
    }
    await runCommand('vllm-copilot.harness.installOrUpdate')
    expect(recorder.executed.filter(([name]) => name === 'vllm-copilot.addServerModel')).toEqual([
      ['vllm-copilot.addServerModel'],
    ])
    expect(recorder.errors).toEqual([])
    expect(recorder.infos).toEqual([])
    // Past the guard, into the version choice the user actually asked for; the
    // picker is dismissed here, so nothing is downloaded and no progress card opens.
    expect(edges.preflight).toHaveBeenCalledTimes(1)
    expect(recorder.quickPicks).toBe(1)
    expect(recorder.progress).toBe(0)
    expect(edges.runtime).not.toHaveBeenCalled()
  })

  it('stops cleanly when the wizard ends without a usable model', async () => {
    clearNotices()
    recorder.warningReply = SETUP
    // A server and no model: exactly the half-configured registry that must not
    // be waved through, and exactly what the wizard leaves when it is cancelled.
    recorder.wizard = async () => {
      recorder.registry = { servers: [SERVER], models: [] }
    }
    await runCommand('vllm-copilot.harness.installOrUpdate')
    expect(recorder.warnings).toHaveLength(1)
    // One honest sentence, and not the success-shaped one the real install ends with.
    expect(recorder.infos).toEqual([
      'No usable model was configured, so the DeepSeek Harness will not be installed yet.',
    ])
    assertNoHarnessWork()
  })

  it('refuses a registry whose model points at a server that is gone', async () => {
    for (const unusable of [
      { servers: [], models: [MODEL] },
      { servers: [{ id: 'other', serverUrl: 'http://127.0.0.1:9/v1' }], models: [MODEL] },
      { servers: [SERVER], models: [{ id: 'm2', server: 'gone' }] },
      // The model names this very server, so only the missing URL can reject it.
      { servers: [{ id: 'local' }], models: [MODEL] },
    ]) {
      clearNotices()
      recorder.registry = unusable
      await runCommand('vllm-copilot.harness.start')
      expect(recorder.warnings, JSON.stringify(unusable)).toEqual([{ message: SETUP_MESSAGE, items: [SETUP] }])
      assertNoHarnessWork()
    }
  })

  it('refuses Restart with the same offer, not a stop and a raw snapshot error', async () => {
    clearNotices()
    await runCommand('vllm-copilot.harness.restart')
    expect(recorder.warnings).toEqual([{ message: SETUP_MESSAGE, items: [SETUP] }])
    // bridge.restart() stops before it starts, so a stop attempt here means the
    // guard was bypassed and the bridge is already tearing something down.
    expect(edges.stopped).not.toHaveBeenCalled()
    assertNoHarnessWork()
  })

  it('explains a configuration that cannot be re-read once the wizard is done', async () => {
    clearNotices()
    recorder.warningReply = SETUP
    recorder.wizard = async () => {
      recorder.registryThrows = new Error('the settings store refused to answer')
    }
    await runCommand('vllm-copilot.harness.start')
    expect(recorder.errors).toEqual([
      {
        message: expect.stringMatching(/could not re-read your vLLM-Copilot servers and models/),
        items: ['Show Log'],
      },
    ])
    // "the wizard finished and then nothing happened" is what this rules out.
    expect(recorder.infos).toEqual([])
    assertNoHarnessWork(true)
  })

  it('leaves a configured user exactly the flow they had', async () => {
    clearNotices()
    recorder.registry = { servers: [SERVER], models: [MODEL] }
    await runCommand('vllm-copilot.harness.installOrUpdate')
    expect(recorder.warnings).toEqual([])
    expect(recorder.infos).toEqual([])
    expect(edges.preflight).toHaveBeenCalledTimes(1)
    expect(recorder.quickPicks).toBe(1)
  })
})


describe('a restart that dies', () => {
  // A stop that rejects mid-restart is not hypothetical: a wedged harness,
  // a denied taskkill, a prepare that fails. The pill must then tell the
  // truth, the user must get a named failure with a route to the log, and
  // the rejection must be HANDLED: the settings timer fires its restart with
  // no caller to receive a rejection, so an escaping one is an unhandled
  // rejection the user never sees explained.
  beforeEach(async () => {
    clearNotices()
    // A configured model: the restart must get PAST the start gates to meet
    // the failure handling this case is about.
    recorder.registry = { servers: [SERVER], models: [MODEL] }
    edges.running = true
    await activateHarness(context)
  })

  afterEach(() => {
    edges.running = false
  })

  it('names the palette Restart failure and offers the log instead of dying silently', async () => {
    edges.stopped.mockRejectedValueOnce(new Error('the harness refused to stop'))
    await runCommand('vllm-copilot.harness.restart')
    await settle()
    // It died at the stop; nothing was spawned behind the failure.
    expect(edges.stopped).toHaveBeenCalledTimes(1)
    expect(edges.started).not.toHaveBeenCalled()
    expect(recorder.errors).toEqual([
      { message: expect.stringMatching(/DeepSeek Harness failed to restart: the harness refused to stop/), items: ['Show Log'] },
    ])
    // The lifecycle lock must clear on settle so a retry is not wedged.
    edges.stopped.mockRejectedValueOnce(new Error('still wedged'))
    await runCommand('vllm-copilot.harness.restart')
    await settle()
    expect(edges.stopped).toHaveBeenCalledTimes(2)
    expect(recorder.errors).toHaveLength(2)
  })

  it('a settings-triggered restart that dies repaints the pill and leaks no unhandled rejection', async () => {
    const unhandled = []
    const note = (err) => unhandled.push(err)
    process.on('unhandledRejection', note)
    try {
      // The stop takes the harness with it: by the time the finally paints,
      // reality is stopped, and a pill still saying "running" is a lie.
      edges.stopped.mockImplementationOnce(async () => {
        edges.running = false
        throw new Error('restart exploded')
      })
      fire('onDidChangeConfiguration', {
        affectsConfiguration: (key) => key === 'vllm-copilot.harness' || key === 'vllm-copilot.harness.dshVersion',
      })
      await vi.advanceTimersByTimeAsync(1500)
      await settle()
      // Flush macrotasks: Node only pronounces a rejection unhandled after
      // the microtask queue drains, not after the next `await`.
      await vi.advanceTimersByTimeAsync(50)
      expect(recorder.errors).toEqual([
        { message: expect.stringMatching(/DeepSeek Harness failed to restart: restart exploded/), items: ['Show Log'] },
      ])
      expect(recorder.pill.text).toContain('DSH: stopped')
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', note)
    }
  })
})

/**
 * Who may end the harness, and who may wake it again — two halves of one
 * ownership law. The harness is SHARED by every window of one install, so
 * closing a window is not a shutdown order for the windows left behind: a window
 * lets go of the harness while another is still listed as living, and only the
 * last window out may bring it down. An auto-restart a settings edit queued is
 * the user's to cancel, never the timer's to insist on after the harness has
 * been brought down.
 */
describe('who may end the harness', () => {
  beforeEach(async () => {
    clearNotices()
    recorder.registry = { servers: [SERVER], models: [MODEL] }
    await activateHarness(context)
  })

  afterEach(() => {
    edges.running = false
    edges.adopted = false
  })

  /** The teardown VS Code runs when the window closes or reloads. */
  function deactivate() {
    for (const item of context.subscriptions) item?.dispose?.()
  }

  /**
   * Another window of this install, alive in the editor phonebook — the file
   * `supervisor.ts` writes and the disposal pass reads, so the shared-harness
   * decision is taken from the real record and not from a stub. The pid is this
   * process because it is the only one this suite can prove is alive; what the
   * case turns on is that a second entry exists in the same home.
   */
  function publishAnotherWindow(id = 'other-win') {
    const dir = path.join(storage, 'dsh-home', 'vllmc', 'editors')
    registerEditorWindow(dir, id, {
      pid: process.pid,
      url: 'http://127.0.0.1:60517',
      token: 'tok-other-window',
      folders: [],
      focusedAt: Date.now(),
    })
    return dir
  }

  /** A harness settings edit, which every window of this install hears. */
  function editAHarnessSetting() {
    fire('onDidChangeConfiguration', {
      affectsConfiguration: (key) => key === 'vllm-copilot.harness' || key === 'vllm-copilot.harness.dshVersion',
    })
  }

  it('stops the harness when this window is the last one using it', async () => {
    edges.running = true
    deactivate()
    await settle()
    expect(edges.stopped).toHaveBeenCalledTimes(1)
    expect(edges.released).not.toHaveBeenCalled()
  })

  it('leaves the harness running for a window still listed, even when this one spawned it', async () => {
    // The shared harness: closing a window that started it must not tree-kill
    // the agent another window is watching. Letting go is the whole action.
    edges.running = true
    publishAnotherWindow()
    deactivate()
    await settle()
    expect(edges.released).toHaveBeenCalledTimes(1)
    expect(edges.stopped).not.toHaveBeenCalled()
  })

  it('leaves a borrowed harness running, and stops nothing, while the owner window lives', async () => {
    // The borrowing window shares the pid file. Stopping there would tree-kill
    // a harness another window is still serving its user with.
    edges.running = true
    edges.adopted = true
    publishAnotherWindow()
    deactivate()
    await settle()
    expect(edges.released).toHaveBeenCalledTimes(1)
    expect(edges.stopped).not.toHaveBeenCalled()
  })

  it('stops a borrowed harness once it is the last window out', async () => {
    // The owner window closed first (or died without unregistering, which is
    // what prunes its entry). Leaving now would strand the process with no
    // window left to stop it, so the last one standing ends it.
    edges.running = true
    edges.adopted = true
    const dir = publishAnotherWindow()
    rmSync(path.join(dir, 'other-win.json'), { force: true })
    deactivate()
    await settle()
    expect(edges.stopped).toHaveBeenCalledTimes(1)
    expect(edges.released).not.toHaveBeenCalled()
  })

  it('leaves the harness running when the phonebook cannot be read at all', async () => {
    // A directory this window cannot READ is not an empty phonebook, and guessing
    // solitude from a failed `readdir` is how a window that could not look
    // tree-kills the agent another window is watching. So the disposer takes the
    // crowd branch: let go of the process, never end it. A file standing in the
    // folder's place fails the read the same way on every platform, without
    // needing a permissions race this suite would lose anyway.
    edges.running = true
    const editors = path.join(storage, 'dsh-home', 'vllmc', 'editors')
    mkdirSync(path.dirname(editors), { recursive: true })
    writeFileSync(editors, 'a file where the phonebook belongs')
    deactivate()
    await settle()
    expect(edges.released).toHaveBeenCalledTimes(1)
    expect(edges.stopped).not.toHaveBeenCalled()
  })

  it('publishes itself into the phonebook and takes that entry back when it closes', async () => {
    // The other half of the ownership law. A window belongs in the book from the
    // moment it has a control channel, and the entry is a live address plus a live
    // bearer token: left behind by a closed window it is a route nobody owns, and
    // it keeps telling the next window it is not alone, so the harness is never
    // stopped. The harness itself never comes up here (the runtime edge throws),
    // which is the point: publishing is not conditional on a running harness.
    setInstalled(true)
    await runCommand('vllm-copilot.harness.start')
    const dir = path.join(storage, 'dsh-home', 'vllmc', 'editors')
    const mine = readdirSync(dir)
    expect(mine).toHaveLength(1)
    const entry = JSON.parse(readFileSync(path.join(dir, mine[0]), 'utf8'))
    expect(entry.pid).toBe(process.pid)
    expect(entry.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    expect(entry.token).toBeTruthy()
    // This window has no folder open, and the entry says so. The folders ARE the
    // routing key, so claiming one this window cannot open files in would hand it
    // sessions it can only fail.
    expect(entry.folders).toEqual([])
    // Adding a root republishes the entry: from that moment a session working in
    // the new folder belongs to this window, and only a republish says so.
    mock.workspace.workspaceFolders = [{ uri: { fsPath: 'C:\\project' } }]
    try {
      fire('onDidChangeWorkspaceFolders')
      expect(JSON.parse(readFileSync(path.join(dir, mine[0]), 'utf8')).folders).toEqual(['C:\\project'])
    } finally {
      mock.workspace.workspaceFolders = undefined
    }    deactivate()
    await settle()
    expect(existsSync(path.join(dir, mine[0]))).toBe(false)
  })

  it('takes nothing with it that belongs to another window', async () => {
    // The entry a closing window deletes is its OWN, keyed by the id it was born
    // with. Delete the wrong one — a constant, or somebody else's file — and the
    // next window believes it is alone and stops a harness that still has a user.
    edges.running = true
    const dir = publishAnotherWindow('other-win')
    const before = readFileSync(path.join(dir, 'other-win.json'), 'utf8')
    deactivate()
    await settle()
    expect(existsSync(path.join(dir, 'other-win.json'))).toBe(true)
    expect(readFileSync(path.join(dir, 'other-win.json'), 'utf8')).toBe(before)
  })

  it('publishes into the phonebook on activation when already installed, without waiting for Start', async () => {
    // A second VS Code window that never ran Start/Open (for example using DSH
    // in an external browser, or opened before Window A started DSH) still needs
    // a phonebook entry so Window A does not stop the shared harness on close.
    setInstalled(true)
    // Re-activate with the runtime already present on disk.
    deactivate()
    await settle()
    context = {
      extensionPath: repo,
      extensionUri: { fsPath: repo },
      extension: { packageJSON: JSON.parse(readFileSync(path.join(repo, 'package.json'), 'utf8')) },
      globalStorageUri: { fsPath: storage },
      subscriptions: [],
    }
    activateHarness(context, { getConfig: () => ({ servers: [], models: [] }), recordExternalRequests: () => {} })
    await vi.waitFor(() => {
      const dir = path.join(storage, 'dsh-home', 'vllmc', 'editors')
      expect(existsSync(dir) && readdirSync(dir).length === 1).toBe(true)
    })
    const dir = path.join(storage, 'dsh-home', 'vllmc', 'editors')
    const [file] = readdirSync(dir)
    deactivate()
    await settle()
    expect(existsSync(path.join(dir, file))).toBe(false)
  })

  it('adopts and stops a handed-off harness when this window is the last one out', async () => {
    // Window A spawned the harness and closed while this window was open (so
    // Window A called release() instead of stop()). This window never spawned
    // or explicitly adopted the harness, yet as the last window out it must
    // still stop the live survivor named in the pid record — after probing its
    // URL so a stale record naming a recycled pid is never killed.
    const { createServer } = await import('node:http')
    const server = createServer((_req, res) => res.end('ok'))
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address()
    try {
      const pidFile = path.join(storage, 'dsh-home', 'vllmc', 'dsh.pid')
      mkdirSync(path.dirname(pidFile), { recursive: true })
      writePidRecord(pidFile, {
        pid: process.pid,
        startedAt: new Date().toISOString(),
        profile: 'vllmc',
        dshVersion: pinned,
        url: `http://127.0.0.1:${port}/?token=handoff`,
      })
      deactivate()
      await vi.waitFor(() => {
        expect(edges.stopped).toHaveBeenCalledTimes(1)
      })
      expect(edges.released).not.toHaveBeenCalled()
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  })

  it('cancels the restart a settings edit had queued the moment the user stops the harness', async () => {
    edges.running = true
    editAHarnessSetting()
    // Inside the debounce: this is the window the user has to beat, and the
    // whole reason Stop and auto-restart need a word with each other.
    await vi.advanceTimersByTimeAsync(300)
    expect(vi.getTimerCount()).toBe(1)
    await runCommand('vllm-copilot.harness.stop')
    await settle()
    expect(edges.stopped).toHaveBeenCalledTimes(1)
    // The Stop took the queued restart with it: no timer is left holding a
    // resurrection nobody asked for.
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(2000)
    await settle()
    // The disarmed supervisor still reports the harness live, so nothing but
    // the cancelled timer keeps this window from restarting it: a second stop
    // here is `bridge.restart()` stopping a harness that is already down, and
    // `started` is the tripwire for the harness climbing back up on its own.
    expect(edges.stopped).toHaveBeenCalledTimes(1)
    expect(edges.started).not.toHaveBeenCalled()
    expect(recorder.errors).toEqual([])
  })

  it('does not resurrect a harness that came down while the restart was queued', async () => {
    edges.running = true
    editAHarnessSetting()
    await vi.advanceTimersByTimeAsync(300)
    // Armed and still waiting: without a timer that actually fires, this case
    // would prove nothing about what happens when it does.
    expect(vi.getTimerCount()).toBe(1)
    // Another window's Stop, or this harness dying, lands while the debounce
    // waits. The verdict is taken when the timer FIRES, from what is true then,
    // not from the picture the settings edit saw.
    edges.running = false
    await vi.advanceTimersByTimeAsync(2000)
    await settle()
    expect(edges.stopped).not.toHaveBeenCalled()
    expect(edges.started).not.toHaveBeenCalled()
    expect(recorder.errors).toEqual([])
  })
})

/**
 * The shared pid record is the only thing standing between this window's
 * Uninstall / Install-or-Update and a harness ANOTHER window is running. While
 * that harness is still booting its record carries `url: ''`, so the URL probe
 * alone answers "nothing here" - and this window deletes the tree under it
 * (uninstall) or rewrites the patch layer and runtime under it (update).
 */
describe('a harness another window owns', () => {
  const pidFile = () => path.join(storage, 'dsh-home', 'vllmc', 'dsh.pid')

  /** A pid record naming a process this window never spawned. */
  function record(pid) {
    mkdirSync(path.dirname(pidFile()), { recursive: true })
    writeFileSync(pidFile(), JSON.stringify({ pid, startedAt: new Date().toISOString(), profile: 'vllmc', dshVersion: 'x', url: '' }), 'utf8')
  }

  beforeEach(async () => {
    clearNotices()
    setInstalled(true)
    await activateHarness(context)
    // Another window's harness: alive, still booting (`url: ''`).
    record(process.pid)
    clearNotices()
    // AFTER the reset: `clearNotices` empties the registry back to nothing.
    recorder.registry = { servers: [SERVER], models: [MODEL] }
  })

  afterEach(() => {
    edges.running = false
  })

  // These cross the stop confirmation, so they run the command directly:
  // `runCommand` swallows a rejection, and a takeover that died for a boring
  // reason must not look like a pass.
  const uninstall = () =>
    recorder.commands.get('vllm-copilot.harness.uninstall')().then(
      () => undefined,
      (err) => String(err),
    )

  it('asks to stop a harness this window never started, and hands it back untouched when the user declines', async () => {
    expect(await uninstall()).toBeUndefined()
    const stop = recorder.warnings.find((w) => w.items?.includes('Stop and continue'))
    expect(stop).toBeDefined()
    expect(stop.options.modal).toBe(true)
    // It says plainly who really runs it - the other window, or one that has
    // already closed - and that the stop happens HERE, which is the whole
    // point: "stop it there first" used to be a dead end when there was no
    // there any more.
    expect(stop.message).toContain('not this one')
    expect(edges.stopped).not.toHaveBeenCalled()
    expect(recorder.errors).toEqual([])
    // The take-over made for this modal goes straight back: harness, record
    // and tree all untouched.
    expect(edges.released).toHaveBeenCalledTimes(1)
    expect(existsSync(path.join(storage, 'dsh-home', 'runtime', INSTALL_STAMP_FILE))).toBe(true)
  })

  it('stops a harness another window started once the user says so, then deletes the home', async () => {
    recorder.warningReply = (message) =>
      message === 'Uninstall the DeepSeek Harness?' ? 'Uninstall' : message.includes('not this one') ? 'Stop and continue' : undefined
    expect(await uninstall()).toBeUndefined()
    expect(edges.stopped).toHaveBeenCalledTimes(1)
    expect(edges.released).not.toHaveBeenCalled()
    expect(recorder.errors).toEqual([])
    expect(existsSync(path.join(storage, 'dsh-home'))).toBe(false)
    expect(recorder.infos.some((m) => m.includes('uninstalled ('))).toBe(true)
  })

  it('refuses Install or Update before the prereq probe, the picker and any write', async () => {
    await runCommand('vllm-copilot.harness.installOrUpdate')
    await settle()
    expect(recorder.warnings.map((w) => w.message)).toEqual([
      'The DeepSeek Harness is running (started from another window); stop it there before updating.',
    ])
    expect(recorder.quickPicks).toBe(0)
    expect(recorder.progress).toBe(0)
    expect(edges.preflight).not.toHaveBeenCalled()
    expect(edges.runtime).not.toHaveBeenCalled()
    expect(existsSync(path.join(storage, 'dsh-home', 'runtime', INSTALL_STAMP_FILE))).toBe(true)
  })

  it('a DEAD pid record is no excuse: the uninstall confirm still arrives', async () => {
    // A harness that crashed leaves its file behind. Reading the record as
    // "running" then would wedge both commands behind a process nobody can stop.
    record(spawnSync(process.execPath, ['-e', '']).pid)
    await runCommand('vllm-copilot.harness.uninstall')
    await settle()
    expect(recorder.warnings.map((w) => w.message)).toEqual(['Uninstall the DeepSeek Harness?'])
    expect(existsSync(path.join(storage, 'dsh-home', 'runtime', INSTALL_STAMP_FILE))).toBe(true)
  })
})

describe('activation consent reconciliation (survivor harness)', () => {
  it('re-asserts an OFF setting over a stale ON marker', async () => {
    // A harness survived from before this window; the user switched recording
    // off while the extension was closed. Activation must correct the marker
    // before anything can adopt that survivor.
    const vllmc = path.join(storage, 'dsh-home', 'vllmc')
    mkdirSync(vllmc, { recursive: true })
    writeFileSync(path.join(vllmc, 'capture.flag'), 'on', 'utf8')
    await activateHarness(context)
    expect(readFileSync(path.join(vllmc, 'capture.flag'), 'utf8')).toBe('off')
  })

  it('says so loudly when the stale marker refuses to flip off', async () => {
    const vllmc = path.join(storage, 'dsh-home', 'vllmc')
    mkdirSync(path.join(vllmc, 'capture.flag'), { recursive: true }) // a DIRECTORY refuses the write
    await activateHarness(context)
    expect(recorder.warnings.some((w) => w.message.includes('could not be set to "off"'))).toBe(true)
  })
})

describe('openInBrowser and optional autoStart', () => {
  it('openInBrowser passes the live harness URL straight to openExternal without double-resolving asExternalUri', async () => {
    setInstalled(true)
    edges.running = true
    edges.url = 'http://127.0.0.1:41234/?token=abc123'
    await activateHarness(context)
    await runCommand('vllm-copilot.harness.openInBrowser')
    expect(recorder.openedExternal).toEqual(['http://127.0.0.1:41234/?token=abc123'])
    expect(recorder.asExternalCalls).toBe(0)
  })

  it('autoStart stays dormant when uninstalled and stays silent when no model is configured', async () => {
    edges.preflight.mockClear()
    edges.runtime.mockClear()
    edges.started.mockClear()
    recorder.registry = { servers: [], models: [], autoStart: 'start' }
    await activateHarness(context)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(edges.preflight).not.toHaveBeenCalled()
    expect(edges.runtime).not.toHaveBeenCalled()
    expect(edges.started).not.toHaveBeenCalled()
    expect(recorder.warnings).toEqual([])

    // Now installed, still no models: skips quietly with no setup popup.
    setInstalled(true)
    await activateHarness(context)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(edges.preflight).not.toHaveBeenCalled()
    expect(edges.runtime).not.toHaveBeenCalled()
    expect(edges.started).not.toHaveBeenCalled()
    expect(recorder.warnings).toEqual([])
  })

  it('autoStart triggers a start after the settle delay when installed and a model is configured', async () => {
    setInstalled(true)
    recorder.registry = { servers: [SERVER], models: [MODEL], autoStart: 'start' }
    edges.preflight.mockClear()
    await activateHarness(context)
    expect(edges.preflight).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(3_100)
    await settle()
    expect(edges.preflight).toHaveBeenCalledTimes(1)
  })
})

describe('manifest commandPalette gating (dormant until installed)', () => {
  it('offers only Install or Update Harness and Prerequisites in the Command Palette before installation', () => {
    const pkg = JSON.parse(readFileSync(path.join(repo, 'package.json'), 'utf8'))
    const harnessCmds = pkg.contributes.commands
      .map((entry) => entry.command)
      .filter((id) => id.startsWith('vllm-copilot.harness.'))
    const paletteById = new Map(
      pkg.contributes.menus.commandPalette.map((entry) => [entry.command, entry.when]),
    )
    // The two pre-install doors are deliberate: one installs, the other only
    // reads the machine. Every other harness command carries an explicit gate
    // so a user who never installed the harness is not greeted by a wall of
    // harness commands in Ctrl+Shift+P.
    const preinstall = new Set(['vllm-copilot.harness.installOrUpdate', 'vllm-copilot.harness.checkPrerequisites'])
    const ungated = harnessCmds.filter((id) => {
      if (preinstall.has(id)) return false
      const when = paletteById.get(id)
      return !when || (when !== 'false' && !when.includes('vllm-copilot.harness.installed') && !when.includes('vllm-copilot.harness.running')) || when === '!vllm-copilot.harness.running'
    })
    expect(ungated).toEqual([])
    expect(paletteById.has('vllm-copilot.harness.checkPrerequisites')).toBe(true)
    expect(paletteById.get('vllm-copilot.harness.checkPrerequisites')).toBeUndefined()
    expect(paletteById.get('vllm-copilot.harness.start')).toBe('false')
    expect(paletteById.get('vllm-copilot.harness.openNewView')).toBe('false')
    expect(paletteById.get('vllm-copilot.harness.openSettings')).toBe('false')
    expect(paletteById.get('vllm-copilot.harness.sweepStaleTabs')).toBe('false')
  })
})

describe('opening a harness that is not installed', () => {
  // Every start path installs a missing runtime from npm, which is right for
  // Start and Install and wrong for "show me what is there". The palette and the
  // sidebar gate these commands on `installed || running`, and that context key
  // refreshes only when a window regains focus, so a second window nobody has
  // looked at since another window uninstalled still offers them - and running one
  // pulled the whole harness back down, which reads as an uninstall that failed.
  const openers = ['vllm-copilot.harness.open', 'vllm-copilot.harness.openNewView', 'vllm-copilot.harness.openInBrowser']
  for (const command of openers) {
    it(`${command} names the missing harness instead of installing one`, async () => {
      setInstalled(false)
      await activateHarness(context)
      clearNotices()
      // Configured, so the answer below cannot be the model gate answering first.
      recorder.registry = { servers: [SERVER], models: [MODEL] }
      await runCommand(command)

      expect(recorder.infos.some((m) => m.includes('not installed'))).toBe(true)
      expect(edges.runtime).not.toHaveBeenCalled()
      expect(edges.started).not.toHaveBeenCalled()
      expect(recorder.progress).toBe(0)
      expect(recorder.openedExternal).toEqual([])
    })
  }
})

describe('an uninstall that meets a harness nobody recorded', () => {
  // The pid record cannot prove the folder is free: it names one launcher, and it
  // is cleared BEFORE the kill that launcher authorises, while dsh servers and
  // session processes detach from it entirely. So an uninstall asks the process
  // table, and ends what it finds only on the user's word.
  //
  // These are the first cases in this file to cross the confirm into a real
  // delete, so they run the command directly: `runCommand` swallows a rejection,
  // and a delete that died for a boring reason must not look like a pass.
  const ready = (holders, answer) => {
    setInstalled(true)
    // The start lock lives in the profile directory, which a real install always
    // leaves behind; `setInstalled` writes only the runtime stamp.
    mkdirSync(path.join(storage, 'dsh-home', 'vllmc'), { recursive: true })
    edges.holders = holders
    recorder.warningReply = (message) => (message.startsWith('Uninstall the DeepSeek Harness?') ? 'Uninstall' : answer)
  }
  const uninstall = () =>
    recorder.commands.get('vllm-copilot.harness.uninstall')().then(
      () => undefined,
      (err) => String(err),
    )

  it('names the unrecorded processes and ends them once the user agrees', async () => {
    await activateHarness(context)
    clearNotices()
    // One launcher and one process that merely has the path in its arguments: the
    // consent dialog has to show WHICH, because it cannot tell them apart either.
    ready([{ pid: 4242, name: 'node.exe' }, { pid: 4243, name: 'cmd.exe' }], 'End them and continue')

    expect(await uninstall()).toBeUndefined()
    expect(recorder.warnings.some((w) => w.message.includes('cmd.exe (pid 4243)'))).toBe(true)
    expect(edges.swept).toHaveBeenCalledTimes(1)
    expect(String(edges.swept.mock.calls[0][0]).endsWith('dsh-home')).toBe(true)
    expect(recorder.errors).toEqual([])
    expect(recorder.infos.some((m) => m.includes('uninstalled ('))).toBe(true)
  })

  it('deletes nothing while the user will not end them', async () => {
    await activateHarness(context)
    clearNotices()
    ready([{ pid: 4242, name: 'node.exe' }], undefined)

    expect(await uninstall()).toBeUndefined()
    expect(edges.swept).not.toHaveBeenCalled()
    expect(recorder.infos.some((m) => m.includes('uninstalled ('))).toBe(false)
    expect(existsSync(path.join(storage, 'dsh-home'))).toBe(true)
  })

  it('deletes straight away, and says nothing about processes, when the table is clear', async () => {
    await activateHarness(context)
    clearNotices()
    ready([], 'End them and continue')

    expect(await uninstall()).toBeUndefined()
    expect(recorder.warnings.some((w) => w.message.includes('name that folder in their command line'))).toBe(false)
    expect(edges.swept).not.toHaveBeenCalled()
    expect(recorder.errors).toEqual([])
    expect(existsSync(path.join(storage, 'dsh-home'))).toBe(false)
  })
})

describe('a delete that stopped short', () => {
  // The failure mode that actually bites on Windows: the child-by-child walk
  // takes every file, the last delete - the folder itself - is refused, and
  // the report used to call the whole thing failed while every byte of the
  // harness was already gone. (Measured 2026-12-11: the user restarted VS
  // Code to find an uninstalled harness behind a FAILED toast.) These cases
  // drive the reporting layer with a stand-in delete, because the walk
  // itself and its real parked-holder case belong to removeTree.test.ts.
  const uninstall = () =>
    recorder.commands.get('vllm-copilot.harness.uninstall')().then(
      () => undefined,
      (err) => String(err),
    )
  const EPERM = () => Object.assign(new Error("EPERM: operation not permitted, access denied '" + path.join(storage, 'dsh-home') + "'"), { code: 'EPERM' })
  const startFlow = () => {
    setInstalled(true)
    mkdirSync(path.join(storage, 'dsh-home', 'vllmc'), { recursive: true })
    writeFileSync(path.join(storage, 'dsh-home', '.credentials.yaml'), 'a secret', 'utf8')
  }
  afterEach(() => {
    edges.removeTree = null
  })

  it('reports an uninstalled harness, not a failure, when the folder finally gave way', async () => {
    await activateHarness(context)
    clearNotices()
    startFlow()
    recorder.warningReply = (message) => (message.startsWith('Uninstall the DeepSeek Harness?') ? 'Uninstall' : undefined)
    edges.removeTree = async (root) => {
      rmSync(root, { recursive: true, force: true }) // the walk got everything...
      throw EPERM() // ...and the last attempt still reported a denial
    }

    expect(await uninstall()).toBeUndefined()
    expect(recorder.errors).toEqual([])
    expect(recorder.infos.some((m) => m.includes('uninstalled ('))).toBe(true)
    expect(existsSync(path.join(storage, 'dsh-home'))).toBe(false)
  })

  it('says every file is gone and offers the empty folder when only the shell is held', async () => {
    await activateHarness(context)
    clearNotices()
    startFlow()
    edges.removeTree = async (root) => {
      for (const name of readdirSync(root)) rmSync(path.join(root, name), { recursive: true, force: true })
      throw EPERM() // something stands inside the folder itself
    }
    recorder.warningReply = (message) => {
      if (message.startsWith('Uninstall the DeepSeek Harness?')) return 'Uninstall'
      if (message.includes('empty folder')) {
        // The user closed the terminal between the report and the click.
        edges.removeTree = null
        return 'Remove Empty Folder'
      }
      return undefined
    }

    expect(await uninstall()).toBeUndefined()
    expect(recorder.errors).toEqual([])
    const report = recorder.warnings.find((w) => w.items?.includes('Remove Empty Folder'))
    expect(report).toBeDefined()
    expect(report.message).toContain('every file')
    expect(report.message).toContain('delete the empty folder manually')
    expect(report.message).toContain('does not request elevation')
    expect(report.items).toContain('Open Folder')
    // Nothing of the user's survived the walk, and the click takes the shell.
    expect(existsSync(path.join(storage, 'dsh-home'))).toBe(false)
    expect(recorder.infos.some((m) => m.includes('empty harness folder is gone'))).toBe(true)
  })

  it('handles the user choosing Open Folder for an emptied shell', async () => {
    await activateHarness(context)
    clearNotices()
    startFlow()
    edges.removeTree = async (root) => {
      for (const name of readdirSync(root)) rmSync(path.join(root, name), { recursive: true, force: true })
      throw EPERM()
    }
    recorder.warningReply = (message) => {
      if (message.startsWith('Uninstall the DeepSeek Harness?')) return 'Uninstall'
      if (message.includes('empty folder')) return 'Open Folder'
      return undefined
    }

    expect(await uninstall()).toBeUndefined()
    // Opening the locked folder itself would make it a holder again. Reveal
    // its parent so the user can delete the leftover safely.
    expect(recorder.openedExternal).toContain(storage)
    expect(recorder.openedExternal).not.toContain(path.join(storage, 'dsh-home'))
  })

  it('never recursively deletes files another window creates before Remove Empty Folder is clicked', async () => {
    await activateHarness(context)
    clearNotices()
    startFlow()
    const root = path.join(storage, 'dsh-home')
    const newcomer = path.join(root, 'keep-me.txt')
    edges.removeTree = async (folder) => {
      for (const name of readdirSync(folder)) rmSync(path.join(folder, name), { recursive: true, force: true })
      throw EPERM()
    }
    recorder.warningReply = (message) => {
      if (message.startsWith('Uninstall the DeepSeek Harness?')) return 'Uninstall'
      if (message.includes('empty folder')) {
        // Between the report and the click, another window installs here.
        writeFileSync(newcomer, 'new harness data', 'utf8')
        return 'Remove Empty Folder'
      }
      return undefined
    }

    expect(await uninstall()).toBeUndefined()
    expect(existsSync(newcomer)).toBe(true)
    expect(readFileSync(newcomer, 'utf8')).toBe('new harness data')
    expect(recorder.warnings.some((w) => w.message.includes('no longer empty'))).toBe(true)
  })

  it('reports an emptied folder that disappeared before Remove Empty Folder is clicked', async () => {
    await activateHarness(context)
    clearNotices()
    startFlow()
    const root = path.join(storage, 'dsh-home')
    edges.removeTree = async (folder) => {
      for (const name of readdirSync(folder)) rmSync(path.join(folder, name), { recursive: true, force: true })
      throw EPERM()
    }
    recorder.warningReply = (message) => {
      if (message.startsWith('Uninstall the DeepSeek Harness?')) return 'Uninstall'
      if (message.includes('empty folder')) {
        rmSync(root, { recursive: true, force: true })
        return 'Remove Empty Folder'
      }
      return undefined
    }

    expect(await uninstall()).toBeUndefined()
    expect(recorder.errors).toEqual([])
    expect(recorder.infos.some((m) => m.includes('already gone'))).toBe(true)
  })

  it('still reports a real failure with the survivors named when files remain', async () => {
    await activateHarness(context)
    clearNotices()
    startFlow()
    recorder.warningReply = (message) => (message.startsWith('Uninstall the DeepSeek Harness?') ? 'Uninstall' : undefined)
    edges.removeTree = async () => {
      throw EPERM() // nothing went at all
    }

    expect(await uninstall()).toBeUndefined()
    expect(recorder.infos.some((m) => m.includes('uninstalled ('))).toBe(false)
    const failure = recorder.errors.find((e) => e.items?.includes('Try Again'))
    expect(failure).toBeDefined()
    expect(failure.message).toContain('only partly uninstalled')
    expect(failure.message).toContain('We removed what we could')
    expect(failure.message).toContain('The delete reported:')
    expect(failure.message).toContain('EPERM')
    expect(failure.message).toContain('delete the folder manually')
    expect(failure.message).toContain('does not request elevation')
    expect(failure.message).toContain('.credentials.yaml')
    expect(failure.items).toContain('Open Folder')
    expect(existsSync(path.join(storage, 'dsh-home'))).toBe(true)
  })

  it('opens the containing folder for manual cleanup instead of the locked directory', async () => {
    await activateHarness(context)
    clearNotices()
    startFlow()
    recorder.warningReply = (message) => (message.startsWith('Uninstall the DeepSeek Harness?') ? 'Uninstall' : undefined)
    recorder.errorReply = 'Open Folder'
    edges.removeTree = async () => {
      throw EPERM()
    }

    expect(await uninstall()).toBeUndefined()
    expect(recorder.openedExternal).toContain(storage)
    expect(recorder.openedExternal).not.toContain(path.join(storage, 'dsh-home'))
  })

  it('finishes on retry even after a prior pass already deleted vllmc (no ENOENT on start.lock)', async () => {
    await activateHarness(context)
    clearNotices()
    startFlow()
    recorder.warningReply = (message) => (message.startsWith('Uninstall the DeepSeek Harness?') ? 'Uninstall' : undefined)
    // First pass: removeChildren deletes vllmc (where start.lock lives) while
    // another child (runtime) refuses with EPERM.
    edges.removeTree = async (root) => {
      rmSync(path.join(root, 'vllmc'), { recursive: true, force: true })
      throw EPERM()
    }

    expect(await uninstall()).toBeUndefined()
    expect(existsSync(path.join(storage, 'dsh-home', 'vllmc'))).toBe(false)
    expect(existsSync(path.join(storage, 'dsh-home', 'runtime'))).toBe(true)

    // Second pass ("Try Again"): holder is gone, real removeTree runs, and
    // acquiring the start lock must not fail with ENOENT because vllmc is gone.
    clearNotices()
    recorder.warningReply = (message) => (message.startsWith('Uninstall the DeepSeek Harness?') ? 'Uninstall' : undefined)
    edges.removeTree = null

    expect(await uninstall()).toBeUndefined()
    expect(recorder.errors).toEqual([])
    expect(recorder.infos.some((m) => m.includes('uninstalled ('))).toBe(true)
    expect(existsSync(path.join(storage, 'dsh-home'))).toBe(false)
  })
})

describe('an uninstall that finds nothing to delete', () => {
  it('answers "not installed" instead of the junction refusal when the folder is gone', async () => {
    // The stale-palette case: another window already deleted the home, or a
    // "Try Again" landed after the folder finally gave way. `deletableWithin`
    // reads a missing folder exactly like a planted junction, and the
    // something-replaced-that-folder alarm at a finished uninstall is a lie.
    setInstalled(false)
    await activateHarness(context)
    clearNotices()
    expect(existsSync(path.join(storage, 'dsh-home'))).toBe(false)

    await recorder.commands.get('vllm-copilot.harness.uninstall')()
    expect(recorder.warnings).toEqual([])
    expect(recorder.errors).toEqual([])
    expect(recorder.progress).toBe(0)
    expect(recorder.infos.some((m) => m.includes('not installed'))).toBe(true)
  })

  it('refuses while another window is mid-install or mid-boot under the start lock', async () => {
    setInstalled(true)
    const vllmc = path.join(storage, 'dsh-home', 'vllmc')
    mkdirSync(vllmc, { recursive: true })
    // A live holder that is NOT this process: a node parked for half a minute
    // is the booting peer. A takeover or a process sweep under it would kill
    // its boot and then refuse to delete, so nothing here may run.
    const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore', windowsHide: true })
    try {
      writeFileSync(path.join(vllmc, 'start.lock'), `${holder.pid}\n`, 'utf8')
      await activateHarness(context)
      clearNotices()

      await recorder.commands.get('vllm-copilot.harness.uninstall')()
      expect(recorder.warnings.map((w) => w.message)).toEqual([
        'Another editor window is installing or starting the harness; try the uninstall again once it reports. Nothing was deleted.',
      ])
      expect(recorder.progress).toBe(0)
      expect(existsSync(path.join(storage, 'dsh-home', 'runtime', INSTALL_STAMP_FILE))).toBe(true)
    } finally {
      holder.kill()
    }
  })

  it('clears an empty shell a held delete left behind, at activation', async () => {
    // The next activation is the moment nothing holds the shell any more,
    // and this is the deferral that finishes the uninstall nobody clicked.
    mkdirSync(path.join(storage, 'dsh-home'), { recursive: true })
    await activateHarness(context)
    expect(existsSync(path.join(storage, 'dsh-home'))).toBe(false)
  })

  it('leaves a non-empty debris folder standing at activation', async () => {
    mkdirSync(path.join(storage, 'dsh-home', 'vllmc'), { recursive: true })
    await activateHarness(context)
    expect(existsSync(path.join(storage, 'dsh-home'))).toBe(true)
  })
})

describe('the dsh version a user pinned by hand', () => {
  /** The other half of the pair this feature is about: what is on disk, by hand. */
  function installedDsh(version) {
    const pkg = path.join(storage, 'dsh-home', 'runtime', 'node_modules', '@deepseek-ai', 'dsh')
    mkdirSync(pkg, { recursive: true })
    writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ version }), 'utf8')
  }

  it('names the mismatch before booting, and starts nothing while it is unanswered', async () => {
    // Named breakage: `dshVersion` survives an extension update, and the plugin this
    // build stages declares the exact dsh it was certified against, so dsh refuses to
    // load it on any other. The harness then comes up with no model catalog and the
    // only explanation is a line in the log. The mismatch is now a question, asked
    // before any of that.
    clearNotices()
    setInstalled(true)
    installedDsh('0.2.2-rc.5')
    await activateHarness(context)
    clearNotices()
    recorder.registry = { servers: [SERVER], models: [MODEL], dshVersion: '0.2.2-rc.5' }
    expect(pinned).not.toBe('0.2.2-rc.5')

    await runCommand('vllm-copilot.harness.start')
    const warn = recorder.warnings.find((w) => w.message.includes('0.2.2-rc.5'))
    expect(warn, `nothing named the pinned version: ${JSON.stringify(recorder.warnings)}`).toBeDefined()
    expect(warn.message).toContain(pinned)
    expect(warn.items).toEqual([`Use ${pinned}`, 'Start 0.2.2-rc.5 anyway'])
    // No answer is an answer: the gate sits before the staging and the launch.
    expect(edges.runtime).not.toHaveBeenCalled()
    expect(edges.started).not.toHaveBeenCalled()
    expect(recorder.configWrites).toEqual([])
  })

  it('asks nobody anything when the pin is the certified version', async () => {
    clearNotices()
    setInstalled(true)
    installedDsh(pinned)
    await activateHarness(context)
    clearNotices()
    recorder.registry = { servers: [SERVER], models: [MODEL], dshVersion: pinned }
    await runCommand('vllm-copilot.harness.start')
    expect(recorder.warnings.find((w) => w.message.includes('pinned to'))).toBeUndefined()
  })

  it('asks nobody anything about the setting most users never touched', async () => {
    // The ordinary case, and the one worth pinning: an empty `dshVersion` means the
    // certified version, so there is no mismatch to ask about, and this window has
    // to stay as silent as it was before the question existed.
    clearNotices()
    setInstalled(true)
    installedDsh(pinned)
    await activateHarness(context)
    clearNotices()
    recorder.registry = { servers: [SERVER], models: [MODEL] }
    await runCommand('vllm-copilot.harness.start')
    expect(recorder.warnings.find((w) => w.message.includes('pinned to'))).toBeUndefined()
  })

  it('shows which dsh is on disk and which one this build certifies, on the row that fixes it', async () => {
    // The section carried no harness version at all, so the two numbers a user needs
    // before clicking Update were only in Show Status or in a download already under
    // way. They now ride the row that performs the change.
    clearNotices()
    setInstalled(true)
    installedDsh('0.2.2-rc.5')
    await activateHarness(context)
    clearNotices()

    const top = await recorder.treeProvider.getChildren()
    const group = top.find((item) => item.id === 'harness:group:maintenance')
    expect(group, `no Maintenance group among ${rows().join(', ')}`).toBeDefined()
    const kids = await recorder.treeProvider.getChildren(group)
    const update = kids.find((item) => item.command?.command === 'vllm-copilot.harness.installOrUpdate')
    expect(update, 'no Install or Update row').toBeDefined()
    expect(update.description).toBe(`dsh 0.2.2-rc.5 installed, ${pinned} certified`)

    // Current, and the row says the one thing that is true instead of a comparison.
    installedDsh(pinned)
    recorder.treeProvider.refresh()
    const same = (await recorder.treeProvider.getChildren(group)).find(
      (item) => item.command?.command === 'vllm-copilot.harness.installOrUpdate',
    )
    expect(same.description).toBe(`dsh ${pinned}`)
  })
})
