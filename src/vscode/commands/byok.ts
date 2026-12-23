import * as vscode from 'vscode';

/**
 * VS Code setting key for BYOK utility model default (introduced in 1.128).
 * Full path: chat.byokUtilityModelDefault
 * Section-scoped key (for use with getConfiguration('chat')): byokUtilityModelDefault
 */
const BYOK_UTILITY_MODEL_DEFAULT_SECTION_KEY = 'byokUtilityModelDefault';

/**
 * When set to 'mainAgent', VS Code will use the currently selected BYOK model
 * for both main chat and utility tasks (titles, commit messages, etc.).
 */
const MAIN_AGENT_BYOK_UTILITY_MODEL_DEFAULT = 'mainAgent';

/**
 * Ensure that `chat.byokUtilityModelDefault` is set to `'mainAgent'` so that
 * VS Code uses the selected BYOK model for utility flows (titles, commit
 * messages, intent detection). Without this, agent mode with MCP servers
 * (which triggers utility model resolution) fails with:
 * "No utility model is configured for 'copilot-utility-small' while the
 * selected main agent model is BYOK."
 *
 * This is idempotent — if already set, it does nothing.
 */
export async function ensureByokUtilityDefault(): Promise<void> {
  const chatConfig = vscode.workspace.getConfiguration('chat');
  const inspected = chatConfig.inspect(BYOK_UTILITY_MODEL_DEFAULT_SECTION_KEY);
  // The setting was introduced in VS Code 1.128. On older versions it is not a
  // registered configuration, so writing it throws "not a registered
  // configuration". A registered setting always reports a defaultValue; its
  // absence means this VS Code build doesn't know the setting — bail out.
  if (inspected?.defaultValue === undefined) return;
  // Only set if the user hasn't explicitly written it to settings.json.
  const hasExplicitValue =
    inspected.globalValue !== undefined ||
    inspected.workspaceValue !== undefined;
  if (!hasExplicitValue) {
    try {
      await chatConfig.update(
        BYOK_UTILITY_MODEL_DEFAULT_SECTION_KEY,
        MAIN_AGENT_BYOK_UTILITY_MODEL_DEFAULT,
        vscode.ConfigurationTarget.Global
      );
    } catch {
      // Not writable on this VS Code build — ignore (older versions).
    }
  }
}

/**
 * VS Code setting keys for the Agent Host (experimental). The "Open in Agents"
 * window runs Copilot-harness sessions in a separate Agent Host process that
 * does not see LanguageModelChatProvider models unless BYOK or extension
 * provider models are explicitly allowed:
 * - `chat.agentHost.byokModels.enabled` — exposes provider models to agent-host
 *   sessions (docs: "AI language models in VS Code", BYOK note). VS Code 1.146
 *   defaulted it to `true`, but the setting is tagged `experimental` with
 *   `experiment: { mode: 'startup' }`, so the default can move from a remote
 *   experiment without a release. The explicit write pins it. Kept on purpose.
 * - `extensions.supportAgentsWindow` — opt-in map deciding which extensions
 *   activate inside the Agents window (docs: "Use the Agents window"). Since
 *   1.137 an author can declare support instead, via `capabilities.agentsWindow.supported`
 *   in package.json (we do), and current supported builds load us through that
 *   declaration. The explicit map entry stays because user values outrank a
 *   manifest declaration and any product or experiment allowlist, so it keeps
 *   the opt-in stable if an experiment flips our declaration off. The package's
 *   VS Code floor is 1.140; builds before that are not supported.
 * Both keys are read at runtime only when the editor registers them. Current
 * VS Code versions synchronize BYOK model availability to a running Agent Host.
 */
const AGENT_HOST_BYOK_MODELS_SECTION_KEY = 'agentHost.byokModels.enabled';
const SUPPORT_AGENTS_WINDOW_SECTION_KEY = 'supportAgentsWindow';
/** Publisher-qualified id — must match package.json (publisher.name). */
const OUR_EXTENSION_ID = 'System-Sciences.vllm-copilot';

/**
 * Enable our models inside Agent Host sessions ("Open in Agents" window).
 *
 * The model-count guard belongs here because this helper runs at activation and
 * from the central models-setting change hook. Without at least one effective
 * model there is nothing to expose, and removal of the last model must not opt a
 * fresh profile into Agent Host support.
 *
 * Same rules as {@link ensureByokUtilityDefault}: unregistered setting on this
 * VS Code build → skip; the user has written an explicit value → respect it,
 * including an explicit `false` (that is an opt-out, not an oversight). For
 * `supportAgentsWindow` (a map), only OUR key is considered — other
 * extensions' entries are preserved, and only a missing entry is added.
 */
export async function ensureAgentHostModelsEnabled(): Promise<void> {
  const models = vscode.workspace.getConfiguration('vllm-copilot').get<unknown>('models');
  if (!Array.isArray(models) || models.length === 0) return;

  const chatConfig = vscode.workspace.getConfiguration('chat');
  const byokInspected = chatConfig.inspect(AGENT_HOST_BYOK_MODELS_SECTION_KEY);
  // Absent defaultValue = this VS Code build doesn't know the setting (pre-1.135).
  if (
    byokInspected?.defaultValue !== undefined &&
    byokInspected.globalValue === undefined &&
    byokInspected.workspaceValue === undefined
  ) {
    try {
      await chatConfig.update(
        AGENT_HOST_BYOK_MODELS_SECTION_KEY,
        true,
        vscode.ConfigurationTarget.Global
      );
    } catch {
      // Not writable on this VS Code build — ignore.
    }
  }

  const extConfig = vscode.workspace.getConfiguration('extensions');
  const windowInspected = extConfig.inspect(SUPPORT_AGENTS_WINDOW_SECTION_KEY);
  if (windowInspected?.defaultValue !== undefined) {
    const current =
      extConfig.get<Record<string, boolean>>(SUPPORT_AGENTS_WINDOW_SECTION_KEY) ?? {};
    if (current[OUR_EXTENSION_ID] === undefined) {
      try {
        await extConfig.update(
          SUPPORT_AGENTS_WINDOW_SECTION_KEY,
          { ...current, [OUR_EXTENSION_ID]: true },
          vscode.ConfigurationTarget.Global
        );
      } catch {
        // Not writable on this VS Code build — ignore.
      }
    }
  }
}

/**
 * Show the packaged guide once per PAGE revision, including first installs.
 *
 * UNHOOKED at activation since 1.40.12, by owner decision (see the note in
 * `src/extension.ts`), so a rent census reports this export as test-only
 * while the page stays shipped and stamped. Putting the one call back in
 * `activate()` is all it takes to resume; nothing here needs changing.
 *
 * The marker key comes from the `<!-- updatePage: X.Y.Z -->` stamp at the top of
 * `resources/update.md`, which names the release that page belongs to, not from
 * `package.json`. A page's news says "what shipped in X", so re-showing it after
 * a patch bump that changed nothing on the page would announce stale news as
 * what's new; rewriting the page is what brings it back, exactly once. Stamping
 * the page with the release it ships in reuses that release's existing marker,
 * so anyone who already saw it stays quiet through every later patch. A page
 * with no stamp falls back to the old per-version behavior.
 *
 * Commit the marker only after the preview command succeeds, so a window that
 * failed to open the page retries on the next start.
 */
export async function maybeShowUpdatePage(context: vscode.ExtensionContext): Promise<void> {
  const uri = vscode.Uri.joinPath(context.extensionUri, 'resources', 'update.md');
  const text = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8');
  // Value shape only: trailing prose on the stamp line is tolerated, a value
  // that does not start with a digit is not a stamp.
  const stamp = /<!--\s*updatePage:\s*([0-9][\w.+-]*)/.exec(text)?.[1]
    ?? context.extension.packageJSON.version;
  const flag = `vllmCopilot.updatePage.${stamp}`;
  if (context.globalState.get<boolean>(flag) === true) return;
  await vscode.commands.executeCommand('markdown.showPreview', uri, undefined, { locked: true });
  await context.globalState.update(flag, true);
}

/**
 * Register the "Configure Utility Model" command: choose between using the
 * main agent model, GitHub Copilot, or none for utility flows. Manual
 * counterpart to the auto-configuration above.
 */
export function registerConfigureUtilityModelCommand(
  output: vscode.OutputChannel
): vscode.Disposable {
  return vscode.commands.registerCommand('vllm-copilot.configureUtilityModel', async () => {
    const chatConfig = vscode.workspace.getConfiguration('chat');
    const current = chatConfig.get<string>(BYOK_UTILITY_MODEL_DEFAULT_SECTION_KEY);

    const pick = await vscode.window.showQuickPick(
      [
        {
          label: 'Main Agent Model',
          description: `Use the selected BYOK model for utility tasks (recommended)${current === MAIN_AGENT_BYOK_UTILITY_MODEL_DEFAULT ? ' ● Current' : ''}`,
          value: MAIN_AGENT_BYOK_UTILITY_MODEL_DEFAULT,
        },
        {
          label: 'GitHub Copilot',
          description: `Use Copilot's built-in utility models${current === 'copilot' ? ' ● Current' : ''}`,
          value: 'copilot',
        },
        {
          label: 'None',
          description: `No utility model (utility flows will fail with BYOK)${current === 'none' || !current ? ' ● Current' : ''}`,
          value: 'none',
        },
      ],
      {
        ignoreFocusOut: true,
        placeHolder: 'Select utility model behavior for BYOK models',
      }
    );

    if (!pick) return;

    await chatConfig.update(
      BYOK_UTILITY_MODEL_DEFAULT_SECTION_KEY,
      pick.value,
      vscode.ConfigurationTarget.Global
    );

    output.appendLine(`[INFO] BYOK utility model default set to '${pick.value}'`);
    vscode.window.showInformationMessage(
      `Utility model default: ${pick.label}`
    );
  });
}
