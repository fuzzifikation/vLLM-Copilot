/**
 * Reading the harness's own session tree so a human may delete parts of it.
 *
 * dsh offers no session delete anywhere - not on the session controller, not on
 * the sessions service face, and its one `workspace/delete` removes only a
 * sidebar registration while every transcript stays on disk. Archive is the
 * strongest action its own UI has, and archive is a registry flag: hide and
 * freeze, keep the bytes. So the janitor reads dsh's storage directly.
 *
 * The three files it reads are dsh's, and this module is a READER of them, not
 * an owner - which decides every rule below:
 *
 * - `sessions/<normalized-cwd>/<session-id>/` is the truth of what exists. The
 *   persistence backend lists sessions by scanning this tree, so removing a
 *   directory removes the session; nothing has to be told.
 * - `storages/session_projcache/sessions/<id>.json` is dsh's derived projection
 *   cache. It is the only plain-JSON place holding a session's TITLE, last
 *   prompt time, turn count and subagent label - the transcript itself is a
 *   Zstandard frame, and this extension carries no zstd reader and will not
 *   gain one to decorate a picker. Derived data: a missing row is recomputed,
 *   so deleting it with its session is safe, and a missing row is normal for a
 *   session dsh never opened.
 * - `storages/workspace.json` is the sidebar registry (which ids hang off which
 *   folder, plus the archive and pin sets). Deleting a transcript while an id
 *   stays listed is TOLERATED by dsh - the list comes from disk and
 *   `unarchiveSession` documents that an entry whose session is gone still
 *   resolves - so tidying it is never required, only cosmetic. That is why it
 *   is opt-in, and it is written back only when the parsed shape is the one
 *   this module expects.
 *
 * Parent and child are NOT linked in any readable place: the parent link lives
 * inside the compressed transcript. A subagent run is therefore its own row
 * here, labelled as such, instead of a guessed child of a guessed parent. A run
 * left behind by a deleted parent is dead weight and nothing more - dsh answers
 * `subagent/not-found` for a child it cannot resolve.
 *
 * What the same reader may also sweep is everything a session tree LEAVES
 * BEHIND rather than holds. Exactly one of those follows the session on its own
 * - the `dsh-spill-local` scratch a deleted session left under the temp root -
 * and the rest is opt-in by name: the projection rows of sessions that are
 * already gone; a dead process's workspace-changes scratch and spilled
 * subprocess logs under the OS temp root; this extension's own harness prompt
 * recordings; and, only once no session exists at all, the attachment store. Those rules are written to the upstream packages' EXACT on-disk shapes
 * — `dsh-spill-<6>` holding `session-<12 hex>`, `dsh-workspace-changes-<6>`
 * holding nothing but `objects`/`captures`/`index-<6>`, `dsh-subprocess-<6>`
 * whose log names carry the writer's pid — because a looser pattern reaches
 * into a live process's working set. `dsh-acl-*` and the bare `dsh-<6>` Windows
 * ACL grants appear in no pattern at all, which is how they stay untouched: an
 * ACL lock holds no user content, and deleting one from under its owner corrupts
 * a sandbox rather than a cache. The same no-guessing rule leaves two 0.3 scratch
 * families named but unswept — `dsh-subprocess-launch-<6>` and `dsh-shell-<6>`,
 * each for the reason written at the head of the temp sweep.
 *
 * Pure node, no `vscode` import, so the walk is testable without an editor.
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import type { Dirent } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { countFiles, deletableWithin, directorySize, removeTree, resolvesInside } from './disk.js'
import { isProcessAlive } from './ingest.js'
import { HARNESS_RECORDING_FILENAME } from './snapshot.js'

/** dsh-owned layout inside `$DSH_HOME`, spelled here as a reader, not an owner. */
const SESSIONS_DIR = 'sessions'
const STORAGES_DIR = 'storages'
const PROJECTION_CACHE = 'session_projcache'

/** What a session id may look like on disk: one safe path segment, no traversal. */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/**
 * The committed transcript of one session, as dsh names it: `session.jsonl` or
 * `session.v<N>.jsonl`, the Zstandard encoding adding `.zstd`
 * (`dsh-session-format/src/filename.ts`, `dsh-session-persistence-jsonl/src/format.ts`).
 * Not every `session.*` file is a transcript: `session.lock` is the write lease
 * the backend holds open (`src/lease.ts`) and `session.migration.<token>….tmp`
 * is mid-migration scratch (`src/generation.ts`), so a prefix test counts a
 * one-log session as several retained generations.
 */
const SESSION_LOG = /^session(?:\.v[1-9][0-9]*)?\.jsonl(?:\.zstd)?$/

/**
 * `@deepseek-ai/dsh-spill-local`: a default spill root is `dsh-spill-` plus the
 * 6 characters `mkdtemp` appends, and the sweep descends only into a
 * `session-` directory named by the 12 lowercase hex characters of
 * `sha256(sessionId)`. Both patterns are the EXACT generated shape, so an
 * unrelated `dsh-spill-test-*` fixture or a hand-made `session-backup` beside a
 * shared root is never mistaken for backend scratch.
 */
const SPILL_ROOT = /^dsh-spill-[A-Za-z0-9]{6}$/
const SPILL_SESSION_DIR = /^session-[0-9a-f]{12}$/

/**
 * `@deepseek-ai/dsh-workspace-changes`: one recorder's mkdtemp'd scratch, which
 * holds nothing but the snapshot object store, the whole-file captures, and
 * `mkdtemp`'d scratch indexes. A child of any other shape means something else
 * lives in here, and this module has no claim on it.
 */
const WORKSPACE_CHANGES_DIR = /^dsh-workspace-changes-[A-Za-z0-9]{6}$/
const WORKSPACE_CHANGES_CHILD = /^(?:objects|captures|index-[A-Za-z0-9]{6})$/

/**
 * `@deepseek-ai/dsh-subprocess-local`: the one spill directory a process makes
 * for oversized subprocess output, whose log files are named with the pid that
 * wrote them — the only readable answer to whether that process is still
 * around to read them back.
 */
const SUBPROCESS_DIR = /^dsh-subprocess-[A-Za-z0-9]{6}$/
const SUBPROCESS_LOG = /^dsh-subprocess-(\d+)-/

/** The folder a workspace harness recording must sit in (Copilot keeps its own file there). */
const RECORDING_FOLDER = '.vllm'

/**
 * The store directories under `$DSH_HOME/attachments/v1` (`src/index.ts`), each
 * spelled as `@deepseek-ai/dsh-attachment-local` spells it: `objects` and the
 * `tmp` upload staging (`src/store.ts`), the file-shaped copies and their
 * `file-objects` twins (`src/file-store.ts`), and the offloaded request images
 * (`src/request-image.ts`). A name missing here is a store this janitor leaves
 * behind, and none of these names may borrow another's directory.
 */
const ATTACHMENT_DIRS = ['objects', 'files', 'tmp', 'file-objects', 'request-images'] as const

/** One session directory on disk, with whatever dsh's cache said about it. */
export interface HarnessSessionEntry {
  /** Directory name, which is the session id dsh addresses it by. */
  id: string
  /** Absolute path of the session's own directory. */
  dir: string
  /** Bytes the whole directory occupies; unreadable entries count as nothing. */
  bytes: number
  /** Log files inside it; more than one means retained format generations. */
  logs: string[]
  /** Newest mtime among its files, in epoch ms. */
  modifiedAt: number
  /** Human title from the projection cache. Absent until dsh names it. */
  title?: string
  /** Set when this is a subagent run rather than a session the user opened. */
  subagent?: { label?: string; mode?: string }
  /** dsh's own "never received a prompt" marker. */
  blank?: boolean
  /** Last prompt dsh recorded, epoch ms. */
  lastPromptAt?: number
  /** Completed turns, as the cache counted them. */
  turns?: number
  /** Listed by a workspace row in the sidebar registry. */
  listed: boolean
  /** In the registry-global archive set. */
  archived: boolean
  /** In the registry-global pin set. */
  pinned: boolean
}

/** One project directory under `sessions/`: dsh's normalized cwd. */
export interface HarnessProjectGroup {
  /** The directory name as dsh wrote it (e.g. `--G-my-repo--`). */
  dir: string
  /** Absolute path of the project directory. */
  dirPath: string
  /** Best-effort join to the registry's workspace row; display only. */
  workspacePath?: string
  workspaceTitle?: string
  bytes: number
  sessions: HarnessSessionEntry[]
}

/** The sidebar registry, read for grouping and flags. */
export interface HarnessSessionRegistry {
  /** Parsed into the shape this module understands, and so may write back. */
  usable: boolean
  /** Workspace rows, in the registry's own order. `path` is the folder the row
   *  stands for, resolved through dsh's environment table when the row has none. */
  workspaces: Array<{ id: string; path?: string; title?: string; sessionIds: string[] }>
  archived: string[]
  pinned: string[]
}

/** Everything one harness home holds about its sessions. */
export interface HarnessSessionInventory {
  home: string
  sessionsRoot: string
  projectionCacheDir: string
  registryFile: string
  groups: HarnessProjectGroup[]
  totalBytes: number
  sessionCount: number
  subagentRunCount: number
  /** Registry ids whose session directory is gone. Harmless, and tidyable. */
  dangling: string[]
  /**
   * Projection-cache rows whose session directory is gone — derived data
   * nothing will ever read again, and the last place on disk that still
   * carries the session's title. Deleting one with its session is always safe;
   * deleting one whose session survives costs a title until dsh recomputes it,
   * which is exactly why membership here is decided by the scan and not by a
   * caller's list.
   */
  orphanCaches: Array<{ id: string; file: string; bytes: number }>
  /** Absent when no registry file could be read at all. */
  registry?: HarnessSessionRegistry
  /** Directories that could not be listed at all. */
  unreadable: string[]
}

/** What one delete pass did, told as facts rather than as a promise. */
export interface HarnessSessionDeleteReport {
  removed: Array<{ id: string; bytes: number }>
  freedBytes: number
  /** Projection-cache rows removed along with their sessions. */
  cachesRemoved: number
  /** Spill scratch directories of the removed sessions, found under the temp root. */
  spillsRemoved: number
  /** Refused before touching anything, with the reason. */
  refused: Array<{ id: string; reason: string }>
  /** Paths where a filesystem call failed; the session may still exist. */
  errors: Array<{ path: string; message: string }>
  /** Only when the caller asked for the registry tidy. */
  registry?: { removedIds: string[]; error?: string }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

/** One failure sentence: what a caught filesystem error actually said. */
function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** Parse a JSON file, or nothing at all when it is missing or unreadable. */
function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}

/** One projection row's value, or nothing when that row does not exist. */
function rowRaw(record: Record<string, unknown> | undefined, name: string): unknown {
  return asRecord(asRecord(record?.rows)?.[name])?.val
}

/** One projection row that carries an object, or nothing when it does not. */
function rowValue(record: Record<string, unknown> | undefined, name: string): Record<string, unknown> | undefined {
  return asRecord(rowRaw(record, name))
}

function stringValue(source: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = source?.[key]
  return typeof value === 'string' && value.trim() ? value : undefined
}

function numberValue(source: Record<string, unknown> | undefined, key: string): number | undefined {
  const value = source?.[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * Read dsh's derived projection cache for one session.
 *
 * Every field is optional by design: the cache is derived, a session dsh never
 * opened has no row, and a cache written by an older dsh carries fewer rows. An
 * unreadable row is simply no information, never an error.
 * @param cacheDir dsh's `session_projcache/sessions` directory.
 * @param id The session id.
 */
export function readSessionProjections(
  cacheDir: string,
  id: string,
): Pick<HarnessSessionEntry, 'title' | 'subagent' | 'blank' | 'lastPromptAt' | 'turns'> {
  const parsed = asRecord(readJson(path.join(cacheDir, `${id}.json`)))
  const record = asRecord(parsed?.record)
  // dsh's title row carries a plain string, verified against a live home; a row
  // that wraps its value is read too, and neither shape is required.
  const rawTitle = rowRaw(record, 'title')
  const title = typeof rawTitle === 'string' && rawTitle.trim()
    ? rawTitle
    : stringValue(asRecord(rawTitle), 'title') ?? stringValue(asRecord(rawTitle), 'value')
  const meta = rowValue(record, 'sessionListMetadata')
  const identity = asRecord(rowValue(record, 'subagent')?.identity)
  const stats = rowValue(record, 'sessionStats')
  const out: Pick<HarnessSessionEntry, 'title' | 'subagent' | 'blank' | 'lastPromptAt' | 'turns'> = {}
  if (title) out.title = title
  if (identity) {
    const label = stringValue(identity, 'label')
    const mode = stringValue(identity, 'mode')
    out.subagent = { ...(label ? { label } : {}), ...(mode ? { mode } : {}) }
  }
  const blank = meta?.blank
  if (typeof blank === 'boolean') out.blank = blank
  const lastPromptAt = numberValue(meta, 'lastPromptAt')
  if (lastPromptAt !== undefined) out.lastPromptAt = lastPromptAt
  const turns = numberValue(stats, 'turns')
  if (turns !== undefined) out.turns = turns
  return out
}

/**
 * The folder a workspace row stands for. Since dsh 0.4.0 the row carries no path
 * of its own: it names a `defaultEnvironmentId`, and the directory is a `kind: dir`
 * entry of that environment's `resources` (the `session-environment` row composes
 * it). A row written before that move keeps its path directly, and a home dsh has
 * not migrated yet is read exactly as its bytes say, so the row's own path still
 * wins when it is there. Only the first directory is taken: this module labels a
 * project directory, and the bridge hands dsh one folder per window, so a
 * multi-root environment's remaining folders are display noise here, not a match
 * this module would have missed.
 */
function workspaceFolder(row: Record<string, unknown>, environments: Record<string, unknown> | undefined): string | undefined {
  const direct = stringValue(row, 'path')
  if (direct) return direct
  const environmentId = stringValue(row, 'defaultEnvironmentId')
  const environment = environmentId ? asRecord(environments?.[environmentId]) : undefined
  const resources = Array.isArray(environment?.resources) ? environment.resources : []
  for (const entry of resources) {
    const resource = asRecord(entry)
    if (resource?.kind === 'dir' && typeof resource.path === 'string' && resource.path.trim()) return resource.path
  }
  return undefined
}

/** Read the sidebar registry. `usable: false` means: read-only, never write. */
export function readSessionRegistry(file: string): HarnessSessionRegistry | undefined {
  const parsed = asRecord(readJson(file))
  if (!parsed) return undefined
  const global = asRecord(parsed.global)
  const tables = asRecord(parsed.tables)
  const workspaces = asRecord(tables?.workspaces)
  if (!global || !workspaces) return { usable: false, workspaces: [], archived: [], pinned: [] }
  const environments = asRecord(tables?.environments)
  const rows: HarnessSessionRegistry['workspaces'] = []
  for (const [id, raw] of Object.entries(workspaces)) {
    const row = asRecord(raw)
    if (!row) continue
    const sessionIds = Array.isArray(row.sessionIds)
      ? row.sessionIds.filter((value): value is string => typeof value === 'string')
      : []
    const pathValue = workspaceFolder(row, environments)
    const title = stringValue(row, 'title')
    rows.push({ id, ...(pathValue ? { path: pathValue } : {}), ...(title ? { title } : {}), sessionIds })
  }
  const strings = (key: string): string[] => {
    const value = global[key]
    return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []
  }
  return { usable: true, workspaces: rows, archived: strings('archivedSessionIds'), pinned: strings('pinnedSessionIds') }
}

/**
 * dsh's project directory name is a normalized cwd with every separator folded
 * away, so the join to a registry path compares what survives after all
 * non-alphanumerics are dropped. Display only: a miss shows the raw directory
 * name, and a wrong join can never delete the wrong bytes because deletion
 * always uses the directory path the scan itself produced.
 */
function normalizeForMatch(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '')
}

/**
 * Whether `dir` is a directory this module may recurse into and delete, given
 * `boundary` is the parent it claims. Three answers must all hold: it is a real
 * directory and not a symlink (`lstat`, so a planted link is refused rather than
 * followed); on POSIX it is owned by this user and not writable by group or
 * other, which is what stops another account swapping a child out from under a
 * recursive delete — the same test `dsh-spill-local`'s own sweep applies; and it
 * resolves strictly inside `boundary`, the `disk.ts` reading of containment.
 */
function isTrustedTempDir(dir: string, boundary: string): boolean {
  try {
    const lstat = lstatSync(dir)
    if (lstat.isSymbolicLink() || !lstat.isDirectory()) return false
    if (process.platform !== 'win32' && typeof process.geteuid === 'function') {
      if (lstat.uid !== process.geteuid()) return false
      if ((lstat.mode & 0o022) !== 0) return false
    }
    return deletableWithin(dir, boundary)
  } catch {
    return false
  }
}

/**
 * The cache rows of a home that no session directory answers to. A row is only
 * ever read for a session that exists, so an unmatched one is dead weight — but
 * "unmatched" is decided against what the scan found on disk, never against a
 * caller's list, and a symlink or a name that is not one safe path segment is
 * simply not a row this module may claim.
 */
function scanOrphanCaches(cacheDir: string, seen: ReadonlySet<string>): Array<{ id: string; file: string; bytes: number }> {
  const orphans: Array<{ id: string; file: string; bytes: number }> = []
  let entries: Dirent[]
  try {
    entries = readdirSync(cacheDir, { withFileTypes: true })
  } catch {
    return orphans
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue
    const id = entry.name.slice(0, -'.json'.length)
    if (!SESSION_ID.test(id) || seen.has(id)) continue
    const file = path.join(cacheDir, entry.name)
    try {
      const lstat = lstatSync(file)
      if (lstat.isSymbolicLink() || !lstat.isFile()) continue
      orphans.push({ id, file, bytes: lstat.size })
    } catch {
      // Gone, or not ours to read: either way there is nothing to report.
    }
  }
  return orphans
}

/** One session directory as the picker needs it. Never throws. */
function describeSession(
  dir: string,
  id: string,
  projectionCacheDir: string,
  listed: ReadonlySet<string>,
  archived: ReadonlySet<string>,
  pinned: ReadonlySet<string>,
): HarnessSessionEntry {
  const entry: HarnessSessionEntry = {
    id,
    dir,
    bytes: directorySize(dir),
    logs: [],
    modifiedAt: 0,
    listed: listed.has(id),
    archived: archived.has(id),
    pinned: pinned.has(id),
  }
  let names: string[] = []
  try {
    names = readdirSync(dir)
  } catch {
    // A directory that will not list still shows with the size it gave us.
    return entry
  }
  let newest = 0
  for (const name of names) {
    try {
      const stat = statSync(path.join(dir, name))
      if (!stat.isFile()) continue
      if (SESSION_LOG.test(name)) entry.logs.push(name)
      if (stat.mtimeMs > newest) newest = stat.mtimeMs
    } catch {
      // nobody's bytes, nobody's timestamp
    }
  }
  entry.modifiedAt = newest
  return { ...entry, ...readSessionProjections(projectionCacheDir, id) }
}

/**
 * Walk one harness home: what exists on disk, what dsh called it, and what the
 * sidebar still claims. Never throws for a missing or half-built home: no
 * `sessions` directory simply means no sessions.
 * @param home The harness home (`$DSH_HOME`, `paths.root`).
 */
export function scanHarnessSessions(home: string): HarnessSessionInventory {
  const sessionsRoot = path.join(home, SESSIONS_DIR)
  const projectionCacheDir = path.join(home, STORAGES_DIR, PROJECTION_CACHE, 'sessions')
  const registryFile = path.join(home, STORAGES_DIR, 'workspace.json')
  const registry = readSessionRegistry(registryFile)
  const listed = new Set(registry?.workspaces.flatMap(row => row.sessionIds) ?? [])
  const archived = new Set(registry?.archived ?? [])
  const pinned = new Set(registry?.pinned ?? [])

  const groups: HarnessProjectGroup[] = []
  const unreadable: string[] = []
  let projects: Dirent[]
  try {
    projects = readdirSync(sessionsRoot, { withFileTypes: true })
  } catch (err) {
    projects = []
    // Absent sessions/ is ordinary; any other failure (EPERM/EBUSY/ENOTDIR)
    // makes the scan incomplete so every destructive gate fails closed.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') unreadable.push(sessionsRoot)
  }
  for (const project of projects) {
    if (!project.isDirectory()) continue
    const dirPath = path.join(sessionsRoot, project.name)
    let sessions: HarnessSessionEntry[]
    try {
      sessions = readdirSync(dirPath, { withFileTypes: true })
        .filter(entry => entry.isDirectory() && SESSION_ID.test(entry.name))
        .map(entry => describeSession(path.join(dirPath, entry.name), entry.name, projectionCacheDir, listed, archived, pinned))
    } catch {
      unreadable.push(dirPath)
      continue
    }
    if (sessions.length === 0) continue
    sessions.sort((a, b) => (b.lastPromptAt ?? b.modifiedAt) - (a.lastPromptAt ?? a.modifiedAt))
    groups.push({
      dir: project.name,
      dirPath,
      bytes: sessions.reduce((sum, session) => sum + session.bytes, 0),
      sessions,
    })
  }

  if (registry?.usable) {
    // The registry knows every workspace the user ever opened a session in, so
    // a project directory earns its readable title here. A miss is merely a
    // directory whose workspace row was deleted before its transcripts were.
    const byPath = new Map(
      registry.workspaces.map(row => [normalizeForMatch(row.path ?? row.title ?? ''), row] as const),
    )
    for (const group of groups) {
      const row = byPath.get(normalizeForMatch(group.dir))
      if (row?.path) group.workspacePath = row.path
      if (row?.title) group.workspaceTitle = row.title
    }
  }
  groups.sort((a, b) => b.bytes - a.bytes || a.dir.localeCompare(b.dir))

  const seen = new Set(groups.flatMap(group => group.sessions.map(session => session.id)))
  const claimed = [
    ...(registry?.workspaces.flatMap(row => row.sessionIds) ?? []),
    ...(registry?.archived ?? []),
    ...(registry?.pinned ?? []),
  ]
  const complete = unreadable.length === 0
  return {
    home,
    sessionsRoot,
    projectionCacheDir,
    registryFile,
    groups,
    totalBytes: groups.reduce((sum, group) => sum + group.bytes, 0),
    sessionCount: groups.reduce((sum, group) => sum + group.sessions.length, 0),
    subagentRunCount: groups.reduce((sum, group) => sum + group.sessions.filter(s => s.subagent).length, 0),
    // Never claim an id is dangling or a cache row is orphaned when part of
    // `sessions/` could not be read: an unread directory's sessions still live.
    dangling: complete ? [...new Set(claimed)].filter(id => !seen.has(id)) : [],
    orphanCaches: complete ? scanOrphanCaches(projectionCacheDir, seen) : [],
    ...(registry ? { registry } : {}),
    unreadable,
  }
}

/**
 * Remove whole session directories, and the projection-cache rows only that
 * session's transcript could regenerate them from.
 *
 * Nothing here trusts the caller: an id must be one safe path segment, its
 * directory must sit directly under a project directory under `sessions/`, and
 * it must resolve inside the sessions root - `deletableWithin` compares
 * realpaths because a junction planted at a session directory would otherwise
 * hand a recursive delete whatever it points at. Anything failing that test is
 * reported as refused and never touched.
 * @param home The harness home (`paths.root`).
 * @param ids Session ids to remove.
 * @param options.tidyRegistry Also drop the removed ids from the sidebar
 *   registry. Cosmetic and opt-in: dsh tolerates a listed id whose files are gone.
 * @param options.tempRoot Where the OS keeps the harness's scratch (default
 *   `tmpdir()`), scanned to reclaim the spill directories of the sessions this
 *   pass actually removed. Tests pass a fixture so they never touch the real one.
 *
 * Asynchronous for one reason: the delete waits. This command refuses to run
 * while the harness is alive, so it always runs in the seconds right after a
 * Stop, which is exactly when Windows still holds a transcript open and answers
 * EPERM (`removeTree` in `disk.ts`, whose patience is the fix and whose wait is
 * why nothing here may block the window).
 */
export async function deleteHarnessSessions(
  home: string,
  ids: readonly string[],
  options: { tidyRegistry?: boolean; tempRoot?: string } = {},
): Promise<HarnessSessionDeleteReport> {
  const sessionsRoot = path.join(home, SESSIONS_DIR)
  const projectionCacheDir = path.join(home, STORAGES_DIR, PROJECTION_CACHE, 'sessions')
  const tempRoot = options.tempRoot ?? tmpdir()
  const report: HarnessSessionDeleteReport = {
    removed: [],
    freedBytes: 0,
    cachesRemoved: 0,
    spillsRemoved: 0,
    refused: [],
    errors: [],
  }
  const wanted = [...new Set(ids)]

  // The scan is the resolver: an id the caller invented, or one whose directory
  // sits somewhere other than sessions/<project>/<id>, gets no recursive delete
  // just because a string said so. Keyed as a list so an id appearing under two
  // project folders never leaves a silent twin behind.
  const inventory = scanHarnessSessions(home)
  const found = new Map<string, HarnessSessionEntry[]>()
  for (const group of inventory.groups) {
    for (const session of group.sessions) {
      const bucket = found.get(session.id)
      if (bucket) bucket.push(session)
      else found.set(session.id, [session])
    }
  }
  for (const id of wanted.filter(id => !found.has(id))) {
    report.refused.push({ id, reason: SESSION_ID.test(id) ? 'no session directory on disk' : 'not a session id' })
  }

  for (const id of wanted.filter(id => found.has(id))) {
    const matches = found.get(id) as HarnessSessionEntry[]
    let removedBytes = 0
    let removedCount = 0
    for (const session of matches) {
      if (path.basename(session.dir) !== id || !deletableWithin(session.dir, sessionsRoot)) {
        report.refused.push({ id, reason: 'resolves outside the harness session tree' })
        continue
      }
      try {
        await removeTree(session.dir)
      } catch (err) {
        report.errors.push({ path: session.dir, message: messageOf(err) })
        continue
      }
      removedBytes += session.bytes
      removedCount++
    }
    if (removedCount === 0) continue
    report.removed.push({ id, bytes: removedBytes })
    report.freedBytes += removedBytes
    // Drop shared derived data (projection row and spill dirs) only once every
    // directory for this id is gone: a surviving twin still needs its title.
    if (removedCount < matches.length) continue
    const cacheFile = path.join(projectionCacheDir, `${id}.json`)
    if (deletableWithin(projectionCacheDir, home)) {
      try {
        unlinkSync(cacheFile)
        report.cachesRemoved++
      } catch (err) {
        if ((err as { code?: string }).code !== 'ENOENT') {
          report.errors.push({ path: cacheFile, message: messageOf(err) })
        }
      }
    }
    // Scratch this session spilled under the temp root dies with it, and with
    // nothing else: the roots themselves stay, because a live dsh process may
    // own them.
    removeSessionSpills(tempRoot, id, report)
  }

  if (options.tidyRegistry) {
    // Only what this pass actually took, plus the ids the scan already found
    // dangling. Never `wanted`: an id that was refused, or whose delete failed,
    // still has its files, and dropping it from the sidebar would hide a session
    // the user can still open. The dangling ids go even when `ids` was empty —
    // that is the whole point of asking for a tidy.
    report.registry = tidySessionRegistry(inventory.registryFile, [
      ...report.removed.map(entry => entry.id),
      ...inventory.dangling,
    ])
  }
  return report
}

/**
 * Drop ids from the sidebar registry - workspace listings and the archive and
 * pin sets - and write the file back atomically.
 *
 * Only the id arrays are touched: the parsed object is mutated in place, so
 * `unit`, and every key this module has never heard of, travel out unchanged. A
 * file that is missing, unparseable, or without the tables it should have is
 * left byte-for-byte alone, because dsh tolerates dangling ids and the honest
 * fallback for an unexpected shape is to say so and change nothing.
 * @param registryFile Absolute path of dsh's `storages/workspace.json`.
 * @param ids Ids to remove from the registry.
 */
export function tidySessionRegistry(
  registryFile: string,
  ids: readonly string[],
): { removedIds: string[]; error?: string } {
  const wanted = new Set(ids)
  let raw: string
  try {
    raw = readFileSync(registryFile, 'utf8')
  } catch (err) {
    return { removedIds: [], error: messageOf(err) }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    return { removedIds: [], error: `not readable as JSON (${messageOf(err)})` }
  }
  const registry = asRecord(parsed)
  const global = asRecord(registry?.global)
  const tables = asRecord(registry?.tables)
  const workspaces = asRecord(tables?.workspaces)
  if (!registry || !global || !tables || !workspaces) {
    return { removedIds: [], error: 'unexpected registry shape; nothing was changed' }
  }

  const removed = new Set<string>()
  const drop = (value: unknown): unknown => {
    if (!Array.isArray(value)) return value
    const kept = value.filter(entry => {
      if (typeof entry !== 'string' || !wanted.has(entry)) return true
      removed.add(entry)
      return false
    })
    return kept.length === value.length ? value : kept
  }
  for (const row of Object.values(workspaces)) {
    const entry = asRecord(row)
    if (entry && 'sessionIds' in entry) entry.sessionIds = drop(entry.sessionIds)
  }
  for (const key of ['archivedSessionIds', 'pinnedSessionIds']) {
    if (key in global) global[key] = drop(global[key])
  }
  if (removed.size === 0) return { removedIds: [] }

  // Same directory, unique name, then rename: a crash leaves the old registry
  // readable rather than half a file for dsh to boot against. Re-read before
  // swapping so a concurrent write from another process is never clobbered.
  const temp = `${registryFile}.vllmc-tidy.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  try {
    writeFileSync(temp, `${JSON.stringify(registry, null, 2)}\n`)
    if (readFileSync(registryFile, 'utf8') !== raw) {
      rmSync(temp, { force: true })
      return { removedIds: [], error: 'sidebar registry changed while tidying; nothing was written' }
    }
    renameSync(temp, registryFile)
  } catch (err) {
    try {
      rmSync(temp, { force: true })
    } catch {
      // a leftover temp file is nobody's data
    }
    return { removedIds: [...removed], error: messageOf(err) }
  }
  return { removedIds: [...removed] }
}

/**
 * The spill directory `@deepseek-ai/dsh-spill-local` derives for one session:
 * `session-` plus the first 12 hex characters of `sha256(sessionId)`. Spelled as
 * the backend spells it (`src/store.ts`), because the name this module looks for
 * has to be the name the backend wrote - a hash derived differently here would
 * either miss its own scratch or, worse, match somebody else's.
 * @param sessionId The session the spill belongs to.
 */
export function spillSessionDirName(sessionId: string): string {
  return `session-${createHash('sha256').update(sessionId).digest('hex').slice(0, 12)}`
}

/**
 * Reclaim one removed session's spill scratch under the temp root: the
 * `session-<hash>` directory inside every trusted `dsh-spill-<6>` root. There is
 * usually more than one root, because the backend mkdtemps a fresh default root
 * per process, and one session that spilled across a restart is unremarkable.
 *
 * The root itself is never removed: whichever dsh process opened it may still be
 * writing, and the backend prunes its own empty roots at startup. A directory
 * that fails the trust test is left alone rather than followed, and a removal
 * that fails is reported without aborting the sweep.
 */
function removeSessionSpills(tempRoot: string, id: string, report: HarnessSessionDeleteReport): void {
  const target = spillSessionDirName(id)
  let roots: Dirent[]
  try {
    roots = readdirSync(tempRoot, { withFileTypes: true })
  } catch {
    return // nothing to reclaim from
  }
  for (const entry of roots) {
    if (!entry.isDirectory() || !SPILL_ROOT.test(entry.name)) continue
    const root = path.join(tempRoot, entry.name)
    if (!isTrustedTempDir(root, tempRoot)) continue
    const dir = path.join(root, target)
    if (!isTrustedTempDir(dir, root)) continue // this session never spilled here
    try {
      const bytes = directorySize(dir)
      rmSync(dir, { recursive: true, force: true })
      report.spillsRemoved++
      report.freedBytes += bytes
    } catch (err) {
      report.errors.push({ path: dir, message: messageOf(err) })
    }
  }
}

/** What one orphan-cache purge took off the disk. */
export interface HarnessCachePurgeReport {
  removed: number
  freedBytes: number
  errors: Array<{ path: string; message: string }>
}

/**
 * Delete the projection-cache rows whose session directories are gone.
 *
 * The list comes from a fresh scan, never from a caller's stale inventory: a row
 * is only dead once no session directory answers to it NOW, and the one promise
 * this cache makes - recompute it and the title comes back - stops holding the
 * moment a row is deleted out from under a live session. Every row is re-checked
 * as a regular file that really resolves inside the cache directory before the
 * unlink, so a symlink planted there is reported and left alone.
 * @param home The harness home (`paths.root`).
 */
export function purgeOrphanSessionCaches(home: string): HarnessCachePurgeReport {
  const inventory = scanHarnessSessions(home)
  const report: HarnessCachePurgeReport = { removed: 0, freedBytes: 0, errors: [] }
  for (const orphan of inventory.orphanCaches) {
    try {
      const lstat = lstatSync(orphan.file)
      if (lstat.isSymbolicLink() || !lstat.isFile()) {
        report.errors.push({ path: orphan.file, message: 'not a regular file; left alone' })
        continue
      }
      if (!resolvesInside(orphan.file, inventory.projectionCacheDir)) {
        report.errors.push({ path: orphan.file, message: 'resolves outside the projection cache; left alone' })
        continue
      }
      unlinkSync(orphan.file)
      report.removed++
      report.freedBytes += lstat.size
    } catch (err) {
      report.errors.push({ path: orphan.file, message: messageOf(err) })
    }
  }
  return report
}

/** One directory the temp-root sweep may reclaim, with what it holds. */
export interface HarnessTempEntry {
  path: string
  name: string
  bytes: number
}

/**
 * What one scan of the OS temp root found that the harness left behind.
 *
 * Named things only, and never a family this module has no business touching:
 * `dsh-acl-*` (the Windows ACL locks and the bundled ACL skill - zero
 * user content, and deleting a lock from under its owner corrupts a sandbox, not
 * a cache) and the bare `dsh-<6>` grants mkdtemp leaves for live Windows temp
 * ACLs. Two more scratch families stay out of every pattern here, both because
 * nothing on disk proves their owner is gone - and neither one exists on
 * Windows. `dsh-subprocess-launch-<6>` (`dsh-subprocess-local/src/runner-protocol.ts`)
 * holds the Linux runner's `launch-request.json`, which a bootstrap that has not
 * started yet reads, and dsh removes it only in the spawn that made it;
 * `dsh-subprocess-local/src/shell-activity.ts` mkdtemps `dsh-shell-<6>` for one
 * interactive bash or zsh terminal, whose `state` file names the shell's pid only
 * after that shell first reaches a prompt - no `state`, no proof. Their crash
 * residue waits for the OS temp cleaner, which is the honest price of never
 * deleting on an assumption.
 */
export interface HarnessTempInventory {
  tempRoot: string
  /** A workspace-change recorder's scratch, whose session is gone. */
  workspaceChanges: HarnessTempEntry[]
  /** Spilled subprocess logs of processes that no longer exist. */
  subprocessLogs: HarnessTempEntry[]
  /** Spill directories no session of this home owns any more. */
  orphanSpills: HarnessTempEntry[]
  totalBytes: number
  totalCount: number
}

/** What one temp-root clean did. */
export interface HarnessTempCleanReport {
  removed: HarnessTempEntry[]
  freedBytes: number
  /** Still on disk because it stopped qualifying between the scan and the delete. */
  skipped: Array<{ path: string; reason: string }>
  errors: Array<{ path: string; message: string }>
}

/**
 * Whether `dir` is a workspace-changes scratch: the recorder's mkdtemp'd name
 * and, structurally, nothing inside but its own object store, whole-file
 * captures and scratch indexes. The shape is the point - a directory of that
 * name holding anything else has been borrowed for something this module knows
 * nothing about, and a recursive delete would take it with the scratch.
 */
function isWorkspaceChangesScratch(dir: string): boolean {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return false
  }
  return names.length > 0 && names.every(name => WORKSPACE_CHANGES_CHILD.test(name))
}

/**
 * Whether `dir` is the spill directory of a subprocess that is gone. NON-EMPTY
 * first: the empty singleton belongs to a live process that made it and has not
 * spilled yet, its removal degrades that process's collector, and it holds no
 * bytes worth taking anyway. Then every entry must be a regular file whose name
 * carries a pid that no longer exists - one unexpected child, or one live pid,
 * and the whole directory stays, because these logs are read back by whoever is
 * still waiting on them.
 */
function isDeadSubprocessSpill(dir: string, isPidAlive: (pid: number) => boolean): boolean {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return false
  }
  if (names.length === 0) return false
  for (const name of names) {
    const writtenBy = SUBPROCESS_LOG.exec(name)
    if (!writtenBy) return false
    try {
      const lstat = lstatSync(path.join(dir, name))
      if (lstat.isSymbolicLink() || !lstat.isFile()) return false
    } catch {
      return false
    }
    if (isPidAlive(Number(writtenBy[1]))) return false
  }
  return true
}

/**
 * Read the OS temp root for harness scratch nobody will read again. Opt-in and
 * read-only: it answers, it does not delete.
 *
 * Three families, each matching the exact mkdtemp name the upstream package
 * generates: `dsh-subprocess-<6>` proves a dead pid per log file,
 * `dsh-spill-<6>` scopes orphaned session hashes against surviving sessions of
 * this home (failing closed when any session folder is unreadable), and
 * `dsh-workspace-changes-<6>` carries no pid and relies on the harness being
 * stopped in every editor (enforced by structural shape plus the opt-in modal).
 * A temp root that will not list simply holds nothing.
 * @param home The harness home whose surviving sessions own spill directories.
 * @param tempRoot The directory to scan; the OS temp root unless a test says otherwise.
 * @param options.isPidAlive The liveness probe, replaceable so a test never
 *   depends on which pids the host happens to be handing out.
 */
export function scanHarnessTemp(
  home: string,
  tempRoot: string = tmpdir(),
  options: { isPidAlive?: (pid: number) => boolean } = {},
): HarnessTempInventory {
  const isPidAlive = options.isPidAlive ?? isProcessAlive
  // A spill is only orphaned when the ENTIRE session tree was listed and none
  // of its surviving sessions own that hash: fail closed on an incomplete scan.
  const sessions = scanHarnessSessions(home)
  const sessionsComplete = sessions.unreadable.length === 0
  const survivingSpills = new Set(
    sessions.groups.flatMap(group => group.sessions.map(session => spillSessionDirName(session.id))),
  )
  const workspaceChanges: HarnessTempEntry[] = []
  const subprocessLogs: HarnessTempEntry[] = []
  const orphanSpills: HarnessTempEntry[] = []
  let entries: Dirent[]
  try {
    entries = readdirSync(tempRoot, { withFileTypes: true })
  } catch {
    entries = []
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const dir = path.join(tempRoot, entry.name)
    if (WORKSPACE_CHANGES_DIR.test(entry.name)) {
      if (isTrustedTempDir(dir, tempRoot) && isWorkspaceChangesScratch(dir)) {
        workspaceChanges.push({ path: dir, name: entry.name, bytes: directorySize(dir) })
      }
      continue
    }
    if (SUBPROCESS_DIR.test(entry.name)) {
      if (isTrustedTempDir(dir, tempRoot) && isDeadSubprocessSpill(dir, isPidAlive)) {
        subprocessLogs.push({ path: dir, name: entry.name, bytes: directorySize(dir) })
      }
      continue
    }
    if (!sessionsComplete || !SPILL_ROOT.test(entry.name) || !isTrustedTempDir(dir, tempRoot)) continue
    let children: Dirent[]
    try {
      children = readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const child of children) {
      if (!child.isDirectory() || !SPILL_SESSION_DIR.test(child.name)) continue
      if (survivingSpills.has(child.name)) continue
      const sessionDir = path.join(dir, child.name)
      if (!isTrustedTempDir(sessionDir, dir)) continue
      orphanSpills.push({ path: sessionDir, name: child.name, bytes: directorySize(sessionDir) })
    }
  }
  const all = [...workspaceChanges, ...subprocessLogs, ...orphanSpills]
  return {
    tempRoot,
    workspaceChanges,
    subprocessLogs,
    orphanSpills,
    totalBytes: all.reduce((sum, entry) => sum + entry.bytes, 0),
    totalCount: all.length,
  }
}

/** One directory a temp clean will attempt, and the parent it must stay inside. */
interface TempDeleteTarget {
  entry: HarnessTempEntry
  /** The boundary `deletableWithin` measures against. */
  boundary: string
  /** An orphan spill's own root, which has to be trusted before its child goes. */
  parent?: string
}

/**
 * Delete what `scanHarnessTemp` just found - a fresh scan, never a list handed
 * in - and re-verify each directory immediately before its recursive delete:
 * what qualified a moment ago may have been replaced by something else in the
 * meantime, and this is the one place a wrong answer costs bytes nobody can get
 * back. `dsh-spill-<6>` roots are never themselves deleted; only the
 * `session-<hash>` directories inside them are.
 * @param home The harness home whose surviving sessions own spill directories.
 * @param tempRoot The directory to clean; the OS temp root unless a test says otherwise.
 * @param options.isPidAlive The liveness probe, replaceable so a test never depends on live pids.
 */
export function cleanHarnessTemp(
  home: string,
  tempRoot: string = tmpdir(),
  options: { isPidAlive?: (pid: number) => boolean } = {},
): HarnessTempCleanReport {
  const inventory = scanHarnessTemp(home, tempRoot, options)
  const report: HarnessTempCleanReport = { removed: [], freedBytes: 0, skipped: [], errors: [] }
  const targets: TempDeleteTarget[] = [
    ...inventory.workspaceChanges.map(entry => ({ entry, boundary: tempRoot })),
    ...inventory.subprocessLogs.map(entry => ({ entry, boundary: tempRoot })),
    ...inventory.orphanSpills.map(entry => ({
      entry,
      boundary: path.dirname(entry.path),
      parent: path.dirname(entry.path),
    })),
  ]
  for (const target of targets) {
    const { entry } = target
    if (target.parent !== undefined && !isTrustedTempDir(target.parent, tempRoot)) {
      report.skipped.push({ path: entry.path, reason: 'spill root is not a trusted directory; left alone' })
      continue
    }
    if (!isTrustedTempDir(entry.path, target.boundary)) {
      report.skipped.push({ path: entry.path, reason: 'no longer a trusted directory inside its boundary' })
      continue
    }
    try {
      rmSync(entry.path, { recursive: true, force: true })
      report.removed.push(entry)
      report.freedBytes += entry.bytes
    } catch (err) {
      report.errors.push({ path: entry.path, message: messageOf(err) })
    }
  }
  return report
}

/** What the harness's own prompt recordings amount to. */
export interface HarnessRecordingInventory {
  /** This workspace's recording, when one was named and it is a real file. */
  workspaceFile?: { path: string; bytes: number; locked: boolean }
  totalBytes: number
  totalCount: number
}

/** What one recording delete did. */
export interface HarnessRecordingDeleteReport {
  removed: Array<{ path: string; bytes: number }>
  freedBytes: number
  /** Left exactly where they were, with the reason. */
  refused: Array<{ path: string; reason: string }>
  errors: Array<{ path: string; message: string }>
}

/**
 * Read the HARNESS prompt recording: this workspace's
 * `.vllm/dsh-system-messages.json`.
 *
 * Harness files only, and strictly by name. Copilot keeps its OWN recording in
 * the very same `.vllm` folder as `system-messages.json`, and the two interfaces
 * never borrow each other's data: the filename must be the harness one AND the
 * folder must be `.vllm`, so a path the caller hands over that names anything
 * else is simply not in this inventory - not now, and not after a delete either.
 * @param workspaceRecordingFile This workspace's recording path, if one was ever named.
 */
export function scanHarnessRecordings(workspaceRecordingFile?: string): HarnessRecordingInventory {
  const inventory: HarnessRecordingInventory = { totalBytes: 0, totalCount: 0 }
  if (
    workspaceRecordingFile
    && path.basename(workspaceRecordingFile) === HARNESS_RECORDING_FILENAME
    && path.basename(path.dirname(workspaceRecordingFile)) === RECORDING_FOLDER
  ) {
    try {
      const lstat = lstatSync(workspaceRecordingFile)
      if (!lstat.isSymbolicLink() && lstat.isFile()) {
        inventory.workspaceFile = {
          path: workspaceRecordingFile,
          bytes: lstat.size,
          // Capture lock convention (`dsh/plugin/capture.js`): dotted sibling beside target.
          locked: existsSync(path.join(path.dirname(workspaceRecordingFile), `.${path.basename(workspaceRecordingFile)}.lock`)),
        }
        inventory.totalBytes = lstat.size
        inventory.totalCount = 1
      }
    } catch {
      // Absent is the normal case: recording was never turned on in this folder.
    }
  }
  return inventory
}

/** Unlink one recording - never truncate it, the user may have it open. */
function unlinkRecording(file: string, report: HarnessRecordingDeleteReport): void {
  try {
    const lstat = lstatSync(file)
    if (lstat.isSymbolicLink() || !lstat.isFile()) {
      report.errors.push({ path: file, message: 'not a regular file; left alone' })
      return
    }
    unlinkSync(file)
    report.removed.push({ path: file, bytes: lstat.size })
    report.freedBytes += lstat.size
  } catch (err) {
    report.errors.push({ path: file, message: messageOf(err) })
  }
}

/**
 * Delete the harness's prompt recording, re-scanned here rather than trusted
 * from a caller's inventory.
 *
 * A recording whose capture lock file exists is REFUSED: another dsh process may
 * be mid-write, its queue holds records not yet committed, and the file is the
 * user's own evidence of what the harness actually sent. Nothing here steals a
 * lock or deletes under one - removing the stale lock is a human decision, and
 * the refusal says so.
 * @param workspaceRecordingFile This workspace's recording path, if one was ever named.
 */
export function deleteHarnessRecordings(workspaceRecordingFile?: string): HarnessRecordingDeleteReport {
  const inventory = scanHarnessRecordings(workspaceRecordingFile)
  const report: HarnessRecordingDeleteReport = { removed: [], freedBytes: 0, refused: [], errors: [] }
  const workspaceFile = inventory.workspaceFile
  if (workspaceFile) {
    if (workspaceFile.locked) {
      report.refused.push({
        path: workspaceFile.path,
        reason: 'capture lock file exists (another harness process may be writing; remove the lock file first if no harness is running)',
      })
    } else {
      unlinkRecording(workspaceFile.path, report)
    }
  }
  return report
}

/** What the local attachment store holds, and where. */
export interface HarnessAttachmentInventory {
  fileCount: number
  bytes: number
  /** The store directories that exist and qualify for a sweep. */
  dirs: string[]
}

/** What one attachment sweep did. */
export interface HarnessAttachmentDeleteReport {
  freedBytes: number
  removedDirs: string[]
  /** Set when the sweep declined to touch anything, with the reason. */
  refusedReason?: string
  errors: Array<{ path: string; message: string }>
}

/**
 * The attachment store inside the harness home: content-addressed blocks, the
 * file-shaped copies and their object twins, the offloaded request images, the
 * staging directory uploads pass through, and the derived cache. All of it
 * private to this home; none of it addressable once the home holds no sessions
 * at all.
 */
function attachmentDirs(home: string): string[] {
  const v1 = path.join(home, 'attachments', 'v1')
  return [...ATTACHMENT_DIRS.map(name => path.join(v1, name)), path.join(home, 'cache', 'attachments')]
}

/**
 * Size the attachment store: how many files and bytes a home holds, and which of
 * its store directories are actually there to be swept. Read-only, so the
 * UI can say what a cleanup would cost before anyone agrees to it.
 * @param home The harness home (`paths.root`).
 */
export function scanHarnessAttachments(home: string): HarnessAttachmentInventory {
  const inventory: HarnessAttachmentInventory = { fileCount: 0, bytes: 0, dirs: [] }
  for (const dir of attachmentDirs(home)) {
    if (!isTrustedTempDir(dir, home)) continue
    inventory.dirs.push(dir)
    const counted = countFiles(dir)
    if (counted) {
      inventory.fileCount += counted.files
      inventory.bytes += counted.bytes
    }
  }
  return inventory
}

/**
 * Delete the attachment store - and only when nothing can still reference it.
 *
 * The gate is not cosmetic: attachments are content-addressed and shared, and a
 * transcript keeps referencing a block by hash with no reference count to ask.
 * So a home that still holds ANY session, however old, gets a refusal and not
 * one byte removed; the store goes only with the last session in it, which is
 * what makes this safe to offer beside a session cleanup rather than instead of
 * one.
 * @param home The harness home (`paths.root`).
 */
export function deleteHarnessAttachments(home: string): HarnessAttachmentDeleteReport {
  const sessions = scanHarnessSessions(home)
  if (sessions.unreadable.length > 0) {
    return {
      freedBytes: 0,
      removedDirs: [],
      refusedReason: `${sessions.unreadable.length} session folder(s) could not be read; refusing to sweep attachments`,
      errors: [],
    }
  }
  if (sessions.sessionCount > 0) {
    return {
      freedBytes: 0,
      removedDirs: [],
      refusedReason: `${sessions.sessionCount} session(s) still exist and may reference these attachments`,
      errors: [],
    }
  }
  const report: HarnessAttachmentDeleteReport = { freedBytes: 0, removedDirs: [], errors: [] }
  let untrusted = 0
  for (const dir of attachmentDirs(home)) {
    if (!existsSync(dir)) continue
    if (!isTrustedTempDir(dir, home)) {
      untrusted++
      report.errors.push({ path: dir, message: 'not a trusted directory inside the harness home; left alone' })
      continue
    }
    const bytes = directorySize(dir)
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch (err) {
      report.errors.push({ path: dir, message: messageOf(err) })
      continue
    }
    report.freedBytes += bytes
    report.removedDirs.push(dir)
  }
  if (report.removedDirs.length === 0 && untrusted > 0) {
    report.refusedReason = `${untrusted} attachment dir(s) failed trust checks; left alone`
  }
  return report
}
