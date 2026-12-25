# Changelog

## v1.50.0

The DeepSeek Harness integration is finished. The harness now takes its agent presets fresh from the runtime it is installed against instead of carrying an old copy forward, keeps its own tool and instruction mounts without freezing what upstream ships, and leaves choices made inside the harness UI alone. Around that: harness web search read results pages that are not ours to read, and that is gone, the harness now sends no search query to anyone, and search becomes something you turn on by choosing a provider. A new **First Steps** page is where a new user learns how the harness works, what leaves the machine, and how to add a plugin.

### Added

- **First Steps**, the harness onboarding page, opens once after a first harness install. The **First Steps** sidebar row and **DeepSeek Harness: Show Harness First Steps** reopen it, and the `web_search` answer now points the model at that page.
- **`VLLMC_WEB_SEARCH=hide`** keeps `web_search` away from the model entirely instead of answering it with instructions. It is read from the editor's own launch environment when the harness spawns, so a harness restart reuses the value it inherits and changing it needs a new editor launch. `guide` stays the default.
- **`vllm-copilot.serverHeaders`, the one setting of this extension that VS Code Settings Sync ignores by default.** Per-server request headers (API keys, bearer tokens, routing headers) live here, keyed by the `id` of a server registry entry, declared `ignoreSync` so the sync engine omits the whole key. `vllm-copilot.servers` and `vllm-copilot.models` still sync, because URLs, labels, backend types, token budgets and modes are the part worth finding again on another machine. Headers were a field inside a server entry before, and the engine excludes a whole setting, never one field of one, which is the only reason this setting had to exist. The exclusion is a manifest default, not a lock: an explicit negative entry in `settingsSync.ignoredSettings` can force the key into sync, and uninstalling the extension removes the declaration, so clear any remaining keys first if that matters. A new **Synced Settings & Keys** row in the **Privacy** sidebar says how many credentials are held, and warns if old headers still sit inside the synced user registry.

### Changed

- **`web_search` now explains itself and sends nothing.** The harness carries a placeholder provider that makes no request of any kind: a search answers the model that no search backend is configured and sends the user to the new **First Steps** page, which says how to get a plugin directory first and then how to add a provider and the key one may ask for. Install a provider and it answers your searches from then on, with no restart and no vLLM-Copilot setting involved.
- **`VLLMC_SEARCH_ENGINE`, `VLLMC_SEARCH_SEARXNG_URL`, `VLLMC_SEARCH_BRAVE_API_KEY`, `VLLMC_SEARCH_TAVILY_API_KEY` and `VLLMC_SEARCH_TIMEOUT_MS` do nothing.** Nothing reads them anymore.
- **The DeepSeek Harness sidebar section moved to third place, under Model Settings.** The section you install and open the harness from now follows the section where you configure models, and **Privacy** stays last. A window whose sections you had already rearranged by dragging keeps your arrangement until you drag it again; every other window gets the new order.
- **The harness status-bar pill now uses its own item id (`vllm-copilot.harnessPill`).** It previously shared `vllm-copilot.harness` with the sidebar tree view. If you had hidden the pill via *Configure Status Bar*, it reappears once and can be hidden again under the new id.
- **The Privacy sidebar now reads the doors that ship transcripts, and the switch that ships open.** It watched five Copilot settings; it watches eight doors and one baseline now. Added: `chat.sessionSync.enabled`, which uploads agent session transcripts, the file paths tools touched, and the repo and branch to your GitHub account, and Copilot's OpenTelemetry pair `github.copilot.chat.otel.enabled` and `.captureContent`. Those two also arm from the editor's launch environment, so the row, its picker and **Diagnose Connection** read `COPILOT_OTEL_ENABLED` and `OTEL_EXPORTER_OTLP_ENDPOINT` too and name the variable that opened the path. `telemetry.telemetryLevel`, VS Code's own product telemetry, is read as well and shown in its own clause rather than as a warning, because it ships open. **Diagnose Connection** now prints each watched key's effective value instead of a boolean, and the manual says what an organisation's `ChatSessionsDecisionModels` and `CopilotSessionSync` policies can pin.
- **Server credentials moved out of the server registry.** On the first start after this update, usable headers found inside your User `vllm-copilot.servers` entries are copied into `vllm-copilot.serverHeaders` under each server's id, and the copies inside your user registry are removed, because while they sat there Settings Sync was uploading them. The Dashboard, **Add Server** and **Update Auth** keep working for servers in your User settings. Consequences worth reading: a `requestHeaders` field left in any server entry is **no longer read or sent**; headers in a workspace `.vscode/settings.json` are not copied, read or rewritten (their ids are named in the Output log, and the file belongs to the repository); stored credentials belong only to servers the User-layer registry defines, so a workspace override runs without them and **Add Server**, **Update Auth** and Replace refuse to save credentials to a workspace target instead of accepting a key they would never send; and credentials left under a server id no User-layer server entry names are cleared on start and on server removal, with no prior warning and without logging the values. VS Code's automatic Restart Extensions after installing the update can run the new code before the new setting is registered. The migration then writes nothing, keeps the old copies, and opens a modal **Reload Window** prompt; that reload finishes the move. Moving keys here scrubs the local synced registry, but versions already uploaded to Settings Sync before this update, or still held by a signed-in device running an older version, are not recalled: update the other devices and clear the cloud sync data if they matter. Keys stay plain text in your user settings, by standing decision: this changed where they sit, not whether they are encrypted.

### Fixed

- **Every hover in the Privacy section is now a caption.** Some of them ran to several paragraphs, and a hover is a label, not a document. Each is a clause or two, under 120 characters, and a test measures every row in both the calm and the alarming state. Nothing was hidden: the egress picker that row opens names each flag beside what it hands over, the **Where My Data Lives…** report lists all nine with their state and both recording files with their sizes, and the organization-policy report already carried its own detail. A door armed by an environment variable is the one caption that still names names, because a Settings search cannot find a variable.
- **A shipped dependency's own license text was missing from the extension.** Its code enters the package through explicit exceptions to ignoring `node_modules`, and those exceptions named its manifest and its build but not its `LICENSE`, so every release of this extension has carried BSD-2-Clause code without the notice that license asks a redistributed copy to carry. `THIRD-PARTY-NOTICES.txt` named the package, which is our attribution rather than that license's substitute. The text ships now, and the payload check in the packaging test lists dependency files, which it did not before: the other two dependencies were already shipping their licenses, so the gap read as policy.
- **A plugin install inside the harness could refuse with `ERR_PNPM_UNEXPECTED_STORE`, forever.** pnpm will not modify a package tree another major of it built, and dsh installs every plugin with pnpm: a profile created by pnpm 10 while pnpm 12 answers `pnpm` on PATH made each install from the harness's Plugins page fail, with advice to run pnpm by hand. vLLM-Copilot saw nothing of it either, because its own adapter was current and the reinstall that would have healed the tree never ran. The harness now asks the pnpm on PATH what it is, once per editor window, compares that answer with the pnpm that built the profile's tree, and recreates the tree with pnpm's own `install --force` when the two disagree. Upgrading pnpm in a terminal reaches an open window only through a window reload, which is what a stalled plugin install needs anyway.
- **Harness process scanning silently skipped home paths containing non-ASCII characters or apostrophes.** On those Windows accounts, uninstalling reported no holder while a helper still locked the folder, and the detached-process sweep skipped every restart. The harness home now reaches the process query through the child environment and is matched as a literal substring, so no apostrophe, bracket or wildcard character in the path can widen or break the match.
- **`editor_ask` and `editor_notify` now end when their harness turn is cancelled.** They previously waited on the editor prompt after the turn closed. The visible prompt cannot be dismissed programmatically (VS Code exposes no recall API), so the tool reports cancellation immediately instead of stranding the turn.
- **Harness updates no longer freeze stale upstream preset definitions inside the generated patch layer.** Preparing the overlay now reads `dsh --dump-default-config` instead of `--dump-config`, so upstream preset additions and fixes (such as `tool-registry-ptc` and `tool-document` on PTC mode) flow through on the next prepare instead of echoing the previous fence forever.
- **Restart retries queued after a failed harness start are now cancelled on Stop and window dispose.** They previously scheduled detached timers that could restart the harness after the window stopped or closed.

### Removed

- **Keyless `web_search` engines.** With no DeepSeek key the harness used to answer `web_search` by scraping DuckDuckGo's results page, with Bing's RSS feed behind it. Both are pages written for a human browser, and Bing's own feed states its results may be used only "for rendering Bing results within an RSS aggregator for your personal, non-commercial use", which a production extension does not satisfy. Neither answered well enough to be worth arguing about.

## v1.40.12

A link clicked in the embedded harness had no road to the editor's browser, and a link in an unsupported scheme could destroy the panel. A pnpm major upgrade could also stop the harness from starting, with its profile still linked to the old store. Both link roads now run through this window, and the profile is repaired before the next start.

### Fixed

- A web or mail link clicked in the harness panel, in a tool card, or on a deliverable opens the system browser or the OS mail handler. The panel lives in a Chromium sandbox that grants no popup permission, so every such click had been silently doing nothing.
- A link whose scheme this window declines (`vscode://`, `dsh-app://`, `file://`) is refused with a notice naming the scheme, instead of navigating the harness view into a blank page.
- A harness profile whose package tree was linked to an older pnpm store is reinstalled with `pnpm install --force` before the adapter installs, so a pnpm major upgrade no longer stops the harness from starting with `ERR_PNPM_UNEXPECTED_STORE`.
- Uninstalling a running harness no longer deletes the usage record of a turn that finished while it stopped; that turn reaches the Dashboard first.
- Harness turns keep working on Qwen and other models that accept only one system message. A setting toggle or persona change that re-renders the harness prompt used to make the next turn fail with HTTP 400 "System message must be at the beginning."; every harness system text now reaches the model as a single leading system message, as it already did on the Copilot route.

### Changed

- The update notice no longer opens on its own after an update; the Changelog tab on the extension page carries this release's news.

## v1.40.11

Repairs harness updates for profiles that still carry the retired scoped adapter, and labels the update notice with the extension and version that produced it.

### Fixed

- Updating an older harness profile removes the retired `@fuzzifikation/dsh-adapter-vllmc` bundle before installing the current adapter. Its stale `dsh-llm@0.2.2-rc.5` requirement no longer makes dsh 0.3 skip a bundle that now requires `0.3.0-rc.4`.
- Adapter update checks compare file contents, so a changed requirement of the same byte length no longer passes as the old copy.

### Changed

- The update notice now names the **vLLM-Copilot** extension and its version in the visible page.

## v1.40.10

The harness moves to the vendor's 0.3 line, stops competing with its own settings pages, and says what an upgrade will change. Refresh, incomplete-stream, and cost displays now report only what they actually verified.

### Added

- Both harness versions appear in the **Install or Update…** row and the progress card, before anything downloads.
- A plugin the harness cannot load reports itself as a notification with **Show Log**.
- A hand-pinned `vllm-copilot.harness.dshVersion` survives an update. If it would leave the harness with no models, the start stops and offers to clear it.

### Fixed

- The harness installs on Node 22 again; a stated version range no longer blocks an install.
- **Open Files in Host Editor: off** now covers the harness file list, Document Preview and Edited Files cards too.
- **Test & Refresh Models** checks an OpenRouter key through the authenticated key endpoint before reporting success. A missing, expired, or revoked key no longer looks healthy because the public catalog answered.
- A reply that ends without a finish reason now warns that it may be incomplete instead of presenting the visible prefix as a complete answer.
- Models whose cost rates are all zero hide cost rows in the model picker and OpenRouter confirmation details, matching the Dashboard.

### Changed

- Harness runs dsh 0.3.0-rc.4. The Subagent model card is dsh's own, and a Chat preset session keeps your persona.
- Five settings moved into the harness: `defaultModelId`, `titleModel`, `titleMaxTokens`, `subagentAllowAllByDefault`, `computerUse`. Leftover keys do nothing.
- Pick the model in a session header: the harness's **Settings > Models** page lists providers you configure there, not your vLLM models. Title, desktop control and subagents sit under **Plugins**.
- A fresh profile starts on your first configured model, and a session title honours the output cap set in the harness.
- Usage folds into the ledger every ten seconds; `ingestIntervalSeconds` is gone.
- Dashboard metrics polling no longer requests `/load`; only the one-shot Deep-Dive reads it.

## v1.40.9

Preparation for a gateway fronting several model servers behind one URL; nothing to enable. Plus a policy report.

### Added

- **Manage Gateway Server (umixer).** Command Palette entry for a gateway, which renders no Dashboard row of its own: rename, auth, ordering, and removal (refused while models still reference the entry). It appears only while a gateway is registered.
- Each backend card gains a **Gateway:** row: the gateway's brand, the entry it answers through, and, when reported, its version and the backend that produced the number. Clicking the row opens the project site.
- **Show Policy Managed by Organization.** A **Privacy** sidebar row listing the Copilot and Chat settings running a value your own `settings.json` does not contain. It reads nothing until you click.
- The click reads the forceable settings and the five egress flags, opens the editor's policy diagnostics, and, with your permission, re-pulls the policy GitHub holds for your account. It also names what it cannot prove.
- A value contradicting a writable settings file is named and counted. Managed-settings files are read for their entry names only, never their values, and the extension never sees a token.

### Changed

- **Harness aliases read what a mode sends, not what it is called.** A mode whose own parameters send `reasoning_effort: "xhigh"` now gets the `xhigh` label in the Copilot harness automatically.
- A default mode that no parameter can name is reported for manual mapping instead of passing silently.

## v1.40.8

Model Selector quality axes follow the Artificial Analysis index set as of November 2026, which retired coding and agentic scores.

### Fixed

- **Model Selector quality axes follow the Artificial Analysis reindex.** Coding and Agentic scored nothing after the upstream retirement, and the three-score blend plotted no model. The axes are now Engineering (the coding successor, and the new default), Intelligence, Cyber, Decision, and Multilingual.
- A dot or a star still needs real data for the axis it ranks on; Cyber and Decision scores are sparse upstream, so many models show none there.

### Changed

- **The quality blend is gone.** The selector no longer mixes or weights indices: each axis is the Artificial Analysis score it names, and a model that does not report it earns no dot.

## v1.40.7

Closing one window no longer stops a shared DeepSeek Harness another window uses; injected Copilot instructions coalesce per step.

### Fixed

- **Shared DeepSeek Harness survives closing the window that started it.** The harness runs detached and every harness window registers itself, so closing any window while another remains open leaves it running; the last window out stops it cleanly.
- **Scoped Copilot instructions coalesce per step and render as instruction cards.** Parallel file reads in one agent step deliver one combined instruction block on the next step; entries past the 64 KiB budget stay queued; the Web GUI renders them as instruction cards.

## v1.40.6

Every window's folder and your chosen personality reach the shared harness, and the Copilot instruction files you wrote now apply.

### Added

- **The harness reads your personal Copilot instructions.** `~/.copilot/copilot-instructions.md` and the `.instructions.md` files under `~/.copilot/instructions/` now reach a harness session, the way they reach a Copilot chat.

### Changed

- **Harness personalities reach every provider.** The four bundled voices and your own persona template files now apply to sessions led by GitHub Copilot models or BYOK endpoints as well as your own servers, and appear in the harness Trajectory view.
- Wire-side find/replace rule files stay supported as a dormant `vllmc`-only option.

### Fixed

- **A second editor window opens the harness in its own folder.** Every window hands its folder to the harness, and again whenever you return to it. A refused folder (deleted, or not a directory) is reported with its own reason.
- **Folder-scoped repository instructions now reach the harness.** An `applyTo` pattern naming a folder, such as `src/**/*.ts`, now matches at any depth and ignores path case; brace and bracket groups survive the comma split (`{src,test}/**/*.ts`), and instruction subfolders are searched five levels deep.

## v1.40.5

### Added

- **DeepSeek Harness reads Copilot repository instructions.** New harness sessions load `.github/copilot-instructions.md` (deduplicated against root `AGENTS.md` / `CLAUDE.md`) and `.github/instructions/**/*.instructions.md`: always-on `applyTo: "**"` files at session start, glob-scoped `applyTo` files the first time the agent reads or edits a matching file.

### Changed

- **The DeepSeek Harness install shows its work.** Installing or updating the harness, and the first start after an install, stream the installer's own output into the **DeepSeek Harness** output panel, which opens when an installer starts talking and stays closed on a warm start.
- The progress card carries an elapsed clock, as `installing the harness runtime · 1:12`. Registry credentials in a custom `.npmrc` are redacted before anything reaches the panel.
- **Uninstall survives a folder Windows will not give up.** A refused delete works through the tree child by child, private bytes first (`.credentials.yaml`, session transcripts, uploads) and the 1.1 GB package tree last.
- The report says what is still there and where the folder is; close what stands inside it, then press **Try Again**.
- **A finished uninstall is now reported as finished.** When every file is gone and only the empty folder remains, you get **uninstalled** with a **Remove Empty Folder** button; whichever you click, the next editor start deletes the shell.
- An uninstall that found the folder already deleted, or met a window still installing the harness, reports plain news instead of an alarm.
- **Uninstall from any window, even the one that did not start the harness.** It offers to stop the running harness itself, with a confirmation naming any in-flight requests, instead of telling you to stop it in the other window first.

## v1.40.4

### Added

- **Privacy sidebar section (under the V icon, collapsed by default).** Live read-only status for VS Code/Copilot egress flags, debug file logging, and `.vllm/` prompt recording, with an opt-in `.gitignore` fix.
- **Clean Copilot Sessions…**, **Clean Harness Sessions…** (when installed), and **Clear Debug Log Files** sit one click away, with no new Command Palette entries; **Where My Data Lives…** lists paths and sizes on this machine, including sibling editor installs and `~/.dsh`.
- **Delete DeepSeek Harness sessions for real (`DeepSeek Harness: Clean Sessions…`).** DSH's own menu only archives, keeping every byte. It lists every session and subagent run with title, size, turn count, and last-used date, stops the harness first, then deletes the transcript.
- Explicit opt-ins cover orphaned caches, OS-temp snapshots and dead logs, harness `.vllm/dsh-system-messages.json` recordings, attachments once 0 sessions remain, and sidebar registry tidying.
- **Opt-in `.gitignore` protection for prompt recordings.** Enabling **Toggle Harness Prompt Recording** in a git repository where `.vllm/` is not ignored offers an **Add `.vllm/` to `.gitignore`** button (writes nothing unless clicked).

### Changed

- **Cleaner Command Palette.** Before the DeepSeek Harness is installed, `Ctrl+Shift+P` shows only **Install or Update Harness…** instead of eleven harness commands.
- Pure sidebar and toolbar actions (**Start Harness**, **Open Another Harness View**, **Open Harness Settings**, **Close Stale Harness Browser Tabs**) stay out of the palette; **Open Log File**, **Clear Log Files**, and **Reset Usage** move under **vLLM-Copilot: Utilities**.

### Fixed

- **Thinking mode on new DeepSeek Harness sessions.** A local model starts on one of its own modes, not another provider's level that failed the first message with `does not support reasoning effort …`. A mode you chose still sticks when the default model offers it.

## v1.40.3

### Added

- **Open DeepSeek Harness files directly in your editor (`vllm-copilot.harness.openFilesInEditor`).** Clicking code or text file links in harness chat (with line jumps) or the workspace tree opens them as separate tabs beside the harness panel, not over the chat or in a second window.
- Images, PDFs, and Office files stay in DSH preview by default (`code`); switch to `all` or `off` anytime with no harness restart. The window can be VS Code, VS Code Insiders, or VSCodium.
- **Quick editor actions in DSH.** Adds **Open in VS Code** / **VSCodium** and **Open Git Diff** to harness file context menus, plus open buttons on Document Preview, Edited Files cards, and the review tab.

## v1.40.2

Keyless web search, GitHub Copilot model access, any-to-any subagent delegation, five new presets, egress reporting, and a stability pass.

### Added

- **Keyless `web_search` in DeepSeek Harness.** `web_search` works without a DeepSeek account or key, using DuckDuckGo with Bing RSS fallback, or optional SearXNG, Brave, or Tavily via `VLLMC_SEARCH_*` environment variables. Queries never go to DeepSeek.
- **GitHub Copilot models in DeepSeek Harness.** **DeepSeek Harness: Add GitHub Copilot Models…** runs GitHub's device sign-in and adds your signed-in Copilot plan's models as an extra provider, without writing tokens or endpoints into config files.
- **Any-to-any subagent model delegation by default (`vllm-copilot.harness.subagentAllowAllByDefault`).** New harness sessions let any model delegate subagents to any other configured provider (`vllmc` local/OpenRouter, GitHub Copilot, or BYOK), so a frontier lead can hand work to free local models. Turn it off to restore locked-to-parent behavior.
- **One-click Open Harness in Browser and optional auto-start.** **DeepSeek Harness: Open Harness in Browser** (palette, sidebar row, and sidebar header globe button) starts or adopts the harness and opens it in your system browser, with VS Code's native Remote-SSH/WSL port forwarding.
- Optional `vllm-copilot.harness.autoStart` (`off` default / `start` / `open`) brings an already-installed harness up when a window opens, never triggering a cold install.
- **Five presets for the November and December 2026 models:** Qwen4-35B-A3B (vision, 1M context, `xhigh`/`high`/`low`/`none`), Amazon-FMR/Ergo (1.1T MoE, text-only, 1M context), OpenBMB MiniCPM5-15B-A2.5B, Nanbeige4.3, and Thinking Machines Inkling-2-Mini (multimodal, its own effort names mapped onto its template's 0.0-0.99 scale).
- Nanbeige4.3 ships 3B and 33B with a byte-identical chat template, so one preset covers both. Sampling, thinking switches and tool-call parsing come from each model's own card and vLLM recipe, and presets are served live from GitHub, so these reach you even before this VSIX.
- **Connection Diagnostics now names what can still leave your machine.** A "Work-content egress" section lists the VS Code settings that post chat content to Microsoft and counts how many are on.
- The list covers the Inbox "Needs You" and priority list, opening sessions on web and mobile, BYOK direct endpoints, and the Copilot model router; it only reads them, and your prompts still go only to your own server.

### Changed

- **A version bump no longer reopens the what's-new page.** The page carries its own revision marker, so it appears when the page is rewritten rather than on every release, and patch updates stay quiet.
- **Structured DeepSeek Harness sidebar.** Renamed to **DeepSeek Harness (Optional)**, with state-aware actions at the top (stopped: Open, Open in Browser, Start; running: Open, Another View, Open in Browser, Restart, Stop).
- The rest groups into collapsible **Prompts**, **Diagnostics**, and **Maintenance**; **Add GitHub Copilot Models…** stays directly visible at the bottom, and the Restart icon is no longer missing.

### Fixed

- **Harness crash handling, multi-window safety, and restarts.** A crash now notifies you and sweeps stale browser tabs instead of being read as another window's stop; a timed-out boot terminates its process and clears its record.
- Closing or reloading an idle second window no longer wipes the owning window's record and kills its harness; uninstall and install or update refuse to touch a harness running or booting in another window.
- `Restart Harness` and restarts triggered from settings now enforce start gates and report errors.
- **Harness adapter, usage accounting, and security.** Hand-edited `serverUrl` values (such as a trailing `/v1`) are normalized, and per-model `autoContinueRetries` is respected.
- Delayed harness traffic now counts under the day it completed, and `external-usage.json` merges across windows to stop double-counting and lost reset barriers.
- Editor terminal calls now wait for shell integration and serialize concurrent commands; MCP instructions use qualified tool names, so subagents no longer fail with `unknown tool "run_terminal"`.
- The harness panel locks `script-src` without `'unsafe-inline'`, Debug logs redact the harness UI bearer token, and embed-proxy beacons reject cross-site iframe requests.
- **OpenRouter, streaming, and auth rotation.** `Test & Refresh Models` clears the OpenRouter catalog cache before probing, so newly added models appear on the first run; effort ladders sort highest-first, so fallback default modes pick the highest effort.
- SSE chunks split immediately before a literal `data:` inside JSON content no longer drop tokens, and discovery-generated output-length ladders no longer trigger false `validateConfig` warnings.
- Rotating credentials now retire case-variant duplicate auth headers, so old secrets do not stay in `settings.json`.
- **Model Settings, Model Selector, Dashboard, and setup wizards.** Model Settings keeps pinned OpenRouter providers when endpoint lists fail to load, keeps `defaultMode` synchronized across mode edits, and clears empty `modelModes` instead of persisting `{}`.
- Typing a custom replacements file clears a stale `personality` preset; switching server or model confirms before discarding unsaved drafts; modals support Enter/Escape and `<select>` focus.
- Model Settings allows free-form parameter names once all known parameters are used, refreshes on capture and harness setting changes, and stops polling while hidden.
- Pinning a provider in Model Selector clears a stale `routingMode` and keeps the picker banner honest.
- Dashboard no longer flashes `Loading` on settings edits, no longer shows `idle` on online non-vLLM servers, and writes whole-minute refresh intervals as minutes.
- `Test & Refresh` names parked or mismatched models on `no-match`; `Auto-Configure Model` skips the redundant second confirmation for presets; zero-model server entries no longer dead-end in `Add Server` or mint keyless twins.
- Cancelling the manual context-window prompt cancels quietly; Clean Sessions refuses empty destructive modals; Deep-Dive keeps Find highlights across refreshes and closes stale panels after a backend change.
- **Config migrations.** Stripping `max_tokens` now also clears dangling `defaultMode` and prunes or clears invalid `copilotHarnessMapping` references. Mode migration no longer re-warns on every version bump about custom Local-only modes or findings you already acknowledged.

## v1.40.1

A stale VS Code quirk workaround is gone, and an open recording no longer eats a prompt.

### Fixed

- **A prompt no longer vanishes because you had the recording open.** When another program held the recording file, Windows refused the write, the prompt was lost, and only a `[WARN]` line reached Output.
- A sharing refusal now waits briefly for the file to close before committing; a real failure (no space, read-only volume) still fails at once, and consent flipped off during the wait still abandons the write.
- **The Output Length menu arrives by itself.** VS Code used to build a model's settings menu from a snapshot taken at registration, so a newly added **Output Length** dropdown stayed hidden until a configuration write forced it.
- VS Code now asks the provider for its live registration ([microsoft/vscode#333413](https://github.com/microsoft/vscode/issues/333413), closed, landed in 1.140.0, already this extension's minimum), so the menu appears the moment a model gets one.
- The old workaround, opening the model list and clicking the **Output Length** chip, is retired from the migration notice, the README, the manual, and the update page.
- The menu still never appears in the **Copilot harness**, whose Agent Host bridge drops provider metadata ([microsoft/vscode#340138](https://github.com/microsoft/vscode/issues/340138), open), and no click ever fixed it.

### Changed

- **The count of Microsoft's outstanding fixes is honest.** Five of the six reports this project filed are open, not six, and the closed one is named where the list lives.
- **The harness install step says what it costs.** The progress line now reads "about 1-2 minutes, once per harness version" instead of "first start only": a harness version change reinstalls the runtime.

## v1.40.0

The agent harness that was a separate extension is built into vLLM-Copilot, including in editors with no Copilot.

### Added

- **The DeepSeek Harness is built in.** The **DeepSeek Harness** section under the Dashboard installs and runs the harness itself: **Install DeepSeek Harness…** checks Node.js 24.9.0+, `npm` and `pnpm` and names what is missing before downloading anything.
- The download runs once, in a few minutes. Afterwards the section is the control panel: open, another view, start, stop, restart that drains in-flight requests, install or update, logs, status, settings, uninstall, and the whale pill reaches a harness view from anywhere in the window.
- Nothing of the harness exists before you install it: no folders, no pill, no timers, no notifications.
- **It works without Copilot.** Editors like VSCodium (from Open VSX) get the harness as a complete agent on your own servers: add a model, install from the sidebar, and the agent runs with its tools and its own session personality control.
- Sessions run in the folder you have open, and the harness editor tools act on that folder.
- **The harness has its own personality, and its own recording.** **Set Harness Personality…** sets a session-wide personality for the harness: Default (upstream prompt untouched), one of four bundled voices, or your own find/replace files, independent of Copilot's per-model presets.
- The voices are **Supportive Mentor**, **Critical Senior Dev**, **Sarcastic Robot**, and **Spartan**: each adds one rule to the prompt identity line and nothing else (two append a style sentence, two replace it with a voice block), stored by portable name so it survives updates.
- **Toggle Harness Prompt Recording** and **Open Harness Recording** add an opt-in recording of the harness's own system prompts, local-only at `.vllm\dsh-system-messages.json` in the workspace: your file, which uninstalling the harness runtime leaves alone, separate from Copilot's `.vllm\system-messages.json`.
- Copilot's personalities, capture file and per-model choices are unchanged; Model Settings labels them **Copilot** and routes to the harness controls.

### Changed

- **The harness commands and settings are renamed.** Commands and settings are now `vllm-copilot.harness.*`, with commands under the **DeepSeek Harness** palette category. Nothing migrates from the old `dsh-bridge.*` settings: set them again.
- **Bridge users: uninstall the old extension, then reload the window.** While **DeepSeek Harness Bridge** (`System-Sciences.dsh-bridge`) is installed, vLLM-Copilot says so and refuses to install or start its own harness.
- The two keep separate storage, so nothing of yours is overwritten; old harness sessions stay in the bridge's storage and are not carried over. Install the harness again from the sidebar.
- **VS Code 1.140 is the minimum.** It is the harness's floor, and this repository supports current editor versions only.

### Fixed

- **The whale pill now opens what it always promised.** A stopped harness once needed two clicks to open its view.
- Now one click means one thing: running reveals the view, stopped starts and opens it, clicking during a start joins that boot and opens when it lands.

## v1.39.0

Model-mode coverage for this year's coding models, so thinking depth comes from the picker instead of hand-edited JSON.

### Added

- **The DeepSeek Harness, one click away.** A new **DeepSeek Harness (New, Alpha)** section sits under the Dashboard: until the bridge is installed it explains the harness and opens its extension page, where **Install** waits.
- Once installed it becomes the bridge's control panel, led by **Open Harness**: that row installs a missing harness, starts a stopped one and shows the view. It opens itself when the bridge finishes installing, and **Report an Issue** is in the list.
- **Sixteen new presets, all 2026 releases.** NVIDIA Nemotron-3 Nano-4B / Super / Ultra and Nemotron-3.5 Lightning / Bolt-74B, Google Gemma 4 (31B, 26B-A4B, E4B, E2B), Tencent Hy4, inclusionAI Ling-3.1-flash / Ling-3.0-flash / Ling-3.0-tiny.
- Also in the set: Qwen3.8-2.4T-A95B, Mistral Large 4 / Small 4, Poolside Laguna XS.2 / M.1 / XS-2.1, Ornith 1.0 / 1.5 and StepFun Step-3.5-Flash.
- Each preset exposes the thinking and effort rungs its chat template accepts, an output-length ladder sized to its documented window, and the sampling its card states, with no sampling where the card states only a range.
- Presets are served live, so existing installations get them without this update.
- **Models reach the Agents window.** On VS Code 1.137 and newer the extension runs in that window with nothing for you to enable.
- Once a model is configured, the Agent Host's bring-your-own-model switch is turned on for you, only where you never set it yourself, so a `false` you wrote stays yours. On 1.135-1.136, which cannot read that declaration, the setting is written in your place instead.

### Changed

- **Modes that are an effort rung are now named with Copilot's own effort value** (`none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, `ultra`), so the picker shows VS Code's wording for the choice, `Think-High` becoming *Extra High*, and nothing stands between that label and the request.
- Modes that are a *behavior* rather than a rung keep their names (`Think-Coding`, `Think-Always`, `Tooling`, `Agent`, `Chat-Fast`) and their alias.
- Bundled presets and newly discovered OpenRouter models use the new names; existing model entries migrate on the next start with their parameters intact, and an older chat needs one mode reselection to refresh its readout.
- **Sampling every mode shares is declared once.** Presets that repeated the same `temperature` / `top_p` / penalties in each mode now state them in `defaultParams`, and only a mode that differs restates its own value. The request each mode sends is unchanged.
- **Behavior modes that are really a rung now answer to that effort level.** `MiniMax-M3` answers `medium` with `Think-Adaptive`, `Step-3.5-Flash` answers `low` with its colder `Chat-Fast`, Qwen3.6 27B and 35B-A3B answer `medium` with `Think-Coding`, and Nemotron-3 Nano-4B `Tooling` and Ornith `Think-Code` gained their first alias.
- `Poolside Laguna-S-2.1` lost its `Think-Code` mode, which sent byte-identical parameters to `Think-General`: one request, not two.
- Modes that are a *domain* rather than a depth keep only the recommended default aliased: `Agents-A1` (General / Coding / Science, all thinking-on), because an effort label there would promise a depth the request does not have.
- **A broken model entry says so.** A misspelled or leftover field in a `vllm-copilot.models` entry now shows an error in `settings.json` instead of being ignored, and `id` and `server` must be non-empty.
- Unknown request parameters still reach the server untouched; the four keys the extension owns (`model`, `messages`, `stream`, `stream_options`) are marked forbidden where you type them.

### Fixed

- **Qwen3.8 had no Low rung.** The 27B and Flash-Next presets offered only `xhigh` and `medium` although their chat template accepts `low`. Both now offer a `low` mode sending `reasoning_effort: "low"`, and Copilot's Low choice lands on it.
- **A harness mapping could vanish whole.** When the default mode was already an effort value (`high`), a mapping aliasing a behavior mode (`low` → `Tooling`) was rejected entirely, taking your aliases with it. A default mode that names its own effort now needs no alias.
- **The mode-migration notification named the wrong version.** It read "vLLM-Copilot 1.38.0" whatever you had installed; it now names the version that ran the migration.
- **A mode the model lacks no longer strips the request.** Selecting a mode renamed or removed by a preset update, or an unsupported effort level, applied no parameters: a thinking model silently stopped sending its thinking flags, only a WARN line in Output.
- Such a selection now falls back to the model's own default mode and logs the substitution.
- **Personalities left Microsoft's safety sentences in the prompt.** The policy lines (`Follow Microsoft content policies.`, `Avoid content that violates copyrights.`, the harmful-content refusal) survived every personality preset, Raw included.
- Classic Local chat was affected; the Copilot harness wording never carried that block. The block removals now anchor those lines before the line every persona rewrites.

## v1.38.1

Personality presets keep working when Microsoft renames the Agents-window prompt under us.

### Fixed

- **Personalities lost their identity in the Agents window.** Rules anchored on the old Copilot prompt text stopped matching, so the model kept Microsoft's identity and the code-change rules stayed unmodified. The rules now anchor the current wording. Classic chat was never affected.

### Known Issue

- **The Agents window sends at most 128 tools (VS Code bug, not ours).** Agent Host fixes that ceiling for every BYOK request. "Configure Tools" in the warning is the only lever; a chat on **Local** sends every tool. Reported upstream as [microsoft/vscode#347351](https://github.com/microsoft/vscode/issues/347351).
- Other open reports there: [microsoft/vscode#340138](https://github.com/microsoft/vscode/issues/340138) (model modes and Output Length missing in the Agents window), [microsoft/vscode#333413](https://github.com/microsoft/vscode/issues/333413) (picker settings stale after an update), [microsoft/vscode#333802](https://github.com/microsoft/vscode/issues/333802) (subagents reject BYOK models), [microsoft/vscode#326597](https://github.com/microsoft/vscode/issues/326597) (historical thinking parts dropped), [microsoft/vscode#321761](https://github.com/microsoft/vscode/issues/321761) (reserved output room ignores the configured output cap).

## v1.38.0

Keep model modes selectable across Copilot harnesses and give them stable, space-free identifiers.

### Added

- **An update guide inside VS Code.** A Markdown preview opens once per installed version for both fresh installs and upgrades, replacing the old picker explainer.
- **Copilot harness mode mapping.** Explicit preset mappings expose standard effort choices that select the original mode parameters. Local retains unmapped modes and Output Length.
- **Wire-safe mode identifiers.** Bundled and newly discovered OpenRouter modes use names such as `Think-Coding` and `No-Think`.
- Existing recognized names and compatible mappings migrate automatically, with a notification, and keep custom parameters; only the exact known old DeepSeek V4 Pro and Agents-A1 mode definitions are repaired. Existing chats may need one mode reselection to restore the picker readout.

### Changed

- **Poolside sampling follows checkpoint defaults.** Removed the preset's custom temperature, top-p and repetition-penalty overrides. Both thinking presets remain available.
- **Agents-A1 preset drops `preserve_thinking`.** Its official chat template ignores the flag; reasoning is retained only within the current turn.

### Fixed

- **DeepSeek V4 Pro `No-Think` turns reasoning off.** Since v1.33.2 the mode relied on omitting the reasoning controls, and current vLLM defaults to thinking on, so it kept reasoning anyway. It now sends `reasoning_effort: none` and `thinking: false`.

## v1.37.6

The thinking stream stops splintering. Reasoning shows as one block, and its token count reaches VS Code.

### Fixed

- **One thinking block per thinking burst.** Reasoning no longer splinters into a column of "Thought for 1s" sections between tool calls.
- **Reasoning tokens counted.** When the vLLM server reports a reasoning-token breakdown (launched with `--reasoning-parser`), it now reaches VS Code's model usage views.

## v1.37.5

The extension starts again. Version 1.37.4 failed at startup, so the Dashboard and the vLLM models were missing.

### Fixed

- **Startup works again.** Models and the Dashboard appear after the update.

## v1.37.4

The preset catalog catches up with the model zoo: two new presets, one graduation, one sampling repair.

### Added

- **Kimi K3.1 Pro preset.** Thinking is always on; modes are **Think (Max / High / Low)** with Moonshot's fixed sampling (temp 1.0, top_p 0.95), 1M context, output from 131K down.
- **MiniMax M3.1-Flash preset.** M3.1 switched its thinking control from M3's `thinking_mode` to `reasoning_effort` (low through max), so it gets its own preset; official sampling temp 1.0, top_p 0.95, no top_k.

### Changed

- **Qwen3.8-27B preset is verified, not draft.** Its released card confirms vision input, and the output ladder now starts at 131K.

### Fixed

- **DeepSeek-V4.1-Flash thinking sampling.** Thinking modes now send top_p 1.0, the value the model's refresh card pins; they previously sent 0.95.

## v1.37.3

Priority scheduling reaches the model settings, and model search learns to handle spaces.

### Added

- **Request priority for vLLM servers.** A new `priority` parameter, in Model Settings → Default Params or `defaultParams`, sends the field vLLM uses under `--scheduling-policy priority`: lower = scheduled sooner, negative outranks the default 0. Without that flag any non-zero value is rejected, so leave it unset.

### Fixed

- **Spaces in model search now work.** In the Model Selector and the Model Settings dropdown, every space-separated word in the search must match, in any order: `qwen 3.8` finds `qwen/qwen3.8-flash`. Before, a search containing a space matched nothing at all.

## v1.37.2

Copilot redesigned the model picker. One explainer shows where models and menus live, and why the chat needs **Local**.

### Added

- **A one-time explainer for the new model picker.** One line: switch the chat to **Local** and pick your model under the **vLLM-Copilot** tab; one click opens the annotated picture in the README. Shown once; it replaces the v1.37.1 Agent Host note.

### Known Issue

- **Model Mode and Output Length disappear in Agent Host sessions (VS Code bug, not ours).** Those submenus, the model icon and the price line vanish; what you configured is still sent. Switch the chat to **Local**, start a new chat, or use **Manage Models…** ([microsoft/vscode#340138](https://github.com/microsoft/vscode/issues/340138)).

## v1.37.1

VS Code hides Model Mode and Output Length in Agent Host sessions; this release says so. No behaviour changed.

### Added

- **A one-time note about Agent Host sessions.** Such a session shows your models without their menus; the notice says so in one line with a pointer to the report. It appears only while Agent Host model access is on, and never repeats.

### Known Issue

- **Model Mode and Output Length disappear in Agent Host sessions (VS Code bug, not ours).** Those submenus, the model icon and the price line vanish; what you configured is still sent. Use **Manage Models…** to change a setting, or start a new chat ([microsoft/vscode#340138](https://github.com/microsoft/vscode/issues/340138)).

## v1.37.0

Internal restructuring for dsh integration. Nothing user-facing changed; behavior, features and defaults match v1.36.16.

## v1.36.16

A status bar chip shows the last reply's model, cost and speed. Idea from [@quanghona](https://github.com/quanghona). Also: Clean Copilot Sessions improved.

### Added

- **Last request in the status bar.** A chip shows the last model's glyph and speed; hovering reports that reply's cost, token split, timings and session maxima; clicking opens the Dashboard (`vllm-copilot.statusBar.enabled` to hide). Speed maxima count runs that decoded at least 3 s.
- **Orphaned conversations get their own cleanup entry.** Clean Copilot Sessions gains an entry for conversations belonging to no readable workspace folder; selecting it removes only those.
- **Catalog maintenance can be retried.** **Maintain Copilot catalog** rebuilds the search index and retries compaction without deleting conversations, and stays available even when no sessions remain.
- **Whole-catalog wipe misses nothing.** A confirmed wipe also removes conversations whose session file is already gone; scoped cleanup warns about those instead of guessing where they belong.
- **Memory cleanup stays available.** Copilot memory options remain selectable after the session history is gone, and the summary says what was deleted, absent or failed.

### Changed

- **The extension is workspace-only.** In a remote window (SSH, WSL, containers) it now runs on the remote machine, so `localhost:8000` keeps meaning your server instead of your laptop.
- **The model picker shows what a model costs.** Hovering a model reports its configured price per 1M tokens, such as `$0.30 in · $1.20 out`. Models without configured rates show nothing new.
- **Cost is USD only.** Set Cost no longer offers a second currency, and a stored `AI Credits` value now renders as that literal label rather than a wrong `$`.

### Fixed

- **Clean Copilot Sessions now actually deletes your conversations.** Before, it removed only the session list and every prompt and reply stayed readable in Copilot's database. It now deletes the text and folders too, and compacts the database; memory is kept unless you opt in.
- **First-model setup reaches Agents.** Models added after startup now enable Agent Host access automatically.
- **Model Settings survives a hand-edited value.** A quote character in a numeric field broke the settings form; such values now display correctly.
- **The Dashboard no longer prints a dollar sign on a non-dollar rate.** A model priced in another currency showed `$` in the Pricing row while the totals beneath it showed the real unit.

## v1.36.15

Correct the release notes and retry documentation shipped with v1.36.14; the tool-schema repair and stream-failure retry are unchanged.

## v1.36.14

Make provider-backed chats survive strict tool schemas and replayable early stream failures without requiring a new chat.

### Added

- **Tool parameters injection.** Some providers reject tool definitions lacking `parameters` with a 502 mid-stream. A global setting `fixEmptyToolParameters` (on by default) injects an empty object schema into every tool that lacks one; turn it off in Settings → vLLM-Copilot → Diagnostics if a provider prefers the bare form.

### Fixed

- **Mid-stream server-error retry.** A provider that commits an HTTP 200 then dies before any answer text or tool call reaches Copilot now gets the same request retried within the existing `autoContinueRetries` budget. A partial turn stands and the error surfaces normally.

## v1.36.13

One thousand downloads. Thank you for riding with us.

### Added

- **Video guides.** Four short walkthroughs (Getting Started, Server Dashboard, System Prompt Replacement and Personalities, OpenRouter Integration) are linked at the top of the README as a clickable grid.

## v1.36.12

### Fixed

- **Auto-Configure works before the first model exists.** With only servers configured, picking a server-reported model in Model Settings and clicking Auto-Configure answered "No models configured" and stopped; it now runs discovery on that server and offers to save the model.
- **Model Settings now shows the models your server serves.** The list was fetched separately in one attempt, so a miss left the dropdown empty until you changed a setting. It now reads the same live poll the dashboard runs, so a missed fetch recovers by itself.
- **Remove Model is greyed out for unconfigured models.** Such a model has no settings entry to remove.
- **OpenRouter model data downloads once per session, not every refresh.** The dashboard re-downloaded the ~700 KB model catalog every poll for every OpenRouter server, which invited rate-limit lockouts, failed model fetches, and Model Selector timeouts. **Test & Refresh** still re-downloads it on demand.
- **Cancelling the OpenRouter model picker keeps the server.** Adding openrouter.ai with your key now registers the server up front, so quitting the model picker or a failed catalog download leaves the server configured and you can pick a model later.

## v1.36.11

The Model Selector becomes a complete model list that only plots the benchmark-scored ones.

- **Model Selector lists every OpenRouter model.** Everything is searchable; a model without benchmark data shows one row at catalog price with quality `-`. Selecting it loads its provider rows as before.
- **Searching highlights instead of deleting.** The chart keeps all its dots while you type; matches get a ring, Enter picks the best one.
- **One search in both Webviews.** Model Selector and the Model Settings dropdown now share the same typo-tolerant matcher: `dskv4` finds `deepseek/...-v4`.
- **Tool-calling and image-input filters.** Two checkboxes narrow list and plot. Tool-calling is on by default, image input off.
- **Sortable columns.** Click a header to order models by name, price, context, latency, throughput or quality; click again to reverse.
- **OpenRouter no longer goes red on one slow probe.** Health now uses a small key check instead of the ~1 MB catalog download; a failing catalog is only a yellow warning. Any transient probe failure keeps the last good reading for three polls.
- **OpenRouter models stay in the Model Picker when the catalog download fails.** The last good catalog carries the picker until the next success.
- **A model OpenRouter removed is marked on the Dashboard.** Red marker, "not on OpenRouter anymore", tooltip points to the Model Selector for a replacement.
- **The custom headers box masks its input like the API key box.** Format errors still show live under the box, and a rejected paste is called out as possibly truncated.
- **Big-output models no longer squeeze the prompt.** Newly added models with an output budget over 16k get an Output Length menu (halving steps down to 16384) with a default near 10% of the window. Preset budgets are re-fitted to the context window the server reports.

## v1.36.10

minor UI improvement:

- **Restart Window button on the server migration dialog.** When the extension cannot adopt your servers into the registry and a restart would fix it, a dialog now blocks until you answer, with a one-click **Restart Window**. Before, a plain notification vanished after a few seconds.

## v1.36.9

Support for servers behind metadata-stripping gateways, personalities stored by name, webview styling fixed, and a bogus startup error removed.

### Added

- **Servers behind metadata-stripping gateways are supported.** Such a gateway serves models through `/v1/models` but drops vLLM metadata (`max_model_len`, `/version`, sometimes `/metrics`). It was previously rejected as "Unsupported server"; it is now detected as OpenAI-compatible.
- When a served model reports no context window, you are asked once and the value is stored on the model entry as `contextWindow`. A server-reported window always wins; if the gateway starts reporting later, the stored value is ignored.
- **Test & Refresh** offers the same repair (**Set Context Window**) for already-configured models, and the Dashboard shows the stored window wherever the server reports none. A vLLM-type server answering 404 on `/health` while `/v1/models` works shows online, its Backend label **OpenAI-compatible** until `/version` answers.
- **Personalities are stored by name.** A shipped personality is written as a portable `personality` name (e.g. `"Sarcastic Robot"`) on the model entry instead of an install-folder path, so configs survive extension updates and machine syncs. Existing path references migrate at startup; custom files keep working via `systemMessageReplacementsFile`.

### Fixed

- **Webview styles are no longer silently blocked.** The Model Settings, Deep-Dive and Model Selector Webviews emit some styles inline, and their Content-Security-Policy did not allow them, so parts of those screens lost their intended look. The policy now permits inline styling.
- **Startup no longer logs a bogus API-proposal error.** Every window logged `CANNOT USE these API proposals 'chatProvider, languageModelThinkingPart'`; the declaration granted nothing, so it is gone and behavior is unchanged.

### Known Issue

- **Extension icons blank in Remote-SSH windows.** On VS Code 1.136/1.137, icons of extensions installed on the remote host (vLLM sidebar icon and model-picker glyphs included) fail to load over Remote-SSH; local and WSL windows are unaffected. The fix ships in VS Code 1.138 ([microsoft/vscode#334144](https://github.com/microsoft/vscode/issues/334144)).

## v1.36.8

Small one: OpenRouter models wear their own face in the Copilot model picker.

### Added

- **OpenRouter models get their own picker icon.** Models served by an OpenRouter server now show the OpenRouter glyph in the Copilot model picker instead of the project V, so you can see at a glance which models route through OpenRouter.

## v1.36.7

The OpenRouter Model Selector: every model OpenRouter serves, per provider, scored for quality and cost.

### Added

- **OpenRouter Model Selector.** Right-click an OpenRouter server in the Dashboard → **Model Selector**. Every benchmark-scored model is plotted per serving provider: quality against the cost of a heavy day (100M prompt tokens).
- Cost is computed from your own token mix (cache hit share, output share, prompt size, all adjustable), so cheap cache reads outrank cheap headline prices and long-context price jumps are folded in. Your configured models are marked and price under their own prompt-cache setting.
- Models served by several providers collapse into one row (cheapest price, biggest window) and open to show each provider's latency, throughput and uptime; time-of-day pricing is flagged; add a model to your config from the same screen.
- **OpenRouter session affinity.** Every chat now sends its stable Copilot conversation id as OpenRouter's `session_id`, so turns and retries of one chat land on the same route and cache, without merging separate chats.
- **Anthropic prompt caching on OpenRouter.** `anthropic/*` models send the cache directive by default: 1.25x write on the first turn, about 0.1x on later turns. The per-model **Prompt cache** dropdown switches to the 1-hour TTL (2x write, turns more than 5 minutes apart) or turns caching off.

### UI/UX Improvements

- **Model Settings as cards.** Identity, personality and system-prompt areas sit in cards; **Auto-Configure** is the primary action and **Remove Model** is styled destructive.

### Fixed

- **Models come back on their own after an outage.** Models stayed gone from the picker after an internet outage. While configured models are missing, the extension now re-probes quietly every 30 seconds and updates the picker when they return, with no **Test & Refresh Models** click needed; healthy lists cost no background traffic.

## v1.36.6

### Fixed

- **Your personality stays recognized after an update.** Since 1.36.4 some models showed their applied preset as "(user file)" after updating, even though the personality still worked. That mislabel is gone: presets are recognized again, and "(user file)" now appears only for files you attached yourself.

## v1.36.5

### UI/UX Improvements

- **Draft positions under Spec Decode.** The **Spec Decode** server row expands to a **Draft positions** row showing how acceptance probability decays across the draft's depth, from vLLM's per-position counter. A steep early drop means the draft length runs past what the target model keeps.
- **OpenRouter rows open their web page.** Right-click an OpenRouter server row → **Open** opens openrouter.ai, a model row opens that model's page, the **Account** row opens your OpenRouter profile settings. Model and Account rows carry the button inline too.

### Fixed

- **The MTP row is now Spec Decode.** The metrics behind it are method-agnostic, so an EAGLE, Medusa, or n-gram server was labeled after the wrong method, and the tooltip claimed MTP and speculative decoding were the same thing.

## v1.36.4

The Dashboard should stop lying about dead servers, and personality files can be user-generated.

### Added

- **Bring your own personality.** Two new buttons on the Personality card in Model Settings: **+ New** opens a ready-made personality template in an unsaved editor (save it wherever you like); **Load** attaches any replacements JSON to the model.
- An attached file is validated at pick time, and every edit you save applies on the next request, no re-attach.
- Replacement files can pull in other files: an `{ "include": ... }` entry splices another file's rules in at its position; an include is only ever a path.
- The dropdown reads the global `personalities/` folder, seeded from the shipped presets at every start and otherwise never touched, so any personality file you put there appears too. An attached user file shows in the dropdown as what it is, not as Default.

### Fixed

- **Offline servers go red again.** A dead server now turns red within one poll (5 s at worst); before, it spun "Loading" forever instead of the red **Offline** dot. Unfolded, it names the reason: **Cannot connect**, or the health-check status it actually got.

## v1.36.3

### Added

- **A disclaimer.** [DISCLAIMER.md](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/DISCLAIMER.md) states that the extension provides no security or safety guardrails, filters nothing (prompts, output, tool calls, agent actions), guarantees no absence of bugs, and does not stop, sandbox or review what a model does with your tools, files and commands.
- **OpenRouter funds on the server line.** An online OpenRouter server shows its available funds in the Dashboard server row, read from that entry's credential, so several servers with different keys show their own balances. Unfolding still gives the full account breakdown.

## v1.36.2

The Move menus should only offer moves that can actually happen.

### Fixed

- **Move ↑ / Move ↓ only appear when they can do something.** The first server's menu no longer offers Move Up, the last one's no longer offers Move Down, and a lone server offers neither.

## v1.36.1

The server registry landed in 1.36.0; the first thing it owed users was control over how their servers are presented.

### Added

- **Server order is yours.** Drag a server row onto another (drop below the list for the bottom), or use **Move ↑ / Move ↓** in its right-click menu. The order lives in the `vllm-copilot.servers` array, no new setting; the Dashboard and Model Settings follow it.

## v1.36.0 - The server registry

Server facts stored inside every model entry blocked all server-level work; servers become one registry entry each.

### Added

- **Searchable model picker in Model Settings.** OpenRouter's ~400-model catalog is now navigable: click the model dropdown, type to narrow (any part of the id matches), arrow keys move through the matches, Enter or a click selects. Same behavior on every backend.
- **Servers without a model.** A new **vLLM-Copilot: Add Server (no model)** command registers a server on its own, and **Remove Server** sits in the Dashboard's server context menu. Model list and registry never drift apart.

### Changed

- **Breaking: servers are now a registry.** Connection settings (URL, headers, backend type, label) move out of each model entry into a new `vllm-copilot.servers` setting; every model references its server's entry id.
- On first start, models sharing URL + credentials become one entry each; differing credentials stay separate servers. The migration never deletes a settings value; hand-edited leftovers are kept and reported in the Output channel. Rolling back means restoring `settings.json` by hand or an older VSIX.
- **Every entry is its own server.** Two entries on one URL (two OpenRouter keys, two tenants on one gateway) get their own Dashboard node, Deep-Dive panel, backend type, and name. **Rename Server** renames exactly the entry you right-click, OpenRouter entries included.
- **Remove Server** deletes exactly that entry, and still refuses while any model references it. `http://EXAMPLE.com`, `http://example.com`, and `http://example.com:80` are one server. New model ids read `<model> on <server entry id>`, so two models on one host can never collide.
- **Workspace settings override per-project, on purpose.** A `vllm-copilot.models`/`vllm-copilot.servers` copy in a workspace `.vscode/settings.json` replaces your global config for that folder. Command and Dashboard edits write to the layer actually in effect, so edits never vanish into an invisible layer.
- Only override in folders you trust: a repo's settings file decides which servers receive your requests and headers.

### Fixed

- Various bug fixes: Deep Dive no longer revives old credentials after you rotate a server's auth, and the OpenRouter provider list refreshes after a key swap.
- **Test & Refresh is faster and gentler on your servers.** Each server's model list is now fetched once per pass. Ten models on one vLLM box used to mean ten identical requests, and OpenRouter's ~500 KB catalog was downloaded per model per pass.
- **Model Settings lists real models for LM Studio and Ollama.** Each backend is now asked on its own documented endpoint, so Ollama's loaded models and LM Studio's downloads show up, and Test & Refresh matches only models that can actually serve you.

## v1.35.2

### Added

- **Personalities now work in the Agents window.** Your configured personality applies there too: persona voice; the `prohibited_actions` block replaced by a user-owned security protocol (the model surfaces concrete risks, you decide, no silent refusals); no self-assigned "Co-authored-by: Copilot" commit trailer.
- **Raw (Model Natural)** strips the assigned assistant identity on both surfaces instead, classic opener included: no identity, model as trained. **Default** leaves prompts untouched.
- **Personality presets got slimmer.** Boilerplate stripping (safety rules, "your name is GitHub Copilot" identity) now lives in one shared file, applied automatically to every personality, custom replacement files included. Behavior is unchanged; **Default** stays vanilla.

### Changed

- **The model picker now shows only what actually works.** An unreachable server, or a model the server does not currently serve (swap, unload), drops from the picker. It reappears on its own when the server recovers: no reload or refresh. Budgets are never fabricated.

### Fixed

- **Personality updates now reach models that already have one.** Bundled presets are now re-synced on extension startup, so updated preset rules apply without re-picking the personality. User-created personalities are never touched.
- **Consistent "Output Length" label**: the config-schema tool's AI guide and the Model Settings hint now match the actual dropdown.

## v1.35.1

### Changed

- **Agents window support is now in the Marketplace listing**: the extension description advertises it, plus a badge and a promoted README bullet.

## v1.35.0 - Output Length, picker banners & the Agents window

### Added

- **Works in the new Agents window ("Open in Agents")**: your vLLM models now show up in Agent Host sessions; the required VS Code settings are enabled automatically (values you set yourself are never overwritten). Fully restart VS Code once after updating.
- **Output-length picker**: models whose `maxOutputTokens` is an **array** of response lengths get a second model-picker dropdown ("Output Length"), independent of Model Mode. First entry = default; your pick overrides per-mode / `defaultParams` `max_tokens`.
- A shorter pick hands freed tokens back to your prompt; a longer one applies once the context re-resolves, one request later. All 14 bundled presets ship a length ladder; VS Code remembers your choice per model.
- **Model-picker banners**: models whose output budget is clamped by the context window or a provider cap now say so, with the reason, right in the model picker.
- **One-time menu update for existing models**: offered on startup, built from the matching preset or your own configured `max_tokens` values; previewable; nothing changes unless you accept.

### Changed

- **Minimum VS Code raised to 1.128**: required by the model-picker APIs the new dropdown and banners use.

- **GLM-5.3 preset split: the full model is not Flash.** Full GLM-5.3 reuses the GLM-5.2 base (text-only); GLM-5.3-Flash is a separate multimodal model with its own preset, served live via remote preset lookup.

## v1.34.0 - Remote model presets

### Added

- **Live preset lookup**: **Add Server / Auto-Configure** checks a preset index on the vLLM-Copilot GitHub repo and downloads the matching preset, so presets pushed to `main` reach every user the same day, no VSIX release needed.
- The lookup runs parallel to normal discovery, bounded by a 2-second timeout; any failure (offline, firewalled, bad data) silently falls back to bundled presets.
- Remote files pass the same schema guard as bundled ones: only client request-shaping fields are allowed, so a preset can never touch your server URL, headers or backend type.
- **Provenance in the preset confirm dialog**: shows what a preset configures (`notes`), its source and its verification date, for bundled and remote presets alike. A **View Preset File** button opens the exact preset file on GitHub.
- **One dialog, not two**: **Use Preset** now saves the model immediately; a toast confirms and repeats the link to the preset file. HuggingFace auto-discovered configs still get the full review-before-save dialog.

### Changed

- **Preset format v2**: all bundled presets use a versioned envelope (`presetVersion` / `match` / `meta` / `config`). Matching and merge behavior are byte-for-byte unchanged.

## v1.33.2 - New model presets: DeepSeek-V4-Pro, Kimi K3 & MiniMax M3

### Added

- **DeepSeek-V4-Pro preset**: 1M-context text flagship (1.6T/49B). Think (Max) and Think (High) drive its custom template via `chat_template_kwargs` (`thinking` + `reasoning_effort`), No Think sends a plain request. Temp 1.0; top_p 0.95 thinking, 1.0 plain. Budgets 64K/32K/16K. Matches `-0813`, preview and quantized ids.
- **Kimi K3 preset**: first open 3T-class MoE (2.8T/104B), 1M context, native vision. Thinking is always on; modes are Think (Max / High / Low) via top-level `reasoning_effort`. Temp 1.0, top_p 0.95, no penalties, per Moonshot's API. Budgets 64K/32K/16K.
- **MiniMax M3 preset**: 428B-A23B, 1M context, multimodal. Modes Think (Always) / Think (Adaptive) / No Think via `chat_template_kwargs.thinking_mode`; temp 1.0, top_p 0.95, top_k 40. Budgets 64K/32K/16K.

### Changed

- **GLM-5.3-Flash preset renamed to GLM-5.3**: the generic id covers GLM-5.3 and GLM-5.3-Flash alike via substring matching.
- **Preset headers are client config only**: hosting tips (serve flags, hardware, docker recipes) removed from all presets.

### Removed

- **`DeepSeek-V4-Flash-0731` preset**: identical to the generic DeepSeek-V4-Flash preset, which already matches that id by substring.

## v1.33.1 - New model presets: Qwen3.8-Flash-Next & GLM-5.3-Flash

### Added

- **Qwen3.8-Flash-Next preset**: new `qwen4_exp` family (125B-A6B MoE, multimodal, 262K native context). Modes **Think (Deep)** (`reasoning_effort: xhigh`), **Think (Balanced)** (`medium`) and **No Think**, each with official sampling and its own output budget (32K/32K/16K). YaRN context extension is not assumed; the preset budgets for native context.
- **GLM-5.3-Flash preset**: new `glm5_next` family (320B-A18B, natively multimodal, 1M native context). Thinking is always on, so modes are **Think (Max / High / Low)** via `reasoning_effort` (no No-Think mode, unlike GLM-5.2). Output budgets 64K/32K/16K.
- Both presets match any quantization variant (FP8/NVFP4/GGUF) via substring matching.

## v1.33.0 - Rename servers & V symbol in the model picker

### Added

- **Rename Server**: right-click any server in the Dashboard and give it a friendly name (e.g. `IT Server for GLM5.2`). It shows in the Dashboard tree, Deep-Dive panel title, and the Model Settings server dropdown. Clear it any time to show the URL again.
- **Rename applies to the whole server**: the name is written to every model sharing that server URL, so all its entries stay in sync.
- **Not for OpenRouter**: the fixed `openrouter.ai` relay endpoint can't be renamed (menu hidden there).
- **Your V in the model picker**: every model (vLLM, LM Studio, llama.cpp, Ollama, and OpenRouter) now shows the project's own V icon instead of a generic fallback.

### Fixed

- **Server names survive reconfigure**: re-running Auto-Configure or applying a preset no longer wipes a custom server name.
- **Deep-Dive panels retitle live**: renaming while a Deep-Dive panel is open updates its title immediately.

### Changed

- **Whitespace-safe names**: a hand-edited whitespace-only name is treated as unset and falls back to the URL.

## v1.32.4 - Focus-loss and auth data-safety fixes

### Fixed

- **Add Server headers box stays open**: switching to another app (Teams, email, password manager) to copy HTTP headers no longer auto-dismisses the input and skips them, which made the server probe report "server not reachable". All input prompts now stay open on focus loss.
- **Update Auth no longer wipes your headers**: rotating just the API key (or just the proxy headers) merges into the existing per-model headers, so custom headers like CF-Access survive an auth update.
- **Model Settings no longer loses unsaved edits on a failed save**: the form keeps your changes and the "unsaved" indicator instead of a later unrelated refresh silently discarding them.

## v1.32.3 - Ask Copilot to configure your models; per-mode response limits

### Added

- **Ask Copilot to configure your model**: in chat, say *"configure my Qwen3.6 with Think / No Think modes"* and Copilot writes a valid model entry for you. If it doesn't pick up the schema, type `#vllmModelSchema` to attach it. No files are created.
- **Per-mode response limits**: each model mode can set its own output ceiling (e.g. `"Think": { "max_tokens": 32768 }`). The extension sends it and updates Copilot's context bar when you switch modes.
- **New Manual & OpenRouter guides.**

### Changed

- **Server-native sampling by default**: hard-coded `temperature`/`top_p` are no longer forced on every request. Unset sampling params are left to your backend, which reads the model's `generation_config.json`.

### Fixed

- **Outdated docs**: README, configuration reference, and manual now match how the extension actually behaves.

## v1.32.2 - OpenRouter provider selection & dashboard details

### Added

- **Pin an OpenRouter provider per model**: pick Auto or a specific provider from the model's list; a routing mode (Standard / Nitro / Exacto) applies when Auto.
- **Richer OpenRouter dashboard**: each model shows its provider (status + uptime), per-1M pricing, and total context; the Account node shows invested/available credits and usage over time.
- **Provider limits at a glance**: the Provider dropdown shows each option's context window, output cap, and per-1M cost; a warning icon flags when a cap shrinks your output budget.

### Fixed

- **Clearer server errors**: you now see the HTTP code and the server's real message (e.g. `Server error [402] … fewer max_tokens`) instead of a generic failure.
- **Per-model credentials respected**: models sharing a URL with different auth behave as separate servers everywhere (Model Settings, Dashboard, Deep-Dive).
- **OpenRouter output caps**: models capped at the full window no longer fail every request; models without a reported cap fall back to 10% of the window.
- **Provider dropdown works**: no more stuck-on-Auto; choosing Auto actually clears a pinned provider.
- **Real error reasons shown**: OpenRouter's underlying provider message is surfaced instead of a generic `Provider returned error`.
- **Cost tracking hardened**: negative/invalid values no longer distort your totals.
- **Diagnostics don't leak credentials**: proxy/server URLs are redacted in the shareable report.

### Changed

- **Consistent numbers everywhere**: prices and token counts render with US formatting regardless of locale.
- **Faster OpenRouter setup**: just paste the API key; a model-page URL skips the picker.
- **Simpler TLS advice**: dead workarounds removed; certificate errors point you to **Diagnose Connection**.

## v1.32.0 - OpenRouter backend & configurable first-response timeout

### Added

- **OpenRouter**: add any of ~415 cloud models in a few clicks. Context window, output ceiling, tool calling, pricing, and reasoning modes are resolved automatically; the dashboard tracks your actual spend.
- **Reasoning modes reflect the model**: one Think mode per effort level, plus No Think where supported.
- **Per-model first-response timeout**: how long the server may take to start answering before the request aborts (default 10 min; `0` = wait forever).
- **Dashboard works for every backend**: no more `(degraded)`; each backend shows only the rows it can actually report.
- **Deep-Dive is vLLM-only**: hidden on other backends.

### Fixed

- **Actionable timeout error**: explains the server didn't respond in time and points to the timeout setting.

## v1.31.0 - Honest speed numbers & sturdier metrics

### Added

- **Dashboard Speed row** - pooled output & prefill throughput (tok/s), counting every token including speculative decoding. More honest than the old per-step estimate.

### Fixed

- **Deep-dive histogram parsing** - metrics families are classified correctly, so the numbers you see are real.

## v1.30.0 - Third-party backends, measured throughput & safer auto-config

### Added

- **Third-party backends** - llama.cpp, LM Studio, and Ollama as first-class per-model types. Context windows come from each backend's own endpoint; one that can't report a window isn't served (with an actionable error).
- **Auto-detected backend** - Add Server / Model Settings figure out the `serverType` for you.
- **Measured throughput** - a real "Generation (measured)" row for backends without per-request metrics.

### Fixed

- **No more infinite hangs** - a server that accepts the connection but never responds is aborted after 60s.
- **Cancelled/timeout requests aren't retried** - no pointless 1.5s sleep + doubled timeout.

### Changed

- **Smarter preset matching** - case-insensitive substring match (longest wins), so `NVFP4` variants land on the right preset.
- **Exact model matching** - a model id that isn't served fails loudly instead of being silently forgiven.
- **Test & Refresh flags unresolvable models** with ⚠ instead of a false ✓.

## v1.22.1 - Docs & internal notes

- New pre-release Qwen3.8-27B model config.
- Models are flagged so VS Code routes them as user-credential-served (BYOK), enabling MCP/agent-mode utility flows.

## v1.22.0 - Token & cost usage tracker

- **Track token usage & cost per server** - model-first node with today/all-time totals; updates live after every prompt.
- **Set Cost… / Reset Usage** actions; 90-day history retention.

## v1.21.0 - Cleaner commands & bug fixes

### Fixed

- No duplicate `settings.json` entries; Test & Refresh reports silent failures.
- Diagnostics: no unhandled rejections, no spurious "no output" on cancel, no misattributed proxy/TLS errors.
- Deep-Dive: no duplicate panels or orphaned pollers; the dashboard stops polling a hidden sidebar.
- File logs pruned to the 20 most recent.
- Auto-configure: no false tool-calling claims; preserves token budgets and personality.

### Changed

- **Server Settings** - sticky Save/Revert bar, unsaved-changes indicator, any field clearable.

## v1.20.8 - Test & Refresh consolidation

- One consolidated popup instead of one toast per server.

## v1.20.7 - Supportive Mentor rename

- "Tough Love" is now "Supportive Mentor".

## v1.20.6 - Personality overhaul

- New **Raw (Model Natural)** personality - no persona injected.
- Bundled personalities re-sync on apply; your own are never overwritten.
- Curated picker order; Sarcastic Robot cleaned up.

## v1.20.5 - Personality hardening & picker fixes

- Same model on multiple servers shows as separate picker entries. ⚠️ Re-select the model once.
- Webview save failures no longer surface as unhandled errors.

## v1.20.4 - Global personalities

- Personalities follow you across workspaces and survive upgrades; picker in Server Settings.

## v1.20.3 - Clear personality

- **"Default (no personality)"** clears a model's replacements; active personality marked in the picker.

## v1.20.2 - Server Settings UX

- Auto-Configure works on unconfigured models; **Remove Model** is now per-model.

## v1.20.1 - DeepSeek-V4-Flash-0731 preset

- New preset with model-card sampling parameters.

## v1.20.0 - Engine unification & bug-squash

- **Unified metrics engine** - dashboard and deep-dive share one poll cycle; stops when nobody's watching.
- Add Server: clear three-way dialog (Discard / Run Diagnostic / Keep Anyway).
- Smart URL handling (`host:8000` → http, bare host → https, strips `/v1`).
- Removed 293 lines of dead migration code.

## v1.19.x - Steady polish

- **v1.19.96** - preset matching uses the model id only; `id` is yours.
- **v1.19.95** - auto-continue no longer retries after a pure tool-call turn; cross-org + quantization-agnostic matching; dashboard context-window percentage fixed.
- **v1.19.94** - VS Code floor lowered to 1.122.
- **v1.19.92** - no more nagging about intentionally parked models.
- **v1.19.91** - `-NVFP4` recognized as a quantization suffix.
- **v1.19.90** - Poolside Laguna-S-2.1 preset (Think / No Think).
- **v1.19.86** - `cached_tokens` now read from the correct place (was always 0).
- **v1.19.8** - clear warning + "Install on remote" for Remote-SSH / WSL / devcontainer.
- **v1.19.5** - Last Request details in the dashboard (tokens, timing, throughput; requires server flags).
- **v1.19.4** - repo housekeeping (templates, badges, packaging fix).
- **v1.19.3** - warning when a model family falls back to a heuristic; webview listener leak fixed.
- **v1.19.2** - Server Settings no longer discards `vllmModelId` edits; status bar removed (dashboard covers it).
- **v1.19.1** - per-model settings webview (no manual `settings.json` editing); parameter picker.
- **v1.19.0** - native tree-view dashboard (polling, MTP metrics, context window, throughput).

## v0.18.0 - Historical reasoning

- Forwards historical reasoning content as assistant reasoning.

## v0.17.2 - Personality presets & auto-config hardening

- 5 bundled personality presets; **Set Model Personality** command; auto-config no longer invents sampling params.

## v0.17.0 - System message capture + replacement

- Capture system messages and replace text automatically (find/replace pairs).

## v0.15.x - Chat & packaging fixes

- **v0.15.2** - Test & Refresh offers to correct a mismatched model id.
- **v0.15.1** - Clean Copilot Sessions uses Node's built-in SQLite - no Python runtime needed.
- **v0.15.0** - SSE parsing hardened; fixed a packaging bug that silently stopped registration.

## v0.14.x - Diagnostics & network

- **v0.14.14** - **Diagnose Connection** command; full error causes surfaced in Test & Refresh / Add Server.
- **v0.14.13** - Test & Refresh checks VS Code network-gating settings.
- **v0.14.12** - truncated tool-call arguments are recovered, not lost.
- **v0.14.11** - all extension-side proxy/TLS overrides removed - delegates to VS Code's patched `fetch` (fixes corporate-TLS breakage).
- **v0.14.8** - BYOK utility model support + **Configure Utility Model** command.

## v0.13.x - Simpler setup

- **v0.13.2** - Model Settings Reference command (later removed; docs moved to README).
- **v0.13.1** - proxy support (superseded later by VS Code's patched fetch); composite model IDs.
- **v0.13.0** - unified per-model setup, API-key onboarding, bundled presets, no more global-server config.

## v0.12.x - Per-model everything

- **v0.12.2** - moved server, credentials, sampling, token, and transport settings onto each model. **Breaking (auto-migrated).**
- **v0.12.1** - token budgeting, tool-choice preservation, and config-validation fixes.
- **v0.12.0** - token-level structured outputs (JSON, regex, choices, grammars).

## v0.11.x - Per-model servers

- **v0.11.0** - per-model server URLs, request headers, and API-key overrides.

## v0.10.x - Smarter continuation

- **v0.10.0** - auto-continuation for colon-truncated responses; workspace custom instructions.

## v0.9.x - Auto-continue & error handling

- **v0.9.1** - improved Windows session cleaning.
- **v0.9.0** - configurable auto-continuation for empty responses.
- **v0.8.10** - network-failure handling and inactivity timeouts; stream timeout defaults to off.

## v0.8.9 - Tooling & repo hygiene

- Removed unused tooling, build scripts, and stale configuration.
- Prevented request options from overwriting protected chat fields; better error-body truncation and auto-configure handling.
- Fixed configuration caching, disposal, cancellation, token counting, and connection error reporting; sturdier activation and file-logger error handling.
