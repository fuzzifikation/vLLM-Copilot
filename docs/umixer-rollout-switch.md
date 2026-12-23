# umixer rollout switch: infer the gateway type per window session

**Lifetime (owner ruling 2026-12-17): one-week test machinery.** After the test, this whole mechanism is deleted and settings carry `serverType` exactly as today. Nothing here is permanent architecture; every choice optimizes for cheap install and one-commit removal.

**Status (2026-12-23): shipped, not a plan.** The probe and its choke point live in `src/core/backends/gatewayDetect.ts`, `src/core/index.ts:67` re-exports `resolveEffectiveServerType` and `serverEntryProbeModel` on one line, and three suites pin the behavior: `test/gatewayDetect.test.ts`, `test/effectiveServerType.test.ts`, `test/hasGatewayContext.test.ts`. The sections below that read as design text describe shipped code, and the adoption list names the call sites as they are.

**Repository split.** This document covers the client half only, which is the half that lives here. The gateway itself, its `GET /version` self-description, the swap schedule, and the gateway's own retry ladder belong to `unifiedmixers/gateway`, with its own ledger and plan. The client half is in this product's scope because it keeps Copilot and the harness working against one registry entry while that entry's backend changes underneath them.

## The operation being supported (owner, 2026-12-17)

The owner operates a gateway deployment at a PRIVATE hostname (never name it in this repo or any tracked file) that currently fronts a single real vLLM server. The owner will **silently swap that backend to a umixer gateway** as a team test: many teammates run this extension pointed at that URL with `serverType` unset (plain vLLM), and they must notice nothing. Later he may **swap back**, also silently. Constraints:

- No user edits settings; no hand-set `serverType`; no re-add ceremony.
- Both directions work without an extension update.
- Server hostnames are secrets: never named in this repo. The project site `unifiedmixers.org` is public product documentation, not a deployment address, and stays fine.
- This is temporary rollout machinery: it must be deletable in one commit when the test ends.

## Why the stored setting alone cannot carry this

`serverType` on the registry entry is written once by Add Server from `detectServerType()` (`src/core/backends/runtimeLimits.ts:277`) and read all the way down the request and display paths: 202 lines in `src/` mention `serverType` (232 occurrences), with the resolved value entering request assembly at `src/core/request/assemble.ts:202`. A stored `vllm` says nothing about what answers *today*, so a flip to a gateway would strand every teammate's picker until they re-detected by hand. Detection already probes `GET /version` for `{ name: "umixer" }` first; the stored value simply never gets refreshed after the write.

## Design: session-effective type, probed lazily, cached per window

1. **Module `src/core/backends/gatewayDetect.ts`** (host-neutral):
   - `sessionGatewayType(url, headers): Promise<'umixer' | undefined>` returns `'umixer'` when the payload carries `name: "umixer"`, and undefined for "not a gateway or unknown, trust the stored type". It fires one `GET /version` probe per (normalized URL + header identity) per window session.
   - In-flight dedupe; results memoized for the window lifetime. Timeout or transport failure resolves undefined, because **unknown is not "not a gateway"**.
   - Positive evidence only, same signature as detection. No reverse demotion ever: a stored `'umixer'` is trusted verbatim, so swapping back needs no client change (the gateway serves the vLLM shape anyway).
2. **Probe scope (owner ruling 2026-12-17):** an entry is probed exactly when it does NOT explicitly set `serverType` in settings. An explicit value (`vllm`, `ollama`, anything) is law and is never overridden. Model modes (`:Mode` wire ids) are a different axis entirely and gate nothing here.
3. **One choke point:** `resolveEffectiveServerType(model, servers)` is an async sibling of `resolveServerType()` that awaits the probe only when the stored type is absent. It lives IN `gatewayDetect.ts`, not `config.ts`, so `config.ts` imports nothing from `backends/` (the `no-circular` build gate enforces that direction) and the whole mechanism deletes with one file. Sync callers of `resolveServerType()` keep today's behavior untouched.
4. **Adopt the effective type at the seams that break on a wrong guess.** The shipped call sites are nine calls in seven files: `src/core/catalog/served.ts:111`, `src/core/catalog/describe.ts:295`, `src/vscode/copilot/streamOrchestrator.ts:120`, `src/vscode/commands/testAndRefresh.ts:194`, `src/vscode/commands/testAndRefresh.ts:246`, `src/vscode/commands/testAndRefresh.ts:403`, `src/vscode/commands/manageGateway.ts:40`, `src/vscode/ui/dashboard.ts:755`, and `src/vscode/ui/hasGatewayContext.ts:23`. `src/core/request/assemble.ts:202` takes the type from its caller through `effectiveServerType` and falls back to `resolveServerType` when the caller has none, so the request path carries the probe verdict inside `serverConfig`. `src/vscode/ui/vllmMetrics.ts` never calls the probe: its engines key on the type their caller passes, and the dashboard passes the effective type at `src/vscode/ui/dashboard.ts:806` and `src/vscode/ui/dashboard.ts:940`.
5. **Dashboard cards follow automatically** once the scan uses the effective type.
6. **No settings writes.** Nothing persists; the next window re-probes. Probe count: one per distinct untyped-entry URL per window, fired off the existing first-use paths, never per request.

## Blast-radius containment (non-gateway users)

- Only entries with NO explicit `serverType` are probed, which is every plain vLLM user, but the probe is one cheap `GET /version` per URL per window and a bare vLLM answers `{ version }` with no `name`, so it classifies as vllm with zero behavior delta. A 404 or timeout trusts the stored type, again zero delta.
- openrouter/lmstudio/llamacpp/ollama/stored-umixer entries: never probed.
- Tripwires: the probe fires once per URL per session, a failure keeps the stored type, and a positive answer flips the catalog join (`:Mode` strip), the dashboard projection, and the auto-continue arms.
- What a positive answer moves in auto-continue: `src/core/request/execute.ts:284` continues only when `serverType === 'vllm'`, and `src/core/request/chatTransport.ts:35-37` strips `continue_final_message` and `add_generation_prompt` for every other type, so a probed gateway keeps the empty-response nudge and loses colon continuation. An explicitly typed `umixer` entry behaves that way today, so the probe adds no new shape; a teammate whose entry flips stops getting continuation, which is the shipped gateway contract.

## Exit ramp

One week out, when the test concludes: delete `src/core/backends/gatewayDetect.ts` (it holds the probe, `resolveEffectiveServerType`, and `serverEntryProbeModel`), drop the single re-export line at `src/core/index.ts:67`, revert the nine calls in the seven files named under adoption point 4, delete `test/gatewayDetect.test.ts` and `test/effectiveServerType.test.ts`, drop the `resetSessionGatewayTypes` import from `test/hasGatewayContext.test.ts`, and delete this doc plus its ledger line in `docs/code-review.md`. `getGatewayVersion` and the Dashboard version read at `src/vscode/ui/dashboard.ts:1018` stay: they serve explicitly typed gateway entries, whose cards are a shipped feature and not scaffolding. Settings carry an explicit `serverType` again from day one of normal operation: no promotion path, no migration, nothing to grow into. This is scaffolding, not architecture.

## Ledger

Live finding under `docs/code-review.md` § Deferred architecture: the entry dies in the commit that deletes the machinery (WP20).
