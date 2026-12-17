import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { resetSessionGatewayTypes, sessionGatewayType } from '../src/core/backends/gatewayDetect.js';

/**
 * The session-effective gateway probe behind the ONE-WEEK TEST SCAFFOLDING
 * (docs/umixer-rollout-switch.md): an untyped server entry may be reclassified
 * as a umixer gateway by positive self-description at `GET /version`.
 *
 * Pinned behavior:
 *  - positive evidence only (`{ name: "umixer" }`); a bare vLLM payload, a
 *    dead listener, or a non-OK answer keeps the caller's stored type;
 *  - exactly ONE request per (url, headers) per window, even for concurrent
 *    callers — the whole tree resolving the same entry must not stampede;
 *  - header identity separates credentials: a second token gets its own probe.
 */
function jsonResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

const GATEWAY = { name: 'umixer', version: '1.2.3' };

describe('sessionGatewayType', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resetSessionGatewayTypes();
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(200, GATEWAY));
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('classifies a self-describing gateway and memoizes the answer', async () => {
    await expect(sessionGatewayType('http://gw:8181')).resolves.toBe('umixer');
    await expect(sessionGatewayType('http://gw:8181/')).resolves.toBe('umixer');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0][0])).toBe('http://gw:8181/version');
  });

  it('shares one in-flight probe across concurrent callers', async () => {
    const results = await Promise.all([
      sessionGatewayType('http://gw:8181'),
      sessionGatewayType('http://gw:8181', {}),
      sessionGatewayType('http://gw:8181'),
    ]);
    expect(results).toEqual(['umixer', 'umixer', 'umixer']);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('keeps the stored type on negative or failed probes, and remembers that too', async () => {
    // A bare vLLM answers { version } with no name — not a gateway.
    fetchSpy.mockResolvedValueOnce(jsonResponse(200, { version: '0.11.0' }));
    await expect(sessionGatewayType('http://a:8000')).resolves.toBeUndefined();
    // Memoized after the first answer: a later gateway-shaped reply changes
    // nothing until the next window (or a reset). One request, ever.
    fetchSpy.mockResolvedValueOnce(jsonResponse(200, GATEWAY));
    await expect(sessionGatewayType('http://a:8000')).resolves.toBeUndefined();
    await expect(sessionGatewayType('http://a:8000')).resolves.toBeUndefined();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('treats transport failure and non-OK answers as unknown, once', async () => {
    fetchSpy.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    await expect(sessionGatewayType('http://a:8000')).resolves.toBeUndefined();
    await expect(sessionGatewayType('http://a:8000')).resolves.toBeUndefined();
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    fetchSpy.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    await expect(sessionGatewayType('http://b:8000')).resolves.toBeUndefined();
    fetchSpy.mockResolvedValueOnce(jsonResponse(404, { error: 'nope' }));
    await expect(sessionGatewayType('http://c:8000')).resolves.toBeUndefined();
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it('keys the memo by header-name identity, not values', async () => {
    // The probe result is a property of the SERVER: one answer per URL for
    // entries that ask with the same header names. A rotated token must not
    // re-arm a network request (the caller's ordinary probes carry auth truth).
    await sessionGatewayType('http://gw:8181', { authorization: 'Bearer one' });
    await sessionGatewayType('http://gw:8181', { Authorization: 'Bearer two' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    // Same names in different order -> same memo entry; a different header set
    // speaks a different protocol surface and gets its own probe.
    await sessionGatewayType('http://gw:8181', { authorization: 'Bearer one' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await sessionGatewayType('http://gw:8181', { 'x-api-key': 'k', authorization: 'a' });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('reset forgets everything (test seam)', async () => {
    await sessionGatewayType('http://gw:8181');
    resetSessionGatewayTypes();
    await sessionGatewayType('http://gw:8181');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});
