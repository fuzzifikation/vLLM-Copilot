#!/usr/bin/env node
/**
 * dsh freshness and adoption rail.
 *
 * `npm run harness:fresh`  (node scripts/harness/dsh-fresh.mjs)
 *   Reports every npm dist-tag against our certified pin. FAILS when upstream
 *   `latest` is NEWER than the pin, so upstream movement becomes a red rail, not
 *   a production surprise. A pin NEWER than `latest` is the opposite case — only
 *   `--adopt` writes the pin and only behind a real boot — so it gets a stated
 *   verdict instead of a command that would undo it. Other tags (`next`,
 *   `alpha`) are named for canary value: 0.2.2-rc.3 sat on `next` while a
 *   latest-only rail called rc.1 current. dsh's semver is decorative; never
 *   trust it silently.
 *
 * `node scripts/harness/dsh-fresh.mjs --probe <version|tag>`
 *   Certify a candidate WITHOUT adopting: temporarily point the plugin's
 *   dsh-llm peer at that version, re-stage, run the boot check, then restore
 *   every byte. Never writes dsh/dsh.json. A dist-tag (`next`, `latest`,
 *   `alpha`) names the candidate as published today and resolves to the exact
 *   version it pointed at, which the run prints: upstream ships an rc every day
 *   or two, and a rail that can only test a number a human copied from the
 *   registry is a rail nobody runs.
 *
 * `node scripts/harness/dsh-fresh.mjs --adopt <version|tag>`
 *   Probe first; on PASS write the pin, the peer and the candidate's Node
 *   requirement permanently. A version that has not streamed through the
 *   harness is not adopted.
 *
 * Peer rule: `@deepseek-ai/dsh-llm` is NOT a dependency of the dsh package, it
 * is the lockstep sibling (`dsh@X` ships `dsh-llm@X`). dsh's plugin manager
 * polices our declared peer at install, so the peer must equal the target
 * version exactly, and that version must exist on npm.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describeDshVersion, readPin, readNodeRequirement, writePin, assertExact, assertNodeRequirement, compareVersions } from './dsh-version.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const DSH_PKG = '@deepseek-ai/dsh'
const LLM_PKG = '@deepseek-ai/dsh-llm'
const pluginManifest = path.join(repoRoot, 'dsh', 'plugin', 'package.json')
const rootManifest = path.join(repoRoot, 'package.json')

const npmView = (args) => JSON.parse(execFileSync('npm', ['view', ...args, '--json'], { encoding: 'utf8', shell: true, maxBuffer: 16 * 1024 * 1024 }))

/**
 * npm 12 wraps every `npm view` answer in a one-element array, even a query for
 * one exact version. Unwrap that. Anything else is reported instead of guessed
 * at: taking `[0]` of an array of unknown length is how a DIFFERENT version's
 * contract ends up certified, and it is also how a drift check quietly compares
 * `undefined` against the pin and screams DRIFT every single run.
 */
function singleResult(value, label) {
  if (!Array.isArray(value)) return value
  if (value.length === 1 && value[0] !== undefined && value[0] !== null) return value[0]
  throw new Error(`${label}: expected one result from the registry, got ${value.length}`)
}

const npmExists = (spec) => {
  try {
    return singleResult(npmView([spec, 'version']), spec) !== undefined
  } catch {
    return false
  }
}
function distTags() {
  return singleResult(npmView([DSH_PKG, 'dist-tags']), `${DSH_PKG} dist-tags`)
}

/**
 * What a candidate says it needs, read from the registry's copy of its own
 * manifest and kept verbatim. The rail records the vendor's claim beside the pin
 * so a human can read the two together; nothing here compares it with the
 * machine (owner ruling 2026-12-17: never over-guard). What is refused is a
 * candidate that states NOTHING, because a certification with a blank requirement
 * is the hole that the next reader fills with a guess.
 */
function declaredNodeRequirement(version) {
  assertExact(version, 'declaredNodeRequirement')
  let doc
  try {
    doc = singleResult(npmView([`${DSH_PKG}@${version}`]), `${DSH_PKG}@${version}`)
  } catch (err) {
    throw new Error(`${DSH_PKG}@${version} manifest could not be read (${String(err).replace(/\s+/g, ' ').slice(0, 160)})`)
  }
  // The registry echoes the version it answered for; a mismatch would mean
  // certifying one version against another version's requirement.
  if (doc.version !== version) {
    throw new Error(`${DSH_PKG}: asked for ${version}, the registry answered ${JSON.stringify(doc.version)}`)
  }
  return assertNodeRequirement(doc.engines?.node, `${DSH_PKG}@${version} engines.node`)
}

/**
 * Set the plugin's declared dsh-llm peer (and the root devDependency used by
 * fixtures) by rewriting exactly the dependency line. A full JSON round trip
 * would reflow the hand-compacted menu rows into dozens of changed lines, and
 * an adoption that shows up as 150 lines of formatting noise hides the one
 * line that matters. The existing range prefix (^ or exact) is preserved.
 */
function setPeer(version) {
  const needle = new RegExp(`("${LLM_PKG.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\\s*:\\s*"\\^?)[^"]+(")`)
  for (const file of [pluginManifest, rootManifest]) {
    const text = readFileSync(file, 'utf8')
    if (!needle.test(text)) throw new Error(`setPeer: no ${LLM_PKG} dependency line in ${file}; the rail's assumption about the manifests broke`)
    writeFileSync(file, text.replace(needle, `$1${version}$2`))
  }
}

function restoreFrom(backups) {
  for (const [file, text] of backups) writeFileSync(file, text)
}

/**
 * Run the boot check against `version` with the peer it requires, restoring the
 * manifests afterwards. Stages first: dsh installs the staged plugin copy, so a
 * peer edit only takes effect once re-staged.
 */
function probe(version) {
  // The requirement first: reading it costs one registry call, and a candidate
  // that states none should fail before a staging run and a multi-minute boot.
  let requirement
  try {
    requirement = declaredNodeRequirement(version)
  } catch (err) {
    console.error(`FAIL: ${err.message} A version whose Node requirement cannot be read is not certified.`)
    return false
  }
  // Both numbers on one line, and the machine named alongside: this is the run
  // whose PASS becomes `dsh/dsh.json`, so the log says which node produced it
  // rather than refusing to produce one (owner ruling 2026-12-17: never
  // over-guard). A PASS here is a statement about this machine, and a reader
  // needs to know what machine that was.
  console.log(`candidate dsh ${version} requires node ${requirement}; certifying here on node ${process.versions.node}`)
  if (!npmExists(`${LLM_PKG}@${version}`)) {
    console.error(`FAIL: ${LLM_PKG}@${version} is not on npm. dsh and dsh-llm ship in lockstep; refusing to declare a peer that cannot resolve.`)
    return false
  }
  const backups = new Map([[pluginManifest, readFileSync(pluginManifest, 'utf8')], [rootManifest, readFileSync(rootManifest, 'utf8')]])
  try {
    setPeer(version)
    console.log(`staging with ${LLM_PKG}@${version} peer...`)
    const stage = spawnSync(process.execPath, [path.join(repoRoot, 'scripts', 'harness', 'stage-core.mjs')], { cwd: repoRoot, stdio: 'inherit' })
    if (stage.status !== 0) {
      console.error('FAIL: staging failed, candidate not certified.')
      return false
    }
    console.log(`certifying dsh ${version} with the boot check...`)
    const boot = spawnSync(process.execPath, [path.join(repoRoot, 'scripts', 'harness', 'step2-boot-check.mjs'), '--fresh'], {
      cwd: repoRoot,
      stdio: 'inherit',
      env: { ...process.env, DSH_VERSION: version },
    })
    return boot.status === 0 ? requirement : false
  } finally {
    restoreFrom(backups)
  }
}

function adopt(version) {
  const requirement = probe(version)
  if (!requirement) {
    // Reading the standing certification can fail on a tree that predates the
    // requiresNode field, and a failed adoption must report, not crash.
    let stands
    try {
      stands = `pin stays ${readPin()} (node ${readNodeRequirement()})`
    } catch {
      stands = 'the previous certification stands unchanged'
    }
    console.error(`dsh ${version} NOT adopted; ${stands}.`)
    process.exit(1)
  }
  // probe() restores the manifests, so the certified peer must be written
  // permanently here or the pin and the declared peer drift apart, and dsh's
  // plugin manager polices exactly that pair at install time. Peer first:
  // if anything fails between the two writes, the older pin still matches the
  // older certified state instead of a fresh pin pointing at a stale peer.
  setPeer(version)
  writePin(version, requirement)
  console.log(`\nadopted dsh ${version} (peer ${LLM_PKG}@${version}, requires node ${requirement}, certified on ${process.versions.node}).`)
  console.log('Re-run `npm install` to sync the lockfile, then `npm test`.')
}

const flagIndex = process.argv.findIndex((a) => a === '--adopt' || a === '--probe')
if (flagIndex !== -1) {
  const mode = process.argv[flagIndex]
  const named = process.argv[flagIndex + 1]
  let version
  try {
    // The version continues into `npm view ... --json` under shell:true on
    // Windows: an exact semver here is the only place that can say so, and
    // adopt() passes the same string to setPeer. Guard once, trust everywhere.
    version = assertExact(named, mode)
  } catch {
    // A dist-tag is a legitimate way to name "whatever upstream shipped today":
    // rc candidates land every day or two, and demanding the exact number means
    // this rail can only certify what a human already copied off the registry.
    // The tag resolves to ONE exact version and the answer is printed, so the
    // run still certifies a named build and the log says which one it was.
    const published = distTags()
    const resolved = published[named]
    if (!resolved) {
      const names = Object.keys(published)
      console.error(`${mode}: expected an exact semver version or a published dist-tag, got ${JSON.stringify(named ?? null)}${names.length ? ` (published: ${names.join(', ')})` : ''}`)
      process.exit(2)
    }
    console.log(`${mode} target "${named}" resolves to ${resolved}`)
    version = assertExact(resolved, `${mode} dist-tag "${named}"`)
  }
  if (mode === '--adopt') adopt(version)
  else process.exit(probe(version) ? 0 : 1)
  process.exit(0)
}

// The certification is read BEFORE any registry call, and unreadable means
// failure: a tree whose mandatory Node requirement is missing cannot say what
// its pin was certified against, so freshness reports that instead of "up to
// date" beside a certification with a hole in it. `--adopt` stays the way to
// write both fields again. This is a completeness check on our own file, not a
// judgment about the machine running it.
let certifiedRequires
try {
  certifiedRequires = readNodeRequirement()
} catch (err) {
  console.error(`FAIL: the certified Node requirement is unreadable (${err.message}).`)
  console.error('  dsh/dsh.json must carry the pinned version\'s own "engines.node" text in "requiresNode"; repair it with: node scripts/harness/dsh-fresh.mjs --adopt <version>')
  process.exit(1)
}
/**
 * The rule stated at the top of this file, checked: the plugin's declared peer
 * must EQUAL the certified pin. `--adopt` writes both in one run, so the pair
 * only drifts when a human edits one side (or an adoption is interrupted), and
 * the failure is not cosmetic: dsh's plugin manager polices the declared peer at
 * install time, so a stale range makes the harness refuse to install our own
 * staged plugin on a machine where this rail just printed "up to date".
 */
function peerDrift(pinned) {
  let declared
  try {
    declared = JSON.parse(readFileSync(pluginManifest, 'utf8')).peerDependencies?.[LLM_PKG]
  } catch (err) {
    return `${path.relative(repoRoot, pluginManifest)} is unreadable (${String(err).replace(/\s+/g, ' ').slice(0, 120)})`
  }
  return declared === pinned ? undefined : `${path.relative(repoRoot, pluginManifest)} declares ${LLM_PKG} ${JSON.stringify(declared ?? null)}, the certified pin is ${pinned}`
}

const { pinned, overridden } = describeDshVersion()
const tags = distTags()
console.log(`${DSH_PKG}: latest=${tags.latest} alpha=${tags.alpha ?? '-'} next=${tags.next ?? '-'} | certified pin=${pinned}${overridden ? ' (DSH_VERSION override active)' : ''} | requires node ${certifiedRequires}`)
if (overridden) {
  console.log('DSH_VERSION is set: this run certifies a candidate, it does not move the pin.')
  process.exit(0)
}
// Only now, with the pin being this tree's own: under a DSH_VERSION override the
// manifests legitimately name another version, and that path exits above.
const peerProblem = peerDrift(pinned)
if (peerProblem) {
  console.error(`FAIL: ${peerProblem}`)
  console.error(`  repair by hand: the peer line must read exactly "${pinned}", then npm install.`)
  try {
    console.error(`  or re-certify the pin against the peer you prefer: node scripts/harness/dsh-fresh.mjs --adopt ${assertExact(pinned, 'certified pin')}`)
  } catch {
    // The pin itself is the unreadable side; the line above already says which
    // file disagrees, and no copy-paste command is offered for a number this
    // script refuses to trust.
  }
  process.exit(1)
}
// The other tags, on the record, and printed BEFORE any verdict: when `latest`
// drifts the run exits 1 below, and the tag upstream ships now
// (`next`, in the 0.3.0 line) must still be on the record in that same run.
// Upstream parks releases on `next`/`alpha` for weeks, and a rail that watches
// only `latest` prints "up to date" while a version nobody looked at sits one
// tag away (observed 2026-11-14: 0.2.2-rc.3 on `next` while the rail called rc.1
// current; observed 2026-12-17: rc.4 on `next` invisible behind a drift exit).
// This is visibility, not red: a prerelease is a prerelease, so it gets a line
// and a probe command, never a failing exit. Anything already certified is
// skipped.
for (const [tag, version] of Object.entries(tags)) {
  if (tag === 'latest' || !version || version === pinned) continue
  let exact
  try {
    exact = assertExact(version, `registry dist-tag "${tag}"`)
  } catch {
    continue // a malformed tag is not worth a canary line
  }
  console.log(`${tag} available for a canary: node scripts/harness/dsh-fresh.mjs --probe ${exact}`)
}
if (tags.latest === pinned) {
  console.log(`up to date: certified pin equals upstream latest (${pinned})`)
} else {
  // Ordering is what separates drift from a decision. `--adopt` is the only
  // writer of the pin and it writes nothing a real boot has not certified, so a
  // pin NEWER than `latest` means this repo deliberately adopted a release
  // upstream publishes under another tag. Shouting DRIFT there and offering a
  // copy-paste `--adopt <older latest>` is a rail recommending that its own
  // certification be undone.
  let ahead = false
  try {
    ahead = compareVersions(pinned, tags.latest) > 0
  } catch {
    ahead = false // an unparsable tag leaves only the drift reading, which is the loud one
  }
  if (ahead) {
    console.log(`ahead of upstream: certified pin ${pinned} is newer than latest ${tags.latest}.`)
    console.log('  A deliberate adoption, not drift: the pin only moves through --adopt, and --adopt demands a real boot.')
    console.log(`  Nothing to do until upstream publishes ${pinned} or newer as "latest".`)
  } else {
    console.error(`DRIFT: upstream latest ${JSON.stringify(tags.latest)} != certified pin ${pinned}.`)
    // The suggested lines below are made to be pasted into a shell, and their
    // version comes from the registry: only an exact semver gets printed.
    let exactLatest
    try {
      exactLatest = assertExact(tags.latest, 'registry dist-tag "latest"')
    } catch {
      console.error('  the registry served a dist-tag that is not an exact version; refusing to print a copy-paste command for it.')
      process.exit(1)
    }
    console.error(`  probe:  node scripts/harness/dsh-fresh.mjs --probe ${exactLatest}`)
    console.error(`  adopt:  node scripts/harness/dsh-fresh.mjs --adopt ${exactLatest}`)
    process.exit(1)
  }
}
