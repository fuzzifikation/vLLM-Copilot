# Upstream issues to file

Reports we owe the DeepSeek Harness team, drafted from certified behavior in our pinned composition (`@deepseek-ai/dsh` per `dsh/dsh.json`). No private hosts or paths appear below.

Filed 2026-10-06 as Discussions (the repository's issue tracker is disabled): [notice acknowledgement](https://github.com/deepseek-ai/deepseek-harness/discussions/9001), [webview cookies](https://github.com/deepseek-ai/deepseek-harness/discussions/9002).

## 1. Preview Notice acknowledgement never persists without a DeepSeek account

The first-run "Preview Notice" modal gates on `ui-settings-general.welcomeNoticeVersion` equaling the client constant (exact equality, `@deepseek-ai/dsh-client-ui-settings-models`). Clicking Continue in a profile with no DeepSeek account logs "The acknowledgement could not be saved" and sends no RPC at all; the modal reappears every boot forever. The setting itself is writable by other means (a patch-layer config row with the field set makes the notice never render), so the storage layer is fine and only the acknowledgement path is broken in the no-account composition.

Request: persist the acknowledgement through the same local settings path when no account is connected.

Current workaround: the generated overlay states `welcomeNoticeVersion` itself, pinned to the upstream constant and bumped with each dsh pin update.

## 2. Harness UI cannot be embedded in editor webviews (cookie policy)

The web server's browser session cookie is `HttpOnly; SameSite=Strict` (`dsh-host-authentication-token`, `sessionCookie()` in `browser-auth.ts`, read again on the certified `0.3.0-rc.4`), and the `/api` transport authenticates with that cookie only. Chromium never stores or sends Strict cookies in a cross-site frame, so embedding the harness in any editor webview (VS Code extension panels, every other IDE's equivalent) shows only the 401 text. Top-level browser tabs and desktop webview shells are unaffected, which is why nobody notices upstream.

Request: support `Partitioned` (CHIPS) cookies, which are exactly designed for authenticated loopback frames on trustworthy origins like `http://127.0.0.1`, or accept the session token through a header fallback for embedded clients. Either one makes "open the harness inside the editor without its own browser chrome" possible for every editor integration, not just ours.

Current workaround: a cookie-jar reverse proxy (`src/vscode/harness/embed-proxy.ts`) carries the session server-side, so a chromeless webview panel and a bar-less `--app` window work with no upstream change; attribute rewriting remains rejected (a rewriter cannot mint what Chromium refuses to store, and it would fake the browser's policy forever after). The proxy is a workaround, not a cure: CHIPS or the header fallback lets editor integrations drop the extra local hop entirely, and the panel's URL would then need no jar, no port, and no retarget dance on restart.

## 3. No session URLs: the GUI cannot open “this session” from a link

The web GUI is a one-URL app. Re-read on the certified `0.3.0-rc.4` on 2026-12-23, the only shipped client code calling `history.pushState` or `replaceState` is PDF.js inside the document-preview sidebar, the remote-connection landing page scrubbing a one-time token out of the address bar, and a vendored DevTools bundle inside the inspector experiment; none of it routes the app. The active session lives purely in memory (`dsh-client-ui-session`), and a reload always lands on the default view. Editor shells built around tabs (VS Code webviews, every IDE's equivalent, or just a browser's tab bar) cannot show one session per tab, restore a webview onto the session the user was reading, or hand someone a link to a conversation. (The `__DSH_TRANSPORT__` embedding seam proves the shell is designed to be hosted; this is the routing half of the same door.)

Request: reflect the active session in the URL (query parameter is enough, since `<base href="./">` already makes the app proxy-tolerant) and honor it at boot; deep-linking into a sub-view later would be a bonus.

Current workaround: one chromeless panel per desired view, each a full GUI over the session-multiplexing bus, with its own in-app session selection. Good enough for two or three parallel chats; it is not a substitute for real links.

## 7. `web_search` stays offered to the model when no search provider can answer it

Version observed: `@deepseek-ai/dsh` 0.2.2-rc.1 (the certified pin then), plain headless boot (`--profile … --no-open --port 0`), no DeepSeek account and no DeepSeek API key  -  the composition every self-hosted deployment ends up in.

What happened: the stock profile pinned `web.searchProvider: deepseek-official` while that provider's bundle row was unavailable without an account, so no provider was registered at all. Every call failed with `WEB_PROVIDER_CONFIGURED_MISSING: configured web provider "deepseek-official" is not registered`  -  a message we saw live. The part that makes this a bug rather than a missing feature is that the tool was nevertheless **offered to the model**: readiness answers "ready" when provider selection throws, because `selectedProviderReady()` swallows the selection error that `selectedProvider()` reports (both in `@deepseek-ai/dsh-web`). A model given a tool that cannot fail any other way burns a turn, gets an error string, and usually apologizes to the user for a capability the deployment never had.

The second half of the same gap: nothing keyless ships upstream. The web bundles are `dsh-web`, `dsh-tool-web`, `dsh-web-search-deepseek`, `dsh-web-fetch-http` and `dsh-web-deepseek-api`, and the third-party provider published for npm is keyed, so a deployment that disables vendor egress has no web search whatsoever  -  despite the provider seam (`ctx.web.registerSearchProvider`) being public, documented, and clean to implement.

Expected: a selection failure answers "not ready", so the tool is withheld from the offered list instead of offered and guaranteed to fail, and the diagnostic names the row the operator should enable. Requested: a keyless reference provider, or a documented worked example, so "no account, no keys" gets search without having to write one.

Source-level re-check on the certified pin, 2026-12-23: 0.2.2-rc.5 removed the `web.searchProvider` pin from `@deepseek-ai/dsh-base`, and the certified `0.3.0-rc.4` keeps it removed (its `web` row carries only `fetchProvider: http`), so a single registered provider now auto-selects and our own pin-missing case is gone. `selectedProviderReady` still answers true when selection throws (`dsh-web/src/index.ts:300`). The offered-and-doomed symptom with zero providers registered has not been re-run live since rc.1.

vLLM-Copilot posture (fixes our composition, not the readiness answer): since 2026-12-23 we ship an arbiter, not an engine. `dsh/plugin/search.js` registers provider `vllmc-none`, sends no query anywhere, and answers `web_search` with a sentence sending the user to this extension's First Steps page (our `docs/harness.md` ruling 11 records the decision and why the keyless chain we used to ship is deleted). That registration is what makes the symptom above survivable instead of silent: with no provider at all, readiness still answers ready and the model receives a bare failure code; with ours registered, the same moment returns guidance the user can act on, and `available()` yields the slot to any real provider the user installs, with no restart. A deployment with our plugin disabled still gets the offered-and-doomed tool.

## 8. The search tool's standing cite line survives a result with no sources

Version observed: `@deepseek-ai/dsh-tool-web` as shipped in `@deepseek-ai/dsh` 0.3.0-rc.4, seen live on 2026-12-23 through the `web_search` tool.

What happened: a provider that returns `content` with an empty `sources[]` still gets the renderer's standing tail, `Cite the relevant URLs above as markdown links in your answer` (`dsh-tool-web/src/search.ts:107`). The renderer already tests for sources at `:91` and handles their absence at `:102`, so it knows; it pushes the cite instruction at `:107` regardless. A model obeying it has nothing above to cite and an instruction to produce a link anyway.

Expected: the instruction only when `sources.length > 0`.

vLLM-Copilot posture: our arbiter's answer text says the result carries no sources and that nothing may be cited, which is our own sentence about our own answer rather than a clamp on the renderer (standing ruling 2026-12-22). The unconditional line stays filed here.

---

# VS Code (microsoft/vscode), DRAFT, not filed: pending owner go

Filed against a different upstream than the two above. Filed here locally first; file on microsoft/vscode only after the owner's live go, with a fresh `Help: Report Issue` system-info dump attached.

## 4. A restored fail-load Browser tab hides every menu in the window (menus open behind the window)

Version observed: VS Code 1.140 (user build), Windows. No extension required to reproduce:

1. Open the built-in Browser and navigate to a dead loopback URL, e.g. `http://127.0.0.1:59999/x`. The tab shows the connection error page.
2. `Developer: Reload Window`. The tab restores and shows the error page again.
3. Open any menu: File, right-click context menus, quick picks. The menu opens and is not visible: it renders under the browser view, and users describe it as "menus open behind the window".
4. Close the browser tab. Menus are STILL broken. They only work again after `Developer: Reload Window`. A browser tab whose page loads successfully does NOT cause the bug at any step; it is specifically the restored fail-load view, and the damage latches: destroying the view afterwards never repairs the menus.

Measured timeline from our product's logs (extension present, but the repro above needs none): workbench restore fails the view's initial load at T+2.3 s (`main.log`: `[BrowserViewMainService] Failed to load initial URL ... ERR_CONNECTION_REFUSED`); the extension closes the tab at T+4.1 s; menus remain unreachable until window reload minutes later.

Evidence from our product (every byte here reproducible without it): a z-order recorder (`EnumWindows`, 120 ms sampling) shows no new OS window from any Code process while menus are "open": workbench menus are DOM, and the Browser tab is a native Electron child view (`contentView.addChildView` + `setBounds` in `out/mainImpl.js`, `BrowserViewMainService`), which composites above the window's web content. What latches after the fail-load restore is evidently not just the visible surface: closing the tab disposes it, yet menus keep opening beneath an invisible something until the window reloads. Sibling report microsoft/vscode#317715 (May 2026, "VSCode menu is behind editing window", closed `info-needed` because the reporter found no pattern; the pattern is a restored browser view in fail-load state).

Request: repair the menu layer when such a view is destroyed or hidden, and ideally never let a child view outrank popup-weight DOM in the first place (hide or lower the native browser view while a workbench menu, quick pick, or context menu is up, the same dance every desktop app does with child windows).

Current posture: since the chromeless panel became the default door, vLLM-Copilot no longer opens harness UIs in this browser view at all, and the poisoned-restore path is gone for its users; the `embedded` door keeps the view available, and for those users the stale-tab sweep still closes dead harness tabs at activation, which keeps later sessions clean because a closed tab is never restored. It cannot heal the one session that arrives poisoned, because no in-window action short of `Developer: Reload Window` repairs the menus. Users of any extension (or any manual localhost tab) are still exposed with no workaround at all.

## 5. The GUI markdown renderer highlights mermaid but has no diagram engine

Certified on the pinned frontend bundle: KaTeX is fully vendored (math renders), and the Shiki `langs/` set even carries the mermaid grammar, so ```mermaid blocks come out syntax-highlighted, yet no mermaid (or any diagram) engine ships in `dsh-web-frontend`, so the reader sees pretty source instead of the picture. Highlighting a language while silently lacking its renderer advertises a capability the GUI does not have.

Ask: either vendor the mermaid renderer lazily (per-block, like the langs chunks already load) or drop its grammar from the highlighter set so unsupported fences stay obviously plain. Diagrams in chat answers are first-class documentation; every competing chat surface renders them.

Current posture: documentation diagrams are authored for VS Code's own markdown preview (which ships mermaid) and for the editor, not for chat replies. The architecture figures in docs/harness.md are written this way.
