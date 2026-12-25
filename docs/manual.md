# vLLM-Copilot Manual

The [README](../README.md) is the overview and the getting started. This manual is the task-by-task guide: it owns the feature tour, the views, the harness setup, the commands, and the privacy and cleanup behaviour. The [Configuration Reference](configuration-reference.md) remains the single owner of settings, model fields, parameter tables, defaults, and harness command ids.

## Contents

- [Getting started](#getting-started)
- [Core concepts](#core-concepts)
- [Servers and backends](#servers-and-backends)
- [Configuration](#configuration)
- [Model Settings and the model picker](#model-settings-and-the-model-picker)
- [Picking a model, a mode and an output length](#picking-a-model-a-mode-and-an-output-length)
- [Model modes](#model-modes)
- [Observability & cost](#observability--cost)
- [DeepSeek Harness](#deepseek-harness)
- [Workspace custom instructions](#workspace-custom-instructions)
- [Personalities & system prompts](#personalities--system-prompts)
- [Reliability & tooling](#reliability--tooling)
- [Teams and managed machines](#teams-and-managed-machines)
- [Privacy, session cleanup and where data lives](#privacy-session-cleanup-and-where-data-lives)
- [Commands](#commands)
- [Troubleshooting](#troubleshooting)
- [Maintainer documents](#maintainer-documents)

## Getting started

Follow the [README Quick Start](../README.md#quick-start) to add a model and pick it in Copilot. Remote SSH, WSL, and container windows must run this workspace extension beside the model server; install it while connected to the remote window so localhost addresses keep their intended meaning.

## Core concepts

- **Servers and models are separate.** The server registry holds each endpoint, credential, backend type, and label under a stable entry id. A model references one entry by that id and owns its modes, sampling, capabilities, and budgets. There is no global or default server.
- **Parameters layer per top-level key.** Unset parameters are omitted so the backend default applies. Model defaults override caller options, and the selected mode overrides the model defaults. An Output Length pick owns max tokens when the model declares a length menu.
- **Context and usage come from the server.** Each backend's documented endpoint supplies the window; a missing window is an error, not a guess. After a request, reported usage supplies authoritative token counts while local token counting remains an estimate.

## Servers and backends

The [README backend table](../README.md#supported-servers) lists the supported protocols. The [Configuration Reference](configuration-reference.md#backend-specific-context-resolution) owns endpoint and field details. OpenRouter setup is in [Using OpenRouter](openrouter.md).

**vLLM is the primary target and gets the full feature set.** llama.cpp, LM Studio, Ollama and OpenRouter are supported alongside it with the core features. The backend is auto-detected on Add Server and in Model Settings; pin it per server with the registry entry's `serverType`.

**Every backend gets:** native Copilot integration (chat, tools, vision, streaming), model modes, the output-length picker, personality presets, hidden-system-prompt capture and replace, per-server auth, sampling and token budget, auto-continue, token usage and cost tracking, and Test & Refresh plus Connection Diagnostics.

## Configuration

Use Model Settings for guided editing, or ask Copilot through the bundled configuration tool. Every field, default, range, and request parameter lives in the [Configuration Reference](configuration-reference.md). Workspace copies of the server or model arrays override User settings for that folder, and extension commands write the layer they read.

## Model Settings and the model picker

**Model Settings** is a visual editor for the per-model registry, the second section of the **V** sidebar, under **Dashboard**. Server and model selectors reach unconfigured models too, **Auto-Configure** re-runs preset and HuggingFace discovery, and the sections cover General, Token Budget, Capabilities, Request Params, Transport, Model Modes and System Prompt. The parameter picker knows the parameter names and their types, so enum and boolean params arrive as dropdowns rather than as your memory of the vLLM docs.

<div align="center">
<img src="images/Server-Settings.png" width="600" alt="Model Settings view for editing per-model configuration: sections for personality, token budget, capabilities and request params">
</div>

<!-- SHOT s2 (P1): replace the frame above with images/Model-Settings.png once captured:
<img src="images/Model-Settings.png" width="620" alt="Model Settings with a model selected: the section list and two model modes expanded">
-->

A **model mode** merges its parameters over the model defaults when you pick it, and [Model modes](#model-modes) owns the naming rules. Bundled presets carry `enable_thinking` toggles, temperature and `top_p` pairs for creative against precise output, and JSON schema enforcement for extraction. Anything else vLLM accepts works too, such as `bad_words`, `min_tokens`, stop-token control and `structured_outputs`.

**Output length is its own control**, independent of modes and beside them in the picker, say 16K / 32K / 64K. VS Code remembers your pick per model, and [Model modes](#model-modes) states how the value is applied.

<details>
<summary>How the mode picker survives renames, and what VS Code 1.140 has to do with it</summary>

On upgrade, recognized old mode names and compatible harness mappings migrate automatically with a notification. Customized parameters and custom mode names are preserved; only exact known old preset-control definitions are repaired. Ambiguous cases produce Output-channel warnings instead of guessed mappings. Existing chats keep applying their old selections, and VS Code may omit the picker readout until you choose the mode once more. For binary-thinking models the harness's **High** choice means thinking on, not a new backend effort setting. Policy: [mode identifiers and migration](../model-configs/README.md#mode-identifiers-and-migration).

The **Output Length** dropdown appears the moment a model gains one because VS Code 1.140.0 reads the live provider registration instead of a stale model snapshot ([microsoft/vscode#333413](https://github.com/microsoft/vscode/issues/333413), closed and shipped in that milestone). 1.140.0 is this extension's minimum for that reason.

</details>

## Picking a model, a mode and an output length

The chat input's bottom bar carries a chip such as `Qwen3.8-Flash-Next · Think (Deep) · 16K`. Click it for the picker, then choose the **vLLM-Copilot** provider tab. Every model you configured is there, each carrying its own server, and a model row has its own chips for **mode** and **output length**.

A new chat runs on VS Code's agent host, and that bridge is where the rough edges live. They are upstream, they are open, and they are the reason this section is honest instead of cheerful:

- **Modes come back as effort choices.** A mode named with an effort token (`none`, `low`, `medium`, `high`, `max`) publishes that value and VS Code renders its own label for it. A descriptively named mode such as `Think-Coding` needs one `copilotHarnessMapping` line to appear. Domain modes with no mapping stay available in **Model Settings**.
- **Output Length, the model icon and the price line are missing from the agent-host picker.** Upstream: [microsoft/vscode#340138](https://github.com/microsoft/vscode/issues/340138).
- **The Agents window sends at most 128 tools.** A model that refuses the whole tool list is VS Code's ceiling, not yours: [Known issues](../README.md#known-issues).
- **A session switched to Local still sends everything, and Local is going away.** Microsoft deprecated the Local harness in VS Code 1.146 and removes it in February 2027; it is functionally frozen until then, and an organisation policy can pull it earlier. Local does not exist in the Agents window at all. Use Local for the full controls while it lasts, and put the modes you depend on behind `copilotHarnessMapping` so they survive its removal.

Working in the Agents window ("Open in Agents")? Your models are already there, with personalities applying as they do in the editor; the extension enables that window for you once one model is configured. [Agents window guide](agents-window.md).

## Model modes

A mode is a named bundle of request parameters, declared per model. Plain reasoning rungs use the effort tokens none, minimal, low, medium, high, xhigh, max, and ultra so the Agents window can label them directly. Behavior modes keep descriptive names such as Think-Coding. Use copilotHarnessMapping only when a descriptive mode needs to answer an effort choice; see the [mode policy](../model-configs/README.md#mode-identifiers-and-migration) and the [full mode fields](configuration-reference.md#model-entry-fields).

Output Length is separate from modes. A model whose maxOutputTokens is an array gets the second picker dropdown. The chosen value owns max_tokens and the advertised output budget, so a shorter pick returns prompt headroom. Modes should describe behavior rather than length.

## Observability & cost

The **V** sidebar is a native tree, not a webview: no extra ports, no browser. The Dashboard sidebar shows only rows the backend reports, including health, context, throughput, cache statistics, Last Request, and per-model usage, so a server that publishes no KV cache asks for none. OpenRouter models prefer actual reported cost; configured per-1M rates price other models. The focused [Dashboard reference](configuration-reference.md#dashboard) owns formulas, tooltips, reset behavior, and cost rules.

- **Queue status**: `[n,m]` or `[n]` before the server name, where `n` is running and `m` waiting
- **Per-server metrics**: context window, vLLM version, KV cache usage and hit rate, TTFT, output and prefill speed in tok/s
- **Speculative decoding**: acceptance rate, draft depth, proposal count, when active
- **Last Request**: the most recent request's tokens (input, output, cached, reasoning), TTFT reported against TTFT measured, queue time, generation time and throughput. It updates when a reply finishes, not on the poll interval, and the Output channel prints the same counts plus cache-creation tokens and speculative-decoding stats
- **Token Usage and Cost**: a model-first tree, one line per model carrying the price (`$11.51 today and $31.13 total`), expanding to **Today** and **Overall**. Sub-cent costs keep precision; OpenRouter models use their **actual reported cost** (`usage.cost`) rather than an estimate. **Reset Usage** is a right-click
- **Status bar**: the last request's model glyph and speed, hover for cost, token split and timings, click to open the Dashboard

<div align="center">
<img src="images/ServerDashboard-with-Last-Request.png" width="420" alt="Dashboard sidebar with live server metrics and a Last Request node carrying token counts, TTFT and queue time">
</div>

Right-click a **vLLM** server for the **Deep-Dive** webview: histogram breakdowns for TTFT, TPOT and token counts as hoverable bars, the cache configuration, and the raw metric dump. Deep-Dive is read-only and vLLM-only. It takes one fresh reading when opened or re-invoked, because a background poller against `/metrics` on a server you share with your colleagues is not free. It does not leave a poller running in the background. Non-vLLM backends do not expose `/metrics`, so they show client-measured throughput instead.

## DeepSeek Harness

Copilot keeps taking controls away, and editors such as VSCodium ship no Copilot at all, so this extension carries its own agent. DeepSeek Harness is the optional second interface over the same registry: it runs the models you configured here through the upstream `@deepseek-ai/dsh` agent loop, in a tab inside the editor. Your servers, modes and parameters come along, its usage lands in the same Dashboard totals, and it answers to you instead of to Microsoft's picker. It is dormant until installed: before that there is no harness folder on disk, no status-bar pill, no timer and no notification. It is in beta, and **Report an Issue** in the harness's Diagnostics group is the fastest road to a fix. The [surface specification](harness-ui.md) states the UX contract, the [Configuration Reference](configuration-reference.md#deepseek-harness-settings) owns every harness setting, [the design law](harness.md) owns architecture and rulings, and the [README comparison](../README.md#two-interfaces-copilot-and-the-deepseek-harness) states where the two roads differ.

### Install and first run

1. **Prerequisites.** Node.js on `PATH` with `npm` **and** `pnpm`, at least one configured model whose server still exists, and **a folder open**. The harness works in a workspace: the open folder is the project its sessions run in and the scope its editor tools (files, diffs, diagnostics, terminal) act on, and prompt recordings land in that folder's `.vllm`. With no folder open there is no project, and recording refuses to enable; a multi-root workspace uses the first folder. Install, Start and Restart say so before downloading anything and offer **Add or Reconfigure Server/Model**. The check names the missing tool, reports the Node version it found beside the version the certified harness asks for, and stops only on a missing tool; this extension never installs Node.js, npm or pnpm for you. No C or C++ compiler is needed on any platform: every native dependency (terminal, FFI, image, speech) ships prebuilt for Windows, macOS and Linux x64 and arm64. Linux caveat: those prebuilds are glibc, so Debian and Ubuntu-family, Raspberry Pi OS included, is the verified road.
2. **Install.** Press **Install DeepSeek Harness…** in the sidebar section, or **DeepSeek Harness: Install or Update Harness…** in the palette. The install is one download of the pinned `@deepseek-ai/dsh` into vLLM-Copilot's own storage directory, a few minutes the first time; later starts take seconds. Both harness versions are shown before anything downloads.
3. **Open.** Press **Open Harness**, or click the **DSH** pill in the status bar. The harness arrives as a tab with no browser chrome, named after the conversation it shows. A registry or setting change reaches it through a draining restart that waits for your in-flight request. **Open Another Harness View** gives a second conversation on the same harness; **Show Harness Logs** shows what it is doing.
4. **First Steps.** The onboarding page is described under [First Steps page](#first-steps-page).

<div align="center">
<!-- SHOT s6 (P3): images/first-steps.png, scrolled to "What leaves your machine".
<img src="images/first-steps.png" width="620" alt="The harness First Steps page showing the section that states what leaves the machine">
-->
</div>

**No Copilot needed.** In VSCodium from Open VSX, the same four steps give you a complete agent on your own servers.

**What it is.** Plain `@deepseek-ai/dsh`, never forked and never patched, in its own Node process, loading its plugins from this extension: the model adapter, the web-search arbiter described below, any-to-any subagent model routing across every configured provider (dsh's own switch, under **Plugins → Official → Subagent** inside the harness), and the editor bridge that opens files you click in the harness as pinned tabs beside the chat (`vllm-copilot.harness.openFilesInEditor`). The adapter routes every generation through the same request pipeline Copilot uses, which is where your modes, sampling, output budgets, headers and token accounting live. The agent reaches your editor too: files and diffs, diagnostics, your terminal, and a question to you when it is stuck.

**Five things moved into the harness, where they belong.** Model choice, title model and its output cap, subagent model selection and Computer Use are configured in dsh's own pages now (**Settings → Models**, **Plugins**); a vLLM-Copilot setting for them would be a second truth. Their old keys do nothing.

<details>
<summary>Where it installs, and what it does not touch</summary>

Each editor edition keeps its own extension storage, so VS Code, VS Code Insiders and VSCodium each get a separate `dsh-home` under that edition's vLLM-Copilot global storage. The extension points the harness process's `DSH_HOME` there and launches the runtime its own build pins, which keeps runtime versions, profiles, sessions, credentials and the uninstall scope independent per edition. Windows of one edition share that edition's harness. A standalone dsh installation under its own home is never read or modified. The price is one runtime download per edition and no session sharing between them.

</details>

### First Steps page

**First Steps** is the harness onboarding page shipped with the extension: what it runs on, what leaves the machine, and how to turn web search on. It opens once after a first successful install. The sidebar row **First Steps** and the palette command `DeepSeek Harness: Show Harness First Steps` reopen it; before an install the row reads **First Steps…** and the palette hides the command.

### Web search sends nothing

vLLM-Copilot registers no search backend and sends no query to anyone. `web_search` answers the model that no provider is configured and points the user at the **First Steps** page; the provider plugin you install then owns search, with its own account, its own vendor and no restart. One environment variable, `VLLMC_WEB_SEARCH=hide`, keeps the tool away from the model entirely. The variable is read from the editor's launch environment, so changing it needs a new editor launch. The sentence ends at `web_search`: `web_fetch` is a different tool and stays live, see [What this extension sends itself](#what-this-extension-sends-itself).

### Session personality & prompt recording

Copilot personalities and harness personalities are independent. The harness uses one session-wide native persona template or one of four bundled voices, so its voice reaches every provider inside dsh. Prompt recording writes the harness's own system messages to the workspace recording file and is controlled separately from Copilot capture. Settings and behavior are listed in the [harness settings reference](configuration-reference.md#deepseek-harness-settings).

### Can I add other providers inside the harness?

Yes, **as extra doors, never as a replacement.** dsh ships a multi-provider adapter (`@deepseek-ai/dsh-llm-pi-ai`) and it stays enabled with zero routes: nothing phones out until you add one. Those models appear in the same picker, grouped beside vLLM-Copilot. Our adapter owns the route name `vllmc` and dsh refuses colliding route names, so the two doors cannot clobber each other.

The verified door is the profile's own patch layer, `dsh-home/profiles/vllmc/cordis.patch.yml` inside vLLM-Copilot's storage directory. Edit it **outside** the generated markers, in the space the file reserves for you:

```yaml
- name: '@deepseek-ai/dsh-llm-pi-ai'
  config:
    providers:
      my-gateway:
        displayName: My Gateway
        api: openai-completions          # any OpenAI-compatible server
        baseURL: http://my-gateway.example:8080/v1   # a placeholder; point it at your own server
        apiKeyEnv: MY_GATEWAY_KEY        # a credential reference; no secret in the file
        models:
          - id: my-model
            contextWindow: 131072
```

Routes apply on the next request, with no harness restart. dsh has a Models settings page too, and the installed pi-ai catalogs (OpenAI, Anthropic and the rest) are configured the same way; the patch layer is the path this extension verified end to end.

The honest boundary: **usage accounting only sees traffic that passes through vLLM-Copilot.** Dashboard totals come from our adapter, so a turn routed through pi-ai spends tokens you track on your own side.

### Can I bring my GitHub Copilot models into the harness?

Yes. **DeepSeek Harness: Add GitHub Copilot Models…** runs GitHub's own device sign-in, the same flow the editor's Copilot uses. Leave the domain question empty for **github.com**, or answer it with your company's GitHub Enterprise domain if your seat lives there; a personal access token does not work for this API, which is exactly why the command drives the device flow. Approve the short code in your browser. The command stores the sign-in in the harness credential store, an owner-only file that renews itself, and writes the provider row into the patch layer for you: no YAML editing, and no endpoint or token appears in a config file. Your plan's models (whichever this runtime's catalog knows) appear grouped under GitHub Copilot once the harness restarts, which the command offers right after writing the row. Re-run it to renew the sign-in or refresh the list after a plan change; re-running touches nothing else in the patch layer. Same billing boundary as any pi-ai door: Copilot usage is billed by your GitHub plan and never lands in the Dashboard totals.

## Workspace custom instructions

For Copilot chats, VS Code merges .github/copilot-instructions.md, AGENTS.md, and CLAUDE.md into the system message and the extension forwards what arrives. Inside the harness, dsh itself reads root AGENTS.md and CLAUDE.md. This extension adds the Copilot instruction locations dsh cannot reach: .github/copilot-instructions.md when it does not repeat root law, every .instructions.md file under .github/instructions and ~/.copilot/instructions up to five folders deep, and ~/.copilot/copilot-instructions.md. Repository law arrives first.

Files whose applyTo matches the session always patterns load at session start. Other patterns activate when the agent reads or edits a matching path. The mirror follows the Copilot harness, not VS Code's instruction toggles, so editor-only settings and .claude/rules do not change the harness.

## Personalities & system prompts

Copilot injects roughly 21 KB of hidden safety and identity rules into every request. Two mechanisms deal with that text.

**Hidden System Instructions, capture and replace.** See the exact text, then rewrite it:

1. Set `vllm-copilot.systemMessageCapture: true`.
2. Unique system messages land in `.vllm/system-messages.json`.
3. Write a JSON file of find/replace rules.
4. Point `systemMessageReplacementsFile` at it on the model entry, or press **Load** in Model Settings.

Replacements are exact substring matches, applied in order to every system message before it reaches vLLM.

**Personality presets** do the same job with text already written. Pick one per model in **Model Settings → General**, or run **Set Model Personality**; the choice follows you across workspaces.

| Preset | What it does |
|--------|--------------|
| **Default (no personality)** | No replacements; Copilot's original system prompt |
| **Raw (Model Natural)** | Strips Microsoft's safety, identity and behavioral boilerplate. No persona injected |
| **Supportive Mentor** | Patient mentor who builds better engineers. High standards, honest feedback, explains the why |
| **Critical Senior Dev** | Cold architectural judgment. Evaluates code and trade-offs with zero sentiment |
| **Sarcastic Robot** | Brilliant, condescending, politically incorrect. Fixes your code anyway |
| **Spartan** | Minimalist replies: short, little to read, to the point. Saves tokens |

Each preset ends with `{ "include": "prompt-replacements-common.json" }`, the shared boilerplate-removal file sitting beside it: the voices live once per preset, the removals once in that file. An include is always a path, and a bare filename resolves next to the file, so a personality of your own stays portable byte for byte as long as it sits next to a copy of that file; saving into the `personalities/` folder guarantees it. In your own file that include is one line you may keep, move or delete.

> **Uncensored.** Every personality except **Default** strips Microsoft's hidden safety and identity rules before your model sees them. Same philosophy as an abliterated model, applied at request time in software you run. No open model neutered by a corporate ruleset inside a box you control. You own the policy and you carry the consequences: see [DISCLAIMER.md](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/DISCLAIMER.md).

Bundled filenames are extension-owned and reseeded at activation; customize under your own filename. Custom personality files and the exact replacement-rule format are documented in the [Configuration Reference](configuration-reference.md#personality-presets).

### Two harnesses, two prompts

The Local harness uses the historical unscoped rules. Microsoft deprecated Local in VS Code 1.146 and removes it in February 2027. The Copilot harness uses rules tagged scope copilot; rules bound to one prompt wording also carry wording sdk. When Microsoft changes that prompt, affected rules are re-anchored and superseded wording is removed. [Agents window](agents-window.md#which-harness-runs-your-chat) explains which harness a session uses.

## Reliability & tooling

Models and providers misbehave, so the extension makes bounded recovery attempts. They are best effort: they can fail, they can retry the wrong thing, and they are not a safety net.

- **Auto-continue.** Some models, Qwen among them, sometimes return no answer or stop mid-sentence; a remote provider can also fail after HTTP 200 but before any answer text or tool call reaches Copilot. The extension retries with assistant prefill, a vLLM continuation, or the identical request (`autoContinueRetries`, default 1). A retry is not guaranteed to produce a complete or correct answer.
- **Tool-call repair.** When a model truncates a tool call mid-JSON (`finish_reason: length`), the extension recovers the partial call with `jsonrepair` and `best-effort-json-parser`, the same libraries Copilot's BYOK path uses, instead of dropping the call as an empty object.
- **Bounded HTTP retries.** A transient error before streaming is retried once, honouring `Retry-After` capped at 10 s. A mid-stream failure uses the auto-continue budget and is never replayed once answer text or a tool call has reached Copilot.
- **Diagnostics:** Test & Refresh checks configured servers and models, including an authenticated OpenRouter key check, lists loaded models, corrects ID mismatches, and offers context-window repair when metadata is missing. Diagnose Connection reports DNS, TCP, TLS, proxy, and effective HTTP settings; it also compares SChannel against OpenSSL, checks the certificate chain, and prints a one-line failure classification. See [Troubleshooting](configuration-reference.md#troubleshooting).
- **Migrations:** Configuration migrations preserve customized values and warn on ambiguous cases. Recognized mode renames are documented in the [preset policy](../model-configs/README.md#mode-identifiers-and-migration).
- **Cleanup:** Clean Copilot Sessions handles Copilot history, its catalog, memory, and compaction. Clean Harness Sessions handles transcripts and opt-in leftovers. Data locations and the Privacy sidebar are described in [Privacy, session cleanup and where data lives](#chat-session-cleanup--privacy-sidebar).

Detail: [auto-continue](auto-continue.md), [retry and recovery](retry-and-recovery.md).

## Teams and managed machines

vLLM-Copilot gives a company, or an individual, Copilot's front end over their own inference. Operations get live serving metrics, per-model usage and cost. GitHub Copilot supplies the chat, tools, picker and other interaction features. The data claims are the ones at the top of the [README](../README.md): no subscription, no affiliation, no central service, no telemetry from this extension. No prompt, file or code content leaves the machine except to the inference server you configured, plus the doors named in [What this extension sends itself](#what-this-extension-sends-itself). Other extension traffic is metadata: a model id sent to HuggingFace, a preset filename fetched from this repository on GitHub, configuration and service status.

- **Multi-server at scale.** Add any number of servers and use their models interchangeably. Each server and model keeps its own endpoint, auth, sampling and token budget, which is how teams, environments and credentials stay isolated.
- **Per-server credentials.** Auth belongs to the server, never to a model and never to one global key. The headers sit in `vllm-copilot.serverHeaders`, keyed by the server's `id`; the registry entry that models reference by `server` id no longer holds them.
- **Settings Sync carries your registry, not your keys by default.** Settings Sync uploads your user settings and keeps the latest 20 versions of each category, so `vllm-copilot.servers` and `vllm-copilot.models` ride along on purpose: URLs, labels, token budgets and modes are the part worth finding again on another machine. `vllm-copilot.serverHeaders` is declared `ignoreSync`, which is also why credentials are not a field inside a server entry: the sync engine excludes a whole setting, never one field of one. That is a manifest default, not a lock. An explicit `-vllm-copilot.serverHeaders` entry in `settingsSync.ignoredSettings` can force it into sync, so do not add one; uninstalling the extension removes the declaration, so remove keys that remain before uninstalling. Do not set `disallowSyncIgnore` on it: despite the name, VS Code uses that property to force a setting into sync. On the first start after this release a one-time migration copies usable headers from your User-layer `servers` entries into `serverHeaders` and removes them from the synced registry. VS Code's automatic Restart Extensions after installing the update can run the new code before the new setting is registered; the extension then leaves the old copies untouched and opens a modal **Reload Window** prompt, because only a full window reload rebuilds the configuration registry. Until that reload, the new runtime sends no credentials from the old entries. Headers in a workspace `.vscode/settings.json` are not copied, read or rewritten: they are reported in Output for the repository's owner to delete. Stored credentials are attached only to servers defined in your User settings, so a workspace override runs without them; authenticated Add, Update Auth and Replace are refused while a workspace override is active, because saving into the workspace layer would store a key that is never sent. The migration scrubs the local synced registry but cannot recall versions already uploaded before this update, or copies still held by a signed-in device running an older version; update your other devices and clear the cloud sync data if that matters. What no extension can observe is whether Sync is switched on at all - the **Privacy** sidebar therefore describes what would go, and the Accounts menu is where you stop it.
- **Cost per model.** Cumulative token and USD spend, Today and Overall, with OpenRouter preferring actual reported cost.
- **Retries and diagnostics.** Bounded `Retry-After` handling, TLS, proxy and certificate diagnostics, session cleanup, and the recovery attempts above.

The eight settings below ship disabled, and four of the first five carry an experiment flag that lets VS Code enable them without asking. **Diagnose Connection** reads all eight and prints their effective values, so one report answers the question instead of your memory, and the **Privacy** sidebar shows the same eight live. Signed-out users send nothing: the decision-model features need a Copilot account, and each answer spends that account's requests. An organisation can enforce the disabled state of the two decision-model features with the `ChatSessionsDecisionModels` policy, and of session sync with the `CopilotSessionSync` group policy. Write the values down if you want to hold the door yourself, because an explicit user setting outranks an experiment assignment. Those eight are the chat-content doors, and the **Privacy** sidebar reads exactly those plus one: VS Code's own usage telemetry, which ships open and is named separately for it.

| Setting | What it sends |
|---------|---------------|
| `sessions.list.needsYou.enabled` | Session titles and the last agent message, to a Copilot decision model |
| `sessions.list.inboxPriorities.enabled` | Session titles, last agent messages, and the priorities in `~/.copilot/inbox.md` |
| `chat.agentHost.openOnWebAndMobile.enabled` | A local session relayed to GitHub Mobile or the browser, once your machine is shared as a GitHub environment |
| `chat.agentHost.byokModels.directEndpoints.enabled` | The stored API keys of your Copilot provider groups, to each agent host you connect to |
| `chat.copilot.modelRouter.enabled` | Your model-router text, to remote agent hosts; every client there can read it |
| `chat.sessionSync.enabled` | Session transcripts, the file paths tools touched, and the repo and branch, to your GitHub account as read-only cloud history |
| `github.copilot.chat.otel.enabled` | Every model call and tool run, as OpenTelemetry traces to the endpoint you or your launch environment named |
| `github.copilot.chat.otel.captureContent` | The same export carrying full prompts, responses, system instructions and tool arguments, untruncated |

```json
{
  "sessions.list.needsYou.enabled": false,
  "sessions.list.inboxPriorities.enabled": false,
  "chat.agentHost.openOnWebAndMobile.enabled": false,
  "chat.agentHost.byokModels.directEndpoints.enabled": false,
  "chat.sessionSync.enabled": false
}
```

**Session sync is the door that needs a second key.** It uploads read-only history for eligible new local sessions, filtered for recognised secrets on a best-effort basis, and it needs local session tracking, which ships on ([VS Code: session history](https://code.visualstudio.com/docs/agents/run/sessions/session-history)). Since 2026-12-17 VS Code also requires usage telemetry for it, so a build carrying [microsoft/vscode#353954](https://github.com/microsoft/vscode/pull/353954) refuses the upload while `telemetry.telemetryLevel` reads `off`, which makes turning the level down a second, independent way to close this door. Turning the door off does not delete what already went; **Delete Session Sync Data** is what does that, and it is GitHub's command, not ours. Synced sessions are tied to your account, and an admin who enables or disables the policy sees no session content either way. Your model choice is not the boundary here: the transcript of a session that ran on your own vLLM server is as syncable as one that ran on GitHub's.

**The OpenTelemetry pair has no settings file of its own, which is why this extension reads the environment too.** `COPILOT_OTEL_ENABLED` or a set `OTEL_EXPORTER_OTLP_ENDPOINT` in the shell that launched the editor turns the exporter on while both settings read `false`, so the **Privacy** row, its picker and **Diagnose Connection** name the variable that armed the path rather than reporting a door nobody opened ([VS Code Copilot Chat: agent monitoring](https://github.com/microsoft/vscode-copilot-chat/blob/main/docs/monitoring/agent_monitoring.md)). Content capture stays a separate switch and defaults off, so metadata-only export and full-prompt export are different answers.

The ninth line the sidebar and the report print is not a door. `telemetry.telemetryLevel` is VS Code's own product telemetry and ships open, so the row lists it as its own clause (`telemetry: all`) and keeps its warning icon for the eight doors; a warning at the factory default is how a row stops being believed. Only `off` sends nothing, and any other value also enrols the build in VS Code's experiment rollouts ([VS Code: telemetry](https://code.visualstudio.com/docs/configure/telemetry)). A third-party build can disable telemetry below the setting, and this extension reads the setting, not the build's support for it.

None of these change where our requests go. VS Code registers only its own vendors as direct endpoints and `vllm-copilot` is not one of them, so our requests always run through this extension.

### What this extension sends itself

Those eight doors and the telemetry line are VS Code's own settings, and the **Privacy** sidebar reads exactly them. Three more doors exist, two of them ours, one of them yours, and no sidebar row covers them.

- **Model metadata, and only when you ask.** **Add or Reconfigure Server/Model** and **Auto-Configure Model** look the model up: its id goes to HuggingFace (`/api/models/<id>` and that model's `generation_config.json`), and the preset files for it come from this repository on GitHub. Nothing fetches on a timer, and no prompt, code or file content travels. The id is the payload, so an observer on that network learns which model you run and nothing about what you asked it.
- **`web_fetch` in a harness session goes where the model points.** `web_search` sends no query, because this extension registers no backend. `web_fetch` is a separate tool and stays live: the model names a URL and your machine retrieves it, over local HTTP. It has no vLLM-Copilot switch, because it is dsh's tool and the model decides the destination.
- **The GitHub Copilot door is signed in, by you.** **DeepSeek Harness: Add GitHub Copilot Models…** runs GitHub's device sign-in and stores the grant in the harness credential store. Sessions on those models are served by GitHub's Copilot API and billed by your plan, so they leave the machine by design and never appear in the Dashboard totals.

**Show Policy Managed by Organization** answers the privacy question a managed laptop raises: which Copilot and Chat settings run with a value your own `settings.json` does not contain. The row reads nothing until you click it. The click lists the settings this build lets an organisation force (from the editor's own `product.json`), opens the editor's policy diagnostics, and only if you allow it asks the editor to re-pull the policy GitHub holds for your account. It states what it cannot prove: a policy also becomes the default the editor reports, so a pinned value and an untouched one reach an extension as identical bytes, and no client-side check shows what GitHub tells your administrator. It prints entry names, never values, and the extension never sees a token, because the request to GitHub is the editor's own with the editor's session.

## Privacy, session cleanup and where data lives

<a id="chat-session-cleanup--privacy-sidebar"></a>

The **Privacy** section sits at the bottom of the **V** sidebar, collapsed by default. It shows live status for the VS Code and Copilot egress flags, debug file logging, and `.vllm/` prompt recording including whether a `.gitignore` covers it. From there you launch **Clean Copilot Sessions…**, **Clean Harness Sessions…** when the harness is installed, and **Clear Debug Log Files**, or open the on-demand **Where My Data Lives…** report that lists every storage path and size on the machine, sibling editor installs and `~/.dsh` included.

<div align="center">
<!-- SHOT s7 (P3): images/Privacy-sidebar.png, the section expanded.
<img src="images/Privacy-sidebar.png" width="440" alt="The Privacy section of the V sidebar with egress flags, recording status and the cleanup commands">
-->
</div>

**Clean Copilot Sessions** (`Ctrl+Shift+P` → Utilities) is a security cleanup, not a disk cleaner. Pick workspaces; it removes their session history and reports anything it cannot finish: the session lists in each workspace's `state.vscdb` plus `chatSessions/`, `chatEditingSessions/`, `transcripts/`, `debug-logs/` and `chat-session-resources/`; the workspace's rows in Copilot's session catalog, which is where **the actual prompts and replies** live, together with the full-text index over them. The database is then compacted so deleted text leaves the freed pages and the WAL, or the report says physical cleanup is still needed. Restart VS Code afterwards.

<details>
<summary>What that picker offers, and what it refuses to guess</summary>

History with no folder (`cwd IS NULL`) is reachable through **All global sessions**, which also covers the global session list and empty-window chats. Multi-root workspaces match on each resolvable root, and duplicate normalized roots count once. An unresolvable root is disclosed before deletion and marked incomplete afterwards, even when the other roots were cleaned. Catalog sessions whose paths match no readable workspace folder appear under **Unattributed catalog sessions**; selecting that entry deletes their catalog text, not your files or repo memory. A separate, explicitly-labelled entry wipes the entire Copilot catalog across every project. If catalog text has lost its session row, a scoped cleanup warns rather than guessing its workspace, and the whole-catalog option stays available.

Catalog row deletion and search-index rebuilding share one transaction. An incomplete session-store scan stops before the picker; a failed directory removal is reported rather than treated as an absent folder. Unknown session-keyed tables holding selected data block deletion before any workspace file or memory is touched, and a known-table or index-rebuild failure rolls the transaction back and leaves local data alone. If VACUUM or the WAL checkpoint fails after the delete commits, old bytes may remain. **Maintain Copilot catalog** rebuilds the index and retries compaction without deleting conversations; it does not remove orphaned rows.

**Copilot memory is not deleted by default.** Two checkboxes opt in: repo memory for the selected workspaces, and global user memory. The second reaches **every workspace on the machine**, not just your selection. The result separates removed, already-absent and failed, including partial repo-memory deletion. Copilot's own *Clear All Memory Files* deletes user-level memory everywhere and repo memory only in the workspace you run it from.

</details>

### DeepSeek Harness sessions

**DeepSeek Harness: Clean Sessions…** is the delete button the harness itself does not have. Its own session menu stops at **Archive**, and Archive is a flag: the conversation leaves the list, stops running, and keeps every byte. Transcripts live under `dsh-home/sessions/<project folder>/<session id>/`, one compressed log per session, including one per **subagent run**, which is why a folder you opened twice can hold forty of them.

The command lists every session and subagent run per folder with title, size, turn count and last-used date, then asks once, naming the folders and the bytes it is about to free. It **refuses to touch anything while the harness is running**; one button stops it, in-flight requests draining first, and a window that only borrowed the harness tells you which window to stop it from. It deletes only ids it found on disk, plus what belonged to those sessions alone: the cached rows derived from the transcript and the tool scratch the session spilled under your OS temp folder. Dashboard totals, harness settings, personality files and Copilot's `.vllm/system-messages.json` are not part of it.

<details>
<summary>The opt-ins, spelled out</summary>

Each of these appears in the same picker only when it exists, and each is confirmed with counts, sizes and paths: **orphaned projection-cache files** (plaintext snippets left by sessions you already deleted; the caches of sessions you keep are untouched, because that would only blank their titles), **harness temp snapshots and logs** (file-diff snapshots, dead-process output logs and orphaned scratch under the shared OS temp folder; nothing named `dsh-acl-*` is ever in scope, and other editors share that folder, so close them first), **harness prompt recordings** (`.vllm/dsh-system-messages.json` plus legacy files, never Copilot's recording, and a recording another process holds a write lock on is refused rather than stolen), and **pasted images and uploaded files**, which go only once no harness session remains, because that store is content-addressed and a surviving session may still reference any block in it. A separate entry tidies the harness's sidebar listings for ids whose files are already gone; the harness tolerates them either way, so nothing is rewritten unless you ask. Turning harness prompt recording **on** inside a git repository whose `.vllm/` nothing ignores offers the `.gitignore` line, and the repository is edited only if you click it.

</details>

## Commands

The [Configuration Reference commands](configuration-reference.md#commands) list command names and effects. Commands that act on the node you clicked (Update Auth, Rename, Move, Delete, Remove Model, Model Selector, Set Cost…, Set Poll Interval) stay off the palette and live on the Dashboard tree or in Model Settings. The palette carries Add or Reconfigure Server/Model, Add Server (no model), Auto-Configure Model, Test & Refresh Models, Set Model Personality, vLLM Deep-Dive, the Utilities tools (diagnostics, log files, utility model, session cleanup, usage reset, and gateway management once a `umixer` entry exists), and the DeepSeek Harness category.

| Command | What it does |
|---------|--------------|
| **Add or Reconfigure Server/Model** | Guided flow: server URL, model discovery, auto-configure, save. An `openrouter.ai` URL routes into the OpenRouter flow |
| **Test & Refresh Models** | Verify servers, list models, correct ID mismatches, check network settings |
| **Set Model Personality** | Pick a model, pick a preset, apply on the next request |
| **Configure Utility Model** | Switch the utility model used for MCP servers and Copilot agent mode: `mainAgent`, `copilot`, or `none` |
| **vLLM Deep-Dive** | Per-server webview with full metrics and histograms (right-click a vLLM server) |
| **Diagnose Connection** | Deep TLS, proxy, DNS and certificate report |
| **Clean Copilot Sessions** | Security cleanup of Copilot history, catalog, index and memory |
| **DeepSeek Harness: Install or Update Harness…** | The only harness command in the palette before you install; sidebar rows own Start, Stop, Open, settings and cleanup |

The full list, including auth rotation, model and server removal, log tools and the harness commands with their palette and sidebar gating: [Configuration Reference → DeepSeek Harness commands](configuration-reference.md#deepseek-harness-commands).

## Troubleshooting

- Connection, proxy, and certificate failures: run Diagnose Connection as described in [Troubleshooting](configuration-reference.md#troubleshooting).
- Stalled streams or long model loads: review initialResponseTimeoutMs and streamInactivityTimeout in the [model fields](configuration-reference.md#model-entry-fields).
- Empty, reasoning-only, or truncated output: check [Auto-Continue](auto-continue.md), the model's output budget, and the server log. Visible output that ends without a finish reason now produces an explicit incomplete-response warning and is not replayed automatically.
- Free OpenRouter routes that feel slow are commonly rate-limited. Use Test & Refresh to distinguish an accepted key from an authentication failure.
- A plugin install inside the harness refuses with `ERR_PNPM_UNEXPECTED_STORE`: pnpm will not modify a package tree another major of it built, and the harness profile is such a tree. Reload the window and start the harness once, then install again; that start compares the pnpm on PATH with the one that built the profile's tree and recreates the tree on the store the current pnpm uses. The comparison is asked once per window, so a pnpm upgraded in a terminal reaches an open window through the reload, not through a harness restart.

### Open upstream reports

- **Subagents refuse your BYOK models.** [microsoft/vscode#333802](https://github.com/microsoft/vscode/issues/333802)
- **VS Code drops historical thinking parts before the provider sees them.** [microsoft/vscode#326597](https://github.com/microsoft/vscode/issues/326597)
- **The output room VS Code reserves ignores your configured output cap.** [microsoft/vscode#321761](https://github.com/microsoft/vscode/issues/321761)

Five of the six reports this project filed upstream are still open; [#333413](https://github.com/microsoft/vscode/issues/333413) is closed and shipped in VS Code 1.140.0. Add a reproduction to any of them: evidence and volume are what move Microsoft.

Two housekeeping notes. Since v1.40.12 the extension opens no update notice of its own; the **Changelog** tab of the extension page carries each release's news for Marketplace and VSIX installs alike, and the harness **First Steps** page is the one thing that still opens itself, once, after a first harness install. And the Open VSX build can trail the Marketplace one by a patch, so a VSCodium user may not have the newest fix on the day it lands.

## Maintainer documents

[Feature ideas](feature-ideas.md) holds only active, evidence-gated ideas. [Live issues](code-review.md) holds open findings and standing rulings. [Complexity audit](complexity-audit.md) owns the structural review method and waivers. [Harness design](harness.md), [harness UI](harness-ui.md), [upstream issues](harness-upstream-issues.md), [automated testing](automated-user-testing.md), and [Dashboard drag-and-drop facts](dashboard-dnd.md) cover their named subjects. Dev setup, project rules and the dependency license policy (permissive-only allowlist enforced by `npm run license:check` in the build, `THIRD-PARTY-NOTICES.txt` regenerated with `npm run license:notices`): [CONTRIBUTING.md](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/CONTRIBUTING.md).
