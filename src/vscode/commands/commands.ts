/**
 * Thin per-command registrations: server registry CRUD (auth, rename, move,
 * remove server/model), usage reset, and cost configuration. Each function
 * registers one `vllm-copilot.*` command and funnels settings writes through
 * `attemptWrite` so a rejected write never surfaces as the anonymous
 * "command failed" toast (CR-48).
 *
 * NOT a facade and no re-exports: every domain-owned command is imported by
 * `extension.ts` straight from its file (addServerFlow, autoConfigureFlow,
 * byok, testAndRefresh, personality, cleanSessions from `src/commands`;
 * diagnose from `ui/diagnostics`, deep-dive/selector/poll-interval from
 * `ui/*`, the log-file commands from `shared/logger`). The header used to
 * claim the opposite; nothing ever imported this file that way.
 */

import * as vscode from 'vscode';
import type { VllmChatModelProvider } from '../copilot/provider.js';
import { resolveConfigId, resolveVllmModelId, mergeAuthHeaders, findModelConfigIndex } from '../../core/config/config.js';
import { firstEntryById } from '../../core/config/serverRegistry.js';
import { patchModelConfig, pruneServerHeaders, readModels, readServers, writeModels, writeServers } from '../state/configStore.js';
import { promptForServerAuth } from './serverAuth.js';
import { refreshEngineHeaders } from '../ui/vllmMetrics.js';
import { updateDeepDiveTitle } from '../ui/deepDiveView.js';
import { resetUsage, getServersWithUsage } from '../state/usageStore.js';
import { normalizeServerUrl, sanitizeRequestHeaders, isOpenRouterUrl } from '../../core/config/serverCore.js';
import { storedHeadersMatch } from '../../core/config/serverRegistry.js';

/**
 * Run a settings write so a rejection never escapes as VS Code's anonymous
 * "command failed" notification (CR-48). The user gets a named error toast and
 * the Output channel gets the `[ERROR]` line — the same honesty vocabulary the
 * Add Server flow wrote for this exact failure (`reportEntryWriteFailure`).
 * `configStore` propagates write errors on purpose; every caller that then
 * reports success must funnel through here. Returns false when the write
 * failed — callers must stop and must NOT report success or clear caches.
 */
async function attemptWrite(
  outputChannel: vscode.OutputChannel,
  label: string,
  write: () => Promise<unknown>,
): Promise<boolean> {
  try {
    await write();
    return true;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    outputChannel.appendLine(`[ERROR] ${label}: settings write failed - ${detail}`);
    void vscode.window.showErrorMessage(
      `vLLM-Copilot: ${label} failed - settings unchanged. ${detail}`
    );
    return false;
  }
}

/**
 * Update auth (API key + request headers) for a server URL: every registry
 * ENTRY on that URL rotates together (ratified §5 scope - auth lives on the
 * registry entry, not on models; see the body comment).
 * Triggered from right-click context menu on a server node in the dashboard.
 */
export function registerUpdateServerAuthCommand(
  _context: vscode.ExtensionContext,
  _provider: VllmChatModelProvider,
  outputChannel: vscode.OutputChannel,
): vscode.Disposable {
  return vscode.commands.registerCommand('vllm-copilot.updateServerAuth', async (arg?: any, initialHeaders?: Record<string, string>) => {
    // VS Code passes the tree item for context menus; extract the server URL.
    const serverUrl = typeof arg === 'string' ? arg : arg?.serverUrl;
    if (!serverUrl) {
      vscode.window.showErrorMessage('Server URL not provided.');
      return;
    }

    // Auth lives on the server registry ENTRY now, not on models. The command
    // contract is still URL-addressed (tree items, the Add Server flow), and §5
    // keeps that scope URL-wide: every entry on this URL is a write target —
    // usually one, but two credential identities on the same URL both rotate
    // together, exactly as the pre-registry merge hit every model on the URL.
    const servers = readServers();
    const normalizedUrl = normalizeServerUrl(serverUrl);
    const targets = servers.filter(s => normalizeServerUrl(s.serverUrl) === normalizedUrl);
    if (targets.length === 0) {
      vscode.window.showWarningMessage(`No registered server found for ${serverUrl}. Add the server first.`);
      return;
    }

    // Step 1+2: API key + custom headers. If the caller (e.g. the OpenRouter Add
    // flow) already collected credentials, REUSE them — never re-prompt and
    // discard the first key. Otherwise prompt, provider-aware: OpenRouter
    // requires the key (chat bills per account), generic servers keep it optional.
    let combinedHeaders: Record<string, string>;
    if (initialHeaders && Object.keys(initialHeaders).length > 0) {
      combinedHeaders = sanitizeRequestHeaders(initialHeaders);
    } else {
      const collected = await promptForServerAuth({
        apiKeyTitle: `Update Auth for ${serverUrl} (1/2)`,
        apiKeyPrompt: isOpenRouterUrl(serverUrl)
          ? 'OpenRouter API key. Sent as "Authorization: Bearer <key>". Get one at https://openrouter.ai/keys. Required.'
          : '(optional) vLLM API key. Sent as "Authorization: Bearer <key>". Leave empty to keep the current value.',
        apiKeyPlaceholder: isOpenRouterUrl(serverUrl) ? 'sk-or-v1-...' : 'abc123... or leave empty to keep',
        requireApiKey: isOpenRouterUrl(serverUrl),
        headersTitle: `Update Auth for ${serverUrl} (2/2)`,
        headersPrompt: '(optional) Additional request headers (e.g. for proxy). JSON format or "Name": "Value". Leave empty to keep the current value.',
        headersPlaceholder: '{"CF-Access-Client-Id": "...", "CF-Access-Client-Secret": "..."}  or  "X-API-Key": "abc123"',
      });
      if (collected === undefined) {
        outputChannel.appendLine(`[INFO] Update Auth cancelled for ${serverUrl} - no credentials entered.`);
        return; // cancelled
      }
      combinedHeaders = sanitizeRequestHeaders(collected);
    }

    // Re-read AFTER the prompt: a settings edit made while it was open must
    // not be clobbered by a stale snapshot. MERGE the newly entered auth into
    // each target entry's existing requestHeaders — never replace wholesale, so
    // rotating only the key can't wipe custom proxy headers (and vice versa).
    // Fields left empty keep their current value (clearing is settings.json).
    const currentServers = readServers();
    // Re-resolve by URL (not the pre-prompt ids): an entry added while the
    // prompt was open belongs to this server too.
    const targetIdx = currentServers
      .map((s, i) => ({ s, i }))
      .filter(({ s }) => normalizeServerUrl(s.serverUrl) === normalizedUrl);
    if (targetIdx.length === 0) {
      const names = targets.map(t => t.id).join(', ');
      vscode.window.showWarningMessage(`Server "${names}" is no longer registered. Nothing updated.`);
      return;
    }
    const updatedServers = currentServers.slice();
    const transitions: Array<{ id: string; to: Record<string, string> }> = [];
    for (const { i } of targetIdx) {
      const current = currentServers[i];
      // Sanitize BOTH sides of the MERGE. Stored headers come from hand-editable
      // settings and may carry blocked names or a second spelling (`authorization`
      // next to the `Authorization` this prompt produces). Merging raw would persist
      // both spellings and send a doubled auth header. Sanitizing the merge result
      // makes the freshly entered value win the collision (last occurrence wins).
      // The WRITE GATE, though, compares against the RAW entry: the sanitized
      // baseline collapses a stored duplicate before the merge even sees it, so
      // re-entering the still-current key reported "no changes" and left the
      // superseded secret in settings.json (see storedHeadersMatch).
      const rawHeaders = current.requestHeaders;
      const existingHeaders = sanitizeRequestHeaders(rawHeaders ?? {});
      const merged = mergeAuthHeaders(existingHeaders, combinedHeaders) ?? existingHeaders;
      const nextHeaders = sanitizeRequestHeaders(merged);
      if (!storedHeadersMatch(rawHeaders, nextHeaders)) {
        updatedServers[i] = { ...current, requestHeaders: nextHeaders };
        transitions.push({ id: current.id, to: nextHeaders });
      }
    }
    if (transitions.length === 0) {
      outputChannel.appendLine(`[INFO] Update Auth: no changes for ${serverUrl} - fields left empty keep their current values.`);
      vscode.window.showInformationMessage(`No auth changes for ${serverUrl}. Enter a new key or headers to update.`);
      return;
    }

    if (!(await attemptWrite(outputChannel, 'Update Auth', () => writeServers(updatedServers)))) return;
    _provider.clearCache();
    // Push the new headers to the metrics engines so an open deep-dive uses
    // fresh auth. Update-if-present only: Update Auth must not create a
    // zero-subscriber engine (an engine only exists when a dashboard/deep-dive
    // is subscribed). Engines are keyed by entry id, so a header rotation can
    // never orphan a poller — the engine keeps its key and just gets new headers.
    for (const t of transitions) {
      refreshEngineHeaders(t.id, t.to);
    }
    const ids = targetIdx.map(({ s }) => `"${s.id}"`).join(', ');
    outputChannel.appendLine(`[INFO] Updated auth for server ${serverUrl} (entries ${ids}).`);
    vscode.window.showInformationMessage(`Updated auth for ${serverUrl}.`);
  });
}

/**
 * Rename a server for display: writes `displayName` on exactly ONE registry
 * entry — the one the user addressed. Entry id is the identity everywhere
 * else (Dashboard node, Deep-Dive, Remove Server, backend dropdown) and
 * rename is no exception: two entries sharing a URL (two OpenRouter keys,
 * two gateway tenants) each carry their own label. Every backend is
 * renamable, relays included — one rule for every entry, no special cases.
 * Triggered from the context menu on a server node; tree items carry
 * `serverId`. Bare-URL programmatic calls address the first entry on that
 * URL (and the log names the entry). Empty input clears the name (the URL
 * is shown again).
 */
export function registerRenameServerCommand(
  _context: vscode.ExtensionContext,
  provider: VllmChatModelProvider,
  outputChannel: vscode.OutputChannel,
): vscode.Disposable {
  return vscode.commands.registerCommand('vllm-copilot.renameServer', async (arg?: any) => {
    // VS Code passes the tree item for context menus. The entry id it carries
    // is the address; a bare URL string (programmatic call) falls back to the
    // first entry on that normalized URL.
    const serverUrl = typeof arg === 'string' ? arg : arg?.serverUrl;
    const serverId =
      typeof arg === 'object' && typeof arg?.serverId === 'string' ? arg.serverId : undefined;
    if (!serverUrl && !serverId) {
      vscode.window.showErrorMessage('Server URL not provided.');
      return;
    }

    const servers = readServers();
    const addressed = serverId
      ? servers.find(s => s.id === serverId)
      : servers.find(s => normalizeServerUrl(s.serverUrl) === normalizeServerUrl(serverUrl ?? ''));
    if (!addressed) {
      // Stale tree item / programmatic call with a wrong address: fail loudly,
      // never silently rename nothing.
      vscode.window.showWarningMessage(`No registered server found for ${serverId ?? serverUrl}.`);
      return;
    }
    const targetUrl = normalizeServerUrl(addressed.serverUrl);

    // Pre-prompt read serves ONLY the input prefill — the authoritative read
    // happens after the await below, so a settings edit made while the prompt
    // is open is never clobbered by a stale snapshot (same pattern as Update
    // Auth, which also reads after its prompts).
    const current = addressed.displayName?.trim() ?? '';

    const name = await vscode.window.showInputBox({
      ignoreFocusOut: true,
      title: 'Rename Server',
      prompt: `Display name for server "${addressed.id}" (${targetUrl}) in the vLLM Dashboard. Empty clears the name.`,
      placeHolder: 'e.g. IT Server for GLM5.2',
      value: current,
    });
    if (name === undefined) {
      outputChannel.appendLine(`[INFO] Rename Server cancelled for "${addressed.id}".`);
      return; // cancelled
    }

    // Re-read AFTER the prompt: the registry may have changed while it was
    // open; only the addressed entry is written. Empty/whitespace CLEARS by
    // deleting the key — this write path bypasses entry sanitization, so
    // persisting '' would be a bug. Untouched entries keep their object
    // identity (an unchanged registry produces no churn).
    const existingServers = readServers();
    const index = existingServers.findIndex(s => s.id === addressed.id);
    if (index === -1) {
      // Distinct from no-op: the entry vanished mid-prompt — a stale tree
      // item must not look like a successful rename.
      vscode.window.showWarningMessage(`No registered server found for "${addressed.id}".`);
      return;
    }
    const trimmedName = name.trim();
    const entry = existingServers[index];
    if ((entry.displayName ?? '') === trimmedName) {
      vscode.window.showInformationMessage(`No changes for server "${addressed.id}".`);
      return;
    }
    const next = { ...entry };
    if (trimmedName === '') delete next.displayName;
    else next.displayName = trimmedName;
    const nextServers = existingServers.map((s, i) => (i === index ? next : s));

    if (!(await attemptWrite(outputChannel, 'Rename Server', () => writeServers(nextServers)))) return;
    provider.clearCache();
    // Retitle this entry's open Deep-Dive panel immediately — without this it
    // keeps the old label until closed and reopened.
    updateDeepDiveTitle(addressed.id, trimmedName || undefined);
    if (trimmedName) {
      outputChannel.appendLine(`[INFO] Renamed server "${addressed.id}" (${targetUrl}) to "${trimmedName}".`);
      vscode.window.showInformationMessage(`Server "${addressed.id}" renamed to "${trimmedName}".`);
    } else {
      outputChannel.appendLine(`[INFO] Cleared display name for server "${addressed.id}" (${targetUrl}).`);
      vscode.window.showInformationMessage(`Display name cleared, showing the URL again.`);
    }
  });
}

/**
 * Reorder a server registry entry inside the `servers` array. No new property
 * is born: the array order IS the display order — the Dashboard and Server
 * Settings iterate `servers[]` in settings order (first-entry-wins per id,
 * same rule as the runtime resolver), so reordering the array moves the rows.
 * Called by the Dashboard's drag-and-drop controller with the dragged entry id
 * and the id of the row it was dropped on (`undefined` = empty tree space =
 * move to the bottom). The dragged entry lands ON the row it was dropped on:
 * splice at the target's ORIGINAL index — after removing the dragged entry
 * that inserts below the target on a downward drag and above it on an upward
 * one, which is exactly "the row under the cursor". The tree repaints itself
 * via `onDidChangeConfiguration`, no manual refresh needed.
 */
export function registerMoveServerCommand(
  _context: vscode.ExtensionContext,
  provider: VllmChatModelProvider,
  outputChannel: vscode.OutputChannel,
): vscode.Disposable {
  return vscode.commands.registerCommand('vllm-copilot.moveServer', async (draggedId: string, targetId?: string) => {
    // No argument type-guarding: the command is suppressed from the Command
    // Palette (`commandPalette: when:false`), has no menu, and its only
    // invoker is the dashboard drop handler, which already requires a
    // non-empty string id and passes `ServerTreeItem.serverId` (string) as
    // the target. The source/target EXISTENCE checks below stay - those are
    // live races (another window edited the registry), not type paranoia.
    // Fresh read at drop time; both ids address the FIRST entry with that id,
    // the same first-entry-wins rule the resolver and the dashboard use.
    const servers = readServers();
    const sourceIdx = servers.findIndex(s => s.id === draggedId);
    if (sourceIdx === -1) {
      vscode.window.showWarningMessage(`No registered server with id "${draggedId}".`);
      return;
    }
    const targetIdx = targetId === undefined
      ? servers.length - 1
      : servers.findIndex(s => s.id === targetId);
    if (targetIdx === -1) {
      // Stale tree node under the cursor (another window edited the registry):
      // fail loudly, never silently reorder nothing.
      vscode.window.showWarningMessage(`No registered server with id "${targetId}".`);
      return;
    }
    if (sourceIdx === targetIdx) return; // dropped on its own row - a no-op, not a write

    const next = servers.slice();
    const [entry] = next.splice(sourceIdx, 1);
    next.splice(targetIdx, 0, entry);

    if (!(await attemptWrite(outputChannel, 'Move Server', () => writeServers(next)))) return;
    provider.clearCache();
    outputChannel.appendLine(`[INFO] Moved server "${draggedId}" to position ${targetIdx + 1}.`);
  });
}

/**
 * One-step server reordering for the Dashboard's inline hover buttons
 * (▲▼ per server row). Same law as {@link registerMoveServerCommand}: the
 * `servers[]` array order IS the display order, so a neighbour swap in the
 * array moves the row, and the config-change listener repaints both UIs.
 *
 * TWO separate argument-free commands, deliberately: menu contribution
 * `arguments` never reach tree-item commands (the tree forwards its own
 * context argument and drops the contribution's - the defect that made the
 * first Move Up/Down menu a silent no-op), so the direction is baked into
 * the command identity instead of smuggled through an argument.
 */
export function registerMoveServerStepCommands(
  _context: vscode.ExtensionContext,
  provider: VllmChatModelProvider,
  outputChannel: vscode.OutputChannel,
): vscode.Disposable {
  const step = async (arg: any, delta: 1 | -1): Promise<void> => {
    // VS Code forwards the tree item (context) as the first argument; every
    // server node carries its registry `serverId`.
    const serverId = typeof arg === 'object' ? arg?.serverId : undefined;
    if (typeof serverId !== 'string' || !serverId) {
      vscode.window.showErrorMessage('Server id not provided.');
      return;
    }
    // Fresh read at click time; addresses the FIRST entry with this id, the
    // same first-entry-wins rule the resolver and the dashboard use.
    const servers = readServers();
    const index = servers.findIndex(s => s.id === serverId);
    if (index === -1) {
      vscode.window.showWarningMessage(`No registered server with id "${serverId}".`);
      return;
    }
    const target = index + delta;
    if (target < 0 || target >= servers.length) {
      vscode.window.showInformationMessage(
        `Server "${servers[index].displayName?.trim() || serverId}" is already at the ${delta < 0 ? 'top' : 'bottom'} of the list.`
      );
      return;
    }
    const next = servers.slice();
    [next[index], next[target]] = [next[target], next[index]];

    if (!(await attemptWrite(outputChannel, 'Move Server', () => writeServers(next)))) return;
    provider.clearCache();
    outputChannel.appendLine(`[INFO] Moved server "${serverId}" ${delta < 0 ? 'up' : 'down'}.`);
  };
  return vscode.Disposable.from(
    vscode.commands.registerCommand('vllm-copilot.moveServerUp', (arg?: any) => step(arg, -1)),
    vscode.commands.registerCommand('vllm-copilot.moveServerDown', (arg?: any) => step(arg, 1)),
  );
}

/**
 * Remove a server registry entry.
 * Triggered from right-click context menu on a server node in the dashboard.
 *
 * REFUSES while any model still references the server id — removing the entry
 * would strand those models on a dangling reference. The user removes the
 * models first (Remove Model), then the server.
 */
export function registerRemoveServerCommand(
  _context: vscode.ExtensionContext,
  _provider: VllmChatModelProvider,
  outputChannel: vscode.OutputChannel,
): vscode.Disposable {
  return vscode.commands.registerCommand('vllm-copilot.removeServer', async (arg?: any) => {
    // VS Code passes the tree item for context menus; every server-ish node
    // (plain, relay account, relay model) carries its registry `serverId`.
    // The command addresses EXACTLY that entry — entry id is the identity,
    // and a destructive node command must never sweep sibling entries that
    // merely share a URL.
    const serverId = typeof arg === 'object' ? arg?.serverId : undefined;
    const skipConfirm = typeof arg === 'object' && arg?.skipConfirm === true;
    if (typeof serverId !== 'string' || !serverId) {
      vscode.window.showErrorMessage('Server id not provided.');
      return;
    }

    const servers = readServers();
    // First entry wins per id, exactly like the runtime resolver: removing a
    // shadowed duplicate by id would address an entry no request ever reaches,
    // so the visible entry IS the removal target. `validateConfig` reports the
    // duplicate id itself.
    const entry = firstEntryById(servers).get(serverId);
    if (!entry) {
      vscode.window.showWarningMessage(`No registered server with id "${serverId}".`);
      return;
    }
    const label = entry.displayName?.trim() || normalizeServerUrl(entry.serverUrl);

    // Refuse while referenced: models point at entries BY ID, so dropping the
    // entry would break every one of them at once.
    const allModels = readModels();
    const referencing = allModels.filter(m => m.server === serverId);
    if (referencing.length > 0) {
      const names = referencing.map(m => m.displayName || m.id).join(', ');
      outputChannel.appendLine(
        `[WARN] Remove Server refused for "${serverId}" (${label}) - still referenced by ${referencing.length} model(s): ${names}.`
      );
      vscode.window.showWarningMessage(
        `Server "${label}" is still used by ${referencing.length} model(s): ${names}. Remove those models first (Remove Model), then remove the server.`
      );
      return;
    }

    if (!skipConfirm) {
      const confirm = await vscode.window.showWarningMessage(
        `Remove server "${label}" (id "${serverId}")? No models reference it.`,
        { modal: true },
        'Remove',
        'Cancel',
      );
      if (confirm !== 'Remove') return;
    }

    // Re-read for the write: the registry may have changed while the confirm
    // dialog was open. Match by id (not a stale index) so a concurrent edit
    // can't drop the wrong entry — and can only ever drop this one.
    const currentServers = readServers();
    const idx = currentServers.findIndex(s => s.id === serverId);
    if (idx < 0) {
      vscode.window.showInformationMessage(`Server "${label}" was already removed.`);
      return;
    }
    // References re-checked too: a concurrent Add flow may have pointed a model
    // at this entry while the confirm dialog was open.
    const nowReferencing = readModels().filter(m => m.server === serverId);
    if (nowReferencing.length > 0) {
      const names = nowReferencing.map(m => m.displayName || m.id).join(', ');
      outputChannel.appendLine(
        `[WARN] Remove Server aborted for "${serverId}" - now referenced by ${nowReferencing.length} model(s): ${names}.`
      );
      vscode.window.showWarningMessage(
        `Server "${label}" is now used by ${nowReferencing.length} model(s): ${names}. Removal cancelled - remove those models first.`
      );
      return;
    }
    // Splice the ONE addressed entry: a hand-edited duplicate-id twin below it
    // stays put, exactly as the confirmation dialog promised.
    const kept = currentServers.slice();
    kept.splice(idx, 1);
    if (!(await attemptWrite(outputChannel, 'Remove Server', () => writeServers(kept)))) return;
    // Credentials go with the entry they belong to. Pruning across every settings
    // layer is what makes this safe when a hand-edited duplicate-id twin, or a
    // workspace override, means the id is still live somewhere.
    await pruneServerHeaders();
    _provider.clearCache();
    outputChannel.appendLine(`[INFO] Removed server "${serverId}" (${label}).`);
    vscode.window.showInformationMessage(`Removed server "${label}".`);
  });
}

/**
 * Remove a single model entry from a server.
 * Triggered from the Server Settings webview "Remove Model" button — the only
 * caller. The webview confirms the removal with the user before posting, so
 * there is no command-side modal. Removes only the selected (entry, id)
 * model — never sibling models on the same server. Accepts the extension
 * `id` (preferred) or the vLLM wire id for legacy entries.
 */
export function registerRemoveModelCommand(
  _context: vscode.ExtensionContext,
  _provider: VllmChatModelProvider,
  outputChannel: vscode.OutputChannel,
): vscode.Disposable {
  return vscode.commands.registerCommand('vllm-copilot.removeModel', async (arg?: { server?: string; id?: string }) => {
    const server = arg?.server;
    const configId = arg?.id;
    if (!server || !configId) {
      vscode.window.showErrorMessage('Server and model ID are required.');
      return;
    }

    // Match on (server entry id, resolveConfigId) — extension id preferred,
    // vLLM wire id fallback for legacy entries. Sibling models on the same
    // server are never touched.
    const existing = readModels();
    const filtered = existing.filter(
      m => !(m.server === server && resolveConfigId(m) === configId)
    );

    if (existing.length === filtered.length) {
      vscode.window.showWarningMessage(`No configured model "${configId}" found on server "${server}".`);
      return;
    }

    if (!(await attemptWrite(outputChannel, 'Remove Model', () => writeModels(filtered)))) return;
    _provider.clearCache();
    outputChannel.appendLine(`[INFO] Removed model "${configId}" from server "${server}".`);
    vscode.window.showInformationMessage(`Removed model "${configId}" from server "${server}".`);
  });
}

/**
 * Reset accumulated usage counters.
 *
 * Triggered from the "Token Usage and Cost" node's context menu (arg =
 * `{ serverUrl }`) or from the command palette (no arg → QuickPick scope).
 * Clears all-time and daily totals for the chosen scope. The Last Request
 * node is NOT cleared — it remains the useful last prompt.
 */
export function registerResetUsageCommand(outputChannel: vscode.OutputChannel): vscode.Disposable {
  return vscode.commands.registerCommand('vllm-copilot.resetUsage', async (arg?: any) => {
    const serverUrl = typeof arg === 'object' && arg ? arg.serverUrl : undefined;
    if (serverUrl) {
      const confirm = await vscode.window.showWarningMessage(
        `Reset all accumulated usage for ${serverUrl}? This clears all-time and daily totals for every model on this server.`,
        { modal: true },
        'Reset',
        'Cancel',
      );
      if (confirm !== 'Reset') return;
      resetUsage({ serverUrl: normalizeServerUrl(serverUrl) });
      outputChannel.appendLine(`[INFO] Reset usage for ${serverUrl}.`);
      vscode.window.showInformationMessage(`Usage reset for ${serverUrl}.`);
      return;
    }

    // Palette path: pick a scope.
    const servers = getServersWithUsage();
    const items = [
      { label: 'All servers', description: 'Reset usage for every configured server', scope: 'all' as const },
      ...servers.map(s => ({ label: s, description: 'Reset usage for this server', scope: { serverUrl: s } as const })),
    ];
    if (items.length === 1) {
      vscode.window.showInformationMessage('No usage recorded yet.');
      return;
    }
    const picked = await vscode.window.showQuickPick(items, { ignoreFocusOut: true, placeHolder: 'Reset usage for…' });
    if (!picked) return;
    const confirm = await vscode.window.showWarningMessage(
      `Reset usage for ${picked.label}?`,
      { modal: true },
      'Reset',
      'Cancel',
    );
    if (confirm !== 'Reset') return;
    resetUsage(picked.scope);
    outputChannel.appendLine(`[INFO] Reset usage for ${picked.label}.`);
    vscode.window.showInformationMessage(`Usage reset for ${picked.label}.`);
  });
}

/**
 * Configure per-model cost rates for the dashboard Token Usage tracker.
 *
 * Triggered from the Token Usage node's context menu ("Set Cost…", arg =
 * `{ serverUrl }`). Guides the user through: model quickpick → three per-1M
 * rate inputs (input / output / cachedInput, prefilled from any existing
 * `cost`) → USD-only rate inputs (input / output / cachedInput, prefilled
 * from any existing `cost`). Writes the `cost` block via
 * {@link patchModelConfig}, so the settings change fires the dashboard's
 * config-change handler and the cost appears without a reload.
 *
 * Cost is per MODEL — the user sums costs manually (see usageStore docs).
 */
export function registerConfigureCostCommand(
  _context: vscode.ExtensionContext,
  outputChannel: vscode.OutputChannel,
): vscode.Disposable {
  return vscode.commands.registerCommand('vllm-copilot.configureCost', async (arg?: any) => {
    const serverUrl = typeof arg === 'object' && arg ? arg.serverUrl : undefined;
    if (!serverUrl) {
      vscode.window.showErrorMessage('Server URL not provided.');
      return;
    }
    const normalized = normalizeServerUrl(serverUrl);
    const models = readModels();
    const servers = readServers();
    // The usage node is URL-keyed but may span several credential identities —
    // offer every model on any entry of this URL (§5: URL-wide scope).
    const serverIds = new Set(servers.filter(s => normalizeServerUrl(s.serverUrl) === normalized).map(s => s.id));
    const serverModels = models.filter(m => serverIds.has(m.server));
    if (serverModels.length === 0) {
      vscode.window.showWarningMessage(`No configured models found on ${serverUrl}.`);
      return;
    }

    const picked = await vscode.window.showQuickPick(
      serverModels.map(m => ({
        label: m.displayName || m.id || resolveVllmModelId(m) || '(unnamed)',
        description: resolveVllmModelId(m),
        model: m,
      })),
      { ignoreFocusOut: true, placeHolder: 'Select a model to set per-1M cost rates' },
    );
    if (!picked) return;

    const model = picked.model;
    const configId = resolveConfigId(model);
    if (!configId) {
      vscode.window.showWarningMessage(`Model "${picked.label}" has no config id; cannot set cost.`);
      return;
    }
    const existing = model.cost ?? {};

    // Rate inputs, prefilled from the existing cost block. Blank/0 = unpriced.
    const numOrZero = (v: string | undefined): number => {
      const n = Number(v);
      return !isNaN(n) && n >= 0 ? n : 0;
    };
    const askRate = async (value: number | undefined, prompt: string): Promise<string | undefined> => {
      return vscode.window.showInputBox({
        prompt,
        ignoreFocusOut: true,
        value: value !== undefined && value > 0 ? String(value) : '',
        placeHolder: '0 = unpriced',
        validateInput: v => (v === '' || (!isNaN(Number(v)) && Number(v) >= 0) ? undefined : 'Enter a non-negative number'),
      });
    };

    const input = await askRate(existing.input, `Input cost per 1M tokens (USD) - fresh, uncached input.`);
    if (input === undefined) return;
    const output = await askRate(existing.output, `Output cost per 1M tokens (USD) - includes reasoning tokens.`);
    if (output === undefined) return;
    const cachedInput = await askRate(existing.cachedInput, `Cache-read input cost per 1M tokens (USD).`);
    if (cachedInput === undefined) return;

    // USD only. This product has no second currency: every rate is
    // denominated in dollars, and the former "AI Credits" option existed only
    // to let a model be priced in the same unit as the Copilot picker. That
    // is a Microsoft unit with a 1:100 relation to the dollar, not a currency
    // anyone else bills in, and the comparison it enabled is arithmetic the
    // user can do. The quickpick is gone entirely — a dialog with one option
    // is a dialog with no decision in it.
    const currency = 'USD';

    const cost = {
      input: numOrZero(input),
      output: numOrZero(output),
      cachedInput: numOrZero(cachedInput),
      currency,
    };
    // Existence re-check at write time (the personality.ts doctrine, CR-47):
    // every dialog above runs with ignoreFocusOut while the Model Settings
    // webview stays live, so the model may have been deleted mid-flow.
    // patchModelConfig APPENDS on no match — writing now would resurrect the
    // entry as a zombie, with the composite config id smuggled in as its wire
    // id: unsendable, parked forever, rendered in every cost list.
    if (findModelConfigIndex(readModels(), configId, model.server) < 0) {
      outputChannel.appendLine(
        `[WARN] Set Cost aborted: model "${configId}" no longer exists on server "${model.server}".`
      );
      vscode.window.showWarningMessage(
        `Model "${picked.label}" was removed while this dialog was open - cost not set.`
      );
      return;
    }
    if (!(await attemptWrite(outputChannel, 'Set Cost', () => patchModelConfig({ id: configId, server: model.server }, { cost })))) return;
    outputChannel.appendLine(`[INFO] Set cost for ${picked.label} (${currency}): in ${cost.input}, out ${cost.output}, cached-in ${cost.cachedInput} per 1M.`);
    vscode.window.showInformationMessage(`Cost set for ${picked.label}.`);
  });
}
