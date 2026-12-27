# Use vLLM models in the Agents window ("Open in Agents")

VS Code's Agents window opens a dedicated space for orchestrating agent sessions across workspaces. Its sessions run in a separate Agent Host process, which reaches extension-provider models through an experimental BYOK bridge instead of calling the provider directly.

vLLM-Copilot handles those settings automatically when at least one model is configured. The bootstrap runs during activation and again when the model setting changes, so the first model added after startup follows the same path as models that already existed when the window opened.

| Surface | What talks to your vLLM server |
|---|---|
| VS Code Copilot Chat (ask / edit / agent) | **vLLM-Copilot** - normal chat, everything works |
| **Agents window** (`Open in Agents`, Copilot harness) | **vLLM-Copilot** via Agent Host BYOK (this guide) |
| Terminal agent (`copilot`) | **Copilot CLI BYOK** ([guide](./copilot-cli.md)) |
| Scripts / CI / your own apps | **Copilot SDK** ([guide](./copilot-cli.md#scripting-and-ci-the-copilot-sdk)) |

---

## What the extension sets for you

| Setting | Why |
|---|---|
| `chat.agentHost.byokModels.enabled: true` | Lets Agent Host sessions use BYOK / extension-provider models. VS Code 1.146 ships it on by default, but the setting is tagged experimental and experiment-controlled, so the extension pins it to `true` rather than trusting the rollout. Without it the model picker never asks us for models. |
| `extensions.supportAgentsWindow: { "System-Sciences.vllm-copilot": true }` | Explicit extension opt-in where the editor still reads this map. Current supported builds also read our `capabilities.agentsWindow.supported` manifest declaration; the entry preserves the explicit opt-in on builds that expose the legacy setting. |

Rules the bootstrap follows:

- **Your explicit values win.** A value you wrote yourself, including `false`, is never overwritten. For `supportAgentsWindow`, only this extension's entry is added and other extensions' entries are preserved.
- **Older VS Code is untouched.** Builds that do not register either setting receive no writes.
- **No empty opt-in.** The helper checks the effective model array and does nothing when no model is configured.
- **Idempotent.** Activation and later model-setting changes may call the helper repeatedly, but explicit values prevent duplicate writes.

## Requirements

1. **VS Code 1.140 or newer**, the extension's published minimum. Older Agents-window builds are outside the supported floor.
2. **A tool-calling model.** Agent sessions hide models that do not declare tool calling. Serve the model with the matching vLLM tool parser and chat template, as described in the [Copilot CLI guide](./copilot-cli.md#vllm-server-requirements).
3. **Roomy context.** Agents accumulate file contents and tool results quickly; 128k or more tokens is recommended.

## Use it

1. Click **Open in Agents** in the title bar or run `Chat: Open Agents Window`. If the Agents window was already open before the extension was enabled, reopen it.
2. Start a new session, select the workspace, and choose the **Copilot** session target.
3. Open the model picker and select one of the vLLM-Copilot models.

Current VS Code versions synchronize the BYOK model bridge to a running Agent Host. If the extension started with no models and you add the first one while the Agents window is already open, reload that window or VS Code; it then reads the configured models through the normal activation path. A reload is the accepted fallback for this case (owner ruling 2026-12-23).

<div align="center">

<a href="images/Agents-Window.png">
<img src="images/Agents-Window.png" width="860" alt="The vLLM-Copilot provider tab in the Agents window model picker listing DeepSeek, MoonshotAI Kimi, and Qwen models, with Qwen3.8-Flash-Next selected and its Extra High · 410K chip visible">
</a>

</div>

## Which harness runs your chat

Both windows run the **Copilot harness** on current VS Code, and the main window is no longer the exception:

- Since VS Code 1.143, new sessions pick the Copilot harness by default in the editor's Chat view as well as in the Agents window. The Agent Host runs the session; the window is its client.
- VS Code 1.146 (2026-11-11) deprecated the **Local harness** and dates its removal to **February 2027**, calling it functionally frozen until then. Select **Local** in the Session Target picker while it exists to get the full mode and output-length controls; the enterprise opt-out `vscode.temporaryDefaultToLocalHarness` disappears with it.
- On the Copilot harness our provider answers through the BYOK bridge, so VS Code replaces our model entry with its own picker row: effort choices come from `copilotHarnessMapping`, and the tool ceiling and missing metadata are the upstream ones listed below.

Bridge limits, all upstream and all re-verified open on 2026-12-10 against VS Code 1.150:

- **Remote sessions get no BYOK.** VS Code warns that BYOK models are unsupported in remote Copilot sessions ([microsoft/vscode#325738](https://github.com/microsoft/vscode/issues/325738)).
- **Subagents refuse BYOK models.** A BYOK model works as the session model, and the harness rejects it for subagents ([microsoft/vscode#333802](https://github.com/microsoft/vscode/issues/333802)).
- **Signed-out users still get pushed to sign in** even with our models visible ([microsoft/vscode#345315](https://github.com/microsoft/vscode/issues/345315)); the chat itself works once you are in.
- **The bridge has no commitment attached.** [microsoft/vscode#340335](https://github.com/microsoft/vscode/issues/340335) tracks Agent Host BYOK and names plugin-owned model providers as the intended long-term shape. Nothing there is implemented.

## Direct endpoints (VS Code 1.150)

`chat.agentHost.byokModels.directEndpoints.enabled` (experimental, off by default) hands the providers you keyed in **Manage Models** (OpenAI, Anthropic, Azure, Gemini, xAI, OpenRouter, Ollama, and your custom endpoints) to each Agent Host, which then calls those endpoints with your stored key instead of routing every request through the VS Code window.

Two consequences for vLLM-Copilot users:

- **Our models never take that path.** VS Code registers only its own vendor list, and `vllm-copilot` is not on it, so our requests keep running through this extension and your personality, tool rewriting, and dashboard accounting keep working. There is nothing to configure.
- **Keys you typed for other providers start traveling.** Each Agent Host you connect to receives those groups' keys and keeps them in memory. A host only receives models whose endpoint it can reach, which means `https` on a public name, so `http://localhost:8000` and LAN addresses such as `192.168.1.20` are filtered out. A key stored in `settings.json` instead of secret storage is never forwarded, and models past 512 in one group fall back to the old route.

## Inbox AI features send text to Microsoft

**Needs you** and **Inbox priorities** (1.150 previews, `sessions.list.needsYou.enabled` and `sessions.list.inboxPriorities.enabled`) post your session titles and the last agent message to a Copilot decision model, whatever model wrote that message. Administrators gate both behind the `ChatSessionsDecisionModels` policy. Leave both off when nothing may leave the machine.

## Personalities work there too

The Agents window runs the **Copilot harness**, which ships its own system prompt (Microsoft renames its boilerplate without notice, most recently "Copilot CLI runtime" → "Copilot SDK" in 2026-11; it is a different text from the **Local harness** prompt, reachable only by selecting **Local** in the Session Target picker). Your configured **personality preset** applies there as well: the model gets your persona's voice, the safety block is replaced by the user-owned security protocol (risks are surfaced to you, you decide), and the "Co-authored-by: Copilot" commit trailer instruction is removed. **Default** (no personality) leaves that prompt untouched, as always. Rules that anchor this prompt carry `"scope": "copilot"`; those bound to wording specific to the current prompt also carry `"wording": "sdk"`. When Microsoft renames the prompt, the affected rules are re-anchored rather than kept alongside the old text, so an Agents window older than the current wording runs with vanilla identity until the extension catches up. See [Two harnesses, two prompts](./manual.md#two-harnesses-two-prompts) in the Manual for the replacement mechanics.

## Fine print

- **Experimental.** Microsoft documents the BYOK bridge as experimental, and Agent Host sessions remain preview functionality. If the picker stays empty after reopening the Agents window, report it to VS Code first.
- **Reasoning rungs need no mapping.** A mode named with a harness effort token (`none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, `ultra`) publishes that value itself, so the Agents window renders its own label and hover text for the choice. `copilotHarnessMapping` is the exception, not the wiring: it exists only to point an effort at a *descriptively named* mode (a behavior such as `Think-Coding`), and it must cover the default mode unless that default is already a token. Presets alias every rung of a depth ladder so no Agents-window row depends on a raw string; a mode that is a domain rather than a depth stays Local-only. The harness shows standard effort labels; Local shows the mode identifiers and unmapped choices. Compatible existing model entries migrate automatically; unresolved cases need a manual mapping or Auto-Configure. **Output Length** and other provider metadata still need the [upstream fix](https://github.com/microsoft/vscode/issues/340138). See [migration and mapping policy](../model-configs/README.md#mode-identifiers-and-migration).
- **The tool budget is 128, hardcoded by VS Code.** The Agent Host caps every BYOK request at 128 tool definitions regardless of the model's or server's real capacity (its rationale is OpenAI's own 128-tool limit, which does not generalize to vLLM). Tools the conversation already called are kept first, the rest follows list order, and the overflow is dropped with a "The model only supports 128 tools" warning. There is no provider API or setting to raise it; "Configure Tools" is the only lever. We reported it upstream as [microsoft/vscode#347351](https://github.com/microsoft/vscode/issues/347351). **The cap is Agent Host only:** `BYOK_MAX_TOOLS = 128` and its single call site `capBridgeTools` live in `src/vs/platform/agentHost/node/copilot/` (verified against VS Code source 2026-11-10), and no tool-count constant exists in the workbench chat path, so a Local chat sends every tool the user has enabled.
- **Utility tasks** such as titles and commit messages use `chat.byokUtilityModelDefault`, which the extension sets to `mainAgent` unless you chose another value.
- **Local sessions keep the direct provider path** (no bridge, no 128-tool ceiling) while the Local harness exists. See [Which harness runs your chat](#which-harness-runs-your-chat) for its removal date.
- Agent Host sessions can use worktree isolation, MCP servers, hooks, and the usual agent customizations. Those are harness features and are outside this extension.

## Release archaeology

Every claim on this page carries the VS Code build it was verified against, because Microsoft changes behavior without changing types. This is the record of what was checked, so a future reader knows which claims need re-checking and which are settled.

- **1.147, 1.148 and 1.149 left the provider path alone.** Their release notes hold zero hits for `BYOK`, "language model", "model picker", "API key", or "model provider". 1.147 deprecated macOS Ventura/Sonoma and 32-bit ARM Linux and removed `editor.aiStats.enabled`; 1.148 shipped Agent Host Protocol 1.1.0 and shrank the VS Code CLI by 40%; 1.149 is editor performance work. All four releases repeat the one upcoming deprecation above: the Local harness leaves in February 2027.
- **The bridge limits were re-verified open on 2026-12-10 against VS Code 1.150**: [microsoft/vscode#325738](https://github.com/microsoft/vscode/issues/325738) (BYOK over SSH), [#333802](https://github.com/microsoft/vscode/issues/333802) (BYOK rejected for subagents) and [#340335](https://github.com/microsoft/vscode/issues/340335) (no commitment). Re-check them before restating any claim that leans on them.
- **`@types/vscode` 1.146.0 differs from 1.145.0 by one line** (the header comment; measured with `git diff --no-index`), and the stable `LanguageModelChatProvider` surface carries no `@deprecated` through 1.146. Type bumps are cosmetic here: VS Code's damage arrives as behavior, not as a compile error, so claims are re-checked against source tags rather than against the types package.
- **The direct-endpoint setting is off and experiment-assigned** (`chat.shared.contribution.ts`, tag `1.150.0`): `default: false`, `scope: ConfigurationScope.APPLICATION` ("A workspace can't decide where API keys go"), `tags: ['experimental', 'advanced']`, `experiment: { mode: 'startup' }`. There is nothing for this extension to pin; an experiment can still enrol a user, which moves that user's other providers' keys onto remote hosts. The `chat.agentHost.byokModels.enabled` pin above is independent of it.
