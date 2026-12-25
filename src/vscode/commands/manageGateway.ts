import * as vscode from 'vscode';
import type { VllmChatModelProvider } from '../copilot/provider.js';
import type { ServerEntry } from '../../core/config/serverRegistry.js';
import { normalizeServerUrl } from '../../core/config/serverCore.js';
import { resolveEffectiveServerType, serverEntryProbeModel } from '../../core/backends/gatewayDetect.js';
import { pruneServerHeaders, readModels, readServers, writeServers } from '../state/configStore.js';
import { promptForServerAuth } from './serverAuth.js';

/**
 * Palette management for a `umixer` gateway entry.
 * Trigger: Command Palette → "vLLM-Copilot: Manage Gateway Server (umixer)".
 * A gateway has no Dashboard row by design — its backend cards carry the
 * telemetry — so this is the UI path to the entry that owns the URL, the
 * token, and the label the cards print. The palette entry is gated on the
 * `vllm-copilot.hasUmixerGateway` context key (hasGatewayContext.ts), so it
 * only appears while the registry actually holds a gateway; the in-command
 * "no gateway registered" message stays as the backstop for a command bound
 * from keybindings or the command palette during a registry edit.
 *
 * One quickpick per action, each branch mirroring the rule the Dashboard
 * context menu applies to a directly-connected server: rename sets
 * `displayName`, update auth replaces `requestHeaders`, move swaps array
 * neighbours, remove refuses while models reference the entry (and re-checks
 * after its confirm dialog). Every write re-reads at write time and matches
 * by id, so a settings edit made while a prompt was open can neither clobber
 * nor drop the wrong entry.
 */
export function registerManageGatewayServerCommand(
  _context: vscode.ExtensionContext,
  provider: VllmChatModelProvider,
  outputChannel: vscode.OutputChannel,
): vscode.Disposable {
  return vscode.commands.registerCommand('vllm-copilot.manageGatewayServer', async () => {
    // Session effective type (ONE-WEEK TEST SCAFFOLDING, docs/umixer-
    // rollout-switch.md): an untyped entry that self-describes as umixer is
    // managed like one. Stored types never probe.
    const servers = readServers();
    const gateways: ServerEntry[] = [];
    for (const entry of servers) {
      if ((await resolveEffectiveServerType(serverEntryProbeModel(entry), servers)) === 'umixer') {
        gateways.push(entry);
      }
    }
    if (gateways.length === 0) {
      vscode.window.showInformationMessage('No umixer gateway is registered (add one with "Add or Reconfigure Server/Model").');
      return;
    }
    const gw = gateways.length === 1
      ? gateways[0]
      : (await vscode.window.showQuickPick(
          gateways.map(g => ({
            label: g.displayName?.trim() || g.id,
            description: `${g.id} · ${normalizeServerUrl(g.serverUrl)}`,
            entry: g,
          })),
          { ignoreFocusOut: true, placeHolder: 'Which gateway?' },
        ))?.entry;
    if (!gw) return;

    const action = await vscode.window.showQuickPick(
      [
        { label: 'Rename', detail: 'Label shown on its backend cards', id: 'rename' as const },
        { label: 'Update Auth', detail: 'Replace the gateway token / headers', id: 'auth' as const },
        { label: 'Move Up', detail: 'Earlier in the server list', id: 'up' as const },
        { label: 'Move Down', detail: 'Later in the server list', id: 'down' as const },
        { label: 'Remove', detail: 'Refused while models reference it', id: 'remove' as const },
      ],
      { ignoreFocusOut: true, placeHolder: `Manage gateway "${gw.id}"` },
    );
    if (!action) return;

    /** Write `next` (computed from a FRESH read) and log; shared by all actions. */
    const commit = async (
      build: (current: ServerEntry[]) => ServerEntry[] | undefined,
      message: string,
    ): Promise<void> => {
      const current = readServers();
      if (!current.some(s => s.id === gw.id)) {
        vscode.window.showWarningMessage(`No registered server with id "${gw.id}".`);
        return;
      }
      const next = build(current);
      if (!next) return; // the build already reported (or the entry vanished)
      // Destructive writes re-check references AFTER the confirm dialog: a
      // concurrent Add flow may have pointed a model at this entry while the
      // modal was open (same guard Remove Server applies from the tree).
      if (action.id === 'remove' && readModels().some(m => m.server === gw.id)) {
        vscode.window.showWarningMessage(
          `Gateway "${gw.id}" gained model references while the dialog was open. Removal cancelled.`,
        );
        outputChannel.appendLine(`[WARN] Manage Gateway (remove) aborted for "${gw.id}" - newly referenced by a model.`);
        return;
      }
      try {
        await writeServers(next);
        // The 'remove' branch just dropped an entry; its credentials are dead with
        // it, and only a look across every settings layer can prove that.
        await pruneServerHeaders();
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        outputChannel.appendLine(`[ERROR] Manage Gateway (${action.id}) failed: ${why}`);
        vscode.window.showErrorMessage(`Could not write the server registry: ${why}`);
        return;
      }
      provider.clearCache();
      outputChannel.appendLine(`[INFO] Manage Gateway (${action.id}): ${message}`);
    };

    switch (action.id) {
      case 'rename': {
        const name = await vscode.window.showInputBox({
          ignoreFocusOut: true,
          title: 'Rename Gateway',
          prompt: `Display name for gateway "${gw.id}" — shown on its backend cards. Empty clears the name.`,
          value: gw.displayName ?? '',
        });
        if (name === undefined) return;
        const trimmed = name.trim();
        await commit(
          cur => cur.map(s => {
            if (s.id !== gw.id) return s;
            const e = { ...s };
            if (trimmed === '') delete e.displayName; else e.displayName = trimmed;
            return e;
          }),
          `display name set to "${trimmed || '(url)'}"`,
        );
        return;
      }
      case 'auth': {
        const collected = await promptForServerAuth({
          apiKeyTitle: `Gateway "${gw.id}" token`,
          apiKeyPrompt: 'Bearer token the gateway relays to its backends. Empty clears it.',
          apiKeyPlaceholder: 'paste the gateway token',
          headersTitle: `Gateway "${gw.id}" extra headers`,
          headersPrompt: 'Optional JSON headers beyond the bearer token (e.g. routing headers).',
          headersPlaceholder: '{"X-Some-Header":"value"}',
          promptForHeaders: true,
        });
        if (collected === undefined) return;
        await commit(
          cur => cur.map(s => (s.id === gw.id ? { ...s, requestHeaders: collected } : s)),
          `auth headers updated for "${gw.id}"`,
        );
        return;
      }
      case 'up':
      case 'down': {
        const delta = action.id === 'up' ? -1 : 1;
        // Bounds checked against a FRESH read inside commit(), same as the write.
        await commit(
          cur => {
            const idx = cur.findIndex(s => s.id === gw.id);
            if (idx + delta < 0 || idx + delta >= cur.length) {
              vscode.window.showInformationMessage(`Gateway "${gw.id}" is already at the ${delta < 0 ? 'top' : 'bottom'} of the list.`);
              return undefined;
            }
            const next = cur.slice();
            [next[idx], next[idx + delta]] = [next[idx + delta], next[idx]];
            return next;
          },
          `moved gateway "${gw.id}" ${delta < 0 ? 'up' : 'down'}`,
        );
        return;
      }
      case 'remove': {
        // Refuse while referenced — the same rule Remove Server enforces from
        // the tree: dropping the entry would strand every model pointing at it.
        const referencing = readModels().filter(m => m.server === gw.id);
        if (referencing.length > 0) {
          const names = referencing.map(m => m.displayName || m.id).join(', ');
          vscode.window.showWarningMessage(
            `Gateway "${gw.id}" is still used by ${referencing.length} model(s): ${names}. Remove those models first.`,
          );
          return;
        }
        const confirm = await vscode.window.showWarningMessage(
          `Remove gateway "${gw.id}" (${normalizeServerUrl(gw.serverUrl)})? Its backend cards disappear with it.`,
          { modal: true },
          'Remove',
          'Cancel',
        );
        if (confirm !== 'Remove') return;
        await commit(
          cur => cur.filter(s => s.id !== gw.id),
          `removed gateway "${gw.id}"`,
        );
        return;
      }
    }
  });
}
