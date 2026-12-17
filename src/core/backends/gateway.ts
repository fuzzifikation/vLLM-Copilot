/**
 * Unified Mixers gateway (`umixer`) client — the host-neutral half.
 *
 * A gateway owns a registry of model servers behind one OpenAI-compatible URL
 * and one bearer token. Two facts make integration cheap, and both are the
 * gateway's own contract (docs/manual.md of unifiedmixers/gateway):
 *
 * 1. `GET /version` answers `{ name: "umixer", ... }` — the detection
 *    signature (a bare vLLM answers `{ version }` with no `name`).
 * 2. `GET /servers/{id}/*` relays RAW upstream bytes for local backends
 *    (metrics, health, model lists — everything). So every existing per-type
 *    poller works on a gateway-fronted backend by swapping its base URL to
 *    `{gatewayUrl}{readonlyEndpoint}` — no second telemetry parser exists
 *    here, and none should.
 *
 * This module fetches the sanitized self-description (`GET /config`) and maps
 * it to virtual registry entries for the Dashboard. The registry itself
 * (`vllm-copilot.servers`) stays user-owned config: virtual entries are a
 * display projection, never persisted, never referenced by models.
 */
import { buildEndpoint } from '../config/config.js';
import { KNOWN_SERVER_TYPES, type ServerType } from '../config/serverCore.js';
import { buildRequestHeaders } from '../shared/fetchRetry.js';
import { describeError } from '../shared/errors.js';

const GATEWAY_PROBE_TIMEOUT_MS = 10_000;

/** The literal `name` a gateway reports at `GET /version`, and the product name
 *  the Dashboard brands a row with: a version is only ever shown after the URL
 *  proved it answers to this name, so the label never claims a brand the wire
 *  did not confirm. */
export const GATEWAY_NAME = 'umixer';

/** One backend behind the gateway, as `GET /config` describes it — typed to
 *  the consumed fields only (the `LmStudioModel` rule): the raw debug
 *  `endpoint` and every other key the contract allows stay unnamed here.
 *  `readonlyEndpoint` is the always-on telemetry prefix (`/servers/{id}/`)
 *  and `null` for relay-type backends (openrouter) — render catalog data
 *  only, never a guessed card. */
export interface GatewayServerRef {
  id: string;
  name: string;
  type: string;
  readonlyEndpoint: string | null;
}

/** One catalog model, consumed fields only. The join to configured wire ids
 *  needs nothing else — context rides the `/v1/models` row, never the
 *  `/config` entry. Catalog ids never carry a `:Mode` suffix (contract), so
 *  the join must strip the suffix the extension puts on the WIRE (`id:Mode`)
 *  — see {@link gatewayCatalogId}. */
export interface GatewayModelRef {
  id: string;
  serverId: string;
}

/** The sanitized self-description, consumed surface only. A hand-curated
 *  allowlist by contract — it never carries a server URL, host, or secret. */
export interface GatewayConfig {
  servers: GatewayServerRef[];
  models: GatewayModelRef[];
}

/** A gateway backend projected into a Dashboard-facing registry shape. The
 *  caller owns the `id` (gateway-entry-scoped) and the `modelIds` join; the
 *  poller then treats the card EXACTLY like a directly-connected server of
 *  `serverType`, because the relay returns the backend's own bytes. */
export interface GatewayVirtualServer {
  /** Suffix for the entry-scoped engine key — unique per gateway backend. */
  backendId: string;
  /** Display label: gateway `displayName`, falling back to id (contract). */
  name: string;
  /** Full poll base: `{gatewayUrl}{readonlyEndpoint}`. */
  serverUrl: string;
  /** Mapped backend type — `sglang` maps to `vllm` (owner ruling 2026-12-16:
   *  SGLang serves the vLLM metric shape; the gateway itself classifies
   *  unrecognized types as vLLM too). */
  serverType: ServerType;
  /** Bare catalog ids the user configured for this backend (joined via catalog
   *  serverId, stripped of the wire `:Mode` suffix by {@link gatewayCatalogId}).
   *  These ride into a poller for a RAW backend (llama.cpp, LM Studio, Ollama),
   *  which resolves runtime limits against the relay with the id the backend
   *  itself serves - a raw backend never knows the gateway's mode suffix. */
  modelIds: string[];
}

/**
 * Catalog id behind a configured wire id. On a `umixer` server, `vllmModelId`
 * may carry the gateway's mode suffix (`qwen3.8:Think` — owner design, no
 * mode-picker UI), and the gateway resolves that suffix against its modes.
 * Every server-side surface (catalog rows, `/config` models, `:Mode`-less
 * listings) speaks the BARE id, so every comparison against a gateway answer
 * must strip after the first `:` first. The strip is unconditional by
 * contract: gateway catalog ids can never contain `:` (startup hard error)
 * and an unknown suffix is the gateway's own 400 to reject — an id like
 * `vendor/model:free` never reaches this helper, because every call site is
 * gated on `serverType === 'umixer'`.
 */
export function gatewayCatalogId(wireId: string): string {
  const colon = wireId.indexOf(':');
  return colon > 0 ? wireId.slice(0, colon) : wireId;
}

/**
 * The gateway's `GET /version` self-description, parsed, or `undefined` on any
 * failure (non-OK, transport, dead listener, bad JSON — never throws). The one
 * reader of that endpoint: detection and the Dashboard's version label ask the
 * same URL the same question, so the request, headers, timeout and swallow live
 * once here instead of twice, where a drift between them would make a gateway
 * classify one way and display another.
 */
async function fetchVersionPayload(
  serverUrl: string,
  requestHeaders: Record<string, string>,
): Promise<{ name?: unknown, version?: unknown } | undefined> {
  try {
    const response = await fetch(buildEndpoint(serverUrl, 'version'), {
      method: 'GET',
      headers: buildRequestHeaders(undefined, requestHeaders),
      signal: AbortSignal.timeout(GATEWAY_PROBE_TIMEOUT_MS),
    });
    if (!response.ok) return undefined;
    return await response.json() as { name?: unknown, version?: unknown };
  } catch {
    return undefined;
  }
}

/**
 * Classify a base URL as a Unified Mixers gateway by its self-description.
 * One authenticated `GET /version`: `{ name: "umixer" }` claims the type.
 * Anything else — a bare vLLM's `{ version }`, a 404, a 401 from an
 * untokenized probe, a dead listener — returns false and never throws:
 * this is a classifier, and the caller's ordinary probes remain the verdict.
 */
export async function probeGateway(serverUrl: string, requestHeaders: Record<string, string> = {}): Promise<boolean> {
  return (await fetchVersionPayload(serverUrl, requestHeaders))?.name === GATEWAY_NAME;
}

/**
 * Read a gateway's own version for display. A gateway answers
 * `{ name: "umixer", version }`, and only that shape counts: a bare vLLM's
 * `{ version }` has no `name`, so its version is never presented as a gateway's.
 * One cheap request per Dashboard refresh (not per poll tick), undefined on any
 * failure — the row simply omits it.
 */
export async function getGatewayVersion(
  serverUrl: string,
  requestHeaders: Record<string, string> = {},
): Promise<string | undefined> {
  const payload = await fetchVersionPayload(serverUrl, requestHeaders);
  return payload?.name === GATEWAY_NAME && typeof payload.version === 'string'
    ? payload.version
    : undefined;
}

async function fetchGatewayConfig(
  serverUrl: string,
  requestHeaders: Record<string, string> = {},
): Promise<GatewayConfig> {
  const url = buildEndpoint(serverUrl, 'config');
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: buildRequestHeaders(undefined, requestHeaders),
      signal: AbortSignal.timeout(GATEWAY_PROBE_TIMEOUT_MS),
    });
  } catch (err) {
    throw new Error(`GET ${url} failed: ${describeError(err)}`);
  }
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}${response.statusText ? `: ${response.statusText}` : ''} from ${url}`);
  }
  const config = (await response.json()) as GatewayConfig;
  if (!Array.isArray(config.servers) || !Array.isArray(config.models)) {
    throw new Error(`GET ${url} is not a gateway config: missing servers[] or models[].`);
  }
  return config;
}

// ─── Topology memo (display fallback only) ──────────────────────────
// Keyed by GATEWAY ENTRY id (per-entry truth: two entries on one gateway may
// carry different credentials). Unlike the limits memos this one has no TTL —
// it is not a freshness cache, it is the last known shape of a server used
// ONLY when a live fetch fails, so a restarted gateway does not blank its
// backend cards. Two owners bound its lifetime: Test & Refresh clears it so a
// manual pass re-reads live, and the Dashboard prunes it against the live
// registry every pre-pass, so a deleted or re-typed gateway entry can never
// resurrect its backends under a re-used id.

const topologyMemo = new Map<string, GatewayConfig>();

/** Live `/config` read with a last-known-good fallback. Returns `undefined`
 *  only when both the fetch failed AND no previous topology was recorded.
 *  A failure always reports through `onWarning` — a revoked token must leave
 *  a sentence in the output channel, not N confidently-stale cards. */
export async function getGatewayTopology(
  gatewayEntryId: string,
  serverUrl: string,
  requestHeaders: Record<string, string> = {},
  onWarning?: (message: string) => void,
): Promise<GatewayConfig | undefined> {
  try {
    const config = await fetchGatewayConfig(serverUrl, requestHeaders);
    topologyMemo.set(gatewayEntryId, config);
    return config;
  } catch (err) {
    const cached = topologyMemo.get(gatewayEntryId);
    onWarning?.(
      `gateway "${gatewayEntryId}" config read failed (${describeError(err)})` +
      (cached ? ' - showing last known backend list' : ' - no backends to show'),
    );
    return cached;
  }
}

/** Synchronous read of the remembered topology (no fetch). The Dashboard uses
 *  this to render the cards it already knows before the live `GET /config`
 *  resolves, so a settings edit never blanks the backend list for a round trip. */
export function getCachedGatewayTopology(gatewayEntryId: string): GatewayConfig | undefined {
  return topologyMemo.get(gatewayEntryId);
}

/** Drop all remembered topologies (Test & Refresh). */
export function clearGatewayTopologies(): void {
  topologyMemo.clear();
}

/** Forget every remembered topology whose gateway entry is no longer live —
 *  called by the Dashboard pre-pass with the current umixer entry ids, so
 *  deletion, re-typing, and id reuse cannot leave zombie cards. */
export function pruneGatewayTopologies(liveGatewayEntryIds: ReadonlySet<string>): void {
  for (const id of [...topologyMemo.keys()]) {
    if (!liveGatewayEntryIds.has(id)) topologyMemo.delete(id);
  }
}

/**
 * Project a gateway's topology into virtual Dashboard servers: one card per
 * backend with a non-null `readonlyEndpoint`, carrying the configured models
 * that serve on it as BARE CATALOG IDS (`modelIds`). The join is
 * `models[].serverId == servers[].id` — the contract's own join key, never
 * label matching — against the configured wire ids mapped through
 * {@link gatewayCatalogId}.
 *
 * The ids stay bare on purpose: each card feeds a poller of the RAW backend
 * type (llama.cpp, LM Studio, Ollama) that asks the relay for that model's
 * limits, and a raw backend only ever sees the id it serves. The gateway's
 * `:Mode` suffix exists solely on the chat wire, so a projected card carrying
 * `qwen3.8:Think` would resolve nothing. Several mode twins of one model are
 * one catalog entry and appear once.
 *
 * `gatewayBaseUrl` must be normalized (no trailing slash — the extension's
 * {@link normalizeServerUrl} guarantees it); the advertised
 * `readonlyEndpoint` starts with `/`, so the join is plain concatenation.
 *
 * Backends with `readonlyEndpoint === null` (openrouter behind the gateway)
 * get NO card: the gateway advertises no telemetry prefix for them, and the
 * contract's rule is "render unknown, never a guess". Their models still
 * ride the gateway card's own rows. Duplicate/empty backend ids are not
 * defended against — the gateway refuses to start with them (hard errors),
 * and a payload that lied would be a gateway defect, not user input.
 */
export function projectGatewayServers(
  config: GatewayConfig,
  gatewayBaseUrl: string,
  configuredWireIdsByGateway: string[],
): GatewayVirtualServer[] {
  // Configured catalog ids: the wire ids (`qwen3.8:Think`) are stripped first,
  // because every server-side surface speaks the bare id. A Set is enough —
  // the mode twins collapse into the one catalog entry the raw backend knows.
  const configuredCatalogIds = new Set(configuredWireIdsByGateway.map(gatewayCatalogId));

  const virtual: GatewayVirtualServer[] = [];
  for (const server of config.servers) {
    if (typeof server.readonlyEndpoint !== 'string' || !server.readonlyEndpoint) continue;

    const modelIds: string[] = [];
    for (const model of config.models) {
      if (model.serverId !== server.id) continue;
      if (!configuredCatalogIds.has(model.id)) continue;
      if (!modelIds.includes(model.id)) modelIds.push(model.id);
    }
    virtual.push({
      backendId: server.id,
      name: server.name || server.id,
      // The advertised prefix ends in '/'; pollers join paths with
      // buildEndpoint, which adds its own '/' — keep the base bare.
      serverUrl: `${gatewayBaseUrl}${server.readonlyEndpoint.replace(/\/+$/, '')}`,
      serverType: mapGatewayServerType(server.type),
      modelIds,
    });
  }
  return virtual;
}

/** Gateway type → extension poller type. Known local types map 1:1;
 *  `sglang` rides the vLLM poller (owner ruling); anything else behaves as
 *  vLLM, matching the gateway's own unrecognized-type policy. openrouter
 *  never reaches here (no telemetry prefix → no card). */
function mapGatewayServerType(gatewayType: string): ServerType {
  if (gatewayType === 'sglang') return 'vllm';
  return (KNOWN_SERVER_TYPES as readonly string[]).includes(gatewayType) && gatewayType !== 'umixer'
    ? (gatewayType as ServerType)
    : 'vllm';
}
