---
name: code-gotchas
description: "TG11–TG24 (TG19, TG21 retired), the code half of the tooling gotchas: escaped-quote JSON corruption, doc comments that outlive the mechanism, shebangs in bundlers, missing .d.mts, renamed AST properties, .cmd spawn bans, TTL memos in tests, config gates that bail a tool, tag-push CI triggers, packaging gates that check nothing, in-place build swaps, junctioned node_modules. Loads on code, config, script and CI files."
applyTo: "**/*.ts,**/*.mts,**/*.cts,**/*.js,**/*.mjs,**/*.cjs,**/*.json,**/*.yml,**/*.yaml,**/*.ps1,**/*.sh"
---

<!-- vendored from fuzzifikation/agents @ 6fed91e, synced 2026-12-20. Do not edit here: edit upstream and re-run bin/sync -->

# Code Gotchas: Silent Liars, Code Half

Continuation of `tooling-gotchas.instructions.md` in the same TG numbering (TG1–TG10 there, TG11–TG24 here; retired numbers TG19 and TG21 are never reused). Same law: a tool that fails silently and prints something that reads like success. A trap belongs in whichever file holds its trigger, and takes the next free number.

## 1 Edits that survive as data

TG11. **Never hand-write JSON lines containing escaped quotes** through an editor or echo: escape-level confusion between payload and file bytes corrupts the file (`npm EJSONPARSE`). Rebuild such lines in a script with the language's JSON encoder and assert the result parses before writing.

TG12. **After changing a symbol's behavior, grep the symbol in its own file.** The doc comment above the changed constant described the deleted mechanism while five markdown files got updated around it. Docs rot at the speed of the code they describe; the same commit fixes both. (WP38 covers the rest.)

## 2 Node and TypeScript

TG13. **Bundlers cannot import a shebang.** Vite/Vitest die with a cryptic `SyntaxError: Invalid or unexpected token` on a `.mjs` starting with `#!`, while plain node runs it fine. Drop the shebang when all callers invoke `node <file>`.

TG14. **Importing a `.mjs` from TypeScript needs a sibling `.d.mts`.** Do not cast to `any` and do not enable `allowJs`.

TG15. **Compiler ASTs rename properties; stale reads return `undefined`.** TypeScript 6 moved `ExportDeclaration.moduleReference` to `moduleSpecifier`; a detector reading the old property found nothing and reported a clean run. Feature-detect: `s.moduleSpecifier ?? s.moduleReference`.

TG16. **Node on Windows refuses `spawnSync('npx.cmd')`** (`EINVAL`, .cmd shim protection). Exec tool binaries directly: `execFileSync(process.execPath, [path.join('node_modules', pkg, 'bin', 'x.mjs'), ...])`. Package `exports` maps can lock `require.resolve('pkg/bin/x')`; path-joining into `node_modules` is the reliable door.

TG17. **Any module-level TTL memo needs a cache clear in test teardown,** or the suite becomes order-dependent. This bit more than one project once.

TG18. **A config gate that rejects "unsafe regular expressions" can bail the whole tool config** (dependency-cruiser rejects quantified capture groups). Use alternation; test the config with the real tool, not by reading it. And when one config file must serve two truths (counting type-only imports helps orphan detection, poisons cycle detection), run two passes with two configs instead of picking a lying default.

## 3 CI triggers

TG20. **GitHub ignores `paths` filters on tag pushes:** every tag push runs the workflow file frozen at that tag's commit. Guard CI with branch filters plus a `github.ref_type` check.

## 4 Build and packaging

TG22. **A staging gate that checks only FORBIDDEN content lets new build dirs ship silently.** Packaging tests must assert expected presence (file counts, manifest entries), not just absence patterns.

TG23. **Never swap a tracked file in place for a build and restore it in `finally`.** `finally` covers a clean exit and a thrown error, not a hard kill, and a commit made between the swap and the restore captures the wrong bytes. Produce artifacts in a staging directory; the tracked original is never written.

TG24. **Linking a dependency tree into a build stage breaks tools that walk it** (npm reports `ELSPROBLEMS` and calls everything extraneous against a junctioned `node_modules`). Copy what the artifact needs; do not fake the tree.
