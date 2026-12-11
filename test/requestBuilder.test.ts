import { describe, it, expect, vi } from 'vitest';
import * as vscode from 'vscode';
import { buildRequest } from '../src/vscode/copilot/requestBuilder.js';

/**
 * Direct tests for the extracted request builder (`requestBuilder.ts`).
 * The auto-continue tests run this through the real provider path; these pin
 * the request-assembly contract itself (message conversion, param layering,
 * tools, identity/server resolution).
 */

const output = { appendLine: vi.fn() } as any;
const model = { id: 'm', maxOutputTokens: 100, maxInputTokens: 200 } as any;
const opts = (partial: any = {}) => ({ modelOptions: {}, tools: [], ...partial } as any);

describe('buildRequest', () => {
  it('converts VS Code messages to OpenAI format and resolves defaults', () => {
    const result = buildRequest(
      model,
      [
        { role: vscode.LanguageModelChatMessageRole.System, content: [new vscode.LanguageModelTextPart('sys')] },
        { role: vscode.LanguageModelChatMessageRole.User, content: [new vscode.LanguageModelTextPart('hi')] },
      ] as any,
      opts(),
      {
        models: [{ id: 'm', server: 'srv' }],
        servers: [{ id: 'srv', serverUrl: 'http://localhost:8000/' }],
      },
      output,
    );

    expect(result.openaiMessages).toEqual([
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'hi' },
    ]);
    // Bare override (no vllmModelId): wire id falls back to model id. The
    // registry URL is normalized (trailing slash stripped) at resolution time;
    // a BLANK url is no longer resolvable at all (isUsableServerUrl refuses the
    // localhost sentinel — headers must never misroute to a squatter port).
    expect(result.vllmModelId).toBe('m');
    expect(result.serverConfig.serverUrl).toBe('http://localhost:8000');
    // Output budget re-asserted from the model's context-window-derived max.
    expect(result.mergedOptions.max_tokens).toBe(100);
    // Transport defaults apply when the override does not set them.
    expect(result.serverConfig.initialResponseTimeoutMs).toBe(600000);
  });

  it('resolves vllmModelId, serverConfig and transport from the override', () => {
    const result = buildRequest(
      model,
      [] as any,
      opts(),
      {
        models: [{
          id: 'm', vllmModelId: 'wire-model', server: 'srv',
          maxOutputTokens: 50, streamInactivityTimeout: 99, initialResponseTimeoutMs: 42,
        }],
        servers: [{ id: 'srv', serverUrl: 'http://host:8000' }],
      },
      output,
    );

    expect(result.vllmModelId).toBe('wire-model');
    expect(result.serverConfig.serverUrl).toBe('http://host:8000');
    expect(result.serverConfig.streamInactivityTimeout).toBe(99);
    expect(result.serverConfig.initialResponseTimeoutMs).toBe(42);
    // max_tokens always wins over a stray value in the override.
    expect(result.mergedOptions.max_tokens).toBe(100);
  });

  it('keeps the output budget authoritative over a Copilot max_tokens modelOption', () => {
    // Copilot's chat UI may send max_tokens in modelOptions; the output budget
    // is owned by maxOutputTokens and re-asserted after layering, so the UI
    // value never reaches the wire. Other modelOptions still flow through.
    const result = buildRequest(
      model,
      [] as any,
      opts({ modelOptions: { max_tokens: 999, temperature: 0.5 } }),
      {
        models: [{ id: 'm', server: 'srv' }],
        servers: [{ id: 'srv', serverUrl: 'http://host:8000' }],
      },
      output,
    );
    expect(result.mergedOptions.max_tokens).toBe(100);
    expect(result.mergedOptions.temperature).toBe(0.5);
  });

  it('falls back to the model default mode when the selection names none', () => {
    // A preset release renames or deletes a mode while the user still has the
    // old one selected. Applying nothing used to strip the request of every mode
    // parameter, so a thinking model quietly stopped sending its thinking flags.
    const out = { appendLine: vi.fn() } as any;
    const result = buildRequest(
      { id: 'm', maxOutputTokens: 4096, maxInputTokens: 200 } as any, [] as any,
      opts({ modelConfiguration: { reasoningEffort: 'Think-Someday' } }),
      {
        models: [{
          id: 'm', server: 'srv', defaultMode: 'deep',
          modelModes: { deep: { max_tokens: 2048, chat_template_kwargs: { thinking_mode: 'adaptive' } } },
        }],
        servers: [{ id: 'srv', serverUrl: 'http://host:8000' }],
      },
      out,
    );
    expect((result.mergedOptions as any).chat_template_kwargs).toEqual({ thinking_mode: 'adaptive' });
    expect(result.mergedOptions.max_tokens).toBe(2048);
    expect(out.appendLine.mock.calls.map((c: any[]) => String(c[0])).join('\n'))
      .toMatch(/Selected mode "Think-Someday".*default mode "deep"/);
  });

  it('honors the selected mode max_tokens within the advertised budget', () => {
    // Coherent state: metadata re-registered to the mode's budget (advertised 250).
    const advModel = (mo: number, mi: number) => ({ id: 'm', maxOutputTokens: mo, maxInputTokens: mi }) as any;
    const result = buildRequest(
      advModel(250, 200), [] as any,
      opts({ modelConfiguration: { reasoningEffort: 'deep' } }),
      {
        models: [{
          id: 'm', server: 'srv',
          modelModes: { deep: { max_tokens: 250, temperature: 0.1 } },
        }],
        servers: [{ id: 'srv', serverUrl: 'http://host:8000' }],
      },
      output,
    );
    expect(result.mergedOptions.max_tokens).toBe(250);
    expect(result.mergedOptions.temperature).toBe(0.1);
  });

  it('clamps a mode max_tokens to the advertised budget (ceiling-safe, Option A)', () => {
    // Mode wants 99999 but Copilot was told 250 (re-registration not yet landed,
    // or a server ceiling). The wire must never exceed what was advertised.
    const advModel = (mo: number, mi: number) => ({ id: 'm', maxOutputTokens: mo, maxInputTokens: mi }) as any;
    const result = buildRequest(
      advModel(250, 200), [] as any,
      opts({ modelConfiguration: { reasoningEffort: 'deep' } }),
      {
        models: [{
          id: 'm', server: 'srv',
          modelModes: { deep: { max_tokens: 99999 } },
        }],
        servers: [{ id: 'srv', serverUrl: 'http://host:8000' }],
      },
      output,
    );
    expect(result.mergedOptions.max_tokens).toBe(250);
  });

  it('honors a smaller configured max_tokens immediately (down-switch instant)', () => {
    // Down-switch: configured 200 < advertised 250 → honored right away, no lag.
    const advModel = (mo: number, mi: number) => ({ id: 'm', maxOutputTokens: mo, maxInputTokens: mi }) as any;
    const result = buildRequest(
      advModel(250, 200), [] as any,
      opts({ modelConfiguration: { reasoningEffort: 'deep' } }),
      {
        models: [{
          id: 'm', server: 'srv',
          modelModes: { deep: { max_tokens: 200 } },
        }],
        servers: [{ id: 'srv', serverUrl: 'http://host:8000' }],
      },
      output,
    );
    expect(result.mergedOptions.max_tokens).toBe(200);
  });

  // Output-length PICKER (maxOutputTokens vector → 'tokens'-group dropdown):
  // the pick must outrank every max_tokens layer, normalize defensively, and
  // still respect the advertised≡wire invariant (up-picks wait for metadata
  // re-registration — the ONE-request lag; down-picks are instant).
  describe('output-length picker (modelConfiguration.maxOutputTokens)', () => {
    const advModel = (mo: number, mi: number) => ({ id: 'm', maxOutputTokens: mo, maxInputTokens: mi }) as any;
    const vectorOverride = {
      models: [{
        id: 'm', server: 'srv',
        maxOutputTokens: [4096, 2048],
        defaultParams: { max_tokens: 1000 },
        modelModes: { deep: { max_tokens: 3000 } },
      }],
      servers: [{ id: 'srv', serverUrl: 'http://host:8000' }],
    } as any;

    it('the pick outranks mode AND defaultParams max_tokens', () => {
      const result = buildRequest(
        advModel(4096, 4096), [] as any,
        opts({ modelConfiguration: { reasoningEffort: 'deep', maxOutputTokens: 2048 } }),
        vectorOverride, output,
      );
      expect(result.mergedOptions.max_tokens).toBe(2048); // > defaultParams 1000, < mode 3000 — pick wins outright
    });

    it('a shorter pick applies instantly (pick below the advertised budget)', () => {
      const result = buildRequest(
        advModel(4096, 4096), [] as any,
        opts({ modelConfiguration: { maxOutputTokens: 2048 } }),
        vectorOverride, output,
      );
      expect(result.mergedOptions.max_tokens).toBe(2048);
    });

    it('an up-pick clamps to the still-advertised budget (ONE-request lag, specified behavior)', () => {
      // P2 scenario, pinned as SPEC: user picks 4096 while Copilot still holds
      // 2048 metadata (re-registration fires on THIS request). The wire must
      // not exceed what Copilot was told — Copilot sized the prompt against
      // 2048, and providers may reject over-budget max_tokens outright.
      const result = buildRequest(
        advModel(2048, 6144), [] as any,
        opts({ modelConfiguration: { maxOutputTokens: 4096 } }),
        vectorOverride, output,
      );
      expect(result.mergedOptions.max_tokens).toBe(2048);
    });

    it('normalizes the pick: fractional floors down, non-positive floors to 1', () => {
      const fractional = buildRequest(
        advModel(4096, 4096), [] as any,
        opts({ modelConfiguration: { maxOutputTokens: 1024.7 } }),
        vectorOverride, output,
      );
      expect(fractional.mergedOptions.max_tokens).toBe(1024);
      const zero = buildRequest(
        advModel(4096, 4096), [] as any,
        opts({ modelConfiguration: { maxOutputTokens: 0 } }),
        vectorOverride, output,
      );
      expect(zero.mergedOptions.max_tokens).toBe(1);
    });

    it('non-numeric or non-finite picks fall back to the legacy chain', () => {
      // Stale/garbage modelConfiguration (string, NaN) must never reach the
      // wire as a budget — legacy precedence (mode > defaultParams) applies.
      for (const junk of ['2048', NaN]) {
        const result = buildRequest(
          advModel(4096, 4096), [] as any,
          opts({ modelConfiguration: { reasoningEffort: 'deep', maxOutputTokens: junk } }),
          vectorOverride, output,
        );
        expect(result.mergedOptions.max_tokens).toBe(3000); // the mode's value, clamped to advertised 4096
      }
    });

    it('no picker value at all keeps the legacy chain untouched', () => {
      const result = buildRequest(
        advModel(4096, 4096), [] as any,
        opts(),
        vectorOverride, output,
      );
      expect(result.mergedOptions.max_tokens).toBe(1000); // defaultParams — no mode selected, advertised chain value
    });
  });

  it('ignores Copilot modelOptions.max_tokens even when a mode is selected', () => {
    const result = buildRequest(
      model,
      [] as any,
      opts({ modelConfiguration: { reasoningEffort: 'deep' }, modelOptions: { max_tokens: 999 } }),
      {
        models: [{
          id: 'm', server: 'srv',
          modelModes: { deep: { temperature: 0.1 } },
        }],
        servers: [{ id: 'srv', serverUrl: 'http://host:8000' }],
      },
      output,
    );
    // Mode has no max_tokens → model ceiling (100) wins, not Copilot's 999.
    expect(result.mergedOptions.max_tokens).toBe(100);
    expect(result.mergedOptions.temperature).toBe(0.1);
  });

  it('layers defaultParams then the selected model mode (highest wins)', () => {
    const result = buildRequest(
      model,
      [] as any,
      opts({ modelConfiguration: { reasoningEffort: 'deep' } }),
      {
        models: [{
          id: 'm', server: 'srv',
          defaultParams: { temperature: 0.5, top_p: 0.9 },
          modelModes: { deep: { temperature: 0.1 } },
        }],
        servers: [{ id: 'srv', serverUrl: 'http://host:8000' }],
      },
      output,
    );

    expect(result.mergedOptions.temperature).toBe(0.1); // mode wins over defaultParams
    expect(result.mergedOptions.top_p).toBe(0.9);       // defaultParams fills the rest
    expect(result.mergedOptions.max_tokens).toBe(100);
  });

  it('builds tools and enforces tool_choice required when Copilot requires a tool', () => {
    const result = buildRequest(
      model,
      [] as any,
      opts({
        tools: [{ name: 'f', description: 'does f', inputSchema: { type: 'object' } }],
        toolMode: vscode.LanguageModelChatToolMode.Required,
      }),
      {
        models: [{ id: 'm', server: 'srv' }],
        servers: [{ id: 'srv', serverUrl: 'http://host:8000' }],
      },
      output,
    );

    expect(result.mergedOptions.tools).toEqual([{
      type: 'function',
      function: { name: 'f', description: 'does f', parameters: { type: 'object' } },
    }]);
    expect(result.mergedOptions.tool_choice).toBe('required');
  });

  it('omits tools and tool_choice when none are provided', () => {
    const result = buildRequest(model, [] as any, opts(), {
      models: [{ id: 'm', server: 'srv' }],
      servers: [{ id: 'srv', serverUrl: 'http://host:8000' }],
    }, output);
    expect(result.mergedOptions.tools).toBeUndefined();
    expect(result.mergedOptions.tool_choice).toBeUndefined();
  });

  // ── fixEmptyToolParameters: inject empty schema when Copilot omits `parameters` ──
  // VS Code Copilot's LanguageModelChatTool.inputSchema is optional and omitted
  // for zero-argument tools. Some upstream providers (Stealth on OpenRouter)
  // 502 on the bare form. Default-on injects { type:'object', properties:{} }.

  it('injects an empty parameters schema when inputSchema is absent and the flag is on (default)', () => {
    // Default mock: getConfiguration().get(key, default) returns the default,
    // so fixEmptyToolParameters resolves to `true` without any _mockConfig setup.
    const result = buildRequest(
      model,
      [] as any,
      opts({ tools: [{ name: 'noargs', description: 'takes nothing' }] }),
      {
        models: [{ id: 'm', server: 'srv' }],
        servers: [{ id: 'srv', serverUrl: 'http://host:8000' }],
      },
      output,
    );
    expect(result.mergedOptions.tools).toEqual([{
      type: 'function',
      function: { name: 'noargs', description: 'takes nothing', parameters: { type: 'object', properties: {} } },
    }]);
  });

  it('omits parameters entirely when inputSchema is absent and the flag is off', () => {
    // Provider requires the field ABSENT (rare). Toggle the setting off via the
    // workspace mock's _mockConfig; restore the default afterwards so later
    // tests see the default-on behavior.
    const previous = (vscode.workspace as any)._mockConfig;
    (vscode.workspace as any)._mockConfig = {
      get: (key: string) => (key === 'fixEmptyToolParameters' ? false : undefined),
      has: () => false,
      update: () => Promise.resolve(),
      inspect: () => undefined,
    };
    try {
      const result = buildRequest(
        model,
        [] as any,
        opts({ tools: [{ name: 'noargs', description: 'takes nothing' }] }),
        {
          models: [{ id: 'm', server: 'srv' }],
          servers: [{ id: 'srv', serverUrl: 'http://host:8000' }],
        },
        output,
      );
      expect(result.mergedOptions.tools).toEqual([{
        type: 'function',
        function: { name: 'noargs', description: 'takes nothing' },
      }]);
    } finally {
      (vscode.workspace as any)._mockConfig = previous;
    }
  });

  it('injects provider.only with the exact tag for an OpenRouter model with a pinned provider', () => {
    const result = buildRequest(
      model,
      [] as any,
      opts(),
      {
        models: [{
          id: 'm', vllmModelId: 'wire-model', server: 'or', provider: 'gmicloud/fp8',
        }],
        servers: [{ id: 'or', serverUrl: 'https://openrouter.ai/api', serverType: 'openrouter' }],
      },
      output,
    );

    // The tag is used VERBATIM — no derivation, no suffix appended to the id.
    expect(result.mergedOptions.provider).toEqual({ only: ['gmicloud/fp8'] });
    expect(result.vllmModelId).toBe('wire-model'); // wire id stays canonical
  });

  it('does not inject provider for an OpenRouter model without a pinned provider (Auto)', () => {
    const result = buildRequest(
      model,
      [] as any,
      opts(),
      {
        models: [{ id: 'm', server: 'or' }],
        servers: [{ id: 'or', serverUrl: 'https://openrouter.ai/api', serverType: 'openrouter' }],
      },
      output,
    );
    expect(result.mergedOptions.provider).toBeUndefined();
  });

  it('does not inject provider for non-OpenRouter backends even if provider is set', () => {
    // provider is an OpenRouter-only field — it must never leak into a vLLM body.
    const result = buildRequest(
      model,
      [] as any,
      opts(),
      {
        models: [{ id: 'm', server: 'srv', provider: 'together' }],
        servers: [{ id: 'srv', serverUrl: 'http://host:8000' }],
      },
      output,
    );
    expect(result.mergedOptions.provider).toBeUndefined();
  });

  it('maps Copilot conversation identity to OpenRouter session_id', () => {
    const result = buildRequest(
      model,
      [] as any,
      opts({ modelOptions: { _conversationId: 'chat-session-123', temperature: 0.5 } }),
      {
        models: [{ id: 'm', server: 'or' }],
        servers: [{ id: 'or', serverUrl: 'https://openrouter.ai/api', serverType: 'openrouter' }],
      },
      output,
    );
    expect(result.mergedOptions.session_id).toBe('chat-session-123');
    expect(result.mergedOptions._conversationId).toBeUndefined();
    expect(result.mergedOptions.temperature).toBe(0.5);
  });

  it('does not send Copilot conversation identity to non-OpenRouter backends', () => {
    const result = buildRequest(
      model,
      [] as any,
      opts({ modelOptions: { _conversationId: 'chat-session-123' } }),
      {
        models: [{ id: 'm', server: 'srv' }],
        servers: [{ id: 'srv', serverUrl: 'http://host:8000' }],
      },
      output,
    );
    expect(result.mergedOptions.session_id).toBeUndefined();
    expect(result.mergedOptions._conversationId).toBeUndefined();
  });

  it('sends the ephemeral cache directive for anthropic models on OpenRouter (default on)', () => {
    const result = buildRequest(
      model,
      [] as any,
      opts(),
      {
        models: [{ id: 'm', server: 'or', vllmModelId: 'anthropic/claude-sonnet-4.6' }],
        servers: [{ id: 'or', serverUrl: 'https://openrouter.ai/api', serverType: 'openrouter' }],
      },
      output,
    );
    expect(result.mergedOptions.cache_control).toEqual({ type: 'ephemeral' });
  });

  it('maps promptCache to the ttl variant, the default, or omission', () => {
    const cacheFor = (promptCache?: 'on' | '1h' | 'off') => buildRequest(
      model,
      [] as any,
      opts(),
      {
        models: [{ id: 'm', server: 'or', vllmModelId: 'anthropic/claude-sonnet-4.6', promptCache }],
        servers: [{ id: 'or', serverUrl: 'https://openrouter.ai/api', serverType: 'openrouter' }],
      },
      output,
    ).mergedOptions.cache_control;
    expect(cacheFor('1h')).toEqual({ type: 'ephemeral', ttl: '1h' });
    expect(cacheFor('on')).toEqual({ type: 'ephemeral' });
    expect(cacheFor(undefined)).toEqual({ type: 'ephemeral' });
    expect(cacheFor('off')).toBeUndefined();
  });

  it('promptCache off strips a cache_control inherited from defaultParams', () => {
    const result = buildRequest(
      model,
      [] as any,
      opts(),
      {
        models: [{
          id: 'm', server: 'or', vllmModelId: 'anthropic/claude-sonnet-4.6', promptCache: 'off',
          defaultParams: { cache_control: { type: 'ephemeral' } },
        }],
        servers: [{ id: 'or', serverUrl: 'https://openrouter.ai/api', serverType: 'openrouter' }],
      },
      output,
    );
    expect(result.mergedOptions.cache_control).toBeUndefined();
  });

  it('promptCache is fully inert outside the anthropic family (off does not strip raw params)', () => {
    // Round-7 review: docs/UI promise non-Anthropic policies are inert in
    // BOTH directions - a hand-written cache_control on another family is
    // raw-parameter territory and must survive promptCache: 'off'.
    const result = buildRequest(
      model,
      [] as any,
      opts(),
      {
        models: [{
          id: 'm', server: 'or', vllmModelId: 'deepseek/deepseek-chat', promptCache: 'off',
          defaultParams: { cache_control: { type: 'ephemeral' } },
        }],
        servers: [{ id: 'or', serverUrl: 'https://openrouter.ai/api', serverType: 'openrouter' }],
      },
      output,
    );
    expect(result.mergedOptions.cache_control).toEqual({ type: 'ephemeral' });
  });

  it('never sends the cache directive to other families or other backends', () => {
    const otherFamily = buildRequest(
      model,
      [] as any,
      opts(),
      {
        models: [{ id: 'm', server: 'or', vllmModelId: 'deepseek/deepseek-chat' }],
        servers: [{ id: 'or', serverUrl: 'https://openrouter.ai/api', serverType: 'openrouter' }],
      },
      output,
    );
    expect(otherFamily.mergedOptions.cache_control).toBeUndefined();
    const vllmAnthropic = buildRequest(
      model,
      [] as any,
      opts(),
      {
        models: [{ id: 'm', server: 'srv', vllmModelId: 'anthropic/claude-sonnet-4.6' }],
        servers: [{ id: 'srv', serverUrl: 'http://host:8000' }],
      },
      output,
    );
    expect(vllmAnthropic.mergedOptions.cache_control).toBeUndefined();
  });

  it('appends the routing-mode suffix to the wire id for OpenRouter Auto routing (nitro/exacto)', () => {
    // Routing mode is a per-model OpenRouter setting that sorts providers when
    // routing is Auto. The suffix goes on the WIRE id only — the base id stays
    // canonical for metadata resolution.
    const result = buildRequest(
      model,
      [] as any,
      opts(),
      {
        models: [{ id: 'm', vllmModelId: 'deepseek/deepseek-v4-pro-0813', server: 'or', routingMode: 'nitro' }],
        servers: [{ id: 'or', serverUrl: 'https://openrouter.ai/api', serverType: 'openrouter' }],
      },
      output,
    );
    expect(result.vllmModelId).toBe('deepseek/deepseek-v4-pro-0813:nitro');
    // The tracking/canonical id stays BASE — usage/cost must not fragment on the suffix.
    expect(result.wireModelId).toBe('deepseek/deepseek-v4-pro-0813');
    expect(result.mergedOptions.provider).toBeUndefined(); // Auto routing, no pin
  });

  it('does not append a routing suffix when a provider is pinned (sorting one provider is meaningless)', () => {
    const result = buildRequest(
      model,
      [] as any,
      opts(),
      {
        models: [{
          id: 'm', vllmModelId: 'deepseek/deepseek-v4-pro-0813', server: 'or', provider: 'deepseek', routingMode: 'exacto',
        }],
        servers: [{ id: 'or', serverUrl: 'https://openrouter.ai/api', serverType: 'openrouter' }],
      },
      output,
    );
    // Pinned provider → provider.only is set, no routing suffix on the id.
    expect(result.mergedOptions.provider).toEqual({ only: ['deepseek'] });
    expect(result.vllmModelId).toBe('deepseek/deepseek-v4-pro-0813');
    expect(result.wireModelId).toBe('deepseek/deepseek-v4-pro-0813');
  });

  it('does not append a routing suffix for standard mode or non-OpenRouter backends', () => {
    // Standard (default) → no suffix.
    const standard = buildRequest(
      model,
      [] as any,
      opts(),
      {
        models: [{ id: 'm', vllmModelId: 'deepseek/deepseek-v4-pro-0813', server: 'or', routingMode: 'standard' }],
        servers: [{ id: 'or', serverUrl: 'https://openrouter.ai/api', serverType: 'openrouter' }],
      },
      output,
    );
    expect(standard.vllmModelId).toBe('deepseek/deepseek-v4-pro-0813');
    expect(standard.wireModelId).toBe('deepseek/deepseek-v4-pro-0813');

    // Non-OpenRouter → routingMode must never leak into the wire id.
    const vllm = buildRequest(
      model,
      [] as any,
      opts(),
      {
        models: [{ id: 'm', vllmModelId: 'deepseek/deepseek-v4-pro-0813', server: 'srv', routingMode: 'nitro' }],
        servers: [{ id: 'srv', serverUrl: 'http://host:8000' }],
      },
      output,
    );
    expect(vllm.vllmModelId).toBe('deepseek/deepseek-v4-pro-0813');
    expect(vllm.wireModelId).toBe('deepseek/deepseek-v4-pro-0813');
  });

  it('names the invalid serverUrl rather than an unknown server when the entry exists', () => {
    // resolveServer refuses a host-less URL (it would normalize to the
    // localhost:8000 sentinel), so the entry IS registered — the URL is broken.
    let message = '';
    try {
      buildRequest(
        model,
        [] as any,
        opts(),
        {
          models: [{ id: 'm', server: 'srv' }],
          servers: [{ id: 'srv', serverUrl: 'http://' }],
        },
        output,
      );
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/server "srv" whose "serverUrl" is invalid or missing/);
    expect(message).not.toMatch(/unknown server/);
  });
});
