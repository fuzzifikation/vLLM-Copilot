---
name: harness-rules
description: "Standing rulings that bind every DeepSeek Harness code change: dsh stays upstream, staging-only core handoff, dormant until installed, Node-only layout, metered traffic. Do not re-propose around them."
applyTo: "src/vscode/harness/**,dsh/**,scripts/harness/**,test/harness/**"
---

# DeepSeek Harness: rulings that bind every code change

Full law, architecture drawings and verification gates: [docs/harness.md](../../docs/harness.md). Surface spec: [docs/harness-ui.md](../../docs/harness-ui.md). The product-scope rulings (the harness is a feature, dormant until installed, no listing of its own) stay in `AGENTS.md`; these bind code.

- **dsh stays 100% upstream**: overlays and supervision only, never a fork, never a patched install. The certified version is the pin in `dsh/dsh.json`, and `npm run harness:fresh` is what moves it.
- **The harness owns the conversation, vLLM-Copilot owns the request.** dsh's model `compat` keys stay unset in the route profile; every model behaviour comes from our model configs on the way out.
- **The core reaches dsh only by staging.** The extension stages its own compiled `out/core` into the harness home under a version stamp, and the adapter plugin installs beside it as a `file:` package. No npm publish pipeline, no git-tag dependency, and no re-implemented core decision inside `src/vscode/harness/` (duplicated decision logic caused the retired bridge's 0.0.12 catalog wipe).
- **Dormant until installed.** Before the harness runtime exists, the feature contributes commands, the sidebar section and the panel serializer, and nothing else: no folders, no status-bar pill, no ingest timer, no prerequisite probes, no notifications. `src/extension.ts` wraps the harness setup in its own `try`/`catch`, so a harness failure never reports vLLM-Copilot as failed.
- **No dependency on other dsh extensions** (`NEXTINDIE/DeepSeek-Harness-for-VS-Code`, MIT): copy with attribution into `THIRD-PARTY-NOTICES.txt`, never import.
- **No hostnames, private URLs, keys or prompt text in fixtures and logs.** Config ids and server ids embed hostnames, so harness output prints only wire model ids and user-chosen display names.
- **Layout and imports.** `src/vscode/harness/harness.ts`, `settings.ts`, `editor-tools.ts`, `promptCommands.ts`, `copilotCommands.ts`, `sessionCommands.ts`, `stale-tabs.ts` and `uninstall.ts` are the editor glue; every other module there is Node-only and must stay importable from `scripts/harness/` and the unit tests with no editor. `dsh/plugin` is the plugin loaded inside dsh, `dsh/shared` the overlay and staging helpers, `dsh/dsh.json` the pin. The dependency-cruiser rules `copilot-not-harness`, `harness-not-copilot`, `harness-node-only` and `harness-node-only-no-packages` enforce the boundary: the two adapters never import each other, and shared logic moves down into `src/core` or `src/vscode/state`, never sideways.
- **Harness traffic is metered** into the same dashboard totals through `recordExternalRequests`; providers the user adds inside dsh itself (its own pi-ai adapter) never pass through us and never appear there. The README FAQ owns that recipe and its caveat.
- **Instruction law mirrors the Copilot harness and nothing else.** dsh's own loader owns root `AGENTS.md` and `CLAUDE.md`; `dsh/plugin/copilot-instructions.js` adds exactly the four locations the Copilot harness reads, with core's `applyTo` semantics. The exclusions in ruling 10 (instruction law) of [docs/harness.md](../../docs/harness.md) are decisions, not gaps: no root `copilot-instructions.md`, no `CLAUDE.md` or `.claude/rules`, no default `applyTo`, no nested `AGENTS.md`, and none of the editor's instruction toggles.
