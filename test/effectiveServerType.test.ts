import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ModelConfig } from '../src/core/config/config.js';
import { resetSessionGatewayTypes, resolveEffectiveServerType, serverEntryProbeModel } from '../src/core/backends/gatewayDetect.js';
import type { ServerEntry } from '../src/core/config/serverRegistry.js';

/**
 * `resolveEffectiveServerType` — the single choke point of the ONE-WEEK TEST
 * SCAFFOLDING (docs/umixer-rollout-switch.md). The contract pinned here:
 *  - an entry with NO stored serverType may be session-upgraded to 'umixer'
 *    by positive self-description at `GET /version`;
 *  - an EXPLICIT serverType (including "vllm") is law and never probes;
 *  - a failed or negative probe keeps the stored default.
 */
function jsonResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

const model = (server: string): ModelConfig => ({ id: 'm', vllmModelId: 'm', server });

describe('resolveEffectiveServerType', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  const servers: ServerEntry[] = [
    { id: 'untyped', serverUrl: 'http://a:8000' },
    { id: 'explicit-vllm', serverUrl: 'http://b:8000', serverType: 'vllm' },
    { id: 'gw', serverUrl: 'http://gw:8181', serverType: 'umixer' },
    { id: 'or', serverUrl: 'https://openrouter.ai/api', serverType: 'openrouter' },
  ];

  beforeEach(() => {
    resetSessionGatewayTypes();
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(200, { name: 'umixer', version: '1.2.3' }));
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('upgrades an untyped entry when the server self-describes as umixer', async () => {
    await expect(resolveEffectiveServerType(model('untyped'), servers)).resolves.toBe('umixer');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('keeps vLLM for an untyped entry whose probe says nothing about umixer', async () => {
    fetchSpy.mockResolvedValueOnce(jsonResponse(200, { version: '0.11.0' }));
    await expect(resolveEffectiveServerType(model('untyped'), servers)).resolves.toBe('vllm');
  });

  it('never probes an explicitly typed entry — explicit is law', async () => {
    await expect(resolveEffectiveServerType(model('explicit-vllm'), servers)).resolves.toBe('vllm');
    await expect(resolveEffectiveServerType(model('gw'), servers)).resolves.toBe('umixer');
    await expect(resolveEffectiveServerType(model('or'), servers)).resolves.toBe('openrouter');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('falls back to the stored default on dangling refs and missing models', async () => {
    await expect(resolveEffectiveServerType(model('ghost'), servers)).resolves.toBe('vllm');
    await expect(resolveEffectiveServerType(undefined, servers)).resolves.toBe('vllm');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('serverEntryProbeModel asks an entry as if it were a model', async () => {
    // The dashboard's gateway scan iterates entries directly; the probe model
    // must resolve through the SAME registry rules (first-wins per id).
    await expect(resolveEffectiveServerType(serverEntryProbeModel(servers[0]!), servers)).resolves.toBe('umixer');
    await expect(resolveEffectiveServerType(serverEntryProbeModel(servers[2]!), servers)).resolves.toBe('umixer');
    expect(fetchSpy).toHaveBeenCalledTimes(1); // only the untyped entry probed
  });
});
