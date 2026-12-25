import * as vscode from 'vscode';
import { VllmChatModelProvider } from './vscode/copilot/provider.js';
import { getConfig, validateConfig } from './vscode/state/config.js';
import { FileLogger, registerOpenLogFileCommand, registerClearLogFilesCommand } from './vscode/logging/logger.js';
import { registerAddServerModelCommand, registerAddServerCommand } from './vscode/commands/addServerFlow.js';
import { registerAutoConfigureModelCommand } from './vscode/commands/autoConfigureFlow.js';
import {
  registerConfigureUtilityModelCommand,
  ensureByokUtilityDefault,
  ensureAgentHostModelsEnabled,
} from './vscode/commands/byok.js';
import { setSessionManagerOutput } from './vscode/copilot/sessionManager.js';
import { syncBundledPersonalities, migratePersonalityPathRefs } from './vscode/state/personalityStore.js';
import { pruneServerHeaders, readServers, writeServers } from './vscode/state/configStore.js';
import { setHasGatewayContextKey } from './vscode/ui/hasGatewayContext.js';
import { dedupeServerIds } from './core/config/serverRegistry.js';
import { resetOpenRouterCaches } from './core/backends/openRouter.js';
import { registerSetPollIntervalCommand } from './vscode/ui/vllmMetrics.js';
import {
  registerUpdateServerAuthCommand,
  registerRenameServerCommand,
  registerMoveServerCommand,
  registerMoveServerStepCommands,
  registerRemoveServerCommand,
  registerRemoveModelCommand,
  registerResetUsageCommand,
  registerConfigureCostCommand,
} from './vscode/commands/commands.js';
import { registerManageGatewayServerCommand } from './vscode/commands/manageGateway.js';
import { registerCleanSessionsCommand } from './vscode/commands/cleanSessions.js';
import { registerTestAndRefreshModelsCommand } from './vscode/commands/testAndRefresh.js';
import { registerSetModelPersonalityCommand } from './vscode/commands/personality.js';
import { registerDiagnoseConnectionCommand } from './vscode/ui/diagnostics.js';
import { setExtensionVersion } from './vscode/ui/diagnostics.js';
import { initUsageStore } from './vscode/state/usageStore.js';
import { flushExternalUsageWrites, initExternalUsage, watchUsageResets } from './vscode/state/externalUsage.js';
import { maybeOfferOutputLengthMigration } from './vscode/migrations/outputLengthMigration.js';
import { maybeRunServerRegistryMigration } from './vscode/migrations/serverRegistryMigration.js';
import { maybeRunModelModeMigration } from './vscode/migrations/modelModeMigration.js';
import { maybeRunServerHeadersMigration } from './vscode/migrations/serverHeadersMigration.js';
import { DashboardTreeProvider, DashboardDndController, registerOpenDashboardWebCommand } from './vscode/ui/dashboard.js';
import { registerStatusBar } from './vscode/ui/statusBar.js';
import { ServerSettingsViewProvider } from './vscode/ui/serverSettingsView.js';
import { PrivacyTreeProvider } from './vscode/ui/privacyView.js';
import { registerOpenDeepDiveCommand } from './vscode/ui/deepDiveView.js';
import { registerOpenModelSelectorCommand } from './vscode/ui/modelSelectorView.js';
import { registerConfigSchemaTool } from './vscode/copilot/configSchemaTool.js';
import { activateHarness } from './vscode/harness/harness.js';

const VENDOR_ID = 'vllm-copilot';
let provider: VllmChatModelProvider | undefined;

// Output channel for extension logging
let outputChannel: vscode.OutputChannel;

// File logger for request/response logging
let fileLogger: FileLogger;

export async function activate(context: vscode.ExtensionContext) {
  try {
    outputChannel = vscode.window.createOutputChannel('vLLM-Copilot');
    context.subscriptions.push(outputChannel);

    // Always log the actual host location. The manifest selects workspace
    // placement, but a user can still force a local host with
    // `remote.extensionKind`; the mismatch guard below handles that case.
    const extKindLabel = context.extension.extensionKind === vscode.ExtensionKind.UI ? 'UI' : 'Workspace';
    outputChannel.appendLine(`[INFO] Extension host: remoteName="${vscode.env.remoteName ?? 'none'}", hostKind=${extKindLabel}`);

    // A workspace-only extension can be forced onto the local UI host. Refuse
    // the request path there rather than allowing it to probe the wrong machine.
    if (vscode.env.remoteName && context.extension.extensionKind === vscode.ExtensionKind.UI) {
      const remoteHost = vscode.env.remoteName;
      outputChannel.appendLine(`[WARN] Extension is running on the local UI host in a ${remoteHost} remote window.`);
      const helpAction = 'Show Me';
      vscode.window.showWarningMessage(
        `vLLM-Copilot is running on the local UI host in the ${remoteHost} remote window. Chat features will not work until it runs on the remote workspace host.`,
        helpAction,
        'Dismiss'
      ).then((choice) => {
        if (choice === helpAction) {
          outputChannel.appendLine(`[INFO] User triggered install flow for ${remoteHost} remote.`);
          // Open the Extensions view with the extension pre-searched. The VS Code
          // API can only install to the current host, so this helps the user find
          // the remote installation action.
          vscode.commands.executeCommand('workbench.extensions.search', 'System-Sciences.vllm-copilot');
          vscode.window.showInformationMessage(
            `Install vLLM-Copilot in ${remoteHost} if it is not already installed remotely, then reload the window.`,
            'Dismiss'
          );
        }
      });
    }

    // publisher/name changes.
    setExtensionVersion(context.extension.packageJSON.version);

    // Gate the Manage Gateway Server palette entry on the registry actually
    // holding a umixer entry (kept live by the config-change handler below).
    void setHasGatewayContextKey();

    // Wire output channel to sessionManager for logging
    setSessionManagerOutput(outputChannel, context.globalStorageUri.fsPath);

    // Initialize usage store (last request + cumulative token/cost tracking).
    // Must run before any request can complete so the persisted counters load
    // and the change event is live for the dashboard. Awaited: the load may
    // read the shared usage.json from disk before the first request records.
    context.subscriptions.push(await initUsageStore(context, outputChannel));

    // The handoff for usage that completed outside this extension's own
    // provider path (the DeepSeek Harness, in its own process). This extension
    // owns usage.json, so it also owns dedup and the reset barrier: a second
    // writer would have to reproduce the delta merge and get the races wrong.
    await initExternalUsage(context, {
      info: message => outputChannel.appendLine(message),
      warn: message => outputChannel.appendLine(`[WARN] ${message}`),
    });
    context.subscriptions.push(watchUsageResets());

    // Initialize file logger
    fileLogger = new FileLogger(context, outputChannel);
    context.subscriptions.push(fileLogger);

    // Enable file logging if setting is on
    const cfg = vscode.workspace.getConfiguration('vllm-copilot');
    const enableLogging = cfg.get<boolean>('enableFileLogging') ?? false;
    if (enableLogging) {
      fileLogger.init();
    }

    // React to setting changes at runtime (toggle logging without reload)
    context.subscriptions.push(
      vscode.workspace.onDidChangeConfiguration(e => {
        // Credentials ride with the registry they authenticate: a gateway is only
        // detectable behind its auth headers, so the header key counts as a
        // registry change for everything that reads the shape of what is configured.
        if (e.affectsConfiguration('vllm-copilot.servers') || e.affectsConfiguration('vllm-copilot.serverHeaders')) {
          void setHasGatewayContextKey();
        }
        if (e.affectsConfiguration('vllm-copilot.enableFileLogging')) {
          const enabled = vscode.workspace.getConfiguration('vllm-copilot').get<boolean>('enableFileLogging') ?? false;
          if (enabled && !fileLogger.isActive()) {
            fileLogger.init();
          } else if (!enabled && fileLogger.isActive()) {
            fileLogger.close().catch(() => { /* best-effort flush */ });
          }
        }
        if (e.affectsConfiguration('vllm-copilot.logBodyLimit')) {
          // The logger reads logBodyLimit at write time; apply a mid-session
          // change in place without rotating the active log file.
          const limit = vscode.workspace.getConfiguration('vllm-copilot').get<number>('logBodyLimit');
          fileLogger.setLogBodyLimit(typeof limit === 'number' ? limit : 4000);
        }
        // Auto-invalidate cached config on any vllm-copilot settings change
        if (e.affectsConfiguration('vllm-copilot')) {
          try {
            provider?.clearCache();
          } catch (err) {
            outputChannel.appendLine(`[ERROR] Config change handler: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        // Provider lists are display data tied to the configured servers and
        // models: flush the shared endpoints cache (values, in-flight dedup,
        // AND failure backoff) when they change, so an auth rotation, a
        // server edit, or a fixed URL serves a fresh provider dropdown on the
        // next view instead of a stale list for up to a 5-minute TTL. Every
        // write path (commands, webview, hand-edited settings.json) fires
        // this event, so this is the one choke point that covers them all.
        if (
          e.affectsConfiguration('vllm-copilot.servers')
          || e.affectsConfiguration('vllm-copilot.serverHeaders')
          || e.affectsConfiguration('vllm-copilot.models')
        ) {
          resetOpenRouterCaches();
        }
        // The first model can be added after activation. Re-run the idempotent
        // Agent Host bootstrap here so UI, auto-configure, and hand-edited
        // first-model flows all reach the same runtime path. The helper checks
        // that at least one effective model exists before writing settings.
        if (e.affectsConfiguration('vllm-copilot.models')) {
          ensureAgentHostModelsEnabled().catch(err => {
            outputChannel.appendLine(`[WARN] Failed to enable Agent Host model access: ${err instanceof Error ? err.message : String(err)}`);
          });
        }
      })
    );

    // Per-server credentials moved out of the synced registry into their own
    // `ignoreSync` setting. Runs BEFORE dedupe so an old in-entry copy is secured
    // and stripped while the raw user array is still what readServers() sees.
    // writeServers() splits any headers later migrations still carry, too.
    await maybeRunServerHeadersMigration(context, outputChannel);

    // Duplicate server ids are an extension-owned invariant: the extension
    // mints them (generateServerId), so a hand-edited collision is REPAIRED,
    // not tolerated. The first occurrence keeps its id (exactly what requests
    // already resolve to, so no model changes server); later duplicates get
    // counter suffixes and become visible and addressable instead of shadowed
    // dead config. Runs BEFORE the registry migration, whose connection-reuse
    // could otherwise bind a migrated model to a shadowed id. Models that
    // referenced the duplicate id are deliberately NOT repointed — which
    // entry they "meant" is unresolvable, and their resolution (first entry)
    // is unchanged by the rename. If the write is blocked, the first-wins
    // runtime rule still keeps every request honest until the settings heal.
    {
      const { servers: repairedServers, renames } = dedupeServerIds(readServers());
      if (renames.length > 0) {
        const list = renames.map(r => `"${r.from}" → "${r.to}"`).join(', ');
        outputChannel.appendLine(`[INFO] Server registry: duplicate ids repaired: ${list}.`);
        try {
          await writeServers(repairedServers);
          void vscode.window.showInformationMessage(
            `vLLM-Copilot: duplicate server ids found in settings - renamed so every entry stays usable: ${list}.`
          );
        } catch (err) {
          outputChannel.appendLine(
            `[ERROR] Server registry repair could not write the renamed ids - until settings.json is fixed, requests reach the FIRST entry of each duplicate id. ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }
    }

    // One-time, silent server registry migration: moves per-model server facts
    // into vllm-copilot.servers and rewrites models to { server } refs. Must
    // complete before the output-length offer below, which addresses models by
    // { id, server } — a ref that only exists after the rewrite.
    await maybeRunServerRegistryMigration(context, outputChannel);
    await maybeRunModelModeMigration(context, outputChannel);

    // Then drop what is provably dead: a key under an id no settings layer still
    // names is a live credential behind a deleted server, whatever deleted it.
    await pruneServerHeaders();

    // One-time activation summary
    const fullConfig = await getConfig();
    outputChannel.appendLine(`[INFO] vLLM-Copilot activated (${fullConfig.models.length} model(s) configured)`);

    // Seed and refresh the global personality folder from the shipped bundle.
    // Bundled filenames are extension-owned, so this fires whenever they are
    // missing or differ from the current install (fresh profile, extension
    // update) — without it, the folder could not be the single source the
    // pickers and stored paths point at.
    try {
      const { updated } = await syncBundledPersonalities(context);
      if (updated.length > 0) {
        outputChannel.appendLine(
          `[INFO] Seeded or refreshed ${updated.length} personality file(s) in global storage: ${updated.join(', ')}`
        );
      }
      // Then heal machine-bound references once, here, where a settings write
      // costs one config refresh instead of one per view render: a shipped
      // preset still stored as a PATH (old version, or carried over from
      // another OS) becomes the portable personality NAME, which every install
      // resolves to its own seeded copy.
      const migrated = await migratePersonalityPathRefs(context);
      if (migrated > 0) {
        outputChannel.appendLine(
          `[INFO] Rewrote ${migrated} model(s) from a machine-bound personality path to a portable personality name.`
        );
      }
    } catch (err) {
      outputChannel.appendLine(
        `[WARN] Personality preset sync/migration failed (non-fatal): ${err instanceof Error ? err.message : String(err)}`
      );
    }

    // Ensure BYOK utility model default is set so MCP servers + agent mode work
    // with vLLM models. This is idempotent — does nothing if already configured.
    if (fullConfig.models.length > 0) {
      ensureByokUtilityDefault().catch(err => {
        outputChannel.appendLine(`[WARN] Failed to set BYOK utility model default: ${err}`);
      });
      // Opt our models into Agent Host sessions (the 1.135 "Open in Agents"
      // window): chat.agentHost.byokModels.enabled + our own
      // extensions.supportAgentsWindow entry. Idempotent, respects explicit
      // user values, silently skipped on VS Code builds without these
      // settings. Takes effect after the agent host process restarts.
      ensureAgentHostModelsEnabled().catch(err => {
        outputChannel.appendLine(`[WARN] Failed to enable Agent Host model access: ${err}`);
      });
    }

    provider = new VllmChatModelProvider(context, outputChannel, fileLogger);
    const activeProvider = provider;
    context.subscriptions.push(activeProvider);
    context.subscriptions.push(
      vscode.lm.registerLanguageModelChatProvider(VENDOR_ID, activeProvider)
    );

    // Config validation runs AFTER provider registration and inside its own
    // try: it is a courtesy report on hand-edited settings, never a gate on
    // the extension's life. Running it before the provider existed meant one
    // thrower here reached activate()'s outer catch and left the session
    // extension-dead over one unquoted setting value.
    try {
      for (const w of validateConfig(fullConfig)) {
        outputChannel.appendLine(`[WARN] Config: ${w}`);
      }
    } catch (err) {
      outputChannel.appendLine(
        `[WARN] Config validation failed (non-fatal): ${err instanceof Error ? err.message : String(err)}`
      );
    }

    // One-time offer: give pre-1.35 model entries an Output length menu
    // (offline — preset match + the user's own max_tokens values only).
    // Fire-and-forget like the BYOK ensure above; failures land in the Output channel.
    maybeOfferOutputLengthMigration(context, outputChannel).catch(err => {
      outputChannel.appendLine(`[WARN] Output length migration offer failed: ${err}`);
    });

    // The update page is shipped but unhooked, by owner decision 2026-12-23:
    // this release announces itself in the changelog alone. To bring the page
    // back, call maybeShowUpdatePage(context) here as before (import included)
    // and send its rejection to the Output channel; the function reads its own
    // stamp from the page, so the release that re-hooks it is the release whose
    // page opens, once per user.

    // Expose the model-entry schema to Copilot Chat as an on-demand LM tool so
    // the user's AI can build valid vllm-copilot.models entries (server, params,
    // modelModes) instead of guessing. Served from the bundled schema file —
    // no workspace scaffolding required.
    context.subscriptions.push(
      registerConfigSchemaTool(context.extensionUri, outputChannel)
    );

    // The dashboard tree provider (native sidebar UI) is built before the
    // commands because Test & Refresh hands it a nudge: without it a gateway
    // entry with zero models keeps stale (or missing) backend cards after the
    // command drops the topology memo.
    const dashboardTree = new DashboardTreeProvider(context, outputChannel);
    context.subscriptions.push(dashboardTree);

    // Register all user-facing commands. Each returns a Disposable (see commands.ts
    // and the commands/ flow modules). Test & Refresh is the central workflow; Add Server &
    // Model is the entry-point wizard; the rest are utility/maintenance commands.
    context.subscriptions.push(
      registerTestAndRefreshModelsCommand(activeProvider, outputChannel, () => dashboardTree.refresh()),
      registerDiagnoseConnectionCommand(outputChannel),
      registerAddServerModelCommand(context, activeProvider, outputChannel),
      registerAddServerCommand(context, activeProvider, outputChannel),
      registerAutoConfigureModelCommand(context, activeProvider, outputChannel),
      registerConfigureUtilityModelCommand(outputChannel),
      registerOpenLogFileCommand(fileLogger),
      registerClearLogFilesCommand(fileLogger),
      registerCleanSessionsCommand(outputChannel),
      registerSetModelPersonalityCommand(context, activeProvider, outputChannel),
      registerUpdateServerAuthCommand(context, activeProvider, outputChannel),
      registerRenameServerCommand(context, activeProvider, outputChannel),
      registerMoveServerCommand(context, activeProvider, outputChannel),
      registerMoveServerStepCommands(context, activeProvider, outputChannel),
      registerRemoveServerCommand(context, activeProvider, outputChannel),
      registerManageGatewayServerCommand(context, activeProvider, outputChannel),
      registerRemoveModelCommand(context, activeProvider, outputChannel),
      registerOpenDashboardWebCommand(),
      registerResetUsageCommand(outputChannel),
      registerConfigureCostCommand(context, outputChannel),
      registerOpenDeepDiveCommand(context, outputChannel),
      registerOpenModelSelectorCommand(context, outputChannel),
      registerSetPollIntervalCommand(),
    );

    // Register dashboard tree view (native sidebar UI)
    const dashboardView = vscode.window.createTreeView('vllm-copilot.dashboard', {
      treeDataProvider: dashboardTree,
      dragAndDropController: new DashboardDndController(),
    });
    context.subscriptions.push(dashboardView);

    // Only poll when the sidebar is actually visible
    context.subscriptions.push(
      dashboardView.onDidChangeVisibility(e => {
        dashboardTree.setVisible(e.visible);
      }),
    );

    // The DeepSeek Harness section (third in the container, under Model Settings)
    // is contributed by the harness itself: harness.ts registers its tree view,
    // because its rows are the harness's own commands and its installed state.
    // Section order comes from `contributes.views` in package.json.

    // Last-request status bar chip: renders from the usage store on request
    // completion, never polls, hidden until the first run of the session.
    context.subscriptions.push(registerStatusBar());

    // Register server settings webview (collapsible section below dashboard)
    const serverSettingsView = new ServerSettingsViewProvider(context, outputChannel, () => activeProvider.clearCache());
    context.subscriptions.push(
      vscode.window.registerWebviewViewProvider('vllm-copilot.serverSettings', serverSettingsView)
    );

    // Privacy sidebar section (starts collapsed at the bottom of the V container):
    // passive status over VS Code egress flags, debug logging & recording, plus
    // one-click session cleanup and the on-demand "Where My Data Lives…" report.
    // Dormant at rest: reads settings + one stamp, walks disk only on click.
    //
    // Upgrade guard: VS Code's Restart Extensions (used on Marketplace/VSIX updates
    // without reloading the window) diffs `contributes.views` by extension ID only,
    // so a newly added view ID is absent from the renderer's ViewsRegistry until
    // Reload Window. Calling `createTreeView` anyway pops a red error toast
    // ("No view is registered with id: vllm-copilot.privacy"). `onViewDescriptorsAdded`
    // registers `<viewId>.focus` for every view the renderer actually knows, so
    // seeing `dashboard.focus` without `privacy.focus` positively identifies that
    // stale-renderer state (zero false positives on fresh loads or forks).
    let privacyTree: PrivacyTreeProvider | undefined;
    let privacyViewMissingInRenderer = false;
    try {
      const cmds = await vscode.commands.getCommands(true);
      privacyViewMissingInRenderer =
        cmds.includes('vllm-copilot.dashboard.focus') && !cmds.includes('vllm-copilot.privacy.focus');
    } catch {
      // Fall through and attempt normal registration.
    }
    if (privacyViewMissingInRenderer) {
      outputChannel.appendLine(
        '[INFO] Privacy sidebar view is pending a window reload (VS Code Restart Extensions does not register newly added views on upgrade).',
      );
      void vscode.window
        .showInformationMessage(
          'vLLM-Copilot updated: reload the window to show the new Privacy sidebar section.',
          'Reload Window',
        )
        .then(choice => {
          if (choice === 'Reload Window') {
            void vscode.commands.executeCommand('workbench.action.reloadWindow');
          }
        });
    } else {
      privacyTree = new PrivacyTreeProvider({
        storageDir: context.globalStorageUri.fsPath,
        // The install folder, because its `product.json` is what names the
        // settings an organization may force in this particular build.
        appRoot: vscode.env.appRoot,
      });
      context.subscriptions.push(
        privacyTree,
        vscode.window.createTreeView('vllm-copilot.privacy', { treeDataProvider: privacyTree }),
      );
    }

    // The DeepSeek Harness is an optional feature: its failure must not fail vLLM-Copilot.
    try {
      await activateHarness(context, { onInstalledChange: () => privacyTree?.refresh() });
    } catch (err) {
      outputChannel.appendLine(`[ERROR] DeepSeek Harness failed to activate: ${err instanceof Error ? err.message : String(err)}`);
    }
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    const reason = err instanceof Error && err.stack ? err.stack : detail;
    if (outputChannel) {
      outputChannel.appendLine(`[ERROR] Extension activation failed:\n${reason}`);
    } else {
      console.error(`[ERROR] Extension activation failed:\n${reason}`);
    }
    vscode.window.showErrorMessage(
      `vLLM-Copilot failed to activate: ${detail}.\n\nCheck Output → vLLM-Copilot for details.`,
      'Open Output'
    ).then(selection => {
      if (selection === 'Open Output') outputChannel.show();
    });
  }
}

export async function deactivate() {
  // Await so the write stream finishes flushing buffered log lines before VS Code
  // tears down the extension host. Fire-and-forget would drop the tail of the log.
  // Optional-chain: activation may have thrown before fileLogger was assigned.
  await fileLogger?.close();
  // Same law for the external-usage seen ids: an unwritten id is a forgotten
  // id, and a forgotten id double counts on the caller's next replay.
  await flushExternalUsageWrites();
}
