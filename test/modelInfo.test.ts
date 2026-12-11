import { describe, it, expect, vi } from 'vitest';

// The shared vscode mock reports an unparseable `version`, which makes the
// 1.135 infoText gate fall shut and every picker-hover banner invisible to
// tests. This file's registry pins a hosting version so the routing-banner
// assertions below can see exactly what a 1.135+ picker renders.
vi.mock('vscode', async (importOriginal) => {
  const mod = await importOriginal<Record<string, unknown>>();
  return { ...mod, version: '1.135.0' };
});

import { buildModelInfo as projectDescriptor } from '../src/vscode/copilot/modelInfo.js';
import { describeModel } from '../src/core/catalog/describe.js';
import { formatCostRate } from '../src/core/usage/money.js';

/**
 * Phase-4 seam: the model FACTS are computed by core `describeModel`, the
 * picker copy by the host projection. This wrapper keeps the former
 * positional test surface - the effective pick rides in as `selectedLength`
 * and the menu ceiling is DERIVED from the facts (it used to be injected),
 * which is what discovery always did anyway.
 */
function buildModelInfo(
  serverModel: { id: string; max_model_len: number },
  override: any,
  _config: { maxOutputTokens: number },
  serverType: any,
  reportedMaxOutputTokens?: number,
  onFamilyFallback?: (family: string, modelId: string) => void,
  effectiveOutputTokens?: number,
  _outputMenuCeiling?: number,
): any {
  // `config` (the former settings stand-in) is gone: describeModel derives
  // the model settings from the override, exactly like discovery does.
  void 0;
  const descriptor = describeModel({
    wireId: serverModel.id,
    contextWindow: serverModel.max_model_len,
    serverType,
    override,
    reportedMaxOutputTokens,
    selectedLength: effectiveOutputTokens,
  });
  if (descriptor.familyFromFallback) onFamilyFallback?.(descriptor.family, descriptor.wireId);
  return projectDescriptor(descriptor);
}

describe('buildModelInfo picker id derivation', () => {
  it('uses an explicit id as the picker id', () => {
    const info = buildModelInfo(
      { id: 'Qwen/Qwen3-8B', max_model_len: 32768 },
      { id: 'my-preset', vllmModelId: 'Qwen/Qwen3-8B', server: 'srv' },
      { maxOutputTokens: 4096 },
      'vllm',
    );
    expect(info.id).toBe('my-preset');
  });

  it('falls back to the server model id when the override carries no id', () => {
    const info = buildModelInfo(
      { id: 'Qwen/Qwen3-8B', max_model_len: 32768 },
      { vllmModelId: 'Qwen/Qwen3-8B', server: 'srv' },
      { maxOutputTokens: 4096 },
      'vllm',
    );
    expect(info.id).toBe('Qwen/Qwen3-8B');
  });

  it('keys the same wire model apart by distinct config ids per server', () => {
    const a = buildModelInfo(
      { id: 'X', max_model_len: 1000 },
      { id: 'x-on-a', vllmModelId: 'X', server: 'a' },
      { maxOutputTokens: 512 },
      'vllm',
    );
    const b = buildModelInfo(
      { id: 'X', max_model_len: 1000 },
      { id: 'x-on-b', vllmModelId: 'X', server: 'b' },
      { maxOutputTokens: 512 },
      'vllm',
    );
    expect(a.id).toBe('x-on-a');
    expect(b.id).toBe('x-on-b');
    expect(a.id).not.toBe(b.id);
  });

  it('falls back to the picker id for the display name when no displayName', () => {
    const info = buildModelInfo(
      { id: 'X', max_model_len: 1000 },
      { id: 'cfg-x', vllmModelId: 'X', server: 'a' },
      { maxOutputTokens: 512 },
      'vllm',
    );
    expect(info.name).toBe('cfg-x');
  });

  it('keeps displayName as the picker label when set', () => {
    const info = buildModelInfo(
      { id: 'X', max_model_len: 1000 },
      { id: 'cfg-x', vllmModelId: 'X', displayName: 'My Model', server: 'a' },
      { maxOutputTokens: 512 },
      'vllm',
    );
    expect(info.name).toBe('My Model');
    expect(info.id).toBe('cfg-x');
  });

  it.each(['vllm', 'lmstudio', 'llamacpp', 'ollama'] as const)('uses the vLLM icon for %s models', (serverType) => {
    const info = buildModelInfo(
      { id: 'X', max_model_len: 1000 },
      { id: 'cfg-x', vllmModelId: 'X', server: 'a' },
      { maxOutputTokens: 512 },
      serverType,
    );
    expect((info as unknown as { statusIcon?: { id: string } }).statusIcon?.id).toBe('vllm-copilot-model');
  });

  it('uses the OpenRouter glyph for openrouter models', () => {
    const info = buildModelInfo(
      { id: 'X', max_model_len: 1000 },
      { id: 'cfg-x', vllmModelId: 'X', server: 'a' },
      { maxOutputTokens: 512 },
      'openrouter',
    );
    expect((info as unknown as { statusIcon?: { id: string } }).statusIcon?.id).toBe('vllm-copilot-openrouter');
  });

  it('a pinned provider and a routing mode never claim to be active together', () => {
    // Hand-edited config shape: every UI write path drops one when the other
    // is set, but the hover banner must still not promise a request shape the
    // request path can never send (provider pin = single provider, no
    // sorting). Only the pin is advertised.
    const info = buildModelInfo(
      { id: 'X', max_model_len: 1000 },
      { id: 'cfg-x', vllmModelId: 'X', server: 'a', provider: 'foo', routingMode: 'nitro' },
      { maxOutputTokens: 512 },
      'openrouter',
    ) as { infoText?: Record<string, string> };
    expect(info.infoText?.openrouter_routing).toBe('OpenRouter requests are pinned to provider "foo".');
    expect(info.infoText?.openrouter_routing).not.toContain('nitro');
  });

  it('an unpinned model still advertises its non-default routing mode', () => {
    // The gate above must not swallow the mode banner wholesale: Auto routing
    // is exactly where "nitro"/"exacto" sorting really applies.
    const info = buildModelInfo(
      { id: 'X', max_model_len: 1000 },
      { id: 'cfg-x', vllmModelId: 'X', server: 'a', routingMode: 'nitro' },
      { maxOutputTokens: 512 },
      'openrouter',
    ) as { infoText?: Record<string, string> };
    expect(info.infoText?.openrouter_routing).toBe('OpenRouter requests are \"nitro\" routing.');
  });

});

describe('buildModelInfo outputMenuCeiling (pick-as-advertised scaling)', () => {
  // Discovery advertises the tracked pick via `effectiveOutputTokens` but keeps
  // the override RAW (its vector IS the menu) and passes the static PRE-pick
  // ceiling separately: the dropdown must keep offering lengths above the pick,
  // and a deliberate pick must not read as a clamp warning.
  const override = { id: 'X', vllmModelId: 'X', server: 'srv', maxOutputTokens: [65536, 32768, 16384] };
  const serverModel = { id: 'X', max_model_len: 262144 };
  // configurationSchema + warningText are chatProvider-proposal fields, absent from stable types.
  type CeilingInfo = { maxOutputTokens?: number; maxInputTokens?: number; warningText?: Record<string, string>; configurationSchema?: { properties?: Record<string, { enum?: number[] }> } };

  it('advertises the picked budget while the menu keeps bigger options and no clamp banner fires', () => {
    // User picked 16384 of a 65536 ceiling; configured output == ceiling, so
    // there is no clamp — only the pick shrank the advertised output.
    const info = buildModelInfo(
      serverModel,
      override, // RAW override — its vector is the menu; the clone would kill it
      { maxOutputTokens: 32768 },
      'vllm',
      undefined,
      undefined,
      16384, // effectiveOutputTokens — the tracked pick
      65536, // outputMenuCeiling
    ) as CeilingInfo;
    expect(info.maxOutputTokens).toBe(16384);
    expect(info.maxInputTokens).toBe(262144 - 16384); // freed tokens grew the prompt budget
    const enumVals = info.configurationSchema?.properties?.maxOutputTokens?.enum;
    expect(enumVals).toEqual([65536, 32768, 16384]); // bigger picks remain selectable
    expect(info.warningText?.output_limit).toBeUndefined();
  });

  it('without a ceiling, scales menu and banner against the advertised budget (fallback)', () => {
    // A server-reported output ceiling clamps the advertised budget below the
    // configured value. Without a separate outputMenuCeiling the menu shrinks
    // with it and the clamp warns — the legacy path for callers that pass no
    // ceiling (pre-pick behavior: menu and banner follow the advertised budget).
    const info = buildModelInfo(
      serverModel,
      override, // head 65536 configured, no pick → legacy path
      { maxOutputTokens: 32768 },
      'vllm',
      40000, // reportedMaxOutputTokens
    ) as CeilingInfo;
    expect(info.maxOutputTokens).toBe(40000);
    const enumVals = info.configurationSchema?.properties?.maxOutputTokens?.enum;
    expect(enumVals).toEqual([32768, 16384]); // 65536 pruned — menu follows the advertised budget
    expect(info.warningText?.output_limit).toBeDefined(); // 65536 configured > 40000 → warns
  });
});

// ── family heuristic (folded from test/modelUtils.test.ts; exercised through
// buildModelInfo, its sole production caller - the helper is module-private) ──

describe('buildModelInfo family heuristic', () => {
  it('reports org-name fallback (GLM/ChatGLM not in list) via the fallback callback', () => {
    // GLM — exactly the family-fallback trap the old known-bugs doc flagged. Intentionally not in
    // KNOWN_FAMILIES; the authoritative family must come from a preset or HF.
    const fallbacks: Array<[string, string]> = [];
    const info = buildModelInfo(
      { id: 'zai-org/GLM-5.2', max_model_len: 32768 },
      { id: 'glm', vllmModelId: 'zai-org/GLM-5.2', server: 'srv' },
      { maxOutputTokens: 4096 },
      'vllm',
      undefined,
      (family, modelId) => fallbacks.push([family, modelId]),
    );
    expect(info.family).toBe('zai-org');
    // fromFallback surfaced to the caller so discovery can log the guess.
    expect(fallbacks).toEqual([['zai-org', 'zai-org/GLM-5.2']]);
  });

  it('matches codellama before llama (longer family wins via iteration order)', () => {
    // codellama is checked first; the substring "llama" appears inside it but
    // the loop returns the codellama match, not llama.
    const fallbacks: string[] = [];
    const info = buildModelInfo(
      { id: 'codellama/CodeLlama-34b', max_model_len: 16384 },
      { id: 'cl', vllmModelId: 'codellama/CodeLlama-34b', server: 'srv' },
      { maxOutputTokens: 4096 },
      'vllm',
      undefined,
      family => fallbacks.push(family),
    );
    expect(info.family).toBe('codellama');
    // A known family is not a guess - no fallback warning.
    expect(fallbacks).toEqual([]);
  });

  it('a preset-declared family is authoritative and never warns', () => {
    const fallbacks: string[] = [];
    const info = buildModelInfo(
      { id: 'zai-org/GLM-5.2', max_model_len: 32768 },
      { id: 'glm', vllmModelId: 'zai-org/GLM-5.2', server: 'srv', family: 'GLM' },
      { maxOutputTokens: 4096 },
      'vllm',
      undefined,
      family => fallbacks.push(family),
    );
    expect(info.family).toBe('GLM');
    expect(fallbacks).toEqual([]);
  });
});


describe('buildModelInfo picker price (detail + tooltip)', () => {
  const model = { id: 'zai-org/GLM-5.3', max_model_len: 262144 };
  const build = (override: Record<string, unknown>) =>
    buildModelInfo(model, override as never, { maxOutputTokens: 32768 }, 'vllm');

  it('omits both fields when no cost is configured', () => {
    const info = build({ id: 'sb', vllmModelId: 'zai-org/GLM-5.3', server: 'srv' });
    expect(info.detail).toBeUndefined();
    expect(info.tooltip).toBeUndefined();
  });

  it('shows a single price line', () => {
    const info = build({ id: 'sb', vllmModelId: 'zai-org/GLM-5.3', server: 'srv', cost: { input: 0.3, output: 1.2 } });
    expect(info.detail).toBe('$0.30 in · $1.20 out');
    expect(info.tooltip).toBe(info.detail);
  });

  it('never prints context — VS Code already shows Max context in the card', () => {
    const info = build({ id: 'sb', vllmModelId: 'zai-org/GLM-5.3', server: 'srv', cost: { input: 0.3, output: 1.2 } });
    expect(info.detail).not.toMatch(/context|\d+K|\d+M/);
  });

  it('never prints the server, backend or wire model id', () => {
    const info = build({ id: 'sb', vllmModelId: 'zai-org/GLM-5.3', server: 'srv', cost: { input: 0.3, output: 1.2 } });
    expect(info.detail).not.toContain('GLM-5.3');
    expect(info.detail).not.toContain('vllm');
  });

  it('uses a single line — VS Code flattens newlines in the tooltip', () => {
    const info = build({ id: 'sb', vllmModelId: 'zai-org/GLM-5.3', server: 'srv', cost: { input: 0.3, output: 1.2, cachedInput: 0.03 } });
    expect(info.tooltip).not.toContain('\n');
  });

  it('includes the cached rate only when configured', () => {
    const withCache = build({ id: 'sb', vllmModelId: 'zai-org/GLM-5.3', server: 'srv', cost: { input: 0.3, output: 1.2, cachedInput: 0.03 } });
    expect(withCache.detail).toBe('$0.30 in · $1.20 out · $0.03 cached');
    const without = build({ id: 'sb', vllmModelId: 'zai-org/GLM-5.3', server: 'srv', cost: { input: 0.3, output: 1.2 } });
    expect(without.detail).not.toContain('cached');
  });

  it('formats rates with the shared money helper', () => {
    const info = build({ id: 'sb', vllmModelId: 'zai-org/GLM-5.3', server: 'srv', cost: { input: 0.5, output: 9.9 } });
    expect(info.detail).toBe('$0.50 in · $9.90 out');
  });

  it('keeps a sub-cent rate readable instead of rounding it away', () => {
    // A $0.004 per-million rate rendered as $0.00 under the 2-decimal money
    // format, which deletes the number rather than approximating it. The money
    // look is kept wherever 2 decimals is lossless, so only the broken values
    // change.
    const info = build({ id: 'sb', vllmModelId: 'zai-org/GLM-5.3', server: 'srv', cost: { input: 0.004, output: 0.02 } });
    expect(info.detail).toBe('$0.004 in · $0.02 out');
  });

  it('matches the dashboard for the same configured rate', () => {
    // One owner for money rendering: the picker and the dashboard must never
    // print a rate two different ways.
    const cost = { input: 1.2, output: 12 };
    const info = build({ id: 'sb', vllmModelId: 'zai-org/GLM-5.3', server: 'srv', cost });
    expect(info.detail).toBe(`${formatCostRate(cost.input)} in · ${formatCostRate(cost.output)} out`);
  });

  it('shows an unrecognised unit verbatim rather than as a wrong $', () => {
    // A settings.json written before the USD-only ruling can still carry a
    // retired unit. It must be shown as-is, never silently rendered as dollars.
    const info = build({ id: 'sb', vllmModelId: 'zai-org/GLM-5.3', server: 'srv', cost: { input: 0.5, output: 1.5, currency: 'AI Credits' } });
    expect(info.detail).toBe('AI Credits 0.50 in · AI Credits 1.50 out');
    expect(info.detail).not.toContain('$');
  });

  it('treats an empty cost block as no price at all', () => {
    const info = build({ id: 'sb', vllmModelId: 'zai-org/GLM-5.3', server: 'srv', cost: {} });
    expect(info.detail).toBeUndefined();
  });
});

// The public catalog boundary must apply the SAME pick normalization the
// request path uses (normalizePickerTokens) — advertising and wire can never
// disagree about what a pick means, and a garbage pick must poison nothing.
describe('describeModel selected-length normalization', () => {
  const vector = { id: 'p', server: 'srv', maxOutputTokens: [4096, 2048, 1024] } as any;
  const describeWith = (selectedLength: number) =>
    describeModel({ wireId: 'm', contextWindow: 32768, serverType: 'vllm', override: vector, selectedLength });

  it('floors a fractional pick so catalog and wire agree', () => {
    const d = describeWith(1024.7);
    expect(d.effectiveOutputTokens).toBe(1024);
    expect(d.maxOutputTokens).toBe(1024);
  });

  it('treats a non-finite pick as no pick, exactly like the request path', () => {
    const d = describeWith(NaN);
    // No pick => the legacy chain advertises the vector head; nothing NaN.
    expect(d.effectiveOutputTokens).toBe(4096);
    expect(d.maxOutputTokens).toBe(4096);
    expect(Number.isFinite(d.maxInputTokens)).toBe(true);
  });
});
