/**
 * One-shot migration: per-server credentials from the Synced User registry into
 * their own setting.
 *
 * `requestHeaders` used to sit inside a `vllm-copilot.servers` entry. It now lives
 * in `vllm-copilot.serverHeaders`, keyed by server id, because that key is declared
 * `ignoreSync`: VS Code excludes a setting from Settings Sync by its top-level key
 * (`getIgnoredSettings` reads the flag off the declaring manifest), and it can only
 * exclude a WHOLE key. So the credential stays home while the registry itself -
 * URLs, labels, backend types - and the entire `models` list keep syncing, which is
 * the part worth carrying to a new machine.
 *
 * Only the USER layer is copied and emptied. It is the file Settings Sync uploads,
 * and a key sitting inside it keeps uploading until the copy is gone. A workspace
 * `.vscode/settings.json` is different on both counts: this extension did not
 * create it, is not synced, and a credential it supplied is not promoted into the
 * user's stored credentials. Those old fields are ignored at runtime and named in
 * the Output log so their owner can delete them. The same sanitizer the old reader
 * applied is applied on the way across, so what lands in the new setting is what
 * was actually being sent, and nothing else.
 */

import * as vscode from 'vscode';
import type { ServerEntry } from '../../core/config/serverRegistry.js';
import { sanitizeRequestHeaders } from '../../core/config/serverCore.js';
import {
  readServerHeadersRaw,
  userRegistryEntries,
  writeServerHeaders,
  writeServers,
} from '../state/configStore.js';

const MIGRATION_FLAG = 'vllmCopilot.serverHeadersMigration.v1';
const BTN_SETTINGS = 'Show the setting';
const BTN_RELOAD = 'Reload Window';

/**
 * VS Code's automatic extension reload after an install is a Restart
 * Extensions, not a window reload: the new extension code runs against the
 * previous manifest's configuration registry. The new key then rejects every
 * write with "not a registered configuration", and stays unregistered for that
 * extension host. Nothing here can persist the key through that registry, so
 * ask for the one action that rebuilds it. Until then the old copies stay in
 * place and the new runtime sends no credentials for them.
 */
function promptReloadForUnregisteredSetting(output: vscode.OutputChannel): void {
  output.appendLine(
    '[WARN] Credential migration deferred: VS Code restarted the updated extension before registering '
    + '"vllm-copilot.serverHeaders". The old in-entry copies remain in place; Reload Window finishes the move.',
  );
  void vscode.window
    .showErrorMessage(
      'vLLM-Copilot updated: reload the window once more to finish moving your server credentials out of synced settings. Until you do, your servers run without those credentials.',
      { modal: true },
      { title: BTN_RELOAD },
    )
    .then(choice => {
      if (choice?.title === BTN_RELOAD) {
        void vscode.commands.executeCommand('workbench.action.reloadWindow');
      }
    });
}

/** One entry's usable legacy headers, or undefined when it had none to move. */
function carriedHeaders(raw: unknown): { id: string; headers: Record<string, string> } | undefined {
  const entry = raw as ServerEntry | null;
  const id = typeof entry?.id === 'string' ? entry.id : '';
  const stored = entry?.requestHeaders as unknown;
  if (!id || typeof stored !== 'object' || stored === null || Array.isArray(stored)) {
    return undefined;
  }
  // The old runtime sanitized on every read. Copy only usable string pairs and
  // collapse duplicate spellings the same way, so an invalid or empty legacy
  // value is removed rather than stored as a malformed map entry.
  const strings: Record<string, string> = {};
  for (const [name, value] of Object.entries(stored as Record<string, unknown>)) {
    if (typeof value === 'string') strings[name] = value;
  }
  const headers = sanitizeRequestHeaders(strings);
  return Object.keys(headers).length > 0 ? { id, headers } : undefined;
}

/** Ids whose legacy headers sit in workspace-owned layers. They are reported, never copied. */
function workspaceInlineHeaderIds(): { ids: string[]; origins: string[] } {
  const inspected = vscode.workspace.getConfiguration('vllm-copilot').inspect('servers');
  const ids: string[] = [];
  const origins: string[] = [];
  for (const [origin, value] of [
    ['workspace folder', inspected?.workspaceFolderValue],
    ['workspace', inspected?.workspaceValue],
  ] as const) {
    if (!Array.isArray(value)) continue;
    for (const raw of value) {
      const entry = raw as ServerEntry | null;
      if (entry && typeof entry === 'object' && entry.requestHeaders !== undefined) {
        ids.push(typeof entry.id === 'string' && entry.id ? entry.id : '(entry without an id)');
        if (!origins.includes(origin)) origins.push(origin);
      }
    }
  }
  return { ids, origins };
}

/**
 * Activation entry point. Never throws: activation awaits it, and a failure must
 * not take the window down. The marker is set only once the work succeeded, so a
 * blocked write (invalid settings.json) retries the idempotent copy next start.
 */
export async function maybeRunServerHeadersMigration(
  context: vscode.ExtensionContext,
  output: vscode.OutputChannel
): Promise<void> {
  try {
    if (context.globalState.get<string>(MIGRATION_FLAG) === 'done') {
      return;
    }

    const inspected = vscode.workspace.getConfiguration('vllm-copilot').inspect('servers');
    const userRaw = inspected?.globalValue;
    if (!Array.isArray(userRaw)) {
      // No readable USER registry. A fresh user has none yet (silence is right),
      // and a malformed settings.json also serves no values: "found nothing" is
      // indistinguishable from "not readable", so never mark done or a key that
      // Sync delivers later would stay inside the synced array forever. Stay armed.
      if (userRaw !== undefined || Object.keys(readServerHeadersRaw()).length > 0) {
        output.appendLine('[WARN] Credential migration: the User server registry is not readable yet - nothing moved, this migration stays armed.');
      }
      return;
    }

    const current = readServerHeadersRaw();
    const next: Record<string, unknown> = { ...current };
    const entries = userRegistryEntries();
    const copied: string[] = [];
    for (const raw of entries) {
      if (!raw || typeof raw !== 'object') continue;
      const carried = carriedHeaders(raw);
      if (!carried || Object.prototype.hasOwnProperty.call(next, carried.id)) {
        // Nothing usable to move, or the credential setting already speaks for
        // this id: the user's explicit value wins. The old copy is still cleared
        // below, because inert to us is not the same as not uploaded.
        continue;
      }
      // Own data property even for an id spelled "__proto__".
      Object.defineProperty(next, carried.id, { value: carried.headers, enumerable: true, writable: true, configurable: true });
      copied.push(carried.id);
    }

    // The user file is the one Settings Sync uploads, so an in-array copy that is
    // merely inert to US is still going out. Empty it, including when nothing
    // needed copying: the user may have filled the new setting by hand while the
    // old copy stayed behind, still uploading.
    const staleInUserRegistry = entries.some(entry => entry.requestHeaders !== undefined);
    const fromRepo = workspaceInlineHeaderIds();
    if (copied.length === 0 && !staleInUserRegistry) {
      await context.globalState.update(MIGRATION_FLAG, 'done');
      if (fromRepo.ids.length > 0) reportWorkspaceCopies(fromRepo.ids, fromRepo.origins, output);
      return;
    }

    if (copied.length > 0) {
      // `defaultValue` exists only for a registered configuration. After the
      // automatic Restart Extensions that follows an update, the configuration
      // registry still holds the OLD manifest: `inspect().globalValue` reads
      // the old registry fine, but the new key is unknown and `update` throws.
      // Check before writing so the user gets the one action that repairs the
      // registry, instead of a swallowed error and a broken-auth session.
      if (vscode.workspace.getConfiguration('vllm-copilot').inspect('serverHeaders')?.defaultValue === undefined) {
        promptReloadForUnregisteredSetting(output);
        return;
      }
      await writeServerHeaders(next);
    }
    if (staleInUserRegistry) {
      // Explicitly Global: under a workspace shadow the layer in effect is a
      // repository file, and the copies worth chasing are the user's own.
      await writeServers(
        entries.map(({ requestHeaders: _inert, ...withoutHeaders }) => withoutHeaders),
        vscode.ConfigurationTarget.Global,
      );
    }

    await context.globalState.update(MIGRATION_FLAG, 'done');

    const ids = copied.map(id => `"${id}"`).join(', ');
    output.appendLine(
      copied.length > 0
        ? `[INFO] Credential migration: moved request headers for ${copied.length} server(s) into "vllm-copilot.serverHeaders", which Settings Sync ignores by default: ${ids}.`
        : '[INFO] Credential migration: cleared request headers still sitting inside the user server registry - they were being uploaded by Settings Sync while they sat there.',
    );
    if (fromRepo.ids.length > 0) reportWorkspaceCopies(fromRepo.ids, fromRepo.origins, output);
    if (copied.length > 0) {
      void vscode.window
        .showInformationMessage(
          `vLLM-Copilot: moved your server credentials into "vLLM Copilot: Server Headers", the setting VS Code Settings Sync ignores by default. Your servers and models still sync.`,
          BTN_SETTINGS
        )
        .then(choice => {
          if (choice === BTN_SETTINGS) {
            void vscode.commands.executeCommand('workbench.action.openSettings', 'vllm-copilot.serverHeaders');
          }
        });
    }
  } catch (err) {
    output.appendLine(`[WARN] Credential migration check failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function reportWorkspaceCopies(ids: string[], origins: string[], output: vscode.OutputChannel): void {
  output.appendLine(
    `[WARN] Credential migration: ${ids.map(id => `"${id}"`).join(', ')} still carry requestHeaders in ${origins.join(' and ')} settings. `
    + 'Those fields are no longer read and were NOT copied into your User credentials; delete them from the file (and from any repository that tracks it). '
    + 'To authenticate that server, register it in your User settings and enter the credential there.'
  );
}
