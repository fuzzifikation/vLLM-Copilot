---
name: static-review
description: "Deterministic multi-language code review for Node/TS/JS, Rust, and C++. Auto-detects the repo stack, bootstraps missing free open-source analyzers without touching project manifests, runs them read-only, and returns verified file:line findings."
---

<!-- vendored from fuzzifikation/agents @ 6fed91e, synced 2026-12-20. Do not edit here: edit upstream and re-run bin/sync -->

# Static review

Free open-source analyzers make the accusations; you run them read-only, check each citation against the source bytes, and publish what survived. A tool either ran and said something, or the report lists it as skipped.

## Hard rules

* Read-only review (WP24): edit no repo source file and no manifest (`package.json`, `Cargo.toml`, `CMakeLists.txt`, lockfiles). A finding is a proposal; the owner rules on it.
* Install and build scratch under `.tools/review/`: that tree is yours, the project's dependency graph is not. If `.tools/` is not in `.gitignore`, warn the owner so scratch installs never enter git. Global or OS-level installs (`cargo install`, `winget`, `apt-get`, `brew`, `pip install`, `go install`) mutate the machine outside the repo and require the owner's explicit yes before running (WP48); if refused, skip the tool and print the command.
* Verify every reported `file:line` against the actual bytes before publishing it (WP22). A finding with a wrong citation is disqualified.
* Never pretend a missing tool ran (WP43). When an install fails, is declined, or lacks privileges, mark that tool skipped and print the exact command that failed.
* Do not add a dependency to a project manifest to make analysis possible. `.tools/review/` (or owner-approved global) installs only.

## Step 1: detect the stack

Read the manifests at repo root, then run every matching stack; a polyglot repo gets all of them.

| Signal at repo root | Stack |
|---|---|
| `package.json`, `tsconfig.json` | Node / TS / JS |
| `Cargo.toml` | Rust |
| `CMakeLists.txt`, `Makefile`, `compile_commands.json` | C++ |

## Step 2: adopt first, then bootstrap

Once the user starts a review, missing tools are your job: adopt an existing binary, otherwise install it, then run it. Adopt in this order: the project's own `node_modules/.bin`, then `PATH`, then install.

### Node / TS / JS

Typecheck with the project's own compiler when `tsconfig.json` exists: `node node_modules/typescript/bin/tsc --noEmit`. The project's own typecheck outranks any analyzer.

| Tool | Catches |
|---|---|
| `knip` | unused files, unused exports, unused dependencies |
| `oxlint` | bug-shaped lint rules, fast enough to run whole-tree |
| `dependency-cruiser` | import cycles, orphan modules |

Bootstrap: `npm install --prefix .tools/review --no-save knip oxlint dependency-cruiser`. Invoke each package's own `bin` entry with `node .tools/review/node_modules/<pkg>/<bin>`; read that `bin` field out of the package's `package.json` instead of guessing it. `oxlint` resolves to a native executable, so run that file directly. Never `npx.cmd` on Windows: `spawnSync` rejects it with `EINVAL` (TG16).

### Rust

| Tool | Catches | Command |
|---|---|---|
| clippy | correctness lints, suspicious idioms | `cargo clippy --all-targets --message-format=json -- -D warnings` |
| cargo-machete | unused dependencies | `cargo machete` |
| cargo-modules | module orphans, module cycles | `cargo modules generate structural` |
| cargo-deny | advisories, licenses, duplicate versions | `cargo deny check` |
| miri | undefined behavior in `unsafe` | `cargo miri test`, only when the crate contains `unsafe` blocks and the toolchain already has nightly plus miri |

Bootstrap (ask first, since `rustup` and `cargo install` mutate `~/.cargo/bin`): `rustup component add clippy`, then `CARGO_TARGET_DIR=.tools/review/target cargo install --locked cargo-machete cargo-modules cargo-deny`. Install no toolchain: when `rustup toolchain list` has no nightly carrying miri, skip miri and name what is missing.

### C++

Resolve the compilation database first. Use a `compile_commands.json` you find in the repo or its build directories; otherwise, when `CMakeLists.txt` exists, generate one with `cmake -S . -B .tools/review/build -DCMAKE_EXPORT_COMPILE_COMMANDS=ON`. With neither, `cppcheck` still runs standalone and the report says clang-tidy had no database.

| Tool | Command | Focus |
|---|---|---|
| clang-tidy | `clang-tidy -p <compile-db-dir> --checks=bugprone-*,clang-analyzer-*,performance-*,misc-include-cleaner <files>` | bug patterns, analyzer paths, hot paths, includes that belong in another header |
| cppcheck | `cppcheck --enable=warning,style,performance,portability --xml <src> 2> .tools/review/cppcheck.xml` | the same classes with no database, so it is the fallback that never excuses itself |
| include-what-you-use | `iwyu -Xiwyu --mapping-file=... <file>` through the database | header and visibility leaks, includes a translation unit does not need |

Start clang-tidy on the files under review; a whole-tree pass over a large CMake target burns hours. Say whether an ASan or UBSan test run is available from the project's own build files or CI, and name the command instead of inventing one.

Bootstrap a missing `clang-tidy` or `cppcheck` through the OS package manager only after the owner approves (WP48): `winget install LLVM.LLVM` and `winget install Cppcheck.Cppcheck` on Windows, `apt-get install -y clang-tidy cppcheck` on Debian and Ubuntu, `brew install clang-tidy cppcheck` on macOS. When declined, absent, or refused by privileges, skip the tool and print the exact command.

### Cross-language extras

Run these when already installed or cheap to fetch; otherwise skip and declare them.

| Tool | Catches | Fetch |
|---|---|---|
| osv-scanner | CVEs pinned in lockfiles | release binary, or `go install github.com/google/osv-scanner/cmd/osv-scanner@v1` |
| lizard | cyclomatic-complexity hotspots | `pip install lizard` |
| jscpd | copy-paste duplication | `npm install --prefix .tools/review --no-save jscpd` |

## Step 3: filter and verify

Hand the formatting to the formatter: pure style and naming nitpicks never reach the report. Keep correctness bugs, UB and memory hazards, dead code, dependency cycles, security advisories, and header or visibility leaks.

Before publishing, open each cited `file:line` and read the code around it (WP22). Drop what does not match the bytes, and keep both numbers: the tool's raw count next to the verified count, so the discard rate stays visible.

## Output format

Three sections, in this order.

The tools table records what actually ran. Status is `ran`, `installed + ran`, or `skipped`; a skipped row carries the reason in place of counts.

| Tool | Status | Exact command | Raw | Verified |
|---|---|---|---|---|

The findings table holds at most 15 rows, ranked by payoff (the behavior a fix rescues, divided by the cost of the fix): one defect that breaks runtime behavior outranks a dozen stylistic hits.

| ID | `file:line` | Tool | Severity | Verified defect and concrete fix |
|---|---|---|---|---|

Severity: high for UB, a memory hazard, an exploitable advisory, or a correctness bug reachable at runtime; medium for dead code, a real cycle, a visibility leak with a real consumer; low for everything else, filed only when the fix is trivially cheap.

The last section lists skipped tools and blind spots: one line per tool that did not run, with the reason, the command to re-run, and the class of defect that check would have covered.
