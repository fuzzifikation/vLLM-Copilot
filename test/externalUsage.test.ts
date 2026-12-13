/**
 * Tripwires for the external usage handoff (the DeepSeek Harness's entry point
 * into the ledger). Named for the breakage each one catches:
 * double-counted money, a dashboard that refuses to stay reset, and a corrupt
 * record being folded into totals as a negative number.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const fold = vi.hoisted(() => ({ calls: [] as unknown[] }));

vi.mock('../src/vscode/state/usageStore.js', () => ({
  recordExternalRequest: (data: unknown) => fold.calls.push(data),
  onUsageDidReset: () => ({ dispose: () => undefined }),
}));

import {
  flushExternalUsageWrites,
  getLatestExternalRequest,
  initExternalUsage,
  noteUsageReset,
  recordExternalRequests,
  resetExternalUsageStateForTests,
} from '../src/vscode/state/externalUsage.js';
import type { ExternalRequestRecord } from '../src/vscode/state/externalUsage.js';

const NO_STORAGE = { globalStorageUri: undefined } as never;

function record(
  recordId: string,
  overrides: Partial<ExternalRequestRecord['request']> = {},
  recordedAt?: string,
): ExternalRequestRecord {
  const timestamp = overrides.timestamp ?? Date.parse('2026-01-02T00:00:00Z');
  return {
    recordId,
    // Coherent by construction: a real record reports when it finished, which
    // is the same moment its own timestamp carries. Incoherent fixtures here
    // would only test the fixture.
    recordedAt: recordedAt ?? new Date(timestamp).toISOString(),
    request: {
      serverUrl: 'http://127.0.0.1:8123/v1',
      modelId: 'wire-one',
      timestamp,
      promptTokens: 1000,
      completionTokens: 50,
      totalTokens: 1050,
      ...overrides,
    },
  };
}

beforeEach(async () => {
  fold.calls.length = 0;
  resetExternalUsageStateForTests();
  await initExternalUsage(NO_STORAGE);
});

describe('external usage handoff', () => {
  it('counts a replayed record once, so a caller may retry safely', async () => {
    const first = await recordExternalRequests([record('r-1')]);
    expect(first.accepted).toEqual(['r-1']);
    const replay = await recordExternalRequests([record('r-1')]);
    expect(replay.duplicate).toEqual(['r-1']);
    expect(replay.accepted).toEqual([]);
    // The whole point: totals move once per completed request, however often
    // the caller's queue is replayed after a crash.
    expect(fold.calls).toHaveLength(1);
  });

  it('keeps a cleared dashboard cleared when older traffic arrives late', async () => {
    noteUsageReset('all');
    const outcome = await recordExternalRequests([record('old')]);
    expect(outcome.preReset).toEqual(['old']);
    expect(fold.calls).toHaveLength(0);

    // Traffic completed after the clear still counts, or the ledger would be
    // permanently deaf rather than merely reset.
    const fresh = record('fresh', { timestamp: Date.now() });
    const after = await recordExternalRequests([fresh]);
    expect(after.accepted).toEqual(['fresh']);
    expect(fold.calls).toHaveLength(1);
  });

  it('honours a per-server barrier without muting other servers', async () => {
    noteUsageReset({ serverUrl: 'http://127.0.0.1:8123/v1' });
    const outcome = await recordExternalRequests([
      record('barred'),
      record('elsewhere', { serverUrl: 'http://127.0.0.1:9999/v1' }),
    ]);
    expect(outcome.preReset).toEqual(['barred']);
    expect(outcome.accepted).toEqual(['elsewhere']);
    expect(fold.calls).toHaveLength(1);
  });

  it('refuses an unaccountable payload instead of corrupting the totals', async () => {
    const outcome = await recordExternalRequests([
      record('negative', { promptTokens: -5 }),
      record('nan', { completionTokens: Number.NaN }),
      record('no-server', { serverUrl: '' }),
      record('sane'),
    ]);
    expect(outcome.rejected.sort()).toEqual(['nan', 'negative', 'no-server']);
    expect(outcome.accepted).toEqual(['sane']);
    expect(fold.calls).toHaveLength(1);
  });

  it('settles every submitted id in exactly one bucket so no queue file loops forever', async () => {
    const batch = [record('a'), record('b'), record('negative', { promptTokens: -1 })];
    const outcome = await recordExternalRequests(batch);
    const settled = [...outcome.accepted, ...outcome.duplicate, ...outcome.preReset, ...outcome.rejected];
    expect(settled.sort()).toEqual(['a', 'b', 'negative']);
    // Duplicate ids inside one batch must not both fold in.
    const foldedBefore = fold.calls.length;
    const sameBatch = await recordExternalRequests([record('a'), record('a')]);
    expect(sameBatch.accepted).toEqual([]);
    expect(sameBatch.duplicate).toEqual(['a', 'a']);
    expect(fold.calls).toHaveLength(foldedBefore);
  });

  it('keeps the freshest ingested request, with its timing, for the DSH pill', async () => {
    expect(getLatestExternalRequest()).toBeUndefined();

    await recordExternalRequests([
      record('first', { completionTokens: 20, firstTokenTimeMs: 100, totalTimeMs: 1100 }),
      record('second', { completionTokens: 40, firstTokenTimeMs: 200, totalTimeMs: 2200 }),
    ]);

    // The LAST accepted record of the batch, timings included: harness traffic
    // never crosses this window's provider, so this capture is the only place
    // its decode speed can be read from. Without it the pill has no number.
    expect(getLatestExternalRequest()?.timestamp).toBe(Date.parse('2026-01-02T00:00:00Z'));
    expect(getLatestExternalRequest()?.completionTokens).toBe(40);
    expect(getLatestExternalRequest()?.firstTokenTimeMs).toBe(200);
    expect(getLatestExternalRequest()?.totalTimeMs).toBe(2200);
  });

  it('forgets the last ingested request when the state is reset', async () => {
    await recordExternalRequests([record('one')]);
    expect(getLatestExternalRequest()).toBeDefined();

    resetExternalUsageStateForTests();
    expect(getLatestExternalRequest()).toBeUndefined();
  });
});

describe('two windows on one storage directory', () => {
  // Every editor window of this install ingests the same harness outbox and
  // keeps its seen-ids in its OWN memory. `external-usage.json` is the hand
  // shake: this window must count nothing the other window already counted,
  // honour the resets the other window stamped, and never answer the file
  // with a snapshot that silently erases the other window's entries.
  let storage: string;
  let storeFile: string;

  beforeEach(() => {
    storage = mkdtempSync(join(tmpdir(), 'vllmc-usage-'));
    storeFile = join(storage, 'external-usage.json');
  });
  afterEach(() => {
    rmSync(storage, { recursive: true, force: true });
  });

  it('replays what the other window counted and persists the union, not its own memory', async () => {
    const barrier = Date.parse('2026-01-01T00:00:00Z');
    // The other window counted `theirs` and stamped an 'all' reset into the file.
    writeFileSync(storeFile, JSON.stringify({ version: 1, ids: ['theirs'], barriers: { all: barrier } }));
    await initExternalUsage({ globalStorageUri: { fsPath: storage } } as never);

    const outcome = await recordExternalRequests([
      record('theirs'), // counted over there already: folding it here is double money
      record('old', { timestamp: barrier - 1000 }), // predates the reset stamped over there
      record('fresh', { timestamp: barrier + 60_000 }),
    ]);
    expect(outcome.duplicate).toEqual(['theirs']);
    expect(outcome.preReset).toEqual(['old']);
    expect(outcome.accepted).toEqual(['fresh']);
    expect(fold.calls).toHaveLength(1);

    await flushExternalUsageWrites();
    // The file we rewrote carries the union, not this window's private memory:
    // the other window's id and barrier survive our persist.
    const persisted = JSON.parse(readFileSync(storeFile, 'utf8')) as { ids: string[]; barriers: Record<string, number> };
    expect(persisted.ids).toContain('theirs');
    expect(persisted.ids).toContain('fresh');
    expect(persisted.barriers.all).toBe(barrier);
  });

  it('stamps its own reset without erasing the barrier the other window just wrote', async () => {
    await initExternalUsage({ globalStorageUri: { fsPath: storage } } as never);
    // The other window reset everything a moment ago; this window now resets
    // one server. Without the merge-before-stamp, the persist below would
    // write ONLY this window's barrier and silently undo the reset over there.
    const barrier = Date.now() - 5000;
    writeFileSync(storeFile, JSON.stringify({ version: 1, ids: [], barriers: { all: barrier } }));
    noteUsageReset({ serverUrl: 'http://127.0.0.1:9999/v1' });
    await flushExternalUsageWrites();

    const persisted = JSON.parse(readFileSync(storeFile, 'utf8')) as { barriers: Record<string, number> };
    expect(persisted.barriers.all).toBe(barrier);
    expect(persisted.barriers['http://127.0.0.1:9999/v1']).toBeGreaterThanOrEqual(barrier);

    // And the other window's reset is honoured here too: pre-reset traffic
    // that reaches THIS window's inbox is refused, not folded in.
    const outcome = await recordExternalRequests([record('pre', { timestamp: barrier - 1000 })]);
    expect(outcome.preReset).toEqual(['pre']);
    expect(fold.calls).toHaveLength(0);
  });

  it('never persists a seen-id set past the core ring cap, not even one a reset re-writes', async () => {
    // `core/usage/ingest.ts` caps the ids of a settled PLAN at 20,000 and keeps
    // it a ring. A reset has no plan: `noteUsageReset` merges the file and
    // persists the union as it stands, so without a cap at the merge this
    // window answers the other window's file with a longer one every time, and
    // the ring the core relies on exists only inside the core.
    const grown = Array.from({ length: 20_500 }, (_unused, index) => `old-${index}`);
    writeFileSync(storeFile, JSON.stringify({ version: 1, ids: grown, barriers: {} }));
    await initExternalUsage({ globalStorageUri: { fsPath: storage } } as never);

    noteUsageReset('all');
    await flushExternalUsageWrites();

    const persisted = JSON.parse(readFileSync(storeFile, 'utf8')) as { ids: string[] };
    expect(persisted.ids.length).toBeLessThanOrEqual(20_000);
    // The newest are still accounted for. WHICH id sits on the boundary is
    // deliberately not asserted: the stamp's own merge reads the file again and
    // legitimately re-admits what the other window still remembers, so the
    // boundary rotates a little on every write. The two things the law cares
    // about — the size, and nobody's counted id going missing — are both here.
    expect(persisted.ids).toContain('old-20499');
    expect(persisted.ids).toContain('old-20498');
    expect(new Set(persisted.ids).size).toBe(persisted.ids.length);
  });
});
