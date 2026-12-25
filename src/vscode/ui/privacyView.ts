/**
 * The "Privacy & Data" sidebar section: one flat, scannable answer to the two
 * questions a user actually asks — WHAT LEAVES THIS MACHINE, and WHAT IS KEPT
 * ON IT.
 *
 * The rulings this file exists to obey:
 *
 * - DORMANCY (ruling 5): activation of this view walks no disk and arms no
 *   timer. `getChildren` reads VS Code settings, ONE `existsSync` for the
 *   harness stamp, and — only when prompt recording is actually ON and a folder
 *   is open — one `.gitignore` read. Nothing here ever creates a folder, and the
 *   harness cleanup row does not exist at all while the harness is uninstalled:
 *   a section about the user's own machine must not make claims about data that
 *   was never created.
 * - NO SECRETS IN OUTPUT (ruling 9): no tooltip, picker row, toast or document
 *   in this file carries a key, a hostname, a URL or prompt text. `usage.json`
 *   is reported as "token totals and server URLs" with a SIZE; its bytes are
 *   never opened. The data map walks directories with `lstat` and prints counts
 *   and sizes only — a scan of somebody's storage is not a licence to quote it.
 * - READ-ONLY TOWARD OTHER PEOPLE'S SETTINGS: the egress flags belong to
 *   Microsoft and Copilot. This view points Settings at the exact key and stops
 *   there; it never writes one, because a privacy tool that flips switches
 *   behind your back is the thing it is warning you about.
 * - ONE WRITTEN FILE, ONE CLICK: `.gitignore`. The recording row may SAY the
 *   folder is committable as often as it likes; only the click on
 *   "Add .vllm/ to .gitignore" puts a line into a repository.
 *
 * The expensive half — "how many bytes, where exactly" — runs on demand inside
 * `Where My Data Lives…` under a progress notification, never on render.
 */
import * as vscode from 'vscode';
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { collectEgressReadings, EGRESS_SETTINGS, type EgressReading } from './diagnostics.js';
import { readServerHeadersRaw, userRegistryEntries } from '../state/configStore.js';
import { isHeaderMapShape } from '../../core/config/serverRegistry.js';
import {
  buildOrgPolicyReport,
  classifyScope,
  copilotManagedPaths,
  readCopilotManagedFile,
  readProductPolicies,
  type ExtensionPolicyDefinition,
  type KeyReading,
} from './orgPolicy.js';
import { addVllmToGitignore, checkVllmGitignore } from '../harness/gitignore.js';
import { bridgePaths } from '../harness/paths.js';
import { isDshRuntimeInstalled } from '../harness/runtime.js';
import { countFiles, formatBytes } from '../harness/disk.js';
import {
  scanHarnessAttachments,
  scanHarnessSessions,
  scanHarnessTemp,
} from '../harness/sessionStore.js';
import { HARNESS_RECORDING_FILENAME } from '../harness/snapshot.js';

/** Extension identity, spelled the way Settings' `@ext:` filter wants it. */
const EXTENSION_ID = 'system-sciences.vllm-copilot';

/**
 * Internal commands. Deliberately NOT contributed in package.json: like
 * `vllm-copilot.dshFeedback` in `harnessView.ts`, a row that only this view can
 * meaningfully reach stays out of the Command Palette, registered here and
 * disposed with the view.
 */
const EGRESS_COMMAND = 'vllm-copilot.privacy.inspectEgress';
const LOGGING_COMMAND = 'vllm-copilot.privacy.inspectLogging';
const RECORDING_COMMAND = 'vllm-copilot.privacy.inspectRecording';
const DATA_MAP_COMMAND = 'vllm-copilot.privacy.showDataMap';
const ORG_POLICY_COMMAND = 'vllm-copilot.privacy.showOrgPolicy';

/**
 * VS Code's own organization-policy machinery, run when present and never
 * assumed: a Copilot-less or third-party build ships neither, and the report
 * then states which of the two it managed to open. The sync command is the one
 * that asks GitHub for the policy of the signed-in account — so the network
 * half of this check is performed by the editor with its own session, and this
 * extension never holds, sends or sees a token.
 */
const ACCOUNT_POLICY_SYNC = 'workbench.action.syncAccountPolicy';
const POLICY_DIAGNOSTICS = 'workbench.action.showPolicyDiagnostics';

/** The workbench's own settings UI: the only writer of Microsoft's keys. */
const SETTINGS_COMMAND = 'workbench.action.openSettings';
const SETTINGS_FILTER = `@ext:${EXTENSION_ID}`;

/** Storage names this view reports on (readers, never owners). */
const PERSONALITIES_DIR = 'personalities';
const HARNESS_PERSONALITIES_DIR = 'harness-personalities';
const USAGE_FILE = 'usage.json';
const EXTERNAL_USAGE_FILE = 'external-usage.json';
const COPILOT_RECORDING_FILENAME = 'system-messages.json';
const VLLM_DIR = '.vllm';
/** `logger.ts` writes `vllm-copilot-<stamp>.log` and matches this same shape. */
const LOG_FILE = /^vllm-copilot-.*\.log$/;

/**
 * Sibling editor products that can hold their OWN copy of this extension's
 * storage. The list is only a name list: every path is derived from the
 * storageDir the editor handed us, so it resolves the same way on Windows
 * (`%APPDATA%/<Product>/User/globalStorage/<extId>`), macOS and Linux without
 * this file knowing what an `%APPDATA%` is.
 */
const SIBLING_PRODUCTS = ['Code', 'Code - Insiders', 'VSCodium', 'Code - OSS', 'Windsurf'] as const;

/**
 * Homes a REMOTE-facing install of the same extension keeps under the user's
 * own home directory — a Remote-SSH server and code-server each carry their own
 * `globalStorage`, which a window on this machine can see and no cleanup here
 * can reach. Same shape as the product probe: `<home-relative root>/User/
 * globalStorage/<extId>`.
 */
const HOME_STORAGE_HOMES: readonly { label: string; dir: readonly string[] }[] = [
  { label: 'VS Code Server (Remote-SSH)', dir: ['.vscode-server', 'data'] },
  { label: 'VS Code Insiders Server (Remote-SSH)', dir: ['.vscode-server-insiders', 'data'] },
  { label: 'code-server', dir: ['.local', 'share', 'code-server'] },
];

/** Every setting whose move must re-render the rows (ruling: no polling). */
const WATCHED_SETTINGS: readonly string[] = [
  'vllm-copilot.enableFileLogging',
  'vllm-copilot.systemMessageCapture',
  'vllm-copilot.harness.captureSystemMessages',
  ...EGRESS_SETTINGS.map(flag => flag.key),
];

// ── The data map ───────────────────────────────────────────────────────────

export interface PrivacyDataReportOptions {
  storageDir: string
  workspaceRoot?: string
  tempRoot?: string
  homeDir?: string
  /** Candidate sibling editor globalStorage dirs to probe read-only (defaults to standard Code / Code - Insiders / VSCodium paths). */
  siblingStorageDirs?: readonly { label: string; dir: string }[]
  egressReadings?: Record<string, EgressReading>
  fileLoggingOn?: boolean
  copilotCaptureOn?: boolean
  harnessCaptureOn?: boolean
}

/** Size of one regular file, or undefined when there is no such file to size.
 *  `lstat`, so a symlink is reported as not-a-file rather than followed. */
function sizeOfFile(file: string): number | undefined {
  try {
    const stat = lstatSync(file);
    return stat.isFile() ? stat.size : undefined;
  } catch {
    return undefined;
  }
}

/** Installed package trees never hold user content, and walking 90k+ files under
 *  `runtime/node_modules` would stall the extension host for seconds. */
const SKIP_PACKAGE_DIRS: ReadonlySet<string> = new Set(['runtime', 'node_modules', 'vendor']);

/**
 * Sibling installs of THIS extension on this machine, read-only.
 *
 * The layout is the whole derivation: `<productsRoot>/<Product>/User/
 * globalStorage/<extId>`, so three `dirname` steps off the storage directory
 * this editor handed us land on its own product folder and one more on the
 * folder all products share. Nothing is created, nothing is written, and the
 * install we are running in is skipped by identity rather than by name. The
 * home-derived candidates cover the server installs a desktop window can see
 * but never owns.
 */
export function discoverSiblingStorageDirs(
  storageDir: string,
  homeDir: string = homedir(),
): readonly { label: string; dir: string }[] {
  const extId = path.basename(storageDir);
  if (!extId) return [];
  const productDir = path.dirname(path.dirname(path.dirname(storageDir)));
  const productsRoot = path.dirname(productDir);
  const normPath = (p: string): string => {
    const resolved = path.resolve(p).replace(/[\\/]+$/, '');
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  const here = normPath(storageDir);
  const found: { label: string; dir: string }[] = [];
  const candidates: { label: string; dir: string }[] = [
    ...SIBLING_PRODUCTS.map(product => ({
      label: product,
      dir: path.join(productsRoot, product, 'User', 'globalStorage', extId),
    })),
    ...HOME_STORAGE_HOMES.map(home => ({
      label: home.label,
      dir: path.join(homeDir, ...home.dir, 'User', 'globalStorage', extId),
    })),
  ];
  for (const candidate of candidates) {
    if (normPath(candidate.dir) === here) continue;
    let isDir = false;
    try {
      isDir = lstatSync(candidate.dir).isDirectory();
    } catch {
      isDir = false;
    }
    if (isDir) found.push(candidate);
  }
  return found;
}

/**
 * One line per watched switch of the data map: its state, the environment variable
 * that arms it while its setting reads closed, and what leaves because of it. Sidebar
 * hovers are captions now (owner ruling 2026-12-25), so this line has one caller: the
 * full list a user reads on demand lives in `Where My Data Lives…`.
 */
function flagLine(key: string, on: boolean, note: string, armedBy?: string): string {
  const state = on ? (armedBy !== undefined ? `**ON** (armed by \`${armedBy}\`)` : '**ON**') : 'off';
  return `- \`${key}\`: ${state} — ${note}`;
}

/**
 * The data map as Markdown: counts, sizes and paths.
 *
 * 100 % read-only — no folder is created, no file is written, and no file is
 * opened for its CONTENTS. Secrets, hostnames and prompt text are absent by
 * construction rather than by scrubbing: this function never reads a byte of
 * file body, so it has nothing to leak (ruling 9).
 */
export function buildPrivacyDataReport(opts: PrivacyDataReportOptions): string {
  const paths = bridgePaths(opts.storageDir);
  const homeDir = opts.homeDir ?? homedir();
  const siblings = opts.siblingStorageDirs ?? discoverSiblingStorageDirs(opts.storageDir, homeDir);
  const out: string[] = [];

  out.push(
    '# Where My Data Lives',
    '',
    'Counted, not read: this scan asks files how big they are and never what is in them.',
    'It creates no folder, writes no file and deletes nothing, and no cleanup command in',
    'this extension reaches into another editor install or another user home.',
    '',
    '## Extension Storage',
    '',
    `\`${opts.storageDir}\``,
    '',
  );

  let logCount = 0;
  let logBytes = 0;
  try {
    for (const name of readdirSync(opts.storageDir)) {
      if (!LOG_FILE.test(name)) continue;
      const size = sizeOfFile(path.join(opts.storageDir, name));
      if (size === undefined) continue;
      logCount++;
      logBytes += size;
    }
  } catch {
    // unreadable or absent storage directory counts as no logs
  }
  out.push(
    `- **Debug log files** (\`vllm-copilot-*.log\`): ${logCount > 0 ? `${logCount} file(s), ${formatBytes(logBytes)}` : 'none'}`
      + ` — written only while *Debug File Logging* is ON, and they carry request bodies and raw headers.`,
  );
  for (const [file, note] of [
    [USAGE_FILE, 'token totals and the server URLs they were counted against; no prompt text.'],
    [EXTERNAL_USAGE_FILE, 'the same accounting for usage recorded outside this extension; no prompt text.'],
  ] as const) {
    const bytes = sizeOfFile(path.join(opts.storageDir, file));
    out.push(`- **\`${file}\`**: ${bytes === undefined ? 'absent' : formatBytes(bytes)} — ${note}`);
  }
  for (const [dir, note] of [
    [PERSONALITIES_DIR, 'your own prompt-replacement files; they survive a harness uninstall.'],
    [HARNESS_PERSONALITIES_DIR, 'your own harness personality files; they survive a harness uninstall.'],
  ] as const) {
    const counted = countFiles(path.join(opts.storageDir, dir));
    out.push(
      `- **\`${dir}/\`**: ${counted === undefined ? 'absent' : `${counted.files} file(s), ${formatBytes(counted.bytes)}`} — ${note}`,
    );
  }

  out.push('', '## DeepSeek Harness', '', `\`${paths.root}\``, '');
  if (!existsSync(paths.root)) {
    out.push('**Not installed** — there is no harness home on disk. Nothing was created to look for this.');
  } else {
    const sessions = scanHarnessSessions(paths.root);
    const attachments = scanHarnessAttachments(paths.root);
    const temp = scanHarnessTemp(paths.root, opts.tempRoot);
    const orphanBytes = sessions.orphanCaches.reduce((sum, cache) => sum + cache.bytes, 0);
    out.push(
      `- **Sessions**: ${sessions.sessionCount} transcript(s), ${sessions.subagentRunCount} of them subagent runs, in ${sessions.groups.length} project folder(s) — ${formatBytes(sessions.totalBytes)}`,
      `- **Orphan projection caches**: ${sessions.orphanCaches.length} file(s), ${formatBytes(orphanBytes)} — cached titles of sessions whose transcripts are already gone`,
      `- **Attachments**: ${attachments.fileCount} file(s), ${formatBytes(attachments.bytes)} — pasted images and uploaded files`,
      `- **OS temp scratch** (\`${temp.tempRoot}\`): ${temp.totalCount} item(s), ${formatBytes(temp.totalBytes)} — ${temp.workspaceChanges.length} workspace-change snapshot(s), ${temp.subprocessLogs.length} dead-process log dir(s), ${temp.orphanSpills.length} orphaned spill dir(s)`,
      '',
      `\`dsh.pid\`, \`snapshot.json\`, \`cordis.patch.yml\` and \`.credentials.yaml\` live inside this`,
      'folder. This report names those files; it never prints what is inside them.',
    );
  }

  out.push('', '## Current Workspace', '');
  const root = opts.workspaceRoot;
  if (!root) {
    out.push('No folder is open, so this window has no workspace recording to report.');
  } else {
    const copilot = sizeOfFile(path.join(root, VLLM_DIR, COPILOT_RECORDING_FILENAME));
    const harness = sizeOfFile(path.join(root, VLLM_DIR, HARNESS_RECORDING_FILENAME));
    const ignored = checkVllmGitignore(root);
    out.push(
      `\`${path.join(root, VLLM_DIR)}\``,
      '',
      `- **Copilot recording** (\`${COPILOT_RECORDING_FILENAME}\`): ${copilot === undefined ? 'absent' : formatBytes(copilot)}`,
      `- **Harness recording** (\`${HARNESS_RECORDING_FILENAME}\`): ${harness === undefined ? 'absent' : formatBytes(harness)}`,
      `- **\`.gitignore\`**: ${
        ignored === 'ignored'
          ? '`.vllm/` is ignored — untracked files here will not be staged (if already tracked in git, run `git rm -r --cached .vllm`).'
          : ignored === 'not-ignored'
            ? '**`.vllm/` is NOT ignored** — prompt text in this folder can be committed.'
            : 'this folder is not a git repository, so nothing here can be committed.'
      }`,
    );
  }

  out.push(
    '',
    '## Other Editor Installs & Homes on This Machine',
    '',
    'Checked read-only. Every cleanup command in this extension is scoped to the',
    'storage folder above, the harness home inside it, and this workspace\'s `.vllm/`.',
    '',
  );
  const standaloneHome = path.join(homeDir, '.dsh');
  const standalone = existsSync(standaloneHome) ? scanHarnessSessions(standaloneHome) : undefined;
  if (siblings.length === 0 && !standalone) {
    out.push('None found.');
  } else {
    for (const sibling of siblings) {
      const harnessHome = path.join(sibling.dir, path.basename(paths.root));
      const scanned = existsSync(harnessHome) ? scanHarnessSessions(harnessHome) : undefined;
      const userData = countFiles(sibling.dir, SKIP_PACKAGE_DIRS)?.bytes ?? 0;
      out.push(
        `- **${sibling.label}** — \`${sibling.dir}\`: `
          + (scanned
            ? `${scanned.sessionCount} session(s), ${formatBytes(scanned.totalBytes)} of transcripts`
            : 'no harness home here')
          + `, ${formatBytes(userData)} of user data (excluding runtime/node_modules)`,
      );
    }
    if (standalone) {
      const standaloneData = countFiles(standaloneHome, SKIP_PACKAGE_DIRS)?.bytes ?? 0;
      out.push(
        `- **Standalone \`~/.dsh\`** — \`${standaloneHome}\`: ${standalone.sessionCount} session(s), `
          + `${formatBytes(standalone.totalBytes)} of transcripts, ${formatBytes(standaloneData)} of user data`,
      );
    }
  }

  const readings = opts.egressReadings ?? {};
  out.push(
    '',
    '## Current Privacy Flags',
    '',
    'None of these keys is written by this extension; a VS Code experiment rollout can',
    'turn one on without anyone opening Settings. All but the last ship closed: the last',
    'is VS Code\'s own product telemetry, which ships open, and an environment variable',
    'can arm the OpenTelemetry pair with their settings still off.',
    '',
    ...EGRESS_SETTINGS.map(spec => flagLine(
      spec.key,
      readings[spec.key]?.open === true,
      spec.leaves,
      readings[spec.key]?.armedBy,
    )),
    flagLine(
      'vllm-copilot.enableFileLogging',
      opts.fileLoggingOn === true,
      opts.fileLoggingOn
        ? 'request bodies and raw headers (API keys included) are being written unredacted to `.log` files'
        : 'no `.log` file of request bodies or headers is being written',
    ),
    flagLine('vllm-copilot.systemMessageCapture', opts.copilotCaptureOn === true, 'Copilot records its system prompts into this workspace'),
    flagLine('vllm-copilot.harness.captureSystemMessages', opts.harnessCaptureOn === true, 'the harness records its system prompts into this workspace'),
    '',
    '---',
    '',
    'Counts, sizes and paths only — no file contents, keys, hostnames or prompt text',
    'appear in this document.',
  );
  return out.join('\n');
}

// ── The sidebar view ───────────────────────────────────────────────────────

export interface PrivacyViewDeps {
  storageDir: string
  /** The editor's own install folder. Its `product.json` is the only honest
   *  source for which settings an organization may force in THIS build. */
  appRoot: string
  isHarnessInstalled?: () => boolean
  tempRoot?: string
  homeDir?: string
  siblingStorageDirs?: readonly { label: string; dir: string }[]
}

/** One flat row: label, one-line state, icon, honest tooltip, optional action. */
function makeRow(
  label: string,
  description: string,
  icon: vscode.ThemeIcon,
  tooltip: string,
  command?: { command: string; title: string; arguments?: unknown[] },
): vscode.TreeItem {
  const row = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
  row.description = description;
  row.iconPath = icon;
  row.tooltip = new vscode.MarkdownString(tooltip);
  if (command) row.command = command;
  return row;
}

const PASS = (): vscode.ThemeIcon => new vscode.ThemeIcon('pass-filled', new vscode.ThemeColor('testing.iconPassed'));
const WARN = (): vscode.ThemeIcon => new vscode.ThemeIcon('warning', new vscode.ThemeColor('list.warningForeground'));

/** The first workspace folder, the same one every recording target resolves against. */
function workspaceRoot(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

export class PrivacyTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<vscode.TreeItem | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly subscriptions: vscode.Disposable[] = [];
  private readonly isHarnessInstalled: () => boolean;
  /** What the last check proved, for the row's one-line answer. `degraded` means
   *  the build's own policy list could not be read, which is a gap in the answer,
   *  not an all-clear. Cleared by any settings change: a policy landing rewrites
   *  effective values without ever touching a key this extension watches, and a
   *  stale verdict is the one thing a privacy row may not show. */
  private orgPolicy: { checked: number; aboveYou: number; undecidable: number; degraded: boolean } | undefined;

  constructor(private readonly deps: PrivacyViewDeps) {
    this.isHarnessInstalled = deps.isHarnessInstalled ?? (() => isDshRuntimeInstalled(bridgePaths(deps.storageDir).runtime));
    this.subscriptions.push(
      vscode.commands.registerCommand(EGRESS_COMMAND, () => this.guarded('Inspect Editor Egress Flags', () => this.inspectEgress())),
      vscode.commands.registerCommand(LOGGING_COMMAND, () => this.guarded('Open Debug File Logging settings', () => this.inspectLogging())),
      vscode.commands.registerCommand(RECORDING_COMMAND, () => this.guarded('Inspect Prompt Recording', () => this.inspectRecording())),
      vscode.commands.registerCommand(DATA_MAP_COMMAND, () => this.guarded('Where My Data Lives', () => this.showDataMap())),
      vscode.commands.registerCommand(ORG_POLICY_COMMAND, () => this.guarded('Organization Policy Check', () => this.showOrgPolicy())),
      // Render-on-change, never on a timer: these are the only keys a row reads.
      // A policy landing rewrites effective values without ever touching a key
      // this extension watches, so the cached verdict is stale after ANY change.
      // `affectsConfiguration('')` is NOT a wildcard: the extension host looks for
      // its changed-key list's marker right after the section, so an empty section
      // matches nothing and always answers false. The event firing at all is the
      // signal that something moved.
      vscode.workspace.onDidChangeConfiguration(event => {
        if (this.orgPolicy !== undefined) {
          this.orgPolicy = undefined;
          this.refresh();
          return;
        }
        if (WATCHED_SETTINGS.some(key => event.affectsConfiguration(key))) {
          this.refresh();
        }
      }),
      // Recording is per workspace folder, so a folder added or dropped moves
      // the `.gitignore` verdict as much as a setting flip does.
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.refresh()),
      // If the user edits `.gitignore` by hand instead of clicking our button,
      // clear (or raise) the recording warning on save — no file watcher needed.
      vscode.workspace.onDidSaveTextDocument(doc => {
        if (path.basename(doc.fileName) === '.gitignore') this.refresh();
      }),
    );
  }

  /** Contain unexpected I/O or host rejections from internal view rows cleanly. */
  private guarded(what: string, body: () => Promise<void>): Promise<void> {
    return body().catch(err => {
      const message = err instanceof Error ? err.message : String(err);
      void vscode.window.showErrorMessage(`vLLM-Copilot Privacy: ${what} failed: ${message}`);
    });
  }

  /** Called by `activateHarness` after an install or uninstall changes the stamp. */
  refresh(): void {
    this.changed.fire(undefined);
  }

  dispose(): void {
    for (const d of this.subscriptions) {
      d.dispose();
    }
    this.changed.dispose();
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  private fileLoggingOn(): boolean {
    return vscode.workspace.getConfiguration('vllm-copilot').get<boolean>('enableFileLogging', false) === true;
  }

  private captureFlags(): { copilot: boolean; harness: boolean } {
    return {
      copilot: vscode.workspace.getConfiguration('vllm-copilot').get<boolean>('systemMessageCapture', false) === true,
      harness: vscode.workspace.getConfiguration('vllm-copilot.harness').get<boolean>('captureSystemMessages', false) === true,
    };
  }

  /**
   * Rows, in the order a worried user reads them: what leaves, what is logged,
   * what is recorded, then what can be deleted, then where it all lives.
   *
   * Fast by construction (this runs on every expand and every refresh): settings
   * reads, one stamp probe, and a `.gitignore` read that happens ONLY while a
   * recording is actually on. No session scan, no size walk, no `directorySize`.
   */
  getChildren(element?: vscode.TreeItem): vscode.TreeItem[] {
    if (element) return [];

    const readings = collectEgressReadings();
    const doors = EGRESS_SETTINGS.filter(spec => spec.baseline === undefined);
    const openDoors = doors.filter(spec => readings[spec.key]?.open === true);
    const openBaseline = EGRESS_SETTINGS.filter(
      spec => spec.baseline !== undefined && readings[spec.key]?.open === true,
    );
    // A switch that ships open gets named in its own clause and never raises this
    // row's icon. A warning at the factory default is the one thing that trains a
    // reader to ignore the warning, and the icon has to stay rare to mean anything.
    const baselineClause = openBaseline
      .map(spec => ` · ${spec.baseline}: ${String(readings[spec.key]?.value)}`)
      .join('');
    // A caption, not a sentence (owner ruling 2026-12-25): the state decides which one
    // fact earns the space, and nothing else gets room. The per-key list sits where it
    // was always aimed, in the picker this row opens and in `Where My Data Lives…`. An
    // environment-armed door is the one state that names names HERE, because a Settings
    // search never finds a variable and this row is the only road to that door.
    const armedDoors = openDoors.filter(spec => readings[spec.key]?.armedBy !== undefined);
    const egressTooltip = armedDoors.length > 0
      ? `${armedDoors.map(spec => `\`${spec.key}\` ON via \`${readings[spec.key]?.armedBy}\``).join(' · ')} (no such setting in Settings)`
      : openDoors.length > 0
        ? `${openDoors.length} ${openDoors.length === 1 ? 'flag sends' : 'flags send'} chat content or keys beyond your servers`
        : openBaseline.length > 0
          ? `All ${doors.length} closed · VS Code's own telemetry ships open`
          : `All ${doors.length} closed · nothing leaves but your own servers`;
    const egressRow = makeRow(
      'Editor Egress Flags',
      (openDoors.length === 0 ? `All ${doors.length} off` : `${openDoors.length} ON — review`) + baselineClause,
      openDoors.length === 0 ? PASS() : WARN(),
      egressTooltip,
      { command: EGRESS_COMMAND, title: 'Inspect Editor Egress Flags' },
    );

    // Credentials and Settings Sync. What this row can state is a property of the
    // manifest, not of a running service: which of our settings the sync engine
    // omits by default, and whether old headers are still sitting in the registry
    // it does carry. What it can never state is whether sync is switched on — VS
    // Code gives an extension no way to see that — so this row does not light up
    // at strangers, and says what it means instead.
    const heldKeys = Object.entries(readServerHeadersRaw())
      .filter(([, headers]) => isHeaderMapShape(headers) && Object.keys(headers).length > 0)
      .length;
    const staleCopies = userRegistryEntries().filter(entry => entry.requestHeaders !== undefined).length;
    const syncRow = makeRow(
      'Synced Settings & Keys',
      staleCopies > 0
        ? (heldKeys === 0
            ? `${staleCopies} ${staleCopies === 1 ? 'server entry sits' : 'server entries sit'} in a synced setting`
            : `${heldKeys} held, ${staleCopies} still in a synced setting`)
        : heldKeys === 0
          ? 'no server credentials stored'
          : `${heldKeys} held, excluded from sync`,
      staleCopies > 0 ? WARN() : PASS(),
      staleCopies > 0
        ? `${staleCopies} ${staleCopies === 1 ? 'server entry holds' : 'server entries hold'} headers → uploaded by Sync (nothing sends them)`
        : heldKeys === 0
          ? 'No credentials stored · registry and models sync on purpose'
          : `${heldKeys} ${heldKeys === 1 ? 'credential' : 'credentials'} in \`vllm-copilot.serverHeaders\` · Sync omits it by declaration`,
      { command: SETTINGS_COMMAND, title: 'Show Server Credentials Setting', arguments: ['vllm-copilot.serverHeaders'] },
    );

    // The organization-policy row reads NOTHING, and that is the point: an org
    // policy check is a survey of other people's machinery, so it runs on the
    // click that asked for it and its answer is cached for the session.
    // Green means PROVEN clean, which this check only earns when every key has an
    // owner it can name. A proven override always warns, whatever else stays unknown;
    // an unreadable policy list, or keys a policy could be hiding behind, keep the
    // neutral icon. A shield that flashed green because nothing could be seen is the
    // exact failure mode this row exists to avoid.
    const policyIcon = this.orgPolicy === undefined
      ? new vscode.ThemeIcon('organization')
      : this.orgPolicy.aboveYou > 0
        ? WARN()
        : this.orgPolicy.degraded || this.orgPolicy.undecidable > 0
          ? new vscode.ThemeIcon('organization')
          : PASS();
    const policyRow = makeRow(
      'Show Policy Managed by Organization',
      this.orgPolicy === undefined
        ? 'not checked on this machine'
        : this.orgPolicy.aboveYou > 0
          ? `${this.orgPolicy.aboveYou} of ${this.orgPolicy.checked} are not yours`
          : this.orgPolicy.degraded
            ? 'this build declared no policy list to check'
            : this.orgPolicy.undecidable > 0
              ? `nothing provably overridden, ${this.orgPolicy.undecidable} not decidable`
              : `nothing provably overridden among ${this.orgPolicy.checked} keys`,
      policyIcon,
      'Which values are provably not yours · editor\'s own report, on click',
      { command: ORG_POLICY_COMMAND, title: 'Show Policy Managed by Organization' },
    );

    const fileLogging = this.fileLoggingOn();
    const loggingRow = makeRow(
      'Debug File Logging',
      fileLogging ? 'ON — logs prompts & API keys' : 'Off',
      fileLogging ? WARN() : PASS(),
      fileLogging
        ? 'Prompts + raw headers → `.log` files, unredacted'
        : 'No request log files being written',
      { command: LOGGING_COMMAND, title: 'Inspect Debug File Logging' },
    );

    const capture = this.captureFlags();
    const root = workspaceRoot();
    // The one deliberate disk read on this path, and only when it can matter:
    // a recording that is off cannot commit itself.
    const gitignoreStatus = (capture.copilot || capture.harness) && root
      ? checkVllmGitignore(root)
      : undefined;
    let recordingRow: vscode.TreeItem;
    if (!capture.copilot && !capture.harness) {
      recordingRow = makeRow(
        'Prompt Recording',
        'Off',
        PASS(),
        'No prompt text on disk in this workspace',
        { command: RECORDING_COMMAND, title: 'Inspect Prompt Recording' },
      );
    } else {
      const who = capture.copilot && capture.harness ? 'Copilot + Harness' : capture.copilot ? 'Copilot' : 'Harness';
      const exposed = gitignoreStatus === 'not-ignored';
      recordingRow = makeRow(
        'Prompt Recording',
        exposed ? `ON (${who}) — .vllm/ not in .gitignore!` : `ON (${who})`,
        WARN(),
        exposed
          ? '`.vllm/` NOT ignored → one `git add` commits your prompts'
          : gitignoreStatus === 'ignored'
            ? '`.vllm/` ignored by git · click for the recording switches'
            : 'Not a git repository · nothing here can be committed',
        { command: RECORDING_COMMAND, title: 'Inspect Prompt Recording' },
      );
    }

    const rows: vscode.TreeItem[] = [
      egressRow,
      syncRow,
      policyRow,
      loggingRow,
      recordingRow,
      makeRow(
        'Clean Copilot Sessions…',
        'Catalog, history & optional memory',
        new vscode.ThemeIcon('trash'),
        'Copilot history + catalog · memory only on opt-in',
        { command: 'vllm-copilot.cleanCopilotSessions', title: 'Clean Copilot Sessions' },
      ),
    ];
    // Ruling 5: an uninstalled harness has no sessions to clean, so the row does
    // not exist. No folder is created to find that out — one stamp probe answers.
    if (this.isHarnessInstalled()) {
      rows.push(makeRow(
        'Clean Harness Sessions…',
        'Transcripts, temp & recordings',
        new vscode.ThemeIcon('clear-all'),
        'Harness transcripts, titles, attachments, temp scratch · counts first',
        { command: 'vllm-copilot.harness.cleanSessions', title: 'Clean DeepSeek Harness Sessions…' },
      ));
    }
    rows.push(
      makeRow(
        'Clear Debug Log Files',
        'Remove saved .log files',
        new vscode.ThemeIcon('trash'),
        'Delete `vllm-copilot-*.log` · switch Debug File Logging off first',
        { command: 'vllm-copilot.clearLogFiles', title: 'Clear Log Files' },
      ),
      makeRow(
        'Where My Data Lives…',
        'Paths & sizes on this machine',
        new vscode.ThemeIcon('folder-opened'),
        'Every path, count and size · read-only, no file contents',
        { command: DATA_MAP_COMMAND, title: 'Where My Data Lives…' },
      ),
    );
    return rows;
  }

  /**
   * Every watched switch, the open ones first, each with what it hands over. Picking
   * one opens Settings on that exact key: this command can point, never write. The
   * environment-armed ones read ON here too, because the setting picker is where a
   * user goes looking for a door they cannot find in a settings file.
   */
  private async inspectEgress(): Promise<void> {
    const readings = collectEgressReadings();
    const ordered = [...EGRESS_SETTINGS].sort(
      (a, b) => Number(readings[b.key]?.open === true) - Number(readings[a.key]?.open === true),
    );
    const picked = await vscode.window.showQuickPick(
      ordered.map(spec => ({
        label: `${readings[spec.key]?.open === true ? '$(warning) ON' : '$(check) off'} \u2022 ${spec.key}`,
        description: readings[spec.key]?.armedBy !== undefined
          ? `${spec.leaves} (armed by $${readings[spec.key]?.armedBy})`
          : spec.leaves,
        key: spec.key,
      })),
      { placeHolder: 'Which egress flag should Settings show you? (nothing here changes it)', matchOnDescription: true },
    );
    if (!picked) return;
    await vscode.commands.executeCommand(SETTINGS_COMMAND, picked.key);
  }

  private async inspectLogging(): Promise<void> {
    await vscode.commands.executeCommand(SETTINGS_COMMAND, `${SETTINGS_FILTER} enableFileLogging`);
  }

  /**
   * The recording answer. Only a workspace whose recording can actually be
   * committed gets a picker, and its first row is the only write this view will
   * ever make — on the click that chose it.
   */
  private async inspectRecording(): Promise<void> {
    const root = workspaceRoot();
    const capture = this.captureFlags();
    const exposed = !!(root && (capture.copilot || capture.harness) && checkVllmGitignore(root) === 'not-ignored');
    if (!exposed || !root) {
      await vscode.commands.executeCommand(SETTINGS_COMMAND, `${SETTINGS_FILTER} capture`);
      return;
    }
    type Action = 'gitignore' | 'settings' | 'toggle';
    const items: (vscode.QuickPickItem & { action: Action })[] = [
      {
        label: '$(shield) Add .vllm/ to .gitignore',
        description: `Appends one line to ${path.join(root, '.gitignore')} — nothing else in your repository is touched`,
        action: 'gitignore',
      },
      {
        label: '$(gear) Open recording settings',
        description: 'Copilot\'s and the harness\'s capture switches, in Settings',
        action: 'settings',
      },
    ];
    if (this.isHarnessInstalled()) {
      items.push({
        label: '$(record) Toggle Harness Prompt Recording',
        description: 'Switch the harness recording on or off (setting + live consent marker)',
        action: 'toggle',
      });
    }
    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: '.vllm/ is not ignored by git — prompt text recorded here can be committed',
      matchOnDescription: true,
    });
    if (!picked) return;
    if (picked.action === 'settings') {
      await vscode.commands.executeCommand(SETTINGS_COMMAND, `${SETTINGS_FILTER} capture`);
      return;
    }
    if (picked.action === 'toggle') {
      await vscode.commands.executeCommand('vllm-copilot.harness.toggleRecording');
      return;
    }
    const result = addVllmToGitignore(root);
    this.refresh();
    if (result.status === 'added') {
      void vscode.window.showInformationMessage(`Added .vllm/ to ${result.path ?? path.join(root, '.gitignore')} — untracked recordings will not be staged (if already tracked, run git rm -r --cached .vllm).`);
    } else if (result.status === 'already-ignored') {
      void vscode.window.showInformationMessage('.vllm/ was already ignored — nothing was written.');
    } else if (result.status === 'not-a-git-repo') {
      void vscode.window.showInformationMessage('This workspace is not a git repository — nothing was written.');
    } else {
      void vscode.window.showErrorMessage(`Could not write .gitignore: ${result.error ?? 'unknown error'}`);
    }
  }

  private reportOptions(): PrivacyDataReportOptions {
    const capture = this.captureFlags();
    return {
      storageDir: this.deps.storageDir,
      workspaceRoot: workspaceRoot(),
      ...(this.deps.tempRoot !== undefined ? { tempRoot: this.deps.tempRoot } : {}),
      ...(this.deps.homeDir !== undefined ? { homeDir: this.deps.homeDir } : {}),
      ...(this.deps.siblingStorageDirs !== undefined
        ? { siblingStorageDirs: this.deps.siblingStorageDirs }
        : {}),
      egressReadings: collectEgressReadings(),
      fileLoggingOn: this.fileLoggingOn(),
      copilotCaptureOn: capture.copilot,
      harnessCaptureOn: capture.harness,
    };
  }

  /**
   * The only expensive read in this file, and it runs where it belongs: under a
   * progress notification, on the click that asked for it, into a read-only
   * untitled Markdown document.
   */
  private async showDataMap(): Promise<void> {
    const content = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: 'Measuring what is stored on this machine\u2026',
        cancellable: false,
      },
      async () => buildPrivacyDataReport(this.reportOptions()),
    );
    const doc = await vscode.workspace.openTextDocument({ language: 'markdown', content });
    await vscode.window.showTextDocument(doc, { preview: true });
  }

  /**
   * The organization-policy check. Everything in it runs on this click: the
   * editor's authoritative diagnostics, the product's own policy list, the
   * managed-settings files, and the scope comparison. It writes nothing.
   */
  private async showOrgPolicy(): Promise<void> {
    type Scope = 'machine' | 'account';
    const picked = await vscode.window.showQuickPick(
      [
        {
          label: '$(device-desktop) This machine only',
          description: 'settings, product.json and the managed files on disk — but the editor\'s own diagnostics still opens, and that does contact its services',
          scope: 'machine' as Scope,
        },
        {
          label: '$(cloud) Include my signed-in account',
          description: 'also asks the EDITOR to re-pull the policy GitHub holds for your account',
          scope: 'account' as Scope,
        },
      ],
      // The diagnostics tab opens either way, and that tab is the workbench doing
      // its own work: it queries its account providers and its agent host. Saying
      // so here is the difference between a consent question and a surprise.
      { placeHolder: 'How far should the policy check go? Both choices open the editor\'s own policy diagnostics, which contacts its services.' },
    );
    if (!picked) return;

    const content = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: 'Reading the policy of this editor\u2026',
        cancellable: false,
      },
      async () => {
        // Order is the point: the account re-pull happens BEFORE anything is
        // read, so what follows is the organization's current answer rather than
        // whatever the editor cached last week. The request is the workbench's
        // own, with its own session — this extension never holds a token.
        const account = picked.scope === 'account' ? await runPolicyCommand(ACCOUNT_POLICY_SYNC) : 'declined' as const;
        const diagnostics = await runPolicyCommand(POLICY_DIAGNOSTICS);

        const read = readProductPolicies(this.deps.appRoot);
        const config = vscode.workspace.getConfiguration();
        // `Object.entries` cannot repeat a key, so the only collision possible is an
        // egress key this build also declares as a policy: the policy reading wins,
        // because it carries the policy name the egress spec does not know.
        const declared = new Set<string>();
        const readings: KeyReading[] = read.definitions.map(definition => {
          declared.add(definition.key);
          return readKey(config, definition.key, definition.description, definition);
        });
        // The egress keys are the ones that move data, whether or not the build
        // declares them as policies — an org that forces one of those gets a
        // feature, not a setting.
        for (const spec of EGRESS_SETTINGS) {
          if (!declared.has(spec.key)) {
            readings.push(readKey(config, spec.key, spec.leaves));
          }
        }

        const managed = copilotManagedPaths(process.platform).map(readCopilotManagedFile);

        this.orgPolicy = {
          checked: readings.length,
          aboveYou: readings.filter(reading => reading.verdict === 'above-you').length,
          undecidable: readings.filter(reading => reading.verdict === 'unproven').length,
          degraded: read.error !== undefined || read.definitions.length === 0,
        };
        return buildOrgPolicyReport({
          editorVersion: vscode.version,
          ...(vscode.env.remoteName !== undefined ? { remoteName: vscode.env.remoteName } : {}),
          product: read.product,
          ...(read.error !== undefined ? { productError: read.error } : {}),
          ...(read.dropped > 0 ? { droppedPolicyEntries: read.dropped } : {}),
          readings,
          managed,
          platform: process.platform,
          account,
          diagnostics,
        });
      },
    );

    const doc = await vscode.workspace.openTextDocument({ language: 'markdown', content });
    await vscode.window.showTextDocument(doc, { preview: true });
    this.refresh();
  }
}

/**
 * Read one key's scope facts. `inspect()` is the only way to see the layers
 * separately: `get()` alone cannot tell a value you wrote from a value the editor
 * was made to run with. The workspace layers are kept as VALUES, not folded into a
 * boolean: a value matching no layer at all must not be blamed on whichever layer
 * happens to exist, and a workspace file - which a cloned repository brings with it
 * - is not the same accusation as an organization.
 */
function readKey(
  config: vscode.WorkspaceConfiguration,
  key: string,
  reason: string,
  policy?: ExtensionPolicyDefinition,
): KeyReading {
  const inspected = config.inspect(key);
  return classifyScope({
    key,
    reason,
    registered: inspected !== undefined,
    effective: config.get(key),
    defaultValue: inspected?.defaultValue,
    userValue: inspected?.globalValue,
    workspaceValue: inspected?.workspaceValue,
    workspaceFolderValue: inspected?.workspaceFolderValue,
    ...(policy !== undefined
      ? { policyName: policy.name, category: policy.category, minimumVersion: policy.minimumVersion }
      : {}),
  });
}

/** How a workbench command this build may not ship actually ended. */
type CommandOutcome = 'done' | 'unavailable' | 'failed';

/** Deadline for one workbench command. The account sync is a forced network
 *  refresh, so a progress notification may not demand that the user wait it out. */
const POLICY_COMMAND_TIMEOUT_MS = 8000;

/**
 * Run one workbench command another build may not ship, and report how it ended.
 * A command this build never registered is a fact about the build; one that rejects
 * or stalls is a fact about this run. `executeCommand` answers BOTH with a
 * rejection, and collapsing them is what let a report tell a user who chose the
 * account check that they had never asked for one.
 */
async function runPolicyCommand(command: string): Promise<CommandOutcome> {
  const registered = await vscode.commands.getCommands(true);
  if (!registered.includes(command)) {
    return 'unavailable';
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      vscode.commands.executeCommand(command),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('policy command timed out')), POLICY_COMMAND_TIMEOUT_MS);
      }),
    ]);
    return 'done';
  } catch {
    return 'failed';
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
