import { describe, it, expect, afterEach, vi } from 'vitest';
import * as vscode from 'vscode';
import { registerTestAndRefreshModelsCommand } from '../src/vscode/commands/testAndRefresh.js';
import { clearRuntimeLimitsCache } from '../src/core/backends/runtimeLimits.js';
import { fetchOpenRouterCatalog, resetOpenRouterCaches } from '../src/core/backends/openRouter.js';

/**
 * Test & Refresh pins for the hidden `contextWindow` repair flow. Real stack,
 * stubbed network: config reads via the vscode mock's `_mockConfig`, the REAL
 * backend resolver against a stubbed /v1/models (a row without max_model_len
 * throws MissingContextWindowError on its own), configStore writes captured on
 * the settings section's update(). One pin covers the `no-match` popup, which
 * must name the configured models it parked, not only the unknown ones.
 */
describe('testAndRefreshModels — context-window repair', () => {
  const fakeOutput = { appendLine: vi.fn(), show: vi.fn() } as any;
  const updateSpy = vi.fn((..._args: unknown[]) => Promise.resolve());

  const seedConfig = (models: unknown[], servers: unknown[]) => {
    vscode.workspace._mockConfig = {
      get: (key: string, def?: unknown) =>
        key === 'models' ? models : key === 'servers' ? servers : def,
      update: updateSpy,
    };
  };

  const stubServerModels = (rows: Array<Record<string, unknown>>) => {
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL) =>
      String(url).endsWith('/v1/models')
        ? new Response(JSON.stringify({ data: rows }), { status: 200, headers: { 'content-type': 'application/json' } })
        : new Response('{}', { status: 404 })
    ));
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    clearRuntimeLimitsCache();
    // The OpenRouter catalog memo is module state: a snapshot seeded here
    // would otherwise serve the next test a stale catalog for free.
    resetOpenRouterCaches();
    vscode.workspace._mockConfig = {};
    updateSpy.mockClear();
    vscode.commands._registrations.length = 0;
  });

  const run = async (onRefresh?: () => void) => {
    registerTestAndRefreshModelsCommand({ clearCache: vi.fn() } as any, fakeOutput, onRefresh);
    await vscode.commands._run('vllm-copilot.testAndRefreshModels');
  };

  it('nudges the Dashboard even when the pass matched nothing', async () => {
    // The zero-match case is the whole point: a gateway entry whose models all
    // parked changes nothing the Dashboard watches, so without this nudge it
    // keeps drawing cards built from the topology memo Test & Refresh just blew
    // away - until a settings edit or a re-show.
    seedConfig(
      [{ id: 'typo', vllmModelId: 'gone-model', server: 'gw' }],
      [{ id: 'gw', serverUrl: 'http://gw-nudge:8000', serverType: 'umixer' }],
    );
    stubServerModels([{ id: 'someone-else', max_model_len: 8192 }]);
    vi.spyOn(vscode.window, 'showInformationMessage').mockResolvedValue(undefined as any);
    vi.spyOn(vscode.window, 'showWarningMessage').mockResolvedValue(undefined as any);

    const onRefresh = vi.fn();
    await run(onRefresh);

    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('points a gateway model at the gateway setting, not at a "server-side defect"', async () => {
    seedConfig(
      [{ id: 'ghost', vllmModelId: 'ghost', server: 'gw' }],
      [{ id: 'gw', serverUrl: 'http://gw-prompt:8000', serverType: 'umixer' }],
    );
    // A gateway catalog row without max_model_len means the operator stated
    // nothing (contract: never invent a number) - NOT a proxy stripping metadata.
    stubServerModels([{ id: 'ghost', owned_by: 'gateway' }]);

    vi.spyOn(vscode.window, 'showWarningMessage').mockImplementation(
      (async (_message: string, ...items: (string | Record<string, unknown>)[]) =>
        (items.includes('Set Context Window') ? 'Set Context Window' : undefined)) as any,
    );
    // Cancelled: this pin is about the question, not the write.
    const inputSpy = vi.spyOn(vscode.window, 'showInputBox').mockResolvedValue(undefined);

    await run();

    expect(inputSpy).toHaveBeenCalledTimes(1);
    const prompt = String(inputSpy.mock.calls[0]?.[0]?.prompt);
    expect(prompt).toContain('operator stated none');
    expect(prompt).not.toContain('server-side defect');
  });

  it('offers "Set Context Window" for a context-less model even when a sibling model is healthy', async () => {
    seedConfig(
      [
        { id: 'good', vllmModelId: 'good', server: 'gw' },
        { id: 'ghost', vllmModelId: 'ghost', server: 'gw' },
      ],
      [{ id: 'gw', serverUrl: 'http://gateway:8000' }],
    );
    stubServerModels([{ id: 'good', max_model_len: 4096 }, { id: 'ghost', owned_by: 'gateway' }]);

    const infoSpy = vi.spyOn(vscode.window, 'showInformationMessage').mockResolvedValue(undefined as any);
    const warnSpy = vi.spyOn(vscode.window, 'showWarningMessage').mockImplementation(
      (async (_message: string, ...items: (string | Record<string, unknown>)[]) =>
        (items.includes('Set Context Window') ? 'Set Context Window' : undefined)) as any,
    );
    const inputSpy = vi.spyOn(vscode.window, 'showInputBox').mockResolvedValue('131072');

    await run();

    // The healthy model keeps its ✓ — and the broken one is NAMED on that same
    // line instead of hiding behind it.
    expect(infoSpy).toHaveBeenCalledWith(expect.stringContaining(
      '✓ http://gateway:8000: good, ghost (4,096 ctx) (⚠ no context, not served: ghost)'
    ));
    // Finding #1 pin: the mixed server ALSO surfaces the ⚠ popup with the repair
    // action. Before the fix, only all-failed servers reached that popup, so a
    // healthy sibling silently stranded the broken model with no way to fix it.
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('ghost: Error: vLLM model "ghost" has no runtime context window'),
      'Set Context Window',
    );
    expect(inputSpy).toHaveBeenCalledTimes(1);

    // Finding #2 pin: the prompt rejects every value the resolver would reject
    // ('000'→0 and sub-50k floors used to sail through; there is deliberately
    // NO upper bound).
    const validate = inputSpy.mock.calls[0]?.[0]?.validateInput;
    expect(validate).toBeDefined();
    for (const bad of ['', '000', '2.5', '-4096', '40000', '50000', 'abc']) {
      expect(String(validate!('' + bad))).toContain('whole number');
    }
    expect(validate!('262144')).toBeUndefined();

    // The accepted answer persists onto the ghost entry as contextWindow.
    const write = updateSpy.mock.calls.find(([k]) => k === 'models');
    expect(write).toBeDefined();
    const saved = (write![1] as Array<{ id: string; contextWindow?: number }>).find(m => m.id === 'ghost');
    expect(saved?.contextWindow).toBe(131072);
  });

  it('leaves a fully compliant server untouched — no warning, no prompt, no write', async () => {
    seedConfig(
      [{ id: 'm1', vllmModelId: 'm1', server: 'ok' }],
      [{ id: 'ok', serverUrl: 'http://good:8000' }],
    );
    stubServerModels([{ id: 'm1', max_model_len: 8192 }]);

    const infoSpy = vi.spyOn(vscode.window, 'showInformationMessage').mockResolvedValue(undefined as any);
    const warnSpy = vi.spyOn(vscode.window, 'showWarningMessage');
    const inputSpy = vi.spyOn(vscode.window, 'showInputBox');

    await run();

    // No-regression pin for good servers: exactly the old green line, zero new
    // popups, zero writes.
    expect(infoSpy).toHaveBeenCalledWith(expect.stringContaining('✓ http://good:8000: m1 (8,192 ctx)'));
    expect(warnSpy).not.toHaveBeenCalled();
    expect(inputSpy).not.toHaveBeenCalled();
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('offers repair when EVERY model on the server lacks a context window', async () => {
    seedConfig(
      [{ id: 'ghost', vllmModelId: 'ghost', server: 'gw' }],
      [{ id: 'gw', serverUrl: 'http://gw2:8000' }],
    );
    stubServerModels([{ id: 'ghost', owned_by: 'gateway' }]);

    vi.spyOn(vscode.window, 'showWarningMessage').mockImplementation(
      (async (_message: string, ...items: (string | Record<string, unknown>)[]) =>
        (items.includes('Set Context Window') ? 'Set Context Window' : undefined)) as any,
    );
    const inputSpy = vi.spyOn(vscode.window, 'showInputBox').mockResolvedValue('262144');

    await run();

    expect(inputSpy).toHaveBeenCalledTimes(1);
    const write = updateSpy.mock.calls.find(([k]) => k === 'models');
    const saved = write && (write[1] as Array<{ id: string; contextWindow?: number }>).find(m => m.id === 'ghost');
    expect(saved?.contextWindow).toBe(262144);
  });

  it('names the parked model ids when a reachable server matches nothing', async () => {
    seedConfig(
      [{ id: 'typo', vllmModelId: 'qwen3.6-27b', server: 'gw' }],
      [{ id: 'gw', serverUrl: 'http://gw3:8000' }],
    );
    stubServerModels([{ id: 'Qwen/Qwen3.6-27B', max_model_len: 4096 }]);

    vi.spyOn(vscode.window, 'showInformationMessage').mockResolvedValue(undefined as any);
    const warnSpy = vi.spyOn(vscode.window, 'showWarningMessage').mockResolvedValue(undefined as any);

    await run();

    // The parked wire id is IN the popup: "models nobody configured" alone sent a
    // typo'd/renamed `vllmModelId` hunting for an entry that already exists.
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('Configured here but not served: qwen3.6-27b.'),
      'Open Model Settings',
    );
  });

  it('resets the OpenRouter catalog memo BEFORE probing — a model added upstream is OK on the FIRST pass', async () => {
    // Session snapshot from earlier surfaces (model info, metrics polls):
    // catalog v1, without the configured model.
    stubServerModels([{ id: 'acme/other', context_length: 8192, per_request_limits: null }]);
    await fetchOpenRouterCatalog();
    // Upstream adds the model — the live catalog now lists it, but the memo
    // still serves v1. The old finally-block reset meant THIS pass probed the
    // stale snapshot and reported the fresh model as gone.
    const catalogFetch = vi.fn(async (input: unknown) => {
      if (String(input).endsWith('/v1/key')) return new Response(JSON.stringify({ data: { label: 'test-key', usage: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } });
      if (String(input).endsWith('/v1/models')) return new Response(JSON.stringify({
        data: [
          { id: 'acme/other', context_length: 8192, per_request_limits: null },
          { id: 'acme/new-kid', context_length: 32768, per_request_limits: null },
        ],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
      return new Response('', { status: 404 });
    });
    vi.stubGlobal('fetch', catalogFetch);
    seedConfig(
      [{ id: 'new-kid', vllmModelId: 'acme/new-kid', server: 'or' }],
      [{ id: 'or', serverUrl: 'https://openrouter.ai/api', serverType: 'openrouter', requestHeaders: { Authorization: 'Bearer valid' } }],
    );

    const infoSpy = vi.spyOn(vscode.window, 'showInformationMessage').mockResolvedValue(undefined as any);
    await run();

    // First pass already probes live catalog data: the new model matches.
    expect(infoSpy).toHaveBeenCalledWith(expect.stringContaining(
      '✓ https://openrouter.ai/api: acme/new-kid (32,768 ctx)'
    ));
    // One authenticated key check and exactly one catalog download. The refilled
    // catalog memo serves the context resolver and the next consumer too.
    expect(catalogFetch.mock.calls.filter(([input]) => String(input).endsWith('/v1/key'))).toHaveLength(1);
    expect(catalogFetch.mock.calls.filter(([input]) => String(input).endsWith('/v1/models'))).toHaveLength(1);
    await fetchOpenRouterCatalog();
    expect(catalogFetch.mock.calls.filter(([input]) => String(input).endsWith('/v1/models'))).toHaveLength(1);
  });

  it('does not report OpenRouter success when the configured key is rejected', async () => {
    const fetchSpy = vi.fn(async (input: unknown) => {
      if (String(input).endsWith('/v1/key')) return new Response('', { status: 401 });
      return new Response(JSON.stringify({ data: [{ id: 'acme/new-kid', context_length: 32768, per_request_limits: null }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchSpy);
    seedConfig(
      [{ id: 'new-kid', vllmModelId: 'acme/new-kid', server: 'or' }],
      [{ id: 'or', serverUrl: 'https://openrouter.ai/api', serverType: 'openrouter', requestHeaders: { Authorization: 'Bearer expired' } }],
    );

    const infoSpy = vi.spyOn(vscode.window, 'showInformationMessage').mockResolvedValue(undefined as any);
    const warnSpy = vi.spyOn(vscode.window, 'showWarningMessage').mockResolvedValue(undefined as any);
    await run();

    expect(infoSpy).not.toHaveBeenCalledWith(expect.stringContaining('✓ https://openrouter.ai/api'));
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Authentication failed (HTTP 401)'));
    expect(warnSpy).not.toHaveBeenCalledWith(expect.stringContaining('Run a deep diagnostic?'), 'Run Diagnostic');
    expect(fetchSpy.mock.calls.filter(([input]) => String(input).endsWith('/v1/models'))).toHaveLength(0);
  });
});
