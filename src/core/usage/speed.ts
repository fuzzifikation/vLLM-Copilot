/**
 * Per-request rate math and the session odometer that the last-request pills
 * render. Two surfaces read these numbers: the ledger chip
 * (`src/vscode/ui/statusBar.ts`) and the DeepSeek Harness pill
 * (`src/vscode/harness/harness.ts`). Both show a generation speed, so one copy
 * of each rule decides what that phrase means product-wide — the day the two
 * pills disagree, the disagreement is a bug in this file, not a style choice.
 * Plain data in, plain numbers out: no editor, no settings, no storage.
 */

import type { LastRequestData } from './record.js';

/**
 * Minimum decode duration for a run to enter the generation-speed peak.
 * Below this, the measurement is either a client-side window collapsed by
 * SSE burst delivery (short localhost replies arrive in one read: tokens
 * divided by ~0 ms yields absurd rates) or an exact but unrepresentative
 * burst measurement server-side. Either way it is not a sustained speed,
 * and a max odometer must record only reproducible runs. Residual noise
 * from window-stalling outliers (network hiccup stretching the window)
 * reads LOW, which a max column absorbs for free.
 */
export const SUSTAINED_MIN_MS = 3000;

/**
 * The two rates of one completed request. `decode` is null for a run too short
 * or too degenerate to time (a one-token reply, a collapsed window); `ingest`
 * is null when no window reads plausible enough to divide by. Null means
 * "omit the row", never "zero".
 */
export interface RequestRates {
  /** Decode throughput, plus whether it may enter the peak (see SUSTAINED_MIN_MS). */
  decode: { rate: number; sustained: boolean } | null;
  /** Prompt-processing throughput, approximate by construction. */
  ingest: number | null;
}

/**
 * Session odometer: per-request maxima since the host started, in memory only,
 * dying with the window like the last-request capture beside it. Context usage
 * is deliberately absent (it only ever grows, so its max is just the latest
 * value). Zero means "no sample yet", which also reads as "omit the entry":
 * token counts are >= 1 for any real request and rates are floored well above
 * zero.
 */
export interface RequestPeaks {
  outputTokens: number;
  totalTokens: number;
  genTokPerSec: number;
  promptTokPerSec: number;
}

/** A fresh odometer, every entry empty. */
export function newRequestPeaks(): RequestPeaks {
  return { outputTokens: 0, totalTokens: 0, genTokPerSec: 0, promptTokPerSec: 0 };
}

/**
 * Decode throughput of one captured run, plus whether the run decoded long
 * enough to count as sustained (odometer eligibility, see SUSTAINED_MIN_MS).
 * Server-reported when --enable-per-request-metrics is on (generation time
 * covers all output tokens); otherwise measured client-side over
 * [firstTokenTimeMs, totalTimeMs], which spans tokens 2..N only (same
 * accounting as the dashboard's Generation row). A one-token or unmeasurable
 * run yields null instead of an invented rate. The sustained flag applies to
 * both sources: even an exact server-timed 5-token burst is not a record-
 * worthy decode speed.
 */
function decodeTokPerSec(d: LastRequestData): RequestRates['decode'] {
  const genMs = d.metrics?.generation_time_ms;
  if (d.hasMetrics && genMs != null && genMs > 0 && d.completionTokens > 0) {
    return { rate: (d.completionTokens / genMs) * 1000, sustained: genMs >= SUSTAINED_MIN_MS };
  }
  if (
    d.completionTokens > 1
    && d.firstTokenTimeMs != null
    && d.totalTimeMs != null
    && d.totalTimeMs > d.firstTokenTimeMs
  ) {
    const decodeMs = d.totalTimeMs - d.firstTokenTimeMs;
    return { rate: ((d.completionTokens - 1) / decodeMs) * 1000, sustained: decodeMs >= SUSTAINED_MIN_MS };
  }
  return null;
}

/**
 * Prompt-processing (ingestion) throughput, from captured data only: TTFT
 * minus the server-reported queue time is the window in which the prompt was
 * processed, so promptTokens over that window estimates the prefill rate.
 * Sound because vLLM's queue time is pure scheduling wait and excludes
 * prefill (TTFT ~= queue + prefill). Server-reported TTFT preferred (on the
 * server it spans queue + prefill exactly), but only when the window reads
 * sane: a hot prefix cache makes prefill genuinely sub-100ms, and some
 * builds measure TTFT from scheduling admission, so `ttft - queue` can go
 * small or negative. An implausible server window falls back to the
 * client-measured TTFT, which always exists and additionally contains queue
 * and network (a floor). Below 50ms either way the timer resolution makes
 * any rate noise and the row is omitted. Always marked approximate.
 */
function promptTokPerSec(d: LastRequestData): number | null {
  if (d.promptTokens <= 0) return null;
  const serverWindow = d.metrics?.time_to_first_token_ms != null
    ? d.metrics.time_to_first_token_ms - (d.metrics.queue_time_ms ?? 0)
    : null;
  const window = serverWindow != null && serverWindow >= 50
    ? serverWindow
    : d.firstTokenTimeMs;
  return window != null && window >= 50 ? (d.promptTokens / window) * 1000 : null;
}

/** Both rates of one request, measured once so a surface never derives a
 *  number here and a different one there. */
export function measureRequest(d: LastRequestData): RequestRates {
  return { decode: decodeTokPerSec(d), ingest: promptTokPerSec(d) };
}

/**
 * Fold one completed request into an odometer. A max, so folding the same
 * request twice changes nothing and a re-render is free. The speed peak takes
 * only sustained runs (see SUSTAINED_MIN_MS); short-run rates still show in
 * the caller's last-request column.
 */
export function foldRequestPeak(peaks: RequestPeaks, d: LastRequestData, rates: RequestRates): void {
  peaks.outputTokens = Math.max(peaks.outputTokens, d.completionTokens);
  peaks.totalTokens = Math.max(peaks.totalTokens, d.totalTokens);
  if (rates.decode?.sustained) peaks.genTokPerSec = Math.max(peaks.genTokPerSec, rates.decode.rate);
  if (rates.ingest != null) peaks.promptTokPerSec = Math.max(peaks.promptTokPerSec, rates.ingest);
}
