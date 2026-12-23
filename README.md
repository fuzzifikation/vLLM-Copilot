<div align="center">

<a href="https://github.com/fuzzifikation/vLLM-Copilot">
<img src="https://github.com/fuzzifikation/vLLM-Copilot/raw/main/docs/images/logo.png" width="240" alt="vLLM-Copilot">
</a>

# vLLM-Copilot
[![VS Marketplace](https://img.shields.io/badge/Get_on_VS_Marketplace-blue?logo=visualstudiocode&logoColor=white)](https://marketplace.visualstudio.com/items?itemName=System-Sciences.vllm-copilot) [![vLLM](https://img.shields.io/badge/vLLM-Primary-01C286)](https://github.com/vllm-project/vllm) [![OpenRouter Supported](https://img.shields.io/badge/OpenRouter-Supported-00B3A6?logo=openrouter&logoColor=white)](https://openrouter.ai) [![Agents Window](https://img.shields.io/badge/VS_Code-Agents_Window_Ready-007ACC?logo=visualstudiocode&logoColor=white)](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/agents-window.md) [![Last Commit](https://img.shields.io/github/last-commit/fuzzifikation/vLLM-Copilot)](https://github.com/fuzzifikation/vLLM-Copilot/commits/main)  [![License: MIT extension](https://img.shields.io/badge/License-MIT%20extension-yellow.svg)](#license)[![License: BUSL-1.1 source](https://img.shields.io/badge/License-BUSL--1.1-orange)](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/LICENSE)

**Your vLLM-served models inside GitHub Copilot and the VS Code Agents window.** GitHub Copilot provides the familiar chat, tools, and model picker; you provide the model. Requests to your models (prompts, code, context) are never sent to Copilot! **Multi-server, multi-user.** Full vLLM request control, live observability. Also works with OpenRouter (400+ cloud models, no local infrastructure, many free options), llama.cpp, LM Studio, and Ollama. **Optional second interface:** the built-in **DeepSeek Harness** runs those same models through a real agent loop inside the editor, Copilot not required.
</div>

> **Disclaimer.** This extension does not protect against misuse, does not provide security or safety guardrails, and does not guarantee the absence of bugs. Language models may produce harmful or incorrect output and may misuse this extension (tools, file edits, commands). Paid models cost real money and any price this extension shows is a best-guess estimate: the bill is yours. You own the consequences. Source is public: [github.com/fuzzifikation/vLLM-Copilot](https://github.com/fuzzifikation/vLLM-Copilot). Full text: [DISCLAIMER.md](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/DISCLAIMER.md).

<div align="center">

<a id="new-ui"></a>
The UI for picking a vLLM-Copilot model changed, because Microsoft rebuilt the picker around its own agent host. It now works like this:
<a href="https://github.com/fuzzifikation/vLLM-Copilot/raw/main/docs/images/Howto-use-the-new-UI.png">
<img src="https://github.com/fuzzifikation/vLLM-Copilot/raw/main/docs/images/Howto-use-the-new-UI.png" width="560" alt="How to use the Copilot model picker: the circled vLLM-Copilot provider tab at the top, a pinned model with mode and output-length chips, and the circled Local session selector at the bottom left of the chat input">
</a>

<em><strong>How to use the new Copilot UI:</strong> a new chat runs on VS Code's agent host, which offers mapped effort choices only (<a href="#known-issues">other picker metadata remains missing</a>). For the full mode and output-length controls, switch the chat to <strong>Local</strong> (bottom left of the chat input) while Local still exists: Microsoft deprecated it in VS Code 1.146 and removes it in February 2027. Then pick your model under the circled <strong>vLLM-Copilot</strong> tab. Details: <a href="https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/agents-window.md#which-harness-runs-your-chat">which harness runs your chat</a>.</em>

</div>

<div align="center">

**Video guides** *thank you for 1k downloads!*
<table>
<tr>
<td align="center"><a href="https://www.youtube.com/watch?v=yXGaIWgzmXo&list=PLX5fAAeBRJkg&index=1"><img src="https://img.youtube.com/vi/yXGaIWgzmXo/maxresdefault.jpg" width="280" alt="vllm-Copilot: 1. Getting Started (7:43)"></a><br><a href="https://www.youtube.com/watch?v=yXGaIWgzmXo&list=PLX5fAAeBRJkg&index=1">1. Getting Started (7:43)</a></td>
<td align="center"><a href="https://www.youtube.com/watch?v=bG3CfTAKE6I&list=PLX5fAAeBRJkg&index=2"><img src="https://img.youtube.com/vi/bG3CfTAKE6I/maxresdefault.jpg" width="280" alt="vllm-Copilot: 2. Server Dashboard (1:35)"></a><br><a href="https://www.youtube.com/watch?v=bG3CfTAKE6I&list=PLX5fAAeBRJkg&index=2">2. Server Dashboard (1:35)</a></td>
</tr>
<tr>
<td align="center"><a href="https://www.youtube.com/watch?v=Aioj3uz1bZI&list=PLX5fAAeBRJkg&index=3"><img src="https://img.youtube.com/vi/Aioj3uz1bZI/maxresdefault.jpg" width="280" alt="vllm-Copilot: 3. System Prompt Replacement and Personalities (8:49)"></a><br><a href="https://www.youtube.com/watch?v=Aioj3uz1bZI&list=PLX5fAAeBRJkg&index=3">3. System Prompt Replacement and Personalities (8:49)</a></td>
<td align="center"><a href="https://www.youtube.com/watch?v=m9sAsLGscCQ&list=PLX5fAAeBRJkg&index=4"><img src="https://img.youtube.com/vi/m9sAsLGscCQ/maxresdefault.jpg" width="280" alt="vllm-Copilot: 4. OpenRouter Integration (6:22)"></a><br><a href="https://www.youtube.com/watch?v=m9sAsLGscCQ&list=PLX5fAAeBRJkg&index=4">4. OpenRouter Integration (6:22)</a></td>
</tr>
</table>

</div>

## Description

vLLM-Copilot puts your own vLLM servers inside GitHub Copilot, for teams that run AI on their own inference for many users:

- **Data handling**: **No subscription. No affiliation. No central service. No telemetry.** Prompts, code, and company data go only to each model's configured inference server. They are never sent to GitHub Copilot or GitHub. Other extension traffic (model metadata from HuggingFace, curated presets from GitHub) carries no work content. Plugins you install in the harness are separate software: they hold their own keys and open their own connections. That claim covers this extension, not what you add to it.
- **[Works in the VS Code Agents window](#agents-window-screenshot)**: your vLLM models in the new "Open in Agents" agent cockpit, with autonomous sessions, worktree isolation, all of it. Auto-enabled since v1.35.0, nothing to configure, just restart VS Code. See [Agents window guide](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/agents-window.md).
- **vLLM observability**: a live dashboard of server availability, queue status, KV-cache usage, TTFT, throughput, per-request token details, and a cumulative token & cost tracker. Your admins and users will know what is going on!
- **Last request at a glance**: the status bar shows your latest request's model glyph (OpenRouter or vLLM) and its generation speed. Hover for that reply's cost, token split and timings, click to open the Dashboard.
- **Multi-server, multi-user by design**: each server and model carries its own endpoint, auth, sampling, and token budget. Different teams, environments, or credentials stay isolated and independently managed. But all models are available in the model picker of familiar Copilot!
- **Full request control**: model modes give you any vLLM parameter, such as thinking effort, sampling, and structured output. A dedicated **Output Length** dropdown caps response length without a settings edit. Switch both per model from the Copilot picker.
- **Your model, your rules (uncensoring)**: personality presets strip Copilot's hidden Microsoft safety and identity rules from every request - like serving an abliterated model, but at request time. You own the policy. See [Personalities & System Prompts](#personalities--system-prompts).
- **Bring your own personality**: write your own find/replace personality file (a template is one click away in Model Settings), keep it wherever you want, even in your repo, attach it with "Load", and every edit applies on the next request.
- **OpenRouter**: add any of **hundreds of cloud models** in a few clicks. Useful for teams without GPU capacity. Real context window, capabilities, pricing, and **actual spend** (`usage.cost`) show on the dashboard. See [Using OpenRouter](#using-openrouter).
- **Other backends supported**: llama.cpp, LM Studio, and Ollama alongside vLLM, each with core features like chat, streaming, tools, personalities, and usage tracking.
- **Two interfaces, one registry**: Copilot is the first one. The second is the built-in [DeepSeek Harness](#deepseek-harness), an optional agent that runs the same servers, models, modes and personalities in its own editor tab and answers to you instead of to Microsoft's picker. It is dormant until you install it, and it is the whole product in an editor with no Copilot, VSCodium included.

<div align="center">
For full view expand the details-arrow:
<details>
<summary><img src="https://github.com/fuzzifikation/vLLM-Copilot/raw/main/docs/images/overview.jpg" width="500" alt="Overview of all vLLM-Copilot features"></summary>

<img src="https://github.com/fuzzifikation/vLLM-Copilot/raw/main/docs/images/overview.jpg" alt="Overview of all vLLM-Copilot features (full size)">

</details>

<em>Every vLLM-Copilot feature at a glance. Click to zoom.</em>

</div>

<div align="center">

<a id="agents-window-screenshot"></a>
<a href="https://github.com/fuzzifikation/vLLM-Copilot/raw/main/docs/images/Agents-Window.png">
<img src="https://github.com/fuzzifikation/vLLM-Copilot/raw/main/docs/images/Agents-Window.png" width="500" alt="vLLM-Copilot models in the VS Code Agents window model picker: MiniMax-M3, GLM-5.3, GLM-5.2-FP8 and DeepSeek-V4-Pro, each on its own server">
</a>

<em>Your vLLM models, straight from your own servers, in the VS Code <strong>Agents window</strong> ("Open in Agents"). Click to zoom.</em>

</div>

If you want to support this work: [![Sponsor via PayPal](https://img.shields.io/badge/Sponsor-PayPal-00457C?logo=paypal&logoColor=white)](https://paypal.me/DieterSchwarzmann) [![Support on Ko-fi](https://img.shields.io/badge/Support-Ko--fi-FF5E5B?logo=ko-fi&logoColor=white)](https://ko-fi.com/fuzzifikation) [![GitHub Sponsors](https://img.shields.io/badge/Sponsor-GitHub-ea4aaa?logo=github&logoColor=white)](https://github.com/sponsors/fuzzifikation)

---

## Contents

- [Disclaimer](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/DISCLAIMER.md)
- [Quick Start](#quick-start)
- [What makes this different from BYOK?](#what-makes-this-different-from-byok)
- [Enterprise & team deployment](#enterprise--team-deployment)
- [Features](#features)
- [Servers & backends](#servers--backends)
- [Commands](#commands)
- [Known Issues](#known-issues)
- [Development](#development)
- [Support](#support)

## Quick Start

**Requirements:** GitHub Copilot Chat (you need a GitHub account, but no subscription), plus either a running model server (vLLM, llama.cpp, LM Studio, Ollama) or an OpenRouter API key.

> **Add a vLLM server** (or llama.cpp, ollama, lm-studio)

<table>
<tr><td>

1. **Install** this extension from the VS Code Marketplace.
2. **Open the vLLM panel:** click the **V** icon in the activity bar (left sidebar). The **Dashboard** opens.
3. **Add your vLLM server & model:** *(same for llama.cpp, lm-studio, ollama)* in the Dashboard, click **Add or Reconfigure Server/Model** at the bottom of the tree → enter your server URL → *(optional) enter vLLM API key and HTTP request headers from IT* → pick a model → done. The extension auto-configures the model (family, capabilities, context window) from curated presets (bundled, and refreshed live from GitHub when online) or HuggingFace.
4. **Edit settings** *(optional)*: open the **Model Settings** view (third in the vLLM sidebar, under Dashboard and DeepSeek Harness) to adjust displayName, params, model modes, and more. No `settings.json` editing required.
5. **Change the personality** *(optional)*: in **Model Settings**, pick a model and choose a personality from the dropdown in its **General** section (or `Ctrl+Shift+P` → **Set Model Personality**). Pick **Default (no personality)** later to clear it.
6. **Chat:** Open Copilot Chat ([the picture at the top](#new-ui) shows the controls). The chat input's bottom bar carries the **model chip**, such as `Think-Deep · 16K`. Click it to open the model picker and choose the **vLLM-Copilot** provider tab. Pick a model, then switch mode and output length from the chip on its row. **Use Local for the full controls** while that harness lasts; Microsoft removes it in February 2027. The Copilot harness offers modes listed in `copilotHarnessMapping` under standard effort labels; Output Length and other metadata remain missing (see [Known Issues](#known-issues)).

</td></tr>
</table>

> **Let Copilot write your model config for you**

<table>
<tr><td>

Your AI can build a valid `vllm-copilot.models` entry (server, auth, params, model modes) without you touching `settings.json`. The extension registers a **chat tool** (`vllm-copilot_model_schema`) that hands Copilot the model-entry schema and the parameter rules on demand.

- **Just ask:** *"give my Qwen3.6 model high and none reasoning modes"*. Copilot calls the tool automatically.
- **Force it:** if your AI gets shy, type `#vllmModelSchema` in the chat input to attach the tool to your prompt.

No workspace files are created; the schema is served from the extension itself.

</td></tr>
</table>

> **Add OpenRouter Model** (full provider support, cost tracking and auto selection)

<table>
<tr><td>

- In **Step 3**, enter `https://openrouter.ai` as the server URL, or paste the full web path to the model, e.g. `https://openrouter.ai/poolside/laguna-s-2.1:free` (this goes straight to that model, skipping the picker). Then enter your OpenRouter API key from [openrouter.ai/keys](https://openrouter.ai/keys) when prompted.
</td></tr>
</table>

> **Remote (SSH/WSL/Containers):** This extension must run on the remote workspace host (`extensionKind: workspace`) so requests originate beside the remote server and addresses such as `localhost:8000` keep their intended meaning. Install it **while connected to the remote window** and VS Code places it on the remote extension host automatically. If you installed it locally first, the remote won't pick it up on its own. Install it on the remote explicitly (Extensions view → *Install in SSH: … / WSL: … / Dev Container: …*).



---

## What makes this different from BYOK?

VS Code's built-in Custom Endpoint (BYOK) handles chat, tools, vision, streaming, and a thinking-effort picker. It also supports a subset of basic inference parameters, such as `temperature` and `top_p`, configured for a model. You set it up by hand in `chatLanguageModels.json` through **Chat: Manage Language Models**, no extension needed: about five minutes to get one endpoint into the picker. If that is all you want, it is a fine choice.

vLLM-Copilot is for users who want the full vLLM request surface and a richer workflow around it. It lets you define **model modes**: named configurations you switch between from the model picker. One model can have separate configurations for reasoning, precise coding, and creative work, including their sampling and vLLM-specific request settings.

| Feature | BYOK | vLLM-Copilot |
|---------|:----:|:--------------:|
| Chat, tools, vision | ✅ | ✅ |
| Multiple servers (per-model endpoint) | ✅ | ✅ |
| Live model discovery from the running server | ✅ | ✅ |
| Custom request headers (auth tokens) | ✅ | ✅ |
| Thinking-effort picker (enum only) | ✅ | ✅ (as model mode) |
| Output Length picker (predefined response caps) | ❌ | ✅ (second picker dropdown) |
| Arbitrary `chat_template_kwargs` (including `enable_thinking`) | ❌ | ✅ (switchable per model mode) |
| Sampling params (basic: `temperature`, `top_p`) | ✅ (fixed per model) | ✅ (configurable per model and per model mode) |
| Advanced sampling parameters (`top_k`, `min_p`, `repetition_penalty`, `length_penalty`, etc.) | ❌ | ✅ (switchable per model mode) |
| Named model configurations (model modes) | ❌ | ✅ |
| Full per-model configuration (endpoint, headers, capabilities, token budgets, sampling, and modes) | ✅ (partial) | ✅ |
| Personality presets | ❌ | ✅ |
| Hidden System Instructions (capture & replace) | ❌ | ✅ |
| Auto-continue for incomplete or replayable responses | ❌ | ✅ |
| Chat session cleanup across workspaces | ❌ | ✅ |
| Token usage & throughput stats per request | ❌ | ✅ |

## Enterprise & team deployment

vLLM-Copilot gives companies (and individuals) access to GitHub Copilot through their own inference infrastructure. Operations get live serving metrics, per-model usage and cost tracking.

GitHub Copilot supplies the familiar chat, tools, model picker, and other interaction features. The data claims are the [Description](#description) bullets: no subscription, no affiliation, no central service, no telemetry, and nothing beyond the configured inference server ever sees work content. Other extension traffic is limited to model metadata, configuration, metrics, and service status.

- **Multi-server at scale**: add any number of vLLM servers and use their models interchangeably. Each server and model keeps its own endpoint, auth, sampling, and token budget, giving you isolation across teams, environments, or credentials.
- **Per-server credentials**: auth lives on server entries in the `vllm-copilot.servers` registry (`requestHeaders`), which models reference by `server` id - different scopes and keys are managed independently per server rather than sharing one global key.
- **Cost tracking per model**: cumulative token and USD spend (Today / Overall), with OpenRouter models preferring their **actual reported cost** (`usage.cost`).
- **Retries and diagnostics**: bounded `Retry-After` handling, TLS/proxy/cert diagnostics, chat session cleanup, and the recovery attempts in [Robustness](#robustness).

### What can still leave your machine

vLLM-Copilot sends nothing beyond the server you configure. VS Code has its own features that do. All five ship disabled, and four carry an experiment flag that lets VS Code enable them without asking you. **Diagnose Connection** reads all five and prints their effective values, so one report answers the question instead of trusting memory.

| Setting | What it sends |
|---------|---------------|
| `sessions.list.needsYou.enabled` | Session titles and the last agent message, to a Copilot decision model |
| `sessions.list.inboxPriorities.enabled` | Session titles, last agent messages, and the priorities in `~/.copilot/inbox.md` |
| `chat.agentHost.openOnWebAndMobile.enabled` | A local session relayed to GitHub Mobile or the browser, once your machine is shared as a GitHub environment |
| `chat.agentHost.byokModels.directEndpoints.enabled` | The stored API keys of your Copilot provider groups, to each agent host you connect to |
| `chat.copilot.modelRouter.enabled` | Your model-router text, to remote agent hosts; every client there can read it |

Signed-out users send nothing: the decision-model features need a Copilot account, and each answer spends that account's requests. Organizations can enforce the disabled state with the `ChatSessionsDecisionModels` policy. To hold the door yourself, write the values down, because an explicit user setting outranks an experiment assignment. On a managed machine, the **Show Policy Managed by Organization** row in the [Privacy sidebar](#chat-session-cleanup--privacy-sidebar) tells a user which of these settings a policy actually changed, and which questions no extension can answer.

```json
{
  "sessions.list.needsYou.enabled": false,
  "sessions.list.inboxPriorities.enabled": false,
  "chat.agentHost.openOnWebAndMobile.enabled": false,
  "chat.agentHost.byokModels.directEndpoints.enabled": false
}
```

None of these features change where our requests go. VS Code registers only its own provider vendors as direct endpoints, and `vllm-copilot` is not one of them, so our requests always run through this extension.

### Server Dashboard
Open it with the **V** icon in the activity bar (left sidebar).

<table>
<tr>
<td valign="top" width="62%">

The live observability that makes it worthwhile for teams. A native sidebar (no webviews, no extra ports) shows live metrics per server, showing only the rows each backend actually reports:

- **Queue status**: running and waiting request counts (or *idle*) at a glance
- **Expandable metrics**: context window, vLLM version, KV cache usage & hit rate, TTFT, output and prefill speed (tok/s)
- **MTP / speculative decoding**: acceptance rate, draft depth, proposal count (when active)
- **Last Request Details**: per-server node with the most recent request's tokens (input, output, cached, reasoning), timing (TTFT, queue time, generation time), and throughput. Updated immediately after every prompt, not on the poll interval. The Output channel shows the same exact counts after every request: input/output, cached tokens (prefix cache hit %), cache creation tokens, output throughput (tok/s), and speculative-decoding stats.
- **Token Usage and Cost**: a model-first tree, one entry per model carrying the price on the collapsed line (`$11.51 today and $31.13 total`), expanding to **Today** and **Overall** token rows. Sub-cent costs keep fine precision; **OpenRouter models use their actual reported cost** (`usage.cost`), never summed with rates. **Reset Usage** is a right-click action.
- Right-click a **vLLM** server for the **Deep-Dive** webview.

</td>
<td valign="top" width="38%">

<img src="https://github.com/fuzzifikation/vLLM-Copilot/raw/main/docs/images/ServerDashboard-with-Last-Request.png" width="100%" alt="Server dashboard sidebar showing live metrics and last request details">

<em>Live server metrics with Last Request details: token counts with context/budget percentages, TTFT (reported vs. measured), generation throughput, and queue time.</em>

</td>
</tr>
</table>

### Robustness

Models and providers misbehave. The extension makes bounded recovery attempts for incomplete responses and replayable early stream failures. They are best-effort: they can fail, they can retry the wrong thing, and they are not a safety net.

- **Auto-continue for incomplete or replayable responses.** Some models, Qwen among them, sometimes return no answer or stop mid-sentence; remote providers can also fail after HTTP 200 but before answer text or a tool call reaches Copilot. The extension retries with assistant prefill, vLLM continuation, or the identical request as appropriate (`autoContinueRetries`, default 1). A retry is not guaranteed to produce a complete or correct answer.
- **Tool-call repair.** When a model truncates a tool call mid-JSON (`finish_reason: 'length'`), the extension recovers the partial call with `jsonrepair` + `best-effort-json-parser`. These are the same libraries Copilot's BYOK uses, so the call is not dropped to empty `{}`.
- **Bounded HTTP retries.** Transient HTTP errors before streaming are retried once, honoring `Retry-After` (capped at 10 s). Mid-stream HTTP-200 failures use the separate `autoContinueRetries` budget above and are never replayed after answer text or a tool call has reached Copilot.
- **Connection diagnostics.** Corporate proxy? TLS-inspecting gateway? Missing intermediate certs? **Test & Refresh Models** verifies servers are reachable, lists loaded models, and corrects ID mismatches. **Diagnose Connection** runs a deep report comparing SChannel vs. OpenSSL, DNS/TCP reachability, cert-chain inspection, proxy detection, and a settings dump, with a one-line failure classification.

---

## Features

### DeepSeek Harness
Open it with the **V** icon in the activity bar (left sidebar); it sits under the Dashboard.

Copilot keeps taking controls away, and editors such as VSCodium ship no Copilot at all, so this extension carries its own agent. The **DeepSeek Harness (DSH)** runs the models you configured here through the upstream DeepSeek Harness agent loop, in a tab inside the editor. Your servers, modes and parameters come along, the harness carries its own session-wide personality and prompt recording, and its usage lands in the same dashboard totals. It is optional and it stays out of your way until you ask: before installation there is no harness folder on disk, no status-bar pill, no timer and no notification.

**Quick start**

1. **Prerequisites:** Node.js on PATH, with `npm` **and** `pnpm`, at least one model configured in vLLM-Copilot whose server still exists, and **a folder open**. The harness works in a workspace: the folder you have open is the project its sessions run in and the scope its editor tools (files, diffs, diagnostics, terminal) act on, and prompt recordings land in that folder's `.vllm` directory. With no folder open there is no project for it to work on and recording refuses to enable; in a multi-root workspace it uses the first folder. Install, Start and Restart say so before any download and offer **Add or Reconfigure Server/Model**. The check reports the Node version it found beside the version the certified harness asks for, which `dsh/dsh.json` carries verbatim, and it stops only when one of the three tools is missing. npm installs the pinned harness; dsh installs its profile plugins through pnpm, which npm does not ship. No C/C++ compiler is needed on any platform: every native dependency (terminal, FFI, image, speech) ships prebuilt binaries for Windows, macOS and Linux x64/arm64. Linux caveat: the prebuilds are glibc, so Debian and Ubuntu-family (Raspberry Pi OS included) is the verified road. The install checks all three tools and names the missing one before any download; this extension never installs Node.js, npm or pnpm for you.
2. **Install:** press **Install DeepSeek Harness…** in the section. That is one download of the pinned `@deepseek-ai/dsh` into vLLM-Copilot's own storage directory, a few minutes the first time; later starts take seconds. The palette's **DeepSeek Harness: Install or Update Harness…** does the same thing. The **First Steps** page opens once after that first install: what the harness runs on, what leaves the machine, and how to turn web search on. The **First Steps** row reopens it later, and the row named **First Steps…** answers the same questions before you install anything.
3. **Open:** press **Open Harness** in the section, or click the **DSH** pill in the status bar. The harness arrives as a tab in the editor with no browser chrome, its tab named after the conversation it shows. A registry or harness-setting change reaches it through a draining restart that waits for your in-flight request; **Open Another Harness View** gives you a second conversation on the same harness, and **Show Harness Logs** shows what it is doing.
4. **It needs no Copilot:** in VSCodium, installed from Open VSX, the same four steps give you a complete agent on your own servers.

**Where it installs.** Each editor edition keeps its own extension storage, so VS Code, VS Code Insiders, and VSCodium each get a separate `dsh-home` under that edition's vLLM-Copilot global storage. The extension sets the harness process's `DSH_HOME` to that folder and launches the runtime pinned by the installed extension build. Separate homes keep their runtime versions, profiles, sessions, credentials, and uninstall scope independent. Windows of the same edition share one harness; a standalone dsh installation under its own home is never read or modified. The cost is one runtime download per edition and no session sharing between editions.

**What it is.** Plain `@deepseek-ai/dsh`, never forked and never patched, running in its own Node process and loading its plugins from this extension: the model adapter, the web-search arbiter (registers no backend and sends no query, see below), default any-to-any subagent model routing across all configured providers (the switch is dsh's own: **Plugins → Official → Subagent** inside the harness UI), and the editor-open bridge (so files you click in the harness open directly in this VS Code / VSCodium window as pinned tabs beside the chat, configurable via `vllm-copilot.harness.openFilesInEditor`). That adapter routes every generation through the same request pipeline Copilot uses, which is where your model modes, sampling parameters, output budgets, headers and token accounting live - plus the harness's own session personality: one of the four bundled voices or your own persona template file, assembled natively inside dsh so it applies across every provider in the harness (GitHub Copilot models and custom BYOK providers included; find/replace rules files stay supported as a dormant `vllmc`-route option), session-wide and independent of Copilot's per-model presets, which are never selected automatically for dsh (**Set Harness Personality…**). The agent can also reach your editor: open files and diffs, read diagnostics, run commands in your terminal, ask you a question. It reaches the web too, once you point it at a provider: vLLM-Copilot registers no search backend and sends no search query anywhere, so **web search** answers with instructions that point at the extension's **First Steps** page, which names the routes to a web search provider plugin, and the plugin you install owns search from then on, with its own account or key, its own vendor choice, and no restart. [The configuration reference](docs/configuration-reference.md) names the one editor-environment mode that keeps the tool away from the model until then. It is in beta, and **Report an Issue** in that section is what it runs on. Architecture, owner rulings and verification gates: [docs/harness.md](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/harness.md).

#### Can I add other providers inside the harness?

Yes, **as extra doors, never as a replacement.** The harness is plain dsh, and dsh ships a multi-provider adapter (`@deepseek-ai/dsh-llm-pi-ai`) that stays enabled with **zero routes**: nothing phones out until you add one. Models you add this way appear in the same picker, grouped beside "vLLM-Copilot"; our adapter owns the route name `vllmc`, and dsh refuses colliding route names at load, so the two doors cannot clobber each other.

The verified door is the profile's own patch layer, `dsh-home/profiles/vllmc/cordis.patch.yml` inside vLLM-Copilot's storage directory. Edit it **outside** the generated markers, in the space the file itself reserves for you:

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

Routes apply on the next request, no harness restart needed. The installed pi-ai catalogs (OpenAI, Anthropic, and the rest) are configured the same way, and dsh has a Models settings page too; the patch layer is the path we verified end to end.

The honest boundary: **usage accounting only sees traffic that passes through vLLM-Copilot.** The dashboard totals come from our adapter, so a turn routed through pi-ai spends tokens you track on your own side. The registry also stays first-class by architecture rather than marketing: the harness boots through it, so served-model filtering and the token ledger ride that door alone. Harness personalities are the deliberate exception: the bundled voices and your persona templates assemble natively inside dsh, so they reach pi-ai and GitHub Copilot sessions too.

#### Can I bring my GitHub Copilot models into the harness?

Yes - **DeepSeek Harness: Add GitHub Copilot Models…** in the command palette opens that door for you. It runs GitHub's own device sign-in (the same flow the editor's Copilot uses): leave the one question about the domain empty for **github.com**, or answer it with **your company's GitHub Enterprise domain** if your Copilot seat lives there - a personal access token does not work for this API, GitHub refuses it, which is exactly why the command drives the device flow instead. You then approve a short code in your browser, and the command stores the sign-in in the harness credential store (owner-only file, renews itself) and writes the provider row into the profile's own patch layer for you - no YAML editing, and no endpoint or token ever appears in a config file, because both travel with the stored sign-in. The models of **your plan's picker** (whichever of them this runtime's catalog already knows) appear in the harness model selector grouped as "GitHub Copilot" once the harness restarts - the command offers the restart right after writing the row; the sign-in itself is live immediately. Re-run the command anytime to renew the sign-in or refresh the list after a plan change; re-running never touches anything else in the patch layer.

The same honest boundary as any pi-ai door: Copilot usage is billed by your GitHub plan (or your company's enterprise billing) and never appears in the dashboard totals.

### Model Settings
Open it with the **V** icon in the activity bar (left sidebar); it sits below the DeepSeek Harness section.
<table>
<tr>
<td valign="top" width="62%">

A visual editor for per-model configuration, no `settings.json` required:

- Server & model selectors, including unconfigured models
- **Auto-Configure** re-runs preset/HuggingFace discovery (modes, capabilities, token budgets, defaults)
- Sectioned layout: General, Token Budget, Capabilities, Request Params, Transport, **Model Modes**, System Prompt
- **Parameter picker** with known params and type hints; enum and boolean params render as dropdowns
- **Remove Model**, **Revert**, and auto-refresh on config changes

</td>
<td valign="top" width="38%">

<img src="https://github.com/fuzzifikation/vLLM-Copilot/raw/main/docs/images/Server-Settings.png" width="100%" alt="Model Settings webview for editing per-model configuration">

<em>Edit model configuration in a visual editor. No `settings.json` required.</em>

</td>
</tr>
</table>

<table>
<tr>
<td valign="top" width="62%">

**Model modes** are named parameter presets you switch between from the Copilot model picker, like profiles for different tasks: deep reasoning, precise coding, creative work. Each mode merges its parameters into the vLLM request on top of the model defaults.

- **Thinking toggles**: `enable_thinking: true/false` (from bundled presets)
- **Sampling presets**: temperature/top_p combinations for creative vs. precise output
- **Structured output**: JSON schema enforcement for data extraction
- **Anything vLLM supports**: bad words, repetition detection, request shaping

**Output length is its own control.** Models and presets whose `maxOutputTokens` is an **array** of response lengths (bundled presets do) get a second, independent **Output Length** dropdown next to the mode picker (e.g. 16K / 32K / 64K), so you cap response length per request without touching settings. VS Code remembers your pick per model, and a shorter pick hands the freed tokens back to your prompt: Copilot's input budget grows to match. The dropdown appears the moment the model gets it: since VS Code 1.140.0 the picker reads the live provider registration instead of a stale model snapshot ([microsoft/vscode#333413](https://github.com/microsoft/vscode/issues/333413), closed), and 1.140.0 is this extension's minimum.

**Add or Reconfigure Server/Model** auto-generates modes from bundled presets (or OpenRouter reasoning metadata). An example config and the full syntax are in the [Manual → Model modes](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/manual.md#model-modes).
</td>
<td valign="top" width="38%">

<img src="https://github.com/fuzzifikation/vLLM-Copilot/raw/main/docs/images/model-mode.png" width="100%" alt="Model mode picker showing different configurations">

<em>Switch model modes in the Copilot model picker: reasoning rungs carry VS Code's own effort labels (High, Extra High, None), behavior modes keep their own name.</em>

</td>
</tr>
</table>

**Hidden System Instructions (capture & replace)**. Copilot injects ~21KB of hidden safety and identity rules into every request. Capture them, then replace them:

1. Set `vllm-copilot.systemMessageCapture: true`
2. Unique system messages are written to `.vllm/system-messages.json`
3. Write a JSON file of find/replace rules
4. Point `systemMessageReplacementsFile` at it on the model entry (or Model Settings → **Load**)

Replacements are exact substring matches, applied sequentially to every system message before it reaches vLLM. This is the Copilot interface; the DeepSeek Harness captures and replaces its own prompt independently (**Toggle Harness Prompt Recording** / **Set Harness Personality…** - see [docs/manual.md](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/manual.md#session-personality--prompt-recording)).

**Workspace custom instructions**. `.github/copilot-instructions.md`, `AGENTS.md`, and `CLAUDE.md` are merged into the system message, the same way VS Code handles workspace-level custom instructions. The DeepSeek Harness reads the same law in its own sessions: dsh loads root `AGENTS.md` and `CLAUDE.md`, and this extension adds the instruction files Copilot reads and dsh cannot reach, `.github/copilot-instructions.md`, `~/.copilot/copilot-instructions.md`, and the `.instructions.md` files under `.github/instructions/` and `~/.copilot/instructions/` with their `applyTo` scoping ([docs/manual.md](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/manual.md#workspace-custom-instructions)).

### Personalities & System Prompts

This uses the System-Instructions-Replacement of above with pre-made instructions. Two ways to control what the model sees as its system prompt.

**Personality presets** replace Copilot's ~21KB of system-prompt boilerplate with something useful. Pick one per model (Model Settings → General, or **Set Model Personality**); **Default** restores the original. The choice follows you across workspaces.

| Preset | What it does |
|--------|--------------|
| **Default (no personality)** | No replacements; Copilot's original system prompt |
| **Raw (Model Natural)** | Strips Microsoft's safety, identity, and behavioral boilerplate. No persona injected. |
| **Supportive Mentor** | Patient mentor who builds better engineers. High standards, honest feedback, explains the why. |
| **Critical Senior Dev** | Cold architectural judgment. Evaluates code and trade-offs with zero sentiment. |
| **Sarcastic Robot** | Brilliant, condescending, politically incorrect. Fixes your code anyway. |
| **Spartan** | Minimalist replies: short, little to read, to the point. Saves tokens. |

Each preset ends with `{ "include": "prompt-replacements-common.json" }` - the shared boilerplate removals file (safety rules, "your name is GitHub Copilot" identity) sitting right next to it: the voices live once per preset, the removals once in that file. An include is always a path, and a bare filename resolves next to the file - so personality files stay portable byte for byte across machines as long as they sit next to a copy of the shared file, and saving into the `personalities/` folder guarantees exactly that. In your own personality file that include is just a line: keep it, move it, or delete it to run with only your rules.

> ### 🔓 Uncensored
> Every personality except **Default** strips Microsoft's hidden safety and identity rules (the hidden System-Prompt like "Follow Microsoft content policies…", etc) before your model sees them. Same philosophy as abliterated and uncensored models. **You** own the policy. No open model neutered by a corporate ruleset in a box you control. You are in charge and fully responsible. See [DISCLAIMER.md](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/DISCLAIMER.md).



### Chat Session Cleanup & Privacy Sidebar

Open the **Privacy** section at the bottom of the **V** sidebar (collapsed by default) to see live status for VS Code / Copilot egress flags, debug file logging, and `.vllm/` prompt recording (including `.gitignore` status), launch **Clean Copilot Sessions…**, **Clean Harness Sessions…** (when installed), or **Clear Debug Log Files** in one click, or open the on-demand **Where My Data Lives…** report listing every storage path and size on this machine (including sibling editor installs and `~/.dsh`).

**Show Policy Managed by Organization** answers the other privacy question, the one a managed laptop raises: which Copilot and Chat settings run with a value your own `settings.json` does not contain. The row reads nothing until you click it. The click lists the settings this build lets an organization force (read from the editor's own `product.json`), opens the editor's policy diagnostics, and only if you allow it asks the editor to re-pull the policy GitHub holds for your account. It states plainly what it cannot prove - a policy also becomes the default the editor reports, so a pinned value and an untouched one reach an extension as identical bytes, and no client-side check shows what GitHub tells your administrator - and it prints managed-settings entry names only, never values. The extension never sees a token: the request to GitHub is the editor's own, with the editor's session.

**Clean Copilot Sessions** (`Ctrl+Shift+P` → Utilities) is a **security cleanup**, not a disk cleaner. Pick the workspaces you want; it removes their session history and reports anything it cannot finish:

- the session lists in each workspace's `state.vscdb`, and `chatSessions/`, `chatEditingSessions/`, `transcripts/`, `debug-logs/`, `chat-session-resources/`
- the workspace's rows in Copilot's session catalog - **the actual prompts and replies** - plus the full-text search index over them, selected via the workspace folder
- the database is then compacted to remove deleted text from freed pages and the WAL, or the result reports that physical cleanup is still needed

Restart VS Code afterwards. History with no folder (`cwd IS NULL`) is reachable through **All global sessions**, which also covers the global session list and empty-window chats. Multi-root workspaces are matched on each resolvable root; duplicate normalized roots count once. An unresolvable root is disclosed before deletion and marked incomplete afterwards, even when the other roots were cleaned. Catalog sessions whose paths match no readable workspace folder appear under **Unattributed catalog sessions**; selecting it deletes their catalog text, not workspace files or repo memory. A separate, explicitly-labelled entry wipes the entire Copilot catalog across every project. If catalog text has lost its session row, a scoped cleanup warns rather than guessing its workspace; the whole-catalog option remains available even if only those orphaned rows remain.

Catalog row deletion and search-index rebuilding share one transaction. An incomplete session-store scan stops before the picker; failed directory removal is reported, not treated as an absent folder. Unknown session-keyed tables holding selected data block deletion before any workspace files or memory are touched; a known-table or index-rebuild failure rolls back the catalog transaction and also leaves local data alone. If VACUUM or the WAL checkpoint fails after deletion commits, old bytes may remain. Select **Maintain Copilot catalog** to rebuild the search index and retry compaction without deleting conversations; the option remains available when the catalog file exists even if no sessions remain. Maintenance does not remove orphaned rows.

### DeepSeek Harness sessions

**DeepSeek Harness: Clean Sessions…** is the delete button the harness itself does not have. Its own session menu stops at **Archive**, and Archive is a flag, not a removal: the conversation leaves the list, stops running, and keeps every byte on disk. Harness transcripts live in vLLM-Copilot's own storage under `dsh-home/sessions/<project folder>/<session id>/`, one compressed log per session - including one log per **subagent run**, which is why a folder you opened twice can already hold forty of them.

The command lists every session and subagent run per folder with its title, size, turn count and last-used date, then asks once, naming the folders and the bytes it is about to free. It **refuses to touch anything while the harness is running** (one button stops it, in-flight requests draining first; a window that only borrowed the harness tells you which window to stop it from, because a stop from here would be ignored). It deletes only ids it found on disk, and automatically takes what belonged to those sessions alone: the cached rows derived from the transcript and the tool scratch the session spilled under your OS temp folder. Dashboard usage totals, harness settings, personality files and Copilot's own `.vllm/system-messages.json` are not part of this and stay where they are.

Everything else is **opt-in by name**, offered in the same picker only when it actually exists and spelled out with its counts, sizes and paths in the confirmation: **orphaned projection-cache files** (plaintext snippets left by sessions you already deleted - the caches of sessions you keep are never touched, that would only blank their titles), **harness temp snapshots & logs** (file-diff snapshots, dead-process output logs and orphaned tool scratch under the shared OS temp folder; nothing named `dsh-acl-*` is ever in scope, and other editors share that folder, so close them first), **harness prompt recordings** (`.vllm/dsh-system-messages.json` plus legacy files in harness storage - never Copilot's recording, and a recording another harness process holds a write lock on is refused rather than stolen), and **pasted images & uploaded files**, which go only once no harness session remains, because that store is content-addressed and a surviving session may still reference any block in it. A separate entry tidies the harness's own sidebar listings for ids whose files are already gone - the harness tolerates them either way, so nothing is rewritten unless you ask. Turning harness prompt recording **on** in a git repository whose `.vllm/` nothing ignores offers to add the `.gitignore` line; the repository is edited only if you click it.

**Copilot memory is not deleted by default.** Two extra checkboxes in the picker let you opt in: repo memory for the selected workspaces, and global user memory. The options remain available when only memory is left, including workspaces with repo memory but no sessions. The second reaches **every workspace on the machine**, not just your selection. The result distinguishes removed, already-absent and failed memory, including partial repo-memory deletion. Copilot also ships its own *Clear All Memory Files* command - note that it deletes user-level memory everywhere and repo memory only for the workspace you run it in.

---

## Servers & backends

### vLLM request controls

Beyond the basics, vLLM request-body parameters give you full request control: `structured_outputs` (JSON / regex / grammar constraints), `bad_words`, `repetition_detection`, `chat_template_kwargs` (`enable_thinking`, `preserve_thinking`), `thinking_token_budget`, stop-token control, `min_tokens`, `allowed_token_ids`, and more. Configure them in `defaultParams` (model-wide) or `modelModes` (switchable from the picker). The BYOK Custom Endpoint exposes none of these. Every parameter, its range and backend support: [configuration reference](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/configuration-reference.md#parameters-for-defaultparams-and-modelmodes).

### Supported servers

**vLLM is the primary target and gets the full feature set.** llama.cpp, LM Studio, Ollama, and OpenRouter are supported alongside it with the core features.

| Backend | Status | Notes |
|---------|--------|-------|
| **vLLM** | ✅ Primary | Full feature set: vLLM request parameters, per-request server metrics, all dashboard rows |
| **llama.cpp** | ✅ Core | OpenAI-compatible `/v1/chat/completions`; context window from `/v1/models` |
| **LM Studio** | ✅ Core | Same as llama.cpp |
| **Ollama** | ✅ Core | Same as llama.cpp; `tool_choice` values are dropped (the parameter isn't supported by Ollama's API), tool calling itself works |
| **OpenRouter** | ✅ Managed remote | Fixed endpoint `https://openrouter.ai/api`; host-only detection; model picked from the live OpenRouter catalog |
| **Unified Mixers gateway** (`umixer`) | ✅ Core (gateway in internal testing) | One OpenAI-compatible URL and one bearer token fronting many model servers; recognized by the gateway's own `/version` self-description, with each backend behind it shown as its own Dashboard card carrying that backend's real metrics, relayed under `/servers/<id>/`. Support shipped so the gateway's own internal testing can run against this extension |

The backend is auto-detected on Add Server and in Model Settings; set it explicitly per server via the registry entry's `serverType`.

**Every backend gets:** native Copilot integration (chat, tools, vision, streaming), model modes, output length picker, personality presets, hidden-system-prompt capture & replace, per-server auth/sampling/token budget, auto-continue for incomplete or replayable responses, token usage & cost tracking, and Test & Refresh / Connection Diagnostics.

**vLLM-only:** vLLM-specific request parameters, per-request server metrics (TTFT/TPOT, KV cache, speculative decoding), and the Deep-Dive webview. Other backends show client-measured throughput instead; the dashboard shows only the rows each backend actually reports and resolves the model's context window per backend.

### Using OpenRouter

OpenRouter is a managed remote: no server to run, nothing to install. Add one fixed endpoint and pick from hundreds of cloud models. Setup is covered in [Quick Start](#quick-start) above. A `:free` suffix is a routing variant and always stays on the free model. Full guide, manual config, and attribution headers: [OpenRouter guide](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/openrouter.md).

### Server Deep-Dive (vLLM)

<table>
<tr>
<td valign="top" width="62%">

Right-click a **vLLM** server node → **vLLM Deep-Dive** opens a per-server webview with the full metric set: histogram breakdowns (TTFT/TPOT/token counts) as hoverable bars and the raw metric dump. vLLM-only, since non-vLLM backends don't expose `/metrics`. It takes **one reading** when it opens and then stops polling - run the command again to retake it.
</td>
<td valign="top" width="38%">

<img src="https://github.com/fuzzifikation/vLLM-Copilot/raw/main/docs/images/Server-Stats-Webview.png" width="100%" alt="Server Deep-Dive webview showing full live metrics with histograms">

<em>A fresh per-server metrics reading with histogram breakdowns and raw metric dump.</em>

</td>
</tr>
</table>

---

## Commands

| Command | What it does |
|---------|--------------|
| **Add or Reconfigure Server/Model** | Guided flow: enter server URL → discover models → auto-configure → save. An `openrouter.ai` server URL routes into the OpenRouter flow (server → key → model pick) |
| **Test & Refresh Models** | Verify servers, list models, correct ID mismatches, check network settings |
| **Set Model Personality** | Pick a model, pick a personality preset (or **Default** to clear), apply instantly |
| **vLLM Deep-Dive** | Open per-server webview with full metrics and histograms (right-click a **vLLM** server node) |
| **Diagnose Connection** | Deep TLS/proxy/DNS/cert diagnostic report |

The full command list, including auth rotation, model/server removal, log tools, and session cleanup: [Manual → Commands](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/manual.md#commands). The harness contributes its own **DeepSeek Harness** commands: install or update, open, open in browser, start, stop, restart (drains in-flight requests), another view, First Steps, personality, prompt recording, session cleanup, GitHub Copilot models, logs, status, stale-tab cleanup, settings, and uninstall. The palette lists them once the harness is installed, Stop and Restart only while it runs, **Install or Update Harness…** from the start, and Start, another view, stale-tab cleanup, and settings reachable only from the sidebar. Each command id lives in [Configuration Reference → DeepSeek Harness commands](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/configuration-reference.md#deepseek-harness-commands).

---

## Known Issues

**The Agents window sends at most 128 tools to your model.** VS Code's Agent Host hard-codes a 128-tool ceiling for every BYOK request, no matter what your model or server can actually take. When built-in, MCP and extension tools exceed 128, VS Code drops the overflow silently and shows "The model only supports 128 tools". That number is not your model's limit: local vLLM servers accept far more. No extension setting changes it, and "Configure Tools" in the warning is the only lever inside the Agents window. The cap lives in VS Code's Agent Host, not in the provider API, so a chat switched to **Local** sends every tool you have enabled, and Local is on Microsoft's removal list for February 2027. Upstream: [microsoft/vscode#347351](https://github.com/microsoft/vscode/issues/347351).

Since v1.40.12 the extension opens no update notice of its own, by owner decision: the **Changelog** tab of the extension page carries each release's news, for Marketplace and VSIX installs alike. The one page that opens on its own is the harness **First Steps** page, and only once, after a first harness install.

**Agent Host sessions expose mapped modes, not the full model controls.** The Copilot harness replaces our model entry with its own. Models with `copilotHarnessMapping` now offer standard effort choices that select the corresponding model modes. Domain or adaptive modes without a mapping remain available in **Local** and **Model Settings** only. **Output Length**, the model icon and price line are still missing from the Agent Host picker. Use **Local** for the full controls, and see [the note at the top](#new-ui) for how long Local remains. Upstream: [microsoft/vscode#340138](https://github.com/microsoft/vscode/issues/340138).

**Three more VS Code bugs limit this extension; five of the six reports we filed are still open.** The 128-tool ceiling and the missing model menus are the two above. The rest: [microsoft/vscode#333802](https://github.com/microsoft/vscode/issues/333802) (subagents reject your BYOK models), [microsoft/vscode#326597](https://github.com/microsoft/vscode/issues/326597) (VS Code drops historical thinking parts before the provider sees them), [microsoft/vscode#321761](https://github.com/microsoft/vscode/issues/321761) (the output room VS Code reserves ignores your configured output cap). Add a reproduction to any of them; evidence and volume are what move Microsoft. One report is closed: [microsoft/vscode#333413](https://github.com/microsoft/vscode/issues/333413), the model-settings dropdown going stale after an update - VS Code 1.140.0 reads the provider's live registration now, so the **Output Length** menu appears the moment a model gets one.

On upgrade, recognized old mode names and compatible harness mappings migrate automatically, with a notification. Customized parameters and custom mode names are preserved; only exact known old preset-control definitions are repaired. Ambiguous cases produce Output warnings instead of guessed mappings. Existing chats still apply their old selections, but VS Code may omit the picker readout/checkmark until you select the mode once again. For binary-thinking models, the harness's **High** choice means thinking on, not a new backend effort setting. See [migration and mapping policy](model-configs/README.md#mode-identifiers-and-migration).

---

## Development

Dev setup, project rules, and the dependency license policy (permissive-only allowlist enforced by `npm run license:check` in the build, `THIRD-PARTY-NOTICES.txt` regenerated with `npm run license:notices`): [CONTRIBUTING.md](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/CONTRIBUTING.md).

---

## Support

If vLLM-Copilot saves you time, money, or your sanity, consider fueling the caffeine habit behind it:

- **PayPal**: [paypal.me/DieterSchwarzmann](https://paypal.me/DieterSchwarzmann)
- **Ko-fi**: [ko-fi.com/fuzzifikation](https://ko-fi.com/fuzzifikation)
- **GitHub Sponsors**: [github.com/sponsors/fuzzifikation](https://github.com/sponsors/fuzzifikation)

Every donation is appreciated, even a coffee. It keeps local AI development free and open source.

---

## More details

This page covers the essentials. Every setting, parameter, and backend detail is in the [vLLM-Copilot Manual](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/manual.md).

Your vLLM servers are not limited to VS Code: the [GitHub Copilot CLI](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/copilot-cli.md) terminal agent runs on them too, via three environment variables. And since v1.35.0 your models work in the VS Code [Agents window](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/agents-window.md) ("Open in Agents"), enabled automatically with nothing to configure.

---

## License

Two licenses - one for what you install, one for this source repository. See also [DISCLAIMER.md](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/DISCLAIMER.md).

**The extension you install (VSIX / Marketplace builds): MIT License**, free for any use, including commercial, without restriction.

**This source repository: [BUSL-1.1](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/LICENSE)**. You may copy, study, modify, and share the source, and run **unmodified** copies in production, free of charge. Running an **adapted or modified** build in a production (business) environment requires a commercial license - just ask: info@systemwissenschaften.de. Every version converts to MIT automatically, four years after its first public distribution.

MIT License (extension builds)

Copyright (c) 2026 Systemwissenschaften TGU, TTI GmbH

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
