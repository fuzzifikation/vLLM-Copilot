#!/usr/bin/env python3
"""Grade one finished run: copy hidden tests in, run F2P+P2P, save model patch, log result.

Usage:
  python finalize.py <harness-id> <task-id> [--notes "..."] [--keep-tests]

Run this while the worktree still holds the agent's changes (do NOT commit them;
the model patch is captured as `git diff`).
"""
from __future__ import annotations

import argparse
import json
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
    ap.add_argument("harness")
    ap.add_argument("task")
    ap.add_argument("--notes", default="")
    ap.add_argument("--run", default="",
                    help="explicit run_id if the run dir label differs from task__harness")
    ap.add_argument("--keep-tests", action="store_true",
                    help="leave graded test files in the worktree for debugging")
    args = ap.parse_args()

    tasks = b.load_tasks()
    if args.task not in tasks:
        sys.exit(f"unknown task '{args.task}'. Available: {', '.join(sorted(tasks))}")
    harness_ids = b.load_harness_ids()
    if harness_ids and args.harness not in harness_ids and args.harness != "x":
        sys.exit(f"unknown harness '{args.harness}'. Known: {', '.join(harness_ids)}")
    task = tasks[args.task]

    run_id = args.run or f"{args.task}__{args.harness}"
    run_dir = b.RUNS / run_id
    wt = run_dir / "worktree"
    if not wt.exists():
        sys.exit(f"no worktree at {wt} — run setup.py first")
    meta = json.loads((run_dir / "meta.json").read_text(encoding="utf-8")) if (run_dir / "meta.json").exists() else {}

    rc, head, _ = b.run(["git", "-C", str(wt), "rev-parse", "HEAD"])
    base = meta.get("base_commit") or task["base_commit"]
    committed = rc == 0 and head.strip() != base
    rc, status, _ = b.run(["git", "-C", str(wt), "status", "--porcelain"])

    # 1) restore hidden test files (canonical fix-commit versions, stored outside
    # the worktree; also reverts any agent tampering)
    tdir = b.TASKDATA / args.task
    tmap = json.loads((tdir / "test_map.json").read_text(encoding="utf-8"))
    for rel in sorted(set(tmap.values())):
        src = tdir / "tests" / rel
        dst = wt / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, dst)

    # 2) grade
    f2p, p2p = {}, {}
    for tid in task["fail_to_pass"]:
        ok, tail = b.run_test(wt, tid, run_dir)
        f2p[tid] = "pass" if ok else "fail"
        if not ok:
            print(f"  F2P FAIL {tid}\n    {tail.strip()[-400:]}")
    for tid in task["pass_to_pass"]:
        ok, tail = b.run_test(wt, tid, run_dir)
        p2p[tid] = "pass" if ok else "fail"
        if not ok:
            print(f"  P2P REGRESSION {tid}\n    {tail.strip()[-400:]}")

    # 3) put hidden test copies back to base state, then capture the model patch
    if not args.keep_tests:
        for rel in sorted(set(tmap.values())):
            f = wt / rel
            if f.exists():
                f.unlink()
            b.run(["git", "-C", str(wt), "checkout", "HEAD", "--", rel])  # restore base version if tracked
    rc, diff, err = b.run(["git", "-C", str(wt), "diff", "HEAD"], timeout=300)
    patch_path = None
    if diff.strip():
        patch_path = str(run_dir / "model.patch")
        Path(patch_path).write_text(diff, encoding="utf-8")

    untracked = [ln for ln in status.splitlines() if ln.startswith("??")]
    resolved = all(v == "pass" for v in f2p.values()) and all(v == "pass" for v in p2p.values())

    # integrity: the fix commit must STILL be unreachable (a run that re-fetched
    # it — network escape — shows up here and marks the result suspect)
    compromised = False
    rc2, _, _ = b.run(["git", "-C", str(wt), "show", "--quiet", task["fix_commit"]])
    if rc2 == 0:
        compromised = True
        print("!! INTEGRITY: fix commit reachable again — this run re-fetched public")
        print("   history (or the seal broke). Treat the result as COMPROMISED.")

    row = {
        "ts": datetime.now(timezone.utc).isoformat(),
        "run_id": run_id, "harness": args.harness, "task": args.task,
        "f2p": f2p, "p2p": p2p,
        "f2p_pass": sum(v == "pass" for v in f2p.values()), "f2p_total": len(f2p),
        "p2p_pass": sum(v == "pass" for v in p2p.values()), "p2p_total": len(p2p),
        "resolved": resolved,
        "model_committed": committed,
        "integrity_ok": not compromised,
        "untracked_files": untracked[:20],
        "patch": patch_path,
        "notes": args.notes,
    }
    b.results_append(row)

    print(f"\n=== {run_id}: {'RESOLVED [OK]' if resolved else 'NOT RESOLVED [FAIL]'} ===")
    print(f"F2P {row['f2p_pass']}/{row['f2p_total']}   P2P {row['p2p_pass']}/{row['p2p_total']}")
    if patch_path:
        print(f"model patch: {patch_path}")
    if committed:
        print("note: the agent left COMMITS — inspect before reusing this worktree (harness committed on your behalf).")
    if untracked:
        print(f"note: {len(untracked)} untracked file(s) not part of the diff patch: {untracked[:5]}")
    print(f"logged: {b.RESULTS}")
    print(f"clean up when done:  git -C {b.REPOS / task['repo_name']} worktree remove --force {wt}")
    print("   (if VS Code holds the folder, just 'Close Folder' here in that window)")
    sys.exit(0 if resolved else 1)


if __name__ == "__main__":
    main()
