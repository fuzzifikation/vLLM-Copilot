<div align="center">

<a href="https://github.com/fuzzifikation/vLLM-Copilot">
<img src="https://github.com/fuzzifikation/vLLM-Copilot/raw/main/docs/images/logo.png" width="240" alt="vLLM-Copilot">
</a>

# vLLM-Copilot

[![Get on VS Marketplace](https://img.shields.io/badge/Get_on_VS_Marketplace-blue?logo=visualstudiocode&logoColor=white)](https://marketplace.visualstudio.com/items?itemName=System-Sciences.vllm-copilot) [![Get on Open VSX](https://img.shields.io/badge/Get_on_Open_VSX-6E56CF?logo=visualstudiocode&logoColor=white)](https://open-vsx.org/extension/System-Sciences/vllm-copilot)

</div>

Run models from your own servers, or from OpenRouter, inside GitHub Copilot and the VS Code Agents window. The optional **DeepSeek Harness (DSH)** runs those same models in its own agent tab, including in editors without Copilot such as VSCodium.

vLLM is the primary backend and gets its request parameters, per-request server metrics, and Deep-Dive view. OpenRouter is supported as a managed remote; llama.cpp, LM Studio, and Ollama get the core feature set. See [supported servers](#supported-servers).

The extension itself has no subscription, no central service, and no telemetry from us. It also has no affiliation with the model providers it supports, including OpenRouter. See [Privacy](#privacy).

## Quick start

**Before you start:** use VS Code, VS Code Insiders, or VSCodium 1.140 or newer, with either a reachable model server or an OpenRouter API key. GitHub Copilot and paid model providers apply their own plan and billing rules.

1. **Install the extension.** Use the [Visual Studio Marketplace][marketplace] for VS Code and VS Code Insiders, or [Open VSX][openvsx] for VSCodium.
2. **Open the vLLM sidebar.** Click the **V** icon in the Activity Bar. The Dashboard opens.
3. **Add a server and model.** In the Dashboard, click **Add or Reconfigure Server/Model** at the bottom of the tree. Enter the server URL and any required API key or HTTP headers, then pick a model. Auto-configure fills in known capabilities, context window, and modes.
4. **Tune the model (optional).** Use **Model Settings** to change its display name, sampling parameters, modes, token budgets, or personality. You can accept the defaults and change them later.
5. **Choose an interface.**

**GitHub Copilot.** In VS Code, open Copilot Chat and sign in if prompted. Click the model picker chip in the chat input, select the **vLLM-Copilot** provider tab, and choose your model. Copilot's own plan and billing rules apply.

**DeepSeek Harness.** This path needs no Copilot sign-in. Put Node.js, npm, and pnpm on `PATH`, and open a workspace folder. In the vLLM sidebar, click **Install DeepSeek Harness…**, then **Open Harness** or the **DSH** status-bar pill. The extension never installs Node.js, npm, or pnpm for you.

**Using OpenRouter?** In step 3, enter `https://openrouter.ai` and your key from [openrouter.ai/keys](https://openrouter.ai/keys), then pick a model from the live catalog. Pasting a model page URL such as `https://openrouter.ai/poolside/laguna-s-2.1:free` takes you straight to that model; the `:free` suffix stays on the free route. See the [OpenRouter guide][openrouter].

**Working over SSH, WSL, or a container?** Install the extension while connected to the remote window. It runs beside the server, so addresses such as `localhost:8000` keep their meaning there.

<a id="two-interfaces-copilot-and-the-deepseek-harness"></a>

## What you get

### GitHub Copilot and the Agents window

Copilot supplies the chat, tools, and agent loop. vLLM-Copilot adds your own models under the **vLLM-Copilot** provider tab. Each model keeps its endpoint, credentials, sampling parameters, token budget, and named modes.

A **model mode** is a named bundle of request parameters. Bundled modes cover reasoning levels, coding, and structured extraction; you can add modes with other parameters your backend accepts. **Output Length** is a separate model setting for models with a length menu, and a shorter output budget gives more of the context window back to the prompt. **Open in Agents** carries the same configured models and personalities into the Agents window.

<div align="center">

<a href="https://github.com/fuzzifikation/vLLM-Copilot/raw/main/docs/images/picker-agent-host.png">
<img src="https://github.com/fuzzifikation/vLLM-Copilot/raw/main/docs/images/picker-agent-host.png" width="560" alt="The Copilot agent-host model picker open on the vLLM-Copilot provider tab, listing DeepSeek, MoonshotAI Kimi, and Qwen models, with the selected Qwen3.8-Flash-Next model chip reading Extra High · 410K in the chat input below">
</a>

</div>

VS Code's agent host maps reasoning modes to its own effort labels. [Current VS Code limits](#known-issues) lists what the host changes; [Manual → Model Settings and the model picker][manual-picker] covers the controls.

### DeepSeek Harness

The optional **DeepSeek Harness** is a second interface over the same server registry, modes, headers, and token budgets. It runs as a chromeless tab inside the editor. It is built on upstream `@deepseek-ai/dsh` and is out of beta.

The harness brings its own agent loop. It can run subagents on models from configured providers, work with editor files, diffs, diagnostics, and the terminal, and load plugins you choose to install. Each session can have one persona that reaches every provider the harness can see. Its usage through vLLM-Copilot lands in the same Dashboard totals. It does not provide inline completions or the Agents window.

<div align="center">

<a href="https://github.com/fuzzifikation/vLLM-Copilot/raw/main/docs/images/harness-tab.png">
<img src="https://github.com/fuzzifikation/vLLM-Copilot/raw/main/docs/images/harness-tab.png" width="760" alt="The DeepSeek Harness open in an editor tab beside the VLLM sidebar, with its own left rail, a session header, and a short product-related exchange answered by Qwen3.8-Flash-Next">
</a>

</div>

Prerequisites, installation, extra providers, personas, and prompt recording: [Manual → DeepSeek Harness][manual-harness].

### Dashboard, usage, and settings

The **Dashboard** shows only the rows a backend reports. For vLLM that includes server health, context window, KV cache, throughput, TTFT, queue status, and speculative decoding. **Last Request** breaks down token counts and timings. **Token Usage and Cost** tracks per-model totals for today and overall; OpenRouter uses its reported cost where available. Other backends report client-measured throughput and the metrics they support.

**Model Settings** edits the per-model registry without hand-editing `settings.json`, including sampling, modes, token budgets, headers, capabilities, and personalities. The Dashboard also opens the read-only **Deep-Dive** webview for a vLLM server. [Manual → Observability and cost][manual-observability] covers the metrics and pricing rules.

<div align="center">

<a href="https://github.com/fuzzifikation/vLLM-Copilot/raw/main/docs/images/Dashboard-sidebar.png">
<img src="https://github.com/fuzzifikation/vLLM-Copilot/raw/main/docs/images/Dashboard-sidebar.png" width="440" alt="The VLLM sidebar Dashboard with a gateway-backed server expanded to its version, model IDs, context window, KV cache, latency, throughput, speculative-decoding metrics, and token usage totals">
</a>

</div>

## Supported servers

| Backend | Support |
|---|---|
| vLLM | Primary. Full feature set, including vLLM-specific request parameters, per-request server metrics, and Deep-Dive. |
| OpenRouter | Managed remote. Live model catalog, fixed API endpoint, and reported cost where available. |
| llama.cpp, LM Studio, Ollama | Core feature set. Ollama does not support `tool_choice` values, so the extension drops them; tool calling still works. |
| Unified Mixers gateway (`umixer`) | Core support while the gateway is in internal testing. One endpoint and bearer token can front several model servers, each shown with its own metrics. |

The core set covers chat, tools, vision, streaming, model modes, output length, personalities, per-server auth, token budgets, auto-continue, usage and cost tracking, and diagnostics. vLLM-specific parameters and server metrics are not available on other backends. Every parameter, range, and backend exception is listed in the [Configuration Reference][config-ref].

## Privacy

Inference requests go from your editor to the server or provider you configured. vLLM-Copilot adds no telemetry and no relay of its own. VS Code and GitHub Copilot have data-sharing settings of their own, including session sync and trace export. The **Privacy** section at the bottom of the **V** sidebar summarizes eight chat-content egress flags, shows prompt-recording status, and provides cleanup commands and local data locations. Select **Inspect Editor Egress Flags** to see all nine effective settings, with any open ones listed first.

Three extension actions need separate mention. Adding or auto-configuring a model sends the model id to HuggingFace and fetches preset files from this repository on GitHub. The update notice that opens once after an update loads its banner image from this repository on GitHub; that request names one fixed public file and carries no model id, prompt, or file content, and offline the image's alt text shows instead. Inside a harness session, the separate `web_fetch` tool retrieves URLs chosen by the model; `web_search` sends nothing because this extension registers no search backend. Optional harness providers, plugins, and GitHub Copilot models in the harness use their own services and billing. [Manual → Teams and managed machines][manual-privacy] lists every data flow and setting.

<div align="center">

<a href="https://github.com/fuzzifikation/vLLM-Copilot/raw/main/docs/images/Privacy-sidebar.png">
<img src="https://github.com/fuzzifikation/vLLM-Copilot/raw/main/docs/images/Privacy-sidebar.png" width="520" alt="The Privacy section of the VLLM sidebar showing the Editor Egress Flags status, prompt recording off, cleanup commands for Copilot and harness sessions and debug logs, and the local data report">
</a>

</div>

## Known issues

These limits come from current VS Code, not from your model server or this extension.

- **The Copilot agent-host picker hides some controls.** It shows reasoning modes under VS Code's own effort labels and hides Output Length, the model icon, and the price line ([microsoft/vscode#340138](https://github.com/microsoft/vscode/issues/340138)). Selecting the **Local** session target still exposes the full mode and output-length picker, but Microsoft deprecated Local in VS Code 1.146 and removes it in February 2027.
- **The Agents window sends at most 128 tool definitions to BYOK models.** VS Code drops tools past that ceiling and warns that the model only supports 128 tools. This is a VS Code cap, not a model or server limit. A Local chat sends every enabled tool, but Local is unavailable in the Agents window and leaves in February 2027 ([microsoft/vscode#347351](https://github.com/microsoft/vscode/issues/347351)).

The [manual's open upstream reports][manual-upstream] lists more known issues, including BYOK subagents in VS Code, historical thinking parts, and output room reserved by the agent host.

## Where the details are

- [Manual][manual]: task-by-task setup, the feature tour, model modes, observability, harness use, privacy, cleanup, commands, and troubleshooting.
- [Configuration Reference][config-ref]: every setting, model field, request parameter, default, and backend rule.
- [OpenRouter guide][openrouter], [Agents window guide][agents-guide], and [Copilot CLI guide][cli-guide].
- [Contributing][contributing], [Changelog][changelog], and [full disclaimer][disclaimer].

## Disclaimer

Models can produce harmful or incorrect output and may misuse tools, file edits, or commands. This extension provides no security or safety guardrails and no guarantee against bugs. Paid models cost real money; displayed prices are estimates, and the provider's bill is yours. You choose the servers, models, plugins, and permissions the agent gets. Read the [full disclaimer][disclaimer] before you rely on it.

## License

Two licenses apply: one to the extension you install, one to this source repository. The [full disclaimer][disclaimer] covers use of both.

**The extension you install (VSIX and Marketplace builds): MIT License.** You may use it without restriction, including commercially.

**This source repository: [BUSL-1.1][source-license].** You may copy, study, modify, and share the source, and run unmodified copies in production free of charge. Running an adapted or modified build in a production (business) environment requires a commercial license; contact info@systemwissenschaften.de. Every version converts to MIT automatically, four years after its first public distribution.

MIT License (extension builds)

Copyright (c) 2026 Systemwissenschaften TGU, TTI GmbH

```text
Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Support

If vLLM-Copilot saves you time or money, you can support its development through [PayPal](https://paypal.me/DieterSchwarzmann), [Ko-fi](https://ko-fi.com/fuzzifikation), or [GitHub Sponsors](https://github.com/sponsors/fuzzifikation).

[marketplace]: https://marketplace.visualstudio.com/items?itemName=System-Sciences.vllm-copilot
[openvsx]: https://open-vsx.org/extension/System-Sciences/vllm-copilot
[manual]: https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/manual.md
[manual-picker]: https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/manual.md#model-settings-and-the-model-picker
[manual-harness]: https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/manual.md#deepseek-harness
[manual-observability]: https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/manual.md#observability--cost
[manual-privacy]: https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/manual.md#teams-and-managed-machines
[manual-upstream]: https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/manual.md#open-upstream-reports
[config-ref]: https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/configuration-reference.md
[openrouter]: https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/openrouter.md
[agents-guide]: https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/agents-window.md
[cli-guide]: https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/copilot-cli.md
[contributing]: https://github.com/fuzzifikation/vLLM-Copilot/blob/main/CONTRIBUTING.md
[changelog]: https://github.com/fuzzifikation/vLLM-Copilot/blob/main/CHANGELOG.md
[disclaimer]: https://github.com/fuzzifikation/vLLM-Copilot/blob/main/DISCLAIMER.md
[source-license]: https://github.com/fuzzifikation/vLLM-Copilot/blob/main/LICENSE
