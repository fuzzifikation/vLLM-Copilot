# Automated User Testing

## Built and green

- **Extension-host E2E (`npm run test:e2e`, `.vscode-test.mjs`, `test/e2e/`):** runs inside a downloaded throwaway VS Code Stable with the real extension - settings-seeded activation via `vscode.lm.selectChatModels({ vendor: 'vllm-copilot' })`, full tool turn asserted on real wire bytes against a loopback mock and genuine mid-request cancellation with real connection teardown (`test/e2e/provider.e2e.ts`), stale-tab sweep (`test/e2e/stale-tab.e2e.ts`), embedded-browser tripwire (`test/e2e/embedded.e2e.ts`, which drives the `simpleBrowser.show` primitive directly so the harness degrading to an external browser goes red and no CI run flings a real browser at the desktop), and an in-process scripted new-user onboarding walk (`test/e2e/newUser.e2e.ts`) that drives `vllm-copilot.addServerModel` by dialog title through `validateInput` without Selenium. `test/e2e/personality.e2e.ts` drives a real system message through the host and asserts on the bytes the mock received - the persona sentence present, the replaced sentence gone - and today it reports pending with a named reason, because stable VS Code refuses a system-role message from an extension lacking the `languageModelSystem` proposal and this extension ships no proposals; VS Code's own callers are never gated, so the seam is real and only the test host cannot cross it. Kept out of `npm run build`; `.vscodeignore` excludes `out-e2e/` and `.vscode-test/`, and the window opens on the scratch workspace `.vscode-test/e2e-workspace` - inside that ignored folder rather than under `temp/`, because a write filter that keys on the substring `temp` would leave a scenario with no fixture and no recording to check (measured 2026-12-17).
- **Live-backend smoke (`npm run test:e2e:live`, `scripts/run-live-e2e.mjs`, `test/e2e/live.e2e.ts`):** self-skips unless `VLLM_E2E_SERVER_URL` is set, so offline `npm run test:e2e` stays green. Reads the developer's VS Code user settings, prints only wire ids and displayNames (never hostnames/keys), and verifies publish, text turn, forced tool call, and mid-stream cancel against real vLLM bytes.
- **Backend integration (`npm run test:integration`, `test/integration/vllm.integration.test.ts`):** three tests against a real server through the real `VllmClient`. They run only when the integration mode sets `VLLM_INTEGRATION=1`, so an offline `npm test` never dials anything and reports the file as skipped. Knobs, all optional: `VLLM_SERVER_URL` (default `http://localhost:8000`), `VLLM_MODEL_ID` (default: the first model the server lists), `VLLM_API_KEY` (sent as a bearer token), and `VLLM_EXTRA_HEADERS`, a JSON object of header names to values - the shape a `vllm-copilot.serverHeaders` entry carries (in memory it becomes the resolved entry's `requestHeaders`), and the reason it exists is measured: a gateway behind Cloudflare Access answers 403 to a bare bearer token and 200 with the entry's own headers (2026-12-17). Secrets travel in the environment and never in a file, the same convention as `VLLM_E2E_HEADERS` above, and the run prints only the wire model id.

## Field-verified facts (trust these over assumptions)

- **vLLM streaming tool-call contract:** the tool-call **name** arrives complete exactly once (`StreamingToolReconstructor` asserts it); only **arguments** diff across deltas. Never write fixtures that split tool names.
- **`@vscode/test-cli` Mocha UI:** defaults to `ui: 'tdd'`; BDD suites fail with `describe is not defined` unless `.vscode-test.mjs` declares `mocha: { ui: 'bdd' }`.
- **No-auth provider activation:** `vscode.lm.selectChatModels({ vendor })` activates the extension and returns provider models on VS Code 1.140+ with no Copilot sign-in and no user pre-selection.
- **Cancellation timing:** `LanguageModelChat.sendRequest()` settles only when the provider response completes; arm cancellation from outside the `await` (timer or parallel task), never inside the drain loop.
- **Dialog stubbing:** stub dialogs by title, never call order (flows fire-and-forget toasts), and run every scripted input through `validateInput`.

## Open (unbuilt, kept out of `npm run build`)

1. **Loopback fault-injection rig:** promote the mock backend into a standalone runner supporting truncated SSE, invalid JSON, 429/500/502 before and mid-stream, header hangs, slow-drip inactivity stalls, and colon continuations, with log/error-notification/deadline oracles and artifact capture per run.
2. **Real-renderer coverage (Spike B residual):** only what in-process stubbing cannot test with the installed `@vscode/test-cli` rail - real QuickPick rendering, webview liveness (Deep-Dive / Model Settings / Model Selector), and Dashboard tree clicks.
3. **Copilot Chat release-gate smoke (Spike C, thin):** warm-profile authenticated Copilot Chat smoke sending one prompt and asserting streamed text.

## Rejected approaches (do not re-propose)

- Browser-hosted VS Code (`code-server` / `vscode.dev`): Copilot does not run there.
- Remote tunnels (`code tunnel`): middle layer with no extra test value over driving desktop VS Code directly.
- Windows UIA / AutoHotkey / pywinauto: strictly worse than the installed `@vscode/test-cli` rail against an Electron DOM.
- DIY Playwright harness: duplicates the editor download and release pinning `@vscode/test-cli` already performs (it fetches a throwaway VS Code build for every run).
- Computer-use AI agents clicking around: nondeterministic, cannot pin regression tripwires.
