/**
 * Stale harness browser-tab prevention. A restored tab pointing at a dead
 * harness URL can break the editor's menu layer, so activation closes only
 * tabs on loopback addresses this extension served and only while unreachable.
 * Kept out of harness activation so the focus walk and shutdown sweep share
 * one small owner.
 */
import * as vscode from 'vscode'
import { originAnswers, readServedHostPorts, servedUrlsFile } from './served-urls.js'

export interface StaleTabLog {
  info(message: string): void
  warn(message: string): void
}

export interface StaleTabSweep {
  sweepStaleTabs(): Promise<number>
  sweepNow(): void
  closeOwnEmbeddedTabs(): Promise<void>
}

export function createStaleTabSweep(vllmcDir: string, logger: StaleTabLog): StaleTabSweep {
  function tabShows(label: string, tab: vscode.Tab): boolean {
    return tab.label === label || tab.label.includes(label)
  }

  function tabGroupShowing(label: string): vscode.TabGroup | undefined {
    for (const group of vscode.window.tabGroups.all) {
      if (group.tabs.some((tab) => tabShows(label, tab))) return group
    }
    return undefined
  }

  // VS Code 1.140 exposes no command to close one named tab. Walk groups and
  // tabs until the target is active, then close it; focus is asynchronous so
  // re-read reality each step and keep the walk bounded.
  async function closeStaleTab(label: string): Promise<boolean> {
    const nap = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
    for (let step = 0; step < 24; step += 1) {
      const group = tabGroupShowing(label)
      if (!group) return true
      const active = vscode.window.tabGroups.activeTabGroup
      if (active.viewColumn === group.viewColumn && active.activeTab?.label === label) {
        await vscode.commands.executeCommand('workbench.action.closeActiveEditor')
        await nap(400)
      } else {
        await vscode.commands.executeCommand(
          active.viewColumn === group.viewColumn ? 'workbench.action.nextEditorInGroup' : 'workbench.action.focusNextGroup',
        )
        await nap(60)
      }
    }
    return !tabGroupShowing(label)
  }

  async function sweepStaleTabs(): Promise<number> {
    const hostPorts = readServedHostPorts(servedUrlsFile(vllmcDir))
    let closed = 0
    for (const hostPort of hostPorts) {
      for (;;) {
        if (!tabGroupShowing(hostPort)) break
        if (await originAnswers(hostPort)) {
          logger.info(`keeping the browser tab on ${hostPort}: something answers there now`)
          break
        }
        if (!(await closeStaleTab(hostPort))) {
          logger.warn(`could not close the stale harness tab on ${hostPort}: close it by hand, then reload the window to bring its menus back`)
          break
        }
        closed += 1
        logger.info(`closed the stale harness tab on ${hostPort}: its URL died with the last session`)
      }
    }
    if (closed) {
      logger.info(
        `stale-tab sweep: closed ${closed} dead harness tab(s); the next session starts clean, and if this window's menus are hidden, one "Developer: Reload Window" brings them back`,
      )
    }
    return closed
  }

  function sweepNow(): void {
    void sweepStaleTabs().catch((err: Error) => logger.warn(`stale-tab sweep failed: ${err.message}`))
  }

  // At shutdown the origin may still answer, but the next window reissues the
  // port and token. Close this window's own harness tabs before they can restore.
  async function closeOwnEmbeddedTabs(): Promise<void> {
    for (const hostPort of readServedHostPorts(servedUrlsFile(vllmcDir))) {
      for (;;) {
        if (!tabGroupShowing(hostPort)) break
        if (!(await closeStaleTab(hostPort))) break
        logger.info(`closed the harness tab on ${hostPort} before shutdown: dead URLs must not survive into the next session`)
      }
    }
  }

  return { sweepStaleTabs, sweepNow, closeOwnEmbeddedTabs }
}
