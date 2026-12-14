# Plan - Harness Bench: Copilot harness vs DeepSeek Harness (same local Qwen)

Status: **approved 2026-11-15 - OS decision: A (Windows-native)** · Owner: you · Operator: the DSH session in this window Companion files: [README.md](./README.md) (protocol), [harnesses.json](./harnesses.json) (recipes + model pin)

## 1. Objective

Measure whether the **agent harness** changes outcomes when the **model is held constant**: same Qwen3.8-Flash-Next entry, same request pipeline (vLLM-Copilot), two harnesses (VS Code **Copilot harness** via BYOK bridge vs **DSH** panel), run by a human exactly as they'd use them day to day.

Success = a small leaderboard: resolved rate per harness, with turns / wall-time / tokens as secondary metrics, plus honest notes on *how* each harness failed.

## 2. Benchmark design (SWE-bench methodology, Docker-free)

- Tasks: real bug-fixes mined from public repos (issue → fix-commit chain, provenance kept).
- Each cell runs in a fresh `git worktree` at the **base commit** (pre-fix).
- The agent sees only a user-style prompt (clipboard). Test files are **hidden**
  (stored outside the worktree, copied in only at grading → no test leakage).
- Grading: **fail-to-pass** (the fix tests) + **pass-to-pass** (regression guard).
  A task counts *resolved* only if both sets are fully green.
- Runner: `setup.py` / `finalize.py` / `report.py` (done, sandbox-tested).

## 3. Decision - OS for the benchmark: Windows vs Linux ⚖

Constraint that drives everything: **both harnesses must run in the same Windows VS Code window that hosts your model picker.** The DSH adapter is fed by the extension's snapshot inside *this* extension host, and the Copilot harness uses the BYOK bridge from *this* workbench - both are documented as experimental, and BYOK on remote/unsupported session types is already flagged upstream (microsoft/vscode#325738). A WSL/remote workspace gambles the Copilot side and puts both harnesses on slow UNC file I/O with CRLF traps.

| option | what it means | verdict |
|---|---|---|
| **A. Windows-native (both harnesses, grading too)** | Agents edit `G:\...` worktrees; tasks curated + *verified on this exact box*; the measured condition is "harness on Windows" | ✅ **recommended**: zero new infra, fully interactive, identical environment for both sides - internally fair |
| B. Windows agent work + Linux cross-check | Same as A, plus a second box/VM re-grades each saved model patch inside Linux | ➕ optional extra rigor; only if you have a spare Linux machine; grading is cheap (tests only) |
| C. WSL2 as the workspace OS | Worktrees in `\\wsl.localhost\...` | ⚠️ only after a spike: BYOK behavior in such windows is unverified, file I/O is slow, CRLF/path noise adds harness-independent noise you don't want |
| D. Docker/Linux for *this* bench | - | ❌ no Docker installed; not needed - Docker exists to ship pre-baked task envs, and our curated stdlib-only tasks don't need them |

**Consequences of A (accepted knowingly):** results describe Windows-condition harness use; OS-portable bug traps are filtered out at curation (the curator already runs every F2P/P2P on this box); a Windows-only "fix" still resolves - that's the user's reality here.

**Separate question - where the model server runs:** already decided by reality:
wherever the picker's server lives (this PC). Rule: no other model traffic while a cell runs - including chats with me.

## 3b. Isolation & anti-cheat (added after review, verified by rehearsal)

- All mutable data lives in an **opaque hidden data root outside the extension
  repo** (path defined only in `_bench.py`; never quoted in agent-facing text); agents never touch `G:\vLLM-Copilot`.
- Each cell's worktree is a **sealed git repo**: fix commit and everything newer
  are garbage-collected after hidden-test extraction (base pinned on a branch); setup aborts if the fix remains reachable ("leak guard"), and base-era test files keep their base content so no missing-file hints leak.
- Residual (documented, not fixable in-machine): a model inventing absolute
  paths could browse the data root → cells run in a dedicated clean VS Code window with ONLY the worktree opened.

## 4. Run procedure (per task, alternating order)


1. `python setup.py <task>` → worktree + prompt on clipboard (P2P sanity-checked at base)
2. Copilot cell: clean VS Code window on the worktree → new chat → pinned model/mode → paste → hands-off until done (≤40 turns) → `python finalize.py copilot <task> --notes "turns, minutes"`
3. `python setup.py <task>` again (pristine) → DSH cell → `finalize.py dsh ...`
4. Model server untouched; personality Default; no MCP; no steering (protocol in README)

## 5. Metrics & analysis

- **Primary:** resolved rate (all-F2P-and-P2P green), per harness.
- **Secondary:** agent turns, wall-clock minutes, token totals (extension usage), first-error class (didn't find file / wrong fix / broke regression / never ran tests).
- Given temp=1.0 and small n: expect variance → pilot **2 tasks × 2 harnesses × 2 repeats** first; scale to the full curated set only if the pilot behaves.
- Report: leaderboard + per-cell flags (`finalize.py` records committed/untracked anomalies; `report.py` renders them).

## 6. Milestones

| # | milestone | state | gate |
|---|---|---|---|
| M0 | You approve this plan + OS choice | ✅ done 2026-11-15 (A: Windows-native) | your go |
| M1 | Task curation verified | ✅ done - 6 tasks (5 Python-Markdown, 1 cachetools), 165 per-id checks on this box, 0 mismatches | every task F2P-fails and P2P-passes *here* |
| M2 | Rehearsal: apply the *known fix commit* as if it were the agent's patch → grader must say RESOLVED | ✅ done 2026-11-15 - patched run RESOLVED (F2P 1/1, P2P 12/12); unpatched control NOT RESOLVED with the exact issue symptom; markdown (root-package) and cachetools (src-layout + venv) paths both proven | both green, else grader is broken |
| M3 | Pilot: 2 tasks × 2 harnesses × 2 repeats (8 cells) | one evening of yours | no protocol surprises; UX + clipboard + grading flow works |
| M4 | Full set (4–6 tasks × 2 harnesses) | 1–2 evenings | - |
| M5 | `report.py` leaderboard + findings writeup | same day | - |
| M6 (later, optional) | Real SWE-bench Verified subset on a Docker/Linux box, headless `dsh` vs Copilot **coding agent** | future | only if you want externally comparable numbers |

## 7. Risks & mitigations

- **Small local model fails everything** → still a result (harness can't rescue a weak model); pilot reveals floor effects early; swap in a bigger served model later, the pipeline is model-agnostic.
- **BYOK bridge instability** (experimental, 128-tool cap, sign-in push) → these are *findings about the Copilot harness*, recorded, not worked around mid-run.
- **You chatting during a run** skews the shared model → protocol rule "Don't chat with other agents".
- **Curation contamination** (model knows a famous repo) → prefer obscure repos/commits; provenance is recorded so suspiciously-easy solves can be inspected.
- **Time**: local inference is the bottleneck; turn budget 40, no wall limit; if a cell burns >90 min, note it and stop - "timeout" is a legitimate outcome.
