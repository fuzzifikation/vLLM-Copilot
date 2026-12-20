# Changelog

## v1.40.10

The harness install stopped judging machines it cannot be right about. One prerequisite in that check was a verdict about a version number rather than a missing tool, and it was the least informed opinion in the chain - the vendor of the thing being installed treats that number as advice. The release also moves the harness onto the vendor's 0.3 line, which is where every upstream fix of the past month lives, and it stops vLLM-Copilot from overruling the harness's own settings pages. Moving a running harness onto a new line is itself an event a user should be able to see coming, so the four places that upgrade used to be silent now say what they are doing.

### Added

- **The harness upgrade says what it is changing.** Installing this build over a running harness moves the harness runtime to another version, and that used to be invisible until it was happening. Four changes: the sidebar's **Install or Update…** row carries the versions (`dsh 0.2.2-rc.5 installed, 0.3.0-rc.4 certified`, or just `dsh 0.3.0-rc.4` when there is nothing to bring current), so the number is readable before a click rather than only in **Show Harness Status**; a start that is about to replace the runtime names both versions in its progress card instead of calling every download "preparing the harness"; a version you put into `vllm-copilot.harness.dshVersion` by hand survives the update, and since this build stages a plugin that dsh loads only on the release it was certified against, such a pin used to boot a harness with no model catalog and one line of explanation in the log, so the start now stops and asks, with a button that clears the pin for you; and a plugin dsh refuses to load, or the profile rows it reports as not activating, arrive as a notification with a **Show Log** button rather than as a line only the output panel ever saw. The version picker also quotes the certified version in its input prompt now, where it quoted one from a past release.

### Fixed

- **A Node version no longer blocks the DeepSeek Harness install.** A machine on Node 22, a line still in LTS maintenance, got `the certified harness needs 24.9.0+` and no download. The floor came from the pinned harness's own `engines.node`, which its vendor ships as advice: npm warns about a mismatch and installs regardless, and the harness does not police the range at runtime either - `@deepseek-ai/dsh@0.3.0-rc.4` prints its version and composes a headless profile on a Node below the range that manifest states (measured 2026-12-17). So the refusal was this extension enforcing a vendor's advisory field stricter than the vendor does, and measuring it against the certified pin while `vllm-copilot.harness.dshVersion` may name a different build. The check now refuses only what actually stops an install - Node.js, `npm` or `pnpm` not being on PATH - and names which one is missing. The version the certified harness asks for is still on that same line beside what your machine reports, because stating a requirement and enforcing one are different acts, and the verdict on the number is yours. A damaged certification file no longer stops the install either: that line used to fail the check, and now it prints without the quoted requirement.
- **`Open Files in Host Editor: off` now applies to the harness's own open gestures.** A file opened through the harness's file list, its Document Preview toolbar or an Edited Files card went to VS Code even with the setting at `off`, because that path handed the open to the editor before asking the extension what the setting said. It asks first now, so `off` leaves the file with the operating system handler, and `code` leaves images and PDFs there too instead of pulling them into an editor tab. Files clicked inside the harness panel already obeyed both rules; these gestures had been ignoring them since 1.40.3.

### Changed

- **The DeepSeek Harness runs the vendor's 0.3 line.** **Install or Update Harness…** downloads `@deepseek-ai/dsh@0.3.0-rc.4`, the version this build was certified against by booting a real harness through our own composition before the pin moved. The certification file and the Node range the install row quotes both come from that version's manifest, so the row now states `^24.22.3 || >=26.13.1` where it stated `>=24.9.0`; as before it states the number and does not enforce it. Three things read differently inside the harness: a native file-open gesture goes through the vendor's desktop file service and still lands in the VS Code window that owns the file; the **Plugins → Official → Subagent** model-selection card is the whole mechanism now that the vendor reads it on every delegation, so its contents come from the model list in your harness snapshot; and a session on the vendor's Chat preset gets a usable system prompt, because our generated profiles restate that preset's persona, which upstream ships as a one-line prompt declaring the assistant to be DeepSeek and suppressing everything else with it.
- **The harness's duplicated settings are gone.** Four switches in VS Code controlled things DeepSeek Harness also shows in its own UI - the default model, the session-title model and its output cap, subagent model selection, and Computer Use - and ours won every argument with that UI, because the generated profile layer is applied after whatever the harness page wrote. Choose those inside the harness now: the model picker in a session header for the default model (the **Models** page is the provider page, for Copilot, DeepSeek and your own endpoints, so it does not list this extension's registry), **Plugins → Built-in plugin settings** (the title plugin, Computer Use) and **Plugins → Official → Subagent**. A key left in `settings.json` does nothing. Two behaviours arrive with the change: a profile that has never named a default model is aimed at your first configured model once, so a new install works before you open any settings, and a session-title call now honours the output cap you set in dsh (4096 tokens by default) instead of discarding it. A fifth key, `ingestIntervalSeconds`, went for the opposite reason: it duplicated nothing, it only set how often a background pass folded finished requests into the usage ledger, and a number whose only power is re-arming a timer is not a choice worth a settings row. That pass now runs every ten seconds.
- **The install row now promises what the check does.** "Checks that Node.js 24.9.0 or newer, npm and pnpm are available" reads "Checks that Node.js, npm and pnpm are available", and the manual and the update page say the same thing.

## v1.40.9

Preparatory support for the Unified Mixers gateway - an upcoming highly efficient Rust gateway fronting several model servers behind one URL and one token. The gateway is in internal testing, so there is nothing to enable here: users not behind one see no change at all. Plus a privacy-side answer for anyone on a managed machine: a **Show Policy Managed by Organization** row that reports what an organization's policy provably changed in the editor, and names what no extension can decide.

### Added

- **Manage Gateway Server (umixer).** A gateway renders no Dashboard row of its own - its backend cards replace it - so this Command Palette entry carries what the row's right-click used to own: rename, auth, ordering, and removal (refused while models still reference the entry). Each backend card gains a **Gateway:** row - the gateway's brand, the entry it answers through, and its version when the gateway reported one - whose click opens the project site; the version row now names the backend that produced the number. The palette entry appears only while a gateway is registered.
- **Show Policy Managed by Organization.** A row in the **Privacy** sidebar for the question a managed laptop raises: which Copilot and Chat settings run with a value your own `settings.json` does not contain. It reads nothing until you click. The click reads the settings this build's `product.json` declares forceable plus the five egress flags, opens the editor's own policy diagnostics, and - only if you allow it - asks the editor to re-pull the policy GitHub holds for your account. It then says what it cannot prove, which is the load-bearing part: a policy also becomes the default the editor reports, so a value your organization pinned and a value you never touched reach an extension as identical bytes, and nothing a client can read shows what GitHub tells your administrator. A value that contradicts a writable settings file is named and counted. Managed-settings files are read for their entry names only, never their values, and the extension never sees a token: the request to GitHub is the editor's own, with the editor's session.

### Changed

- **Harness aliases read what a mode sends, not what it is called.** A descriptively named mode whose own parameters send `reasoning_effort: "xhigh"` now gets the `xhigh` label in the Copilot harness automatically - the wire states the rung, the name no longer decides. A default mode no parameter can name is reported for manual mapping instead of passing silently: the harness can only offer rungs it can label, and silence let a thinking model default its thinking to `none` unnoticed.

## v1.40.8

The Model Selector's quality axes follow the Artificial Analysis index set as of November 2026. AA retired its coding and agentic indices upstream, and their scores now arrive null for every model.

### Fixed

- **Model Selector quality axes follow the Artificial Analysis reindex.** The Coding and Agentic axes had been scoring nothing since the upstream retirement, and the weighted blend - which required all three scores - plotted no model at all. The axes are now Engineering (the coding successor, and the new default), Intelligence, Cyber, Decision, and Multilingual. The completeness rule survives the reindex: a dot or a star still needs real data for the axis it ranks on, nothing is guessed, and Cyber and Decision scores are sparse upstream, so many models honestly show none there.

### Changed

- **The quality blend is gone.** The selector no longer mixes or weights indices: every axis is the one Artificial Analysis score it names, and a model that does not report it simply earns no dot. A redesign of weighted quality - a two-dimensional picker over the whole index set - is planned for another day.

## v1.40.7

Closing one VS Code window no longer kills a shared DeepSeek Harness that another window is still using, and Copilot instruction files injected mid-turn now coalesce cleanly in the harness transcript.

### Fixed

- **Shared DeepSeek Harness survives closing the window that started it.** The harness now launches detached with file-backed logs instead of pipes tied to the spawning extension host, and every open window with the harness installed registers itself in the editor phonebook at activation. Closing any window while another remains open leaves the harness running; the last window out probes the recorded URL and stops it cleanly.
- **Scoped Copilot instructions coalesce per step and render as instruction cards.** Parallel file reads in one agent step now deliver one combined instruction block on the next step instead of one separate injection per read, keep overflow entries queued when a batch hits the 64 KiB budget, and declare the structured instructions source form so the Web GUI renders them as instruction disclosures.

## v1.40.6

Several editor windows share one running harness, and a harness session can run on any provider you configured. This release makes the shared harness honest about both: every window knows the folder you are working in, and the personality you picked reaches every provider. It also closes the gap between the instructions you write for Copilot and the ones the harness actually read.

### Added

- **The harness reads your personal Copilot instructions.** `~/.copilot/copilot-instructions.md` and the `.instructions.md` files under `~/.copilot/instructions/` now reach a harness session, the way they reach a Copilot chat. Guidance kept outside the repository applied in one interface and vanished in the other.

### Changed

- **Harness personalities reach every provider.** The four bundled voices and your own persona template files now assemble natively inside dsh (via its `system-prompt/assemble` step), so a voice or template applies to sessions led by GitHub Copilot models or BYOK endpoints as well as your own servers, and shows up in dsh's Trajectory view. Wire-side find/replace rule files stay supported as a dormant `vllmc`-only option.

### Fixed

- **A second editor window opens the harness in its own folder.** Starting the harness from another window reused the one already running, and only the window that started it ever said which folder it was working in - so the harness kept opening the first window's project and the folder you were typing in was not even in the workspace picker. Every window now hands its folder to the harness itself, and again whenever you come back to that window. A folder the harness refuses (deleted, or not a directory) is reported with its own reason instead of being ignored.
- **Folder-scoped repository instructions now reach the harness.** An `applyTo` pattern naming a folder, such as `src/**/*.ts`, matched only files under a top-level `src`, so the same rule guided a Copilot chat and stayed silent in a harness session for every nested package, and it also missed any path whose case differed from the pattern. Matching now follows Copilot: a folder pattern matches at any depth, path case is ignored, brace and bracket groups survive the comma split (`{src,test}/**/*.ts`), and instruction subfolders are searched five levels deep, the same limit Copilot uses.

## v1.40.5

### Added

- **DeepSeek Harness reads Copilot repository instructions.** New harness sessions automatically load `.github/copilot-instructions.md` (deduplicated against root `AGENTS.md` / `CLAUDE.md`) and `.github/instructions/**/*.instructions.md` - always-on `applyTo: "**"` files at session start, and glob-scoped `applyTo` files the first time the agent reads or edits a matching file.

### Changed

- **The DeepSeek Harness install shows its work.** Installing or updating the harness, and the first start after an install, now streams npm's and pnpm's own output live into the **DeepSeek Harness** output panel, which opens by itself the moment an installer starts talking (and stays closed on a warm start, where nothing is downloaded at all). The progress card carries an elapsed clock, so a first run reads as `installing the harness runtime · 1:12` with new lines arriving behind it instead of one frozen sentence about 1-2 minutes. Registry credentials in a custom `.npmrc` are redacted before anything reaches the panel.
- **Uninstall survives a folder Windows will not give up.** When deleting the harness home is refused, the delete now works through it child by child instead of repeating the same whole-tree attempt, private bytes first (`.credentials.yaml`, session transcripts, uploads) and the 1.1 GB package tree last, so a terminal or Explorer window standing inside the folder can no longer keep your own data on disk while the uninstall fails. The report says what is still in there and where the folder is; closing what is standing in it and pressing **Try Again** finishes it.
- **A finished uninstall is now reported as finished.** The report reads the folder, not the error code: when every file is gone and only the empty folder remains (a program standing inside holds even that), you get **uninstalled** with a **Remove Empty Folder** button - and whatever you click, the next editor start deletes the shell. An uninstall that found the folder already deleted, or met a window still installing the harness, answers with plain news instead of an alarm.
- **Uninstall from any window, even the one that did not start the harness.** Instead of telling you to "stop it in the other window first" - a dead end when that window has since reloaded or closed - the uninstall offers to stop the running harness itself, with its own confirmation naming any in-flight requests.

## v1.40.4

### Added

- **Privacy sidebar section (under the V icon, collapsed by default).** Shows live read-only status for VS Code/Copilot egress flags, debug file logging, and `.vllm/` prompt recording (with an opt-in `.gitignore` fix), puts **Clean Copilot Sessions…**, **Clean Harness Sessions…** (when installed), and **Clear Debug Log Files** one click away without adding Command Palette entries, and adds an on-demand **Where My Data Lives…** report listing paths and sizes on this machine (including sibling editor installs and `~/.dsh`).
- **Delete DeepSeek Harness sessions for real (`DeepSeek Harness: Clean Sessions…`).** DSH's own session menu stops at Archive (which hides conversations while keeping every byte). Lists every session and subagent run with title, size, turn count, and last-used date, stops the harness first, and removes the transcript along with its projection cache and per-session tool spills - plus explicit opt-ins for orphaned caches, OS-temp snapshots/dead logs, harness `.vllm/dsh-system-messages.json` recordings, attachments once 0 sessions remain, and sidebar registry tidying.
- **Opt-in `.gitignore` protection for prompt recordings.** Enabling **Toggle Harness Prompt Recording** in a git repository where `.vllm/` is not ignored offers an **Add `.vllm/` to `.gitignore`** button (writes nothing unless clicked).

### Changed

- **Cleaner Command Palette.** Before the DeepSeek Harness is installed, `Ctrl+Shift+P` shows only **Install or Update Harness…** instead of eleven harness commands; pure sidebar/toolbar actions (**Start Harness**, **Open Another Harness View**, **Open Harness Settings**, **Close Stale Harness Browser Tabs**) stay out of the palette; and **Open Log File**, **Clear Log Files**, and **Reset Usage** move under **vLLM-Copilot: Utilities**.

### Fixed

- **Thinking mode on new DeepSeek Harness sessions.** Local models now start on one of their own modes instead of carrying an unsupported thinking level from another provider's model (which previously failed the first message with `does not support reasoning effort …` until you picked a mode by hand). A deliberately chosen mode still sticks whenever the default model offers it.

## v1.40.3

### Added

- **Open DeepSeek Harness files directly in your editor (`vllm-copilot.harness.openFilesInEditor`).** Clicking code or text file links in harness chat (with line jumps) or the workspace tree now opens them in your current VS Code, VS Code Insiders, or VSCodium window as separate tabs beside the harness panel, instead of covering the chat or launching a second window. Images, PDFs, and Office files stay in DSH preview by default (`code`); switch to `all` or `off` anytime with no harness restart.
- **Quick editor actions in DSH.** Adds **Open in VS Code** / **VSCodium** and **Open Git Diff** to harness file context menus, plus open buttons on Document Preview, Edited Files cards, and the review tab.

## v1.40.2

DeepSeek Harness gains built-in keyless web search, GitHub Copilot model access, and any-to-any subagent delegation, alongside five new December 2026 presets, Connection Diagnostics work-content egress reporting, and a broad stability, security, and UX hardening pass across the harness, Model Settings, Dashboard, OpenRouter, and config migrations.

### Added

- **Keyless `web_search` in DeepSeek Harness.** The harness ships its own search provider (DuckDuckGo with Bing RSS fallback, plus optional SearXNG, Brave, or Tavily via `VLLMC_SEARCH_*` environment variables) so `web_search` works without a DeepSeek account or key and never sends queries to DeepSeek. Certified against `@deepseek-ai/dsh` `0.2.2-rc.5`.
- **GitHub Copilot models in DeepSeek Harness.** **DeepSeek Harness: Add GitHub Copilot Models…** runs GitHub's device sign-in and adds your signed-in Copilot plan's models as an extra provider door inside the harness without writing tokens or endpoints into config files.
- **Any-to-any subagent model delegation by default (`vllm-copilot.harness.subagentAllowAllByDefault`).** New harness sessions allow any model to delegate subagents to any other configured provider (`vllmc` local/OpenRouter, GitHub Copilot, or BYOK) out of the box so a frontier lead model can delegate work to free local models; turn off to restore vanilla locked-to-parent behavior.
- **One-click Open Harness in Browser and optional auto-start.** **DeepSeek Harness: Open Harness in Browser** (command palette, sidebar row, and sidebar header globe button) starts/adopts the harness and opens it directly in your system browser (with VS Code's native Remote-SSH/WSL port forwarding, no proposed APIs needed). Optional `vllm-copilot.harness.autoStart` (`off` default / `start` / `open`) brings an already-installed harness up automatically when a window opens without ever triggering a cold install.
- **Five presets for the November and December 2026 models.** Qwen4-35B-A3B (vision, 1M context, `xhigh`/`high`/`low`/`none`), Amazon-FMR/Ergo (1.1T MoE, text-only, 1M context), Thinking Machines Inkling-2-Mini (multimodal, its own effort names mapped onto the template's 0.0-0.99 scale), OpenBMB MiniCPM5-15B-A2.5B, and Nanbeige4.3, where the 3B and the 33B ship a byte-identical chat template so one preset covers both. Sampling, thinking switches and tool-call parsing come from each model's own card, `config.json`, `generation_config.json`, chat template and vLLM recipe. Presets are served live from GitHub, so these reach you even before this VSIX.
- **Connection Diagnostics now names what can still leave your machine.** A "Work-content egress" section lists the VS Code settings that post chat content to Microsoft - the Inbox "Needs You" and priority list, opening sessions on web and mobile, BYOK direct endpoints, and the Copilot model router - and counts how many are on. The report only reads them; nothing here touches your editor settings, and your prompts still go only to your own server. The README and Manual carry the same list plus the JSON that keeps them off.

### Changed

- **A version bump no longer reopens the what's-new page.** The page carries its own revision marker now, so it appears when the page is rewritten rather than on every release, and patch updates stay quiet.
- **Structured DeepSeek Harness sidebar.** Renamed to **DeepSeek Harness (Optional)**; shows state-aware daily actions at the top (stopped: Open, Open in Browser, Start; running: Open, Another View, Open in Browser, Restart, Stop), groups the remaining commands into collapsible **Prompts**, **Diagnostics**, and **Maintenance** sections, keeps **Add GitHub Copilot Models…** directly visible at the bottom, and fixes the missing Restart icon.

### Fixed

- **Harness crash handling, multi-window safety, and restarts.** Unexpected harness crashes now notify the user and sweep stale browser tabs instead of being misclassified as another window's stop; closing or reloading an idle second VS Code window no longer wipes the owning window's PID record and kills its running harness; uninstall and install/update refuse to touch a harness running or booting in another window; a timed-out boot terminates its process and clears its PID record; `Restart Harness` and settings-triggered restarts now enforce start gates, lifecycle locking, and error reporting.
- **Harness adapter, usage accounting, and security.** Harness requests now normalize hand-edited `serverUrl` values (such as trailing `/v1`) and respect per-model `autoContinueRetries`; multi-window outbox ingestion claims files atomically and merges `external-usage.json` to prevent double-counting and lost reset barriers; delayed harness traffic is bucketed under its completion day rather than ingest day; editor terminal tool calls wait for shell integration and serialize concurrent commands; MCP instructions use qualified tool names so subagents don't fail with `unknown tool "run_terminal"`; the harness panel locks `script-src` without `'unsafe-inline'`; Debug logs redact the harness UI bearer token; embed-proxy beacons reject cross-site iframe requests.
- **OpenRouter, streaming, and auth rotation.** `Test & Refresh Models` clears the OpenRouter catalog cache before probing so newly added models appear on the first run; OpenRouter effort ladders sort highest-first so fallback default modes pick the highest effort; SSE chunks split immediately before literal `data:` inside JSON content no longer drop tokens; discovery-generated output-length ladders no longer trigger false `validateConfig` warnings; rotating credentials now retires case-variant duplicate auth headers so old secrets don't stay in `settings.json`.
- **Model Settings, Model Selector, Dashboard, and setup wizards.** Model Settings preserves pinned OpenRouter providers when endpoint lists fail to load, keeps `defaultMode` synchronized across mode edits, clears empty `modelModes` instead of persisting `{}`, clears a stale `personality` preset when typing a custom replacements file, confirms before discarding unsaved drafts on server/model switches, supports Enter/Escape and `<select>` focus in modals, allows free-form parameter names when all known params are used, refreshes on capture/harness setting changes, and stops polling while hidden. Pinning a provider in Model Selector clears stale `routingMode` and keeps the picker banner honest. Dashboard no longer flashes `Loading` on settings edits, stops showing `idle` on online non-vLLM servers, and formats whole-minute refresh intervals as minutes. `Test & Refresh` names parked/mismatched models on `no-match`; `Auto-Configure Model` skips the redundant second confirmation for presets; zero-model server entries no longer dead-end in `Add Server` or mint keyless twins; cancelling the manual context-window prompt cancels quietly; Clean Sessions refuses empty destructive modals; Deep-Dive keeps Find highlights across refreshes and closes stale panels after a backend change.
- **Config migrations.** Output-length migration clears dangling `defaultMode` and prunes or clears invalid `copilotHarnessMapping` references when stripping `max_tokens` removes modes; mode migration no longer re-warns on every extension version bump for custom Local-only modes or already-acknowledged review findings.

## v1.40.1

A cleanup release that turned up a real one: the workaround for a VS Code quirk that no longer exists is gone, the quirks that still exist are counted honestly, and holding your own recording open could silently eat a captured prompt.

### Fixed

- **A prompt no longer vanishes because you had the recording open.** Both capture files are replaced by renaming a temp file over them, and Windows refuses that replace outright while any other program holds the target open - the editor showing the file, antivirus, a sync client, a workspace indexer. That refusal was swallowed into a `[WARN]` line in Output and the turn's prompt was gone for good, so recording that looked enabled had holes in it and the personality engine got the blame. A sharing refusal now waits briefly for the handle to close before committing; a real failure (no space, read-only volume) still fails at once, and consent that flips off during the wait still abandons the write instead of persisting it.

- **The Output Length menu arrives by itself.** VS Code used to render a model's settings menu from a metadata snapshot taken when the model was registered, so a newly added **Output Length** dropdown stayed hidden until something forced a configuration write - the old advice was to open the model list once and click the **Output Length** chip on the model. VS Code now asks the provider for its live registration instead ([microsoft/vscode#333413](https://github.com/microsoft/vscode/issues/333413), closed), and that landed in 1.140.0 - already this extension's minimum - so the menu appears the moment a model gets one. The chip dance is retired from the migration notice, the README, the manual and the update page. Where the menu still never appears - the **Copilot harness**, whose Agent Host bridge drops provider metadata outright ([microsoft/vscode#340138](https://github.com/microsoft/vscode/issues/340138), open) - no click ever fixed it, and that is where it is tracked.

### Changed

- **The count of Microsoft's outstanding fixes is honest.** Five of the six reports this project filed are open, not six; the closed one is named where the list lives, so adding a reproduction goes to a bug that still bites.
- **The harness install step says what it costs.** "about 1-2 minutes, once per harness version" replaces "first start only": a harness version change reinstalls the runtime, and that progress line is not only for the first start.

## v1.40.0

One extension, two interfaces: the agent harness that used to be a separate extension is now built into vLLM-Copilot, so the people who already run the servers get the agent with them, including in editors that ship no Copilot at all.

### Added

- **The DeepSeek Harness is built in.** The **DeepSeek Harness** section under the Dashboard now installs and runs the harness itself: **Install DeepSeek Harness…** checks Node.js 24.9.0+, `npm` and `pnpm` and names what is missing before downloading anything, then downloads the certified harness once (a few minutes). After that the section is the control panel - open, another view, start, stop, restart that drains in-flight requests, install or update, logs, status, settings, uninstall - and the whale pill reaches a harness view from anywhere in the window. Nothing of the harness exists before you install it: no folders, no pill, no timers, no notifications.
- **It works without Copilot.** Editors such as VSCodium, installed from Open VSX, get the harness as a complete agent on your own servers: add a model, install the harness from the sidebar, and the agent runs with its tools and its own session personality control. It works in the folder you have open - that folder is the project its sessions run in and its editor tools act on.
- **The harness has its own personality - and its own recording.** **Set Harness Personality…** gives the DeepSeek Harness its own session-wide personality: Default (upstream prompt untouched), one of four bundled voices - **Supportive Mentor**, **Critical Senior Dev**, **Sarcastic Robot** and **Spartan**, each one rule on the prompt identity line and nothing else: two append a style sentence under it, two replace it with a voice block - stored by portable name so it survives updates - or one of your own find/replace files, fully independent of Copilot's per-model presets. **Toggle Harness Prompt Recording** and **Open Harness Recording** add an opt-in recording of the harness's own system prompts, local-only in the workspace at `.vllm\dsh-system-messages.json` - your file (uninstalling the harness runtime leaves it be), separate from Copilot's `.vllm\system-messages.json` - how you build harness rules from what dsh actually sends. Copilot's personalities, capture file and per-model choices are unchanged; Model Settings labels them **Copilot** and routes to the harness controls. Details: [manual](docs/manual.md#session-personality--prompt-recording).

### Changed

- **The harness commands and settings are renamed.** Commands are `vllm-copilot.harness.*` under the **DeepSeek Harness** palette category, settings are `vllm-copilot.harness.*`. Nothing is migrated from the old `dsh-bridge.*` settings: set them again.
- **Bridge users: uninstall the old extension, then reload the window.** While the separate **DeepSeek Harness Bridge** (`System-Sciences.dsh-bridge`) is installed, vLLM-Copilot says so and refuses to install or start its own harness. The two keep separate storage, so nothing of yours is overwritten, and old harness sessions stay in the bridge's storage and are not carried over. Install the harness again from the sidebar.
- **VS Code 1.140 is the minimum.** That is the harness's floor, and this repository supports current editor versions only.

### Fixed

- **The whale pill now opens what it always promised.** Clicking it while the harness was stopped started the harness and left you looking at a status bar, so the window you had asked for cost a second click. One click now means one thing in every state: running reveals the view, stopped starts and opens it, and clicking during a start joins that boot and opens when it lands.

## v1.39.0

Model-mode coverage for this year's coding models, so thinking depth comes from the picker instead of hand-edited JSON, with mode names each Copilot harness can actually display - and our own agent harness moved into the sidebar, where the people who already run the servers for it see it without opening an update page.

### Added

- **The DeepSeek Harness, one click away.** A new **DeepSeek Harness (New, Alpha)** section sits under the Dashboard. While our harness bridge is not installed it tells you what the harness is and opens its extension page, where **Install** waits. Once installed it becomes the bridge's control panel, led by **Open Harness** - that one row installs a missing harness, starts a stopped one and shows you the view - with the rest in the order you reach for them, and it opens itself the moment the bridge finishes installing. **Report an Issue** is in the list too: the harness is in alpha, and what testers report is what it runs on.

- **Sixteen new presets, all 2026 releases.** NVIDIA Nemotron-3 Nano-4B / Super / Ultra and Nemotron-3.5 Lightning / Bolt-74B, Google Gemma 4 (31B, 26B-A4B, E4B, E2B), Tencent Hy4, inclusionAI Ling-3.1-flash / Ling-3.0-flash / Ling-3.0-tiny, Qwen3.8-2.4T-A95B, Mistral Large 4 / Small 4, Poolside Laguna XS.2 / M.1 / XS-2.1, Ornith 1.0 / 1.5 and StepFun Step-3.5-Flash. Each exposes the thinking and effort rungs that model's own chat template accepts, an output-length ladder sized to its documented window, and the sampling its card states - and no sampling where the card states only a range. Presets are served live, so existing installations get them without this update.

- **Our models reach the Agents window.** The manifest declares Agents-window support, so on VS Code 1.137 and newer the extension runs in that window with nothing for you to enable, and once a model is configured the Agent Host's bring-your-own-model switch is switched on for you - only where you have never set it yourself, so a `false` you wrote stays yours. On 1.135-1.136, which cannot read that declaration, the setting is written in your place instead.

### Changed

- **Modes that are an effort rung are now named with Copilot's own effort value** (`none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, `ultra`), so the picker shows VS Code's wording for the choice - *Extra High*, not a string the Agents window drops - and nothing stands between that label and the request. A name like `Think-High` plus a translation to `high` bought an extra lookup and a label only one host could show. Modes that are a *behavior* rather than a rung keep their names (`Think-Coding`, `Think-Always`, `Tooling`, `Agent`, `Chat-Fast`) and their alias. Bundled presets and newly discovered OpenRouter models use the new names; existing model entries migrate on the next start with their parameters intact, and an older chat needs one mode reselection to refresh its readout.
- **Sampling every mode shares is declared once.** Presets that repeated the same `temperature` / `top_p` / penalties in each mode now state them in `defaultParams`, and only the mode that differs restates its own value. The request each mode sends is unchanged.
- **Behavior modes that are really a rung now answer to that effort level.** `MiniMax-M3` answers `medium` with `Think-Adaptive`, `Step-3.5-Flash` answers `low` with its colder `Chat-Fast` recipe, Qwen3.6 27B and 35B-A3B answer `medium` with `Think-Coding`, and the Nemotron-3 Nano-4B `Tooling` and Ornith `Think-Code` modes gained their first alias - before, the Agents window offered those models only its own effort names and never reached the mode. `Poolside Laguna-S-2.1` lost its `Think-Code` mode, which sent byte-identical parameters to `Think-General`: one request, not two. Modes that are a *domain* rather than a depth (`Agents-A1`: General / Coding / Science, all thinking-on) keep only the recommended default aliased, because an effort label there would promise a depth the request does not have.

- **A broken model entry says so.** A misspelled or leftover field in a `vllm-copilot.models` entry now shows an error in `settings.json` instead of being quietly ignored, and `id` and `server` must be non-empty. Unknown request parameters still reach the server untouched; the four keys the extension owns (`model`, `messages`, `stream`, `stream_options`) are marked forbidden where you might type them.

### Fixed

- **Qwen3.8 had no Low rung.** The 27B and Flash-Next presets offered only `xhigh` and `medium`, although their chat template accepts `low`, so the mode list never showed it. Both now offer a `low` mode sending `reasoning_effort: "low"`, and Copilot's Low choice lands on it.
- **A harness mapping could vanish whole.** On a model whose default mode was already an effort value (`high`), a mapping that aliased a behavior mode (`low` → `Tooling`) was rejected entirely, taking the aliases you wrote with it: the rule demanded an alias for the default mode, and only a forbidden identity entry (`high` → `high`) could supply one. A default mode that names its own effort now needs no alias.
- **The mode-migration notification named the wrong version.** It read "vLLM-Copilot 1.38.0" whatever you had installed; it now names the version that actually ran the migration.
- **A mode the model does not offer no longer strips the request.** Selecting a mode that a preset update renamed or removed - or an effort level the model has no mode for - applied no mode parameters at all, so a thinking model silently stopped sending its thinking flags, with a single WARN line in Output as the only trace. Such a selection now falls back to the model's own default mode and logs the substitution.
- **Personalities left Microsoft's safety sentences in the prompt.** Every persona rewrites the block's last line ("Keep your answers short and impersonal.") before the shared boilerplate removals run, so the whole-block removals never matched and the policy lines (`Follow Microsoft content policies.`, `Avoid content that violates copyrights.`, the harmful-content refusal) survived the personality - in every preset, Raw included. The block removals now anchor the lines before the one personas rewrite. Classic Local chat was affected; the Copilot harness wording never carried that block.

## v1.38.1
Personality presets keep working when Microsoft renames the Agents-window prompt under us.

### Fixed

- **Personalities lost their identity in the Agents window.** The Copilot harness rewrote its system prompt - the identity line became "Copilot SDK" (was "Copilot CLI runtime") and the code-change rules were reworded - so the preset rules anchored on the old text silently stopped matching: the model kept Microsoft's identity instead of your persona's, and the code-change rules stayed unmodified. The affected rules now anchor the current wording. Classic chat was never affected.

### Known Issue

- **The Agents window sends at most 128 tools (VS Code bug, not ours).** Agent Host hard-codes the ceiling for every BYOK request, keeps the tools already called plus a prefix of the list, and leaves a provider no way to declare its model's real tool limit. "Configure Tools" in the warning is the only lever inside the Agents window; a chat on **Local** sends every tool. Reported upstream as [microsoft/vscode#347351](https://github.com/microsoft/vscode/issues/347351). Our other open reports there: [microsoft/vscode#340138](https://github.com/microsoft/vscode/issues/340138) (model modes and Output Length missing in the Agents window), [microsoft/vscode#333413](https://github.com/microsoft/vscode/issues/333413) (picker settings stale after an update), [microsoft/vscode#333802](https://github.com/microsoft/vscode/issues/333802) (subagents reject BYOK models), [microsoft/vscode#326597](https://github.com/microsoft/vscode/issues/326597) (historical thinking parts dropped), [microsoft/vscode#321761](https://github.com/microsoft/vscode/issues/321761) (reserved output room ignores the configured output cap).

## v1.38.0
Keep model modes selectable across Copilot harnesses and give them stable, space-free identifiers.

### Added

- **An update guide inside VS Code.** A Markdown preview opens once per installed version for both fresh installs and upgrades, replacing the old picker explainer.
- **Copilot harness mode mapping.** Explicit preset mappings expose standard effort choices that select the original mode parameters. Local retains unmapped modes and Output Length.
- **Wire-safe mode identifiers.** Bundled and newly discovered OpenRouter modes use names such as `Think-Coding` and `No-Think`. Existing recognized names and compatible mappings migrate automatically, with a notification; custom parameters are kept, and only the exact known old DeepSeek V4 Pro and Agents-A1 mode definitions are repaired. Existing chats may need one mode reselection to restore the picker readout.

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

- **Request priority for vLLM servers.** A new `priority` parameter (Model Settings → Default Params, or `defaultParams` in settings) sends the request-body field vLLM uses under `--scheduling-policy priority`: lower = scheduled sooner, negative outranks the default 0. On a server without priority scheduling any non-zero value is rejected, so leave it unset unless you started vLLM with that flag.

### Fixed

- **Spaces in model search now work.** In the Model Selector and the Model Settings dropdown, every space-separated word in the search must match, in any order: `qwen 3.8` finds `qwen/qwen3.8-flash`. Before, a search containing a space matched nothing at all.

## v1.37.2
Copilot redesigned the model picker, and this release makes the new layout survivable: one one-time explainer shows where the models and the menus live and why the chat must run on **Local** - including for users who saw the narrower v1.37.1 notice, which it replaces.

### Added

- **A one-time explainer for the new model picker.** In one line: switch the chat to **Local** and pick your model under the **vLLM-Copilot** tab. One click opens the annotated picture in the README. Shown once, never again; it also reaches installs that already saw the v1.37.1 Agent Host note, replacing that note so nobody is told twice.

### Known Issue

- **Model Mode and Output Length disappear in Agent Host sessions (VS Code bug, not ours).** A chat running on an Agent Host session - the Copilot CLI harness, including a Local chat that reopening the conversation moved onto it - shows your models without the **Model Mode** and **Output Length** submenus, without their model icon, and without the price line. VS Code substitutes its own entry for the model there and leaves our settings menus out of it. What you configured is still sent with every request. Switch the chat back to **Local** in its session dropdown, or start a new chat, to get the normal entry back; to change a setting meanwhile use **Manage Models…**. Reported upstream as [microsoft/vscode#340138](https://github.com/microsoft/vscode/issues/340138). Until Microsoft fixes it there, there is nothing this extension can do.

## v1.37.1
One reason to install this: VS Code hides your Model Mode and Output Length menus in Agent Host sessions, and this release makes sure you hear the why from us instead of from a bug report. Nothing else about how the extension behaves changed.

### Added

- **A one-time note about Agent Host sessions.** Such a session shows your models without their menus, and the notice says so in one line with a pointer to the report. It appears only while Agent Host model access is on, and never repeats.

### Known Issue

- **Model Mode and Output Length disappear in Agent Host sessions (VS Code bug, not ours).** A chat running on an Agent Host session - the Copilot CLI harness, including a Local chat that reopening the conversation moved onto it - shows your models without the **Model Mode** and **Output Length** submenus, without their model icon, and without the price line. VS Code substitutes its own entry for the model there and leaves our settings menus out of it. What you configured is still sent with every request; to change it use **Manage Models…**, or start a new chat to get the normal entry back. Reported upstream as [microsoft/vscode#340138](https://github.com/microsoft/vscode/issues/340138). Until Microsoft fixes it there, there is nothing this extension can do.

## v1.37.0
Code restructuring that prepares the extension for dsh integration: the model request machinery (config resolution, request assembly, transport, personalities, usage accounting) now lives in a host-neutral core other tools can reuse without the editor. Nothing user-facing changed; behavior, features and defaults match v1.36.16.

## v1.36.16
A new status bar chip shows the last reply's model, cost and speed. Idea from [@quanghona](https://github.com/quanghona) on GitHub. Also: Clean Copilot Sessions improved.

### Added

- **Last request in the status bar.** A chip shows the last served model's glyph (OpenRouter or vLLM) and its generation speed; hovering reports that reply's cost, token split, timings and session maxima, clicking opens the Dashboard (`vllm-copilot.statusBar.enabled` to hide). Speed maxima count only runs that decoded for at least 3 s; shorter replies cannot be timed reliably. Idea from [@quanghona](https://github.com/quanghona) in [#10](https://github.com/fuzzifikation/vLLM-Copilot/issues/10), thanks!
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
Correct the packaged release notes and retry documentation shipped with v1.36.14. The runtime tool-schema repair and early stream-failure retry are unchanged; this version makes the published documentation match their actual behavior.

## v1.36.14
Make provider-backed chats survive strict tool schemas and replayable early stream failures without requiring a new chat. Tool definitions are repaired on every outgoing request, and an upstream failure is retried only before answer text or a tool call has reached Copilot.

### Added

- **Tool parameters injection.** VS Code Copilot omits the `parameters` field for zero-argument tools; some providers (notably Stealth on OpenRouter) reject those definitions with a 502 mid-stream. A new global setting `fixEmptyToolParameters` (on by default) injects an empty object schema into every tool that lacks one before the request leaves. Turn it off in Settings → vLLM-Copilot → Diagnostics if a provider prefers the bare form.

### Fixed

- **Mid-stream server-error retry.** When a provider commits an HTTP 200 then dies before emitting any answer text or tool call (for example, OpenRouter's "JSON error injected into SSE stream" after an upstream crash, load shed, or timeout), the extension now retries the same request within the existing `autoContinueRetries` budget. Once answer text or a tool call has reached Copilot, the partial turn stands and the error surfaces normally instead of risking duplicated output.

## v1.36.13
One thousand downloads. Thank you for riding with us.

### Added

- **Video guides.** Four short walkthroughs (Getting Started, Server Dashboard, System Prompt Replacement and Personalities, OpenRouter Integration) are linked at the top of the README as a clickable grid.

## v1.36.12

### Fixed

- **Auto-Configure works before the first model exists.** With only servers configured, picking a server-reported model in Model Settings and clicking Auto-Configure answered "No models configured" and stopped. It now runs discovery on that server and offers to save the model.
- **Model Settings now shows the models your server serves.** It fetched the model list separately from the dashboard, in one attempt; when that attempt missed, the model dropdown stayed empty until you changed some setting. It now reads the same live poll the dashboard runs, so a missed fetch recovers on the next poll by itself.
- **Remove Model is greyed out for unconfigured models.** Such a model has no settings entry yet, so the button could only confirm a removal and then find nothing to remove.
- **OpenRouter model data downloads once per session, not every refresh.** The dashboard re-downloaded the ~700 KB model catalog every poll for every OpenRouter server, which invited rate-limit lockouts: model fetches failed and the Model Selector timed out. **Test & Refresh** still re-downloads it on demand.
- **Cancelling the OpenRouter model picker keeps the server.** Adding openrouter.ai with your key now registers the server up front, so quitting the model picker (or a failed catalog download) leaves the server configured and you can pick a model later.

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
- **Big-output models no longer squeeze the prompt.** Any newly added model with an output budget over 16k gets an Output Length menu (halving steps down to 16384) with a default near 10% of the window, so a 131k output cap on a 262k model no longer reserves all the space for replies. This includes preset budgets from `model-configs/`, which are now re-fitted to the context window the server actually reports.

## v1.36.10
minor UI improvement:

- **Restart Window button on the server migration dialog.** When the extension cannot adopt your servers into the registry and a restart would fix it, a dialog now blocks until you answer, with a one-click **Restart Window**. Before, it was a plain notification that disappeared after a few seconds, leaving you to find the restart command yourself.

## v1.36.9

Support for servers behind metadata-stripping gateways, personalities stored by name, webview styling fixed, bogus startup error removed. Essentially, this is a workaround for a bad IT setup.

### Added

- **Servers behind metadata-stripping gateways are supported.** Such a gateway serves models through `/v1/models` but drops vLLM metadata - no `max_model_len`, no `/version`, sometimes no `/metrics`. These servers were previously rejected as "Unsupported server". They are now detected as OpenAI-compatible, and when a served model reports no context window you are asked for it once and it is stored on the model entry as `contextWindow`. A server-reported window always wins; if the gateway starts reporting later, the stored value is ignored. **Test & Refresh** offers the same repair (**Set Context Window**) for already-configured models, and the Dashboard shows the stored window wherever the server reports none. A vLLM-type server answering 404 on `/health` while `/v1/models` works is shown online, and its Backend label reads **OpenAI-compatible** until `/version` answers. The prompts state: vLLM always reports `max_model_len`; a stripped one is a server-side defect to fix at the server, and the number you enter is a workaround.
- **Personalities are stored by name.** A shipped personality is written as a portable `personality` name (e.g. `"Sarcastic Robot"`) on the model entry instead of an absolute path into the extension's install folder. Configs survive extension updates and machine syncs. Existing path references to shipped presets migrate to names at startup; custom files keep working via `systemMessageReplacementsFile`.

### Fixed

- **Webview styles are no longer silently blocked.** The Model Settings, Deep-Dive and Model Selector Webviews emit some styles inline, and their Content-Security-Policy did not allow inline styles - Chromium dropped them, so parts of those screens (for example the personality action buttons' layout row) lost their intended look. The policy now permits inline styling and everything renders as designed.
- **Startup no longer logs a bogus API-proposal error.** Every window logged `CANNOT USE these API proposals 'chatProvider, languageModelThinkingPart'`. The `chatProvider` proposal has since graduated to the stable API and the thinking-part class was never gated at runtime either, so the declaration granted nothing - its only measurable effect was that error. It is gone, and behavior is unchanged.

### Known Issue

- **Extension icons blank in Remote-SSH windows (VS Code bug, not ours).** On VS Code 1.136/1.137, icons of extensions installed on the remote host - the vLLM sidebar icon and the model-picker glyphs included - fail to load over Remote-SSH (`net::ERR_FAILED` on the icon files in the developer console). Local and WSL windows are unaffected. This is a VS Code regression that hits every remote extension, tracked as [microsoft/vscode#334144](https://github.com/microsoft/vscode/issues/334144); the fix is merged and ships in VS Code 1.138. Until then there is nothing this extension can do - the icon files are served correctly, VS Code refuses to fetch them.

## v1.36.8

Small one: OpenRouter models wear their own face in the Copilot model picker.

### Added

- **OpenRouter models get their own picker icon.** Models served by an OpenRouter server now show the OpenRouter glyph in the Copilot model picker instead of the project V, so you can see at a glance which models route through OpenRouter.

## v1.36.7

The big one: the OpenRouter Model Selector. One screen showing every model OpenRouter serves, per provider, telling you which are good and which are cheap for the way you actually use them. This release also fixes the picker going mute after an outage, keeps each chat on one OpenRouter route, and makes Claude models cache your prompt instead of paying for it again every turn.

Try it: Right-click onto an openrouter server in the server dashboard and select "Model Selector". Enjoy! (as always: no liability for any pricing mistakes or bugs - you are in charge)

### Added

- **OpenRouter Model Selector.** Right-click an OpenRouter server in the Dashboard → **Model Selector**. Every benchmark-scored model is plotted per serving provider: quality on one axis, the cost of a heavy day (100M prompt tokens) on the other. Cost is not the sticker price: it is computed from your own token mix (cache hit share, output share, prompt size, all adjustable), so a provider with cheap cache reads outranks one with a cheap headline price, and long-context price jumps are folded in. Your configured models are marked, and their rows price under their own prompt-cache setting. Models served by several providers collapse into one row (cheapest price, biggest window) and open to show each provider with its latency, throughput and uptime, time-of-day pricing is flagged, and the model you like is added to your config from the same screen.
- **OpenRouter session affinity.** Every chat now sends its stable Copilot conversation id as OpenRouter's `session_id`, so turns and retries of one chat land on the same route and cache, without merging separate chats.
- **Anthropic prompt caching on OpenRouter.** Copilot resends your whole conversation every turn, and Claude models on OpenRouter do not cache that unless asked, so every turn paid full input price. Now we ask: `anthropic/*` models send the cache directive by default, the first turn pays a 1.25x cache write and later turns read the prompt at about 0.1x. The per-model **Prompt cache** dropdown in Model Settings switches to the 1-hour TTL (2x write, for turns more than 5 minutes apart) or turns caching off.

### UI/UX Improvements

- **Model Settings as cards.** Identity, personality and system-prompt areas sit in clear cards, and the actions say what they are: **Auto-Configure** is the primary action, **Remove Model** is styled destructive.

### Fixed

- **Models come back on their own after an outage.** Since 1.36.0, models stayed gone from the Copilot picker after an internet outage even though the Dashboard showed the server green again: VS Code only re-asks a provider when the provider announces a change, and nothing announced the recovery, so only **Test & Refresh Models** brought them back. While the picker is missing configured models, the extension now re-probes quietly every 30 seconds and updates the picker the moment they return. Healthy lists cost no background traffic.

## v1.36.6

### Fixed

- **Your personality stays recognized after an update.** The goal: the Model Settings dropdown always tells you the truth about which personality a model uses. Since 1.36.4 some models showed their applied preset as "(user file)" after updating, even though the personality itself still worked. That mislabel is gone: your presets are recognized again, and "(user file)" now appears only for files you attached yourself.

## v1.36.5

### UI/UX Improvements

- **Draft positions under Spec Decode.** The goal: see how deep speculation actually pays off. The **Spec Decode** server row expands to a **Draft positions** row showing how acceptance probability decays across a draft's depth, straight from vLLM's per-position counter. A steep early drop means the draft length runs past what the target model keeps.
- **OpenRouter rows open their web page.** The goal: jump from the dashboard to whatever that row is on the web. Right-click an OpenRouter server row → **Open** opens openrouter.ai, a model row opens that model's page, the **Account** row opens your OpenRouter profile settings. Model and Account rows carry the button inline too.

### Fixed

- **The MTP row is now Spec Decode.** The metrics behind it are method-agnostic, so an EAGLE, Medusa, or n-gram server was labeled after the wrong method, and the tooltip claimed MTP and speculative decoding were the same thing.

## v1.36.4

The Dashboard should stop lying about dead servers, and personality files can be user-generated.

### Added

- **Bring your own personality.** The goal: your own system-prompt replacements should work as a real personality, bound to no folder of ours. Two new buttons on the Personality card in Model Settings: **+ New** opens a ready-made, self-explaining personality template in an unsaved editor (save it wherever you like, your own folder, `.vllm/`, your repo), and **Load** attaches any replacements JSON to the model, validated at pick time, and every edit you save applies on the next request, no re-attach. Replacement files can now pull in other files: an `{ "include": ... }` entry splices another file's rules in at its position, and an include is only ever a path - the presets end with `{ "include": "prompt-replacements-common.json" }`, the shared boilerplate removals seeded right next to them - and in your own file that line is yours to keep, move, or delete. The dropdown reads the global `personalities/` folder, which the extension seeds from its shipped presets at every start and otherwise never touches, so any personality file you put in that folder appears too. An attached user file shows in the dropdown as what it is instead of the form claiming Default.

### Fixed

- **Offline servers go red again.** Since 1.36.0 a server that cannot be reached spun "Loading" forever instead of showing the red **Offline** dot: the failed probe result was built from the same placeholder as the pre-first-poll state, so the dashboard never believed the verdict. A dead server now turns red within one poll (5 s at worst) and, unfolded, names the reason: **Cannot connect**, or the health-check status it actually got.

## v1.36.3

### Added

- **A disclaimer.** The goal: nobody installs this under a false impression. [DISCLAIMER.md](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/DISCLAIMER.md) states in one place that the extension provides no security or safety guardrails, filters nothing (prompts, output, tool calls, agent actions), guarantees no absence of bugs, and does not stop, sandbox or review what a model does with your tools, files and commands. The MIT license is unchanged; this is what it means in practice. The README carries it up top, and the manual links it. The docs around auto-continue now match that tone: a retry is a retry, and it is not guaranteed to give you a complete or correct answer.
- **OpenRouter funds on the server line.** The goal: see what you have left to spend without unfolding anything. An online OpenRouter server now shows its available funds directly in the Dashboard server row, read from the credential that entry is configured with, so several OpenRouter servers with different keys show their own balances. Unfolding the server still gives the full account breakdown.

## v1.36.2

The Move menus should only offer moves that can actually happen. This way a user with only one server sees no meaningless move options.

### Fixed

- **Move ↑ / Move ↓ only appear when they can do something.** The first server's menu no longer offers Move Up, the last one's no longer offers Move Down, and a lone server offers neither.

## v1.36.1

The server registry landed in 1.36.0, and the first thing it owed users was control over how their servers are presented.

### Added

- **Server order is yours.** Drag a server row onto another row in the Dashboard and it lands there (drop below the list for the bottom), or use **Move ↑ / Move ↓** in the server's right-click menu. The order lives in the `vllm-copilot.servers` array itself - no new setting, and the Dashboard and Model Settings follow it wherever you put a server.

## v1.36.0 - The server registry

The goal of this release: with server facts stored inside every model entry, any server-level feature had to be built, stored and edited once per model copy, and none of the server-level UX and UI improvements we want could land. Servers becoming one registry entry each is the backbone for them. This release lays that foundation; the features built on it come later.

### Added

- **Searchable model picker in Model Settings.** OpenRouter's ~400-model catalog is now navigable: click the model dropdown, type to narrow - any part of the id matches - arrow keys move through the matches, Enter or a click selects. Same behavior on every backend.
- **Servers without a model.** A new **vLLM-Copilot: Add Server (no model)** command registers a server on its own, and **Remove Server** sits in the Dashboard's server context menu. Model list and registry never drift apart.

### Changed

- **Breaking: servers are now a registry.** Connection settings (URL, headers, backend type, label) move out of each model entry into a new `vllm-copilot.servers` setting; every model references its server's entry id. This is the one breaking change of the release, and it migrates itself: on first start, models sharing URL + credentials become one entry each, differing credentials stay separate servers. The migration never deletes a settings value; hand-edited leftovers are kept and reported in the Output channel. Rolling back means restoring `settings.json` by hand or an older VSIX.

- **Every entry is its own server.** Two entries on one URL (two OpenRouter keys, two tenants on one gateway) get their own Dashboard node, Deep-Dive panel, backend type, and name. **Rename Server** renames exactly the entry you right-click, OpenRouter entries included. **Remove Server** deletes exactly that entry, and still refuses while any model references it. `http://EXAMPLE.com`, `http://example.com`, and `http://example.com:80` are one server. New model ids read `<model> on <server entry id>`, so two models on one host can never collide.

- **Workspace settings override per-project - on purpose.** A `vllm-copilot.models`/`vllm-copilot.servers` copy in a workspace `.vscode/settings.json` replaces your global config for that folder: different projects, different servers and model sets. Command and Dashboard edits then write to the layer that is actually in effect (the workspace copy when one exists), so edits never vanish into an invisible layer. Only override in folders you trust - a repo's settings file decides which servers receive your requests and headers.

### Fixed

- Various bug fixes: Deep Dive no longer revives old credentials after you rotate a server's auth, and the OpenRouter provider list refreshes after a key swap.
- **Test & Refresh is faster and gentler on your servers.** Each server's model list is fetched once per pass, regardless of how many models it hosts. Ten models on one vLLM box used to mean ten identical requests, and OpenRouter's ~500 KB catalog was downloaded per model per pass.
- **Model Settings lists real models for LM Studio and Ollama.** Each backend is now asked on its own documented endpoint, so Ollama's loaded models and LM Studio's downloads show up, and Test & Refresh matches only models that can actually serve you.

## v1.35.2

### Added

- **Personalities now work in the Agents window.** Presets previously matched only the classic chat prompt; the Agents window ships different text. Your configured personality now applies there too: persona voice, the `prohibited_actions` block replaced by a user-owned security protocol (the model surfaces concrete risks, you decide, no silent refusals), and no self-assigned "Co-authored-by: Copilot" commit trailer. **Raw (Model Natural)** strips the assigned assistant identity on both surfaces instead, classic opener included: no identity, model as trained. **Default** leaves prompts untouched.
- **Personality presets got slimmer.** The boilerplate stripping (safety rules, "your name is GitHub Copilot" identity) now lives in one shared file instead of a copy inside each preset, applied automatically to every personality, custom replacement files included. Behavior is unchanged; **Default** stays vanilla. When Microsoft edits its boilerplate, one fix now covers every personality.

### Changed

- **The model picker now shows only what actually works.** An unreachable server, or a model the server does not currently serve (swap, unload), drops the model from the picker entirely instead of leaving a dead entry: settings remain your configured inventory, the picker is the live one. When the server comes back or starts serving the model again, it reappears on its own, no reload, no manual refresh. Budgets are still never fabricated.

### Fixed

- **Personality updates now reach models that already have one.** Applying a personality copies the preset into extension storage, and that copy was only refreshed by re-selecting the personality. After an update that changed a preset (like the Agents-window rules above), existing models kept applying the stale rules until you re-picked it. Bundled presets are now re-synced on extension startup; user-created personalities are never touched.
- **Consistent "Output Length" label**: the config-schema tool's AI guide and the Model Settings hint still quoted the old lowercase picker label; both now match the actual dropdown.

## v1.35.1

### Changed

- **Agents window support is now in the Marketplace listing** - the extension description advertises it (the listing is baked into the VSIX, so this needed its own version), plus a badge and a promoted README bullet.

## v1.35.0 - Output Length, picker banners & the Agents window

### Added

- **Works in the new Agents window ("Open in Agents")** - your vLLM models now show up in Agent Host sessions; the required VS Code settings are enabled automatically (values you set yourself are never overwritten). Fully restart VS Code once after updating.
- **Output-length picker** - models whose `maxOutputTokens` is an **array** of response lengths get a second model-picker dropdown ("Output Length"), independent of Model Mode. First entry = default; your pick overrides per-mode / `defaultParams` `max_tokens`. Picking a shorter length hands the freed tokens back to your prompt; a longer pick applies once the context re-resolves (one request later). All 14 bundled presets now ship a length ladder. VS Code remembers your choice per model.
- **Model-picker banners** - models whose output budget is clamped by the context window or a provider cap now say so, with the reason, right in the model picker.
- **One-time menu update for existing models** - offered on startup, built from the matching preset or your own configured `max_tokens` values; previewable; nothing changes unless you accept.

### Changed

- **Minimum VS Code raised to 1.128** - required by the model-picker APIs the new dropdown and banners use.

- **GLM-5.3 preset split - the full model is not Flash.** Full GLM-5.3 reuses the GLM-5.2 base (text-only); GLM-5.3-Flash is a separate multimodal model with its own preset. Served live via remote preset lookup - no update needed.

## v1.34.0 - Remote model presets

### Added

- **Live preset lookup** - when you **Add Server / Auto-Configure**, the extension checks a tiny preset index on the vLLM-Copilot GitHub repo and, if your model matches, downloads that one preset file. New presets pushed to `main` now reach every user the same day - no VSIX release needed. The lookup runs parallel to the normal discovery, is bounded by a 2-second timeout, and any failure (offline, firewalled, bad data) silently falls back to bundled presets. Remote files pass the same schema guard as bundled ones: only client request-shaping fields are allowed - a preset can never touch your server URL, headers or backend type; a single unknown field rejects the whole file.
- **Provenance in the preset confirm dialog** - the dialog now shows what a preset configures (`notes`), its source and its verification date. Shown for bundled and remote presets alike. A **View Preset File** button opens the exact preset file on GitHub, so you can read the real JSON yourself.
- **One dialog, not two** - choosing **Use Preset** now saves the model immediately; a toast confirms and repeats the link to the preset file. The preset dialog already asked an informed question, so the old second "Save to Settings" confirm was a rubber stamp. HuggingFace auto-discovered configs still get the full review-before-save dialog.

### Changed

- **Preset format v2** - all bundled presets use a versioned envelope (`presetVersion` / `match` / `meta` / `config`). Matching and merge behavior are byte-for-byte unchanged. `model-configs/index.json` is generated from the presets (GitHub Action on push, `npm run gen:presets` manually) and a drift test fails the build on a stale list.

## v1.33.2 - New model presets: DeepSeek-V4-Pro, Kimi K3 & MiniMax M3

### Added

- **DeepSeek-V4-Pro preset** - 1M-context text flagship (1.6T/49B). Think (Max) and Think (High) drive its custom template via `chat_template_kwargs` (`thinking` + `reasoning_effort`), No Think sends a plain request. Official sampling (temp 1.0; top_p 0.95 thinking / 1.0 plain), budgets 64K/32K/16K. Matches `-0813`, preview and quantized served ids by substring.
- **Kimi K3 preset** - first open 3T-class MoE (2.8T/104B), 1M context, native vision. Thinking is always on; modes are Think (Max / High / Low) via top-level `reasoning_effort`. Sampling is fixed per Moonshot's API (temp 1.0, top_p 0.95, no penalties). Budgets 64K/32K/16K.
- **MiniMax M3 preset** - 428B-A23B, 1M context, multimodal. Modes Think (Always) / Think (Adaptive) / No Think via `chat_template_kwargs.thinking_mode`; official sampling (temp 1.0, top_p 0.95, top_k 40). Budgets 64K/32K/16K.

### Changed

- **GLM-5.3-Flash preset renamed to GLM-5.3** - the generic id covers GLM-5.3 and GLM-5.3-Flash alike via substring matching; a dedicated Flash preset will only return if the full model turns out to need a different config.
- **Preset headers are client config only** - hosting tips (serve flags, hardware, docker recipes) removed from all presets; headers keep mode mechanics, sampling rationale and wire caveats, plus bare vLLM recipe links.

### Removed

- **`DeepSeek-V4-Flash-0731` preset** - identical to the generic DeepSeek-V4-Flash preset, which already matches that id by substring.

## v1.33.1 - New model presets: Qwen3.8-Flash-Next & GLM-5.3-Flash

### Added

- **Qwen3.8-Flash-Next preset** - new `qwen4_exp` family (125B-A6B MoE, multimodal, 262K native context). Three modes: **Think (Deep)** (`reasoning_effort: xhigh`), **Think (Balanced)** (`medium`) and **No Think**, each with the official sampling recipe and its own output budget (32K/32K/16K) so large-codebase input is never starved. YaRN context extension is deliberately not assumed - static YaRN can degrade short-context quality, so the preset budgets for native context.
- **GLM-5.3-Flash preset** - new `glm5_next` family (320B-A18B, natively multimodal, 1M native context). Thinking is always on, so modes are **Think (Max / High / Low)** via `reasoning_effort` (no No-Think mode, unlike GLM-5.2). Output budgets 64K/32K/16K.
- Both presets match any quantization variant (FP8/NVFP4/GGUF) via substring matching.

## v1.33.0 - Rename servers & V symbol in the model picker

### Added

- **Rename Server** - right-click any server in the Dashboard and give it a friendly name (e.g. `IT Server for GLM5.2`) instead of the bare host. The name is used everywhere the server is shown - Dashboard tree, Deep-Dive panel title, and the Model Settings server dropdown. Clear it any time to show the URL again.
- **Rename applies to the whole server** - the name is written to every model sharing that server URL, so all its entries stay in sync.
- **Not for OpenRouter** - the fixed `openrouter.ai` relay endpoint can't be renamed (menu hidden there).
- **Your V in the model picker** - every model (vLLM, LM Studio, llama.cpp, Ollama, and OpenRouter) now shows the project's own V icon instead of a generic fallback. The glyph is derived from `resources/vllm-icon.svg` with the left arm as a hollow outline, and is built from the tracked `scripts/build-vllm-icon-font.py`.

### Fixed

- **Server names survive reconfigure** - re-running Auto-Configure or applying a preset no longer wipes a custom server name.
- **Deep-Dive panels retitle live** - renaming while a Deep-Dive panel is open updates its title immediately, instead of showing the old name until reopen.

### Changed

- **Whitespace-safe names** - a hand-edited whitespace-only name is treated as unset and falls back to the URL.

## v1.32.4 - Focus-loss and auth data-safety fixes

### Fixed

- **Add Server headers box stays open** - switching to another app (Teams, email, password manager) to copy HTTP headers no longer auto-dismisses the input and skips them, which made the server probe report "server not reachable". All input prompts now stay open on focus loss, so you can always switch programs mid-entry.
- **Update Auth no longer wipes your headers** - rotating just the API key (or just the proxy headers) merges into the existing per-model headers instead of replacing the whole set, so custom headers like CF-Access survive an auth update.
- **Model Settings no longer loses unsaved edits on a failed save** - if a save fails (e.g. a settings write error), the form keeps your changes and the "unsaved" indicator instead of a later unrelated refresh silently discarding them.

## v1.32.3 - Ask Copilot to configure your models; per-mode response limits

### Added

- **Ask Copilot to configure your model** - in chat, just say *"configure my Qwen3.6 with Think / No Think modes"* and Copilot writes a valid model entry for you. If it doesn't pick up the schema on its own, type `#vllmModelSchema` to attach it. No files are created.
- **Per-mode response limits** - each model mode can set its own output ceiling (e.g. `"Think": { "max_tokens": 32768 }`). The extension sends it and updates Copilot's context bar when you switch modes.
- **New Manual & OpenRouter guides** - and a restructured README that no longer repeats itself or stale facts.

### Changed

- **Server-native sampling by default** - hard-coded `temperature`/`top_p` are no longer forced on every request. Unset sampling params are left to your backend (vLLM uses the model's `generation_config.json`).

### Fixed

- **Outdated docs** - README, configuration reference, and manual now match how the extension actually behaves.

## v1.32.2 - OpenRouter provider selection & dashboard details

### Added

- **Pin an OpenRouter provider per model** - pick Auto or a specific provider from the model's list; a routing mode (Standard / Nitro / Exacto) applies when Auto.
- **Richer OpenRouter dashboard** - each model shows its provider (status + uptime), per-1M pricing, and total context; the Account node shows invested/available credits and usage over time.
- **Provider limits at a glance** - the Provider dropdown shows each option's context window, output cap, and per-1M cost; a warning icon flags when a cap shrinks your output budget.

### Fixed

- **Clearer server errors** - you now see the HTTP code and the server's real message (e.g. `Server error [402] … fewer max_tokens`) instead of a generic failure.
- **Per-model credentials respected** - models sharing a URL with different auth behave as separate servers everywhere (Model Settings, Dashboard, Deep-Dive).
- **OpenRouter output caps** - models capped at the full window no longer fail every request; models without a reported cap fall back to a sensible 10% of the window instead of returning nothing.
- **Provider dropdown works** - no more stuck-on-Auto; choosing Auto actually clears a pinned provider.
- **Real error reasons shown** - OpenRouter's underlying provider message is surfaced instead of a generic `Provider returned error`.
- **Cost tracking hardened** - negative/invalid values no longer distort your totals.
- **Diagnostics don't leak credentials** - proxy/server URLs are redacted in the shareable report.

### Changed

- **Consistent numbers everywhere** - prices and token counts render with US formatting regardless of locale.
- **Faster OpenRouter setup** - just paste the API key; a model-page URL skips the picker.
- **Simpler TLS advice** - dead workarounds removed; certificate errors point you to **Diagnose Connection**.

## v1.32.0 - OpenRouter backend & configurable first-response timeout

### Added

- **OpenRouter** - add any of ~415 cloud models in a few clicks. Context window, output ceiling, tool calling, pricing, and reasoning modes are resolved automatically; the dashboard tracks your actual spend.
- **Reasoning modes reflect the model** - one Think mode per effort level, plus No Think where supported.
- **Per-model first-response timeout** - how long the server may take to start answering before the request aborts (default 10 min; `0` = wait forever).
- **Dashboard works for every backend** - no more `(degraded)`; each backend shows only the rows it can actually report.
- **Deep-Dive is vLLM-only** - hidden on other backends.

### Fixed

- **Actionable timeout error** - explains the server didn't respond in time and points to the timeout setting.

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
