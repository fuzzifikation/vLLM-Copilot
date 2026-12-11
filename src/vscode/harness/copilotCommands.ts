/**
 * "DeepSeek Harness: Add GitHub Copilot Models..." - the user-facing wizard
 * around copilotSetup.ts.
 *
 * One command, idempotent: it signs the user into GitHub Copilot (github.com
 * or any company's GitHub Enterprise domain - the same device flow the
 * editor's own Copilot uses), stores the sign-in in the harness credential
 * store, and states the provider row in the profile's own patch layer so the
 * account's models appear in the harness model picker beside the local ones.
 * Re-running renews the sign-in and refreshes the model list in place.
 *
 * Order of operations on purpose: sign in FIRST, touch files SECOND - a
 * cancelled or failed login changes nothing on disk. The two writes are
 * separate on purpose too: a refused patch-layer merge (the user hand-wrote
 * their own llm-pi-ai row) still leaves a valid stored sign-in, and the
 * message names the one-line edit that finishes the job.
 *
 * Nothing here ever holds a token longer than the write that stores it, and
 * nothing logs one. The device code is shown: it is the public pairing code,
 * GitHub designed for exactly this.
 */
import * as vscode from 'vscode'
import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { BridgePaths } from './paths.js'
import { resolveHarnessNode } from './supervisor.js'
import {
  buildCopilotBlock,
  extractCopilotGrant,
  mergeGrantIntoCredentials,
  normalizeCopilotDomain,
  probeInstalledCopilotCatalog,
  resolvePiAiCli,
  runCopilotLogin,
  upsertCopilotBlock,
  writePrivateFile,
} from './copilotSetup.js'

export interface CopilotCommandDeps {
  paths: BridgePaths
  log: { info(message: string): void; warn(message: string): void; error(message: string): void }
  /** Whether the harness runtime is installed; the sign-in CLI lives inside it. */
  isInstalled: () => boolean
  /**
   * The provider row landed in the patch layer. Nothing hot-applies a patch
   * file - a restart is what converges - so this claims the write toward the
   * supervisor's edit watcher (the generic notice would duplicate it) and
   * offers the supervisor's draining restart instead, or names the window
   * that owns the harness. The wizard calls it instead of claiming "no
   * restart": a promise the runtime does not keep is how a working sign-in
   * looks like a failure.
   */
  onRowWritten?: (file: string, content: string) => void
}

const CREDENTIALS_FILE = '.credentials.yaml'
const PATCH_FILE = 'cordis.patch.yml'
/** Diagnostic trail of the last attempt; see `trailTo`. */
const TRAIL_FILE = 'copilot-setup.log'

/**
 * Breadcrumbs of one attempt, written to the bridge's own directory. This
 * command spans three worlds - the extension host, a child CLI process and
 * the user's browser - and none of their transient toasts can be re-read
 * afterwards when a run silently goes wrong. Each attempt truncates the
 * trail (only the newest attempt survives). Nothing secret ever rides it:
 * the device code - the only quasi-secret that passes through - is recorded
 * as a milestone, not as its value, and credentials and patch text are
 * recorded as byte counts, never as content.
 */
function trailTo(file: string): (line: string) => void {
  return (line: string): void => {
    try {
      appendFileSync(file, `${new Date().toISOString()}  ${line}\n`, 'utf8')
    } catch {
      /* diagnostics never sink the command they describe */
    }
  }
}

export function registerCopilotCommands(deps: CopilotCommandDeps): vscode.Disposable[] {
  return [
    vscode.commands.registerCommand('vllm-copilot.harness.addCopilotModels', () => guardedAddCopilotModels(deps)),
    // Deactivating (reload, uninstall) must not orphan a CLI that is still
    // polling a live device code, scratch directory and all. (Plain object:
    // structurally a Disposable, no constructor needed from the host API.)
    { dispose: (): void => activeKill?.() },
  ]
}

let wizardBusy = false
let activeKill: (() => void) | undefined

async function guardedAddCopilotModels(deps: CopilotCommandDeps): Promise<void> {
  if (wizardBusy) {
    void vscode.window.showInformationMessage('DeepSeek Harness: the GitHub Copilot sign-in is already running in this window - the progress notification shows where it waits.')
    return
  }
  wizardBusy = true
  // What this attempt managed to write before any failure - the toast below
  // must never claim "nothing was changed" after the credential store did
  // change (the store hot-publishes; a live grant sitting there is real).
  // The box is not style: a closure writes it, and TypeScript only lets a
  // property (not a captured local) change its narrowed type that way.
  const phase: { store: 'nothing' | 'credential' } = { store: 'nothing' }
  // The trail is diagnostics of a harness on disk: while nothing is
  // installed the command stays dormant - no folder of its own.
  const trailFile = path.join(deps.paths.vllmc, TRAIL_FILE)
  const trail = deps.isInstalled() ? openTrail(trailFile) : (): void => {}
  try {
    await addCopilotModels(deps, trail, () => {
      phase.store = 'credential'
    })
  } catch (err) {
    const e = err as Error
    trail(`FATAL: ${e.message}`)
    trail(`stack: ${String(e.stack).split('\n').slice(1, 4).join(' | ').trim()}`)
    deps.log.error(`add GitHub Copilot models failed: ${e.message}`)
    const truth =
      phase.store === 'credential'
        ? ' Your GitHub sign-in IS stored in the harness credential store; the last file step failed. Re-run the command (a second sign-in simply replaces the first).'
        : ' Nothing was changed.'
    void vscode.window.showErrorMessage(`DeepSeek Harness: adding GitHub Copilot failed (${e.message}).${truth}`)
  } finally {
    wizardBusy = false
  }
}

/** Fresh trail for one attempt; failures to write it never sink the command. */
function openTrail(trailFile: string): (line: string) => void {
  try {
    mkdirSync(path.dirname(trailFile), { recursive: true })
    writeFileSync(trailFile, `# GitHub Copilot setup attempt ${new Date().toISOString()}\n`, 'utf8')
  } catch {
    /* the trail is diagnostics; a missing trail changes nothing else */
  }
  return trailTo(trailFile)
}

/**
 * A window closed mid-sign-in can leave the CLI's scratch directory behind
 * once its device code approves - a full token grant sitting in %TEMP%. The
 * device code itself dies at ~15 minutes, so anything older than an hour is
 * nobody's live attempt: best-effort reap on every new attempt.
 */
function reapStaleLoginScratch(): void {
  try {
    const root = tmpdir()
    const now = Date.now()
    for (const name of readdirSync(root)) {
      if (!name.startsWith('vllmc-copilot-login-')) continue
      const dir = path.join(root, name)
      try {
        if (now - statSync(dir).mtimeMs > 60 * 60_000) rmSync(dir, { recursive: true, force: true })
      } catch {
        /* vanished or owned by a live attempt (young) - leave it */
      }
    }
  } catch {
    /* unreadable temp root: nothing to reap */
  }
}

async function addCopilotModels(deps: CopilotCommandDeps, trail: (line: string) => void, markCredential: () => void): Promise<void> {
  const { paths, log } = deps
  if (!deps.isInstalled()) {
    const choice = await vscode.window.showInformationMessage(
      'DeepSeek Harness: the GitHub Copilot sign-in runs through the harness runtime, which is not installed on this machine yet.',
      'Install or Update Harness…',
    )
    trail(`offered install, answer: ${choice ?? 'dismissed'}`)
    if (choice === 'Install or Update Harness…') await vscode.commands.executeCommand('vllm-copilot.harness.installOrUpdate')
    return
  }

  // Refuse early, before any browser dance, when the patch layer holds a
  // hand-written llm-pi-ai row that this command must not double-write.
  const patchFile = path.join(paths.profile, PATCH_FILE)
  const patchBefore = readIfExists(patchFile)
  trail(`preflight: patch file ${patchBefore === undefined ? 'absent (fresh profile)' : `read (${patchBefore.length} bytes)`}`)
  if (patchBefore !== undefined) {
    const preflight = upsertCopilotBlock(patchBefore, buildCopilotBlock([]))
    if (preflight.conflict) {
      trail('preflight: foreign llm-pi-ai row found - refused before sign-in')
      void vscode.window.showWarningMessage(
        'DeepSeek Harness: your profile patch layer (cordis.patch.yml) already carries a hand-written row for the ' +
          '@deepseek-ai/dsh-llm-pi-ai provider. This command refuses to add a second one, because patch entries ' +
          "replace the provider's whole config and would silently wipe your row. Add this under that row's " +
          '`config: providers:` instead, then sign in again if you want the stored credential:\n' +
          '  github-copilot:\n    displayName: GitHub Copilot',
        { modal: true, detail: patchFile },
      )
      return
    }
  }

  const answer = await askDomain()
  if ('cancelled' in answer) {
    trail('domain box cancelled')
    return
  }
  // A blank answer is NOT a cancellation: it is github.com, the ordinary
  // case. The two used to share `undefined` and the wizard silently exited
  // on plain Enter - the bug a user hits first, so the types keep them
  // apart forever.
  const domain = answer.domain
  trail(`domain answered: ${domain ?? 'github.com (blank)'}`)

  const nodePath = resolveHarnessNode()
  const cliPath = resolvePiAiCli(paths.runtime)
  trail(`spawning sign-in: node=${nodePath} cli=${cliPath}`)
  reapStaleLoginScratch()

  let login
  try {
    login = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: 'DeepSeek Harness: waiting for GitHub Copilot sign-in (cancel here to abort)…',
        cancellable: true,
      },
      async (progress, token) =>
        runCopilotLogin({
          nodePath,
          cliPath,
          domain,
          signal: { get aborted() { return token.isCancellationRequested } },
          onSpawn: (kill) => {
            activeKill = kill
          },
          // The sign-in instruction rides the PROGRESS notification too, not
          // only the transient toast: the toast auto-dismisses, and a user
          // who misses its code has nothing to act on while the spinner
          // waits. The progress box stays for the whole wait, and VS Code
          // turns the URL in it into a live link.
          onDeviceCode: ({ code, url }) => {
            trail(`verification prompt shown (url ${url}, code presented to the user, not logged)`)
            progress.report({ message: `Open ${url} in your browser and enter the code ${code} - the code expires in about 15 minutes.` })
            void presentDeviceCode(code, url)
          },
        }),
    )
  } catch (err) {
    const e = err as Error & { cancelled?: boolean }
    if (e.cancelled) {
      trail('login cancelled by user')
      void vscode.window.showInformationMessage('DeepSeek Harness: GitHub Copilot sign-in cancelled; nothing was changed.')
      return
    }
    trail(`login failed: ${e.message}`)
    throw e
  }
  trail('sign-in completed, auth.json received')

  try {
    const { payload, modelIds } = extractCopilotGrant(login.authJson)
    trail(`grant extracted (${Object.keys(payload).length} fields, ${modelIds.length} account model id(s))`)

    // Only ids the INSTALLED catalog knows may enter the row: one account id
    // the pinned pi-ai has not caught up with would make the strict config
    // validator reject the whole write, not just that model. Unknown catalog
    // (probe failed) or nothing shared → omit `models:` and let the full
    // installed catalog serve - degraded listing beats a rejected config.
    const catalogIds = await probeInstalledCopilotCatalog({ nodePath, runtimeDir: paths.runtime })
    const served = catalogIds === undefined ? [] : modelIds.filter((id) => catalogIds.includes(id))
    const dropped = modelIds.length - served.length
    trail(catalogIds === undefined
      ? 'catalog probe unavailable - row omits models: (installed catalog serves)'
      : `catalog holds ${catalogIds.length} id(s); row lists ${served.length} of ${modelIds.length} account id(s)${dropped > 0 ? ` (${dropped} awaiting a runtime update)` : ''}`)

    // 1. The credential store: the record the harness resolves per request,
    //    hot-published by the store's own file watcher. A file that exists
    //    but will not read must stop the write, never be replaced blind.
    const credFile = path.join(paths.root, CREDENTIALS_FILE)
    const merged = mergeGrantIntoCredentials(readIfExists(credFile) ?? '', payload)
    writePrivateFile(credFile, merged)
    markCredential()
    trail(`credential store written (${merged.length} bytes) at ${credFile}`)

    // 2. The profile patch layer: the provider row above the generated block.
    //    A successful probe with an empty intersection means every model the
    //    account offers is newer than this runtime's catalog; writing the row
    //    would then serve the whole built-in catalog, models the plan cannot
    //    call included. Keep the sign-in, skip the row, and say why.
    let rowWritten = false
    let rowSkipped = false
    if (catalogIds !== undefined && served.length === 0) {
      rowSkipped = true
      trail('provider row skipped: no account model id is in the installed catalog')
      log.warn('copilot sign-in stored, but no account model is in the installed runtime catalog; provider row not written')
    } else {
      const patchText = readIfExists(patchFile) ?? ''
      const upsert = upsertCopilotBlock(patchText, buildCopilotBlock(served))
      if (upsert.conflict) {
        trail('provider row refused: foreign llm-pi-ai row appeared during sign-in')
        log.warn('copilot sign-in stored, but the patch-layer row was refused (foreign llm-pi-ai row)')
      } else {
        mkdirSync(paths.profile, { recursive: true })
        writePrivateFile(patchFile, upsert.text)
        rowWritten = true
        trail(`provider row ${upsert.changed ? 'written' : 'already current'} at ${patchFile} (${served.length} model id(s)${catalogIds === undefined ? ', catalog probe unavailable' : ` of ${modelIds.length} account id(s)`})`)
        // Claim the write toward the edit watcher and offer the restart that
        // actually applies the row - a patch file is NOT hot-applied.
        deps.onRowWritten?.(patchFile, upsert.text)
      }
    }
    log.info(`GitHub Copilot sign-in stored (record llm-pi-ai/github-copilot)${rowWritten ? `, provider row written (${served.length} model(s))` : ', provider row not written'}`)

    const where = rowWritten
      ? 'The models join the harness picker as "GitHub Copilot" when the harness restarts - a notice follows with the restart.'
      : rowSkipped
        ? "None of the models your plan offers is in this harness runtime's catalog yet. Run \"Install or Update Harness…\", then this command again, to open the door."
        : `The sign-in is stored, but your own llm-pi-ai row in ${patchFile} still needs 'github-copilot: { displayName: GitHub Copilot }' under its providers: before the models appear.`
    const door =
      rowWritten && served.length > 0
        ? `GitHub Copilot is now an extra model door - ${served.length} model(s) from your Copilot plan${dropped > 0 ? ` (${dropped} arrive with the next harness update)` : ''}. `
        : rowWritten
          ? 'GitHub Copilot is now an extra model door - the installed Copilot catalog (the account list could not be matched to it). '
          : 'GitHub Copilot signed in, but the door is not open yet. '
    const choice = await vscode.window.showInformationMessage(
      `DeepSeek Harness: ${door}` +
        `Sign-in stored in the harness credential store (it renews itself; re-run this command if it ever stops). ${where} ` +
        'Copilot usage is billed by your GitHub plan, outside the vLLM-Copilot dashboard totals.',
      'Open Harness',
    )
    if (choice === 'Open Harness') {
      try {
        await vscode.commands.executeCommand('vllm-copilot.harness.open')
      } catch {
        /* the panel can refuse while the window closes; the writes are done */
      }
    }
    trail('attempt finished: success message shown')
  } finally {
    activeKill = undefined
    login.cleanup()
  }
}

/** The one interactive question of the GitHub device login. */
async function askDomain(): Promise<{ cancelled: true } | { domain?: string }> {
  const input = await vscode.window.showInputBox({
    title: 'DeepSeek Harness: GitHub Copilot sign-in',
    prompt: 'GitHub Enterprise URL or domain - leave EMPTY for github.com.',
    placeHolder: 'company.ghe.com',
    ignoreFocusOut: true,
    validateInput: (value) => normalizeCopilotDomain(value).error ?? null,
  })
  if (input === undefined) return { cancelled: true }
  const { domain, error } = normalizeCopilotDomain(input)
  if (error) {
    void vscode.window.showWarningMessage(`DeepSeek Harness: ${error} Nothing was changed.`)
    return { cancelled: true }
  }
  // `domain` stays undefined for a blank answer - that is github.com, a
  // valid answer, deliberately distinguishable from `cancelled`.
  return { domain }
}

async function presentDeviceCode(code: string, url: string): Promise<void> {
  const choice = await vscode.window.showInformationMessage(
    `GitHub Copilot sign-in: open ${url} and enter the code ${code}. The code expires in about 15 minutes. ` +
      'Sign in with the SAME GitHub account that holds your Copilot plan.',
    'Open sign-in page',
    'Copy code',
  )
  if (choice === 'Open sign-in page') await vscode.env.openExternal(vscode.Uri.parse(url))
  else if (choice === 'Copy code') await vscode.env.clipboard.writeText(code)
}

function readIfExists(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8')
  } catch (err) {
    // Directory trouble is an error, not an empty shelf: only ENOENT reads
    // as ordinary absence. Overwriting a credentials or patch file we could
    // not read is the failure mode this refuses.
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw err
  }
}
