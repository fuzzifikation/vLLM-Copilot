---
name: build-and-test
description: "The commands that actually prove a change, the tsconfig gauntlet rule, the TypeScript 6 pin and why it holds, and the harness rails that touch the network. Read before touching build config."
applyTo: "package.json,tsconfig.json,tsconfig.core.json,scripts/**,src/**,test/**"
---

# Build and test law

`npm run build` is the only build that matters (WP25): compile plus test once shipped an rc that failed its own package step. Human-facing setup steps live in `CONTRIBUTING.md`.

- **Compile:** `npm run compile` (runs `tsc -p ./`). This type-checks `src/` ONLY - it never proves the test files compile.
- **Test:** `npm test` (Vitest). Tests exist only as tripwires for real breakage (wire format, settings.json writes, provider lifecycle) - no coverage metric, no ceremony tests.
- **Package a VSIX:** `npm run build` = compile + vitest + **test typecheck** (`tsc -p test/tsconfig.json`) + vsce package. `test/tsconfig.json` extends the root tsconfig, so any compiler flag added at root also applies to `test/**`.
- **Gauntlet rule:** any tsconfig/compiler-flag change must be verified with `npm run build` (or at least `npx tsc -p test/tsconfig.json --noEmit`). Verifying only compile+test+dep:check once shipped an rc that failed its own build (35 dead test symbols, 2026-09-05). Neither `npm run rent` nor `npm run dep:check` type-checks `test/**`.
- **`typescript` is pinned to ^6 on purpose (verified 2026-11-06).** The TS 7 native port exports only `version` from the root import (`npm view typescript@7 exports`); `createProgram`, the checker and the canonical printer are gone. `scripts/core-api-surface.mjs`, `rent-census.mjs` and `cluster-census.mjs` are built on that legacy JS API, so `npm update` to TS 7 turns `tsc` green while killing the rails. Do not bump the pin until Microsoft ships a stable JS API (or a legacy shim) and the three scripts are ported; `core-api-surface` additionally re-renders `docs/core-api.txt`, so any port needs a fresh `--update` snapshot in the same unit.
- **Harness rails (all outside `npm run build`, because they touch the network):** `npm run harness:stage` stages this repository's `out/core` as the package the dsh profile installs; `npm run harness:boot-check` boots the pinned dsh with our composition; `npm run harness:bridge-check` downloads the real dsh and drives prepare, boot, adoption, outbox handoff and stop; `npm run harness:live` (`up`/`status`/`ingest`/`down`) runs the supervised harness against the developer's own registry; `npm run harness:fresh` reports drift from the `dsh/dsh.json` pin and adopts a certified one with `--adopt`; `npm run harness:font` rebuilds the pill font and the gallery icon from their SVG sources. The harness unit suites in `test/harness/` run inside `npm test` against source; the editor scenarios are in `test/e2e/`. Law and gates: [docs/harness.md](docs/harness.md).
