# Feature Ideas: vLLM Capabilities → Better VS Code Experience

**Generated:** 2026-06-06 **Updated:** 2026-12-17 (added the dsh 0.3.0 adoption entry under Architecture, from a release-by-release read of the upstream 0.3.0 line; later the same day, the entry grew the rail blocker and the upstream-testing layers, measured against 0.3.0-rc.4 as npm published it). Previous update 2026-12-14 (added the Spider Weight Picker - parked by its own proposal, the same day the Model Selector blend was retired in v1.40.8). Previous sweep 2026-10-01: shipped entries deleted against the code, not against memory: the picker price line shipped and the rest of the picker enrichment is owner-ruled noise; the `/v1/models` re-fetch complaint was solved better than proposed, the shared metrics engine owns the only server-model fetch. Same day: the dsh bridge idea was spike-verified end to end and promoted out of this ledger into a ruled plan of its own (the `dsh-vllm-bridge` repo from 2026-10-08, now the harness law `docs/harness.md` in this repo). Earlier sweeps removed: registry, remote presets, usage tracker, OpenRouter providers, output-length picker, centralized auth update, and the stale "12 remaining parameters" table. Completed items live in git history, not here. **Source:** [vLLM SamplingParams API Reference](https://docs.vllm.ai/en/latest/api/vllm/sampling_params.html)

**Context:** vLLM supports many per-request sampling parameters. These represent opportunities to build features that VS Code's built-in Copilot doesn't have, making vLLM-Copilot the superior local model integration.

> **Tracking:** Only two docs are maintained: this file (new ideas) and [code-review.md](./code-review.md) (real bugs and nice-to-have refactors against the current code). There is no consolidated roadmap. Ideas marked as evidence-gated stay unbuilt until a real user asks; do not pre-build for a hypothetical enterprise.

---

## The Moat: What Makes This Extension Irreplaceable

VS Code's built-in BYOK (Custom Endpoint provider) now covers plain chat, tool calling, vision, streaming, and a thinking-effort picker. Verified against the VS Code source (`extensions/copilot/src/extension/byok/`), the **only** thing BYOK structurally _cannot_ do is send arbitrary request-body parameters:

- `modelOptions` is hard-limited to `temperature` and `top_p` - any other keys are silently dropped.
- `reasoningEffortFormat` only emits a fixed `reasoning_effort` enum; it cannot produce `chat_template_kwargs.enable_thinking`.
- `requestHeaders` touches HTTP headers only, never the body.
- There is no body-passthrough field anywhere in its schema.

**Every feature that sends a vLLM-specific request-body param is therefore something BYOK can never replicate. That is the moat.**

Two buckets:

- 🛡️ **Painkillers (the moat)** - sampling / structured-output params BYOK literally cannot send. These make the extension _irreplaceable_.
- ✨ **Vitamins (on-brand, but replaceable)** - informational / UX features. Genuinely differentiating and worth building, but Microsoft could add equivalents.

---

## Parameter Exposure: What Is Actually Missing

The old "12 remaining parameters" table was fiction. Since `defaultParams` and `modelModes` pass any request-body key through verbatim (only `model`, `messages`, `stream`, `stream_options` are rejected, see `src/vscode/copilot/configSchemaTool.ts`), every send-only parameter is **already user-sendable today**: `logit_bias`, `stop_token_ids`, `allowed_token_ids`, `include_stop_str_in_output`, `spaces_between_special_tokens`, `extra_args`, `routed_experts_prompt_start`, and even `logprobs` / `prompt_logprobs` (the server returns them, the extension just ignores them). Exposing them as named settings fields would be ceremony.

The real gaps are all on the **response side**, where passthrough cannot help:

| Gap | Type | Interest |
| --- | --- | --- |
| `logprobs` capture + viewer | Response parsing + UI | 💡 P2 - the flagship entry below, pure moat |
| `routed_experts` capture | Response parsing + UI | 💡 P2 - MoE niche, rides the same plumbing |
| `n` (multiple completions) | Generation control | 💡 Future - blocked on the Copilot chat Provider API, not on us |

---

## 💡 Logprob Viewer (P2 - Researched)

> **Category:** Token confidence visualization - a power-user feature that makes the extension irreplaceable. BYOK cannot send `logprobs` in the request body, so this is pure moat.

**Status:** Not implemented. Request side is already free: `logprobs` flows verbatim through `defaultParams`/`modelModes` today and the server answers with logprob payloads the extension currently throws away. The work is entirely capture + storage + UI.

**What it does:** Shows per-token confidence scores for the last request, color-coded from confident (green) to uncertain (red), covering both reasoning tokens and final output tokens.

**Why it matters:**
- **Debug model quality:** "Why did it generate this wrong answer?" → see where confidence dropped
- **Compare models:** "Which model is more confident in this output?"
- **Reasoning transparency:** See where the model was uncertain **during its thinking process**, not just in the final answer
- **Prompt analysis:** Check if the model actually paid attention to your system prompt

**What vLLM returns (per token):**
```
{
  "token": "hello",
  "logprob": -0.012,        // ~99.8% confident
  "top_logprobs": [
    { "token": "hello", "logprob": -0.012 },
    { "token": "hi", "logprob": -2.34 },
    { "token": "hey", "logprob": -3.11 }
  ]
}
```

**What vLLM returns (reasoning tokens):**
- ✅ Reasoning CONTENT tokens get logprobs
- ❌ Hidden reasoning delimiters have logprobs suppressed
- Content tokens get logprobs as usual

**Why a webview (not chat window):**
- VS Code chat markdown renderer strips inline HTML (`<span style="...">`)
- KaTeX works because it's an explicit markdown plugin
- Webview gives full CSS control for color-coded rendering
- Follows existing Deep-Dive webview pattern
- Keeps streaming intact in chat (no buffering needed)

**Implementation plan:**
1. ~~Add `logprobs` to `KNOWN_PARAMS`~~ obsolete: passthrough already sends it; nothing to add on the request side
2. Capture logprobs from the SSE stream alongside usage/metrics (`sseParser.ts` owns JSON parsing of response chunks)
3. Store in `usageStore` (the combined last-request + cumulative store) alongside token counts and timing
4. Dashboard shows "Token Confidence" node under Last Request
5. Clicking opens Logprob Viewer webview with color-coded output
6. Separate sections for reasoning tokens and content tokens

**Open questions:**
- **How much data to store?** Logprobs can be large (top N candidates × tokens). Last request only, or configurable?
- **Color scheme?** Green→yellow→red gradient? Or configurable?
- **Show top alternatives?** Just the chosen token + confidence, or the top 3 candidates?
- **Integrate with Deep-Dive?** Or standalone webview? Could complement the metrics view.

**Effort:** Medium-high. Requires new webview, stream capture changes, and storage in `usageStore`. But the moat value is significant - BYOK literally cannot do this.

---

## 🛡️ Surface Routed Experts Information (P2)

**Category:** Painkiller (MoE transparency) **Status:** Not implemented

**What:** vLLM supports `--enable-return-routed-experts` (server flag) and `enable_return_routed_experts` (per-request sampling param). When enabled, vLLM returns which experts were used for each token in the response. This is a **per-request output field** - not a Prometheus metric. Currently the extension ignores it. The request param already flows via passthrough; only capture and display are missing.

**Why it matters:**
- **MoE load balancing insight:** See which experts are actually being used for your requests - reveals routing skew
- **Debug unexpected behavior:** If a model is not using certain experts, you can spot it
- **Purely per-request data:** No server-wide Prometheus metrics exist for expert routing - the only way to get this is from the response body

**What vLLM exposes:**
- `--enable-return-routed-experts` CLI flag enables per-request expert routing data
- `routed_experts_prompt_start` sampling param skips N prompt tokens from the returned routing data (multi-turn dedup)
- Response includes per-token expert assignments alongside generated tokens
- No Prometheus metrics for expert utilization - only the per-request response path

**Limits:**
- No server-wide aggregated expert stats in `/metrics`
- vLLM has `count_expert_num_tokens()` and `RoutedExpertsCapturer.get()` internally, but those are Python APIs, not HTTP endpoints
- Exposing aggregated stats would need a custom vLLM plugin or new `/metrics` endpoint
- Only works with MoE (Mixture of Experts) models like Qwen3.6, DeepSeek, Mixtral, etc.

**Implementation sketch:**
1. **Request level** - already covered by param passthrough (`enable_return_routed_experts`, `routed_experts_prompt_start` reach the server today)
2. **Capture** - parse `routed_experts` from the SSE response in `sseParser.ts` alongside tool calls and usage
3. **Store** - add routed experts data to `usageStore` alongside token counts and timing
4. **Display** - show per-token expert assignments in a collapsible section, or add a new "Routed Experts" node under Last Request in the dashboard

**Moat value:** BYOK cannot request routed experts - `modelOptions` is limited to `temperature` and `top_p`. This is pure moat.

**Ordering note:** Same capture → store → display pipeline as the Logprob Viewer. Build it second, on the plumbing the viewer already paid for, or not at all.

---

## ✨ Shareable Model-Mode Profiles (team task presets)

**Category:** Vitamin (team workflow) **Status:** Idea - not implemented. Evidence-gated: the whole value proposition is multi-engineer teams; there is zero evidence of one using this extension. Do not build until a second human asks.

**What:** Make model modes *shareable* across a team. Today a mode is a per-model, per-user setting. For the enterprise/team audience, the value is defining a task profile once (e.g. "Precise Code", "Deep Reasoning", "Structured JSON") and having every engineer on the team pick it from the Copilot model picker without each person hand-copying JSON.

**Why it matters (moat + team adoption):**
- Model modes are already a differentiator (BYOK can't send arbitrary body params). Making them **shareable** multiplies their value: one operator defines the presets, the whole team gets consistent behavior.
- Lowers the onboarding cost for the enterprise story ("run Copilot against your own vLLM servers for many users").
- Pure moat - BYOK has no equivalent concept at all.

**Design directions (pick one, don't build all):**
- **Import/export of a `modelModes` block** as a JSON snippet that can be pasted into the Model Settings UI or a settings file - simplest, works with existing per-model storage.
- **A team-level presets file** (e.g. an optional `teamModes` or referenced presets JSON) that Model Settings can load and apply to a model, distinct from the bundled per-model presets.
- **Named, shared task profiles** stored once and referenced by many models, rather than duplicated per model.

**Open questions:**
- Where should shared profiles live - global storage, a workspace file, or a referenced JSON like `systemMessageReplacementsFile` already does?
- Are profiles model-agnostic (a "Precise Code" preset applies to any model) or model-scoped (per family)?
- How do shared profiles merge with per-model overrides if both define the same param?

**Effort:** Low (import/export) to Medium (shared profile store + Model Settings UI).

---

## 🛡️ Cost Governance: Per-Model Budgets & Alerts

**Category:** Painkiller (enterprise cost control) **Status:** Idea - not implemented. Evidence-gated like the team profiles: the usage tracker ships, nobody has asked for budgets.

**What:** Build on the existing Token Usage & Cost tracker to add **budgets and thresholds** - warn when a model or team exceeds a spend limit (per day / per month), and optionally block new requests once a hard cap is hit.

**Why it matters:**
- The tracker already records actual spend (`usage.cost` for OpenRouter, derived rates otherwise). Budgets turn that data from *reporting* into *governance* - the thing an enterprise operator actually needs.
- Differentiates against BYOK, which has no cost tracking at all.
- Aligns with the professional positioning; only worth building if there's evidence users want it (per the repo's "ignore for now" rule, don't pre-build).

**Scope options (pick the smallest useful slice):**
- **Soft alert:** show a warning row/badge when a model's spend passes a configured threshold this period.
- **Hard cap:** refuse new requests to a model once its cap is reached (with an override).
- **Per-model vs per-server vs per-team:** a threshold lives on a model entry, or is aggregated across a server.

**Open questions:**
- Is a per-model soft alert the minimal first slice, or does a hard block need to ship together for the feature to be credible?
- Where does the threshold live in config, and does it need a UI in Model Settings or just a settings field?
- Interaction with OpenRouter's own account-level limits and `usage.cost` reporting.

**Effort:** Low (soft alert on existing tracker) to Medium (hard cap + request-time enforcement + UI).

---

## ✨ Populate native model-picker metadata

**Category:** Vitamin (picker clarity) **Status:** Shipped as far as the owner rules; remainder deferred to proposal-API graduation.

The stable `detail` and `tooltip` fields carry the configured price line (`$0.30 in · $1.20 out · $0.03 cached`, read from `vllm-copilot.models[].cost`, never invented, never fetched). Price was the one fact the picker showed nowhere else: VS Code renders the context window in the card below the picker, and the Server Dashboard already carries server, backend, wire model ID, and capabilities.

**Standing ruling (owner, encoded in `modelInfo.ts::buildPickerPrice`):** price is the ONLY content the picker line gets. An earlier pass put server label, backend, wire model ID, context window, and capabilities into the tooltip and it read as noise. Do not re-propose picker enrichment for information the dashboard or the model card already shows.

Deferred remainder, both still proposal-stage in VS Code and kept behind the existing runtime metadata boundary until they graduate:
- `editTools`: preset-owned hint so VS Code can prefer `find-replace`, `multi-find-replace`, `apply-patch`, or `code-rewrite` for models tuned for those edit shapes. No inference when absent.
- `maxContextWindowTokens`: separates the physical server window from the currently selected input and output budgets.

**Effort:** None for the stable part, it is done. Low per proposed field, once each graduates to the stable API.

---

## ✨ Task-specific model roles

**Category:** Vitamin (workflow routing) **Status:** Idea, not implemented.

VS Code already permits different models for different task classes. `chat.utilityModel` selects the general utility model for titles, summaries, settings search, and Git review. `chat.utilitySmallModel` selects a fast model for commit messages, pull-request text, rename suggestions, branch names, prompt categorization, and intent detection. `inlineChat.defaultModel` is separate again, and the current main-agent model is independent of all three.

A **Configure Model Roles** command could let the user assign configured vLLM models to Main Chat, General Utility, Fast Utility, and Inline Chat. A fast local model can then handle short mechanical tasks while a stronger tool-calling model handles the agent loop. Later roles can cover planning or implementation only when VS Code exposes stable settings for them.

The UI should show the current assignment, capability warnings, and the effective fallback. It must never silently change explicit user values. The smallest useful slice is Main Chat, General Utility, and Fast Utility, using the two existing utility settings plus the current main-model selection.

**Why it matters:** this is a natural extension of the existing server and model registry. It reduces latency and GPU load for utility prompts and makes mixed local-model fleets usable without hand-editing several VS Code settings.

**Open questions:**
- Should role assignments be global defaults, workspace overrides, or both through the config-file backend?
- Should the extension offer a fast-model recommendation based on configured context, family, and serving metrics?
- How should a role behave when its selected model is temporarily unavailable?

**Effort:** Low to medium, depending on whether role assignment lives in the existing Model Settings webview or gets a separate command.

---

## ✨ Default Subagent Model (DeepSeek Harness + Copilot)

**Category:** Painkiller / cost control (cross-interface delegation) **Status:** Idea, not implemented.

Pairing a strong frontier lead model (Claude/Gemini/GPT) with a fast, free local `vllmc` model for subagents delivers frontier orchestration at near-zero marginal cost. Today, unless the prompt explicitly names the cheap model on every delegation, subagents either inherit the expensive lead model (in DeepSeek Harness) or fall back to a metered Copilot SKU (in Copilot - verified in this repo's usage table: an unnamed subagent call billed 106 requests to `claude-sonnet-5.5` inside a free local-model session).

**What it should do across both interfaces:**
- **DeepSeek Harness:** add `vllm-copilot.harness.defaultSubagentModel` (and optional reasoning effort), surfaced alongside `compactionModel` in settings and the harness sidebar (the old sibling `titleModel` is gone: dsh's title plugin carries its own model, standing ruling 12). When set, the bundle's base-layer default for `subagent-model-selection-settings` seeds the route for every new session so omitted `provider`/`model` arguments automatically land on that model while explicit per-call overrides still win.
- **GitHub Copilot:** wire the same default into Copilot's subagent model configuration as soon as VS Code exposes a stable setting and lifts the Agent Host BYOK subagent block ([microsoft/vscode#333802](https://github.com/microsoft/vscode/issues/333802), open as of 2026-12-10). While `#333802` remains open, check whether custom agent/subagent instruction hints or VS Code's subagent model setting can guide explicit model naming without silently billing a metered SKU.

**Why it matters:** makes mixed frontier-lead + local-worker workflows automatic instead of requiring repeated manual prompt instructions, and protects users from accidental metered subagent billing.

**Effort:** Low for DeepSeek Harness (our `subagent-models.js` seam already owns session policy seeding); blocked on upstream `#333802` for true Copilot Agent Host enforcement. Read the "Subagent model selection" note in the 0.3.0 entry at the end of this file first: the 0.3 line retires the session event this idea plans to seed, and its live setting may deliver the same result with less of our code.

---

## 🛡️ One-Click Model Smoke Test (Tool-Call + Speed Probe)

**Category:** Painkiller (live verification) **Status:** Idea, not implemented.

`Test & Refresh Models` probes only `/v1/models` metadata - a server can pass `/v1/models` and still fail on the first real chat turn because of a broken chat template, an unsupported sampling parameter in `defaultParams`/`modelModes`, missing `--enable-auto-tool-choice` / tool-call parser flags, or an upstream OpenRouter provider returning 502 on zero-argument tools.

**What it does:** an explicit, user-triggered **Smoke Test Model** action (from Dashboard context menu and Model Settings) that runs a single tiny, non-polluting chat completion through the exact core request pipeline (`assembleRequest` + `executeChatRequest`) using the model's real `defaultParams`, selected `modelModes`, and one minimal zero-argument tool definition. It reports:
- Pass/fail for plain text output, reasoning output (when thinking is enabled), and tool-call round-trip parsing.
- Measured live TTFT, generation speed (`tok/s`), and exact wire error body when the server rejects a parameter or template.

**Why it matters:** catches broken vLLM launch flags, chat-template mismatches, and flaky OpenRouter providers in two seconds without cluttering a real Copilot or harness chat session, and exercises the real body-parameter passthrough that Copilot BYOK cannot test.

**Open questions:**
- Should it stay strictly manual (button/command) so it never spends tokens unasked? Yes - zero background probing.
- Should it optionally compare two configured models or OpenRouter providers side-by-side (TTFT + tok/s)? Nice follow-up, not needed for v1.

**Effort:** Low to medium - reuses `assembleRequest`, `executeChatRequest`, and the existing timing/usage math directly.

---

## ✨ Availability health without false alarms

**Category:** Vitamin (operational clarity) **Status:** Idea, not implemented.

Configured models and live models are different inventories. A user may intentionally keep an old model entry while its server is offline, a model is unloaded, a deployment is being rebuilt, or a remote machine is disconnected. Missing from the picker must not automatically become an error.

A health surface should show configured and available counts separately, then let the user mark entries as parked or ignored. Parked entries remain configured but stop producing repeated warnings until the user reactivates them. Useful state includes last seen, last successful request, server reachability, and whether the model is absent from `/v1/models` versus the whole server being unavailable.

The first UI can be a Dashboard section or view badge. A status-bar warning is justified only for models the user marks as expected to be active, with a grace period and a direct **Run Test & Refresh** action. Never delete or rewrite a configured model based on discovery state.

**Why it matters:** the extension can explain why a model disappeared without turning intentional staleness into dashboard noise.

**Open questions:**
- Should parking be per model, per server, or both?
- Should a recovered parked model reactivate automatically or remain quiet until acknowledged?
- Which state belongs in the config file once the file backend exists?

**Effort:** Medium, mostly state and UX design rather than new inference plumbing.

---

## 🛡️ Native Responses and Anthropic Messages API support

**Category:** Strategic protocol expansion **Status:** Idea, not implemented. Keep Chat Completions as the default.

VS Code's built-in Custom Endpoint provider now supports OpenAI Responses and Anthropic Messages alongside Chat Completions. vLLM serves `/v1/responses` and `/v1/messages` today, including streamed content, reasoning, and tool events. Supporting those protocols natively would keep the extension aligned with Copilot's current Custom Endpoint feature set and preserve vLLM-specific request passthrough.

OpenAI Responses offers structured input and output items, reasoning events, tool lifecycle events, and conversation continuation through either `previous_input_messages` or `previous_response_id`. vLLM does not allow both continuation forms together. Its response store is disabled by default because stored messages live only in memory and are never removed before server shutdown, so an extension should not assume `previous_response_id` persistence. Stateless `previous_input_messages` or the existing full-history shape is the safer default unless a deployment explicitly enables and understands server-side state.

Anthropic Messages supports text, images, tool use and results, thinking, and redacted-thinking content blocks. vLLM converts these requests into its chat pipeline and streams reasoning back. The research must establish whether vLLM preserves enough signed or encrypted state for VS Code's `includeEncryptedThinking`; the extension should expose that capability only after a live round-trip proves it.

**Possible product shape:**
- Add a per-model `apiType`: `chat-completions`, `responses`, or `messages`.
- Keep one Language Model Chat Provider surface and translate each wire protocol back into the existing VS Code response parts.
- Preserve arbitrary vLLM parameters per protocol, with an explicit parameter policy where one surface cannot carry a key used by another.
- Preserve current cancellation, retries, usage, cost, and tool-repair behavior per transport.
- Add wire tripwires for streaming order, tool calls, reasoning, usage, and continuation.

**Why it matters:** protocol parity is becoming table stakes for model integrations. It may unlock native reasoning state, better tool semantics, and compatibility with model families that do not implement Chat Completions well.

**Risks:** three request bodies, three response grammars, different state semantics, and backend-specific gaps. This is a substantial feature and should follow the config-file and session-storage foundations.

**Effort:** High. Responses first may be the cleaner initial target because OpenAI-style tool and reasoning events map cleanly to the current provider boundary; Messages follows if Anthropic-family preservation proves valuable.

---

## ✨ Inline code completions research

**Category:** Moonshot (new VS Code surface) **Status:** Research only. No implementation planned yet.

### Where we are

The extension registers a `LanguageModelChatProvider`, so its models power Chat, tools, agents, and BYOK utility flows. They do not automatically power VS Code's ghost-text inline suggestions. The official docs state that BYOK models currently cannot connect to inline suggestions. That requires a separate stable `InlineCompletionItemProvider` registered with `vscode.languages.registerInlineCompletionItemProvider`.

The current request pipeline cannot be reused as-is. It is built for chat messages, tools, images, reasoning, and long generations. Inline completion needs the live `TextDocument`, cursor position, current line, prefix, suffix, selected IntelliSense item, trigger kind, document version, aggressive cancellation, and small latency budgets.

### What is true

- VS Code provides a stable inline-completion API. Providers are called after typing stops, on explicit invoke, and when cycling completions.
- `InlineCompletionContext.triggerKind` distinguishes automatic requests from explicit requests.
- `selectedCompletionInfo` must be respected. A suggestion extending an IntelliSense preview must replace the same range and begin with the selected text.
- vLLM exposes `/v1/completions` for text-generation models.
- FIM-capable code models exist, including the StarCoder2 family, which was trained with fill-in-the-middle.
- The extension can reuse the server registry, authentication headers, model discovery, and remote extension-host placement.

### What is not true

- A BYOK or `LanguageModelChatProvider` model does not automatically receive inline-completion requests.
- VS Code does not send a prepared FIM prompt. The extension receives the document and cursor and must build the request.
- vLLM's OpenAI Completions API does not support the OpenAI `suffix` parameter. When a model uses FIM sentinel tokens, the extension must compose those tokens into the prompt itself.
- A relevant chat model is not automatically a good completion model. Base, code, and instruction-tuned models differ sharply in FIM behavior.
- A local or remote vLLM server is not automatically fast enough. TTFT, queueing, speculative decoding, and network topology decide whether ghost text feels useful.
- The current chat request builder, tool conversion, system-message pipeline, and reasoning handling do not solve inline-completion formatting.

### Smallest credible spike

1. Add a separate opt-in inline-completion model setting rather than reusing the active chat model implicitly. It should point to a server entry and wire model ID, with a documented requirement for a FIM-capable model.
2. Register one provider for trusted file documents. It should debounce automatic requests, honor cancellation, and discard a result if `document.version` changed while the request was running.
3. Build a bounded prompt from current line, preceding file context, cursor suffix, and model-specific FIM markers. Send a short non-streaming `/v1/completions` request with a strict output cap and stop handling for the current syntactic boundary.
4. Return an `InlineCompletionItem` only when the document version and cursor still match. Honor `selectedCompletionInfo` with the required replacement range.
5. Measure TTFT, end-to-end latency, acceptance rate, request cancellation, empty-result rate, and GPU load against at least one FIM model. Test local, SSH, WSL, and Dev Container hosts.

### Product constraints

Inline completion sends code context automatically and repeatedly, so it needs an explicit opt-in and clear documentation about the configured server receiving the prompt. It should remain independent from Copilot inline suggestions and let VS Code manage coexistence between providers. A command can select the completion model and enable it per user or workspace once the request shape is proven.

**Why it matters:** BYOK models currently stop at chat and agents. A successful implementation would make vLLM useful for the most frequent editor interaction as well.

**Effort:** Medium-high research, high production implementation. Do not start before the config-file foundation is settled, because completion-model selection and workspace trust need the same durable configuration model.

---

## ✨ Spider Weight Picker (Model Selector quality, 2-D)

**Category:** Vitamin (Model Selector UX) **Status:** Parked by the owner on 2026-12-14, the same day the weighted blend was retired in v1.40.8. Do not build until the owner asks for mixed quality back.

**Background:** Artificial Analysis retired its coding and agentic indices in November 2026, and the selector's quality set is now five indices (engineering, intelligence, cyber, decision, multilingual - all 0-100, each running in its own band). The old blend weighted indices with one slider per mixed index; with five candidates, that row of sliders is tedious, and the owner ruled it out. v1.40.8 ships single-axis quality only: each axis is the published index itself, no mixing, no weighting.

**The parked idea:** a radar/spider picker replaces the weight controls. When the user selects weighted quality, a section drops into the page between the controls and the scatter plot (inline expansion, roughly a 340px SVG, collapses the moment a single axis is picked): one spoke per index, one draggable dot. The dot's direction is the weighting - per-axis weight = projection of the dot onto the spoke, negative clamped to zero; radius ignored; a dead zone at the center means "nothing weighted" and shows a drag-me hint. One gesture sets every relative weight, which is the whole point.

**Decisions already taken in the 2026-12-14 discussion:**
- The completeness ruling (2026-09-09: a dot or star needs real data for what it ranks on) generalizes instead of dying: only ACTIVE axes (weight above zero) demand a score; an axis the dot moved away from stops gating the plot. Dragging toward sparse spokes shrinks the plot honestly - cyber and decision are numeric for 26 and 23 of 269 AA rows (measured 2026-12-14), engineering and intelligence for 78 each - so the panel needs a live "N models plotted" readout.
- Geometry accepted: exact 50/50 between two adjacent spokes works; equal weight on two opposite spokes is geometrically impossible - spokes between them always catch some weight.
- Any mixing must normalize per axis: the bands differ (engineering spanned 10-73 while intelligence spanned 3-65 across the scored set), so an un-normalized average banks whichever index runs higher and equal weights would not mean equal influence. The removed machinery (per-axis min/max range + weighted mean, plus its stale-range cache) is recoverable from the v1.40.8 diff; the webview rows already carry all five indices per model.

**Open questions:**
- Direction-only dot, or does distance from the center model anything worth keeping? (Working assumption: direction only.)
- Persist the dot across opens, or reset to a default (engineering-intelligence bisector) each time, as the sliders did?
- Keyboard path for the drag (arrow keys to nudge?): `test/webviewContract.test.ts` pins messages, not pointer input, so it guards nothing here.
- Chart axis label, table header, and detail-card wording while a blend is active - the old "relative 0-100" phrasing was deleted with the blend and must be re-decided alongside the normalization story.

**Effort:** Medium. The data plumbing is done: benchmark rows carry the five indices, and the slug join, endpoint cache, and quota law (30/min, 500/day, never polled) are untouched. The work is the SVG radar, the pointer drag, wiring active-axis completeness, and honest help text.

---

# Architecture (maintainer-side)

Structural changes that make maintaining and expanding easier. None is user-facing, so all are trigger-driven: each says WHEN it pays rent, and building one before its trigger is abstraction for abstraction's sake. Considered and rejected in the same 2026-09-03 review, do not re-propose without new evidence: DI container (kills the compile-catches-everything property the registry bought), event bus (linear pipelines do not need mediation), webview TS/framework rewrite (two webviews, one maintainer; the contract is now pinned by `test/webviewContract.test.ts` instead), plugin API for backends (the descriptor below IS that interface, retrofitted cheaply if strangers ever contribute).

## 🏗️ Backend descriptor: one table per serving backend

**Category:** Architecture (maintainability, not user-facing moat) **Status:** Open, trigger-driven. Do NOT build speculatively.

**Problem (measured 2026-09-03):** "backend" is not a thing in the code, it is 34 `serverType ===` branches across 13 files: classifier, `runtimeLimits` (context-window endpoint), `chatTransport` (vLLM-only param stripping, the `ollama` `tool_choice` special case), `streamOrchestrator` (auto-continue vLLM-only, 3 sites), `hfDiscovery` (template probing vLLM-only), `vllmMetrics` (metrics source), `dashboard` (render paths), `serverSettingsView`, `KNOWN_SERVER_TYPES`, webview dropdown. Adding one backend is a scavenger hunt across the whole request path, and every missed branch is silent wrong behavior, not a compile error.

**Idea:** `src/core/backends/descriptor.ts`, one entry per backend, holding: endpoints (health, model list, context window, metrics source), request policy (accepted params, prefill/auto-continue capability, `tool_choice` quirks), discovery policy (probe chat template or not), render hints (full metrics vs degraded, webview capabilities). The `if`s do not die, they move into the table once and become `descriptor.x` reads. Adding a backend becomes: one table entry + optional metrics mapper + optional renderer path.

**Design already exists:** [sglang-compat-plan.md](./sglang-compat-plan.md) is source-verified research and already specifies the two seams (a small fetch-descriptor table for data acquisition, a per-backend renderer strategy for the dashboard, explicitly NOT `if (serverType === ...)` patches on the shared renderer). Do not redesign, implement that.

**Build trigger:** the day backend number six (SGLang or anything else) is greenlit for implementation.

**Costs:** touches 13 files, behavior-preserving refactor. The wire tripwires (`chatTransport`, `vllmClient`, `vllmStream` tests) are the safety net.

**Priority:** P2 once a backend is scheduled, P4 while the set is frozen at five. **Effort:** Medium. Mechanical once the descriptor shape is agreed.

## 🛤️ Migration rails for config migrations

**Category:** Architecture (correctness insurance for the next breaking change) **Status:** Open, trigger-driven. Extract when the next migration is written, not before.

**Problem:** the migration machinery is hand-rolled per migration. THREE exist today (`registryMigration`, `serverRegistryMigration`, `outputLengthMigration`), each re-deriving: marker key naming, the "empty read must NOT set the done marker" rule (that was a real bug class, fixed in review as CR-10), the write-order constraint (registry migration must run before output-length because the latter addresses `{ id, server }` refs that only exist after the former; currently enforced by a comment in `extension.ts`), and the half-migration abort semantics (no marker on write failure).

**Idea:** ~30 lines: an ordered list of `{ id, run(ctx) }` executed at activation, one globalState key storing the last applied id, rules encoded once: marker advances only after ALL writes of a step succeed, an abort stops the chain, ordering is the list order (comments can rot, sequence cannot).

**Build trigger:** the next time a config migration is needed. Write it ON the rails, in the same commit that extracts them. (The trigger has already fired once since this entry was written: `outputLengthMigration` shipped without rails. The "twice is a pattern" bar is cleared; when migration #4 comes, treat rails as part of the migration's definition of done, not an optional extra.)

**Priority:** P3. **Effort:** Low.

## 🧯 Typed error taxonomy on the request path

**Category:** Architecture (silent-failure class prevention) **Status:** Open, opportunistic. Still string archaeology as of 2026-09-08: `postStream.ts::isGracefulTermination` matches the `TypeError: terminated` message text.

**Problem:** error classification across the request path is string archaeology. `postStream.isGracefulTermination` matches the `TypeError: terminated` message text; review finding CR-3 (2026-09-03) existed precisely because a re-wrap broke that substring match and normal VS Code cancels silently stopped being classified as graceful. `fetchRetry` (never retry aborts/timeouts) and Connection Diagnostics classify the same errors through separate prose inspection. The contract between transport and classifiers is invisible and enforced by nothing.

**Idea:** a small union minted once at the transport boundary (`chatTransport` / `streamReader`): `cancelled | terminated | network | server-status | config`, carried as a property on the error, not inferred from its message. Consumers (graceful classifier, retry policy, diagnostics) switch on data. The string matching survives only as the private fallback that mints the tag.

**Build trigger:** the next real fix that touches the error path anyway. Not worth its own expedition.

**Priority:** P3. **Effort:** Low, but spread across the transport boundary and its three consumers.

## 📊 Per-backend Last Request and Token Usage behind a umixer gateway

**Category:** Dashboard (umixer) **Status:** Open, blocked on the gateway.

**Problem:** the gateway entry is the request target, so the usage ledger keys every request through it by URL (`core/usage/ledger.ts`). The Dashboard shows each backend behind the gateway as its own card and no longer shows the gateway itself, so the one place that would display Last Request and Token Usage for that traffic has no row: the counters exist, they are just filed under a URL the tree never renders. Merging the gateway total onto every card would show three numbers about three machines that are true of exactly one of them.

**Idea:** give the relay per-backend request telemetry, and the existing pollers fill the cards with no new dashboard code. Two shapes worth asking the gateway for:

1. `GET /servers/{id}/metrics` answering the backend's own Prometheus text (the raw relay already passes `/health` and `/v1/models` through). If that works today, vLLM-backed cards already carry real queue and cache numbers, and a per-server request counter is a gateway-side change alone.
2. A gateway-side per-backend usage endpoint (requests, prompt/completion tokens) the extension folds into the ledger with `recordExternalRequest`, the handoff built for traffic that arrives outside our own completion path.

**Build trigger:** the gateway exposes either shape. Until then nothing client-side can attribute the traffic honestly, and a merged guess on a card is worse than an absent row.

**Priority:** P3. **Effort:** Low client-side once the endpoint exists (a fetch plus a `recordExternalRequest` fold); the real work is upstream.

## 🧗 Adopt dsh 0.3.0: migrate the plugin bundle to the new extension APIs

**Category:** Architecture (upstream tracking, user-facing payoff) **Status:** Open, nothing blocking. Owner direction 2026-12-17: adopt soon, not immediately. The rail reached the 0.3.0 line that same day and the version guards in the way came out the same day (owner ruling: never over-guard), so `--probe next` booted 0.3.0-rc.4 here on Node v24.22.1 and passed. What is left is migration work and the four soft seams, not access.

**Problem (measured 2026-12-17):** `npm run harness:fresh` exits 1 with `DRIFT: upstream latest "0.3.0-rc.3" != certified pin 0.2.2-rc.5`. The wait-for-stable instinct is void here: DeepSeek publishes no non-prerelease line, so `latest` has been an rc since November. The 0.3.0 line shipped four candidates in six days (rc.1 Dec 12, rc.2 Dec 14, rc.3 Dec 16, rc.4 Dec 17 11:51Z) and the tags have split: `latest` = rc.3, `next` = rc.4, `alpha` parked at 0.3.0-alpha.1. Staying on 0.2.2-rc.5 is now a decision with a price, not a neutral default: every upstream fix since Nov 18 accrues only on the new line.

**Our rail could not reach the new line, and on 2026-12-17 it could (measured both ways).** `node scripts/harness/dsh-fresh.mjs --probe 0.3.0-rc.4` used to fail on its first check, before any staging:

```
FAIL: @deepseek-ai/dsh@0.3.0-rc.4 engines.node: expected a Node requirement of the form
">=MAJOR.MINOR.PATCH", got "^24.22.3 || >=26.13.1"
```

`assertNodeFloor`, since deleted from [dsh-version.mjs](../scripts/harness/dsh-version.mjs), admitted one comparator spelled `>=X.Y.Z`, and 0.2.3-alpha.2 changed what upstream writes there: that manifest, published 2026-11-22, already carries `^24.22.3 || >=26.13.1`. Every 0.3.0 candidate was unprobeable and unadoptable, and the drift report's own copy-paste line (`--probe 0.3.0-rc.3`) failed identically. The fix was to stop reading the range, not to read more of it: `requiresNode` is the version's own `engines.node` text kept verbatim, refused only when the version states nothing at all, because a certification with a blank requirement is a hole the next reader fills with a guess. Two changes landed with it:

- `--probe` and `--adopt` accept a dist-tag as well as an exact version, resolve it against the registry, and print the version they settled on before staging. `--probe next` is now a sentence a person can type instead of a lookup.
- The canary lines print before the verdict, so `next` and `alpha` survive the run that exits on drift. They used to sit below the drift exit, which is how rc.4 stayed invisible on the day it landed.

The probe names both numbers and carries on: `candidate dsh 0.3.0-rc.4 requires node ^24.22.3 || >=26.13.1; certifying here on node 24.22.1`. An earlier version of that line refused to certify outside the range and stopped before staging. It came out the same day it was written (owner ruling 2026-12-17: never over-guard), and the argument for keeping it did not survive one question: what does it protect? A PASS from a machine outside the vendor's advisory range is still a fact about the candidate, the log says which machine produced it, and the alternative was a repository unable to test the current line until someone reinstalled Node.

**The floor is real, and we are not the thing enforcing it.** The raise to 24.22.3, or 26.13.1 on the 26 line, exists for Node's bundled undici security fixes of November 2026 ([upgrade guide](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/upgrade-guide/v0.2.3-alpha.1/node-24-22-3/guide.md)). dsh does not police its own floor at runtime: `@deepseek-ai/dsh@0.3.0-rc.4` prints its version and composes a headless profile with exit 0 on this machine's Node v24.22.1, which sits below the stated range (npm warns at install time and stops there). Three consequences:

- The product states the requirement and passes. Measured on 2026-12-17 the node line read `v24.22.1 at C:\Program Files\nodejs\node.exe, while the certified harness asks >=24.9.0`, and the human decides what to do about it. A refusal here would have installed this extension as the strictest party in the chain, over a field its vendor ships as advice.
- Preflight quotes the requirement from `dsh/dsh.json`, the CERTIFIED pin, never from the version the user named in `#vllm-copilot.harness.dshVersion#`. That mismatch is why a gate built on it measured the wrong thing: choosing `latest` moves the runtime without moving the number. Still open, layer 5 below, and it is a wording problem now rather than a correctness one.
- **The Node move happened the same day, on the owner's command, and it stayed the owner's command.** It was hygiene, not a precondition: nothing in this repository held Node back (the root manifest pins only `engines.vscode`), and the floor exists for the November 2026 security fixes in Node's bundled undici. Node went 24.22.1 → **26.15.0** through the winget MSI, same `C:\Program Files\nodejs` path, no version manager, the machine-wide install approved in the moment. Two things came out of re-certifying the whole rail on it: the ABI number moves to 147 and none of the harness's native addons notice, because every one of them is N-API, so nothing needed a rebuild; and `@types/node` (`^26`) finally describes the runtime it compiles against, which it did not while the machine ran 24 and type-checked against a surface the runtime did not have. [`.nvmrc`](../.nvmrc) records the line, [build-and-test.instructions.md](../.github/instructions/build-and-test.instructions.md) carries the argument, and nothing reads either at runtime. The v24.24.0 short step this entry suggested is moot - 26.15.0 sits inside the candidate's own `>=26.13.1`, so a 0.3.x probe now runs on a Node the candidate itself admits.

**The probe ran, and it passed (measured 2026-12-17, minutes after the guard came out).** `node scripts/harness/dsh-fresh.mjs --probe next` resolved `next` to 0.3.0-rc.4, printed `requires node ^24.22.3 || >=26.13.1; certifying here on node 24.22.1`, staged the bundle with the 0.3.0-rc.4 peer and exited 0:

```
PASS: real dsh routed a turn through the staged vLLM-Copilot core
       wire body: model=wire-probe temperature=0.42 top_k=7, server header present, compat unset
       usage outbox records: 3
       web_search: the vllmc provider dialed the rail engine (1 request(s)) and the citation came back to the model
       soft seams: persona on the system prompt, an always-on instruction file on the wire, subagent policy authorizing 2 route(s) (vllmc/probe, vllmc/cheap)
```

That answers, for the surface the rail covers, the question this entry treated as unknown: the adapter, the sampling parameters, the server headers, the `compat` flag, the usage outbox and the search provider all still work against the rewritten line, on a Node the candidate excludes. That probe run was blind to the four seams that fail soft; layer 3 below closed three of them the same day, and the editor tools stay with `harness:bridge-check`, the one rail where an editor sits on the other end of the hop. Re-probed once layer 3 landed, `0.3.0-rc.4` came back PASS with `soft seams: persona on the system prompt, an always-on instruction file on the wire, subagent policy authorizing 2 route(s)`, our plugin still coded against `0.2.2-rc.5`. What that boot cannot see is the editor hop, so a `harness:bridge-check` run on the candidate is the remaining unknown before `--adopt`; `dsh/dsh.json` stays at 0.2.2-rc.5 until someone runs it.

**What users gain (from the English changelogs of alpha.1 and rc.1-rc.4, read in full; rc.4 is a single line, the Bash tool now runs when `description` is omitted):**

- MCP/CLI connector management with **import from Codex and Claude Code**, plus on-demand MCP tool loading. Cheapest adoption win in the release: configs users already have arrive without hand-editing profile YAML, and deferred tool schemas protect context headroom, which matters when the model is local and the window is not free.
- Subagent conversations match main ones: image attachments, per-subagent model switching, clearer parent/child attribution. Stacks on our any-to-any policy (`dsh/plugin/subagent-models.js`).
- Worktrees and local changes become a real git surface: stage and commit in workspace-write mode, create from remote branches with custom names or after the first message, view other branches. That surface is the argument for using the harness daily instead of Copilot.
- Trajectory shows system-instruction updates **by source**, with the prompt in effect and which tools were added or removed. Users can finally see what a persona did to the prompt natively, which serves ruling 11 instead of working around it.
- A broad performance pass: session init and streaming updates, long-conversation scrolling, workspace file search, lower memory, plus fixed `read`/`glob` memory retention. Our default door is a webview over their bus, so this is latency our users feel through our proxy hop, bought for zero code.
- Compaction summaries previewable in the sidebar; side conversations via `/side`; experimental session auto-resume and Timeline plugins; plugin market accepts Git repos including private ones.
- Adapter reliability on the family our GitHub Copilot BYOK door rides: pi-ai at 1.9.0, image tokens estimated during compaction and tool retention, gateway-relayed errors no longer misclassified as non-retryable, invalid tool arguments retried instead of ending the turn.
- Settings save now works for entries overridden by a home patch. That was our overlay's bug class: `cordis.patch.yml` rows used to make the UI unable to save.

**What it costs:** the 0.3.0 line rewrites the plugin APIs our host rows stand on, each one announced as needing migration - tool executors replaced by composable Native/PTC registries (`dsh/plugin/editor-tools.js`), `agent-loop` factory and declarative `agents` config removed, Session lifecycle/data-state/frontend split with `Session.create` removed (rc.1 says deprecated, the guide says gone; plan for gone) and `sessionController` gone with it, which is where `dsh/plugin/editor-open.js` hooked native file opens (migrated on the `harness-0.3.0` branch onto the `desktopFiles` service that replaced them), model catalog and default-model init interfaces adjusted (`resolveModel`, `ctx.llm.listProviders()` / `listModels()`), system prompt rebuilt after compaction with per-source incremental updates (`dsh/plugin/persona.js` hooks the `system-prompt/assemble` waterfall), error codes renamed (`dsh/plugin/adapter.js` translates into dsh's taxonomy), file editing switched to `apply_patch`, Python PTC removed. Upstream ships a `dsh-upgrade-plugin` skill to repair casualties, which tells you they expect them.

**Where the migration contract lives (checked 2026-12-17).** The release notes say "follow the upgrade guide" and link nothing. The guides are per-break files at `docs/upgrade-guide/v<version you are leaving>/<item>/guide.md` in [the repository](https://github.com/deepseek-ai/deepseek-harness); the index of them exists only inside the npm tarball, at `@deepseek-ai/dsh/docs/upgrade-guide/README.md`, not in the repo and not on the docs site. Read them before estimating, and expect gaps: four announced breaks have no guide at all (model catalog and default-model init, `ctx.deepseekAuth`, the Python PTC removal, the `LlmAdapter` surface), and `enter_worktree` / `exit_worktree` has none either. Those get verified by booting, not by reading. The docs site is a Vite SPA whose routes render empty to a non-browser: append `.md` to a page URL to read it.

**The adapter itself looks cheap, and one line of it is new.** No upgrade guide touches `LlmAdapter`, and the published [adapter docs](https://deepseek-harness.github.io/deepseek-harness/en/develop/practice/llm-adapter) still describe the shape we implement: `stream()` as the one required method, `ctx.llm.registerAdapter()`, optional `resolveModel` / `listModels`, `LlmError` with built-in failure codes. What is new: merge `attributionHeaders()` into requests and forward `options.signal` on every provider call. Check both against `dsh/plugin/adapter.js` during adoption rather than assuming the 2026-10-03 spike still covers them.

**The version gate is on our side too, and the rail already honours it.** dsh's plugin manager refuses to install or load a bundle whose `engines.dsh` or `@deepseek-ai/dsh*` peer range excludes the running version, which is why the rail moves `dsh/plugin/package.json`'s exact peer and the pin as one act. `dsh-upgrade-plugin` exists to repair third-party plugins that gate the other way; our own bundle will be rejected, not silently degraded, by this rule, which is the loud half of the certification story.

**Privacy rows to re-derive on the candidate, not to guess at.** rc.3 turns Computer Use on by default, and the package set moved with it (0.2.2-rc.5 carries `@deepseek-ai/dsh-cua-bundle`, 0.3.0-rc.4 carries `@deepseek-ai/dsh-cua-mcp`), so any row name we hold for it is stale by construction. Personalized recommendations default on, with `action-cards` named as the switch. Cloud voice input defaults on ([guide](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/upgrade-guide/v0.2.3-alpha.2/voice-input-cloud-default/guide.md)). New hard dependencies of the CLI include `dsh-latest-reminder`, `dsh-session-auto-resume` and `dsh-client-ui-connectors`. None of that belongs in `PRIVACY_ROWS` by name from here: the generator derives rows from `--dump-config` of the candidate and fails on unknown ids, and that check is the reason to run it rather than to edit the list from a changelog.

**The soft-failure trap:** the bundle guards its seams duck-typed (`typeof ctx.x === 'function'`), so a moved API fails *soft*. An unmounted persona or dead editor tools logs a warning and ships upstream-default behavior. No compile error, no failing build, just a product quietly worse than plain dsh. The boot check is mandatory because a green `npm test` proves nothing here.

**Decision to make while adopting:** rc.3 enables Computer Use (CUA) by default. Screen capture and synthetic input is the opposite posture from the Privacy section and dormant-until-installed law, so decide whether the overlay generator turns it off and what the Privacy report says about it. Upstream's own switch is a UI toggle (Plugins, built-in plugin settings) and `cua_run_code` is offered in the headless and SDK compositions too, so a row-level off is the only thing a supervised install can guarantee. Two more defaults arrive on the same line: personalized recommendations (patch switch `action-cards.enabled`) and cloud voice input, both on, both routing through DeepSeek services. Do not inherit any of the three silently.

**Deliberately NOT reasons to advertise to our users:** Chat mode and DeepSeek chat import, cloud voice transcription, read-aloud TTS, QR device pairing, IM bots (QQ/Telegram/Feishu/Lark). All route through DeepSeek cloud services; our users installed this product to avoid a vendor login. The Code Review page presumes GitHub plumbing Copilot already does better inside VS Code.

**Still open upstream, none fixed by 0.3.0 (grepped rc.2/rc.3 for each entry in [harness-upstream-issues.md](./harness-upstream-issues.md): zero hits):** the `welcomeNoticeVersion` patch row, the cookie-jar reverse proxy needed because the session cookie is `HttpOnly; SameSite=Strict` and refuses webview frames, no session URLs, `web_search` offered when no provider can answer, no mermaid renderer. rc.4 changes only how the Bash tool parses its arguments, so the list stands on it unchanged. Upstream attention is going into IM bots and voice, not embedding seams. Adoption buys their features, not a lighter workaround load.

### Testing what upstream publishes, from online

No CI exists in this repository (there is no `.github/workflows/` directory), so today the only path from "upstream shipped" to "we know" is a person reading npm and typing a version by hand. Five layers close that gap, ordered by dependency rather than by value.

1. **Reach the candidate.** Done 2026-12-17: `--probe` and `--adopt` take a dist-tag and print the exact version they resolved to, canaries print before the verdict, and the candidate's Node requirement is read from its own manifest, printed beside this machine's Node, and never compared. Resolution, ordering and the printed pair each have a tripwire in [dshCertification.test.js](../test/harness/dshCertification.test.js), including the real `^24.22.3 || >=26.13.1` string, so the rail cannot quietly go blind on the current line again.
2. **Probe without typing.** A canary pass over every tag newer than the pin, in version order, stopping at the first PASS, one row per candidate naming its Node requirement and its first failing assertion. Two or three candidates is about fifteen minutes of wall clock: a scheduled job, not a chore. Nothing about the current line stops it; what stopped the last attempt was a guard this repo has since deleted.
3. **Assert the seams, not just the boot.** Done 2026-12-17. `harness:boot-check` drives a synthetic marker through each soft seam a headless boot can reach and reads it back: the snapshot's `persona` has to return inside the assembled system prompt, an always-on instruction fixture under the scratch project root has to reach the wire, and the session log the boot writes has to carry the `subagent/model-selection-policy` event naming the rail's two models, which is also the only offline evidence that `ctx.llm.listProviders()` and `listModels()` answer. Every assertion has been driven red on purpose, with the persona field removed, with the rail's model list emptied, and while the instruction mount was mis-shaped. The editor tools have no headless observable: with no phonebook entry the plugin warns and returns before registering anything, and a headless stderr carries only dsh's own diagnostics, so the rail pins the negative (no `vllmc-editor-tools` row, no phonebook directory) and `harness:bridge-check` keeps the positive proof. Two composition facts fell out, written into the rail's row in [harness.md](./harness.md): the scratch directory is its own git root, because the loader walks to the nearest `.git` and a boot had been carrying the developer's own `AGENTS.md`; and a headless profile holds no `preset-*` rows, which is where the product hangs the instruction loader, so the rail inserts that row and points the loader's `homeDir` at the scratch to keep another machine's personal law out of the run. A green probe on an uncertified line now speaks for those seams as well as for the adapter.
4. **Run it where nobody has to remember.** The boot check needs no model server and no third-party service: the backend is a loopback wiretap, the search engine is a fake, and the candidate's npm download is the only network hop. It is a natural nightly job (Node and pnpm, no secrets), with the drift rail going red the day upstream moves. The alternative is a scheduled run on one developer machine, which stops the week that machine does.
5. **Fix the door users already have.** `#vllm-copilot.harness.dshVersion#` accepts `latest` and **Install or Update Harness…** offers it, so running today's upstream needs no new build from us. Half of it landed 2026-12-19: the picker states the consequence for `latest` and for an exact pin, the input's example quotes the certified version instead of a number from some past release, and a hand-pinned version other than the certified one is named at **Start**, with one button that clears the pin, because the plugin this build stages loads on the certified release alone and nothing else. Still open: quoting what the picked build asks of Node beside what the machine has, which matters most from the moment `latest` names a line we have not adopted.

**Build trigger:** fired twice over until 2026-12-17, when the second failure became a legible refusal, and the refusal itself became the bug. Sequence: `--probe next` has been run and the covered surface survives rc.4, so next is layer 3, the four soft seams, checked on that candidate; then read the `docs/upgrade-guide/v0.2.2-rc.5/` and `v0.2.3-alpha.*/` guides; then migrate the six host rows as one coherent unit against whatever rc is current that day; then `--adopt`, which refuses to write the pin until a real boot certifies it. Raising this machine's Node into `^24.22.3 || >=26.13.1` was the open half of that sentence and it closed on 2026-12-17 with 26.15.0, so the undici fixes are in and no step above is gated on it. Re-probe before scheduling the migration: upstream has moved these APIs inside rc bumps before, so a plan written against rc.4 may be written against sand by adoption day.

**Costs:** touches every file in `dsh/plugin/`; verification is `npm run harness:bridge-check` plus a manual pass over the editor tools, the one seam no offline rail can reach. Layer 1 landed 2026-12-17 inside one day, and layer 3 the same day, so the order is now the migration itself, with layers 2 and 4 waiting on someone scheduling them and layer 5 on wording. **Priority:** P2. **Effort:** Medium-High, dominated by the tool-registry and Session-lifecycle migrations.

**Landed 2026-12-19 on the `harness-0.3.0` branch.** `--adopt 0.3.0-rc.4` certified the candidate with a real boot and rewrote the pin, the peer range and `requiresNode` in one act. Six commits, each one verified against the candidate rather than against the pin it replaced: the two DeepSeek rows the new line mounts joined `PRIVACY_ROWS` under a derivation rule instead of a version stamp; Chat sessions got the editor children and lost the persona that told the model it was DeepSeek; the subagent policy plugin was deleted, because from 0.2.3 the vendor reads its settings row on every delegation call and an appended session event is dead code that reads like a policy; disposal moved to `ctx.effect`, after a sweep proved cordis fires no `dispose` event for the seven listeners we had registered; `editor-open.js` moved onto `desktopFiles.open`, the service that took native file opens out of the session namespace; and the boot rail mounts the `workspace-files` row so it can see that seam at all. The web composition disables 12 rows, and that number is what the bridge-check floor is measured against rather than guessed at. The tool-registry and Session-lifecycle migrations this entry feared turned out not to touch us: our tool registration already rides the tool service, and we never construct a Session through the removed API. What is left is the human half, one `harness:bridge-check` on a real editor window including one manual native "Open" watched landing in that window, plus a re-measure of live profile reload, last measured on the previous line. The upgrade path was walked through the same day and got its own commits: the **Install or Update…** row states installed against certified, a start that is about to replace the runtime says which versions in its progress card, a hand-pinned version the staged plugin refuses is a question before the boot instead of an empty model list after it, and a plugin or profile row dsh refused to activate is a notification with a log button rather than one line in the output panel.

### Subagent model selection: read the ruling again before adopting

Our any-to-any default is a first-writer race inside upstream's own contract, and the 0.3 line retires the track it runs on. The event type is upstream's: `dsh-session` lists `subagent/model-selection-policy` among its session event types (`lib/index.js:68` in any install), and upstream writes it as well, from the Plugins -> Official -> Subagent card, which on the certified pin appends at `dsh-tool-subagent/lib/model-selection-settings.js:100` and reads the first recorded policy back at `:53`. `dsh/plugin/subagent-models.js:158` enumerates the live catalog through `ctx.llm` and appends its own list, registering with `prepend: true` (`:161`) so our full route list lands before upstream's static one and wins. The candidate removes both halves: the same file now offers only `allowedRoutes()` (`:62`), its README:77 says that earlier policy events are ignored, and README:117 keeps the declaration solely so released Session logs stay readable. Nothing fails when this happens, which is why it needs reading rather than a green boot.

Three questions to settle before `--adopt`, none of them answerable from a changelog:

1. Does the generated settings row alone keep any-to-any honest? `dsh/plugin/cordis.patch.yml:40` writes `enabled` and `allowedModels` from the snapshot at composition time, while the candidate's delegation path reads that Host service on every call. A model added to the registry after a session started may be missing from a list the retired event used to refresh each session. If the row turns out stale, the fix is a row that recomputes, and the event stays deleted.
2. Upstream added a sharp edge: an enabled setting whose route list is empty, malformed or repeated rejects every delegation with `INVALID_MODEL_SELECTION_SETTINGS` (README:77). Our `!!js` derives `enabled` from a non-empty model list, so the healthy path cannot produce that shape, and a snapshot written by a half-finished registry sync might. Test it with a snapshot whose `config.models` is empty, and confirm the failure text a user sees.
3. Subagent model switching is now user-visible: `list_subagent_models` plus `provider`, `model` and `reasoning_effort` fields on spawn, discovery and route fields enabled in the Web and Desktop presets and disabled on fork. Our authorization list therefore decides what the picker offers, which makes it a feature surface rather than only a policy. Decide what we want that picker to show.

The Default Subagent Model entry earlier in this file assumes our seam owns session policy seeding. On 0.3 that assumption is void, and the cheapest shape of that idea may be upstream's own setting written by us with no plugin code in the loop.

### The 0.3 surfaces we inherit without deciding

Most of the release arrives through composition and costs us nothing: connector management with the Codex and Claude Code import, the worktree and git surface, trajectory by instruction source, `/side`, compaction previews, timeline plugins, plugin-market Git repositories, session auto-resume. Five rows and one preset were undecided. The owner's ruling of 2026-12-18 settled them by one test: a feature stays if it works with no connection to DeepSeek, and anything that reaches a DeepSeek endpoint or consumes `ctx.deepseekAuth` goes. What follows is what the branch did with it, in `dsh/shared/overlay.mjs` and on `harness-0.3.0`.

- `deepseek-auth` and `deepseek-chat-import`: both are in `PRIVACY_ROWS` now, and the list states its derivation instead of a version stamp: a package belongs here if it names `deepseek.com` or asks for `deepseekAuth`, because the voice packages name no URL and pass a URL scan as local.
- `preset-chat`: mounted, so Chat sessions get the editor tools and the instruction files like every other session. Its persona needed more than mounting. dsh ships it as `prefix: 该助手为DeepSeek，由深度求索公司创造。` with `complete: true`, and `@deepseek-ai/dsh-persona` documents `complete` as making that prefix the whole system prompt, so a Chat session suppressed our persona, our instruction law and every tool description while announcing an assistant this product cannot offer: no user of ours has a DeepSeek account, and none of our models is one. The generated preset configs now restate a persona child that claims DeepSeek or sets `complete`, and carry an honest one verbatim.
- Computer Use: local, so it stays, which matters more on this line because the feature moved from a bundle to a per-profile setting that ships ON. Consent stays at its `elicit` default and the workspace default sits inside the harness home.
- Personalized recommendations: local composition, stays on. Cloud voice input and read-aloud: they arrive only through the two optional bundles we do not install, and read-aloud has no local backend at all, so there is no row for us to disable and no feature to promise.

`PRIVACY_ROWS` was verified against `0.2.0-rc.2` and re-derived on the candidate on 2026-12-19. A headless composition carries none of these rows, so the count that proves them lives in `harness:bridge-check`, in the composition that actually mounts them.
