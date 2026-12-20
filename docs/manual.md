# vLLM-Copilot Manual

The detailed guide to vLLM-Copilot. The [README](../README.md) is the quick pitch; this is the full explainer for anyone who wants to understand how the extension actually works. Everything under `docs/` lives in the repository and is not shipped inside the extension package.

---

## Table of contents

1. [Getting started](#getting-started)
2. [Core concepts](#core-concepts)
3. [Servers & backends](#servers--backends)
4. [Configuration](#configuration)
5. [Model modes](#model-modes)
6. [Observability & cost](#observability--cost)
7. [DeepSeek Harness](#deepseek-harness)
8. [Personalities & system prompts](#personalities--system-prompts)
9. [Reliability & tooling](#reliability--tooling)
10. [Copilot integration](#copilot-integration)
11. [Commands](#commands)
12. [Troubleshooting](#troubleshooting)
13. [Reference index](#reference-index)

---

## Getting started

- **Disclaimer** - this extension does not protect against misuse, does not provide safety or security guardrails, and does not guarantee the absence of bugs. Language models may misuse it. Paid models cost real money and shown prices are best-guess estimates, the bill is yours. Full text: [DISCLAIMER.md](../DISCLAIMER.md).
- **Quick Start** - install, add a server/model, first chat: see the [README Quick Start](../README.md#quick-start).
- **Requirements** - GitHub Copilot Chat (no subscription needed) plus either a running model server or an OpenRouter API key: see [Quick Start](../README.md#quick-start).
- **Remote setups (SSH/WSL/Containers)** - the extension must run on the remote workspace host (`extensionKind: workspace`) because requests originate beside the remote server. Install it while connected to the remote window; a local-first install won't be picked up by the remote automatically. The local UI host remains the home of VS Code client data, which a future config-file backend can access through VS Code's local file service. See the note in [Quick Start](../README.md#quick-start).

---

## Core concepts

Three ideas explain most of how the extension is designed.

### 1. Servers and models are separate

Servers live in their own registry, `vllm-copilot.servers`: each entry owns a `serverUrl`, optional `requestHeaders` (auth), `serverType`, and display label. Every entry in `vllm-copilot.models` references exactly one server by its `server` id and carries its own token budgets, capabilities, and params - never URLs or auth. The same server entry can back many models; the same URL can exist as two entries under different credentials. Different teams, environments, or credentials stay isolated because nothing is shared between entries. There is **no global/default server**: an entry is only used because a model references it.

The other global settings cover tool compatibility (`vllm-copilot.fixEmptyToolParameters`), diagnostics and logging (`vllm-copilot.systemMessageCapture`, `vllm-copilot.enableFileLogging`, `vllm-copilot.logBodyLimit`), and the dashboard poll interval (`vllm-copilot.dashboard.pollIntervalMs`).

### 2. Parameter resolution chain

For any request, parameters merge from lowest to highest priority:

```
server defaults (unset params omitted) → model defaultParams → the selected modelModes entry
```

So a model can define a baseline in `defaultParams` and switch between named presets (modes) on top of it from the model picker.

### 3. The context window is never guessed

Each backend's context window is read from its own documented endpoint (see the [backend table in the Configuration Reference](configuration-reference.md#backend-specific-context-resolution)). `maxInputTokens` is computed as the window minus the **effective output budget** (the resolved `max_tokens`: a selected `modelModes` entry, else `defaultParams.max_tokens`, else `maxOutputTokens`), and can only be clamped further. A model whose backend reports no valid window is refused rather than served with a made-up budget.

---

## Servers & backends

**vLLM is the primary target and gets the full feature set.** The other backends are supported alongside it with the core features.

| Backend | Status | Notes |
|---------|--------|-------|
| **vLLM** | ✅ Primary | Full feature set: vLLM request parameters, per-request server metrics, all dashboard rows, Deep-Dive |
| **llama.cpp** | ✅ Core | OpenAI-compatible `/v1/chat/completions`; context window from `/v1/models` |
| **LM Studio** | ✅ Core | Same as llama.cpp |
| **Ollama** | ✅ Core | Same as llama.cpp; `tool_choice` values are dropped (Ollama's API doesn't support the parameter), tool calling itself works |
| **OpenRouter** | ✅ Managed remote | Fixed endpoint `https://openrouter.ai/api`; model picked from the ~415-model catalog |
| **umixer gateway** | ✅ Front for your servers | One URL and one bearer token in front of your own vLLM/SGLang/LM Studio/llama.cpp/Ollama boxes. The gateway itself gets no Dashboard row; each backend behind it gets its own card, polled through the gateway |

The backend is auto-detected when you add a server and in Model Settings; it can also be set explicitly per server entry via `serverType` (`vllm` \| `lmstudio` \| `llamacpp` \| `ollama` \| `openrouter` \| `umixer`).

### What every backend gets

Native Copilot integration (chat, tools, vision, streaming), model modes, output length picker, personality presets, hidden-system-prompt capture & replace, per-server auth/sampling/token budget, auto-continue for incomplete or replayable responses, token usage & cost tracking, and Test & Refresh / Connection Diagnostics.

### What is vLLM-only

vLLM-specific request parameters (structured outputs, `chat_template_kwargs`, token budgets, and more), per-request server metrics (TTFT/TPOT, KV cache, speculative decoding), and the Deep-Dive webview. Other backends show client-measured throughput instead, and the dashboard shows only the rows each backend actually reports.

### OpenRouter

A managed remote: add one fixed endpoint, pick from ~415 cloud models, pay per use (many have free routes). The Add flow detects any `openrouter.ai` URL and routes into the OpenRouter branch. Each model can pin a provider slug and a routing mode. Full guide, including the URL table, manual config JSON, and attribution headers: **[Using OpenRouter](openrouter.md)**.

### Unified Mixers Gateway

`serverType: "umixer"` targets a [Unified Mixers gateway](https://unifiedmixers.org), an upcoming highly efficient Rust gateway (currently in internal testing); this support exists for that testing. One OpenAI-compatible URL and one bearer token own a registry of your own model servers. The extension detects a gateway by its self-description (`GET /version` answers `name: "umixer"`), reads its catalog like a vLLM one, and shows **each backend behind the gateway as its own Dashboard card** — the gateway itself gets no row. The gateway relays each backend's raw telemetry under `/servers/<id>/`, so those cards report real health, queue, and cache numbers like a directly-connected server. Their ids are display-only. The gateway entry itself has no Dashboard row, so you manage it (rename, auth, ordering, removal) with the **Manage Gateway Server (umixer)** command in the Command Palette, or by hand-editing `vllm-copilot.servers` in settings; your models and the token still live on that entry. Each card carries a **Gateway:** row naming the gateway and the entry it answers through, plus the gateway's own version when it reported one — clicking that row opens the [project page](https://www.unifiedmixers.org). The address you actually talk to lives in the row's tooltip, since the gateway never discloses the backend's real address. The card's version row names the backend that produced it (**vLLM Version**, **ollama Version**, …) — the relay passes the backend's own bytes. Last Request and Token Usage stay with that entry (see [feature-ideas.md](./feature-ideas.md)). Point model entries at the gateway's registry entry; a gateway mode is selected by suffixing `vllmModelId` (`"qwen3.8:Think"`). The gateway states context windows only when the operator configured them; when it states none, set `contextWindow` on the model entry or in the gateway settings.

---

## Configuration

All settings live under `vllm-copilot` in VS Code Settings (`Ctrl+,` → search `vllm`). The top-level settings are:

| Setting | Purpose |
|---------|---------|
| `vllm-copilot.servers` | The registry of server entries (`id`, `serverUrl`, optional auth headers, backend type, label). |
| `vllm-copilot.models` | The array of per-model entries (server reference, params, modes, cost). |
| `vllm-copilot.systemMessageCapture` | Capture unique Copilot system messages to `.vllm/system-messages.json` (for building replacements). |
| `vllm-copilot.enableFileLogging` | Write request/response logs to a daily file (see **Open Log File**). |
| `vllm-copilot.logBodyLimit` | Maximum characters of request/response bodies to log per entry. `0` = no truncation. |
| `vllm-copilot.fixEmptyToolParameters` | Inject an empty `parameters` schema into tool definitions that omit it (default on). Some upstream providers reject parameterless tool defs with a 502. |
| `vllm-copilot.dashboard.pollIntervalMs` | Dashboard metrics polling interval (default 15000 ms). |

Server entries carry **`serverUrl`** (required), **`requestHeaders`** (auth/routing, isolated per entry), optional **`serverType`** and **`displayName`**. Model entries reference their server via **`server`** (the entry's `id`). The important model fields:

- **`id`** / **`vllmModelId`** - entry key vs. actual model ID on the server (allows aliases).
- **`maxInputTokens`** - the computed input budget: the context window minus the effective output budget.
- **`defaultParams`** - model-wide baseline request params (snake_case vLLM body keys).
- **`modelModes`** / **`defaultMode`** - switchable named presets, and which one starts active.
- **`maxOutputTokens`** - max response tokens. As an **array**, an ordered list of token counts shown as a second model-picker dropdown ("Output Length"), independent of modes: the first entry is the default and the desired budget; when the dropdown is present the user's pick overrides `max_tokens`.
- **`capabilities`** - `toolCalling` (default true) and `imageInput` (vision, default false).
- **`autoContinueRetries`** - shared retry budget for empty/truncated responses and replayable early mid-stream server errors (default 1).
- **`systemMessageReplacementsFile`** - path to a find/replace JSON file for system messages.
- **`cost`** - per-model cost rates for the usage tracker (per 1M tokens).

Full reference with every field, defaults, and the complete parameter table: **[Configuration Reference](configuration-reference.md)**.

### Quick minimal config

The **Add or Reconfigure Server/Model** command generates this automatically. A minimal hand-written entry looks like:

```json
"vllm-copilot.servers": [
  { "id": "localhost-8000", "serverUrl": "http://localhost:8000" }
],
"vllm-copilot.models": [
  {
    "id": "Qwen/Qwen3.6-27B-FP8 on localhost-8000",
    "vllmModelId": "Qwen/Qwen3.6-27B-FP8",
    "server": "localhost-8000"
  }
]
```

> It auto-detects `family`, `max_model_len`, capabilities, and applies bundled presets.

### vLLM-specific request controls

These are sent as vLLM request-body parameters (configured in `defaultParams` or `modelModes`) and are not exposed by the BYOK Custom Endpoint: `top_k`, `min_p`, `repetition_penalty`, `length_penalty`, `spaces_between_special_tokens`, `structured_outputs`, `bad_words`, `repetition_detection`, `chat_template_kwargs`, `thinking_token_budget`, `stop_token_ids`, `ignore_eos`, `min_tokens`, `truncate_prompt_tokens`, `skip_special_tokens`, `include_stop_str_in_output`, `allowed_token_ids`. Each is described in the [README](../README.md#vllm-request-controls) and the [Configuration Reference](configuration-reference.md).

---

## Model modes

Model modes are **named configurations** for a model that you switch between from the Copilot model picker, like profiles for different tasks: one for deep reasoning, one for precise code, one for creative work. Each mode is a set of parameters merged into the vLLM request on top of `defaultParams` - a value every mode shares belongs there once, not in every mode.

A mode's identifier is the value VS Code's Copilot harness round-trips back to us, so a plain reasoning rung takes VS Code's own effort token and the picker then shows VS Code's own wording for it - `none` → *None*, `high` → *High*, `xhigh` → *Extra High*, and so on down the ladder. No alias table is involved, and the Agents window shows the same effort the mode actually sends. Name a mode yourself (`Think-Coding`, `Agent`, `Precise`) when it is a behavior rather than a rung; see [Configuration Reference → Model Entry Fields](configuration-reference.md#model-entry-fields).

```json
"defaultParams": { "temperature": 1.0, "top_p": 0.95 },
"modelModes": {
  "high": {
    "chat_template_kwargs": { "enable_thinking": true, "preserve_thinking": true }
  },
  "none": {
    "chat_template_kwargs": { "enable_thinking": false },
    "temperature": 0.7, "top_p": 0.8
  },
  "Precise": { "temperature": 0.1, "top_p": 0.1, "top_k": 20 }
}
```

The **Add or Reconfigure Server/Model** command auto-generates modes from bundled presets (`model-configs/`) or HuggingFace data. Per-model sampling recommendations (official vendor parameters like the Qwen sets) ship inside the bundled presets themselves - see [`model-configs/README.md`](../model-configs/README.md).

Output **length** is deliberately not a mode knob. Models and presets whose `maxOutputTokens` is an **array** get a second, independent **"Output Length"** dropdown next to the mode picker; the user's pick overrides any `max_tokens` set in modes or `defaultParams` (always clamped to the model's ceiling). The pick is also what the extension **advertises** to Copilot as the output budget - and since Copilot derives the prompt budget as (context − output), **a shorter pick hands the freed tokens to your prompt**: more headroom for long conversations when you don't need a 64K answer. A **shorter** pick lands on the very next response's `max_tokens` instantly; a **longer** pick lands once Copilot's context display re-resolves on the first request after the change (the extension re-publishes model metadata then - the same mechanism, and the same one-request lag, mode switches use). The wire never exceeds the advertised output budget: Copilot sizes the prompt against it, so promising more could overflow the context window (or hard-fail on providers that validate it). If you pinned `maxInputTokens` explicitly, you own the split and the trade-off does not apply. Modes describe behavior - thinking depth, sampling - not response size.

The dropdown appears as soon as a model gets one. It used to lag behind by a config write - VS Code rendered the menu from a model-metadata snapshot instead of the live registration - and that quirk is fixed in VS Code 1.140.0 ([microsoft/vscode#333413](https://github.com/microsoft/vscode/issues/333413), closed), this extension's minimum. An **Output Length** menu missing in the **Copilot harness** is a different bug, not this one: the Agent Host bridge drops provider metadata entirely ([microsoft/vscode#340138](https://github.com/microsoft/vscode/issues/340138), open) - see [Agents window](agents-window.md).

---

## Observability & cost

### Server Dashboard

A native Tree View sidebar (no webviews, no extra ports) with live metrics per configured server: queue status (running/waiting/idle), expandable metrics (context window, vLLM version, KV cache usage and hit rate, TTFT, output and prefill speed), speculative decoding stats (acceptance, draft depth, per-position acceptance curve), and Last Request Details (token counts, TTFT, queue time, generation time, throughput - updated immediately after every prompt, not on the poll interval). Open it with the **V** icon in the activity bar (left sidebar). Command alternative: **View → vLLM-Copilot → Dashboard**.

### Server Deep-Dive

A vLLM-only webview with the full server metric set: histogram breakdowns (TTFT/TPOT/token counts) with hoverable bars and the raw metric dump. Right-click a vLLM server node → **vLLM Deep-Dive**.

The panel reads the server **once** when it opens and then goes quiet - it never keeps a server polling in the background. Re-run the command to take a fresh reading.

### Token usage & cost

After every request, the Output channel shows exact token counts (input/output, cached tokens with prefix-cache hit %, cache creation tokens, throughput, TTFT, speculative decoding stats). The dashboard adds a **model-first** usage tracker under each server: one entry per model, price on the collapsed line, expanding to **Today** and **Overall** token rows. Key semantics:

- Input is split so cache-read tokens are never double-counted; totals are always prompt + completion.
- Sub-cent costs keep fine precision (a $0.0007 request shows `$0.0007`, not `$0.00`).
- OpenRouter models prefer their actual reported cost (`usage.cost`) and never sum it with configured rates.
- **Reset Usage** is a right-click action on the node.

The implementation holds the rest of the design: `src/core/usage/` (ledger, record, money) and `src/vscode/state/usageStore.ts` (persistence).

---

## DeepSeek Harness

The second section under the **V** icon, below the Dashboard, titled **DeepSeek Harness (Optional)**. It is this extension's own agent harness: it runs the servers and models you configured here through the upstream DeepSeek Harness (dsh) in a tab inside the editor, with no DeepSeek account and no vendor login. The harness is optional and dormant until you install it, which means that before installation the extension creates no harness folder, shows no status-bar pill, runs no timer and sends no notification.

- **Not installed**: the section says what the harness is and offers **Install DeepSeek Harness…**. The harness answers on the models you configured here, so a configured model comes first: with none usable, Install, Start and Restart download nothing and offer **Configure a server and model…**, which runs **Add or Reconfigure Server/Model** and continues once a model whose server exists is there. A folder has to be open too: that folder is the project the harness sessions run in, the scope the editor tools act on, and the home of the `.vllm\dsh-system-messages.json` recording (no folder, no recording destination, and the recording toggle refuses to enable). Installation then checks that Node.js, `npm` and `pnpm` are on PATH and names the missing tool before downloading anything; a Node version is never a stop, because the check only prints the version it found beside the version the certified harness asks for, and the verdict on that number is yours. The extension never installs those for you. Then it downloads the pinned `@deepseek-ai/dsh` once, a few minutes, into this extension's own storage directory.
- **Installed**: the section is the harness's control panel, ordered by how often a user reaches for a row: **Open Harness** (which installs a missing harness and starts a stopped one before opening it), **Open Another Harness View**, **Start Harness**, **Stop Harness**, **Restart Harness (drains in-flight requests)**, **Set Harness Personality…**, **Toggle Harness Prompt Recording**, **Open Harness Recording**, **Install or Update Harness…**, **Add GitHub Copilot Models…**, **Show Harness Logs**, **Show Harness Status**, **Report an Issue**, **Close Stale Harness Browser Tabs**, **Open Harness Settings**, **Uninstall Harness**. The rows are read from this extension's own command list, so a command added in a later release sorts itself in without an edit somewhere else. The **Install or Update Harness…** row carries the versions on its right: `dsh 0.3.0-rc.4` when what is on disk is what this build certifies, and `dsh 0.2.2-rc.5 installed, 0.3.0-rc.4 certified` when it is not, which is exactly what installing a new version of this extension leaves behind.
- **After an update of this extension**: the certified dsh version may have moved, and the next start moves it for you. A running older harness is drained with grace rather than adopted, the runtime files are replaced, and the certified version is downloaded, all inside one progress card that says what it is doing (`updating the harness runtime from 0.2.2-rc.5 to 0.3.0-rc.4`) while the installer's own lines stream into the **DeepSeek Harness** output panel. Sessions, profile choices and settings are kept. If you put an exact version into `vllm-copilot.harness.dshVersion` yourself and that version is not the one this build certifies, **Start Harness** asks before booting something that would have no models, and **Use <certified version>** clears the pin for you. And when the harness reports a plugin it cannot load, or profile rows that no longer activate, that line arrives as a notification with a **Show Log** button instead of waiting in the output panel for whoever thinks to look.

The whale pill in the status bar is the short route to a harness view once something is installed: it reads stopped, starting (with an honest first-run tooltip), or running. One click, one command, whatever the state - a running pill reveals its existing view rather than opening a second one, a stopped one starts the harness and opens it, and clicking while it is starting joins that boot and opens when it lands. Nobody has to click twice to get the window they asked for.

| Command (palette category **DeepSeek Harness**) | Command id | What it does |
|---|---|---|
| Install or Update Harness… | `vllm-copilot.harness.installOrUpdate` | Checks that a model is configured and that the prerequisites are met, then downloads the certified dsh version into this extension's storage. The sidebar row states the installed and the certified versions, so it is also the update cue |
| Add GitHub Copilot Models… | `vllm-copilot.harness.addCopilotModels` | Opens the GitHub Copilot extra door: a device sign-in (github.com, or your company's GitHub Enterprise domain when your seat lives there), the sign-in stored in the harness's own credential store (live at once - the store hot-reloads), and the provider row written into the profile's patch layer, so the signed-in account's models appear in the harness model picker as "GitHub Copilot" at the next harness start (the command offers the restart). Re-running renews the sign-in and refreshes the model list. Copilot usage is billed by GitHub and stays out of the dashboard totals ([README FAQ](../README.md#can-i-bring-my-github-copilot-models-into-the-harness)) |
| Uninstall Harness | `vllm-copilot.harness.uninstall` | Deletes the harness runtime, after confirming, and only inside this extension's own storage folder. A running harness stops first even when another window started it (its own confirmation); a delete stopped short reports what is actually left, and an emptied folder is cleared by the next editor start |
| Start Harness | `vllm-copilot.harness.start` | Boots `dsh web` under a dedicated `DSH_HOME`, adopting a harness another window already started |
| Stop Harness | `vllm-copilot.harness.stop` | Stops it and clears the pid record |
| Restart Harness (drains in-flight requests) | `vllm-copilot.harness.restart` | Waits up to `vllm-copilot.harness.drainTimeoutSeconds` for in-flight requests, then restarts the harness anyway; with no usable model configured it offers setup instead of restarting |
| Open Harness | `vllm-copilot.harness.open` | Installs a missing harness, starts a stopped one, and shows the harness in an editor tab |
| Open Another Harness View | `vllm-copilot.harness.openNewView` | A second complete harness GUI on the same harness, its own session selection |
| Show Harness Logs | `vllm-copilot.harness.showLogs` | Opens the **DeepSeek Harness** output channel |
| Show Harness Status | `vllm-copilot.harness.report` | One report: running or stopped, the dsh and core versions in use, the snapshot version, whether the privacy rows are disabled, in-flight requests, pending usage records, the control channel address. Harness URL tokens and server ids never appear in it |
| Set Harness Personality… | `vllm-copilot.harness.setPersonality` | Session-wide personality for the harness: **Default** (upstream prompt untouched), one of the four bundled voices (**Supportive Mentor**, **Critical Senior Dev**, **Sarcastic Robot**, **Spartan** - applied natively to every provider in dsh: the restrained voices append one style line under dsh's identity, the roast voices drop the identity and carry the voice), one of your harness persona templates (a find/replace rules file is listed as such: the dormant `vllmc`-only escape hatch), **Load** a persona template or find/replace rules JSON, **Create** an empty persona template in an unsaved editor, or **Edit** the current file. Independent of Copilot's per-model personalities |
| Toggle Harness Prompt Recording | `vllm-copilot.harness.toggleRecording` | Turns harness system-prompt recording on or off (settings truth + live consent marker). A running harness starts or stops recording with its next request - no restart, no drain |
| Open Harness Recording | `vllm-copilot.harness.openRecording` | Opens the newest recording the harness wrote - the live harness's own file when its pid is known; says so plainly when nothing was recorded |
| Close Stale Harness Browser Tabs | `vllm-copilot.harness.sweepStaleTabs` | Closes built-in Browser tabs pointing at a dead harness (only the `embedded` door uses that view) |
| Open Harness Settings | `vllm-copilot.harness.openSettings` | Opens the settings filtered to `vllm-copilot.harness.` |

Settings, their defaults and their meaning: [Configuration Reference → DeepSeek Harness settings](configuration-reference.md#deepseek-harness-settings). Harness traffic is metered into the same dashboard totals as Copilot traffic. Providers you add inside dsh itself never pass through us, so they stay out of those totals ([README FAQ](../README.md#can-i-add-other-providers-inside-the-harness)).

**Web search.** The harness lets the model look things up with **no DeepSeek account and no API key**: `web_search` runs on this extension's own provider, which asks DuckDuckGo first and Bing's RSS feed behind it, and sends the query to that one engine and never to DeepSeek. Your own SearXNG or a free Brave/Tavily key takes over the moment you set the matching `VLLMC_SEARCH_*` environment variable  -  there is deliberately no settings entry for them, because a key in a setting is a key in plaintext: [Configuration Reference → DeepSeek Harness settings](configuration-reference.md#deepseek-harness-settings).

**The default model, the title model and desktop control live inside the harness.** vLLM-Copilot has no setting for which model a harness session starts on, which model writes session titles, or whether the harness may use the desktop: DeepSeek Harness already offers all three, and a second switch in VS Code would only win the argument by accident. Pick the default where the harness lists the model you mean: the **model picker in a session header** shows every model this extension serves, and choosing one there also becomes the harness default. The **Settings → Models** page is the provider page, for the providers you configure inside the harness (GitHub Copilot, DeepSeek, your own endpoints) and their keys, so your vLLM-Copilot registry is deliberately not listed there: those models arrive through the adapter rather than as a provider you configure. Either way your choice survives a restart, including the case where the harness saves it into the same profile layer vLLM-Copilot generates. The generated layer writes a default in two situations only: a profile that has never named one, so a new install works before you have opened anything, and a saved choice naming a local model your registry no longer holds. The title plugin and Computer Use sit under **Plugins → Built-in plugin settings** (Computer Use ships ON for macOS and Windows, and vLLM-Copilot leaves it as the vendor set it). [Configuration Reference → DeepSeek Harness settings](configuration-reference.md#deepseek-harness-settings) lists what is left and why.

**Subagent model selection.** Any model in the harness can delegate subagents to any other configured model across every registered provider (`vllmc` local + OpenRouter, GitHub Copilot, and any BYOK provider added in dsh) on every new session - just instruct the lead agent in your prompt which model to use for subagents. That default is set once, in the generated profile, and the switch is dsh's: **Plugins → Official → Subagent** holds the per-model checkboxes, the opt-out, and the recursion and parallelism limits, and what you save there is what composes from then on.

**Session titles.** Every new chat gets its title from a model call, and that call is dsh's: **Plugins → Built-in plugin settings** holds the title plugin's model, its input size and its output cap (4096 tokens by default), and the number you set there is the number that reaches the wire. vLLM-Copilot does not override it, so a reasoning model that spends part of that budget thinking is dsh's behaviour to change, not a knob hidden in VS Code.

**Opening files in the editor.** By default (`vllm-copilot.harness.openFilesInEditor: "code"`), left-clicking a code or text file link in harness chat (preserving `#L24` line jumps) or in the harness workspace tree opens it directly in your current editor window (VS Code, VS Code Insiders, VSCodium, etc.) as a pinned tab beside the harness panel so the chat stays visible and consecutive files never replace each other. Images, PDFs, and Office documents stay in DSH's built-in preview under `code` mode (`all` routes every file to the editor; `off` keeps DSH preview on click). Right-clicking any file offers **Open in VS Code** / **Open in VSCodium** and **Open Git Diff** alongside DSH's own **Open in sidebar** / **Open in float** preview; DSH's built-in *"Open in Visual Studio Code"* actions also route into this window rather than launching a second editor instance. Changes to `openFilesInEditor` apply on the next click with no harness restart.

### Session personality & prompt recording

The two interfaces own independent prompt choices. Copilot's per-model personality (presets, `personalities/` folder, `.vllm/system-messages.json` capture) stays exactly as described in [Personalities & system prompts](#personalities--system-prompts) and never reaches dsh; the harness carries its own session-wide personality and its own recording, and neither borrows from the other.

- **Personality** (`vllm-copilot.harness.personalityFile`): one persona template file for the whole harness session (`{ meta, prefix?, suffix?, replaceIdentity? }`; dsh applies one personality per session), assembled natively inside dsh - it reaches every provider in dsh (`vllmc`, GitHub Copilot, BYOK alike), shows in dsh's Trajectory diff, and interpolates `{{model}}`/`{{provider}}`. **Default** - empty - sends the upstream DeepSeek Harness prompt untouched. Four **bundled voices** ship with the extension (**Supportive Mentor**, **Critical Senior Dev**, **Sarcastic Robot**, **Spartan**): each touches only dsh's persona slots - **Supportive Mentor** and **Spartan** keep the identity sentence and append one style sentence under it, **Critical Senior Dev** and **Sarcastic Robot** drop the identity sentence and replace the persona prefix with a short voice block. Stored by portable name in `vllm-copilot.harness.personality` (never an install path, survives updates); the name wins over the file reference when both are set, and **Default** or attaching one of your files clears it. The old wire-side find/replace rules file (`{ meta, rules }`) stays supported as a dormant `vllmc`-only escape hatch: it rewrites only the request bodies crossing our transport, never the prompt the other providers see. **Set Harness Personality…** lists your harness persona files (a rules file is listed as such), loads a persona template or rules JSON (validated at pick time), creates a persona template, and edits the current file. Your files live in `<globalStorage>/harness-personalities/` (Windows: `%APPDATA%\Code\User\globalStorage\system-sciences.vllm-copilot\harness-personalities\`) - separate from Copilot's `personalities/` folder, and they survive a harness uninstall. Copilot presets target Microsoft's prompt and are not selected automatically for dsh - shared substrings can coincide, which is exactly why the two stay separate; anchor harness rules on what the harness recording shows. Changing the persona or the FILE applies at the next drained restart; editing the rules **inside** an attached rules file applies on the next request.
- **Recording** (`vllm-copilot.harness.captureSystemMessages`, default off): writes each system message's received text, delivered text and matched rule names to the workspace file `.vllm\dsh-system-messages.json` - YOUR file, in the workspace folder, deliberately distinct from Copilot's `system-messages.json` in the same folder; nothing off the machine. With no folder open the toggle refuses to enable, and a harness whose snapshot names no destination records nothing - never a fallback to some hidden location. Turn it on, send one message, then **Open Harness Recording** and anchor your personality rules on the recorded `receivedContent`. Consent is re-checked at every request and again before each write commits, so **OFF cancels every queued, not-yet-committed write on the spot** and the next request records nothing - even mid-drain; a write that already committed stays committed. The consent marker must read exactly `on` - anything else (missing, `off`, whitespace, casing, garbage) reads as off, never as on. If the editor cannot write the marker, starting the harness **fails loudly** rather than launching under unknown consent, and every window activation re-asserts the marker from the setting when a harness home exists (a survivor process is never left following a stale marker). Recording follows the workspace of the window that last STARTED (or RESTARTED) the harness - a plain Start that adopts an already-running harness rebinds nothing, and the commands say so: re-pointing a running harness needs **Restart**. Windows sharing one harness share one recording file, and a toggle or open from another window names that truth instead of silently rerouting. Several harness processes writing one workspace file serialize through a small lock file beside the target (`.dsh-system-messages.json.lock`): contention waits, and a capture that cannot take the lock is SKIPPED with a named warning - never forced over another writer, and a crashed harness's leftover lock is never stolen; the warning tells you to delete the stale file by hand. **Uninstall Harness** deletes the harness runtime folder but NOT the workspace recording - it is yours; the confirmation says so. Legacy recording files an older version left inside the harness home go with it. Harness personality files live outside and persist.

**Coming from the old bridge extension:** uninstall the separate **DeepSeek Harness Bridge** (`System-Sciences.dsh-bridge`) and reload the window, then install the harness from the sidebar: prerequisites first, one download, a few minutes. The two extensions keep separate storage, so nothing of yours is overwritten, and nothing is migrated: old sessions stay in the bridge's folder and never appear here, and the settings were renamed from `dsh-bridge.*` to `vllm-copilot.harness.*`, so set them again (**DeepSeek Harness: Open Harness Settings**).

Design law, architecture and verification gates: [harness.md](harness.md). Surface spec: [harness-ui.md](harness-ui.md).

---

## Personalities & system prompts

### Personality presets

This section is about the **Copilot** interface: the DeepSeek Harness has its own session-wide personality and recording, see [DeepSeek Harness → Session personality & prompt recording](#session-personality--prompt-recording).

Personalities replace Copilot's ~21KB system-prompt boilerplate with something useful, per model, no JSON editing. Pick one from Model Settings or via **Set Model Personality**; **Default (no personality)** restores the original prompt. All selectable personalities live in one folder - the extension's global `personalities/` directory - which the extension seeds with the shipped presets at every start. Drop your own personality file into that folder and the dropdown lists it when it next refreshes (opening Model Settings or the **Set Model Personality** picker is enough). Keep `meta.name` unique across the folder: the pickers display that name, so two files sharing it appear identical and the extension warns you about the collision.

The bundled presets are: **Raw (Model Natural)** (strips the boilerplate, no persona), **Supportive Mentor**, **Critical Senior Dev**, **Sarcastic Robot**, and **Spartan** (minimalist, saves tokens). Each is described in the [README](../README.md#personalities--system-prompts).

Personality files carry the voice; the boilerplate stripping (safety rules, "your name is GitHub Copilot") lives in one shared file that each personality pulls in through an `{ "include": "prompt-replacements-common.json" }` entry at the end of its rules - that file sits right next to the presets. An include is always a path: a file saved into the `personalities/` folder can use that same bare filename (the shared file lives there too), anywhere else give it an absolute path or keep a copy of the shared file next to yours. **Default** stays completely untouched. When a personality is set, one repair fixes all personalities.

**Bring your own:** **+ New** opens a personality template in an unsaved editor - save it wherever you want (your folder, `.vllm/`, a repo). Save it into the shared personalities folder instead - its exact path is printed in the template - and it joins every model's dropdown. **Load** attaches any replacements JSON to the model; edits you save to that file apply on the next request, no re-attach. Keep or delete the `include` line in your file to decide whether the shared boilerplate removals run for you. Bundled filenames are extension-owned and re-copied at every start, so customize by making your own file, not by editing a preset. The rule-file syntax and `include` splicing are in the [Configuration Reference](configuration-reference.md).

### Hidden system instructions (capture & replace)

Copilot injects hidden instructions into every request (~21KB of safety rules and identity instructions). To see and modify them:

1. Set `vllm-copilot.systemMessageCapture: true`.
2. Unique system messages are written to `.vllm/system-messages.json`.
3. Write a JSON file of find/replace rules (`{ ruleName, find, replace }`, optionally with `{ "include": ... }` entries).
4. Point `systemMessageReplacementsFile` at it on the model entry - or use **Load** in Model Settings.

Replacements are exact substring matches, applied sequentially to every system message before it reaches vLLM. Matched rules are logged in the capture file. The prompt-building architecture behind this: [copilot-integration.md](copilot-integration.md).

#### Two harnesses, two prompts

Two harnesses concern this extension and each ships its own hidden system prompt, so each rule declares which one it edits:

- **Local harness** - VS Code's own prompt assembly, reachable in the main window while the harness lasts. Its rules carry no `scope` key, and its prompt's source is public, so `npm run check:prompt-drift` matches those rules against live `microsoft/vscode` text. VS Code 1.146 deprecated this harness and dates its removal to February 2027, and new chats have defaulted to the Copilot harness since 1.143, so these rules now cover only sessions you switched to **Local** by hand, and they lose their surface in February 2027.
- **Copilot harness** - the Agent Host behind both the Agents window and the editor's Chat view. Its prompt is the one the CLI/Agents-window harness uses, which this code called "CLI" before Microsoft labelled the surface "Copilot". Those rules carry `"scope": "copilot"` and are checked against `scripts/copilot-prompt-reference.txt`, a frozen capture, because the prompt's source is not public. `npm run check:copilot-rules` against a fresh capture is the only instrument that can see Microsoft change that prompt.

One prompt therefore survives February 2027, and it is the `"scope": "copilot"` one. Harness routing and the removal date are in the [Agents window guide](agents-window.md#which-harness-runs-your-chat).

Neither harness keeps rules for its own superseded wording: when Microsoft renames a prompt, the rules anchored on the old text are re-anchored and the reference regenerated in the same commit (owner ruling 2026-11-10). A `"wording"` tag marks a rule bound to one specific wording of the Copilot-harness prompt, so a drift audit can say "this rule is for other VS Code builds" instead of crying dead. Rule *names* keep their historical `(CLI)` suffix - that labels the rule, not the surface.

### Workspace custom instructions

For Copilot chats, VS Code merges `.github/copilot-instructions.md`, `AGENTS.md`, and `CLAUDE.md` into the system message, and the extension forwards what arrives. The built-in DeepSeek Harness reads the same set from two places: dsh loads root `AGENTS.md` and `CLAUDE.md` itself, and vLLM-Copilot's adapter adds the instruction files Copilot reads that dsh cannot reach. Those are `.github/copilot-instructions.md` (skipped when it repeats the root `AGENTS.md` or `CLAUDE.md`), then every `.instructions.md` file under `.github/instructions/` or `~/.copilot/instructions/`, searched up to five folders deep, then `~/.copilot/copilot-instructions.md`: repository law arrives first so a personal file cannot crowd it out of the session budget. A file whose `applyTo` is `**`, `**/*`, or `*` arrives at session start; any other `applyTo` arrives the first time the agent reads or edits a file it matches, and a file with no `applyTo` never activates on its own. Matching follows Copilot's rule: patterns read as project-relative yet match at any depth, so `src/**/*.ts` also covers `packages/app/src/button.ts`, and the comparison ignores path case. The adapter mirrors what the Copilot harness sends rather than what the editor toggles, so VS Code's `chat.includeApplyingInstructions` and `chat.instructionsFilesLocations` settings have no effect inside the harness, and `.claude/rules` is not read.

---

## Reliability & tooling

- **Auto-continue for incomplete or replayable responses.** Some models (notably Qwen) occasionally return no answer or truncated output, and remote providers can die after HTTP 200 but before answer text or a tool call reaches Copilot. The extension retries with assistant prefill, vLLM continuation, or the identical request as appropriate (`autoContinueRetries`, default 1). A retry is not guaranteed to produce a complete or correct answer. Details: [auto-continue.md](auto-continue.md).
- **Tool call & truncated response recovery.** When vLLM truncates a tool call mid-JSON (`finish_reason: 'length'`), the extension uses `jsonrepair` + `best-effort-json-parser` (the same libraries Copilot's BYOK uses) to recover partial content instead of dropping it to empty `{}`.
- **Connection diagnostics.** **Test & Refresh Models** verifies servers, lists models, corrects ID mismatches, and checks VS Code network gating. **Diagnose Connection** is a deep report comparing SChannel vs. OpenSSL, DNS/TCP reachability, cert chain inspection, proxy detection, and a VS Code settings dump, with a one-line classification of the failure.
- **One-click migration.** Upgrading from an older version auto-migrates legacy global server/sampling settings into per-model entries on first launch. One-time, idempotent, no data loss.
- **Model mode migration.** Version 1.38.0 renames recognized legacy mode identifiers to slugs and adds missing Copilot harness mappings on first launch. Customized parameters and custom names are kept; ambiguous cases warn in Output instead of guessing. A mapping is also derived from a mode's own parameters - a mode that sends `reasoning_effort: "xhigh"` gets the `xhigh` alias whatever it is called - and a default mode no parameter can name is reported for manual mapping, because the Copilot harness can only offer rungs it can label. See [migration policy](../model-configs/README.md#mode-identifiers-and-migration).
- **Chat session cleanup & Privacy sidebar.** The **Privacy** section at the bottom of the **V** sidebar (collapsed by default) shows live read-only status for VS Code/Copilot egress flags, debug file logging, and `.vllm/` prompt recording (with an opt-in `.gitignore` action), links **Clean Copilot Sessions**, **Clean Harness Sessions…** (when installed), and **Clear Debug Log Files**, and provides an on-demand **Where My Data Lives…** report listing paths and sizes on your machine (including sibling editor installs and `~/.dsh`). **Clean Copilot Sessions** wipes selected workspaces' history, including conversation text and its full-text index inside Copilot's session catalog, then attempts to compact the database. An incomplete scan blocks deletion; failed directory removals are reported. Unknown catalog tables holding selected session data block deletion before workspace files are touched. Unmatched catalog paths have a separate catalog-only picker entry; orphaned catalog text cannot be assigned to a workspace and requires the explicitly confirmed whole-catalog wipe, which remains available even without live sessions. **Maintain Copilot catalog** rebuilds the index and retries compaction without deleting conversations, but does not remove orphaned text. Two optional checkboxes delete Copilot's memory files even after sessions are gone; the global one affects every workspace on the machine. See [copilot-integration.md](copilot-integration.md) for the storage layout it acts on. **DeepSeek Harness: Clean Sessions…** provides the equivalent real deletion for harness transcripts, per-session tool spills, and opt-in leftover sweeps (temp snapshots, dead-process logs, orphan caches, harness recordings, zero-remaining attachments, and sidebar tidy). **Show Policy Managed by Organization** reports which Copilot and Chat settings run with a value your own `settings.json` does not contain. The click asks the editor for its own policy diagnostics and, if you choose the account check, to re-pull the policy GitHub holds for your signed-in account; the report then names the settings this build lets an organization force (read out of the editor's `product.json`), which settings no extension can decide either way because a policy also becomes the default the editor reports, and the entry names in the managed-settings file your platform has - names only, never values. Nothing is read until you click, nothing is ever written, and the report says what it cannot prove: who set a given value, and what GitHub reports to your administrator.

---

## Copilot integration

vLLM-Copilot implements the VS Code **Language Model Chat Provider** interface. Copilot routes chat requests to the provider, which sends them to the model's server via the OpenAI-compatible wire protocol (chat completions with SSE streaming), then streams the response back into Copilot. Tool calls, vision, subagent capabilities, and thinking modes are surfaced through the provider's model metadata. On current VS Code the agent loop usually runs in the Agent Host rather than the extension host, and that host reaches us through its BYOK bridge; [Which harness runs your chat](agents-window.md#which-harness-runs-your-chat) lists what the bridge changes.

- The **Configure Utility Model** command switches which model backs MCP servers (`mainAgent` / `copilot` / `none`).
- Model modes and personalities are switched from the Copilot model picker and the extension's own sidebar UI.
- **What can still leave your machine:** VS Code's own features (the inbox decision models, continue-on-web/mobile, provider direct endpoints, and router sharing) upload chat text, your priority file, or provider keys. All five ship disabled and four are experiment-controlled, so VS Code can enable one later. The **Privacy** sidebar section and **Diagnose Connection** show their effective values. The payloads and the lock-off JSON: [README → What can still leave your machine](../README.md#what-can-still-leave-your-machine).

Deep dive into how the extension plugs into Copilot, sessions, and tool calls: [copilot-integration.md](copilot-integration.md).

---

## Commands

| Command | What it does |
|---------|--------------|
| **Add or Reconfigure Server/Model** | Guided flow: enter server URL → discover models → auto-configure → save. An `openrouter.ai` URL routes into the OpenRouter flow. |
| **Test & Refresh Models** | Verify servers, list models, correct ID mismatches, check network settings. |
| **Set Model Personality** | Pick a model, pick a personality preset (or **Default** to clear). |
| **Configure Utility Model** | Switch utility model for MCP servers (`mainAgent` / `copilot` / `none`). |
| **Update Auth** | Rotate API key or change auth headers for a server (right-click on server node). |
| **Rename** | Set a display label for the right-clicked server entry; empty clears it and shows the URL (right-click on server node). |
| **vLLM Deep-Dive** | Open the per-server metrics webview (right-click a vLLM server node). |
| **Open** | Open the web page behind an OpenRouter row in the browser: server row → openrouter.ai, model row → that model's page, **Account** row → your profile settings (right-click; model and Account rows also carry the button inline). |
| **Remove Model** | Remove a single configured model (button in Model Settings). |
| **Delete** | Remove the right-clicked server entry only (with confirm). Refuses while any model still references it; other registry entries on the same URL are untouched. |
| **Move ↑ / Move ↓** | Reorder server rows from the server's right-click menu, or drag one server row onto another (it lands there; dropping below the list moves it to the bottom). The order lives in the `vllm-copilot.servers` array itself - the Dashboard and Model Settings follow it. |
| **DeepSeek Harness: Open Harness** | Start a stopped harness, installing a missing one first, and show its editor tab. Installed harness commands live in the **DeepSeek Harness** palette category (before install, only **Install or Update Harness…** is shown): [DeepSeek Harness](#deepseek-harness). |
| **DeepSeek Harness: Clean Sessions…** | Permanently delete harness session transcripts, cached titles, matching tool spills, and opt-in leftovers (temp snapshots, dead logs, orphan caches, harness recordings, attachments when 0 sessions remain). |
| **Open Log File** | Open today's debug log (utilities). |
| **Clear Log Files** | Delete all debug logs except the active one (utilities). |
| **Reset Usage** | Zero dashboard usage counters for a server or all servers (utilities). |
| **Diagnose Connection** | Deep TLS/proxy/DNS/cert diagnostic report (utilities). |
| **Clean Copilot Sessions** | Permanently wipe Copilot session history for the workspaces you pick, including the conversation text in Copilot's session catalog (utilities). |

---

## Troubleshooting

- TLS / proxy / corporate network issues: run **Diagnose Connection**.
- Stalled requests: check `initialResponseTimeoutMs` (the model may still be loading or the queue backed up) and `streamInactivityTimeout`.
- Free OpenRouter routes that feel dead are rate-limited, not broken.
- Diagnostics settings and the troubleshooting guide: **[Configuration Reference → Diagnostics & Troubleshooting](configuration-reference.md)**.
- Known limitations are listed at the end of the [Configuration Reference](configuration-reference.md).

---

## Reference index

| Doc | Covers |
|-----|--------|
| [Configuration Reference](configuration-reference.md) | Every model entry field, defaults, full parameter table, JSON syntax, troubleshooting, known limitations. |
| [Model config presets](../model-configs/README.md) | Bundled per-model configs: official sampling parameters, modes, budgets; syntax for copy-paste overrides. |
| [Using OpenRouter](openrouter.md) | OpenRouter setup, URL table, manual config, attribution headers. |
| [Auto-Continue](auto-continue.md) | Incomplete-response and early-server-error retries - request shapes, config, and limitations. |
| [Agents window](agents-window.md) | Using vLLM models in the VS Code "Open in Agents" window (Agent Host BYOK). |
| [Copilot integration](copilot-integration.md) | How the extension plugs into Copilot, sessions, tool calls. |

**Maintainer-only docs:** [SGLang compat plan](sglang-compat-plan.md) · [Feature ideas](feature-ideas.md) · [Code review](code-review.md) · [One harness per window, design plan](harness-multi-window-plan.md) · [Dashboard tree drag-and-drop facts](dashboard-dnd.md).
