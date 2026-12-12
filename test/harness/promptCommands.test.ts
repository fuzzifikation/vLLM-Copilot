/**
 * The harness prompt commands at their REAL seams: the registered command
 * handlers (not just their helpers), the consent marker on disk, the
 * settings writes, and the "which recording file do I open" resolver. The
 * isolation clause that matters most: these handlers may only ever touch
 * vllm-copilot.harness.* settings - never a Copilot model field. Synthetic
 * strings only.
 *
 * The `.gitignore` door is under test here too, and its rule is one line: an
 * OFFER is not a WRITE. The recording answer may say that `.vllm/` is
 * committable; only the click on its button may put a line into a repository.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as vscode from 'vscode'
import {
  equivalentHarnessPath,
  harnessPersonalitiesDir,
  harnessPersonalityTemplate,
  registerHarnessPromptCommands,
  scanHarnessPersonalities,
  snapshotRecordingFile,
  workspaceRecordingFile,
  syncCaptureMarker,
} from '../../src/vscode/harness/promptCommands.js'
import { classifyHarnessPersonalityFile, loadHarnessPersona } from '../../src/vscode/harness/harnessPersonalities.js'
import { bridgePaths, type BridgePaths } from '../../src/vscode/harness/paths.js'

const quietLog = { info: () => {}, warn: () => {}, error: () => {} }

/** Let a toast's click handler run. A command resolves once it has SHOWN the
 *  notification; whatever hangs off the button click lands one macrotask
 *  later, exactly as it does in the editor. */
const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

const w = vscode.window as any
const c = vscode.commands as any
const ws = vscode.workspace as any

const originals = {
  showQuickPick: w.showQuickPick,
  showOpenDialog: w.showOpenDialog,
  showInformationMessage: w.showInformationMessage,
  showWarningMessage: w.showWarningMessage,
  showErrorMessage: w.showErrorMessage,
  openTextDocument: ws.openTextDocument,
  showTextDocument: w.showTextDocument,
  executeCommand: c.executeCommand,
  getConfiguration: ws.getConfiguration,
  workspaceFolders: ws.workspaceFolders,
  mockConfig: ws._mockConfig,
}

let root: string
let paths: BridgePaths
let context: { globalStorageUri: { fsPath: string } }
let updates: { section: string; key: string; value: unknown; target: unknown }[]
let infos: string[]
/** The action buttons handed to every information toast. */
let infoItems: string[]
/** What the next information toast resolves to: the button this "user" clicked. */
let infoChoice: string | undefined
let warnings: string[]
let errors: string[]
let errorItems: string[]
let logErrors: string[]
let opened: { command: string; args: unknown[] }[]
let installed = false
let quickPickResult: ((items: any[]) => any) | undefined

/** Settings fake: records EVERY config write the handlers make, so "only
 *  harness keys" is an assertion over the recorded list, not a hope. */
/** Settings fake recording EVERY write WITH ITS SECTION: the isolation law
 *  is "harness commands touch only vllm-copilot.harness.*", and a key-name
 *  list alone could not tell a harness write from a Copilot one. */
function mockSettings(settings: { personality?: string; personalityFile?: string; captureSystemMessages?: boolean }) {
  ws.getConfiguration = (section?: string) => ({
    get: (key: string, def?: unknown) => ((settings as any)[key] !== undefined ? (settings as any)[key] : def),
    update: async (key: string, value: unknown, target?: unknown) => {
      updates.push({ section: section ?? '', key, value, target })
    },
    inspect: () => undefined,
    has: () => false,
  })
}

/** Make the harness READ as running: the live pid record the commands consult.
 *  `process.pid` is this vitest worker - alive by construction, because a pid
 *  file only means "running" while its process is (see makeStaleRecord). */
function makeRunning() {
  installed = true
  mkdirSync(path.dirname(paths.pid), { recursive: true })
  writeFileSync(paths.pid, JSON.stringify({ pid: process.pid, startedAt: 'now', profile: 'p', dshVersion: 'v', url: 'http://127.0.0.1:1' }), 'utf8')
}

/** The record a crashed harness leaves behind: the file, without the process. */
function makeStaleRecord() {
  installed = true
  mkdirSync(path.dirname(paths.pid), { recursive: true })
  const dead = spawnSync(process.execPath, ['-e', ''])
  writeFileSync(paths.pid, JSON.stringify({ pid: dead.pid, startedAt: 'now', profile: 'p', dshVersion: 'v', url: 'http://127.0.0.1:1' }), 'utf8')
}

function register() {
  c._registrations.length = 0
  registerHarnessPromptCommands({
    context: context as any,
    paths,
    log: { info: () => {}, warn: () => {}, error: (m: string) => logErrors.push(m) },
    isInstalled: () => installed,
  })
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'vllmc-pcmd-'))
  paths = bridgePaths(root)
  context = { globalStorageUri: { fsPath: path.join(root, 'globalStorage') } }
  updates = []
  infos = []
  infoItems = []
  warnings = []
  errors = []
  errorItems = []
  logErrors = []
  opened = []
  infoChoice = undefined
  quickPickResult = undefined
  installed = false
  ws.workspaceFolders = [{ uri: { fsPath: path.join(root, 'workspace') } }]
  mockSettings({})
  w.showQuickPick = async (items: any[]) => (quickPickResult ? quickPickResult(items) : undefined)
  w.showOpenDialog = async () => undefined
  w.showInformationMessage = async (m: string, ...items: string[]) => { infos.push(m); infoItems.push(...items); return infoChoice }
  w.showWarningMessage = async (m: string) => { warnings.push(m); return undefined }
  w.showErrorMessage = async (m: string, ...items: string[]) => { errors.push(m); errorItems.push(...items); return undefined }
  ws.openTextDocument = async (arg: any) => ({ untitled: true, arg })
  w.showTextDocument = async () => undefined
  c.executeCommand = async (command: string, ...args: unknown[]) => { opened.push({ command, args }); return undefined }
})

afterEach(() => {
  Object.assign(w, {
    showQuickPick: originals.showQuickPick,
    showOpenDialog: originals.showOpenDialog,
    showInformationMessage: originals.showInformationMessage,
    showWarningMessage: originals.showWarningMessage,
    showErrorMessage: originals.showErrorMessage,
    showTextDocument: originals.showTextDocument,
  })
  Object.assign(ws, {
    openTextDocument: originals.openTextDocument,
    getConfiguration: originals.getConfiguration,
    workspaceFolders: originals.workspaceFolders,
    _mockConfig: originals.mockConfig,
  })
  c.executeCommand = originals.executeCommand
  rmSync(root, { recursive: true, force: true })
})

describe('syncCaptureMarker', () => {
  it('never creates a dormant harness home - absent folder means nothing to write', () => {
    const sync = syncCaptureMarker(paths, true, quietLog)
    expect(sync).toEqual({ folderExists: false })
    expect(existsSync(paths.vllmc)).toBe(false)
    expect(existsSync(paths.captureFlag)).toBe(false)
  })

  it('writes the marker when the home exists, and follows every flip', () => {
    mkdirSync(paths.vllmc, { recursive: true })
    expect(syncCaptureMarker(paths, true, quietLog)).toEqual({ folderExists: true })
    expect(readFlag()).toBe('on')
    expect(syncCaptureMarker(paths, false, quietLog).error).toBeUndefined()
    expect(readFlag()).toBe('off')
  })
})

describe('workspace recording target resolution', () => {
  it('workspaceRecordingFile: first folder only, harness file name - never Copilot\'s', () => {
    ws.workspaceFolders = undefined
    expect(workspaceRecordingFile()).toBeUndefined()
    ws.workspaceFolders = [{ uri: { fsPath: path.join(root, 'ws1') } }, { uri: { fsPath: path.join(root, 'ws2') } }]
    const f = workspaceRecordingFile() as string
    expect(path.basename(f)).toBe('dsh-system-messages.json')
    expect(path.dirname(f)).toBe(path.join(path.join(root, 'ws1'), '.vllm'))
    // Source isolation: NOT the file Copilot's systemMessageCapture writes.
    expect(f).not.toBe(path.join(path.join(root, 'ws1'), '.vllm', 'system-messages.json'))
  })

  it('snapshotRecordingFile: reads the snapshot truth; absent/relative/garbage all fail closed', () => {
    expect(snapshotRecordingFile(paths.snapshot)).toBeUndefined() // no harness home yet
    mkdirSync(paths.vllmc, { recursive: true })
    writeFileSync(paths.snapshot, JSON.stringify({ captureFile: 'D:\\other\\.vllm\\dsh-system-messages.json' }), 'utf8')
    expect(snapshotRecordingFile(paths.snapshot)).toBe('D:\\other\\.vllm\\dsh-system-messages.json')
    writeFileSync(paths.snapshot, JSON.stringify({ captureFile: '.vllm/dsh-system-messages.json' }), 'utf8')
    expect(snapshotRecordingFile(paths.snapshot)).toBeUndefined() // relative = no destination
    writeFileSync(paths.snapshot, JSON.stringify({ captureFile: '   ' }), 'utf8')
    expect(snapshotRecordingFile(paths.snapshot)).toBeUndefined()
    writeFileSync(paths.snapshot, JSON.stringify({}), 'utf8')
    expect(snapshotRecordingFile(paths.snapshot)).toBeUndefined()
    writeFileSync(paths.snapshot, '{ broken', 'utf8')
    expect(snapshotRecordingFile(paths.snapshot)).toBeUndefined()
  })
})

describe('scanHarnessPersonalities', () => {
  it('an absent folder is ordinary (empty list)', async () => {
    expect(await scanHarnessPersonalities(path.join(root, 'nope'))).toEqual([])
  })

  it('directory refusal THROWS - a permission wall is not an empty shelf', async () => {
    mkdirSync(path.dirname(paths.vllmc), { recursive: true })
    writeFileSync(paths.vllmc, 'not a folder', 'utf8')
    await expect(scanHarnessPersonalities(paths.vllmc)).rejects.toThrow()
  })

  it('every row says what the file IS, because the two kinds do different jobs', async () => {
    const dir = harnessPersonalitiesDir(context as any)
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'voice.json'), JSON.stringify({ meta: { name: 'V', description: 'd' }, prefix: 'Terse.' }), 'utf8')
    writeFileSync(path.join(dir, 'surgery.json'), JSON.stringify({ meta: { name: 'S', description: 'd' }, rules: [{ ruleName: 'r', find: 'A', replace: 'B' }] }), 'utf8')
    writeFileSync(path.join(dir, 'what.json'), JSON.stringify({ meta: { name: 'W', description: 'd' }, verboseness: 3 }), 'utf8')
    const found = await scanHarnessPersonalities(dir)
    const kinds = Object.fromEntries(found.map((f) => [path.basename(f.filePath), f.kind]))
    expect(kinds).toEqual({ 'voice.json': 'persona', 'surgery.json': 'rules', 'what.json': 'invalid' })
  })
})

describe('equivalentHarnessPath', () => {
  it('case-folds only where the OS is case-insensitive', () => {
    const a = path.join(root, 'Voice.JSON')
    const b = path.join(root, 'voice.json')
    if (process.platform === 'win32') expect(equivalentHarnessPath(a, b)).toBe(true)
    else expect(equivalentHarnessPath(a, b)).toBe(false)
    // Separator noise and trailing separators never split an identity.
    expect(equivalentHarnessPath(path.join(root, 'x') + path.sep, root + path.sep + 'x')).toBe(true)
    expect(equivalentHarnessPath(path.join(root, 'x'), path.join(root, 'y'))).toBe(false)
  })
})

describe('harnessPersonalityTemplate', () => {
  it('is a NATIVE persona template: prefix + replaceIdentity, honest reach, the real folder', () => {
    const dir = harnessPersonalitiesDir(context as any)
    const parsed = JSON.parse(harnessPersonalityTemplate(dir))
    // The template teaches the shape that actually reaches every provider, not
    // the dormant wire-side one - a new file must not start as find/replace.
    expect(parsed.rules).toBeUndefined()
    expect(typeof parsed.prefix).toBe('string')
    expect(parsed.prefix.length).toBeGreaterThan(0)
    expect(parsed.replaceIdentity).toBe(false)
    expect(parsed.suffix).toBe('')
    expect(parsed.meta.name).toBeTruthy()
    expect(parsed.meta.description).toContain('every provider')
    expect(parsed.meta.description).toContain('{{model}}')
    expect(parsed.meta.description).not.toContain('prompt recording')
    // The Create flow is a lie without a REAL path the user can paste.
    expect(parsed.meta.howTo).toContain(dir)
    expect(parsed.meta.howTo).toContain('Set Harness Personality')
    expect(JSON.stringify(parsed)).not.toContain('prompt-replacements-common.json')
    // And the file it teaches must load as a persona, variables and all.
    const file = path.join(root, 'from-template.json')
    writeFileSync(file, JSON.stringify(parsed), 'utf8')
    expect(classifyHarnessPersonalityFile(file)).toBe('persona')
    expect(loadHarnessPersona(file).prefix).toContain('{{model}}')
  })
})

describe('Set Harness Personality command', () => {
  it('Default clears BOTH harness prompt settings (name and file) and says what happens', async () => {
    mockSettings({ personality: 'Spartan', personalityFile: 'voice.json' })
    register()
    quickPickResult = (items: any[]) => items.find((i) => i.action === 'default')
    await c._run('vllm-copilot.harness.setPersonality')
    expect(updates).toEqual([
      { section: 'vllm-copilot.harness', key: 'personality', value: '', target: vscode.ConfigurationTarget.Global },
      { section: 'vllm-copilot.harness', key: 'personalityFile', value: '', target: vscode.ConfigurationTarget.Global },
    ])
    expect(infos.some((m) => m.includes('untouched'))).toBe(true)
  })

  it('bundled voices are offered in curated order and store ONLY the portable name - the file reference is cleared', async () => {
    mockSettings({ personalityFile: 'old.json' })
    register()
    let seen: any[] = []
    quickPickResult = (items: any[]) => {
      seen = items
      return items.find((i) => i.presetName === 'Spartan')
    }
    await c._run('vllm-copilot.harness.setPersonality')
    expect(updates).toEqual([
      { section: 'vllm-copilot.harness', key: 'personalityFile', value: '', target: vscode.ConfigurationTarget.Global },
      { section: 'vllm-copilot.harness', key: 'personality', value: 'Spartan', target: vscode.ConfigurationTarget.Global },
    ])
    expect(seen.filter((i) => i.presetName).map((i) => i.presetName)).toEqual(['Supportive Mentor', 'Critical Senior Dev', 'Sarcastic Robot', 'Spartan'])
    expect(infos.some((m) => m.includes('Spartan'))).toBe(true)
  })

  it('the current bundled voice wears the check mark, Default does not; refresh shows the name', async () => {
    mockSettings({ personality: 'Spartan' })
    register()
    let seen: any[] = []
    let placeholder = ''
    w.showQuickPick = async (items: any[], options: any) => { seen = items; placeholder = options.placeHolder; return undefined }
    await c._run('vllm-copilot.harness.setPersonality')
    expect(seen.some((i) => i.presetName === 'Spartan' && i.label === '$(check) Spartan')).toBe(true)
    expect(seen.some((i) => i.presetName === 'Spartan' && String(i.description).includes('current'))).toBe(true)
    expect(seen.find((i) => i.action === 'default').label).toBe('Default (upstream DeepSeek Harness prompt)')
    expect(placeholder).toContain('Spartan')
  })

  it('rejects garbage AND broken include trees; nothing gets attached', async () => {
    register()
    const garbage = path.join(root, 'garbage.json')
    writeFileSync(garbage, JSON.stringify({ rules: 'not-an-array' }), 'utf8')
    const brokenInclude = path.join(root, 'broken-include.json')
    writeFileSync(brokenInclude, JSON.stringify({ rules: [{ include: 'does-not-exist.json' }] }), 'utf8')

    w.showOpenDialog = async () => [{ fsPath: garbage }]
    quickPickResult = (items: any[]) => items.find((i) => i.action === 'load')
    await c._run('vllm-copilot.harness.setPersonality')
    expect(errors.some((m) => m.includes('Not a usable harness personality file'))).toBe(true)
    expect(updates).toEqual([])

    errors.length = 0
    w.showOpenDialog = async () => [{ fsPath: brokenInclude }]
    await c._run('vllm-copilot.harness.setPersonality')
    // Same doctrine as Copilot Load: an include-failed tree is NOT attached.
    expect(errors.some((m) => /Not a usable harness personality file: Include/.test(m))).toBe(true)
    expect(updates).toEqual([])

    // And a valid file IS attached, stored by path (no workspace folder here).
    errors.length = 0
    const good = path.join(root, 'good.json')
    writeFileSync(good, JSON.stringify({ meta: { name: 'G', description: 'd' }, rules: [{ ruleName: 'r', find: 'A', replace: 'B' }] }), 'utf8')
    w.showOpenDialog = async () => [{ fsPath: good }]
    await c._run('vllm-copilot.harness.setPersonality')
    // Attaching a custom file clears the bundled-voice name: the two are mutually exclusive.
    expect(updates).toEqual([
      { section: 'vllm-copilot.harness', key: 'personality', value: '', target: vscode.ConfigurationTarget.Global },
      { section: 'vllm-copilot.harness', key: 'personalityFile', value: good, target: vscode.ConfigurationTarget.Global },
    ])
    expect(errors).toEqual([])
  })

  it('Create opens a valid persona template naming the real folder - writes and attaches nothing', async () => {
    register()
    let docArg: any
    ws.openTextDocument = async (arg: any) => { docArg = arg; return { untitled: true } }
    quickPickResult = (items: any[]) => items.find((i) => i.action === 'create')
    await c._run('vllm-copilot.harness.setPersonality')
    const dir = harnessPersonalitiesDir(context as any)
    expect(docArg.language).toBe('json')
    const parsed = JSON.parse(docArg.content)
    expect(parsed.rules).toBeUndefined()
    expect(parsed.prefix).toBeTruthy()
    expect(parsed.meta.howTo).toContain(dir)
    expect(updates).toEqual([])
    expect(infos.some((m) => m.includes(dir))).toBe(true)
    expect(existsSync(dir)).toBe(false) // nothing auto-saved, folder untouched
  })

  it('the picker separates native persona files from wire-side rule files, because they reach different providers', async () => {
    const dir = harnessPersonalitiesDir(context as any)
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'voice.json'), JSON.stringify({ meta: { name: 'My Voice', description: 'd' }, prefix: 'Terse.' }), 'utf8')
    writeFileSync(path.join(dir, 'surgery.json'), JSON.stringify({ meta: { name: 'Surgery', description: 'd' }, rules: [{ ruleName: 'r', find: 'A', replace: 'B' }] }), 'utf8')
    register()
    let seen: any[] = []
    w.showQuickPick = async (items: any[]) => { seen = items; return undefined }
    await c._run('vllm-copilot.harness.setPersonality')
    const personaSeparator = seen.findIndex((i) => String(i.label).startsWith('Harness persona files'))
    const rulesSeparator = seen.findIndex((i) => String(i.label).startsWith('Find/replace rule files'))
    const indexOf = (label: string) => seen.findIndex((i) => i.label === label)
    expect(personaSeparator).toBeGreaterThanOrEqual(0)
    expect(rulesSeparator).toBeGreaterThanOrEqual(0)
    expect(indexOf('My Voice')).toBeGreaterThan(personaSeparator)
    expect(indexOf('My Voice')).toBeLessThan(rulesSeparator)
    expect(indexOf('Surgery')).toBeGreaterThan(rulesSeparator)
    // The bundled group says what it is now: a native persona, all providers.
    expect(seen.some((i) => String(i.label).startsWith('Bundled harness voices') && String(i.label).includes('all providers'))).toBe(true)
    expect(String(seen.find((i) => i.action === 'load').description)).toContain('persona template')
  })

  it('a persona template attaches through the persona loader; a template dsh would mis-render does not', async () => {
    register()
    const good = path.join(root, 'persona.json')
    writeFileSync(good, JSON.stringify({ meta: { name: 'P', description: 'd' }, prefix: 'You are powered by {{model}}.', replaceIdentity: true }), 'utf8')
    w.showOpenDialog = async () => [{ fsPath: good }]
    quickPickResult = (items: any[]) => items.find((i) => i.action === 'load')
    await c._run('vllm-copilot.harness.setPersonality')
    expect(errors).toEqual([])
    expect(updates).toEqual([
      { section: 'vllm-copilot.harness', key: 'personality', value: '', target: vscode.ConfigurationTarget.Global },
      { section: 'vllm-copilot.harness', key: 'personalityFile', value: good, target: vscode.ConfigurationTarget.Global },
    ])

    // An unknown variable is dsh-mis-rendering, so it is refused at pick time.
    updates = []
    const bad = path.join(root, 'bad-persona.json')
    writeFileSync(bad, JSON.stringify({ meta: { name: 'B', description: 'd' }, prefix: 'Powered by {{cwd}}.' }), 'utf8')
    w.showOpenDialog = async () => [{ fsPath: bad }]
    await c._run('vllm-copilot.harness.setPersonality')
    expect(updates).toEqual([])
    expect(errors.some((m) => m.includes('Not a usable harness persona file') && m.includes('{{cwd}}'))).toBe(true)

    // And an empty persona - a file that would change nothing - is refused too.
    updates = []
    errors = []
    const empty = path.join(root, 'empty-persona.json')
    writeFileSync(empty, JSON.stringify({ meta: { name: 'E', description: 'd' }, prefix: '  ' }), 'utf8')
    w.showOpenDialog = async () => [{ fsPath: empty }]
    await c._run('vllm-copilot.harness.setPersonality')
    expect(updates).toEqual([])
    expect(errors.some((m) => m.includes('Not a usable harness persona file'))).toBe(true)
  })

  it('picking a persona file from the folder list attaches it (and clears the bundled voice name)', async () => {
    const dir = harnessPersonalitiesDir(context as any)
    mkdirSync(dir, { recursive: true })
    const file = path.join(dir, 'voice.json')
    writeFileSync(file, JSON.stringify({ meta: { name: 'My Voice', description: 'd' }, prefix: 'Terse.' }), 'utf8')
    mockSettings({ personality: 'Spartan' })
    register()
    quickPickResult = (items: any[]) => items.find((i) => i.label === 'My Voice')
    await c._run('vllm-copilot.harness.setPersonality')
    expect(errors).toEqual([])
    expect(updates).toEqual([
      { section: 'vllm-copilot.harness', key: 'personality', value: '', target: vscode.ConfigurationTarget.Global },
      // The global-storage personalities folder is OUTSIDE the workspace, so the
      // file reference is stored absolute - the workspace-relative rule only
      // applies to files picked from inside the project.
      { section: 'vllm-copilot.harness', key: 'personalityFile', value: file, target: vscode.ConfigurationTarget.Global },
    ])
    expect(infos.some((m) => m.includes('voice.json'))).toBe(true)
  })
})

describe('Toggle Harness Prompt Recording command', () => {
  it('flips setting AND marker together, harness keys only, honest ON then OFF', async () => {
    mkdirSync(paths.vllmc, { recursive: true })
    const settings: any = { captureSystemMessages: false }
    mockSettings(settings)
    register()

    await c._run('vllm-copilot.harness.toggleRecording')
    // cfg.update is the settings write; the marker must agree on disk before
    // any success message is allowed off the handler.
    expect(updates).toEqual([{ section: 'vllm-copilot.harness', key: 'captureSystemMessages', value: true, target: vscode.ConfigurationTarget.Global }])
    expect(readFlag()).toBe('on')
    expect(infos.some((m) => m.includes('recording: ON'))).toBe(true)
    // The ON answer names the EXACT workspace file - the UX promise under test.
    expect(infos.some((m) => m.includes(path.join(root, 'workspace', '.vllm', 'dsh-system-messages.json')))).toBe(true)
    expect(infos.some((m) => m.includes('uninstalling the harness does not touch it'))).toBe(true)
    expect(infos.some((m) => m.includes('system-messages-'))).toBe(false) // no pid-file fiction left
    expect(errors).toEqual([])
    expect(warnings).toEqual([])

    // The mock does not re-serve mutated settings the way the real
    // Configuration does; point the reader at what the write just did.
    settings.captureSystemMessages = true
    infos.length = 0
    await c._run('vllm-copilot.harness.toggleRecording')
    expect(readFlag()).toBe('off')
    expect(infos.some((m) => m.includes('recording: OFF') && m.includes('dropped on the spot'))).toBe(true)
    // Every write this command ever made: the harness recording key IN THE
    // HARNESS SECTION. Not one byte aimed at a Copilot namespace.
    expect(updates).toEqual([
      { section: 'vllm-copilot.harness', key: 'captureSystemMessages', value: true, target: vscode.ConfigurationTarget.Global },
      { section: 'vllm-copilot.harness', key: 'captureSystemMessages', value: false, target: vscode.ConfigurationTarget.Global },
    ])
    expect(updates.every((u) => u.section === 'vllm-copilot.harness')).toBe(true)
  })

  it('NEVER claims success while the marker refuses - warns with the truth', async () => {
    mkdirSync(paths.vllmc, { recursive: true })
    // A DIRECTORY where the marker file belongs: every marker write fails.
    mkdirSync(paths.captureFlag)
    register()
    await c._run('vllm-copilot.harness.toggleRecording')
    expect(warnings.some((m) => m.includes('could not be updated'))).toBe(true)
    expect(infos).toEqual([]) // no success announcement, ever, on a failed marker
    expect(logErrors.some((m) => m.includes('capture consent marker write failed'))).toBe(true)
  })

  it('pre-install toggle flips the setting and creates NO folder', async () => {
    register()
    await c._run('vllm-copilot.harness.toggleRecording')
    expect(updates).toEqual([{ section: 'vllm-copilot.harness', key: 'captureSystemMessages', value: true, target: vscode.ConfigurationTarget.Global }])
    expect(existsSync(paths.vllmc)).toBe(false)
    expect(infos.some((m) => m.includes('Recording starts when the harness next starts') && m.includes('seeds at prepare'))).toBe(true)
  })

  it('refuses to enable with no workspace folder: no setting write, no marker, actionable warning', async () => {
    ws.workspaceFolders = undefined
    mkdirSync(paths.vllmc, { recursive: true })
    const settings: any = { captureSystemMessages: false }
    mockSettings(settings)
    register()
    await c._run('vllm-copilot.harness.toggleRecording')
    expect(warnings.some((m) => m.includes('was NOT turned on') && m.includes('dsh-system-messages.json'))).toBe(true)
    expect(updates).toEqual([])
    expect(existsSync(paths.captureFlag)).toBe(false)
    expect(infos).toEqual([])
  })

  it('ON with a RUNNING foreign-bound harness: names the owner, demands Restart, never claims the pen moved', async () => {
    mkdirSync(paths.vllmc, { recursive: true })
    const other = path.join(root, 'other-ws', '.vllm', 'dsh-system-messages.json')
    mkdirSync(path.dirname(other), { recursive: true })
    writeFileSync(other, '[]', 'utf8')
    writeFileSync(paths.snapshot, JSON.stringify({ captureFile: other }), 'utf8')
    const settings: any = { captureSystemMessages: false }
    mockSettings(settings)
    makeRunning()
    register()
    await c._run('vllm-copilot.harness.toggleRecording')
    expect(warnings.some((m) => m.includes(other) && m.includes('records to ANOTHER window') && m.includes('Restart'))).toBe(true)
    // Start adopting a survivor must never be dressed up as a rebind.
    expect(warnings.some((m) => m.includes('Start adopts the survivor and rebinds nothing'))).toBe(true)
    expect(infos).toEqual([]) // this is not a success story
  })

  it('ON with a RUNNING folder-less-bound harness: says it records NOTHING until Restart here', async () => {
    mkdirSync(paths.vllmc, { recursive: true })
    writeFileSync(paths.snapshot, JSON.stringify({ version: 1 }), 'utf8') // no captureFile - empty window prepared
    const settings: any = { captureSystemMessages: false }
    mockSettings(settings)
    makeRunning()
    register()
    await c._run('vllm-copilot.harness.toggleRecording')
    expect(warnings.some((m) => m.includes('names no recording file') && m.includes('records NOTHING') && m.includes('Restart'))).toBe(true)
    expect(infos).toEqual([])
  })

  it('a STALE foreign snapshot with the harness NOT running is no lie: next start rebinds here', async () => {
    mkdirSync(paths.vllmc, { recursive: true })
    const other = path.join(root, 'other-ws', '.vllm', 'dsh-system-messages.json')
    mkdirSync(path.dirname(other), { recursive: true })
    writeFileSync(other, '[]', 'utf8')
    writeFileSync(paths.snapshot, JSON.stringify({ captureFile: other }), 'utf8')
    const settings: any = { captureSystemMessages: false }
    mockSettings(settings)
    register()
    await c._run('vllm-copilot.harness.toggleRecording')
    // Not running: prepare happens at the next start HERE - an honest plain ON.
    expect(infos.some((m) => m.includes('recording: ON') && m.includes('next starts'))).toBe(true)
    expect(warnings).toEqual([])
  })

  it('a DEAD pid record is not "running": the installed harness rebinds here at its next start', async () => {
    // The crashed harness left its pid file behind. Reading it as "running"
    // would send the user off to Restart a process that no longer exists,
    // and promise them a pen held by another window that holds nothing.
    mkdirSync(paths.vllmc, { recursive: true })
    const other = path.join(root, 'other-ws', '.vllm', 'dsh-system-messages.json')
    mkdirSync(path.dirname(other), { recursive: true })
    writeFileSync(other, '[]', 'utf8')
    writeFileSync(paths.snapshot, JSON.stringify({ captureFile: other }), 'utf8')
    const settings: any = { captureSystemMessages: false }
    mockSettings(settings)
    makeStaleRecord()
    register()
    await c._run('vllm-copilot.harness.toggleRecording')
    expect(infos.some((m) => m.includes('recording: ON') && m.includes('next starts'))).toBe(true)
    expect(warnings).toEqual([])
  })

  it('no offer outside a repository: the plain ON answer carries no button at all', async () => {
    mkdirSync(paths.vllmc, { recursive: true })
    register()
    await c._run('vllm-copilot.harness.toggleRecording')
    await settled()
    expect(infos.some((m) => m.includes('recording: ON'))).toBe(true)
    expect(infoItems).toEqual([])
    expect(existsSync(path.join(root, 'workspace', '.gitignore'))).toBe(false)
  })

  it('ON in a git workspace whose .vllm/ nothing ignores: OFFERS the fix and writes NOTHING until the click', async () => {
    const workspaceRoot = path.join(root, 'workspace')
    mkdirSync(path.join(workspaceRoot, '.git'), { recursive: true })
    mkdirSync(paths.vllmc, { recursive: true })
    const settings: any = { captureSystemMessages: false }
    mockSettings(settings)
    register()

    await c._run('vllm-copilot.harness.toggleRecording')
    await settled()
    // The whole honest ON answer is still there - the tip is an addition, not a
    // replacement, and it never pushes the recording truth off the toast.
    expect(infos.some((m) => m.includes('recording: ON') && m.includes('uninstalling the harness does not touch it'))).toBe(true)
    expect(infos.some((m) => m.includes('.vllm/ is not in .gitignore yet'))).toBe(true)
    expect(infoItems).toEqual(['Add .vllm/ to .gitignore'])
    // An offer is not a write: no .gitignore, and still exactly one setting write.
    expect(existsSync(path.join(workspaceRoot, '.gitignore'))).toBe(false)
    expect(updates).toEqual([{ section: 'vllm-copilot.harness', key: 'captureSystemMessages', value: true, target: vscode.ConfigurationTarget.Global }])
    expect(logErrors).toEqual([])

    // The click is the door. Same command from OFF again, this time clicked.
    infoChoice = 'Add .vllm/ to .gitignore'
    infoItems = []
    settings.captureSystemMessages = false
    await c._run('vllm-copilot.harness.toggleRecording')
    await settled()
    expect(readFileSync(path.join(workspaceRoot, '.gitignore'), 'utf8')).toBe('.vllm/\n')
    expect(infos.some((m) => m.includes('added .vllm/ to .gitignore'))).toBe(true)
    expect(logErrors).toEqual([])

    // And the next ON has nothing left to say: the repo covers the folder now,
    // so neither the tip nor the button returns, and the file is left alone.
    infoChoice = undefined
    infoItems = []
    infos.length = 0
    settings.captureSystemMessages = false
    await c._run('vllm-copilot.harness.toggleRecording')
    await settled()
    expect(infoItems).toEqual([])
    expect(infos.some((m) => m.includes('.gitignore'))).toBe(false)
    expect(readFileSync(path.join(workspaceRoot, '.gitignore'), 'utf8')).toBe('.vllm/\n')
  })

  it('ON in a repository that already ignores .vllm: no tip, no button, no byte moved', async () => {
    const workspaceRoot = path.join(root, 'workspace')
    mkdirSync(path.join(workspaceRoot, '.git'), { recursive: true })
    writeFileSync(path.join(workspaceRoot, '.gitignore'), 'build/\n.vllm/\n', 'utf8')
    mkdirSync(paths.vllmc, { recursive: true })
    register()
    await c._run('vllm-copilot.harness.toggleRecording')
    await settled()
    expect(infos.some((m) => m.includes('recording: ON'))).toBe(true)
    expect(infos.some((m) => m.includes('.gitignore'))).toBe(false)
    expect(infoItems).toEqual([])
    expect(readFileSync(path.join(workspaceRoot, '.gitignore'), 'utf8')).toBe('build/\n.vllm/\n')
  })

  it('a .gitignore this click may not write: the refusal is said and logged, never swallowed', async () => {
    const workspaceRoot = path.join(root, 'workspace')
    mkdirSync(path.join(workspaceRoot, '.git'), { recursive: true })
    mkdirSync(path.join(workspaceRoot, '.gitignore')) // a DIRECTORY where the file belongs
    mkdirSync(paths.vllmc, { recursive: true })
    infoChoice = 'Add .vllm/ to .gitignore'
    register()
    await c._run('vllm-copilot.harness.toggleRecording')
    await settled()
    expect(warnings.some((m) => m.includes('could not add .vllm/ to .gitignore') && m.includes('not a regular file'))).toBe(true)
    expect(logErrors.some((m) => m.includes('adding .vllm/ to .gitignore failed'))).toBe(true)
    // Nothing half-written next door, and the directory is still an empty one.
    expect(readdirSync(workspaceRoot).filter((name) => name.includes('.vllm-copilot-'))).toEqual([])
    expect(readdirSync(path.join(workspaceRoot, '.gitignore'))).toEqual([])
  })
})

describe('Open Harness Recording command', () => {
  const ownFile = () => path.join(root, 'workspace', '.vllm', 'dsh-system-messages.json')

  it('opens THIS workspace\'s .vllm\\dsh-system-messages.json directly - no pid scan', async () => {
    const file = ownFile()
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, '[]', 'utf8')
    // A stale home file must not win the open.
    mkdirSync(paths.vllmc, { recursive: true })
    writeFileSync(path.join(paths.vllmc, 'system-messages-999.json'), '[]', 'utf8')
    register()
    await c._run('vllm-copilot.harness.openRecording')
    // The vscode mock's Uri.file returns the path itself - assert the real target.
    expect(opened).toEqual([{ command: 'vscode.open', args: [file] }])
  })

  it('missing file: names the enable-and-send recipe, opens nothing', async () => {
    register()
    await c._run('vllm-copilot.harness.openRecording')
    expect(infos.some((m) => m.includes('No harness prompt recording exists yet') && m.includes(ownFile()))).toBe(true)
    expect(opened).toEqual([])
  })

  it('no workspace: actionable open-a-folder warning; nothing is invented elsewhere', async () => {
    ws.workspaceFolders = undefined
    register()
    await c._run('vllm-copilot.harness.openRecording')
    expect(warnings.some((m) => m.includes('no folder open') && m.includes('dsh-system-messages.json'))).toBe(true)
    expect(opened).toEqual([])
  })

  it('names the owning window when the RUNNING shared harness records into ANOTHER workspace', async () => {
    const other = path.join(root, 'other-ws', '.vllm', 'dsh-system-messages.json')
    mkdirSync(path.dirname(other), { recursive: true })
    writeFileSync(other, '[]', 'utf8')
    mkdirSync(paths.vllmc, { recursive: true })
    writeFileSync(paths.snapshot, JSON.stringify({ captureFile: other }), 'utf8')
    makeRunning()
    register()
    await c._run('vllm-copilot.harness.openRecording')
    expect(infos.some((m) => m.includes(other) && m.includes('bound to another window') && m.includes('Restart'))).toBe(true)
    expect(infos.some((m) => m.includes('Start adopts the survivor and rebinds nothing'))).toBe(true)
    expect(opened).toEqual([]) // this window's file still does not exist - no fake open, no foreign auto-open
  })

  it('own file opens even when the running pen is elsewhere - then says exactly where it is', async () => {
    const file = ownFile()
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, '[]', 'utf8')
    const other = path.join(root, 'other-ws', '.vllm', 'dsh-system-messages.json')
    mkdirSync(path.dirname(other), { recursive: true })
    writeFileSync(other, '[1]', 'utf8')
    mkdirSync(paths.vllmc, { recursive: true })
    writeFileSync(paths.snapshot, JSON.stringify({ captureFile: other }), 'utf8')
    makeRunning()
    register()
    await c._run('vllm-copilot.harness.openRecording')
    // THIS window's file opens; the foreign file is named, never opened.
    expect(opened).toEqual([{ command: 'vscode.open', args: [file] }])
    expect(warnings.some((m) => m.includes(other) && m.includes('Restart'))).toBe(true)
  })

  it('running with NO bound target: says it records nothing anywhere and how to fix it', async () => {
    mkdirSync(paths.vllmc, { recursive: true })
    writeFileSync(paths.snapshot, JSON.stringify({ version: 1 }), 'utf8')
    makeRunning()
    register()
    await c._run('vllm-copilot.harness.openRecording')
    expect(warnings.some((m) => m.includes('names no recording file') && m.includes('records nothing anywhere') && m.includes(ownFile()))).toBe(true)
    expect(opened).toEqual([])
  })

  it('a DEAD pid record with a foreign snapshot is no foreign owner: plain recipe, no Restart demand', async () => {
    mkdirSync(paths.vllmc, { recursive: true })
    const other = path.join(root, 'other-ws', '.vllm', 'dsh-system-messages.json')
    mkdirSync(path.dirname(other), { recursive: true })
    writeFileSync(other, '[1]', 'utf8')
    writeFileSync(paths.snapshot, JSON.stringify({ captureFile: other }), 'utf8')
    makeStaleRecord()
    register()
    await c._run('vllm-copilot.harness.openRecording')
    expect(infos.some((m) => m.includes('No harness prompt recording exists yet') && m.includes(ownFile()))).toBe(true)
    expect(warnings).toEqual([])
    expect(opened).toEqual([])
  })

  it('command failures go through the outer net: named error + Show Log, no soft silence', async () => {
    const file = ownFile()
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, '[]', 'utf8')
    c.executeCommand = async () => {
      throw new Error('editor exploded')
    }
    register()
    await c._run('vllm-copilot.harness.openRecording')
    expect(errors.some((m) => m.includes('Open Harness Recording failed') && m.includes('editor exploded'))).toBe(true)
    expect(errorItems).toContain('Show Log')
    expect(logErrors.some((m) => m.includes('failed:'))).toBe(true)
    expect(infos).toEqual([])
  })
})

function readFlag(): string {
  return readFileSync(paths.captureFlag, 'utf8')
}