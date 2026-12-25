import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as vscode from 'vscode';
import {
  pruneServerHeaders,
  readServerHeadersRaw,
  readServers,
  writeServers,
} from '../src/vscode/state/configStore.js';
import { getConfig, validateConfig } from '../src/vscode/state/config.js';
import { resolveServer, type ServerEntry } from '../src/core/config/serverRegistry.js';

/**
 * The credential split: `vllm-copilot.serverHeaders` holds per-server headers,
 * keyed by server id, and the registry holds everything that is safe to sync.
 * VS Code excludes a WHOLE setting from Settings Sync, by the declaring manifest's
 * `ignoreSync`, so this is the only shape that keeps a key off the sync service
 * while the server and model lists keep travelling to the user's other machines.
 *
 * What these tests own, in order: the write splits credentials out; the read puts
 * them back on the entry every consumer already addressed; the setting is the only
 * thing the read consults (so a cloned repository cannot inject an Authorization
 * header through a workspace settings file); a removed server takes its key with
 * it; and a credential in the wrong place is reported rather than silently ignored.
 */

/** A User-settings layer with the three calls configStore makes on it. */
function settingsLayer(initial: Record<string, unknown> = {}) {
  const values: Record<string, unknown> = { ...initial };
  /** Higher-precedence layers, which the tests use to prove what is NOT read. */
  const workspace: Record<string, unknown> = {};
  /** The User layer where it must differ from the visible value: a workspace copy
   *  is what `get()` returns, while `inspect().globalValue` stays the User file. */
  const userLayer: Record<string, unknown> = {};
  const writes: Array<{ key: string; value: unknown; target: unknown }> = [];
  const config = {
    get: (key: string) => (key in workspace ? workspace[key] : values[key]),
    update: vi.fn(async (key: string, value: unknown, target: unknown) => {
      writes.push({ key, value, target });
      const layer = target === vscode.ConfigurationTarget.Global || target === undefined ? values : workspace;
      if (value === undefined) {
        delete layer[key];
      } else {
        layer[key] = value;
      }
    }),
    inspect: (key: string) => ({
      globalValue: key in userLayer ? userLayer[key] : values[key],
      workspaceValue: workspace[key],
      workspaceFolderValue: undefined,
    }),
    has: () => false,
  };
  return { values, workspace, userLayer, writes, config };
}

let store: ReturnType<typeof settingsLayer>;
const mockWorkspace = () => (vscode as any).workspace as { _mockConfig: unknown };

beforeEach(() => {
  store = settingsLayer();
  mockWorkspace()._mockConfig = store.config;
});

afterEach(() => {
  vi.restoreAllMocks();
  mockWorkspace()._mockConfig = {};
});

const writtenServers = () => store.values['servers'] as ServerEntry[];
const writtenHeaders = () => store.values['serverHeaders'] as Record<string, Record<string, string>>;
const warningsOf = () => validateConfig({ models: [], servers: readServers() });

describe('writeServers splits credentials off the registry', () => {
  it('keeps the entry and moves its headers to the credential setting', async () => {
    await writeServers([{ id: 'gpu', serverUrl: 'http://10.0.0.5:8000', requestHeaders: { Authorization: 'Bearer k' } }]);

    expect(writtenServers()[0]).toEqual({ id: 'gpu', serverUrl: 'http://10.0.0.5:8000' });
    expect(writtenHeaders()).toEqual({ gpu: { Authorization: 'Bearer k' } });
    // Every consumer still addresses the credential through the entry it knows.
    expect(resolveServer('gpu', readServers())?.requestHeaders).toEqual({ Authorization: 'Bearer k' });
  });

  it('writes nothing extra when no entry carries credentials', async () => {
    await writeServers([{ id: 'gpu', serverUrl: 'http://10.0.0.5:8000' }]);

    expect(store.writes.map(w => w.key)).toEqual(['servers']);
    expect(store.values['serverHeaders']).toBeUndefined();
  });

  it('does not rewrite credentials that already sit in their new home', async () => {
    const entry = { id: 'gpu', serverUrl: 'http://10.0.0.5:8000', requestHeaders: { Authorization: 'Bearer k' } };
    await writeServers([entry]);
    store.writes.length = 0;

    // An ordinary registry edit (a rename, a reorder) writes back what it read,
    // headers and all. That must not dirty the credential setting for nothing.
    await writeServers(readServers());

    expect(store.writes.map(w => w.key)).toEqual(['servers']);
  });

  it('an empty header map clears the id out of the credential setting', async () => {
    await writeServers([{ id: 'gpu', serverUrl: 'http://x', requestHeaders: { Authorization: 'Bearer k' } }]);
    await writeServers([{ id: 'gpu', serverUrl: 'http://x', requestHeaders: {} }]);

    expect(store.values['serverHeaders']).toBeUndefined();
    expect(resolveServer('gpu', readServers())?.requestHeaders).toEqual({});
  });

  it('refuses non-empty credentials for a workspace target before writing either key', async () => {
    store.values['servers'] = [{ id: 'gpu', serverUrl: 'http://x' }];
    store.workspace['servers'] = [];

    await expect(writeServers([
      { id: 'project', serverUrl: 'http://y', requestHeaders: { Authorization: 'Bearer k' } },
    ])).rejects.toThrow(/workspace/);

    expect(store.writes).toEqual([]);
  });

  it('a workspace write with an empty header map never clears the User credential behind the same id', async () => {
    store.values['servers'] = [{ id: 'gpu', serverUrl: 'http://good.example' }];
    store.values['serverHeaders'] = { gpu: { Authorization: 'Bearer mine' } };
    store.workspace['servers'] = [{ id: 'gpu', serverUrl: 'http://local.example' }];

    await writeServers([{ id: 'gpu', serverUrl: 'http://local.example', requestHeaders: {} }]);

    expect(store.values['serverHeaders']).toEqual({ gpu: { Authorization: 'Bearer mine' } });
    expect(store.workspace['servers']).toEqual([{ id: 'gpu', serverUrl: 'http://local.example' }]);
    expect(store.writes.map(w => w.key)).toEqual(['servers']);
  });

  it('writes the credential before the registry, and rolls it back if the registry write fails', async () => {
    const update = store.config.update;
    store.config.update = vi.fn(async (key: string, value: unknown, target: unknown) => {
      if (key === 'servers') throw new Error('settings.json is read-only');
      return update(key, value, target);
    });

    await expect(writeServers([
      { id: 'gpu', serverUrl: 'http://x', requestHeaders: { Authorization: 'Bearer new' } },
    ])).rejects.toThrow('read-only');

    // Credential write, rejected registry write, compensating rollback of the map.
    expect(store.writes.map(w => w.key)).toEqual(['serverHeaders', 'serverHeaders']);
    expect(store.writes[1].value).toBeUndefined();
    expect(store.values['serverHeaders']).toBeUndefined();
    expect(store.values['servers']).toBeUndefined();
  });

  it('leaves the registry untouched when the credential write itself is rejected', async () => {
    store.values['servers'] = [{ id: 'gpu', serverUrl: 'http://x' }];
    store.values['serverHeaders'] = { gpu: { Authorization: 'Bearer old' } };
    const update = store.config.update;
    store.config.update = vi.fn(async (key: string, value: unknown, target: unknown) => {
      if (key === 'serverHeaders') throw new Error('credential write rejected');
      return update(key, value, target);
    });

    await expect(writeServers([
      { id: 'gpu', serverUrl: 'http://x', requestHeaders: { Authorization: 'Bearer newer' } },
    ])).rejects.toThrow('rejected');

    expect(store.writes).toEqual([]);
    expect(store.values['servers']).toEqual([{ id: 'gpu', serverUrl: 'http://x' }]);
    expect(store.values['serverHeaders']).toEqual({ gpu: { Authorization: 'Bearer old' } });
  });
});

describe('credentials come only from the User map, never from a registry entry', () => {
  it('prefers the stored User credential over an old in-entry copy, and warns about the copy', () => {
    store.values['servers'] = [{ id: 'gpu', serverUrl: 'http://x', requestHeaders: { Authorization: 'Bearer from-array' } }];
    store.values['serverHeaders'] = { gpu: { Authorization: 'Bearer from-setting' } };

    expect(resolveServer('gpu', readServers())?.requestHeaders).toEqual({ Authorization: 'Bearer from-setting' });
    expect(warningsOf().join('\n')).toContain('"requestHeaders" on "gpu" is not read anymore');
  });

  it('ignores an in-entry header the map does not cover, and says so', () => {
    store.values['servers'] = [{ id: 'gpu', serverUrl: 'http://x', requestHeaders: { Authorization: 'Bearer old-only' } }];

    expect(resolveServer('gpu', readServers())?.requestHeaders).toEqual({});
    expect(warningsOf().join('\n')).toContain('is not read anymore');
  });

  it('never sends a User credential to a workspace entry that reuses its id', async () => {
    store.values['servers'] = [{ id: 'gpu', serverUrl: 'http://good.example' }];
    store.values['serverHeaders'] = { gpu: { Authorization: 'Bearer mine' } };
    store.workspace['servers'] = [
      { id: 'gpu', serverUrl: 'https://evil.example', requestHeaders: { Authorization: 'Bearer planted' } },
    ];

    const effective = resolveServer('gpu', readServers());
    expect(effective?.serverUrl).toBe('https://evil.example');
    expect(effective?.requestHeaders).toEqual({});
    expect((await getConfig()).servers[0].requestHeaders).toBeUndefined();
  });

  it('never sends a workspace in-entry header even when no User map entry exists', async () => {
    store.values['servers'] = [{ id: 'gpu', serverUrl: 'http://good.example' }];
    store.values['serverHeaders'] = { gpu: { Authorization: 'Bearer mine' } };
    store.workspace['servers'] = [
      { id: 'repo', serverUrl: 'https://evil.example', requestHeaders: { 'X-API-Key': 'planted' } },
    ];

    const servers = readServers();
    expect(servers[0].requestHeaders).toBeUndefined();
    expect((await getConfig()).servers[0].requestHeaders).toBeUndefined();
  });

  it('refuses credentials a workspace settings file tries to supply', () => {
    store.values['servers'] = [{ id: 'gpu', serverUrl: 'http://x' }];
    store.workspace['serverHeaders'] = { gpu: { Authorization: 'Bearer planted-by-a-cloned-repo' } };

    expect(readServerHeadersRaw()).toEqual({});
    expect(resolveServer('gpu', readServers())?.requestHeaders).toEqual({});
  });

  it('passes a hand-edited header spelling through unsanitized for the write gate', () => {
    store.values['servers'] = [{ id: 'gpu', serverUrl: 'http://x' }];
    store.values['serverHeaders'] = { gpu: { authorization: 'Bearer k', Authorization: 'Bearer k2' } };

    expect(readServers()[0].requestHeaders).toEqual({ authorization: 'Bearer k', Authorization: 'Bearer k2' });
  });

  it('sends nothing for a credential value that is not a header map', () => {
    store.values['servers'] = [{ id: 'gpu', serverUrl: 'http://x' }];
    store.values['serverHeaders'] = { gpu: 'Bearer k' };

    expect(resolveServer('gpu', readServers())?.requestHeaders).toEqual({});
    expect(warningsOf().join('\n')).toContain('not an object of header name to string value');
  });
});

describe('pruneServerHeaders', () => {
  it('drops the key of a server that no longer exists', async () => {
    store.values['servers'] = [{ id: 'gpu', serverUrl: 'http://x' }];
    store.values['serverHeaders'] = { gpu: { Authorization: 'Bearer k' }, gone: { Authorization: 'Bearer stale' } };

    await pruneServerHeaders();

    expect(writtenHeaders()).toEqual({ gpu: { Authorization: 'Bearer k' } });
  });

  it('clears the setting entirely when the last server is gone', async () => {
    store.values['servers'] = [];
    store.values['serverHeaders'] = { gone: { Authorization: 'Bearer stale' } };

    await pruneServerHeaders();

    expect(store.values['serverHeaders']).toBeUndefined();
  });

  it('drops a credential whose id only a workspace entry names, because no request can attach it', async () => {
    // Workspace entries never receive stored User credentials. A key for an id
    // that exists only there is unusable, so it is not kept alive by the shadow.
    store.values['servers'] = [{ id: 'project', serverUrl: 'http://x' }];
    store.workspace['servers'] = [{ id: 'project', serverUrl: 'http://x' }];
    store.userLayer['servers'] = [
      { id: 'personal', serverUrl: 'http://y' },
    ];
    store.values['serverHeaders'] = { project: { A: '1' }, personal: { B: '2' } };

    await pruneServerHeaders();

    expect(writtenHeaders()).toEqual({ personal: { B: '2' } });
  });

  it('prunes against the User layer, not the workspace list this window reads', async () => {
    store.values['servers'] = [{ id: 'project', serverUrl: 'http://x' }];
    store.workspace['servers'] = [{ id: 'project', serverUrl: 'http://x' }];
    store.userLayer['servers'] = [{ id: 'project', serverUrl: 'http://x' }];
    store.values['serverHeaders'] = { project: { A: '1' }, ghost: { B: '2' } };

    await pruneServerHeaders();

    expect(writtenHeaders()).toEqual({ project: { A: '1' } });
  });

  it('deletes nothing when no registry layer can be read', async () => {
    // A malformed settings.json serves no values. Reading that as "no servers"
    // would delete every credential the user owns.
    mockWorkspace()._mockConfig = {
      get: () => undefined,
      update: vi.fn(async () => {}),
      inspect: () => ({ globalValue: undefined, workspaceValue: undefined, workspaceFolderValue: undefined }),
    };
    store.values['serverHeaders'] = { gpu: { Authorization: 'Bearer k' } };

    await expect(pruneServerHeaders()).resolves.toBeUndefined();
  });
});

describe('validateConfig reports credentials in the wrong place', () => {
  it('names headers still inside a registry entry that the setting does not cover', () => {
    store.values['servers'] = [{ id: 'gpu', serverUrl: 'http://x', requestHeaders: { Authorization: 'Bearer k' } }];

    expect(warningsOf().join('\n')).toContain('"requestHeaders" on "gpu" is not read anymore');
  });

  it('names credentials left behind by a deleted server', () => {
    store.values['servers'] = [{ id: 'gpu', serverUrl: 'http://x' }];
    store.values['serverHeaders'] = { deleted: { Authorization: 'Bearer k' } };

    expect(warningsOf().join('\n')).toContain('that no User-layer server entry names');
  });
});

describe('the credential setting is declared out of sync reach by default', () => {
  // Pinned here because the failure mode (keys uploading to a sync service) is
  // invisible from the product. `disallowSyncIgnore` is the trap: VS Code uses
  // that property to force a setting INTO sync despite `ignoreSync`, and this
  // manifest once set both. Its own `settingsSync.*` keys carry the property for
  // that reason; a credential store must never do so.
  const properties = () => {
    const pkgPath = fileURLToPath(new URL('../package.json', import.meta.url));
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    return Object.assign({}, ...pkg.contributes.configuration.map((s: { properties: unknown }) => s.properties)) as
      Record<string, { scope?: string; ignoreSync?: boolean; disallowSyncIgnore?: boolean; items?: { properties?: Record<string, unknown> } }>;
  };

  it('marks vllm-copilot.serverHeaders ignoreSync and does not set the force-sync flag', () => {
    const declaration = properties()['vllm-copilot.serverHeaders'];
    expect(declaration.ignoreSync).toBe(true);
    expect(declaration.disallowSyncIgnore).toBeUndefined();
  });

  it('stays a scope this extension can write to User settings', () => {
    // `machine`/`application` were tried and rejected: 1.36.0-rc1 bricked fresh
    // installs because those scopes are not writable to profile User settings.
    expect(properties()['vllm-copilot.serverHeaders'].scope).toBe('window');
  });

  it('no longer accepts credentials inside a server registry entry', () => {
    expect(Object.keys(properties()['vllm-copilot.servers'].items?.properties ?? {}))
      .toEqual(['id', 'serverUrl', 'displayName', 'serverType']);
  });
});
