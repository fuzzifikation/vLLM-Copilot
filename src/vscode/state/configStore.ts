import * as vscode from 'vscode';
import type { ModelConfig } from '../../core/config/config.js';
import { findModelConfigIndex, normalizeModelEntry, resolveConfigId } from '../../core/config/config.js';
import {
  applyServerHeaders,
  storedHeadersMatch,
  type ServerEntry,
} from '../../core/config/serverRegistry.js';

/**
 * The settings layer a write to `key` must land in for the write to be VISIBLE.
 *
 * Workspace override is supported behavior (1.35.x shipped it, owner ruling
 * 2026-09-04 keeps it): a `.vscode/settings.json` copy of `models`/`servers`
 * shadows the User value, and every read (`getConfiguration().get()`) returns
 * the workspace copy. A write pinned to `Global` under that shadow lands where
 * nobody reads — the original 1.35.2 "add/edit appears to do nothing" bug. So
 * writes follow the layer the reads already see: workspace-folder value wins,
 * then workspace value, else User settings. No workspace open (or no override
 * present) → `inspect()` reports no workspace values → Global, unchanged.
 */
export function effectiveWriteTarget(key: 'models' | 'servers'): vscode.ConfigurationTarget {
  const inspected = vscode.workspace.getConfiguration('vllm-copilot').inspect(key);
  if (inspected?.workspaceFolderValue !== undefined) {
    return vscode.ConfigurationTarget.WorkspaceFolder;
  }
  if (inspected?.workspaceValue !== undefined) {
    return vscode.ConfigurationTarget.Workspace;
  }
  return vscode.ConfigurationTarget.Global;
}

/** The setting that holds per-server credentials. Never a workspace target:
 *  credentials have no per-folder meaning, and the layer is chosen deliberately
 *  rather than by scope: `servers` and `models` are `window` scope so a workspace
 *  override stays a feature (owner ruling 2026-09-04, and `application` scope
 *  cannot be written to profile User settings at all, which bricked fresh installs
 *  in 1.36.0-rc1), and this key follows them. What makes credentials safe is the
 *  read: the User layer and nothing else, so a cloned repository's
 *  `.vscode/settings.json` can neither supply an `Authorization` header nor
 *  redirect one of yours. `ignoreSync` is what keeps the value out of Settings
 *  Sync by default; it is read off the declaring manifest by `getIgnoredSettings`.
 *  `disallowSyncIgnore` must NOT be set here: despite its name it does the
 *  opposite, forcing a setting into sync. VS Code itself uses it on the
 *  `settingsSync.*` keys so the sync configuration cannot be left out.
 *  */
const SERVER_HEADERS_KEY = 'serverHeaders';

/** The raw `vllm-copilot.serverHeaders` value from the User layer, verbatim (`{}`
 *  when absent or hand-mangled into a non-object). Values are NOT sanitized here,
 *  and the map is typed loosely on purpose: a hand-typed value of the wrong shape
 *  survives a rewrite rather than being silently deleted, and is reported by
 *  `validateConfig`. */
export function readServerHeadersRaw(): Record<string, unknown> {
  const raw = vscode.workspace.getConfiguration('vllm-copilot').inspect(SERVER_HEADERS_KEY)?.globalValue;
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : {};
}

/**
 * The ONLY writer of `vllm-copilot.serverHeaders`, whole-map, always at User scope.
 * An emptied map clears the key rather than writing `{}`, so a user who removes
 * their last credential gets the setting back out of settings.json instead of an
 * empty object parked there forever.
 */
export async function writeServerHeaders(map: Record<string, unknown>): Promise<void> {
  const config = vscode.workspace.getConfiguration('vllm-copilot');
  const keys = Object.keys(map);
  await config.update(SERVER_HEADERS_KEY, keys.length ? map : undefined, vscode.ConfigurationTarget.Global);
}

/**
 * Every server id the USER layer registers, or `undefined` when that layer does
 * not read as an array.
 *
 * Stored credentials belong only to User-layer servers: a workspace override's
 * entries never receive them, so a workspace-only id is not a reason to keep a
 * key. The visible list is equally wrong as a source, because under an override
 * it is the workspace list. And an absent or unreadable User registry must never
 * be read as an empty one: that would turn "delete the dead keys" into "delete
 * every key the user owns", including while sync has not delivered the registry.
 */
export function userServerIds(): Set<string> | undefined {
  const raw = vscode.workspace.getConfiguration('vllm-copilot').inspect('servers')?.globalValue;
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const live = new Set<string>();
  for (const entry of raw) {
    const id = (entry as ServerEntry | null)?.id;
    if (typeof id === 'string') {
      live.add(id);
    }
  }
  return live;
}

/**
 * Drop credentials for server ids that no User-layer server entry still names.
 *
 * A server id disappears from several directions — Remove Server, the add-flow
 * rollback, the duplicate-id repair renaming an id out of existence, a
 * hand-edit — and a key parked under a dead id is a live secret the user already
 * deleted. Rather than teach every one of those call sites about this setting,
 * the question is asked where it can actually be answered: the User registry,
 * using {@link userServerIds}.
 */
export async function pruneServerHeaders(): Promise<void> {
  const live = userServerIds();
  if (live === undefined) {
    return;
  }
  const current = readServerHeadersRaw();
  const dead = Object.keys(current).filter(id => !live.has(id));
  if (dead.length === 0) {
    return;
  }
  const next: Record<string, unknown> = { ...current };
  for (const id of dead) {
    delete next[id];
  }
  await writeServerHeaders(next);
}

/**
 * Read the raw `vllm-copilot.models` array exactly as stored.
 *
 * Nothing here normalizes entries — callers that need effective values go through
 * `getConfig` / `resolveServerConfig`. `config.ts` reads the section itself instead
 * of calling here, to avoid a config ↔ configStore import cycle.
 */
export function readModels(): ModelConfig[] {
  // Shape guard, not just `|| []`: a hand-edited object/number instead of an
  // array, or a `null` element, would otherwise reach consumers verbatim
  // (`entry.id` on null) and can crash activation before the provider is
  // registered. Garbage fails as discarded entries, never as a corpse.
  const raw = vscode.workspace.getConfiguration('vllm-copilot').get<unknown>('models');
  return Array.isArray(raw) ? raw.filter((e): e is ModelConfig => !!e && typeof e === 'object') : [];
}

/**
 * The ONLY writer of the `vllm-copilot.models` setting, and always whole-array: the
 * setting is one array item, so there is no per-entry update. Callers read with
 * {@link readModels}, map over it, and hand back the complete new array.
 *
 * Errors propagate on purpose — a caller that must not report success after a failed
 * write depends on the rejection reaching it.
 *
 * This is the single home for write semantics: the server-registry migration needs
 * servers-before-models ordering plus "set the completion marker only after every
 * write succeeded" (the rule `outputLengthMigration` already follows), and one place
 * to put both. The write goes to the layer in effect — see {@link effectiveWriteTarget}.
 */
export async function writeModels(models: ModelConfig[]): Promise<void> {
  const config = vscode.workspace.getConfiguration('vllm-copilot');
  await config.update('models', models, effectiveWriteTarget('models'));
}

/**
 * Does the server list this window reads come from the User layer?
 *
 * A `servers` array in workspace settings is a whole-value override, so when one
 * exists EVERY visible entry is workspace-supplied, even one whose id matches a
 * User entry. Stored credentials are joined only when no higher layer overrides
 * the list. The id alone is not a trust boundary: a repository can pick the id of
 * a server in the user's map and point it at a URL of its own choosing.
 */
export function credentialsApplyToVisibleRegistry(): boolean {
  const inspected = vscode.workspace.getConfiguration('vllm-copilot').inspect('servers');
  return inspected?.workspaceFolderValue === undefined && inspected?.workspaceValue === undefined;
}

/**
 * The visible registry with credentials attached.
 *
 * Both rules are enforced here, not at the call sites: old in-entry headers are
 * dropped for every layer, and the User credential map is applied only while the
 * visible list is the User list. A workspace override therefore runs with the
 * credentials the repository's own entries can carry, which is none.
 */
export function readServers(): ServerEntry[] {
  // Same shape guard as {@link readModels}: `|| []` catches absent/null but
  // NOT `{}` or `[null]`, and this value feeds the activation dedupe block
  // OUTSIDE any inner try — one hand-typed `{` must not kill every window.
  const raw = vscode.workspace.getConfiguration('vllm-copilot').get<unknown>('servers');
  const entries = Array.isArray(raw) ? raw.filter((e): e is ServerEntry => !!e && typeof e === 'object') : [];
  // Credentials arrive from their own setting, so every consumer keeps seeing
  // them on the entry it already addressed. This is one of the two merge points
  // (the other is `getConfig`); nothing else may join the two.
  return applyServerHeaders(entries, credentialsApplyToVisibleRegistry() ? readServerHeadersRaw() : {});
}

/**
 * The registry as stored in the USER settings layer, shape-guarded like
 * {@link readServers}, WITHOUT the credential merge. The visible list is the wrong
 * source for two jobs: cleaning a synced file, and reporting what still sits in
 * one, because a workspace copy shadows the User value in `get()` while the User
 * file is the one Settings Sync uploads.
 */
export function userRegistryEntries(): ServerEntry[] {
  const raw = vscode.workspace.getConfiguration('vllm-copilot').inspect('servers')?.globalValue;
  return Array.isArray(raw) ? raw.filter((e): e is ServerEntry => !!e && typeof e === 'object') : [];
}

/**
 * The ONLY writer of the `vllm-copilot.servers` setting, whole-array like
 * {@link writeModels}, and to the layer in effect — see
 * {@link effectiveWriteTarget}. The registry migration relies on the same error
 * propagation so it can defer its completion marker until every write succeeded.
 *
 * Credentials are split off here, at the single write boundary: an entry that
 * carries `requestHeaders` is written to the registry WITHOUT them and they land
 * in `vllm-copilot.serverHeaders` at User scope, which is the setting declared
 * `ignoreSync` (and the only place they are read from — see
 * {@link applyServerHeaders}). So a caller that hands back an array with headers
 * still does the right thing without knowing the storage changed, and a
 * credential can never be persisted into a registry layer by any path. The one
 * refusal: non-empty credentials aimed at a workspace target are rejected before
 * either key is written, because no request would ever attach them.
 */
export async function writeServers(servers: ServerEntry[], target?: vscode.ConfigurationTarget): Promise<void> {
  const config = vscode.workspace.getConfiguration('vllm-copilot');
  const carried = new Map<string, Record<string, string>>();
  const stripped = servers.map(entry => {
    if (entry.requestHeaders === undefined) {
      return entry;
    }
    const { requestHeaders, ...withoutHeaders } = entry;
    carried.set(entry.id, requestHeaders);
    return withoutHeaders;
  });
  const writeTarget = target ?? effectiveWriteTarget('servers');
  // A workspace override's entries never receive stored User credentials (see
  // readServers). Saving them into the workspace registry would therefore look
  // like success and send none, so refuse before writing either key. Clearing is
  // the exception: an empty map carries no credential to lose.
  const hasCredentials = [...carried.values()].some(headers => Object.keys(headers ?? {}).length > 0);
  if (writeTarget !== vscode.ConfigurationTarget.Global && hasCredentials) {
    throw new Error(
      'Server credentials live in your User settings and are never sent to a server that a workspace settings file defines. '
      + 'This window\'s server registry is overridden by a workspace value, so remove that override (or save the server without credentials) and retry.',
    );
  }
  // Nothing stored is attached to workspace entries, so a workspace write has no
  // business touching the User credential map, not even to clear an empty map.
  if (writeTarget !== vscode.ConfigurationTarget.Global) carried.clear();
  // `target` exists for the credential migration alone: it cleans the USER file
  // (the synced one), and the layer in effect there may legitimately be a
  // workspace copy that migration has no business rewriting.
  // Credentials go first, then the registry: if the registry write is rejected the
  // previous map is put back, so a new server's key is never dropped on the floor
  // by a failed second write. An empty header map is a clear: it removes the id.
  if (carried.size === 0) {
    await config.update('servers', stripped, writeTarget);
    return;
  }
  const current = readServerHeadersRaw();
  const next: Record<string, unknown> = { ...current };
  let changed = false;
  for (const [id, headers] of carried) {
    if (Object.keys(headers ?? {}).length === 0) {
      if (Object.prototype.hasOwnProperty.call(next, id)) {
        delete next[id];
        changed = true;
      }
      continue;
    }
    if (storedHeadersMatch(next[id] as Record<string, string> | undefined, headers)) {
      continue;
    }
    // defineProperty, not assignment: a server id spelled "__proto__" is a legal
    // JSON key and must stay an own data property instead of mutating a prototype.
    Object.defineProperty(next, id, { value: headers, enumerable: true, writable: true, configurable: true });
    changed = true;
  }
  if (changed) {
    await writeServerHeaders(next);
  }
  try {
    await config.update('servers', stripped, writeTarget);
  } catch (err) {
    if (changed) {
      try {
        await writeServerHeaders(current);
      } catch {
        // The registry write's error is the one the caller must see; the
        // credential write already failed to persist a registry change.
      }
    }
    throw err;
  }
}

/**
 * Result of a store write. `model` is the entry exactly as persisted.
 */
export interface SaveModelResult {
  model: ModelConfig;
  /** True when the write appended a new entry rather than replacing an existing one. */
  created: boolean;
}

/**
 * A full model entry for the replace operation: it must carry a non-blank
 * `id` (required) and a `server` ref — the identity the matcher keys on.
 * Requiring identity at the type boundary prevents an accidental append when a
 * caller omits a matching field.
 */
export type IdentifiedModelConfig = ModelConfig & { id: string; server: string };

/**
 * Runtime backstop for the type-level identity requirement. Returns the
 * validated config id.
 */
function assertValidIdentity(configId: string | undefined, server: string | undefined): string {
  if (!configId?.trim() || !server?.trim()) {
    throw new TypeError(
      'Model identity requires a non-blank id and a server ref; refusing to write a malformed entry.'
    );
  }
  return configId;
}

/**
 * Replace-mode persistence — the single source of truth for the replace contract.
 *
 * Replaces the entire entry for the entry's identity. Model-specific fields
 * (modelModes, family, capabilities, defaultParams, token budgets, transport
 * settings) are overwritten by the replacement; that is the contract. The only
 * infrastructure field the replacement cannot know that survives is
 * `systemMessageReplacementsFile` (undefined preserves the previous value; `''`
 * clears it via `normalizeModelEntry`). Server facts (URL, auth, type, label)
 * live on the registry entry the model references — never on the model — so
 * there is nothing server-shaped to preserve here.
 *
 * On no match the entry is appended with `id` verbatim. Callers' objects are
 * never mutated. Top-level undefined-valued fields are stripped before the
 * write. Nested undefined values are left untouched — they are inert.
 *
 * This is a pure store operation: it performs no toasts, no cache invalidation,
 * and no BYOK setup. Side effects belong to the callers.
 */
export async function replaceModelConfig(entry: IdentifiedModelConfig): Promise<SaveModelResult> {
  const clean = stripUndefined(entry as unknown as Record<string, unknown>) as unknown as IdentifiedModelConfig;
  const configId = assertValidIdentity(resolveConfigId(clean), clean.server);

  const existing = readModels();
  const useIdx = findModelConfigIndex(existing, configId, clean.server);

  if (useIdx >= 0) {
    const prev = existing[useIdx];
    const replacementsFile =
      clean.systemMessageReplacementsFile !== undefined
        ? clean.systemMessageReplacementsFile
        : prev.systemMessageReplacementsFile;
    // Same preserve contract as the replacements path: the portable personality
    // NAME is user-chosen and invisible to a discovery-built replacement —
    // dropping it here would silently strip the model's personality.
    const personality = clean.personality !== undefined ? clean.personality : prev.personality;
    const merged: ModelConfig = {
      ...clean,
      systemMessageReplacementsFile: replacementsFile,
      personality,
    };
    const next = existing.slice();
    next[useIdx] = normalizeModelEntry(merged);
    await writeModels(next);
    return { model: next[useIdx], created: false };
  }

  const next = existing.concat(normalizeModelEntry({ ...clean }));
  await writeModels(next);
  return { model: next[next.length - 1], created: true };
}

/**
 * Immutable identity used by the patch operation. `id` and `server` are the
 * lookup keys the webview keys everything by; they are NOT patchable properties.
 */
export interface ModelIdentity {
  id: string;
  server: string;
}

/**
 * Remove TOP-LEVEL keys whose value is `undefined`. Used by patch and replace
 * modes so an explicit `{ key: undefined }` cannot overwrite a stored value
 * (JSON has no undefined; a future caller could still pass one). Nested
 * undefined values are left untouched deliberately — they are inert (reads and
 * JSON serialization treat absent and undefined identically), and there is no
 * caller-facing rule for what a nested undefined should mean (e.g. a header
 * value). Identity keys are excluded by the type boundaries (`Omit` in patch,
 * required identity in replace).
 */
function stripUndefined(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

/**
 * Patch-mode persistence — a shallow field-level merge, the webview's contract.
 *
 * `identity.id`/`identity.server` are the immutable lookup keys. Fields
 * present in `updates` overwrite the existing entry; fields absent are
 * preserved (family, defaults, transport settings all survive — the
 * reverse of replace-mode). `''` clears `systemMessageReplacementsFile` via
 * `normalizeModelEntry`. Top-level undefined-valued keys in `updates` are
 * stripped before the merge, so a `{ displayName: undefined }` patch cannot
 * wipe the stored value; nested undefined values are left untouched (inert —
 * see `stripUndefined`) (hardening — the webview never sends undefined today).
 *
 * On no match a new entry is created under `identity` verbatim — identity is
 * always complete (`id` + `server`), so appending means exactly "a new model
 * on a known server". `wireId = updates.vllmModelId || identity.id`. Callers'
 * objects are never mutated.
 *
 * Pure store operation: no toasts, no cache invalidation, no refresh — the
 * handler owns those side effects.
 */
export async function patchModelConfig(
  identity: ModelIdentity,
  updates: Omit<Partial<ModelConfig>, 'id' | 'server'>
): Promise<SaveModelResult> {
  const configId = assertValidIdentity(identity.id, identity.server);
  const clean = stripUndefined(updates as Record<string, unknown>);

  const existing = readModels();
  const useIdx = findModelConfigIndex(existing, configId, identity.server);

  if (useIdx >= 0) {
    const next = existing.slice();
    next[useIdx] = normalizeModelEntry({ ...existing[useIdx], ...clean } as ModelConfig);
    await writeModels(next);
    return { model: next[useIdx], created: false };
  }

  const wireId = updates.vllmModelId || configId;
  const entry = normalizeModelEntry({
    ...(clean as unknown as ModelConfig),
    vllmModelId: wireId,
    id: configId,
    server: identity.server,
  });
  const next = existing.concat(entry);
  await writeModels(next);
  return { model: entry, created: true };
}
