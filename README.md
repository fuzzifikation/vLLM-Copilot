<div align="center">

<a href="https://github.com/fuzzifikation/vLLM-Copilot">
<img src="https://github.com/fuzzifikation/vLLM-Copilot/raw/main/docs/images/logo.png" width="240" alt="vLLM-Copilot">
</a>

# vLLM-Copilot

*A privacy-first, local-first model bridge into VS Code, current with Copilot's agent host, plus an optional DeepSeek Harness.*
**Full support for vLLM.
Full support for openrouter** *(no affiliation).*
*Also works with llama.cpp, lm-studio, ollama, and all other OpenAI compatible servers.*

[![Get on VS Marketplace](https://img.shields.io/badge/Get_on_VS_Marketplace-blue?logo=visualstudiocode&logoColor=white)](https://marketplace.visualstudio.com/items?itemName=System-Sciences.vllm-copilot) [![Get on Open VSX](https://img.shields.io/badge/Get_on_Open_VSX-6E56CF?logo=visualstudiocode&logoColor=white)](https://open-vsx.org/extension/System-Sciences/vllm-copilot) [![vLLM](https://img.shields.io/badge/vLLM-Primary-01C286)](https://github.com/vllm-project/vllm) [![OpenRouter Supported](https://img.shields.io/badge/OpenRouter-Supported-00B3A6?logo=openrouter&logoColor=white)](https://openrouter.ai) [![Agents Window](https://img.shields.io/badge/VS_Code-Agents_Window_Ready-007ACC?logo=visualstudiocode&logoColor=white)](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/agents-window.md) [![Last Commit](https://img.shields.io/github/last-commit/fuzzifikation/vLLM-Copilot)](https://github.com/fuzzifikation/vLLM-Copilot/commits/main) [![License: MIT extension](https://img.shields.io/badge/License-MIT%20extension-yellow.svg)](#license)[![License: BUSL-1.1 source](https://img.shields.io/badge/License-BUSL--1.1-orange)](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/LICENSE)
</div>

**Your own vLLM servers inside VS Code in GitHub Copilot and the VS Code Agents window - or the optionally included private and local DeepSeek Harness (DSH).** Copilot keeps supplying the chat, the tools and the model picker you already know, including your supplied model. Many servers, many users, per-model budgets, live metrics, and every request parameter vLLM accepts. OpenRouter, llama.cpp, LM Studio and Ollama work alongside vLLM.
Your editor has no Copilot at all - or you simply want a private alternative to Copilot? The optional local **DeepSeek Harness** is what you might want. It is made fully VS Code compatible and has more features than Microsoft's Copilot. Also since it is fully private, it is corporate-ready!

The extension's own connections are for configuration only, never recorded by us and never look at your work. Check [Privacy](#privacy-first-and-checked-while-you-work) for details.


> **Disclaimer.** This extension does not protect against misuse, does not provide security or safety guardrails, and does not guarantee the absence of bugs. Language models may produce harmful or incorrect output and may misuse this extension (tools, file edits, commands). Paid models cost real money and any price this extension shows is a best-guess estimate: the bill is yours. You own the consequences. Source is public: [github.com/fuzzifikation/vLLM-Copilot](https://github.com/fuzzifikation/vLLM-Copilot). Full text: [DISCLAIMER.md](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/DISCLAIMER.md).

**Contents:** [Quick start](#quick-start) · [Why not just BYOK](#why-not-just-byok) · [Pick a model and a mode](#pick-a-model-and-a-mode) · [Copilot and the DeepSeek Harness](#two-interfaces-copilot-and-the-deepseek-harness) · [Privacy](#privacy-first-and-checked-while-you-work) · [Supported servers](#supported-servers) · [Keeping up with Microsoft](#keeping-up-with-microsoft) · [Known issues](#known-issues) · [Where the details are](#where-the-details-are) · [License](#license)

<div align="center">

<a id="new-ui"></a>
Microsoft rebuilt the model picker around its own agent host, so picking one of your models now looks like this:

<a href="https://github.com/fuzzifikation/vLLM-Copilot/raw/main/docs/images/Howto-use-the-new-UI.png">
<img src="https://github.com/fuzzifikation/vLLM-Copilot/raw/main/docs/images/Howto-use-the-new-UI.png" width="560" alt="How to use the Copilot model picker: the circled vLLM-Copilot provider tab at the top, a pinned model with mode and output-length chips, and the circled Local session selector at the bottom left of the chat input">
</a>

<!-- SHOT s4 (P2): uncomment when https://github.com/fuzzifikation/vLLM-Copilot/raw/main/docs/images/picker-agent-host.png exists, and delete the frame above.
<a href="https://github.com/fuzzifikation/vLLM-Copilot/raw/main/docs/images/picker-agent-host.png">
<img src="https://github.com/fuzzifikation/vLLM-Copilot/raw/main/docs/images/picker-agent-host.png" width="640" alt="The model picker open on the vLLM-Copilot provider tab: three models from your own servers, each with its mode and output-length chip, and the chat input's model chip below">
</a>
-->

</div>

**Pick a model in three clicks.** Open a chat, click the **model chip** in the input's bottom bar, choose the **vLLM-Copilot** provider tab. The chip then carries the mode and output length you chose, and both are one click to change. [Details, including what the agent host still hides from you](#pick-a-model-and-a-mode).

<div align="center">

**Video guides.** Thank you for 2,600 Marketplace installs and 7,800 Open VSX installs (2026-12-24). The four videos were recorded on an earlier release: the setup flow they walk through still works, just the UI inside them does not look like today.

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

## Quick start

**What you need, for both Copilot or DSH:** an editor that takes this extension (VS Code, VS Code Insiders or VSCodium, 1.140 or newer), and either a running model server (vLLM, llama.cpp, LM Studio, Ollama) or an OpenRouter key. No GitHub account and no Copilot subscription yet: those belong to one of the two roads, and the table below names which.

1. **Install** this extension from the [Marketplace](https://marketplace.visualstudio.com/items?itemName=System-Sciences.vllm-copilot) or [Open VSX](https://open-vsx.org/extension/System-Sciences/vllm-copilot).
2. **Open the vLLM panel:** click the **V** icon in the activity bar. The **Dashboard** opens.
3. **Add your server and model:** in the Dashboard, click **Add or Reconfigure Server/Model** at the bottom of the tree, enter the server URL, add the vLLM API key and the HTTP headers your IT department insists on, pick a model. The extension configures the model (family, capabilities, context window, modes) from bundled presets, refreshed live from GitHub when you are online, or from HuggingFace.
4. **Tune it** *(optional)*: open **Model Settings** at the bottom of the same sidebar for displayName, parameters, modes and budgets. No `settings.json` editing.

**Now pick your harness.**

| | Copilot Chat | DeepSeek Harness |
|---|---|---|
| Also needs | A GitHub account, and nothing more. Copilot Chat has been built into VS Code since 1.116, and signing in enrolls an eligible account in the Copilot Free plan | Node.js installed and a workspace open. |
| Then | Open Copilot Chat and follow [the picture above](#new-ui): the model chip, the **vLLM-Copilot** tab, then mode and output length on the model's row | Press **Install DeepSeek Harness…** in the sidebar section, then **Open Harness** or the **DSH** pill. Read **First Steps** on the first run to use the plugin market (optional)|
| Your voice | A personality preset per model, in **Model Settings → General** or **Set Model Personality**. **Default** leaves Copilot's own prompt alone | One persona per session, from **Set Harness Personality…**, and it reaches every provider the harness can see |

> **Remote (SSH, WSL, containers) works by remote install.** This extension is a workspace extension (`extensionKind: workspace`) so requests leave from beside the model server and `localhost:8000` keeps its meaning. Install it **while connected to the remote window**; an earlier local install does not carry over. In the Extensions view use *Install in SSH: … / WSL: … / Dev Container: …*.

> **Let Copilot write the configuration for you.** Ask in the chat: *"give my Qwen3.6 model high and none reasoning modes"*. The extension registers a chat tool (`vllm-copilot_model_schema`) that hands the model the schema and the parameter rules on demand; if your assistant gets shy, type `#vllmModelSchema` to attach it. Nothing is written into your workspace; the schema comes from the extension.

> **OpenRouter.** In step 3 enter `https://openrouter.ai` as the server URL, or paste the model's full page URL such as `https://openrouter.ai/poolside/laguna-s-2.1:free` to go straight to that model. Enter your key from [openrouter.ai/keys](https://openrouter.ai/keys). A `:free` suffix is a routing variant and stays on the free model. [Full guide](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/openrouter.md).

## Why not just BYOK?

VS Code's built-in Custom Endpoint gets one OpenAI-compatible server into the picker in about five minutes. It handles chat, tools, vision, streaming, a thinking-effort dropdown, and a few request parameters such as `temperature`. If that is the whole of what you want, use it; it costs you nothing and no extension at all.

It stops being enough the moment you want the request itself. vLLM accepts parameters BYOK cannot reach, and this extension turns those into named **model modes** you switch from the same picker: one model, separate configurations for deep reasoning, precise coding and structured extraction, each with its own sampling and vLLM request body. Around that core sit the things a team notices: live server metrics, per-model cost, personality presets that rewrite Copilot's hidden system prompt, and cleanup of the history VS Code leaves behind.

<details>
<summary>The full feature table</summary>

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

</details>

Personality presets are the row in that table that surprises people. Copilot injects roughly 21 KB of hidden safety and identity rules into every request. A preset rewrites that text, so an open model answers as itself, not through a corporate ruleset. **Default** leaves it untouched, and you own whatever policy you install in its place: [Manual → Personalities & system prompts](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/manual.md#personalities--system-prompts).

<div align="center">
<img src="https://github.com/fuzzifikation/vLLM-Copilot/raw/main/docs/images/ServerDashboard-with-Last-Request.png" width="420" alt="Dashboard sidebar with live server metrics and a Last Request node carrying token counts, TTFT and queue time">
</div>

<!-- SHOT s3 (P2): replace the frame above with https://github.com/fuzzifikation/vLLM-Copilot/raw/main/docs/images/Dashboard-sidebar.png:
<img src="https://github.com/fuzzifikation/vLLM-Copilot/raw/main/docs/images/Dashboard-sidebar.png" width="440" alt="Dashboard sidebar with one server expanded to its metrics and Last Request node, and a priced model row in Token Usage and Cost below">
-->

## Pick a model and a mode

The chat input's bottom bar carries a chip such as `Qwen3.8-Flash-Next · Think (Deep) · 16K`: click it for the picker, then choose the **vLLM-Copilot** provider tab, where every configured model carries its own server. A model row has its own chips for **mode** and **output length**, and a shorter output pick hands the freed tokens to your prompt. Three rough edges are upstream and open: the agent host publishes mapped efforts instead of your full controls, and the Agents window sends at most 128 tools. **Local** still sends every enabled tool, but Microsoft froze it and removes it in February 2027, and it never existed in the Agents window.

The mode naming rules, what the picker does on a rename, and the `copilotHarnessMapping` line a descriptive mode needs: [Manual → Picking a model, a mode and an output length](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/manual.md#picking-a-model-a-mode-and-an-output-length).

## Two interfaces: Copilot and the DeepSeek Harness

<a id="deepseek-harness"></a>

**Copilot** is the interface you already know: the chat, the tools, inline completions and the model picker, with your servers behind them, driven by VS Code's agent host. **Open in Agents** moves the same chat into the Agents window, where your models and personalities apply as they do in the editor, and the extension enables that window once one model is configured.

**The DeepSeek Harness** is the other road to the same models: your registry, your request pipeline, and an agent loop nobody else owns. It stays dormant until you install it: no harness folder on disk, no status-bar pill, no timer, no notification.

The harness brings its own loop: subagents on any model of any configured provider, this editor's files, diffs, diagnostics and terminal as tools, a plugin ecosystem you install yourself, and one persona per session that reaches every provider it can see. Reasoning effort selects your model mode where the model offers one, and the harness is never told an output cap, so vLLM grows the reply into the remaining context instead of an editor reserving room behind your back. What it does not bring: inline completions, the Agents window, or somebody else's QA budget, because this loop is in beta. Both roads read the same registry, modes, budgets and headers, and both land in the same Dashboard totals.

<div align="center">
<!-- SHOT s1 (P1): https://github.com/fuzzifikation/vLLM-Copilot/raw/main/docs/images/harness-tab.png goes here, no frame exists yet for this section.
<a href="https://github.com/fuzzifikation/vLLM-Copilot/raw/main/docs/images/harness-tab.png">
<img src="https://github.com/fuzzifikation/vLLM-Copilot/raw/main/docs/images/harness-tab.png" width="700" alt="The DeepSeek Harness open as an editor tab: chromeless GUI, its own left rail, a session header, and one exchange with a model served by vLLM">
</a>
-->
</div>

Setup is the third row of the [Quick start](#quick-start) table. What those prerequisites actually check, where the runtime installs, and how to add a provider that is not on your registry: [Manual → DeepSeek Harness](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/manual.md#deepseek-harness).

## Privacy first, and checked while you work

The eight VS Code and Copilot settings that move work content ship disabled, and an experiment flag can switch four of them on without asking. This extension does not ask you to trust a paragraph about them: it reads them, and it reads the launch environment that can arm Copilot's agent-trace exporter with every setting left off.

Open the **Privacy** section at the bottom of the **V** sidebar. It carries one line for those eight flags, **All 8 off** when nothing is enabled, and a caption as its hover rather than a paragraph; if a launch environment variable has armed a door that no settings file mentions, that caption names the variable, because a Settings search cannot find one. VS Code's own usage telemetry ships open, so it gets its own clause on that line instead of a warning it has not earned. **Inspect Editor Egress Flags**, the click on that row, lists all nine beside what each one would hand over, any open one first, and lands on that key in Settings, while the view itself changes nothing. **Diagnose Connection** prints the same effective values in its report, with the opened doors counted apart from the baseline. Prompt recording, the session cleanup commands and **Where My Data Lives…** sit in the same section, and so does **Synced Settings & Keys**: your server registry and model list are in the settings VS Code Sync uploads to your account on purpose, while `vllm-copilot.serverHeaders` carries `ignoreSync` so VS Code omits it by default. That exclusion is a manifest default you can override only by explicitly forcing the key into sync, and it does not recall copies already uploaded; stored credentials are sent only to servers your User settings define, never to a workspace override.

Three doors are not in that list, because they are ours or yours rather than VS Code's. When you add a server or run **Auto-Configure Model**, the extension sends your model id to HuggingFace and fetches that model's preset files from this repository on GitHub: nothing does it on a timer, and no prompt or code travels. Inside a harness session, `web_fetch` retrieves whatever URL the model names, from your machine, while `web_search` still sends nothing to anyone. And **Add GitHub Copilot Models…** signs you into GitHub, so those sessions are served by Copilot's API, billed by your plan, and absent from the Dashboard totals.

What each flag sends in full, what a signed-out user sends, what a managed machine can prove about policy, and the detail behind those three doors: [Manual → Teams and managed machines](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/manual.md#teams-and-managed-machines).

<!-- SHOT s7 (P2): the frame belongs here, under the paragraph above; docs/images/Privacy-sidebar.png does not exist yet.
<div align="center">
<img src="https://github.com/fuzzifikation/vLLM-Copilot/raw/main/docs/images/Privacy-sidebar.png" width="460" alt="The Privacy section of the V sidebar with its egress row reading All 8 off, the cleanup commands, and the recording status">
</div>
-->

## Supported servers

| Backend | Status | Notes |
|---------|--------|-------|
| **vLLM** | ✅ Primary | Full feature set: vLLM request parameters, per-request server metrics, all dashboard rows |
| **llama.cpp** | ✅ Core | OpenAI-compatible `/v1/chat/completions`; context window from `/v1/models` |
| **LM Studio** | ✅ Core | Same as llama.cpp |
| **Ollama** | ✅ Core | Same as llama.cpp; `tool_choice` values are dropped (the parameter isn't supported by Ollama's API), tool calling itself works |
| **OpenRouter** | ✅ Managed remote | Fixed endpoint `https://openrouter.ai/api`; host-only detection; model picked from the live OpenRouter catalog |
| **Unified Mixers gateway** (`umixer`) | ✅ Core (gateway in internal testing) | One OpenAI-compatible URL and one bearer token fronting many model servers; recognized by the gateway's own `/version` self-description, with each backend behind it shown as its own Dashboard card carrying that backend's real metrics, relayed under `/servers/<id>/`. Support shipped so the gateway's own internal testing can run against this extension |

**vLLM only:** vLLM-specific request parameters, per-request server metrics (TTFT and TPOT, KV cache, speculative decoding) and the Deep-Dive webview. Other backends show client-measured throughput instead; the dashboard lists only the rows a backend actually reports, and resolves each model's context window per backend.

Every parameter, its range and its backend support: [configuration reference](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/configuration-reference.md#parameters-for-defaultparams-and-modelmodes).

## Keeping up with Microsoft

**The floor moves on purpose.** Microsoft deprecated the Local chat harness in VS Code 1.146 and removes it in February 2027, and it rebuilt the model picker around its own agent host in the same stretch. That road is already walked: your servers reach Copilot as an Agent Host BYOK backend today, so your models, personalities, modes and budgets appear in the Copilot harness and in the **Agents window**, with no migration left waiting to happen. Nothing about your model configuration depends on Local. What Local still buys is a second way around both limits named under [Known issues](#known-issues), and February 2027 takes that way too.

**We file the bugs, and the filings ship.** Six reports against `microsoft/vscode` came from this project, and two of them are the limits listed in the section below. [#333413](https://github.com/microsoft/vscode/issues/333413) was closed by a fix that shipped in VS Code 1.140.0, and 1.140.0 is this extension's minimum version because of it. Five are still open; the list lives in the [manual](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/manual.md#open-upstream-reports), and a reproduction from a user is what moves them.

**No workarounds for builds nobody runs.** This extension targets the newest VS Code, Copilot and vLLM rather than the lowest common denominator, and it re-reads the upstream limits instead of remembering them: the 128-tool ceiling came out of VS Code's own source, and the agent-host bridge limits were re-verified against VS Code 1.150 on 2026-12-10.

## Known issues

Every limitation below is upstream and open, and limits what VS Code shows rather than what your server accepts.

- **The Agents window sends at most 128 tools to your model.** VS Code's Agent Host hard-codes a 128-tool ceiling for every BYOK request, whatever your model or server accepts. Past 128, VS Code drops the overflow silently and says "The model only supports 128 tools". That number is not your model's limit: local vLLM servers take far more. No extension setting moves it, and **Configure Tools** in the warning is the only lever inside that window. A chat on **Local** sends every enabled tool, and Local ends in February 2027. [microsoft/vscode#347351](https://github.com/microsoft/vscode/issues/347351)
- **Agent Host sessions show mapped efforts, not your full controls.** Upstream: [microsoft/vscode#340138](https://github.com/microsoft/vscode/issues/340138). Details in [Pick a model and a mode](#pick-a-model-and-a-mode).

The other upstream reports this project filed are listed in the [manual](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/manual.md#open-upstream-reports), and the picker mechanics in [Model Settings and the model picker](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/manual.md#model-settings-and-the-model-picker).

## Where the details are

The task-by-task guide is the [Manual](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/manual.md), and every setting, model field, parameter table and default lives in the [Configuration Reference](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/configuration-reference.md). OpenRouter setup is in [Using OpenRouter](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/openrouter.md), the Agents window has its own [guide](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/agents-window.md), and the [GitHub Copilot CLI](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/copilot-cli.md) runs your servers in a terminal through three environment variables.

Contributors: dev setup, project rules and the dependency license policy live in [CONTRIBUTING.md](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/CONTRIBUTING.md).

## License

Two licenses, one for what you install and one for this source repository. See also [DISCLAIMER.md](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/DISCLAIMER.md).

**The extension you install (VSIX and Marketplace builds): MIT License**, free for any use, including commercial, without restriction.

**This source repository: [BUSL-1.1](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/LICENSE)**. You may copy, study, modify and share the source, and run **unmodified** copies in production, free of charge. Running an **adapted or modified** build in a production (business) environment requires a commercial license: ask, info@systemwissenschaften.de. Every version converts to MIT automatically, four years after its first public distribution.

MIT License (extension builds)

Copyright (c) 2026 Systemwissenschaften TGU, TTI GmbH

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## Support

If vLLM-Copilot saves you time, money, or your sanity, consider fueling the caffeine habit behind it:

- **PayPal**: [paypal.me/DieterSchwarzmann](https://paypal.me/DieterSchwarzmann)
- **Ko-fi**: [ko-fi.com/fuzzifikation](https://ko-fi.com/fuzzifikation)
- **GitHub Sponsors**: [github.com/sponsors/fuzzifikation](https://github.com/sponsors/fuzzifikation)

Every donation is appreciated, even a coffee. It keeps local AI development free and open source.
