# Retry and stream recovery: own each failure once

**Plan, 2026-12-22. Nothing here is implemented.** It turns the comparison with DSH and other harnesses into a small program for our shared core. Current behavior is in [auto-continue.md](auto-continue.md). The governing simplicity rule is in [AGENTS.md](../AGENTS.md): do not shadow an upstream mechanism without a concrete reason.

**Traced against the certified `0.3.0-rc.4` pin, 2026-12-23.** Every claim below names the file that decides it. One premise of the 2026-12-22 draft was wrong, in the direction that made the overlap look smaller than it is, and two things this plan asked to build already exist upstream (see "Already built, do not rebuild").

## What already earns its place

Our core does things generic harness retry cannot:

- On vLLM, a visible answer ending in `:` continues the same assistant message with `continue_final_message` and `add_generation_prompt: false`. The user keeps the partial answer; the next model turn returns only missing tokens.
- An empty `finish_reason: stop`, including reasoning followed by no answer, gets an empty assistant prefill that nudges the chat template to answer.
- An error embedded after HTTP 200 is distinguished from malformed SSE framing. Without committed output, Copilot can replay the request.
- Recovery reads what was actually delivered as content, tool call, thinking block, or plain-text reasoning. It never regenerates a visible answer or finalized tool call merely because a transient retry might work.
- The same core serves Copilot and DSH's `vllmc` route. Titles and compaction go through it too; DSH's agent-step retry does not cover those calls.

Those are protocol-aware repairs for local model servers. They stay.

## The ladder already has a declared future owner

`unifiedmixers/gateway` builds these three shapes today, in Rust, as its retry ladder: replay of a mid-stream error with nothing forwarded, the empty-response nudge, and the vLLM colon continuation, with held terminators so the client sees one continuous answer, choice-aware, budgeted by the same per-model `autoContinueRetries` (`gateway/docs/plan.md` § The retry ladder, `docs/manual.md` § Chat transport, guards `retry_nudge_re_asks_a_silent_stop…` and `retry_colon_continuation_extends_and_sets_the_vllm_options`). `gateway/docs/proposed_api.md` § 2 states the destination: repair and recovery retries belong to the gateway, and the same document has the DSH adapter calling umixer directly with model traffic no longer passing through this extension.

That boundary is law in both repos, and it decides what may be built here:

- **No new ladder features in the extension core.** The gateway's transition table is the same behaviour with a real e2e suite behind it, and the gateway treats this repo's `src/core` as its behavior spec through `npm run parity:export` (`test/parityFixtures.test.ts`, 11 request and stream scenarios, consumed by `differential_wire_and_retry_requests_match_extension_scenarios`). A core change that moves when we replay or nudge is a cross-repo change: the new internal switch must default to core-owned, so the exported fixtures keep their current shape.
- **No work toward connecting the two.** The gateway's standing ruling 2026-10 is that this extension never connects to it, because stacked inference cores rewrite prompts twice and retry twice. Nothing in this plan assumes a connection.
- **The gateway will never absorb transient patience, so that part is permanently ours.** It retries no transport death, no timeout, and no 429: a transport failure answers `502` immediately, cached for one second so a dashboard cannot hammer a restarting backend, and its rule is "the caller's patience decides" (`docs/manual.md` § Chat transport, `AGENTS.md` § Deployment: no upstream timeout at all). When model traffic one day reaches the harness through it, DSH is still the only layer that waits for a 5-second load-shed. So transferring generic transient ownership to DSH is the one part of this plan that survives the migration intact, and it is also the smallest.

## The problem

DSH ships an agent-step retry plugin, and it is mounted in our composition: `- id: llm-retry` is an unconditional row of `@deepseek-ai/dsh-base/cordis.patch.yml`, our overlay removes nothing there, and `dsh/plugin/adapter.js` overrides no `providerRetryPolicy`, so the `vllmc` route carries upstream's default. That default is `normal` mode, `maxRetries: 5`, retryable `{EMPTY_RESPONSE, INVALID_TOOL_ARGUMENTS, RATE_LIMIT, SERVER, TIMEOUT, TRANSPORT}`, backoff 500 ms to 10 s with 0.1 jitter (`dsh-llm/src/retry-policy.ts:15`).

Our failures reach it. `adapter.js` reports a failure by throwing; `LlmRuntime` converts one adapter throw into the stream protocol's terminal outcome (`adapterFailureChunk`, `dsh-llm/src/index.ts:1120`, `:1183`), the loop treats an `error` finish as a request failure and dispatches `agent/request-error` (`dsh-agent-loop/src/agent.ts:525`), and `dsh-llm-retry` reruns the step under the route policy.

The traced result is two opposite defects on one code path, and Stage 0 turns each figure into a counter instead of a paragraph:

- **A persistent 429 gets six times the patience anyone chose.** `fetchWithRetry` makes 2 requests (`MAX_ATTEMPTS = 2`, `fetchRetry.ts:79`), and a pre-response throw leaves the core's attempt loop untouched because that loop retries only messages prefixed `Server error (mid-stream)` (`execute.ts:368`). The adapter's regex matches `429` in the status line and returns `RATE_LIMIT` (`adapter.js:145`), which is in the default retryable set, so DSH runs the step 6 times: **up to 12 provider requests** for a turn step that the user configured as "retry once".
- **A 500, a timeout, or a refused connection gets no recovery at all.** The same regex has no rule for them, so `mapError` returns its fallback code `REQUEST_FAILED` (`adapter.js:140`). That string is not a member of `LLM_FAILURE_CODES` (`dsh-llm/src/error.ts:17`), not in the default retryable set, and not in the codes the web client offers a retry action for (`dsh-client-ui-conversation` README: the affordance list is `RATE_LIMIT`, `SERVER`, `TIMEOUT`, `TRANSPORT`, `EMPTY_RESPONSE`, `STREAM_CLOSED`, `INVALID_TOOL_ARGUMENTS`). We invented a code, plain JS typed it past the constructor's check, and every honest transient failure arrives wearing a label no layer in the harness can read. One vLLM worker restart ends the turn permanently.
- Core retries live only in memory and write ordinary log lines. DSH retries are durable session events. The user cannot tell which layer spent the extra request.

The taxonomy defect is cheaper than the ownership question and independent of it: a wrong code is wrong whichever layer owns the retry. It is not a drive-by fix, because emitting `SERVER` where we emit `REQUEST_FAILED` switches DSH retrying *on* for five failure classes, so it lands in the same change as the ownership switch and never before it.

OpenCode, Codex, Claude Code, and Gemini CLI all retry too. Their useful lesson is not a larger retry count. It is clear ownership, structured failure facts, visible attempts, and refusing to replay unsafe work.

## Target ownership

One behavior owns each failure class for one call. This is an internal caller contract, not another user setting.

| Failure or recovery | Copilot and auxiliary calls | DSH main agent-loop call |
| --- | --- | --- |
| Rate limit, overloaded server, 5xx, timeout, or transport failure before a response | Core's bounded generic retry, because Copilot provides no equivalent here | DSH owns scheduling and backoff |
| Error embedded after HTTP 200 before any output committed | Core's immediate same-request replay | Adapter reports the typed failure; DSH owns retry |
| Empty stop after reasoning or no output | Core's prefill nudge, using `autoContinueRetries` | Core's prefill nudge only; DSH does not add `EMPTY_RESPONSE` retries underneath it |
| Visible vLLM answer ends in `:` | Core continuation; the completed turn is reported normally | Core continuation; the completed turn is reported normally |
| Answer text, reasoning, or tool call already visible | No replay | No DSH retry for that failure |
| Invalid tool arguments | Existing Copilot-compatible repair in the Copilot consumer | No local JSON repair in the adapter; DSH owns `INVALID_TOOL_ARGUMENTS` retry |
| Authentication, quota exhaustion, content filter, unsupported request | Terminal | Terminal unless a provider-specific policy explicitly says otherwise |

Auxiliary calls stay on the core path because DSH's retry plugin runs only at agent-step boundaries. Raw `ctx.llm.stream()` consumers do not receive its retries.

For the `vllmc` provider, the adapter advertises a normal DSH retry policy with the upstream retry limits and backoff, restricted to the classes DSH owns: `RATE_LIMIT`, `SERVER`, `TIMEOUT`, `TRANSPORT`, and `INVALID_TOOL_ARGUMENTS`. It excludes `EMPTY_RESPONSE`, which our nudge owns. We add no retry settings page, no alternate counts, and no custom backoff.

## Already built, do not rebuild

Two pieces this plan asked for are upstream seams we can read today:

- **The typed landing pad exists.** `LlmErrorOptions` accepts `status`, `providerRetryAfterMs`, `requestId`, and `cause`, validates each, and freezes them into `LlmError.failure` (`dsh-llm/src/index.ts:84`). Stage 1 is a mapping job from our transport into those four fields, not an error ontology, and it needs no DSH change.
- **The caller marker exists.** `GenerateOptions.purpose` names an auxiliary call (`compaction`, `session-title`, `timeline-report`, each declared by its producer), and the agent loop deliberately omits it while stamping `sessionId` (`dsh-llm/src/types.ts:595`). `adapter.js:211` already branches on it to pick an auxiliary model. So the internal switch of the next section is `options.purpose === undefined`, and DSH's own retries re-enter `stream()` with the same options, so the answer is stable across an entire step.

## One internal switch, for a concrete reason

The core needs to know whether its caller will own generic transient retry. The adapter sets it from `options.purpose === undefined`, the marker above. Everything else, including Copilot and auxiliary calls, keeps today's core behavior.

This is the only new internal choice. It exists to stop two layers from retrying the same network failure. It does not expose tuning to users and it does not move vLLM continuation into DSH.

Conceptually the core receives two pieces of caller policy:

- Whether generic transient recovery is core-owned or caller-owned.
- The existing per-model `autoContinueRetries` budget for protocol-aware repairs: prefill nudge and colon continuation.

The exact option name is an implementation detail. The invariant is not: when the caller owns generic retry, the core performs no hidden request-level retry before returning the failure.

## Carry facts, not sentence fragments

The transport must emit failures the adapter can classify without reading prose. This is the typed-error work already identified in [feature-ideas.md](feature-ideas.md), narrowed to what the four `LlmErrorOptions` fields and one code can carry:

- Failure class, which selects the `LlmError` code: HTTP status → `SERVER` for 5xx, `RATE_LIMIT` for 429, `HTTP_<status>` for anything else; connection failure → `TRANSPORT`; deadline → `TIMEOUT`; abort → `ABORTED`.
- HTTP status, into `status`.
- Provider `Retry-After`, into `providerRetryAfterMs`, which also buys patience we lack today: `fetchWithRetry` throws immediately when a server asks for more than 10 s (`MAX_RETRY_AFTER_MS`, `fetchRetry.ts:11`), while the DSH policy waits up to 10 s between attempts, five times.
- Request ID when supplied, into `requestId`.
- Delivery state, kept inside our own decision rather than shipped: whether anything was committed decides the no-replay rule below, and the core already knows it (`outcome.hadContent`, `hadToolCalls`, `hadVisibleReasoning`).

Two facts from the earlier draft are cut. Transport codes (`ECONNRESET`, `ENOTFOUND`) earn no field, because no caller in either consumer decides differently on `ENOTFOUND` than on `TRANSPORT`. Billing certainty earns none either: the adapter already writes one outbox record per core attempt that ended with usage (`adapter.js:336`), so a retried attempt is already metered at the layer that bills it.

The adapter maps these facts once into DSH `LlmError` codes and retry metadata. It stops matching `401`, `429`, `rate limit`, and `mid-stream` against `error.message`. The core's existing Copilot error presentation remains a consumer of the same facts rather than the source of truth.

Do not build a universal error ontology. Add fields only where a caller makes a different decision because of them.

## Work in small stages

### Stage 0: pin today's behavior

Before changing retry ownership, pin the seams being moved. The reasoning above is a hypothesis until a rail counts the sockets.

- **Measure the 12.** Two routes to the number, and the cheap one already exists. The owner's production gateway fronts the harness traffic today, and it records one `attempts[]` entry per dispatched upstream attempt with status, duration, and `retryReason` (`gateway/docs/plan.md` § Capture files), so one `usage.jsonl` or capture line from a rate-limited period on that box settles the count with no new machinery. Failing that, extend the boot rail's scripted turn (`scripts/harness/step2-boot-check.mjs` already drives a scripted tool-call turn against a loopback engine) with a request-counting model backend that answers 429 forever and assert the provider request count for one turn step. Expected today, by reading: 12. Anything else is a correction to this document, in the same commit. Note what the gateway's own ladder does not absorb: it retries no transport death, no timeout, and no 429, so a 429 reaching it is still answered and the stacking happens above it.
- **Pin the dead classes.** The same rail answering 500, then a connection refusal, must show one DSH attempt and a terminal turn, because the code is `REQUEST_FAILED`. Stage 0 pins that dead behavior green, because a pin that lies about today tells you nothing about tomorrow; Stage 2 inverts the expectation in the same commit as the fix.
- **Correct one premise of the 2026-12-22 draft: DSH does not recover an empty response today.** An exhausted nudge ends in `finish {kind:'stop'}` (`adapter.js:422`), never an error, so `EMPTY_RESPONSE` never reaches the loop. Stage 2 must keep it that way; the day we map an exhausted nudge to `EMPTY_RESPONSE`, the default policy retries it five times and the turn replays an empty assistant message.
- Copilot still performs empty-prefill, colon continuation, and pre-output mid-stream replay (extend `test/consumeStream.test.ts`, which already drives `attemptRestart` at `maxRetries: 1`).
- The Copilot tool consumer still repairs complete malformed JSON and truncated argument JSON, and the DSH adapter still forwards raw arguments (`test/harness/adapter.test.js`, which already owns the `attemptRestart` contract at `:528`).
- Titles and compaction still recover through the core when the agent loop does not wrap them: assert `purpose` is set on those calls, since that same value becomes the Stage 2 switch.

No behavior changes in this stage. Gate: `npm test`, then `npm run harness:boot-check`.

### Stage 1: facts on the existing errors, codes unchanged

Deliberately smaller than the 2026-12-22 draft. The two throw sites in `fetchRetry.ts` (`:186`, `:203`) and the mid-stream throw in `chatTransport.ts` attach the facts as fields on one `Error` subclass: `status`, `retryAfterMs`, `requestId`, `transportCode`. The `message` stays byte-identical, because the Copilot consumer presents that text and `messageConverter.ts` already reasons about a truncated embedded body.

Nothing else moves. `execute.ts` needs no new error model: on the paths that matter here it rethrows what it caught, and the fields ride the same object the adapter catches. No shared error ontology is designed, in either direction: the gateway builds its own closed `ErrorKind` in `wire.rs`, the two repos share no code, and a taxonomy invented here would be re-derived in Rust the day the harness points at it.

`mapError` keeps returning today's codes in this stage, deliberately. Fixing the codes here would hand five failure classes to DSH's *default* policy before we have chosen a policy of our own, and a stage whose behavior change nobody scheduled is how a release gets a mystery. Facts arrive, nothing reads them yet, counts stay exactly as Stage 0 measured them.

Gate: `npm test` (extend `test/fetchRetry.test.ts` to assert the fields, not the phrasing), `npm run harness:boot-check` with its new counters unmoved, and `npm run parity:export` producing a byte-identical manifest.

### Stage 2: transfer generic DSH retry ownership, with the codes

Four edits, one change:

1. `adapter.js` `mapError` reads the Stage 1 fields instead of the message: `SERVER` for 5xx, `RATE_LIMIT` for 429, `TRANSPORT` for a connection failure, `TIMEOUT` for a deadline, `HTTP_<status>` otherwise, plus `status`, `providerRetryAfterMs`, and `requestId`. `REQUEST_FAILED` dies; `UNKNOWN` is the fallback if one is genuinely needed.
2. `adapter.js` overrides `providerRetryPolicy()` with `normal`, upstream's own limits, and `retryableCodes` = `RATE_LIMIT`, `SERVER`, `TIMEOUT`, `TRANSPORT`, `INVALID_TOOL_ARGUMENTS`. `EMPTY_RESPONSE` stays out by design, per the Stage 0 premise.
3. The core gains the caller-owned switch (`options.purpose === undefined` from the adapter), and on that path makes no pre-response generic retry: `fetchWithRetry` sends one request and returns the typed failure.
4. Gate the mid-stream replay, one extra condition on the retry test that already exists at `execute.ts:368`, not a new knob. `execute.ts` feeds `maxRetries` to three repairs at once: the nudge, the colon continuation, and replay of a mid-stream error with nothing forwarded. The first two are the ladder's protocol shapes and they are exactly what the gateway reimplemented, so they keep reading `autoContinueRetries` on both consumers. The third is "the socket died, ask again", which DSH now owns with backoff and a durable event, so on the caller-owned path it rethrows instead of replaying. No new setting, no second budget field, and no change to the Copilot path: the switch defaults to core-owned, which is also what keeps `npm run parity:export` and the gateway's differential reading the same behavior as today.

Expected provider counts on a DSH agent-loop step, to be asserted by the Stage 0 rail rather than argued: persistent 429 goes from 12 to 6; a 500 or a refused connection goes from "2 then permanently dead" to 6; an exhausted nudge stays at `autoContinueRetries + 1` and schedules no DSH retry.

Do not add a compatibility mode for old counts. This is unreleased internal behavior, not a user contract. The user-facing per-model `autoContinueRetries` remains and continues to govern vLLM protocol repairs. Gate: `npm test` plus `npm run harness:boot-check`, where the counters are the proof, and `npm run build` before any release that carries this.

### Stage 3: make attempts legible

DSH already displays and records its own retries. The per-attempt half of our accounting is already true: `adapter.js:336` writes one outbox record for every core attempt that ended with usage, and a DSH retry re-enters `stream()` through the same code, so a retried step bills its attempts without new machinery. What remains is attribution, not accounting. Core-owned attempts need truthful reporting in our surfaces:

- Each actual provider request remains billable and visible to the usage ledger when its result is known.
- Post-stream diagnostics report core attempts after exhaustion, as they do now, and do not attribute DSH retries to core.
- A retry failure that occurred after a provider may have billed but before usage was reported is marked uncertain rather than recorded as zero cost.
- No new dashboard is required. Existing logs, attempt counts, and DSH retry events are enough until a user-facing need is measured.

### Stage 4: evidence-gated improvements only

Consider these separately and only with observed failures:

- More patient or adaptive core backoff for Copilot when the host offers no retry. On the harness path this question is answered: DSH owns the waiting and shows it.
- A different DSH policy for a specific model provider when its documented behavior requires it.
- Guarding automatic repair of truncated tool JSON when the target tool mutates files or state.

Anything touching the three ladder shapes is a gateway proposal, not an extension change, and belongs in `unifiedmixers/gateway/docs/plan.md` beside its transition table. Do not pre-build those controls here.

## Acceptance criteria

The first three stages are complete when all of the following are true:

- A persistent 429 on a DSH main call causes exactly the requests allowed by the advertised DSH policy. The core adds none.
- A 5xx, timeout, or pre-header connection failure on that path reaches DSH with the matching structured code and is retried there. Retry-After is preserved subject to DSH policy.
- A DSH retry is visible in the session and each billable attempt is accounted for without double counting.
- Empty response recovery is owned by the core nudge. When its budget is exhausted, DSH does not restart it as `EMPTY_RESPONSE`.
- Colon continuation remains a single successful core flow and never schedules a DSH retry for a completed continuation.
- No retry occurs after visible answer text, visible reasoning, or a finalized tool call. DSH-affecting tests include a tool-call history canary because duplicate tool execution is worse than a failed turn.
- Copilot's behavior and per-model `autoContinueRetries` meaning are unchanged.
- Auxiliary title and compaction calls retain core recovery because DSH's agent-step retry does not reach them.
- Invalid tool arguments arrive at DSH as invalid arguments, not as locally repaired partial objects. The adapter simply forwards; DSH decides whether to retry.
- The adapter no longer chooses retry eligibility through regular expressions over ordinary-error messages.
- Every code the adapter emits is a member of `LLM_FAILURE_CODES` or of the `HTTP_<status>` shape, so DSH's policy, its durable events, and the web client's retry affordance all recognize it. A test asserts the set of codes we can produce rather than trusting the switch.
- No user-facing retry setting or custom backoff knob is added.

## What this plan deliberately leaves alone

- The three repair shapes of the ladder. The gateway already ships them with an e2e suite and a parity differential that reads our core as its spec; new ladder behavior starts there, and this plan adds nothing to them here.
- DSH's durable backoff, cancellation, and retry-event implementation.
- Our vLLM continuation flags, empty-prefill heuristic, and committed-output guard.
- The Copilot consumer's existing BYOK-compatible JSON repair. Its safety for mutating tools is a separate question; this plan merely refuses to spread it into the harness without evidence.
- Copilot prompt injection, sampling, model modes, provider headers, and usage semantics.
- Unrelated upstream-ownership findings from the audit. The generated patch fence now preserves DSH-written rows, and preset mirroring is accepted architecture debt under [harness.md](harness.md) surface law 26; neither belongs in retry work.
