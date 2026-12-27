# AI Assistant Instructions

<!-- agents:begin @ 6fed91e, synced 2026-12-20. Managed by bin/sync; do not edit inside this block -->
Law carries handles, so a number never needs a filename: **WP** working principles, **TS** prose style, **TG** tooling traps, **SA** subagent rules. One number, one rule, wherever it sits. Read the file before the step it governs, and open the files marked ALWAYS before the first step, because their step is every step:

* `.github/instructions/working-principles.instructions.md` ALWAYS: WP1–WP48 except WP13–WP19 and WP43–WP46. Workflow, git and push discipline (WP9), review governance, verification, simplicity, knowledge placement, vendoring order, non-coding consent (WP47), and external side-effect / untrusted-input boundaries (WP48).
* `.github/instructions/releases.instructions.md`: WP13–WP19, versions, releases, changelog epistemology. Before a version bump or a `Fixed` entry.
* `.github/instructions/text-style.instructions.md`: TS1–TS28, prose law for anything a human reads.
* `.github/instructions/tooling-gotchas.instructions.md` ALWAYS: TG1–TG10, tools that report success falsely in shells, file edits, and git. `.github/instructions/code-gotchas.instructions.md` holds TG11–TG24 (TG19, TG21 retired) and attaches to code, config, script, and CI files.
* `.github/instructions/subagent-rules.instructions.md` ALWAYS: SA1–SA9, routing, briefs, file ownership, handback.

Three skills load on demand from `.agents/skills/<name>/SKILL.md` (plain files any host can read and skill-aware hosts index): `prose-style` holds the audit greps, machine-sign catalog, worked fixes, and sources for TS1–TS28; `bug-diagnosis` holds WP43–WP46 for hard bugs, flaky failures, or performance regressions; `static-review` runs deterministic compiler, linter, dead-code, and CVE checks across Node/TS/JS, Rust, and C++ (use `Structural Review` instead when auditing function-level call-graph rent, placement, and wiring).

**No rule text lives in this block, and none goes back in.** It used to restate SA2/SA3 and WP9, which the ALWAYS files state in full, so every session that loads a rule and its summary reads it twice and pays for the repeat in attention and tokens; worse, a summary kept by hand beside the law it summarizes is a copy that goes stale the release the law moves, and a stale rule reads like a live one. The pointer is the contract: this block names the handles and the files, and the file a handle resolves to is the only place its rules are written.
<!-- agents:end -->

> The block above is vendored general law: `fuzzifikation/agents`, refreshed with
> `G:\agents\bin\sync.ps1 -Agents G:\vLLM-Copilot`. **Everything below is
> this project only.**

---

## This Repository: vLLM-Copilot

### Scope law (owner ruling 2026-10-08, merged scope 2026-11-14): one product, two interfaces

This repository is vLLM-Copilot: vLLM (and OpenRouter) models inside GitHub Copilot in VS Code, kept working while upstream moves the floor under us, plus, on the user's request, the DeepSeek Harness running those same models in VS Code or in an editor with no Copilot at all. One product, one registry, one core, two optional interfaces.

- **This is the test for every proposal:** does it make *Copilot with a vLLM server* better or keep it working, or does it make *the harness on that same registry* better or keep it working? If neither sentence completes, the idea belongs to another product; the Unified Mixers gateway (`unifiedmixers/gateway`) has its own repo, ledger, and plan.
- **The harness is a feature, not a second product (owner ruling 2026-11-14).** It is dormant until the user installs it, it has no model registry of its own, and it has no listing of its own: the separate `dsh-bridge` extension is retired, with no compatibility layer, no settings migration and no revival. `docs/` holds this product's documents, the harness law (`docs/harness.md`) among them.
- **The host-neutral core layout stays** because it earns its rent twice inside this mission: the Copilot request path and the harness adapter both run on it, and `npm run core:proof` certifies a plain Node consumer. Nothing else may consume it by default.
- When Microsoft reshapes Copilot again, the response lives here: provider facts get re-verified, the picker policy adapts, the wire format holds. Surviving Copilot churn is the mission, not a side effect. The harness is the answer to the same churn, so it is not a throwaway.

### Version Compatibility
- **Only support newest versions.** Don't add workarounds for old versions unless explicitly requested. This goes for vLLM, VS Code, Copilot.
- Always use the latest version of any library or framework unless the user specifies otherwise. However, this version must be supported by Copilot, VS Code and vLLM.

### Standing Review Rulings (owner-decided - do not re-propose)
- The >50K floor on configured `contextWindow` (`isValidContextWindow`) is intentional: distrust user guesses below Copilot's usable headroom. The asymmetry with server-reported windows (>0) was ruled WAD by the owner (2026-09-10).
- `detectServerType` aux probes (LM Studio/Ollama): hard errors (403/405/5xx) abort ONLY when no `/v1/models` candidate exists; with a candidate they fall through to the vllm gateway classification.
- `listServerModels` shares the layer-1 list memo with the resolvers; Test & Refresh clears both memo layers at pass START for live truth. The ≤5s staleness for the Model Settings badge consumer is owner-accepted - do not add a bypass.
- **Picker offline policy (owner ruling 2026-10-03):** unavailable/unloaded/missing-window models are SKIPPED from the picker, not shown as OFFLINE rows - offline means non-existent until the recovery probe republishes them through the provider change event. Any earlier "keep unreachable models as OFFLINE rows" wording was pre-ruling guidance and is void.
- **Do not shadow upstream without evidence (owner ruling 2026-12-22):** defer to upstream limits, defaults, and parameters unless concrete evidence shows they fail our use; every local override owes a reason and a test. This covers Copilot/VS Code as well as DSH: we build on upstream `@deepseek-ai/dsh` as shipped and do not patch or shim it here. The deliberate DSH carve-outs are privacy disables, our tool/instruction/persona mounts, the Chat DeepSeek-identity/`complete: true` safeguard, the one-time default-model bootstrap, the `subagent-model-selection-settings` default-ON row, the `auxiliary-model` empty candidate list (upstream's shipped candidates name providers `PRIVACY_ROWS` forces off, so those pairs can never resolve here), and the `welcomeNoticeVersion` ack (re-verify on pin bumps).

### Key Storage
- All keys (vLLM API and HTTP headers) sit in plain text in the user's settings, by owner decision. Do not report it as a finding, and do not "fix" it by moving keys to `context.secrets`: that reversal was deliberate. A compromised laptop hands over either store, so secret storage buys only screenshot safety and plaintext stays. Keys may still be redacted from user-visible logs and diagnostics.
- Keys belong nowhere else and never in the codebase. Find keys or server hostnames in tracked files: stop, inform the user vehemently. User settings are not the codebase. `npm run check:leaks` is the machine that enforces this on every tracked file (and the first step of `npm run build`); a documented public site belongs in its `ALLOWED_HOSTS`, in the same commit that names it.


## Where the rest of the law lives

`AGENTS.md` carries only what binds every session: scope, owner rulings, key storage. Everything else loads by glob the moment a session touches the code it governs (`.github/instructions/*.instructions.md`, read by Copilot and by this extension's own harness adapter), or waits in `docs/` for whoever wants the argument rather than the rule.

| Working on | Loads |
|---|---|
| Any code in `src/`, `dsh/`, `test/`: layout, import direction, test placement | `.github/instructions/architecture.instructions.md` |
| Anything in `src/`: the burn list of shapes already tried here | `.github/instructions/anti-patterns.instructions.md` |
| The harness, `dsh/`, its rails | `.github/instructions/harness-rules.instructions.md`; law `docs/harness.md`, surface spec `docs/harness-ui.md` |
| Build config, compiler flags, test commands, the TS pin | `.github/instructions/build-and-test.instructions.md` |
| `src/vscode/**` and the webviews | `.github/instructions/vscode-conventions.instructions.md` |
| `CHANGELOG.md`, `docs/code-review.md` | `.github/instructions/changelog-and-ledger.instructions.md` |
| Provider path, Agent Host BYOK, the Agents-window gate, 1.146 to 1.150 behaviour | `.github/instructions/vsc-api-facts.instructions.md`; the user-facing detail and the dated release archaeology live in `docs/agents-window.md` |
| A structural or over-engineering review | `docs/complexity-audit.md`: method, doctrine, rent law, waived lists, settled rulings. Read it before running a review, it is the single repo-side source. Findings themselves live in `docs/code-review.md` |
| Product behaviour and settings for humans | `docs/manual.md`, `docs/configuration-reference.md` |

Three findings this repo keeps re-filing are named here only as names, so a session knows to go read them: the registry rule and the config-cache rule in `.github/instructions/architecture.instructions.md`, and WP25 in `.github/instructions/build-and-test.instructions.md`. Those files load the moment a session touches the code they govern, which is the only session that can violate them. No rule text of theirs is repeated here, for the reason the vendored block above gives.

## Field-tested facts that stay loaded

- **Subagents bill unless the call names the model (measured in this repository's own usage table, 2026-12-10).** One `task` call with `model` unset ran 106 requests on `claude-sonnet-5.5` at `request_multiplier = 1` (11.07M input tokens) inside a session whose own model was our `Qwen/Qwen3.8-Flash-Next` at multiplier `0`. The same call with the model named ran one subagent on that local model at multiplier `0`. In a BYOK session, name the local model in every subagent call, because the runtime default reaches for a metered SKU. Same disease as microsoft/vscode#333802, whose catalog omits bridged BYOK models.
- **The Local harness is deprecated as of VS Code 1.146 and removed February 2027**, so the normal request path reaches us as an Agent Host BYOK backend by design: picker, tool and metadata quirks there belong to that bridge, not to our transport. Sourcing: the routing and BYOK bullets in the file above.

## Vendored review tooling and skills
- The review persona is the language-agnostic `Structural Review` agent, **vendored into this repo** at `.github/agents/structural-review.agent.md` with its tooling beside it in `.github/agents/structural-review-assets/` (upstream: `fuzzifikation/agents`; re-sync with `G:\agents\bin\sync.ps1 -Agents <repo>`). Owner ruling 2026-09-27 reverses the earlier user-level-install stance: a repo-scope copy is found in local, WSL and SSH windows alike, because workspace customizations are read from the workspace host. Repo-specific tooling and rulings live in this file and in `docs/complexity-audit.md`, which that agent's tooling probe picks up.
- **The skills ride every sync, `-Agents` or not.** `G:\agents\bin\sync.ps1` lands the skills under `.agents/skills/` (`prose-style`, `bug-diagnosis`, `static-review`) on every run; only the agents under `.github/agents/` need `-Agents`. All stamped with their upstream commit. None of it ships to users: `.vscodeignore` keeps `.agents/` out of the VSIX beside `.github/`, and `test/packageStaging.test.ts` fails on any new top-level payload folder.
