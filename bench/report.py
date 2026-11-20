#!/usr/bin/env python3
"""Leaderboard: python report.py  -> prints + writes results/report.md"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import _bench as b

REPORT = b.BENCH / "results" / "report.md"


def main():
    try:
        sys.stdout.reconfigure(errors="replace")
    except Exception:
        pass
    if not b.RESULTS.exists():
        sys.exit(f"no results yet: {b.RESULTS}")
    rows = [json.loads(l) for l in b.RESULTS.read_text(encoding="utf-8").splitlines() if l.strip()]
    rows = [r for r in rows if r.get("harness") != "rehearsal"]  # grader self-tests, not harness runs
    rows = [r for r in rows if not r.get("invalid")]             # voided by protocol violations
    if not rows:
        sys.exit("results.jsonl is empty")

    harnesses = sorted({r["harness"] for r in rows})
    tasks = sorted({r["task"] for r in rows})
    # latest row per (harness, task) wins
    latest = {}
    for r in rows:
        latest[(r["harness"], r["task"])] = r

    lines = ["# Harness bench report", ""]
    header = "| task | " + " | ".join(harnesses) + " |"
    lines += [header, "|" + "---|" * (len(harnesses) + 1)]
    for t in tasks:
        cells = []
        for h in harnesses:
            r = latest.get((h, t))
            if r is None:
                cells.append("—")
            else:
                cells.append(f"{'✅' if r['resolved'] else '❌'} F2P {r['f2p_pass']}/{r['f2p_total']} · P2P {r['p2p_pass']}/{r['p2p_total']}")
        lines.append(f"| {t} | " + " | ".join(cells) + " |")
    lines.append("")
    lines.append("| harness | resolved | tasks |")
    lines.append("|---|---|---|")
    for h in harnesses:
        rs = [latest[(h, t)] for t in tasks if (h, t) in latest]
        ok = sum(1 for r in rs if r["resolved"])
        lines.append(f"| {h} | {ok} | {len(rs)} |")

    warns = [r for r in latest.values() if r.get("model_committed") or r.get("untracked_files")]
    if warns:
        lines += ["", "## Flags (review before trusting these runs)", ""]
        for r in warns:
            flags = []
            if r.get("model_committed"):
                flags.append("agent committed")
            if r.get("untracked_files"):
                flags.append(f"{len(r['untracked_files'])} untracked")
            lines.append(f"- `{r['run_id']}`: {', '.join(flags)}")

    md = "\n".join(lines) + "\n"
    REPORT.parent.mkdir(parents=True, exist_ok=True)
    REPORT.write_text(md, encoding="utf-8")
    print(md)
    print(f"(written to {REPORT})")


if __name__ == "__main__":
    main()
