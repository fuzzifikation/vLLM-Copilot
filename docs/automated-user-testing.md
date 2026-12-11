# Automated User Testing

## Built and green

- **Extension-host E2E (`npm run test:e2e`, `.vscode-test.mjs`, `test/e2e/`):** runs inside a downloaded throwaway VS Code Stable with the real extension - settings-seeded activation via `vscode.lm.selectChatModels({ vendor: 'vllm-copilot' })`, full tool turn asserted on real wire bytes against a loopback mock, mid-flight cancellation teardown, stale-tab sweep (`test/e2e/stale-tab.e2e.ts`), and an in-process scripted new-user onboarding walk (`test/e2e/newUser.e2e.ts`) that drives `vllm-copilot.addServerModel` by dialog title through `validateInput` without Selenium. Kept out of `npm run build`; `.vscodeignore` excludes `out-e2e/` and `.vscode-test/`.
- **Live-backend smoke (`npm run test:e2e:live`, `scripts/run-live-e2e.mjs`, `test/e2e/live.e2e.ts`):** self-skips unless `VLLM_E2E_SERVER_URL` is set, so offline `npm run test:e2e` stays green. Reads the developer's VS Code user settings, prints only wire ids and displayNames (never hostnames/keys), and verifies publish, text turn, forced tool call, and mid-stream cancel against real vLLM bytes.

## Field-verified facts (trust these over assumptions)

- **vLLM streaming tool-call contract:** the tool-call **name** arrives complete exactly once (`StreamingToolReconstructor` asserts it); only **arguments** diff across deltas. Never write fixtures that split tool names.
- **`@vscode/test-cli` Mocha UI:** defaults to `ui: 'tdd'`; BDD suites fail with `describe is not defined` unless `.vscode-test.mjs` declares `mocha: { ui: 'bdd' }`.
- **No-auth provider activation:** `vscode.lm.selectChatModels({ vendor })` activates the extension and returns provider models on VS Code 1.140+ with no Copilot sign-in and no user pre-selection.
- **Cancellation timing:** `LanguageModelChat.sendRequest()` settles only when the provider response completes; arm cancellation from outside the `await` (timer or parallel task), never inside the drain loop.
- **Dialog stubbing:** stub dialogs by title, never call order (flows fire-and-forget toasts), and run every scripted input through `validateInput`.

## Open (unbuilt, kept out of `npm run build`)

1. **Loopback fault-injection rig:** promote the mock backend into a standalone runner supporting truncated SSE, invalid JSON, 429/500/502 before and mid-stream, header hangs, slow-drip inactivity stalls, and colon continuations, with log/error-notification/deadline oracles and artifact capture per run.
2. **ExTester renderer coverage (Spike B residual):** only what in-process stubbing cannot test - real QuickPick rendering, webview liveness (Deep-Dive / Model Settings / Model Selector), and Dashboard tree clicks.
3. **Copilot Chat release-gate smoke (Spike C, thin):** warm-profile authenticated Copilot Chat smoke sending one prompt and asserting streamed text.

## Rejected approaches (do not re-propose)

- Browser-hosted VS Code (`code-server` / `vscode.dev`): Copilot does not run there.
- Remote tunnels (`code tunnel`): middle layer with no extra test value over driving desktop VS Code directly.
- Windows UIA / AutoHotkey / pywinauto: strictly worse than ExTester against an Electron DOM.
- DIY Playwright harness: duplicates ExTester's VS Code release maintenance.
- Computer-use AI agents clicking around: nondeterministic, cannot pin regression tripwires.
