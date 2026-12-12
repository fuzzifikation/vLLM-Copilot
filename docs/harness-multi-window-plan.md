# One harness per VS Code window

Status: **plan, not implemented.** Decided 2026-11-16. This is the third shape of the design and the previous two are recorded under *Rejected* so nobody redoes the reasoning.

**State of play, 2026-12-12.** No code has been written against this plan except one piece of step 2: the hand-written dsh workspace-registry writer (`src/vscode/harness/workspace.ts`) is deleted, and each window now hands its own folder to the running harness over an owner-authenticated route that calls dsh's `workspaceRegistry.create` (law 16 in [harness.md](harness.md)). Nothing else has moved: `src/vscode/harness/` is still the single-shared-harness code with the five defects listed under *Verified*, and when step 4 gives each window its own harness the folder push retires with adoption. Next action is step 1 of *Order of work* - kill rights - which nothing blocks. Two gates still open: prove the tool address can come from the process environment before step 4, and enumerate which settings rows a secondary may disable before step 5.

The benchmark that measured the two harnesses on one local model — the numbers behind the cost decision — is `bench/`, a SWE-bench-style suite with its own [README](../bench/README.md) and [PLAN](../bench/PLAN.md). Benching finished on 2026-11-16. All run data, task clones and agent worktrees live **outside** this repository in `G:\harness-bench-data`, by that suite's design; `bench/` holds only the tooling and the task provenance. Anything committed under `bench/` that looks like a run result is a mistake.

Host-specific working briefs — setup tasks naming internal machines — belong in `notes/`, which is ignored, and never in `docs/`, which is published with the extension.

## The finding

A harness dials exactly one editor window. The editor tools ride one MCP connection whose URL and bearer header are fixed when the harness starts (`dsh/shared/overlay.mjs` 92-120 splices one `vllmc-editor-mcp` child into every tool-bearing preset), and the call itself carries nothing identifying the session or its folder — the server accepts any request with the harness-wide token (`src/vscode/harness/control-server.ts` 84-95). Two VS Code windows therefore cannot share one harness's tools; whichever window prepared last owns everybody's editor.

Everything below follows from that.

## Owner decisions (2026-11-16)

| Topic | Decision |
|---|---|
| Processes | One harness per VS Code window that asks for one. No adoption between windows. |
| Home | **One shared home**, as today. Profiles, credentials and chat logs are shared, and the file is the synchronisation, the same way VS Code's `settings.json` works between windows. |
| Private per window | The editor tool address and token, dsh's storage folder, the usage outbox, the pid record, in-flight markers, the port. |
| Settings | The first harness to start is the **primary** and keeps the harness's own settings surfaces. Later ones do not mount them at all, so they are absent in the panel and in a browser tab alike. |
| The V chip | **"Served in this VS Code window."** Per window, never per machine. A dark V in a second window is correct and gets an explanation, not a workaround |
| VS Code settings | Untouched. Ours stay ours, in VS Code, unchanged from today. |
| Same chat in two windows | User error. No lock, no warning. Documented. |
| Cost | ~300 MB idle and ~13 s cold start per window that opens a prompt, so a five-window morning is ~1.5 GB. Accepted on the measured numbers; the only lever is the one the owner already set — a window that never opens a prompt pays nothing |

## Why one home works after all

Two of the three kinds of state in the home are built for sharing; one is not, and it has a single configuration field.

| State | Behaviour | Verdict |
|---|---|---|
| Profile and patch layers | `@deepseek-ai/dsh-config-editor`: *"reconciles external changes before deriving a candidate, locks the profile manifest alongside other profile operations, and atomically replaces…"* | **shared.** It expects other writers |
| Credentials | `@deepseek-ai/dsh-credentials-local`: `watch: true`, *"Writes patch, reloads replace… under the cross-process writer lock"*, and it *"picks up the change, including a key or record you delete"* | **shared** |
| Chat logs | `@deepseek-ai/dsh-session-persistence-jsonl`: one artifact per session under a required absolute `root` | **shared**, one file per chat, no shared document |
| Storage units | `@deepseek-ai/dsh-storage-json` keeps the `single` layout in memory and *"atomically replaces `<unit>.json`"* whole; `@deepseek-ai/dsh-storage-domain`: *"**Single-process change visibility** … a second host process … observes no changes"* | **private.** This is the only one |

The private one is cheap to make private: `root` is that backend's *only* plugin field, and the composed profile sets it as `root: !!js dshHomePath('storages')`. Pointing each window at `storages/<window>/` is one restated row, and it covers the project-folder list, pinned and archived chats, and the session projection cache — all of them indexes, all of them cheap to rebuild.

### What sharing the chat logs actually buys

Less than the phrase suggests, and it should be said out loud. dsh folds loose session files into workspace folders **on first start** (`@deepseek-ai/dsh-workspace`: "the first start also groups existing sessions by the directory they ran in"), and the folder list is in the storage unit we just made private. So a fresh window imports whatever chats existed when it started, and a chat created later in another window does not walk over on its own. Nothing is lost — every chat is on disk under the shared root — but the list each window shows is its own and ages separately.

If that turns out to sting in practice, the fix is ours to build and does not change this design: the extension knows the shared log directory, so it can offer "open any chat on this machine" and point the panel at the session by id. Not planned here; recorded so the next person does not rediscover it.

## The window overlay

Each window writes `vllmc/windows/<token>/window.patch.yml` and starts its harness with `--patch` on it — proven to work, see *Verified*. It carries only what must be private: the storage `root`, the outbox and active paths our own adapter reads, and the working directory.

The tool address should not need to be in it at all. The upstream MCP example resolves a header from the environment — `Authorization: !!js '`Bearer ${process.env.MCP_TOKEN}`'` — and we already pass a custom environment to the child (`supervisor.ts` 450). So the shared profile can name the endpoint and token as expressions reading `VLLMC_EDITOR_URL` and `VLLMC_EDITOR_TOKEN`, and every process gets its own without a per-window rewrite of the composition. This needs one boot to prove; `--dump-config` prints the expression rather than the resolved value. If it fails, the fallback is what the overlay was for: restate the tool-bearing presets, generated from a `--dump-config` taken immediately before the spawn, because the dialect replaces a row's `config` wholesale and a stale overlay would roll back whatever the user changed since.

Profiles stay keyed by our composition — `profiles/vllmc-<fingerprint>` — so a window on 1.40.0 and a window on 1.40.1 stop restaging each other's tree. That war is one of the bugs this document exists to end, and it survives sharing a home precisely because the profile is a directory, not the home.

## Primary, and what a second window may not do

The primary claim is a file: `vllmc/primary.json` naming the token, pid and start time, created **exclusively** — whoever wins the creation is the primary, and the loser is a secondary without argument. It is released on a clean stop. A crashed primary is claimed by the next start, and "crashed" is not proven by the pid being gone: a stale pid gets recycled by an unrelated program at any time, which is the same reason the sweep's own comment gives (`supervisor.ts` 208-217). The claim is only stale when the process it names is not running *or* is not a harness we started, proven by `windows\<token>` in its command line.

**This is a courtesy, not a safety mechanism.** Concurrent settings writes are already safe: ConfigEditor reconciles external changes under a profile lock. The claim exists only so that one window, and one only, is *offered* the harness's settings pages. That is worth one small module and one honest notice, and it buys the answer to "where did my setting go". Its cost is that the settings menu depends on window start order, which no wording fully fixes.

A secondary disables the settings surfaces in its own overlay — the settings page, the plugin market, the plugin manager, the credential editor. Not hidden by CSS: not mounted, so the browser tab cannot reach them either. Which rows are safe to disable without touching approvals, presets or tools is listed under *To verify*. A plugin the primary installs lands in the shared profile's tree and reaches a secondary at its next start; the secondary cannot install anything, which is also what keeps a pnpm tree from being rewritten under a running sibling.

What the user sees, and this is the part that has to be good rather than clever:

> **Harness settings live in another window** — `g:\bench-run` is running the primary harness. Stop it there, then restart this harness to take the settings over.

It must not offer "restart to take over", because a live primary keeps the claim: **a secondary can never take over from a running primary, and no window can stop another's harness.** The user stops it in that window, where the Stop button is.

Edits made in the primary reach a secondary on that secondary's next start. Config is read at boot, and ConfigEditor's reconciliation serves the writer's view, not a broadcast. That matches how VS Code settings already behave for anything needing a reload.

One consequence worth knowing before it is reported as a bug: user settings live in the profile, and profiles are keyed by composition, so a window on 1.40.0 and a window on 1.40.1 have separate settings sets while both are open.

## Start, stop, reap

`start` installs the runtime if needed under the shared install lock, ensures the profile for this composition, writes the window overlay, spawns with its own environment, records its pid. Two windows may prepare concurrently; only the install and the profile are serialised.

`stop` acts on this window's pid record and nothing else, deletes `windows/<token>/`, and releases the primary claim if it held it. Closing the last prompt panel stops it (`harnessPanels.size === 0`, already tracked at `harness.ts` 119 and 321-323); a reload restores the panel (`harness.ts` 1481) and the harness comes back, which is where the 13 s goes.

The sweep (`supervisor.ts` 182-206) stops identifying harnesses by the shared home — today that is a machine-wide `Stop-Process -Force` across every sibling window — and identifies them by their command line, which is the only trustworthy handle: `windows\<token>` is in it because we put it there. A process whose token has no live pid record is an orphan and is reaped; a process whose record is live is left alone whatever else is true about it. Leftover `windows/<token>/` directories with nothing behind them are deleted at the next start.

## Usage and the chip

Each window has its own outbox, so each folds its own harness traffic and the second consumer is gone: no claim protocol, no shared seen-id set, no reset-barrier race (`src/vscode/state/externalUsage.ts` 39-82 becomes a per-window concern). `usage.json` stays the machine-wide ledger and its existing merge (`src/core/usage/ledger.ts` 533-564) already re-reads and adds deltas.

### The V chip: served in this VS Code window

That is the whole definition, restated 2026-11-16 after the second-window investigation: **the V shows a reply this window served through its own vLLM-Copilot instance.** Not the machine's traffic, not the harness's. Per window, never per machine — and a dark V in a second window is a true statement, not a bug.

"Instance" is not new machinery, and it is worth being clear about that because it was the first theory for the dark V: each window already has its own. The ledger is explicitly per-instance and never a singleton (`src/core/usage/ledger.ts` 4-17), each host registers its own provider (`extension.ts` 261), and requests are ordinary `fetch` calls with no shared pool or lock, so several windows talking to the same server are simply several clients — which is fine and needs no work.

Why it is dark there, for the record: in Copilot-harness mode the machine runs one Agent Host process and VS Code wires one provider into it for everybody, so a chat typed in window 2 executes inside window 1's extension host. Window 2 registers its provider at `extension.ts` 261 and is never called. Nothing about connections is shared — the ledger is per-instance by design (`src/core/usage/ledger.ts` 4-17) and requests are plain `fetch` calls — so no amount of instance-making lights the second window. Switching that chat to **Local** lights it immediately, which is the ten-second way to see the difference.

Two things follow, and both keep the definition intact:

- **The tooltip says why.** The ledger already computes `disk_totals − memory_totals` inside `schedulePersist`, so this window can tell that traffic was recorded elsewhere without polling anything. When this window has served nothing and that difference is positive: *"No reply served in this window. N requests were recorded by other windows or the harness — the Copilot harness routes the machine's chats through one window."* This number is for the sentence only; it never feeds the V.
- **The harness keeps its own signal.** It is a separate program and its numbers are not the same kind of measurement: our path measures tokens against a stream we watched second by second, while an outbox record gives tokens over that attempt's elapsed time inside a process we do not own, retries and queueing included. Putting both behind the same digits would make the V silently change units depending on which traffic last passed through. So the harness does not light the V. It gets a last-request tok/s on the DSH status item that already reports its in-flight count, beside the thing it describes, and the V's tooltip can still mention that other traffic exists. The usage ledger keeps counting everything, as it does now: totals are the machine, the V is this window's own served replies.

## Failure modes

| What happens | Result |
|---|---|
| Two windows both prompt | Two harnesses, tools in the right window, ~600 MB, one settings surface |
| Primary closes | Its claim is released; the next harness to start becomes primary. Running secondaries keep working, still without settings pages |
| A secondary wants to change harness settings | It restarts and takes the claim if free, or is told who holds it |
| Two windows, same project folder | Two harnesses, two indexes over shared logs. Nothing collides |
| Same chat open in two live windows | User error, unguarded: each process holds it in memory and writes the file whole, so one side's turns are lost. Nothing else is affected |
| Both windows edit harness settings before this ships | Only one can: the primary |
| 1.40.0 and 1.40.1 both open | Two profiles in the shared home, no restage war, no restart loop |
| Window crashes | Its overlay and storage folder linger until the next start reaps the dead pid; the primary claim goes stale the same way |
| Uninstall | Stops every window's harness, deletes the tree |

## Change set

| Area | Files | Change |
|---|---|---|
| Window identity | `paths.ts`, `supervisor.ts` | `vllmc/windows/<token>/` for overlay, pid record, outbox, active; token per activation |
| Window overlay | `shared/overlay.mjs`, `bridge.ts` | generate the small `--patch` file; endpoint by environment expression where possible |
| Shared home | `paths.ts` | one home stays; only the storage root, outbox and active paths split per window |
| Profile per composition | `bridge.ts`, `runtime.ts` | `profiles/vllmc-<fingerprint>` so builds stop stealing each other's tree |
| Primary claim | new `src/vscode/harness/primary.ts`, `harness.ts` | claim file created exclusively, staleness proven by command line and not by pid liveness alone, release on stop |
| Locked secondaries | `bridge.ts`, `shared/overlay.mjs`, panel | disable the settings surfaces, and one panel notice naming the primary |
| Lifetime | `harness.ts` | start on demand, stop with the last panel and on dispose; delete adoption paths |
| Sweep | `supervisor.ts` 182-206, 436-445 | match `windows\<token>`; never touch a live pid another record names |
| Folders | `supervisor.ts` 484 | spawn with the window's folder as cwd instead of the harness home; the default-pointer file write is already gone (2026-12-12, law 16) |
| Ports | `harness.ts` 128, `embed-proxy.ts` | per-window ephemeral; drop the fixed 43171 claim |
| Usage | `harness/ingest.ts`, `state/externalUsage.ts` | per-window outbox; retire the shared seen-id merge |
| Chip | `ui/statusBar.ts`, `harness.ts` 639-658 | the V's tooltip explains a dark window from the totals already computed at persist; the DSH pill gains a last-request tok/s beside its in-flight count. The V's data source is unchanged — this window's own served replies — so the header law in `ui/statusBar.ts` 13-18 stands as written |
| Docs | `docs/harness.md` 171, `docs/manual.md` 227 | one harness per window; the chip is per window; the home is shared and the index is not |

Tests: overlay (the window patch restates only the storage root and mounts the tool child; a secondary's patch disables the settings rows), primary (claim, stale-by-dead-pid, release, two claimers), supervisor (stop touches only its own record; the sweep spares a live sibling; a dead one is reaped), lifecycle (last panel closes stops this harness and not the other), ingest (two windows, no double count), and the chip (a window that served nothing while the disk totals run ahead of its own produces the explanation and no invented speed; harness traffic never reaches the V; the DSH pill reports its own tok/s).

## Order of work

Two things are being fixed here — windows killing each other's harnesses, and the V that looks broken in a second window — and they are not on the same critical path. The V work is cheap, safe and independent, so it goes early and the user stops living with it while the big step is built.

| # | Ships | Depends on | Files touched | How we know it worked |
|---|---|---|---|---|
| 0 | **Confirm build parity, and record how you confirmed it.** Verified 2026-11-16: VS Code's extension registry lists only 1.40.1, the staged composition is 1.40.1, and the only extension loaded is 1.40.1. An orphan `system-sciences.vllm-copilot-1.40.0` folder sits on disk, unregistered and inert; deleting it is tidiness, not a fix | — | none | Two-window tests cannot be explained by a version war. The 1.40.0 versus 1.40.1 war was real on 2026-11-15 — windows opened before the 08:20 update kept running the old build in memory — but nothing loads it now |
| 1 | **Kill rights.** `dispose` and `stop` touch only what this window started; the sweep identifies harnesses by command line and leaves live siblings alone; per-window pid record; a slow probe means busy, not dead | 0 | `supervisor.ts`, `harness.ts`, `bridge.ts` | Open a prompt in window A, close window B: A's harness survives. Today it dies |
| 2 | **Folders.** Spawn with the window's folder as cwd. Done 2026-12-12 by another route: the pre-boot default-workspace writer is deleted and every window hands its folder to dsh over `POST /api/vllmc.workspace` (law 16 in [harness.md](harness.md)), which is also what an adopting window can do and a file write could not | 1 (same file) | `supervisor.ts` | A session with no recorded directory starts in the project, not in `%APPDATA%`, in every window including an adopting one |
| 3 | **The V explains itself, and the DSH pill gains tok/s.** No change to what feeds the V | — | `ui/statusBar.ts`, `harness.ts` | Second window, Copilot chat: V stays dark, tooltip says why in one sentence |
| 4 | **One harness per window.** Window overlay and `--patch`, private storage root, outbox and port, panel-driven lifetime, adoption deleted | 1, 2 | `paths.ts`, `supervisor.ts`, `bridge.ts`, `shared/overlay.mjs`, `harness.ts` | Two windows prompt at once: two harnesses, each window's editor tools in its own window, no double-counted usage |
| 5 | **Primary and locked secondaries,** with the notice | 4 | new `primary.ts`, `bridge.ts`, panel | Second window cannot reach a settings page, in the panel or a browser tab, and knows who can |
| 6 | **Tighten and document.** Tooltip drops "or the harness" once outboxes are private; `docs/harness.md` 171 and `docs/manual.md` 227 rewritten; the ten-second Local-mode check documented | 3, 4 | `ui/statusBar.ts`, docs | The docs no longer promise a contract nobody tested |

Two gates, because two assumptions carry weight:

- **Before step 4,** prove that the tool address can come from the process environment (`!!js` reading `VLLMC_EDITOR_URL` and `VLLMC_EDITOR_TOKEN`) by booting a harness, not by dumping config. If it will not, decide then between a fresh `--dump-config` per spawn and a per-window profile.
- **Before step 5,** list which settings rows can be disabled without taking approvals, presets, tools or the session picker with them.

Steps 1 and 2 both land in `supervisor.ts` and run one after the other. Step 3 is elsewhere and can be built while 1 and 2 review.

The after-tests are manual and belong in `docs/manual.md`, because no automated test will open two VS Code windows for us: prompt in both, close one, reload one, kill one from a task manager, and open two builds side by side.

## Verified on 2026-11-16

Against the installed `@deepseek-ai/dsh` 0.2.2-rc.3. Scratch instances ran in a temporary `$DSH_HOME` and are deleted; no repository file and no live harness was touched.

1. **`--patch` carries the endpoint.** Composing the live profile with `--dump-config` and re-applying it as a launch overlay replaced the `vllmc-editor-mcp` URL and token in all three tool-bearing presets; the composed tree came back with the same 314 rows, only those three children differed, and nothing was reported.
2. **Two harnesses in one home run side by side.** Two throwaway instances booted concurrently against one scratch home, no errors, separate ephemeral ports. The conflict is silent data loss in `single` storage units, not a crash.
3. **`defaultDirectory ?? process.cwd()`, absolute or it throws.** We spawn with `cwd: o.dshHome` (`supervisor.ts` 484), so a session with no recorded directory starts in the harness home today. Fix regardless of this plan.
4. **~300 MB idle, under 15 s to listening.** Two idle instances: 298 MB and 304 MB working set. The 351 MB number was a harness carrying a long conversation.
5. **The home's three state kinds behave differently,** as tabled above: ConfigEditor reconciles external changes under a profile lock, the credential store patches under a cross-process writer lock and watches the file, and JSON storage units are memory-authoritative and written whole.

## To verify while building

1. The `!!js` environment expression for the tool URL and token, proven by booting rather than dumping.
2. Which settings rows can be disabled without taking approvals, presets, tools or the session picker with them.
3. That a per-window storage root does not confuse the folder picker or the chat list beyond the expected divergence.
4. Idle memory with our adapter mounted, not the bare web profile.

## Rejected

| Option | Why |
|---|---|
| One harness shared by all windows, with ownership and leases to decide who may stop it | The whole complexity of the first draft, and it left the real bug untouched: one harness still means one window's editor |
| One harness, one preset per window, sessions pick the right one | Only correct if every session picks correctly, browser tabs and `dsh headless` included. Right by hoping |
| One harness, refuse calls whose folder is not ours | Trusts the model to name the folder, and answers *no* after the user pressed go |
| A private home per window | Works, but it duplicates the credential store and the profile for no benefit once sharing turns out to be supported, and it invents a garbage-collection problem |
| Copy the primary's settings into the second window's home | Superseded an hour later: if the file is the synchronisation, sharing it beats copying it, and copying guarantees a stale second window |

**The upstream ask.** The clean version of a shared harness needs the harness to say which session a tool call came from, so the extension can hand it to the right window. `dsh-mcp-client` sends nothing of the kind today. If that ever lands, one harness becomes safe again and this document gets rewritten.
