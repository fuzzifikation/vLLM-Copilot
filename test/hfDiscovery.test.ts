import { describe, it, expect, afterEach, vi } from 'vitest';
import * as vscode from 'vscode';
import { resolveModelConfigForAddSafely } from '../src/vscode/commands/hfDiscovery.js';
import { clearRuntimeLimitsCache } from '../src/core/backends/runtimeLimits.js';

/**
 * HuggingFace auto-discovery pins. `autoConfigureModel` and the preset resolver
 * are module-private (U9 demotion + U8b); these drive them through the sole
 * production entry, `resolveModelConfigForAddSafely`, with no presets seeded so
 * the resolver falls straight through to the auto-discovery branch. The wrapper
 * converts the resolver's strict THROWS into `null` plus a logged error, so
 * failure pins assert the logged detail, not a rejection. Global fetch is
 * stubbed and routed by URL so nothing hits the network: /v1/models → vLLM,
 * /api/models/ → HF model info, /generation_config.json → HF generation
 * config, anything else (the remote-preset index) → 404 → silent miss.
 */
describe('autoConfigureModel (via resolveModelConfigForAddSafely)', () => {
  const extContext = { extensionUri: vscode.Uri.file('/ext') } as any;
  const fakeOutput = () => ({ appendLine: vi.fn(), show: vi.fn() }) as any;

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete (vscode as any).workspace._mockFsReadDirectory;
    delete (vscode as any).workspace._mockFsReadFile;
    // The server-list memo (runtimeLimits) is keyed WITHOUT the model id and
    // lives 5 s — a successful list fetched by one test would satisfy the next
    // test's lookup on the same serverUrl+headers, so a model id only the next
    // stub serves would "disappear" (order-dependent failures). Same doctrine
    // as resetOpenRouterCaches in the OpenRouter flow tests.
    clearRuntimeLimitsCache();
  });

  /** No bundled presets — the resolver cannot stop at the preset dialog. */
  const seedNoPresets = () => {
    (vscode as any).workspace._mockFsReadDirectory = () => Promise.resolve([]);
  };

  const jsonResponse = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  /** Route a fetch call to a stubbed response based on its URL. */
  const stubFetch = (router: (url: string) => Response | Promise<Response>) => {
    const fn = vi.fn(async (url: string) => router(url));
    vi.stubGlobal('fetch', fn);
    return fn;
  };

  it('THROWS (no context, no model) when the server cannot report a context window', async () => {
    const fetchFn = stubFetch((url: string) => {
      if (url.endsWith('/v1/models')) {
        return jsonResponse({ error: 'nope' }, 503);
      }
      return jsonResponse({}, 404);
    });

    seedNoPresets();
    // Strict policy: a model without a resolvable context window is not saved.
    // The wrapper converts the strict throw into null + a logged actionable
    // error carrying the same HTTP detail.
    const output = fakeOutput();
    const result = await resolveModelConfigForAddSafely(output, extContext, 'm', 'http://host:8000');
    expect(result).toBeNull();
    expect(output.appendLine).toHaveBeenCalledWith(expect.stringContaining('HTTP 503'));
    // No HF lookup happened — the flow aborted at the mandatory context check.
    expect(fetchFn.mock.calls.some(([u]) => String(u).includes('/api/models/m'))).toBe(false);
  });

  it('does not claim tool calling when the chat template provably lacks tool markers', async () => {
    stubFetch((url: string) => {
      if (url.endsWith('/v1/models')) {
        return jsonResponse({ data: [{ id: 'plain-text', max_model_len: 8192 }] });
      }
      if (url.includes('/api/models/plain-text')) {
        // A plain chat template with no tools/function_call markers.
        return jsonResponse({
          id: 'plain-text',
          config: { model_type: 'llama', tokenizer_config: { chat_template: '{{ messages }}' } },
        });
      }
      return jsonResponse({}, 404);
    });

    seedNoPresets();
    const result = await resolveModelConfigForAddSafely(fakeOutput(), extContext, 'plain-text', 'http://host:8000');

    // The template is present but has no tool support — the step-4 fallback must
    // not re-claim tool calling that the model's own template proves it lacks.
    expect(result!.modelConfig.capabilities).toEqual({ toolCalling: false, imageInput: false });
    expect(result!.summary.join('\n')).toContain('No tool calling markers in chat template');
  });

  it('vision detection claims imageInput only — the template verdict owns toolCalling', async () => {
    // CR-7 canary: the vision branch used to write `toolCalling: true`
    // wholesale, which made the template's detected-absence branch
    // (guarded on undefined) structurally unreachable — agent turns then
    // sent `tools` to a server whose model rejects them, while the summary
    // claimed the opposite.
    stubFetch((url: string) => {
      if (url.endsWith('/v1/models')) {
        return jsonResponse({ data: [{ id: 'vision-thing', max_model_len: 32768 }] });
      }
      if (url.includes('/api/models/vision-thing')) {
        return jsonResponse({
          id: 'vision-thing',
          config: { model_type: 'qwen2_5_vl', tokenizer_config: { chat_template: '{{ messages }}' } },
        });
      }
      return jsonResponse({}, 404);
    });

    seedNoPresets();
    const result = await resolveModelConfigForAddSafely(fakeOutput(), extContext, 'vision-thing', 'http://host:8000');

    expect(result!.summary.join('\n')).toContain('Vision support detected (model_type: qwen2_5_vl)');
    expect(result!.modelConfig.capabilities).toEqual({ toolCalling: false, imageInput: true });
  });

  it('passes per-server request headers through to the vLLM fetch', async () => {
    const fetchFn = stubFetch((url: string) => {
      if (url.endsWith('/v1/models')) {
        return jsonResponse({ data: [{ id: 'm', max_model_len: 4096 }] });
      }
      return jsonResponse({}, 404);
    });

    seedNoPresets();
    await resolveModelConfigForAddSafely(fakeOutput(), extContext, 'm', 'http://host:8000', { 'X-API-Key': 'secret' });

    const vllmCall = fetchFn.mock.calls.find(([u]) => String(u).endsWith('/v1/models'));
    expect(vllmCall).toBeDefined();
    const [, init] = vllmCall as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>)['X-API-Key']).toBe('secret');
  });

  /** Gateway shape: the row EXISTS but omits max_model_len. */
  const stubGatewayModel = (fetchRouter: (url: string) => Response, id: string) =>
    stubFetch((url: string) => {
      if (url.endsWith('/v1/models')) {
        return jsonResponse({ data: [{ id, object: 'model', owned_by: 'gateway' }] });
      }
      if (url.includes(`/api/models/${id}`)) {
        return jsonResponse({
          id,
          config: { model_type: 'llama', tokenizer_config: { chat_template: '{{ messages }}' } },
        });
      }
      return fetchRouter(url);
    });

  it('gateway shape (row without max_model_len): prompts once and persists contextWindow', async () => {
    stubGatewayModel(() => jsonResponse({}, 404), 'gw-model');
    seedNoPresets();
    const inputSpy = vi.spyOn(vscode.window, 'showInputBox').mockResolvedValue('262144');

    const result = await resolveModelConfigForAddSafely(fakeOutput(), extContext, 'gw-model', 'http://host:8000');

    expect(inputSpy).toHaveBeenCalledTimes(1);
    expect(result!.modelConfig.contextWindow).toBe(262144);
    expect(result!.summary.join('\n')).toContain('manual fallback, server reports none');
  });

  it('cancels quietly when the manual context-window prompt is dismissed', async () => {
    stubGatewayModel(() => jsonResponse({}, 404), 'gw-escape');
    seedNoPresets();
    const inputSpy = vi.spyOn(vscode.window, 'showInputBox').mockResolvedValue(undefined); // Escape
    const errSpy = vi.spyOn(vscode.window, 'showErrorMessage').mockResolvedValue(undefined);
    const output = fakeOutput();

    const result = await resolveModelConfigForAddSafely(output, extContext, 'gw-escape', 'http://host:8000');

    expect(inputSpy).toHaveBeenCalledTimes(1);
    expect(result).toBeNull(); // nothing saved
    // Escape is a cancel, not a "server-side defect": an [INFO] line and no red
    // popup — the user chose to stop, and blaming their server is a lie.
    expect(output.appendLine).toHaveBeenCalledWith(
      expect.stringContaining('[INFO] Auto-configure cancelled for "gw-escape"'),
    );
    expect(errSpy).not.toHaveBeenCalled();
  });

  it('reuses a stored VALID contextWindow without a prompt, but never an invalid one', async () => {
    seedNoPresets();
    stubGatewayModel(() => jsonResponse({}, 404), 'gw-stored');
    const inputSpy = vi.spyOn(vscode.window, 'showInputBox').mockResolvedValue('65536');

    // A valid stored fallback resolves silently and survives the replace-mode save.
    const kept = await resolveModelConfigForAddSafely(
      fakeOutput(), extContext, 'gw-stored', 'http://host-a:8000', undefined, undefined,
      { id: 'gw-stored', vllmModelId: 'gw-stored', server: 'gw', contextWindow: 131072 },
    );
    expect(inputSpy).not.toHaveBeenCalled();
    expect(kept!.modelConfig.contextWindow).toBe(131072);

    // A hand-edited 2.5 is NOT silently trusted — the resolver's positive-safe-
    // integer contract gates the reuse path too (finding #2), and the re-entered
    // value replaces the junk on the saved entry.
    stubGatewayModel(() => jsonResponse({}, 404), 'gw-junk');
    const junk = await resolveModelConfigForAddSafely(
      fakeOutput(), extContext, 'gw-junk', 'http://host-b:8000', undefined, undefined,
      { id: 'gw-junk', vllmModelId: 'gw-junk', server: 'gw', contextWindow: 2.5 },
    );
    expect(inputSpy).toHaveBeenCalledTimes(1);
    expect(junk!.modelConfig.contextWindow).toBe(65536);
  });

  it('names the gateway knob on a umixer server, not the vLLM server-side defect', async () => {
    stubGatewayModel(() => jsonResponse({}, 404), 'gw-umixer');
    seedNoPresets();
    const inputSpy = vi.spyOn(vscode.window, 'showInputBox').mockResolvedValue('262144');

    const result = await resolveModelConfigForAddSafely(
      fakeOutput(), extContext, 'gw-umixer', 'http://gw-defect:8000', undefined, undefined,
      undefined, 'umixer',
    );

    // A gateway withholding the window is the documented contract (the operator
    // stated nothing), so the prompt points at the gateway's own setting. The
    // vLLM wording blames a server-side defect that does not exist here.
    const prompt = String((inputSpy.mock.calls[0][0] as vscode.InputBoxOptions)?.prompt ?? '');
    expect(prompt).toContain('operator stated none');
    expect(prompt).not.toContain('server-side defect');
    expect(result!.modelConfig.contextWindow).toBe(262144);
  });

  it('umixer `:Mode` wire id: matches the bare catalog row and asks HuggingFace for its root', async () => {
    // The gateway lists bare catalog ids; the extension puts `:Mode` on the wire
    // id. Without the strip, the /v1/models lookup missed, no `root` was found,
    // and HuggingFace got queried for the nonsense repo "qwen3.8:Think".
    const fetchFn = stubFetch((url: string) => {
      if (url.endsWith('/v1/models')) {
        return jsonResponse({
          data: [{ id: 'qwen3.8', root: 'Qwen/Qwen3.8-Test', max_model_len: 131072 }],
        });
      }
      if (url.includes('/api/models/Qwen/Qwen3.8-Test')) {
        return jsonResponse({
          id: 'Qwen/Qwen3.8-Test',
          config: { model_type: 'qwen3_5', tokenizer_config: { chat_template: '{{ messages }}' } },
        });
      }
      return jsonResponse({}, 404);
    });
    seedNoPresets();
    const inputSpy = vi.spyOn(vscode.window, 'showInputBox');

    const result = await resolveModelConfigForAddSafely(
      fakeOutput(), extContext, 'qwen3.8:Think', 'http://gw-mode:8000', undefined, undefined,
      undefined, 'umixer',
    );

    // Row found by the catalog half (context came from it: no manual prompt),
    // HF looked up by the row's root, and the SAVED config keeps the mode suffix.
    expect(inputSpy).not.toHaveBeenCalled();
    expect(result!.modelConfig.contextWindow).toBeUndefined();
    expect(result!.modelConfig.family).toBe('qwen3_5');
    expect(result!.modelConfig.vllmModelId).toBe('qwen3.8:Think');
    expect(fetchFn.mock.calls.some(([u]) => String(u).includes('huggingface.co/api/models/Qwen/Qwen3.8-Test'))).toBe(true);
    expect(fetchFn.mock.calls.some(([u]) => String(u).includes('qwen3.8:Think'))).toBe(false);
  });
});

describe('the OpenRouter route (via resolveModelConfigForAddSafely)', () => {
  const extContext = { extensionUri: vscode.Uri.file('/ext') } as any;
  const fakeOutput = () => ({ appendLine: vi.fn(), show: vi.fn() }) as any;

  const jsonResponse = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  /** Seed the mock workspace.fs with no preset files. */
  const seedNoPresets = () => {
    (vscode as any).workspace._mockFsReadDirectory = () => Promise.resolve([]);
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete (vscode as any).workspace._mockFsReadDirectory;
    delete (vscode as any).workspace._mockFsReadFile;
  });

  it('routes OpenRouter models to exact-model discovery — no HF, no presets, no fabricated cap', async () => {
    seedNoPresets();
    const fetchFn = vi.fn(async (url: string) => {
      if (String(url).endsWith('/v1/models')) {
        // The catalog is the deterministic metadata source (exact-id match).
        return jsonResponse({
          data: [{
            id: 'x-ai/grok-4.6',
            name: 'Grok 4.6',
            context_length: 500000,
            top_provider: { context_length: 500000 },
            supported_parameters: ['tools', 'reasoning', 'reasoning_effort'],
            reasoning: {
              mandatory: true,
              supported_efforts: ['xhigh', 'high', 'medium', 'low'],
              default_effort: 'high',
            },
          }],
        });
      }
      return jsonResponse({}, 404);
    });
    vi.stubGlobal('fetch', fetchFn);
    const infoSpy = vi.spyOn(vscode.window, 'showInformationMessage').mockResolvedValue(undefined as any);

    const result = await resolveModelConfigForAddSafely(
      fakeOutput(), extContext, 'x-ai/grok-4.6', 'https://openrouter.ai/api', undefined,
      undefined, undefined, 'openrouter',
    );

    expect(result).not.toBeNull();
    // The OpenRouter catalog (/v1/models) is the ONLY call — HF and the
    // local-server probe are never touched, and no preset dialog is shown.
    expect(fetchFn.mock.calls.some(([u]) => String(u).includes('/v1/models'))).toBe(true);
    expect(fetchFn.mock.calls.some(([u]) => String(u).includes('/v1/model/'))).toBe(false);
    expect(fetchFn.mock.calls.some(([u]) => String(u).includes('/api/models/'))).toBe(false);
    expect(infoSpy).not.toHaveBeenCalled();
    // Thinking modes came from the reasoning object, not fabricated.
    expect(result!.modelConfig.modelModes?.high).toEqual({ reasoning: { enabled: true, effort: 'high' } });
    // No API completion cap → 10% of the context window, hard-capped at 81920.
    // floor(500000 × 0.1) = 50000 < 81920 → 50000, then halved into an Output
    // length ladder (head = default = rung closest to 10% of the window).
    expect(result!.suggestedMaxOutputTokens).toBeUndefined();
    expect(result!.modelConfig.maxOutputTokens).toEqual([50000, 25000, 16384]);
    expect(result!.summary.join('\n')).not.toContain('HuggingFace');
  });
});

describe('resolveModelConfigForAddSafely', () => {
  const extContext = { extensionUri: vscode.Uri.file('/ext') } as any;
  const output = { appendLine: vi.fn(), show: vi.fn() } as any;

  const jsonResponse = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete (vscode as any).workspace._mockFsReadDirectory;
    delete (vscode as any).workspace._mockFsReadFile;
  });

  it('logs the backend-specific detail and returns null instead of letting the strict error escape', async () => {
    // No presets, and the requested model simply is not served here: the strict
    // resolver throws a plain error (no metadata gap), so the manual
    // context-window prompt never appears and the failure reaches the wrapper.
    (vscode as any).workspace._mockFsReadDirectory = () => Promise.resolve([]);
    vi.stubGlobal('fetch', vi.fn(async () =>
      jsonResponse({ data: [{ id: 'some-other-model', max_model_len: 4096 }] })
    ));
    const errSpy = vi.spyOn(vscode.window, 'showErrorMessage').mockResolvedValue(undefined);

    const result = await resolveModelConfigForAddSafely(
      output, extContext, 'unknown-model', 'http://host:8000'
    );

    // The strict policy refuses to serve — the wrapper converts the throw into a
    // logged, user-facing error AND a popup (so the user knows it failed), with
    // the full detail in the output channel. Returns null (nothing saved).
    expect(result).toBeNull();
    expect(output.appendLine).toHaveBeenCalledWith(
      expect.stringContaining('[ERROR] Auto-configure failed for "unknown-model"'),
    );
    // Popup so the user KNOWS; the output channel carries the full detail.
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('is not served'));
    expect(output.show).toHaveBeenCalledWith(true);
  });
});
