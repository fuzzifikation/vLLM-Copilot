<!-- updatePage: 1.50.0 -->

# What's new in vLLM-Copilot 1.50.0

This notice comes from the **vLLM-Copilot** extension, version **1.50.0**, installed in this editor.

**The DeepSeek Harness integration is finished.** The harness now reads its agent presets fresh from the runtime installed on your machine, so its editor tools and repository instructions ride along without freezing what a DSH update ships: PTC mode gets its programmatic tool calling back, and every mode gets the tools upstream added since your last update. Choices you make inside the harness stay yours. Around that, **harness web search no longer reads anyone's pages.** Until this release, `web_search` in the DeepSeek Harness worked with no account and no key because the extension went and read DuckDuckGo's results page itself, with Bing's RSS feed behind it. Those are pages written for a human browser, and Bing's feed states that its results may be used only for rendering Bing results within an RSS aggregator for personal, non-commercial use, which a production extension is not. The scraping is gone, and the extension sends no search query to anyone: a search now tells the model the truth and points at a new **First Steps** page, which starts by getting you a plugin directory and then explains how to add a search provider you chose. Once you install one, it answers your searches from that moment on, with no restart and no change to vLLM-Copilot settings. If you would rather the model never saw the tool at all, start the harness with `VLLMC_WEB_SEARCH=hide`.

Also fixed this release, all inside the harness: a plugin install that could refuse with `ERR_PNPM_UNEXPECTED_STORE` after a pnpm upgrade now heals the profile tree itself; uninstall and the stale-process sweep work again for anyone whose Windows username carries an apostrophe or a non-ASCII character; `editor_ask` and `editor_notify` end when their turn is cancelled instead of leaving a prompt standing that nobody can answer; and a restart retry queued by a failed start is cancelled when you stop the harness or close the window.

## About the DeepSeek Harness

The optional DeepSeek Harness is in beta inside vLLM-Copilot. It runs the servers and models from this extension in its own editor view and reports completed requests into the same Dashboard totals. It needs no DeepSeek account or vendor login.

**New here?** Open a folder, open the DeepSeek Harness section under the V icon, and choose Install. Node.js, npm, and pnpm must be on PATH; the installer names any missing tool before downloading. The certified runtime is pinned in the extension and updated with it. When an install finishes, the **First Steps** page opens once: what leaves your machine, how to add a plugin, and how to turn web search on if you want it.

**Already installed?** The next start moves a running older runtime through a draining update and keeps your sessions and profile choices. The Install or Update row shows the installed and certified versions before anything downloads. If you pinned a version this build cannot load, Start names the mismatch and offers to clear the pin.

**Owned by the harness:** default model, title model and its output cap, subagent model selection, and Computer Use live in the harness UI. Leftover vLLM-Copilot keys for those switches do nothing. Harness prompt recording and session cleanup remain available from the V sidebar.

**No Copilot?** VSCodium and other compatible editors can run the same extension and harness from Open VSX. Your model servers still do the work. With only your configured models, this extension sends no prompt to GitHub or DeepSeek.

Each editor edition installs its own harness home inside that edition's vLLM-Copilot storage. VS Code, VS Code Insiders, and VSCodium therefore update and keep their sessions separately. Setup, settings, and privacy details: [README](https://github.com/fuzzifikation/vLLM-Copilot#deepseek-harness) and [harness guide](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/harness-ui.md).
