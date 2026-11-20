# harness-bench — Copilot harness vs DeepSeek Harness, same local model

A small, Docker-free, SWE-bench-style suite for comparing **agent harnesses** while
pinning the **model**. Both harnesses talk to the *same* local OpenAI-compatible
endpoint (your Qwen server), run the *same* bug-fix tasks against *the same* repo
commits, and are scored by *hidden* tests using the SWE-bench methodology:

- **fail_to_pass (F2P):** tests that fail at the base commit and pass after the fix.
- **pass_to_pass (P2P):** regression tests that must keep passing.
- A task counts as **resolved** only if all F2P **and** all P2P pass.

Tasks are bug fixes mined from real GitHub issues (see `tasks/curation-report.json`
for provenance). Hidden test files are extracted from the **fix commit** (SWE-bench
style — the fail-to-pass tests usually don't exist at the base commit), stored
**outside** the worktree, and copied in only at grading, so the agent never sees
them. Setup re-verifies on this box that P2P stays green at base with those same
test files copied in.

## Harnesses under test

| id | what runs | how |
|---|---|---|
| `copilot` | VS Code **Copilot harness** (Agent Host) via the vLLM-Copilot BYOK bridge | Chat / Agents window, pick the vLLM-Copilot Qwen model |
| `dsh` | **DeepSeek Harness** agent loop over the same local model | Built-in DSH in the editor (or `dsh --profile web` / headless as fallback) |

See `harnesses.json`. A third row (`local`, the deprecated VS Code *Local harness*)
can be added later while it still exists.

## Workflow (interactive, per task × harness)

```powershell
cd G:\vLLM-Copilot\bench
python setup.py <task-id>            # fresh worktree at DATA + prompt copied to clipboard
# → open the printed worktree folder (under <DATA>\runs\...) in a CLEAN VS Code window
# → start a NEW chat in ONE harness, paste the prompt, let it work to the end
# → stop when the agent declares done (or after the 40-turn budget)
python finalize.py <harness-id> <task-id>   # copies hidden tests in, grades, saves model patch
python report.py                     # leaderboard once every cell is filled
```

Both harnesses work in the same prepared folder, one after the other — always
`setup.py` again before switching harnesses so each starts from the pristine
base commit.

## Fairness protocol (read before every run)

The model pin lives in `harnesses.json` (`model_pin`): same model entry, same
mode (xhigh), same output-length rung, **personality Default**, no MCP — both
sides already share the extension's request pipeline, so these five knobs are
the whole fairness surface.

1. One fresh chat/session per task. Never continue a previous task's session.
2. The prompt comes verbatim from the task card (it's on your clipboard). Add nothing.
3. **Check the folder before pasting**: the VS Code title bar must end with the
   exact cell id printed by setup, e.g. `markdown-...-mixed-chars__dsh`.
   CLOSE all windows of previous cells first (stale windows caused a real
   wrong-folder run on 2026-11-15 — logged as trial, redone).
4. **Full access / auto-approve on both sides** (see `access` in harnesses.json):
   DSH session at full-access permission mode; Copilot cell with auto-approve for
   terminal+edits. Never mix levels across harnesses — that would measure
   permissions, not harnesses.
4. Turn budget 40 user-visible agent turns per task; wall clock unlimited (local CPU is slow).
5. Don't steer: no extra messages beyond the initial prompt. If you must intervene,
   mark the run `invalid` in `results/results.jsonl` (or note it here) and rerun later.
6. Close other extensions/profiles that inject context; no MCP servers on either side.
7. Don't let a harness see `bench/` (the worktree is standalone — that's why `setup.py`
   copies the prompt out).
8. Keep the pin stable between harnesses — don't restart the model server mid-task.
9. Don't chat with other agents (including the bench-setup session) while a run is
   live: the local model is the shared, slow resource — extra traffic skews wall time.
10. Record secondary metrics honestly (turns, wall time) in `finalize.py --notes`.
11. Order effects: alternate harness order across tasks (t1: copilot→dsh, t2: dsh→copilot…).

## Layout

```
G:\vLLM-Copilot\bench\        ← CODE + task cards only (tracked by the extension repo)
  README.md PLAN.md harnesses.json setup.py finalize.py report.py _bench.py
  tasks/tasks.json            task definitions (what setup/finalize consume)
  tasks/curation-report.json  provenance + verification notes for every task

<DATA>\        ← ALL DATA, deliberately OUTSIDE this repo. Opaque, unguessable,
                  hidden folder — the exact path is defined once in `_bench.py`
                  (`BENCH_DATA` env overrides). NEVER put it in agent prompts.
  repos/<name>/               pinned clones (shared object store; pruned at setup)
  tasks/<task-id>/tests/      canonical hidden test files (from the fix commit)
  runs/<task>__<harness>/     one folder per cell: worktree, venv, meta, model.patch
  results/results.jsonl       one JSON line per graded run
  curation/                   curator scratch clones — NEVER open near a run
```

`repos`, `runs`, `tasks/<id>/` (data side) hold third-party code and hidden tests —
they live outside the extension repo so an agent window on a worktree can neither
dirty the project nor stumble into solutions on disk.

## Isolation & anti-cheat (how a run can't see the fix)

- **The worktree is a sealed git repo**: after the hidden tests are extracted,
  setup pins the base commit on a branch and runs `git gc --prune=now`, physically
  deleting the fix commit and everything newer. From inside the worktree:
  `git show <fix>` → `fatal: bad object`; the only ref is `benchbase/<task>`.
  Everything older stays — reading history is legitimate developer behavior,
  and base-era history is what the real reporter had too.
- **No `D deleted` artifacts**: base-era test files keep their original base
  content during a run; a "missing test file" hint is itself sealed.
- **Hidden tests** live at `<DATA>\tasks\<id>\tests\` — outside
  every worktree; copied in only while grading.
- **Leak guard**: setup *aborts* if the fix commit is still reachable from the
  clone or the worktree after pruning. Rehearsals prove it before real cells.
- **Your repo stays clean**: agents never run inside `G:\vLLM-Copilot` at all.
- Residual risk: a model that *invents* an absolute path could browse the data
  root — mitigated by its opaque/hidden location (not in any agent-facing text),
  running cells in a dedicated clean VS Code window/profile, opening ONLY the
  worktree folder, and self-contained prompts. Also intrinsic: the upstream fix
  is PUBLIC on GitHub; a web-capable agent could find it there — that is normal
  developer behavior we measure, not an oracle leak. No in-machine setup is
  airtight against a determined disk wanderer — this one is airtight against
  everything reachable from the task itself.
- Stronger isolation if ever wanted: second Windows account with ACLs (real
  containment, painful UX) or a dedicated VM/Linux box. Not needed for the pilot.

### Windows tip (when driving from the DSH agent)

Inside the agent sandbox, piping a native command's output (`python x.py | Select-Object`)
fails on a named-pipe restriction. Redirect to a file instead:
`cmd /c "python setup.py <task> > out.txt 2>&1"` and read `out.txt`. In your own
terminal, plain `python setup.py <task>` works normally.

## Caveats

- The **Copilot harness is required to be signed in** even for BYOK models
  (microsoft/vscode#345315), so a Copilot account is needed for that side even
  though the model runs locally and no prompt content goes to GitHub.
- BYOK on the Agent Host is experimental and caps tools at 128
  (microsoft/vscode#347351); that cap is itself a harness property you're measuring.
- Python 3.14: every task is verified here directly. Stdlib-`unittest`-only tasks
  need nothing; tasks whose package uses a `src/` layout get an editable install of
  the worktree into a per-run `.venv` (`pip install -e <worktree>` — needs network
  once per run for build deps; grading then always uses that venv).
- Editable installs may leave untracked `*.egg-info`/build dirs in the worktree;
  `finalize.py` lists them as flags — they are ours, not the agent's.
