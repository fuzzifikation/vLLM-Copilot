import * as vscode from 'vscode';

/**
 * The "DeepSeek Harness (Optional)" sidebar section: the entry point to the
 * harness that ships inside vLLM-Copilot.
 *
 * Not installed, the section shows the pitch, the install action, and the
 * pre-install prompt controls. Installed, the top level shows only the
 * state-relevant daily actions (stopped: Open + Start; running: Open, Another
 * View, Restart, Stop) followed by three collapsible groups so the sidebar
 * stays compact while keeping every contributed `vllm-copilot.harness.*`
 * command reachable from `Extension.packageJSON`.
 */

/** Alpha feedback lands on the issue tracker, not on a separate repository. */
const DSH_ISSUES_URL = 'https://github.com/fuzzifikation/vLLM-Copilot/issues';

/** Our own row inside the harness list: this command id opens the issue tracker. */
const FEEDBACK_COMMAND = 'vllm-copilot.dshFeedback';

/** Every harness command this extension contributes carries this prefix. */
const COMMAND_PREFIX = 'vllm-copilot.harness.';

/** Top-level lifecycle commands, filtered by live running state (matching package.json's palette `when` rules). */
const STOPPED_TOP_IDS = [
  'vllm-copilot.harness.open',
  'vllm-copilot.harness.openInBrowser',
  'vllm-copilot.harness.start',
  // Last of the daily rows, never above the lifecycle: it is the page a new user
  // reaches for when the harness works and they do not know what it can do.
  'vllm-copilot.harness.firstSteps',
] as const;

const RUNNING_TOP_IDS = [
  'vllm-copilot.harness.open',
  'vllm-copilot.harness.openNewView',
  'vllm-copilot.harness.openInBrowser',
  'vllm-copilot.harness.restart',
  'vllm-copilot.harness.stop',
  'vllm-copilot.harness.firstSteps',
] as const;

/** Top-level action pinned at the very bottom of the installed section for visibility. */
const BOTTOM_TOP_IDS = [
  'vllm-copilot.harness.addCopilotModels',
] as const;

const ALL_TOP_IDS = new Set<string>([...STOPPED_TOP_IDS, ...RUNNING_TOP_IDS, ...BOTTOM_TOP_IDS]);

interface GroupSpec {
  id: string;
  label: string;
  icon: string;
  commands: readonly string[];
}

/**
 * Collapsible groups below the daily lifecycle actions. Stable `id`s let VS Code
 * preserve expanded/collapsed state across running-state refreshes. Any future
 * `vllm-copilot.harness.*` command not listed here lands automatically in
 * Maintenance (above Uninstall), so no manifest command can silently vanish.
 */
const GROUPS: readonly GroupSpec[] = [
  {
    id: 'harness:group:prompts',
    label: 'Prompts',
    icon: 'sparkle',
    commands: [
      'vllm-copilot.harness.setPersonality',
      'vllm-copilot.harness.toggleRecording',
      'vllm-copilot.harness.openRecording',
    ],
  },
  {
    id: 'harness:group:diagnostics',
    label: 'Diagnostics',
    icon: 'pulse',
    commands: [
      'vllm-copilot.harness.showLogs',
      'vllm-copilot.harness.report',
      'vllm-copilot.harness.sweepStaleTabs',
      FEEDBACK_COMMAND,
    ],
  },
  {
    id: 'harness:group:maintenance',
    label: 'Maintenance',
    icon: 'tools',
    commands: [
      'vllm-copilot.harness.installOrUpdate',
      'vllm-copilot.harness.openSettings',
      // Sessions go before the whole home does: this is the one a user reaches
      // for when the harness sidebar will only ever archive.
      'vllm-copilot.harness.cleanSessions',
      'vllm-copilot.harness.uninstall',
    ],
  },
];

const MAINTENANCE_GROUP_ID = 'harness:group:maintenance';
const UNINSTALL_ID = 'vllm-copilot.harness.uninstall';
const INSTALL_OR_UPDATE_ID = 'vllm-copilot.harness.installOrUpdate';

/** Short sidebar labels (the manifest keeps full "Harness" titles for the Command Palette). */
const SIDEBAR_META: Record<string, { label?: string; description?: string; icon: string }> = {
  'vllm-copilot.harness.open': { label: 'Open Harness', icon: 'link-external' },
  'vllm-copilot.harness.openNewView': { label: 'Open Another View', icon: 'plus' },
  'vllm-copilot.harness.openInBrowser': { label: 'Open in Browser', icon: 'globe' },
  'vllm-copilot.harness.start': { label: 'Start', icon: 'play' },
  'vllm-copilot.harness.stop': { label: 'Stop', icon: 'debug-stop' },
  'vllm-copilot.harness.restart': { label: 'Restart', description: 'drains in-flight', icon: 'debug-restart' },
  'vllm-copilot.harness.setPersonality': { label: 'Set Personality\u2026', icon: 'person' },
  'vllm-copilot.harness.toggleRecording': { label: 'Toggle Prompt Recording', icon: 'record' },
  'vllm-copilot.harness.openRecording': { label: 'Open Recording', icon: 'output' },
  'vllm-copilot.harness.firstSteps': { label: 'First Steps', icon: 'rocket' },
  'vllm-copilot.harness.addCopilotModels': { label: 'Add GitHub Copilot Models\u2026', icon: 'github' },
  'vllm-copilot.harness.showLogs': { label: 'Show Logs', icon: 'output' },
  'vllm-copilot.harness.report': { label: 'Show Status', icon: 'report' },
  'vllm-copilot.harness.sweepStaleTabs': { label: 'Close Stale Browser Tabs', icon: 'close-all' },
  [FEEDBACK_COMMAND]: { label: 'Report an Issue', icon: 'comment-discussion' },
  'vllm-copilot.harness.installOrUpdate': { label: 'Install or Update\u2026', icon: 'cloud-download' },
  'vllm-copilot.harness.openSettings': { label: 'Settings', icon: 'gear' },
  'vllm-copilot.harness.cleanSessions': { label: 'Clean Sessions\u2026', icon: 'clear-all' },
  'vllm-copilot.harness.uninstall': { label: 'Uninstall', icon: 'trash' },
};

const PITCH = [
  'The DeepSeek Harness is an agent that works in its own window tab - inside VS Code or VSCodium - on the models you configured here.',
  'Your modes and parameters come along, the harness carries its own session-wide personality (Set Harness Personality…), and its usage lands in the same dashboard totals.',
  'It needs no Copilot. Your own servers do the thinking.',
].join('\n\n');

/**
 * What the install row promises: a probe, then one download. The probe names the
 * tools it needs and no version of them, so this sentence names no version
 * either (owner ruling 2026-12-17: never over-guard). The activation spec
 * compares this sentence against `dsh/dsh.json`, which is how a number that
 * drifted out of the gate would get caught still promising something.
 */
const INSTALL_TOOLTIP =
  'Checks that a model is configured and that Node.js, npm and pnpm are available, then downloads the DeepSeek Harness once into vLLM-Copilot\u2019s own directory. A few minutes the first time; later starts take seconds.';

interface ManifestCommand {
  id: string;
  title: string;
}

export class HarnessTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<vscode.TreeItem | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly subscriptions: vscode.Disposable[] = [];

  /**
   * @param extension this extension: its manifest is the row list.
   * @param isInstalled whether the harness runtime is on disk; the section is
   * the pitch until it is, the control panel after.
   * @param isRunning whether this window currently owns or borrows a live harness.
   * @param describeUpdate the description for the Install or Update row: what dsh
   * version is on disk against what this build certifies. Undefined when nothing is
   * installed, where the row is an install and has nothing to compare.
   */
  constructor(
    private readonly extension: vscode.Extension<unknown>,
    private readonly isInstalled: () => boolean,
    private readonly isRunning: () => boolean = () => false,
    private readonly describeUpdate: () => string | undefined = () => undefined,
  ) {
    // The feedback row sits among the harness rows, but an external link needs
    // env.openExternal and no shipped workbench command promises that for an
    // http URI. Not contributed to the palette on purpose - the sidebar row is
    // the only entry point it needs.
    this.subscriptions.push(
      vscode.commands.registerCommand(FEEDBACK_COMMAND, () => {
        void vscode.env.openExternal(vscode.Uri.parse(DSH_ISSUES_URL));
      })
    );
  }

  /** Re-render the section: installed or running state moved. */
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

  private readManifestCommands(): Map<string, ManifestCommand> {
    const byId = new Map<string, ManifestCommand>();
    const manifest: unknown[] = Array.isArray(this.extension.packageJSON?.contributes?.commands)
      ? this.extension.packageJSON.contributes.commands
      : [];
    for (const entry of manifest) {
      const id = (entry as { command?: unknown })?.command;
      if (typeof id !== 'string' || !id.startsWith(COMMAND_PREFIX)) continue;
      const rawTitle = (entry as { title?: unknown })?.title;
      const title = typeof rawTitle === 'string'
        ? rawTitle
        : typeof (rawTitle as { value?: unknown })?.value === 'string'
          ? (rawTitle as { value: string }).value
          : id;
      byId.set(id, { id, title });
    }
    byId.set(FEEDBACK_COMMAND, { id: FEEDBACK_COMMAND, title: 'Report an Issue' });
    return byId;
  }

  private buildActionItem(entry: ManifestCommand): vscode.TreeItem {
    const meta = SIDEBAR_META[entry.id];
    const row = new vscode.TreeItem(meta?.label ?? entry.title, vscode.TreeItemCollapsibleState.None);
    if (meta?.description) row.description = meta.description;
    if (entry.id === INSTALL_OR_UPDATE_ID) {
      // This row is the update affordance, so it carries the two versions the click
      // moves between. Every other row keeps its static label.
      const versions = this.describeUpdate();
      if (versions) row.description = versions;
    }
    row.iconPath = new vscode.ThemeIcon(meta?.icon ?? 'run');
    row.tooltip = new vscode.MarkdownString(
      entry.id === FEEDBACK_COMMAND
        ? `Opens \`${DSH_ISSUES_URL}\` - bugs, wishes and feedback.`
        : `${entry.title}\n\n\`${entry.id}\``
    );
    row.command = { command: entry.id, title: entry.title };
    return row;
  }

  getChildren(element?: vscode.TreeItem): vscode.TreeItem[] {
    if (element) {
      const group = GROUPS.find((g) => g.id === element.id);
      if (!group || !this.isInstalled()) return [];
      const byId = this.readManifestCommands();
      const ids = [...group.commands];
      if (group.id === MAINTENANCE_GROUP_ID) {
        // Any future manifest command not assigned to a group or top-level row
        // lands right above Uninstall so nothing contributed is ever lost.
        const assigned = new Set<string>([...ALL_TOP_IDS, ...GROUPS.flatMap((g) => g.commands)]);
        const extras = [...byId.keys()].filter((id) => !assigned.has(id));
        const uninstallAt = ids.indexOf(UNINSTALL_ID);
        if (uninstallAt >= 0) ids.splice(uninstallAt, 0, ...extras);
        else ids.push(...extras);
      }
      return ids
        .map((id) => byId.get(id))
        .filter((entry): entry is ManifestCommand => entry !== undefined)
        .map((entry) => this.buildActionItem(entry));
    }

    if (!this.isInstalled()) {
      const pitch = new vscode.TreeItem(
        'Run an agent on your own models',
        vscode.TreeItemCollapsibleState.None
      );
      pitch.iconPath = new vscode.ThemeIcon('rocket');
      pitch.tooltip = new vscode.MarkdownString(PITCH);

      const install = new vscode.TreeItem(
        'Install DeepSeek Harness\u2026',
        vscode.TreeItemCollapsibleState.None
      );
      install.iconPath = new vscode.ThemeIcon('cloud-download');
      install.tooltip = new vscode.MarkdownString(INSTALL_TOOLTIP);
      install.command = { command: 'vllm-copilot.harness.installOrUpdate', title: 'Install or Update Harness\u2026' };
      // The prompt controls answer before any install: a personality file is
      // just a file, and recording is just a setting until the harness exists
      // to write it into. They surface here so the session-prompt story is
      // findable before the runtime is, without starting or installing work.
      const promptRows: vscode.TreeItem[] = [
        ['vllm-copilot.harness.setPersonality', 'Set Harness Personality\u2026', 'person', 'Choose the session-wide harness personality: Default (upstream prompt untouched), one of the four bundled voices, or one of your own persona template files (a find/replace rules file stays supported as a dormant vllmc-only escape hatch). Voices and persona templates apply natively across every provider in the harness. Works before install.'],
        ['vllm-copilot.harness.toggleRecording', 'Toggle Harness Prompt Recording', 'record', 'Turn harness system-prompt recording on or off. Recordings stay on this machine; a running harness starts or stops recording with its next request, and OFF drops queued, not-yet-committed writes on the spot.'],
        ['vllm-copilot.harness.openRecording', 'Open Harness Recording', 'output', 'Open the newest prompt recording the harness wrote (nothing exists before a recording session).'],
      ].map(([command, label, icon, tooltip]) => {
        const row = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
        row.iconPath = new vscode.ThemeIcon(icon);
        row.tooltip = new vscode.MarkdownString(tooltip);
        row.command = { command, title: label };
        return row;
      });
      // The same page the installed sidebar offers, reachable before anything is
      // installed: it answers "what am I about to install" honestly, including
      // that web search stays off by design until the user turns it on.
      const firstStepsRow = (): vscode.TreeItem => {
        const row = new vscode.TreeItem('First Steps…', vscode.TreeItemCollapsibleState.None);
        row.iconPath = new vscode.ThemeIcon('rocket');
        row.tooltip = new vscode.MarkdownString(
          'What the harness is and where its privacy switches live, including how to turn web search on when you want it. Opens a Markdown page; installs nothing and starts nothing.',
        );
        row.command = { command: 'vllm-copilot.harness.firstSteps', title: 'Show Harness First Steps' };
        return row;
      };
      return [pitch, install, firstStepsRow(), ...promptRows];
    }

    const byId = this.readManifestCommands();
    const topIds = this.isRunning() ? RUNNING_TOP_IDS : STOPPED_TOP_IDS;
    const topRows = topIds
      .map((id) => byId.get(id))
      .filter((entry): entry is ManifestCommand => entry !== undefined)
      .map((entry) => this.buildActionItem(entry));

    const groupRows = GROUPS.map((group) => {
      const item = new vscode.TreeItem(group.label, vscode.TreeItemCollapsibleState.Collapsed);
      item.id = group.id;
      item.iconPath = new vscode.ThemeIcon(group.icon);
      return item;
    });

    const bottomRows = BOTTOM_TOP_IDS
      .map((id) => byId.get(id))
      .filter((entry): entry is ManifestCommand => entry !== undefined)
      .map((entry) => this.buildActionItem(entry));

    return [...topRows, ...groupRows, ...bottomRows];
  }
}
