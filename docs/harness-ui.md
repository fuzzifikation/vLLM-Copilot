# UI/UX: the harness as an editor surface

Status law: this file describes the harness surface **as it is and as it must stay** (certified live 2026-11-07, VS Code 1.145, Windows). Every paragraph is a spec: if code and this file disagree, one of them has a bug. The mechanism and its security laws are in [harness.md](./harness.md) ("Harness surface laws").

## The one idea

The harness is not a webpage you visit inside the editor; it is a **tab in the editor**. Everything below follows from that: no address bar, no browser chrome, no visible server, a tab that carries the name of the conversation it shows, and keyboard chords that answer from inside it like any other editor. The owner's test: a stranger should not be able to tell from the pane itself that a web server is involved.

## Surfaces

### Status pill
- One item in the status bar: stopped / starting (spinner, with an honest first-run tooltip) / running. The pill exists only once the harness runtime is installed; until then the **DeepSeek Harness** sidebar section is the whole surface, and it shows the install row.
- **Placement:** the right end, priority 91, so it sits immediately left of the last-request chip (priority 90) and the product's two meters read as one pair (owner ruling, 2026-12-22). The left end is where the editor keeps its own furniture (remote, window controls), and a tok/s number at each end of the bar reads as the same number twice. The stable item id (`vllm-copilot.harness`) and label ("DeepSeek Harness") are what make a user's Hide from *Configure Status Bar* findable and durable.
- **Two items, deliberately not one.** They meter disjoint streams: the chip reads this window's Copilot provider, the pill reads the harness process's outbox through the 10 s usage sweep, and in Agent Host mode the machine's Copilot chats run through one window's extension host while any window may win that drain - so a merged item would print a number this window's other interface never produced, behind a click that can answer only one of "open the Dashboard" and "give me the harness". Each hover therefore names the interface it meters, in its framing line (`Last Copilot reply` / `Last harness turn`) and in its closing line.
- One command behind the click in every state - `harness.open` - because the pill is "give me my harness", and a stopped pill that only CONNECTED made the user click twice for the window they had already asked for (owner ruling, 2026-11-14). Running: **reveals** the existing view, never a second one (that ruling stands; new views are the `+` or the command). Stopped: starts, then opens. Starting: clicking joins that boot and opens when it lands.
- The click is therefore set ONCE at pill creation. Per-state command assignment is how this pill once fired a silent no-op Start behind a "click to open" tooltip (journal, 2026-10-05); the fix then was to re-arm per state, this fix removes the per-state half of the bug class instead.
- **Running text:** the DSH glyph, the last harness turn's decode speed, and `$(zap)N` while N requests are in flight. The speed follows the shared rule in `core/usage/speed.ts`: a run that decoded for under 3 s gets the value with a `*` and stays out of the maxima, and a run with one output token gets no number at all rather than an invented one.
- **Running hover:** the same panel the last-request chip renders (`ui/requestHover.ts`), so both pills answer the same way: the model that served the turn and its server, cost, then Prompt (with the cached split), Completion (with reasoning), Generation speed, Prompt processing, TTFT, Total and Context usage, each with the session maximum beside it. Below the numbers, the harness's own facts: the dsh and core versions behind this boot, the loopback address the panel dials, which window owns the process, how many dsh settings are locked off for privacy, and how many finished turns the 10 s usage sweep has not folded in yet. Two links: **Open Harness** and **Reset session max** (`harness.resetPeaks`, hover-only, never in the palette and never a sidebar row). Nothing about the request is invented: a row whose input the outbox never carried is omitted.
- The URL's query IS the UI token, so the hover shows the origin and never the token, and no server id built from a hostname appears anywhere on the pill.
- **Stopped hover:** the same sentence the click honours (start it and open it here) plus what is on disk against what this build certifies, so a Start that will download a runtime says so before the click.
- Harness maxima are per window and in memory, because the outbox is drained by whichever window's sweep gets there first; the ledger totals are shared and live in the Dashboard. The panel's closing line says this, and the `Max` column would lie without it.

### The harness view (panel, the default)
- A `WebviewPanel` whose entire pane is the harness GUI. No toolbar, no address bar, no reload button: the editor tab **is** the surface.
- Tab identity: rocket icon; title `DSH - <chat title>` once the view has reported which conversation it shows (falls back to `DSH Harness` for at most ~1.5 s and while the harness is down). Two views on the same chat carry the same title, which is the truth rather than a bug to re-number away.
- The tab behaves like any editor tab: split it, drag it into a group, "Move into New Window" for a dedicated harness window. With `workbench.editor.showTabs: "multiple"` a dedicated window with exactly one editor shows **no tab strip at all**, which is the zero-chrome window, and it needs no code of ours.
- Tabs survive window reloads (webview serializer revival): a revived tab reconnects to the harness by itself as soon as one is reachable, showing an honest waiting card until then.
- The panel's own address is the loopback port this window's proxy got (`vllm-copilot.harness.embedPort`, `0` = one the OS assigned) and **never moves** across harness restarts; a restart reloads the frame in place. Never reintroduce a panel URL that carries the harness port or token: restart-proofing, restored tabs, and the stale-tab bug class all rest on this.

### Creating views
- `+` in the panel title bar (navigation row): "Open Another Harness View".
- Also available in the **DeepSeek Harness** sidebar when running (hidden from `Ctrl+Shift+P` to keep the palette uncluttered); always opens a fresh full GUI, its own session selection, sharing the one harness.
- Multiple views are honest because the harness session-multiplexes: each view is a complete GUI on one bus.

### Keyboard
- DSH's own shortcuts win, always. The view forwards to VS Code only modifier chords (or `F1`) that the harness page did not consume itself.
- Forwarded whitelist: `F1`/`Ctrl+Shift+P` command palette, `Ctrl+P` quick open, `Ctrl+B` sidebar, `Ctrl+Shift+E`/`Ctrl+Shift+F` explorer/search, `Ctrl+,` settings, `Ctrl+W` close the harness tab (`Cmd` equivalents on mac).
- Known edges (accepted): two-key chords (`Ctrl+K x`) are not forwarded; a chord the harness acts on without swallowing also fires in VS Code. `vllm-copilot.harness.keyboardBridge` turns the whole bridge off.
- This is a bridge, not a workaround to remove: 1.145 removed the webview keyboard protocol and DOM events cannot cross frames. The only future upgrade path is upstream telling the page which chords it consumes.

### Prompt controls (session-scoped)
Three commands, three sidebar rows, one truth each - available before install (the rows sit in the section; nothing on disk is created until the user asks):
- **Set Harness Personality…** (`harness.setPersonality`): Default (upstream prompt untouched) / **Bundled voices** - the four shipped presets (Supportive Mentor, Critical Senior Dev, Sarcastic Robot, Spartan), each touching only dsh's persona slots (Supportive Mentor and Spartan append one style sentence under the identity, Critical Senior Dev and Sarcastic Robot drop the identity and carry the voice) and stored by portable name in `harness.personality` (never an install path; wins over the file reference) / a detected persona template under `<globalStorage>/harness-personalities/` (a find/replace rules file is listed as such: the dormant `vllmc`-only escape hatch) / **Load…** a persona template or find/replace rules JSON / **Create…** an empty persona template in an unsaved editor (nothing is written until the user saves) / **Edit** the current file. Voices and persona templates apply natively inside dsh (`system-prompt/assemble`), so they reach every provider in dsh and show in the Trajectory diff. Session-wide, not per model: dsh carries one personality per session. Model Settings shows the current choice in a clearly separate **DeepSeek Harness (session)** section whose buttons route to these same commands - its personality card and record checkbox are labelled **Copilot**, and there is no second settings truth.
- **Toggle Harness Prompt Recording** (`harness.toggleRecording`): flips `harness.captureSystemMessages` and the live consent marker together; answers with the honest resulting state and the exact workspace file (`.vllm\dsh-system-messages.json`). Refuses to enable with no workspace folder - a recording with no destination is a lie, not a maybe. Never creates the harness folder on a machine where the harness was never installed. When enabled inside a git repository where `.vllm/` is not ignored, offers an opt-in **Add `.vllm/` to `.gitignore`** button (never writes without a click).
- **Open Harness Recording** (`harness.openRecording`): opens this window's workspace `.vllm\dsh-system-messages.json` directly; a missing file gets the "turn recording ON and send a message" answer, a window without a folder gets "open a folder", and a RUNNING harness bound to another (or to no) workspace is NAMED with the honest answer - another window's file is named, never auto-opened, and rebinding is spelled **Restart** (a Start adopts the survivor and rebinds nothing) - never an empty success, never a pid scan.

### Session cleanup & Privacy sidebar
- **Clean Sessions…** (`harness.cleanSessions`, in **DeepSeek Harness → Maintenance**, the **Privacy** sidebar, and `Ctrl+Shift+P` once installed): removes harness transcripts, derived projection rows, and matching per-session tool spills while the harness is stopped, with explicit opt-in checkboxes for orphaned caches, dead OS-temp scratch, harness `.vllm/dsh-system-messages.json` + legacy recordings, zero-remaining-sessions attachments, and sidebar registry tidying.
- **Command Palette gating:** before the harness is installed, `Ctrl+Shift+P` shows only **DeepSeek Harness: Install or Update Harness…**; pure sidebar/toolbar buttons (`Start`, `Open Another Harness View`, `Open Harness Settings`, `Close Stale Browser Tabs`) stay in the sidebar and out of the palette.
- **Privacy sidebar section** (`vllm-copilot.privacy`, collapsed by default at the bottom of the **V** sidebar): live read-only status for VS Code egress flags, debug file logging, and `.vllm/` prompt recording, one-click Copilot/Harness session cleanup and log clearing, plus an on-demand **Where My Data Lives…** read-only report.

### File opens from the harness
- Standard left-clicking a file link in chat (preserving `#L24` line jumps), in the harness workspace tree, or on deliverable preview links opens the file directly in this editor window (`vllm-copilot.harness.openFilesInEditor`, default `code`: code/text files open in the editor while images, PDFs, and Office documents stay in DSH preview; `all` routes every file; `off` keeps DSH preview on click). Takes effect on the next click with no harness restart, and falls back to DSH preview automatically if the control channel is unreachable.
- Opened files and diffs land in a **non-DSH editor group** as pinned (`preview: false`) tabs: if only the DSH panel (or VSCodium Simple Browser) group exists, VS Code splits side-by-side (`ViewColumn.Beside`); subsequent files reuse that code group as additional tabs, and re-opening an already-open file focuses its existing tab.
- File context menus add **Open in VS Code** / **Open in VSCodium** (named dynamically from `vscode.env.appName`) and **Open Git Diff** while keeping DSH's own **Open in sidebar** / **Open in float** for in-DSH preview; Document Preview toolbars and Deliverables cards carry matching themed open buttons. DSH's own built-in *"Open in Visual Studio Code"* / default-app actions also route into this window instead of spawning a new window or a different VS Code build.

### Links from the harness (panel mode)
- In the editor tab, a web or mail link clicked in chat, in a tool card, or on a deliverable opens the **system browser** or the OS mail handler. A popup is not an option there: the webview sandbox ships no popup permission, so the panel's own `window.open` answers `null` and every such click used to do nothing at all. If nothing opens, the editor says so in words, because a machine with no default browser or no mail handler declines the open and that answer used to be discardable. DSH's own Chat setting `linkOpening: sidebar` still wins while its browser tab is open, because that route works inside the panel and a setting the surface overrules is a setting that lies.
- Any other scheme (`vscode://`, `dsh-app://`, `file://`) is refused with a notice that names it, and the panel stays exactly where it was. `vscode://` reaches workbench commands, and `file://` has a proper road already (file opens above), so a chat answer earns neither. The other three modes (`appWindow`, `embedded`, `external`) are real browsers: links behave the way that browser decides there, and nothing is refused.
- Save and download gestures are untouched. DSH saves a file by appending an `<a download>` to its own document and clicking it, and that click is left alone, so right-click **Download** on an image and the PDF viewer's save still put a file on disk.

### Ways in (`vllm-copilot.harness.openIn`)
| mode | surface | why you would pick it |
|---|---|---|
| `panel` (default) | chromeless editor tab | the intended experience |
| `appWindow` | dedicated Edge/Chrome `--app` window | a second screen: full browser capabilities, still no chrome |
| `embedded` | built-in Browser area | legacy door; has an address bar and the stale-tab bug class |
| `external` | system browser | debugging with devtools |

Fallback is visible: a mode that cannot be honored says so and hands you the next door; nothing silently changes underneath you.

## Settings

The [Configuration Reference](configuration-reference.md#deepseek-harness-settings) owns every harness setting, its default, restart behavior, and recording consent. Surface-specific contracts are stated with the affected surface above: `openIn` and `embedPort` under ways in, `keyboardBridge` under keyboard, `openFilesInEditor` under file opens, and persona or recording keys under prompt controls. Do not restate the settings table here.

## Feel invariants (regressions of these are bugs, not preferences)
1. No browser chrome is ever visible in panel mode, including on reload, restart, and revival.
2. The panel URL survives harness restarts; recovery is in-place, never "open a new tab".
3. A view's title names its conversation; nothing ever renames it back to a number.
4. The pill reveals; the `+` creates.
5. DSH keeps every shortcut it handles; VS Code keeps the palette.
6. Every failure mode tells the truth in words a user can act on (waiting card, fallback notice, honest stopped state).
7. Recording consent is the marker, the whole marker and nothing but the marker: it must read exactly `on`, everything else means off, and **OFF cancels every queued, not-yet-committed write on the spot** - a user is never made to wait out a 120 s drain to stop the pen (files already on disk stay). Starting refuses to launch when the marker cannot be written, activation re-asserts it from the setting, and a toggle command never announces success before the marker agrees.
8. A file clicked in the harness never covers the harness view, never spawns a separate VS Code instance, and never opens as a throwaway preview tab that replaces the previous file.
9. A version change is never a surprise and a partial harness is never a silence: the **Install or Update…** row states what is installed against what this build certifies, a start that is about to replace the runtime says so in its progress card, a hand-pinned version this build's plugin refuses is named before the boot rather than after the empty model list, and a plugin or profile row dsh refused to activate arrives as a notice, not as a line only the output panel saw.
10. A clicked link never navigates the panel itself, and a link this window declines names the scheme it declined. One `mailto:` href used to blank the tab, and a dead click that leaves no trace is the failure mode a user cannot report usefully.

## Known edges (documented, owned)
- Session deep links do not exist upstream (docs/harness-upstream-issues.md entry 3): per-session tabs and "open this chat" from outside are blocked on it; per-view titles work around it and stay correct after restarts.
- Revived tabs re-title themselves within ~1.5 s after reload (the restored title holds until the view reports).
- `appWindow` is Windows-only for now (Edge/Chrome discovery).
- `dsh/plugin/client.js` and `editor-open.js` rely on upstream DSH slot names, `sidebarRight.openResource`, and the `desktopFiles` service; if a future DSH build renames one, those hooks no-op cleanly and fall back to DSH's built-in preview (caught by `npm run harness:bridge-check`). Under `openIn: "appWindow"` or `"external"`, file opens target the VS Code/VSCodium window that started the harness.
- The link beacon lives in the GUI document, so it cannot reach a link inside dsh's own embedded browser tab, inside the document preview iframe, or a terminal OSC link. Those clicks behave as the sandbox allows, which usually means nothing visible happens. The other three ways in (`appWindow`, `embedded`, `external`) are real browsers, where links need no help from us and nothing is refused.
- `dsh/plugin/workspace-handoff.js` relies on two upstream service names, `connection.fetch` and `workspaceRegistry.create` (law 16 in [harness.md](harness.md#harness-surface-laws-current-architecture-2026-11-07)). It ships as its own bundle row, so a rename there takes the workspace handoff alone: the window's folder stops appearing in the harness sidebar picker, chat keeps working, and the bridge's warning names the HTTP answer. `npm run harness:boot-check` fails when the row stops composing, `npm run harness:bridge-check` when the route stops registering the folder.
