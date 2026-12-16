import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  clearGatewayTopologies,
  gatewayCatalogId,
  getCachedGatewayTopology,
  getGatewayTopology,
  probeGateway,
  projectGatewayServers,
  pruneGatewayTopologies,
  type GatewayConfig,
} from '../src/core/backends/gateway.js';

/**
 * gateway.ts: the umixer integration's pure half — the version-signature
 * classifier, the wire-id to catalog-id strip every gateway comparison shares,
 * and the topology-to-virtual-card projection with its last-known-good memo.
 * The only stub is fetch; the projection itself takes plain data.
 */

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** Typed to the CONSUMED fields, exactly like GatewayConfig: the raw debug
 *  endpoint, modes, and every other contract key stay unnamed here. */
const CONFIG: GatewayConfig = {
  servers: [
    { id: 'lab', name: 'Home Lab vLLM', type: 'vllm', readonlyEndpoint: '/servers/lab/' },
    { id: 'fast', name: 'sglang box', type: 'sglang', readonlyEndpoint: '/servers/fast/' },
    { id: 'ollie', name: 'ollama', type: 'ollama', readonlyEndpoint: '/servers/ollie/' },
    { id: 'cloud', name: 'openrouter', type: 'openrouter', readonlyEndpoint: null },
  ],
  models: [
    { id: 'qwen3.8', serverId: 'lab' },
    { id: 'glm', serverId: 'fast' },
    { id: 'llama', serverId: 'ollie' },
    { id: 'claude-sonnet', serverId: 'cloud' },
  ],
};

afterEach(() => vi.restoreAllMocks());

describe('gatewayCatalogId', () => {
  it('strips the mode suffix down to the bare catalog id', () => {
    expect(gatewayCatalogId('qwen3.8:Think')).toBe('qwen3.8');
    // Only the FIRST colon starts the suffix; the catalog half never has one.
    expect(gatewayCatalogId('vendor/model:Think:Extra')).toBe('vendor/model');
  });

  it('leaves a suffix-free id untouched', () => {
    expect(gatewayCatalogId('deepseek/v4-pro')).toBe('deepseek/v4-pro');
  });
});

describe('probeGateway', () => {
  it('claims the type on the gateway self-description', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse(200, { name: 'umixer', version: '0.0.3', config: '/config' }),
    );
    expect(await probeGateway('http://gw:8181')).toBe(true);
  });

  it('stays false for a bare vLLM answer, HTTP failures, and network death', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    fetchSpy.mockResolvedValue(jsonResponse(200, { version: '0.11.0' }));
    expect(await probeGateway('http://a:1')).toBe(false);

    fetchSpy.mockResolvedValue(jsonResponse(200, { name: 'vllm' }));
    expect(await probeGateway('http://a:1')).toBe(false);

    fetchSpy.mockResolvedValue(jsonResponse(404, { error: 'nope' }));
    expect(await probeGateway('http://a:1')).toBe(false);

    fetchSpy.mockResolvedValue(jsonResponse(401, { error: 'unauthorized' }));
    expect(await probeGateway('http://a:1')).toBe(false);

    fetchSpy.mockRejectedValue(new Error('ECONNREFUSED'));
    expect(await probeGateway('http://a:1')).toBe(false);
  });
});

describe('projectGatewayServers', () => {
  it('projects one card per telemetry-bearing backend, joined on serverId', () => {
    const cards = projectGatewayServers(CONFIG, 'http://gw:8181', ['qwen3.8', 'glm', 'llama', 'claude-sonnet']);
    expect(cards.map((c) => c.backendId)).toEqual(['lab', 'fast', 'ollie']);
    expect(cards[0]).toMatchObject({
      name: 'Home Lab vLLM',
      serverUrl: 'http://gw:8181/servers/lab',
      serverType: 'vllm',
      modelIds: ['qwen3.8'],
    });
    // sglang rides the vLLM poller (owner ruling); ollama keeps its own poller.
    expect(cards[1]).toMatchObject({ serverType: 'vllm', modelIds: ['glm'] });
    expect(cards[2]).toMatchObject({ serverType: 'ollama', modelIds: ['llama'] });
  });

  it('gives the openrouter backend NO card but keeps everything else intact', () => {
    const cards = projectGatewayServers(CONFIG, 'http://gw:8181', ['claude-sonnet']);
    expect(cards.map((c) => c.backendId)).toEqual(['lab', 'fast', 'ollie']);
    // The cloud model matches no card — it still rides the gateway card's rows.
    expect(cards.every((c) => c.modelIds.length === 0)).toBe(true);
  });

  it('joins the :Mode wire ids down to the ONE bare catalog id the raw backend knows', () => {
    // The card feeds a raw backend poller (llama.cpp / LM Studio / Ollama), which
    // asks the RELAY for that model's limits. A raw backend never learns the
    // gateway's mode suffix, so three mode twins project as one bare catalog id.
    const cards = projectGatewayServers(CONFIG, 'http://gw:8181', ['qwen3.8:Think', 'qwen3.8', 'qwen3.8:Fast']);
    expect(cards[0].modelIds).toEqual(['qwen3.8']);
    // A lone mode twin still joins: the catalog row is the bare id.
    expect(projectGatewayServers(CONFIG, 'http://gw:8181', ['qwen3.8:Think'])[0].modelIds).toEqual(['qwen3.8']);
  });

  it('a configured id absent from the catalog belongs to no card', () => {
    const cards = projectGatewayServers(CONFIG, 'http://gw:8181', ['deleted-model']);
    expect(cards.every((c) => c.modelIds.length === 0)).toBe(true);
  });

  it('falls back to the backend id when the gateway names it blank', () => {
    const nameless: GatewayConfig = {
      servers: [{ id: 'x', name: '', type: 'vllm', readonlyEndpoint: '/servers/x/' }],
      models: [],
    };
    expect(projectGatewayServers(nameless, 'http://gw:8181', [])[0].name).toBe('x');
  });
});

describe('getGatewayTopology', () => {
  beforeEach(() => clearGatewayTopologies());

  it('fetches /config and serves the last known shape when a later read fails', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(jsonResponse(200, CONFIG)));
    const live = await getGatewayTopology('gw1', 'http://gw:8181', {});
    expect(live?.servers.map((s) => s.id)).toEqual(['lab', 'fast', 'ollie', 'cloud']);

    // Gateway restarts, /config momentarily dead: the LAST KNOWN shape keeps
    // the virtual cards alive instead of blanking them. The failure still
    // speaks up - stale cards without a witness hide a dead bearer token.
    fetchSpy.mockImplementation(() => Promise.reject(new Error('ECONNREFUSED')));
    const warnings: string[] = [];
    const fallback = await getGatewayTopology('gw1', 'http://gw:8181', {}, (m) => warnings.push(m));
    expect(fallback?.servers.map((s) => s.id)).toEqual(['lab', 'fast', 'ollie', 'cloud']);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('last known backend list');
    expect(warnings[0]).toContain('ECONNREFUSED');
  });

  it('a first-read failure warns "no backends to show" and yields undefined', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('ECONNREFUSED'));
    const warnings: string[] = [];
    expect(await getGatewayTopology('fresh', 'http://gw:8181', {}, (m) => warnings.push(m))).toBeUndefined();
    expect(warnings[0]).toContain('no backends to show');
  });

  it('a successful read never warns', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(200, CONFIG));
    const warnings: string[] = [];
    await getGatewayTopology('gw1', 'http://gw:8181', {}, (m) => warnings.push(m));
    expect(warnings).toEqual([]);
  });

  it('per-entry memo: two credentials on one gateway never share a topology', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse(200, CONFIG))
      .mockRejectedValueOnce(new Error('401'));
    await getGatewayTopology('gwA', 'http://gw:8181', { Authorization: 'Bearer a' });
    // gwB has no history of its own - a failed fetch must not serve gwA's shape.
    expect(await getGatewayTopology('gwB', 'http://gw:8181', { Authorization: 'Bearer b' })).toBeUndefined();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('treats a payload that is not a gateway contract as a failed read', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(200, { servers: 'not an array' }));
    expect(await getGatewayTopology('junk', 'http://gw:8181')).toBeUndefined();
  });

  it('getCachedGatewayTopology answers from the memo alone, and forgets on clear/prune', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(200, CONFIG));

    // Cold start: the Dashboard must learn there is NOTHING remembered without
    // paying for a fetch before it can draw the rows it already knows.
    expect(getCachedGatewayTopology('gw1')).toBeUndefined();

    const live = await getGatewayTopology('gw1', 'http://gw:8181', {});
    // Same object identity: the cached read is the memo, not a re-derived copy.
    expect(getCachedGatewayTopology('gw1')).toBe(live);

    // Test & Refresh means "ask again": a remembered shape must not survive it.
    clearGatewayTopologies();
    expect(getCachedGatewayTopology('gw1')).toBeUndefined();

    await getGatewayTopology('gw1', 'http://gw:8181', {});
    // The Dashboard pre-pass prunes against the live registry, so a deleted
    // gateway entry cannot resurrect its backend cards under a reused id.
    pruneGatewayTopologies(new Set());
    expect(getCachedGatewayTopology('gw1')).toBeUndefined();
  });

  it('prune forgets exactly the gateways the live registry no longer contains', async () => {
    // One spy for the whole test: re-spying mid-test reuses the call history,
    // and a per-phase count would be fiction. First two reads live, rest dead.
    let reads = 0;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      reads += 1;
      return reads <= 2
        ? Promise.resolve(jsonResponse(200, CONFIG))
        : Promise.reject(new Error('down'));
    });
    await getGatewayTopology('alive', 'http://gw:8181', {});
    await getGatewayTopology('gone', 'http://gw:8181', {});

    pruneGatewayTopologies(new Set(['alive']));

    // "gone" left the registry - a reused id must not resurrect its backends.
    expect(await getGatewayTopology('gone', 'http://gw:8181', {})).toBeUndefined();
    // "alive" keeps its last known shape.
    expect((await getGatewayTopology('alive', 'http://gw:8181', {}))?.servers).toHaveLength(4);
    expect(fetchSpy).toHaveBeenCalledTimes(4);
  });
});
