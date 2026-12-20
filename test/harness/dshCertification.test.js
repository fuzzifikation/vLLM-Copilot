/**
 * Tripwires for the certification write in `scripts/harness/dsh-version.mjs`.
 * The adoption rail is the only thing allowed to move `dsh/dsh.json`, so a
 * partial write is a file that lies: a new pin beside an old `requiresNode`
 * quotes a vendor claim that belongs to a version nobody installed. The pin and
 * its requirement are one write, and a statement is stored exactly as the
 * version states it, because nothing in this repo compares it with a machine.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { assertNodeRequirement, compareVersions, readNodeRequirement, readPin, writePin } from '../../scripts/harness/dsh-version.mjs'

const repo = path.resolve(import.meta.dirname, '..', '..')

const tempDirs = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A copy of the real certification file, in a directory this test owns. */
function pinCopy(overrides = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-cert-'))
  tempDirs.push(dir)
  const file = path.join(dir, 'dsh.json')
  const source = JSON.parse(readFileSync(path.join(repo, 'dsh', 'dsh.json'), 'utf8'))
  writeFileSync(file, JSON.stringify({ ...source, ...overrides }, null, 2) + '\n', 'utf8')
  return file
}

describe('certifying a dsh version', () => {
  it('writes the pin and its Node requirement as one act', () => {
    const file = pinCopy()
    const before = readFileSync(file, 'utf8')
    expect(writePin('9.9.9', '>=30.1.2', file)).toBe('9.9.9')
    expect(readPin(file)).toBe('9.9.9')
    expect(readNodeRequirement(file)).toBe('>=30.1.2')
    // The write is a rename: no half file is left beside the certification.
    expect(existsSync(`${file}.tmp`)).toBe(false)
    expect(readFileSync(file, 'utf8')).not.toBe(before)
  })

  it('leaves the previous certification standing when no requirement is stated', () => {
    // The only thing refused is an ABSENT claim. What the version states is kept
    // verbatim, however it is spelled: this repo does not compare a vendor's
    // `engines.node` with a machine, so it has no business judging its grammar
    // (owner ruling 2026-12-17: never over-guard).
    for (const unusable of ['', '   ', undefined, null, 24.9, { gte: '24.9.0' }, []]) {
      const file = pinCopy()
      const before = readFileSync(file, 'utf8')
      expect(() => writePin('9.9.9', unusable, file), JSON.stringify(unusable)).toThrow(/engines\.node/)
      expect(readFileSync(file, 'utf8'), JSON.stringify(unusable)).toBe(before)
      expect(readPin(file)).not.toBe('9.9.9')
    }
  })

  it('stores whatever the version states, verbatim and unjudged', () => {
    const file = pinCopy()
    // The strings upstream ships, plus one this repo could not
    // begin to evaluate. All of them are the vendor's own words and all of them
    // are recorded as written: the certification quotes the version.
    expect(assertNodeRequirement(' >=24.9.0 ', 'engines.node')).toBe('>=24.9.0')
    expect(assertNodeRequirement('^24.9.0', 'engines.node')).toBe('^24.9.0')
    expect(assertNodeRequirement(' ^24.22.3 || >=26.13.1 ', 'engines.node')).toBe('^24.22.3 || >=26.13.1')
    expect(assertNodeRequirement('>=24.9.0 <25', 'engines.node')).toBe('>=24.9.0 <25')
    expect(writePin('9.9.9', '^24.22.3 || >=26.13.1', file)).toBe('9.9.9')
    expect(readNodeRequirement(file)).toBe('^24.22.3 || >=26.13.1')
  })

  it('leaves the previous certification standing when the version is unusable', () => {
    const file = pinCopy({ pinned: '1.2.3', requiresNode: '>=24.9.0' })
    const before = readFileSync(file, 'utf8')
    expect(() => writePin('^1.2.3', '>=24.9.0', file)).toThrow(/exact semver/)
    expect(() => writePin('latest', '>=24.9.0', file)).toThrow(/exact semver/)
    expect(readFileSync(file, 'utf8')).toBe(before)
    expect(readPin(file)).toBe('1.2.3')
    expect(readNodeRequirement(file)).toBe('>=24.9.0')
  })

  it('refuses to read back a certification with no requirement stated', () => {
    const file = pinCopy({ requiresNode: undefined })
    expect(() => readNodeRequirement(file)).toThrow(/requiresNode/)
    expect(() => assertNodeRequirement('', 'engines.node')).toThrow(/engines\.node/)
    expect(() => assertNodeRequirement('   ', 'engines.node')).toThrow(/engines\.node/)
  })
})

/**
 * The freshness rail run as a command, against a throwaway tree. It resolves
 * every path from its own file, so a fixture tree is a whole offline test
 * subject. The registry is stubbed for EVERY case, including the ones that must
 * fail before reaching it: a guard that regresses has to hit a fixture-owned
 * `npm` and leave a mark, never the real registry. The stub is written for the
 * shell that runs it, `npm.cmd` for cmd.exe and an executable `npm` everywhere
 * else, because the rail asks npm through `shell: true`. A developer's own
 * DSH_VERSION is removed so it cannot rewrite the verdict a case asserts.
 */
function railFixture(contents, distTags = '[{"latest":"9.9.9"}]', { peer = contents.pinned ?? '0.0.1' } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-rail-'))
  tempDirs.push(dir)
  mkdirSync(path.join(dir, 'scripts', 'harness'), { recursive: true })
  mkdirSync(path.join(dir, 'dsh'), { recursive: true })
  for (const name of ['dsh-fresh.mjs', 'dsh-version.mjs']) {
    cpSync(path.join(repo, 'scripts', 'harness', name), path.join(dir, 'scripts', 'harness', name))
  }
  writeFileSync(path.join(dir, 'dsh', 'dsh.json'), `${JSON.stringify(contents, null, 2)}\n`, 'utf8')
  // The two manifests the rail rewrites when it probes, and the pair it must
  // agree on: the declared peer defaults to the fixture's own pin, because a tree
  // whose peer and pin disagree is a failure of its own (see the peer-drift case),
  // and it must not contaminate the cases about the registry. Without them a
  // probe dies on a missing file rather than on the thing a case is about, so the
  // fixture carries the shape `setPeer` expects: one dependency line each.
  mkdirSync(path.join(dir, 'dsh', 'plugin'), { recursive: true })
  writeFileSync(path.join(dir, 'dsh', 'plugin', 'package.json'), `${JSON.stringify({ name: 'dsh-adapter-vllmc', peerDependencies: { '@deepseek-ai/dsh-llm': peer } }, null, 2)}\n`, 'utf8')
  writeFileSync(path.join(dir, 'package.json'), `${JSON.stringify({ name: 'rail-fixture', devDependencies: { '@deepseek-ai/dsh-llm': `^${peer}` } }, null, 2)}\n`, 'utf8')
  const bin = path.join(dir, 'bin')
  const marker = path.join(dir, 'registry-was-asked')
  mkdirSync(bin, { recursive: true })
  if (process.platform === 'win32') {
    // cmd.exe takes quotes literally, so the JSON keeps its own.
    writeFileSync(path.join(bin, 'npm.cmd'), `@echo off\r\necho asked>"${marker}"\r\necho ${distTags}\r\n`, 'utf8')
  } else {
    // /bin/sh would eat those double quotes, so the JSON goes inside single ones.
    writeFileSync(path.join(bin, 'npm'), `#!/bin/sh\nprintf asked >'${marker}'\nprintf '%s\\n' '${distTags}'\n`, 'utf8')
    chmodSync(path.join(bin, 'npm'), 0o755)
  }
  const env = { ...process.env, PATH: bin }
  delete env.DSH_VERSION
  return { script: path.join(dir, 'scripts', 'harness', 'dsh-fresh.mjs'), env, marker }
}

describe('the freshness rail against its own certification', () => {
  it('fails a tree whose mandatory Node requirement is missing', () => {
    // Only the absence of a claim fails. Spelling is the vendor's business.
    for (const broken of [{ pinned: '0.2.2-rc.1' }, { pinned: '0.2.2-rc.1', requiresNode: '' }, { pinned: '0.2.2-rc.1', requiresNode: '   ' }]) {
      const fixture = railFixture(broken)
      const out = spawnSync(process.execPath, [fixture.script], { encoding: 'utf8', env: fixture.env })
      expect(out.status, JSON.stringify(broken)).toBe(1)
      expect(out.stderr, JSON.stringify(broken)).toMatch(/certified Node requirement is unreadable/)
      expect(out.stderr, JSON.stringify(broken)).toMatch(/--adopt/)
      // Nothing was reported as healthy first: the certification is read before
      // the registry, so a broken tree cannot print a drift line and then fail.
      expect(out.stdout, JSON.stringify(broken)).toBe('')
      // And nothing asked the stub either: failing this tree took no registry
      // traffic at all, real or pretend.
      expect(existsSync(fixture.marker), JSON.stringify(broken)).toBe(false)
    }
  })

  it('refuses a tree whose declared peer is not its certified pin', () => {
    // `--adopt` writes the pin and the peer in one run, so the pair splits only
    // when a hand edits one side. That is not cosmetic: dsh's plugin manager
    // polices the declared peer at install time, so a stale one makes the harness
    // refuse to install our own staged plugin - on a machine where this same rail
    // prints "up to date", because latest and the pin still agree.
    const fixture = railFixture({ pinned: '9.9.9', requiresNode: '>=24.9.0' }, '[{"latest":"9.9.9"}]', { peer: '0.2.2-rc.1' })
    const out = spawnSync(process.execPath, [fixture.script], { encoding: 'utf8', env: fixture.env })
    expect(out.status).toBe(1)
    expect(out.stderr).toMatch(/peerDependencies|dsh-llm "0\.2\.2-rc\.1", the certified pin is 9\.9\.9/)
    // The repair names both doors, and the copy-paste one only because the pin is
    // an exact version: this script never prints a command for a number it distrusts.
    expect(out.stderr).toMatch(/--adopt 9\.9\.9/)
  })

  it('lets a certified tree through the gate and all the way to its drift verdict', () => {
    // The stub answers a NEWER version, so the only way this run exits 1 with a
    // drift line is by getting past the certification gate, and the mark says
    // the answer came from the fixture rather than the registry. (It used to
    // answer an OLDER one: with ordering understood, an older `latest` is a
    // deliberately adopted pin, not drift — see the describe below.)
    const fixture = railFixture({ pinned: '0.2.2-rc.1', requiresNode: '>=24.9.0' }, '[{"latest":"9.9.9"}]')
    const out = spawnSync(process.execPath, [fixture.script], { encoding: 'utf8', env: fixture.env })
    expect(out.status).toBe(1)
    expect(existsSync(fixture.marker)).toBe(true)
    expect(out.stderr).not.toMatch(/certified Node requirement/)
    expect(out.stdout).toMatch(/requires node >=24\.9\.0/)
    expect(out.stderr).toMatch(/DRIFT: upstream latest "9\.9\.9"/)
    expect(out.stderr).toMatch(/--adopt 9\.9\.9/)
  })

  it('prints the disjunctive range upstream ships, word for word', () => {
    // The 2026-12-17 blocker, kept as a tripwire from the other direction: 0.2.3
    // -alpha.2 onward states `^24.22.3 || >=26.13.1`, and a rail that insisted on
    // one comparator made the whole 0.3.0 line unprobeable. The fix was not a
    // bigger grammar; it was stopping the judging.
    const fixture = railFixture({ pinned: '0.2.2-rc.1', requiresNode: '^24.22.3 || >=26.13.1' }, '[{"latest":"9.9.9"}]')
    const out = spawnSync(process.execPath, [fixture.script], { encoding: 'utf8', env: fixture.env })
    expect(out.status).toBe(1)
    expect(out.stderr).not.toMatch(/certified Node requirement/)
    expect(out.stdout).toMatch(/requires node \^24\.22\.3 \|\| >=26\.13\.1/)
    expect(out.stderr).toMatch(/DRIFT: upstream latest "9\.9\.9"/)
  })

  it('resolves a dist-tag to the one exact version it certifies', () => {
    // `--probe next` is how a rail keeps up with a line that ships an rc every
    // day or two. The tag has to become ONE version, printed, before anything
    // downstream sees it - otherwise a run certifies whatever the tag drifted to
    // between the resolution and the boot, and the log cannot say what it tested.
    const fixture = railFixture({ pinned: '0.2.2-rc.1', requiresNode: '>=24.9.0' }, '[{"latest":"9.9.9","next":"9.9.8"}]')
    const out = spawnSync(process.execPath, [fixture.script, '--probe', 'next'], { encoding: 'utf8', env: fixture.env })
    // This stubbed registry answers every query with the dist-tag object, so the
    // probe cannot get as far as a boot. What is under test is upstream of that.
    expect(out.status).toBe(1)
    expect(out.stdout).toMatch(/probe target "next" resolves to 9\.9\.8/)
    expect(out.stderr).toMatch(/asked for 9\.9\.8/)
    expect(out.stderr).not.toMatch(/asked for next/)
  })

  it('refuses a target that is neither a version nor a published tag', () => {
    const fixture = railFixture({ pinned: '0.2.2-rc.1', requiresNode: '>=24.9.0' }, '[{"latest":"9.9.9"}]')
    const out = spawnSync(process.execPath, [fixture.script, '--adopt', 'latest-ish'], { encoding: 'utf8', env: fixture.env })
    expect(out.status).toBe(2)
    expect(out.stderr).toMatch(/expected an exact semver version or a published dist-tag, got "latest-ish"/)
    // And it names what WAS published, so the next attempt needs no registry trip.
    expect(out.stderr).toMatch(/published: latest/)
    // And it refused without staging, booting, or writing a thing.
    expect(out.stdout).toBe('')
  })

  it('certifies on the node it is running and says which that was', () => {
    // One stub answer serves both queries here: the dist-tags object doubles as
    // the candidate manifest, whose engines.node is set far above any real Node.
    // The rail states both numbers and carries on. It does not refuse (owner
    // ruling 2026-12-17: never over-guard), and it does not hide the machine the
    // PASS came from, because that is what makes the record readable later.
    const answer = '[{"latest":"9.9.9","version":"9.9.9","engines":{"node":">=99.0.0"}}]'
    const fixture = railFixture({ pinned: '0.2.2-rc.1', requiresNode: '>=24.9.0' }, answer)
    const out = spawnSync(process.execPath, [fixture.script, '--probe', '9.9.9'], { encoding: 'utf8', env: fixture.env })
    expect(out.stdout).toMatch(/candidate dsh 9\.9\.9 requires node >=99\.0\.0; certifying here on node \d+\.\d+\.\d+/)
    expect(out.stderr).not.toMatch(/outside the/)
    expect(out.stderr).not.toMatch(/Raise Node/)
    // It went on to stage, which is where a fixture without the rest of the
    // rails stops. The requirement line was never the obstacle.
    expect(out.stdout).toMatch(/staging with @deepseek-ai\/dsh-llm@9\.9\.9 peer/)
    expect(out.stderr).toMatch(/staging failed, candidate not certified/)
  })
})

describe('the drift verdict separates upstream movement from a decision', () => {
  it('orders prereleases the way npm does', () => {
    const below = (a, b) => expect(compareVersions(a, b), `${a} should sort below ${b}`).toBe(-1)
    below('0.2.2-rc.1', '0.2.2-rc.3') // the adoption this repo actually made
    below('0.2.2-rc.2', '0.2.2-rc.10') // numerically, not lexically: rc.10 > rc.2
    below('0.2.2-alpha.3', '0.2.2-rc.1') // alpha < rc
    below('0.2.2-rc.3', '0.2.2') // a prerelease sorts below the release it precedes
    below('0.2.9', '0.10.0') // and the core is numeric too
    expect(compareVersions('0.2.2-rc.3', '0.2.2-rc.3')).toBe(0)
    expect(compareVersions('0.2.2', '0.2.2-rc.3')).toBe(1)
    // A range is not a version: the exactness rule that guards the pin guards
    // this comparison too, rather than guessing an order from garbage.
    expect(() => compareVersions('>=0.2.2', '0.2.2')).toThrow(/compareVersions/)
  })

  it('calls a pin newer than latest a decision, and never offers to undo it', () => {
    // The state after adopting a prerelease: certified pin rc.3, upstream latest
    // still rc.1. Downgrade advice here is a rail arguing with its own result.
    const fixture = railFixture({ pinned: '0.2.2-rc.3', requiresNode: '>=24.9.0' }, '[{"latest":"0.2.2-rc.1","next":"0.2.2-rc.3"}]')
    const out = spawnSync(process.execPath, [fixture.script], { encoding: 'utf8', env: fixture.env })
    expect(out.status, out.stderr).toBe(0)
    expect(out.stdout).toMatch(/newer than latest 0\.2\.2-rc\.1/)
    expect(out.stdout).toMatch(/deliberate adoption/)
    expect(out.stdout + out.stderr).not.toMatch(/--adopt 0\.2\.2-rc\.1/)
    // rc.3 is what we run, so it is not a canary either.
    expect(out.stdout).not.toMatch(/canary: node scripts\/harness\/dsh-fresh\.mjs --probe 0\.2\.2-rc\.3/)
  })

  it('names a prerelease parked on another tag instead of calling itself current', () => {
    // The real 2026-11-14 blind spot: rc.1 certified and current, rc.3 published
    // under `next`, and a latest-only rail printing "up to date" while a release
    // nobody had looked at sat one tag away.
    const fixture = railFixture({ pinned: '0.2.2-rc.1', requiresNode: '>=24.9.0' }, '[{"latest":"0.2.2-rc.1","next":"0.2.2-rc.3","alpha":"0.2.2-alpha.3"}]')
    const out = spawnSync(process.execPath, [fixture.script], { encoding: 'utf8', env: fixture.env })
    expect(out.status, out.stderr).toBe(0)
    expect(out.stdout).toMatch(/up to date/)
    expect(out.stdout).toMatch(/next available for a canary: node scripts\/harness\/dsh-fresh\.mjs --probe 0\.2\.2-rc\.3/)
    expect(out.stdout).toMatch(/alpha available for a canary: node scripts\/harness\/dsh-fresh\.mjs --probe 0\.2\.2-alpha\.3/)
  })

  it('stays red, with the same commands, when upstream really is newer', () => {
    const fixture = railFixture({ pinned: '0.2.2-rc.3', requiresNode: '>=24.9.0' }, '[{"latest":"0.2.3"}]')
    const out = spawnSync(process.execPath, [fixture.script], { encoding: 'utf8', env: fixture.env })
    expect(out.status).toBe(1)
    expect(out.stderr).toMatch(/DRIFT: upstream latest "0\.2\.3"/)
    expect(out.stderr).toMatch(/--probe 0\.2\.3/)
    expect(out.stderr).toMatch(/--adopt 0\.2\.3/)
  })

  it('names the other tags even in the run that fails on drift', () => {
    // The 2026-12-17 reading: `latest` had drifted and `next` carried the rc
    // published that same day, but the drift branch exited before the canary
    // loop ran. The tag you most need to see cannot hide behind the verdict.
    const fixture = railFixture({ pinned: '0.3.0-rc.2', requiresNode: '^24.22.3 || >=26.13.1' }, '[{"latest":"0.3.0-rc.3","next":"0.3.0-rc.4","alpha":"0.3.0-alpha.1"}]')
    const out = spawnSync(process.execPath, [fixture.script], { encoding: 'utf8', env: fixture.env })
    expect(out.status).toBe(1)
    expect(out.stderr).toMatch(/DRIFT: upstream latest "0\.3\.0-rc\.3"/)
    expect(out.stdout).toMatch(/next available for a canary: node scripts\/harness\/dsh-fresh\.mjs --probe 0\.3\.0-rc\.4/)
  })
})