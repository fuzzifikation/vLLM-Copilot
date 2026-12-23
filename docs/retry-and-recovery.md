# Retry and stream recovery: own each failure once

**Plan, 2026-12-22. Nothing here is implemented.** It turns the comparison with DSH and other harnesses into a small program for our shared core. Current behavior is in [auto-continue.md](auto-continue.md). The governing simplicity rule is in [AGENTS.md](../AGENTS.md): do not shadow an upstream mechanism without a concrete reason.

## What already earns its place

Our core does things generic harness retry cannot:

- On vLLM, a visible answer ending in `:` continues the same assistant message with `continue_final_message` and `add_generation_prompt: false`. The user keeps the partial answer; the next model turn returns only missing tokens.
- An empty `finish_reason: stop`, including reasoning followed by no answer, gets an empty assistant prefill that nudges the chat template to answer.
- An error embedded after HTTP 200 is distinguished from malformed SSE framing. Without committed output, Copilot can replay the request.
- Recovery reads what was actually delivered as content, tool call, thinking block, or plain-text reasoning. It never regenerates a visible answer or finalized tool call merely because a transient retry might work.
- The same core serves Copilot and DSH's `vllmc` route. Titles and compaction go through it too; DSH's agent-step retry does not cover those calls.

Those are protocol-aware repairs for local model servers. They stay.

## The problem

DSH also ships an agent-step retry plugin. Its default policy retries `EMPTY_RESPONSE`, `INVALID_TOOL_ARGUMENTS`, `RATE_LIMIT`, `SERVER`, `TIMEOUT`, and `TRANSPORT` with durable events, jittered exponential backoff, and cancellation. We currently advertise no provider policy, so it applies underneath our own recovery.

The overlap is not deliberate:

- The core retries pre-response 429, 5xx, and network failures once.
- It also retries an early mid-stream error or an empty response according to `autoContinueRetries`.
- The adapter classifies failures with regular expressions. A persistent 429 becomes `RATE_LIMIT`, so DSH retries again. Most 5xx, timeouts, and transport failures become non-retryable `REQUEST_FAILED`, so DSH cannot recover them.
- Core retries live only in memory and write ordinary log lines. DSH retries are durable session events. The user cannot tell which layer spent the extra request.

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

## One internal switch, for a concrete reason

The core needs to know whether its caller will own generic transient retry. The adapter sets that for a DSH agent-loop call from upstream's own agent-loop request marker. Everything else, including Copilot and auxiliary calls, keeps today's core behavior.

This is the only new internal choice. It exists to stop two layers from retrying the same network failure. It does not expose tuning to users and it does not move vLLM continuation into DSH.

Conceptually the core receives two pieces of caller policy:

- Whether generic transient recovery is core-owned or caller-owned.
- The existing per-model `autoContinueRetries` budget for protocol-aware repairs: prefill nudge and colon continuation.

The exact option name is an implementation detail. The invariant is not: when the caller owns generic retry, the core performs no hidden request-level retry before returning the failure.

## Carry facts, not sentence fragments

The transport must emit failures the adapter can classify without reading prose. This is the typed-error work already identified in [feature-ideas.md](feature-ideas.md), narrowed to facts retry needs:

- Failure class: HTTP response, network, timeout, abort, protocol or stream error.
- HTTP status and provider error type when present.
- Transport code such as `ECONNRESET`, `ENOTFOUND`, or an AbortError reason.
- Delivery state: before dispatch, after send before headers, after headers before visible output, or after committed output.
- `retryAfterMs` and request ID when supplied.
- Billing certainty for one-shot calls when the transport can establish it.

The adapter maps these facts once into DSH `LlmError` codes and retry metadata. It stops matching `401`, `429`, `rate limit`, and `mid-stream` against `error.message`. The core's existing Copilot error presentation remains a consumer of the same facts rather than the source of truth.

Do not build a universal error ontology. Add fields only where a caller makes a different decision because of them.

## Work in small stages

### Stage 0: pin today's behavior

Before changing retry ownership, add or extend fake-transport tests for the seams being moved:

- A persistent 429 counts every provider request made by core and DSH. The existing overlap is demonstrated before it is removed.
- Core and DSH each recover an empty response today.
- Copilot still performs empty-prefill, colon continuation, and pre-output mid-stream replay.
- The Copilot tool consumer still repairs complete malformed JSON and truncated argument JSON, and the DSH adapter still forwards raw arguments.
- Titles and compaction still recover through the core when the agent loop does not wrap them.

No behavior changes in this stage.

### Stage 1: typed failure facts through the core boundary

Introduce the minimal transport error representation and preserve it through retry and execution. Translate at the adapter boundary. This stage should leave retry counts unchanged while making classification accurate, including `Retry-After` and connection failures that currently collapse into `REQUEST_FAILED`.

If a failure fact cannot yet be preserved without broad refactoring, keep the existing message path for that field and name the gap. Do not infer a new retry decision from a pattern that only happens to match today.

### Stage 2: transfer generic DSH retry ownership

Add the internal caller-owned switch, set it only for DSH agent-loop calls, and implement `providerRetryPolicy` with the explicit codes above. Remove the overlap in one change with tests proving actual provider-call counts.

Do not add a compatibility mode for old retry counts. This is unreleased internal behavior, not a user contract. The user-facing per-model `autoContinueRetries` remains and continues to govern vLLM protocol repairs.

### Stage 3: make attempts legible

DSH already displays and records its own retries. Core-owned attempts need truthful accounting in our surfaces:

- Each actual provider request remains billable and visible to the usage ledger when its result is known.
- Post-stream diagnostics report core attempts after exhaustion, as they do now, and do not attribute DSH retries to core.
- A retry failure that occurred after a provider may have billed but before usage was reported is marked uncertain rather than recorded as zero cost.
- No new dashboard is required. Existing logs, attempt counts, and DSH retry events are enough until a user-facing need is measured.

### Stage 4: evidence-gated improvements only

Consider these separately and only with observed failures:

- More patient or adaptive core backoff for Copilot when the host offers no retry.
- A different DSH policy for a specific model provider when its documented behavior requires it.
- Guarding automatic repair of truncated tool JSON when the target tool mutates files or state.

Do not pre-build those controls.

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
- No user-facing retry setting or custom backoff knob is added.

## What this plan deliberately leaves alone

- DSH's durable backoff, cancellation, and retry-event implementation.
- Our vLLM continuation flags, empty-prefill heuristic, and committed-output guard.
- The Copilot consumer's existing BYOK-compatible JSON repair. Its safety for mutating tools is a separate question; this plan merely refuses to spread it into the harness without evidence.
- Copilot prompt injection, sampling, model modes, provider headers, and usage semantics.
- Unrelated upstream-ownership findings from the audit. The generated patch fence now preserves DSH-written rows, and preset mirroring is accepted architecture debt under [harness.md](harness.md) surface law 26; neither belongs in retry work.
