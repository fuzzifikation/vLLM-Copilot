/**
 * Session-effective gateway detection — ONE-WEEK TEST SCAFFOLDING.
 * Plan: docs/umixer-rollout-switch.md. Delete this module and its call sites
 * when the team test ends; settings carry an explicit `serverType` again after
 * that. Nothing here is permanent architecture.
 *
 * The operation: an operator swaps a plain-vLLM URL's backend to a umixer
 * gateway behind users' backs (and back again) without anyone touching
 * settings. An entry with NO explicit `serverType` therefore cannot trust the
 * stored default forever, so once per window session we ask the server itself:
 * `GET /version` answering `{ name: "umixer" }` is the gateway's positive
 * self-description (a bare vLLM answers `{ version }` with no `name`).
 *
 * Failure policy: unknown is NOT "not a gateway". A timeout, 404, or foreign
 * payload resolves undefined and every caller keeps the stored/default type —
 * a network blip can never demote a working server. Positive evidence only,
 * ever: an explicitly typed entry is law and never probed or overridden.
 */

import { isUsableServerUrl, normalizeServerUrl, sanitizeRequestHeaders, type ServerType } from '../config/serverCore.js';
import type { ServerEntry } from '../config/serverRegistry.js';
import { resolveServerType, type ModelConfig } from '../config/config.js';
import { probeGateway } from './gateway.js';

// Keyed by URL + header identity: two entries on one gateway may carry
// different credentials, and the probe speaks with them.
const memo = new Map<string, Promise<'umixer' | undefined>>();

function memoKey(serverUrl: string, requestHeaders: Record<string, string>): string {
  // Header NAME identity only — never values. The probe result is a property
  // of the server (its `/version` self-description), and a rotated token must
  // not re-arm a network request every window edit. A gateway that answers for
  // one valid token answers the same for the next; a wrong token gets a 401
  // and the caller's ordinary probes carry the real verdict.
  const names = Object.keys(requestHeaders ?? {})
    .map(k => k.toLowerCase())
    .sort()
    .join('&');
  return `${normalizeServerUrl(serverUrl)}|${names}`;
}

/**
 * 'umixer' when the URL positively identifies as a gateway, undefined for
 * "not a gateway / unknown — use the stored type". One probe per (URL, headers)
 * per window session; concurrent callers share the in-flight promise.
 */
export function sessionGatewayType(
  serverUrl: string,
  requestHeaders: Record<string, string> = {},
): Promise<'umixer' | undefined> {
  const key = memoKey(serverUrl, requestHeaders);
  let pending = memo.get(key);
  if (!pending) {
    pending = probeGateway(serverUrl, requestHeaders).then(isGateway => (isGateway ? ('umixer' as const) : undefined));
    memo.set(key, pending);
  }
  return pending;
}

/** Forget all session results (tests; nothing in production calls this — the
 *  window lifetime is the cache lifetime by design). */
export function resetSessionGatewayTypes(): void {
  memo.clear();
}

/**
 * Like `resolveServerType` (imported from config.ts), except an entry with NO
 * explicit `serverType` may be reclassified for this window session by
 * positive self-description: a server answering `GET /version` with
 * `{ name: "umixer" }` is a gateway even though settings defaulted it to
 * vLLM. An explicitly set type is law and never probed; a failed or negative
 * probe keeps the stored default. Only call sites whose behavior genuinely
 * differs between a gateway and plain vLLM adopt this — see the plan's
 * adoption list. Lives HERE, next to the probe it wraps, so `config.ts` keeps
 * importing nothing from `backends/` — the `no-circular` build gate enforces
 * the direction, and the whole file dies in one commit on the exit ramp.
 */
export async function resolveEffectiveServerType(
  model: ModelConfig | undefined,
  servers: ServerEntry[],
): Promise<ServerType> {
  const stored = resolveServerType(model, servers);
  if (!model || stored !== 'vllm') return stored;
  // The RAW entry, NOT `resolveServer`: an EffectiveServer normalizes an
  // ABSENT type to 'vllm' (serverRegistry.normalizeServerType), so asking it
  // "is the type set?" answers YES for every entry and the probe could never
  // fire. Same first-wins `find` rule `resolveServer` applies; an entry with
  // an unusable URL is unreachable there and pointless to probe here.
  const entry = servers.find(s => s.id === model.server);
  // Explicit `"serverType": "vllm"` is law; only an ABSENT field is a guess
  // the server itself may correct.
  if (!entry || entry.serverType !== undefined || !isUsableServerUrl(entry.serverUrl)) return stored;
  const probeHeaders = sanitizeRequestHeaders(entry.requestHeaders ?? {});
  return (await sessionGatewayType(normalizeServerUrl(entry.serverUrl), probeHeaders)) ?? stored;
}

/**
 * A registry entry asked as if it were a model: consumers that iterate
 * servers[] directly (the dashboard's gateway scan, the Manage Gateway
 * command) reuse {@link resolveEffectiveServerType} without inventing a fake
 * model id. The `server` ref points at the entry itself, so resolution lands
 * on the same entry — first-wins and all.
 */
export function serverEntryProbeModel(entry: ServerEntry): ModelConfig {
  return { id: `\u0000server:${entry.id}`, server: entry.id } as unknown as ModelConfig;
}
