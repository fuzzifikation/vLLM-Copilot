/**
 * The handoff for usage that completed outside this extension's own provider
 * path: today the DeepSeek Harness, which runs in its own process (dsh) and
 * drops completed requests in the harness's outbox.
 *
 * Why the owner does the accounting instead of the caller: this extension owns
 * `usage.json`, its delta merge, its reset semantics and its cost derivation.
 * A second writer would have to reproduce all three and would still lose
 * races. So callers hand over completed requests and the CORE decides what
 * happens to each one (`core/usage/ingest.ts` — idempotence by recordId, the
 * reset barriers, payload accountability); this module is transport glue: the
 * durable seen-id file, application to the live ledger, and the reset
 * subscription that stamps barriers.
 */

import * as fs from 'fs';
import * as path from 'path';
import type { ExtensionContext } from 'vscode';
import { ingestExternalUsage, MAX_SEEN_IDS } from '../../core/usage/ingest.js';
import type { ExternalRequestRecord, ExternalRequestOutcome, ExternalUsageState } from '../../core/usage/ingest.js';
import type { LastRequestData } from '../../core/usage/record.js';
import { foldRequestPeak, measureRequest, newRequestPeaks, type RequestPeaks } from '../../core/usage/speed.js';
import { onUsageDidReset, recordExternalRequest } from './usageStore.js';

export type { ExternalRequestRecord, ExternalRequestOutcome } from '../../core/usage/ingest.js';

const STORE_FILE = 'external-usage.json';

interface PersistedExternal {
  version: 1;
  ids: string[];
  /** Epoch ms per reset scope ('all' or a server URL). */
  barriers: Record<string, number>;
}

let filePath: string | undefined;
let log: { info(message: string): void; warn(message: string): void } = {
  info: () => undefined,
  warn: () => undefined,
};
let state: PersistedExternal = { version: 1, ids: [], barriers: {} };
let writeChain: Promise<void> = Promise.resolve();
/** The freshest request this window folded in from the outbox, kept in memory
 *  only for the DSH pill's decode speed: harness traffic never crosses this
 *  window's provider, so nowhere else holds its timing. Ephemeral like the
 *  ledger's own last-request capture (a reload empties it). */
let latestExternalRequest: LastRequestData | undefined;
/** Session maxima over the SAME traffic the pill shows, folded here because
 *  this is the one place that sees every accepted record: a pill renders one
 *  request, while an outbox pass can deliver twenty, and maxima folded from
 *  what a surface happens to render would silently miss the other nineteen.
 *  In memory only, like the last request beside it. */
const externalPeaks: RequestPeaks = newRequestPeaks();

/** Bind the storage file and load the seen-id set. Called from `activate()`. */
export async function initExternalUsage(
  context: ExtensionContext,
  sink?: { info(message: string): void; warn(message: string): void },
): Promise<void> {
  if (sink) log = sink;
  if (!context.globalStorageUri) return;
  filePath = path.join(context.globalStorageUri.fsPath, STORE_FILE);
  mergeFileIntoState();
}

/**
 * Union the on-disk file into in-memory state. Every editor window of this
 * install shares this file and none of them sees the others' memory, so any
 * read that feeds a decision (planning a batch, stamping a barrier, loading
 * at activation) merges first: an id another window already counted must not
 * fold into the totals twice, and a reset barrier it stamped must not be
 * walked back. `ids` keeps our order and appends the file's newcomers, then
 * keeps only the newest `MAX_SEEN_IDS` of them (the core re-applies the same
 * ring cap on every settled plan, and the union is what no plan sees);
 * `barriers` take Math.max per key, so neither window's seen ids nor its reset
 * barriers are ever overwritten.
 */
function mergeFileIntoState(): void {
  if (!filePath) return;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<PersistedExternal>;
    if (Array.isArray(parsed.ids)) {
      const known = new Set(state.ids);
      for (const id of parsed.ids) {
        if (typeof id !== 'string' || known.has(id)) continue;
        known.add(id);
        state.ids.push(id);
      }
    }
    if (parsed.barriers && typeof parsed.barriers === 'object') {
      for (const [key, value] of Object.entries(parsed.barriers)) {
        if (typeof value === 'number' && Number.isFinite(value)) {
          const previous = state.barriers[key];
          state.barriers[key] = previous === undefined ? value : Math.max(previous, value);
        }
      }
    }
  } catch {
    // Absent or unreadable starts empty: an empty set can only ever accept a
    // record again, which the caller treats as a duplicate-free first pass.
  }
  // Outside the try: the cap governs what we may WRITE, not whether the file
  // happened to parse — and it is the core's own ring, not a second number.
  if (state.ids.length > MAX_SEEN_IDS) state.ids = state.ids.slice(-MAX_SEEN_IDS);
}

function persist(): void {
  if (!filePath) return;
  const snapshot = JSON.stringify({ version: 1, ids: state.ids, barriers: state.barriers } satisfies PersistedExternal);
  const target = filePath;
  writeChain = writeChain.then(async () => {
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      // tmp + rename: a torn file would forget ids, and forgotten ids are double
      // counted totals. The pid keeps two windows off one scratch file, exactly
      // as `core/usage/ledger.ts` does; `writeChain` serializes within a window.
      const tmp = `${target}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, snapshot);
      fs.renameSync(tmp, target);
    } catch (err) {
      log.warn(`could not persist external usage ids: ${(err as Error).message}`);
    }
  });
}

/**
 * Account for a batch of externally completed requests. The core plans the
 * fate of every record (dedupe, barriers, accountability — see
 * `core/usage/ingest.ts`); this applies the accepted payloads to the live
 * ledger and persists the settled ids. Every id the caller sent appears in
 * exactly one outcome bucket, so the caller can settle its queue with no
 * guessing: accepted and duplicate and preReset and rejected all mean
 * "delete it", an absent id means "keep it and try again".
 */
export async function recordExternalRequests(
  records: readonly ExternalRequestRecord[],
): Promise<ExternalRequestOutcome> {
  // Plan against the union of every window's knowledge, never just this
  // window's memory: an id the other window already counted is a duplicate
  // here too, or one request pays for itself twice.
  mergeFileIntoState();
  const ingestState: ExternalUsageState = { seenIds: state.ids, barriers: state.barriers };
  // The core logs refusals through RequestLog; routing appendLine to warn
  // keeps the [WARN] prefix the output channel has always shown for them.
  const plan = ingestExternalUsage(records, ingestState, { appendLine: (line) => log.warn(line) });
  for (const request of plan.requests) {
    recordExternalRequest(request);
    foldRequestPeak(externalPeaks, request, measureRequest(request));
  }
  if (plan.requests.length > 0) {
    // The LAST accepted record of the batch: batches arrive in the outbox's
    // own order, and the newest completed request is the one whose speed is
    // worth showing next to the in-flight count.
    latestExternalRequest = plan.requests[plan.requests.length - 1];
  }
  state.ids = plan.nextSeenIds;
  if (plan.outcome.accepted.length || plan.outcome.preReset.length) persist();
  return plan.outcome;
}

/**
 * The freshest request this window ingested from outside its own provider path
 * (the harness), or undefined while nothing has arrived. Backs the DSH pill's
 * last-request `tok/s`. In memory only, and not cleared by a usage reset — same
 * rule as the ledger's own last-request capture, which a reset keeps too.
 */
export function getLatestExternalRequest(): LastRequestData | undefined {
  return latestExternalRequest;
}

/**
 * The live session maxima of the external traffic this window ingested, for the
 * DSH pill's `Max` column. The object is the odometer itself, not a copy: the
 * pill folds the request it renders back into it (idempotent max), which is how
 * a reset restarts the count from the reply on screen. In memory only, like the
 * last request, and never cleared by a usage reset.
 */
export function getExternalPeaks(): RequestPeaks {
  return externalPeaks;
}

/** Forget the session maxima. The next render re-folds the reply on screen. */
export function resetExternalPeaks(): void {
  Object.assign(externalPeaks, newRequestPeaks());
}

/** Stamp the barrier for a reset the user just performed. */
export function noteUsageReset(scope: 'all' | { serverUrl: string }): void {
  // Merge before stamping so the persist below writes the union: another
  // window's barriers (and seen ids, down to the ring cap the merge enforces)
  // ride along instead of being clobbered by this window's stamp alone.
  mergeFileIntoState();
  const key = scope === 'all' ? 'all' : scope.serverUrl;
  const previous = state.barriers[key];
  state.barriers[key] = previous === undefined ? Date.now() : Math.max(previous, Date.now());
  persist();
}

/**
 * Await every queued seen-id write. `deactivate()` calls this: a settled id
 * that never reached the file is a forgotten id, and a forgotten id accepts
 * the record again on the next replay — double-counted money, the one
 * failure mode this module exists to prevent. Awaiting an already-drained
 * chain is free.
 */
export async function flushExternalUsageWrites(): Promise<void> {
  await writeChain;
}

/** Subscribe the barrier to the store's own reset event. Returns a disposable. */
export function watchUsageResets(): { dispose(): void } {
  return onUsageDidReset(noteUsageReset);
}

/** Test seam: forget everything in memory (does not touch the file). */
export function resetExternalUsageStateForTests(): void {
  state = { version: 1, ids: [], barriers: {} };
  latestExternalRequest = undefined;
  resetExternalPeaks();
}
