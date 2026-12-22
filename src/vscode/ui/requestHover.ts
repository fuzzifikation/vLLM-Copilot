/**
 * The last-request hover panel that BOTH status pills render: the ledger chip
 * in this folder and the DeepSeek Harness pill. Same numbers, same rules, one
 * place to fix — the reason this module exists. The rates and the odometer come
 * from `core/usage/speed.ts`; what lives here is the panel: which rows a
 * completed request earns, how each reads, and which server and model it
 * belonged to.
 *
 * Nothing is derived twice and nothing is guessed: a row whose input is absent
 * is omitted rather than zero-filled, and every number this panel cannot time
 * carries its own marker (`~` approximate, `*` too short to count) at the place
 * it is shown.
 */

import * as vscode from 'vscode';
import { findModelConfig, type ModelConfig } from '../../core/config/config.js';
import { isOpenRouterUrl, normalizeServerUrl } from '../../core/config/serverCore.js';
import { formatCostFine } from '../../core/usage/money.js';
import type { LastRequestData } from '../../core/usage/record.js';
import { SUSTAINED_MIN_MS, type RequestPeaks, type RequestRates } from '../../core/usage/speed.js';
import { readModels, readServers } from '../state/configStore.js';
import { findModelCost, type UsageCounts } from '../state/usageStore.js';
import { computeCost, fmtCount, fmtMs, fmtTokPerSecNumber, shortUrl } from './dashboard.js';

/** Panel parts, all of them data the caller already holds or has no choice about. */
export interface RequestHover {
  /** Subject line, italic, naming what the panel is about: '_Last reply_' or
   *  '_Last harness turn_', with whatever that surface alone knows (BYOK, the
   *  in-flight count). A bare newline is a soft break, so this stays one line. */
  framing: string;
  /** The glyph leading the subject line; `requestIcon` picks the registry's own. */
  icon: string;
  data: LastRequestData;
  rates: RequestRates;
  peaks: RequestPeaks;
  /** Column head over this request's own values: 'Last reply' or 'Last turn'. */
  lastLabel: string;
  /** Facts below the table, each rendered as its own italic paragraph: what the
   *  surface is rather than the request, such as the harness's versions. Each
   *  one is a line the author keeps short - roughly 45 characters, the table's
   *  own width - because the widest line in this panel is the panel's width. */
  facts?: string[];
  /** Command links, joined into one line; each also unlocks itself. */
  links: { command: string; icon: string; label: string; tooltip: string }[];
  /** Closing italic lines: what this panel does not keep. Each is its own
   *  paragraph, so each must stay short: a hover sizes itself to the widest
   *  max-content line, and a long sentence stretches the box to the renderer's
   *  cap instead of wrapping inside it. */
  footnotes: string[];
}

/**
 * Registry identity of a captured request: display label plus the OpenRouter
 * verdict that picks the glyph. Registry entries may share one normalized
 * URL (the documented "identity N" case); first match wins, mirroring the
 * dashboard's first-wins-per-id rule. A server removed after the request
 * still renders: fall back to URL sniffing and the short URL.
 */
function resolveServer(data: LastRequestData): { label: string; openRouter: boolean } {
  const entry = readServers().find(s => normalizeServerUrl(s.serverUrl) === data.serverUrl);
  const url = entry?.serverUrl ?? data.serverUrl;
  return {
    label: entry?.displayName?.trim() || shortUrl(url),
    openRouter: entry?.serverType === 'openrouter' || isOpenRouterUrl(url),
  };
}

/** The model picker's own glyph for the model that served this request: the
 *  OpenRouter mark for OpenRouter, the vLLM mark for everything else. */
export function requestIcon(data: LastRequestData): string {
  return resolveServer(data).openRouter ? 'vllm-copilot-openrouter' : 'vllm-copilot-model';
}

/** Display name of the model that served the request, falling back to the wire id. */
function resolveModelLabel(data: LastRequestData, models: ModelConfig[]): string {
  return findModelConfig(models, readServers(), data.serverUrl, data.modelId)?.displayName || data.modelId;
}

/**
 * Money for the run: the backend-reported actual cost (OpenRouter) when
 * present, else the estimate from the model's configured per-1M rates.
 * Never both - same either/or rule as the Dashboard tree.
 */
function resolveCost(d: LastRequestData, models: ModelConfig[]): string | undefined {
  if (d.actualCost !== undefined) return formatCostFine(d.actualCost, 'USD');
  const rates = findModelCost(models, d.serverUrl, d.modelId);
  const counts: UsageCounts = {
    prompt: d.promptTokens,
    completion: d.completionTokens,
    cached: d.cachedTokens ?? 0,
    reasoning: d.reasoningTokens ?? 0,
    requests: 1,
  };
  const cost = computeCost(counts, rates);
  return cost !== undefined ? formatCostFine(cost, rates?.currency) : undefined;
}

/**
 * The stats table: one row per metric the request can actually report, with the
 * session maximum in the third column where an odometer tracks that metric
 * (peaks are folded before the panel renders, so a folded metric's peak is
 * >= the value in column two). Rate cells carry no unit: the hover sizes itself
 * to its widest row, so ` tok/s` in both columns of both rate rows was most of
 * the panel's width, and one note under the table says what the numbers are.
 * Icon per element mirrors the Dashboard's Last-request tree: key=BYOK,
 * credit-card=cost, symbol-parameter=input, code=output, rocket=generation,
 * clock=TTFT, symbol-numeric=context (see the dashboard's MetricTreeItem rows).
 * No Dashboard counterpart for prompt-ingest speed — zap is the closest codicon
 * that reads "fast input" without stealing a sibling's icon.
 */
function statRows(d: LastRequestData, peaks: RequestPeaks, rates: RequestRates): string[] {
  const maxCell = (peak: number): string => (peak > 0 ? fmtCount(peak) : '');
  const maxRateCell = (peak: number): string => (peak > 0 ? fmtTokPerSecNumber(peak) : '');
  const rows: string[] = [];
  if (d.cachedTokens != null && d.cachedTokens > 0) {
    const fresh = Math.max(0, d.promptTokens - d.cachedTokens);
    rows.push(`| $(symbol-parameter) Prompt | ${fmtCount(fresh)} + ${fmtCount(d.cachedTokens)} cached | |`);
  } else {
    rows.push(`| $(symbol-parameter) Prompt | ${fmtCount(d.promptTokens)} | |`);
  }
  const reasoning = d.reasoningTokens != null && d.reasoningTokens > 0
    ? ` (${fmtCount(d.reasoningTokens)} reasoning)`
    : '';
  rows.push(`| $(code) Completion | ${fmtCount(d.completionTokens)}${reasoning} | ${maxCell(peaks.outputTokens)} |`);
  if (rates.decode != null) {
    const flag = rates.decode.sustained ? '' : ' *';
    rows.push(`| $(rocket) Generation speed | ${fmtTokPerSecNumber(rates.decode.rate)}${flag} | ${maxRateCell(peaks.genTokPerSec)} |`);
  }
  if (rates.ingest != null) rows.push(`| $(zap) Prompt processing | ~${fmtTokPerSecNumber(rates.ingest)} | ~${maxRateCell(peaks.promptTokPerSec)} |`);
  if (d.firstTokenTimeMs != null) rows.push(`| $(clock) TTFT | ${fmtMs(d.firstTokenTimeMs)} | |`);
  if (d.totalTimeMs != null) rows.push(`| $(history) Total | ${fmtMs(d.totalTimeMs)} | |`);
  if (d.maxModelLen > 0) {
    const pct = ((d.totalTokens / d.maxModelLen) * 100).toFixed(1);
    rows.push(`| $(symbol-numeric) Context | ${fmtCount(d.totalTokens)} of ${fmtCount(d.maxModelLen)} (${pct}%) | ${maxCell(peaks.totalTokens)} |`);
  }
  return rows;
}

/**
 * The hover panel for one completed request. No age is shown anywhere: a
 * MarkdownString is static text and VS Code gives no hover callback to refresh
 * it, so any "N min ago" baked here would rot in place.
 */
export function buildRequestHover(h: RequestHover): vscode.MarkdownString {
  const md = new vscode.MarkdownString();
  md.supportThemeIcons = true;
  md.isTrusted = { enabledCommands: h.links.map(l => l.command) };

  const models = readModels();
  const server = resolveServer(h.data);
  const cost = resolveCost(h.data, models);
  const rows = statRows(h.data, h.peaks, h.rates);
  // The unit note earns its line only while a rate row is on screen.
  const ratesNote = h.rates.decode != null || h.rates.ingest != null;

  // Paragraph break required: a bare newline in a MarkdownString is a soft
  // break and the renderer merges the lines into one paragraph. The framing
  // line leads so the panel reads "this reply, from this model" — reply-based
  // first, subject second.
  const lines: string[] = [h.framing, '', `$(${h.icon}) **${resolveModelLabel(h.data, models)}** · ${server.label}`];

  if (cost !== undefined) lines.push('', `$(credit-card) **${cost}**`);

  if (rows.length > 0) {
    // Column spacing is fixed by VS Code's tooltip renderer — MarkdownString
    // tables get no CSS hooks and header-cell padding tricks are trimmed. What
    // IS in our hands is the text: the box grows to its widest row, so the rate
    // rows carry bare numbers and this line says what they are.
    lines.push('', `| | ${h.lastLabel} | Max |`, '| --- | ---: | ---: |', ...rows);
    if (ratesNote) lines.push('', '_Rates in tok/s._');
  }
  // Footnote only while an asterisked speed is on screen: the blank Max
  // cell alone reads as "missing", so the exclusion needs a word, and it
  // earns its line only in the panel that shows the asterisk.
  if (h.rates.decode != null && !h.rates.decode.sustained) {
    lines.push('', `_* Decoded under ${SUSTAINED_MIN_MS / 1000} s: not counted._`);
  }

  // Each fact is its own paragraph: a bare newline in a MarkdownString is a soft
  // break, and the renderer merges consecutive lines into one run-on sentence.
  for (const fact of h.facts ?? []) lines.push('', fact);

  lines.push('', h.links
    .map(l => `[$(${l.icon}) ${l.label}](command:${l.command} "${l.tooltip}")`)
    .join(' · '));
  // One paragraph each: a bare newline is a soft break, which would merge them
  // back into the single long line this layout exists to avoid.
  for (const note of h.footnotes) lines.push('', note);

  md.value = lines.join('\n');
  return md;
}
