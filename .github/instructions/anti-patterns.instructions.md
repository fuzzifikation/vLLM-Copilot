---
name: anti-patterns
description: "The shapes this codebase has already been burned by and does not repeat: global server probing, duplicate config caching, hand-rolled SSE, module cycles, and the empty-tool-parameters injection."
applyTo: "src/**,dsh/**"
---
# Anti-patterns: things this codebase has been burned by

- **Global server probing at discovery.** There is no global server. The registry is a lookup table, not a default. Discovery groups models by their `server` reference. Do not add a "global server" fetch path.
- **Duplicate config caching.** Only `VllmClient` caches config. Other files read through it.
- **SSE parsing in the provider.** `streamReader.ts` owns SSE line parsing (via `eventsource-parser`); `sseParser.ts` owns JSON parsing + tool call accumulation. `provider.ts` consumes structured events.
- **Hand-rolled SSE parsing.** The prior hand-rolled parser was replaced with `eventsource-parser` (battle-tested, used by Vercel AI SDK). Do not revert to manual line parsing.
- **String-based type guards when interfaces exist.** Use the types in `types.ts`. If a cast is needed, document why.
- **Loading all model configs unconditionally.** `model-configs/` can grow. Load selectively.
- **Synchronous blocking in async callbacks.** VS Code callbacks are async. Don't await in constructors or sync paths.
- **`openRouterFlow.ts` importing from `addServerFlow.ts`.** The Add wizard imports the OpenRouter flow (as a step-0 branch); a reverse import is a module cycle. The duplicated confirm+save UX is deliberate - do not "unify" it. Keyless connections stay filtered out of the onboarding reuse picker (reuse would 401 at chat).
- **Removing the empty-tool-`parameters` injection as a "pointless workaround".** Some OpenRouter providers answer a 200 then 502 mid-stream when any tool definition omits `parameters` - VS Code Copilot emits no `parameters` key for zero-argument tools. `requestBuilder.ts` injects `{ type: "object", properties: {} }`, gated by the `fixEmptyToolParameters` setting (default on). Verified by binary search on a live 502 body; do not delete it.
- **Glob literals inside a block comment.** A recursive glob written out in a `/** … */` comment carries a `*/` of its own, so the comment closes early and the rest of the doc text becomes code. The bundler reports `invalid JS syntax` at some later comment line, far from the culprit. This bit `dsh/plugin/copilot-instructions.js` on 2026-12-14. Keep glob patterns in line comments or in the code, never in a block comment.
