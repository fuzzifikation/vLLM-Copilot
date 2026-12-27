/**
 * Machine-level prerequisites, answered before any npm traffic.
 *
 * The start path used to discover a missing Node by watching `npm install`
 * fail with cmd.exe's standard "not recognized as an internal or external
 * command", and a machine missing `pnpm` died mid-install on dsh's own plugin
 * step. All three are machine facts the bridge can ask in half a second with
 * three `--version` calls, so the answer arrives as a named tool and a fix, not
 * as a forensics exercise. A tool that is NOT THERE is what this file refuses,
 * because without it the install cannot happen at all.
 *
 * It does not judge versions (owner ruling 2026-12-17: never over-guard). The
 * Node version the certified dsh states is read from `dsh/dsh.json` and
 * reported, and nothing more: npm only warns about an engine mismatch and
 * installs anyway unless `engine-strict` is set (this repository does not set
 * it), and dsh does not police its own floor either - `@deepseek-ai/dsh@0.3.0-rc.4`
 * prints its version and composes a headless profile on a Node below the range
 * it states (measured 2026-12-17). So a refusal here would be this extension
 * enforcing a vendor's advisory field stricter than the vendor does, on the
 * strength of a range we would have to interpret ourselves. That is a guard
 * without a true reason behind it, and it was removed the day it was named.
 * The number still reaches the user, in the same line, because information is
 * not a gate: `requiresNode` is stated, the machine's banner is stated, and the
 * human decides.
 *
 * Checks never throw and never hang a caller: every probe is awaited with a
 * timeout, and a probe that misbehaves is simply a failed check.
 *
 * No `vscode` import: plain node, testable in the vitest run.
 */
import { exec, execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { findNodeOnPath } from './supervisor.js'

const execAsync = promisify(exec)
const execFileAsync = promisify(execFile)

export interface PrereqCheck {
  name: 'node' | 'npm' | 'pnpm'
  ok: boolean
  /** The detected version banner when ok; absent on a failed probe. */
  version?: string
  /** One honest line: the version found, or the tool that is not there. */
  summary: string
  /** What the human must do, including the editor restart the fix implies. Absent when ok. */
  fix?: string
  /**
   * The exact paste-able command that performs the fix, offered for copying
   * but never run by the bridge: installing a tool ON the machine is the
   * human's decision (owner ruling 2026-11-12), so the product asks with the
   * command in the clipboard's reach instead of reaching for the shell.
   */
  command?: string
}

export const NODE_DOWNLOADS_URL = 'https://nodejs.org/en/download';

/** What installing Node.js means on this platform, for a human reading the check. */
export function nodeInstallHint(platform: NodeJS.Platform = process.platform): Pick<PrereqCheck, 'fix' | 'command'> {
  const tail =
    'Official Node.js distributions include npm. VS Code\u2019s own runtime cannot run the harness; ' +
    'vLLM-Copilot launches dsh with the node from your PATH, so restart the editor after installing.';
  if (platform === 'win32') {
    const command = 'winget install --id OpenJS.NodeJS.LTS --exact';
    return { command, fix: `Install Node.js from ${NODE_DOWNLOADS_URL}, or run "${command}" in PowerShell. ${tail}` };
  }
  if (platform === 'darwin') {
    const command = 'brew install node';
    return { command, fix: `Install Node.js from ${NODE_DOWNLOADS_URL}, or run "${command}" with Homebrew. ${tail}` };
  }
  return {
    fix: `Install Node.js from ${NODE_DOWNLOADS_URL} or through your system\u2019s package manager, then restart the editor. ${tail}`,
  };
}

/**
 * A Node version banner, and nothing else: `v24.10.3`, `24.9`, `v24.9.0-rc.1`,
 * a nightly suffix included. This answers "is the thing on PATH node". It
 * carries no opinion about WHICH node: a prerelease or an old stable is the
 * user's machine and usually works, and dsh runs on it or it does not.
 */
export function parseNodeBanner(banner: string): string | undefined {
  const text = banner.trim()
  return /^v?\d+\.\d+(\.\d+)?([-+][0-9A-Za-z.+-]+)?$/.test(text) ? text : undefined
}

/**
 * What the certified dsh says it needs, quoted for the summary. Best effort:
 * a missing or damaged `dsh.json` means the line does not carry the
 * clause. It is not a prerequisite failure, because there is nothing to enforce
 * it with, and an unreadable string must not become a refusal the user cannot
 * act on.
 */
function statedNodeRequirement(metadataDir: string): string {
  try {
    const stated = (JSON.parse(readFileSync(path.join(metadataDir, 'dsh.json'), 'utf8')) as { requiresNode?: unknown }).requiresNode
    return typeof stated === 'string' && stated.trim() !== '' ? stated.trim() : ''
  } catch {
    return ''
  }
}

/**
 * Probe the machine. Order is the install order: node first, because npm is
 * just a file in node's toolbox, and a user missing both performs one fix.
 *
 * @param metadataDir directory holding `dsh.json`, whose `requiresNode` is
 *   quoted in the node line (the installed extension's own `dsh` directory)
 */
export async function runPreflight(metadataDir: string): Promise<PrereqCheck[]> {
  const checks: PrereqCheck[] = []
  // Same law as the supervisor's launcher choice: inside the editor host the
  // execPath is Electron, which dsh's loader refuses, so only a real node on
  // PATH counts there. Outside Electron the caller IS a real node.
  const nodePath = process.versions.electron ? findNodeOnPath(process.env.PATH) : process.execPath
  const asks = statedNodeRequirement(metadataDir)
  // "asks", not "needs": the clause states the certified version's own claim so
  // a person can compare it with their machine, and the check passes either way.
  const askNote = asks ? `, while the certified harness asks ${asks}` : ''
  const nodeHint = nodeInstallHint()
  if (!nodePath) {
    checks.push({ name: 'node', ok: false, summary: 'no Node.js found on PATH', ...nodeHint })
  } else {
    try {
      const { stdout } = await execFileAsync(nodePath, ['--version'], { timeout: 15_000, windowsHide: true })
      const banner = parseNodeBanner(stdout)
      if (!banner) {
        checks.push({
          name: 'node',
          ok: false,
          summary: `the node at ${nodePath} answered --version with "${stdout.trim().slice(0, 60)}"`,
          ...nodeHint,
        })
      } else {
        checks.push({ name: 'node', ok: true, version: banner, summary: `${banner} at ${nodePath}${askNote}` })
      }
    } catch (err) {
      checks.push({ name: 'node', ok: false, summary: `the node at ${nodePath} could not run: ${(err as Error).message}`, ...nodeHint })
    }
  }
  const nodeWorks = checks[0]?.ok === true
  const npmHint: Pick<PrereqCheck, 'fix' | 'command'> = nodeWorks
    ? {
        ...(nodeHint.command ? { command: nodeHint.command } : {}),
        fix:
          'Node.js was found but npm did not answer. Reinstall or repair Node.js with its official installer or your Node distribution; ' +
          'npm ships with Node.js and must be on PATH. Restart the editor afterwards.',
      }
    : { fix: 'npm ships with official Node.js installers, so installing Node.js first supplies both. Restart the editor afterwards.' }
  // npm and pnpm are asked whatever the Node verdict was, so one run names every
  // missing tool at once instead of one per attempt.
  try {
    // Through the shell on purpose: npm is a `.cmd` on Windows, exactly the
    // shim the runtime module refuses to spawn directly. `exec` gives us the
    // shell instead of us giving it our arguments.
    const { stdout } = await execAsync('npm --version', { timeout: 20_000 })
    const version = stdout.trim()
    checks.push(
      version
        ? { name: 'npm', ok: true, version, summary: `npm ${version}` }
        : { name: 'npm', ok: false, summary: 'npm answered "npm --version" with nothing', ...npmHint },
    )
  } catch {
    checks.push({
      name: 'npm',
      ok: false,
      summary: 'npm did not answer "npm --version"',
      ...npmHint,
    })
  }
  // pnpm is not a formality we chose: dsh installs every profile plugin by
  // forwarding `pnpm add` (observed: exit 127 "pnpm was not found" on a
  // pnpm-free machine, AFTER the multi-minute npm runtime install). npm does
  // not ship it, so it is a third prerequisite with its own name and fix,
  // asked before any download rather than discovered at the plugin step.
  try {
    // Shell on purpose, same law as npm: pnpm is a `.cmd` shim on Windows too.
    const { stdout } = await execAsync('pnpm --version', { timeout: 20_000 })
    const version = stdout.trim()
    checks.push(
      version
        ? { name: 'pnpm', ok: true, version, summary: `pnpm ${version}` }
        : { name: 'pnpm', ok: false, summary: 'pnpm answered "pnpm --version" with nothing', fix: pnpmFix, command: PNPM_COMMAND },
    )
  } catch {
    checks.push({
      name: 'pnpm',
      ok: false,
      summary: 'no pnpm found on PATH',
      fix: pnpmFix,
      command: PNPM_COMMAND,
    })
  }
  return checks
}

const PNPM_COMMAND = 'npm install -g pnpm@latest'
const pnpmFix =
  `pnpm is a separate package manager and is not installed with Node.js. After npm is available, run "${PNPM_COMMAND}" ` +
  `(or "npx get-pnpm"), then retry this check; restart the editor if pnpm is still not found. A global npm install may need ` +
  `an administrator terminal where Node.js is system-owned. The harness installs its plugins with pnpm; npm cannot do this step.`
