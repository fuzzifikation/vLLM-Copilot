/**
 * Tripwires for the prerequisite gate. Named breakages:
 *  - a tool missing from PATH reported as anything other than the missing tool,
 *    or not reported at all, which hands the user cmd.exe's "not recognized"
 *    error to diagnose themselves;
 *  - a banner misread: prose accepted as a node, or a real node refused because
 *    its version is one this file dislikes. The second one is the failure this
 *    gate had and lost (owner ruling 2026-12-17: never over-guard); the cases
 *    below keep it dead by requiring a PASS on a machine the certification's own
 *    numbers exclude;
 *  - a preflight that throws or hangs hands the wedged start back to the user,
 *    which is the exact failure the gate was built to prevent.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { nodeInstallHint, parseNodeBanner, runPreflight } from '../../src/vscode/harness/preflight.js'

const repo = path.resolve(import.meta.dirname, '..', '..')
/** The shipped certification: where the quoted Node requirement comes from. */
const certified = JSON.parse(readFileSync(path.join(repo, 'dsh', 'dsh.json'), 'utf8'))

const tempDirs = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A directory holding a dsh.json with exactly the contents a case needs. */
function metadataDir(contents) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-meta-'))
  writeFileSync(path.join(dir, 'dsh.json'), typeof contents === 'string' ? contents : JSON.stringify(contents), 'utf8')
  tempDirs.push(dir)
  return dir
}

const nodeCheck = (checks) => checks.find((check) => check.name === 'node')

describe('what a node banner is', () => {
  it('takes any version node itself would print, prerelease included', () => {
    for (const banner of ['v24.10.3', 'v18.20.4\n', '26.0.0', '24.9', 'v24.9.0-rc.1', 'v24.9.0-nightly20260101', 'v24.0.0+build7']) {
      expect(parseNodeBanner(banner), banner).toBe(banner.trim())
    }
  })

  it('refuses an answer that is not a node version, and drops no part of one', () => {
    // These are not opinions about WHICH node is allowed. They are the shapes
    // that mean whatever answered `--version` is not node: a stray shim on PATH,
    // an Electron banner, a shell function printing advice.
    for (const banner of ['v24.9.0.1', 'v24.9.0garbage', 'electron v20.0.0', 'garbage', '', '   ']) {
      expect(parseNodeBanner(banner), banner).toBeUndefined()
    }
  })
})

describe('what installing the missing tools means', () => {
  it('offers a copyable Node install command on Windows and macOS, and honest platform guidance on Linux', () => {
    const windows = nodeInstallHint('win32')
    expect(windows.command).toBe('winget install --id OpenJS.NodeJS.LTS --exact')
    expect(windows.fix).toMatch(/https:\/\/nodejs\.org\/en\/download.*PowerShell.*Official Node\.js distributions include npm/)
    const mac = nodeInstallHint('darwin')
    expect(mac.command).toBe('brew install node')
    expect(mac.fix).toMatch(/Homebrew.*include npm/)
    const linux = nodeInstallHint('linux')
    expect(linux.command).toBeUndefined()
    expect(linux.fix).toMatch(/https:\/\/nodejs\.org\/en\/download.*package manager.*include npm/)
  })
})

describe('the prerequisite probe', () => {
  it('answers node, npm and pnpm without throwing', async () => {
    // Vitest runs on plain node, so the in-process execPath is a legal harness
    // runtime and the node line must pass, quoting the certified ask.
    const checks = await runPreflight(path.join(repo, 'dsh'))
    expect(checks.map((check) => check.name).sort()).toEqual(['node', 'npm', 'pnpm'])
    for (const check of checks) expect(check.summary.length).toBeGreaterThan(0)
    expect(nodeCheck(checks).ok).toBe(true)
    expect(nodeCheck(checks).summary).toMatch(new RegExp(`v?${process.versions.node.replace(/\./g, '\\.')} at `))
    expect(nodeCheck(checks).summary).toContain(certified.requiresNode)
    const pnpm = checks.find((check) => check.name === 'pnpm')
    if (!pnpm.ok) {
      expect(pnpm.fix).toMatch(/pnpm/i)
      // The ask must be copy-able: the human installs it, the bridge only hands over the command.
      expect(pnpm.command).toBe('npm install -g pnpm@latest')
      expect(pnpm.fix).toContain('not installed with Node.js')
      expect(pnpm.fix).toContain('npx get-pnpm')
      expect(pnpm.fix).not.toContain('corepack')
    }
  }, 60_000)

  it('quotes a requirement this machine is outside and passes anyway', async () => {
    // The over-guard tripwire. This machine's node is far below `>=99.0.0`, and
    // the answer must still be a PASS with the number on the record: npm warns
    // and installs, dsh does not police its own floor, so a refusal here would
    // be this extension inventing an enforcement its vendor declined to ship.
    const checks = await runPreflight(metadataDir({ pinned: '9.9.9', requiresNode: '>=99.0.0' }))
    const node = nodeCheck(checks)
    expect(node.ok).toBe(true)
    expect(node.summary).toContain('asks >=99.0.0')
    expect(node.fix).toBeUndefined()
    // A statement this repo could not begin to evaluate is equally not a refusal:
    // there is nothing to enforce, so nothing to fail.
    const odd = nodeCheck(await runPreflight(metadataDir({ pinned: '9.9.9', requiresNode: '20 || 22 or whatever' })))
    expect(odd.ok).toBe(true)
    expect(odd.summary).toContain('asks 20 || 22 or whatever')
  }, 60_000)

  it('says nothing it does not know about a certification with no requirement', async () => {
    // A missing file, a file that is not JSON, and a file with no `requiresNode`
    // all mean the same thing here: no clause to quote. None of them is a
    // prerequisite failure, because the machine was never the question.
    for (const [label, contents] of [
      ['no field at all', { pinned: '0.2.2-rc.1' }],
      ['empty', { pinned: '0.2.2-rc.1', requiresNode: '' }],
      ['numeric', { pinned: '0.2.2-rc.1', requiresNode: 24.9 }],
      ['not JSON at all', 'pinned = 0.2.2-rc.1'],
    ]) {
      const node = nodeCheck(await runPreflight(metadataDir(contents)))
      expect(node.ok, label).toBe(true)
      expect(node.summary, label).not.toMatch(/asks/)
    }
    const missing = mkdtempSync(path.join(tmpdir(), 'dsh-empty-'))
    tempDirs.push(missing)
    expect(nodeCheck(await runPreflight(missing)).ok).toBe(true)
  }, 60_000)

  // Three real preflight runs, each spawning node, npm and pnpm through a shell,
  // which on Windows is ~1s per tool: comfortably past vitest's 5s default on a
  // warm machine and over it the moment the box is busy. The generosity hides
  // nothing, because every spawn inside runPreflight carries its own 15-20s
  // timeout, so a wedged tool still fails loudly, just on its own clock.
  it('names every tool whatever the node answer was', async () => {
    const checks = await runPreflight(metadataDir({ pinned: '0.0.1', requiresNode: '>=1.0.0' }))
    expect(checks.map((check) => check.name).sort()).toEqual(['node', 'npm', 'pnpm'])
    expect(nodeCheck(checks).ok).toBe(true)
  }, 60_000)
})
