import { describe, it, expect, afterEach } from 'vitest';
import * as vscode from 'vscode';
import { resolveServerType, resolveModelSettings, resolveMaxTokensForRequest, buildModelId, toPublicModelConfig, normalizeModelEntry, type ModelConfig } from '../src/core/config/config.js';
import { validateConfig } from '../src/vscode/state/config.js';
import { buildAuthHeaders } from '../src/vscode/commands/serverAuth.js';
import type { ServerEntry } from '../src/core/config/serverRegistry.js';

// ── resolveMaxTokensForRequest ──────────────────────────────────────────

describe('resolveMaxTokensForRequest', () => {
  it('falls back to the model ceiling when nothing is configured', () => {
    expect(resolveMaxTokensForRequest(undefined, undefined, 4096)).toBe(4096);
  });

  it('honors the selected mode max_tokens over defaultParams (coherent advertised)', () => {
    const override = {
      id: 'm', server: 'srv',
      defaultParams: { max_tokens: 1000 },
      modelModes: { Think: { max_tokens: 8000 }, Fast: {} },
    };
    // Advertised = 8000 (metadata re-registered to the mode's budget).
    expect(resolveMaxTokensForRequest(override, 'Think', 8000)).toBe(8000);
    // A mode without max_tokens falls back to defaultParams (below advertised).
    expect(resolveMaxTokensForRequest(override, 'Fast', 8000)).toBe(1000);
  });

  it('clamps a configured max_tokens to the advertised budget (never exceeds it)', () => {
    // Finding 2 / Option A: Copilot was told 8000 (advertised, already ceiling +
    // window clamped). A mode wanting 32000 must not send more than advertised —
    // the wire can never exceed what Copilot was told.
    const override = {
      id: 'm', server: 'srv',
      modelModes: { Big: { max_tokens: 32000 } },
    };
    expect(resolveMaxTokensForRequest(override, 'Big', 8000)).toBe(8000);
  });

  it('floors fractional/negative values and ignores non-numeric max_tokens', () => {
    const badMode = { id: 'm', server: 'srv', modelModes: { X: { max_tokens: 'lots' as any } } };
    expect(resolveMaxTokensForRequest(badMode, 'X', 4096)).toBe(4096);
    const frac = { id: 'm', server: 'srv', modelModes: { X: { max_tokens: 12.9 } } };
    expect(resolveMaxTokensForRequest(frac, 'X', 4096)).toBe(12);
  });

  it('never returns a budget below 1', () => {
    const override = { id: 'm', server: 'srv', modelModes: { X: { max_tokens: -5 } } };
    expect(resolveMaxTokensForRequest(override, 'X', 4096)).toBe(1);
  });

  it('picker outranks mode and defaultParams max_tokens', () => {
    const override = {
      id: 'm', server: 'srv',
      defaultParams: { max_tokens: 1000 },
      modelModes: { Think: { max_tokens: 8000 } },
    };
    // Even though Think wants 8000, the explicit UI pick (4096) wins.
    expect(resolveMaxTokensForRequest(override, 'Think', 8000, 4096)).toBe(4096);
    // Picking the full advertised length still works.
    expect(resolveMaxTokensForRequest(override, 'Think', 8000, 8000)).toBe(8000);
  });

  it('clamps the picker pick to the advertised ceiling too', () => {
    const override = { id: 'm', server: 'srv', modelModes: { Think: { max_tokens: 8000 } } };
    // A stale cached schema offering more than advertised must not exceed it.
    expect(resolveMaxTokensForRequest(override, 'Think', 8000, 32000)).toBe(8000);
  });

  it('ignores a non-finite picker value and falls back to mode/defaultParams', () => {
    const override = {
      id: 'm', server: 'srv',
      defaultParams: { max_tokens: 1000 },
      modelModes: { Think: { max_tokens: 8000 } },
    };
    expect(resolveMaxTokensForRequest(override, 'Think', 8000, Number.NaN)).toBe(8000);
    // undefined picker → legacy resolution unchanged.
    expect(resolveMaxTokensForRequest(override, 'Think', 8000, undefined)).toBe(8000);
  });

  it('floors a fractional picker pick', () => {
    expect(resolveMaxTokensForRequest(undefined, undefined, 8000, 4096.9)).toBe(4096);
  });
});

// ── resolveServerType ───────────────────────────────────────────────────

describe('resolveServerType', () => {
  const servers: ServerEntry[] = [
    { id: 'plain', serverUrl: 'http://a:8000' },
    { id: 'lm', serverUrl: 'http://b:8000', serverType: 'lmstudio' },
    { id: 'llama', serverUrl: 'http://c:8000', serverType: 'llamacpp' },
    { id: 'oll', serverUrl: 'http://d:8000', serverType: 'ollama' },
    { id: 'v', serverUrl: 'http://e:8000', serverType: 'vllm' },
  ];
  const model = (server: string): ModelConfig => ({ id: 'm', server });

  it('always returns vllm for an undefined model or an entry without an explicit type (policy)', () => {
    expect(resolveServerType(undefined, servers)).toBe('vllm');
    expect(resolveServerType(model('plain'), servers)).toBe('vllm');
  });

  it('a dangling server ref falls back to vllm, same as a missing type', () => {
    expect(resolveServerType(model('ghost'), servers)).toBe('vllm');
    expect(resolveServerType(model('plain'), [])).toBe('vllm');
  });

  it('returns the explicit backend of the referenced entry', () => {
    expect(resolveServerType(model('lm'), servers)).toBe('lmstudio');
    expect(resolveServerType(model('llama'), servers)).toBe('llamacpp');
    expect(resolveServerType(model('oll'), servers)).toBe('ollama');
    expect(resolveServerType(model('v'), servers)).toBe('vllm');
  });
});

describe('resolveModelSettings', () => {
  it('normalizes invalid transport and retry values before runtime control flow', () => {
    expect(resolveModelSettings({
      id: 'm',
      server: 'srv',
      maxOutputTokens: Number.NaN,
      estimateCharsPerToken: Number.NaN,
      streamInactivityTimeout: -10,
      initialResponseTimeoutMs: Number.POSITIVE_INFINITY,
      autoContinueRetries: -1,
    })).toEqual({
      maxOutputTokens: 4096,
      estimateCharsPerToken: 3.5,
      streamInactivityTimeout: 0,
      initialResponseTimeoutMs: 600000,
      autoContinueRetries: 0,
    });
  });

  it('floors retry counts to a non-negative integer', () => {
    expect(resolveModelSettings({ id: 'm', server: 'srv', autoContinueRetries: 2.9 }).autoContinueRetries).toBe(2);
  });
});

// ── toPublicModelConfig ───────────────────────────────────────────────────

describe('toPublicModelConfig', () => {
  const base = { id: 'm', vllmModelId: 'wire', server: 'srv' } satisfies ModelConfig;

  it('returns a copy unchanged — models carry no credentials post-registry', () => {
    expect(toPublicModelConfig(base)).toEqual(base);
    expect(toPublicModelConfig(base)).not.toBe(base);
  });

  it('strips legacy credential keys a hand-edited settings.json smuggles back', () => {
    const cfg = {
      ...base,
      displayName: 'Model',
      requestHeaders: { Authorization: ['Bearer', 'secret-a'].join(' ') },
      apiKey: 'plain-secret',
    } as unknown as ModelConfig;
    const out = toPublicModelConfig(cfg);
    expect(out.displayName).toBe('Model');
    expect('requestHeaders' in out).toBe(false);
    expect('apiKey' in out).toBe(false);
  });
});

describe('buildAuthHeaders', () => {
  it('sets Authorization Bearer when key is present', () => {
    const headers = buildAuthHeaders('my-key');
    expect(headers['Authorization']).toBe('Bearer my-key');
    expect(headers['x-api-key']).toBeUndefined();
  });
});

// ── buildModelId ──────────────────────────────────────────────────────────

describe('buildModelId', () => {
  it('formats as "<model> on <entry-id>"', () => {
    expect(buildModelId('localhost-8000', 'zai-glm-52')).toBe('zai-glm-52 on localhost-8000');
  });

  it('preserves slashes and colons in the wire id (repo-style and suffixed ids)', () => {
    expect(buildModelId('gw-8000', 'zai-org/GLM-5.2')).toBe('zai-org/GLM-5.2 on gw-8000');
    expect(buildModelId('openrouter', 'x/y:free')).toBe('x/y:free on openrouter');
  });

  it('produces distinct ids for the same model on two entries — even entries sharing one host', () => {
    // The point of keying on the ENTRY id: same URL + different credentials is
    // two entries, and both serving the same wire model must not collide.
    const a = buildModelId('gw-8000', 'glm');
    const b = buildModelId('gw-8000-2', 'glm');
    expect(a).not.toBe(b);
  });
});

// ── validateConfig: hidden contextWindow fallback ─────────────────────────────────
// The runtime resolver refuses a configured window that is not a whole number
// above 50,000 (no upper bound — a giant entry is the user's business);
// validateConfig must apply the SAME guard at load, so a hand-edited 2.5 or
// 4096 is audible in settings, not a silent later "not served".

describe('validateConfig contextWindow validation', () => {
  const configWith = (contextWindow?: number) => ({
    models: [{ id: 'm', server: 's', ...(contextWindow !== undefined ? { contextWindow } : {}) }],
    servers: [{ id: 's', serverUrl: 'http://h:1' }],
  });
  const ctxWarnings = (config: unknown) =>
    validateConfig(config as never).filter(w => w.includes('contextWindow'));

  it('warns about a hand-edited non-integer, zero, negative or sub-50k contextWindow', () => {
    for (const bad of [2.5, 0, -1024, 4096, 50000]) {
      expect(ctxWarnings(configWith(bad)).some(w => w.includes(String(bad)))).toBe(true);
    }
  });

  it('stays silent for a valid (however huge) or absent contextWindow', () => {
    expect(ctxWarnings(configWith(262144))).toEqual([]);
    expect(ctxWarnings(configWith(1e30))).toEqual([]);
    expect(ctxWarnings(configWith())).toEqual([]);
  });
});

// ── validateConfig: maxOutputTokens vector (the Output length ladder) ─────────
// The real contract is the one `buildOutputLengthLadder` emits and the picker
// renders: head = the DEFAULT rung (the rung closest to 10% of the window, so
// often NOT the largest), the tail strictly descending, no duplicates. A
// validator that demanded a globally descending array flagged the ladder the
// product itself writes into settings.json.

describe('validateConfig maxOutputTokens vector validation', () => {
  const configWith = (maxOutputTokens: unknown) => ({
    models: [{ id: 'm', server: 's', maxOutputTokens }],
    servers: [{ id: 's', serverUrl: 'http://h:1' }],
  });
  const budgetWarnings = (maxOutputTokens: unknown) =>
    validateConfig(configWith(maxOutputTokens) as never).filter(w => w.includes('maxOutputTokens'));

  it('accepts a generated ladder whose default rung is smaller than the rungs above it', () => {
    // buildOutputLengthLadder(131072, 262144) — head 32768, tail descending.
    expect(budgetWarnings([32768, 131072, 65536, 16384])).toEqual([]);
    expect(budgetWarnings([50000, 25000, 16384])).toEqual([]);
    expect(budgetWarnings([4096])).toEqual([]);
    expect(budgetWarnings(4096)).toEqual([]);
    expect(budgetWarnings(undefined)).toEqual([]);
  });

  it('warns when the entries after the default are not strictly descending', () => {
    const ascending = budgetWarnings([32768, 16384, 65536]);
    expect(ascending).toHaveLength(1);
    expect(ascending[0]).toContain('descending');
    // An equal neighbour in the tail is not a descent either.
    expect(budgetWarnings([32768, 65536, 65536]).some(w => w.includes('descending'))).toBe(true);
  });

  it('warns about a duplicate rung anywhere in the vector', () => {
    for (const dup of [[32768, 32768], [32768, 65536, 32768], [32768, 16384, 16384]]) {
      const warnings = budgetWarnings(dup);
      expect(warnings.some(w => w.includes('duplicate')), JSON.stringify(dup)).toBe(true);
    }
  });

  it('still reports an empty array, a non-positive entry and a too-long menu', () => {
    expect(budgetWarnings([])[0]).toContain('empty array');
    expect(budgetWarnings([32768, 0])[0]).toContain('positive integers');
    expect(budgetWarnings([9, 8, 7, 6, 5, 4, 3, 2, 1])[0]).toContain('only the first 8');
  });
});

// ── normalizeModelEntry: the '' clear signal ─────────────────────────────────
// Migrations express "remove this key" with `''` (the webview too). The mapping
// lives BESIDE the modes and is not a `ModelConfig` key, so it needs its own
// entry in the clearable set — otherwise a migration that prunes every alias
// persists `"copilotHarnessMapping": ""` where every consumer demands an object
// or absence.

describe('normalizeModelEntry clears the harness mapping on the empty signal', () => {
  // The entries below are deliberately smuggled through a cast: the whole point
  // is a field the `ModelConfig` type does not carry.
  type Raw = Record<string, unknown>;

  it('deletes copilotHarnessMapping (and modelModes) set to an empty string', () => {
    const entry = normalizeModelEntry({
      id: 'm', server: 's',
      modelModes: '',
      copilotHarnessMapping: '',
      defaultMode: 'Fast',
    } as unknown as ModelConfig);
    expect('modelModes' in entry).toBe(false);
    expect('copilotHarnessMapping' in (entry as unknown as Raw)).toBe(false);
    expect(entry.defaultMode).toBe('Fast'); // untouched fields survive
  });

  it('keeps a real mapping and leaves an absent one absent', () => {
    const mapping = { high: 'Deep' };
    const kept = normalizeModelEntry({ id: 'm', server: 's', copilotHarnessMapping: mapping } as unknown as ModelConfig);
    expect((kept as unknown as Raw).copilotHarnessMapping).toEqual(mapping);
    expect('copilotHarnessMapping' in (normalizeModelEntry({ id: 'm', server: 's' }) as unknown as Raw)).toBe(false);
  });
});

// ── validateConfig: malformed raw settings (CR-88) ────────────────────────────────
// CR-36 promised "garbage fails as a warning, not a corpse". The readers shred
// non-object elements before validateConfig can see them, so the warning must
// come from the RAW section check. These pin that it actually surfaces.

describe('validateConfig raw-shape warnings (CR-88)', () => {
  afterEach(() => {
    vscode.workspace._mockConfig = {};
  });
  const cleanConfig = { models: [], servers: [] };

  it('warns when the raw servers section is not an array, even though readers filter it to empty', () => {
    // The exact hand-edited shape CR-36 was about: getConfig hands validateConfig
    // a filtered [], so only the raw read can report this.
    vscode.workspace._mockConfig = { servers: { notAnArray: true } };
    const warnings = validateConfig(cleanConfig as never);
    expect(warnings.some(w => w.includes('"vllm-copilot.servers" is not an array'))).toBe(true);
  });

  it('counts non-object elements instead of silently dropping them', () => {
    vscode.workspace._mockConfig = { servers: [null, 'x', { id: 'a', serverUrl: 'http://h:1' }] };
    const warnings = validateConfig(cleanConfig as never);
    expect(warnings.some(w => /2 malformed elements in "vllm-copilot\.servers"/.test(w))).toBe(true);
  });

  it('reports a single malformed element in singular form', () => {
    vscode.workspace._mockConfig = { models: [{ id: 'm', server: 's' }, 5] };
    const warnings = validateConfig(cleanConfig as never);
    expect(warnings.some(w => w.includes('1 malformed element in "vllm-copilot.models"'))).toBe(true);
  });

  it('stays silent when sections are absent or clean', () => {
    vscode.workspace._mockConfig = {};
    expect(validateConfig(cleanConfig as never)).toEqual([]);
    vscode.workspace._mockConfig = { servers: [{ id: 'a', serverUrl: 'http://h:1' }], models: [] };
    expect(validateConfig(cleanConfig as never)).toEqual([]);
  });
});
