/**
 * The privacy view at its real seams: the tree rows it renders, the internal
 * commands it registers itself, the `.gitignore` door, and the on-demand data
 * map — against a home, a workspace, a temp root and a "home dir" that are all
 * `mkdtemp` fixtures. Nothing here may touch a real editor storage, a real
 * `%TEMP%` or a real `~/.dsh`, and nothing here may write a setting: the whole
 * point of the view is that it can LOOK at Microsoft's switches without
 * touching them.
 *
 * The two clauses that decide most of what follows. FIRST, DORMANCY (ruling 5):
 * rendering the section creates no folder, and while the runtime stamp is absent
 * the harness cleanup row does not exist at all. SECOND, RULING 9: prompt text,
 * titles, hostnames and keys are seeded as canaries into the very files the
 * data map measures, and the document must not contain one of them — it counts
 * bytes precisely because it never reads them.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as vscode from 'vscode'
import {
  buildPrivacyDataReport,
  discoverSiblingStorageDirs,
  PrivacyTreeProvider,
} from '../src/vscode/ui/privacyView.js'
import { bridgePaths } from '../src/vscode/harness/paths.js'
import { INSTALL_STAMP_FILE, isDshRuntimeInstalled } from '../src/vscode/harness/runtime.js'
import { spillSessionDirName } from '../src/vscode/harness/sessionStore.js'

const w = vscode.window as any
const c = vscode.commands as any
const ws = vscode.workspace as any

const originals = {
  showQuickPick: w.showQuickPick,
  showInformationMessage: w.showInformationMessage,
  showErrorMessage: w.showErrorMessage,
  showTextDocument: w.showTextDocument,
  withProgress: w.withProgress,
  openTextDocument: ws.openTextDocument,
  getConfiguration: ws.getConfiguration,
  workspaceFolders: ws.workspaceFolders,
  executeCommand: c.executeCommand,
  onDidChangeConfiguration: ws.onDidChangeConfiguration,
  onDidChangeWorkspaceFolders: ws.onDidChangeWorkspaceFolders,
  onDidSaveTextDocument: ws.onDidSaveTextDocument,
}

// ── Prompt-derived canaries (ruling 9): they live INSIDE the measured files ─
const PROMPT_CANARY = 'PROMPT-canary the hidden instructions'
const TITLE_CANARY = 'TITLE-canary fix the overlay'
const SECRET_CANARY = 'sk-SECRET-canary-abcdef'
const HOST_CANARY = 'https://seeded-hostname.invalid.example:8443/v1'

/** A pid this machine is not handing out: signal 0 answers "no such process". */
function deadPid(): number {
  for (const candidate of [123456, 4_000_123, 2_147_483_646]) {
    try {
      process.kill(candidate, 0)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EPERM') return candidate
    }
  }
  throw new Error('this machine has no unused pid to seed a dead subprocess spill with')
}

const DEAD_PID = deadPid()
const PROJECT = '--G-repo--'
const EXT_ID = 'system-sciences.vllm-copilot'

let storageDir: string
let workspaceRoot: string
let tempRoot: string
let homeDir: string
let siblingsRoot: string

let settings: Record<string, unknown>
let settingWrites: { section: string; key: string; value: unknown }[]
let infos: string[]
let errors: string[]
let executed: { command: string; args: unknown[] }[]
let quickPickItems: any[]
let quickPickResult: ((items: any[]) => any) | undefined
/** What the untitled markdown document was built FROM, and how it was shown. */
let draftedDocuments: { language?: string; content?: string }[]
let shownDocuments: { doc: unknown; options: unknown }[]
let configListeners: ((e: any) => any)[]
let folderListeners: ((e: any) => any)[]
let saveListeners: ((doc: { fileName: string }) => any)[]

let provider: PrivacyTreeProvider | undefined

function createProvider(deps: Partial<ConstructorParameters<typeof PrivacyTreeProvider>[0]> = {}): PrivacyTreeProvider {
  provider = new PrivacyTreeProvider({ storageDir, ...deps })
  return provider
}

function rows(): vscode.TreeItem[] {
  return (provider ?? createProvider()).getChildren() as vscode.TreeItem[]
}

function row(label: string): vscode.TreeItem {
  const found = rows().find(item => item.label === label)
  if (!found) throw new Error(`no privacy row labelled "${label}"`)
  return found
}

const iconOf = (item: vscode.TreeItem) => item.iconPath as unknown as { id: string; color?: { id: string } }
const tooltipOf = (item: vscode.TreeItem) => String((item.tooltip as { value?: string } | undefined)?.value ?? '')

/** A settings fake that records EVERY write, so "read-only toward Microsoft's
 *  keys" is an assertion over a list rather than a hope. */
function mockSettings() {
  ws.getConfiguration = (section?: string) => ({
    get: (key: string, def?: unknown) => (settings[key] !== undefined ? settings[key] : def),
    update: async (key: string, value: unknown) => {
      settingWrites.push({ section: section ?? '', key, value })
    },
    inspect: () => undefined,
    has: () => false,
  })
}

function put(file: string, content: string): string {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, content)
  return file
}

/** Make the harness READ as installed: the one stamp `harness.ts` trusts. */
function installRuntime(): string {
  const stamp = path.join(bridgePaths(storageDir).runtime, INSTALL_STAMP_FILE)
  mkdirSync(path.dirname(stamp), { recursive: true })
  writeFileSync(stamp, '1')
  return stamp
}

/** dsh-shaped session directory: `<home>/sessions/<project>/<id>/`. */
function sessionDir(home: string, id: string, content: string): string {
  const dir = path.join(home, 'sessions', PROJECT, id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), content)
  return dir
}

/** dsh's derived projection-cache row: the only plaintext holder of a title. */
function cacheRow(home: string, id: string, rowsBody: Record<string, unknown>): string {
  const dir = path.join(home, 'storages', 'session_projcache', 'sessions')
  mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `${id}.json`)
  writeFileSync(file, JSON.stringify({ record: { rows: rowsBody } }))
  return file
}

beforeEach(() => {
  storageDir = mkdtempSync(path.join(tmpdir(), 'vllmc-priv-store-'))
  workspaceRoot = mkdtempSync(path.join(tmpdir(), 'vllmc-priv-ws-'))
  tempRoot = mkdtempSync(path.join(tmpdir(), 'vllmc-priv-temp-'))
  homeDir = mkdtempSync(path.join(tmpdir(), 'vllmc-priv-home-'))
  siblingsRoot = mkdtempSync(path.join(tmpdir(), 'vllmc-priv-sibs-'))

  settings = {}
  settingWrites = []
  infos = []
  errors = []
  executed = []
  quickPickItems = []
  quickPickResult = undefined
  draftedDocuments = []
  shownDocuments = []
  configListeners = []
  folderListeners = []
  saveListeners = []
  provider = undefined

  c._registrations.length = 0
  mockSettings()
  ws.workspaceFolders = [{ uri: { fsPath: workspaceRoot } }]
  ws.onDidChangeConfiguration = (listener: (e: any) => any) => {
    configListeners.push(listener)
    return { dispose: () => {} }
  }
  ws.onDidChangeWorkspaceFolders = (listener: (e: any) => any) => {
    folderListeners.push(listener)
    return { dispose: () => {} }
  }
  ws.onDidSaveTextDocument = (listener: (doc: { fileName: string }) => any) => {
    saveListeners.push(listener)
    return { dispose: () => {} }
  }
  w.showQuickPick = async (items: any[]) => {
    quickPickItems = items
    return quickPickResult ? quickPickResult(items) : undefined
  }
  w.showInformationMessage = async (m: string) => { infos.push(m); return undefined }
  w.showErrorMessage = async (m: string) => { errors.push(m); return undefined }
  w.showTextDocument = async (doc: unknown, options?: unknown) => { shownDocuments.push({ doc, options }); return undefined }
  ws.openTextDocument = async (arg: { language?: string; content?: string }) => {
    draftedDocuments.push(arg)
    return { untitled: true, arg }
  }
  c.executeCommand = async (command: string, ...args: unknown[]) => { executed.push({ command, args }); return undefined }
})

afterEach(() => {
  provider?.dispose()
  provider = undefined
  Object.assign(w, {
    showQuickPick: originals.showQuickPick,
    showInformationMessage: originals.showInformationMessage,
    showErrorMessage: originals.showErrorMessage,
    showTextDocument: originals.showTextDocument,
    withProgress: originals.withProgress,
  })
  Object.assign(ws, {
    openTextDocument: originals.openTextDocument,
    getConfiguration: originals.getConfiguration,
    workspaceFolders: originals.workspaceFolders,
    onDidChangeConfiguration: originals.onDidChangeConfiguration,
    onDidChangeWorkspaceFolders: originals.onDidChangeWorkspaceFolders,
    onDidSaveTextDocument: originals.onDidSaveTextDocument,
  })
  c.executeCommand = originals.executeCommand
  for (const dir of [storageDir, workspaceRoot, tempRoot, homeDir, siblingsRoot]) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('dormancy and row inventory', () => {
  it('shows six rows and creates nothing while the harness is uninstalled', () => {
    createProvider()
    const items = rows()

    expect(items.map(item => item.label)).toEqual([
      'Editor Egress Flags',
      'Debug File Logging',
      'Prompt Recording',
      'Clean Copilot Sessions…',
      'Clear Debug Log Files',
      'Where My Data Lives…',
    ])
    // The harness row is not merely disabled: an uninstalled harness has no
    // sessions, so the promise itself is absent.
    expect(items.map(item => item.label)).not.toContain('Clean Harness Sessions…')

    expect(row('Editor Egress Flags').description).toBe('All 5 off')
    expect(iconOf(row('Editor Egress Flags')).id).toBe('pass-filled')
    expect(iconOf(row('Editor Egress Flags')).color?.id).toBe('testing.iconPassed')
    expect(row('Debug File Logging').description).toBe('Off')
    expect(iconOf(row('Debug File Logging')).id).toBe('pass-filled')
    expect(row('Prompt Recording').description).toBe('Off')
    expect(iconOf(row('Prompt Recording')).id).toBe('pass-filled')

    // Nothing on this path may create a folder - including the harness probe.
    expect(readdirSync(storageDir)).toEqual([])
    expect(existsSync(path.join(storageDir, 'dsh-home'))).toBe(false)
    expect(settingWrites).toEqual([])
    expect(executed).toEqual([])
  })

  it('renders a seeded home from settings alone: no scan, so no measurable cost', () => {
    installRuntime()
    const paths = bridgePaths(storageDir)
    for (let i = 0; i < 60; i++) {
      sessionDir(paths.root, `session-${i}`, 'x'.repeat(400))
    }
    createProvider()

    const started = performance.now()
    for (let i = 0; i < 100; i++) rows()
    const elapsed = performance.now() - started
    // 100 renders over a home with 60 transcripts. A scan would pay for itself
    // here; reading settings and one stamp does not.
    expect(elapsed / 100).toBeLessThan(1)
  })

  it('a truthy element has no children (the section is flat)', () => {
    createProvider()
    expect(provider!.getChildren(new vscode.TreeItem('x'))).toEqual([])
  })

  it('isDshRuntimeInstalled reads the same single stamp, and never installs it', () => {
    const runtimeDir = bridgePaths(storageDir).runtime
    expect(isDshRuntimeInstalled(runtimeDir)).toBe(false)
    expect(readdirSync(storageDir)).toEqual([])
    const stamp = installRuntime()
    expect(isDshRuntimeInstalled(runtimeDir)).toBe(true)
    rmSync(stamp, { force: true })
    expect(isDshRuntimeInstalled(runtimeDir)).toBe(false)
  })

  it('adds the harness row only once the stamp exists', () => {
    installRuntime()
    createProvider()
    const items = rows()
    expect(items).toHaveLength(7)
    const harness = row('Clean Harness Sessions…')
    expect(harness.description).toBe('Transcripts, temp & recordings')
    expect(iconOf(harness).id).toBe('clear-all')
    expect(harness.command?.command).toBe('vllm-copilot.harness.cleanSessions')
    expect(row('Clean Copilot Sessions…').command?.command).toBe('vllm-copilot.cleanCopilotSessions')
    expect(row('Clear Debug Log Files').command?.command).toBe('vllm-copilot.clearLogFiles')
    expect(row('Where My Data Lives…').command?.command).toBe('vllm-copilot.privacy.showDataMap')
  })
})

describe('Editor Egress Flags', () => {
  it('names every key it watches and never writes one', async () => {
    settings['sessions.list.needsYou.enabled'] = true
    settings['chat.copilot.modelRouter.enabled'] = true
    createProvider()

    const egress = row('Editor Egress Flags')
    expect(egress.description).toBe('2 ON — review')
    expect(iconOf(egress).id).toBe('warning')
    expect(iconOf(egress).color?.id).toBe('list.warningForeground')
    const tooltip = tooltipOf(egress)
    for (const key of [
      'sessions.list.needsYou.enabled',
      'sessions.list.inboxPriorities.enabled',
      'chat.agentHost.openOnWebAndMobile.enabled',
      'chat.agentHost.byokModels.directEndpoints.enabled',
      'chat.copilot.modelRouter.enabled',
    ]) {
      expect(tooltip).toContain(key)
    }
    expect(tooltip).toMatch(/experiment/)

    await c._run('vllm-copilot.privacy.inspectEgress')
    // Enabled first, each row saying what leaves; picking one points at Settings.
    expect(quickPickItems).toHaveLength(5)
    expect(quickPickItems[0].label).toContain('$(warning) ON')
    expect(quickPickItems[4].label).toContain('$(check) off')
    expect(quickPickItems.find((i: any) => i.key === 'chat.agentHost.byokModels.directEndpoints.enabled').description)
      .toContain('stored API keys')

    const target = quickPickItems.find((i: any) => i.key === 'chat.agentHost.openOnWebAndMobile.enabled')
    quickPickResult = () => target
    await c._run('vllm-copilot.privacy.inspectEgress')
    expect(executed).toEqual([
      { command: 'workbench.action.openSettings', args: ['chat.agentHost.openOnWebAndMobile.enabled'] },
    ])
    // Read-only: not one setting was written, Microsoft's or ours.
    expect(settingWrites).toEqual([])
  })

  it('a cancelled picker changes nothing', async () => {
    createProvider()
    quickPickResult = () => undefined
    await c._run('vllm-copilot.privacy.inspectEgress')
    expect(executed).toEqual([])
    expect(settingWrites).toEqual([])
  })
})

describe('Debug File Logging', () => {
  it('says what ON costs, and opens the exact setting on click', () => {
    settings['enableFileLogging'] = true
    createProvider()

    const logging = row('Debug File Logging')
    expect(logging.description).toContain('ON')
    expect(logging.description).toContain('API keys')
    expect(iconOf(logging).id).toBe('warning')
    expect(iconOf(logging).color?.id).toBe('list.warningForeground')
    const tooltip = tooltipOf(logging)
    expect(tooltip).toContain('UNREDACTED')
    expect(tooltip).toContain('.log')

    expect(logging.command?.title).toBe('Inspect Debug File Logging')
  })

  it('the click filters Settings and writes nothing itself', async () => {
    settings['enableFileLogging'] = true
    createProvider()
    await c._run('vllm-copilot.privacy.inspectLogging')
    expect(executed).toEqual([
      { command: 'workbench.action.openSettings', args: [`@ext:${EXT_ID} enableFileLogging`] },
    ])
    expect(settingWrites).toEqual([])
  })
})

describe('Prompt Recording and the .gitignore door', () => {
  function makeRepo(): void {
    mkdirSync(path.join(workspaceRoot, '.git'), { recursive: true })
  }

  it('warns about a committable .vllm/ and writes NOTHING without the click', async () => {
    makeRepo()
    settings['systemMessageCapture'] = true
    createProvider()

    const recording = row('Prompt Recording')
    expect(recording.description).toBe('ON (Copilot) — .vllm/ not in .gitignore!')
    expect(iconOf(recording).id).toBe('warning')
    const tooltip = tooltipOf(recording)
    expect(tooltip).toContain('.vllm/system-messages.json')
    expect(tooltip).toContain('.vllm/dsh-system-messages.json')

    // Cancelled: an offer is not a write.
    quickPickResult = () => undefined
    await c._run('vllm-copilot.privacy.inspectRecording')
    expect(existsSync(path.join(workspaceRoot, '.gitignore'))).toBe(false)
    expect(infos).toEqual([])

    // Only the harness row for the toggle: the runtime is not installed.
    const labels = quickPickItems.map((item: any) => item.label)
    expect(labels).toEqual([
      '$(shield) Add .vllm/ to .gitignore',
      '$(gear) Open recording settings',
    ])

    let fired = 0
    provider!.onDidChangeTreeData(() => { fired++ })
    quickPickResult = (items: any[]) => items.find((item: any) => item.label.startsWith('$(shield)'))
    await c._run('vllm-copilot.privacy.inspectRecording')

    const gitignore = readFileSync(path.join(workspaceRoot, '.gitignore'), 'utf8')
    expect(gitignore).toContain('.vllm/')
    expect(infos.join('\n')).toContain('Added .vllm/')
    expect(fired).toBe(1)
    // and the row now reads clean
    expect(row('Prompt Recording').description).toBe('ON (Copilot)')
  })

  it('offers the harness toggle once the runtime exists, and opens Settings for the gear', async () => {
    makeRepo()
    installRuntime()
    settings['captureSystemMessages'] = true
    createProvider()

    expect(row('Prompt Recording').description).toContain('ON (Harness)')
    quickPickResult = (items: any[]) => items.find((item: any) => item.label.startsWith('$(record)'))
    await c._run('vllm-copilot.privacy.inspectRecording')
    expect(quickPickItems.map((item: any) => item.label)).toEqual([
      '$(shield) Add .vllm/ to .gitignore',
      '$(gear) Open recording settings',
      '$(record) Toggle Harness Prompt Recording',
    ])
    expect(executed).toEqual([{ command: 'vllm-copilot.harness.toggleRecording', args: [] }])
    expect(existsSync(path.join(workspaceRoot, '.gitignore'))).toBe(false)

    executed.length = 0
    quickPickResult = (items: any[]) => items.find((item: any) => item.label.startsWith('$(gear)'))
    await c._run('vllm-copilot.privacy.inspectRecording')
    expect(executed).toEqual([
      { command: 'workbench.action.openSettings', args: [`@ext:${EXT_ID} capture`] },
    ])
  })

  it('an ignored .vllm/ gets no picker - just the settings', async () => {
    makeRepo()
    put(path.join(workspaceRoot, '.gitignore'), 'node_modules\n.vllm/\n')
    settings['systemMessageCapture'] = true
    settings['captureSystemMessages'] = true
    createProvider()

    const recording = row('Prompt Recording')
    expect(recording.description).toBe('ON (Copilot + Harness)')
    // Still a warning: prompt text on disk is worth one look even when ignored.
    expect(iconOf(recording).id).toBe('warning')
    expect(recording.description).not.toContain('not in .gitignore')

    await c._run('vllm-copilot.privacy.inspectRecording')
    expect(quickPickItems).toEqual([])
    expect(executed).toEqual([
      { command: 'workbench.action.openSettings', args: [`@ext:${EXT_ID} capture`] },
    ])
  })

  it('with recording OFF nothing is read in the repository at all', async () => {
    // Not a repo, no `.gitignore`: an OFF row must not go looking.
    createProvider()
    expect(row('Prompt Recording').description).toBe('Off')
    await c._run('vllm-copilot.privacy.inspectRecording')
    expect(executed).toEqual([
      { command: 'workbench.action.openSettings', args: [`@ext:${EXT_ID} capture`] },
    ])
    expect(existsSync(path.join(workspaceRoot, '.gitignore'))).toBe(false)
  })
})

describe('the data map', () => {
  /** One machine, seeded: storage, a harness home, temp scratch, a workspace,
   *  a sibling editor install and a standalone `~/.dsh` - canaries and all. */
  function seedEverything(): { report: string; paths: ReturnType<typeof bridgePaths> } {
    const paths = bridgePaths(storageDir)

    put(path.join(storageDir, 'vllm-copilot-2026-01-01.log'), 'x'.repeat(120))
    put(path.join(storageDir, 'usage.json'), JSON.stringify({ totalTokens: 42, url: HOST_CANARY, key: SECRET_CANARY }))
    put(path.join(storageDir, 'external-usage.json'), JSON.stringify({ totalTokens: 7 }))
    put(path.join(storageDir, 'personalities', 'strict.json'), '{}')
    put(path.join(storageDir, 'harness-personalities', 'voice.json'), '{}')

    sessionDir(paths.root, 'session-one', PROMPT_CANARY.repeat(3))
    sessionDir(paths.root, 'session-run', 'x'.repeat(100))
    cacheRow(paths.root, 'session-one', {
      title: { val: TITLE_CANARY },
      sessionStats: { val: { turns: 3 } },
    })
    cacheRow(paths.root, 'session-run', { subagent: { val: { identity: { label: TITLE_CANARY } } } })
    // No directory answers to this row: derived data of a session already gone.
    cacheRow(paths.root, 'session-gone', { title: { val: TITLE_CANARY } })
    put(path.join(paths.root, 'attachments', 'v1', 'objects', 'ab', 'abcdef'), 'y'.repeat(100))
    put(path.join(paths.root, 'cache', 'attachments', 'thumb.png'), 'y'.repeat(20))
    put(path.join(paths.vllmc, 'system-messages-999.json'), PROMPT_CANARY)
    mkdirSync(path.dirname(paths.pid), { recursive: true })
    writeFileSync(paths.pid, JSON.stringify({ pid: DEAD_PID, url: HOST_CANARY }))

    put(path.join(tempRoot, 'dsh-workspace-changes-123456', 'objects', 'ab', 'abcdef'), 'z'.repeat(40))
    put(path.join(tempRoot, 'dsh-subprocess-123456', `dsh-subprocess-${DEAD_PID}-1-0123456789ab-run.log`), 'z'.repeat(70))
    put(path.join(tempRoot, 'dsh-spill-aaaa11', spillSessionDirName('session-gone'), 'blob.txt'), 'z'.repeat(50))

    mkdirSync(path.join(workspaceRoot, '.git'), { recursive: true })
    put(path.join(workspaceRoot, '.vllm', 'system-messages.json'), PROMPT_CANARY)
    put(path.join(workspaceRoot, '.vllm', 'dsh-system-messages.json'), 'w'.repeat(200))

    const sibling = path.join(siblingsRoot, 'Code', 'User', 'globalStorage', EXT_ID)
    sessionDir(path.join(sibling, 'dsh-home'), 'session-other', 'x'.repeat(300))
    put(path.join(sibling, 'usage.json'), '{}')
    sessionDir(path.join(homeDir, '.dsh'), 'session-standalone', 'x'.repeat(60))

    const report = buildPrivacyDataReport({
      storageDir,
      workspaceRoot,
      tempRoot,
      homeDir,
      siblingStorageDirs: [{ label: 'Code', dir: sibling }],
      egressFlags: { 'chat.copilot.modelRouter.enabled': true },
      fileLoggingOn: true,
      copilotCaptureOn: true,
      harnessCaptureOn: false,
    })
    return { report, paths }
  }

  it('counts storage, harness, workspace, temp and every other install', () => {
    const { report } = seedEverything()

    expect(report).toContain('## Extension Storage')
    expect(report).toContain(storageDir)
    expect(report).toContain('1 file(s), 120 B')
    expect(report).toContain('token totals')
    expect(report).toContain('1 file(s), 2 B')

    expect(report).toContain('2 transcript(s)')
    expect(report).toContain('1 of them subagent runs')
    expect(report).toContain('Orphan projection caches')
    expect(report).toContain('Attachments')
    expect(report).toContain('1 workspace-change snapshot(s)')
    expect(report).toContain('1 dead-process log dir(s)')
    expect(report).toContain('1 orphaned spill dir(s)')
    expect(report).toContain(tempRoot)
    expect(report).toContain('dsh.pid')
    expect(report).toContain('.credentials.yaml')

    expect(report).toContain('200 B')
    expect(report).toContain('**`.vllm/` is NOT ignored**')

    expect(report).toContain('Code')
    expect(report).toContain(siblingsRoot)
    expect(report).toContain('Standalone `~/.dsh`')
    expect(report).toContain(homeDir)

    expect(report).toContain('**ON**')
    expect(report).toContain('chat.copilot.modelRouter.enabled')
    expect(report).toContain('vllm-copilot.enableFileLogging')
    expect(report).toContain('vllm-copilot.harness.captureSystemMessages')
  })

  it('names the measured files but leaks no secret, hostname or prompt text', () => {
    const { report } = seedEverything()
    expect(report).not.toContain(PROMPT_CANARY)
    expect(report).not.toContain(TITLE_CANARY)
    expect(report).not.toContain(SECRET_CANARY)
    expect(report).not.toContain(HOST_CANARY)
    expect(report).not.toContain('sk-')
    expect(report).not.toContain('invalid.example')
    // Session ids and project folder names are prompt-adjacent too: counts only.
    expect(report).not.toContain(PROJECT)
    expect(report).not.toContain('session-one')
  })

  it('an uninstalled harness is reported as absent, and nothing is created', () => {
    const before = readdirSync(storageDir)
    const report = buildPrivacyDataReport({
      storageDir,
      homeDir,
      tempRoot,
      siblingStorageDirs: [],
    })
    expect(report).toContain('**Not installed**')
    expect(report).toContain('None found.')
    expect(readdirSync(storageDir)).toEqual(before)
    expect(existsSync(path.join(storageDir, 'dsh-home'))).toBe(false)
    expect(report).toContain('No folder is open')
  })

  it('derives sibling installs from the storage path alone, and skips its own', () => {
    const product = path.join(siblingsRoot, 'Code - Insiders', 'User', 'globalStorage', EXT_ID)
    const here = product
    mkdirSync(here, { recursive: true })
    mkdirSync(path.join(siblingsRoot, 'VSCodium', 'User', 'globalStorage', EXT_ID), { recursive: true })
    mkdirSync(path.join(siblingsRoot, 'Code', 'User', 'globalStorage', 'someone.else'), { recursive: true })
    const otherHome = mkdtempSync(path.join(tmpdir(), 'vllmc-priv-home2-'))
    try {
      mkdirSync(path.join(otherHome, '.vscode-server', 'data', 'User', 'globalStorage', EXT_ID), { recursive: true })

      const found = discoverSiblingStorageDirs(here, otherHome)
      expect(found.some(entry => entry.label === 'Code - Insiders')).toBe(false)
      if (process.platform === 'win32') {
        // Lowercase drive letter / product casing (as VS Code's Uri.fsPath hands out)
        // must still recognize and skip the current install.
        const variant = here.toLowerCase() + path.sep
        expect(discoverSiblingStorageDirs(variant, otherHome).some(entry => entry.label === 'Code - Insiders')).toBe(false)
      }
      expect(found.map(entry => entry.dir)).toContain(
        path.join(siblingsRoot, 'VSCodium', 'User', 'globalStorage', EXT_ID),
      )
      expect(found.map(entry => entry.dir)).toContain(
        path.join(otherHome, '.vscode-server', 'data', 'User', 'globalStorage', EXT_ID),
      )
      // Another extension's folder in another product is nobody's business here.
      expect(found.map(entry => entry.dir).join()).not.toContain('someone.else')
      // And probing never installs anything.
      expect(existsSync(path.join(siblingsRoot, 'Windsurf'))).toBe(false)
    } finally {
      rmSync(otherHome, { recursive: true, force: true })
    }
  })

  it('opens as read-only markdown through the registered command', async () => {
    installRuntime()
    settings['enableFileLogging'] = true
    createProvider({ tempRoot, homeDir, siblingStorageDirs: [] })

    const progressTitles: unknown[] = []
    w.withProgress = (options: any, task: (progress: any) => Promise<any>) => {
      progressTitles.push(options)
      return task({ report: () => {} })
    }

    await c._run('vllm-copilot.privacy.showDataMap')

    expect(progressTitles).toHaveLength(1)
    expect(draftedDocuments).toHaveLength(1)
    expect(draftedDocuments[0].language).toBe('markdown')
    expect(draftedDocuments[0].content).toContain('# Where My Data Lives')
    expect(shownDocuments).toHaveLength(1)
    expect(shownDocuments[0].doc).toEqual({ untitled: true, arg: draftedDocuments[0] })
    expect(shownDocuments[0].options).toEqual({ preview: true })
    // The map the command built came from the injected fixtures, not the real ones.
    expect(draftedDocuments[0].content).toContain(tempRoot)
    expect(draftedDocuments[0].content).toContain('**ON**')
  })
})

describe('refresh wiring', () => {
  it('re-renders on the settings that move a row, and on a folder change', () => {
    createProvider()
    expect(configListeners).toHaveLength(1)
    expect(folderListeners).toHaveLength(1)

    let fired = 0
    provider!.onDidChangeTreeData(() => { fired++ })

    const affects = (...keys: string[]) => ({ affectsConfiguration: (key: string) => keys.includes(key) })
    configListeners[0](affects('vllm-copilot.enableFileLogging'))
    expect(fired).toBe(1)
    configListeners[0](affects('vllm-copilot.systemMessageCapture'))
    expect(fired).toBe(2)
    configListeners[0](affects('vllm-copilot.harness.captureSystemMessages'))
    expect(fired).toBe(3)
    configListeners[0](affects('chat.agentHost.byokModels.directEndpoints.enabled'))
    expect(fired).toBe(4)

    // Anything else is noise: no re-render, and therefore no disk read.
    configListeners[0](affects('editor.fontSize', 'vllm-copilot.defaultHeaders'))
    expect(fired).toBe(4)

    folderListeners[0]({ added: [], removed: [] })
    expect(fired).toBe(5)

    // Saving `.gitignore` by hand clears or raises the recording warning immediately;
    // saving any other file stays silent.
    expect(saveListeners).toHaveLength(1)
    saveListeners[0]({ fileName: path.join(workspaceRoot, 'README.md') })
    expect(fired).toBe(5)
    saveListeners[0]({ fileName: path.join(workspaceRoot, '.gitignore') })
    expect(fired).toBe(6)

    provider!.dispose()
    provider = undefined
  })

  it('registers its four internal commands itself, and the view disposes cleanly', () => {
    createProvider()
    const names = c._registrations.map((r: { name: string }) => r.name)
    expect(names.filter((n: string) => n.startsWith('vllm-copilot.privacy.'))).toEqual([
      'vllm-copilot.privacy.inspectEgress',
      'vllm-copilot.privacy.inspectLogging',
      'vllm-copilot.privacy.inspectRecording',
      'vllm-copilot.privacy.showDataMap',
    ])
    expect(() => provider!.dispose()).not.toThrow()
    provider = undefined
  })

  it('contains unexpected errors from internal commands in an error toast instead of rejecting', async () => {
    createProvider()
    ws.openTextDocument = async () => { throw new Error('disk full') }
    await c._run('vllm-copilot.privacy.showDataMap')
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('Where My Data Lives failed: disk full')
  })
})
