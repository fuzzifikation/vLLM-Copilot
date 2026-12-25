import * as fs from 'fs/promises';
import * as path from 'path';
import * as vscode from 'vscode';
import { personalityTemplate, ServerSettingsViewProvider } from '../src/vscode/ui/serverSettingsView.js';
import { ModelConfig } from '../src/core/config/config.js';
import { resetOpenRouterCaches } from '../src/core/backends/openRouter.js';
import { clearRuntimeLimitsCache } from '../src/core/backends/runtimeLimits.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

describe('ServerSettingsViewProvider', () => {
  let provider: ServerSettingsViewProvider;
  let mockContext: any;
  let mockOutputChannel: any;

  beforeEach(() => {
    resetOpenRouterCaches();
    mockOutputChannel = {
      appendLine: vi.fn(),
      dispose: vi.fn(),
    };

    mockContext = {
      extensionUri: vscode.Uri.joinPath(vscode.Uri.file('.'), 'extension'),
      subscriptions: [],
      secrets: {
        get: () => Promise.resolve(undefined),
        store: () => Promise.resolve(),
        delete: () => Promise.resolve(),
      },
    };

    // Spy on window.showInformationMessage
    vi.spyOn(vscode.window, 'showInformationMessage').mockResolvedValue(undefined);

    provider = new ServerSettingsViewProvider(mockContext, mockOutputChannel);
  });

  afterEach(() => {
    // Release any engines the refresh path started — an undisposed engine
    // keeps polling and its cached rows would leak into the next test.
    provider.dispose();
    vi.restoreAllMocks();
  });

  describe('saveModelConfig', () => {
    it('should update an existing model entry', async () => {
      const existingConfig: ModelConfig[] = [
        {
          id: 'test-model',
          vllmModelId: 'test-model',
          server: 'test',
          displayName: 'Old Name',
        },
      ];

      vscode.workspace._mockConfig = {
        get: (key: string) => (key === 'models' ? existingConfig : undefined),
        update: vi.fn().mockResolvedValue(undefined),
      };

      const updates: Partial<ModelConfig> = {
        displayName: 'New Name',
        server: 'test',
        vllmModelId: 'test-model',
        id: 'test-model',
      };

      // Access private method via any cast for testing
      await (provider as any).saveModelConfig(updates);

      expect(vscode.workspace._mockConfig.update).toHaveBeenCalledWith(
        'models',
        expect.arrayContaining([
          expect.objectContaining({
            id: 'test-model',
            displayName: 'New Name',
          }),
        ]),
        vscode.ConfigurationTarget.Global,
      );

      expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
        expect.any(String), // toast fired; wording is chrome (CR-109)
      );
    });

    it('should create a new model entry with the config id verbatim (no composite id)', async () => {
      const existingConfig: ModelConfig[] = [];

      vscode.workspace._mockConfig = {
        get: (key: string) => (key === 'models' ? existingConfig : undefined),
        update: vi.fn().mockResolvedValue(undefined),
      };

      // The webview sends the raw id plus the server registry ref it belongs to.
      const updates: Partial<ModelConfig> = {
        id: 'new-model',
        vllmModelId: 'new-model',
        server: 'test',
        displayName: 'New Model',
      };

      await (provider as any).saveModelConfig(updates);

      expect(vscode.workspace._mockConfig.update).toHaveBeenCalledWith(
        'models',
        expect.arrayContaining([
          expect.objectContaining({
            id: 'new-model',
            vllmModelId: 'new-model',
            server: 'test',
            displayName: 'New Model',
          }),
        ]),
        vscode.ConfigurationTarget.Global,
      );

      expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
        expect.any(String), // toast fired; wording is chrome (CR-109)
      );
    });

    it('P1: same model saved via webview on two servers stays two entries keyed by (id, server)', async () => {
      const existingConfig: ModelConfig[] = [];

      vscode.workspace._mockConfig = {
        get: (key: string) => (key === 'models' ? existingConfig : undefined),
        update: vi.fn().mockResolvedValue(undefined),
      };

      await (provider as any).saveModelConfig({
        id: 'qwen-7b',
        vllmModelId: 'qwen-7b',
        server: 'a',
      });
      const afterFirst = vscode.workspace._mockConfig.update.mock.calls[0][1];

      vscode.workspace._mockConfig.get = (key: string) => (key === 'models' ? afterFirst : undefined);
      await (provider as any).saveModelConfig({
        id: 'qwen-7b',
        vllmModelId: 'qwen-7b',
        server: 'b',
      });
      const afterSecond = vscode.workspace._mockConfig.update.mock.calls[1][1];

      expect(afterSecond).toHaveLength(2);
      // Identity is the (id, server) pair — the id itself stays verbatim.
      expect(new Set(afterSecond.map((m: any) => `${m.id}|${m.server}`)).size).toBe(2);
      expect(afterSecond[0].id).toBe('qwen-7b');
      expect(afterSecond[0].server).toBe('a');
      expect(afterSecond[1].id).toBe('qwen-7b');
      expect(afterSecond[1].server).toBe('b');
    });

    it('should preserve existing properties when updating', async () => {
      const existingConfig: ModelConfig[] = [
        {
          id: 'test-model',
          vllmModelId: 'test-model',
          server: 'test',
          displayName: 'Test Model',
          maxOutputTokens: 4096,
          modelModes: {
            coding: { temperature: 0.1 },
          },
        },
      ];

      vscode.workspace._mockConfig = {
        get: (key: string) => (key === 'models' ? existingConfig : undefined),
        update: vi.fn().mockResolvedValue(undefined),
      };

      const updates: Partial<ModelConfig> = {
        displayName: 'Updated Name',
        server: 'test',
        vllmModelId: 'test-model',
        id: 'test-model',
      };

      await (provider as any).saveModelConfig(updates);

      const callArgs = vscode.workspace._mockConfig.update.mock.calls[0];
      const updatedModels = callArgs[1];

      expect(updatedModels[0]).toEqual(
        expect.objectContaining({
          id: 'test-model',
          displayName: 'Updated Name',
          maxOutputTokens: 4096,
          modelModes: { coding: { temperature: 0.1 } },
        }),
      );
    });

    it('should handle fallback to id when vllmModelId is missing', async () => {
      const existingConfig: ModelConfig[] = [
        {
          id: 'fallback-model',
          server: 'test',
        },
      ];

      vscode.workspace._mockConfig = {
        get: (key: string) => (key === 'models' ? existingConfig : undefined),
        update: vi.fn().mockResolvedValue(undefined),
      };

      const updates: Partial<ModelConfig> = {
        id: 'fallback-model',
        server: 'test',
        displayName: 'Fallback Model',
      };

      await (provider as any).saveModelConfig(updates);

      expect(vscode.workspace._mockConfig.update).toHaveBeenCalled();
      expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
        expect.any(String), // toast fired; wording is chrome (CR-109)
      );
    });

    it('P1 clear: deletes an empty systemMessageReplacementsFile instead of storing ""', async () => {
      const existingConfig: ModelConfig[] = [
        {
          id: 'test-model',
          vllmModelId: 'test-model',
          server: 'test',
          systemMessageReplacementsFile: 'C:/some/personalities/tough-love.json',
        },
      ];

      vscode.workspace._mockConfig = {
        get: (key: string) => (key === 'models' ? existingConfig : undefined),
        update: vi.fn().mockResolvedValue(undefined),
      };

      // The webview posts an empty string when "Default (no personality)" is chosen.
      await (provider as any).saveModelConfig({
        id: 'test-model',
        vllmModelId: 'test-model',
        server: 'test',
        systemMessageReplacementsFile: '',
      });

      const stored = vscode.workspace._mockConfig.update.mock.calls[0][1];
      expect(stored).toHaveLength(1);
      expect('systemMessageReplacementsFile' in stored[0]).toBe(false);
    });

    // ── Step 2: patch-mode characterization (#3/#5 + side effects) ──
    // Pins the CURRENT patch contract of serverSettingsView.saveModelConfig so the
    // configStore unification (step 3b) cannot silently change behavior.

    it('P2: preserves headers, family, defaults, and transport settings when the patch omits them', async () => {
      // Smuggled legacy keys: characterization of the patch merge — entries saved
      // before migration keep unknown legacy keys in storage (normalizeModelEntry
      // only strips empty strings), so the assertions below stay valid.
      const existingConfig = [
        {
          id: 'test-model',
          vllmModelId: 'test-model',
          server: 'test',
          displayName: 'Test Model',
          requestHeaders: { 'X-Auth': 'secret' },
          family: 'qwen3_5',
          defaultParams: { temperature: 0.7 },
          defaultMode: 'balanced',
          streamInactivityTimeout: 60000,
          autoContinueRetries: 2,
          maxOutputTokens: 4096,
          modelModes: { balanced: { temperature: 0.5 } },
        },
      ] as unknown as ModelConfig[];

      vscode.workspace._mockConfig = {
        get: (key: string) => (key === 'models' ? existingConfig : undefined),
        update: vi.fn().mockResolvedValue(undefined),
      };

      await (provider as any).saveModelConfig({
        id: 'test-model',
        vllmModelId: 'test-model',
        server: 'test',
        displayName: 'Renamed',
      });

      const stored = vscode.workspace._mockConfig.update.mock.calls[0][1];
      expect(stored).toHaveLength(1);
      // Patch is a shallow merge — fields absent from the patch survive.
      expect(stored[0]).toEqual(
        expect.objectContaining({
          displayName: 'Renamed',
          requestHeaders: { 'X-Auth': 'secret' },
          family: 'qwen3_5',
          defaultParams: { temperature: 0.7 },
          defaultMode: 'balanced',
          streamInactivityTimeout: 60000,
          autoContinueRetries: 2,
          maxOutputTokens: 4096,
          modelModes: { balanced: { temperature: 0.5 } },
        }),
      );
    });

    it('P2: replaces (not merges) requestHeaders when the patch supplies them', async () => {
      const existingConfig = [
        {
          id: 'test-model',
          vllmModelId: 'test-model',
          server: 'test',
          displayName: 'Test Model',
          requestHeaders: { 'X-Old': 'value', 'X-Share': 'both' },
        },
      ] as unknown as ModelConfig[];

      vscode.workspace._mockConfig = {
        get: (key: string) => (key === 'models' ? existingConfig : undefined),
        update: vi.fn().mockResolvedValue(undefined),
      };

      await (provider as any).saveModelConfig({
        id: 'test-model',
        vllmModelId: 'test-model',
        server: 'test',
        requestHeaders: { 'X-New': 'value', 'X-Share': 'updated' },
      });

      const stored = vscode.workspace._mockConfig.update.mock.calls[0][1];
      expect(stored[0].requestHeaders).toEqual({ 'X-New': 'value', 'X-Share': 'updated' });
      expect('X-Old' in (stored[0].requestHeaders ?? {})).toBe(false);
    });

    it('P2: keeps the config id verbatim for a new entry (composite ids are gone)', async () => {
      const existingConfig: ModelConfig[] = [];

      vscode.workspace._mockConfig = {
        get: (key: string) => (key === 'models' ? existingConfig : undefined),
        update: vi.fn().mockResolvedValue(undefined),
      };

      // Config identity is the preset id; the wire id is the server model.
      await (provider as any).saveModelConfig({
        id: 'preset-a',
        vllmModelId: 'wire-model',
        server: 'a',
        displayName: 'Preset A',
      });

      const stored = vscode.workspace._mockConfig.update.mock.calls[0][1];
      expect(stored).toHaveLength(1);
      // Identity is the (id, server) pair — no url-derived composite anymore.
      expect(stored[0].id).toBe('preset-a');
      expect(stored[0].vllmModelId).toBe('wire-model');
      expect(stored[0].server).toBe('a');
    });

    it('P2: a rejected persistence suppresses clearCache, refresh, and the success toast', async () => {
      const clearCache = vi.fn();
      const providerWithCache = new ServerSettingsViewProvider(mockContext, mockOutputChannel, clearCache);
      const refreshSpy = vi.spyOn(providerWithCache as any, 'refreshWebview').mockResolvedValue(undefined);

      vscode.workspace._mockConfig = {
        get: () => [],
        update: vi.fn().mockRejectedValue(new Error('write failed')),
      };

      await expect(
        (providerWithCache as any).saveModelConfig({
          id: 'new-model',
          vllmModelId: 'new-model',
          server: 'test',
          displayName: 'New Model',
        }),
      ).rejects.toThrow('write failed');

      // The handler awaits persistence first, so a failed write must not fire
      // cache invalidation, a webview refresh, or a "saved" success toast.
      expect(clearCache).not.toHaveBeenCalled();
      expect(refreshSpy).not.toHaveBeenCalled();
      expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
    });

    it('P3: a failed save replies save-failed so the webview re-arms its draft (no silent wipe)', async () => {
      // Regression: on a failed save the webview's one-shot `pendingSave` flag is
      // consumed only by a 'data' message — which a failed save suppresses. The
      // stale flag would make the NEXT unrelated 'data' refresh wipe the draft the
      // user just failed to save. saveModelConfig must reply 'save-failed' so the
      // webview clears the flag and re-arms the dirty indicator.
      const providerWithView = new ServerSettingsViewProvider(mockContext, mockOutputChannel);
      const postMessage = vi.fn();
      (providerWithView as any).view = { webview: { postMessage } };

      vscode.workspace._mockConfig = {
        get: () => [],
        update: vi.fn().mockRejectedValue(new Error('write failed')),
      };

      await expect(
        (providerWithView as any).saveModelConfig({
          id: 'new-model',
          vllmModelId: 'new-model',
          server: 'test',
          displayName: 'New Model',
        }),
      ).rejects.toThrow('write failed');

      expect(postMessage).toHaveBeenCalledWith({ type: 'save-failed' });
      // Still no success toast or config write side effects.
      expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
    });
  });

  describe('applyPersonality', () => {
    it('P1: keys the target preset by extension id when two presets share a vllmModelId', async () => {
      const existingConfig: ModelConfig[] = [
        { id: 'preset-a', vllmModelId: 'shared-model', server: 'test', displayName: 'A' },
        { id: 'preset-b', vllmModelId: 'shared-model', server: 'test', displayName: 'B' },
      ];

      vscode.workspace._mockConfig = {
        get: (key: string) => (key === 'models' ? existingConfig : undefined),
        update: vi.fn().mockResolvedValue(undefined),
      };

      // clear: true is a bare path write (no fs access — applying never copies).
      await (provider as any).applyPersonality({
        type: 'applyPersonality',
        server: 'test',
        id: 'preset-b',
        clear: true,
      });

      const updatedModels = vscode.workspace._mockConfig.update.mock.calls[0][1];
      expect(updatedModels).toHaveLength(2);
      // preset-a must be untouched — only preset-b gets the clear.
      expect(updatedModels.find((m: any) => m.id === 'preset-a')).toEqual(
        expect.objectContaining({ displayName: 'A' }),
      );
      // Clear removes the key entirely (not a lingering "").
      expect('systemMessageReplacementsFile' in updatedModels.find((m: any) => m.id === 'preset-b')).toBe(false);
    });

    it('clear removes an existing personality instead of resurrecting the old value', async () => {
      const existingConfig: ModelConfig[] = [
        {
          id: 'test-model',
          vllmModelId: 'test-model',
          server: 'test',
          displayName: 'Test',
          systemMessageReplacementsFile: 'C:/personalities/tough-love.json',
        },
      ];

      vscode.workspace._mockConfig = {
        get: (key: string) => (key === 'models' ? existingConfig : undefined),
        update: vi.fn().mockResolvedValue(undefined),
      };

      await (provider as any).applyPersonality({
        type: 'applyPersonality',
        server: 'test',
        id: 'test-model',
        clear: true,
      });

      const stored = vscode.workspace._mockConfig.update.mock.calls[0][1];
      expect(stored).toHaveLength(1);
      // The old personality must be gone — a naive `{...existing, ...updates}`
      // merge would have resurrected it because the clear passes `''`.
      expect('systemMessageReplacementsFile' in stored[0]).toBe(false);
    });

    it('a shipped preset (name) stores the portable name and clears the machine-bound path', async () => {
      const existingConfig: ModelConfig[] = [
        {
          id: 'glm',
          vllmModelId: 'glm',
          server: 'test',
          // The reported shape: preset applied on WINDOWS, path now dead here.
          systemMessageReplacementsFile: 'c:\\Users\\me\\personalities\\prompt-replacements-sarcastic-robot.json',
        },
      ];
      vscode.workspace._mockConfig = {
        get: (key: string) => (key === 'models' ? existingConfig : undefined),
        update: vi.fn().mockResolvedValue(undefined),
      };

      await (provider as any).applyPersonality({
        type: 'applyPersonality',
        server: 'test',
        id: 'glm',
        sourcePath: '/any/host/globalStorage/personalities/prompt-replacements-sarcastic-robot.json',
        name: 'Sarcastic Robot',
      });

      const stored = vscode.workspace._mockConfig.update.mock.calls[0][1];
      // Name in, path gone: the entry now resolves on every machine from the
      // name alone; the option's path was a display detail, never the storage.
      expect(stored[0].personality).toBe('Sarcastic Robot');
      expect('systemMessageReplacementsFile' in stored[0]).toBe(false);
    });

    it('clear removes a stored name reference too, not only the path', async () => {
      const existingConfig: ModelConfig[] = [
        { id: 'glm', vllmModelId: 'glm', server: 'test', personality: 'Sarcastic Robot' },
      ];
      vscode.workspace._mockConfig = {
        get: (key: string) => (key === 'models' ? existingConfig : undefined),
        update: vi.fn().mockResolvedValue(undefined),
      };

      await (provider as any).applyPersonality({
        type: 'applyPersonality',
        server: 'test',
        id: 'glm',
        clear: true,
      });

      const stored = vscode.workspace._mockConfig.update.mock.calls[0][1];
      expect('personality' in stored[0]).toBe(false);
      expect('systemMessageReplacementsFile' in stored[0]).toBe(false);
    });
  });

  describe('setServerType', () => {
    it('writes exactly the addressed entry — the entry id is the identity', async () => {
      // 'b' is a same-URL + same-auth sibling of 'a' (redundant — validateConfig
      // warns). Under the entry-id doctrine it is a SEPARATE server: the webview
      // addressed 'a', so only 'a' gets the type. No fingerprint sweep exists.
      const headers = {
        a: { Authorization: 'k' },
        b: { authorization: 'k' },
        c: { Authorization: 'other-credential' },
      };
      const servers = [
        { id: 'a', serverUrl: 'http://s:8000' },
        { id: 'b', serverUrl: 'http://s:8000' },
        { id: 'c', serverUrl: 'http://s:8000' },
        { id: 'd', serverUrl: 'http://s:9000' },
      ];
      vscode.workspace._mockConfig = {
        get: (key: string) => (key === 'servers' ? servers : key === 'serverHeaders' ? headers : undefined),
        update: vi.fn().mockResolvedValue(undefined),
      };

      await (provider as any).setServerType({ type: 'setServerType', server: 'a', serverType: 'ollama' });

      // One write: the registry. Its credentials already sit unchanged in their
      // own User setting, so the split has nothing to move and must not churn it.
      expect(vscode.workspace._mockConfig.update).toHaveBeenCalledTimes(1);
      const written = vscode.workspace._mockConfig.update.mock.calls[0][1] as any[];
      const byId = Object.fromEntries(written.map(s => [s.id, s]));
      expect(byId.a.serverType).toBe('ollama');
      expect(byId.b.serverType).toBeUndefined();
      expect(byId.c.serverType).toBeUndefined();
      expect(byId.d.serverType).toBeUndefined();
      expect('requestHeaders' in byId.a).toBe(false);
      expect(vscode.workspace._mockConfig.update.mock.calls[0][0]).toBe('servers');
      expect(headers).toEqual({
        a: { Authorization: 'k' },
        b: { authorization: 'k' },
        c: { Authorization: 'other-credential' },
      });
    });

    it('does not write when the addressed entry already has the type', async () => {
      const servers = [{ id: 'a', serverUrl: 'http://s:8000', serverType: 'ollama' }];
      vscode.workspace._mockConfig = {
        get: (key: string) => (key === 'servers' ? servers : undefined),
        update: vi.fn().mockResolvedValue(undefined),
      };

      await (provider as any).setServerType({ type: 'setServerType', server: 'a', serverType: 'ollama' });

      expect(vscode.workspace._mockConfig.update).not.toHaveBeenCalled();
    });
  });

  describe('refreshWebview', () => {
    it('uses trusted headers with a canonical URL but strips them from webview state', async () => {
      const postMessage = vi.fn().mockResolvedValue(true);
      (provider as any).view = { webview: { postMessage } };
      (provider as any).isWebviewReady = true;
      mockContext.extensionUri = { fsPath: 'extension' };
      mockContext.globalStorageUri = { fsPath: 'global-storage' };
      vscode.workspace._mockConfig = {
        get: (key: string) => key === 'models'
          ? [{ id: 'configured', vllmModelId: 'configured', server: 'srv' }]
          : key === 'servers'
            ? [{ id: 'srv', serverUrl: 'http://secure:8000/v1' }]
            : key === 'serverHeaders'
              ? { srv: { Authorization: 'Bearer secret' } }
              : undefined,
        update: vi.fn().mockResolvedValue(undefined),
      };
      // Per-call Response: the engine reads several endpoints per tick
      // (/health, /v1/models, ...) and one shared Response body could only
      // be consumed once.
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
        Promise.resolve(new Response(JSON.stringify({
          data: [
            { id: 'configured', max_model_len: 8192 },
            { id: 'unconfigured', max_model_len: 8192 },
          ],
        }), { status: 200, headers: { 'content-type': 'application/json' } })),
      );

      await (provider as any).refreshWebview();

      expect(fetchSpy).toHaveBeenCalledWith(
        'http://secure:8000/v1/models',
        expect.objectContaining({ headers: { Authorization: 'Bearer secret' } }),
      );
      // Model rows ride in from the engine's poll loop: the first post shows
      // "unknown" (empty), the tick re-posts with the rows. Wait for the
      // settled payload — the shared poll is the whole point of the design.
      let payload: any;
      await vi.waitFor(() => {
        payload = lastDataPayload(postMessage);
        expect(payload?.servers?.[0]?.serverModelIds).toEqual(['configured', 'unconfigured']);
      });
      expect(payload.servers[0].url).toBe('http://secure:8000');
      expect(payload.servers[0].models[0]).not.toHaveProperty('requestHeaders');
      expect(payload.servers[0].models[0].server).toBe('srv');
    });

    it('a failed first model-list fetch heals on the next poll tick, without a settings write', async () => {
      // Canary for the shipped blank-until-toggle bug (user report 2026-09-18):
      // the old one-shot probe failed once and the view stayed empty until an
      // unrelated settings write re-triggered the refresh. With the engine as
      // the model source, the recovery must come from the poll loop alone.
      const postMessage = vi.fn().mockResolvedValue(true);
      (provider as any).view = { webview: { postMessage } };
      (provider as any).isWebviewReady = true;
      mockContext.extensionUri = { fsPath: 'extension' };
      mockContext.globalStorageUri = { fsPath: 'global-storage' };
      const update = vi.fn().mockResolvedValue(undefined);
      vscode.workspace._mockConfig = {
        get: (key: string) => key === 'models'
          ? [{ id: 'm', vllmModelId: 'm', server: 'heal' }]
          : key === 'servers' ? [{ id: 'heal', serverUrl: 'http://heal:8000' }] : undefined,
        update,
      };
      let modelsAlive = false;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: unknown) => {
        const url = String(input);
        if (url.endsWith('/v1/models')) {
          return modelsAlive
            ? new Response(JSON.stringify({ data: [{ id: 'm', max_model_len: 8192 }] }), { status: 200 })
            : new Response('', { status: 500 });
        }
        if (url.endsWith('/health')) return new Response('', { status: 200 });
        return new Response('', { status: 404 });
      });

      await (provider as any).refreshWebview();
      const engine = (provider as any).engineSubs.get('heal').engine;
      // First tick: server lives (health ok) but lists nothing → the payload
      // says "unknown" (empty), which the webview renders without staleness marks.
      await vi.waitFor(() => expect(engine.getCachedAggregated()).not.toBeNull());
      expect(lastDataPayload(postMessage).servers[0].serverModelIds).toEqual([]);

      // The server recovers. Nothing writes settings: the next poll tick must
      // carry the rows into the view by itself.
      modelsAlive = true;
      engine.pollNow();
      await vi.waitFor(() => {
        expect(lastDataPayload(postMessage)?.servers?.[0]?.serverModelIds).toEqual(['m']);
      });
      expect(update).not.toHaveBeenCalled();
    });
  });
});

/** The most recent 'data' payload a mocked postMessage ever received. */
function lastDataPayload(postMessage: any): any {
  return [...postMessage.mock.calls].reverse().find((c: any[]) => c[0]?.type === 'data')?.[0];
}

// Relocated from runtimeLimits.test.ts when detectServerTypeFromV1Models
// merged into its only production caller. The detector is module-private
// (N-1, 2026-09-11): driven through refreshWebview's server-group build, the
// same fetch-stub harness the block above uses, asserting the payload field
// the webview actually receives. Since 2026-09-18 the rows (and with them
// the detection signals) ride in from the shared metrics engine: the helper
// waits for the tick-driven re-post that carries them.
describe('server type detection (via refreshWebview)', () => {
  let provider: ServerSettingsViewProvider;
  let mockContext: any;

  beforeEach(() => {
    resetOpenRouterCaches();
    // The server-list memo is module state keyed by URL - all cases share one
    // URL, so without this the first probe's answer would serve every case.
    clearRuntimeLimitsCache();
    mockContext = {
      extensionUri: { fsPath: 'extension' },
      globalStorageUri: { fsPath: 'global-storage' },
      subscriptions: [],
      secrets: { get: () => Promise.resolve(undefined), store: () => Promise.resolve(), delete: () => Promise.resolve() },
    };
    provider = new ServerSettingsViewProvider(mockContext, { appendLine: vi.fn(), dispose: vi.fn() } as any);
  });

  afterEach(() => {
    provider.dispose();
    vi.restoreAllMocks();
  });

  /** One configured server entry, one /v1/models answer → the detected type. */
  async function detect(
    serverEntry: Record<string, unknown>,
    modelsBody: unknown,
  ): Promise<unknown> {
    vscode.workspace._mockConfig = {
      get: (key: string) => (key === 'models' ? [] : key === 'servers' ? [serverEntry] : undefined),
      update: vi.fn().mockResolvedValue(undefined),
    };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify(modelsBody), { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    const postMessage = vi.fn().mockResolvedValue(true);
    (provider as any).view = { webview: { postMessage } };
    (provider as any).isWebviewReady = true;
    await (provider as any).refreshWebview();
    // Wait until the engine tick's rows (the detection signals) have arrived:
    // for a non-empty listing the tick re-posts; for an empty one the first
    // post already carries the settled (empty) rows.
    const expectedIds = ((modelsBody as { data?: Array<{ id: string }> })?.data ?? []).map(m => m.id);
    let payload: any;
    await vi.waitFor(() => {
      payload = lastDataPayload(postMessage);
      expect(payload?.servers?.[0]?.serverModelIds).toEqual(expectedIds);
    });
    return payload.servers[0].detectedServerType;
  }

  it('returns vllm when any entry has a positive max_model_len', async () => {
    expect(await detect(
      { id: 's', serverUrl: 'http://d:8000' },
      { data: [{ id: 'a', owned_by: 'llamacpp' }, { id: 'b', owned_by: 'vllm', max_model_len: 262144 }] },
    )).toBe('vllm');
  });

  it('returns llamacpp when entries have owned_by llamacpp and no positive max_model_len', async () => {
    expect(await detect(
      { id: 's', serverUrl: 'http://d:8000' },
      { data: [{ id: 'a', owned_by: 'llamacpp' }, { id: 'b', owned_by: 'llamacpp' }] },
    )).toBe('llamacpp');
  });

  it('falls back to the persisted entry serverType when the probe yields no /v1/models signal', async () => {
    // Ollama entry: the engine lists it via /api/ps (the stub echoes the
    // same body, whose `models` field is absent), the answer carries no
    // vLLM/llama.cpp signature - the entry's own type is adopted.
    expect(await detect(
      { id: 's', serverUrl: 'http://d:8000', serverType: 'ollama' },
      { data: [] },
    )).toBe('ollama');
  });

  it('stays undefined with neither a probe signal nor a persisted type', async () => {
    expect(await detect({ id: 's', serverUrl: 'http://d:8000' }, { data: [] })).toBeUndefined();
  });

  it('does not treat a zero max_model_len as a vLLM signal', async () => {
    expect(await detect(
      { id: 's', serverUrl: 'http://d:8000' },
      { data: [{ id: 'a', owned_by: 'llamacpp', max_model_len: 0 }] },
    )).toBe('llamacpp');
  });
});

// Cluster D regressions: the form RENDERS the systemMessageCapture toggle and
// the harness card, so config changes to those sections must refresh it (a
// toggle from Settings or another window used to leave a stale checkbox ON/OFF
// until some unrelated write landed). And a collapsed (hidden) view must not
// keep the metrics poll loop alive — the dashboard's visibility lifecycle,
// mirrored here (see the provider's viewVisible/refreshGeneration docs).
describe('ServerSettingsViewProvider config listener + visibility lifecycle', () => {
  let provider: ServerSettingsViewProvider;
  let mockContext: any;

  beforeEach(() => {
    resetOpenRouterCaches();
    clearRuntimeLimitsCache();
    mockContext = {
      extensionUri: { fsPath: 'extension' },
      globalStorageUri: { fsPath: 'global-storage' },
      subscriptions: [],
      secrets: { get: () => Promise.resolve(undefined), store: () => Promise.resolve(), delete: () => Promise.resolve() },
    };
    provider = new ServerSettingsViewProvider(mockContext, { appendLine: vi.fn(), dispose: vi.fn() } as any);
  });

  afterEach(() => {
    provider.dispose();
    vi.restoreAllMocks();
    vscode.workspace._mockConfig = {};
  });

  /** Minimal WebviewView double: captures the listeners the provider registers
   *  so a test can drive 'ready', visibility flips, disposal, and config events. */
  function makeView(visible = true) {
    const messageHandlers: Array<(msg: any) => void> = [];
    const visibilityHandlers: Array<() => void> = [];
    const disposeHandlers: Array<() => void> = [];
    const view: any = {
      visible,
      webview: {
        options: {},
        html: '',
        cspSource: 'vscode-webview:',
        asWebviewUri: (u: unknown) => u,
        postMessage: vi.fn().mockResolvedValue(true),
        onDidReceiveMessage: (l: (msg: any) => void) => { messageHandlers.push(l); return { dispose: vi.fn() }; },
      },
      onDidChangeVisibility: (l: () => void) => { visibilityHandlers.push(l); return { dispose: vi.fn() }; },
      onDidDispose: (l: () => void) => { disposeHandlers.push(l); return { dispose: vi.fn() }; },
    };
    return { view, messageHandlers, visibilityHandlers, disposeHandlers };
  }

  it('refreshes on systemMessageCapture and harness config changes, and ignores unrelated sections', () => {
    const configListeners: Array<(e: any) => void> = [];
    vi.spyOn(vscode.workspace, 'onDidChangeConfiguration').mockImplementation(((l: any) => {
      configListeners.push(l);
      return { dispose: vi.fn() };
    }) as any);
    const refreshSpy = vi.spyOn(provider as any, 'refreshWebview').mockResolvedValue(undefined);
    provider.resolveWebviewView(makeView().view);
    expect(configListeners).toHaveLength(1);

    // Real ConfigurationChangeEvent semantics: a change UNDER a section also
    // affects the section itself (prefix match).
    const fire = (changed: string) =>
      configListeners[0]({ affectsConfiguration: (section: string) => changed === section || changed.startsWith(section + '.') });

    fire('vllm-copilot.systemMessageCapture');
    fire('vllm-copilot.harness.personality');
    fire('vllm-copilot.models');
    expect(refreshSpy).toHaveBeenCalledTimes(3);

    // Unrelated sections still must not tear the form down.
    fire('vllm-copilot.logLevel');
    expect(refreshSpy).toHaveBeenCalledTimes(3);
  });

  it('hiding releases the metrics subscriptions; showing re-subscribes and refreshes', async () => {
    vscode.workspace._mockConfig = {
      get: (key: string) => key === 'models'
        ? []
        : key === 'servers' ? [{ id: 'vis-srv', serverUrl: 'http://vis:8000' }] : undefined,
      update: vi.fn().mockResolvedValue(undefined),
    };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    const { view, messageHandlers, visibilityHandlers } = makeView();
    provider.resolveWebviewView(view);
    // The real webview posts 'ready' after boot - drive the full path.
    await messageHandlers[0]({ type: 'ready' });
    const sub = (provider as any).engineSubs.get('vis-srv');
    expect(sub).toBeDefined();
    // vi.spyOn keeps calling through - the engine REALLY releases the sub,
    // exactly as on a real hide; the spy only proves this view pulled the trigger.
    const disposeSpy = vi.spyOn(sub, 'dispose');

    // Hide: the subscription this view kept alive is released, and the entry
    // fingerprints go too (a re-show must re-subscribe cleanly, not dedup
    // against stale bookkeeping).
    view.visible = false;
    visibilityHandlers[0]();
    expect(disposeSpy).toHaveBeenCalledTimes(1);
    expect((provider as any).engineSubs.size).toBe(0);
    expect((provider as any).engineEntryFp.size).toBe(0);

    // Show again: re-subscribed, and the view re-renders.
    const postsBefore = view.webview.postMessage.mock.calls.length;
    view.visible = true;
    visibilityHandlers[0]();
    await vi.waitFor(() => expect((provider as any).engineSubs.size).toBe(1));
    await vi.waitFor(() => expect(view.webview.postMessage.mock.calls.length).toBeGreaterThan(postsBefore));
  });

  it('disposing the view invalidates a refresh that is mid-await, so a dead webview never subscribes', async () => {
    // The hide path already aborts mid-await refreshes; disposal must too. A
    // refresh that cleared the entry guard and is suspended on `await
    // getConfig()` would otherwise resume against a webview that no longer
    // exists and hand the metrics engine a subscriber nobody will ever release.
    vscode.workspace._mockConfig = {
      get: (key: string) => key === 'models'
        ? []
        : key === 'servers' ? [{ id: 'dead-srv', serverUrl: 'http://dead:8000' }] : undefined,
      update: vi.fn().mockResolvedValue(undefined),
    };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    const { view, disposeHandlers } = makeView();
    provider.resolveWebviewView(view);
    (provider as any).isWebviewReady = true;
    expect(disposeHandlers).toHaveLength(1);

    // Same synchronous turn: the refresh suspends at `await getConfig()`, THEN
    // the disposal lands — exactly the interleaving the abort has to survive.
    const inflight = (provider as any).refreshWebview();
    disposeHandlers[0]();
    await inflight;

    expect((provider as any).view).toBeUndefined();
    // Observable proof the continuation aborted: it never subscribed for the
    // dead view, and it never posted data to it.
    expect((provider as any).engineSubs.size).toBe(0);
    expect(view.webview.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'data' }));
  });
});

describe('personalityTemplate (+ New seed content)', () => {
  // Real breakage caught: the template is generated JSON (a copy of the Raw
  // preset) shipped to every user who clicks the button. Pinning: valid JSON,
  // the real rules are copied untouched, the shared include is rewritten to
  // an ABSOLUTE path into the seeded folder (a new file has no fixed home,
  // so a bare name would resolve only by luck), meta is the placeholder, and
  // the drop-in folder is printed.
  const dir = 'C:/Users/tester/AppData/Roaming/Code/User/globalStorage/System-Sciences.vllm-copilot/personalities';
  const rawPath = path.join(process.cwd(), 'prompt-replacements', 'prompt-replacements-raw.json');

  it('copies the Raw preset rules, rewrites the shared include to the folder\'s absolute path, placeholder meta', async () => {
    const raw = JSON.parse(await fs.readFile(rawPath, 'utf-8')) as { rules: unknown[] };
    const parsed = JSON.parse(await personalityTemplate(rawPath, dir)) as {
      _howTo: string[];
      meta: { name: string; description: string };
      rules: unknown[];
    };

    expect(parsed.rules).toHaveLength(raw.rules.length);
    expect(parsed.rules.slice(0, -1)).toEqual(raw.rules.slice(0, -1)); // real rules, untouched
    expect(parsed.rules.at(-1)).toEqual({ include: `${dir}/prompt-replacements-common.json` }); // absolute: resolves wherever the file is saved
    expect(parsed.meta).toEqual({ name: 'My Personality', description: 'Say what this personality does.' });
    expect(parsed._howTo.join('\n')).toContain(dir);
  });
});
