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
import { EGRESS_SETTINGS } from '../src/vscode/ui/diagnostics.js'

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
  getCommands: c.getCommands,
  onDidChangeConfiguration: ws.onDidChangeConfiguration,
  onDidChangeWorkspaceFolders: ws.onDidChangeWorkspaceFolders,
  onDidSaveTextDocument: ws.onDidSaveTextDocument,
}

// ── Prompt-derived canaries (ruling 9): they live INSIDE the measured files ─
const PROMPT_CANARY = 'PROMPT-canary the hidden instructions'
const TITLE_CANARY = 'TITLE-canary fix the overlay'
const SECRET_CANARY = 'sk-SECRET-canary-abcdef' // leak-scan:allow a fake credential the test proves stays unprinted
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
/** Stands in for `vscode.env.appRoot`: the ONLY place `product.json` may come from.
 *  Deliberately not `storageDir`, or a test that wired the wrong dependency would
 *  still find the file and pass. */
let appRoot: string
let workspaceRoot: string
let tempRoot: string
let homeDir: string
let siblingsRoot: string

let settings: Record<string, unknown>
let settingWrites: { section: string; key: string; value: unknown }[]
let infos: string[]
let errors: string[]
let executed: { command: string; args: unknown[] }[]
/** Commands the fake makes REFUSE. The real host rejects a command that is not
 *  there, so this is the only way to test that a user who ASKED for the account
 *  check is never told they did not. */
let commandRejections: Record<string, string>
/** What the fake command registry reports as registered, so "this build does not
 *  ship that command" is a testable state and not a guess from a rejection. */
let knownCommands: string[]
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
  // appRoot is an empty directory by default: no product.json, so the policy row has
  // to render its "not checked" state without reading anything, and a check that
  // cannot read this build's policy list has to admit it instead of guessing. Tests
  // that want a policy list write one into `appRoot`, never into storage.
  provider = new PrivacyTreeProvider({ storageDir, appRoot, ...deps })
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
 *  keys" is an assertion over a list rather than a hope. A seed is either a bare
 *  effective value (the common case) or a scope fixture carrying the fields the
 *  real `inspect()` reports: a fake with no field for a policy value is a fake that
 *  only ever passes on a machine with no policy, which is exactly the bug class the
 *  policy row exists to catch. */
type ScopeSeed = {
  effectiveValue?: unknown;
  defaultValue?: unknown;
  globalValue?: unknown;
  workspaceValue?: unknown;
  workspaceFolderValue?: unknown;
  /** A key with no schema in this window: the host answers `undefined`. */
  unregistered?: boolean;
};

function scopeOf(value: unknown): ScopeSeed | undefined {
  return value !== null && typeof value === 'object' && 'effectiveValue' in (value as ScopeSeed)
    ? value as ScopeSeed
    : undefined
}

function mockSettings() {
  ws.getConfiguration = (section?: string) => ({
    get: (key: string, def?: unknown) => {
      const seed = scopeOf(settings[key])
      if (seed) return seed.effectiveValue
      return settings[key] !== undefined ? settings[key] : def
    },
    update: async (key: string, value: unknown) => {
      settingWrites.push({ section: section ?? '', key, value })
    },
    inspect: (key: string) => {
      const seed = scopeOf(settings[key])
      if (!seed) {
        // A key this fixture did not model still has a schema in a real window, and
        // a value nobody wrote reads back as what the editor REPORTS as the default.
        // The two keys the credential store consults read the USER layer through
        // `inspect`, and here a plain seed IS the user settings value (that is how
        // `get` serves it), so `inspect` has to say the same thing or the row would
        // read an empty machine on a seeded one.
        if (key === 'serverHeaders' || key === 'servers') {
          return { key, defaultValue: settings[key], globalValue: settings[key] }
        }
        return { key, defaultValue: settings[key] }
      }
      if (seed.unregistered) return undefined
      return {
        key,
        defaultValue: seed.defaultValue,
        globalValue: seed.globalValue,
        workspaceValue: seed.workspaceValue,
        workspaceFolderValue: seed.workspaceFolderValue,
      }
    },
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
  appRoot = mkdtempSync(path.join(tmpdir(), 'vllmc-priv-approot-'))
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
  commandRejections = {}
  knownCommands = ['workbench.action.syncAccountPolicy', 'workbench.action.showPolicyDiagnostics']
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
  c.executeCommand = async (command: string, ...args: unknown[]) => {
    executed.push({ command, args })
    if (commandRejections[command] !== undefined) throw new Error(commandRejections[command])
    return undefined
  }
  c.getCommands = async () => knownCommands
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
  c.getCommands = originals.getCommands
  for (const dir of [storageDir, appRoot, workspaceRoot, tempRoot, homeDir, siblingsRoot]) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('dormancy and row inventory', () => {
  it('shows eight rows and creates nothing while the harness is uninstalled', () => {
    createProvider()
    const items = rows()

    expect(items.map(item => item.label)).toEqual([
      'Editor Egress Flags',
      'Synced Settings & Keys',
      'Show Policy Managed by Organization',
      'Debug File Logging',
      'Prompt Recording',
      'Clean Copilot Sessions…',
      'Clear Debug Log Files',
      'Where My Data Lives…',
    ])
    // The harness row is not merely disabled: an uninstalled harness has no
    // sessions, so the promise itself is absent.
    expect(items.map(item => item.label)).not.toContain('Clean Harness Sessions…')

    // The literal is the point: the README and the manual both quote this string, so a
    // door added to the watched list has to come and say so here first.
    expect(row('Editor Egress Flags').description).toBe('All 8 off')
    expect(iconOf(row('Editor Egress Flags')).id).toBe('pass-filled')
    expect(iconOf(row('Editor Egress Flags')).color?.id).toBe('testing.iconPassed')
    // The policy row renders its NOT-CHECKED state and nothing else: no product
    // read, no settings search, no command. A check that runs on render is the
    // one thing this row is forbidden to be.
    expect(row('Show Policy Managed by Organization').description).toBe('not checked on this machine')
    expect(iconOf(row('Show Policy Managed by Organization')).id).toBe('organization')
    expect(row('Debug File Logging').description).toBe('Off')
    expect(iconOf(row('Debug File Logging')).id).toBe('pass-filled')
    // The credential row on an empty machine: an honest "nothing stored", not a
    // warning about a sync state nobody can observe from inside an extension.
    expect(row('Synced Settings & Keys').description).toBe('no server credentials stored')
    expect(iconOf(row('Synced Settings & Keys')).id).toBe('pass-filled')
    expect(row('Synced Settings & Keys').command?.arguments).toEqual(['vllm-copilot.serverHeaders'])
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
    expect(items).toHaveLength(9)
    const harness = row('Clean Harness Sessions…')
    expect(harness.description).toBe('Transcripts, temp & recordings')
    expect(iconOf(harness).id).toBe('clear-all')
    expect(harness.command?.command).toBe('vllm-copilot.harness.cleanSessions')
    expect(row('Clean Copilot Sessions…').command?.command).toBe('vllm-copilot.cleanCopilotSessions')
    expect(row('Clear Debug Log Files').command?.command).toBe('vllm-copilot.clearLogFiles')
    expect(row('Where My Data Lives…').command?.command).toBe('vllm-copilot.privacy.showDataMap')
  })

  it('keeps every hover a caption, in both the calm and the alarming state (owner ruling 2026-12-25)', () => {
    // Both states are measured: a caption that only holds while nothing is wrong is
    // the exact shape these hovers had before, when the ON states carried the essays.
    for (const alarming of [false, true]) {
      if (alarming) {
        settings['chat.sessionSync.enabled'] = true
        settings['enableFileLogging'] = true
        settings['systemMessageCapture'] = true
      }
      installRuntime()
      createProvider()
      for (const item of rows()) {
        // Inline code is stripped before sentence breaks are counted, so a key or a
        // filename carrying dots cannot read as a full stop. No paragraph break, at
        // most one clause ending in punctuation, and a length a glance can take in.
        const caption = tooltipOf(item).replace(/`[^`]*`/g, '')
        expect([alarming, item.label, caption.includes('\n')]).toEqual([alarming, item.label, false])
        expect([alarming, item.label, caption.split(/[.!?](\s|$)/).filter(Boolean).length]).toEqual([alarming, item.label, 1])
        expect(tooltipOf(item).length).toBeLessThanOrEqual(120)
      }
    }
  })
})

describe('Synced Settings & Keys', () => {
  it('counts the keys it holds and touches nothing', () => {
    settings['serverHeaders'] = { gpu: { Authorization: 'Bearer x' }, other: { 'X-Key': 'y' } }
    settings['servers'] = [{ id: 'gpu', serverUrl: 'http://x' }, { id: 'other', serverUrl: 'http://y' }]
    createProvider()

    const item = row('Synced Settings & Keys')
    expect(item.description).toBe('2 held, excluded from sync')
    expect(iconOf(item).id).toBe('pass-filled')
    expect(tooltipOf(item)).toContain('by declaration')
    // The row reads a declaration, never a transfer: it may state what WOULD go, and it
    // must never claim Sync is running or idle, which no extension API reports.
    expect(tooltipOf(item)).not.toMatch(/Sync is (on|off)/)
    expect(settingWrites).toEqual([])
    expect(executed).toEqual([])
  })

  it('warns when a credential still sits inside the setting that syncs', () => {
    // The reader ignores this shape, but Settings Sync does not: while the key
    // sits in the user registry it is still being uploaded.
    settings['servers'] = [{ id: 'gpu', serverUrl: 'http://x', requestHeaders: { Authorization: 'Bearer x' } }]
    createProvider()

    const item = row('Synced Settings & Keys')
    expect(item.description).toBe('1 server entry sits in a synced setting')
    expect(iconOf(item).id).toBe('warning')
    expect(tooltipOf(item)).toContain('uploaded by Sync')
    expect(tooltipOf(item)).toContain('nothing sends them')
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
    // The hover carries one sentence (owner ruling 2026-12-25), and the count is its
    // news. The full per-key list belongs to the picker this row opens and to the
    // data map, both checked below.
    expect(tooltipOf(egress)).toBe(
      '2 flags send chat content or keys beyond your servers',
    )

    await c._run('vllm-copilot.privacy.inspectEgress')
    // Enabled first, each row saying what leaves; picking one points at Settings.
    expect(quickPickItems).toHaveLength(EGRESS_SETTINGS.length)
    // Every watched key and what it hands over, read off the list itself: a hardcoded
    // five of these keys is how a sixth got forgotten.
    for (const spec of EGRESS_SETTINGS) {
      const picked = quickPickItems.find((i: any) => i.key === spec.key)
      expect(picked, `no picker row for ${spec.key}`).toBeDefined()
      expect(picked.label).toContain(spec.key)
      expect(picked.description).toContain(spec.leaves)
    }
    expect(quickPickItems[0].label).toContain('$(warning) ON')
    expect(quickPickItems[EGRESS_SETTINGS.length - 1].label).toContain('$(check) off')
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

  it('names an uploaded transcript without waiting for the decision-model doors', () => {
    settings['chat.sessionSync.enabled'] = true
    createProvider()

    const egress = row('Editor Egress Flags')
    expect(egress.description).toBe('1 ON — review')
    expect(iconOf(egress).id).toBe('warning')
    expect(tooltipOf(egress)).toBe(
      '1 flag sends chat content or keys beyond your servers',
    )
  })

  it('lists the product baseline as what it is, and does not warn at it', () => {
    settings['telemetry.telemetryLevel'] = 'all'
    createProvider()

    // Listed and named, but the icon stays green. Nearly every install on earth has
    // VS Code's usage telemetry on, and a warning at the factory default is the way
    // to teach a reader that this row's warnings mean nothing.
    expect(row('Editor Egress Flags').description).toBe('All 8 off · telemetry: all')
    expect(iconOf(row('Editor Egress Flags')).id).toBe('pass-filled')
    expect(tooltipOf(row('Editor Egress Flags'))).toContain('VS Code\'s own telemetry')

    settings['telemetry.telemetryLevel'] = 'off'
    expect(row('Editor Egress Flags').description).toBe('All 8 off')
  })

  it('an environment variable arms the exporter while every setting reads off', () => {
    const saved = process.env.OTEL_EXPORTER_OTLP_ENDPOINT
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = 'https://collector.example.com:4318'
    try {
      createProvider()

      const egress = row('Editor Egress Flags')
      expect(egress.description).toBe('1 ON — review')
      expect(iconOf(egress).id).toBe('warning')
      // The line says which of the two triggered it, because the user cannot find an
      // env var by searching Settings, which is the only place this row can send them.
      // The one state where the hover must name names: an env-armed door is invisible
      // to a Settings search, and this row is the only road to it.
      expect(tooltipOf(egress)).toBe(
        '`github.copilot.chat.otel.enabled` ON via `OTEL_EXPORTER_OTLP_ENDPOINT` (no such setting in Settings)',
      )
    } finally {
      if (saved === undefined) delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT
      else process.env.OTEL_EXPORTER_OTLP_ENDPOINT = saved
    }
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
    expect(tooltip).toContain('unredacted')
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
    // The hover says the danger in one sentence; the two recording files and their
    // sizes belong to the data map, asserted there.
    expect(tooltipOf(recording)).toBe(
      '`.vllm/` NOT ignored → one `git add` commits your prompts',
    )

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
      egressReadings: { 'chat.copilot.modelRouter.enabled': { open: true, value: true } },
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
    // Where the full egress list lives now that the hover is one sentence: every key,
    // what each one hands over, and who can open it without anyone touching Settings.
    for (const spec of EGRESS_SETTINGS) {
      expect(report).toContain(spec.key)
      expect(report).toContain(spec.leaves)
    }
    expect(report).toContain('experiment rollout')
    expect(report).toContain('Copilot recording')
    expect(report).toContain('Harness recording')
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

  it('registers its five internal commands itself, and the view disposes cleanly', () => {
    createProvider()
    const names = c._registrations.map((r: { name: string }) => r.name)
    expect(names.filter((n: string) => n.startsWith('vllm-copilot.privacy.'))).toEqual([
      'vllm-copilot.privacy.inspectEgress',
      'vllm-copilot.privacy.inspectLogging',
      'vllm-copilot.privacy.inspectRecording',
      'vllm-copilot.privacy.showDataMap',
      'vllm-copilot.privacy.showOrgPolicy',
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

  describe('the organization-policy check', () => {
    // The row's counts follow the checked-key list (the egress keys plus whatever
    // this build declares), so a sixth egress key cannot redden a policy test over
    // a string that was never its subject.
    const checked = EGRESS_SETTINGS.length

    it('does nothing at all when the user dismisses the scope question', async () => {
      createProvider()
      quickPickResult = () => undefined
      await c._run('vllm-copilot.privacy.showOrgPolicy')
      expect(executed).toEqual([])
      expect(draftedDocuments).toEqual([])
      expect(row('Show Policy Managed by Organization').description).toBe('not checked on this machine')
    })

    it('asks the EDITOR for its own diagnostics and admits what it could not read, machine-only', async () => {
      createProvider()
      quickPickResult = (items: any[]) => items[0]
      await c._run('vllm-copilot.privacy.showOrgPolicy')
      // The account command is the second scope's job, never the first one's.
      expect(executed.map(entry => entry.command)).toEqual(['workbench.action.showPolicyDiagnostics'])
      const content = draftedDocuments[0]?.content ?? ''
      expect(draftedDocuments[0]?.language).toBe('markdown')
      // A product.json this test does not provide must produce an admission, not
      // an empty table the user could read as "nothing can be forced here".
      expect(content).toContain('product.json unreadable')
      expect(content).toContain('What this check does not prove')
      expect(content).toContain('not asked for - this run read this machine only')
      // The scope question promises the diagnostics tab opens either way. It does,
      // and that tab contacts the editor's own services, so the machine-only option
      // may not describe itself as a check that talks to nobody.
      expect(String(quickPickItems[0].description)).toContain('diagnostics still opens')
    })

    it('will not flash an all-clear it did not earn', async () => {
      // Nothing here was decidable AND this build's policy list was unreadable.
      // Green would be the exact lie the row was rebuilt to stop telling.
      createProvider()
      quickPickResult = (items: any[]) => items[0]
      await c._run('vllm-copilot.privacy.showOrgPolicy')
      expect(row('Show Policy Managed by Organization').description).toBe('this build declared no policy list to check')
      expect(iconOf(row('Show Policy Managed by Organization')).id).toBe('organization')
    })

    it('pulls the account policy BEFORE reading anything when the user opts in', async () => {
      createProvider()
      quickPickResult = (items: any[]) => items[1]
      await c._run('vllm-copilot.privacy.showOrgPolicy')
      expect(executed.map(entry => entry.command)).toEqual(
        ['workbench.action.syncAccountPolicy', 'workbench.action.showPolicyDiagnostics'],
      )
      expect(draftedDocuments[0]?.content).toContain('re-pull what GitHub holds for your signed-in account')
    })

    it('says the build lacks the account command instead of claiming the user skipped it', async () => {
      // One boolean used to render "not requested" for a user who HAD asked and got
      // a build without the command - a VSCodium or third-party editor without the
      // Copilot policy actions. The registry says it is absent, so nothing may run it.
      createProvider()
      quickPickResult = (items: any[]) => items[1]
      knownCommands = knownCommands.filter(name => name !== 'workbench.action.syncAccountPolicy')
      await c._run('vllm-copilot.privacy.showOrgPolicy')
      const content = draftedDocuments[0]?.content ?? ''
      expect(content).toContain('this build has no such command, so GitHub was NOT asked')
      expect(content).not.toContain('not asked for')
      expect(executed.map(entry => entry.command)).toEqual(['workbench.action.showPolicyDiagnostics'])
    })

    it('says the editor refused the account command when it is there and fails', async () => {
      // "Not shipped" and "it broke" are different facts about a privacy claim, and
      // both differ from "you declined". A registered command that rejects is the
      // middle case, and it may not borrow either other sentence.
      createProvider()
      quickPickResult = (items: any[]) => items[1]
      commandRejections['workbench.action.syncAccountPolicy'] = 'managed settings refresh failed'
      await c._run('vllm-copilot.privacy.showOrgPolicy')
      const content = draftedDocuments[0]?.content ?? ''
      expect(content).toContain('the editor refused or ran out of time')
      expect(content).not.toContain('no such command')
      expect(executed.map(entry => entry.command)).toEqual(
        ['workbench.action.syncAccountPolicy', 'workbench.action.showPolicyDiagnostics'],
      )
    })

    it('drops a cached verdict the moment ANY setting changes, so the row cannot lie', async () => {
      createProvider()
      quickPickResult = (items: any[]) => items[0]
      await c._run('vllm-copilot.privacy.showOrgPolicy')
      expect(row('Show Policy Managed by Organization').description).not.toBe('not checked on this machine')

      // A policy landing rewrites effective values without touching a key this
      // extension watches, so the answer is thrown away on ANY configuration change
      // rather than kept until it becomes a lie. The event is faked the way the
      // extension host actually behaves: `affectsConfiguration('')` answers FALSE no
      // matter what changed, so the invalidation may not be built on it. An earlier
      // fake that answered true for everything is why that shipped green.
      for (const listener of configListeners) {
        listener({ affectsConfiguration: (key: string) => key === 'editor.fontSize' })
      }
      expect(row('Show Policy Managed by Organization').description).toBe('not checked on this machine')
      expect(iconOf(row('Show Policy Managed by Organization')).id).toBe('organization')
    })

    it('reports a forced key as not yours, read the way the editor really reports it', async () => {
      // The user ALLOWED the review agent; something above them took it away. Only
      // `inspect()` can tell the two apart, so the feature's whole claim runs through
      // the real read path - with product.json in appRoot, because a fixture that
      // points appRoot at storage would also pass a check wired to the wrong folder.
      settings['github.copilot.chat.reviewAgent.enabled'] = {
        effectiveValue: false,
        defaultValue: true,
        globalValue: true,
      }
      writeFileSync(path.join(appRoot, 'product.json'), JSON.stringify({
        nameShort: 'Code - Insiders',
        extensionConfigurationPolicy: {
          'github.copilot.chat.reviewAgent.enabled': {
            name: 'CopilotReviewAgent', category: 'InteractiveSession',
            description: 'Enables the agentic code-review experience.',
          },
        },
      }))
      createProvider()
      quickPickResult = (items: any[]) => items[0]
      await c._run('vllm-copilot.privacy.showOrgPolicy')
      const content = draftedDocuments[0]?.content ?? ''
      expect(content).toContain('**NOT YOURS**')
      expect(content).toContain('Enables the agentic code-review experience.')
      expect(content).toContain('running false, while your own settings file says true.')
      expect(content).toContain('## Provably not yours')
      expect(row('Show Policy Managed by Organization').description).toBe(`1 of ${checked + 1} are not yours`)
      expect(iconOf(row('Show Policy Managed by Organization')).id).toBe('warning')
    })

    it('calls a pinned value the user never touched undecidable rather than clean', async () => {
      // The managed-laptop case: the organization pins the value, the user never
      // writes the key, and the extension host reports the policy AS the default
      // (`policy?.value ?? default?.value`). From an extension that is indistinguishable
      // from nobody having touched it, so the row stays neutral and the report says so.
      settings['github.copilot.nextEditSuggestions.enabled'] = { effectiveValue: false, defaultValue: false }
      writeFileSync(path.join(appRoot, 'product.json'), JSON.stringify({
        nameShort: 'Code',
        extensionConfigurationPolicy: {
          'github.copilot.nextEditSuggestions.enabled': {
            name: 'CopilotNextEditSuggestions', category: 'Edit', description: 'Next edit suggestions.',
          },
        },
      }))
      createProvider()
      quickPickResult = (items: any[]) => items[0]
      await c._run('vllm-copilot.privacy.showOrgPolicy')
      const content = draftedDocuments[0]?.content ?? ''
      expect(content).toContain('policy ?? registered default')
      expect(content).toContain('- **Provably not yours**: 0')
      expect(content).toContain('this is not a clean bill')
      expect(row('Show Policy Managed by Organization').description).toContain('not decidable')
      expect(iconOf(row('Show Policy Managed by Organization')).id).toBe('organization')
    })

    it('writes nothing to any of Microsoft\'s settings on either scope', async () => {
      createProvider()
      quickPickResult = (items: any[]) => items[1]
      await c._run('vllm-copilot.privacy.showOrgPolicy')
      expect(settingWrites).toEqual([])
    })
  })
})
