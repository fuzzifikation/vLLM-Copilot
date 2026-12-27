import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ModelConfig } from '../src/core/config/config.js';
import type { ServerEntry } from '../src/core/config/serverRegistry.js';
import type { ModelPreset } from '../src/vscode/commands/presets.js';
import { parsePresetFile } from '../src/vscode/commands/presets.js';
import type { CopilotHarnessMapping } from '../src/vscode/state/config.js';
import { COPILOT_HARNESS_EFFORTS } from '../src/vscode/state/config.js';
import { maybeRunModelModeMigration } from '../src/vscode/migrations/modelModeMigration.js';

const bundled = { presets: [] as ModelPreset[] };

describe('existing model mode migration', () => {
  let models: Array<ModelConfig & { copilotHarnessMapping?: CopilotHarnessMapping }>;
  let servers: ServerEntry[];
  let marker: unknown;
  let workspaceMarker: unknown;
  let writeTarget: vscode.ConfigurationTarget;
  let globalFlags: Map<string, unknown>;
  let workspaceFlags: Map<string, unknown>;
  let context: Pick<vscode.ExtensionContext, 'extensionUri' | 'globalState' | 'workspaceState'>;
  let output: vscode.OutputChannel;
  let update: ReturnType<typeof vi.fn>;
  let info: ReturnType<typeof vi.spyOn>;
  let log: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    const general = { chat_template_kwargs: { enable_thinking: true }, temperature: 1 };
    const coding = { chat_template_kwargs: { enable_thinking: true }, temperature: 0.6 };
    const off = { chat_template_kwargs: { enable_thinking: false }, temperature: 0.7 };
    bundled.presets = [{
      sourceFile: 'Qwen.json',
      match: ['Qwen3.6-27B'],
      config: {
        modelModes: { 'Think-General': general, 'Think-Coding': coding, none: off },
        defaultMode: 'Think-General',
        copilotHarnessMapping: { high: 'Think-General' },
      },
    }];
    models = [{
      id: 'my-model', vllmModelId: 'Qwen/Qwen3.6-27B', server: 'srv',
      modelModes: structuredClone({ 'Think (General)': general, 'Think (Coding)': coding, 'No Think': off }),
      defaultMode: 'Think (General)', maxOutputTokens: [8192, 4096],
      maxInputTokens: 32768, personality: 'Spartan', autoContinueRetries: 2,
    }];
    servers = [{ id: 'srv', serverUrl: 'http://localhost:8000' }];
    marker = undefined;
    workspaceMarker = undefined;
    writeTarget = vscode.ConfigurationTarget.Global;
    globalFlags = new Map();
    workspaceFlags = new Map();
    update = vi.fn(async (key: string, value: unknown) => {
      if (key === 'models') models = value as typeof models;
    });
    vi.spyOn(vscode.workspace, 'getConfiguration').mockReturnValue({
      get<T>(key: string): T | undefined {
        return (key === 'models' ? models : key === 'servers' ? servers : undefined) as T | undefined;
      },
      update, has: () => false,
      inspect: () => writeTarget === vscode.ConfigurationTarget.WorkspaceFolder
        ? { workspaceFolderValue: [], workspaceValue: [] }
        : writeTarget === vscode.ConfigurationTarget.Workspace ? { workspaceValue: [] } : undefined,
    } as vscode.WorkspaceConfiguration);
    context = {
      extensionUri: vscode.Uri.file('extension'),
      globalState: {
        get<T>(key: string): T | undefined { return globalFlags.get(key) as T | undefined; },
        async update(key: string, value: unknown) { globalFlags.set(key, value); marker = value; },
      },
      workspaceState: {
        get<T>(key: string): T | undefined { return workspaceFlags.get(key) as T | undefined; },
        async update(key: string, value: unknown) { workspaceFlags.set(key, value); workspaceMarker = value; },
      },
    };
    vi.spyOn(vscode.workspace.fs, 'readDirectory').mockImplementation(async () =>
      bundled.presets.map(preset => [preset.sourceFile, vscode.FileType.File]));
    vi.spyOn(vscode.workspace.fs, 'readFile').mockImplementation(async uri => {
      const preset = bundled.presets.find(item => String(uri).endsWith(item.sourceFile));
      if (!preset) throw new Error('Unexpected preset file');
      return new TextEncoder().encode(JSON.stringify({
        presetVersion: 1, match: preset.match, config: preset.config, meta: preset.meta,
      }));
    });
    output = vscode.window.createOutputChannel('mode migration');
    log = vi.spyOn(output, 'appendLine');
    info = vi.spyOn(vscode.window, 'showInformationMessage').mockResolvedValue(undefined);
    vi.spyOn(vscode.window, 'showWarningMessage').mockResolvedValue(undefined);
    vi.spyOn(vscode.window, 'showErrorMessage').mockResolvedValue(undefined);
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Migration must stay offline'); }));
  });

  afterEach(() => {
    output.dispose();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const run = () => maybeRunModelModeMigration(context as vscode.ExtensionContext, output);

  /** Simulate an extension update: the version-valued marker forces a re-run. */
  const withVersion = (version: string) => {
    const host = context as unknown as { extension?: { packageJSON: { version: string } } };
    if (host.extension) host.extension.packageJSON.version = version;
    else host.extension = { packageJSON: { version } };
  };

  it('migrates the legacy names and missing mappings for every bundled preset', async () => {
    const directory = join(import.meta.dirname, '..', 'model-configs');
    for (const file of readdirSync(directory).filter(name => name.endsWith('.json') && name !== 'index.json')) {
      const preset = parsePresetFile(readFileSync(join(directory, file), 'utf8'), file)!;
      bundled.presets = [preset];
      marker = undefined;
      globalFlags.clear();
      const legacyName = (name: string) => name === 'none' ? 'No Think'
        : COPILOT_HARNESS_EFFORTS.includes(name as typeof COPILOT_HARNESS_EFFORTS[number])
          ? `Think (${name[0].toUpperCase()}${name.slice(1)})` : name;
      models = [{
        id: file, server: 'srv', vllmModelId: preset.match[0],
        // The Add flow saves the preset's config whole, so a real user entry
        // carries the shared baseline too. Omitting it here would fake a user
        // whose thinking controls vanished and make the migration's honest
        // "custom reasoning controls" refusal look like a bug.
        ...(preset.config.defaultParams ? { defaultParams: structuredClone(preset.config.defaultParams) } : {}),
        modelModes: Object.fromEntries(Object.entries(preset.config.modelModes!).map(([name, params]) =>
          [legacyName(name), structuredClone(params)])),
        ...(preset.config.defaultMode ? { defaultMode: legacyName(preset.config.defaultMode) } : {}),
      }];
      await run();
      expect(models[0].modelModes, file).toEqual(preset.config.modelModes);
      expect(models[0].copilotHarnessMapping, file).toEqual(preset.config.copilotHarnessMapping);
    }
  });

  it('keeps a mode name that would lie about the effort it sends', async () => {
    // The case is user state, not a shipped preset: before 2026-12-27 the
    // DeepSeek-V4.1-Flash preset itself asked for "xhigh" (DeepSeek's 75 tier on
    // the dated checkpoints), so installs migrated from it carry a "Think (High)"
    // mode whose parameters still send "xhigh". The generic rename would publish
    // "high" for a request that still thinks at xhigh, so the name has to stay.
    const file = 'DeepSeek-V4.1-Flash.json';
    const preset = parsePresetFile(readFileSync(join(import.meta.dirname, '..', 'model-configs', file), 'utf8'), file)!;
    const legacyXhigh = { reasoning_effort: 'xhigh' };
    bundled.presets = [preset];
    models = [{
      id: file, server: 'srv', vllmModelId: preset.match[0],
      modelModes: structuredClone({
        'Think (Max)': preset.config.modelModes!.max,
        'Think (High)': legacyXhigh,
        'No Think': preset.config.modelModes!.none,
      }),
      defaultMode: 'Think (High)',
    }];
    await run();
    expect(models[0].modelModes).toEqual({
      max: preset.config.modelModes!.max,
      'Think (High)': legacyXhigh,
      none: preset.config.modelModes!.none,
    });
    expect(models[0].defaultMode).toBe('Think (High)');
    expect(log).toHaveBeenCalledWith(expect.stringContaining('it sends reasoning_effort "xhigh"'));
    // The rename cannot touch the lying name, but the mode's OWN parameters
    // state the rung, so the harness alias still lands: xhigh reaches the
    // mode that actually sends xhigh, and the Copilot picker offers it.
    expect(models[0].copilotHarnessMapping).toEqual({ xhigh: 'Think (High)' });
  });

  it('renames known modes, preserves customization and identity, and informs the user', async () => {
    writeTarget = vscode.ConfigurationTarget.Workspace;
    models[0].modelModes!['Think (General)'].temperature = 0.42;
    models[0].modelModes!['My Custom Mode'] = { temperature: 0.1 };
    const before = structuredClone(models[0]);
    await run();
    expect(models[0]).toEqual({
      ...before,
      modelModes: {
        'Think-General': before.modelModes!['Think (General)'],
        'Think-Coding': before.modelModes!['Think (Coding)'],
        none: before.modelModes!['No Think'],
        'My Custom Mode': before.modelModes!['My Custom Mode'],
      },
      defaultMode: 'Think-General',
      copilotHarnessMapping: { high: 'Think-General' },
    });
    expect(update).toHaveBeenCalledWith('models', models, vscode.ConfigurationTarget.Workspace);
    expect(workspaceMarker).toBe('done');
    expect(marker).toBeUndefined();
    expect(info).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith(expect.stringContaining('Your parameters were kept'));
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rewrites an existing user mapping instead of replacing its chosen aliases', async () => {
    models[0].copilotHarnessMapping = { max: 'Think (General)', none: 'No Think' };
    await run();
    // "No Think" becomes the effort token itself, so its alias is dead config
    // and goes away; the alias the user actually chose for "max" is kept.
    expect(models[0].copilotHarnessMapping).toEqual({ max: 'Think-General' });
  });

  it('derives harness aliases from the reasoning_effort each mode sends', async () => {
    // The Think-Deep trap the rename table deliberately abandoned: the name
    // promises nothing, but the mode's OWN parameters promise xhigh. Writing
    // {xhigh: Think-Deep} transcribes what the wire already sends, so the
    // Copilot harness offers the default again instead of silently dropping
    // every un-nameable rung and defaulting thinking to none.
    const deep = { reasoning_effort: 'xhigh', chat_template_kwargs: { enable_thinking: true }, temperature: 1 };
    const balanced = { reasoning_effort: 'medium', chat_template_kwargs: { enable_thinking: true }, temperature: 1 };
    const off = { chat_template_kwargs: { enable_thinking: false }, temperature: 0.7 };
    models = [{
      id: 'hand-tuned', vllmModelId: 'Custom/Model-9B', server: 'srv',
      modelModes: { 'Think-Deep': deep, 'Think-Balanced': balanced, none: off },
      defaultMode: 'Think-Deep', maxOutputTokens: 8192,
    }];
    await run();
    expect(models[0].copilotHarnessMapping).toEqual({ xhigh: 'Think-Deep', medium: 'Think-Balanced' });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('added harness aliases from the reasoning_effort'));
    expect(info).toHaveBeenCalledTimes(1);
  });

  it('names the none rung from enable_thinking:false when no reasoning_effort is sent', async () => {
    models = [{
      id: 'flag-only', vllmModelId: 'Custom/Model-9B', server: 'srv',
      modelModes: {
        'Deep-Thinks': { reasoning_effort: 'xhigh' },
        'Silent-Answers': { chat_template_kwargs: { enable_thinking: false } },
      },
      defaultMode: 'Deep-Thinks', maxOutputTokens: 8192,
    }];
    await run();
    expect(models[0].copilotHarnessMapping).toEqual({ xhigh: 'Deep-Thinks', none: 'Silent-Answers' });
  });

  it('sends an un-derivable default mode to review instead of guessing an alias', async () => {
    // A pure-sampling default declares no rung, and no parameter proves
    // which rung its author meant — guessing would put the model in a tier
    // its request does not send. The entry stays byte-identical; the finding
    // gets a warning and a review item naming the missing mapping.
    const coding = { temperature: 0.6 };
    const off = { chat_template_kwargs: { enable_thinking: false }, temperature: 0.7 };
    models = [{
      id: 'behavior-modes', vllmModelId: 'Custom/Model-9B', server: 'srv',
      modelModes: { 'Think-Coding': coding, none: off },
      defaultMode: 'Think-Coding', maxOutputTokens: 8192,
    }];
    await run();
    expect(models[0].copilotHarnessMapping).toBeUndefined();
    expect(update).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('Author a copilotHarnessMapping'));
    expect(vi.mocked(vscode.window.showWarningMessage)).toHaveBeenCalledTimes(1);
  });

  it('leaves a rung two modes both claim unaliased', async () => {
    // Two xhigh-shape modes with different sampling: the picker could not
    // say which one Extra High picks, so the rung stays unclaimed. The
    // none alias alone would orphan the still-unnameable default, which the
    // mapping validator rejects — the whole model stays unchanged for review.
    models = [{
      id: 'twice-xhigh', vllmModelId: 'Custom/Model-9B', server: 'srv',
      modelModes: {
        Hot: { reasoning_effort: 'xhigh', temperature: 1 },
        Cold: { reasoning_effort: 'xhigh', temperature: 0.2 },
        Off: { chat_template_kwargs: { enable_thinking: false } },
      },
      defaultMode: 'Hot', maxOutputTokens: 8192,
    }];
    await run();
    expect(models[0].copilotHarnessMapping).toBeUndefined();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('Author a copilotHarnessMapping'));
  });

  it('re-runs for a release that changed the rename table', async () => {
    // The marker records the version that ran the migration, so a marker an
    // older release filled in cannot silence a later rename wave: the 1.38.2
    // renames (Think-High -> high) would otherwise never reach anyone who ran
    // 1.38.0, leaving them a mode named "high" that sends xhigh.
    (context as unknown as { extension?: unknown }).extension = { packageJSON: { version: '9.9.9' } };
    globalFlags.set('vllmCopilot.modelModeMigration.user', 'done');
    await run();
    expect(models[0].defaultMode).toBe('Think-General');
    expect(marker).toBe('9.9.9');
    expect(info).toHaveBeenCalledWith(expect.stringContaining('vLLM-Copilot 9.9.9 updated mode identifiers'));
  });

  it('does not let a completed global migration suppress a workspace override', async () => {
    const legacy = structuredClone(models);
    await run();
    expect(marker).toBe('done');
    writeTarget = vscode.ConfigurationTarget.Workspace;
    models = legacy;
    await run();
    expect(models[0].defaultMode).toBe('Think-General');
    expect(workspaceMarker).toBe('done');
    expect(update).toHaveBeenCalledTimes(2);
  });

  it('leaves a colliding model unchanged while migrating other models', async () => {
    const collision = structuredClone(models[0]);
    collision.id = 'collision';
    collision.modelModes!['Think-General'] = { temperature: 0.25 };
    models.push(collision);
    await run();
    expect(models[0].defaultMode).toBe('Think-General');
    expect(models[1]).toEqual(collision);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('slug collision'));
    expect(info).toHaveBeenCalledWith(expect.stringContaining('manual review'));
  });

  it('migrates a workspace value exposed after removing an already-migrated folder override', async () => {
    const legacy = structuredClone(models);
    writeTarget = vscode.ConfigurationTarget.WorkspaceFolder;
    await run();
    expect(models[0].defaultMode).toBe('Think-General');
    models = legacy;
    writeTarget = vscode.ConfigurationTarget.Workspace;
    await run();
    expect(models[0].defaultMode).toBe('Think-General');
    expect(update).toHaveBeenCalledTimes(2);
  });

  it.each(['directory', 'file', 'empty', 'invalid'])('retries an incomplete preset catalogue (%s) instead of recording completion', async kind => {
    if (kind === 'directory') {
      vi.mocked(vscode.workspace.fs.readDirectory).mockRejectedValueOnce(new Error('temporary catalogue failure'));
    } else if (kind === 'file') {
      vi.mocked(vscode.workspace.fs.readFile).mockRejectedValueOnce(new Error('temporary preset failure'));
    } else if (kind === 'empty') {
      vi.mocked(vscode.workspace.fs.readDirectory).mockResolvedValueOnce([]);
    } else {
      vi.mocked(vscode.workspace.fs.readFile).mockResolvedValueOnce(new TextEncoder().encode('{}'));
    }
    await run();
    expect(marker).toBeUndefined();
    expect(update).not.toHaveBeenCalled();
    await run();
    expect(models[0].copilotHarnessMapping).toEqual({ high: 'Think-General' });
    expect(marker).toBe('done');
  });

  it('repairs only exact old DeepSeek off-mode definitions, preserving custom variants', async () => {
    bundled.presets = [{
      sourceFile: 'DeepSeek-V4-Pro.json', match: ['DeepSeek-V4-Pro'],
      config: {
        modelModes: {
          none: { reasoning_effort: 'none', chat_template_kwargs: { thinking: false }, temperature: 1, top_p: 1 },
        },
        defaultMode: 'none',
      },
    }];
    models = [
      { id: 'exact', server: 'srv', vllmModelId: 'DeepSeek-V4-Pro', modelModes: { 'No Think': { temperature: 1, top_p: 1 } }, defaultMode: 'No Think' },
      { id: 'custom', server: 'srv', vllmModelId: 'DeepSeek-V4-Pro', modelModes: { 'No Think': { temperature: 0.4, top_p: 1 } }, defaultMode: 'No Think' },
      {
        id: 'custom-defaults', server: 'srv', vllmModelId: 'DeepSeek-V4-Pro',
        modelModes: { 'No Think': { temperature: 1, top_p: 1 } }, defaultMode: 'No Think',
        defaultParams: { chat_template_kwargs: { custom_option: 'keep' } },
      },
    ];
    await run();
    expect(models[0].modelModes!.none).toMatchObject({
      reasoning_effort: 'none', chat_template_kwargs: { thinking: false },
    });
    expect(models[0].copilotHarnessMapping).toBeUndefined();
    expect(models[1].modelModes!.none).toEqual({ temperature: 0.4, top_p: 1 });
    expect(models[1].copilotHarnessMapping).toBeUndefined();
    expect(models[2].modelModes!.none).toEqual({ temperature: 1, top_p: 1 });
    expect(models[2].defaultParams).toEqual({ chat_template_kwargs: { custom_option: 'keep' } });
    expect(models[2].copilotHarnessMapping).toBeUndefined();
    expect(info).toHaveBeenCalledWith(expect.stringContaining('preset-control repairs'));
  });

  it('removes the ignored Agents-A1 flag from exact old modes even when aliases already exist', async () => {
    const file = 'Agents-A1-config.json';
    const preset = parsePresetFile(
      readFileSync(join(import.meta.dirname, '..', 'model-configs', file), 'utf8'), file,
    )!;
    bundled.presets = [preset];
    const modes = structuredClone(preset.config.modelModes!);
    for (const [name, params] of Object.entries(modes)) {
      if (name !== 'none') {
        const kwargs = params.chat_template_kwargs;
        if (!kwargs || typeof kwargs !== 'object') throw new Error('Expected preset template controls');
        params.chat_template_kwargs = { ...kwargs, preserve_thinking: true };
      }
    }
    models = [{ ...preset.config, id: 'agents', server: 'srv', vllmModelId: 'Agents-A1', modelModes: modes }];
    await run();
    expect(models[0].modelModes).toEqual(preset.config.modelModes);
    expect(info).toHaveBeenCalledWith(expect.stringContaining('preset-control repairs'));
  });

  it('does not assign a misleading default harness choice to custom reasoning controls', async () => {
    models[0].modelModes!['Think (General)'].chat_template_kwargs = { enable_thinking: false };
    const params = structuredClone(models[0].modelModes!['Think (General)']);
    await run();
    expect(models[0].modelModes!['Think-General']).toEqual(params);
    expect(models[0].copilotHarnessMapping).toBeUndefined();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('custom reasoning controls'));
  });

  it('does not use bundled HF presets to invent OpenRouter mappings', async () => {
    servers[0].serverType = 'openrouter';
    // Without an effort-token mode of its own, this model has nothing to
    // publish, so the migration reports it instead of inventing aliases.
    delete models[0].modelModes!['No Think'];
    await run();
    expect(models[0].defaultMode).toBe('Think-General');
    expect(models[0].copilotHarnessMapping).toBeUndefined();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('Author a copilotHarnessMapping'));
  });

  it('retries a failed write and does not repeat a successful migration', async () => {
    update.mockRejectedValueOnce(new Error('settings are not writable'));
    await run();
    expect(marker).toBeUndefined();
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining('retry next start'));
    await run();
    expect(marker).toBe('done');
    expect(update).toHaveBeenCalledTimes(2);
    await run();
    expect(update).toHaveBeenCalledTimes(2);
    expect(info).toHaveBeenCalledTimes(1);
  });

  it('does not mark an empty or temporarily unreadable model list as migrated', async () => {
    models = [];
    await run();
    expect(marker).toBeUndefined();
    expect(update).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  it('reports an un-nameable default once and stays quiet on version bumps', async () => {
    // A modes map whose modes and default name no effort the Copilot harness
    // can label used to pass with an INFO line because Local renders any name.
    // That silence is the Think-Deep incident: the Agent Host defaults
    // thinking to a rung it CAN name — none — while the owner believes the
    // model thinks by default. So an un-derivable default is now a genuine
    // review finding; the acknowledged-findings list keeps the promise the
    // old INFO-only ruling made the only way that does not hide the bug:
    // once per new finding, never once per release.
    const modes = { 'My Deep Lane': { temperature: 0.9 }, 'Fast Lane': { temperature: 0.3 } };
    models = [{
      id: 'local-custom', vllmModelId: 'acme/local-only', server: 'srv',
      modelModes: structuredClone(modes), defaultMode: 'My Deep Lane',
    }];
    withVersion('1.0.0');
    await run();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('default mode "My Deep Lane" names no effort'));
    expect(vscode.window.showWarningMessage).toHaveBeenCalledTimes(1);
    expect(info).not.toHaveBeenCalled();
    expect(models[0].modelModes).toEqual(modes);
    expect(models[0].copilotHarnessMapping).toBeUndefined();
    expect(globalFlags.get('vllmCopilot.modelModeMigration.reviewed.user')).toEqual([
      'local-custom|srv|default mode "My Deep Lane" is not selectable in the Copilot harness',
    ]);
    withVersion('2.0.0');
    log.mockClear();
    await run();
    expect(marker).toBe('2.0.0');
    expect(log).toHaveBeenCalledWith(expect.stringContaining('default mode "My Deep Lane"'));
    expect(vscode.window.showWarningMessage).toHaveBeenCalledTimes(1);
    expect(info).not.toHaveBeenCalled();
  });

  it('toasts a genuine review item once per new finding, not on every version bump', async () => {
    const warn = vi.mocked(vscode.window.showWarningMessage);
    const REVIEWED = 'vllmCopilot.modelModeMigration.reviewed.user';
    const collision = 'collider|srv|mode slug collision';
    models = [{
      id: 'collider', vllmModelId: 'acme/collider', server: 'srv',
      modelModes: { 'Think (General)': { temperature: 1 }, 'Think-General': { temperature: 0.5 } },
    }];
    withVersion('1.0.0');
    await run();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('need manual mode migration'));
    expect(globalFlags.get(REVIEWED)).toEqual([collision]);
    expect(models[0].modelModes).toEqual({
      'Think (General)': { temperature: 1 }, 'Think-General': { temperature: 0.5 },
    }); // kept unchanged for manual review

    // Version bump over unchanged settings: re-checked (Output keeps the
    // trace, marker records the release) but the acknowledged finding is silent.
    withVersion('2.0.0');
    log.mockClear();
    await run();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('slug collision'));
    expect(marker).toBe('2.0.0');
    expect(warn).toHaveBeenCalledTimes(1);

    // A NEW genuine finding on another model does toast.
    models.push({
      id: 'badalias', vllmModelId: 'acme/badalias', server: 'srv',
      modelModes: { 'My Lane': { temperature: 1 } },
      copilotHarnessMapping: { high: 'Ghost Mode' },
    });
    withVersion('3.0.0');
    await run();
    expect(warn).toHaveBeenCalledTimes(2);
    expect(globalFlags.get(REVIEWED)).toEqual(
      expect.arrayContaining([collision, 'badalias|srv|copilotHarnessMapping is invalid']),
    );

    // Repairing the second model prunes its stale signature…
    models.pop();
    withVersion('4.0.0');
    await run();
    expect(warn).toHaveBeenCalledTimes(2); // silent: nothing new
    expect(globalFlags.get(REVIEWED)).toEqual([collision]);
  });

  it('counts two distinct models that need review even when their ids contain the signature separator', async () => {
    // Findings persist as `${configId}|${server}|${reason}` and the OLD toast
    // recovered the model by splitting that string on `|`. Ids and server ids
    // are free-form text (nothing in the store forbids `|`), so `"x|y" @ "srv"`
    // and `"x" @ "y|srv"` collapse to the SAME prefix — and the toast told the
    // user about one model when two needed work.
    const collide = (id: string, server: string): ModelConfig => ({
      id, server, vllmModelId: 'acme/collider',
      modelModes: { 'Think (General)': { temperature: 1 }, 'Think-General': { temperature: 0.5 } },
    });
    models = [collide('x|y', 'srv'), collide('x', 'y|srv')];
    withVersion('1.0.0');
    await run();
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining('2 model(s) need manual mode migration'),
    );
    // The persisted signatures ARE identical for these two pathologically named
    // models (a string signature cannot say otherwise) — the COUNT is what the
    // index-carrying entries fix, and it is what the user reads.
    expect(globalFlags.get('vllmCopilot.modelModeMigration.reviewed.user'))
      .toEqual(['x|y|srv|mode slug collision']);
  });

  it('does not re-count an acknowledged finding when an unrelated model migrates', async () => {
    const REVIEWED = 'vllmCopilot.modelModeMigration.reviewed.user';
    const collider = (): ModelConfig => ({
      id: 'collider', vllmModelId: 'acme/collider', server: 'srv',
      modelModes: { 'Think (General)': { temperature: 1 }, 'Think-General': { temperature: 0.5 } },
    });
    const migratable = (): ModelConfig => ({
      id: 'qwen', vllmModelId: 'Qwen/Qwen3.6-27B', server: 'srv',
      modelModes: { 'Think (General)': { chat_template_kwargs: { enable_thinking: true }, temperature: 1 } },
      defaultMode: 'Think (General)',
    });
    models = [collider(), migratable()];
    withVersion('1.0.0');
    await run();
    // First run: the rename lands AND the untouched collider is genuinely new.
    expect(info).toHaveBeenCalledWith(expect.stringContaining('1 model(s) need manual review'));

    // A later release, same collider still unfixed, plus a model to migrate:
    // the user was already told about the collider, so the SUCCESS toast stays
    // about the migration it actually performed.
    models = [collider(), migratable()];
    withVersion('2.0.0');
    info.mockClear();
    await run();
    expect(models[1].defaultMode).toBe('Think-General'); // the migration really ran
    expect(info).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith(expect.stringContaining('updated mode identifiers'));
    expect(info).not.toHaveBeenCalledWith(expect.stringContaining('need manual review'));
    // Still persisted, so a regression after a repair would toast again.
    expect(globalFlags.get(REVIEWED)).toEqual(['collider|srv|mode slug collision']);
  });
});
