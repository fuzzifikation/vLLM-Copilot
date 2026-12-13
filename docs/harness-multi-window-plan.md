# Multi-window harness: one shared process, routed per window

Status: **Superseded and implemented (2026-12-13).** The design this file planned (one `dsh` process per VS Code window over private per-window state) lost to live testing. The shipped shape is the one this file rejected: **one shared harness, with the editor address moved out of the profile and into a phonebook each window publishes.** The law is law 17 of [harness.md](harness.md); this file keeps the finding, the failure, and what survived.

## The problem this file was written about

A running harness bound to exactly one editor window on two channels, so a second window's editor actions landed in the first:

1. **Editor tools:** `dsh/shared/overlay.mjs` mounted one upstream `dsh-mcp-client` child per tool-bearing preset with a fixed loopback URL and bearer token burned into the generated profile. Tool calls carry no session or workspace identity.
2. **Click-to-open files:** `bridge.ts` handed the child one `VLLMC_EDITOR_URL` / `VLLMC_EDITOR_TOKEN` pair, so a file clicked in window B opened in window A.

Both symptoms have the same cause: the address of the editor was decided once, at profile composition, in whichever window prepared last. The plan concluded the process had to be per window. That was the wrong half: the *address* had to become per request, and one process can do that.

## Why the per-window plan failed live

The plan gave each window a private `dsh-storage-json` root (`storages/<folder-hash>-<slot>/`) so two processes could not overwrite each other's single-document storage units, while sharing the runtime, profile, credentials, and `sessions/` transcripts.

Storage units are not the only reader of that state. `storages/<root>/session_projcache/` is the only plain-JSON source of a session's title, last-prompt time, turn count, and subagent label (law 15 in [harness.md](harness.md); the transcript itself is a Zstandard frame this extension cannot read), and the sidebar lists what the projection cache describes. A freshly claimed slot has an empty cache in front of the whole shared `sessions/` tree, so on live testing:

- every existing session came back titled `Untitled`, because the titles lived in the slot the other window held;
- the rescan pulled every transcript on disk, subagent sessions included, into the new window's sidebar, because the grouping that keeps them out of it also lived in that cache.

Slot numbering did not help: the failure belongs to the first window that claims a slot for a folder it has not worked in before, which is the normal case after any reload of a second window. Per-window processes also cost ~300 MB and ~13 s cold start each, and once the editor address stopped being profile state they bought nothing at all.

## The shipped shape

One `dsh` process per install (unchanged from before this file), plus:

| Piece | What it does |
|---|---|
| `$DSH_HOME/vllmc/editors/<window-id>.json` | The editor phonebook. Each window writes `{pid, url, token, folders, focusedAt}` on control-channel start, on focus, and on folder change; deletes it on close; a dead pid is pruned by whoever lists the directory. |
| `dsh/plugin/editor-registry.js` | The reader, inside the dsh process. Deepest folder prefix over the request's working directory wins, ties and folder-less requests break on newest `focusedAt`, a dead pid is never dialed, no live entry falls back to `VLLMC_EDITOR_URL` / `VLLMC_EDITOR_TOKEN`, nothing at all answers `null`. |
| `dsh/plugin/editor-tools.js` | The tool child: preset child `vllmc-editor-tools` (`name: 'dsh-adapter-vllmc/editor-tools'`), no config, no URL, no token. Lists tools from the focused window, registers `mcp__vllmc_editor__*`, and re-resolves the endpoint per call from the calling session's working directory. |
| `dsh/plugin/editor-open.js` | Routes a validated file open by the cwd it resolved the path against, so a click follows the session's window. |
| `editor-registry` + `registerEditorWindow` in `supervisor.ts` | The two halves of the book: writer in the window, reader in the harness. They agree on one path, `$DSH_HOME/vllmc/editors`. |
| `bridge.ts`, `overlay.mjs` | `buildOverlay` takes a boolean (`mountEditorTools`), never an endpoint, and strips the retired `vllmc-editor-mcp` child with its `url` and `authorization` lines on every regenerate. |
| Dispose in `harness.ts` | A window lets go of the harness while another live entry remains and stops it only when it is the last one out. |

What that removes: `VLLMC_STORAGE_ROOT`, per-window `vllmc/windows/<token>/` state, per-window pid records and outboxes, the `!!js` endpoint expressions, the multi-slot session-janitor scan, and the home-wide orphan sweep rewrite. Adoption stays, so `workspace-handoff.js` (law 16) stays: this file's step 4 planned to retire it, and that retirement would have been wrong.

## What survived from the plan

| Item | Outcome |
|---|---|
| Downgrade guard | Shipped as planned, in a different place. `isOlderVersion` in `bridge.ts` compares this window's version against the `core-version.json` stamp and refuses to restage a newer core, telling the user to reload the stale window. |
| Kill rights | Shipped, inverted. The per-window pid record never existed, so the safety comes from the phonebook instead: another live window means `release()`, none means `stop()`. |
| No primary/secondary settings locking | Kept. `dsh-config-editor` and `dsh-credentials-local` already lock their writes and `armProfileWatcher` already tells every window to restart. One harness makes the question moot. |
| No fingerprint-keyed profiles | Kept for the same reason the plan gave: a new profile directory on every update wipes the user's dsh plugins and settings. |
| Ephemeral embed proxy port | Shipped. `vllm-copilot.harness.embedPort` defaults to `0`, so each window gets its own proxy and no two windows fight over `43171`. |
| V tooltip explanation, DSH pill `tok/s` | Shipped as planned. |
| Session janitor multi-slot scan | Not needed. One harness, one `storages/` root, one pid record; the existing "another window owns the harness, refuse" gate is the whole design. |

## Rejected alternatives

| Option | Why rejected |
|---|---|
| **One `dsh` process per window over private storage slots (this file's 2026-12-12 plan)** | The private storage root loses the projection cache, which is the sidebar's only source of titles and grouping: existing sessions read as `Untitled` and subagent sessions flood the list. ~300 MB and ~13 s per window, to fix a bug that was a stale address, not a shared process. |
| One shared harness with ownership leases | High lifecycle complexity, and it fixes nothing while the address stays burned into the profile. |
| One shared harness with one preset per window | Relies on the user and the model always picking the right preset; fails in browser tabs and subagents. |
| One shared harness refusing calls outside this window's folder | Trusts the model to name the folder, and fails after the user already asked. That option is what the phonebook implements properly, with the folder read from session state instead of from a tool argument. |
| Private `dsh-home` per window | Duplicates runtime, profile, credentials, and transcripts, and breaks the shared state that genuinely shares. |
| The upstream `dsh-mcp-client` with a per-window URL generated at prepare | The address and the bearer token land in a file the plugin manager also edits, and the value is whatever window prepared last. That is the bug this file was filed about, wearing a new hat. |
| Ephemeral per-activation storage dirs deleted on stop | The same projection-cache loss, faster. |
