/**
 * Harness uninstall flow. It owns stop, confirmation, holder checks, the locked
 * tree delete, and truthful reporting of what remains. Activation supplies the
 * live bridge and its state callbacks; this module owns only the destructive
 * transaction.
 */
import * as vscode from 'vscode'
import { existsSync, mkdirSync, readdirSync, rmdirSync } from 'node:fs'
import path from 'node:path'
import type { Bridge, BridgeLog } from './bridge.js'
import type { BridgePaths } from './paths.js'
import { deletableWithin, directorySize, formatBytes, removeTree } from './disk.js'
import { isProcessAlive } from './ingest.js'
import { acquireStartLock, isStartLockHeld } from './start-lock.js'
import { findHarnessProcesses, probeHarness, readPidRecord, sweepDetachedHarnesses } from './supervisor.js'

export interface UninstallHarnessDeps {
  paths: BridgePaths
  bridge: Bridge
  logger: BridgeLog
  isStarting(): boolean
  syncInstalledState(): void
  /** Fold the outbox into the dashboard ledger, so a usage count taken after a
   *  stop names what still waits and not what the last poll happened to see. */
  ingest(): Promise<void>
  pendingUsageRecords(): number
  sweepStaleTabs(): Promise<number>
  showOutput(): void
}

export function createUninstallHarness(deps: UninstallHarnessDeps): () => Promise<void> {
  const { paths, bridge, logger, showOutput } = deps

  return async function uninstallHarness(): Promise<void> {
    if (deps.isStarting()) {
      void vscode.window.showWarningMessage('A harness start is in flight; let it finish (or stop it) before uninstalling.')
      return
    }
    if (!existsSync(paths.root)) {
      deps.syncInstalledState()
      void vscode.window.showInformationMessage('The DeepSeek Harness is not installed on this machine; there is nothing to uninstall.')
      return
    }
    if (isStartLockHeld(paths.startLock)) {
      void vscode.window.showWarningMessage('Another editor window is installing or starting the harness; try the uninstall again once it reports. Nothing was deleted.')
      return
    }

    let tookOver = false
    if (!bridge.supervisor.running) {
      const record = readPidRecord(paths.pid)
      if (record && (isProcessAlive(record.pid) || (await probeHarness(record.url)))) {
        try {
          bridge.supervisor.adopt(record)
          tookOver = true
        } catch {
          // A child of this window may have just exited. The holder scan below
          // is the reaper for that case.
        }
      }
    }
    if (bridge.supervisor.running || bridge.supervisor.adopted) {
      const adopted = bridge.supervisor.adopted
      const active = bridge.activeRequests()
      const go = await vscode.window.showWarningMessage(
        `Uninstall the DeepSeek Harness?` +
          (adopted ? ' It runs in a window that is not this one, or was left running by one that has closed, and it stops here.' : '') +
          ` ${active ? `Its ${active} in-flight request(s) end with it.` : 'The running harness stops first.'}`,
        { modal: true },
        'Stop and continue',
      )
      if (go !== 'Stop and continue') {
        if (tookOver) bridge.supervisor.release()
        return
      }
      const result = await bridge.stop()
      if (!result.drained) {
        void vscode.window.showWarningMessage(`${result.remaining} in-flight harness request(s) were cut by the uninstall stop.`)
      }
      // Disarm the sweep, then fold. The confirm dialog below counts the records
      // that still wait, and a drained turn the pass has not paid yet reads to the
      // user as finished work about to be deleted.
      deps.syncInstalledState()
      await deps.ingest()
      // Close surviving tabs before their URL record is deleted.
      await deps.sweepStaleTabs()
    }

    const pendingUsage = deps.pendingUsageRecords()
    const confirm = await vscode.window.showWarningMessage(
      'Uninstall the DeepSeek Harness?',
      {
        modal: true,
        detail:
          `This deletes the harness runtime, its profile and every saved session` +
          `${pendingUsage ? `, plus ${pendingUsage} usage record(s) your dashboard has not received yet` : ''} from:\n${paths.root}\n\n` +
          'Workspace prompt recordings (.vllm/dsh-system-messages.json) and harness personality files live OUTSIDE this folder and survive the uninstall. ' +
          'Only recording files older versions left inside this folder go with it. ' +
          'Your vLLM-Copilot servers, models, and usage totals are untouched - vLLM-Copilot itself stays installed. ' +
          '"Install or Update Harness…" brings the harness back with fresh sessions.',
      },
      'Uninstall',
    )
    if (confirm !== 'Uninstall') return

    if (!deletableWithin(paths.root, path.dirname(paths.root))) {
      void vscode.window.showErrorMessage('Refusing to delete the harness home: it does not resolve inside vLLM-Copilot\'s storage directory. Something replaced that folder - look into it before deleting anything by hand.')
      return
    }

    const holders = await findHarnessProcesses(paths.root)
    const label = (proc: { pid: number; name: string }): string => (proc.name ? `${proc.name} (pid ${proc.pid})` : `pid ${proc.pid}`)
    if (holders.length) {
      logger.info(`uninstall found processes naming that folder: ${holders.map(label).join(', ')}`)
      const go = await vscode.window.showWarningMessage(
        `${holders.length} process(es) name that folder in their command line: ${holders.map(label).join(', ')}. A harness launcher is usually among them, and so is any program merely started with that path in its arguments, so read the names before agreeing. Ending them is what lets the delete proceed.`,
        { modal: true },
        'End them and continue',
      )
      if (go !== 'End them and continue') return
    }

    mkdirSync(path.dirname(paths.startLock), { recursive: true })
    const held = await acquireStartLock({ lockFile: paths.startLock, pidFile: paths.pid, log: logger, waitMs: 15_000, isAdoptable: async () => true })
    if (held.kind === 'adopt') {
      void vscode.window.showWarningMessage('The DeepSeek Harness is running; stop it before uninstalling. Nothing was deleted.')
      return
    }
    if (held.kind === 'busy') {
      void vscode.window.showWarningMessage('Another editor window is installing or starting the harness; try the uninstall again once it reports. Nothing was deleted.')
      return
    }

    let freed = 0
    let failure: Error | undefined
    try {
      if (holders.length) {
        await sweepDetachedHarnesses(paths.root)
        logger.info(`ended the harness processes this window had no record of: ${holders.map(label).join(', ')}`)
      }
      await Promise.resolve(
        vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title: 'Uninstalling the DeepSeek Harness', cancellable: false },
          async (progress) => {
            progress.report({ message: 'measuring the folder' })
            freed = directorySize(paths.root)
            progress.report({ message: 'deleting' })
            try {
              await removeTree(paths.root, {
                // Private bytes go first so an interrupted delete leaves
                // re-downloadable packages rather than secrets or transcripts.
                prioritize: ['.credentials.yaml', 'sessions', 'attachments', 'storages', 'profiles'],
                onAttempt: (message) => progress.report({ message }),
              })
            } catch (err) {
              failure = err as Error
            }
          },
        ),
      )
    } finally {
      held.lock.release()
    }

    deps.syncInstalledState()
    const done = `DeepSeek Harness uninstalled (${formatBytes(freed)} freed). vLLM-Copilot stays installed; "Install or Update Harness…" brings the harness back.`
    if (failure) {
      // Judge the outcome from disk, not from the last delete's error code.
      const stillThere = existsSync(paths.root)
      let left: string[] | undefined
      if (stillThere) {
        try {
          left = readdirSync(paths.root)
        } catch {
          // Unreadable contents mean the failure is real.
        }
      }
      if (!stillThere) {
        logger.info(`uninstall: ${paths.root} is gone although the last delete attempt reported "${failure.message}"; nothing is left to delete`)
        void vscode.window.showInformationMessage(done)
        return
      }
      if (left !== undefined && left.length === 0) {
        logger.info(`uninstall emptied ${paths.root} (${formatBytes(freed)} freed); only the empty folder itself refused to go: ${failure.message}`)
        const choice = await vscode.window.showWarningMessage(
          `DeepSeek Harness uninstalled: every file under ${paths.root} is gone (${formatBytes(freed)} freed). ` +
            'The empty folder itself is still held by a program using it as its current folder, usually a terminal or File Explorer window. ' +
            'Close that window, then delete the empty folder manually or choose "Remove Empty Folder" to try again. ' +
            'The uninstaller itself does not request elevation. When checked, no harness files remained inside; the next editor start also tries to remove the folder if it is still empty.',
          'Remove Empty Folder',
          'Open Folder',
          'Show Log',
        )
        if (choice === 'Remove Empty Folder') {
          if (!deletableWithin(paths.root, path.dirname(paths.root))) {
            if (existsSync(paths.root)) {
              void vscode.window.showWarningMessage(
                `The folder ${paths.root} is no longer the empty directory this dialog reported, so it was left untouched. Look at it before deleting it by hand.`,
              )
            } else {
              void vscode.window.showInformationMessage('The empty harness folder is already gone.')
            }
            return
          }
          try {
            // Never recurse here: the dialog may have waited while another
            // window installed into the same tree. rmdir only removes a
            // directory that is still empty and otherwise leaves it alone.
            rmdirSync(paths.root)
            void vscode.window.showInformationMessage('The empty harness folder is gone.')
          } catch (err) {
            const code = (err as NodeJS.ErrnoException).code
            if (code === 'ENOENT') {
              void vscode.window.showInformationMessage('The empty harness folder is already gone.')
            } else if (code === 'ENOTEMPTY' || code === 'EEXIST') {
              void vscode.window.showWarningMessage(
                `The folder ${paths.root} is no longer empty, so it was left untouched. Run Uninstall Harness again to remove the new contents.`,
              )
            } else {
              void vscode.window.showWarningMessage(
                `The empty folder is still held (${(err as Error).message}). Close the program using it, then delete the folder manually in File Explorer or a terminal. The uninstaller itself does not request elevation.`,
              )
            }
          }
        } else if (choice === 'Open Folder') {
          // Open the parent so revealing the leftover does not itself hold the
          // directory the message asks the user to delete.
          await vscode.env.openExternal(vscode.Uri.file(path.dirname(paths.root)))
        } else if (choice === 'Show Log') showOutput()
        return
      }
      const survivors = left === undefined ? [] : left.slice(0, 8)
      const remaining = await findHarnessProcesses(paths.root)
      const inside =
        left === undefined
          ? ' The folder is there, but its contents cannot even be read.'
          : ` What is left in it: ${survivors.join(', ')}${survivors.length === 8 ? ', among others' : ''}.`
      logger.error(
        `uninstall could not delete ${paths.root}: ${failure.message}${inside}` +
          (remaining.length ? `; still naming that folder: ${remaining.map(label).join(', ')}` : '; nothing in the process table names that folder'),
      )
      const choice = await vscode.window.showErrorMessage(
        `DeepSeek Harness was only partly uninstalled. We removed what we could, but the folder is still at ${paths.root}.${inside} ` +
          (remaining.length
            ? `Still naming it in their command lines: ${remaining.map(label).join(', ')}.`
            : 'Nothing in the process table names that folder, which is not the same as nothing holding it: a program standing INSIDE the folder, usually a terminal or File Explorer window, blocks the delete and is invisible here.') +
          ` The delete reported: ${failure.message}. Close any program using that folder, then delete the folder manually in File Explorer or a terminal, or choose "Try Again" to retry. The uninstaller itself does not request elevation.`,
        'Try Again',
        'Open Folder',
        'Show Log',
      )
      if (choice === 'Try Again') void vscode.commands.executeCommand('vllm-copilot.harness.uninstall')
      else if (choice === 'Open Folder') await vscode.env.openExternal(vscode.Uri.file(path.dirname(paths.root)))
      else if (choice === 'Show Log') showOutput()
      return
    }
    void vscode.window.showInformationMessage(done)
  }
}
