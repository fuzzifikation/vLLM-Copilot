# AI Assistant Instructions

> **General working rules are vendored, not duplicated here:** see
> `.github/instructions/working-principles.instructions.md` (upstream:
> `fuzzifikation/agents`, re-sync with `G:\agents\bin\sync.ps1`). Git/push
> discipline, version and release law, changelog epistemology, review
> governance, verification laws, bug-diagnosis law (WP43-46), simplicity laws and
> communication style live there and apply to every repo. **Everything below is
> this project only.**

---

## This Repository: vLLM-Copilot

### Scope law (owner ruling 2026-10-08, merged scope 2026-11-14): one product, two interfaces

This repository is vLLM-Copilot: vLLM (and OpenRouter) models inside GitHub Copilot in VS Code, kept working while upstream moves the floor under us, plus, on the user's request, the DeepSeek Harness running those same models in VS Code or in an editor with no Copilot at all. One product, one registry, one core, two optional interfaces.

- **This is the test for every proposal:** does it make *Copilot with a vLLM server* better or keep it working, or does it make *the harness on that same registry* better or keep it working? If neither sentence completes, the idea belongs to another product; the Unified Mixers gateway (`unifiedmixers/gateway`) has its own repo, ledger, and plan.
- **The harness is a feature, not a second product (owner ruling 2026-11-14).** It is dormant until the user installs it, it has no model registry of its own, and it has no listing of its own: the separate `dsh-bridge` extension is retired, with no compatibility layer, no settings migration and no revival. `docs/` holds this product's documents, the harness law (`docs/harness.md`) among them.
- **The host-neutral core layout stays** because it earns its rent twice inside this mission: the Copilot request path and the harness adapter both run on it, and `npm run core:proof` certifies a plain Node consumer. Nothing else may consume it by default.
- When Microsoft reshapes Copilot again, the response lives here: provider facts get re-verified, the picker policy adapts, the wire format holds. Surviving Copilot churn is the mission, not a side effect. The harness is the answer to the same churn, so it is not a throwaway.

### DeepSeek Harness: standing rulings (do not re-propose around them)

The full law, the architecture drawings and the verification gates are [docs/harness.md](../docs/harness.md); the surface spec is [docs/harness-ui.md](../docs/harness-ui.md); the retired bridge's dated decision journal is [docs/harness-journal.md](../docs/harness-journal.md). The rulings that bind every code change:

- **dsh stays 100% upstream**: overlays and supervision only, never a fork, never a patched install. The certified version is the pin in `dsh/dsh.json`, and `npm run harness:fresh` is what moves it.
- **The harness owns the conversation, vLLM-Copilot owns the request.** dsh's model `compat` keys stay unset in the route profile; every model behaviour comes from our model configs on the way out.
- **The core reaches dsh only by staging.** The extension stages its own compiled `out/core` into the harness home under a version stamp, and the adapter plugin installs beside it as a `file:` package. No npm publish pipeline, no git-tag dependency, and no re-implemented core decision inside `src/vscode/harness/` (duplicated decision logic caused the retired bridge's 0.0.12 catalog wipe).
- **Dormant until installed.** Before the harness runtime exists, the feature contributes commands, the sidebar section and the panel serializer, and nothing else: no folders, no status-bar pill, no ingest timer, no prerequisite probes, no notifications. `src/extension.ts` wraps the harness setup in its own `try`/`catch`, so a harness failure never reports vLLM-Copilot as failed.
- **No dependency on other dsh extensions** (`NEXTINDIE/DeepSeek-Harness-for-VS-Code`, MIT): copy with attribution into `THIRD-PARTY-NOTICES.txt`, never import.
- **No hostnames, private URLs, keys or prompt text in fixtures and logs.** Config ids and server ids embed hostnames, so harness output prints only wire model ids and user-chosen display names.
- **Layout and imports.** `src/vscode/harness/harness.ts`, `settings.ts` and `editor-tools.ts` are the editor glue; every other module there is Node-only and must stay importable from `scripts/harness/` and the unit tests with no editor. `dsh/plugin` is the plugin loaded inside dsh, `dsh/shared` the overlay and staging helpers, `dsh/dsh.json` the pin. The dependency-cruiser rules `copilot-not-harness`, `harness-not-copilot`, `harness-node-only` and `harness-node-only-no-packages` enforce the boundary: the two adapters never import each other, and shared logic moves down into `src/core` or `src/vscode/state`, never sideways.
- **Harness traffic is metered** into the same dashboard totals through `recordExternalRequests`; providers the user adds inside dsh itself (its own pi-ai adapter) never pass through us and never appear there. The README FAQ owns that recipe and its caveat.

### Architecture: Server Registry, Models Reference It
- **Servers are registry entries.** The top-level `vllm-copilot.servers` setting is an explicit lookup table of server entries (`id`, `serverUrl`, optional `requestHeaders`, `serverType`, `displayName`). Each model entry in `vllm-copilot.models` has a required `id` and `server` (the registry entry's id) — models never carry URLs, auth headers, server types, or server labels.
- **The global settings are the `servers` registry plus the standalone toggles/diagnostics keys** (`enableFileLogging`, `logBodyLimit`, `systemMessageCapture`, `fixEmptyToolParameters`, `dashboard.pollIntervalMs`). Everything else lives inside a `servers` entry or a `models` entry.
- There is NO global `serverUrl`, `apiKey`, `requestHeaders`, or sampling params. The registry is not "a global server" — it is a table; nothing may resolve a server unless a model references its entry.
- The discovery logic must NOT probe a "global server" — it groups models by their `server` reference (resolved through the registry) and discovers from each server independently.
- There are NO deprecated legacy fields on `VllmConfig` — `serverUrl`, `apiKey`, and `requestHeaders` were removed outright by the registry migration.

### Version Compatibility
- **Only support newest versions.** Don't add workarounds for old versions unless explicitly requested. This goes for vLLM, VS Code, Copilot.
- Always use the latest version of any library or framework unless the user specifies otherwise. However, this version must be supported by Copilot, VS Code and vLLM.

### Build & Test
- **Compile:** `npm run compile` (runs `tsc -p ./`). This type-checks `src/` ONLY — it never proves the test files compile.
- **Test:** `npm test` (Vitest). Tests exist only as tripwires for real breakage (wire format, settings.json writes, provider lifecycle) — no coverage metric, no ceremony tests.
- **Package a VSIX:** `npm run build` = compile + vitest + **test typecheck** (`tsc -p test/tsconfig.json`) + vsce package. `test/tsconfig.json` extends the root tsconfig, so any compiler flag added at root also applies to `test/**`.
- **Gauntlet rule:** any tsconfig/compiler-flag change must be verified with `npm run build` (or at least `npx tsc -p test/tsconfig.json --noEmit`). Verifying only compile+test+dep:check once shipped an rc that failed its own build (35 dead test symbols, 2026-09-05). Neither `npm run rent` nor `npm run dep:check` type-checks `test/**`.
- **`typescript` is pinned to ^6 on purpose (verified 2026-11-06).** The TS 7 native port exports only `version` from the root import (`npm view typescript@7 exports`); `createProgram`, the checker and the canonical printer are gone. `scripts/core-api-surface.mjs`, `rent-census.mjs` and `cluster-census.mjs` are built on that legacy JS API, so `npm update` to TS 7 turns `tsc` green while killing the rails. Do not bump the pin until Microsoft ships a stable JS API (or a legacy shim) and the three scripts are ported; `core-api-surface` additionally re-renders `docs/core-api.txt`, so any port needs a fresh `--update` snapshot in the same unit.
- **Harness rails (all outside `npm run build`, because they touch the network):** `npm run harness:stage` stages this repository's `out/core` as the package the dsh profile installs; `npm run harness:boot-check` boots the pinned dsh with our composition; `npm run harness:bridge-check` downloads the real dsh and drives prepare, boot, adoption, outbox handoff and stop; `npm run harness:live` (`up`/`status`/`ingest`/`down`) runs the supervised harness against the developer's own registry; `npm run harness:fresh` reports drift from the `dsh/dsh.json` pin and adopts a certified one with `--adopt`; `npm run harness:font` rebuilds the pill font and the gallery icon from their SVG sources. The harness unit suites in `test/harness/` run inside `npm test` against source; the editor scenarios are in `test/e2e/`. Law and gates: [docs/harness.md](../docs/harness.md).

### Changelog Policy
- **Only issues a user actually experienced in a SHIPPED version get a `Fixed` entry.** A bug that was introduced and fixed within the same unreleased cycle is work-in-progress, not news — no entry, ever. This includes bugs seen only during the author's own rc/VSIX testing: an unpublished rc is not a shipped version.
- **New features deserve entries.** Internal refactors and implementation details do not.
- **Never compare against never-shipped intermediate behavior** ("before, during this rc, X happened"). If no user ever saw it, it never happened.
- **Intent before content, always.** A release gets a short intent paragraph directly under the version heading (the goal of the release, why it exists), before `### Added`. Each major structural change likewise states its goal first, then the change as its consequence. Never bury the why mid-paragraph, and state it once: the release-level intent paragraph replaces per-entry restatements of the same goal.
- Be terse in the changelog - this is for users to read. The commit messages can be verbose - those are for AI to read.
- **PowerShell: never put `$(...)` in a double-quoted git commit message** — PowerShell command-substitutes it and silently corrupts the message. Use single quotes.
- **Repo-specific changelog facts** (the epistemology behind them is upstream): **`package.json` `changelog` field points at the CHANGELOG.md blob URL, never at GitHub releases.** Marketplace versions and git releases are deliberately different things; not every version gets a git release. Note: a VSIX-installed extension shows the packaged `CHANGELOG.md` snapshot in the extension page's CHANGELOG tab and ignores the manifest field; the field only feeds Marketplace installs.

### code-review.md Policy
- `docs/code-review.md` tracks **live issues only**. When a finding is fixed, DELETE its entry in the same commit. No status sections, no "fixed by" annotations, no archives, no grades: git history holds what was done, and nobody reads accomplishment logs. Rejection lists, deferred architecture, and accepted product decisions stay (standing rulings, not history).

### Standing Review Rulings (owner-decided — do not re-propose)
- The >50K floor on configured `contextWindow` (`isValidContextWindow`) is intentional: distrust user guesses below Copilot's usable headroom. The asymmetry with server-reported windows (>0) was ruled WAD by the owner (2026-09-10).
- `detectServerType` aux probes (LM Studio/Ollama): hard errors (403/405/5xx) abort ONLY when no `/v1/models` candidate exists; with a candidate they fall through to the vllm gateway classification.
- `listServerModels` shares the layer-1 list memo with the resolvers; Test & Refresh clears both memo layers at pass START for live truth. The ≤5s staleness for the Model Settings badge consumer is owner-accepted — do not add a bypass.

### Key Storage
- All keys (vLLM API and HTTP headers) are stored in plain text in settings. This is fine. Do not surface this as an error. Putting secrets into secret storage maybe worthwhile for something but not here. This is a key project decision and if the Laptop of a user gets compromised and password hacked, it will be simple to get the keys from secret storage. So the only reason would be screenshots that are pasted on the internet. Well - so far it is easier to work with keys in plaintext. Do not surfact this error when code reviewing.
- Do avoid keys in any other location. Never in the codebase! If you ever find keys or servernames in this codebase, immediately stop and push to git and inform the user vehemently. But user settings are not in the codebase.

## Project Architecture

This is a **VS Code Language Model Chat Provider extension** that routes Copilot requests through a local vLLM server, plus an optional DeepSeek Harness that runs the same registry through dsh's own agent loop. Data flow:

```
Copilot → vscode/copilot/provider.ts (VllmChatModelProvider) → vscode/copilot/vllmClient.ts → core execute/transport → vLLM server
dsh → dsh/plugin/adapter.js (LlmAdapter) → staged copy of the same core → the same servers
```

Neither interface imports the other; both read `src/core` and `src/vscode/state`.

### Extension placement invariant

`package.json` keeps `"extensionKind": ["workspace"]`. In a remote window, request code must run on the workspace host beside the remote vLLM or OpenRouter endpoint so addresses such as `localhost:8000` keep their intended meaning. Keep workspace-only placement; UI or mixed placement is not a fallback. If the optional local config-file backend is enabled, the workspace-hosted extension reaches the client file through VS Code's local `vscode-userdata:` provider, with no second extension. That route is verified end to end (local write, WSL read/write, automatic local observation in the open editor); the mechanism, the VS Code source facts, and the rebuild procedure live in `docs/remote-local-file-bridge.md`.

### Core layout:
| Path | Responsibility |
|---|---|
| `src/extension.ts` | Activation, command registration, lifecycle |
| `src/core/` | Host-neutral core — no `vscode` import, no settings reads, no host paths (enforced by `core-no-host` + `core-no-undeclared-deps` in both cruiser configs; public barrel `index.ts` is consumed by the host adapters): `types.ts` (wire-format types & SSE events only), `shared/` (errors, error envelope, token budget, fetch retry, JSONC, `trace.ts` logging hooks), `config/` (`config.ts` pure policy/validation, `serverCore.ts`/`serverRegistry.ts` URL/identity rules), `catalog/` (neutral descriptors, limits), `request/` (`assemble.ts` neutral request assembly, `chatTransport.ts`, `streamReader.ts` + `sseParser.ts` SSE, `execute.ts` retry loop + events), `backends/` (OpenRouter catalog/aliases/endpoints, runtime limits), `personality/` (rules/transform/capture), `usage/` (ledger, record, money) |
| `src/vscode/copilot/` | Copilot request path: `provider.ts` (`LanguageModelChatProvider` impl, streams to Copilot), `vllmClient.ts` (facade, config cache owner, CancellationToken→AbortSignal boundary), `requestBuilder.ts` (`buildRequest` adapter over core `assembleRequest`), `streamOrchestrator.ts`/`consumeStream.ts`, `messageConverter.ts` (VS Code ↔ OpenAI/vLLM formats), `modelInfo.ts` (picker info + family detection), `systemMessagePipeline.ts` (personality/capture), `discovery.ts`, `postStream.ts`, `sessionManager.ts` (Copilot session janitor), `configSchemaTool.ts` (LM tool) |
| `src/vscode/state/` | `config.ts` (the vscode settings reader, composite `validateConfig`, picker selection, path-root adapter), `configStore.ts` (the sole settings.json writer), `usageStore.ts`/`usageReporting.ts` (usage.json persistence + Copilot accounting), `externalUsage.ts` (the harness outbox handoff: file I/O, live-ledger application, reset subscription), `personalityStore.ts` (personality selection over core persona) |
| `src/vscode/commands/` | User-facing commands: add server/model flows, auto-configure + HF discovery, auth rotation, presets (bundled + remote), personalities, Test & Refresh |
| `src/vscode/migrations/` | One-shot config migrations at activation (registry migration, output-length offer) |
| `src/vscode/harness/` | The DeepSeek Harness interface (law: `docs/harness.md`). Editor glue: `harness.ts` (commands, lifecycle, panels, `activateHarness`), `settings.ts` (the `vllm-copilot.harness.*` reads), `editor-tools.ts` (MCP tools). Node-only, no `vscode` import, no npm package: `bridge.ts`, `supervisor.ts`, `start-lock.ts`, `runtime.ts`, `preflight.ts`, `paths.ts`, `disk.ts`, `snapshot.ts`, `snapshot-writer.ts`, `ingest.ts`, `embed-proxy.ts`, `control-server.ts`, `mcp.ts`, `served-urls.ts`, `shared-modules.ts`, `dsh-cli.ts`, `workspace.ts` |
| `dsh/` | What composes the dsh runtime, not extension code: `plugin/` (the adapter dsh loads in its own process, plain Node, zero `vscode` imports), `shared/` (`overlay.mjs` overlay composition, `core-staging.mjs` staging math), `dsh.json` (the certified `@deepseek-ai/dsh` pin) |
| `scripts/harness/` | The harness rails behind `npm run harness:*` |
| `src/vscode/ui/` | Dashboard tree, Deep-Dive + Server Settings webviews, Connection Diagnostics, `harnessView.ts` (the **DeepSeek Harness** sidebar section, read from this extension's own manifest) |
| `src/vscode/logging/` | `logger.ts` — editor-owned file/output logging (`[INFO]`/`[WARN]`/`[ERROR]`) |

### Key patterns:
- **Config ownership:** `VllmClient` owns the config cache. Everyone reads through it. Single source of truth — adding a second cache causes stale reads.
- **Types in `src/core/types.ts`** exist only to break circular imports. No logic lives there.
- **Model overrides** (`model-configs/`) let users customize server models (modes, capabilities, token limits).
- **ESM throughout.** All imports use `.js` extensions per TypeScript 5+ ESM rules.

### Test structure:
- Unit tests in `test/*.test.ts`. Tests exist only as tripwires for real breakage (wire format, settings.json writes, provider lifecycle, shipped-bug canaries) — no coverage metric, no ceremony tests.
- Harness unit suites in `test/harness/`, run by the same `npm test` against source, no compile and no staging step.
- Editor-driven scenarios in `test/e2e/` (`npm run test:e2e`), stale-tab and embedded-browser included.
- Integration tests in `test/integration/`.
- Mocks in `test/__mocks__/vscode.ts` — VS Code API is mocked at the module level.

## VS Code Extension Conventions

Non-negotiable for this codebase:

- **Everything that allocates resources must be `Disposable`.** Timers, event listeners, output channels, providers — all disposed in `dispose()` and pushed to `context.subscriptions` in `activate()`.
- **Cancellation tokens must be respected.** `chatCompletionStream()` receives a `vscode.CancellationToken`. Check `token.isCancellationRequested` in loops; pass `AbortSignal` to `fetch()`.
- **API keys are stored in plain text in settings, by project decision** (see Key Storage). Do not "fix" this by moving keys to `context.secrets` — that rule was reversed on purpose. Keys may still be redacted from user-visible logs and diagnostics.
- **`enabledApiProposals` was removed from `package.json` (2026-09-10, verified against VS Code 1.137 source).** `chatProvider` graduated to stable (in `@types/vscode` since ≥1.128, ungated at runtime). `LanguageModelThinkingPart` is still proposal-only in TYPES but ungated at runtime — reached via feature detection in `consumeStream.ts`. Declarations we are not allowlisted for do nothing except log a `CANNOT USE these API proposals` ERR in every production window. Only re-add an entry when actually testing a live proposal in an F5 dev host (dev mode grants declared proposals), and remove it before shipping.
- **Event emitters must be disposed.** `vscode.EventEmitter.dispose()` cancels firing and clears listeners.
- **Settings changes fire `onDidChangeConfiguration`.** React to them — never require reload. Cache invalidation is the pattern.
- **Output channels are for user-visible logs.** Use structured format: `[INFO]`, `[WARN]`, `[ERROR]`.

### Verified VS Code API facts (field-tested — trust these over doc tools)

The `get_vscode_api` doc tool returns stale proposal-era docs. Source of truth: `node_modules/@types/vscode/index.d.ts`.

- The Copilot model picker does NOT re-query providers when opened — it renders VS Code's cache; only the provider's `onDidChangeLanguageModelChatInformation` event re-renders it. `provideLanguageModelChatInfo` runs on activation, `selectLanguageModels()`, and provider change events (all `silent: true` for us).
- A provider THROWING during model resolve surfaces as a passive vendor-group status line inside the picker (never a popup) and is vendor-wide — it wipes ALL rows. Useless for per-model failures; discovery catches probe failures per model instead of throwing.
- **Picker offline policy (owner ruling 2026-10-03):** unavailable/unloaded/missing-window models are SKIPPED from the picker, not shown as OFFLINE rows — offline means non-existent until the recovery probe republishes them through the provider change event. Any earlier "keep unreachable models as OFFLINE rows" wording was pre-ruling guidance and is void.
- `TreeDragAndDropController<T>` requires BOTH `dragMimeTypes` and `dropMimeTypes`; `handleDrag` MUTATES the transfer (no return). Self-drop (reorder) needs the tree's own mime `application/vnd.code.tree.<viewidlowercase>` in `dropMimeTypes`. Full autopsy incl. impossible-API bans (no between-row indicator, ghost-gap hack forbidden): `docs/dashboard-dnd.md`.
- Static `arguments` in `view/item/context` menu contributions do NOT reach the command (silent no-op with undefined args). Encode variants in separate command identities, never in contribution arguments.
- Menu-contribution `title` overrides in `view/item/context` are IGNORED (VS Code 1.128, tested). The `contributes.commands` title is the single source of truth for tree context-menu labels.
- **The built-in `extensionEnabled:<lowercased-id>` when-clause key is too young for us.** It is real (`extensionEnablementContext.ts`) but landed 2026-07-15, so it postdates our `engines.vscode` floor: UI gated on it silently vanishes for users below that build. Detect another extension's presence in code with `vscode.extensions.getExtension(id)` (synchronous, no activation of the other extension); that is how the harness finds the retired `System-Sciences.dsh-bridge` and refuses to run a second harness beside it.
- **`Extension.packageJSON` is public API, and the harness sidebar reads this extension's own manifest.** `packageJSON.contributes.commands` gives the real ids and titles (plain string or `{ value }`, l10n objects included), so the **DeepSeek Harness** section can never offer a command the manifest dropped; a command a later release adds lands in the row order on its own.
- **`extension.open` (workbench-internal) opens an extension page for extensions that are NOT installed** — it queries the gallery, falls back to `_extensions.manage`, and does not throw on an unknown id. `workbench.extensions.installExtension` installs by id or VSIX uri. Both are undocumented but used by VS Code's own built-ins; keep a `vscode.env.openExternal` fallback when you rely on either.
- **`resources/update.md` is shown once per PAGE revision, not per extension version.** The globalState key is `vllmCopilot.updatePage.<stamp>`, and `<stamp>` is the `<!-- updatePage: X.Y.Z -->` line the file opens with - the release that page belongs to. So a version bump that leaves the page alone stays silent (patch releases used to re-announce last release's news as "what's new"), and rewriting the page brings it back exactly once. Set the stamp to the release the page ships with; the Vitest check in `test/byok.test.ts` rejects a page without one, and a page with no stamp falls back to the old per-version behavior.
- **Harness routing (verified 2026-11-11 against 1.143/1.146 notes, `docs/agents/run/move-to-copilot.md`, and tag `1.146.0` source).** New chats default to the Copilot harness in the editor Chat view as well as the Agents window, and its sessions run in the Agent Host process; the window is a client. The Local harness (extension host, our provider called directly) is deprecated as of 1.146 and removed February 2027, `vscode.temporaryDefaultToLocalHarness` with it, and is functionally frozen meanwhile. The normal request path therefore reaches us as an Agent Host **BYOK backend**, so picker, tool and metadata quirks there belong to that bridge, not to our transport.
- **Agent Host BYOK facts (tag `1.146.0`).** `chat.agentHost.byokModels.enabled` defaults to `true` (`AgentHostByokModelsEnabledDefault`, `agentHostSchema.ts`) but is tagged `experimental` with `experiment: { mode: 'startup' }`, so `ensureAgentHostModelsEnabled()` keeps pinning it explicitly. `BYOK_MAX_TOOLS = 128` lives in `byokResponsesTranslation.ts` with `capBridgeTools` (Agent Host only; Local sends everything). BYOK is unsupported in remote sessions, and subagents reject BYOK models. Tracking: microsoft/vscode#340335 (intended future shape: plugin-owned model providers, nothing implemented).
- **Agents-window extension gate, in precedence order (`extensionManifestPropertiesService.ts`, tag `1.146.0`):** user setting `extensions.supportAgentsWindow` → product `sessionsWindowAllowedExtensions` → manifest `capabilities.agentsWindow.supported` → built-in rule *"extensions without declared support must not have executable code"*. We ship `main`, so one of the first three doors must open for us: package.json declares `capabilities.agentsWindow.supported: true`, which VS Code reads from **1.137.0** (tags `1.136.0` has no such key, `1.137.0` has both the type and the gate read), and `ensureAgentHostModelsEnabled()` keeps writing the user entry because that is the only door on 1.135-1.136 and a user value outranks both the declaration and the product allowlist. `languageModelChatProviders` is NOT among `SESSIONS_WINDOW_LLM_CONTRIBUTION_POINTS`, and any `views`/`viewsContainers` contribution disqualifies auto-enable, so nothing may assume we load there unasked.
- **`@types/vscode` 1.146.0 differs from 1.145.0 by one line** (the header comment; measured with `git diff --no-index`), and the stable `LanguageModelChatProvider` surface carries no `@deprecated` through 1.146. Types bumps are cosmetic here; VS Code's damage arrives as behavior, not as a compile error.
- **Chat windows (1.146 preview, `sessions.chatWindows.enabled`)** open additional windows per session, and the sessions/chat window sidebar hosts only its own views. Code on the provider path must not assume our contributed views, or their webviews, exist in the window that triggered the request.
- **VS Code 1.150 (2026-12-09) direct endpoints bypass Copilot BYOK provider groups, and our vendor is absent from its list (`agentHostModelSourceRegistrar.ts`, tag `1.150.0`).** `chat.agentHost.byokModels.directEndpoints.enabled` registers provider groups as agent-host model sources, so the host calls the endpoint itself with the group's key. `getByokModelSources()` iterates a hardcoded vendor list (`CUSTOM_ENDPOINT_BYOK_VENDOR`, `customoai`, `azure`, `openai`, `anthropic`, `gemini`, `xai`, `openrouter`, `ollama`) over `ILanguageModelsConfigurationService.getLanguageModelsProviderGroups()`, the groups the Copilot extension keys in "Manage Models". Our `vllm-copilot` vendor never enters that loop, so every request still crosses the bridge into our code: personality injection, tool rewriting, and metering stay mandatory. Adding our vendor upstream is a one-line change, and a static URL plus key then cannot express a registry of many servers with per-server headers.
- **That setting is off and experiment-assigned at startup (`chat.shared.contribution.ts`, tag `1.150.0`):** `default: false`, `scope: ConfigurationScope.APPLICATION` ("A workspace can't decide where API keys go"), `tags: ['experimental', 'advanced']`, `experiment: { mode: 'startup' }`. Nothing to pin on our side; an experiment can still enroll a user, which moves that user's other providers' keys onto remote hosts. Our `chat.agentHost.byokModels.enabled` pin is independent of it.
- **Remote reachability is `isReachableFromRemoteAgentHost()` in the same file.** It requires `https:` and rejects loopback, RFC1918, CGNAT `100.64/10`, link-local, IPv6 `::1`/`fc00::/7`/`fe80::/10`, single-label hosts, and `.localhost|.local|.internal|.home.arpa`. A LAN vLLM at `http://192.168.1.20:8000` fails twice, on scheme and on address.
- **Two more 1.150 BYOK numbers.** `MAX_BYOK_ENDPOINTS_MODELS = 512` (`byokModelSource.ts`) sends models past the cap through the bridge, and a group whose key sits in the settings file, outside secret storage, keeps the bridge (`getLanguageModelSecretStorageKey` gate in `getByokModelSources`). `BYOK_MAX_TOOLS` still equals `OPENAI_COMPATIBLE_MAX_TOOLS = 128` (`byokResponsesTranslation.ts`, `toolSearchDeferral.ts`), unchanged from 1.146.
- **The three bridge issues we cite stayed open through 2026-12-10:** microsoft/vscode#325738 (BYOK over SSH), #333802 (BYOK rejected for subagents), #340335 (no commitment). Re-check them before restating any claim that leans on them.
- **1.147, 1.148, and 1.149 left our path alone.** Their release notes hold zero hits for `BYOK`, "language model", "model picker", "API key", or "model provider". 1.147 deprecated macOS Ventura/Sonoma and 32-bit ARM Linux and removed `editor.aiStats.enabled`; 1.148 shipped Agent Host Protocol 1.1.0 and shrank the VS Code CLI by 40%; 1.149 is editor performance work. All four releases repeat one upcoming deprecation: the Local harness leaves in February 2027.
- **`workspace.isAgentManaged` finalized in 1.150 with no types behind it.** `npm view @types/vscode versions` still ends at 1.146.0 (verified 2026-12-10), so read the property through feature detection.
- **Multi-root Agents sessions follow the root rule we already implement (1.150, `sessions.workspaces.enabled`).** `AGENTS.md` and `.github/copilot-instructions.md` load from the default folder only. Every root read in `src/` is `workspaceFolders[0]`, and `harness.ts` logs a warning when a second root exists, so our choice and VS Code's instruction rule agree.
- **Session resume after restart cannot double-count our usage (`chat.agentHost.resumeSessionsAfterRestart`, 1.150).** `languageModel_chatVendor:vllm-copilot` in `activationEvents` wakes the extension when a resumed session asks for our model, `acquireStartLock` steals a dead holder's lock by pid, and `recordExternalRequests` deduplicates by record id.
- **Subagents bill unless the call names the model (measured in this repository's own usage table, 2026-12-10).** One `task` call with `model` unset ran 106 requests on `claude-sonnet-5.5` at `request_multiplier = 1` (11.07M input tokens) inside a session whose own model was our `Qwen/Qwen3.8-Flash-Next` at multiplier `0`. The same call with the model named ran one subagent on that local model at multiplier `0`. In a BYOK session, name the local model in every subagent call, because the runtime default reaches for a metered SKU. Same disease as microsoft/vscode#333802, whose catalog omits bridged BYOK models.
- **Inbox decisions send chat text to Microsoft (1.150).** `sessions.list.needsYou.enabled` and `sessions.list.inboxPriorities.enabled` post session titles and the last agent message to a Copilot decision model, and administrators gate both with the `ChatSessionsDecisionModels` policy. Users who want nothing sent leave both settings off.

### Webview View Conventions

- **External JS/CSS files in `resources/` are NOT compiled by TypeScript.** Always validate with `node --check resources/*.js` after changes. Run `npm run validate-webview-js` to check all shipped Webview JavaScript.
- **Never put inline `<script>` inside template literals.** The `</script>` closing tag will terminate the script block prematurely regardless of escaping. Always use separate `.js` files loaded via `<script src="${webview.asWebviewUri(uri)}">`.
- **Use a ready handshake.** Webview installs message listener → posts `{ type: 'ready' }` → extension sends initial state. Do NOT post data immediately after setting `webview.html` (race condition).
- **Restrictive CSP from the start.** Use `default-src 'none'; style-src ${cspSource}; script-src ${cspSource};` — never omit CSP. `style-src 'unsafe-inline'` is a deliberate, documented exception across all three shipped webviews: our webview code sets element styles directly at runtime, and `script-src` stays locked to `${cspSource}` with no `unsafe-inline` or `unsafe-eval`. Do not "fix" the style exception by refactoring inline styles into CSS files; that is hours of churn for no security gain. New webviews should still start from the restrictive policy and add the exception only if they need it.
- **Convert local asset URIs with `webview.asWebviewUri()`.** Set `localResourceRoots` to the actual asset directory.
- **Webview JS has no TypeScript checking.** Common gotchas: `element?.onclick = fn` is a parse error (optional chaining can't be on LHS of assignment), `ontoggle` not `onToggle`, etc.
- **Debug blank or noninteractive Webviews with `Developer: Open Webview Developer Tools`** — check the webview console before changing the architecture.

## Anti-Patterns

Things this codebase has been burned by — don't repeat:

- **Global server probing at discovery.** There is no global server. The registry is a lookup table, not a default. Discovery groups models by their `server` reference. Do not add a "global server" fetch path.
- **Duplicate config caching.** Only `VllmClient` caches config. Other files read through it.
- **SSE parsing in the provider.** `streamReader.ts` owns SSE line parsing (via `eventsource-parser`); `sseParser.ts` owns JSON parsing + tool call accumulation. `provider.ts` consumes structured events.
- **Hand-rolled SSE parsing.** The prior hand-rolled parser was replaced with `eventsource-parser` (battle-tested, used by Vercel AI SDK). Do not revert to manual line parsing.
- **String-based type guards when interfaces exist.** Use the types in `types.ts`. If a cast is needed, document why.
- **Loading all model configs unconditionally.** `model-configs/` can grow. Load selectively.
- **Synchronous blocking in async callbacks.** VS Code callbacks are async. Don't await in constructors or sync paths.
- **`openRouterFlow.ts` importing from `addServerFlow.ts`.** The Add wizard imports the OpenRouter flow (as a step-0 branch); a reverse import is a module cycle. The duplicated confirm+save UX is deliberate — do not "unify" it. Keyless connections stay filtered out of the onboarding reuse picker (reuse would 401 at chat).
- **Removing the empty-tool-`parameters` injection as a "pointless workaround".** Some OpenRouter providers answer a 200 then 502 mid-stream when any tool definition omits `parameters` — VS Code Copilot emits no `parameters` key for zero-argument tools. `requestBuilder.ts` injects `{ type: "object", properties: {} }`, gated by the `fixEmptyToolParameters` setting (default on). Verified by binary search on a live 502 body; do not delete it.

---

## Structural / Over-engineering Reviews

Repo-specific essentials only. The full law, ledger, standing doctrine, pre-emptively-waived list, and complete tooling details live in `docs/complexity-audit.md` — read it before running a review; it is the single repo-side source. When asked for a structural review or over-engineering hunt:

- **Paths, not files.** Enumerate user-visible functional paths; state each path's **Intent** first — over-engineering is only measurable against a stated purpose. One mermaid call-flow diagram per path; judge by graph shape (fan-out, pass-through layers, back-edges, dual ownership, special-case branches, asymmetry). Graphs miss semantic bloat: when a node label looks suspiciously simple for its Intent, read the function.
- **Review mode stays on.** Nothing gets edited during diagramming. Findings are `P<path>-<n>` IDs (never F-prefixed — F is a cluster label) with severity and user decision recorded in the ledger; the user rules on every finding before code changes. Cluster-analyze, cluster-fix; accepted amputations execute as one commit unit.
- **Rent law (pass 2).** Every function/module/file must be genuinely large OR have ≥2 independent production call sites (distinct caller functions inside the home file count; unit tests are NOT customers). Small single-caller helpers get absorbed; single-caller sequential chains doing one job collapse into ONE function. "Large" is per-case (phases/branches, no line quota); "consistency" alone does not pay rent. A newly proposed named thing must cite its census rent or its Intent-phase argument. Structure beats test seams: reroute or replace the test, never keep bad structure for ceremony.
- **Tooling:** `npm run dep:check` (file-level gates, two cruises), `npm run rent` (function rent census), `npm run cluster` (placement), `npm run dep:graph`. Before executing any amputation unit, re-run `npm run rent -- --tsv` and verify the unit's caller claims against the fresh table — and diff after. Trust nothing: not memory, not the audit's own tables, not a reviewer agent's report — verify every published claim against bytes. ENTRY-class wiring (`register*`/`ensure*` whose sole caller is the `extension.ts` activation block) is never absorb-bait.
- The review persona is the language-agnostic `Structural Review` agent, **vendored into this repo** at `.github/agents/structural-review.agent.md` with its tooling beside it in `.github/agents/structural-review-assets/` (upstream: `fuzzifikation/agents`; re-sync with `G:\agents\bin\sync.ps1 -Agents <repo>`). Owner ruling 2026-09-27 reverses the earlier user-level-install stance: a repo-scope copy is found in local, WSL and SSH windows alike, because workspace customizations are read from the workspace host. Repo-specific tooling and rulings live in this file and in `docs/complexity-audit.md`, which that agent's tooling probe picks up.