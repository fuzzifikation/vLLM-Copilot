import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as vscode from 'vscode';
import { maybeRunServerHeadersMigration } from '../src/vscode/migrations/serverHeadersMigration.js';

const FLAG = 'vllmCopilot.serverHeadersMigration.v1';
const CANARY = 'sk-MIGRATION-CANARY-9'; // leak-scan:allow fake migration canary, asserted never logged

/**
 * The one-shot copy that moves per-server credentials out of the synced registry
 * into `vllm-copilot.serverHeaders`, the setting Settings Sync does not carry.
 *
 * These are the behaviours that matter, in the order they can hurt someone: the
 * key is copied before anything else changes, so a blocked second write cannot
 * lose it; an id the user already filled in is never overwritten; an unreadable
 * registry keeps the migration armed instead of declaring the job done; and the
 * key never reaches the Output channel, which users paste into bug reports.
 */

interface Layers {
  serversUser?: unknown;
  serversWorkspace?: unknown;
  serverHeaders?: unknown;
}

let layers: Layers;
let writes: Array<{ key: string; value: unknown }>;
let stateStore: Record<string, unknown>;
let context: any;
let output: { appendLine: ReturnType<typeof vi.fn> };
let info: ReturnType<typeof vi.fn>;
let error: ReturnType<typeof vi.fn>;

function installConfig(headersWrite: 'ok' | 'blocked' | 'unregistered' = 'ok') {
  vi.mocked(vscode.workspace).getConfiguration = vi.fn(() => ({
    get: (key: string) => (key === 'servers' ? layers.serversUser : layers[key as keyof Layers]),
    update: vi.fn(async (key: string, value: unknown) => {
      if (headersWrite === 'blocked' && key === 'serverHeaders') {
        throw new Error('Unable to write into user settings');
      }
      if (headersWrite === 'unregistered' && key === 'serverHeaders') {
        throw new Error('Unable to write to User Settings because vllm-copilot.serverHeaders is not a registered configuration.');
      }
      writes.push({ key, value });
      if (key === 'servers') {
        layers.serversUser = value;
      } else {
        layers[key as keyof Layers] = value;
      }
    }),
    has: () => false,
    inspect: (key: string) => key === 'servers'
      ? { globalValue: layers.serversUser, workspaceValue: layers.serversWorkspace, workspaceFolderValue: undefined }
      : {
          globalValue: layers[key as keyof Layers],
          workspaceValue: undefined,
          workspaceFolderValue: undefined,
          // The real registry reports the manifest default only while the key is registered.
          defaultValue: key === 'serverHeaders' && headersWrite === 'unregistered' ? undefined : {},
        },
  }) as unknown as vscode.WorkspaceConfiguration);
}

beforeEach(() => {
  layers = {
    serversUser: [{ id: 'gpu', serverUrl: 'http://10.0.0.5:8000', requestHeaders: { Authorization: `Bearer ${CANARY}` } }],
  };
  writes = [];
  stateStore = {};
  context = {
    globalState: {
      get: (k: string) => stateStore[k],
      update: vi.fn(async (k: string, v: unknown) => {
        stateStore[k] = v;
      }),
    },
  };
  installConfig();
  info = vi.fn(async () => undefined);
  error = vi.fn(async () => undefined);
  vi.mocked(vscode.window).showInformationMessage = info as never;
  vi.mocked(vscode.window).showErrorMessage = error as never;
  (vscode.commands as any)._registrations = [];
  output = { appendLine: vi.fn() };
});

const log = () => output.appendLine.mock.calls.map(c => String(c[0])).join('\n');

describe('maybeRunServerHeadersMigration', () => {
  it('copies the key into the setting that does not sync, and marks it done', async () => {
    await maybeRunServerHeadersMigration(context, output as never);

    // Copy first, then empty the file that syncs: while a key sat inside the user
    // registry it was uploading, whatever our own reader chose to believe about it.
    expect(writes.map(w => w.key)).toEqual(['serverHeaders', 'servers']);
    expect(writes[0].value).toEqual({ gpu: { Authorization: `Bearer ${CANARY}` } });
    expect(writes[1].value).toEqual([{ id: 'gpu', serverUrl: 'http://10.0.0.5:8000' }]);
    expect(stateStore[FLAG]).toBe('done');
    expect(log()).toContain('ignores by default');
    expect(log()).not.toContain(CANARY);
  });

  it('does nothing once the migration is done', async () => {
    stateStore[FLAG] = 'done';

    await maybeRunServerHeadersMigration(context, output as never);

    expect(writes).toHaveLength(0);
  });

  it('leaves a credential the user already put in the new home alone', async () => {
    layers.serverHeaders = { gpu: { Authorization: 'Bearer mine' } };

    await maybeRunServerHeadersMigration(context, output as never);

    // The new setting keeps the user's own value; the stale copy in the synced
    // registry is still emptied, because "inert to us" does not mean "not uploaded".
    expect(writes).toEqual([
      { key: 'servers', value: [{ id: 'gpu', serverUrl: 'http://10.0.0.5:8000' }] },
    ]);
    expect(stateStore[FLAG]).toBe('done');
  });

  it('empties a stale in-array copy even when nothing needed copying', async () => {
    layers.serverHeaders = { gpu: { Authorization: 'Bearer mine' } };
    layers.serversUser = [{ id: 'gpu', serverUrl: 'http://x', requestHeaders: { Authorization: 'Bearer old' } }];

    await maybeRunServerHeadersMigration(context, output as never);

    expect(writes).toEqual([{ key: 'servers', value: [{ id: 'gpu', serverUrl: 'http://x' }] }]);
    expect(log()).toContain('still sitting inside the user server registry');
    expect(log()).not.toContain('Bearer old');
  });

  it('never copies workspace in-entry headers into the User credential store', async () => {
    layers.serversUser = [{ id: 'gpu', serverUrl: 'http://x' }];
    layers.serversWorkspace = [{ id: 'repo', serverUrl: 'http://y', requestHeaders: { 'X-API-Key': CANARY } }];

    await maybeRunServerHeadersMigration(context, output as never);

    expect(writes).toEqual([]);
    expect(layers.serverHeaders).toBeUndefined();
    expect(stateStore[FLAG]).toBe('done');
    expect(log()).toContain('workspace settings');
    expect(log()).toContain('NOT copied');
    expect(log()).not.toContain(CANARY);
  });

  it('migrates the User copy and never promotes the workspace copy that shadows it', async () => {
    layers.serversUser = [{ id: 'gpu', serverUrl: 'http://x', requestHeaders: { Authorization: 'Bearer stale' } }];
    layers.serversWorkspace = [{ id: 'gpu', serverUrl: 'http://x', requestHeaders: { Authorization: 'Bearer in-use' } }];

    await maybeRunServerHeadersMigration(context, output as never);

    expect(writes[0].value).toEqual({ gpu: { Authorization: 'Bearer stale' } });
    expect(writes[1]).toEqual({ key: 'servers', value: [{ id: 'gpu', serverUrl: 'http://x' }] });
    expect(log()).toContain('NOT copied');
  });

  it('stays armed silently for a fresh profile with no User registry yet', async () => {
    layers = { serversUser: undefined };

    await maybeRunServerHeadersMigration(context, output as never);

    expect(writes).toHaveLength(0);
    expect(stateStore[FLAG]).toBeUndefined();
    expect(log()).toBe('');
  });

  it('warns and stays armed when held credentials coexist with an unreadable User registry', async () => {
    layers = { serversUser: undefined, serverHeaders: { gpu: { Authorization: 'Bearer k' } } };

    await maybeRunServerHeadersMigration(context, output as never);

    expect(writes).toHaveLength(0);
    expect(stateStore[FLAG]).toBeUndefined();
    expect(log()).toContain('stays armed');
    expect(log()).not.toContain('Bearer k');
  });

  it('copies only what the old reader could actually send, never an empty or malformed object', async () => {
    layers.serversUser = [
      { id: 'empty', serverUrl: 'http://x', requestHeaders: {} },
      { id: 'mixed', serverUrl: 'http://y', requestHeaders: { authorization: 'Bearer old', Authorization: 'Bearer new', 'X-Bad': 7 } },
    ];

    await maybeRunServerHeadersMigration(context, output as never);

    expect(writes[0]).toEqual({
      key: 'serverHeaders',
      value: { mixed: { Authorization: 'Bearer new' } },
    });
    expect(stateStore[FLAG]).toBe('done');
  });

  it('sets nothing when there is nothing to move', async () => {
    layers.serversUser = [{ id: 'gpu', serverUrl: 'http://x' }];

    await maybeRunServerHeadersMigration(context, output as never);

    expect(writes).toHaveLength(0);
    expect(stateStore[FLAG]).toBe('done');
  });

  it('leaves the marker unset when the credential write is blocked, so the next start retries', async () => {
    installConfig('blocked');

    await maybeRunServerHeadersMigration(context, output as never);

    expect(stateStore[FLAG]).toBeUndefined();
    expect(log()).toContain('check failed');
    expect(error).not.toHaveBeenCalled();
  });

  it('offers one full window reload when the post-update extension host has not registered the new setting', async () => {
    // VS Code Restart Extensions runs the new code against the old manifest's
    // configuration registry. This is the real error the first reload logs.
    installConfig('unregistered');
    error.mockResolvedValueOnce({ title: 'Reload Window' });
    const execute = vi.spyOn(vscode.commands, 'executeCommand').mockResolvedValue(undefined);

    await maybeRunServerHeadersMigration(context, output as never);

    // Nothing was written, the old copies stay where they are, and the next
    // activation (after the user reloads) still runs the migration.
    expect(writes).toEqual([]);
    expect(layers.serversUser).toEqual([
      { id: 'gpu', serverUrl: 'http://10.0.0.5:8000', requestHeaders: { Authorization: `Bearer ${CANARY}` } },
    ]);
    expect(stateStore[FLAG]).toBeUndefined();
    expect(log()).toContain('Credential migration deferred');
    expect(log()).not.toContain(CANARY);
    expect(error).toHaveBeenCalledTimes(1);
    const [message, options, button] = error.mock.calls[0];
    expect(String(message)).toContain('reload the window once more');
    expect(options).toEqual({ modal: true });
    expect(button).toEqual({ title: 'Reload Window' });
    await vi.waitFor(() => expect(execute).toHaveBeenCalledWith('workbench.action.reloadWindow'));
    execute.mockRestore();
  });
});
