import { describe, it, expect, beforeEach, vi } from 'vitest';
import type * as vscode from 'vscode';
import type { LastRequestData } from '../src/vscode/state/usageStore.js';

// R7-P14-1: the store exposes NO production reset hook. Fresh module state
// comes from vi.resetModules() + a dynamic re-import - literally what a
// window reload does. Every stateful call goes through the namespace S.

/** Mirrors usageStore's private day-bucket key (kept un-exported on purpose). */
function todayKey(ts: number = Date.now()): string {
  const d = new Date(ts);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

/**
 * Usage-store tests: the combined last-request + cumulative token/cost store.
 * Pure accumulator math (record/sum/reset), persistence round-trip via a fake
 * Memento, retention pruning, and cost derivation from per-model rates.
 */

const url = 'http://s:8000';

function req(over: Partial<LastRequestData> = {}): LastRequestData {
  return {
    serverUrl: url, modelId: 'm1', timestamp: Date.now(),
    promptTokens: 100, completionTokens: 50, totalTokens: 150,
    cachedTokens: 10, reasoningTokens: 5,
    hasMetrics: false, hasCacheDetails: true, maxModelLen: 1000, maxOutputTokens: 100,
    firstTokenTimeMs: 5, totalTimeMs: 500, ...over,
  };
}

/** In-memory Memento with optional seed + observable stored value + write counter. */
function makeMemento(initial?: unknown) {
  let stored: unknown = initial;
  let writes = 0;
  return {
    memento: {
      get: (_k: string, d?: unknown) => (stored !== undefined ? stored : d),
      update: async (_k: string, v: unknown) => { stored = v; writes++; },
    } as unknown as vscode.Memento,
    // Test helper — test assertions treat the persisted blob as an untyped record.
    get stored(): any { return stored; },
    get writes() { return writes; },
  };
}

const output = { appendLine: vi.fn() } as any;

/** Wait until the serialized globalState write queue has flushed `n` writes. */
const flushWrites = (m: ReturnType<typeof makeMemento>, n: number) =>
  vi.waitFor(() => expect(m.writes).toBeGreaterThanOrEqual(n));

type UsageStore = typeof import('../src/vscode/state/usageStore.js');
let S: UsageStore;
async function freshStore(): Promise<void> {
  vi.resetModules();
  S = await import('../src/vscode/state/usageStore.js');
}

describe('recordExternalRequest — day bucket follows the request timestamp', () => {
  beforeEach(freshStore);

  // External ingestion replays traffic that completed EARLIER (the OpenRouter
  // usage poller). Bucketing by the clock at fold time landed every replayed
  // request in Today, inflating the daily rows, the cost-per-day chart and the
  // "started X ago" label while all-time totals stayed right.

  it('buckets yesterday\'s traffic under yesterday, leaving Today at zero', async () => {
    const m = makeMemento();
    S.initUsageStore({ globalState: m.memento, subscriptions: [] } as any, output);
    const yesterdayTs = Date.now() - 24 * 60 * 60 * 1000;

    S.recordExternalRequest(req({ timestamp: yesterdayTs, actualCost: 0.25 }));
    await flushWrites(m, 1);

    // The dashboard's Today rows stay empty.
    expect(S.getServerUsage(url).today).toEqual({});
    expect(S.getServerCost(url).today).toEqual({});
    // Nothing was lost: the all-time planes carry the traffic.
    expect(S.getServerUsage(url).allTime['m1']).toEqual({ prompt: 100, completion: 50, cached: 10, reasoning: 5 });
    expect(S.getServerCost(url).allTime['m1']).toBeCloseTo(0.25, 10);
    // And it landed in yesterday's buckets, tokens and cost alike.
    const y = todayKey(yesterdayTs);
    expect(y).not.toBe(todayKey());
    expect(m.stored.days[y][url]['m1'].prompt).toBe(100);
    expect(m.stored.daysCost[y][url]['m1']).toBeCloseTo(0.25, 10);
    expect(m.stored.days[todayKey()]).toBeUndefined();
    // "Started" follows the record, matching mergeStartedAt's min semantics.
    expect(S.getModelStartedAt(url, 'm1')).toBe(yesterdayTs);
  });

  it('keeps traffic older than the retention window out of the day buckets', async () => {
    const m = makeMemento();
    S.initUsageStore({ globalState: m.memento, subscriptions: [] } as any, output);
    const ancientTs = Date.now() - 200 * 24 * 60 * 60 * 1000; // > RETENTION_DAYS

    S.recordExternalRequest(req({ timestamp: ancientTs, actualCost: 0.25 }));
    await flushWrites(m, 1);

    // allTime always accumulates — retention applies to the day planes only.
    expect(S.getServerUsage(url).allTime['m1'].prompt).toBe(100);
    expect(S.getServerCost(url).allTime['m1']).toBeCloseTo(0.25, 10);
    // No expired bucket was written — not under its own key, not as a bonus
    // "today" bucket that the next merge would prune again anyway.
    expect(S.getServerUsage(url).today).toEqual({});
    expect(Object.keys(m.stored.days)).toEqual([]);
    expect(Object.keys(m.stored.daysCost)).toEqual([]);
  });

  it('folds a record with an unusable timestamp into today', async () => {
    const m = makeMemento();
    S.initUsageStore({ globalState: m.memento, subscriptions: [] } as any, output);

    S.recordExternalRequest(req({ timestamp: 0, promptTokens: 7 }));
    await flushWrites(m, 1);

    expect(S.getServerUsage(url).today['m1'].prompt).toBe(7);
    expect(m.stored.days[todayKey()][url]['m1'].prompt).toBe(7);
    expect(typeof S.getModelStartedAt(url, 'm1')).toBe('number');
  });

  it('clamps a clock-skewed FUTURE timestamp into today\'s bucket', async () => {
    // Retention prunes keys BEFORE the cutoff only, so a bucket stamped by a
    // machine whose clock runs ahead (a replayed record, a skewed harness host)
    // could never be pruned again: `2027-…` would sit in the persisted blob
    // forever as a phantom day in the daily rows and the cost-per-day chart.
    // A future timestamp therefore clamps down to "now".
    const m = makeMemento();
    S.initUsageStore({ globalState: m.memento, subscriptions: [] } as any, output);
    const futureTs = Date.now() + 365 * 86_400_000;
    expect(todayKey(futureTs)).not.toBe(todayKey()); // sanity: really another day

    S.recordExternalRequest(req({ timestamp: futureTs, actualCost: 0.25 }));
    await flushWrites(m, 1);

    // Nothing was lost — the traffic still counts.
    expect(S.getServerUsage(url).allTime['m1'].prompt).toBe(100);
    expect(S.getServerCost(url).allTime['m1']).toBeCloseTo(0.25, 10);
    // Today is the only day key in the blob: tokens and cost alike, no future key.
    expect(Object.keys(m.stored.days)).toEqual([todayKey()]);
    expect(Object.keys(m.stored.daysCost)).toEqual([todayKey()]);
    expect(m.stored.days[todayKey()][url]['m1'].prompt).toBe(100);
    expect(m.stored.daysCost[todayKey()][url]['m1']).toBeCloseTo(0.25, 10);
    expect(S.getServerUsage(url).today['m1'].prompt).toBe(100);
    expect(S.getServerCost(url).today['m1']).toBeCloseTo(0.25, 10);
    // The "started X ago" stamp clamps too — it can never claim the future.
    expect(S.getModelStartedAt(url, 'm1')).toBeLessThanOrEqual(Date.now());
  });
});

describe('recordRequest — last request + accumulation', () => {
  beforeEach(freshStore);

  it('records nothing for an absent actual cost (vLLM/local)', () => {
    S.recordRequest(req({ actualCost: undefined }));
    expect(S.getServerCost(url).allTime).toEqual({});
  });

describe('persistence (globalState)', () => {
  beforeEach(freshStore);

  it('persists and reloads the cumulative totals across activations', async () => {
    const m = makeMemento();
    S.initUsageStore({ globalState: m.memento, subscriptions: [] } as any, output);
    S.recordRequest(req({ promptTokens: 100, completionTokens: 50, cachedTokens: 10 }));
    await flushWrites(m, 1);

    expect(m.stored.version).toBe(3);
    expect(m.stored.allTime[url]['m1']).toEqual({ prompt: 100, completion: 50, cached: 10, reasoning: 5 });
    expect(m.stored.days[todayKey()][url]['m1'].prompt).toBe(100);
    expect(typeof m.stored.startedAt[url]['m1']).toBe('number'); // first-record stamp persisted

    // Simulate a window reload: fresh module state, same memento.
    await freshStore();
    S.initUsageStore({ globalState: m.memento, subscriptions: [] } as any, output);
    const usage = S.getServerUsage(url);
    expect(usage.allTime['m1'].prompt).toBe(100);
    expect(S.getModelStartedAt(url, 'm1')).toBe(m.stored.startedAt[url]['m1']);
  });

  it('migrates version-1 data in place (startedAt defaults to {})', async () => {
    const v1 = {
      version: 1 as const,
      allTime: { [url]: { m1: { prompt: 100, completion: 50, cached: 10, reasoning: 5 } } },
      days: {},
    };
    const m = makeMemento(v1);
    S.initUsageStore({ globalState: m.memento, subscriptions: [] } as any, output);

    expect(S.getServerUsage(url).allTime['m1'].prompt).toBe(100); // counts preserved
    expect(S.getModelStartedAt(url, 'm1')).toBeUndefined();       // no stamp for legacy data

    // a new record persists as version 3 with a stamp
    S.recordRequest(req({ promptTokens: 7 }));
    await flushWrites(m, 1);
    expect(m.stored.version).toBe(3);
    expect(m.stored.startedAt[url]['m1']).toBeTypeOf('number');
  });

  it('migrates version-2 data in place (cost planes default to {})', async () => {
    const v2 = {
      version: 2 as const,
      allTime: { [url]: { m1: { prompt: 100, completion: 50, cached: 10, reasoning: 5 } } },
      days: {},
      startedAt: { [url]: { m1: 12345 } },
    };
    const m = makeMemento(v2);
    S.initUsageStore({ globalState: m.memento, subscriptions: [] } as any, output);

    // counts + stamps preserved; no actual cost invented for legacy records
    expect(S.getServerUsage(url).allTime['m1'].prompt).toBe(100);
    expect(S.getModelStartedAt(url, 'm1')).toBe(12345);
    expect(S.getServerCost(url).allTime).toEqual({});

    // a new record with actual cost persists as version 3 alongside the legacy counts
    S.recordRequest(req({ promptTokens: 7, actualCost: 0.0012 }));
    await flushWrites(m, 1);
    expect(m.stored.version).toBe(3);
    expect(m.stored.allTime[url]['m1'].prompt).toBe(107); // legacy counts accumulated into
    expect(m.stored.allTimeCost[url]['m1']).toBeCloseTo(0.0012, 10);
  });

  it('round-trips version-3 data (cost planes reload intact)', async () => {
    const v3 = {
      version: 3 as const,
      allTime: { [url]: { m1: { prompt: 100, completion: 50, cached: 10, reasoning: 5 } } },
      days: { [todayKey()]: { [url]: { m1: { prompt: 100, completion: 50, cached: 10, reasoning: 5 } } } },
      startedAt: { [url]: { m1: 12345 } },
      allTimeCost: { [url]: { m1: 0.0037 } },
      daysCost: { [todayKey()]: { [url]: { m1: 0.0037 } } },
    };
    const m = makeMemento(v3);
    S.initUsageStore({ globalState: m.memento, subscriptions: [] } as any, output);

    expect(S.getServerUsage(url).allTime['m1'].prompt).toBe(100);
    expect(S.getServerCost(url).allTime['m1']).toBeCloseTo(0.0037, 10);
    expect(S.getServerCost(url).today['m1']).toBeCloseTo(0.0037, 10);
    expect(S.getModelStartedAt(url, 'm1')).toBe(12345);
  });

  it('ignores a corrupt blob with a truthy primitive allTime (no crash on first record)', () => {
    const m = makeMemento({ version: 3 as const, allTime: 5, days: {} });
    S.initUsageStore({ globalState: m.memento, subscriptions: [] } as any, output);
    // Corruption detected at load — the store starts fresh instead of crashing
    // on the first recordRequest with a strict-mode TypeError.
    S.recordRequest(req({ promptTokens: 10 }));
    expect(S.getServerUsage(url).allTime['m1'].prompt).toBe(10);
  });

  it('ignores corrupt/missing persisted data and starts fresh', () => {
    const m = makeMemento({ version: 99, bogus: true });
    S.initUsageStore({ globalState: m.memento, subscriptions: [] } as any, output);
    expect(S.hasServerUsage(url)).toBe(false);
  });
});
});
