import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as vscode from 'vscode';
import { setHasGatewayContextKey } from '../src/vscode/ui/hasGatewayContext.js';
import { resetSessionGatewayTypes } from '../src/core/backends/gatewayDetect.js';

/**
 * The context key that gates the Manage Gateway Server palette entry. The
 * user-visible promise pinned here: a registry without a umixer entry never
 * sees the command (key false), one with a gateway does (key true). A flipped
 * default would hide the command from every gateway user — the exact bug the
 * first draft shipped with (`"when": "false"` in commandPalette).
 *
 * The last two cases pin the rollout-switch scaffolding (docs/umixer-
 * rollout-switch.md): an entry WITHOUT a stored serverType is vLLM unless the
 * server itself answers `GET /version` with `{ name: "umixer" }`. An explicit
 * type is law and never probed.
 */
describe('hasUmixerGateway context key', () => {
  const workspace = vscode.workspace as unknown as { _mockConfig: unknown };
  const stubServers = (entries: unknown[]) => {
    workspace._mockConfig = { get: (key: string) => (key === 'servers' ? entries : undefined), update: () => Promise.resolve() };
  };

  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    resetSessionGatewayTypes();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** Respond to the effective-type probe; anything else fails the probe. */
  function answerVersion(body: unknown) {
    fetchMock.mockImplementation(async (url: string) =>
      String(url).endsWith('/version')
        ? { ok: true, status: 200, json: async () => body }
        : { ok: false, status: 404, json: async () => ({}) },
    );
  }

  it('is true only while a umixer entry exists', async () => {
    const ctx = vi.spyOn(vscode.commands, 'executeCommand').mockResolvedValue(undefined);
    try {
      // Explicit types: no probing happens at all, so no fetch stub is needed.
      stubServers([
        { id: 'plain', serverUrl: 'http://a:8000', serverType: 'vllm' },
        { id: 'or', serverUrl: 'https://openrouter.ai/api', serverType: 'openrouter' },
      ]);
      await setHasGatewayContextKey();
      expect(ctx).toHaveBeenCalledWith('setContext', 'vllm-copilot.hasUmixerGateway', false);
      expect(fetchMock).not.toHaveBeenCalled();

      stubServers([{ id: 'gw', serverUrl: 'http://gw:8181', serverType: 'umixer' }]);
      ctx.mockClear();
      await setHasGatewayContextKey();
      expect(ctx).toHaveBeenCalledWith('setContext', 'vllm-copilot.hasUmixerGateway', true);
      expect(fetchMock).not.toHaveBeenCalled();

      // An omitted serverType stays vLLM when the server does not describe
      // itself as a gateway.
      answerVersion({ version: '0.11.0' });
      stubServers([{ id: 'bare', serverUrl: 'http://b:8000' }]);
      ctx.mockClear();
      await setHasGatewayContextKey();
      expect(ctx).toHaveBeenCalledWith('setContext', 'vllm-copilot.hasUmixerGateway', false);

      // …and flips to true when it DOES self-describe as umixer (the hidden
      // team test: same URL, gateway behind it, settings untouched).
      resetSessionGatewayTypes();
      answerVersion({ name: 'umixer', version: '1.2.3' });
      ctx.mockClear();
      await setHasGatewayContextKey();
      expect(ctx).toHaveBeenCalledWith('setContext', 'vllm-copilot.hasUmixerGateway', true);
    } finally {
      ctx.mockRestore();
      workspace._mockConfig = undefined;
    }
  });
});
