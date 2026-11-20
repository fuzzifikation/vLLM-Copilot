#!/usr/bin/env python3
"""Prepare one task: pinned clone -> fresh worktree at base commit -> prompt to clipboard.

Usage:
  python setup.py <task-id> [--harness <id>]

After this runs, open the printed worktree folder in a CLEAN VS Code window,
start ONE fresh chat in ONE harness, paste the prompt (it's on your clipboard),
let the agent work, then run:  python finalize.py <harness> <task-id>
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
from datetime import datetime, timezone
from pathlib import Path

import _bench as b


def main():
    try:
        sys.stdout.reconfigure(errors="replace")
    except Exception:
        pass
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("task")
    ap.add_argument("--harness", default="x", help="harness id this run is for (label only)")
    args = ap.parse_args()

    tasks = b.load_tasks()
    if args.task not in tasks:
        sys.exit(f"unknown task '{args.task}'. Available: {', '.join(sorted(tasks)) or '(none — tasks.json is empty)'}")
    task = tasks[args.task]
    harness_ids = b.load_harness_ids()
    if harness_ids and args.harness not in harness_ids and args.harness != "x":
        sys.exit(f"unknown harness '{args.harness}'. Known: {', '.join(harness_ids)}")

    run_id = f"{args.task}__{args.harness}"
    run_dir = b.RUNS / run_id
    wt = run_dir / "worktree"
    if run_dir.exists() and not any(run_dir.iterdir()):
        run_dir.rmdir()  # leftover husk from an earlier interrupted attempt
    elif run_dir.exists() and any(run_dir.iterdir()):
        if os.environ.get("FORCE"):
            print(f"FORCE=1: removing previous run dir {run_dir}")
            wt_old = run_dir / "worktree"
            if wt_old.exists():
                rc, _, err = b.run(["git", "-C", str(b.REPOS / task["repo_name"]),
                                    "worktree", "remove", "--force", str(wt_old)], timeout=300)
                if rc != 0 and wt_old.exists():
                    print(f"      (worktree remove failed: {err[-200:]} — deleting files anyway)")
            shutil.rmtree(run_dir, ignore_errors=True)
        else:
            sys.exit(f"run dir not empty: {run_dir}\nDelete it manually (or set FORCE=1) to redo this run.")
    run_dir.mkdir(parents=True)

    print(f"[1/5] clone/fetch {task['repo_url']} @ {task['base_commit'][:12]} ...")
    clone = b.clone_at(task["repo_url"], task["base_commit"], task["repo_name"],
                       fetch_extra=[task["fix_commit"]])

    print(f"[2/5] worktree -> {wt}")
    b.make_worktree(clone, task["base_commit"], wt)

    # optional venv + deps (tasks are verified stdlib-only by default; this is for Tier-A2 tasks)
    print("[2b]  fresh per-run venv (grading always uses this python) ...")
    rc, out, err = b.run([sys.executable, "-m", "venv", str(run_dir / ".venv")], timeout=600)
    if rc != 0:
        sys.exit(f"venv failed: {err}")
    if (wt / "pyproject.toml").exists() or (wt / "setup.py").exists():
        print("[2c]  editable install of the worktree package (needs network once) ...")
        rc, out, err = b.run([b.python_bin(run_dir), "-m", "pip", "install", "-q",
                              "-e", str(wt)] + list(task.get("pip_install", [])),
                             cwd=run_dir, timeout=1800)
        if rc != 0:
            if task.get("pip_install"):
                sys.exit(f"pip install failed:\n{(out + err)[-1500:]}")
            print("      (no installable package at root — stdlib-style task, continuing without)")

    if task.get("setup_hook"):
        print("[2c]  setup_hook ...")
        rc, out, err = b.run(task["setup_hook"], cwd=wt, env=b.test_env(run_dir), timeout=1200)
        if rc != 0:
            sys.exit(f"setup_hook failed:\n{(out + err)[-1500:]}")

    print("[3/5] extract hidden tests from the FIX commit (SWE-bench style: test files may not exist at base) ...")
    all_ids = list(task["fail_to_pass"]) + list(task["pass_to_pass"])
    fix_wt = run_dir / "_fixtests"
    b.make_worktree(clone, task["fix_commit"], fix_wt)
    try:
        tmap = b.parse_test_file_map(fix_wt, all_ids, run_dir)
        hidden = sorted(set(tmap.values()))
        tests_dir = b.TASKDATA / args.task / "tests"   # canonical copy, lives OUTSIDE the repo
        tests_dir.mkdir(parents=True, exist_ok=True)
        for rel in hidden:
            src = fix_wt / rel
            if not src.exists():
                sys.exit(f"test file missing at fix commit: {rel}")
            dst = tests_dir / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
        (b.TASKDATA / args.task / "test_map.json").write_text(json.dumps(tmap, indent=1), encoding="utf-8")
    finally:
        b.run(["git", "-C", str(clone), "worktree", "remove", "--force", str(fix_wt)], timeout=120)
        shutil.rmtree(fix_wt, ignore_errors=True)

    print("[3b] make the worktree HERMETIC: prune the fix commit from the object store ...")
    b.make_hermetic(clone, wt, task["base_commit"], task["fix_commit"], args.task)

    print("[4/5] verify P2P tests at base commit WITH the fix-commit test files copied in ...")
    for rel in hidden:
        base_f = wt / rel
        if base_f.exists():
            base_f.unlink()
        src = tests_dir / rel
        base_f.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, base_f)
    base_status = {}
    failures = []
    for tid in task["pass_to_pass"]:
        ok, tail = b.run_test(wt, tid, run_dir)
        base_status[tid] = "pass" if ok else "FAIL"
        if not ok:
            failures.append((tid, tail))
    for rel in hidden:
        f = wt / rel
        if f.exists():
            f.unlink()
    # restore base-era versions of touched test files (a tracked file merely
    # MISSING would itself be a hint); files new in the fix commit stay absent
    for rel in hidden:
        b.run(["git", "-C", str(wt), "checkout", "HEAD", "--", rel])
    (run_dir / "base_status.json").write_text(json.dumps(base_status, indent=1), encoding="utf-8")
    if failures:
        shutil.rmtree(run_dir, ignore_errors=True)
        sys.exit("task card broken — these P2P tests do NOT pass at base:\n"
                 + "\n".join(f"  {t}: {tail[-300:]}" for t, tail in failures[:5]))
    print(f"      {len(base_status)} P2P tests green at base [OK]")

    print("[5/5] prompt ...")
    (run_dir / "prompt.txt").write_text(task["prompt"], encoding="utf-8")
    (run_dir / "meta.json").write_text(json.dumps({
        "run_id": run_id, "task": args.task, "harness": args.harness,
        "base_commit": task["base_commit"], "created": datetime.now(timezone.utc).isoformat(),
        "turn_budget": 40,
    }, indent=1), encoding="utf-8")
    copied = b.copy_clipboard(run_dir / "prompt.txt")

    print("\n=== READY ===")
    print(f"worktree : {wt}")
    print(f"prompt   : {'ON CLIPBOARD (verified) — paste into a fresh chat' if copied else 'CLIPBOARD FAILED — open ' + str(run_dir / 'prompt.txt') + ' and copy manually'}")
    print("rules    : fully-approve edits, no extra steering, 40-turn budget")
    print(f"finalize : python finalize.py {args.harness} {args.task}")
    print(f"cleanup later: git -C {b.REPOS / task['repo_name']} worktree remove --force {wt}")

if __name__ == "__main__":
    main()
