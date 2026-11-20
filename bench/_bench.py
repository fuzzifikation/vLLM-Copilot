"""Shared helpers for the harness-bench scripts (stdlib only)."""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

BENCH = Path(__file__).resolve().parent
# All mutable/third-party data lives OUTSIDE the extension repo on purpose:
# the agent's window must never find task clones, hidden tests or fix commits
# anywhere under the workspace it is working in. The name is deliberately
# opaque and the folder hidden — deterrence vs a full-access agent that
# enumerates drives (enforcement for the task itself is the sealed git store).
# Override with BENCH_DATA. NEVER reference this path in agent-facing prompts.
DATA = Path(os.environ.get("BENCH_DATA", r"G:\.gha-bench-7f2a91c4"))
REPOS = DATA / "repos"
RUNS = DATA / "runs"
TASKS = BENCH / "tasks" / "tasks.json"
TASKDATA = DATA / "tasks"
HARNESSES = BENCH / "harnesses.json"
RESULTS = DATA / "results" / "results.jsonl"


def jload(p: Path):
    return json.loads(Path(p).read_text(encoding="utf-8"))


def load_tasks() -> dict:
    data = jload(TASKS)
    return {t["id"]: t for t in data.get("tasks", []) if t.get("active", True)}


def load_harness_ids() -> list[str]:
    if not HARNESSES.exists():
        return []
    return [h["id"] for h in jload(HARNESSES).get("harnesses", [])]


def run(cmd: list[str], cwd: Path | None = None, env: dict | None = None, timeout: int = 600):
    """Run a command, return (rc, stdout, stderr). Never raises on non-zero rc."""
    try:
        p = subprocess.run(cmd, cwd=str(cwd) if cwd else None, env=env,
                           capture_output=True, text=True,
                           encoding="utf-8", errors="replace", timeout=timeout)
        return p.returncode, p.stdout, p.stderr
    except FileNotFoundError as e:
        return 127, "", f"command not found: {e}"
    except subprocess.TimeoutExpired:
        return 124, "", f"timeout after {timeout}s: {' '.join(map(str, cmd))}"


def python_bin(run_dir: Path | None = None) -> str:
    """Python for running task tests: the run's .venv if setup.py made one, else sys.executable."""
    if run_dir:
        for cand in (run_dir / ".venv" / "Scripts" / "python.exe",
                     run_dir / ".venv" / "bin" / "python"):
            if cand.exists():
                return str(cand)
    return sys.executable


def test_env(run_dir: Path | None) -> dict:
    env = os.environ.copy()
    env["PYTHONIOENCODING"] = "utf-8"
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    if run_dir:
        sb = str((run_dir / ".venv" / "Scripts").resolve())
        env["PATH"] = sb + os.pathsep + env.get("PATH", "")
    return env


def run_test(worktree: Path, test_id: str, run_dir: Path | None = None, timeout: int = 300):
    """Run one unittest test id; return (passed, output_tail)."""
    rc, out, err = run([python_bin(run_dir), "-m", "unittest", test_id, "-v"],
                       cwd=worktree, env=test_env(run_dir), timeout=timeout)
    tail = (out + "\n" + err)[-1500:]
    return rc == 0, tail


def clone_at(url: str, commit: str, name: str, fetch_extra: list[str] | None = None):
    """Ensure bench/repos/<name> is a clone containing <commit> (+ fetch_extra); return its path."""
    dest = REPOS / name
    git_dir = dest / ".git"
    if not git_dir.exists():
        dest.mkdir(parents=True, exist_ok=True)
        rc, _, err = run(["git", "init", "-b", "bench-base", str(dest)])
        if rc != 0:
            sys.exit(f"git init failed: {err}")
        rc, _, err = run(["git", "-C", str(dest), "remote", "add", "origin", url])
        if rc != 0:
            sys.exit(f"git remote add failed: {err}")
    depth = os.environ.get("BENCH_CLONE_DEPTH", "2500")
    # the seal removes 'origin' (cells get no network); re-add it for setup's own fetch
    rc, out, _ = run(["git", "-C", str(dest), "remote", "get-url", "origin"])
    if rc != 0:
        run(["git", "-C", str(dest), "remote", "add", "origin", url])
    rc, out, err = run(["git", "-C", str(dest), "fetch", "--no-tags", "--depth", depth,
                        "origin", commit], timeout=1800)
    if rc != 0:
        rc, out, err = run(["git", "-C", str(dest), "fetch", "--no-tags", "origin"], timeout=3600)
        if rc != 0:
            sys.exit(f"git fetch failed for {url}: {err}")
    rc, _, _ = run(["git", "-C", str(dest), "cat-file", "-e", f"{commit}^{{commit}}"])
    if rc != 0:
        sys.exit(f"commit {commit} not reachable in {dest}; raise BENCH_CLONE_DEPTH or refetch full")
    for extra in fetch_extra or []:
        rc, _, err = run(["git", "-C", str(dest), "fetch", "--no-tags", "--depth", depth,
                          "origin", extra], timeout=1800)
        if rc != 0:
            rc, _, err = run(["git", "-C", str(dest), "fetch", "--no-tags", "origin"], timeout=3600)
            if rc != 0:
                sys.exit(f"git fetch failed for extra ref {extra} of {url}: {err}")
        rc, _, _ = run(["git", "-C", str(dest), "cat-file", "-e", f"{extra}^{{commit}}"])
        if rc != 0:
            sys.exit(f"extra commit {extra} not reachable in {dest}")
    return dest


def make_worktree(clone: Path, commit: str, path: Path):
    if path.exists():
        sys.exit(f"already exists, remove it manually to re-setup: {path}")
    path.parent.mkdir(parents=True, exist_ok=True)
    rc, out, err = run(["git", "-C", str(clone), "worktree", "add", "--detach",
                        str(path), commit], timeout=600)
    if rc != 0:
        sys.exit(f"git worktree add failed: {err or out}")


def _force_rm(path: Path):
    import stat as _stat

    def _onerr(func, p, exc):
        try:
            os.chmod(p, _stat.S_IWRITE)
            func(p)
        except Exception:
            pass
    shutil.rmtree(path, onerror=_onerr)


def _registered_worktrees(clone: Path):
    rc, out, _ = run(["git", "-C", str(clone), "worktree", "list", "--porcelain"])
    if rc != 0:
        return []
    res, cur = [], {}
    for ln in out.splitlines():
        if not ln.strip():
            if cur.get("path"):
                res.append(cur)
            cur = {}
        elif ln.startswith("worktree "):
            cur["path"] = ln.split(" ", 1)[1]
        elif ln.startswith("HEAD "):
            cur["head"] = ln.split(" ", 1)[1]
    if cur.get("path"):
        res.append(cur)
    return res


def make_hermetic(clone: Path, worktree: Path, base: str, fix: str, task_id: str):
    """Physically remove the fix commit (and anything newer) from the shared
    object store, keeping the base commit reachable via a named branch.
    After this, no agent command run from the worktree can reach the solution.
    Sweeps fix-HEAD worktrees, remote-tracking refs and tags left by earlier
    runs, clears FETCH_HEAD and reflogs before pruning; aborts (never ships a
    leaky worktree) if anything survives."""
    branch = f"benchbase/{task_id}"
    rc, _, err = run(["git", "-C", str(clone), "branch", "-f", branch, base])
    if rc != 0:
        sys.exit(f"could not pin base branch: {err}")
    leaks = []
    for attempt in range(2):
        (clone / ".git" / "FETCH_HEAD").unlink(missing_ok=True)
        # remote-tracking refs/tags from any full fetch can contain the fix in
        # normal master ancestry — the sealed store keeps only benchbase/* pins
        for pat in ("refs/remotes", "refs/tags"):
            rc, out, _ = run(["git", "-C", str(clone), "for-each-ref", "--format=%(refname)", pat])
            for ref in out.split():
                run(["git", "-C", str(clone), "update-ref", "-d", ref])
        for wt in _registered_worktrees(clone):
            if wt.get("head") == fix and Path(wt["path"]).resolve() != worktree.resolve():
                p = Path(wt["path"])
                print(f"      (removing fix-HEAD worktree left by an earlier run: {p})")
                run(["git", "-C", str(clone), "worktree", "remove", "--force", str(p)], timeout=300)
                if p.exists():
                    _force_rm(p)
        run(["git", "-C", str(clone), "worktree", "prune"])
        run(["git", "-C", str(clone), "reflog", "expire", "--expire=now",
             "--expire-unreachable=now", "--all"])
        # no network from inside a cell: git fetch becomes impossible without
        # deliberately re-adding a remote (which the finalize probe would catch
        # anyway). Setup re-adds it when this script needs to fetch.
        run(["git", "-C", str(clone), "remote", "remove", "origin"])
        rc, out, err = run(["git", "-C", str(clone), "gc", "--prune=now", "--quiet"], timeout=1800)
        if rc != 0:
            sys.exit(f"git gc failed (history NOT pruned, refusing an unsafe worktree): {err[-500:]}")
        leaks = []
        for probe_cwd, label in ((clone, "clone"), (worktree, "worktree")):
            rc, _, _ = run(["git", "-C", str(probe_cwd), "show", "--quiet", fix])
            if rc == 0:
                leaks.append(label)
        if not leaks:
            return
        if attempt == 0:
            print(f"      (fix still reachable from {leaks}; sweeping once more ...)")
    sys.exit(f"LEAK GUARD: fix commit still reachable from {leaks}; run aborted "
             f"(close VS Code windows on old run folders and retry)")


def parse_test_file_map(worktree: Path, test_ids: list[str], run_dir: Path | None = None) -> dict[str, str]:
    """Map test id -> repo-relative test file path via unittest's loader."""
    script = (
        "import sys, unittest\n"
        "def resolve(tid):\n"
        "    parts = tid.split('.')\n"
        "    obj = None\n"
        "    for i in range(len(parts), 0, -1):\n"
        "        try:\n"
        "            obj = unittest.defaultTestLoader.loadTestsFromName('.'.join(parts[:i]))\n"
        "            rest = parts[i:]\n"
        "            break\n"
        "        except Exception:\n"
        "            obj = None\n"
        "    if obj is None:\n"
        "        raise RuntimeError('cannot import any prefix of ' + tid)\n"
        "    if isinstance(obj, unittest.TestSuite):\n"
        "        stack = [obj]\n"
        "        while stack:\n"
        "            o = stack.pop()\n"
        "            if isinstance(o, unittest.TestSuite):\n"
        "                stack.extend(list(o))\n"
        "            else:\n"
        "                obj = o\n"
        "                break\n"
        "    else:\n"
        "        for attr in rest:\n"
        "            obj = getattr(obj, attr)\n"
        "    import sys as _sys\n"
        "    if isinstance(obj, type) and issubclass(obj, unittest.TestCase):\n"
        "        cls = obj\n"
        "    elif isinstance(obj, unittest.TestCase):\n"
        "        cls = type(obj)\n"
        "    elif callable(obj):\n"
        "        import inspect\n"
        "        f = inspect.getfile(obj)\n"
        "        if f.startswith('<'):\n"
        "            raise RuntimeError('no source file for ' + repr(obj))\n"
        "        return f\n"
        "    else:\n"
        "        raise RuntimeError('unexpected object ' + repr(obj))\n"
        "    mod = _sys.modules.get(cls.__module__)\n"
        "    f = getattr(mod, '__file__', None)\n"
        "    if f:\n"
        "        return f\n"
        "    raise RuntimeError('no __file__ for module ' + cls.__module__)\n"
        "import json\n"
        "out = {}\n"
        "for tid in sys.argv[1:]:\n"
        "    try:\n"
        "        out[tid] = resolve(tid)\n"
        "    except Exception as e:\n"
        "        out[tid] = 'ERROR: ' + repr(e)\n"
        "print('@@@' + json.dumps(out))\n"
    )
    rc, out, err = run([python_bin(run_dir), "-c", script] + list(test_ids),
                       cwd=worktree, env=test_env(run_dir), timeout=300)
    marker = "@@@"
    idx = out.rfind(marker)
    if idx < 0:
        sys.exit(f"could not resolve test files (rc={rc}):\n{out[-800:]}\n{err[-800:]}")
    mapping = json.loads(out[idx + len(marker):])
    resolved = {}
    for tid, path in mapping.items():
        if path.startswith("ERROR"):
            sys.exit(f"test id does not load at base commit: {tid} -> {path}")
        rp = Path(path).resolve()
        try:
            rel = rp.relative_to(worktree.resolve()).as_posix()
        except ValueError:
            sys.exit(f"test file {path} for {tid} is outside the worktree "
                     f"(third-party dependency? task card must be self-contained)")
        resolved[tid] = rel
    return resolved


def copy_clipboard(path: Path) -> bool:
    """Set the Windows clipboard from a file. Reads the file INSIDE the
    powershell child (stdin piping dies in restricted shells) and VERIFIES
    by reading the clipboard back."""
    try:
        subprocess.run(["powershell", "-NoProfile", "-Command",
                        f"$t = Get-Content -LiteralPath '{path}' -Raw; Set-Clipboard -Value $t"],
                       capture_output=True, timeout=15, check=True)
        back = subprocess.run(["powershell", "-NoProfile", "-Command",
                               "Get-Clipboard -Raw"],
                              capture_output=True, text=True,
                              encoding="utf-8", timeout=15)
        return back.stdout.rstrip("\r\n") == path.read_text(encoding="utf-8").rstrip("\r\n")
    except Exception:
        return False


def results_append(row: dict):
    RESULTS.parent.mkdir(parents=True, exist_ok=True)
    with open(RESULTS, "a", encoding="utf-8") as f:
        f.write(json.dumps(row, ensure_ascii=False) + "\n")
