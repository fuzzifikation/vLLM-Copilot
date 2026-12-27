/**
 * The harness session janitor's reader and cutter: dsh's own storage is the
 * only thing it may look at, and a recursive delete needs to earn its bytes.
 *
 * These fixtures speak dsh's real shapes (`sessions/<normalized-cwd>/<id>/
 * session.v4.jsonl.zstd`, `storages/session_projcache/sessions/<id>.json`,
 * `storages/workspace.json` with its `unit`/`global`/`tables` envelope) because
 * the whole point of the module is that it is a READER of someone else's files:
 * a fixture invented here would test the wrong contract. The same holds for the
 * scratch it sweeps — spill roots, workspace-change scratch and subprocess logs
 * are seeded in the shapes the upstream packages actually mkdtemp, and every
 * delete passes a fixture temp root so no test ever reclaims the machine's real
 * one.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  cleanHarnessTemp,
  deleteHarnessAttachments,
  deleteHarnessRecordings,
  deleteHarnessSessions,
  purgeOrphanSessionCaches,
  readSessionProjections,
  readSessionRegistry,
  scanHarnessAttachments,
  scanHarnessRecordings,
  scanHarnessSessions,
  scanHarnessTemp,
  spillSessionDirName,
  tidySessionRegistry,
} from '../../src/vscode/harness/sessionStore.ts'

const tempDirs = []
function makeTempDir(prefix) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

/**
 * A stand-in for the OS temp root. Every test that reaches a delete passes one,
 * so a unit run can never reclaim a scratch directory the machine's real harness
 * is still using.
 */
function makeTempRoot() {
  return makeTempDir('vllmc-temp-')
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true })
  }
})

/** One session directory, its log padded to a known byte count. */
function sessionDir(home, project, id, bytes = 100, logName = 'session.v4.jsonl.zstd') {
  const dir = path.join(home, 'sessions', project, id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, logName), 'x'.repeat(bytes))
  return dir
}

/** dsh's derived projection cache row, envelope and all. */
function cacheRow(home, id, rows) {
  const dir = path.join(home, 'storages', 'session_projcache', 'sessions')
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({
    unit: { name: 'session_projcache', version: 1 },
    record: { identity: { formatVersion: 4, cwd: 'G:\\repo' }, rows },
  }))
}

/** dsh's real title row: `val` is the string itself, not a wrapper. */
const title = value => ({ title: { val: value } })
const meta = (blank, lastPromptAt) => ({ sessionListMetadata: { val: { blank, lastPromptAt } } })
const subagent = label => ({ subagent: { val: { identity: { mode: 'continuable', label } } } })

/** A whole harness home: dsh's registry with two workspaces and three sessions. */
function makeHome(overrides = {}) {
  const home = makeTempDir('vllmc-sessions-')
  mkdirSync(path.join(home, 'storages'), { recursive: true })
  // A string override goes to disk verbatim: half these tests are about what
  // happens when dsh's registry is not the JSON this module was promised.
  const registry = overrides.registry ?? {
    unit: { name: 'workspace', version: 3 },
    global: {
      initialized: true,
      defaultWorkspaceId: 'ws-1',
      workspaceIds: ['ws-1', 'ws-2'],
      archivedSessionIds: ['session-archived'],
      pinnedSessionIds: [],
    },
    tables: {
      workspaces: {
        // dsh 0.4.0 shape: the row names an environment and holds no path.
        'ws-1': { title: 'vLLM-Copilot-public', defaultEnvironmentId: 'env-1', sessionIds: ['session-new', 'session-old'], createdAt: 1 },
        // A row from before that move, which a home dsh has not migrated still carries.
        'ws-2': { path: 'G:\\', title: 'G:\\', sessionIds: [], createdAt: 2 },
      },
      environments: {
        'env-1': { resources: [{ kind: 'dir', path: 'G:\\vLLM-Copilot-public' }], createdAt: 1, updatedAt: 1 },
      },
    },
  }
  writeFileSync(
    path.join(home, 'storages', 'workspace.json'),
    typeof registry === 'string' ? registry : JSON.stringify(registry, null, 2),
  )
  return home
}

function fixture() {
  const home = makeHome()
  sessionDir(home, '--G-vLLM-Copilot-public--', 'session-new', 300)
  cacheRow(home, 'session-new', { ...title('Fix the overlay'), ...meta(false, 1_700_000_300_000), sessionStats: { val: { turns: 7 } } })
  sessionDir(home, '--G-vLLM-Copilot-public--', 'session-old', 200)
  cacheRow(home, 'session-old', { ...title('Old chat'), ...meta(false, 1_700_000_100_000) })
  sessionDir(home, '--G-vLLM-Copilot-public--', 'a1b2c3d4-0000-0000-0000-000000000000', 100)
  cacheRow(home, 'a1b2c3d4-0000-0000-0000-000000000000', { ...subagent('Inspect the runtime'), ...meta(false, 1_700_000_200_000) })
  sessionDir(home, '--G--', 'session-archived', 50)
  cacheRow(home, 'session-archived', { ...title('Archived elsewhere'), ...meta(false, 1_700_000_000_000) })
  return home
}

describe('harness session scan', () => {
  it('groups what is on disk and joins the registry for labels and flags', () => {
    const inventory = scanHarnessSessions(fixture())
    expect(inventory.sessionCount).toBe(4)
    expect(inventory.subagentRunCount).toBe(1)
    expect(inventory.groups.map(group => group.dir)).toEqual(['--G-vLLM-Copilot-public--', '--G--'])
    expect(inventory.groups[0].workspaceTitle).toBe('vLLM-Copilot-public')
    expect(inventory.groups[1].workspaceTitle).toBe('G:\\')

    const newest = inventory.groups[0].sessions[0]
    expect(newest.id).toBe('session-new')
    expect(newest.title).toBe('Fix the overlay')
    expect(newest.turns).toBe(7)
    expect(newest.bytes).toBeGreaterThanOrEqual(300)
    expect(newest.logs).toEqual(['session.v4.jsonl.zstd'])
    // Newest first, and the subagent run sits among them rather than vanishing.
    expect(inventory.groups[0].sessions.map(s => s.id)).toEqual([
      'session-new',
      'a1b2c3d4-0000-0000-0000-000000000000',
      'session-old',
    ])
    const run = inventory.groups[0].sessions[1]
    expect(run.subagent).toEqual({ label: 'Inspect the runtime', mode: 'continuable' })

    const archived = inventory.groups[1].sessions[0]
    expect(archived.archived).toBe(true)
    expect(archived.listed).toBe(false)
    expect(inventory.groups[0].sessions[0].listed).toBe(true)
  })

  it('names the ids the sidebar still claims whose files are gone, and nothing else', () => {
    const home = fixture()
    rmSync(path.join(home, 'sessions', '--G--', 'session-archived'), { recursive: true, force: true })
    const inventory = scanHarnessSessions(home)
    expect(inventory.dangling).toEqual(['session-archived'])
    expect(inventory.groups.map(group => group.dir)).toEqual(['--G-vLLM-Copilot-public--'])
  })

  it('survives a half-built home, garbage caches and a registry it does not recognize', () => {
    const empty = makeTempDir('vllmc-sessions-empty-')
    const nothing = scanHarnessSessions(empty)
    expect(nothing.groups).toEqual([])
    expect(nothing.sessionCount).toBe(0)
    expect(nothing.registry).toBeUndefined()

    const home = makeHome({ registry: '{ this is not json' })
    sessionDir(home, '--G--', 'session-x', 10)
    const cacheDir = path.join(home, 'storages', 'session_projcache', 'sessions')
    mkdirSync(cacheDir, { recursive: true })
    writeFileSync(path.join(cacheDir, 'session-x.json'), 'nope')
    const inventory = scanHarnessSessions(home)
    // Unparseable is not "usable: false" - it is no registry at all. The
    // unusable-but-readable case is its own test below.
    expect(inventory.registry).toBeUndefined()
    expect(inventory.dangling).toEqual([])
    expect(inventory.groups[0].workspaceTitle).toBeUndefined()
    expect(inventory.groups[0].sessions[0].id).toBe('session-x')
    expect(inventory.groups[0].sessions[0].title).toBeUndefined()
    expect(inventory.groups[0].sessions[0].listed).toBe(false)
  })

  it('ignores stray files under a project directory', () => {
    const home = makeHome()
    const project = path.join(home, 'sessions', '--G--')
    mkdirSync(project, { recursive: true })
    writeFileSync(path.join(project, 'loose.jsonl'), 'not a session')
    const inventory = scanHarnessSessions(home)
    expect(inventory.sessionCount).toBe(0)
  })

  it('counts transcripts, not the lease and migration scratch that share the directory', () => {
    const home = makeHome()
    // dsh's write lease (`lease.ts`) and mid-migration scratch (`generation.ts`)
    // both begin with `session.`, so a prefix test calls a one-log session a
    // multi-generation one and offers the user a flag about files that are not
    // transcripts. Only `session[.vN].jsonl[.zstd]` is one (`filename.ts`).
    const leased = sessionDir(home, '--G--', 'session-leased', 40, 'session.v4.jsonl.zstd')
    writeFileSync(path.join(leased, 'session.lock'), '4242')
    writeFileSync(path.join(leased, 'session.migration.0f1e2d3c4b5a.jsonl.zstd.tmp'), 'half-written')
    writeFileSync(path.join(leased, 'session.jsonl.bak'), 'nobody reads this')
    // And the names that ARE transcripts still count, encoded or not.
    const generations = sessionDir(home, '--G--', 'session-generations', 10, 'session.jsonl')
    writeFileSync(path.join(generations, 'session.v12.jsonl'), 'x'.repeat(10))

    const entries = scanHarnessSessions(home).groups[0].sessions
    const byId = new Map(entries.map(entry => [entry.id, entry]))
    expect(byId.get('session-leased').logs).toEqual(['session.v4.jsonl.zstd'])
    expect(byId.get('session-generations').logs).toEqual(['session.jsonl', 'session.v12.jsonl'])
  })

  it('reads only what a cache row actually says', () => {
    const home = makeHome()
    cacheRow(home, 'session-partial', { turnBoundary: { val: { at: 3 } } })
    expect(readSessionProjections(path.join(home, 'storages', 'session_projcache', 'sessions'), 'session-partial')).toEqual({})
    cacheRow(home, 'session-blank', meta(true, null))
    expect(readSessionProjections(path.join(home, 'storages', 'session_projcache', 'sessions'), 'session-blank')).toEqual({ blank: true })
    cacheRow(home, 'session-wrapped', { title: { val: { title: 'A wrapped title' } } })
    expect(readSessionProjections(path.join(home, 'storages', 'session_projcache', 'sessions'), 'session-wrapped')).toEqual({ title: 'A wrapped title' })
    cacheRow(home, 'session-null-title', { title: { val: null }, ...meta(true, null) })
    expect(readSessionProjections(path.join(home, 'storages', 'session_projcache', 'sessions'), 'session-null-title')).toEqual({ blank: true })
    expect(readSessionProjections(path.join(home, 'storages', 'session_projcache', 'sessions'), 'absent')).toEqual({})
  })

  it('reports a registry it will not write back as unusable', async () => {
    const home = makeHome({ registry: JSON.stringify({ unit: { name: 'workspace', version: 9 }, global: {} }) })
    expect(readSessionRegistry(path.join(home, 'storages', 'workspace.json'))).toEqual({ usable: false, workspaces: [], archived: [], pinned: [] })
    expect(readSessionRegistry(path.join(home, 'storages', 'nowhere.json'))).toBeUndefined()
  })
})

describe('harness session delete', () => {
  it('removes exactly the chosen sessions, their cached rows, and nothing else', async () => {
    const home = fixture()
    const other = readFileSync(path.join(home, 'storages', 'workspace.json'), 'utf8')
    const report = await deleteHarnessSessions(home, ['session-old', 'a1b2c3d4-0000-0000-0000-000000000000'], {
      tempRoot: makeTempRoot(),
    })

    expect(report.removed.map(entry => entry.id).sort()).toEqual(['a1b2c3d4-0000-0000-0000-000000000000', 'session-old'])
    expect(report.freedBytes).toBe(300)
    expect(report.cachesRemoved).toBe(2)
    expect(report.refused).toEqual([])
    expect(report.errors).toEqual([])
    expect(existsSync(path.join(home, 'sessions', '--G-vLLM-Copilot-public--', 'session-old'))).toBe(false)
    expect(existsSync(path.join(home, 'storages', 'session_projcache', 'sessions', 'session-old.json'))).toBe(false)
    expect(existsSync(path.join(home, 'sessions', '--G-vLLM-Copilot-public--', 'session-new'))).toBe(true)
    expect(existsSync(path.join(home, 'storages', 'session_projcache', 'sessions', 'session-new.json'))).toBe(true)
    // The base delete is a reader: dsh's registry is not so much as rewritten.
    expect(readFileSync(path.join(home, 'storages', 'workspace.json'), 'utf8')).toBe(other)
    expect(scanHarnessSessions(home).sessionCount).toBe(2)
  })

  it('refuses ids it cannot resolve to a session directory, and deletes nothing for them', async () => {
    const home = fixture()
    const report = await deleteHarnessSessions(home, ['session-nope', '..', 'session-new/../session-old', ''], {
      tempRoot: makeTempRoot(),
    })
    expect(report.removed).toEqual([])
    expect(report.freedBytes).toBe(0)
    expect(report.refused.map(entry => entry.reason).sort()).toEqual([
      'no session directory on disk',
      'not a session id',
      'not a session id',
      'not a session id',
    ])
    expect(scanHarnessSessions(home).sessionCount).toBe(4)
  })

  it('is a fixed point: a second pass over the same ids removes nothing more', async () => {
    const home = fixture()
    const tempRoot = makeTempRoot()
    await deleteHarnessSessions(home, ['session-new'], { tempRoot })
    const again = await deleteHarnessSessions(home, ['session-new'], { tempRoot })
    expect(again.removed).toEqual([])
    expect(again.cachesRemoved).toBe(0)
    expect(again.refused).toEqual([{ id: 'session-new', reason: 'no session directory on disk' }])
  })

  it('leaves an empty project directory behind rather than pruning dsh’s tree', async () => {
    const home = makeHome()
    sessionDir(home, '--G--', 'session-lonely', 10)
    await deleteHarnessSessions(home, ['session-lonely'], { tempRoot: makeTempRoot() })
    const inventory = scanHarnessSessions(home)
    expect(inventory.sessionCount).toBe(0)
    // dsh owns this directory; the janitor only ever removes session directories.
    expect(existsSync(path.join(home, 'sessions', '--G--'))).toBe(true)
  })

  it('keeps every byte of a registry it does not understand when asked to tidy', async () => {
    const home = makeHome({ registry: JSON.stringify({ unit: { name: 'workspace', version: 9 }, global: { archivedSessionIds: ['session-x'] } }) })
    sessionDir(home, '--G--', 'session-x', 10)
    const registryFile = path.join(home, 'storages', 'workspace.json')
    const before = readFileSync(registryFile, 'utf8')
    const report = await deleteHarnessSessions(home, ['session-x'], { tidyRegistry: true, tempRoot: makeTempRoot() })
    expect(report.removed.map(entry => entry.id)).toEqual(['session-x'])
    expect(report.registry.error).toMatch(/unexpected registry shape/)
    expect(readFileSync(registryFile, 'utf8')).toBe(before)
  })

  it('says so when the registry is not JSON, and changes nothing', () => {
    const home = makeHome({ registry: '{ broken' })
    const registryFile = path.join(home, 'storages', 'workspace.json')
    expect(tidySessionRegistry(registryFile, ['session-x']).error).toMatch(/not readable as JSON/)
    expect(tidySessionRegistry(path.join(home, 'storages', 'absent.json'), ['session-x']).error).toBeDefined()
    expect(readFileSync(registryFile, 'utf8')).toBe('{ broken')
  })

  it('tidies the sidebar by id only, keeping dsh’s own keys and rows intact', async () => {
    const home = fixture()
    const registryFile = path.join(home, 'storages', 'workspace.json')
    const report = await deleteHarnessSessions(home, ['session-old'], {
      tidyRegistry: true,
      tempRoot: makeTempRoot(),
    })
    expect(report.registry.removedIds).toEqual(['session-old'])
    const written = JSON.parse(readFileSync(registryFile, 'utf8'))
    expect(written.unit).toEqual({ name: 'workspace', version: 3 })
    expect(written.global.defaultWorkspaceId).toBe('ws-1')
    expect(written.global.archivedSessionIds).toEqual(['session-archived'])
    expect(written.tables.workspaces['ws-1'].sessionIds).toEqual(['session-new'])
    expect(written.tables.workspaces['ws-1'].createdAt).toBe(1)
    expect(written.tables.workspaces['ws-2'].path).toBe('G:\\')
    expect(existsSync(`${registryFile}.vllmc-tidy.tmp`)).toBe(false)
  })

  it('drops the dangling ids a tidy was asked to clear even with nothing deleted', () => {
    const home = fixture()
    rmSync(path.join(home, 'sessions', '--G--', 'session-archived'), { recursive: true, force: true })
    const inventory = scanHarnessSessions(home)
    expect(inventory.dangling).toEqual(['session-archived'])
    const result = tidySessionRegistry(inventory.registryFile, inventory.dangling)
    expect(result).toEqual({ removedIds: ['session-archived'] })
    expect(scanHarnessSessions(home).dangling).toEqual([])
  })

  it('leaves a registry alone when none of the ids appear in it', () => {
    const home = fixture()
    const registryFile = path.join(home, 'storages', 'workspace.json')
    const before = readFileSync(registryFile, 'utf8')
    expect(tidySessionRegistry(registryFile, ['session-unknown'])).toEqual({ removedIds: [] })
    expect(readFileSync(registryFile, 'utf8')).toBe(before)
  })
})

describe('harness session delete: what the registry tidy may name', () => {
  it('tidies what it removed plus what was already dangling, never what it refused', async () => {
    const home = fixture()
    rmSync(path.join(home, 'sessions', '--G--', 'session-archived'), { recursive: true, force: true })
    const registryFile = path.join(home, 'storages', 'workspace.json')
    const report = await deleteHarnessSessions(home, ['session-old', 'session-ghost'], {
      tidyRegistry: true,
      tempRoot: makeTempRoot(),
    })

    expect(report.removed.map(entry => entry.id)).toEqual(['session-old'])
    expect(report.refused).toEqual([{ id: 'session-ghost', reason: 'no session directory on disk' }])
    // The tidy list is `removed` + `dangling`: the refused id is not in it, and
    // the id whose files were already gone is - which the old `wanted` list missed.
    expect([...report.registry.removedIds].sort()).toEqual(['session-archived', 'session-old'])
    const written = JSON.parse(readFileSync(registryFile, 'utf8'))
    expect(written.tables.workspaces['ws-1'].sessionIds).toEqual(['session-new'])
    expect(written.global.archivedSessionIds).toEqual([])
    // A session nobody asked about keeps its sidebar row.
    expect(scanHarnessSessions(home).dangling).toEqual([])
  })

  it('clears the dangling ids a tidy was asked to clear with no ids at all', async () => {
    const home = fixture()
    rmSync(path.join(home, 'sessions', '--G--', 'session-archived'), { recursive: true, force: true })
    const registryFile = path.join(home, 'storages', 'workspace.json')
    const report = await deleteHarnessSessions(home, [], { tidyRegistry: true, tempRoot: makeTempRoot() })

    expect(report.removed).toEqual([])
    expect(report.freedBytes).toBe(0)
    expect(report.registry).toEqual({ removedIds: ['session-archived'] })
    expect(JSON.parse(readFileSync(registryFile, 'utf8')).global.archivedSessionIds).toEqual([])
  })

  it('names no id at all when there is nothing removed and nothing dangling', async () => {
    const home = fixture()
    const registryFile = path.join(home, 'storages', 'workspace.json')
    const before = readFileSync(registryFile, 'utf8')
    const report = await deleteHarnessSessions(home, [], { tidyRegistry: true, tempRoot: makeTempRoot() })
    expect(report.registry).toEqual({ removedIds: [] })
    expect(readFileSync(registryFile, 'utf8')).toBe(before)
  })
})

describe('harness projection-cache orphans', () => {
  it('names the rows whose session is gone and purges only those', () => {
    const home = fixture()
    const cacheDir = path.join(home, 'storages', 'session_projcache', 'sessions')
    expect(scanHarnessSessions(home).orphanCaches).toEqual([])

    rmSync(path.join(home, 'sessions', '--G--', 'session-archived'), { recursive: true, force: true })
    cacheRow(home, 'never-a-session', title('Long forgotten'))
    writeFileSync(path.join(cacheDir, 'not an id.json'), '{}') // a stem the id law refuses
    writeFileSync(path.join(cacheDir, 'row.json.bak'), '{}') // not a row at all
    mkdirSync(path.join(cacheDir, 'shaped-like-a-row.json'), { recursive: true }) // a directory is not a row

    const inventory = scanHarnessSessions(home)
    expect(inventory.orphanCaches.map(row => row.id).sort()).toEqual(['never-a-session', 'session-archived'])
    expect(inventory.orphanCaches.every(row => row.bytes > 0)).toBe(true)
    expect(inventory.orphanCaches.every(row => row.file.startsWith(cacheDir))).toBe(true)

    const report = purgeOrphanSessionCaches(home)
    expect(report.removed).toBe(2)
    expect(report.errors).toEqual([])
    expect(report.freedBytes).toBeGreaterThan(0)
    expect(existsSync(path.join(cacheDir, 'never-a-session.json'))).toBe(false)
    expect(existsSync(path.join(cacheDir, 'session-archived.json'))).toBe(false)
    // A purge, not a wipe: every living session still has its row, and so does
    // everything this module cannot prove is a row of its own.
    expect(existsSync(path.join(cacheDir, 'session-new.json'))).toBe(true)
    expect(existsSync(path.join(cacheDir, 'session-old.json'))).toBe(true)
    expect(existsSync(path.join(cacheDir, 'not an id.json'))).toBe(true)
    expect(existsSync(path.join(cacheDir, 'row.json.bak'))).toBe(true)
    expect(existsSync(path.join(cacheDir, 'shaped-like-a-row.json'))).toBe(true)
    // A fixed point, and an honest zero.
    expect(purgeOrphanSessionCaches(home)).toEqual({ removed: 0, freedBytes: 0, errors: [] })
  })

  it('leaves nothing orphaned behind a delete, and re-scans rather than trusting a list', async () => {
    const home = fixture()
    await deleteHarnessSessions(home, ['session-old'], { tempRoot: makeTempRoot() })
    expect(scanHarnessSessions(home).orphanCaches).toEqual([])

    cacheRow(home, 'ghost-row', title('Written after the scan'))
    expect(purgeOrphanSessionCaches(home).removed).toBe(1)
    expect(existsSync(path.join(home, 'storages', 'session_projcache', 'sessions', 'ghost-row.json'))).toBe(false)
  })

  it('says nothing and changes nothing for a home with no cache directory', () => {
    const empty = makeTempDir('vllmc-sessions-nocache-')
    expect(scanHarnessSessions(empty).orphanCaches).toEqual([])
    expect(purgeOrphanSessionCaches(empty)).toEqual({ removed: 0, freedBytes: 0, errors: [] })
  })
})

describe('harness spill cleanup', () => {
  it('names the directory dsh-spill-local derives for a session', () => {
    // Pinned to the upstream derivation: sha256(id) hex, first 12 characters.
    const expected = `session-${createHash('sha256').update('session-new').digest('hex').slice(0, 12)}`
    expect(spillSessionDirName('session-new')).toBe(expected)
    expect(spillSessionDirName('session-new')).toMatch(/^session-[0-9a-f]{12}$/)
    expect(spillSessionDirName('another-id')).not.toBe(spillSessionDirName('session-new'))
  })

  it('reclaims every spill directory of the session it removed, and only those', async () => {
    const home = fixture()
    const tempRoot = makeTempRoot()
    const mine = spillSessionDirName('session-old')
    const yours = spillSessionDirName('session-new')
    const rootA = path.join(tempRoot, 'dsh-spill-aaaa11')
    const rootB = path.join(tempRoot, 'dsh-spill-bbbb22')
    const put = (file, bytes) => {
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, 'x'.repeat(bytes))
    }
    // Two roots, because the backend mkdtemps a fresh default root per process.
    put(path.join(rootA, mine, 'blob.txt'), 120)
    put(path.join(rootB, mine, 'blob.txt'), 60)
    // A surviving session's spill, a foreign child, and roots of the wrong shape.
    put(path.join(rootA, yours, 'blob.txt'), 7)
    put(path.join(rootA, 'session-backup', 'blob.txt'), 9)
    put(path.join(tempRoot, 'dsh-spill-short', mine, 'blob.txt'), 11)
    put(path.join(tempRoot, 'dsh-spill-EXTRA-LONG', mine, 'blob.txt'), 11)
    put(path.join(tempRoot, mine, 'blob.txt'), 11)

    const report = await deleteHarnessSessions(home, ['session-old'], { tempRoot })
    // 200 bytes of transcript, plus the 120 and 60 bytes of spilled scratch.
    expect(report.freedBytes).toBe(380)
    expect(report.spillsRemoved).toBe(2)
    expect(report.errors).toEqual([])
    expect(existsSync(path.join(rootA, mine))).toBe(false)
    expect(existsSync(path.join(rootB, mine))).toBe(false)
    // The roots stay: some dsh process opened them, and sweeps its own.
    expect(existsSync(rootA)).toBe(true)
    expect(existsSync(rootB)).toBe(true)
    expect(existsSync(path.join(rootA, yours))).toBe(true)
    expect(existsSync(path.join(rootA, 'session-backup'))).toBe(true)
    expect(existsSync(path.join(tempRoot, 'dsh-spill-short', mine))).toBe(true)
    expect(existsSync(path.join(tempRoot, 'dsh-spill-EXTRA-LONG', mine))).toBe(true)
    expect(existsSync(path.join(tempRoot, mine))).toBe(true)
  })

  it('reclaims no scratch for a session it did not remove', async () => {
    const home = fixture()
    const tempRoot = makeTempRoot()
    const dir = path.join(tempRoot, 'dsh-spill-cccc33', spillSessionDirName('session-ghost'))
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'blob.txt'), 'still wanted')
    const report = await deleteHarnessSessions(home, ['session-ghost'], { tempRoot })
    expect(report.spillsRemoved).toBe(0)
    expect(report.freedBytes).toBe(0)
    expect(existsSync(dir)).toBe(true)
  })

  it('survives a temp root that is not there', async () => {
    const home = fixture()
    const report = await deleteHarnessSessions(home, ['session-old'], {
      tempRoot: path.join(makeTempRoot(), 'absent'),
    })
    expect(report.removed.map(entry => entry.id)).toEqual(['session-old'])
    expect(report.spillsRemoved).toBe(0)
    expect(report.errors).toEqual([])
  })
})

/**
 * A temp root seeded with every shape the sweep is told to recognise, and the
 * decoys it must refuse. `home` decides which spill directories count as owned.
 */
function seedTempRoot(home) {
  const tempRoot = makeTempRoot()
  const put = (file, bytes = 10) => {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, 'x'.repeat(bytes))
  }
  const scratch = path.join(tempRoot, 'dsh-workspace-changes-aa11bb')
  put(path.join(scratch, 'objects', 'ab', 'abcdef'), 40)
  put(path.join(scratch, 'captures', 'before.txt'), 20)
  put(path.join(scratch, 'index-ff00ee', 'index'), 15)
  const borrowed = path.join(tempRoot, 'dsh-workspace-changes-bb22cc')
  put(path.join(borrowed, 'objects', 'tree'), 5)
  put(path.join(borrowed, 'somebody-elses-ledger.json'), 999)
  mkdirSync(path.join(tempRoot, 'dsh-workspace-changes-ee0011'), { recursive: true }) // empty: mid-creation or 0 bytes
  mkdirSync(path.join(tempRoot, 'dsh-subprocess-cc33dd'), { recursive: true }) // empty: a live process's singleton
  put(path.join(tempRoot, 'dsh-subprocess-dd44ee', 'dsh-subprocess-4242-1-0123456789ab-run.log'), 70)
  put(path.join(tempRoot, 'dsh-subprocess-ee55ff', 'dsh-subprocess-9999-1-0123456789ab-run.log'), 80)
  put(path.join(tempRoot, 'dsh-subprocess-ff66aa', 'not-a-spill-log.txt'), 30)
  put(path.join(tempRoot, 'dsh-spill-112233', spillSessionDirName('session-gone'), 'blob.txt'), 400)
  put(path.join(tempRoot, 'dsh-spill-112233', spillSessionDirName('session-new'), 'blob.txt'), 500)
  put(path.join(tempRoot, 'dsh-spill-112233', 'session-backup', 'blob.txt'), 10)
  put(path.join(tempRoot, 'dsh-spill-1122aa', spillSessionDirName('session-old'), 'blob.txt'), 300)
  put(path.join(tempRoot, 'dsh-acl-locks', 'a1b2c3d4e5f6a7b8.lock'), 5)
  put(path.join(tempRoot, 'dsh-acl-skill-123456', 'skill.md'), 5)
  put(path.join(tempRoot, 'dsh-123456', 'grant.txt'), 5)
  put(path.join(tempRoot, 'dsh-subprocess-launch-xy1234', 'launch-request.json'), 5)
  // 0.3 scratch with no readable proof of death: the Linux runner's launch
  // request, and a shell's startup files whose `state` names a DEAD pid — the
  // sweep takes neither, because one may still be read by a bootstrap that has
  // not started and the other proves nothing without its `state`.
  mkdirSync(path.join(tempRoot, 'dsh-shell-aa11bb'), { recursive: true })
  writeFileSync(path.join(tempRoot, 'dsh-shell-aa11bb', 'state'), '4242:3:idle\n')
  put(path.join(tempRoot, 'dsh-shell-bb22cc', 'bashrc'), 30)
  return tempRoot
}

describe('harness temp scratch scan and clean', () => {
  const deadPids = { isPidAlive: pid => pid === 9999 }

  it('reads the temp root without touching it', () => {
    const home = fixture()
    const tempRoot = seedTempRoot(home)
    const inventory = scanHarnessTemp(home, tempRoot, deadPids)

    expect(inventory.tempRoot).toBe(tempRoot)
    expect(inventory.workspaceChanges.map(entry => entry.name)).toEqual(['dsh-workspace-changes-aa11bb'])
    expect(inventory.workspaceChanges[0].bytes).toBe(75)
    expect(inventory.subprocessLogs.map(entry => entry.name)).toEqual(['dsh-subprocess-dd44ee'])
    expect(inventory.orphanSpills.map(entry => entry.name)).toEqual([spillSessionDirName('session-gone')])
    expect(inventory.totalCount).toBe(3)
    expect(inventory.totalBytes).toBe(545)
    // Reading is reading: nothing went away.
    expect(existsSync(path.join(tempRoot, 'dsh-spill-112233', spillSessionDirName('session-gone')))).toBe(true)
    expect(existsSync(path.join(tempRoot, 'dsh-subprocess-dd44ee'))).toBe(true)
  })

  it('reclaims the dead scratch and leaves every live or foreign directory alone', () => {
    const home = fixture()
    const tempRoot = seedTempRoot(home)
    const report = cleanHarnessTemp(home, tempRoot, deadPids)

    expect(report.removed.map(entry => entry.name).sort()).toEqual([
      'dsh-subprocess-dd44ee',
      'dsh-workspace-changes-aa11bb',
      spillSessionDirName('session-gone'),
    ])
    expect(report.freedBytes).toBe(545)
    expect(report.skipped).toEqual([])
    expect(report.errors).toEqual([])

    // A scratch dir holding one foreign file was never scratch to begin with,
    // and an empty workspace-changes dir holds 0 bytes (may be mid-creation).
    expect(existsSync(path.join(tempRoot, 'dsh-workspace-changes-bb22cc', 'somebody-elses-ledger.json'))).toBe(true)
    expect(existsSync(path.join(tempRoot, 'dsh-workspace-changes-ee0011'))).toBe(true)
    // Empty is a live process's singleton, and a live pid still owns its logs.
    expect(existsSync(path.join(tempRoot, 'dsh-subprocess-cc33dd'))).toBe(true)
    expect(existsSync(path.join(tempRoot, 'dsh-subprocess-ee55ff'))).toBe(true)
    expect(existsSync(path.join(tempRoot, 'dsh-subprocess-ff66aa'))).toBe(true)
    expect(existsSync(path.join(tempRoot, 'dsh-subprocess-launch-xy1234'))).toBe(true)
    // Nor the two 0.3 families with no proof of death: a launch request a
    // bootstrap has not read yet, and a shell's startup files — the second even
    // when its `state` names a pid this probe calls dead, because the same shape
    // with no `state` at all is a shell that never reached a prompt, and one
    // pattern cannot tell the two apart.
    expect(existsSync(path.join(tempRoot, 'dsh-shell-aa11bb', 'state'))).toBe(true)
    expect(existsSync(path.join(tempRoot, 'dsh-shell-bb22cc', 'bashrc'))).toBe(true)
    // The surviving sessions keep their spills, the spill root keeps everything.
    expect(existsSync(path.join(tempRoot, 'dsh-spill-112233', spillSessionDirName('session-new')))).toBe(true)
    expect(existsSync(path.join(tempRoot, 'dsh-spill-112233', 'session-backup'))).toBe(true)
    expect(existsSync(path.join(tempRoot, 'dsh-spill-112233'))).toBe(true)
    expect(existsSync(path.join(tempRoot, 'dsh-spill-1122aa'))).toBe(true)
    // Never in any pattern: the ACL locks, the ACL skill, the bare ACL grant.
    expect(existsSync(path.join(tempRoot, 'dsh-acl-locks'))).toBe(true)
    expect(existsSync(path.join(tempRoot, 'dsh-acl-skill-123456'))).toBe(true)
    expect(existsSync(path.join(tempRoot, 'dsh-123456'))).toBe(true)
    // And a second pass is a fixed point.
    expect(cleanHarnessTemp(home, tempRoot, deadPids).removed).toEqual([])
    expect(scanHarnessTemp(home, tempRoot, deadPids).totalCount).toBe(0)
  })

  it('trusts the pid probe it is given, and never an empty directory', () => {
    const home = fixture()
    const allAlive = cleanHarnessTemp(home, seedTempRoot(home), { isPidAlive: () => true })
    expect(allAlive.removed.map(entry => entry.name).sort()).toEqual([
      'dsh-workspace-changes-aa11bb',
      spillSessionDirName('session-gone'),
    ])

    const allDeadRoot = seedTempRoot(home)
    const allDead = cleanHarnessTemp(home, allDeadRoot, { isPidAlive: () => false })
    // Every non-empty log directory whose writer is gone, but still not the empty
    // singleton and not the one holding a file that is not a spilled log.
    expect(allDead.removed.map(entry => entry.name).sort()).toEqual([
      'dsh-subprocess-dd44ee',
      'dsh-subprocess-ee55ff',
      'dsh-workspace-changes-aa11bb',
      spillSessionDirName('session-gone'),
    ].sort())
    expect(existsSync(path.join(allDeadRoot, 'dsh-subprocess-cc33dd'))).toBe(true)
    expect(existsSync(path.join(allDeadRoot, 'dsh-subprocess-ff66aa'))).toBe(true)
  })

  it('claims nothing from a temp root that will not list', () => {
    const home = fixture()
    const missing = path.join(makeTempRoot(), 'absent')
    expect(scanHarnessTemp(home, missing)).toEqual({
      tempRoot: missing,
      workspaceChanges: [],
      subprocessLogs: [],
      orphanSpills: [],
      totalBytes: 0,
      totalCount: 0,
    })
    expect(cleanHarnessTemp(home, missing)).toEqual({
      removed: [],
      freedBytes: 0,
      skipped: [],
      errors: [],
    })
  })

  it('keeps the spill of a session the home still holds, and reclaims it once it does not', async () => {
    const home = fixture()
    const tempRoot = seedTempRoot(home)
    const spillOfOld = path.join(tempRoot, 'dsh-spill-1122aa', spillSessionDirName('session-old'))
    expect(scanHarnessTemp(home, tempRoot, deadPids).orphanSpills.map(entry => entry.path)).not.toContain(spillOfOld)

    // Deleted through another temp root, so this one still holds the scratch -
    // which is exactly what the sweep is for: a spill under a root the delete
    // pass did not look at, or one left by a home that was cleaned elsewhere.
    await deleteHarnessSessions(home, ['session-old'], { tempRoot: makeTempRoot() })
    expect(scanHarnessTemp(home, tempRoot, deadPids).orphanSpills.map(entry => entry.path)).toContain(spillOfOld)

    const report = cleanHarnessTemp(home, tempRoot, deadPids)
    expect(report.removed.map(entry => entry.path)).toContain(spillOfOld)
    expect(existsSync(spillOfOld)).toBe(false)
    expect(existsSync(path.join(tempRoot, 'dsh-spill-1122aa'))).toBe(true)
    // session-new is still a session, so its spill is still somebody's data.
    expect(existsSync(path.join(tempRoot, 'dsh-spill-112233', spillSessionDirName('session-new')))).toBe(true)
  })
})

describe('harness prompt recordings', () => {
  /** One workspace, one harness recording, and Copilot's neighbour in the same folder. */
  function recordingFixture() {
    const home = makeHome()
    const workspace = makeTempDir('vllmc-ws-')
    const vllm = path.join(workspace, '.vllm')
    mkdirSync(vllm, { recursive: true })
    const harnessFile = path.join(vllm, 'dsh-system-messages.json')
    writeFileSync(harnessFile, '[{}]')
    const copilotFile = path.join(vllm, 'system-messages.json')
    writeFileSync(copilotFile, '["copilot keeps this"]')
    const wrongFolder = path.join(workspace, 'dsh-system-messages.json')
    writeFileSync(wrongFolder, 'not in .vllm')
    return { home, vllm, harnessFile, copilotFile, wrongFolder }
  }

  it('reads the harness recording and nothing that belongs to Copilot', () => {
    const { harnessFile, copilotFile, wrongFolder } = recordingFixture()
    const inventory = scanHarnessRecordings(harnessFile)
    expect(inventory.workspaceFile).toEqual({ path: harnessFile, bytes: 4, locked: false })
    expect(inventory.totalCount).toBe(1)
    expect(inventory.totalBytes).toBe(4)
    // The names this module will not read, however close they sit.
    const elsewhere = scanHarnessRecordings(wrongFolder)
    expect(elsewhere.workspaceFile).toBeUndefined()
    expect(scanHarnessRecordings().workspaceFile).toBeUndefined()
    expect(existsSync(copilotFile)).toBe(true)
  })

  it('deletes the harness recording and leaves Copilot’s file exactly where it was', () => {
    const { harnessFile, copilotFile, wrongFolder } = recordingFixture()
    const copilotBytes = readFileSync(copilotFile, 'utf8')
    const report = deleteHarnessRecordings(harnessFile)

    expect(report.removed.map(entry => path.basename(entry.path))).toEqual(['dsh-system-messages.json'])
    expect(report.freedBytes).toBe(4)
    expect(report.refused).toEqual([])
    expect(report.errors).toEqual([])
    expect(existsSync(harnessFile)).toBe(false)
    expect(readFileSync(copilotFile, 'utf8')).toBe(copilotBytes)
    expect(existsSync(wrongFolder)).toBe(true)
    expect(deleteHarnessRecordings(harnessFile).removed).toEqual([])
  })

  it('refuses a recording whose capture lock exists', () => {
    const { vllm, harnessFile, copilotFile } = recordingFixture()
    const lockFile = path.join(vllm, '.dsh-system-messages.json.lock')
    writeFileSync(lockFile, '4242')

    expect(scanHarnessRecordings(harnessFile).workspaceFile.locked).toBe(true)
    const report = deleteHarnessRecordings(harnessFile)
    expect(report.refused).toEqual([{
      path: harnessFile,
      reason: 'capture lock file exists (another harness process may be writing; remove the lock file first if no harness is running)',
    }])
    expect(report.removed).toEqual([])
    expect(existsSync(harnessFile)).toBe(true)
    expect(existsSync(lockFile)).toBe(true)
    expect(existsSync(copilotFile)).toBe(true)

    // The lock is the whole refusal: remove it, and the same call takes the file.
    rmSync(lockFile, { force: true })
    expect(deleteHarnessRecordings(harnessFile).removed.map(entry => entry.path)).toEqual([harnessFile])
    expect(existsSync(harnessFile)).toBe(false)
  })

  it('finds nothing when no recording exists', () => {
    expect(scanHarnessRecordings()).toEqual({ totalBytes: 0, totalCount: 0 })
    expect(deleteHarnessRecordings()).toEqual({ removed: [], freedBytes: 0, refused: [], errors: [] })
  })
})

describe('harness attachment store', () => {
  /** A home with four sessions and a store full of blocks they reference. */
  function attachmentFixture({ withFilesDir = true } = {}) {
    const home = fixture()
    const put = (segments, bytes) => {
      const file = path.join(home, ...segments)
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, 'x'.repeat(bytes))
    }
    put(['attachments', 'v1', 'objects', 'ab', 'abcdef'], 100)
    if (withFilesDir) put(['attachments', 'v1', 'files', 'ab', 'abcdef', 'note.txt'], 50)
    put(['attachments', 'v1', 'tmp', 'upload.part'], 25)
    put(['attachments', 'v1', 'file-objects', 'ab', 'abcdef'], 30)
    put(['attachments', 'v1', 'request-images', 'ab', 'abcdef'], 15)
    put(['cache', 'attachments', 'thumb.png'], 20)
    return home
  }

  it('sizes every store directory dsh writes, and ignores the ones that are absent', () => {
    const home = attachmentFixture({ withFilesDir: false })
    const inventory = scanHarnessAttachments(home)
    expect(inventory.fileCount).toBe(5)
    expect(inventory.bytes).toBe(190)
    expect(inventory.dirs).toEqual([
      path.join(home, 'attachments', 'v1', 'objects'),
      path.join(home, 'attachments', 'v1', 'tmp'),
      path.join(home, 'attachments', 'v1', 'file-objects'),
      path.join(home, 'attachments', 'v1', 'request-images'),
      path.join(home, 'cache', 'attachments'),
    ])
    expect(scanHarnessAttachments(makeTempDir('vllmc-sessions-noattach-'))).toEqual({
      fileCount: 0,
      bytes: 0,
      dirs: [],
    })
  })

  it('refuses to touch one byte of the store while any session exists', () => {
    const home = attachmentFixture({ withFilesDir: false })
    const before = scanHarnessAttachments(home)
    const report = deleteHarnessAttachments(home)

    expect(report).toEqual({
      freedBytes: 0,
      removedDirs: [],
      refusedReason: '4 session(s) still exist and may reference these attachments',
      errors: [],
    })
    expect(scanHarnessAttachments(home)).toEqual(before)
    expect(existsSync(path.join(home, 'attachments', 'v1', 'objects'))).toBe(true)
    expect(existsSync(path.join(home, 'cache', 'attachments'))).toBe(true)
  })

  it('sweeps the whole store once the last session is gone', async () => {
    const home = attachmentFixture()
    const survivors = scanHarnessSessions(home).groups.flatMap(group => group.sessions.map(session => session.id))
    const cleared = await deleteHarnessSessions(home, survivors, { tempRoot: makeTempRoot() })
    expect(cleared.removed).toHaveLength(4)
    expect(scanHarnessSessions(home).sessionCount).toBe(0)

    const report = deleteHarnessAttachments(home)
    expect(report.refusedReason).toBeUndefined()
    expect(report.errors).toEqual([])
    expect(report.freedBytes).toBe(240)
    expect([...report.removedDirs].sort()).toEqual([
      path.join(home, 'attachments', 'v1', 'file-objects'),
      path.join(home, 'attachments', 'v1', 'files'),
      path.join(home, 'attachments', 'v1', 'objects'),
      path.join(home, 'attachments', 'v1', 'request-images'),
      path.join(home, 'attachments', 'v1', 'tmp'),
      path.join(home, 'cache', 'attachments'),
    ].sort())
    for (const dir of report.removedDirs) expect(existsSync(dir)).toBe(false)
    // dsh owns the parents, and a second pass has nothing left to say.
    expect(existsSync(path.join(home, 'attachments', 'v1'))).toBe(true)
    expect(existsSync(path.join(home, 'sessions'))).toBe(true)
    expect(deleteHarnessAttachments(home)).toEqual({ freedBytes: 0, removedDirs: [], errors: [] })
  })

  it('fails closed across attachments, orphan caches, dangling ids and orphan spills when sessions/ cannot be read', () => {
    const home = makeHome()
    // Plant a regular FILE where `sessions/` belongs so readdirSync throws ENOTDIR
    // (non-ENOENT) deterministically on Windows, macOS and Linux alike.
    writeFileSync(path.join(home, 'sessions'), 'not a directory')
    cacheRow(home, 'session-new', title('Still alive behind unreadable root'))
    const att = path.join(home, 'attachments', 'v1', 'objects', 'ab', 'abcdef')
    mkdirSync(path.dirname(att), { recursive: true })
    writeFileSync(att, 'x'.repeat(50))
    const tempRoot = makeTempRoot()
    const spill = path.join(tempRoot, 'dsh-spill-112233', spillSessionDirName('session-new'), 'out.txt')
    mkdirSync(path.dirname(spill), { recursive: true })
    writeFileSync(spill, 'spilled')

    const inventory = scanHarnessSessions(home)
    expect(inventory.unreadable).toEqual([path.join(home, 'sessions')])
    expect(inventory.dangling).toEqual([])
    expect(inventory.orphanCaches).toEqual([])

    const attReport = deleteHarnessAttachments(home)
    expect(attReport.refusedReason).toMatch(/could not be read/)
    expect(existsSync(att)).toBe(true)

    const cacheReport = purgeOrphanSessionCaches(home)
    expect(cacheReport.removed).toBe(0)
    expect(existsSync(path.join(home, 'storages', 'session_projcache', 'sessions', 'session-new.json'))).toBe(true)

    const tempInv = scanHarnessTemp(home, tempRoot)
    expect(tempInv.orphanSpills).toEqual([])
    expect(existsSync(spill)).toBe(true)
  })

  it('deletes all directories when the same session id appears under two project folders', async () => {
    const home = makeHome()
    const first = sessionDir(home, '--G-repo-a--', 'session-dup', 100)
    const second = sessionDir(home, '--G-repo-b--', 'session-dup', 150)
    cacheRow(home, 'session-dup', title('Duplicated id'))

    const report = await deleteHarnessSessions(home, ['session-dup'], { tempRoot: makeTempRoot() })
    expect(report.removed).toEqual([{ id: 'session-dup', bytes: 250 }])
    expect(report.cachesRemoved).toBe(1)
    expect(existsSync(first)).toBe(false)
    expect(existsSync(second)).toBe(false)
    expect(existsSync(path.join(home, 'storages', 'session_projcache', 'sessions', 'session-dup.json'))).toBe(false)
  })
})
