---
name: tooling-gotchas
description: "Field-tested traps where a tool fails silently and its output reads like success: console-codepage mojibake, command substitution inside a commit message, case-insensitive greps, miscounted lines, truncated inventories, escape-level fuzzy edits, line-ending drift, half-staged commits. Always applies: a shell and git are present in every session. TG handle."
applyTo: "**"
---

<!-- vendored from fuzzifikation/agents @ 08c5c38, synced 2026-12-14. Do not edit here: edit upstream and re-run bin/sync -->

# Tooling Gotchas: Silent Liars

Each rule is a scar: measured, not guessed. The shared shape is a tool that fails **silently** and produces output that reads like success. Rules carry the handle **TG**: this file and `code-gotchas.instructions.md` share one numbering space, TG1–TG24, so a citation names a rule and no file. Numbers are append-only; a new trap goes in the file its trigger lives in and takes the next free number. Where a rule overlaps a Working Principle, the WP number is cited and that file owns the law. Nothing here is project-specific; a project adds its own traps to its own `AGENTS.md`.

This half holds the traps that bite whatever you are working on: shells, file editing, git staging. Traps that need a code, config, or CI file to bite live in `code-gotchas.instructions.md` (TG11–TG24).

## 1 Shells (PowerShell first, POSIX alike)

TG1. **The console codepage is a liar.** `git show <ref>:<file> | Out-File` re-decodes bytes through the console codepage and silently mangles UTF-8 (`──` becomes `ΓöÇ`). Same for `Get-Content` on BOM-less files in Windows PowerShell 5.1: it decodes with the ANSI codepage, so every non-ASCII character arrives as mojibake. Read and write files with explicit UTF-8 APIs (`[System.IO.File]::ReadAllLines($p, [Text.UTF8Encoding]::new($false))`), or redirect with raw shell semantics from a script, never through a pipeline.

TG2. **`$(...)` in double quotes executes.** In commit messages and inline scripts, both PowerShell and POSIX shells command-substitute it and silently corrupt the text. Use single quotes. (WP12 owns the law; this is the mechanism.)

TG3. **`Select-String` is case-insensitive by default.** Pattern `CHANGED` also matches `unchanged`; an absent match then silently lies about what ran. Add `-CaseSensitive` when a status flag matters.

TG4. **`Measure-Object -Line` does not count empty lines** (an empty string counts as zero lines). It reported a 664-line file as 627, and the wrong number reached a ledger and a commit message. Count lines in a real language: `node -e` with `s.split('\n').length`.

TG5. **`(Get-Content f) | Set-Content f -NoNewline` crushes the file to one line.** The line array joins with no separator. Never rewrite a file by piping a line array back into itself.

TG6. **Inline `node -e "..."` dies on quotes, `$` and backticks under PowerShell.** Write a temp script file instead, every time. In an ESM package (`"type": "module"`), the temp script must use `import`, not `require`.

TG7. **Truncated inventories lie.** A sweep built from `... | Select-Object -First 60` (or `head -60`) silently under-scopes the work; a 104-item cleanup ran on 47 items. Write full inventories to a file and count them before acting.

## 2 Edits and files

TG8. **Patch tools fuzzy-match escape levels.** A replace whose pattern contains `' '` has been observed matching a file line containing `'\u0000'` and applying the wrong edit while reporting success; the same failure exists for old/new text carrying regex-special characters (`(`, `)`, `$`, `|`), which can match the wrong location and shred a file. After any edit touching lines with escape literals or regex metacharacters, verify the bytes: diff the tool's effect against the file.

TG9. **A "drift" report on a moved or copied file is usually line endings.** Diff with endings normalized (`split(/\r?\n/)`) before believing any byte-count delta. A repo without `.gitattributes` (`* text=auto eol=lf`) gives fresh Windows checkouts CRLF, and any byte-exact anchor file then breaks matching silently; every consumer of such a file normalizes on read.

## 3 Git

TG10. **`git rm <file>` stages only that deletion.** Separately edited files still need `git add`, or the commit arrives half-empty and needs an amend.
