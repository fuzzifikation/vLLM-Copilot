# Configuration Reference

> **Quick start:** Run **Add or Reconfigure Server/Model** from the Command Palette to auto-generate model entries. Use this reference when you need to customize advanced settings.

> **Copilot can write this for you:** the extension registers an on-demand **Language Model Tool** (`vllm-copilot_model_schema`) that hands Copilot Chat the model-entry JSON schema plus the parameter resolution rules. Just ask in chat - e.g. *"give my Qwen3.6 model high and none reasoning modes"* - and Copilot will generate a valid `vllm-copilot.models` entry. The tool serves the bundled `schemas/vllm-copilot-models.schema.json`; no workspace files are created. If your AI doesn't pick it up automatically, force-attach it by typing `#vllmModelSchema` in the chat input.

> **What the editor rejects:** a model entry may contain only the fields documented below (an unknown field is a squiggle, not a typo the extension tolerates), `id` and `server` must be non-empty, and `model`, `messages`, `stream` and `stream_options` inside `defaultParams` or a `modelModes` entry are forbidden - the extension owns those four and drops them from the request. Any other request-param key is accepted and forwarded to the backend verbatim, and out-of-range sampling values get a warning line in Output rather than a squiggle. One deliberate exception: a **migration-orphan** entry (a pre-registry model whose legacy inline `serverUrl` was unusable, so the registry migration kept it verbatim rather than delete your settings) still carries those old fields and squiggles until you set its `server`.

All settings are under `vllm-copilot` in VS Code Settings (`Ctrl+,`, search `vllm`). There are nine top-level settings: `vllm-copilot.servers` (array of **server entries** - endpoints, backend type, label), `vllm-copilot.serverHeaders` (per-server credentials, User settings only), `vllm-copilot.models` (array of per-model entries), `vllm-copilot.systemMessageCapture` (capture system messages to `.vllm/system-messages.json`), `vllm-copilot.enableFileLogging` (request/response logs), `vllm-copilot.logBodyLimit` (log truncation), `vllm-copilot.fixEmptyToolParameters` (inject empty schema into parameterless tool definitions), `vllm-copilot.dashboard.pollIntervalMs` (metrics polling), and `vllm-copilot.statusBar.enabled` (last-request status bar item). The optional harness keeps its own keys under `vllm-copilot.harness.`: [DeepSeek Harness settings](#deepseek-harness-settings).

**Servers and models are separate.** A server entry owns `serverUrl`, `serverType` and its display label; its credentials own a place of their own in `vllm-copilot.serverHeaders`, keyed by the entry `id`. A model entry references its server by `server` id and owns everything model-scoped (token budgets, capabilities, params). There is no default or global server: a registry entry is used only because a model references it.

**Per-project overrides.** `vllm-copilot.servers` and `vllm-copilot.models` are window-scoped: a copy of either key in a workspace `.vscode/settings.json` **replaces** the User value for that folder - different projects can run on different servers and model sets. When a workspace copy is in effect, extension commands and the Dashboard edit that workspace copy (writes always land in the layer you can see). Only do this in folders you trust: the workspace file decides which servers receive your requests. It cannot supply or redirect stored credentials: `requestHeaders` inside any server entry is ignored, stored headers are attached only to servers the User-layer registry defines, and commands refuse to save non-empty credentials to a workspace target because no request would send them.

---

## Server Entry Fields (`vllm-copilot.servers`)

| Field | Default | Description |
|-------|:-------:|-------------|
| `id` | - | **Required.** Unique key referenced by each model's `server`. The Add flow generates a slug from the host/port (e.g. `localhost-8000`; colliding slugs get `-2`, `-3`, …). The id is the server's identity (dashboard node, metrics engine, Deep-Dive panel) and its stable write target. |
| `serverUrl` | - | **Required.** Server URL (OpenAI-compatible). |
| `serverType` | `vllm` | Backend protocol. `vllm` \| `lmstudio` \| `llamacpp` \| `ollama` \| `openrouter` \| `umixer`. **Set automatically by Add Server**, and auto-detected in Model Settings for unconfigured servers. Missing means `vllm` unless the temporary gateway rollout finds an untyped entry that identifies itself as umixer during its once-per-window check. Set `serverType` explicitly to pin routing and skip that check. `umixer` is a [Unified Mixers gateway](https://unifiedmixers.org) - an upcoming highly efficient Rust gateway in internal testing - one URL and one bearer token fronting many model servers; the gateway itself gets no Dashboard row: each backend behind it appears as its own card (labeled `… (via <gateway>)`), polled through the gateway's own relay. |
| `displayName` | - | Optional **server label** shown in the Dashboard tree and the Model Settings server dropdown instead of the raw URL (e.g. `"IT Server for GLM5.2"`). Set with **Rename** (right-click a server node in the Dashboard; for a `umixer` gateway, which has no row, use **Manage Gateway Server (umixer)** in the Command Palette): the label belongs to exactly the registry entry you address, so entries sharing one URL (two OpenRouter keys, two gateway tenants) each carry their own. Empty/omitted shows the URL. |
| `requestHeaders` | - | **Removed.** Headers belong in `vllm-copilot.serverHeaders`, under the entry's `id`. A copy left here is ignored in every layer and never sent. A write through the Dashboard or a command omits the field from the User registry; a workspace file is never rewritten by migration. |

Entry `id` is the identity used by models, dashboard cards, and commands. Two entries may share one URL under different ids, including the same endpoint behind different credentials. The normalized URL plus sanitized headers only answers whether a proposed entry matches an existing connection during add or migration.

## Server Credentials (`vllm-copilot.serverHeaders`)

An object keyed by server entry `id`, each value mapping HTTP header names to string values: `{ "localhost-8000": { "Authorization": "Bearer <token>" } }`. The header map is authoritative for that id. Values are plain text in User settings by design; an extension in the same window can read them, so use scoped, revocable tokens.

- **Scope and trust.** Only the User settings layer is read. When a workspace or workspace-folder `servers` array overrides the User list, visible entries receive no stored credentials, even if they reuse an id from your map. An old `requestHeaders` field in any layer is stripped at the read and ignored. Non-empty credentials aimed at a workspace write target are refused before either setting is written.
- **Settings Sync.** The setting is declared `ignoreSync`, so VS Code's Settings Sync omits the whole key by default while the registry and model list keep syncing. This is a manifest default, not an unbreakable lock: an explicit `-vllm-copilot.serverHeaders` entry in `settingsSync.ignoredSettings` can force it into sync, so do not add one. Uninstalling the extension removes the declaration; clear remaining keys first if that matters. Do not add `disallowSyncIgnore`: it means the opposite of what its name suggests and forces a setting into sync.
- **Migration.** On first activation after upgrading, usable headers in User-layer `servers` entries are sanitized, copied here under their ids, and then removed from the synced User registry. An id already present here keeps your value. Workspace-file headers are not copied, read, or rewritten; their ids are logged without values so the file's owner can delete them. A blocked write stays armed for the next start. When VS Code's automatic Restart Extensions after installing the update has not registered this new setting yet, the migration leaves the old copies in place and opens a modal **Reload Window** prompt; that full reload finishes the move.
- **Removal and orphans.** Removing a User-layer server or rolling back an add clears its stored headers when no User-layer server entry names the id any more. Activation also prunes ids the User registry does not name, including a key for a workspace-only id (no request could attach it), without logging values and without a prior warning. A hand-edited orphan can surface in Model Settings warnings before the next start. If the User registry is absent or unreadable, pruning deletes nothing.
- **What migration does not undo.** Scrubbing the local synced registry stops the old in-entry copies from being uploaded again, but versions Settings Sync already uploaded, including its retained history, and copies still held by a signed-in device running an older version, are not recalled. Update the other devices; clear the cloud sync data or rotate the affected tokens if that matters.

## Model Entry Fields

| Field | Default | Description |
|-------|:-------:|-------------|
| `id` | - | **Required.** Unique entry key. Add flow sets this to `"<model> on <host>"`. |
| `server` | - | **Required.** The `id` of this model's entry in `vllm-copilot.servers`. Models never carry URLs, auth headers, server types, or server labels. A dangling ref (no such entry) makes the model unusable - fix the ref or re-run **Add or Reconfigure Server/Model**. |
| `provider` | - | ⚡ **OpenRouter only.** The exact provider slug (from `GET /api/v1/models/{id}/endpoints`) to force routing to that provider via `provider: { only: [slug] }`. Use the **Provider** dropdown in Model Settings - never hand-derive. Omitted/empty = Auto. |
| `routingMode` | `standard` | ⚡ **OpenRouter only.** How OpenRouter sorts/chooses among eligible providers when routing is **Auto** (no `provider` pinned): `standard` (price-weighted load balancing, no suffix), `nitro` (throughput-first + priority tier → wire id `:nitro`), `exacto` (quality/tool-calling-first → wire id `:exacto`). Ignored when a provider is pinned. Set via the **Routing** dropdown in Model Settings. |
| `vllmModelId` | same as `id` | Actual model ID on the vLLM server (for aliases). On a `umixer` gateway server it may carry the gateway's mode suffix (`qwen3.8:Think`) - the gateway resolves the suffix and the catalog never advertises it. |
| `displayName` | same as `id` | Human-readable name in the model picker. |
| `family` | auto-detected | Model family (e.g. `qwen3_5`, `llama`). From HuggingFace or extracted from model ID. |
| `maxOutputTokens` | `4096` | Max tokens per response - a **number**, or an ordered **array** of token counts. An array renders a **second, independent model-picker dropdown** ("Output Length"), decoupled from `modelModes` (behavior): the **first element is the default AND the desired output budget**; entries above the model's clamped ceiling are dropped (if the head drops, the next survivor becomes default). When the dropdown is shown, the user's pick **owns** the request's `max_tokens` - outranking any per-mode/`defaultParams` `max_tokens` - **and is the advertised output budget**: a pick change re-publishes model metadata (same mechanism as mode switches), so a shorter pick grows the advertised prompt budget (context − output). Omit the array (or provide <2 usable values) for no dropdown - there is no auto-derived menu at runtime; the **Add / Auto-Configure flow writes one for every backend** when the output budget exceeds 16384 (a halving ladder down to 16384, default = rung closest to 10% of the window). Preset budgets from `model-configs/` are fitted to the window the server actually reports, so a model card written for 1M context cannot squeeze the prompt on your IT department's 131k host. **Do not combine an array with `max_tokens` in `modelModes`/`defaultParams`:** VS Code delivers the dropdown's default even when untouched, so those values become completely dead config - the picker replaces that layer, it does not merely outrank it. |
| `maxInputTokens` | computed | Auto-computed as the server context window minus the **effective output budget** (resolved `max_tokens`: Output Length pick when `maxOutputTokens` is an array > `modelModes` entry > `defaultParams.max_tokens` > budget). Set only to reduce further - an explicit pin owns the split, so a shorter output-length pick then no longer grows the input budget. |
| `contextWindow` | unset | Hidden compatibility fallback. Used only when the requested model exists in `/v1/models` but its entry omits a positive `max_model_len`; a server-reported window always wins. Whole number above 50,000, because below that Copilot has no usable headroom. |
| `promptCache` | `on` | ⚡ **OpenRouter only, `anthropic/*` models.** Prompt caching directive. `on`: repeat turns read at about 0.1x after a 1.25x cache write, with a 5-minute TTL re-armed free on each hit. `1h`: 1-hour TTL at 2x write cost, for turns more than 5 minutes apart. `off`: never send. Ignored for other families, which cache implicitly for free. |
| `estimateCharsPerToken` | `3.5` | Chars-per-token for local token estimation. |
| `defaultParams` | - | Model-scope generation params - the baseline the rungs deviate from. Unset params are omitted, so the server's default applies. Layered under `modelModes`. |
| `modelModes` | - | Switchable parameter presets keyed by mode identifier. A plain reasoning rung takes the harness effort token (`none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, `ultra`), so VS Code shows its own effort label and no alias table is needed; a mode that is a behavior keeps a descriptive name such as `Think-Coding`. Use ASCII letters, digits and hyphens for new identifiers. Declare a parameter once in `defaultParams` when every mode declares it and at most one mode sends a different value - the outlier overrides the baseline anyway. Parameters that genuinely differ across modes stay in the modes. Bundled modes are applied by **Add or Reconfigure Server/Model**; recognized legacy names migrate automatically without replacing parameters. Custom names remain supported. See [migration policy](../model-configs/README.md#mode-identifiers-and-migration). |
| `copilotHarnessMapping` | - | Aliases Copilot harness effort values (`none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, `ultra`) to descriptively named `modelModes` entries. A mode already named after an effort token needs no entry, and an identity alias is dead config. Local retains descriptive labels and unmapped modes; the Copilot harness exposes the aliased effort choices. Targets must exist, each mode is aliased at most once, and no effort may alias a name another mode uses. Invalid mappings - including one that leaves a descriptively named default mode unaliased, unless that default is itself an effort token - warn and retain Local choices. Alias every descriptive mode that is a rung above or below another so the harness labels it too; a mode that is a domain rather than a depth may stay Local-only. Keep beside `modelModes`, never inside request params. See [preset mapping policy and existing-chat guidance](../model-configs/README.md#copilot-harness-mapping). |
| `defaultMode` | first mode | Which mode is active before the user picks one. |
| `capabilities.toolCalling` | `true` | Model supports tool/function calling. |
| `capabilities.imageInput` | `false` | Model supports vision/image input. |
| `streamInactivityTimeout` | `0` (off) | SSE stream timeout in ms. `0` = wait indefinitely. |
| `initialResponseTimeoutMs` | `600000` | Budget in ms for the server to send the **first response headers**. `0` = wait indefinitely. Raise it if the server is slow to start responding (model loading / queue backlog). |
| `autoContinueRetries` | `1` | Shared retry budget for empty/truncated responses and replayable mid-stream server errors before answer text or a tool call reaches Copilot. Invalid values are clamped safely; `0` = off. |
| `systemMessageReplacementsFile` | - | Path to a JSON file of `{ ruleName, find, replace }` pairs applied to every system message. See [System Message Replacements](#system-message-replacements) below. |
| `cost` | - | Optional per-model cost rates for the dashboard **Token Usage** tracker (per 1,000,000 tokens). See [Token Usage & Cost](#token-usage--cost) below. |

**Resolution chain (highest wins):** server defaults (unset params are omitted from the request) → model `defaultParams` → the selected `modelModes` entry.

### Backend-specific context resolution

The context window comes from the **backend's own documented endpoint** (never guessed, never fabricated - a model without one is refused):

| `serverType` | Endpoint | Field |
|---|---|---|
| `vllm` | `GET /v1/models` | matching `data[].max_model_len` |
| `umixer` | `GET /v1/models` (the gateway catalog) | matching `data[].max_model_len` - filled only when the operator stated a `contextWindow` in the gateway settings; the gateway advertises no number it was not given |
| `lmstudio` | `GET /api/v1/models` | matching loaded instance `config.context_length`, else `max_context_length` |
| `llamacpp` | `GET /props?model=<encoded id>` | `default_generation_settings.n_ctx` |
| `ollama` | `GET /api/ps` | matching `models[].context_length` (model must be loaded) |
| `openrouter` | `GET https://openrouter.ai/api/v1/models` (the **catalog**) | match the requested id **verbatim** (variants are separate entries); `context_length` → `top_provider.context_length` (smallest positive wins); output ceiling from `top_provider.max_completion_tokens` / `per_request_limits.completion_tokens`, falling back to 10% of the window (capped). The exact-model endpoint is deliberately NOT used - it resolves variants inconsistently. |

One hidden compatibility fallback exists for metadata-stripping gateways: when the requested model has a matching `/v1/models` row but that row omits a positive `max_model_len`, the model's optional **`contextWindow`** field supplies the missing value. A server-reported window always wins. The value must be a whole number **above 50,000** tokens - below that Copilot has no usable headroom, so a sub-50k fallback would only relocate the failure. The field appears only through the Add/Auto-Configure prompt, **Test & Refresh**'s "Set Context Window" action, or direct settings editing.

`maxInputTokens` is computed from that window (window minus the effective output budget, the resolved `max_tokens`) and can only clamp it further. The picker is a live inventory: a model is listed only while its server answers and reports a real context window for it. An unreachable server, or a model the server does not currently serve, drops the model from the picker; it reappears on its own once the server serves it again (silent lookups are cached for about a minute, deliberate refreshes like settings changes, **Test & Refresh Models**, mode or output-length picks, and a request that fails to connect always probe live). Budgets are never fabricated and no health state is persisted across restarts.

---

## Parameters for `defaultParams` and `modelModes`

Any vLLM chat body field except `model`, `messages`, `stream`, `stream_options`. *(vLLM-only)* marks params OpenAI does not accept.

> **Note:** `max_tokens` sets the **output budget** for its scope. In a `modelModes` entry it gives that mode its own response ceiling; in `defaultParams` it sets the model-scope budget. It overrides `maxOutputTokens` for the request and is clamped to the model's context window and the server-reported output ceiling. Prefer per-mode via `modelModes`. **If `maxOutputTokens` is an array, the user's dropdown selection overrides every `max_tokens` layer above** - modes then describe behavior only, not length.

| Param | Description |
|-------|-------------|
| `temperature` | Sampling temperature (0–2). Omitted when unset - the server's default applies. `0` = greedy |
| `top_p` | Nucleus sampling threshold (0–1). Omitted when unset - the server's default applies |
| `max_tokens` | Output budget for this scope. Overrides `maxOutputTokens` (clamped to the context window and the server-reported output ceiling). Set per-mode via `modelModes` to give a mode its own response ceiling. Superseded by the Output Length pick when `maxOutputTokens` is an array |
| `top_k` | Top-k sampling (int). −1 = disabled *(vLLM-only)* |
| `min_p` | Minimum probability threshold (0–1) *(vLLM-only)* |
| `presence_penalty` | Topic-repetition discouragement (−2 to 2) |
| `frequency_penalty` | Token-repetition discouragement (−2 to 2) |
| `repetition_penalty` | Repetition penalty (1.0 = none) *(vLLM-only)* |
| `length_penalty` | Beam-search length penalty (1.0 = none) *(vLLM-only)* |
| `seed` | Random seed for reproducibility |
| `stop` | Stop sequences (string or array of strings) |
| `stop_token_ids` | Stop on token IDs *(vLLM-only)* |
| `include_stop_str_in_output` | Include the stop string in output (default false) *(vLLM-only)* |
| `ignore_eos` | Ignore EOS and keep generating (use with `min_tokens`) *(vLLM-only)* |
| `min_tokens` | Minimum output tokens before stop sequences are honored |
| `skip_special_tokens` | Strip special tokens from output (default true) *(vLLM-only)* |
| `spaces_between_special_tokens` | Insert spaces between special tokens (default true) *(vLLM-only)* |
| `truncate_prompt_tokens` | Cap prompt length server-side (−1 = none) *(vLLM-only)* |
| `thinking_token_budget` | Max reasoning tokens (requires `--reasoning-parser`; −1 = unlimited) *(vLLM-only)* |
| `bad_words` | Words the model must not generate *(vLLM-only)* |
| `repetition_detection` | N-gram repetition early-stop: `{ max_pattern_size, min_count, min_pattern_size }` *(vLLM-only)* |
| `structured_outputs` | Token-level constraints: `json`, `regex`, `choice`, or `grammar` (mutually exclusive) *(vLLM-only, ≥ v0.12.0)* |
| `chat_template_kwargs` | vLLM chat template params (e.g. `{ "enable_thinking": true }`) *(vLLM-only)* |
| `reasoning_effort` | Reasoning effort (e.g. `high`, `max`, `none`, `xhigh`). On vLLM this auto-maps to `chat_template_kwargs.enable_thinking` (`high`/`max` → true, `none` → false) |
| `allowed_token_ids` | Restrict generation to these token IDs *(vLLM-only; niche)* |
| `priority` | Scheduling priority - **lower = sooner** (negative outranks the default 0). Requires the server to run with `--scheduling-policy priority`; any non-zero value is rejected by the server otherwise *(vLLM-only)* |

> **Not enabled by default:** `repetition_detection` is **off** unless you add it to a model's `defaultParams` or a mode. The n-gram detector (`max_pattern_size: 5, min_pattern_size: 2, min_count: 3`) triggers on structured output like XML tables, JSON arrays, and code loops - not just actual repetition - so it is opt-in. If you want it, add it per-model: `"repetition_detection": { "max_pattern_size": 5, "min_pattern_size": 2, "min_count": 3 }`.

---

## Dashboard

The **vLLM Dashboard** sidebar shows live metrics for each configured vLLM server. Open it with the **V** icon in the activity bar (left sidebar). Command alternative: **View → vLLM-Copilot → Dashboard**.

### Server Metrics (per server, collapsible)

| Metric | Source | Description |
|---|---|---|
| **Models** | `/v1/models` + Prometheus + config | All served model names/aliases (collapsible subtree) |
| **Context Window** | `/v1/models` | `max_model_len` from server, formatted as "32k" |
| **KV Cache** | Prometheus `kv_cache_usage_perc` | GPU KV cache utilization (0–100%) |
| **KV Cache Hit** | Prometheus `prompt_tokens_total` vs `prompt_tokens_cached_total` | Percentage of tokens served from KV cache |
| **Avg TTFT** | Prometheus `time_to_first_token_seconds` | Time to first token (ms) |
| **Speed** | Prometheus `request_generation_tokens` ÷ `request_decode_time_seconds`, and `request_prompt_tokens` ÷ `request_prefill_time_seconds` | `Output` = Σ generation tokens / Σ decode time (tok/s, output-only - excludes prefill). `Prefill` = Σ prompt tokens / Σ prefill time (tok/s, includes cache-served tokens). Falls back to TPOT inversion when the pooled metric is absent |
| **Running** | Prometheus `num_requests_running` | Active requests being processed |
| **Waiting** | Prometheus `num_requests_waiting` | Requests queued, waiting for GPU |
| **Spec Decode** | Prometheus `spec_decode_*` | Speculative decoding (any method - MTP, EAGLE, ngram, ...): acceptance %, mean draft depth, total drafts (only when active). Expands to **Draft positions** when the server reports per-position counters |
| **Draft positions** (child of Spec Decode) | Prometheus `spec_decode_num_accepted_tokens_per_pos_total` | Per-position acceptance: P(draft token at depth p survives verification), shallowest first |
| **Preemptions** | Prometheus `num_preemptions_total` | Only shown when > 0 |
| **Evictions** | Prometheus `request_eviction_total` | Only shown when > 0 |

### Settings

| Setting | Default | Description |
|---|---|---|
| `vllm-copilot.dashboard.pollIntervalMs` | `15000` | How often to refresh metrics (ms). Click **Refresh Interval** in the sidebar to change - enter `15s`, `30s`, `1m`, etc. Also editable in Settings |
| `vllm-copilot.statusBar.enabled` | `true` | Show the last request in the status bar: the model's glyph (OpenRouter or vLLM) and its generation speed. Hover reports that reply's cost, token split and timings plus session maxima; the speed maxima count only runs decoding for at least 3 s, since shorter runs cannot be measured reliably from the client. Click opens the Dashboard. Appears after the first completed request. It sits on the right end of the bar, immediately beside the **DSH** pill when the harness is installed; the two number different traffic, this window's Copilot replies and the harness's own turns |

### Last Request Details

Under each server in the Dashboard tree, a collapsible **Last Request** node shows detailed stats from the most recent completed request:

| Field | Source | Description |
|---|---|---|
| **Model** | Config | Model ID used for the request |
| **Time** | Local | Relative timestamp (e.g. "12s ago") |
| **Input tokens** | vLLM usage | Prompt tokens consumed |
| **Output tokens** | vLLM usage | Completion tokens generated |
| **Total tokens** | vLLM usage | Sum of input + output + reasoning |
| **Cached tokens** | vLLM usage | Tokens served from KV cache (requires `--enable-prompt-tokens-details`) |
| **Cache creation** | vLLM usage | Cache tokens created during this request (requires `--enable-prompt-tokens-details`) |
| **Reasoning tokens** | vLLM usage | Tokens spent in thinking/reasoning (if applicable) |
| **Queue time** | Per-request metrics | Time spent in queue before generation (requires `--enable-per-request-metrics`) |
| **TTFT** | Per-request metrics | Time to first token (requires `--enable-per-request-metrics`) |
| **Generation time** | Per-request metrics | Total generation duration (requires `--enable-per-request-metrics`) |
| **Throughput** | Derived | Output tokens / generation time |

When server flags aren't set, the node shows a hint: "Start vLLM with `--enable-prompt-tokens-details` and `--enable-per-request-metrics` for full details."

> **Cost row:** when the model has a `cost` config, the Last Request node also shows a **Cost** row - the estimated cost of that single request, derived from the model's per-1M rates. This is the per-prompt money-verification view.

### Token Usage & Cost

Under each server, a collapsible **Token Usage and Cost** node shows **cumulative** token consumption across all requests (not just the last one). It updates **immediately** after every completed prompt - it does not wait for the metrics poll interval. The node is **model-first**: one collapsible entry per model (labeled by `displayName`), each with **Today** and **Overall** rows. **OpenRouter servers do not show this node** - every relay model already carries its own token/cost rows in its expanded details, so a server-level aggregate would be pure duplication. (Usage is still recorded, and **Reset Usage** stays available via the palette command.)

| Row | Description |
|---|---|
| **Model node** | One collapsible entry per model; its description carries the price: `$11.51 today and $31.13 total` (today's cost + all-time cost). |
| **Today** | Today's tokens: `800k in · 200k cached · 500k out` (price is on the model line above). |
| **Overall** | All-time tokens plus `· started 5d ago` (when recording began). |
| **Reset Usage** | Right-click the **Token Usage and Cost** node → clear all usage for this server (all-time, daily, started-at). The Last Request node is kept. |

The price sits on the **model line** (its collapsed summary: `$11.51 today and $31.13 total`); the **Today / Overall** rows are token-only - `800k in · 200k cached · 500k out`, where `in` **excludes** cache and `in + cached = total input` (cached = cache-*read* input tokens). Costs use **fine precision** - sub-cent amounts keep up to 6 decimals (`$0.0007`) rather than collapsing to `$0.00`. **OpenRouter models prefer their actual reported cost (`usage.cost`) when present**, falling back to the configured per-1M rates; the two are never summed. Token counts abbreviate to three significant figures. **There is no server-level cost sum** - each model carries its own rate, and summing them is the user's call. Currency is USD only; an unrecognised hand-edited `currency` falls back to its raw label so a non-dollar amount never renders as a wrong `$`; no currency library is bundled.

**Entry points (right-click the Token Usage and Cost node):** **Set Cost…** configures the per-1M rates through guided prompts (model → input/output/cached-input → currency) and writes the `cost` block for you; **Reset Usage** clears the server's counters. The dashboard re-renders immediately after either.

**Cost configuration** - optional per-model rates, in **currency units per 1,000,000 tokens**:

```jsonc
"vllm-copilot.models": [
  {
    "id": "deepseek-v4 on localhost-8000",
    "vllmModelId": "DeepSeek/V4-Flash",
    "server": "localhost-8000",
    "cost": {
      "input": 0.14,        // $ per 1M fresh (uncached) input tokens
      "output": 0.28,       // $ per 1M output tokens (includes reasoning)
      "cachedInput": 0.014, // $ per 1M cache-read input tokens
      "currency": "USD"     // display unit; default "USD"
    }
  }
]
```

- **All rates are per 1,000,000 tokens.** Most providers publish per-1M prices (OpenAI, Anthropic, DeepSeek); if yours bills per 1K, multiply by 1000.
- **`currency`** is a display label only - USD is the only unit used, and the Set Cost command writes it automatically. It exists so a hand-edited settings.json shows an unrecognised unit verbatim rather than a wrong `$`.
- **Rates are derived at render time, never stored.** Edit a rate and every historical total re-prices instantly - no migration.
- **Omit `cost` or set all rates to `0`** → no cost lines for that model (e.g. a free local server).
- **Cost formula** (per request/bucket): `(prompt − cached)/1M × input + cached/1M × cachedInput + completion/1M × output`. Fresh input is priced at `input`; cache-read input at `cachedInput`.

**Reset via command palette** - `vLLM-Copilot: Reset Usage` lets you pick *All servers* or a single server.

---

## Typical Example

A working chat model - minimum viable config. No modes, no custom params, just a model pointing at a registered server. Everything else uses defaults (`maxOutputTokens: 4096`; sampling params are omitted so the server's defaults apply):

```json
"vllm-copilot.servers": [
  { "id": "localhost-8000", "serverUrl": "http://localhost:8000" }
],
"vllm-copilot.models": [
  {
    "id": "Qwen/Qwen3.6-27B on localhost-8000",
    "vllmModelId": "Qwen/Qwen3.6-27B",
    "server": "localhost-8000"
  }
]
```

> **Tip:** Run **Add or Reconfigure Server/Model** to generate this - it auto-detects `family`, `max_model_len`, and capabilities, and applies a bundled preset if one fits.

---

## Full Syntax Reference

> ⚠️ **This is a syntax reference, not a recommended starting point.** Do not copy these values - they cover every supported field/param so you can see the JSON shape. For real starting points, use **Add or Reconfigure Server/Model** or see the [Typical Example](#typical-example) above.

```jsonc
"vllm-copilot.servers": [
  {
    "id": "localhost-8000",                            // required; referenced by each model's "server"
    "serverUrl": "http://localhost:8000",              // required
    "serverType": "vllm",                              // vllm | lmstudio | llamacpp | ollama | openrouter | umixer (default vllm)
    "displayName": "IT Server for GLM5.2",             // optional Dashboard label (Rename writes this)
  }
],
"vllm-copilot.serverHeaders": {                        // the one setting Settings Sync does not carry
  "localhost-8000": { "Authorization": "Bearer <your-token>" }
},
```

```jsonc
"vllm-copilot.models": [
  {
    // ── Identity ───────────────────────────────────────────
    "id": "Qwen/Qwen3.6-27B on localhost-8000",   // required; unique preset key (Add flow: "<model> on <server entry id>")
    "vllmModelId": "Qwen/Qwen3.6-27B",            // server-side model ID (use for aliases)
    "displayName": "Qwen 3.6 27B (debug)",            // picker label
    "family": "qwen3_5",                               // picker grouping; auto-detected from HF

    // ── Server (registry reference) ─────────────────────────
    "server": "localhost-8000",                        // required; id of this model's entry in vllm-copilot.servers

    // ── Token budgets ─────────────────────────────────────
    // `max_model_len` (context window) is auto-discovered from /v1/models - do NOT set it here.
    "maxOutputTokens": 8192,                           // max tokens per response (default 4096)
    "maxInputTokens": 28672,                           // optional; clamp below (window − effective output budget)
    "estimateCharsPerToken": 3.5,                      // for local token estimation (default 3.5)

    // ── Capabilities ──────────────────────────────────────
    "capabilities": {
      "toolCalling": true,                             // default true
      "imageInput": false                             // default false
    },

    // ── Stream & retry ────────────────────────────────────
    "streamInactivityTimeout": 30000,                  // ms with no SSE data before abort; 0 = wait forever
    "initialResponseTimeoutMs": 600000,                // ms for the server to send the first response headers; 0 = wait forever
    "autoContinueRetries": 1,                          // shared budget for incomplete responses + replayable early server errors; 0 = off

    // ── System message replacements (optional) ────────────
    "systemMessageReplacementsFile": ".vllm/prompt-replacements.json",

    // ── defaultParams: always-on, model-scope ────────────
    // Layered under selected mode. Unset sampling params are omitted - the server default applies.
    "defaultParams": {
      // - Standard sampling (OpenAI-compatible) -
      "temperature": 0.7,                // 0–2. 0 = greedy
      "top_p": 0.95,                     // 0–1, nucleus threshold
      "top_k": 40,                       // int; −1 = disabled (vLLM-only)
      "min_p": 0.05,                     // 0–1, minimum probability threshold (vLLM-only)
      "presence_penalty": 0.0,           // −2 to 2
      "frequency_penalty": 0.0,          // −2 to 2
      "repetition_penalty": 1.0,         // 1.0 = none (vLLM-only)
      "length_penalty": 1.0,             // beam-search only; 1.0 = none
      "seed": 42,                        // int for reproducibility; omit for random

      // - Stop conditions -
      "stop": ["\n\nUser:", "\n\n\n"],   // str | list[str]
      "stop_token_ids": [151645, 151643],// list[int] (vLLM-only)
      "include_stop_str_in_output": false,// bool, default false (vLLM-only)
      "ignore_eos": false,               // ⚠️ true = never stops on EOS; use with min_tokens (vLLM-only)
      "min_tokens": 1,                   // ignore stop until N tokens emitted

      // - Output detokenization -
      "skip_special_tokens": true,        // default true (vLLM-only)
      "spaces_between_special_tokens": true, // default true (vLLM-only)
      "truncate_prompt_tokens": -1,      // −1 = none; cap prompt length server-side (vLLM-only)

      // - vLLM-specific features -
      "bad_words": ["I cannot", "I apologize", "As an AI"], // blocked tokens (vLLM-only)
      "repetition_detection": {          // N-gram early-stop; distinct from repetition_penalty (vLLM-only)
        "max_pattern_size": 4,           // longest N-gram tracked
        "min_count": 3,                  // repetitions before stop fires
        "min_pattern_size": 1            // ignore patterns shorter than this
      },
      "thinking_token_budget": 4096,     // reasoning models; −1 = unlimited (needs --reasoning-parser)
      "allowed_token_ids": [13, 330, 1463], // only allow these token IDs (vLLM-only; niche)

      // - Chat template (per-model) -
      "chat_template_kwargs": {           // passed to the tokenizer's chat template
        "enable_thinking": true,
        "preserve_thinking": true
      },

      // - Structured output (pick ONE: json | regex | choice | grammar) -
      // vLLM ≥ v0.12.0. All four are mutually exclusive within one params block.
      "structured_outputs": {
        "json": {
          "type": "object",
          "properties": { "answer": { "type": "string" } },
          "required": ["answer"]
        }
        // "regex": "^\\d{4}-\\d{2}-\\d{2}$"
        // "choice": ["yes", "no"]
        // "grammar": "root ::= [a-z]+"
      }
    },

    // ── modelModes: switchable presets; a plain rung is named with the harness effort token ──
    "modelModes": {
      "high": {                                        // picker shows "High"; params above apply unless overridden here
        "chat_template_kwargs": { "enable_thinking": true, "preserve_thinking": true },
        "top_k": 20,
        "thinking_token_budget": 8192
      },
      "none": {                                        // picker shows "None"
        "chat_template_kwargs": { "enable_thinking": false },
        "temperature": 0.7,
        "top_p": 0.8,
        "presence_penalty": 1.5
      },
      // A behavior, not a rung: it keeps its own name in every picker.
      "Strict JSON": {
        "temperature": 0.1,
        "top_p": 0.1,
        "structured_outputs": { "json": { "type": "object" } }
      },
      "Yes/No": {
        "structured_outputs": { "choice": ["yes", "no"] }
      }
    },
    // Only for descriptively named modes: which mode an effort the user picks should run.
    // A mode already named after the effort resolves itself and needs no entry.
    // Unaliased modes stay Local-only. Never sent to the server.
    "copilotHarnessMapping": {
      "medium": "Strict JSON"
    },
    "defaultMode": "high"                              // must match a modelModes key
  }
]
```

**Verified against vLLM's OpenAI-compatible API reference** (June 2026): every parameter name above is sent verbatim in the request body. Names marked *(vLLM-only)* are accepted by vLLM's Chat API but not by OpenAI. Field semantics, ranges, and defaults match the upstream `SamplingParams` definition.

---

## Multiple Servers with Isolated Auth

Each server id carries its own entry in `vllm-copilot.serverHeaders`; credentials are never shared between ids. The same URL can even be registered twice under different credentials - that is two distinct servers, each probed and called with its own auth:

```json
"vllm-copilot.servers": [
  {
    "id": "remote-gpu",
    "serverUrl": "https://remote-vllm.example.com"
  },
  {
    "id": "remote-gpu-audit",
    "serverUrl": "https://remote-vllm.example.com"
  }
],
"vllm-copilot.serverHeaders": {
  "remote-gpu": { "Authorization": "Bearer <token-A>" },
  "remote-gpu-audit": { "Authorization": "Bearer <token-B>" }
},
"vllm-copilot.models": [
  { "id": "audit-model", "vllmModelId": "Some/Model", "server": "remote-gpu-audit" }
]
```

---

## System Message Replacements

After capturing system messages (see [Personalities & system prompts](./manual.md#personalities--system-prompts) in the Manual), create a JSON file of find/replace rules. Each rule is an exact substring match applied sequentially - empty `replace` removes the matched text. `include` entries splice another file's rules in at their position:

```json
{
  "meta": { "name": "My Personality", "description": "What it does." },
  "rules": [
    {
      "ruleName": "Shorten identity rule",
      "find": "When asked for your name, you must respond with \"GitHub Copilot\". When asked about the model you are using, you must state that you are using",
      "replace": "Your name is Copilot. You use"
    },
    { "include": "prompt-replacements-common.json" }
  ]
}
```

An `include` is only ever a path: absolute, or relative to the **including file's folder** - a bare filename therefore resolves next to the file. That is what the shipped presets use (`{ "include": "prompt-replacements-common.json" }`): the shared boilerplate removals file is seeded right beside them, which keeps personality files - presets and yours - portable byte for byte across machines as long as they sit next to a copy of the shared file. A repeated include (cycle or diamond) resolves once, at its first position; a missing or broken include is skipped with a warning in the Output channel and never discards your own rules. A bare JSON array of rules (no `meta`) still works as the legacy format.

Then set `systemMessageReplacementsFile` on the model entry to point to this file. Relative paths are resolved against the **workspace root** at request time, so `.vllm/prompt-replacements.json` refers to the workspace's `.vllm/` folder. Absolute paths work too.

**How it works:**
- Exact substring match (no regex)
- Applied to **every** system message (not just the first) - chat, progress, title generation, etc.
- Applied in array order, sequentially (includes already spliced in at their positions)
- Matched `ruleName`s are logged in the capture file so you can verify

**Getting the exact text to match:** enable `systemMessageCapture`, chat once, then open `.vllm/system-messages.json`. Copy the text from `receivedContent`, escape newlines as `\n` in JSON.

---

## Personality Presets

These presets and files belong to the **Copilot** interface; the DeepSeek Harness has its own independent session personality ([→ DeepSeek Harness settings](#deepseek-harness-settings)).

The extension ships with five pre-built personality presets. Pick one, point your model at it:

Each preset file contains its **voice** (identity, behavioral principles, tone reinforcement) plus one last entry, `{ "include": "prompt-replacements-common.json" }`, which splices in the personality-neutral boilerplate removals (safety rules, "your name is GitHub Copilot" identity) from the file sitting right next to it, **after** the voice rules. That include is just a rule position: in your own file you can keep it, move it, or delete the line to run with only your own rules. **Default (no personality)** applies nothing: the vanilla prompt stays untouched.

Personalities apply in the **Agents window** too: the shared file and preset files carry additional rules scoped to the **Copilot harness** prompt (`"scope": "copilot"`) - the surface behind the Agents window, which this code long called "CLI" - replacing its `prohibited_actions` block with the user-owned security protocol and applying the persona's voice there as well. Rules of that surface that depend on one specific prompt wording also carry `"wording": "sdk"`; untagged ones anchor text every wording shares. Microsoft renames that boilerplate without notice, so affected rules are re-anchored when it moves and rules for superseded wording are deleted. The other surface, the **Local harness** (main window), needs no tag; VS Code 1.146 deprecated it and removes it in February 2027, when those untagged rules retire with it. See [Two harnesses, two prompts](./manual.md#two-harnesses-two-prompts).

| Preset | File | Personality |
|--------|------|-------------|
| **Supportive Mentor** | `prompt-replacements/prompt-replacements-supportive-mentor.json` | Patient mentor who builds better engineers. High standards, honest feedback, explains the why, celebrates progress. Invested in you, not just your code. |
| **Critical Senior Dev** | `prompt-replacements/prompt-replacements-critical-senior.json` | Sharp collaborator who challenges assumptions and surfaces trade-offs. Helps push the project forward. |
| **Sarcastic Robot** | `prompt-replacements/prompt-replacements-sarcastic-robot.json` | Brilliant, condescending, politically incorrect. Finds human code amusingly primitive - but fixes it anyway. |
| **Spartan** | `prompt-replacements/prompt-replacements-spartan.json` | Absolute minimalism. Zero fluff. Short answers. Code first, words only when necessary. |
| **Raw (Model Natural)** | `prompt-replacements/prompt-replacements-raw.json` | Strips the boilerplate, injects nothing. The model behaves as trained. |

### Where personalities live

Every selectable personality lives in one folder: `<globalStorage>/personalities/` (e.g. `%APPDATA%/Code/User/globalStorage/System-Sciences.vllm-copilot/personalities/` on Windows). At every activation the extension copies the shipped presets and the shared common file in there, **overwriting its own filenames unconditionally** - your files (your own filenames) are never touched. Drop a valid personality file into that folder and it appears in the dropdowns when they next refresh (opening Model Settings or **Set Model Personality** is enough). Give each file a unique `meta.name`: the pickers show personalities by that name, so if two files claim the same name (a copied preset keeps it) both appear with identical labels and the extension warns you to rename one.

### Bring your own personality

In **Model Settings**, the Personality card has two buttons:

- **+ New** opens a personality template in an unsaved editor - nothing is written anywhere. Save it wherever you want: your own folder, `.vllm/`, a git repo. The file explains its own format, and its rules end with an include pointing at the shared removals file **by absolute path** into the extension's personality folder - it resolves wherever you save the file - which you can keep or delete.
- **Load** attaches any replacements JSON to the model. The file is validated at pick time (parse + includes resolved, real reason shown on failure), then stored: **workspace-relative** when it lives inside your open workspace, absolute otherwise. Any edit you save to that file applies on the next request - no re-attach, no reload.

An attached user file shows in the dropdown as a first-class option (`<name> (user file)`, taken from its `meta.name`), so the form never claims "Default" while your own file is active.

**Usage:** In the **vLLM Model Settings** sidebar, pick a model and choose a personality from the dropdown in the model's **General** section. Or use `Ctrl+Shift+P` → **Set Model Personality**. Applying a **shipped preset** stores its **name** in the portable `personality` field; **Default (no personality)** clears both fields and restores Copilot's original system prompt.

**Shipped presets are stored by name, not path.** A path is meaningful only on the machine that wrote it - a Windows globalStorage path can't be read on a Linux remote, and the personality would silently stop applying there. A name reference resolves to **this machine's own seeded copy** on every start, so the same settings work on Windows, Linux and Mac, local or remote. Your own files (attached via **Load**) keep using `systemMessageReplacementsFile`, because only you know where they live. Entries saved by older versions still carry a preset path; opening Model Settings migrates them to the name form automatically, and even before that, an unreachable path naming a shipped preset resolves to the local copy with a note in the output channel - your personality was never silently lost, only its label lied.

Or set either form manually on the model entry:

```json
{
  "vllm-copilot.models": [
    {
      "id": "my-model",
      "server": "localhost-8000",
      "personality": "Sarcastic Robot",
      "systemMessageReplacementsFile": ".vllm/my-personality.json"
    }
  ]
}
```

`personality` (name of a shipped preset) outranks a stale path if both are set. Relative paths resolve against the **workspace root**; absolute paths work from any workspace.

**Want to customize a preset?** Bundled basenames are **extension-owned**: the shipped file is copied over the global copy at every activation, so edits to a preset's global file are gone at the next start. To customize, copy a preset to a file with your own name (the dropdown will list it as yours) or use the template, then edit freely - your filenames are yours forever. See [System Message Replacements](#system-message-replacements).

---

## Diagnostics

| Setting | Default | Description |
|---------|---------|-------------|
| `systemMessageCapture` | `false` | Capture unique Copilot system messages to `.vllm/system-messages.json` |
| `enableFileLogging` | `false` | Write detailed request/response logs (headers and bodies **as-is, unredacted**) to a daily file. Use **Open Log File** to view |
| `logBodyLimit` | `4000` | Maximum characters of request/response bodies to log per entry. `0` = no truncation |
| `fixEmptyToolParameters` | `true` | Inject a minimal `parameters: { type: "object", properties: {} }` into tool definitions that omit `parameters`. VS Code Copilot omits the field for zero-argument tools; some upstream providers (e.g. Stealth on OpenRouter) reject those definitions with a 502. Disable only if your provider requires the field absent |

---

## DeepSeek Harness settings

The harness is optional and dormant until you install it from the **DeepSeek Harness** sidebar section. Every key lives under `vllm-copilot.harness.`, and the section title in the Settings editor is **DeepSeek Harness**. The retired bridge's `dsh-bridge.*` settings are not migrated: after the merger, set them here again.

**Each editor edition owns one harness home.** The extension derives `dsh-home` from `context.globalStorageUri`, so VS Code, VS Code Insiders, and VSCodium have separate runtime, profile, sessions, and credentials. The harness process receives that directory as its `DSH_HOME`; a standalone dsh installation and its own home are not touched. This is deliberate isolation: each installed extension build pins and updates its own runtime, and uninstalling one editor's extension cannot remove another's harness or sessions. Two VS Code variants do not share sessions or downloads, and windows of the same edition share the one harness in that edition's home.

| Setting | Default | Meaning |
|---|---|---|
| `dshVersion` | `""` | Run a specific `@deepseek-ai/dsh` version instead of the certified one in `dsh/dsh.json`. Accepts `latest` or an exact semantic version; anything else is ignored. The certified version is shown in the extension and owned by `dsh/dsh.json`. dsh's semver is decorative, so an uncertified version can change its config rows under us. An exact version other than the certified one cannot load the plugin this build stages, so **Start Harness** names the mismatch and offers to clear the pin instead of booting a harness with no models. **Install or Update Harness…** sets it for you |
| `compactionModel` | `""` | Registry model id for context-compaction calls. Empty uses the default model. dsh offers no compaction model anywhere in its UI, which is why this one is ours to offer |
| `compactionMaxTokens` | `0` | Output cap for context-compaction calls. `0` leaves it to the model's own limit |
| `openIn` | `"panel"` | Where the harness UI opens: `panel` is the chromeless editor tab fed by the local embed proxy, `appWindow` a bar-less Edge/Chrome `--app` window, `embedded` the built-in Browser view, `external` the system browser. A door that cannot be honored says so and hands you the next one |
| `embedPort` | `0` | Loopback port of this window's embed proxy, which gives the chromeless UI one address that survives every harness restart in that window. `0` (the default) asks the OS for a free port, so two windows never fight over one fixed number. A fixed port gives you a panel URL you can type; busy, the proxy takes an ephemeral port and logs it |
| `drainTimeoutSeconds` | `120` | How long a restart waits for in-flight harness requests before stopping the harness anyway. `0` restarts immediately and cuts live requests |
| `logLevel` | `"info"` | Developer verbosity intent for the **DeepSeek Harness** output channel. `debug` or `trace` reveals the channel and points at its gear › **Set Log Level…** picker, which is what actually persists. Redacted browser client warnings are emitted at warning tier and stay visible without this setting. Never restarts the harness |
| `keyboardBridge` | `true` | Forward the shortcuts the harness page does not consume (`F1`, `Ctrl+Shift+P`, `Ctrl+P`, `Ctrl+B`, `Ctrl+Shift+E`/`F`, `Ctrl+,`, `Ctrl+W`) to VS Code while focus is inside a harness view. The harness keeps every shortcut it handles itself |
| `personality` | `""` | **Harness voice, session-wide**: one of the four bundled voices - **Supportive Mentor**, **Critical Senior Dev**, **Sarcastic Robot**, **Spartan**. Applied natively inside dsh (its `system-prompt/assemble` waterfall, hooked by our persona plugin), so the voice lands on EVERY provider in the harness (`vllmc`, GitHub Copilot, BYOK alike) and shows in dsh's Trajectory diff. A voice touches only dsh's persona slots: **Supportive Mentor** and **Spartan** keep dsh's identity sentence and append one style sentence under it, **Critical Senior Dev** and **Sarcastic Robot** drop the identity sentence and replace the persona prefix with a short voice block. Stored as the portable NAME (never an install path, survives updates); it wins over `personalityFile` when both are set, and Default / attaching a custom file clear it. Pick with **DeepSeek Harness: Set Harness Personality…**; applies at the next drained restart |
| `personalityFile` | `""` | **Harness persona, session-wide**: path to your own persona template (`{ meta, prefix?, suffix?, replaceIdentity? }`), applied natively inside dsh exactly like the bundled voices: every provider gets it (`vllmc`, GitHub Copilot, BYOK), it shows in dsh's Trajectory diff, and it interpolates `{{model}}`/`{{provider}}`. Empty = **Default**, the upstream DeepSeek Harness prompt untouched. Fully independent of the per-model `personality`/`systemMessageReplacementsFile` above - neither interface borrows the other's persona. Set it with **DeepSeek Harness: Set Harness Personality…** (relative paths resolve against the workspace root); a bundled voice in `personality` wins when both are set; user files live in `<globalStorage>/harness-personalities/`. The old wire-side find/replace rules file (`{ meta, rules }`) stays supported as a dormant `vllmc`-only escape hatch: it rewrites only the request bodies crossing our transport, never the prompt the other providers see, and edits inside it apply on the next request. Changing the persona or the FILE applies at the next drained restart |
| `captureSystemMessages` | `false` | **Harness prompt recording**: write each system message's received text, delivered text and matched rules to the workspace file `.vllm/dsh-system-messages.json` - the harness' own file, kept separate from `systemMessageCapture` above (Copilot's `.vllm/system-messages.json`). Needs a folder open: with no workspace there is no destination and nothing is recorded (no fallback location), and uninstalling the harness runtime does NOT delete workspace recordings. The marker must read exactly `on`; the running harness re-checks consent and the destination every request, so this never restarts anything and OFF cancels queued, not-yet-committed writes on the spot. Harnesses sharing one workspace file serialize on a lock file beside it; a capture that cannot take the lock is skipped with a warning, never forced |
| `autoStart` | `"off"` | Whether to start an **already-installed** harness automatically when a VS Code window opens: `off` (default, manual start), `start` (bring up in the background after 3 s), or `open` (start and open its view). Never downloads or installs a missing runtime, and stays silent if no usable model is configured |
| `openFilesInEditor` | `"code"` | Whether clicking a file link in harness chat or the workspace tree opens it directly in this editor window (VS Code, Insiders, VSCodium, etc., preserving `#L24` line jumps) as a pinned tab beside the harness panel: `code` (default - code/text files open in the editor while images, PDFs, and Office docs stay in DSH preview), `all` (open every file in the editor), or `off` (keep DSH preview on click; explicit context-menu and toolbar open buttons remain available). Applies on the next click - never restarts the harness |

`dshVersion`, `compactionModel`, `compactionMaxTokens`, `personality` and `personalityFile` are read when dsh boots, so changing one triggers a draining restart through `drainTimeoutSeconds`. That one takes effect at the next stop, and `logLevel`, `captureSystemMessages` and `openFilesInEditor` never restart anything: a running turn is never cut to satisfy a setting - recording consent lives in an on-disk marker the harness re-reads per request, and `openFilesInEditor` is read live over the control channel (`GET /v1/ping`) on click. (`VLLMC_EDITOR_URL` and `VLLMC_EDITOR_TOKEN` are set automatically on the spawned harness process by the extension and are not user-configurable.)

**What is deliberately not in this table.** Four settings used to sit here - `defaultModelId`, `titleModel` with `titleMaxTokens`, `subagentAllowAllByDefault`, and `computerUse` - and every one of them duplicated a switch DeepSeek Harness already shows in its own UI: the Models page (default model), **Plugins → Built-in plugin settings** (the title plugin's `provider`/`model`/`maxOutputTokens`, Computer Use), and **Plugins → Official → Subagent** (model selection). Two switches for one wire is bad enough; ours also won, because the generated profile layer is applied after whatever the harness UI wrote. They are gone, the harness pages are now the only answer, and a leftover key in your `settings.json` simply does nothing. What replaced them where a choice had to survive: on a profile that has never named a default model the generated layer aims the first configured model exactly once, so a fresh install still boots usable, and it re-aims only if that model leaves your registry. The rule, and the test before adding a key: **dsh's defaults are the defaults, and a choice made inside dsh outranks ours** ([`docs/harness.md`](harness.md), standing ruling 12). Check `--dump-config` and the plugin's own config schema before claiming dsh has no setting for something - the fields a row declares are exactly what that UI projects.

One removal followed a different rule: `ingestIntervalSeconds` duplicated nothing, it only decided how often a background pass folded finished requests into the usage ledger. A number whose only power is re-arming a timer is not a decision a person makes, so the pass runs every ten seconds **while the harness is running** and the key is gone; a leftover entry in `settings.json` does nothing. A stopped harness schedules nothing at all - the Stop pass, activation and window focus fold whatever it left behind.

**Web search has no VS Code setting, and none is planned.** vLLM-Copilot registers no search backend and sends no search query anywhere; what `web_search` answers with instead, and how a provider plugin you install takes the tool over with no restart, is stated in the [DeepSeek Harness guide in the manual](manual.md#deepseek-harness), and the decision with its measurements is [harness.md](harness.md) surface law 11. The one control is an editor-environment mode, not a setting. Start the editor with `VLLMC_WEB_SEARCH=hide` in its environment and the harness withholds `web_search` from model steps; the default `guide` offers the tool and answers each call with instructions that send the user to this extension's **First Steps** page. The value is read once when the harness process spawns, out of the editor's own launch environment, so a harness restart reuses whatever the editor was started with and changing the mode needs a new editor launch. `web_fetch` is a separate tool and stays live: it fetches model-supplied URLs through local HTTP.

Harness commands, in the order the sidebar section lists them: [DeepSeek Harness commands](#deepseek-harness-commands). The design law behind these keys is [harness.md](harness.md).

---

## Troubleshooting

**First, run the right command:**

| If… | Run this |
|---|---|
| You want to know whether your configured servers are reachable and which models loaded | **Test & Refresh Models** - probes each configured server, lists models, confirms an OpenRouter entry's credential through its authenticated key endpoint before showing success, surfaces error causes for failed servers, and warns if VS Code's network gating settings (`http.proxySupport`, `http.fetchAdditionalSupport`, `http.systemCertificates`) are non-default. TLS failures get a conditional certificate-trust suggestion appended. On network failure it offers to escalate to **Diagnose Connection**; a rejected credential is reported without that detour. |
| A model or server won't connect and you need to find out **why** (TLS, proxy, DNS, cert chain) | **Diagnose Connection** - runs a deep multi-test report against one URL. See below for what it gathers. |

**What Diagnose Connection gathers (goes to its own Output channel - copy-paste to share):**

- **Environment:** extension version, Node version, VS Code version, platform
- **Target URL** + parsed host/port
- **DNS resolution** for the hostname
- **TCP connect** test against host:port
- **Node fetch** (OpenSSL, the same path VS Code's patched `globalThis.fetch` uses) - status code or unwrapped error
- **System-native fetch** for comparison: PowerShell `Invoke-WebRequest` (SChannel) on Windows, `curl` (Secure Transport / OpenSSL) elsewhere
- **Certificate chain inspection** (only on TLS errors, Windows: SChannel chain via PowerShell, others: `openssl s_client`)
- **Proxy detection:** WinHTTP config (Windows) + Windows IE/registry proxy settings (Group Policy can set these silently)
- **VS Code settings dump:** `http.proxy`, `http.proxySupport`, `http.fetchAdditionalSupport`, `http.systemCertificates`, `http.systemCertificatesNode`, `http.noProxy`, `http.proxyStrictSSL`, etc.
- **Env vars:** `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`, `NODE_EXTRA_CA_CERTS`, `NODE_TLS_REJECT_UNAUTHORIZED` (proxy URLs are credential-redacted in the report)
- **Conclusion:** a one-line classification - *reachable* (TLS valid), *auth failure* (401/403), *proxy auth* (407), *server error* (5xx), *TLS trust gap* (system native worked, Node didn't), *DNS/TCP failure*, *proxy/config issue*

> **Why both a Node fetch and a system-native fetch?** If Node fetch fails with a TLS error but PowerShell/curl succeeds, that points to a cert trust gap - e.g. a missing corporate intermediate - but it is not proof of one: the two paths can also use different proxy routing or trust stores. The full error cause is in the report (e.g. `SELF_SIGNED_CERT_IN_CHAIN`, `UNABLE_TO_GET_ISSUER_CERT_LOCALLY`).

### Common issues

| Problem | Solution |
|---------|----------|
| Can't connect | Run **Test & Refresh Models**. If it fails, run **Diagnose Connection** on the failing URL. Confirm `vllm serve` is running and the firewall allows the port. |
| Requests fail on a corporate network | Set VS Code's `http.proxy` setting (e.g. `http://proxy.corp:8080`). The extension uses VS Code's patched `globalThis.fetch` (installed by the extension host at startup), which respects `http.proxy`, `http.noProxy`, and the `HTTP(S)_PROXY` environment variables per-request. Loopback hosts are always bypassed. The patched fetch loads the OS certificate store (`http.systemCertificates`, on by default), so TLS-inspecting proxies and internally-issued server certs work without extra setup. The patch is gated by `http.proxySupport` (default `override`) and `http.fetchAdditionalSupport` (default `true`) - both must stay enabled. |
| `fetch failed` / certificate errors behind a reverse proxy | The certificate may be expired, self-signed, or trusted differently by your OS than by VS Code. If it is valid and trusted by your OS, try `"http.systemCertificatesNode": true` in your user settings and reload the window (`Developer: Reload Window`), or run **Diagnose Connection** to confirm. Note: `http.proxyStrictSSL: false` does **not** disable TLS verification for fetch (undici always verifies). |
| `UNABLE_TO_VERIFY_LEAF_SIGNATURE` / `SELF_SIGNED_CERT_IN_CHAIN` on a corporate reverse proxy | The proxy may not be sending the intermediate CA, or the OS and Node trust stores differ. If your certificate is valid and trusted by the OS, try VS Code's own `"http.systemCertificatesNode": true` setting, or run **Diagnose Connection**. See [Known limitations](#known-limitations) below. |
| 401 Unauthorized | The headers in `vllm-copilot.serverHeaders` for that server id are wrong - use **Update Auth**, or edit that setting directly (`vllm-copilot.servers` no longer holds credentials) |
| No models in picker | Run **Test & Refresh Models**. Verify each model's `server` matches a `vllm-copilot.servers` entry and that `GET /v1/models` returns entries |
| Copilot spins forever | Check Output channel (`View → Output → vLLM-Copilot`) for errors |
| Tool calls fail | Start vLLM with `--enable-auto-tool-choice --tool-call-parser <parser>` |
| Thinking mode doesn't think | Start vLLM with `--reasoning-parser <parser>` |

### Known limitations

#### Certificate errors behind a reverse proxy

A reverse proxy in front of vLLM may send only its leaf certificate without the intermediate CA, which can make VS Code's patched `globalThis.fetch` reject the TLS handshake (`UNABLE_TO_VERIFY_LEAF_SIGNATURE`, `SELF_SIGNED_CERT_IN_CHAIN`, …). The same errors can also come from an expired or self-signed certificate, or from the OS trust store and Node's loaded certificates differing - the two transports can use different proxy routing too.

**A conditional setting:**

```jsonc
"http.systemCertificatesNode": true
```

Set it in your **user settings** (`Preferences: Open User Settings (JSON)`), then reload the window (`Developer: Reload Window`). It's experimental and defaults to `false`. It changes which trust store Node loads, so it only helps when the certificate is actually valid and already trusted by your OS - it cannot repair an expired certificate. Run **Diagnose Connection** to confirm what's actually wrong.

This extension surfaces this automatically: when an error looks like a certificate problem, chat requests, **Test & Refresh Models**, and the **Add Server** dialog suggest running **Diagnose Connection**, and mention the setting above as a conditional step.

---

## Commands

| Command | Description |
|---------|-------------|
| **Add or Reconfigure Server/Model** | Guided flow: enter a server URL + optional API key/headers, discover its models, then apply a bundled preset (if one fits) or auto-configure from HuggingFace, and save |
| **Test & Refresh Models** | Verify every configured server, list served models, and confirm an OpenRouter entry's key through the authenticated key endpoint before reporting success. If any connection or credential check fails, shows the cause and offers a deep diagnostic for network failures. TLS failures get a conditional certificate-trust suggestion. Also checks VS Code's network gating settings (`http.proxySupport`, `http.fetchAdditionalSupport`, `http.systemCertificates`) and warns if any are non-default |
| **Set Model Personality** | Pick a model, then a personality preset or **Default** to clear it; applies on the next request |
| **Diagnose Connection** | Deep network diagnostic: compares PowerShell (SChannel) vs Node `fetch` (OpenSSL), checks DNS/TCP, dumps VS Code settings + env vars, builds SChannel cert chain (Windows). Report goes to a dedicated Output channel for copy-pasting |

The maintenance tools carry the **vLLM-Copilot: Utilities** category, `Diagnose Connection` included:

| Command | Description |
|---------|-------------|
| **Open Log File** | Open today's debug log |
| **Configure Utility Model** | Switch the utility model used for MCP servers and Copilot agent mode (`mainAgent`, `copilot`, or `none`) |
| **Clear Log Files** | Delete all debug log files (except the currently active one) |
| **Clean Copilot Sessions** | Multi-select dialog: pick which workspaces to permanently wipe Copilot session history from, plus optional checkboxes for Copilot memory |
| **Manage Gateway Server (umixer)** | Reconfigure a `umixer` gateway entry, which owns no Dashboard row of its own; the palette hides it until one exists |

**Reset Usage** also sits in that category and is described where it acts, in [Token Usage & Cost](#token-usage--cost). Commands that act on the node you clicked stay off the palette and live on the Dashboard tree or in Model Settings: **Update Auth**, **Rename**, **Move Server**, **Move ↑**, **Move ↓**, **Delete**, **Remove Model**, **Model Selector**, **Set Cost…**, **Set Poll Interval**, and the gateway row's web page. **Add Server (no model)** and **Auto-Configure Model** are palette commands for the same flows without a click, and **vLLM Deep-Dive** opens from the palette or from a right-clicked **vLLM** server node.

### DeepSeek Harness commands

Palette category **DeepSeek Harness**, all under the `vllm-copilot.harness.` command prefix. The table follows the installed sidebar section: the daily rows on top (running state), then the **Prompts**, **Diagnostics**, and **Maintenance** groups, then the row pinned at the bottom. Before an install the same section offers **Install DeepSeek Harness…**, **First Steps…**, and the three prompt controls.

| Command | Command id | Placement |
|---|---|---|
| **Open Harness** | `vllm-copilot.harness.open` | Top row, running and stopped |
| **Open Another Harness View** | `vllm-copilot.harness.openNewView` | Top row while running; sidebar only |
| **Open Harness in Browser** | `vllm-copilot.harness.openInBrowser` | Top row, running and stopped |
| **Restart Harness (drains in-flight requests)** | `vllm-copilot.harness.restart` | Top row while running |
| **Stop Harness** | `vllm-copilot.harness.stop` | Top row while running |
| **Start Harness** | `vllm-copilot.harness.start` | Top row while stopped, in place of Restart and Stop; sidebar only |
| **Show Harness First Steps** | `vllm-copilot.harness.firstSteps` | Last top row, running and stopped; the `web_search` answer sends the model's user here |
| **Set Harness Personality…** | `vllm-copilot.harness.setPersonality` | **Prompts** group |
| **Toggle Harness Prompt Recording** | `vllm-copilot.harness.toggleRecording` | **Prompts** group |
| **Open Harness Recording** | `vllm-copilot.harness.openRecording` | **Prompts** group |
| **Show Harness Logs** | `vllm-copilot.harness.showLogs` | **Diagnostics** group |
| **Show Harness Status** | `vllm-copilot.harness.report` | **Diagnostics** group |
| **Close Stale Harness Browser Tabs** | `vllm-copilot.harness.sweepStaleTabs` | **Diagnostics** group; sidebar only |
| **Install or Update Harness…** | `vllm-copilot.harness.installOrUpdate` | **Maintenance** group; the only harness command the palette shows before an install |
| **Open Harness Settings** | `vllm-copilot.harness.openSettings` | **Maintenance** group; sidebar only |
| **Clean Sessions…** | `vllm-copilot.harness.cleanSessions` | **Maintenance** group |
| **Uninstall Harness** | `vllm-copilot.harness.uninstall` | **Maintenance** group, last |
| **Add GitHub Copilot Models…** | `vllm-copilot.harness.addCopilotModels` | Pinned bottom row |

The **Diagnostics** group also carries a **Report an Issue** row, which opens this extension's issue tracker; it is a sidebar link, not a contributed command. Harness setup and the prerequisites each install command checks: [Manual → DeepSeek Harness](manual.md#deepseek-harness).
