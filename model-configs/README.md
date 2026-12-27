# Bundled Model Configs

Ready-to-use model configurations shipped with the extension. **Add or Reconfigure Server/Model** applies a preset automatically when the model id or server root matches.

| File | Model | Modes | Vision | Thinking |
|------|-------|-------|--------|----------|
| `Agents-A1-config.json` | Agents-A1 (InternScience) | Think-General, Think-Coding, Think-Science, `none` | ✅ | ✅ |
| `Qwen-Qwen3.6-27B.json` | Qwen3.6-27B | Think-General, Think-Coding, `none` | ✅ | ✅ |
| `Qwen-Qwen3.6-35B-A3B.json` | Qwen3.6-35B-A3B | Think-General, Think-Coding, `none` | ✅ | ✅ |
| `Qwen-Qwen3.8-27B.json` | Qwen3.8-27B | `xhigh`, `medium`, `low`, `none` | ✅ (image + video) | ✅ |
| `Qwen-Qwen3.8-Flash-Next.json` | Qwen3.8-Flash-Next | `xhigh`, `medium`, `low`, `none` | ✅ | ✅ |
| `Poolside-Laguna-S-2.1.json` | Laguna-S-2.1 (Poolside) | Think-General, `none` | ❌ | ✅ |
| `Tencent-Hy3-config.json` | Hy3 (Tencent) | `high`, `low`, `none` | ❌ | ✅ |
| `DeepSeek-V4-Flash.json` | DeepSeek V4 Flash | `max`, `high`, `none` | ❌ | ✅ |
| `DeepSeek-V4-Pro.json` | DeepSeek V4 Pro | `max`, `high`, `none` | ❌ | ✅ |
| `DeepSeek-V4.1-Flash.json` | DeepSeek V4.1 Flash | `max`, `high`, `none` | ✅ | ✅ |
| `Kimi-K3.json` | Kimi K3 (Moonshot) | `max`, `high`, `low` | ✅ | ✅ (always on) |
| `Kimi-K3.1-Pro.json` | Kimi K3.1 Pro (Moonshot) | `max`, `high`, `low` | ✅ | ✅ (always on) |
| `MiniMax-M3.json` | MiniMax M3 | Think-Always, Think-Adaptive, `none` | ✅ | ✅ |
| `MiniMax-M3.1-Flash.json` | MiniMax M3.1-Flash | `max`, `xhigh`, `high`, `medium`, `low` | ✅ (image + video) | ✅ (adaptive, effort hint) |
| `glm-5.2-config.json` | GLM-5.2 (Z-AI) | `max`, `high`, `none` | ❌ | ✅ |
| `GLM-5.3.json` | GLM-5.3 (Z.ai, full) | `max`, `high`, `low` | ❌ | ✅ (always on) |
| `GLM-5.3-Flash.json` | GLM-5.3-Flash (Z.ai) | `max`, `high`, `low` | ✅ | ✅ (always on) |
| `XiaomiMiMo-MiMo-V2.6-RL.json` | MiMo-V2.6 Flash-RL / Pro-RL (Xiaomi, one preset for both + quants) | `high`, `none` | ✅ | ✅ (binary on/off) |
| `Qwen-Qwen3.8-2.4T-A95B.json` | Qwen3.8-2.4T-A95B (Qwen, open base of hosted Max) | `xhigh`, `medium`, `low` | ❌ | ✅ (always on) |
| `Ornith-1.0-1.5.json` | Ornith 1.0 / 1.5 (ornith-ai, one preset for both generations) | `high`, Think-Code, `none` | ✅ | ✅ |
| `NVIDIA-Nemotron-3-Nano-4B.json` | Nemotron-3 Nano-4B (NVIDIA) | `high`, Tooling, `none` | ❌ | ✅ |
| `NVIDIA-Nemotron-3-Super.json` | Nemotron-3 Super 120B-A12B (NVIDIA) | `high`, `low`, `none` | ❌ | ✅ |
| `NVIDIA-Nemotron-3-Ultra.json` | Nemotron-3 Ultra 550B-A55B (NVIDIA) | `high`, `medium` | ❌ | ✅ (required with tools) |
| `NVIDIA-Nemotron-3.5-Lightning.json` | Nemotron-3.5 Lightning 30B-A3B (NVIDIA) | `high`, `none` | ❌ | ✅ |
| `NVIDIA-Nemotron-3.5-Bolt.json` | Nemotron-3.5 Bolt 74B-A9B (NVIDIA) | `high`, `medium`, `none` | ✅ | ✅ |
| `Google-Gemma-4.json` | Gemma 4 31B / 26B-A4B / E4B / E2B (Google; 12B unpublished template) | `high`, `none` | ✅ | ✅ (off by default upstream) |
| `Tencent-Hy4.json` | Hy4 (Tencent) | `high`, `none` | ❌ | ✅ |
| `InclusionAI-Ling-3.1-flash.json` | Ling-3.1-flash and Ling-3.1-flash-1019 (InclusionAI) | `high`, `none` | ❌ | ✅ |
| `InclusionAI-Ling-3.0-flash.json` | Ling-3.0-flash (InclusionAI) | `high`, `none` | ❌ | ✅ |
| `InclusionAI-Ling-3.0-tiny.json` | Ling-3.0-tiny (InclusionAI) | `high`, `none` | ❌ | ✅ |
| `Mistral-Large-4.json` | Mistral Large 4 (Mistral AI) | `high`, `medium`, `low` | ✅ | ✅ (always on) |
| `Mistral-Small-4.json` | Mistral Small 4 (Mistral AI) | `high`, `none` | ✅ | ✅ |
| `Poolside-Laguna-XS-M.json` | Laguna XS.2 / M.1 / XS-2.1 (Poolside - no `preserve_thinking` on these) | `high`, `none` | ❌ | ✅ |
| `StepFun-Step-3.5-Flash.json` | Step 3.5 Flash (StepFun) | Agent, Chat-Fast | ❌ | ✅ (always on) |
| `Qwen-Qwen4-35B-A3B.json` | Qwen4-35B-A3B (Qwen) | `xhigh`, `high`, `low`, `none` | ✅ (image + video) | ✅ (effort in `chat_template_kwargs`) |
| `Amazon-FMR-Ergo.json` | Ergo (Amazon FMR) | `high`, `none` | ❌ (template rejects images) | ✅ (binary switch only) |
| `ThinkingMachines-Inkling-2-Mini.json` | Inkling-2-Mini (Thinking Machines) | `xhigh`, `high`, `medium`, `low`, `none` | ✅ | ✅ (named effort maps to 0.0-0.99) |
| `OpenBMB-MiniCPM5-15B-A2.5B.json` | MiniCPM5-15B-A2.5B (OpenBMB; not the 2B, which is another architecture) | `high`, `none` | ❌ | ✅ (binary switch only) |
| `Nanbeige-Nanbeige4.3.json` | Nanbeige4.3-3B / Nanbeige4.3-33B (identical template, one preset) | `high`, `none` | ❌ | ✅ (binary switch only) |
| `GLM-5.4.json` | GLM-5.4 (Z.ai) | `max`, `high`, `low` | ✅ (image + video) | ✅ (always on) |
| `InclusionAI-Ling-3.2-3.3.json` | Ling-3.3-flash / Ling-3.2-flash / Ling-3.2-air (InclusionAI, one preset for three checkpoints) | `high`, `none` | ✅ (image + video) | ✅ (binary switch only) |
| `Mistral-5-Nano-Flash.json` | Mistral 5 Nano / Mistral 5 Flash, repo codename NemoChonk (Mistral AI, Preview, one preset for both sizes) | `max`, `high`, `low` | ✅ | ✅ (no off value) |
| `Muse-Glimmer-1.5-30B.json` | Muse Glimmer 1.5 30B (meta-models; 1.0 is a different knob and a shorter window) | `xhigh`, `high`, `medium`, `low` | ✅ (image + video) | ✅ (always on, closed effort set) |
| `Tencent-Hy4-flash.json` | Hy4-flash / Hy4.1-flash (Tencent) | `high`, `none` | ✅ | ✅ |
| `StepFun-Step-5-Preview.json` | Step 5 Preview (StepFun) | `high` | ✅ (image + video) | ✅ (always on, no documented effort words) |
| `NVIDIA-Nemotron-3.5-Super-VL.json` | Nemotron-3.5 Super VL 120B-A12B (NVIDIA) | `high`, `medium`, `none` | ✅ (image + video) | ✅ (`medium_effort` keyword, no `low_effort`) |
| `NVIDIA-Nemotron-Labs-Dory.json` | Nemotron-Labs Dory 4B, generations 1.0 and 2.0 (NVIDIA, one preset; family omitted for the split) | `high`, `medium`, `none` | ❌ | ✅ (`medium_effort` keyword) |
| `NVIDIA-Nemotron-Labs-Cascade-3.json` | Nemotron-Labs Cascade-3 30B-A3B (NVIDIA) | `high`, `none` | ❌ | ✅ (binary switch only) |

To apply a preset manually, merge its **`config`** fields into an existing entry in your `vllm-copilot.models` array (no reload needed). Preserve that entry's `id`, `server` and optional `vllmModelId`; a preset never supplies model identity. The surrounding `presetVersion`/`match`/`meta` envelope is preset-format only, not user settings.

Model provenance contains `source`, `verified` and `notes`. The picker name belongs in `config.displayName`, not in a second metadata name.

## Mode identifiers and migration

A mode identifier is the value the Copilot harness round-trips back to us, so a mode that **is** one of the model's reasoning rungs takes the harness's own effort token and nothing else. VS Code then renders its own wording for that choice, on every host, with no translation table:

| Token | Picker label (VS Code's wording) | Hover text |
|---|---|---|
| `none` | None | No reasoning applied |
| `minimal` | Minimal | Minimal reasoning for fastest responses |
| `low` | Low | Faster responses with less reasoning |
| `medium` | Medium | Balanced reasoning and speed |
| `high` | High | Greater reasoning depth but slower |
| `xhigh` | Extra High | Highest reasoning depth but slowest |
| `max` | Max | Absolute maximum capability with no constraints |
| `ultra` | Ultra | none upstream |

Verified against VS Code source (`extensions/copilot/src/extension/conversation/common/languageModelAccess.ts`, read 2026-11): those eight values are the whole harness vocabulary - seven with labels and hover text, plus `ultra`, which the Agent-Host model router accepts while VS Code itself only capitalizes it. There is no `light`.

Calling a rung `Think-High` and mapping it to `high` bought nothing: same effort on the wire, one more translation, and a label the Agents window refused to render (it shows effort values, not unknown strings). So a rung carries its token. Two rules follow, and a Vitest law enforces both on every shipped preset:

- **The name cannot lie.** A mode that sends an explicit effort - `reasoning_effort` at top level or inside `chat_template_kwargs` - is named exactly that value; the template's `no_think` counts as `none`. DeepSeek V4.1 Flash therefore names its 75-tier mode `high`: that mode sends `reasoning_effort: "high"`, which all three of its checkpoints' templates map to 75. An earlier revision named that mode `xhigh`, which the `-1017` and `-1214` templates also map to 75 but the base template rejects outright, and a name the served checkpoint answers with an error is not a name the picker may offer.
- **A mode the served checkpoints all accept beats a mode one of them prefers.** Where dated revisions of one repository disagree about their effort vocabulary, the shipped ladder is the intersection, and the disagreement is written into the header: `medium` means 62 on the DeepSeek V4.1 Flash base and 75 on the dated pair, so it is not sent by any mode.
- **A behavior keeps a name.** Modes that are not rungs - a domain profile (`Think-Coding`, `Think-Science`), a template that only flips thinking on or off (`Think-Always`, `Think-Code`, `Tooling`, `Agent`, `Chat-Fast`) - keep descriptive identifiers, because *High* would tell the user nothing about what they picked. A lighter rung implemented as a chat-template kwarg instead of a `reasoning_effort` value (NVIDIA's `low_effort` / `medium_effort`) is still that rung, so it still carries the token.

Identifiers stay case-preserving ASCII letters, digits and hyphens. `defaultParams` is the baseline the rungs deviate from: resolution is built-in defaults → `defaultParams` → selected mode, a shallow per-key `Object.assign`. A parameter that every mode declares belongs there once when at most one mode sends a different value - that outlier restates its own value and wins, so a Qwen3.8 thinking rung is a single `reasoning_effort` line while the `none` recipe carries its own sampling. Keep a parameter in the modes when the modes send *different* values. And because the merge is per top-level key, `chat_template_kwargs` moves up only if every mode that overrides it restates the **whole** object it wants sent: a mode's object replaces the baseline one, it does not merge into it.

Version 1.38.0 automatically migrates recognized legacy names, their `defaultMode` references and existing harness mapping targets. It preserves customized request parameters, model identity, budgets, personalities and custom mode names. The only parameter repairs are exact matches of the known old DeepSeek V4 Pro off-mode and Agents-A1 preservation definitions; customized variants are kept for manual review. A notification explains which changes occurred. Names that were never rung labels (`Think-Deep`, `Think-Balanced`, `Think-Light`, `Think-Always`, `Think-Adaptive`) are deliberately left alone: `Think-Deep` answers `xhigh` on Qwen3.8 and `high` on Hy3, so a global rename would publish a number that contradicts the request. The same check protects existing entries - a rename into a token is skipped when the mode's own parameters send a different effort.

User, workspace and folder overrides have distinct completion markers, and a marker holds the extension version that ran the migration - so a release that changes the rename table or the bundled preset mappings runs again for everyone, while an unchanged migration stays silent. A failed or incomplete bundled-catalogue load cannot record completion; catalogue or settings-write failures retry on the next start.

Missing harness mappings are added when a bundled preset matches and the saved effective reasoning/template controls agree with that preset - or, with no preset mapping to adopt, from the mode's own parameters: a mode that sends `reasoning_effort: "xhigh"` **is** the xhigh rung whatever it is called, and a mode that sends no effort with `enable_thinking: false` is `none`. Inference transcribes the request the entry already makes, never a name guess, so it reaches hand-tuned entries the rename table deliberately abandoned (`Think-Deep`) and OpenRouter entries too - no HF preset parameters are copied there, only aliases. A rung two modes both declare stays unclaimed. Sampling and output-budget customizations are kept. Collisions, invalid mappings and ambiguous controls are left for manual review with warnings in Output. A default mode no parameter can name is a review finding, not silence: the Copilot harness can only offer and default to rungs it can label, so the shipped test that merely asked "does any mode wear a token name" let a thinking model default its thinking to `none` unnoticed.

## Copilot harness mapping

Mapping is the exception, not the rule: it exists only to point an effort value at a *descriptively named* mode, and a mode answers to at most one effort. Eight presets use it. Where the modes really are a depth ladder, every rung takes a label - `MiniMax-M3` answers `high` with `Think-Always` and `medium` with `Think-Adaptive` (its third rung is named `none` and publishes itself), `Step-3.5-Flash` answers `low` with the card's colder `Chat-Fast` recipe, and the Qwen3.6 pair answer `medium` with `Think-Coding` - so no row in the Agents window depends on a raw string being legible. Where the modes are *domains* rather than depths - `Agents-A1`: General / Coding / Science, all with thinking on, differing only in sampling - only the recommended default is aliased, because an effort label there would claim a depth the request does not have. `NVIDIA-Nemotron-3-Nano-4B` and `Ornith-1.0-1.5` alias their one behavior mode to `medium` and no more: their `high` and `none` rungs publish themselves, and aliasing those is the forbidden identity entry. A mode the mapping leaves out stays selectable in Local, which renders any name; the Agent Host picker offers only effort values it can label, so an unaliased descriptive mode is unreachable there. Effort keys are `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, `ultra`; values name existing modes. An effort key cannot be used when a mode of that name already exists. The mapping itself never reaches the server.

An **identity entry is forbidden**: `{ "none": "none" }` restates what a token-named mode already does, so it is dead config. The migration drops such entries when it rewrites a user's mapping, and the preset test rejects them. Targets must exist and appear only once, and an effort key must not also name a different mode. A mapping must also cover the model's `defaultMode` - the Agents window labels effort values, and a default it cannot label strands the model on first use - *unless* that default is itself an effort token, which publishes itself and must never be aliased. Invalid mappings produce a configuration warning and a picker warning, and the extension retains the original Local choices instead of guessing aliases. With no mapping, mode behavior is unchanged - a token-named mode publishes itself.

Thirteen presets ship no `none` mode at all because their model has no honest off switch: Mistral Large 4, Step 3.5 Flash and Qwen3.8-2.4T-A95B raise on the disable flag (Qwen raising on `enable_thinking: false`); Kimi K3, Kimi K3.1-Pro, GLM-5.3, GLM-5.3-Flash, GLM-5.4, MiniMax M3.1-Flash and Step 5 Preview think on every request with no switch to flip; Nemotron-3 Ultra must keep thinking on whenever tools are sent, which Copilot always does. Two others fail for subtler reasons: Muse Glimmer 1.5 answers `none` and `minimal` with a template exception, so an off mode would ship a crash, and Mistral 5 Nano and Flash accept `none` only by falling back to their default effort, so an off mode would ship a lie.

The 2026-11-10 settings audit checked the current model cards, configs, generation defaults, available chat templates and model configuration files. Poolside leaves sampling to the checkpoint defaults, as its [current NVFP4 card](https://huggingface.co/poolside/Laguna-S-2.1-NVFP4#sampling) recommends; its `Think-Code` mode was a byte-identical twin of `Think-General` and was removed rather than kept as a second label for one request. DeepSeek V4 Pro's `none` mode explicitly disables reasoning. Agents-A1 no longer sends the ignored `preserve_thinking` option; its official template retains reasoning only within the current turn.

The migration adds compatible mappings to existing configured models; unresolved cases need a manual mapping or Auto-Configure. It does not reapply new sampling recommendations, including Poolside's checkpoint-default change. Existing chats' old mode selections resolve to the new identifiers, but VS Code may omit the picker readout and checkmark until the mode is selected once again. Released extensions without the new allowlist entry reject these updated remote presets and fall back to their bundled copies. Publish the preset changes only with supporting extension code.

## Presets are served live

Beyond shipping inside the VSIX, the presets in this directory are served **live**: when you add a model, the extension checks [index.json](index.json) on GitHub and offers a matching preset - including brand-new ones - with provenance (what it does, source, verification date) before you confirm. A preset pushed to `main` reaches every user the same day, no VSIX release needed. Offline or blocked? Bundled presets, exactly as before.

For maintainers:

- Every preset uses the **v2 envelope**: `presetVersion` / `match` (match patterns) / `meta` (provenance, displayed) / `config` (the loadable ModelConfig minus identity & transport). Unknown `config` keys reject the whole file - server URLs and headers are structurally impossible.
- `index.json` is **generated - never hand-edit**. Run `npm run gen:presets` in the **same commit** as any preset change, so the live list on `main` never lags the directory. A Vitest drift guard makes the build fail on a stale list, so a shipped VSIX can never carry one.
- Comments: use `//` only, on its own line or after a value. The extension reads presets with a tolerant JSONC parser, but `index.json` is generated by a dependency-free script that is not, and a block comment or a trailing comma in a preset would break `npm run gen:presets` while passing every other check. A Vitest test enforces this on every shipped file. A second one keeps presets to model facts: engine names, server flags, parser names, version floors and container tags do not belong in a preset header or its `meta.notes`, and a third forbids em dashes in both.
- Re-checking part of a preset without re-auditing the whole file keeps `meta.verified` at the last full audit's date and records the partial pass in the header as `Re-checked YYYY-MM-DD: <what was checked>`. `meta.verified` moves only when every field was re-verified.

For the full configuration schema and copy-paste snippets for `bad_words`, `structured_outputs`, `repetition_detection`, `chat_template_kwargs`, and sampling presets, see the [vLLM-Copilot Manual](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/manual.md) and the [Configuration Reference](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/configuration-reference.md).
