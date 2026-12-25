---
name: architecture
description: "What this extension is, the two-interface data flow, the server registry rules, the src layout with its import direction, config ownership, and where tests live. Read before placing code."
applyTo: "src/**,dsh/**,test/**"
---

# Architecture, layout and placement

## What this is

This is a **VS Code Language Model Chat Provider extension** that routes Copilot requests through a local vLLM server, plus an optional DeepSeek Harness that runs the same registry through dsh's own agent loop. Data flow:

```
Copilot → vscode/copilot/provider.ts (VllmChatModelProvider) → vscode/copilot/vllmClient.ts → core execute/transport → vLLM server
dsh → dsh/plugin/adapter.js (LlmAdapter) → staged copy of the same core → the same servers
```

Neither interface imports the other; both read `src/core` and `src/vscode/state`.

## Server Registry, Models Reference It
- **Servers are registry entries.** The top-level `vllm-copilot.servers` setting is an explicit lookup table of server entries (`id`, `serverUrl`, optional `serverType`, `displayName`). Credentials live apart in `vllm-copilot.serverHeaders` (User settings only, keyed by server `id`); `readServers()` and `getConfig()` join them in memory and `writeServers()` splits them off again. Stored credentials belong only to servers the User registry defines, never to an entry a workspace override supplied. Each model entry in `vllm-copilot.models` has a required `id` and `server` (the registry entry's id) - models never carry URLs, auth headers, server types, or server labels. Runtime `ServerEntry.requestHeaders` is the joined, transient view, not a persisted registry field.
- **The global settings are the `servers` registry, `serverHeaders`, plus the standalone toggles/diagnostics keys** (`enableFileLogging`, `logBodyLimit`, `systemMessageCapture`, `fixEmptyToolParameters`, `dashboard.pollIntervalMs`). Everything else lives inside a `servers` entry, its credential map entry, or a `models` entry.
- There is NO global `serverUrl`, `apiKey`, `requestHeaders`, or sampling params. The registry is not "a global server" - it is a table; nothing may resolve a server unless a model references its entry.
- The discovery logic must NOT probe a "global server" - it groups models by their `server` reference (resolved through the registry) and discovers from each server independently.
- There are NO deprecated legacy fields on `VllmConfig` - `serverUrl`, `apiKey`, and `requestHeaders` were removed outright by the registry migration.

## Extension placement invariant
`package.json` keeps `"extensionKind": ["workspace"]`. In a remote window, request code must run on the workspace host beside the remote vLLM or OpenRouter endpoint so addresses such as `localhost:8000` keep their intended meaning. Keep workspace-only placement; UI or mixed placement is not a fallback. Settings remain the only production configuration backend. A dormant local config-file proof was archived on branch `archive/dormant-config-file-bridge-20261220`; it is not part of the active architecture. Revive it only when the owner schedules that feature.

## Core layout:
| Path | Responsibility |
|---|---|
| `src/extension.ts` | Activation, command registration, lifecycle |
| `src/core/` | Host-neutral core - no `vscode` import, no settings reads, no host paths (enforced by `core-no-host` + `core-no-undeclared-deps` in both cruiser configs; public barrel `index.ts` is consumed by the host adapters): `types.ts` (wire-format types & SSE events only), `shared/` (errors, error envelope, token budget, fetch retry, JSONC, `trace.ts` logging hooks), `config/` (`config.ts` pure policy/validation, `serverCore.ts`/`serverRegistry.ts` URL/identity rules), `catalog/` (neutral descriptors, limits), `request/` (`assemble.ts` neutral request assembly, `chatTransport.ts`, `streamReader.ts` + `sseParser.ts` SSE, `execute.ts` retry loop + events), `backends/` (OpenRouter catalog/aliases/endpoints, runtime limits), `personality/` (rules/transform/capture), `usage/` (ledger, record, money) |
| `src/vscode/copilot/` | Copilot request path: `provider.ts` (`LanguageModelChatProvider` impl, streams to Copilot), `vllmClient.ts` (facade, config cache owner, CancellationToken→AbortSignal boundary), `requestBuilder.ts` (`buildRequest` adapter over core `assembleRequest`), `streamOrchestrator.ts`/`consumeStream.ts`, `messageConverter.ts` (VS Code ↔ OpenAI/vLLM formats), `modelInfo.ts` (picker info + family detection), `systemMessagePipeline.ts` (personality/capture), `discovery.ts`, `postStream.ts`, `sessionManager.ts` (Copilot session janitor), `configSchemaTool.ts` (LM tool) |
| `src/vscode/state/` | `config.ts` (the vscode settings reader, composite `validateConfig`, picker selection, path-root adapter), `configStore.ts` (the sole settings.json writer), `usageStore.ts`/`usageReporting.ts` (usage.json persistence + Copilot accounting), `externalUsage.ts` (the harness outbox handoff: file I/O, live-ledger application, reset subscription), `personalityStore.ts` (personality selection over core persona) |
| `src/vscode/commands/` | User-facing commands: add server/model flows, auto-configure + HF discovery, auth rotation, presets (bundled + remote), personalities, Test & Refresh |
| `src/vscode/migrations/` | One-shot config migrations at activation (registry migration, output-length offer) |
| `src/vscode/harness/` | The DeepSeek Harness interface (law: `docs/harness.md`). Editor glue, the eight files importing `vscode`: `harness.ts` (activation, commands, panels, lifecycle), `settings.ts` (harness setting reads), `editor-tools.ts` (MCP tools), the palette or sidebar command modules `promptCommands.ts`, `copilotCommands.ts`, `sessionCommands.ts`, and the focused editor controllers `stale-tabs.ts` and `uninstall.ts`. The remaining modules are Node-only with no `vscode` import or npm package: bridge and supervision, start lock, runtime and preflight, paths and disk, snapshot and ingest, embed proxy and control server, served URLs, shared modules, `dsh-cli.ts`, `sessionStore.ts`, `copilotSetup.ts`, `harnessPersonalities.ts`, `gitignore.ts`, and `install-log.ts` |
| `dsh/` | What composes the dsh runtime, not extension code: `plugin/` (the adapter dsh loads in its own process, plain Node, zero `vscode` imports), `shared/` (`overlay.mjs` overlay composition, `core-staging.mjs` staging math), `dsh.json` (the certified `@deepseek-ai/dsh` pin) |
| `scripts/harness/` | The harness rails behind `npm run harness:*` |
| `src/vscode/ui/` | Dashboard tree, Deep-Dive + Server Settings webviews, Connection Diagnostics, `harnessView.ts` (the **DeepSeek Harness** sidebar section, read from this extension's own manifest) |
| `src/vscode/logging/` | `logger.ts` - editor-owned file/output logging (`[INFO]`/`[WARN]`/`[ERROR]`) |

## Key patterns:
- **Config ownership:** `VllmClient` owns the config cache, and every reader asks `VllmClient`. No other file calls `workspace.getConfiguration` for these settings. Single source of truth - adding a second cache causes stale reads.
- **Types in `src/core/types.ts`** exist only to break circular imports. No logic lives there.
- **Model overrides** (`model-configs/`) let users customize server models (modes, capabilities, token limits).
- **ESM throughout.** All imports use `.js` extensions per TypeScript 5+ ESM rules.

## Test structure:
- Unit tests in `test/*.test.ts`. Tests exist only as tripwires for real breakage (wire format, settings.json writes, provider lifecycle, shipped-bug canaries) - no coverage metric, no ceremony tests.
- Harness unit suites in `test/harness/`, run by the same `npm test` against source, no compile and no staging step.
- Editor-driven scenarios in `test/e2e/` (`npm run test:e2e`), stale-tab and embedded-browser included.
- Integration tests in `test/integration/`.
- Mocks in `test/__mocks__/vscode.ts` - VS Code API is mocked at the module level.
