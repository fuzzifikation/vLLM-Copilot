# umixer rollout switch: infer the gateway type per window session

**Lifetime (owner ruling 2026-12-17): one-week test machinery.** After the test,
this whole mechanism is deleted and settings carry `serverType` exactly as today.
Nothing here is permanent architecture; every choice optimizes for cheap install
and one-commit removal.

## The operation being supported (owner, 2026-12-17)

The owner operates a gateway deployment at a PRIVATE hostname (never name it in this repo or any tracked file) that currently fronts a single real vLLM server. The owner will
**silently swap that backend to a umixer gateway** as a team test — many teammates
run this extension pointed at that URL with `serverType` unset (plain vLLM), and
they must notice nothing. Later he may **swap back**, also silently. Constraints:

- No user edits settings; no hand-set `serverType`; no re-add ceremony.
- Both directions work without an extension update.
- Server hostnames are secrets: never named in this repo. The project site `unifiedmixers.org` is public product documentation, not a deployment address, and stays fine.
- This is temporary rollout machinery: it must be deletable in one commit when the
  test ends.

## Why the stored setting alone cannot carry this

`serverType` on the registry entry is written once by Add Server from
`detectServerType()` and read on every request/display path (~15 sites). A stored
`vllm` says nothing about what answers *today*; a flip to gateway would strand
every teammate's picker until they re-detected by hand. Detection already probes
`GET /version` → `{ name: "umixer" }` first ([runtimeLimits.ts] detectServerType);
the value simply never gets refreshed after the write.

## Design: session-effective type, probed lazily, cached per window

1. **New module `src/core/backends/gatewayDetect.ts`** (host-neutral):
   - `sessionGatewayType(url, headers): Promise<'umixer' | undefined>` — for an
     entry with NO explicit `serverType`, one `GET /version` probe per
     (normalized URL + header identity) per window session; resolves `'umixer'`
     when the payload carries `name: "umixer"`, otherwise undefined (= trust stored).
   - In-flight dedupe; results memoized for the window lifetime. Timeout/transport
     failure resolves undefined — **unknown is not "not a gateway"**.
   - Positive evidence only, same signature as detection. No reverse demotion ever:
     a stored `'umixer'` is trusted verbatim, so swapping back needs no client
     change (the gateway serves the vLLM shape anyway).
2. **Probe scope (owner ruling 2026-12-17):** an entry is probed exactly when it
   does NOT explicitly set `serverType` in settings. An explicit value — `vllm`,
   `ollama`, anything — is law and is never overridden. Model modes (`:Mode` wire
   ids) are a different axis entirely and gate nothing here.
3. **One choke point:** `resolveEffectiveServerType(model, servers)` — an async
   sibling of `resolveServerType()` that awaits the probe only when the stored
   type is absent. It lives IN `gatewayDetect.ts`, not `config.ts`, so `config.ts`
   imports nothing from `backends/` (the `no-circular` build gate enforces that
   direction) and the whole mechanism deletes with one file. Sync callers of
   `resolveServerType()` keep today's behavior untouched.
4. **Adopt the effective type at the seams that break on a wrong guess** (request +
   catalog + dashboard projection): `core/request/assemble.ts`,
   `core/catalog/served.ts`, `core/catalog/describe.ts`, `vscode/commands/testAndRefresh.ts`,
   `vscode/ui/dashboard.ts` (gateway scan), `vscode/ui/vllmMetrics.ts` engine keying.
   Sites where `umixer` behaves like `vllm` (chatTransport strip, execute.ts
   auto-continue arms) need no adoption — verify, don't churn.
5. **Dashboard cards follow automatically** once the scan uses the effective type.
6. **No settings writes.** Nothing persists; next window re-probes. Probe count:
   one per distinct untyped-entry URL per window, fired off the existing first-use
   paths, never per request.

## Blast-radius containment (non-gateway users)

- Only entries with NO explicit `serverType` are probed — that is every plain
  vLLM user, but the probe is one cheap `GET /version` per URL per window and a
  bare vLLM answers `{ version }` (no `name`) → classified vllm, zero behavior
  delta. A 404/timeout → trust stored → zero delta.
- openrouter/lmstudio/llamacpp/ollama/stored-umixer entries: never probed.
- Tripwires: probe fires once per URL per session; failure keeps stored type;
  positive answer flips catalog join (`:Mode` strip) and dashboard projection.

## Exit ramp

One week out, when the test concludes: delete `gatewayDetect.ts` (it holds the
probe, `resolveEffectiveServerType`, and `serverEntryProbeModel`), drop its two
re-export lines in `core/index.ts`, revert the ~8 call sites that switched from
`resolveServerType` to `resolveEffectiveServerType`, delete the `getGatewayVersion`
Dashboard version read, and delete this doc and its ledger line. Settings carry
explicit `serverType` again from day one of normal operation — no promotion path,
no migration, nothing to grow into. This is scaffolding, not architecture.

## Ledger

File under `docs/code-review.md` Deferred architecture while live; entry dies in
the commit that deletes the machinery (WP20).
