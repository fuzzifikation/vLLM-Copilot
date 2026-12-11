import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as vscode from 'vscode';
import { maybeOfferOutputLengthMigration } from '../src/vscode/migrations/outputLengthMigration.js';
import type { ModelConfig } from '../src/core/config/config.js';
// The HOST validator, not just the core one: it runs the core supplied-data
// checks AND `readCopilotHarnessMapping` per model, which is exactly the pair
// of rules a mapping-carrying migration must not violate.
import { readCopilotHarnessMapping, validateConfig } from '../src/vscode/state/config.js';
import type { ModelPreset } from '../src/vscode/commands/presets.js';

/**
 * Tests for the one-time Output length menu migration
 * (outputLengthMigration.ts).
 *
 * Round-10 reroute (P A-1): the planner and its proposal type went
 * module-private because the ONLY production customer is the offer below.
 * Every former planner case now drives maybeOfferOutputLengthMigration -
 * the function activation actually calls - and asserts what reaches the
 * settings writer. That pins strictly more than the old planner calls did:
 * the offer's skip conditions, the apply loop, and the store's `''` CLEAR
 * merge semantics are now covered where the tests previously stopped at the
 * proposal payload. Presets are served through a module seam so the preset
 * arm runs without the extension bundle; `findPresetForModel` stays real.
 */

const presetStub = vi.hoisted(() => ({ list: [] as unknown[] }));

vi.mock('../src/vscode/commands/presets.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/vscode/commands/presets.js')>();
  return { ...real, loadModelPresets: () => Promise.resolve(presetStub.list as never) };
});

function preset(file: string, match: string[], config: Record<string, unknown>): ModelPreset {
  return { sourceFile: file, match, config: config as ModelPreset['config'] };
}

const base = { id: 'm1', server: 'h' };

describe('maybeOfferOutputLengthMigration', () => {
  let context: any;
  let output: { appendLine: ReturnType<typeof vi.fn> };
  let models: ModelConfig[];
  let update: ReturnType<typeof vi.fn>;
  let info: ReturnType<typeof vi.fn>;
  let error: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    presetStub.list = [];
    models = [{
      id: 'synth', server: 'h', maxOutputTokens: 8192,
      modelModes: { A: { max_tokens: 2048 } } as never,
    } as ModelConfig];
    update = vi.fn(async () => {});
    vi.mocked(vscode.workspace).getConfiguration = vi.fn(() => ({
      get: () => models, update, has: () => false, inspect: () => undefined,
    }) as unknown as vscode.WorkspaceConfiguration);
    info = vi.fn(async () => undefined);
    error = vi.fn(async () => undefined);
    vi.mocked(vscode.window).showInformationMessage = info as never;
    vi.mocked(vscode.window).showErrorMessage = error as never;
    context = {
      extensionUri: vscode.Uri.file('/ext'),
      globalState: { _v: undefined as string | undefined, get(k: string) { return k === 'vllmCopilot.outputLengthMigration.v1' ? this._v : undefined; }, async update(_k: string, v: string) { this._v = v; } },
    };
    output = { appendLine: vi.fn() };
  });

  /** Press a named button on every modal the flow raises. */
  const press = (title: string) =>
    info.mockImplementation(async (_m: string, ...items: any[]) =>
      items.find((i: any) => i.title === title));
  const pressUpdate = () => press('Update output length menus');
  /** Review first, then confirm the preview modal. */
  const pressReviewThenConfirm = () => {
    const openDoc = vi.fn(async (_options: unknown) => ({}));
    vi.mocked(vscode.workspace).openTextDocument = openDoc as never;
    info
      .mockImplementationOnce(async (_m: string, ...items: any[]) => items.find((i: any) => i.title === 'Review first'))
      .mockImplementationOnce(async (_m: string, ...items: any[]) => items.find((i: any) => i.title === 'Update output length menus'));
    return openDoc;
  };
  async function run() {
    await maybeOfferOutputLengthMigration(context, output as never);
  }
  /** The single model written to settings by the apply loop. */
  function written(): ModelConfig & { copilotHarnessMapping?: unknown } {
    expect(update).toHaveBeenCalledTimes(1);
    const [key, value] = update.mock.calls[0];
    expect(key).toBe('models');
    return (value as ModelConfig[])[0] as ModelConfig & { copilotHarnessMapping?: unknown };
  }
  const expectSilent = () => {
    expect(info).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(context.globalState._v).toBeUndefined(); // no flag — future models still get an offer
  };

  // --- the offer flow itself ---

  it('does nothing once the user decided (done or declined)', async () => {
    context.globalState._v = 'done';
    await run();
    expect(info).not.toHaveBeenCalled();
    context.globalState._v = 'declined';
    await run();
    expect(info).not.toHaveBeenCalled();
  });

  it('stays silent when no model can get an honest menu', async () => {
    models = [{ id: 'x', server: 'h', maxOutputTokens: 100 } as ModelConfig];
    await run();
    expectSilent();
  });

  it('applies the proposals on Update, sets done, confirms with a toast', async () => {
    pressUpdate();
    await run();
    expect(written().maxOutputTokens).toEqual([8192, 2048]);
    expect(context.globalState._v).toBe('done');
    const toasts = info.mock.calls.map(c => String(c[0]));
    expect(toasts.some(t => t.includes('added an Output Length menu'))).toBe(true);
  });

  it('records declined without writing', async () => {
    press('Not now');
    await run();
    expect(context.globalState._v).toBe('declined');
    expect(update).not.toHaveBeenCalled();
  });

  it('dismissal (undefined) leaves no flag and no write — asks again next activation', async () => {
    await run(); // default mock → undefined
    expect(context.globalState._v).toBeUndefined();
    expect(update).not.toHaveBeenCalled();
  });

  it('review path previews the document and only applies after confirm', async () => {
    const openDoc = pressReviewThenConfirm();
    await run();
    expect(openDoc).toHaveBeenCalledTimes(1);
    const preview = (openDoc.mock.calls[0][0] as { content: string }).content;
    expect(preview).toContain('synth');
    expect(preview).toContain('[8192,2048]');
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('review + cancel applies nothing and sets no flag', async () => {
    info.mockImplementationOnce(async (_m: string, ...items: any[]) => items.find((i: any) => i.title === 'Review first'));
    vi.mocked(vscode.workspace).openTextDocument = vi.fn(async () => ({})) as never;
    await run();
    expect(update).not.toHaveBeenCalled();
    expect(context.globalState._v).toBeUndefined();
  });

  it('a blocked settings write surfaces an error and keeps the offer for later', async () => {
    update.mockRejectedValue(new Error('Unable to write into user settings'));
    pressUpdate();
    await run();
    expect(error).toHaveBeenCalled();
    expect(context.globalState._v).toBeUndefined(); // NOT done — offer returns once settings.json is valid
  });

  it('builds the offer from settings and presets alone, with no fetch installed', async () => {
    // Models come from the settings mock, presets from the local module seam;
    // no fetch is installed at all and the offer still appears.
    press('Not now');
    await run();
    expect(info).toHaveBeenCalled();
  });

  // --- proposal rules, rerouted through the offer (Round 10 P A-1) ---

  it('adopts a preset-declared vector verbatim: declared order kept, preset wins over a higher scalar', async () => {
    models = [{ ...base, vllmModelId: 'deepseek/deepseek-v4-pro-0813', maxOutputTokens: 81920 } as ModelConfig];
    presetStub.list = [preset('DeepSeek-V4-Pro.json', ['DeepSeek-V4-Pro'], { maxOutputTokens: [65536, 32768, 16384] })];
    const openDoc = pressReviewThenConfirm();
    await run();
    const preview = (openDoc.mock.calls[0][0] as { content: string }).content;
    expect(preview).toContain('preset DeepSeek-V4-Pro.json');
    expect(preview).toContain('81920'); // the before-value the user reviews is pinned too
    expect(written().maxOutputTokens).toEqual([65536, 32768, 16384]); // declared order, NOT re-sorted
  });

  it('skips models that already carry a vector menu', async () => {
    models = [{ ...base, maxOutputTokens: [1024, 512] } as unknown as ModelConfig];
    await run();
    expectSilent();
  });

  it("synthesizes a descending menu from the user's own ladder and strips the dead layers", async () => {
    models = [{
      ...base,
      maxOutputTokens: 32768,
      defaultParams: { max_tokens: 4096, temperature: 0.5 },
      modelModes: {
        A: { max_tokens: 8192, temperature: 1 } as never,
        B: { max_tokens: 2048 } as never, // stripped to empty → dropped entirely
        C: { temperature: 0.2 } as never, // untouched
      },
    } as ModelConfig];
    pressUpdate();
    await run();
    expect(written().maxOutputTokens).toEqual([32768, 8192, 4096, 2048]); // descending, deduped
    expect(written().modelModes).toEqual({ A: { temperature: 1 }, C: { temperature: 0.2 } });
    expect(written().defaultParams).toEqual({ temperature: 0.5 });
  });

  it('needs at least two distinct values to propose anything: lone scalar stays alone', async () => {
    models = [{ ...base, maxOutputTokens: 32768 } as ModelConfig];
    await run();
    expectSilent();
  });

  it('untouched default model (no maxOutputTokens, no ladder) is skipped', async () => {
    models = [{ ...base } as ModelConfig];
    await run();
    expectSilent();
  });

  it('clears modelModes via the store (CLEAR signal) when every mode held only max_tokens', async () => {
    // stripModeMaxTokens went file-private in the U8 absorb wave; its
    // user-visible contract is what reaches settings: the `''` patch payload
    // must land as an ABSENT modelModes (normalizeModelEntry CLEARABLE_ON_EMPTY),
    // never as the empty string the schema forbids.
    models = [{ ...base, maxOutputTokens: 8192, modelModes: { A: { max_tokens: 2048 } } } as ModelConfig];
    pressUpdate();
    await run();
    expect(written().modelModes).toBeUndefined();
    expect(written().maxOutputTokens).toEqual([8192, 2048]);
  });

  it('leaves modelModes untouched when nothing had max_tokens, and clears only the dead defaultParams', async () => {
    models = [{
      ...base,
      maxOutputTokens: 8192,
      defaultParams: { max_tokens: 2048 },
      modelModes: { A: { temperature: 1 } },
    } as ModelConfig];
    pressUpdate();
    await run();
    expect(written().modelModes).toEqual({ A: { temperature: 1 } });
    expect(written().defaultParams).toBeUndefined(); // '' cleared max_tokens-only defaultParams
  });

  it('skips malformed entries without id or server', async () => {
    // First has no id (resolveConfigId falls back to vllmModelId but no
    // server), second has no server ref → both refused by the store, so
    // never proposed.
    models = [
      { vllmModelId: 'x', maxOutputTokens: 100 } as unknown as ModelConfig,
      { id: 'nosrv', maxOutputTokens: 100 } as ModelConfig,
    ];
    await run();
    expectSilent();
  });

  it('preset vector degrades to synthesis when it has fewer than two usable entries', async () => {
    models = [{
      ...base, vllmModelId: 'GLM-9', maxOutputTokens: 8192,
      modelModes: { X: { max_tokens: 1024 } } as never,
    } as ModelConfig];
    presetStub.list = [preset('glm9.json', ['GLM-9'], { maxOutputTokens: [4096] })];
    pressUpdate();
    await run();
    expect(written().maxOutputTokens).toEqual([8192, 1024]);
    expect(written().modelModes).toBeUndefined(); // mode X held only max_tokens → cleared
  });

  // --- dangling references left behind by a strip that drops modes ---

  it('a full modelModes clear also clears the dangling defaultMode — validateConfig stays silent', async () => {
    // Clearing every mode while leaving defaultMode behind is exactly the
    // CR-62 dead-config shape validateConfig warns about ("defaultMode is set
    // but modelModes is absent"). The migration must not create it.
    models = [{
      ...base, maxOutputTokens: 8192, defaultMode: 'A',
      modelModes: { A: { max_tokens: 2048 } } as never,
    } as ModelConfig];
    const openDoc = pressReviewThenConfirm();
    await run();
    expect(written().modelModes).toBeUndefined();
    expect(written().defaultMode).toBeUndefined(); // '' patch → normalizeModelEntry CLEAR
    // The preview must say honestly that things are REMOVED, not just "layers removed".
    const preview = (openDoc.mock.calls[0][0] as { content: string }).content;
    expect(preview).toContain('modelModes removed entirely');
    expect(preview).toContain('defaultMode removed');
    expect(validateConfig({
      models: [written()], servers: [{ id: 'h', serverUrl: 'http://localhost:8000' }],
    })).toEqual([]);
  });

  it('a partial strip that removes the default mode clears defaultMode', async () => {
    models = [{
      ...base, maxOutputTokens: 8192, defaultMode: 'B',
      modelModes: { A: { temperature: 1 }, B: { max_tokens: 2048 } } as never,
    } as ModelConfig];
    pressUpdate();
    await run();
    expect(written().modelModes).toEqual({ A: { temperature: 1 } }); // B held only max_tokens → dropped
    expect(written().defaultMode).toBeUndefined(); // 'B' no longer survives → '' clear
  });

  it('keeps a defaultMode whose mode survived the strip', async () => {
    models = [{
      ...base, maxOutputTokens: 8192, defaultMode: 'A',
      modelModes: { A: { max_tokens: 4096, temperature: 1 }, B: { max_tokens: 2048 } } as never,
    } as ModelConfig];
    pressUpdate();
    await run();
    expect(written().modelModes).toEqual({ A: { temperature: 1 } });
    expect(written().defaultMode).toBe('A'); // untouched — no defaultMode key in the patch
  });

  it('prunes copilotHarnessMapping aliases that pointed at a dropped mode', async () => {
    models = [{
      ...base, maxOutputTokens: 8192,
      modelModes: { A: { temperature: 1 }, B: { max_tokens: 2048 } } as never,
      copilotHarnessMapping: { high: 'A', medium: 'B' },
    } as ModelConfig];
    pressUpdate();
    await run();
    expect(written().copilotHarnessMapping).toEqual({ high: 'A' }); // 'medium'→B was pruned
  });

  it('clears copilotHarnessMapping when every alias pointed at a dropped mode', async () => {
    // One dangling alias invalidates the WHOLE mapping (readCopilotHarnessMapping),
    // so leftovers would silently disable the picker too — the patch must clear.
    models = [{
      ...base, maxOutputTokens: 8192, defaultMode: 'A',
      modelModes: { A: { max_tokens: 2048 } } as never,
      copilotHarnessMapping: { high: 'A' },
    } as ModelConfig];
    const openDoc = pressReviewThenConfirm();
    await run();
    expect(written().defaultMode).toBeUndefined();
    expect(written().copilotHarnessMapping).toBeUndefined(); // '' → normalizeModelEntry CLEAR
    const preview = (openDoc.mock.calls[0][0] as { content: string }).content;
    expect(preview).toContain('copilotHarnessMapping removed');
  });

  it('reported repro: a strip that deletes the default mode clears the mapping instead of writing an invalid partial', async () => {
    // The exact reported config. `Deep` is the default AND the alias target of
    // `high`, and it held only max_tokens, so the strip deletes it. Pruning
    // alone would write `{ minimal: 'Sharp' }` — but the effective default is
    // now `Fast`, a mode no alias names, and readCopilotHarnessMapping rejects
    // the WHOLE mapping over that (`must include the default mode "Fast"`), so
    // even Sharp's alias would stop working. Honest outcome: no mapping.
    models = [{
      ...base, maxOutputTokens: 32768, defaultMode: 'Deep',
      modelModes: {
        Fast: { max_tokens: 1024, temperature: 0.2 },
        Deep: { max_tokens: 16384 },
        Sharp: { max_tokens: 8192, top_p: 0.9 },
      } as never,
      copilotHarnessMapping: { high: 'Deep', minimal: 'Sharp' },
    } as ModelConfig];
    const openDoc = pressReviewThenConfirm();
    await run();
    expect(written().maxOutputTokens).toEqual([32768, 16384, 8192, 1024]);
    expect(written().modelModes).toEqual({ Fast: { temperature: 0.2 }, Sharp: { top_p: 0.9 } });
    expect(written().defaultMode).toBeUndefined(); // 'Deep' vanished → '' CLEAR
    expect(written().copilotHarnessMapping).toBeUndefined(); // NOT the invalid { minimal: 'Sharp' }
    // The written entry validates clean under BOTH readers activation runs.
    expect(readCopilotHarnessMapping(written()).warning).toBeUndefined();
    expect(validateConfig({
      models: [written()], servers: [{ id: 'h', serverUrl: 'http://localhost:8000' }],
    })).toEqual([]);
    // And the preview says WHY, instead of claiming a prune that never happened.
    const preview = (openDoc.mock.calls[0][0] as { content: string }).content;
    expect(preview).toContain('copilotHarnessMapping removed - surviving modes no longer support a valid mapping');
  });

  it('clears a mapping that was valid only while the deleted default could publish itself', async () => {
    // No alias target is dropped here (`high` still names the surviving `Deep`):
    // the default was the effort token `none`, which publishes itself, and the
    // strip deletes it because it held only max_tokens. The effective default
    // shifts to the first surviving mode, `Fast` — unaliased, so the mapping
    // would become invalid exactly when the migration writes it.
    models = [{
      ...base, maxOutputTokens: 32768, defaultMode: 'none',
      modelModes: {
        none: { max_tokens: 2048 }, // the default — deleted by the strip
        Fast: { temperature: 0.2 }, // untouched, inherits the default
        Deep: { max_tokens: 16384, temperature: 0.5 },
      } as never,
      copilotHarnessMapping: { high: 'Deep' },
    } as ModelConfig];
    expect(readCopilotHarnessMapping(models[0]).warning).toBeUndefined(); // valid BEFORE
    pressUpdate();
    await run();
    expect(written().modelModes).toEqual({ Fast: { temperature: 0.2 }, Deep: { temperature: 0.5 } });
    expect(written().defaultMode).toBeUndefined();
    expect(written().copilotHarnessMapping).toBeUndefined();
    expect(readCopilotHarnessMapping(written()).warning).toBeUndefined();
  });

  it('keeps the mapping when the mode that inherits the default is still harness-reachable', async () => {
    // The invariant must not over-clear: `Deep` survives, becomes the effective
    // default, and `high` already names it — so the mapping stays verbatim and
    // the patch never mentions it.
    models = [{
      ...base, maxOutputTokens: 32768, defaultMode: 'none',
      modelModes: {
        none: { max_tokens: 2048 },
        Deep: { max_tokens: 16384, temperature: 0.5 },
      } as never,
      copilotHarnessMapping: { high: 'Deep' },
    } as ModelConfig];
    pressUpdate();
    await run();
    expect(written().modelModes).toEqual({ Deep: { temperature: 0.5 } });
    expect(written().defaultMode).toBeUndefined();
    expect(written().copilotHarnessMapping).toEqual({ high: 'Deep' });
    expect(readCopilotHarnessMapping(written()).warning).toBeUndefined();
  });

  it('preset branch also clears the dangling defaultMode and mapping', async () => {
    models = [{
      ...base, vllmModelId: 'deepseek/deepseek-v4-pro-0813', maxOutputTokens: 81920, defaultMode: 'A',
      modelModes: { A: { max_tokens: 2048 } } as never,
      copilotHarnessMapping: { high: 'A' },
    } as ModelConfig];
    presetStub.list = [preset('DeepSeek-V4-Pro.json', ['DeepSeek-V4-Pro'], { maxOutputTokens: [65536, 32768, 16384] })];
    pressUpdate();
    await run();
    expect(written().maxOutputTokens).toEqual([65536, 32768, 16384]);
    expect(written().modelModes).toBeUndefined();
    expect(written().defaultMode).toBeUndefined();
    expect(written().copilotHarnessMapping).toBeUndefined();
  });
});
