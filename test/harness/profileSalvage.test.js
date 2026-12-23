/**
 * A torn profile manifest used to cost the user their installed plugins in
 * silence. The recovery deletes the profile directory to stop building on
 * rubble, and the bundle list plus every plugin's own configuration live in two
 * small text files inside it. These tripwires exist because the harness's First
 * Steps page now tells users to install a plugin market, so the rubble hides
 * third-party products and possibly an API key the user paid for.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { ensureProfile } from '../../src/vscode/harness/dsh-cli.js'

/** A manifest truncated mid-array: exactly what a window closed mid-write leaves. */
const TORN = `{
  "name": "dsh-profile-vllmc",
  "private": true,
  "dependencies": {
    "dsh-adapter-vllmc": "file:c:/dsh-home/vendor/dsh-adapter-vllmc",
    "dsh-free-search": "1.4.7",
    "dshmarket": "^1.88.8"
  },
  "dsh": {
    "profile": {
      "bundles": ["@deepseek-ai/dsh-base", "dshmarket", "dsh-free-search"]
`

const okRun = async () => ({ code: 0, stdout: '', stderr: '' })

let home = ''

function profile() {
  const dir = path.join(home, 'profiles', 'vllmc')
  mkdirSync(dir, { recursive: true })
  return { dir, manifestFile: path.join(dir, 'package.json') }
}

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'dsh-salvage-'))
})

afterEach(() => {
  rmSync(home, { recursive: true, force: true })
})

describe('a profile rebuilt from a torn manifest', () => {
  it('saves the plugin list and the plugin settings before it deletes them', async () => {
    const { dir, manifestFile } = profile()
    writeFileSync(manifestFile, TORN)
    writeFileSync(path.join(dir, 'cordis.patch.yml'), '- id: web-search-free\n  name: dsh-free-search\n')
    const lines = []

    await ensureProfile({
      binPath: 'node',
      dshHome: home,
      profile: 'vllmc',
      manifestFile,
      onLine: (line) => lines.push(line),
      run: okRun,
    })

    expect(existsSync(dir)).toBe(false)
    const recovered = path.join(home, 'recovered')
    const kept = readdirSync(recovered)
    expect(kept).toHaveLength(1)
    const saved = path.join(recovered, kept[0])
    expect(kept[0]).toMatch(/^vllmc-[0-9]{4}-/)
    expect(readFileSync(path.join(saved, 'package.json'), 'utf8')).toContain('dshmarket')
    expect(readFileSync(path.join(saved, 'cordis.patch.yml'), 'utf8')).toContain('web-search-free')

    const chatter = lines.join('\n')
    expect(chatter).toContain('rebuilt from scratch')
    expect(chatter).toContain(saved)
    // Named from a file JSON.parse refused, because a user cannot reinstall what
    // they cannot see, and their plugin names otherwise vanish with the rubble.
    expect(chatter).toContain('dsh-free-search')
    expect(chatter).toContain('dshmarket')
  })

  it('says so when nothing in the rubble still names a plugin', async () => {
    const { manifestFile } = profile()
    writeFileSync(manifestFile, '{ "name": "dsh-profile-vllmc", "dependencies": { ')
    const lines = []

    await ensureProfile({
      binPath: 'node',
      dshHome: home,
      profile: 'vllmc',
      manifestFile,
      onLine: (line) => lines.push(line),
      run: okRun,
    })

    expect(lines.join('\n')).toMatch(/nothing in it named an installed plugin/)
  })

  it('leaves a readable profile completely alone', async () => {
    const { dir, manifestFile } = profile()
    writeFileSync(manifestFile, JSON.stringify({ name: 'dsh-profile-vllmc', dependencies: {} }))
    let calls = 0

    await ensureProfile({
      binPath: 'node',
      dshHome: home,
      profile: 'vllmc',
      manifestFile,
      run: async () => {
        calls += 1
        return { code: 0, stdout: '', stderr: '' }
      },
    })

    expect(calls).toBe(0)
    expect(existsSync(manifestFile)).toBe(true)
    expect(existsSync(dir)).toBe(true)
    expect(existsSync(path.join(home, 'recovered'))).toBe(false)
  })

  it('creates a profile that never existed without salvaging anything', async () => {
    const manifestFile = path.join(home, 'profiles', 'vllmc', 'package.json')
    const lines = []

    await ensureProfile({
      binPath: 'node',
      dshHome: home,
      profile: 'vllmc',
      manifestFile,
      onLine: (line) => lines.push(line),
      run: okRun,
    })

    expect(lines).toEqual([])
    expect(existsSync(path.join(home, 'recovered'))).toBe(false)
  })
})
