# Contributing to vLLM-Copilot

Thanks for looking at the code. Here's how to contribute without wasting everyone's time.

## Development Setup

```bash
npm install        # Install dependencies
npm run compile    # TypeScript compile
npm test           # Run test suite
code .             # Launch VS Code, F5 to debug
```

Use the Node line in `.nvmrc` (`nvm use` / `fnm use` read it). It is the version this repository's rails were last certified on, and a statement, not a gate: nothing in the extension reads it. The editor host runs VS Code's own Node, and the harness runs whichever `node` is on your PATH.

## Project Structure

See [`.github/instructions/architecture.instructions.md`](.github/instructions/architecture.instructions.md): layout, the import direction, and where a test belongs. `AGENTS.md` holds the owner rulings and routes a session to that file.

## Key Rules

- **ESM throughout.** All imports use `.js` extensions.
- **No global server settings.** Server connection data lives in the `vllm-copilot.servers` registry; models reference an entry by `server` id. Nothing may resolve a server unless a model references its entry, and no global connection field may be introduced.
- **Config ownership.** `VllmClient` owns the **config** cache (the parsed settings). Don't add a second config cache. Runtime probe caches (resolver memos, OpenRouter catalog/provider lists, engine metrics) each have one owner and a documented flush hook. The owning module's header is the live reference; the retired per-path inventory is not kept in the audit document.
- **Types live in `types.ts`.** Wire-format types and SSE events only. No business logic there.
- **Tests match source files.** `test/*.test.ts` mirrors `src/*.ts`.
- **Webview JS is NOT checked by TypeScript.** Validate with `npm run validate-webview-js`.

## License compliance

This repository is licensed under the [Business Source License 1.1](LICENSE) - see the header for the Additional Use Grant (unmodified production use is free; adapted builds in production need a commercial license). Contributions are accepted under the same license; each release converts to MIT four years after first public distribution. The compiled extension shipped to the Marketplace is separately MIT-licensed.

All production (shipped) dependencies must carry permissive open-source licenses (MIT, ISC, BSD-2/3-Clause, Apache-2.0). Compliance is enforced in the build:

- `npm run license:check`: fails the build if any *runtime* dependency has a license outside the approved allowlist (copyleft like GPL/AGPL/LGPL and unknown licenses are rejected). Runs automatically as part of `npm run build`.
- `npm run license:notices`: regenerates `THIRD-PARTY-NOTICES.txt` (required by the VS Code Marketplace for redistributed OSS). Run it whenever dependencies change and commit the result.
- `THIRD-PARTY-NOTICES.txt` is included in the packaged VSIX.

## Pull Requests

- One feature or fix per PR. No drive-by refactors.
- The build must pass: `npm run build` (license rails, compile, the tests and their typecheck, the dependency and rent gates, core proof, packaging). It is the only build that matters.
- Describe **what changed** and **why** - not what you were thinking about while doing it.

## Reporting Issues

- Include the extension version and VS Code version.
- Include relevant logs (`Ctrl+Shift+P` → Open Log File).
- Use `Diagnose Connection` for network/TLS issues - include the output.
- Check `docs/code-review.md` first - it might already be documented.