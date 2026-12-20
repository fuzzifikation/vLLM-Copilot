/**
 * Editor glue. Everything with an `import * as vscode` lives here, in
 * `settings.ts`, or in `editor-tools.ts` (the MCP tool implementations),
 * which is what keeps the bridge's logic testable in plain node.
 */
import * as vscode from 'vscode'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import * as path from 'node:path'
import { Bridge } from './bridge.js'
import { bridgePaths, ensureBridgeDirs } from './paths.js'
import { acquireStartLock, isStartLockHeld } from './start-lock.js'
import { INSTALL_STAMP_FILE, installedRuntimeVersion, isDshRuntimeInstalled, isExactVersionSpec, isSafeVersionSpec } from './runtime.js'
import {
  findHarnessProcesses,
  listLiveEditorWindows,
  probeHarness,
  readPidRecord,
  registerEditorWindow,
  sweepDetachedHarnesses,
  unregisterEditorWindow,
} from './supervisor.js'
import { deletableWithin, directorySize, formatBytes, removeTree } from './disk.js'
import { spawn } from 'node:child_process'
import { ControlServer } from './control-server.js'
import { EmbedProxy } from './embed-proxy.js'
import { createEditorTools } from './editor-tools.js'
import { readBridgeSettings } from './settings.js'
import { harnessBundledPersonalitiesDir, resolveHarnessPersonality } from './harnessPersonalities.js'
import { drainActiveRequests, isProcessAlive } from './ingest.js'
import { originAnswers, readServedHostPorts, servedUrlsFile } from './served-urls.js'
import { runPreflight, type PrereqCheck } from './preflight.js'
import { registryAdmission } from './snapshot.js'
import { getConfig, resolveWorkspaceRelativePath } from '../state/config.js'
import { registerHarnessPromptCommands, syncCaptureMarker } from './promptCommands.js'
import { registerHarnessSessionCommands } from './sessionCommands.js'
import { registerCopilotCommands } from './copilotCommands.js'
import { getLatestExternalRequest, recordExternalRequests } from '../state/externalUsage.js'
import { fmtTokPerSec } from '../ui/dashboard.js'
import { HarnessTreeProvider } from '../ui/harnessView.js'

const RESTART_DEBOUNCE_MS = 1500
/** Deactivate must not hold the extension host hostage, unlike a deliberate restart. */
const SHUTDOWN_DRAIN_BUDGET_MS = 5000

/**
 * Bridge settings the harness reads at boot, so changing one means a restart.
 * Everything else must never cut a live turn: `drainTimeoutSeconds` is read per
 * stop, and the outbox pass runs on a fixed timer nobody configures.
 *
 * The list is short because most of it moved into dsh: the default model, the
 * title row, the subagent authorization and Computer Use are dsh's settings now
 * (standing ruling 12), and a change made in the harness UI takes effect the way
 * dsh itself applies it, not through a VS Code restart of our choosing.
 */
const BRIDGE_RESTART_KEYS = ['compactionModel', 'compactionMaxTokens', 'dshVersion', 'personality', 'personalityFile'] as const

/**
 * How often completed harness requests are folded into the usage ledger. Not a
 * setting: it decided only how often a timer re-armed itself, which is a choice
 * with no second useful answer, and the pass is background work the user never
 * waits on. A `vllm-copilot.harness.ingestIntervalSeconds` left in settings.json
 * now does nothing.
 */
const INGEST_INTERVAL_MS = 10_000

let output: vscode.LogOutputChannel | undefined

function log(): vscode.LogOutputChannel {
  if (!output) {
    output = vscode.window.createOutputChannel('DeepSeek Harness', { log: true })
    applyLogLevel()
  }
  return output
}

/**
 * The developer’s lens, one built-in switch from complete. The Debug-tier
 * emissions (harness stdout/stderr mirrors in the supervisor, MCP method and
 * tool-call names in the control server) are ALWAYS emitted and the channel’s
 * own level gates them — VS Code exposes no programmatic setter (
 * `LogOutputChannel.logLevel` is read-only as of 1.140) and the per-channel
 * picker persists the choice. This setting records the intent, reveals the
 * channel, and names the picker once, so the only unobvious step in turning
 * the verbosity up disappears.
 */
function applyLogLevel(): void {
  if (!output) return
  const setting = vscode.workspace.getConfiguration('vllm-copilot.harness').get<string>('logLevel', 'info')
  if ((setting === 'debug' || setting === 'trace') && output.logLevel > vscode.LogLevel.Debug) {
    output.show(false)
    output.info(
      `vllm-copilot.harness.logLevel is "${setting}", but this channel currently hides Debug lines. ` +
        'Use the gear control ("Set Log Level…") at the top of this Output channel and pick Debug ' +
        '(the choice persists); harness stdout/stderr mirrors and MCP tool-call lines appear immediately.',
    )
  }
}
let embed: EmbedProxy | undefined
let embedStart: Promise<string> | undefined
const harnessPanels = new Set<vscode.WebviewPanel>()
let panelProxyUrl: string | undefined
let panelHarnessUrl: string | undefined
/** The live harness URL as last seen, so a revived tab reconnects even when the serializer races the first render. */
let knownHarnessUrl: string | undefined
/** The extension's `resources` folder, armed by activation: the one folder a
 *  panel may load from, and the only home its relay script has. */
let panelResources: vscode.Uri
/**
 * Arm by activation: hand THIS window's folder to the harness it is talking to.
 * The bridge is the authority on whether this window has a harness at all (it
 * answers only once it spawned or adopted one), so a window that never opened
 * the harness stays silent, while a window whose harness lives in a browser tab
 * rather than a panel still gets its folder back after another window spoke.
 * Re-handing a folder dsh already registered writes nothing at all.
 */
let publishWorkspace: (() => void) | undefined
/**
 * Arm by activation: give THIS window the control channel the harness dials, and
 * with it this window's entry in the editor phonebook. The panel doors below are
 * module-level and cannot reach `ensureControl`, and a tab VS Code restored after
 * a restart never runs Start - so without this handoff the window shows a live
 * harness, is not in the book, and every editor tool call it is the answer to
 * dials somebody else. Best effort by contract: the callers ignore a failure,
 * exactly as the Start path does.
 */
let ensureEditorChannel: (() => Promise<string>) | undefined

/** Best effort, from the panel doors: a panel whose window cannot be dialled is a panel whose editor tools do nothing. */
function armEditorChannel(): void {
  if (!ensureEditorChannel) return
  void ensureEditorChannel().catch((err: Error) => log().warn(`editor control channel did not start: ${err.message}`))
}

/** The embed proxy is lazy: only a panel or app-window open needs its door. */
function ensureEmbed(): Promise<string> {
  embed ??= new EmbedProxy({
    // `0` = ask the OS for a free port, which is what a per-window proxy needs:
    // a fixed port makes the second window's panel fall back to an ephemeral one
    // anyway, and hands the first window a URL nobody typed.
    port: vscode.workspace.getConfiguration('vllm-copilot.harness').get<number>('embedPort', 0),
    log: log(),
    onTitle: (view, title) => {
      for (const panel of harnessPanels) {
        if (panelViewIds.get(panel) === view) {
          setPanelTitle(panel, title, view)
          return
        }
      }
      log().debug?.(`embed title beacon for an unknown view (${view})`) 
    },
    onKey: (chord) => {
      void runBridgeKey(chord)
    },
  })
  embedStart ??= embed.listen().catch((err: Error) => {
    embedStart = undefined
    throw err
  })
  return embedStart
}

/**
 * The address a CLIENT-side surface (webview Chromium, external browser,
 * built-in browser view) can actually reach for a server-side loopback URL.
 * In a local window asExternalUri echoes it back; in remote SSH/WSL windows
 * it is the port-forwarded address, and calling it is what asks the workbench
 * to hold that tunnel open. The remote black-panel bug of 2026-11-12 was
 * exactly a panel aimed at the SERVER's 127.0.0.1 from the CLIENT's Chromium.
 */
async function toExternal(url: string): Promise<string> {
  try {
    const ext = await vscode.env.asExternalUri(vscode.Uri.parse(url))
    return ext.toString().replace(/\/+$/, '')
  } catch (err) {
    // Origin only: the harness URL carries its token, and logs are for strangers.
    const safe = (() => {
      try {
        return vscode.Uri.parse(url).authority
      } catch {
        return 'an unparseable URL'
      }
    })()
    log().warn(`could not resolve an external address for ${safe}: ${(err as Error).message}`)
    return url.replace(/\/+$/, '')
  }
}

/** Aim the proxy at a harness URL and hand back its stable root (undefined on failure). */
async function embedRootFor(url: string): Promise<string | undefined> {
  try {
    const root = await ensureEmbed()
    embed?.setTarget(url)
    const shown = await toExternal(root)
    embed?.allowOrigin(shown)
    return shown
  } catch (err) {
    log().warn(`embed proxy did not start: ${(err as Error).message}`)
    return undefined
  }
}

/**
 * The panel shell. The CSP admits exactly one frame source — the proxy —
 * and the src carries no secret: the proxy holds the harness session, so
 * nothing token-bearing ever enters the browser or its history.
 */
/**
 * Chords the frame may hand to the workbench, and only these. The frame
 * forwards a modifier chord only when its own handlers did not call
 * preventDefault, so DSH keeps every shortcut it actually implements —
 * this list is only what the harness leaves on the table. VS Code 1.145
 * dropped the webview keyboard protocol, so the extension executing the
 * command directly is the road that exists.
 */
const KEYBOARD_BRIDGE: Record<string, string> = {
  F1: 'workbench.action.showCommands',
  'Ctrl+Shift+P': 'workbench.action.showCommands',
  'Cmd+Shift+P': 'workbench.action.showCommands',
  'Ctrl+P': 'workbench.action.quickOpen',
  'Cmd+P': 'workbench.action.quickOpen',
  'Ctrl+B': 'workbench.action.toggleSidebarVisibility',
  'Cmd+B': 'workbench.action.toggleSidebarVisibility',
  'Ctrl+Shift+E': 'workbench.view.explorer',
  'Cmd+Shift+E': 'workbench.view.explorer',
  'Ctrl+Shift+F': 'workbench.view.search',
  'Cmd+Shift+F': 'workbench.view.search',
  'Ctrl+Comma': 'workbench.action.openSettings',
  'Cmd+Comma': 'workbench.action.openSettings',
  'Ctrl+W': 'workbench.action.closeActiveEditor',
  'Cmd+W': 'workbench.action.closeActiveEditor',
}

/** Two roads report one press (postMessage and the proxy fetch); the
 * whitelist executes it once. */
const lastChordExecuted = new Map<string, number>()

async function runBridgeKey(chord: string): Promise<void> {
  if (!vscode.workspace.getConfiguration('vllm-copilot.harness').get<boolean>('keyboardBridge', true)) return
  const cmd = KEYBOARD_BRIDGE[chord]
  if (!cmd) return
  const now = Date.now()
  if (now - (lastChordExecuted.get(chord) ?? 0) < 800) return
  lastChordExecuted.set(chord, now)
  // Info, not debug: a shortcut press is a user event, and doctrine says a
  // fragile hop earns a log at its receiving end that survives the default
  // log level. "Nothing in the log" must mean "nothing arrived", never
  // "the log was filtered".
  log().info(`keyboard bridge: ${chord} -> ${cmd}`)
  try {
    await vscode.commands.executeCommand(cmd)
  } catch (err) {
    log().warn(`keyboard bridge: ${cmd} failed: ${(err as Error).message}`)
  }
}

function harnessPanelHtml(root: string, view: string, webview: vscode.Webview): string {
  const src = view ? `${root}/?dshView=${view}` : `${root}/`
  const script = webview.asWebviewUri(vscode.Uri.joinPath(panelResources, 'harnessPanel.js')).toString()
  return [
    '<!doctype html><html><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src ${root}; img-src data: blob:; style-src 'unsafe-inline'; script-src ${webview.cspSource}">`,
    '<style>html,body{margin:0;padding:0;height:100%;overflow:hidden}iframe{border:0;width:100%;height:100%;display:block}</style>',
    '</head><body><iframe src="' + src + '" allow="clipboard-read; clipboard-write"></iframe>',
    // The proxy stamps a title beacon into the harness page carrying this
    // view's id; the beacon reports two ways (parent.postMessage here AND a
    // same-origin POST to the proxy), because a webview is exactly where you
    // stop trusting any single messaging route. Either one renames the tab.
    `<script src="${script}"></script></body></html>`,
  ].join('')
}

/** Which beacon belongs to which panel: a per-load id the shell carries in the iframe src. */
const panelViewIds = new WeakMap<vscode.WebviewPanel, string>()

/** Every panel shares one webview shape: scripts from `resources` and nowhere else. */
function panelOptions(): vscode.WebviewOptions {
  return { enableScripts: true, localResourceRoots: [panelResources] }
}

function repaintHarnessPanels(root: string): void {
  for (const panel of harnessPanels) panel.webview.html = harnessPanelHtml(root, panelViewIds.get(panel) ?? '', panel.webview)
  panelProxyUrl = root
}

/**
 * 'Session — DeepSeek Harness' is what the GUI stamps into document.title
 * (dsh-client-ui-layout). Keep the session, drop the product, prefix ours.
 */
function setPanelTitle(panel: vscode.WebviewPanel, raw: string, view: string): void {
  const t = raw.trim()
  if (!t) return
  const session = (t.includes(' \u2014 ') ? t.split(' \u2014 ').slice(0, -1).join(' \u2014 ').trim() : t) || t
  const next = `DSH \u2014 ${session.slice(0, 80)}`
  if (panel.title !== next) {
    panel.title = next
    log().debug?.(`harness view (${view}) titled: ${next}`)
  }
}

function showHarnessPanel(root: string, fresh: boolean): void {
  if (!fresh) {
    const first = harnessPanels.values().next().value as vscode.WebviewPanel | undefined
    if (first) {
      if (panelProxyUrl !== root) repaintHarnessPanels(root)
      first.reveal()
      return
    }
  }
  // The harness session-multiplexes, so a second view is a full GUI on the
  // same bus: its own tab, its own session selection, splittable and movable
  // into a window of its own like any editor.
  const panel = vscode.window.createWebviewPanel(
    'vllm-copilot.harnessPanel',
    'DSH Harness',
    vscode.ViewColumn.Active,
    { ...panelOptions(), retainContextWhenHidden: true },
  )
  adoptHarnessPanel(panel, root)
  panelProxyUrl = root
}

/**
 * One adoption path for both doors into the set: fresh creation and VS Code's
 * revival of a tab a previous window session left behind. Revived tabs arrive
 * empty; they get the proxy frame when the harness is reachable (or as soon as
 * render() reports its URL) and an honest waiting card until then.
 */
function adoptHarnessPanel(panel: vscode.WebviewPanel, root?: string): void {
  const view = randomUUID().slice(0, 8)
  panelViewIds.set(panel, view)
  panel.iconPath = new vscode.ThemeIcon('rocket')
  // A revived tab arrives with whatever options its old window chose; the shell
  // loads its relay script from `resources`, so the roots travel with the html.
  panel.webview.options = panelOptions()
  panel.webview.html =
    root
      ? harnessPanelHtml(root, view, panel.webview)
      : '<!doctype html><html><head><meta charset="utf-8"></head><body style="font-family:var(--vscode-font-family, sans-serif);color:var(--vscode-descriptionForeground, #888);padding:2.5rem">Waiting for the harness. Open it via the DSH status item or run \u201cDeepSeek Harness: Start Harness\u201d \u2014 this view reconnects by itself.</body></html>'
  panel.onDidDispose(() => {
    harnessPanels.delete(panel)
    if (harnessPanels.size === 0) panelProxyUrl = undefined
  })
  // Becoming visible is the moment the user chose this window's harness, so it
  // is the moment this window's folder is worth naming to a shared harness.
  panel.onDidChangeViewState(() => {
    if (panel.visible) publishWorkspace?.()
  })
  panel.webview.onDidReceiveMessage((message: { dshEmbedTitle?: unknown; dshKey?: unknown }) => {
    const chord = typeof message?.dshKey === 'string' ? message.dshKey : ''
    if (chord) {
      void runBridgeKey(chord)
      return
    }
    const raw = typeof message?.dshEmbedTitle === 'string' ? message.dshEmbedTitle : ''
    log().debug?.(`harness view (${view}) postMessage: ${raw}`)
    if (raw) setPanelTitle(panel, raw, view)
  })
  harnessPanels.add(panel)
  if (!root && knownHarnessUrl) {
    void embedRootFor(knownHarnessUrl).then((r) => {
      if (r && harnessPanels.has(panel)) panel.webview.html = harnessPanelHtml(r, view, panel.webview)
    })
  }
  // A window that shows a harness has to be a window the harness can reach. The
  // restored-tab case is the one that used to come up with no control channel at
  // all: no Start ran here, so the phonebook never learned this window exists.
  if (root || knownHarnessUrl) armEditorChannel()
}
/**
 * Keep an open panel glued to the live harness. Every state transition
 * routes here; the URL guard makes it free when nothing changed. A harness
 * restart re-logs the proxy through the new token URL and reloads the frame
 * in place — the panel's own URL never moves.
 */
function syncHarnessPanel(url: string | undefined): void {
  knownHarnessUrl = url ?? knownHarnessUrl
  if (harnessPanels.size === 0 || !url || url === panelHarnessUrl) return
  panelHarnessUrl = url
  // The harness moved (or this window only just learned about it) while a tab of
  // ours was open: same rule as adoption - a panel pointing at a live harness is
  // a window that must now be dialable.
  armEditorChannel()
  void embedRootFor(url).then((root) => {
    if (root) repaintHarnessPanels(root)
  })
}

/**
 * Chromium `--app` window: a bar-less standalone window sharing the browser
 * profile, aimed at the stable proxy root. Windows-only door; elsewhere it
 * reports the miss and the caller falls back.
 */
function openAppWindow(url: string): boolean {
  if (process.platform !== 'win32') return false
  const candidates = [
    process.env['PROGRAMFILES(X86)'] + '\\Microsoft\\Edge\\Application\\msedge.exe',
    process.env['PROGRAMFILES'] + '\\Microsoft\\Edge\\Application\\msedge.exe',
    process.env['PROGRAMFILES'] + '\\Google\\Chrome\\Application\\chrome.exe',
    process.env['PROGRAMFILES(X86)'] + '\\Google\\Chrome\\Application\\chrome.exe',
    process.env['LOCALAPPDATA'] + '\\Google\\Chrome\\Application\\chrome.exe',
  ]
  const exe = candidates.find((c) => c && existsSync(c))
  if (!exe) return false
  try {
    const child = spawn(exe, [`--app=${url}`], { detached: true, stdio: 'ignore' })
    child.unref()
    return true
  } catch {
    return false
  }
}

/**
 * Show the harness UI per `vllm-copilot.harness.openIn`.
 *
 * `panel` (the default) docks a chromeless webview fed by the embed proxy.
 * The naive iframe this replaces died of `SameSite=Strict` cookies in
 * 0.0.10/0.0.11 — Chromium will not carry the harness session across the
 * webview origin, and that remains true; the proxy simply moves the
 * session server-side (see `harness/embed-proxy.ts`). Never aim the panel
 * at the raw harness URL. `appWindow` opens the same stable proxy root in
 * a bar-less Chromium `--app` window. `embedded` keeps the built-in browser
 * view, toolbar and all (VS Code exposes no way to hide it; 1.140 removed
 * Simple Browser, so the probe also answers `simpleBrowser.show` for
 * older builds and VSCodium). `external`, or any door missing, ends in the
 * system browser, said out loud. The token-bearing URL only ever crosses
 * as a function argument; the panel and app window see the proxy root.
 */
async function openHarnessUrl(url: string, fresh = false): Promise<void> {
  const mode = vscode.workspace.getConfiguration('vllm-copilot.harness').get<string>('openIn', 'panel')
  if (mode === 'panel' || mode === 'appWindow') {
    const root = await embedRootFor(url)
    if (root) {
      panelHarnessUrl = url
      knownHarnessUrl = url
      if (mode === 'panel') {
        showHarnessPanel(root, fresh)
        return
      }
      if (openAppWindow(root)) return
      void vscode.window.showInformationMessage(
        process.platform === 'win32'
          ? 'No Edge or Chrome install was found for the app-window door, so the harness opens in the built-in browser view.'
          : 'App-window mode is currently Windows-only, so the harness opens in the built-in browser view.',
      )
    } else if (mode === 'panel') {
      void vscode.window.showInformationMessage(
        'The embed proxy could not start, so the harness opens in the built-in browser view.',
      )
    }
  }
  if (mode === 'external') {
    // openExternal auto-resolves and port-forwards loopback URIs in Remote-SSH/WSL;
    // VS Code API docs explicitly warn against pre-resolving via asExternalUri.
    await vscode.env.openExternal(vscode.Uri.parse(url))
    return
  }
  const commands = await vscode.commands.getCommands(true)
  const door = commands.includes('workbench.action.browser.open')
    ? 'workbench.action.browser.open'
    : commands.includes('simpleBrowser.show')
      ? 'simpleBrowser.show'
      : undefined
  if (door) {
    try {
      // The browser view lives client-side too: in a remote window it dials
      // the tunnel, never the server's loopback.
      await vscode.commands.executeCommand(door, await toExternal(url))
      return
    } catch {
      void vscode.window.showInformationMessage(
        'The embedded browser view refused to open, so the harness opens in the system browser instead.',
      )
    }
  } else {
    void vscode.window.showInformationMessage(
      'This editor build provides no embedded browser view, so the harness opens in the system browser instead.',
    )
  }
  await vscode.env.openExternal(vscode.Uri.parse(url))
}

export async function activateHarness(
  context: vscode.ExtensionContext,
  opts?: { onInstalledChange?: () => void },
): Promise<void> {
  const logger = log()
  const version = String(context.extension.packageJSON.version ?? '0.0.0')
  const paths = bridgePaths(context.globalStorageUri.fsPath)
  panelResources = vscode.Uri.joinPath(context.extensionUri, 'resources')

  // Dormant until installed: activation creates no folders, shows no pill and
  // arms no timer. The runtime stamp is the whole of the installed state, so it
  // gets exactly one reader, and that reader drives the pill, the ingest timer
  // and the sidebar section.
  const isInstalled = (): boolean => isDshRuntimeInstalled(paths.runtime)

  // Finish the uninstall that an empty folder could not finish. The delete that
  // Windows refuses over a parked process takes every FILE first and loses only
  // the shell, and by the next activation nothing holds it. Only a folder with
  // nothing at all in it is ever touched, only inside our own storage, and only
  // quietly - a real install is never empty, and debris that is not empty is
  // nobody's to auto-delete.
  if (!isInstalled()) {
    try {
      if (readdirSync(paths.root).length === 0 && deletableWithin(paths.root, path.dirname(paths.root))) {
        rmSync(paths.root, { recursive: true, force: true })
        logger.info(`removed the empty harness folder a held delete left behind: ${paths.root}`)
      }
    } catch {
      // Still held, absent, or unreadable: nothing to finish, and the next
      // activation looks again.
    }
  }

  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 90)
  // The pill's click means one thing in every state: give me the harness UI.
  // `harness.open` starts a stopped harness on the way there, because a pill
  // that only ever CONNECTED left users clicking a second time for the window
  // they actually wanted — and it never failed loudly, only emptily. Set once
  // here instead of per render branch: a state-specific command is how the
  // running pill once ended up firing a no-op Start behind a "click to open"
  // tooltip.
  status.command = 'vllm-copilot.harness.open'
  context.subscriptions.push(status)

  // The sidebar section is this extension's own entry point: the pitch until the
  // runtime exists, the harness's command rows from then on.
  const harnessTree = new HarnessTreeProvider(context.extension, isInstalled, () => bridge.supervisor.running, describeUpdateRow)
  context.subscriptions.push(
    harnessTree,
    vscode.window.createTreeView('vllm-copilot.harness', { treeDataProvider: harnessTree }),
  )

  // The editor control channel: the harness's MCP client dials this loopback
  // server to reach the editor tools. Token per activation, handed to the
  // harness ONLY through the generated overlay row; never logged.
  const editorTools = createEditorTools({
    disposables: context.subscriptions,
    getHarnessViewColumns: () => {
      const cols = new Set<vscode.ViewColumn>()
      for (const panel of harnessPanels) {
        if (panel.visible && panel.viewColumn !== undefined) cols.add(panel.viewColumn)
      }
      return cols
    },
  })
  const controlToken = randomUUID()
  let control: ControlServer | undefined
  let controlStart: Promise<string> | undefined
  function readOpenFilesInEditor(): 'code' | 'all' | 'off' {
    const raw = vscode.workspace.getConfiguration('vllm-copilot.harness').get<string>('openFilesInEditor', 'code')
    return raw === 'all' || raw === 'off' ? raw : 'code'
  }
  const editorName = (() => {
    const raw = (vscode.env.appName ?? '').trim()
    if (/^visual studio code/i.test(raw)) return 'VS Code'
    if (/^vscodium/i.test(raw)) return 'VSCodium'
    return raw || 'Editor'
  })()
  /**
   * This window's name in the editor phonebook (`$DSH_HOME/vllmc/editors`). One
   * dsh serves every window, so a harness-side editor action - an
   * `mcp__vllmc_editor__*` call, a file click in the panel - has to pick which
   * window to ask, and it picks by the folders below plus `focusedAt`. Refreshed
   * whenever the control channel starts, the window regains focus, or its folders
   * change; a window that closes takes its entry with it (and a window that dies
   * hard is pruned by its dead pid).
   */
  const windowId = randomUUID().slice(0, 8)
  function publishEditorWindow(): void {
    const url = control?.url
    // No control channel = nothing reachable at this address. No install = the
    // harness does not exist on this machine, and the phonebook lives inside
    // `dsh-home`, which a dormant feature must never create.
    if (!url || !isInstalled()) return
    try {
      registerEditorWindow(paths.editorsDir, windowId, {
        pid: process.pid,
        url,
        token: controlToken,
        folders: (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath),
        focusedAt: Date.now(),
      })
    } catch (err) {
      logger.warn(`the editor phonebook entry could not be written (${(err as Error).message}); the harness cannot route to this window`)
    }
  }

  function ensureControl(): Promise<string> {
    control ??= new ControlServer({
      token: controlToken,
      activeDir: paths.active,
      mcp: { tools: () => editorTools.tools(), serverInfo: { name: 'vllmc-editor', version } },
      onOpenFile: (req) => editorTools.openFile(req),
      openFilesInEditor: readOpenFilesInEditor,
      editorName,
      log: logger,
    })
    controlStart ??= control
      .listen()
      .then((url) => {
        // A window with a live control channel is a window the harness can
        // serve, so from this moment it belongs in the phonebook.
        publishEditorWindow()
        return url
      })
      .catch((err: Error) => {
        controlStart = undefined
        throw err
      })
    return controlStart
  }

  // One plugin-toggle notice at a time; back-to-back toggles all land in
  // the same restart, and a stack of identical cards is noise.
  // Said once per window, not once per focus: see `editorWorkspaceFolder` below.
  let multiRootNoticed = false
  const bridge = new Bridge({
    extensionRoot: context.extensionPath,
    extensionVersion: version,
    paths,
    log: logger,
    dshVersion: () => readBridgeSettings().dshVersion || readBundledPin(),
    registry: async () => {
      const config = await getConfig()
      // The harness personality is the HARNESS's own session choice: a bundled
      // voice NAME (`vllm-copilot.harness.personality`, wins when both are set)
      // or a file (`vllm-copilot.harness.personalityFile`). A voice preset and a
      // persona template resolve to a NATIVE persona - dsh's own system prompt,
      // so every provider gets it, Copilot-protocol models included. A
      // find/replace rules file resolves to the dormant wire-side layer, which
      // only shapes traffic crossing our transport.
      // Copilot's per-model `personality` / `systemMessageReplacementsFile`
      // references do not reach dsh through here anymore - the two interfaces
      // carry independent prompt choices, and the old per-model leak made the
      // harness apply a persona nobody picked for it. Nothing usable = Default:
      // the upstream dsh prompt, untouched, and an honest log line.
      const harnessSettings = readBridgeSettings()
      const harnessPersonality = resolveHarnessPersonality(
        harnessSettings,
        harnessBundledPersonalitiesDir(context.extensionUri.fsPath),
        { resolveRelativePath: resolveWorkspaceRelativePath, onLog: (message) => logger.warn(message) },
      )
      if (!harnessPersonality && (harnessSettings.personality || harnessSettings.personalityFile)) {
        logger.warn(`harness personality "${harnessSettings.personality || harnessSettings.personalityFile}" is not usable; the harness runs the upstream prompt (Default)`)
      }
      return {
        servers: config.servers,
        models: config.models,
        persona: harnessPersonality?.kind === 'persona' ? harnessPersonality.persona : undefined,
        personalityFile: harnessPersonality?.kind === 'rules' ? harnessPersonality.sourcePath : undefined,
        fixEmptyToolParameters: vscode.workspace.getConfiguration('vllm-copilot').get<boolean>('fixEmptyToolParameters'),
      }
    },
    choices: () => {
      const s = readBridgeSettings()
      return {
        compaction: s.compaction,
        drainTimeoutMs: s.drainTimeoutSeconds * 1000,
      }
    },
    captureEnabled: () => readBridgeSettings().captureSystemMessages,
    recordUsage: recordExternalRequests,
    editorWorkspaceFolder: () => {
      const [first, second] = vscode.workspace.workspaceFolders ?? []
      if (!first) return undefined
      if (second && !multiRootNoticed) {
        // Said once per window: this reader now runs on every window focus, and
        // a harness workspace choice that repeats itself is noise, not news.
        multiRootNoticed = true
        logger.warn(`the window has multiple root folders; the harness workspace is the first one ("${first.name}")`)
      }
      return first.uri.fsPath
    },
    controlEndpoint: () => {
      const url = control?.url
      return url ? { url, token: controlToken } : undefined
    },
    progress: (message, increment) => {
      // Null unless a start is in flight: the same Bridge instance also
      // prepares behind restarts, and an unrequested notification card on a
      // config-triggered restart would be noise. The start owns the card.
      startProgress?.(message, increment)
    },
    onInstallerOutput: () => {
      // Once per install, on npm's or pnpm's first real line: the panel the
      // user now watches is the one these lines are landing in, which is the
      // difference between a two-minute download and a hung window.
      if (installLogRevealed) return
      installLogRevealed = true
      const channel = log()
      channel.show(false)
      channel.info('the lines below are the harness installer speaking (npm, pnpm, dsh), streamed live - silence here means the step is done, not that the window froze')
    },
    onCompositionWarning: (line) => {
      // A plugin that refuses to load, or profile rows a new release dropped, used
      // to be visible only in the log panel. A user who just updated has every
      // reason to assume the harness came up whole, so the line is quoted rather
      // than paraphrased: it names the plugin and the two versions, which is also
      // what an issue report needs.
      logger.warn(`harness composition: ${line}`)
      void vscode.window
        .showWarningMessage(
          `The harness reported a composition problem and kept starting: ${line}. Sessions and settings are untouched.`,
          'Show Log',
        )
        .then((choice) => {
          if (choice === 'Show Log') void output?.show()
        })
    },
    onUnexpectedExit: (info) => {
      render()
      // The URL died with the server; a tab nobody can serve is tomorrow's
      // poisoned boot, so bury it now. The pill reopens the harness in a click.
      sweepNow()
      void vscode.window
        .showWarningMessage(
          `The DeepSeek Harness exited on its own (code ${info.code}, signal ${info.signal}). The vLLM-Copilot log has the last output.`,
          'Show Log',
          'Restart Harness',
        )
        .then((choice) => {
          if (choice === 'Show Log') void output?.show()
          if (choice === 'Restart Harness') void guardedStart()
        })
    },
  })

  // The panel and window listeners above are module-level and cannot see the
  // bridge; these are the two handoffs they need.
  publishWorkspace = () => void bridge.useEditorWorkspace()
  ensureEditorChannel = ensureControl

  function readBundledPin(): string {
    // The certified version lives in exactly one file, the same one the node
    // rails read. The setting overrides it; nothing else duplicates it. An
    // unreadable pin aborts the start: quietly booting whatever npm calls
    // "latest" would run an uncertified dsh against overlays certified
    // against a different composition, the exact drift the pin exists to stop.
    try {
      const raw = readFileSync(path.join(context.extensionPath, 'dsh', 'dsh.json'), 'utf8')
      const pinned = String((JSON.parse(raw) as { pinned?: string }).pinned ?? '')
      if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(pinned)) {
        throw new Error(`dsh/dsh.json carries no exact pinned version (got ${JSON.stringify(pinned)})`)
      }
      return pinned
    } catch (err) {
      const message = (err as Error).message
      logger.error(`the bundled dsh pin is unreadable: ${message}`)
      throw new Error(`cannot start the harness: the certified dsh pin in dsh/dsh.json is unreadable (${message}); refusing to fall back to an uncertified "latest"`)
    }
  }

  /**
   * A hand-pinned exact dsh version that the plugin this build stages will not load
   * on, or nothing. That plugin declares the exact dsh it was certified against in
   * its own manifest and dsh's plugin manager refuses any other, so a pin kept
   * across an extension upgrade is a harness with no model catalog. An unreadable
   * pin answers `undefined` here and is reported by the start itself.
   */
  function stalePinnedVersion(): { target: string; certified: string } | undefined {
    const target = readBridgeSettings().dshVersion
    if (!isExactVersionSpec(target)) return undefined
    try {
      const certified = readBundledPin()
      return target === certified ? undefined : { target, certified }
    } catch {
      return undefined
    }
  }

  /**
   * The Install or Update row's description: what is on disk, against what this
   * build certifies. The panel carried no harness version at all, so the one number
   * a user needs before deciding to click was only in Show Status or in the log of a
   * download already under way.
   */
  function describeUpdateRow(): string | undefined {
    const installed = installedRuntimeVersion(paths.runtime)
    if (!installed) return undefined
    try {
      const certified = readBundledPin()
      return installed === certified ? `dsh ${installed}` : `dsh ${installed} installed, ${certified} certified`
    } catch {
      return `dsh ${installed}`
    }
  }

  // Declared before render(): the pill reads this promise to show the
  // starting state, and render() runs at activation, before any start.
  let starting: Promise<string | undefined> | undefined
  // Declared here for the same reason: syncInstalledState reads the timer to
  // decide whether to arm or clear it, and it runs at activation, long before
  // the ingest code below. A `let` read above its declaration is a
  // ReferenceError, not undefined.
  let ingestTimer: NodeJS.Timeout | undefined
  let ingesting = false
  // The active start's progress card, if any: bridge phases land here while
  // guardedStart holds the notification open.
  let startProgress: ((message: string, increment?: number) => void) | undefined
  // Whether THIS install has already pulled the output panel open. Reset when a
  // progress card opens, set by the installer's first line; see
  // `withInstallProgress`.
  let installLogRevealed = false
  let lastTreeRunning = false

  function render(): void {
    const active = bridge.activeRequests()
    // A panel (or app window) outliving a harness restart is the norm:
    // re-aim the proxy and reload it in place whenever the URL moved.
    syncHarnessPanel(bridge.supervisor.url)
    // The palette reflects reality. Start hides itself while the harness runs,
    // and nothing offers "Open" before there is a URL to open.
    const runningNow = bridge.supervisor.running
    void vscode.commands.executeCommand('setContext', 'vllm-copilot.harness.running', runningNow)
    if (runningNow !== lastTreeRunning) {
      lastTreeRunning = runningNow
      harnessTree.refresh()
    }
    // The stamp file is the whole truth about "installed": it is written by
    // tmp+rename only after npm reported the runtime tree complete, and the
    // uninstall deletes the directory holding it. The palette offers Uninstall
    // exactly when there is something to uninstall.
    void vscode.commands.executeCommand('setContext', 'vllm-copilot.harness.installed', isInstalled())
    if (bridge.supervisor.running) {
      // The last harness turn this window folded in from the outbox, as decode
      // speed. Harness traffic never crosses this window's provider, so the
      // ledger chip and the dashboard cannot show it, and "running" with no
      // number is a pill that says nothing about the work it just did. A reply
      // with under a quarter second of decode is dominated by the request, not
      // by its tokens, so that number is a rounding error wearing a costume.
      const last = getLatestExternalRequest()
      const decodeMs =
        last !== undefined && last.totalTimeMs !== null && last.firstTokenTimeMs !== null
          ? last.totalTimeMs - last.firstTokenTimeMs
          : 0
      const speed = last !== undefined && decodeMs >= 250 ? (Math.max(last.completionTokens - 1, 1) / decodeMs) * 1000 : undefined
      status.text = `$(vllm-copilot-dsh) DSH${speed !== undefined ? ` ${fmtTokPerSec(speed)}` : ''}${active ? ` $(zap)${active}` : ''}`
      status.tooltip = new vscode.MarkdownString(
        [
          `**DeepSeek Harness: running**`,
          '',
          `URL: \`${bridge.supervisor.url ? bridge.supervisor.url.replace(/\?.*$/, '?<token redacted>') : 'unknown'}\``,
          `In-flight requests: ${active}`,
          speed !== undefined ? `Last request: ${fmtTokPerSec(speed)}` : '',
          bridge.preparedInfo ? `dsh ${bridge.preparedInfo.dshVersion}, core ${bridge.preparedInfo.coreVersion}` : '',
          bridge.preparedInfo ? `privacy rows disabled: ${bridge.preparedInfo.rowsDisabled}` : '',
          '',
          'Click to open the harness.',
        ]
          .filter(Boolean)
          .join('\n'),
      )
      status.backgroundColor = undefined
      return
    }
    if (starting) {
      // A cold first run installs the dsh runtime and the profile with pnpm
      // before anything can listen; two-plus minutes of "stopped" reads as
      // death. Say what is happening instead of gaslighting the user.
      status.text = '$(sync~spin) DSH: starting'
      status.tooltip = new vscode.MarkdownString([
        '**DeepSeek Harness: starting**',
        '',
        'The first run after an install downloads and installs the harness once.',
        'That takes a few minutes; later starts take seconds.',
        'Progress: "DeepSeek Harness" output channel.',
        '',
        'Click to open the harness as soon as it is up.',
      ].join('\n'))
      status.backgroundColor = undefined
      return
    }
    status.text = '$(vllm-copilot-dsh-off) DSH: stopped'
    status.tooltip = 'The DeepSeek Harness is not running. Click to start it and open it here.'
  }

  /**
   * What the dormant/installed divide looks like, in one place: the pill is
   * there when there is something to say, the ingest timer only runs over a real
   * install, and the sidebar section repaints its rows. Called at activation,
   * after everything this window does that writes or deletes the runtime stamp
   * (an install, a start that prepared one, an uninstall), and when the window
   * regains focus, because another window shares that stamp.
   */
  function syncInstalledState(): void {
    const installed = isInstalled()
    if (installed) {
      if (!ingestTimer) armIngestTimer()
    } else if (ingestTimer) {
      clearInterval(ingestTimer)
      ingestTimer = undefined
    }
    render()
    // The phonebook entry rides this same refresh: `focusedAt` is the tie-break
    // the harness routes by, so a window becoming the one the user works in is
    // exactly when it must be rewritten - and a start that just installed the
    // harness is when writing the entry becomes legal at all.
    publishEditorWindow()
    if (installed || bridge.supervisor.running || starting) status.show()
    else status.hide()
    harnessTree.refresh()
    opts?.onInstalledChange?.()
  }

  syncInstalledState()

  // Another window of this extension installs and uninstalls into the same
  // storage, and none of its commands run here. Regaining focus is when a stale
  // row gets looked at, so focus re-reads the stamp; nothing watches disk. Focus
  // is also when this window becomes the one the user works in, so its folder is
  // the one worth handing to a harness more than one window shares.
  context.subscriptions.push(
    vscode.window.onDidChangeWindowState((state) => {
      if (!state.focused) return
      syncInstalledState()
      publishWorkspace?.()
    }),
    // An added or removed root changes which session folders this window owns,
    // which is precisely what the phonebook routes on.
    vscode.workspace.onDidChangeWorkspaceFolders(() => publishEditorWindow()),
  )

  /**
   * Stale embedded tabs kill the window's menus, and the harness manufactures
   * them by design: port and token are reissued every boot, so a harness tab
   * restored after a restart can never connect. In VS Code 1.140 the browser
   * tab is a native Electron child view, and a restored fail-load one breaks
   * the window's menu layer (owner-reproduced 2026-10-11: tab open across a
   * restart equals dead menus; closing the tab afterwards does NOT heal the
   * menus, only a window reload does; upstream sibling
   * microsoft/vscode#317715). The bridge cannot prevent the restore and
   * cannot heal the latched damage, so this sweep is prevention for future
   * boots, executed the moment the bridge wakes: it closes exactly its own
   * zombies, and a closed tab is never restored. Nothing else is ever
   * touched: tabs match on loopback host:ports we ourselves served, and
   * never while the origin answers anything.
   */
  async function sweepStaleTabs(): Promise<number> {
    const hostPorts = readServedHostPorts(servedUrlsFile(paths.vllmc))
    let closed = 0
    for (const hostPort of hostPorts) {
      for (;;) {
        if (!tabGroupShowing(hostPort)) break
        if (await originAnswers(hostPort)) {
          logger.info(`keeping the browser tab on ${hostPort}: something answers there now`)
          break
        }
        if (!(await closeStaleTab(hostPort))) {
          logger.warn(`could not close the stale harness tab on ${hostPort}: close it by hand, then reload the window to bring its menus back`)
          break
        }
        closed += 1
        logger.info(`closed the stale harness tab on ${hostPort}: its URL died with the last session`)
      }
    }
    if (closed)
      logger.info(
        `stale-tab sweep: closed ${closed} dead harness tab(s); the next session starts clean, and if this window's menus are hidden, one "Developer: Reload Window" brings them back`,
      )
    return closed
  }

  /**
   * Browser tabs carry the origin as label, so `127.0.0.1:port` IS the match -
   * proven by the e2e rail, which opens a real browser tab and waits for exactly
   * that label. A RESTORED tab is a different story: the editor may name it after
   * the page (`DeepSeek Harness`) and keep the address only in the URL it
   * re-navigates to. So a label that merely CONTAINS the host:port counts too.
   * Nothing looser is safe or needed: a loopback `host:port` substring means the
   * tab points at an address this extension itself served, and the sweep still
   * refuses to close one while that origin answers.
   */
  function tabShows(label: string, tab: vscode.Tab): boolean {
    return tab.label === label || tab.label.includes(label)
  }

  function tabGroupShowing(label: string): vscode.TabGroup | undefined {
    for (const group of vscode.window.tabGroups.all) {
      if (group.tabs.some((tab) => tabShows(label, tab))) return group
    }
    return undefined
  }

  /**
   * 1.140 ships no command that closes one NAMED tab (`workbench.action.closeTabs`
   * is absent from the build, verified against every bundle chunk), so the
   * close walks to the tab: cycle groups until the target's group is active,
   * cycle tabs inside it until the target is active, close the active editor.
   * Focus is a suggestion, not a promise, so reality is re-read after every
   * step and the walk is bounded. This dance is Microsoft's fault, not ours.
   */
  async function closeStaleTab(label: string): Promise<boolean> {
    const nap = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
    for (let step = 0; step < 24; step += 1) {
      const group = tabGroupShowing(label)
      if (!group) return true
      const active = vscode.window.tabGroups.activeTabGroup
      if (active.viewColumn === group.viewColumn && active.activeTab?.label === label) {
        await vscode.commands.executeCommand('workbench.action.closeActiveEditor')
        await nap(400)
      } else {
        await vscode.commands.executeCommand(
          active.viewColumn === group.viewColumn ? 'workbench.action.nextEditorInGroup' : 'workbench.action.focusNextGroup',
        )
        await nap(60)
      }
    }
    return !tabGroupShowing(label)
  }

  /** Fire the sweep without ever blocking or rejecting a caller. */
  function sweepNow(): void {
    void sweepStaleTabs().catch((err: Error) => logger.warn(`stale-tab sweep failed: ${err.message}`))
  }

  // The sweep runs before anything else spends time: every second a fail-load
  // view sits in the window is a second the user cannot open a menu.
  sweepNow()

  /**
   * Shutdown variant: close this window's harness tabs whether or not the
   * origin still answers, because no server will own that URL in the NEXT
   * session, and only a tab that was never restored cannot poison a boot.
   * Best effort: the host may not wait for the focus walk, and whatever
   * survives is exactly what the next activation's sweep was built for.
   */
  async function closeOwnEmbeddedTabs(): Promise<void> {
    for (const hostPort of readServedHostPorts(servedUrlsFile(paths.vllmc))) {
      for (;;) {
        if (!tabGroupShowing(hostPort)) break
        if (!(await closeStaleTab(hostPort))) break
        logger.info(`closed the harness tab on ${hostPort} before shutdown: dead URLs must not survive into the next session`)
      }
    }
  }

  /**
   * Machine prerequisites, asked once per window. The extension host's PATH is
   * frozen when the editor launches, so a fix performed mid-session is
   * invisible until a restart anyway: caching the first answer cannot go
   * stale, and no start pays for the probes twice.
   */
  let preflightChecks: Promise<PrereqCheck[]> | undefined
  async function missingPrereqs(): Promise<PrereqCheck[]> {
    preflightChecks ??= runPreflight(path.join(context.extensionPath, 'dsh')).then((checks) => {
      for (const check of checks) (check.ok ? logger.info : logger.warn)(`prerequisite ${check.name}: ${check.summary}`)
      return checks
    })
    return (await preflightChecks).filter((check) => !check.ok)
  }

  /**
   * The ask. Every missing prerequisite gets its own sentence and its own
   * fix (a fixes[0]-only message swallowed the pnpm line whenever node was
   * missing too), and a machine-installable command is offered for COPYING,
   * never executed: installing tools on the machine stays the human's call
   * (owner ruling 2026-11-12). After the fix, the editor restart is not
   * folklore; the host's PATH is frozen at launch.
   */
  function announceMissingPrereqs(missing: PrereqCheck[], verb: string): void {
    const sentences = missing.map((check) => `${check.summary}. ${check.fix ?? ''}`.trim()).join(' ')
    const copyables = missing.filter((check) => check.command)
    const copyLabel = (check: PrereqCheck): string => `Copy: ${check.command}`
    void vscode.window
      .showErrorMessage(`The DeepSeek Harness cannot ${verb} on this machine: ${sentences}`, ...copyables.map(copyLabel), 'Show Log')
      .then((choice) => {
        if (choice === 'Show Log') void output?.show()
        const picked = copyables.find((check) => copyLabel(check) === choice)
        if (picked?.command) void vscode.env.clipboard.writeText(picked.command)
      })
  }

  /**
   * Does the harness have anything to run on? A model must exist AND its server
   * entry must still be in the registry, which is exactly the snapshot writer's
   * own rule (`registryAdmission`), so this can never disagree with the check
   * that enforces it later. Configuration only: a server nobody can reach is
   * still a configured server, and an unknown served-model verdict is still an
   * offer.
   *
   * Asked before the prerequisite probes, the version picker and any download,
   * because a fresh install otherwise spends minutes fetching a runtime, then
   * reports a failed install for what is really a first-run setup step. It
   * offers the existing Add or Reconfigure Server/Model wizard, and continues
   * only if a usable model exists when that ends: nothing is installed, started
   * or promised otherwise, and no offer is repeated behind the user's back.
   *
   * @returns whether the caller may proceed with what the user asked for
   */
  async function ensureConfiguredModel(verb: string): Promise<boolean> {
    const SETUP = 'Configure a server and model…'
    const usable = async (): Promise<{ count: number; dangling: number }> => {
      const config = await getConfig()
      const { models, dangling } = registryAdmission(config.servers, config.models)
      return { count: models.length, dangling: dangling.length }
    }
    // Every read of your own configuration can fail: log it, say it out loud with
    // a route to the log, and let the caller do nothing rather than guess.
    const blocked = (what: string, err: unknown): false => {
      const message = (err as Error).message
      logger.error(`${what}: ${message}`)
      void vscode.window
        .showErrorMessage(`DeepSeek Harness: ${what}: ${message}`, 'Show Log')
        .then((reply) => {
          if (reply === 'Show Log') void output?.show()
        })
      return false
    }
    let before: { count: number; dangling: number }
    try {
      before = await usable()
    } catch (err) {
      return blocked('could not read your vLLM-Copilot servers and models', err)
    }
    if (before.count) return true
    logger.warn(`the harness has no model to offer (${before.dangling} registry model(s) point at a missing server)`)
    const choice = await vscode.window.showWarningMessage(
      'The DeepSeek Harness needs a model with a configured server. Configure one to continue.',
      SETUP,
    )
    if (choice !== SETUP) return false
    try {
      await vscode.commands.executeCommand('vllm-copilot.addServerModel')
    } catch (err) {
      return blocked('the server and model setup did not finish', err)
    }
    let after: { count: number; dangling: number }
    try {
      after = await usable()
    } catch (err) {
      return blocked('could not re-read your vLLM-Copilot servers and models after the setup', err)
    }
    if (!after.count) {
      // The wizard ended without a usable model: say so plainly and stop. No
      // retry loop, no second offer, and nothing that reads like a success.
      void vscode.window.showInformationMessage(`No usable model was configured, so the DeepSeek Harness will not ${verb} yet.`)
      return false
    }
    logger.info(`setup wizard configured ${after.count} usable model(s); continuing`)
    return true
  }

  /**
   * One progress card for the two paths that can spend minutes installing —
   * the guarded start and the explicit install — so they cannot drift apart.
   * `withProgress` hands back a Thenable rather than a Promise, so it gets
   * boxed here before anything chains on it.
   *
   * Two things the notification alone could not do:
   *
   * The output panel opens itself (without stealing focus) the moment an
   * installer says anything — `onInstallerOutput` above. A warm prepare spawns
   * no installer at all and never touches it; a cold one is minutes of npm and
   * pnpm whose every line now lands in that panel, so what appears is a log
   * that keeps moving. A card that names a duration and then says nothing for
   * longer than it promised is what makes people kill a healthy install and
   * report it as one, so the durations are gone and the moving log is what is
   * left to judge by.
   *
   * And the card re-reports its own message once a second with the elapsed
   * clock on it. Installers stall on one big tarball or one slow registry; a
   * number that keeps advancing is the whole difference between "working" and
   * "hung" to someone with nothing else to look at.
   */
  function withInstallProgress<T>(run: () => Promise<T>): Promise<T> {
    return Promise.resolve(
      vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'DeepSeek Harness', cancellable: false },
        async (progress) => {
          const began = Date.now()
          const elapsed = (): string => {
            const s = Math.floor((Date.now() - began) / 1000)
            return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
          }
          let message = 'preparing the harness'
          const report = (next: string, increment?: number): void => {
            message = next
            progress.report(increment === undefined ? { message: `${next} · ${elapsed()}` } : { message: `${next} · ${elapsed()}`, increment })
          }
          installLogRevealed = false
          const timer = setInterval(() => progress.report({ message: `${message} · ${elapsed()}` }), 1000)
          startProgress = report
          try {
            return await run()
          } finally {
            clearInterval(timer)
            startProgress = undefined
          }
        },
      ),
    )
  }

  async function guardedStart(): Promise<string | undefined> {
    if (bridge.supervisor.running && bridge.supervisor.url) return bridge.supervisor.url
    // A boot already in flight IS this request: hand back the same promise and
    // its URL, so a second click (the pill during a slow first start) waits for
    // that boot and opens it instead of re-running the gates behind it.
    if (starting) return starting
    // Nothing to run on is a setup step, not a failed download.
    if (!(await ensureConfiguredModel('start'))) return undefined
    // Prerequisites are named before any download starts. Without this gate a
    // missing npm surfaced as cmd.exe's "not recognized as an internal or
    // external command" inside a start failure, and a Node below the certified
    // floor completed the whole download, npm not policing engines here.
    const missing = await missingPrereqs()
    if (missing.length) {
      announceMissingPrereqs(missing, 'start')
      return undefined
    }
    // A version pinned by hand survives an extension update, and this build stages
    // a plugin that dsh loads only on the release it was certified against. Booting
    // the pinned version anyway leaves a harness with no model catalog and one line
    // of explanation in the log, so the mismatch is named while it is still cheap
    // to answer. `latest` is not named: it floats, and the picker already says an
    // uncertified release can change the rows under us.
    const pinned = stalePinnedVersion()
    if (pinned) {
      const choice = await vscode.window.showWarningMessage(
        `The harness is pinned to dsh ${pinned.target}, and the plugin this build stages loads only on the certified ${pinned.certified}. The pinned version would start with no models.`,
        `Use ${pinned.certified}`,
        `Start ${pinned.target} anyway`,
      )
      if (choice === undefined) return undefined
      if (choice === `Use ${pinned.certified}`) {
        await vscode.workspace
          .getConfiguration('vllm-copilot.harness')
          .update('dshVersion', '', vscode.ConfigurationTarget.Global)
      }
    }
    // Best effort: a harness whose control channel failed to start still
    // runs; its agent simply never sees the editor tools (the MCP client
    // cannot dial a dead endpoint and mounts nothing).
    await ensureControl().catch((err: Error) => logger.warn(`editor control channel did not start: ${err.message}`))
    // A cold start installs an npm runtime and a pnpm profile: minutes. The
    // bridge narrates each phase into one progress card and pipes the
    // installers' own output into the log panel, so waiting looks like working.
    // Not cancellable: a start aborted mid-install buys nothing a crashed one
    // does not already handle (stamps make every interrupted step reinstall
    // cleanly).
    starting ??= withInstallProgress(() => bridge.start())
      .catch((err: Error) => {
        logger.error(`harness failed to start: ${err.message}`)
        void vscode.window.showErrorMessage(`DeepSeek Harness failed to start: ${err.message}`, 'Show Log').then((choice) => {
          if (choice === 'Show Log') void output?.show()
        })
        return undefined
      })
      .finally(() => {
        starting = undefined
        // A start that prepared a runtime changed the installed state: the pill,
        // the ingest timer and the sidebar rows all follow from that.
        syncInstalledState()
      })
    // The pill only learns about the flight if we paint it now; the finally
    // above repaints when it lands. A palette-only Start on a dormant install is
    // exactly the case that needs it: the pill would otherwise stay hidden
    // through the whole install-and-boot.
    syncInstalledState()
    return starting
  }

  /**
   * The one serialized restart, shared by the settings timer and the palette.
   * `starting` is the lifecycle lock every start and restart takes, so a click
   * landing mid-restart waits behind it instead of interleaving, and the pill
   * says "starting" while it runs. `cutWarning` names what cut a turn when the
   * drain did not finish; `afterRestart` runs on success only.
   */
  function restartUnderLock(cutWarning: string, afterRestart?: () => void): Promise<string | undefined> {
    // The failure is reported here, never escaped: the settings timer has no
    // caller to receive a rejection, and a palette click that quietly reverts
    // the pill teaches users that buttons lie.
    // A restart can install: the version picker clears the install stamp and the
    // drain-restart's prepare re-runs npm under this path, not under
    // withInstallProgress. Without the reset the flag stays true from the last
    // install this window showed, and a dsh update downloads for minutes into a
    // panel nobody opened.
    installLogRevealed = false
    starting = (async () => {
      try {
        const result = await bridge.restart()
        if (!result.drained) {
          void vscode.window.showWarningMessage(`${result.remaining} in-flight harness request(s) were cut ${cutWarning}.`)
        }
        afterRestart?.()
        return bridge.supervisor.url
      } catch (err) {
        logger.error(`harness failed to restart: ${(err as Error).message}`)
        void vscode.window
          .showErrorMessage(`DeepSeek Harness failed to restart: ${(err as Error).message}`, 'Show Log')
          .then((choice) => {
            if (choice === 'Show Log') void output?.show()
          })
        return undefined
      } finally {
        // The pill, the ingest timer and the sidebar rows follow reality either
        // way: a restart that died mid-stop leaves a stopped harness, and one
        // can install on the way.
        starting = undefined
        syncInstalledState()
      }
    })()
    return starting
  }

  /**
   * Registry edits must reach the harness, and the harness reads its config at
   * boot, so an edit means a restart. The restart drains first: a user who
   * tweaks a model while a turn is in flight must not watch that turn die.
   *
   * Auto-restart is the spawning window's job alone (the ownership law in
   * `Supervisor.stop()`): a borrowing window would tree-kill a harness it does
   * not own, and two windows sweeping one DSH_HOME can cut one down mid-boot.
   *
   * Every verdict is taken when the timer FIRES, not when the edit landed: the
   * user can press Stop inside the debounce.
   */
  let pendingRestart: NodeJS.Timeout | undefined
  function scheduleRestart(reason: string): void {
    if (!bridge.supervisor.running) {
      // A boot in flight reads its settings at prepare time; a change landing
      // mid-start would otherwise be swallowed until the NEXT edit, leaving a
      // harness built from stale config proudly running. Re-check after the
      // debounce until the boot settles; a failed start ends the loop.
      if (starting) setTimeout(() => scheduleRestart(reason), RESTART_DEBOUNCE_MS).unref?.()
      return
    }
    if (pendingRestart) clearTimeout(pendingRestart)
    pendingRestart = setTimeout(() => {
      // The debounce is spent: this handle is no longer pending, so a Stop or
      // the next edit owns whatever comes next.
      pendingRestart = undefined
      void (async () => {
        // Re-taken after every await: Stop, Start, Restart, and another
        // window's adoption are all possible inside one debounce, and each
        // changes what this window may touch.
        if (bridge.supervisor.adopted) {
          logger.info(`not restarting (${reason}): this window borrows the harness; the window that spawned it applies the change`)
          return
        }
        // A harness the user stopped stays stopped. A boot this window started is
        // asked again once it settles, so the edit is not dropped.
        if (!bridge.supervisor.running) return
        if (starting) {
          setTimeout(() => scheduleRestart(reason), RESTART_DEBOUNCE_MS).unref?.()
          return
        }
        logger.info(`restarting the harness: ${reason}`)
        try {
          const settings = readBridgeSettings()
          const preview = await drainActiveRequests(paths.active, 0)
          if (preview.remaining > 0 && settings.drainTimeoutSeconds > 0) {
            void vscode.window.showInformationMessage(
              `Waiting for ${preview.remaining} harness request(s) to finish before applying this change.`,
            )
          }
          // Best effort, as on the palette path: without the control channel the
          // restarted harness simply never sees the editor tools, and a channel
          // that will not listen is no reason to skip this restart.
          await ensureControl().catch((err: Error) => logger.warn(`editor control channel did not start: ${err.message}`))
          // Re-check after the awaits: a Start or Restart that began while this
          // was draining owns the lifecycle now.
          if (!bridge.supervisor.running) return
          if (starting) {
            setTimeout(() => scheduleRestart(reason), RESTART_DEBOUNCE_MS).unref?.()
            return
          }
          // A restart reissues port and token, so the open tab just became a
          // corpse with a live-looking page: sweep before the window can quit
          // with it and restore a dead URL into the next session.
          await restartUnderLock('while applying this change', () => sweepNow())
        } catch (err) {
          // This timer has no caller, so even a settings read or a drain that
          // throws is said out loud — otherwise "changed the setting, nothing
          // happened" becomes the report. A failure inside the serialized
          // restart reports and repaints itself in its own `finally`.
          logger.error(`the harness was not restarted (${reason}): ${(err as Error).message}`)
        }
      })()
    }, RESTART_DEBOUNCE_MS)
  }

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (
        event.affectsConfiguration('vllm-copilot.servers') ||
        event.affectsConfiguration('vllm-copilot.models') ||
        event.affectsConfiguration('vllm-copilot.fixEmptyToolParameters')
      ) {
        // No early return: one configuration event can carry a registry edit
        // AND a bridge edit (bulk settings change), and the bridge half below
        // re-arms the ingest timer. Skipping it would silently keep the old
        // cadence until the next restart.
        scheduleRestart('the vLLM-Copilot registry changed')
      }
      if (!event.affectsConfiguration('vllm-copilot.harness')) return
      // The verbosity knob is a channel property, not a boot input: flipping it
      // while a session runs is exactly the moment it earns its keep.
      if (event.affectsConfiguration('vllm-copilot.harness.logLevel')) applyLogLevel()
      // Only boot-time settings justify draining and restarting a live
      // session; none of the rest may cut an in-flight turn.
      // Capture consent is deliberately NOT a restart key: the adapter re-reads
      // the on-disk marker at every capture and inside the write queue, so an
      // OFF stops the NEXT request instead of recording through a long drain.
      // No harness home = dormant = no folders; prepare seeds the marker later.
      if (event.affectsConfiguration('vllm-copilot.harness.captureSystemMessages')) {
        const enabled = readBridgeSettings().captureSystemMessages
        const sync = syncCaptureMarker(paths, enabled, logger)
        if (sync.error) {
          void vscode.window.showWarningMessage(
            `DeepSeek Harness recording setting saved, but the live consent marker could not be updated (${sync.error}). ` +
              'A running harness keeps its previous recording state until a marker write succeeds.',
          )
        }
      }
      if (BRIDGE_RESTART_KEYS.some((key) => event.affectsConfiguration(`vllm-copilot.harness.${key}`))) {
        scheduleRestart('a DeepSeek Harness setting changed')
      }
    }),
  )

  /**
   * Usage records waiting to be ingested. A dormant install has no outbox at
   * all - the tree only exists once the harness has been installed - so a
   * missing directory reads as "nothing pending", never as a crash.
   */
  function pendingUsageRecords(): number {
    try {
      return readdirSync(paths.outbox).filter((n) => n.endsWith('.json')).length
    } catch {
      return 0
    }
  }

  /**
   * Install, update, or repair the harness WITHOUT ever spawning it: Start
   * owns running, this owns having. The version choice is written to the one
   * setting every window's restart listener already obeys (dshVersion is a
   * BRIDGE_RESTART_KEYS member), so a running harness converges through the
   * same drained restart a settings edit triggers - this command never
   * invents a second restart path. A stopped harness is prepared right here:
   * bridge.prepare() is idempotent and installs everything a start would
   * (runtime, vendor staging, profile, adapter, snapshot) minus the spawn,
   * under the same start lock Start holds, because concurrent npm installs
   * into one runtime tree is the exact corruption start-lock.ts exists for.
   */
  async function installOrUpdateHarness(): Promise<void> {
    // The same setup step ahead of the version picker: choosing a dsh version is
    // a download decision, and there is nothing to download for yet.
    if (!(await ensureConfiguredModel('be installed'))) return
    // A harness another window owns answers through the pid record long before
    // this window would adopt it, and prepare() rewrites the patch layer and
    // reinstalls the runtime tree under it. A booting harness has no URL to
    // probe yet, so the record's own pid is the whole of the evidence.
    const otherWindow = readPidRecord(paths.pid)
    if (!bridge.supervisor.running && !starting && otherWindow !== undefined && isProcessAlive(otherWindow.pid)) {
      void vscode.window.showWarningMessage('The DeepSeek Harness is running (started from another window); stop it there before updating.')
      return
    }
    const missing = await missingPrereqs()
    if (missing.length) {
      announceMissingPrereqs(missing, 'be installed')
      return
    }
    let pin: string
    try {
      pin = readBundledPin()
    } catch (err) {
      void vscode.window.showErrorMessage(`DeepSeek Harness: ${(err as Error).message}`, 'Show Log')
      return
    }
    const cfg = vscode.workspace.getConfiguration('vllm-copilot.harness')
    const currentSpec = (cfg.get<string>('dshVersion') ?? '').trim()
    const installed = installedRuntimeVersion(paths.runtime)
    const targetName = (spec: string): string => (spec === '' ? `certified ${pin}` : spec)
    type Target = vscode.QuickPickItem & { spec?: string; repair?: boolean }
    const items: Target[] = [
      {
        label: `$(shield) Certified version ${pin}`,
        description: currentSpec === '' ? 'current choice' : undefined,
        detail: 'The exact version vLLM-Copilot was certified against. The safe answer.',
        spec: '',
      },
      {
        label: '$(rocket) Latest from npm (experimental)',
        description: currentSpec === 'latest' ? 'current choice' : undefined,
        detail:
          "dsh's semver is decorative: an uncertified release can change its config rows under vLLM-Copilot, and one newer than the certified build can refuse the plugin this build stages, which leaves the harness with no models.",
        spec: 'latest',
      },
      {
        label: '$(tag) An exact version…',
        detail: `Pin a specific release, e.g. to retest one vLLM-Copilot does not certify. Only ${pin} loads the plugin this build stages.`,
      },
    ]
    if (installed) {
      items.push({
        label: `$(tools) Repair ${installed} from scratch`,
        detail: 'Re-download the current version and restage the harness files. Sessions, profile choices, and settings are kept.',
        repair: true,
      })
    }
    const picked = await vscode.window.showQuickPick(items, {
      title: installed
        ? `DeepSeek Harness ${installed} is installed · running target: ${targetName(currentSpec)}`
        : 'Install the DeepSeek Harness (@deepseek-ai/dsh)',
      placeHolder: 'Which version should the harness run?',
      ignoreFocusOut: true,
    })
    if (!picked) return
    let spec = picked.spec
    if (spec === undefined && !picked.repair) {
      const typed = await vscode.window.showInputBox({
        title: `Exact @deepseek-ai/dsh version (the certified one is ${pin})`,
        value: pin,
        validateInput: (value) => (isSafeVersionSpec(value.trim()) ? undefined : `Enter "latest" or an exact version like ${pin}`),
        ignoreFocusOut: true,
      })
      if (typed === undefined) return
      spec = typed.trim()
    }
    // A repair keeps whatever version is targeted now; it only clears stamps.
    if (spec === undefined) spec = currentSpec
    const changed = !picked.repair && spec !== currentSpec
    if (bridge.supervisor.running || starting) {
      if (!changed && !picked.repair) {
        void vscode.window.showInformationMessage(`The harness already targets ${targetName(spec)}; nothing to do.`)
        return
      }
      // The settings write below schedules the drained restart in every
      // window (the owner executes it, borrowers log it). A repair writes no
      // setting at all, so it schedules that restart itself.
      if (changed) await cfg.update('dshVersion', spec, vscode.ConfigurationTarget.Global)
      rmSync(path.join(paths.runtime, INSTALL_STAMP_FILE), { force: true })
      if (picked.repair) {
        // The same stamp logic one level up: deleting a completion promise is
        // the only vocabulary the installers speak.
        rmSync(paths.coreVersion, { force: true })
        rmSync(paths.adapterStamp, { force: true })
        scheduleRestart('a repair cleared the install stamps under a running harness')
      }
      void vscode.window.showInformationMessage(
        bridge.supervisor.adopted
          ? `Harness update to ${targetName(spec)} chosen; the window that started the harness will drain and restage it.`
          : `Harness update to ${targetName(spec)} chosen; the running harness will drain and restage once its in-flight work lands.`,
      )
      render()
      return
    }
    if (changed) await cfg.update('dshVersion', spec, vscode.ConfigurationTarget.Global)
    if (changed || picked.repair) {
      rmSync(path.join(paths.runtime, INSTALL_STAMP_FILE), { force: true })
      if (picked.repair) {
        rmSync(paths.coreVersion, { force: true })
        rmSync(paths.adapterStamp, { force: true })
      }
    }
    // The tree the installer writes into is created here, not at activation: a
    // dormant vLLM-Copilot owns no harness folders. Under the start lock is the
    // first moment anything is written (acquireStartLock itself writes the lock
    // file into `vllmc`), so it is also the last moment they may appear.
    ensureBridgeDirs(paths)
    const held = await acquireStartLock({ lockFile: paths.startLock, pidFile: paths.pid, log: logger })
    if (held.kind === 'adopt') {
      void vscode.window.showInformationMessage('A harness started while you were choosing; its next restart picks up your choice.')
      render()
      return
    }
    if (held.kind === 'busy') {
      void vscode.window.showWarningMessage('Another editor window is still preparing the harness; start the install again once it reports.')
      return
    }
    try {
      const prepared = await withInstallProgress(() => bridge.prepare())
      // The download the user just asked for has landed: the pill, the ingest
      // timer and the sidebar rows all switch over on the stamp it wrote.
      syncInstalledState()
      void vscode.window
        .showInformationMessage(
          `DeepSeek Harness ${prepared.dshVersion} is installed and ready, not running. Start it from the pill whenever you like.`,
          'Start Harness',
        )
        .then((choice) => {
          if (choice === 'Start Harness') void guardedStart()
        })
    } catch (err) {
      logger.error(`harness install failed: ${(err as Error).message}`)
      void vscode.window
        .showErrorMessage(`DeepSeek Harness install failed: ${(err as Error).message}`, 'Show Log')
        .then((choice) => {
          if (choice === 'Show Log') void output?.show()
        })
    } finally {
      held.lock.release()
      syncInstalledState()
    }
  }

  /**
   * The URL for the three "show me the harness" commands, booting a stopped
   * harness when there is one to boot.
   *
   * The refusal when nothing is installed is the point of this function. Every
   * start path ends in `ensureDshRuntime`, which INSTALLS a missing runtime from
   * npm. The palette and the sidebar gate these commands on
   * `harness.installed || harness.running`, and that context key refreshes when a
   * window regains focus, so a second window nobody has looked at since another
   * window uninstalled still offers "Open Harness" - and running it would pull
   * back down the ~300 packages the user had just deleted. Opening is a look, not
   * an install.
   */
  async function openableHarnessUrl(): Promise<string | undefined> {
    if (bridge.supervisor.url) return bridge.supervisor.url
    // The model gate runs first, in this command's own name, because `open` IS
    // the pill's command in every state and its promise is that a click never
    // boots a corpse: a registry with nothing to run on gets the setup wizard,
    // not a version question and not a download.
    if (!(await ensureConfiguredModel('open'))) return undefined
    if (!isInstalled()) {
      void vscode.window
        .showInformationMessage('The DeepSeek Harness is not installed on this machine.', 'Install Harness')
        .then((choice) => {
          if (choice === 'Install Harness') void vscode.commands.executeCommand('vllm-copilot.harness.installOrUpdate')
        })
      return undefined
    }
    return guardedStart()
  }

  /**
   * Take the harness off the machine, never the bridge: paths.ts promises one
   * directory holds everything the harness owns, so uninstall is stop,
   * confirm, and one recursive delete. What SURVIVES is the promise the
   * confirmation makes out loud - the vLLM-Copilot registry, its usage
   * totals, and this extension's settings all live elsewhere by design.
   *
   * The report reads the folder, not the error code: a delete that took every
   * file and lost only the shell is the finished uninstall it is, never a
   * failure. The running harness stops on this window's word even when another
   * window started it - behind its own confirmation - because "stop it there"
   * is a dead end when "there" no longer exists.
   */
  async function uninstallHarness(): Promise<void> {
    if (starting) {
      void vscode.window.showWarningMessage('A harness start is in flight; let it finish (or stop it) before uninstalling.')
      return
    }
    // Nothing on disk to delete. A second window's palette keeps offering
    // Uninstall from a context key that predates another window's delete (the
    // same stale-key family that once pulled a deleted harness back down
    // through "Open"), and "Try Again" can land after the folder finally gave
    // way. Either way `deletableWithin` reads the missing folder exactly like
    // a planted junction, and screaming "something replaced that folder" at a
    // finished uninstall is a lie with a threat in it.
    if (!existsSync(paths.root)) {
      syncInstalledState()
      void vscode.window.showInformationMessage('The DeepSeek Harness is not installed on this machine; there is nothing to uninstall.')
      return
    }
    // Another window is installing or booting THIS home right now: a start lock
    // with a live, fresh holder is its signature. Taking the harness over, or
    // sweeping processes, under that window would kill its boot mid-flight and
    // then refuse to delete anything, so the honest refusal arrives before
    // either. `isStartLockHeld` is the same steal law `acquireStartLock`
    // follows: a dead holder or a lock past the cold-prepare budget names nobody
    // and is walked past.
    if (isStartLockHeld(paths.startLock)) {
      void vscode.window.showWarningMessage('Another editor window is installing or starting the harness; try the uninstall again once it reports. Nothing was deleted.')
      return
    }
    // A harness this window never spawned answers through the pid record long
    // before this window would adopt it, and Windows denies deleting files a
    // live process has open: force-deleting under it yields a half-deleted
    // tree nobody can finish removing. A booting harness has no URL to probe,
    // so a live pid counts even while the record still says `url: ''`.
    // The harness is taken over HERE, on this uninstall's own word: the
    // window that started it may have reloaded or died without running its
    // dispose, and "stop it there first" then sent the user to a window that
    // no longer exists - the dead end this refusal used to be. `Supervisor.stop()`
    // recognises exactly this takeover (a borrowing window may stop what it
    // adopted on an explicit request, and re-verifies the pid record first);
    // declining the modal below hands the harness straight back, untouched.
    let tookOver = false
    if (!bridge.supervisor.running) {
      const record = readPidRecord(paths.pid)
      if (record && (isProcessAlive(record.pid) || (await probeHarness(record.url)))) {
        try {
          bridge.supervisor.adopt(record)
          tookOver = true
        } catch {
          // This window owns a child that has only just exited; the holders
          // scan and the sweep below are its reapers, as before.
        }
      }
    }
    if (bridge.supervisor.running || bridge.supervisor.adopted) {
      const adopted = bridge.supervisor.adopted
      const active = bridge.activeRequests()
      const go = await vscode.window.showWarningMessage(
        `Uninstall the DeepSeek Harness?` +
          (adopted ? ' It runs in a window that is not this one, or was left running by one that has closed, and it stops here.' : '') +
          ` ${active ? `Its ${active} in-flight request(s) end with it.` : 'The running harness stops first.'}`,
        { modal: true },
        'Stop and continue',
      )
      if (go !== 'Stop and continue') {
        // A takeover made for this modal goes back the way it came: the
        // harness, its pid record and its detached servers all untouched.
        if (tookOver) bridge.supervisor.release()
        return
      }
      const result = await bridge.stop()
      if (!result.drained) {
        void vscode.window.showWarningMessage(`${result.remaining} in-flight harness request(s) were cut by the uninstall stop.`)
      }
      render()
      // Read the served-URL history and close the tabs while the record still
      // exists: a harness tab that outlives the delete is tomorrow's poisoned
      // restore, and the sweep is the only thing that knows these URLs.
      await sweepStaleTabs()
    }
    const pendingUsage = pendingUsageRecords()
    const confirm = await vscode.window.showWarningMessage(
      'Uninstall the DeepSeek Harness?',
      {
        modal: true,
        detail:
          `This deletes the harness runtime, its profile and every saved session` +
          `${pendingUsage ? `, plus ${pendingUsage} usage record(s) your dashboard has not received yet` : ''} from:\n${paths.root}\n\n` +
          'Workspace prompt recordings (.vllm/dsh-system-messages.json) and harness personality files live OUTSIDE this folder and survive the uninstall. ' +
          'Only recording files older versions left inside this folder go with it. ' +
          'Your vLLM-Copilot servers, models, and usage totals are untouched - vLLM-Copilot itself stays installed. ' +
          '"Install or Update Harness…" brings the harness back with fresh sessions.',
      },
      'Uninstall',
    )
    if (confirm !== 'Uninstall') return
    // Recursive delete only where the bytes are truly ours: a junction
    // planted at the harness home would hand rmSync whatever it points at.
    if (!deletableWithin(paths.root, path.dirname(paths.root))) {
      void vscode.window.showErrorMessage('Refusing to delete the harness home: it does not resolve inside vLLM-Copilot\'s storage directory. Something replaced that folder - look into it before deleting anything by hand.')
      return
    }
    // The pid record cannot say whether anything still runs in that folder. It
    // names one launcher, and it is deliberately cleared BEFORE the kill it
    // authorises, while dsh servers and session processes detach from that
    // launcher entirely - so a home can be full of live processes no record
    // mentions. The process table is the only witness, and naming what it finds
    // is what turns "permission denied" into a decision the user can make.
    const holders = await findHarnessProcesses(paths.root)
    // The image name rides along because a command-line match is a candidate and
    // not a verdict: anything started with this path in its arguments answers it.
    const label = (proc: { pid: number; name: string }): string => (proc.name ? `${proc.name} (pid ${proc.pid})` : `pid ${proc.pid}`)
    if (holders.length) {
      logger.info(`uninstall found processes naming that folder: ${holders.map(label).join(', ')}`)
      const go = await vscode.window.showWarningMessage(
        `${holders.length} process(es) name that folder in their command line: ${holders.map(label).join(', ')}. A harness launcher is usually among them, and so is any program merely started with that path in its arguments, so read the names before agreeing. Ending them is what lets the delete proceed.`,
        { modal: true },
        'End them and continue',
      )
      if (go !== 'End them and continue') return
    }
    // The same lock a start or an install takes, held across the delete. Holding
    // it here means no window can be mid-install or mid-boot while we delete,
    // which the pid record cannot promise: it names one launcher and says nothing
    // about the processes that detached from it. A prior partial uninstall (e.g.
    // "Try Again" after `removeChildren` deleted `vllmc` while `runtime` refused)
    // or an empty shell leaves `paths.root` without `paths.vllmc`, so ensure the
    // lock's parent exists before opening it; `removeTree` deletes it right after.
    mkdirSync(path.dirname(paths.startLock), { recursive: true })
    const held = await acquireStartLock({ lockFile: paths.startLock, pidFile: paths.pid, log: logger, waitMs: 15_000, isAdoptable: async () => true })
    if (held.kind === 'adopt') {
      void vscode.window.showWarningMessage('The DeepSeek Harness is running; stop it before uninstalling. Nothing was deleted.')
      return
    }
    if (held.kind === 'busy') {
      void vscode.window.showWarningMessage('Another editor window is installing or starting the harness; try the uninstall again once it reports. Nothing was deleted.')
      return
    }
    let freed = 0
    let failure: Error | undefined
    try {
      if (holders.length) {
        await sweepDetachedHarnesses(paths.root)
        logger.info(`ended the harness processes this window had no record of: ${holders.map(label).join(', ')}`)
      }
      await Promise.resolve(
        vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title: 'Uninstalling the DeepSeek Harness', cancellable: false },
          async (progress) => {
            // A 1.1 GB home is a hundred-thousand-file walk before the first
            // byte goes; a silent card across that stretch reads as a hang.
            progress.report({ message: 'measuring the folder' })
            freed = directorySize(paths.root)
            progress.report({ message: 'deleting' })
            try {
              await removeTree(paths.root, {
                // Private bytes first, the re-downloadable 1.1 GB package tree
                // last. Every child is attempted on every pass, so this is not what
                // makes the delete finish; it is what makes an uninstall that never
                // finishes, this window closed mid-walk, leave packages behind
                // instead of credentials, session transcripts, and uploads.
                prioritize: ['.credentials.yaml', 'sessions', 'attachments', 'storages', 'profiles'],
                onAttempt: (message) => progress.report({ message }),
              })
            } catch (err) {
              // Caught here, or the command runner turns it into VS Code's generic
              // "A system error occurred (EPERM …)" toast: no cause, no next step,
              // and not one line in the harness log. What is actually left is
              // judged from the folder afterwards, not from this error.
              failure = err as Error
            }
          },
        ),
      )
    } finally {
      held.lock.release()
    }
    // Whatever the delete achieved, the installed state on disk just changed.
    syncInstalledState()
    const done = `DeepSeek Harness uninstalled (${formatBytes(freed)} freed). vLLM-Copilot stays installed; "Install or Update Harness…" brings the harness back.`
    if (failure) {
      // What is ACTUALLY left, judged from the folder now rather than from the
      // error code. The failure mode this command keeps meeting on Windows is a
      // program standing in the folder: the child-by-child walk takes every
      // file first, the last delete is the one refused, and telling a person
      // their uninstall FAILED when every byte of the harness is gone sends
      // them to restart the editor over nothing - which is exactly what
      // happened, measured, on 2026-12-11.
      const stillThere = existsSync(paths.root)
      let left: string[] | undefined
      if (stillThere) {
        try {
          left = readdirSync(paths.root)
        } catch {
          /* contents unreadable: assume the failure is real */
        }
      }
      // The honest success reports first: gone is gone, and an empty shell
      // holds nothing of the user's - no credentials, no transcripts, no
      // uploads. Only the name is still on disk, and the next activation
      // deletes it (or the button below does, now).
      if (!stillThere) {
        logger.info(`uninstall: ${paths.root} is gone although the last delete attempt reported "${failure.message}"; nothing is left to delete`)
        void vscode.window.showInformationMessage(done)
        return
      }
      if (left !== undefined && left.length === 0) {
        logger.info(`uninstall emptied ${paths.root} (${formatBytes(freed)} freed); only the empty folder itself refused to go: ${failure.message}`)
        const choice = await vscode.window.showWarningMessage(
          `DeepSeek Harness uninstalled: every file under ${paths.root} is gone (${formatBytes(freed)} freed). ` +
            'Only the empty folder itself is left, and a program standing INSIDE it - a terminal or an Explorer window - is holding it; that holder never appears in the process scan and no delete succeeds while it stands. ' +
            'Close what is opened there and take the folder now, or leave it: the next editor start deletes it. Nothing of yours remains.',
          'Remove Empty Folder',
          'Show Log',
        )
        if (choice === 'Remove Empty Folder') {
          if (deletableWithin(paths.root, path.dirname(paths.root))) {
            try {
              rmSync(paths.root, { recursive: true, force: true })
              void vscode.window.showInformationMessage('The empty harness folder is gone.')
            } catch (err) {
              void vscode.window.showWarningMessage(`The empty folder is still held (${(err as Error).message}). The next editor start removes it.`)
            }
          }
        } else if (choice === 'Show Log') void output?.show()
        return
      }
      // A real failure: files are still inside. Name them, name the holders the
      // process table can see, and describe the holder it cannot.
      const survivors = left === undefined ? [] : left.slice(0, 8)
      const remaining = await findHarnessProcesses(paths.root)
      const inside =
        left === undefined
          ? ' The folder is there, but its contents cannot even be read.'
          : ` What is left in it: ${survivors.join(', ')}${survivors.length === 8 ? ', among others' : ''}.`
      logger.error(
        `uninstall could not delete ${paths.root}: ${failure.message}${inside}` +
          (remaining.length ? `; still naming that folder: ${remaining.map(label).join(', ')}` : '; nothing in the process table names that folder'),
      )
      const choice = await vscode.window.showErrorMessage(
        `DeepSeek Harness was NOT fully uninstalled; the folder is still at ${paths.root}.${inside} ` +
          (remaining.length
            ? `Still naming it in their command lines: ${remaining.map(label).join(', ')}.`
            : 'Nothing in the process table names that folder, which is not the same as nothing holding it: a program standing INSIDE the folder, a terminal or an Explorer window, blocks the delete and is invisible from here. Close anything opened in it and try again.'),
        'Try Again',
        'Show Log',
      )
      // Through the command, not a recursive call: a user who clicks "Try Again"
      // ten times must not stack ten uninstalls behind each other.
      if (choice === 'Try Again') void vscode.commands.executeCommand('vllm-copilot.harness.uninstall')
      else if (choice === 'Show Log') void output?.show()
      return
    }
    // Gone is gone: the pill hides, the ingest timer stops, the sidebar section
    // falls back to the pitch.
    void vscode.window.showInformationMessage(done)
  }

  // Ingestion runs on a timer rather than on a file watch: the outbox is a
  // directory the harness writes into from another process, and polling a
  // directory is portable in a way that reliable inotify events are not.
  // (`ingestTimer` / `ingesting` are declared above, next to `starting`.)
  async function ingestPass(): Promise<void> {
    if (ingesting) return
    ingesting = true
    try {
      const outcome = await bridge.ingest()
      if (outcome.accepted || outcome.duplicate || outcome.malformed) {
        logger.info(
          `usage ingest: ${outcome.accepted} new, ${outcome.duplicate} duplicate, ${outcome.preReset} before last reset` +
            `${outcome.malformed ? `, ${outcome.malformed} quarantined` : ''}` +
            `${outcome.rejected ? `, ${outcome.rejected} refused` : ''}` +
            `${outcome.deferred ? `, ${outcome.deferred} deferred` : ''}`,
        )
      }
    } catch (err) {
      logger.warn(`usage ingest pass failed: ${(err as Error).message}`)
    } finally {
      ingesting = false
      render()
    }
  }

  function armIngestTimer(): void {
    ingestTimer = setInterval(() => void ingestPass(), INGEST_INTERVAL_MS)
    ingestTimer.unref?.()
  }

  // Registered before anything can be armed or started: whatever this window
  // touched has to be let go when the extension deactivates.
  context.subscriptions.push({
    dispose: () => {
      if (ingestTimer) clearInterval(ingestTimer)
      if (pendingRestart) clearTimeout(pendingRestart)
      control?.close()
      embed?.close()
    },
  })

  /** What the status bar cannot hold: versions, handoff health, queue depth.
   *  Never a URL with its token and never a server id built from a hostname. */
  async function showReport(): Promise<void> {
    const info = bridge.preparedInfo
    const lines = [
      `Harness: ${bridge.supervisor.running ? 'running' : 'stopped'}`,
      `dsh version: ${info?.dshVersion ?? 'not prepared'}`,
      `vLLM-Copilot core: ${info?.coreVersion ?? 'not staged'}`,
      `snapshot version: ${info?.snapshotVersion ?? 'not written'}`,
      `privacy rows disabled: ${info?.rowsDisabled ?? 'unknown'}`,
      `in-flight requests: ${bridge.activeRequests()}`,
      `pending usage records: ${pendingUsageRecords()}`,
      `editor control channel: ${control?.url ? `listening on ${control.url}` : 'not started'}`,
      '',
      'Harness URL tokens and server ids are never shown here.',
    ]
    const choice = await vscode.window.showInformationMessage(lines.join('  \n'), 'Show Log')
    if (choice === 'Show Log') output?.show()
  }

  context.subscriptions.push(
    vscode.commands.registerCommand('vllm-copilot.harness.start', async () => {
      await guardedStart()
      render()
    }),
    vscode.commands.registerCommand('vllm-copilot.harness.stop', async () => {
      // Stop is the user's word on the matter: a restart the settings debounce
      // still had queued would resurrect the harness just brought down.
      if (pendingRestart) {
        clearTimeout(pendingRestart)
        pendingRestart = undefined
      }
      const result = await bridge.stop()
      if (!result.drained) {
        void vscode.window.showWarningMessage(`${result.remaining} in-flight harness request(s) were cut by this stop.`)
      }
      render()
      // The tab's server is gone by the user's own hand: close the tab too.
      sweepNow()
    }),
    vscode.commands.registerCommand('vllm-copilot.harness.restart', async () => {
      // Restarting a harness that is not running spawns one, which is the
      // start path by another name: hand it to guardedStart(), which owns
      // every gate in order (old bridge, the in-flight start, the model
      // offer, the prerequisites, the control channel, the error UI and the
      // installed-state sync). Re-listing them here is how the two drift.
      if (!bridge.supervisor.running) {
        await guardedStart()
        render()
        return
      }
      // A start (or restart) already in flight owns the lifecycle right now;
      // guardedStart's own law, obeyed here: join it, never race it.
      if (starting) return
      // The same setup step: a restart re-prepares from the registry, and a
      // raw snapshot complaint from inside the bridge is not an explanation.
      if (!(await ensureConfiguredModel('restart'))) return
      // The same prerequisite gate: a machine that lost its Node between
      // start and restart gets the named fix, not a failed restart toast.
      const missing = await missingPrereqs()
      if (missing.length) {
        announceMissingPrereqs(missing, 'restart')
        return
      }
      // Best effort, exactly as on the start path: without the control
      // channel the restarted harness simply never sees the editor tools.
      await ensureControl().catch((err: Error) => logger.warn(`editor control channel did not start: ${err.message}`))
      // Re-check after the awaits above: a Start or Restart that began while
      // we were checking prerequisites owns the lifecycle now.
      if (starting) return
      await restartUnderLock('by this restart')
      render()
      // A restart reissues port and token: the tab that was open on the old URL
      // is a corpse with a live-looking page.
      sweepNow()
    }),
    vscode.commands.registerCommand('vllm-copilot.harness.open', async () => {
      const url = await openableHarnessUrl()
      if (!url) return
      // The URL carries the UI's auth token, so it is opened programmatically
      // and never printed to a log or a notification a user might paste.
      await openHarnessUrl(url)
    }),
    vscode.commands.registerCommand('vllm-copilot.harness.openNewView', async () => {
      const url = await openableHarnessUrl()
      if (!url) return
      await openHarnessUrl(url, true)
    }),
    vscode.commands.registerCommand('vllm-copilot.harness.openInBrowser', async () => {
      const url = await openableHarnessUrl()
      if (!url) return
      render()
      await vscode.env.openExternal(vscode.Uri.parse(url))
    }),
    // Revive harness views the previous window session had open: tabs survive
    // reloads now; the session shown inside cannot, because no URL says which
    // one it was (upstream issues entry 3).
    vscode.window.registerWebviewPanelSerializer('vllm-copilot.harnessPanel', {
      deserializeWebviewPanel: async (panel) => adoptHarnessPanel(panel),
    }),
    vscode.commands.registerCommand('vllm-copilot.harness.showLogs', async () => {
      output?.show()
    }),
    vscode.commands.registerCommand('vllm-copilot.harness.report', () => showReport()),
    // Visible on purpose: if a stale harness tab ever eats the menus again
    // (ours or a restored one the sweep missed), this is the recovery button
    // a keyboard user can reach without a mouse menu, and the rail's handle
    // on the exact production path.
    vscode.commands.registerCommand('vllm-copilot.harness.sweepStaleTabs', async () => {
      await sweepStaleTabs()
    }),
    vscode.commands.registerCommand('vllm-copilot.harness.installOrUpdate', async () => {
      await installOrUpdateHarness()
    }),
    vscode.commands.registerCommand('vllm-copilot.harness.uninstall', async () => {
      await uninstallHarness()
    }),
    // The settings gear on the extension page does this; a keyboard user
    // reaches it through the palette instead of a mouse menu.
    vscode.commands.registerCommand('vllm-copilot.harness.openSettings', () =>
      void vscode.commands.executeCommand('workbench.action.openSettings', '@ext:system-sciences.vllm-copilot vllm-copilot.harness'),
    ),
    // The session-wide prompt controls - personality and recording - live with
    // the harness, not on the per-model form. They answer even while the
    // harness is uninstalled (files and settings only; nothing starts itself).
    ...registerHarnessPromptCommands({ context, paths, log: logger, isInstalled }),
    // The transcripts dsh's own menu can only archive: one janitor command,
    // destructive behind one modal, and silent until it is called. It gets the
    // ownership answer too - `running` is true exactly when THIS window spawned
    // or adopted the process, so it is the honest test for whether the stop the
    // janitor offers would do anything. A window that never took the harness
    // has to send the user to the one that did.
    ...registerHarnessSessionCommands({ paths, log: logger, canStopHere: () => bridge.supervisor.running }),
    // "Extra doors" (docs/harness.md law 8): the GitHub Copilot sign-in that
    // turns the always-enabled zero-route pi-ai adapter into a model source.
    ...registerCopilotCommands({
      paths,
      log: logger,
      isInstalled,
      // Offer the restart that applies the new provider row.
      onRowWritten: () => {
        const adopted = bridge.supervisor.adopted
        void vscode.window
          .showInformationMessage(
            'DeepSeek Harness: the GitHub Copilot provider row is saved, but patch-layer changes ' +
              (adopted
                ? 'cannot hot-apply; the window that started this harness can restart it.'
                : 'apply when the harness restarts.'),
            ...(adopted ? [] : ['Restart harness now']),
          )
          .then((choice) => {
            if (choice === 'Restart harness now') scheduleRestart('the GitHub Copilot provider row was added')
          })
      },
    }),
  )

  // Consent reconciliation, folder-existing only (dormant stays dormant -
  // nothing here creates a folder): the capture setting can flip while this
  // extension was inactive and a survivor harness - one this window only
  // adopts, never re-prepares - keeps recording by whatever marker its own
  // boot wrote. Re-assert the setting's truth at activation, before any
  // adoption or start can ride on the stale marker. A failed write, OFF
  // above all, is said out loud: claiming stopped while the pen still
  // writes is the exact lie this feature exists to never tell.
  if (existsSync(paths.vllmc)) {
    const wanted = readBridgeSettings().captureSystemMessages
    const consent = syncCaptureMarker(paths, wanted, logger)
    if (consent.error) {
      void vscode.window
        .showWarningMessage(
          `DeepSeek Harness: the recording consent marker could not be set to "${wanted ? 'on' : 'off'}" (${consent.error}). ` +
            'A running harness follows its previous marker until a write succeeds - check the recording state before trusting it.',
          'Show Log',
        )
        .then((choice) => {
          if (choice === 'Show Log') void output?.show()
        })
    }
  }

  // Starting is manual by default (`autoStart: "off"`): a harness the user did
  // not ask for never installs a runtime, opens a port, or pops a setup prompt.
  // When the user explicitly opts into `autoStart` ("start" or "open") on an
  // ALREADY-installed harness with a usable model, warm it up after a short
  // settle delay so it does not compete with workbench restore.
  if (isInstalled()) {
    void ingestPass()
    // Every open window of an installed harness belongs in the editor phonebook
    // from activation: a second window that never ran Start/Open (for example
    // working with DSH in an external browser, or opened before another window
    // started DSH) must still be visible when the spawning window closes so the
    // harness stays alive for it, and ready to answer editor tool calls.
    void ensureControl().catch((err: Error) => logger.warn(`editor control channel did not start: ${err.message}`))
  }
  syncInstalledState()

  let autoStartTimer: NodeJS.Timeout | undefined
  if (isInstalled()) {
    const autoStartMode = vscode.workspace.getConfiguration('vllm-copilot.harness').get<string>('autoStart', 'off')
    if (autoStartMode === 'start' || autoStartMode === 'open') {
      autoStartTimer = setTimeout(() => {
        autoStartTimer = undefined
        void (async () => {
          if (!isInstalled() || bridge.supervisor.running || starting) return
          try {
            const cfg = await getConfig()
            if (registryAdmission(cfg.servers, cfg.models).models.length === 0) {
              logger.info('harness auto-start skipped: no usable model configured')
              return
            }
            const url = await guardedStart()
            if (url && autoStartMode === 'open') await openHarnessUrl(url)
          } catch (err) {
            logger.error(`harness auto-start failed: ${(err as Error).message}`)
          }
        })()
      }, 3_000)
      autoStartTimer.unref?.()
    }
  }

  context.subscriptions.push({
    // Deactivate is best effort: it does not run at all when the host dies,
    // which is what the start-time reap of detached survivors is for.
    dispose: () => {
      if (autoStartTimer) {
        clearTimeout(autoStartTimer)
        autoStartTimer = undefined
      }
      // Tabs die with the session, unconditionally and first: a restored
      // fail-load browser view poisons the window's menus before any
      // extension can react (docs/harness-upstream-issues.md section 3), and menu
      // damage latches until a reload, so prevention is the only cure.
      void closeOwnEmbeddedTabs().catch(() => {})
      // A queued restart would resurrect a harness on a dead window's behalf.
      if (pendingRestart) {
        clearTimeout(pendingRestart)
        pendingRestart = undefined
      }
      // The phonebook entry goes first: this window can serve nothing any more,
      // and an entry that outlives its window is a route to a dead port that
      // still carries a token.
      unregisterEditorWindow(paths.editorsDir, windowId)
      // The harness is SHARED. Any other window still listed and alive is a
      // window with a live conversation in it, so this one leaves the process
      // running even when this window is the one that spawned it - shutting down
      // a window is not a shutdown order for somebody else's agent. Only the
      // last window out may end it, and only a window that holds the process
      // (spawned) or holds a live adoption can do anything at all.
      //
      // A phonebook this window cannot READ is not an empty phonebook: `otherWindows`
      // stays undefined, so an unreadable directory takes the same branch as a
      // crowd of windows. Guessing solitude from a failed `readdir` is how a
      // window that could not look kills everybody else's agent.
      let otherWindows: ReturnType<typeof listLiveEditorWindows> | undefined
      try {
        otherWindows = listLiveEditorWindows(paths.editorsDir, windowId)
      } catch (err) {
        logger.warn(`the editor phonebook could not be read while closing (${(err as Error).message}); leaving the harness running`)
      }
      if (otherWindows === undefined || otherWindows.length > 0) {
        bridge.supervisor.release()
        logger.info(
          otherWindows === undefined
            ? 'the harness stays running: this window could not tell whether another window is still using it'
            : `the harness stays running for ${otherWindows.length} other editor window(s)`,
        )
      } else if (bridge.supervisor.running || bridge.supervisor.adopted) {
        void bridge.supervisor.stop({ drainMs: SHUTDOWN_DRAIN_BUDGET_MS })
      } else {
        // Last window out, and this window never spawned or explicitly adopted
        // the harness (the spawning window closed earlier and handed off via
        // `release()`). Probe the recorded URL first so a stale record naming a
        // recycled pid never triggers a tree-kill on an unrelated process.
        const live = readPidRecord(paths.pid)
        if (live !== undefined && live.url && isProcessAlive(live.pid)) {
          void probeHarness(live.url).then((reachable) => {
            if (!reachable) return
            try {
              bridge.supervisor.adopt(live)
            } catch {
              return
            }
            void bridge.supervisor.stop({ drainMs: SHUTDOWN_DRAIN_BUDGET_MS })
          })
        }
      }
    },
  })
}
