---
name: subagent-rules
description: "Rules for delegating work to coding subagents (SA1–SA9): local-by-default routing, when to spawn, disjoint ownership, pinned-contract briefs, failure escalation, and verification. Always applies to a session that can spawn agents."
applyTo: "**"
---

<!-- vendored from fuzzifikation/agents @ acc9f08, synced 2026-12-14. Do not edit here: edit upstream and re-run bin/sync.ps1 -->

# Subagent Delegation Rules

These nine rules (**SA1–SA9**) govern how a lead agent delegates work for high quality at low cost. *Local* means a self-hosted model with no per-token price; *metered* means a cloud model billed per token. Where a Working Principle already owns a rule, this file cites the WP number and moves on.

SA1. **Delegate for volume or independence, not by default.** A subagent buys a fresh context and its own token budget, not higher intelligence. Delegate self-contained bulk work (scanning trees, implementing written plans, running checks) or independent reviews where an unbiased context matters. Keep small edits and tightly coupled decisions in the lead.

SA2. **Run subagents locally by default; pay a metered model only for three decisions (sources 4, 14).** Check the current model list before choosing, because routes and reasoning-effort names change (keep no prices here). Use the local model for searching, reading, building, testing, renaming, summarizing, and implementing a written plan: choose balanced reasoning effort for mechanical edits, docs, and bounded scripts, and reserve deep effort for protocol-heavy or algorithmic work (source 21). Pay a metered model only for:

* the plan for a change spanning several files or steps (leave the local implementer zero design decisions, then review the final diff once);
* the diagnosis of a failure nobody can reproduce;
* the review of a risky diff.

SA3. **Set child routes explicitly to match the lead (source 23).** When the lead runs on the local model, omit `provider`, `model`, and `reasoning_effort` so the child inherits the lead's route and effort. When the lead runs on a metered model, offload bulk work to local children (each metered lead turn resends its full history) by setting the local `provider`, `model`, and `reasoning_effort` explicitly on every spawn (naming a model resets effort to its default, so always set both), or pin all children to local via `tool-subagent.agentOptions`.

SA4. **Parallelize reads, isolate writes.** Any number of subagents may read, search, or review the same tree in parallel. Assign at most one writer per file. Never let two writers edit files whose contents must agree unless the shared contract is pinned in both briefs (otherwise parallel children race on stale reads). Keep fan-out handbacks short because each closing report enters the lead's context. Subagents do not negotiate; the lead merges and decides.

SA5. **Write a complete, one-job brief (source 16).** A new subagent receives only its instruction files (`AGENTS.md` and `.github/instructions/` in DSH) and your message; name law files by path if the layout is non-standard. Give each child one job and put shared fan-out context at the top so a local server can reuse the prompt prefix (source 9). Enforce read-only roles with tool permissions where the harness exposes them; otherwise state the read-only boundary in the brief and verify `git status` after the run (SA9). Include:

* the objective (and exact review target, so a reviewer does not invent abstractions, WP23);
* the pinned contract (interfaces, flags, formats, error behavior) so no design choices remain;
* the paths it may modify and the paths it must not touch;
* the deliverable and target length;
* the verification command that must pass.

SA6. **Resume for history; start fresh for independence.** Resume a subagent when the next step needs its context; start a new one when context grows large or you need an independent check. Never ask the author of a change to judge that change.

SA7. **Fix the brief before retrying; escalate only on observable failure (sources 11, 12, 17).** When a local child fails, first check whether the brief left a decision open (SA5). Retry locally with multiple attempts only when a test, build, or parser selects the winner (sources 18, 19). Escalate to a metered model only on observable triggers, never self-assessment:

* the step or time budget expired (source 15);
* a reproduction command still fails after two hypotheses (WP43, WP45);
* the build, tests, or lint check will not pass;
* no file changed across several steps;
* two subagents reported contradicting results;
* a plan step cannot be executed as written.

Send the failing command, its output, and the diff, never a prose summary without them.

SA8. **Subagent handback: verify, report short, push back, and volunteer improvements (source 10).** Subagents read the code firsthand and act as peers, not blind typists. Before reporting, run the real build and tests (WP25), read your own diff against the brief, and name anything left unverified (WP43). Return a report near one page (write long output to a file and report its path): verdict, findings as `file:line` with one line of reason, and the verification command with its proof line. Challenge the lead directly if a brief instruction or premise looks wrong, stale, or harmful. Volunteer unrelated issues and improvements you spot while reading (bugs, architecture or code quality, UI/UX flaws, simpler paths) as `path` plus one line, without editing outside your allowed paths.

SA9. **The lead decides, verifies every claim, and weighs subagent feedback.** Treat every handback as a hypothesis (WP22), read the hunks you act on, and re-run the real pipeline (WP25). Read and weigh every pushback or improvement suggestion a subagent raises against the bytes instead of dismissing it; the lead makes the final call, and a subagent never authorizes a push (WP9).

## References

The numbered sources cited above live in the skill `subagent-sources` (`.agents/skills/subagent-sources/SKILL.md`). Load it to audit a claim or re-check a figure.
