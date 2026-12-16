import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { clearRuntimeLimitsCache, detectServerType, listServerModels, resolveRuntimeLimits } from '../src/core/backends/runtimeLimits.js';
import { resetOpenRouterCaches } from '../src/core/backends/openRouter.js';

// The resolver's short-TTL memo (and the OpenRouter catalog memo behind the
// openrouter case) must never survive a test boundary: each test stubs its
// own fetch and expects the resolver to actually call it.
beforeEach(() => {
  clearRuntimeLimitsCache();
  resetOpenRouterCaches();
});

/**
 * runtimeLimits.ts: per-backend runtime context-window resolution and server-type
 * detection. Nothing here reads user settings, so the only fixture is fetch.
 */

/** Build a Response-like object. Each call returns a fresh instance because
 *  a Response body can only be consumed once. */
function jsonResponse(status: number, body: any): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** Mock fetch implementation that always returns a fresh Response for the given status. */
function alwaysReturn(status: number, body: any = {}) {
  return () => Promise.resolve(jsonResponse(status, body));
}

describe('resolveRuntimeLimits — per-backend limits and retry', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('retries once then rejects on persistent 503', async () => {
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(alwaysReturn(503, { error: 'unavailable' }) as any);
    await expect(resolveRuntimeLimits('vllm', 'http://test', {}, 'test-model')).rejects.toThrow();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('succeeds on second attempt after 502', async () => {
    const calls: Array<Response> = [];
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      () => {
        if (calls.length === 0) {
          calls.push(jsonResponse(502, { error: 'bad gateway' }));
          return Promise.resolve(calls[calls.length - 1]);
        }
        calls.push(jsonResponse(200, { data: [{ id: 'm1', object: 'model', owned_by: 'test', max_model_len: 4096 }] }));
        return Promise.resolve(calls[calls.length - 1]);
      }
    );
    const ctx = await resolveRuntimeLimits('vllm', 'http://test', {}, 'm1');
    expect(ctx.contextWindow).toBe(4096);
    expect(ctx.maxOutputTokens).toBeUndefined();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('vllm: reads max_model_len from /v1/models, exactly one call', async () => {
    const calls: Array<string> = [];
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((url: any) => {
      const u = String(url);
      calls.push(u);
      return Promise.resolve(jsonResponse(200, {
        data: [{ id: 'test-model', object: 'model', owned_by: 'test', max_model_len: 4096 }],
      }));
    });
    const ctx = await resolveRuntimeLimits('vllm', 'http://test', {}, 'test-model');
    expect(ctx.contextWindow).toBe(4096);
    expect(ctx.maxOutputTokens).toBeUndefined();
    expect(calls).toEqual(['http://test/v1/models']);
  });

  it('vllm: throws (no fabrication) when max_model_len is missing or zero', async () => {
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(alwaysReturn(200, {
      data: [{ id: 'test-model', object: 'model', owned_by: 'test' }],
    }) as any);
    await expect(resolveRuntimeLimits('vllm', 'http://test', {}, 'test-model'))
      .rejects.toThrow(/max_model_len/);
    // Error names backend + model + endpoint + field + correction.
    await expect(resolveRuntimeLimits('vllm', 'http://test', {}, 'test-model'))
      .rejects.toThrow(/vLLM model "test-model"/);
  });

  it('vllm: falls back to the configured contextWindow when the server reports none (gateway shape)', async () => {
    // Metadata-stripping gateway: the entry exists, max_model_len does not.
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(alwaysReturn(200, {
      data: [{ id: 'dsv4flash', object: 'model', owned_by: 'gateway' }],
    }) as any);
    const ctx = await resolveRuntimeLimits('vllm', 'http://test', {}, 'dsv4flash', 262144);
    expect(ctx.contextWindow).toBe(262144);
  });

  it('vllm: a server-reported max_model_len outranks the configured contextWindow', async () => {
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(alwaysReturn(200, {
      data: [{ id: 'm1', object: 'model', owned_by: 'test', max_model_len: 4096 }],
    }) as any);
    const ctx = await resolveRuntimeLimits('vllm', 'http://test', {}, 'm1', 999999);
    expect(ctx.contextWindow).toBe(4096);
  });

  it('vllm: configured contextWindow never resurrects a model absent from /v1/models', async () => {
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(alwaysReturn(200, { data: [] }) as any);
    await expect(resolveRuntimeLimits('vllm', 'http://test', {}, 'missing', 262144))
      .rejects.toThrow(/is not served/);
  });

  it('vllm: rejects an invalid configured contextWindow instead of fabricating a limit', async () => {
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(alwaysReturn(200, {
      data: [{ id: 'm1', object: 'model', owned_by: 'gateway' }],
    }) as any);
    await expect(resolveRuntimeLimits('vllm', 'http://test', {}, 'm1', 262144.5))
      .rejects.toThrow(/positive max_model_len/);
    // Same guard as the UI prompts and validateConfig: below ~50k Copilot has
    // no usable headroom, so a sub-50k fallback is refused, not half-served.
    await expect(resolveRuntimeLimits('vllm', 'http://test', {}, 'm1', 40000))
      .rejects.toThrow(/positive max_model_len/);
    // NO upper bound (owner ruling): a giant entry is the user's business.
    const huge = await resolveRuntimeLimits('vllm', 'http://test', {}, 'm1', 1e30);
    expect(huge.contextWindow).toBe(1e30);
  });

  it('openrouter: resolves limits from the model catalog by EXACT id via the module', async () => {
    const calls: Array<string> = [];
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((url: any) => {
      const u = String(url);
      calls.push(u);
      return Promise.resolve(jsonResponse(200, {
        data: [
          { id: 'deepseek/deepseek-chat', context_length: 163840, top_provider: { context_length: 128000, max_completion_tokens: 16000 }, per_request_limits: null },
        ],
      }));
    });
    const limits = await resolveRuntimeLimits('openrouter', 'ignored', {}, 'deepseek/deepseek-chat');
    expect(limits.contextWindow).toBe(128000);
    expect(limits.maxOutputTokens).toBe(16000);
    // The module owns the OpenRouter API base; `serverUrl` is ignored, and the
    // catalog (/v1/models) is the deterministic metadata source.
    expect(calls).toEqual(['https://openrouter.ai/api/v1/models']);
  });

  it('openrouter: resolves a :free id to the FREE catalog entry by exact match', async () => {
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      return Promise.resolve(jsonResponse(200, {
        data: [
          { id: 'deepseek/deepseek-chat', context_length: 163840, pricing: { prompt: '0.000000274', completion: '0.0000010287' } },
          { id: 'deepseek/deepseek-chat:free', context_length: 8192, pricing: { prompt: '0', completion: '0' } },
        ],
      }));
    });
    const limits = await resolveRuntimeLimits('openrouter', 'ignored', {}, 'deepseek/deepseek-chat:free');
    expect(limits.contextWindow).toBe(8192); // the FREE entry's window, not the paid model's
    expect(String(fetchSpy.mock.calls[0][0])).toBe('https://openrouter.ai/api/v1/models');
  });

  it('lmstudio: reads the live loaded-instance context_length, else max_context_length', async () => {
    const calls: Array<string> = [];
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((url: any) => {
      const u = String(url);
      calls.push(u);
      return Promise.resolve(jsonResponse(200, {
        models: [{
          key: 'lm-model',
          id: 'lm-model',
          max_context_length: 131072,
          loaded_instances: [{ config: { context_length: 65536 } }],
        }],
      }));
    });
    const ctx = await resolveRuntimeLimits('lmstudio', 'http://test', {}, 'lm-model');
    expect(ctx.contextWindow).toBe(65536); // live loaded-instance window preferred over configured
    expect(calls).toEqual(['http://test/api/v1/models']); // strict switch — no /v1/models probe
  });

  it('lmstudio: throws (no fabrication) when no context_length is reported', async () => {
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(alwaysReturn(200, {
      models: [{ key: 'lm-model', id: 'lm-model' }],
    }) as any);
    await expect(resolveRuntimeLimits('lmstudio', 'http://test', {}, 'lm-model'))
      .rejects.toThrow(/LM Studio model "lm-model"/);
  });

  it('llamacpp: reads /props default_generation_settings.n_ctx with router-mode model param', async () => {
    const calls: Array<string> = [];
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((url: any) => {
      const u = String(url);
      calls.push(u);
      return Promise.resolve(jsonResponse(200, {
        default_generation_settings: { n_ctx: 8192 },
      }));
    });
    const ctx = await resolveRuntimeLimits('llamacpp', 'http://test', {}, 'my model/name');
    expect(ctx.contextWindow).toBe(8192);
    expect(calls).toEqual(['http://test/props?model=my%20model%2Fname']);
  });

  it('llamacpp: passes auth headers to /props and throws a named error when n_ctx is missing', async () => {
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(alwaysReturn(200, {}) as any);
    await expect(resolveRuntimeLimits('llamacpp', 'http://test', { Authorization: 'Bearer k' }, 'm'))
      .rejects.toThrow(/llama\.cpp model "m"/);
    const headers = (fetchSpy.mock.calls[0][1] as any).headers as Record<string, string>;
    expect(headers['Authorization']).toBe('Bearer k');
  });

  it('ollama: reads /api/ps context_length for a loaded model', async () => {
    const calls: Array<string> = [];
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((url: any) => {
      const u = String(url);
      calls.push(u);
      return Promise.resolve(jsonResponse(200, {
        models: [{ model: 'qwen', name: 'qwen:latest', context_length: 32768 }],
      }));
    });
    const ctx = await resolveRuntimeLimits('ollama', 'http://test', {}, 'qwen');
    expect(ctx.contextWindow).toBe(32768);
    expect(calls).toEqual(['http://test/api/ps']);
  });

  it('ollama: throws (no fabrication) when the model is not loaded', async () => {
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(alwaysReturn(200, { models: [] }) as any);
    await expect(resolveRuntimeLimits('ollama', 'http://test', {}, 'qwen'))
      .rejects.toThrow(/Ollama model "qwen" is not loaded/);
  });

  it('retries once then rejects on persistent 429', async () => {
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(alwaysReturn(429, {}) as any);
    await expect(resolveRuntimeLimits('vllm', 'http://test', {}, 'test-model')).rejects.toThrow();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('rejects on non-retryable 400', async () => {
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(alwaysReturn(400, { error: 'bad' }) as any);
    await expect(resolveRuntimeLimits('vllm', 'http://test', {}, 'test-model')).rejects.toThrow();
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it('retries once then rejects on persistent network error', async () => {
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed'));
    await expect(resolveRuntimeLimits('vllm', 'http://test', {}, 'test-model')).rejects.toThrow();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('succeeds on retry after initial network error', async () => {
    const calls: Array<Response> = [];
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      () => {
        if (calls.length === 0) {
          calls.push(jsonResponse(500, {}));
          return Promise.reject(new TypeError('fetch failed'));
        }
        calls.push(jsonResponse(500, {}));
        return Promise.resolve(jsonResponse(200, { data: [{ id: 'm1', object: 'model', owned_by: 'test', max_model_len: 4096 }] }));
      }
    );
    const ctx = await resolveRuntimeLimits('vllm', 'http://test', {}, 'm1');
    expect(ctx.contextWindow).toBe(4096);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('rejects on AbortError (timeout) without retry', async () => {
    const abortErr = new Error('The operation was aborted');
    abortErr.name = 'AbortError';
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(abortErr);
    await expect(resolveRuntimeLimits('vllm', 'http://test', {}, 'test-model')).rejects.toThrow();
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it('includes the model server requestHeaders in the request', async () => {
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(alwaysReturn(200, { data: [{ id: 'test-model', object: 'model', owned_by: 'test', max_model_len: 4096 }] }) as any);
    await resolveRuntimeLimits('vllm', 'http://test', { 'X-Tenant-ID': 'abc123', 'X-Custom': 'hello' }, 'test-model');
    const headers = (fetchSpy.mock.calls[0][1] as any).headers as Record<string, string>;
    expect(headers['X-Tenant-ID']).toBe('abc123');
    expect(headers['X-Custom']).toBe('hello');
  });

  it('passes auth headers from requestHeaders through unchanged', async () => {
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(alwaysReturn(200, { data: [{ id: 'test-model', object: 'model', owned_by: 'test', max_model_len: 4096 }] }) as any);
    await resolveRuntimeLimits('vllm', 'http://test', { 'Authorization': 'Basic my-override', 'X-API-Key': 'k' }, 'test-model');
    const headers = (fetchSpy.mock.calls[0][1] as any).headers as Record<string, string>;
    expect(headers['Authorization']).toBe('Basic my-override');
    expect(headers['X-API-Key']).toBe('k');
  });

  it('empty requestHeaders object does not add any headers', async () => {
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(alwaysReturn(200, { data: [{ id: 'test-model', object: 'model', owned_by: 'test', max_model_len: 4096 }] }) as any);
    await resolveRuntimeLimits('vllm', 'http://test', {}, 'test-model');
    const headers = (fetchSpy.mock.calls[0][1] as any).headers as Record<string, string>;
    expect(Object.keys(headers).length).toBe(0);
  });
});

describe('detectServerType', () => {
  const jsonResponse = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('classifies vLLM from a matching max_model_len, first', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      () => Promise.resolve(jsonResponse({ data: [{ id: 'm', object: 'model', owned_by: 'org', max_model_len: 8192 }] }))
    );
    expect(await detectServerType('http://test', {}, 'm')).toBe('vllm');
    // The /version gateway-name probe answers first (this payload carries no
    // `name` -> not a gateway), then the positive vLLM signature hits — no
    // further probes.
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('classifies OpenRouter by host (API base) without probing local signatures', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ data: [] }));
    expect(await detectServerType('https://openrouter.ai/api', {}, 'nvidia/nemotron-3.5-lightning:free')).toBe('openrouter');
    expect(fetchSpy).not.toHaveBeenCalled(); // host arm short-circuits — no probes
  });

  it('classifies OpenRouter by host (model-page URL) without probing', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ data: [] }));
    expect(await detectServerType('https://openrouter.ai/nvidia/nemotron-3.5-lightning:free', {}, 'nvidia/nemotron-3.5-lightning:free')).toBe('openrouter');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('does not treat a non-openrouter host as OpenRouter', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      () => Promise.resolve(jsonResponse({ data: [{ id: 'm', object: 'model', owned_by: 'mystery' }] }))
    );
    expect(await detectServerType('https://openrouter.example.com', {}, 'm')).toBe('vllm');
    expect(fetchSpy).toHaveBeenCalled(); // fell through to the probe path
  });

  it('classifies the stripped-gateway shape (listed, no max_model_len, no other signature) as vllm', async () => {
    // Metadata-stripping proxy: synthesized /v1/models entries without max_model_len,
    // every native backend endpoint 404s. Classification is safe — the resolver
    // still refuses to serve without a real or manually configured contextWindow.
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((url: any) => {
      if (String(url).includes('/v1/models')) {
        return Promise.resolve(jsonResponse({ data: [{ id: 'm', object: 'model', owned_by: 'gateway' }] }));
      }
      return Promise.resolve(new Response('route not found', { status: 404 }));
    });
    expect(await detectServerType('http://gateway', {}, 'm')).toBe('vllm');
    const urls = fetchSpy.mock.calls.map((c: any) => String(c[0]));
    expect(urls).toEqual(['http://gateway/version', 'http://gateway/v1/models', 'http://gateway/api/v1/models', 'http://gateway/api/ps']);
  });

  it('classifies llama.cpp from owned_by "llamacpp"', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      () => Promise.resolve(jsonResponse({ data: [{ id: 'm', object: 'model', owned_by: 'llamacpp' }] }))
    );
    expect(await detectServerType('http://test', {}, 'm')).toBe('llamacpp');
    expect(fetchSpy).toHaveBeenCalledTimes(2); // /version (no name) + /v1/models
  });

  it('classifies LM Studio via /api/v1/models models[].key shape', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((url: any) => {
      if (String(url).includes('/api/v1/models')) {
        return Promise.resolve(jsonResponse({ models: [{ key: 'm', id: 'm' }] }));
      }
      return Promise.resolve(jsonResponse({ data: [{ id: 'm', object: 'model', owned_by: 'organization_owner' }] }));
    });
    expect(await detectServerType('http://test', {}, 'm')).toBe('lmstudio');
    const urls = fetchSpy.mock.calls.map((c: any) => String(c[0]));
    expect(urls).toEqual(['http://test/version', 'http://test/v1/models', 'http://test/api/v1/models']);
  });

  it('classifies Ollama via /api/ps {models:[...]} even when owned_by is a username (not "library")', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((url: any) => {
      if (String(url).includes('/api/ps')) {
        return Promise.resolve(jsonResponse({ models: [{ name: 'm', model: 'm:latest', context_length: 4096 }] }));
      }
      if (String(url).includes('/api/v1/models')) {
        return Promise.resolve(jsonResponse({ error: 'nope' }, 404));
      }
      return Promise.resolve(jsonResponse({ data: [{ id: 'm', object: 'model', owned_by: 'some-user' }] }));
    });
    expect(await detectServerType('http://test', {}, 'm')).toBe('ollama');
    const urls = fetchSpy.mock.calls.map((c: any) => String(c[0]));
    expect(urls).toEqual(['http://test/version', 'http://test/v1/models', 'http://test/api/v1/models', 'http://test/api/ps']);
  });

  it('continues on 404 for a probe endpoint instead of throwing', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((url: any) => {
      if (String(url).includes('/api/ps')) {
        return Promise.resolve(jsonResponse({ models: [{ name: 'm' }] }));
      }
      return Promise.resolve(jsonResponse({ error: 'nope' }, 404));
    });
    expect(await detectServerType('http://test', {}, 'm')).toBe('ollama');
    const urls = fetchSpy.mock.calls.map((c: any) => String(c[0]));
    expect(urls).toEqual(['http://test/version', 'http://test/v1/models', 'http://test/api/v1/models', 'http://test/api/ps']);
  });

  it('rejects a 200-invalid-shape signature and keeps probing', async () => {
    // /api/v1/models returns 200 but NOT the LM Studio models[].key shape.
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((url: any) => {
      if (String(url).includes('/api/ps')) {
        return Promise.resolve(jsonResponse({ models: [{ name: 'm' }] }));
      }
      if (String(url).includes('/api/v1/models')) {
        return Promise.resolve(jsonResponse({ data: [{ id: 'm' }] }));
      }
      return Promise.resolve(jsonResponse({ data: [{ id: 'm', object: 'model', owned_by: 'other' }] }));
    });
    expect(await detectServerType('http://test', {}, 'm')).toBe('ollama');
    const urls = fetchSpy.mock.calls.map((c: any) => String(c[0]));
    expect(urls).toEqual(['http://test/version', 'http://test/v1/models', 'http://test/api/v1/models', 'http://test/api/ps']);
  });

  it('treats a 200 non-JSON probe body as invalid-signature and keeps probing', async () => {
    // /api/v1/models returns 200 with HTML — invalid signature, NOT an error.
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((url: any) => {
      if (String(url).includes('/api/ps')) {
        return Promise.resolve(jsonResponse({ models: [{ name: 'm' }] }));
      }
      return Promise.resolve(new Response('<html>not json</html>', { status: 200, headers: { 'content-type': 'text/html' } }));
    });
    expect(await detectServerType('http://test', {}, 'm')).toBe('ollama');
    const urls = fetchSpy.mock.calls.map((c: any) => String(c[0]));
    expect(urls).toEqual(['http://test/version', 'http://test/v1/models', 'http://test/api/v1/models', 'http://test/api/ps']);
  });

  it('throws "unsupported server" naming every expected signature when nothing matches', async () => {
    // The target model appears in NO listing — the generic gateway fallback
    // needs the model itself, not just an OpenAI-shaped endpoint.
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      () => Promise.resolve(jsonResponse({ data: [{ id: 'other-model', object: 'model', owned_by: 'mystery' }] }))
    );
    await expect(detectServerType('http://test', {}, 'm')).rejects.toThrow(/Unsupported server/);
    await expect(detectServerType('http://test', {}, 'm')).rejects.toThrow(/vLLM/);
    await expect(detectServerType('http://test', {}, 'm')).rejects.toThrow(/LM Studio/);
    await expect(detectServerType('http://test', {}, 'm')).rejects.toThrow(/Ollama/);
  });

  it('throws immediately on auth failure (never treats it as "not this signature")', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      () => Promise.resolve(new Response(JSON.stringify({ error: 'forbidden' }), { status: 403, headers: { 'content-type': 'application/json' } }))
    );
    await expect(detectServerType('http://test', {}, 'm')).rejects.toThrow(/HTTP 403/);
  });

  it('a hard aux-probe failure (403/405) does not abort when /v1/models listed the model', async () => {
    // WAF/proxy shape: unknown paths answered with 403/405 instead of 404.
    // The stripped-gateway candidate already proved an OpenAI-compatible
    // server serves the model — an aux probe that cannot answer cannot claim
    // it, and must not report the working gateway as "unsupported".
    vi.spyOn(globalThis, 'fetch').mockImplementation((url: any) => {
      if (String(url).includes('/v1/models')) {
        return Promise.resolve(jsonResponse({ data: [{ id: 'm', object: 'model', owned_by: 'gateway' }] }));
      }
      if (String(url).includes('/api/ps')) return Promise.resolve(jsonResponse({}, 405));
      return Promise.resolve(jsonResponse({ error: 'forbidden' }, 403));
    });
    expect(await detectServerType('http://gateway', {}, 'm')).toBe('vllm');
  });

  it('a hard aux-probe failure still aborts when NO candidate was listed', async () => {
    // Without a /v1/models candidate the gateway fallback cannot fire, so the
    // 403 is the only real diagnostic and must not be swallowed.
    vi.spyOn(globalThis, 'fetch').mockImplementation((url: any) => {
      if (String(url).includes('/v1/models')) {
        return Promise.resolve(jsonResponse({ data: [{ id: 'other', object: 'model', owned_by: 'x' }] }));
      }
      return Promise.resolve(jsonResponse({ error: 'forbidden' }, 403));
    });
    await expect(detectServerType('http://test', {}, 'm')).rejects.toThrow(/HTTP 403/);
  });

  it('classifies a umixer gateway from the /version name signature, nothing else probed', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((url: any) => {
      if (String(url).endsWith('/version')) {
        return Promise.resolve(jsonResponse({ name: 'umixer', version: '0.0.3', config: '/config' }));
      }
      return Promise.resolve(jsonResponse({ data: [{ id: 'm', object: 'model', owned_by: 'lab', max_model_len: 262144 }] }));
    });
    expect(await detectServerType('http://gw', {}, 'm')).toBe('umixer');
    // Positive self-description first — a stated-window gateway would
    // otherwise masquerade as bare vLLM (its rows carry max_model_len too).
    const urls = fetchSpy.mock.calls.map((c: any) => String(c[0]));
    expect(urls).toEqual(['http://gw/version']);
  });

  it('does not claim umixer for a bare vLLM /version payload (no name field)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((url: any) => {
      if (String(url).endsWith('/version')) {
        return Promise.resolve(jsonResponse({ version: '0.11.0' }));
      }
      return Promise.resolve(jsonResponse({ data: [{ id: 'm', object: 'model', owned_by: 'org', max_model_len: 8192 }] }));
    });
    expect(await detectServerType('http://test', {}, 'm')).toBe('vllm');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('a 401 /version cannot claim the name and falls through to ordinary classification', async () => {
    // Wrong/no token: the gate answers 401 before routing. The probe cannot
    // read a name from a locked door — ordinary signatures classify instead.
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((url: any) => {
      if (String(url).endsWith('/version')) {
        return Promise.resolve(jsonResponse({ error: { message: 'missing or invalid bearer token', type: 'invalid_request_error', code: 401 } }, 401));
      }
      return Promise.resolve(jsonResponse({ data: [{ id: 'm', object: 'model', owned_by: 'org', max_model_len: 8192 }] }));
    });
    expect(await detectServerType('http://gw', {}, 'm')).toBe('vllm');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});

// /v1/models signature detection moved to serverSettingsView.test.ts: the
// logic merged into resolveDetectedServerType (its only production caller).

// ─── umixer gateway: limits resolution through the governed catalog ───

describe('resolveRuntimeLimits — umixer gateway', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reads the operator-stated window from the gateway /v1/models row', async () => {
    const calls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((url: any) => {
      calls.push(String(url));
      return Promise.resolve(jsonResponse(200, {
        data: [{ id: 'qwen3.8', object: 'model', created: 0, owned_by: 'Home Lab vLLM', max_model_len: 262144, context_length: 262144 }],
      }));
    });
    const ctx = await resolveRuntimeLimits('umixer', 'http://gw', {}, 'qwen3.8');
    expect(ctx.contextWindow).toBe(262144);
    // The gateway catalog is the whole metadata surface — no extra probes.
    expect(calls).toEqual(['http://gw/v1/models']);
  });

  it('a :Mode wire id resolves on its bare catalog row (the suffix is the gateway\'s to route)', async () => {
    // The whole reason a picker model can carry `qwen3.8:Think` on the wire
    // while every server-side surface speaks `qwen3.8`. Without the shared
    // strip this lookup misses the row and the preset is dropped from the
    // picker — the F1 regression, welded shut.
    const calls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((url: any) => {
      calls.push(String(url));
      return Promise.resolve(jsonResponse(200, {
        data: [{ id: 'qwen3.8', object: 'model', created: 0, owned_by: 'Home Lab vLLM', max_model_len: 262144, context_length: 262144 }],
      }));
    });
    const ctx = await resolveRuntimeLimits('umixer', 'http://gw:8199', {}, 'qwen3.8:Think');
    expect(ctx.contextWindow).toBe(262144);
    expect(calls).toEqual(['http://gw:8199/v1/models']);
  });

  it('applies the configured fallback when the gateway stated no window', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(alwaysReturn(200, {
      data: [{ id: 'qwen3.8', object: 'model', created: 0, owned_by: 'Home Lab vLLM' }],
    }) as any);
    const ctx = await resolveRuntimeLimits('umixer', 'http://gw', {}, 'qwen3.8', 262144);
    expect(ctx.contextWindow).toBe(262144);
  });

  it('refuses to invent a window: the error names the gateway knob, not a stripped field', async () => {
    // The gateway INVENTS NO NUMBERS by contract — absence means the operator
    // stated nothing, a different truth than a proxy stripping max_model_len.
    vi.spyOn(globalThis, 'fetch').mockImplementation(alwaysReturn(200, {
      data: [{ id: 'qwen3.8', object: 'model', created: 0, owned_by: 'Home Lab vLLM' }],
    }) as any);
    await expect(resolveRuntimeLimits('umixer', 'http://gw', {}, 'qwen3.8'))
      .rejects.toThrow(/Gateway model "qwen3.8" reports no context window/);
  });

  it('a catalog miss is the same loud "not served" as every vLLM-shaped backend', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(alwaysReturn(200, { data: [] }) as any);
    await expect(resolveRuntimeLimits('umixer', 'http://gw', {}, 'ghost'))
      .rejects.toThrow(/Gateway model "ghost" is not served/);
  });
});

// ─── Short-TTL memo (audit P6-2: per-model probe storms collapse to one) ───

describe('resolveRuntimeLimits memo (P6-2)', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const vllmOk = () =>
    jsonResponse(200, { data: [{ id: 'm1', object: 'model', owned_by: 'test', max_model_len: 4096 }] });

  it('parallel resolves of one server+model share ONE fetch (the discovery burst this exists for)', async () => {
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(vllmOk()));
    const results = await Promise.all(
      Array.from({ length: 10 }, () => resolveRuntimeLimits('vllm', 'http://test', {}, 'm1')),
    );
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(results.every((r) => r.contextWindow === 4096)).toBe(true);
  });

  it('different headers on one URL never share a resolution (credential separation)', async () => {
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(vllmOk()));
    await resolveRuntimeLimits('vllm', 'http://test', { Authorization: 'Bearer a' }, 'm1');
    await resolveRuntimeLimits('vllm', 'http://test', { Authorization: 'Bearer b' }, 'm1');
    await resolveRuntimeLimits('vllm', 'http://test', { Authorization: 'Bearer a' }, 'm1');
    // Two probes (a and b); the third call reuses a's resolution.
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('failures are not sticky: the successful list probe is reused briefly, a clear re-probes live', async () => {
    let first = true;
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      const res = first ? jsonResponse(200, { data: [] }) : vllmOk();
      first = false;
      return Promise.resolve(res);
    });
    await expect(resolveRuntimeLimits('vllm', 'http://test', {}, 'm1')).rejects.toThrow(/is not served/);
    // The failed LOOKUP is not cached, but the list fetch it made SUCCEEDED and
    // is memoized for the TTL: the immediate retry sees the same empty answer
    // WITHOUT re-probing. This is the accepted 5 s staleness window.
    await expect(resolveRuntimeLimits('vllm', 'http://test', {}, 'm1')).rejects.toThrow(/is not served/);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    // A settings edit / Test & Refresh drops both layers: live re-probe finds it.
    clearRuntimeLimitsCache();
    const limits = await resolveRuntimeLimits('vllm', 'http://test', {}, 'm1');
    expect(limits.contextWindow).toBe(4096);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('clearRuntimeLimitsCache forces a fresh probe (the settings-edit / Test & Refresh path)', async () => {
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(vllmOk()));
    await resolveRuntimeLimits('vllm', 'http://test', {}, 'm1');
    clearRuntimeLimitsCache();
    await resolveRuntimeLimits('vllm', 'http://test', {}, 'm1');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('different models on one server share ONE list fetch, sequentially (the F1 layer)', async () => {
    // The lookup memo is keyed by model, so this is the list layer's job:
    // ten configured models on one box = ONE /v1/models per pass, even
    // resolved one after another (the Test & Refresh order).
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(jsonResponse(200, {
        data: [
          { id: 'm1', object: 'model', owned_by: 'test', max_model_len: 4096 },
          { id: 'm2', object: 'model', owned_by: 'test', max_model_len: 8192 },
        ],
      })),
    );
    const a = await resolveRuntimeLimits('vllm', 'http://test', {}, 'm1');
    const b = await resolveRuntimeLimits('vllm', 'http://test', {}, 'm2');
    expect(a.contextWindow).toBe(4096);
    expect(b.contextWindow).toBe(8192);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0][0])).toBe('http://test/v1/models');
  });
});

// ─── listServerModels (audit P13-2 shared probe core) ──────────────────────

describe('listServerModels (P13-2)', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('vLLM shape: ids + the detection fields, from /v1/models', async () => {
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(jsonResponse(200, {
        data: [
          { id: 'a', object: 'model', owned_by: 'vllm', max_model_len: 1234 },
          { id: 'b', object: 'model', owned_by: 'llamacpp' },
        ],
      })),
    );
    const entries = await listServerModels('vllm', 'http://test');
    expect(String(fetchSpy.mock.calls[0][0])).toBe('http://test/v1/models');
    expect(entries).toEqual([
      { id: 'a', ownedBy: 'vllm', maxModelLen: 1234 },
      { id: 'b', ownedBy: 'llamacpp', maxModelLen: undefined },
    ]);
  });

  it('LM Studio lists model KEYS from its own endpoint and never fakes a vLLM signature', async () => {
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(jsonResponse(200, { models: [{ key: 'org/mdl', max_context_length: 8192 }] })),
    );
    const entries = await listServerModels('lmstudio', 'http://test');
    expect(String(fetchSpy.mock.calls[0][0])).toBe('http://test/api/v1/models');
    // No ownedBy/maxModelLen: the backend detector must not read a vLLM/llama.cpp
    // signature out of an LM Studio probe (that would flip detection to 'vllm').
    expect(entries).toEqual([{ id: 'org/mdl' }]);
  });

  it('Ollama lists loaded models from api/ps', async () => {
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(jsonResponse(200, { models: [{ model: 'qwen3:latest', context_length: 4096 }] })),
    );
    const entries = await listServerModels('ollama', 'http://test');
    expect(String(fetchSpy.mock.calls[0][0])).toBe('http://test/api/ps');
    expect(entries).toEqual([{ id: 'qwen3:latest' }]);
  });

  it('HTTP failure carries the status (auth classification) and never retries: live-status probe', async () => {
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(alwaysReturn(403) as any);
    await expect(listServerModels('vllm', 'http://test')).rejects.toMatchObject({ status: 403 });
    // Unlike the resolver, the probe core must NOT burn a retry - the old raw
    // probes never retried either, and a backoff in front of a progress UI is a lie.
    // (Rejections are never memoized, so the failed probe really did run once.)
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('a Test & Refresh pass costs ONE fetch per server: group probe and context resolver share it', async () => {
    // The double-fetch finding: listServerModels used to bypass the list memo
    // while the resolver fetched the same /v1/models again right after it.
    // Both now read layer 1 - the pass's group probe refills it and the
    // per-model resolver hits the settled entry.
    const vllmOk = () =>
      jsonResponse(200, { data: [{ id: 'm1', object: 'model', owned_by: 'test', max_model_len: 4096 }] });
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(vllmOk()));
    const entries = await listServerModels('vllm', 'http://test');
    const limits = await resolveRuntimeLimits('vllm', 'http://test', {}, 'm1');
    expect(entries.map((e) => e.id)).toEqual(['m1']);
    expect(limits.contextWindow).toBe(4096);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('repeat probes of one server share the memo; a clear re-probes live', async () => {
    const vllmOk = () =>
      jsonResponse(200, { data: [{ id: 'm1', object: 'model', owned_by: 'test', max_model_len: 4096 }] });
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(vllmOk()));
    await listServerModels('vllm', 'http://test');
    await listServerModels('vllm', 'http://test');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    // The start-of-pass clear is what keeps "Refresh" live truth.
    clearRuntimeLimitsCache();
    await listServerModels('vllm', 'http://test');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});
