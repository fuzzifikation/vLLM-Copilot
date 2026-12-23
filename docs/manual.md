# vLLM-Copilot Manual

The [README](../README.md) covers installation, the feature tour, and common workflows. The [Configuration Reference](configuration-reference.md) is the single owner for settings, model fields, parameter tables, defaults, and harness commands. This page routes common tasks and keeps only the workflow details that do not belong in either reference.

## Contents

- [Getting started](#getting-started)
- [Core concepts](#core-concepts)
- [Servers and backends](#servers-and-backends)
- [Configuration](#configuration)
- [Model modes](#model-modes)
- [Observability & cost](#observability--cost)
- [DeepSeek Harness](#deepseek-harness)
- [Workspace custom instructions](#workspace-custom-instructions)
- [Personalities & system prompts](#personalities--system-prompts)
- [Reliability & tooling](#reliability--tooling)
- [Commands](#commands)
- [Troubleshooting](#troubleshooting)

## Getting started

Follow the [README Quick Start](../README.md#quick-start) to add a model and pick it in Copilot. Remote SSH, WSL, and container windows must run this workspace extension beside the model server; install it while connected to the remote window so localhost addresses keep their intended meaning.

## Core concepts

- **Servers and models are separate.** The server registry holds each endpoint, credential, backend type, and label under a stable entry id. A model references one entry by that id and owns its modes, sampling, capabilities, and budgets. There is no global or default server.
- **Parameters layer per top-level key.** Unset parameters are omitted so the backend default applies. Model defaults override caller options, and the selected mode overrides the model defaults. An Output Length pick owns max tokens when the model declares a length menu.
- **Context and usage come from the server.** Each backend's documented endpoint supplies the window; a missing window is an error, not a guess. After a request, reported usage supplies authoritative token counts while local token counting remains an estimate.

## Servers and backends

The [README backend table](../README.md#supported-servers) lists the supported protocols. The [Configuration Reference](configuration-reference.md#backend-specific-context-resolution) owns endpoint and field details. OpenRouter setup is in [Using OpenRouter](openrouter.md).

## Configuration

Use Model Settings for guided editing, or ask Copilot through the bundled configuration tool. Every field, default, range, and request parameter lives in the [Configuration Reference](configuration-reference.md). Workspace copies of the server or model arrays override User settings for that folder, and extension commands write the layer they read.

## Model modes

A mode is a named bundle of request parameters. Plain reasoning rungs use the effort tokens none, minimal, low, medium, high, xhigh, max, and ultra so the Agents window can label them directly. Behavior modes keep descriptive names such as Think-Coding. Use copilotHarnessMapping only when a descriptive mode needs to answer an effort choice; see the [mode policy](../model-configs/README.md#mode-identifiers-and-migration) and the [full mode fields](configuration-reference.md#model-entry-fields).

Output Length is separate from modes. A model whose maxOutputTokens is an array gets the second picker dropdown. The chosen value owns max_tokens and the advertised output budget, so a shorter pick returns prompt headroom. Modes should describe behavior rather than length.

## Observability & cost

The Dashboard sidebar shows only rows the backend reports, including health, context, throughput, cache statistics, Last Request, and per-model usage. OpenRouter models prefer actual reported cost; configured per-1M rates price other models. The focused [Dashboard reference](configuration-reference.md#dashboard) owns formulas, tooltips, reset behavior, and cost rules.

Deep-Dive is read-only and vLLM-only. It takes one fresh reading when opened or re-invoked and then stops. It does not leave a poller running in the background.

## DeepSeek Harness

DeepSeek Harness is the optional second interface over the same registry. It is dormant until installed. The [README harness guide](../README.md#deepseek-harness) covers prerequisites and setup, the [surface specification](harness-ui.md) states the UX contract, the [Configuration Reference](configuration-reference.md#deepseek-harness-settings) owns every harness setting, and [the design law](harness.md) owns architecture and rulings.

### First Steps page

**First Steps** is the harness onboarding page shipped with the extension: what it runs on, what leaves the machine, and how to turn web search on. It opens once after a first successful install. The sidebar row **First Steps** and the palette command `DeepSeek Harness: Show Harness First Steps` reopen it; before an install the row reads **First Steps…** and the palette hides the command. Web search sends no query of ours until the user installs a provider plugin, and that page names the routes.

### Session personality & prompt recording

Copilot personalities and harness personalities are independent. The harness uses one session-wide native persona template or one of four bundled voices, so its voice reaches every provider inside dsh. Prompt recording writes the harness's own system messages to the workspace recording file and is controlled separately from Copilot capture. Settings and behavior are listed in the [harness settings reference](configuration-reference.md#deepseek-harness-settings).

## Workspace custom instructions

For Copilot chats, VS Code merges .github/copilot-instructions.md, AGENTS.md, and CLAUDE.md into the system message and the extension forwards what arrives. Inside the harness, dsh itself reads root AGENTS.md and CLAUDE.md. This extension adds the Copilot instruction locations dsh cannot reach: .github/copilot-instructions.md when it does not repeat root law, every .instructions.md file under .github/instructions and ~/.copilot/instructions up to five folders deep, and ~/.copilot/copilot-instructions.md. Repository law arrives first.

Files whose applyTo matches the session always patterns load at session start. Other patterns activate when the agent reads or edits a matching path. The mirror follows the Copilot harness, not VS Code's instruction toggles, so editor-only settings and .claude/rules do not change the harness.

## Personalities & system prompts

The five bundled Copilot personalities are Raw, Supportive Mentor, Critical Senior Dev, Sarcastic Robot, and Spartan. Pick one per model in Model Settings or with Set Model Personality. Default leaves Copilot's original prompt untouched. Custom personality files and exact substring replacement rules are documented in the [Configuration Reference](configuration-reference.md#personality-presets). Bundled filenames are extension-owned and reseeded at activation; customize under your own filename.

### Two harnesses, two prompts

The Local harness uses the historical unscoped rules. Microsoft deprecated Local in VS Code 1.146 and removes it in February 2027. The Copilot harness uses rules tagged scope copilot; rules bound to one prompt wording also carry wording sdk. When Microsoft changes that prompt, affected rules are re-anchored and superseded wording is removed. [Agents window](agents-window.md#which-harness-runs-your-chat) explains which harness a session uses.

## Reliability & tooling

- **Retries:** [Auto-Continue](auto-continue.md) documents empty-response nudges, vLLM continuation, early-error replay, budget, and limits.
- **Diagnostics:** Test & Refresh checks configured servers and models, including an authenticated OpenRouter key check, and offers context-window repair when metadata is missing. Diagnose Connection reports DNS, TCP, TLS, proxy, and effective HTTP settings. See [Troubleshooting](configuration-reference.md#troubleshooting).
- **Migrations:** Configuration migrations preserve customized values and warn on ambiguous cases. Recognized mode renames are documented in the [preset policy](../model-configs/README.md#mode-identifiers-and-migration).
- **Cleanup:** Clean Copilot Sessions handles Copilot history, its catalog, memory, and compaction. Clean Harness Sessions handles transcripts and opt-in leftovers. Data locations and the Privacy sidebar are described in the [README](../README.md#chat-session-cleanup--privacy-sidebar).

## Commands

The [Configuration Reference commands](configuration-reference.md#commands) list command names and effects. Commands that act on the node you clicked (Update Auth, Rename, Move, Delete, Remove Model, Model Selector, Set Cost…, Set Poll Interval) stay off the palette and live on the Dashboard tree or in Model Settings. The palette carries Add or Reconfigure Server/Model, Add Server (no model), Auto-Configure Model, Test & Refresh Models, Set Model Personality, vLLM Deep-Dive, the Utilities tools (diagnostics, log files, utility model, session cleanup, usage reset, and gateway management once a `umixer` entry exists), and the DeepSeek Harness category.

## Troubleshooting

- Connection, proxy, and certificate failures: run Diagnose Connection as described in [Troubleshooting](configuration-reference.md#troubleshooting).
- Stalled streams or long model loads: review initialResponseTimeoutMs and streamInactivityTimeout in the [model fields](configuration-reference.md#model-entry-fields).
- Empty, reasoning-only, or truncated output: check [Auto-Continue](auto-continue.md), the model's output budget, and the server log. Visible output that ends without a finish reason now produces an explicit incomplete-response warning and is not replayed automatically.
- Free OpenRouter routes that feel slow are commonly rate-limited. Use Test & Refresh to distinguish an accepted key from an authentication failure.
- A plugin install inside the harness refuses with `ERR_PNPM_UNEXPECTED_STORE`: pnpm will not modify a package tree another major of it built, and the harness profile is such a tree. Reload the window and start the harness once, then install again; that start compares the pnpm on PATH with the one that built the profile's tree and recreates the tree on the store the current pnpm uses. The comparison is asked once per window, so a pnpm upgraded in a terminal reaches an open window through the reload, not through a harness restart.

## Maintainer documents

[Feature ideas](feature-ideas.md) holds only active, evidence-gated ideas. [Live issues](code-review.md) holds open findings and standing rulings. [Complexity audit](complexity-audit.md) owns the structural review method and waivers. [Harness design](harness.md), [harness UI](harness-ui.md), [upstream issues](harness-upstream-issues.md), [automated testing](automated-user-testing.md), and [Dashboard drag-and-drop facts](dashboard-dnd.md) cover their named subjects.
