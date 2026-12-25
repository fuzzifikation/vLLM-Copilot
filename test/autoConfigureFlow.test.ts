import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as vscode from 'vscode';
import {
  registerAutoConfigureModelCommand,
} from '../src/vscode/commands/autoConfigureFlow.js';
import * as configStore from '../src/vscode/state/configStore.js';
import * as hfDiscovery from '../src/vscode/commands/hfDiscovery.js';

/**
 * Direct tests for the auto-configure flow module: the re-configure command
 * (arg-based existing-model and unconfigured-new-model paths). Discovery +
 * persistence are stubbed so the flow's own logic is measured: entry-id
 * anchoring, infra-field preservation, and the replace-based save.
 * (The applyAutoConfigUpdate helper's dialog-ceremony tests died with the
 * U8 absorb wave — the confirm/save path is now covered command-side.)
 */
describe('registerAutoConfigureModelCommand', () => {
  const provider = { clearCache: vi.fn() } as any;
  const output = {
    appendLine: vi.fn(),
    dispose: vi.fn(),
    show: vi.fn(),
    hide: vi.fn(),
  } as any;
  let infoSpy: ReturnType<typeof vi.spyOn>;
  let replaceSpy: ReturnType<typeof vi.spyOn>;
  let resolveSpy: ReturnType<typeof vi.spyOn>;
  let chatUpdate: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    (vscode as any).commands._registrations = [];
    infoSpy = vi.spyOn(vscode.window, 'showInformationMessage').mockResolvedValue(undefined);
    vi.spyOn(vscode.window, 'showQuickPick').mockResolvedValue(undefined);
    chatUpdate = vi.fn().mockResolvedValue(undefined);
    replaceSpy = vi
      .spyOn(configStore, 'replaceModelConfig')
      .mockResolvedValue({ model: { id: 'x' } as any, created: false });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vscode.workspace._mockConfig = {};
  });

  it('re-configures an existing model by arg, preserving infrastructure/personal fields', async () => {
    const existing = [
      {
        id: 'existing-id',
        vllmModelId: 'wire',
        server: 'host-8000',
        autoContinueRetries: 3,
        streamInactivityTimeout: 60000,
        systemMessageReplacementsFile: '.vllm/spartan.json',
        maxInputTokens: 32768,
        estimateCharsPerToken: 4,
      },
    ];
    // Server facts (URL, auth, type) live on the registry entry the model refs.
    const servers = [
      { id: 'host-8000', serverUrl: 'http://host:8000' },
    ];
    const headers = { 'host-8000': { 'X-Auth': 'keep' } };
    vscode.workspace._mockConfig = {
      get: (key: string) => (key === 'models' ? existing : key === 'servers' ? servers : key === 'serverHeaders' ? headers : undefined),
      update: chatUpdate,
      inspect: (key: string) => (key === 'serverHeaders' ? { globalValue: headers } : { defaultValue: 'none' }),
    };
    resolveSpy = vi.spyOn(hfDiscovery, 'resolveModelConfigForAddSafely').mockResolvedValue({
      modelConfig: { id: 'existing-id', vllmModelId: 'wire', server: 'host-8000', capabilities: { toolCalling: true, imageInput: false } },
      summary: ['discovered'],
    });
    infoSpy.mockResolvedValue('Save' as any);

    registerAutoConfigureModelCommand({} as any, provider, output);
    await (vscode as any).commands._run('vllm-copilot.autoConfigureModel', {
      server: 'host-8000',
      id: 'existing-id',
    });

    expect(resolveSpy).toHaveBeenCalledWith(
      expect.anything(), // output channel
      expect.anything(), // extension context
      'wire', 'http://host:8000', { 'X-Auth': 'keep' }, undefined, existing[0],
      'vllm', // entry backend type (unset on the entry → defaults to vllm)
    );
    // Infra/personal fields survive the discovery-result base merge.
    expect(replaceSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'existing-id',
        vllmModelId: 'wire',
        server: 'host-8000',
        autoContinueRetries: 3,
        streamInactivityTimeout: 60000,
        systemMessageReplacementsFile: '.vllm/spartan.json',
        maxInputTokens: 32768,
        estimateCharsPerToken: 4,
        capabilities: { toolCalling: true, imageInput: false },
      }),
    );
    expect(provider.clearCache).toHaveBeenCalled();
    expect(infoSpy).toHaveBeenCalledWith(expect.any(String)); // toast fired; wording is chrome (CR-109)
  });

  it('saves a preset-backed re-configure directly — no second save confirmation', async () => {
    const existing = [{ id: 'existing-id', vllmModelId: 'wire', server: 'host-8000' }];
    const servers = [{ id: 'host-8000', serverUrl: 'http://host:8000' }];
    vscode.workspace._mockConfig = {
      get: (key: string) => (key === 'models' ? existing : key === 'servers' ? servers : undefined),
      update: chatUpdate,
      inspect: () => ({ defaultValue: 'none' }),
    };
    // The preset dialog ("Using it saves the model to Settings right away") was
    // the consent — discovery just returns the merged config with `presetFile`.
    resolveSpy = vi.spyOn(hfDiscovery, 'resolveModelConfigForAddSafely').mockResolvedValue({
      modelConfig: { id: 'existing-id', vllmModelId: 'wire', server: 'host-8000', capabilities: { toolCalling: true, imageInput: false } },
      summary: ['Using preset glm-5.2-config.json.'],
      presetFile: 'glm-5.2-config.json',
    });
    // infoSpy default resolves undefined: any confirm modal here would abort the
    // save, so the write below proves no rubber stamp was asked for.

    registerAutoConfigureModelCommand({} as any, provider, output);
    await (vscode as any).commands._run('vllm-copilot.autoConfigureModel', {
      server: 'host-8000',
      id: 'existing-id',
    });

    expect(replaceSpy).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'existing-id', vllmModelId: 'wire', server: 'host-8000' }),
    );
    expect(infoSpy).not.toHaveBeenCalledWith(expect.any(String), { modal: true }, 'Save', 'Copy JSON');
    expect(provider.clearCache).toHaveBeenCalled();
  });

  it('auto-configures an unconfigured server-reported model, borrowing sibling auth', async () => {
    const sibling = { id: 'sibling', vllmModelId: 'sib', server: 'host-8000' };
    const servers = [
      { id: 'host-8000', serverUrl: 'http://host:8000' },
    ];
    const headers = { 'host-8000': { 'X-Borrow': 'yes' } };
    vscode.workspace._mockConfig = {
      get: (key: string) => (key === 'models' ? [sibling] : key === 'servers' ? servers : key === 'serverHeaders' ? headers : undefined),
      update: chatUpdate,
      inspect: (key: string) => (key === 'serverHeaders' ? { globalValue: headers } : { defaultValue: 'none' }),
    };
    resolveSpy = vi.spyOn(hfDiscovery, 'resolveModelConfigForAddSafely').mockResolvedValue({
      modelConfig: { id: 'new-model', vllmModelId: 'new-model', server: 'host-8000', capabilities: { toolCalling: true, imageInput: false } },
      summary: ['discovered'],
    });
    // confirmAndSaveAddedModel dialog → Save to Settings (BYOK path).
    infoSpy.mockResolvedValue('Save to Settings' as any);

    registerAutoConfigureModelCommand({} as any, provider, output);
    await (vscode as any).commands._run('vllm-copilot.autoConfigureModel', {
      server: 'host-8000',
      id: 'new-model',
    });

    // New entry: composite config key + the shared server ref (the sibling's
    // entry matched by connection, so no duplicate entry was written).
    expect(replaceSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'new-model on host-8000',
        vllmModelId: 'new-model',
        server: 'host-8000',
      }),
    );
    expect(chatUpdate).toHaveBeenCalledWith(
      'byokUtilityModelDefault',
      'mainAgent',
      vscode.ConfigurationTarget.Global,
    );
    expect(provider.clearCache).toHaveBeenCalled();
  });

  it('auto-configures a server-reported model on a servers-only config (zero configured models)', async () => {
    // Servers-only setup: a registry entry exists, nothing is configured yet.
    // Model Settings posts {server, id} for an unconfigured server-reported
    // model; the command must run discovery and offer the save, NOT bail with
    // "no models configured" — that gate killed the exact scenario the
    // new-model branch exists for.
    const servers = [
      { id: 'host-8000', serverUrl: 'http://host:8000' },
    ];
    const headers = { 'host-8000': { 'X-Key': 'solo' } };
    vscode.workspace._mockConfig = {
      get: (key: string) => (key === 'models' ? [] : key === 'servers' ? servers : key === 'serverHeaders' ? headers : undefined),
      update: chatUpdate,
      inspect: (key: string) => (key === 'serverHeaders' ? { globalValue: headers } : { defaultValue: 'none' }),
    };
    resolveSpy = vi.spyOn(hfDiscovery, 'resolveModelConfigForAddSafely').mockResolvedValue({
      modelConfig: { id: 'fresh-model', vllmModelId: 'fresh-model', server: 'host-8000' },
      summary: ['discovered'],
    });
    infoSpy.mockResolvedValue('Save to Settings' as any);

    registerAutoConfigureModelCommand({} as any, provider, output);
    await (vscode as any).commands._run('vllm-copilot.autoConfigureModel', {
      server: 'host-8000',
      id: 'fresh-model',
    });

    // Discovery ran against the entry's own URL and credentials.
    expect(resolveSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'fresh-model',
      'http://host:8000',
      { 'X-Key': 'solo' },
      undefined,
      undefined,
      'vllm',
    );
    // The confirm/save tail ran and wrote the new entry.
    expect(replaceSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'fresh-model on host-8000',
        vllmModelId: 'fresh-model',
        server: 'host-8000',
      }),
    );
  });

  it('targets the selected entry\'s credentials when one URL has multiple identities', async () => {
    const siblings = [
      { id: 'identity-a', vllmModelId: 'model-a', server: 'srv-a' },
      { id: 'identity-b', vllmModelId: 'model-b', server: 'srv-b' },
    ];
    const servers = [
      { id: 'srv-a', serverUrl: 'http://host:8000' },
      { id: 'srv-b', serverUrl: 'http://host:8000' },
    ];
    const headers = { 'srv-a': { Authorization: 'Bearer a' }, 'srv-b': { Authorization: 'Bearer b' } };
    vscode.workspace._mockConfig = {
      get: (key: string) => (key === 'models' ? siblings : key === 'servers' ? servers : key === 'serverHeaders' ? headers : undefined),
      update: chatUpdate,
      inspect: (key: string) => (key === 'serverHeaders' ? { globalValue: headers } : { defaultValue: 'none' }),
    };
    resolveSpy = vi.spyOn(hfDiscovery, 'resolveModelConfigForAddSafely').mockResolvedValue({
      modelConfig: { id: 'new-model', vllmModelId: 'new-model', server: 'srv-b' },
      summary: ['discovered'],
    });
    infoSpy.mockResolvedValue('Save to Settings' as any);

    registerAutoConfigureModelCommand({} as any, provider, output);
    await (vscode as any).commands._run('vllm-copilot.autoConfigureModel', {
      server: 'srv-b',
      id: 'new-model',
    });

    expect(resolveSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'new-model',
      'http://host:8000',
      { Authorization: 'Bearer b' },
      undefined,
      undefined,
      'vllm',
    );
    // The model refs identity-b's registry entry — that IS the auth borrow.
    expect(replaceSpy).toHaveBeenCalledWith(expect.objectContaining({ server: 'srv-b' }));
  });
});
