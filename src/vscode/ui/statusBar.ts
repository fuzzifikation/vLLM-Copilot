/**
 * Last-request status bar chip (issue #10): the usage store's second render
 * surface next to the Dashboard tree.
 *
 * Shows the glyph of the model that served the latest request plus that run's
 * generation speed. Hover expands the chip into the shared Markdown panel for
 * the single request: cost, token split, generation and prompt-processing
 * speed, TTFT, timing and context usage, on which server - framed as the LAST
 * reply only, since that is all the chip ever shows. Click focuses the
 * Dashboard view container.
 *
 * The two pills are a pair: this chip on the Right at priority 90, the harness
 * pill at 91 so it sits immediately to its left. They stay two items because
 * they meter two disjoint streams - this window's Copilot provider on one side,
 * the harness process's outbox on the other - and in Agent Host mode VS Code
 * routes the machine's Copilot chats through one window's extension host while
 * any window may drain that outbox. One merged item would therefore show a
 * number this window's other interface never produced, over one click that can
 * answer only one of "open the Dashboard" and "give me the harness". Each panel
 * names the interface it meters, in its framing line and its closing line.
 *
 * Data comes exclusively from the in-memory last-request capture in
 * `usage/usageStore` (fed by consumeStream on the request path). No endpoint
 * is ever queried here, no polling: updates arrive via
 * `onUsageStoreDidChange`. The capture is ephemeral, so the chip stays
 * hidden until the first completed request of the session - after a reload
 * there honestly is no "last run" to display.
 *
 * One exception, and it changes no number: while this window has served
 * nothing, the file ledger may still hold requests that other windows or the
 * harness recorded (VS Code routes the machine's Copilot chats through one
 * window's extension host). The chip then shows the bare model glyph with a
 * tooltip saying exactly that, and no speed: nothing decoded here, so any
 * tok/s would be invented.
 *
 * Besides the single reply, the panel keeps a session odometer as a third
 * "Max" column: the best output length, total size, generation speed and
 * prompt-processing speed seen since VS Code started (module state, in-memory,
 * never persisted). Useful for sizing the output budget; a Reset link zeroes it
 * and re-folds the displayed reply as the new baseline. The odometer's rules,
 * including which runs may set a speed record, are `core/usage/speed.ts`'s.
 *
 * The rate math, the cost derivation, and the panel itself are shared with the
 * DeepSeek Harness pill (`ui/requestHover.ts`, `core/usage/speed.ts`): both
 * surfaces must render the same numbers with the same rules, one place to fix.
 */

import * as vscode from 'vscode';
import { readForeignRequestCount, getLatestRequest, onUsageStoreDidChange } from '../state/usageStore.js';
import { foldRequestPeak, measureRequest, newRequestPeaks, type RequestPeaks } from '../../core/usage/speed.js';
import { fmtTokPerSec } from './dashboard.js';
import { buildRequestHover, requestIcon } from './requestHover.js';

/** Toggle key; the module renders nothing while it is off. */
const SETTING = 'vllm-copilot.statusBar.enabled';
/** Auto-registered focus command for the contributed tree view: reveals the
 *  Dashboard when hidden and moves keyboard focus to it when visible (the
 *  generic container-reveal command is a no-op while already open). */
const FOCUS_DASHBOARD = 'vllm-copilot.dashboard.focus';
/** Tooltip link that zeroes the session odometer. Not in the palette: the
 *  reset belongs where the numbers are read. */
const RESET_PEAKS = 'vllm-copilot.statusBar.resetPeaks';

/** Session odometer; see the law in `core/usage/speed.ts`. */
const peaks: RequestPeaks = newRequestPeaks();

/**
 * Create the chip and keep it in sync with the usage store. Registration is
 * unconditional: visibility is decided per render from the setting, whether
 * any request has been captured yet, and whether the ledger holds foreign
 * requests to explain.
 */
export function registerStatusBar(): vscode.Disposable {
  const item = vscode.window.createStatusBarItem('vllm-copilot.lastRequest', vscode.StatusBarAlignment.Right, 90);
  item.name = 'vLLM-Copilot last request';
  item.command = { command: FOCUS_DASHBOARD, title: 'Show vLLM-Copilot Dashboard' };
  // Requests other windows and the harness persisted. Cached, because the
  // source is a file read and the chip renders on every store change; refreshed
  // on registration, on each store change, and when the window regains focus
  // (the moment a stale number would get looked at).
  let foreignRequests = 0;
  let disposed = false;
  const render = () => renderStatusBar(item, foreignRequests);
  const refreshForeign = () => {
    // While this window serves Copilot traffic, `foreignRequests` is never
    // rendered (the chip shows the captured reply instead), so do not
    // re-read and re-parse usage.json on every request of the session.
    if (getLatestRequest()) return;
    void readForeignRequestCount().then(count => {
      if (disposed) return;
      foreignRequests = count;
      render();
    });
  };
  refreshForeign();
  const disposables: vscode.Disposable[] = [
    { dispose() { disposed = true; } },
    item,
    vscode.commands.registerCommand(RESET_PEAKS, () => {
      Object.assign(peaks, newRequestPeaks());
      // Re-render folds the displayed reply back in: the odometer restarts
      // from "now", and the reply on screen is part of "now".
      render();
    }),
    onUsageStoreDidChange(() => {
      render();
      // `refreshForeign` self-guards: while this window serves Copilot traffic
      // the foreign count is not renderable, so it declines the re-read.
      refreshForeign();
    }),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration(SETTING)) render();
    }),
    vscode.window.onDidChangeWindowState(state => {
      if (state.focused) refreshForeign();
    }),
  ];
  return vscode.Disposable.from(...disposables);
}

function isEnabled(): boolean {
  return vscode.workspace.getConfiguration().get<boolean>(SETTING, true);
}

function renderStatusBar(item: vscode.StatusBarItem, foreignRequests: number): void {
  if (!isEnabled()) {
    item.hide();
    return;
  }
  const data = getLatestRequest();
  if (!data) {
    // Nothing was served HERE. In Copilot Agent Host mode VS Code routes the
    // machine's chats through one window's extension host, so this chip would
    // otherwise stay dark with no word about the traffic the ledger is
    // counting. The bare glyph, and no speed: this window timed none of it.
    if (foreignRequests > 0) {
      item.text = '$(vllm-copilot-model)';
      item.tooltip = new vscode.MarkdownString(
        `No Copilot reply served in this window. ${foreignRequests} ${foreignRequests === 1 ? 'request was' : 'requests were'} recorded by other windows or the harness — the Copilot harness routes the machine's chats through one window.`,
      );
      item.show();
      return;
    }
    item.hide();
    return;
  }
  const icon = requestIcon(data);
  const rates = measureRequest(data);
  // Fold into the session odometer. Every recordRequest fires the store event
  // synchronously and this render reads the record just written, so each
  // request is folded exactly once; re-renders (config changes) are idempotent
  // maxes.
  foldRequestPeak(peaks, data, rates);
  const speed = rates.decode?.rate;
  item.text = speed != null ? `$(${icon}) ${fmtTokPerSec(speed)}` : `$(${icon})`;
  item.tooltip = buildRequestHover({
    framing: `_Last Copilot reply${data.usedByok ? ' · $(key) BYOK' : ''}_`,
    lastLabel: 'Last reply',
    icon,
    data,
    rates,
    peaks,
    links: [
      {
        command: FOCUS_DASHBOARD,
        icon: 'dashboard',
        label: 'Open Dashboard',
        tooltip: 'Show the vLLM-Copilot dashboard',
      },
      {
        command: RESET_PEAKS,
        icon: 'clear-all',
        label: 'Reset session max',
        tooltip: 'Forget the session maxima and start counting from this reply',
      },
    ],
    footnotes: [
      '_Last Copilot reply and max only._',
      '_Timed by this window. Nothing is stored._',
    ],
  });
  item.show();
}
