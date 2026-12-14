# Structural Complexity Audit

Goal: the minimal graph. Complexity that only forwards data, duplicates
ownership, or fans out without paying for it gets named and amputated.

This file holds the standing law a structural review of this repo runs on:
the method, the doctrine the cluster reviews established, the pre-emptive
waivers, the rent law `npm run rent` enforces, and the settled rulings that
keep an amputated shape from being re-proposed. `AGENTS.md` routes every
structural or over-engineering review here, and `scripts/rent-census.mjs` and
`.dependency-cruiser.cjs` cite this file as the source of their law.

It no longer holds the pass-1 product. Nineteen per-path sections, 650 lines
of diagrams and findings measured against a tree that has since moved, were
retired to git history on 2026-12-14: a reviewer loaded them at about 14k
tokens and most of what was loaded was wrong, and the file had begun stamping
its own sections "Superseded". `git log -p -- docs/complexity-audit.md` still
has every diagram and every original finding. Repository layout and import
direction live in `.github/instructions/architecture.instructions.md`, never
here, with the one exception recorded under Standing doctrine.

Citation policy: module names are canonical; `file:line` numbers are hints
and drift with every edit. Tests are never customers in any rent argument.

## Method

0. Every path under review starts with **Intent**: what this flow is trying to
   do, in big-picture terms. Over-engineering can only be judged against a
   stated purpose, so no diagram without one.
1. One mermaid flow diagram per path (call flow, not file inventory).
2. Verdict from graph shape:
   - **Fan-out**: a node with many outgoing edges that could be one dispatch.
   - **Pass-through layers**: nodes that only forward data to the next node.
   - **Back-edges / loops**: state read from downstream and written back upstream.
   - **Dual ownership**: two nodes mutating the same state.
   - **Special-case branches**: one-off if-branches inside generic pipelines.
   - Graph shape misses semantic bloat: when a node label reads
     suspiciously simple for its Intent, read the function.
3. Each finding gets a severity and a named amputation candidate
   (file + function + what deleting/merging it would cost).
4. Nothing gets edited during diagramming. Fixes happen only after the
   user rules on each finding.
5. **Reuse-or-absorb law (pass 2).** Every named thing (function, module,
   file) pays rent to exist: it must be genuinely large or called from at
   least 2 independent production sites. A site is a call site: distinct
   caller functions inside the home file count too (functions exist to
   prevent doubled code and keep one place to fix; files separate concepts
   logically, they do not gate rent). Unit tests do NOT count as a caller;
   "large" is judged per case (phases and branches, no line quota); scope
   covers `src/**`, `resources/*.js`, `scripts/*.mjs`, and test helpers.
   A small helper with a single caller gets absorbed into that caller. A
   sequential chain of small single-caller functions that performs one job
   collapses into ONE function; sub-steps become separate functions again
   only where something else reuses them. LOC is a signal, not the metric:
   structural simplicity is the goal, immense LOC growth is an anti-goal.
   A newly proposed named thing cites its census rent or its Intent-phase
   argument before it gets the name.

### Execution model: cluster-analyze, cluster-fix

Fixing per-path immediately deposits archaeology layers (shared organs get
half-fixed); analyzing every path before fixing anything makes early findings
stale in memory. So paths are grouped into coupling clusters. Within a
cluster: diagram all paths, merge findings, user rules on each, execute
amputations as one coherent change, tests, one commit unit. Cross-cluster
findings go to the queue and wait for the cluster that owns the organ.

Clusters are rebuilt from the tree as it is when the review runs; they are
never carried forward as a list. The pass that produced the settled rulings
grouped 19 paths into six clusters, state layer first because the core
pipeline's shape is dictated by the state layer's resolution API, then the
core pipeline, then the UI surfaces, onboarding, observability, and the
standalone cross-cutting paths last.

## Standing doctrine from the cluster reviews

Rulings live in the ledger; this is the doctrine those rulings established,
so the same shapes do not get re-proposed:

- **Dual read is defended.** `getConfig` (cached, provider path) vs
  `readModels`/`readServers` (raw, write flows) serve different freshness
  needs; one shared cache would make one of them wrong.
- **The by-id vs URL-fan-out selector split is load-bearing** and must stay
  visible at call sites: Update Auth rotates URL-wide on purpose,
  destructive and typed writes address exactly one entry id.
- **Graphs find fan-out; function bodies kill false symmetries.** Several
  first-pass findings ("N sites look alike") died on hostile re-read:
  "could be one helper" is not "should be one helper".
- **A re-export facade pays fake rent to its own re-exports.** After killing
  a facade, re-check the true caller counts.
- **A census TEST_ONLY flag is un-export hygiene, not a structure finding.**
  A function with four in-file production callers pays rent; only its
  export keyword is test-bought.
- **A grep proves the words are gone, not the behavior.** Dead branches
  hide in copies that carry none of the grepped words; verify by reading.
- **A reviewer agent's report is itself a hypothesis.** One published
  "tool defect" finding was a tab-rendering misread the executing session
  rejected by reading raw bytes. Verify every published claim, including
  the reviewer's roast of the tooling.
- **Out of scope by ruling:** auto-merging same-connection registry entries
  (user data decision), collapsing the dual read, hiding the selector split.
- **`personality/promptReplacer.ts` resolves the bundled `prompt-replacements/`
  directory module-relative**, so moving the file changes the resolution depth.
  The one fact that outlived the layout list it came from, which is why it is
  here and that list is not.

## Pre-emptively waived (do not re-propose)

Candidates killed before they became findings, per the standing doctrine and
the reverse-law census (measured code doubles judged NOT worth a function):

| Candidate | Killed because |
|---|---|
| `buildModelInfo` 8-param soup | signature hygiene, not a graph edge; note only |
| Merge the two longest-match implementations | trust asymmetry: `longestListMatch` consumes hostile input, `findPresetForModel` trusted |
| Merge the three preset fetch helpers | genuinely different contracts (deadline / size-capped / retry) |
| Server-side patch store API for servers | P7-1 waiver; prompt-scoped RMWs a generic helper cannot own |
| Header-merge helper | identical to waived P7-7, not double-counted |
| Collapse all `/v1/models` fetchers | diagnostics' independent transports ARE the product; only the display/lookup subset shares `listServerModels` |
| Logger redaction | standing repo key policy, not a finding, do not surface |
| sessionManager staleness rule | none exists, nothing to deduplicate |
| `fetchJsonRaw` vs the probe closure in `listServerModels` | documented retry-vs-fast-fail asymmetry; `ServerProbeError` carries the numeric status the auth classifier needs, `fetchWithRetry` cannot |
| Arg-extraction preamble in commands (x4 sites) | 1-2 lines of idiom sitting on the by-id/URL selector split; a union-typed helper would be larger than what it kills |
| Four context-window error throws in the resolver | backend-specific user advice; templating them flattens the diagnostic |
| OpenRouter URL composer | `buildEndpoint` already IS the composer, every endpoint join goes through it |
| 401/403 classification prose | single classifier (testAndRefresh); the webview badge only logs and hides |
| Webview escaper duplicated per webview | cross-webview self-containment, 2 lines |
| `err instanceof Error ? ... : String(err)` (~45 sites) | one-line idiom; `describeError` adoption is selective hygiene for user-visible copy, not a reverse-law unit |
| Dual KEYS list + envelope mirror in gen-preset-index | the mjs import wall; both mirrored halves are pinned by tests that check the mirror itself |
| `gen-preset-index.d.mts` | type seam for its single typed importer, pays its rent |
| `consumeStream` 11-positional call site | same precedent as the waived 8-param note above: signature hygiene, not a graph edge |
| `checkDns`/`checkTcp` absorbs | parallel-branch fan-in with a uniform envelope, not a chain |
| `parseOpenRouterBranchInput` absorb | absorbing it would export a 54-line private parser across the module wall: net loss |

## Pass 2: the rent census

Pass 1 asks "does this node serve the Intent". Pass 2 asks "does this node
deserve its own name": every function/module/file must be genuinely large
(per-case, phases/branches, no line quota) or have >= 2 production callers.
Tests are not customers. Method rule 5 carries the law. Every capital claim
gets re-verified against code before being published here (a census verdict
REJECTION was upheld this pass: `resolveServerEntry` has 3 internal callers,
pays rent, stays).

### Doctrine collision: tests vs structure (resolved)

The law said tests do not count as callers; the test doctrine said the
wire-format tripwire crew is sacred. Ruling: **code structure wins.**
Absorption proceeds; the affected tests either (a) test the larger surviving
function from several angles, or (b) are replaced by reading-and-reasoning
code review. No structure is sacrificed for test ceremony.

### Tooling: the census is a command

Four npm scripts, all read-only, all safe to run anytime:

- `npm run dep:check` - dependency-cruiser gates at FILE level, split in two
  cruises because one graph cannot tell two truths at once:
  `.dependency-cruiser.cjs` cruises post-compilation edges (runtime truth:
  `no-circular` must not count `import type` edges - the config.ts <->
  serverRegistry.ts cycle is a phantom that vanishes in `out/`), plus
  `types-ts-stays-pure`, `state-layer-no-ui-or-commands` (P5-2 exception
  encoded there, dies with the finding; P5-8 proposes closing the
  `backends/` hole), `provider-no-ui`.
  `.dependency-cruiser.consumers.cjs` cruises pre-compilation edges:
  a type-only importer IS a consumer when the question is "does anything
  read me" (`no-orphans`). Both currently clean.
- `npm run dep:graph` - writes `temp/dependency-graph.md`, a Mermaid
  rendering of the runtime module graph (same edges the gate checks).
- `npm run rent` - `scripts/rent-census.mjs`, the pass-2 law on the
  TypeScript compiler API. For every module-level function/class/iface/type
  in src + test helpers it prints: size, distinct production caller modules,
  test files, in-file callers, and a flag:
  `DEAD`/`CONTRACT_DEAD` (zero refs), `TEST_ONLY` (exported, tests are the
  only customer - un-export or delete), `ABSORB_SMALL` (one prod call site,
  small), `INTERNAL_SINGLE` (private, one in-file caller), `CONTRACT_*`
  (interfaces/error classes are NAMED not called; single external namer is
  normal), `BIG_SINGLE` (one caller, sizeable: per-case human verdict),
  `REUSED` (pays rent). Plus: `PASS_THROUGH_FILE` (re-export facades),
  same-file collapse chains, and a naive hint pass for `resources/*.js` /
  `scripts/*.mjs`. `--tsv` for machine diff, `--max-small=N` only moves the
  ABSORB_SMALL highlight knob (not a keep-threshold), `--fail-on=dead` is
  wired into `npm run build`: dead named things fail packaging.
- `npm run cluster` - `scripts/cluster-census.mjs`, **pass 3: does each
  function live in the right file?** rent asks "should this function exist",
  dep:check asks "may this file import that"; nothing asked placement until
  now. Builds the function call graph (TypeScript compiler API, production
  `src/**` only - tests are not customers, doctrine), attributes nodes to
  files, patches the two blind spots the call graph cannot see (webview
  message-type pairs to `resources/*.js` pseudo-nodes, weight 0.5; shared
  import symbols, weight 0.25, hub symbols above `--hub=15` skipped so
  wire-types cannot fake a merge-everything attractor), then prints:
  `MOVE_GAIN` (a function whose call weight points mostly at ONE other file,
  `--min-share=0.6`/`--min-weight=2`, gated on >= 1 real call edge toward the
  target so patches alone cannot nominate trivia; `extFiles=1` + `home 0` is
  the strong move signal, `extFiles>=2` with no home use is usually an honest
  module API), `SCC_CROSS` (function-level cycles spanning files - the
  ping-pong a clean file DAG hides), `MODULARITY` (Q of the current file
  partition vs a deterministic greedy reference - diagnostic smoke alarm,
  never a refactoring plan), `CONDUCTANCE` (cut/volume per file; a
  conversation-starter - leaf/registry/library files are cut-heavy BY
  DESIGN). Determinism: sorted traversals, alphabetical tie-breaks, same
  bytes in equals same report out (`--tsv` diffs, run twice to prove it).
  The graph is evidence, not law: every candidate gets the pass-1 Intent
  test and the pass-2 rent test before it earns a move, and class members
  nominated by their callers are read as API-surface notes, not move orders.
  **TOOLS exception (user ruling 2026-09-04):** a common-helpers file is a
  legitimate shape - helpers consumed everywhere and rarely calling each
  other are a TOOLBOX, not a misplaced cluster. The exemption is earned
  mechanically, never claimed: `src/shared/` only (the declared toolbox
  directory — dissolved by the 2026-10-04 `vscode/` relocation; the exemption
  stays law should a declared toolbox ever return), stateless (no top-level `let`/`var`), loosely self-coupled
  (internal call edges <= function count), and >= 4 distinct consumer
  files. Qualified files print `[TOOLS]`, their conductance is annotated
  not nagged, and a MOVE_GAIN on one of their helpers with >= 2 consumers
  is skipped (generality proven, helper stays). A single-consumer helper
  in a toolbox stays NOMINATED: a machine can disprove laziness but can
  never prove a helper is general, so that ruling stays human. Shared
  files that FAIL the shape test (module state, dense internals) are
  printed as `[not yet]` - they are domain modules in toolbox clothing,
  and the profile refuses to launder them (sessionManager, live example:
  state + 40 internal edges + 3 consumers = proper cohesive module, not
  a toolbox, and it needs no exemption because its conductance is already
  low).

Census policy: names matching `register*`/`ensure*` whose sole production
caller is the `extension.ts` activation block are command/lifecycle WIRING -
the command table IS their product. ENTRY-class rent, never absorb-bait;
the census prints them as single-callers, reviewers must know the exemption.

Workflow ruling: before executing any amputation unit, regenerate the
census (`--tsv`) and mechanically confirm the unit's caller claims against
the table instead of trusting memory or this document, and diff the census
afterward. The census is also the amputation tripwire: if an absorbed
function had a live organ, `npm run compile` screams.

**Census caveat, permanent**: rent's `prod:N` counts distinct caller
MODULES, not call sites (`normalizeModelEntry` prints `prod:1` while
having four call sites in `configStore.ts`), so recount sites by hand
before absorbing an `ABSORB_SMALL` target. Also never trust a search index
over actual bytes on disk.

## Open queue (pending user rulings)

No open queue. Executed history from Pass 3 and Rounds 7-10 lives in git
history (per the live-ledger rule); standing rulings and permanent waivers
stay below so future reviews do not re-file them.

### Standing waivers from Rounds 7-10 (do not re-propose)

- **Never-enabled compiler flags**: `noUncheckedIndexedAccess` and
  `exactOptionalPropertyTypes` were deliberately skipped (~135 defensive
  casts violating the no-unnecessary-guards doctrine).
- **Accepted behavior ruling (`P2-5`)**: `everStreamed` counts `hadReasoning`
  so a thinking block the user watched suppresses "the model returned no
  output", while `shouldRetry` still nudges reasoning-only stops.
- **Module-boundary & state-guarding waivers**: `autoConfigureOpenRouterModel`
  (owns `@throws OpenRouterCatalogUnavailable`), `resolveOpenRouterRuntimeLimits`
  (encodes load-order rule), `fetchVllmModelInfo`, `toSelectorEndpoint` /
  `toListPrice` / `perMillion` (shared wire utility; moving view vocabulary
  into vendor pollutes it), `fetchOpenRouterAccount`/`fetchOpenRouterCredits`,
  `refreshEngineHeaders`/`updateDeepDiveTitle`/`clearPersonalityCache`/
  `mergePresetWithUserConfig`/`loadPersonalityMeta` (guard module-private
  state), `usageStore` getters, `FileLogger#isActive`, `isVersionAtLeast`,
  `DashboardDndController`, `migratePersonalityPathRefs`, `register*` ENTRY
  wiring, `formatMigrationPreview` (parked), and the `auth` test-seam crew
  (`isModelNotInRuntimeError`, `isRetriableFetchError`, `isAuthError`,
  `ensureServerEntry`, `runOpenRouterAddFlow`, `userDataRootFromGlobalStorage`,
  `resolveWorkspaceFolders` — re-check membership whenever a flow's test dies).

## Settled rulings (single source of truth for standing decisions)

Finding IDs are `P<path>-<n>`; cluster labels are single letters A-F. These
rulings were each re-verified against current bytes this pass. The numbers
point at the retired per-path sections, so treat an id as a citation handle
into git history: the row itself carries the finding in one line, and the
decision stands on that line alone.

| ID | Finding | Decision |
|----|---------|----------|
| P7-1 | No server patch/replace store helpers, ~10 ad-hoc RMW sites | **waived** (false symmetry with patchModelConfig; 1-line map/filter/append families; a helper cannot own the post-prompt re-read) |
| P7-2 | Resolver alias chain + dead `getConfig` context param | **waived** (4-line adapter, 7 dutiful callers, signature churn for nothing; the context param was deleted outright by now - Round 10 doc-rot fix) |
| P7-3 / P1-3 | config.ts mixes state with request math (~960 lines) | **defer** (file-size, not graph complexity; each math export has 1 customer) |
| P7-4 | `toPublicModelConfig` casts back deleted legacy keys | **keep as-is** (2 real call sites, trust boundary against hand-edited settings.json) |
| P7-5 | deep-dive bypasses `firstEntryById` | **waived** (`.find` IS first-wins; the helper is for iteration) |
| P7-6 | deep-dive hand-rolls `resolveServer` | optional 4-line cleanup, not a unit |
| P7-7 / P8-3 | auth-merge sandwich duplicated x2 | **waived** (~5 lines; the helper would be larger) |
| P5-1 | Output-length offer UI (244 lines) heavier than the forced migration | **keep** (user ruling: the optional-migration offer IS the contract) |
| P5-2 | activation reads `commands/presets` | **keep / defer** (contingent deletion died with the P5-1 keep; dep-cruiser exception encoded) |
| P5-3 | triple junk-URL guard in migration planner | **waived** (3 distinct skip reasons, one-shot planner) |
| P5-4 | entry build + backfill duplicated in planner | **waived** (not the same rule: OR default vs first-defined-wins) |
| P5-6 | dedupe block inline in activate() | **waived** (~19 code lines, one caller, ordering comment is local) |
| P2-1 | `messageConverter.ts` holds three concerns (477 lines) | **defer / hygiene** (no graph edge; correction: three, not four - the image handling is inline in the converter and the transport predicate lives in the orchestrator) |
| P2-2 | multiple inactivity timers on the stream path | **waived** (three distinct phases: initial response, headers/body sniff window, body idle; one budget each) |
| P2-3 | `VllmClient.chatCompletionStream` pass-through | **waived** (keeps ProviderClient stable; the bigger spine question is parked as U10) |
| P3-1 | multiple retry shapes in one loop | **waived** (Intent: empty nudge, vLLM colon continuation, and identical replay for an early server error are phase-specific recovery shapes) |
| P3-2 | in-place mutation of `openaiMessages` | **waived** (documented, cheaper than clone) |
| P4-1 | three-tier tool-arg parse | **waived** (Intent) |
| P4-2 | accumulation vs repair in different files | **waived** (parser stays vscode-free, verified) |
| P14-1 | usage keyed by URL vs engines keyed by entry id | **RULED: document** (usage follows the box, not the credential; verbatim in the `usageStore.ts` header) |
| P16-5 | claim that `formatPerMillionUsd`'s comment lies | **REJECTED** (comment misattribution: the quoted sentence belongs to `formatUsdRate`, which the dashboard does call; the missing /1M suffix is deliberate, the row label carries "(1M)") |
| P18-1 | live-DB write + CHAT_KEYS snapshot fragility | **info, accepted by design** |
| P19-1 | remote vs bundled stripper strictness delta | **waived** (remote input is the hostile side; asymmetry is the point) |
| P13-1 | OpenRouter pin/suffix copy sites | **waived** (recount: 3 sites, not 4; the composer is already shared and pinning kills any-endpoint honesty) |
| removeServer refuse x2 | pre- vs post-confirm refuse copy | **waived** (deliberately different messages: "still used... Remove those models first" vs "now used... Removal cancelled" - unifying them would erase which race was caught) |
| U10 / PF-4 | VllmClient spine wrappers | **closed as keep** (the wrappers are one-liners, and the provider-level DI seam `dependencies?.client` already carries the tests; killing the class would strand the config-cache pair for zero graph gain) |
| Style | em dash in user-visible strings | **ruled and executed in full** (2026-09-04 completion): no `—` anywhere a human reads - UI toasts, error copy, diagnostics, quick-picks, validation warnings, tooltips, webviews, settings.json writes, dashboard placeholder glyphs (the earlier typography exemption is revoked), AND the shipped text corpus: README, CHANGELOG, `docs/**`, `package.json` descriptions, `model-configs/` README and `notes` (they render in the add consent dialog), and personality `description` fields (they render in the quick pick). The `messageConverter` status-text parse cuts on ` - ` in lockstep with `fetchRetry`'s status line; exemptions: source comments, en dashes in numeric ranges (`0.0-2.0` family), the `configSchemaTool` LLM prompt, and personality `replace` bodies (model-facing prompt text, same family, ruled 2026-09-04) |
| (struck) | "modelLabel x3" dedup candidate | **struck** - no such function or variable exists anywhere; all hits were a reused parameter name in `dashboard.ts`. Ledger phantoms die here |
| (struck) | P17-1 twin-predicate sub-claim | **struck this pass** - the two probes use different primitives; only the 3-join getter survives |
| Rails coverage | `npm run rent` and `npm run dep:check` never look at `dsh/**` | **known blind spot, ruled 2026-12-14** - the typed census builds its program from `src/` and the test helpers and adds only a naive same-file pass over `resources/*.js` and `scripts/*.mjs`, and dependency-cruiser cruises `src`, so nothing reads `dsh/plugin/**`: a dead export or an unsettable config knob there survives a green `npm run build` and a structural review of that tree must read it by hand. Done that day on `copilot-instructions.js`: two unreachable config reads, two exports with no importer, and one threaded parameter removed |
| Harness mirror | 33-line `splitGlobs` filed as over-engineering (quote tracking for a shape nobody writes) | **REJECTED as filed, corrected instead** - upstream `splitGlobAware` tracks `{}` and `[]` and no quotes, so brace awareness is required parity, not padding; the real defects were the invented quote tracking and the missing bracket tracking, a divergence in both directions. Now a verbatim port with a test that fails if it drifts back toward cleverness. For the mirror, upstream's code is the contract, not the docs' pattern table |
| (struck) | `dedupeKey` / `makeDedupeKey` reported as a field removed from `copilot-instructions.js` mid-session | **struck** - never in any commit (`git log -S dedupeKey` empty); the claim was recalled from what such a plugin usually holds, not read from the bytes |
| (struck) | `source.links` reported as unread metadata in the same plugin | **struck** - no such field exists in the file. `source.form` did, and `source.form` has exactly one runtime reader, `dsh-agent-loop`, gated on `kind === 'runtime-context'`, so it was unread for our kind and is deleted (owner ruling 2026-12-14: an unread field is a stale field) |

