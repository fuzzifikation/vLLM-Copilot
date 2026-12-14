---
name: bug-diagnosis
description: "Load before theorising about a hard bug, a failure nobody can reproduce, a flaky test, or a performance regression. Holds WP43–WP46: build one command that goes red on this bug first, reproduce then minimise one cut at a time, rank falsifiable hypotheses and change one variable, then lock the fix with a regression test or name the missing seam."
---

<!-- vendored from fuzzifikation/agents @ 08c5c38, synced 2026-12-14. Do not edit here: edit upstream and re-run bin/sync -->

# Bug Diagnosis: WP43–WP46

Operating law for a bug whose cause is not already in hand. WP5 owns the case where you can already point at the cause: fix it, no ceremony here. Order of operations, then the rules that own each step.

1. Build the red-capable loop (WP43). Run it. No theory before it exists.
2. Reproduce the reported symptom, then minimise (WP44).
3. Write 3–5 falsifiable hypotheses, then probe one variable at a time (WP45).
4. Lock the fix in a regression test, or raise the missing seam as a live issue (WP46).

WP43. **No theory before a red-capable loop.** For a hard bug or a performance regression (a cause you can already point at needs no ceremony, per WP5), build **one command** that goes red on *this* bug and green once fixed, and run it before theorising: a test at the deepest honest seam, a script against a live server, a captured request or payload replayed in isolation, a `git bisect run` harness, or a differential old-versus-new run. It must be deterministic, seconds-fast and agent-runnable. Reading code to assemble a theory before that command exists is the failure this rule exists to prevent. When no loop can be built, say so, list what you tried, and ask for what is missing (environment access, a captured artifact such as a log dump or HAR, permission to add temporary instrumentation) instead of guessing.

WP44. **Reproduce, then minimise.** The loop must go red on the symptom the *reporter* described, not on a nearby failure. Then cut inputs, callers, config, data and steps **one at a time**, re-running after each cut, until every remaining element is load-bearing (the shrunk repro is the smaller suspect list and the later regression test). A flaky bug earns no exemption: raise the reproduction rate until it is debuggable, by looping the trigger, adding stress or parallelising it. A performance regression gets a measurement baseline first and bisection second; logs are the wrong instrument.

WP45. **Rank hypotheses and change one variable at a time.** Write 3–5 hypotheses before testing any, because a single one anchors on the first plausible idea. Each states a falsifiable prediction (`if <cause>, then <change Y> makes the bug vanish`, or `<change Z> makes it worse`), and one probe answers one prediction. Prefer a debugger or a breakpoint to ten log lines, and never log everything and grep. Tag temporary logs with a unique prefix so cleanup is one grep.

WP46. **Lock the fix, or name the missing seam.** Turn the minimal repro into the regression test (WP27's tripwire) before applying the fix, and only where the test exercises the real call pattern; a seam too shallow to reproduce the chain that triggered the bug buys false confidence. Where no honest seam exists, the missing seam is itself the finding: raise it as a live structural issue (WP20's ledger), because the architecture is preventing the bug from being locked down. Then re-run the original un-minimised loop to green, remove the instrumentation, delete the throwaway harness, and name the winning hypothesis in the commit message so the next debugger inherits the cause instead of the patch.

When you were asked only to analyse or review a bug (not to edit code), WP47 applies: ask before writing a throwaway repro script or adding instrumentation, and if consent is refused, state what stayed unverified. When you were asked to fix the bug, build the red-capable loop directly and delete any throwaway harness once the regression test locks the fix.
