/**
 * Outbox ingestion: move completed harness requests from the adapter's outbox
 * into the usage ledger (`state/externalUsage.ts` does the accounting).
 *
 * Durability rule: a record file is deleted only AFTER the ledger has
 * acknowledged it. If the harness or the extension dies in between, the same
 * `recordId` is replayed and reported as a duplicate, so the worst case is a
 * redundant call, never a lost or double-counted request.
 *
 * Records are validated here even though the ledger re-checks them: the writer
 * is another PROCESS (the adapter inside dsh), and an id the ledger answers
 * `rejected` for is a SETTLED id, meaning its file gets deleted. Anything we
 * can tell is poison must be quarantined here, not mailed for deletion.
 *
 * Nothing here imports `vscode`, so the whole thing is testable in plain node.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import path from 'node:path'
import type { ExternalRequestOutcome, ExternalRequestRecord } from '../../core/index.js'

/**
 * The floor mirrors the core's own accountability check (core/usage/ingest.ts
 * toRequest): non-empty urls, finite non-negative counters, a positive
 * timestamp. A record below this floor would come back `rejected`, and
 * rejected ids are settled, meaning the queue file gets DELETED.
 */
function isRecord(value: unknown): value is ExternalRequestRecord {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  if (typeof v.recordId !== 'string' || v.recordId.length === 0) return false
  const r = v.request
  if (typeof r !== 'object' || r === null) return false
  const req = r as Record<string, unknown>
  const counter = (key: string): boolean => typeof req[key] !== 'number' || (Number.isFinite(req[key] as number) && (req[key] as number) >= 0)
  return (
    typeof req.serverUrl === 'string' &&
    req.serverUrl.length > 0 &&
    typeof req.modelId === 'string' &&
    req.modelId.length > 0 &&
    typeof req.timestamp === 'number' &&
    Number.isFinite(req.timestamp) &&
    req.timestamp > 0 &&
    typeof req.promptTokens === 'number' &&
    typeof req.completionTokens === 'number' &&
    counter('promptTokens') &&
    counter('completionTokens') &&
    counter('totalTokens')
  )
}

/** Validate one outbox file's payload before it is handed over. */
function parseOutboxRecord(raw: unknown): ExternalRequestRecord | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const v = raw as Record<string, unknown>
  // A record that finished before a reset must not be folded in after it, and
  // the ledger compares `recordedAt` against the barrier. `now` is the one
  // value that guarantees the wrong answer: a record whose writer omitted the
  // field would always look fresher than every barrier, so it pays out tokens
  // the user already cleared. Its own request timestamp is the truth the writer
  // had, so that is what stands in; `now` remains only for a record that
  // carries neither, which `isRecord` rejects below anyway.
  const stamp = (v.lastRequest as Record<string, unknown> | undefined)?.timestamp
  const fallback = typeof stamp === 'number' && Number.isFinite(stamp) && stamp > 0 ? new Date(stamp).toISOString() : new Date().toISOString()
  const candidate = {
    recordId: typeof v.recordId === 'string' ? v.recordId : '',
    recordedAt: typeof v.recordedAt === 'string' && v.recordedAt.length > 0 ? v.recordedAt : fallback,
    request: v.lastRequest,
  }
  return isRecord(candidate) ? candidate : undefined
}

export interface IngestLog {
  info(message: string): void
  warn(message: string): void
}

export interface IngestOutcome {
  accepted: number
  duplicate: number
  preReset: number
  /** Unparseable or structurally invalid files, moved aside for inspection. */
  malformed: number
  /** Records left in place because the ledger rejected or dropped the batch. */
  deferred: number
  /** Records the owner refused for good; deleted after one warning. */
  rejected: number
}

const BATCH_SIZE = 50

export function emptyOutcome(): IngestOutcome {
  return { accepted: 0, duplicate: 0, preReset: 0, malformed: 0, deferred: 0, rejected: 0 }
}

interface Pending {
  /** The path this pass owns: the claimed file, or the original when claiming failed. */
  file: string
  /** The original `.json` path, to hand a deferred record back by rename. */
  original: string
  record?: ExternalRequestRecord
  problem?: string
}

/**
 * Claimed file names look like `<original>.<pid>.claimed`. The suffix ends in
 * `.claimed`, never `.json`, so no window's scan ever reads a record another
 * window is mid-handoff on, and the pid tells the next pass whose claim it
 * was: live windows still work on theirs, dead windows abandoned theirs.
 */
const CLAIMED = /^(.*)\.(\d+)\.claimed$/

/**
 * Signal 0 probes existence without touching the process; EPERM means the pid
 * exists but belongs to someone else, which is still alive. Lives here rather
 * than in `supervisor.ts` because that module already imports this one for
 * `drainActiveRequests` — a value import back would close a circular edge (the
 * no-circular law in `.dependency-cruiser.cjs`).
 */
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * Rename the abandoned claims of dead windows back into the pool. A file
 * claimed by a process that no longer exists can never be settled by that
 * process, and leaving it alone hides the record from every later pass (those
 * scan `.json` only) - the user's tokens would go permanently unpaid.
 *
 * @returns whether anything was recovered (the caller rescans to catch it).
 */
function reclaimAbandoned(outboxDir: string, names: string[]): boolean {
  let recovered = false
  for (const name of names) {
    const m = CLAIMED.exec(name)
    if (!m) continue
    const pid = Number(m[2])
    if (isProcessAlive(pid)) continue
    try {
      renameSync(path.join(outboxDir, name), path.join(outboxDir, m[1]))
      recovered = true
    } catch {
      /* lost the race with another window's sweep: either outcome is fine */
    }
  }
  return recovered
}

/**
 * Read candidate files (`.tmp` leftovers from a crashed write are ignored),
 * CLAIMING each by atomic rename first: every window of this installation polls
 * the same outbox, and whoever wins the rename owns the record for this pass —
 * the loser's rename hits ENOENT and it moves on.
 *
 * A claim that fails for any other reason (Windows answers `EPERM` while the
 * writer still holds the file open) is transient, not corrupt: the file never
 * left the pool, so it stays there for the next pass. Reporting it as a problem
 * would quarantine a good record, leaving the user's tokens unpaid with no
 * diagnostic pointing at why.
 */
function readPending(outboxDir: string, log: IngestLog): Pending[] {
  let names: string[]
  try {
    names = readdirSync(outboxDir)
  } catch {
    return [] // no outbox yet = nothing ingested, not an error
  }
  // A crashed window's claims come back first; rescan so the recovered
  // records ride THIS pass, not the one after the next timer fires.
  if (reclaimAbandoned(outboxDir, names)) {
    try {
      names = readdirSync(outboxDir)
    } catch {
      return []
    }
  }
  const pending: Pending[] = []
  for (const name of names.filter((n) => n.endsWith('.json'))) {
    const original = path.join(outboxDir, name)
    const file = `${original}.${process.pid}.claimed`
    try {
      renameSync(original, file)
    } catch (err) {
      // ENOENT is the loss of the claim race (another window owns that record);
      // anything else is a transient denial, said once and retried next pass.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        log.warn(`outbox record is not claimable yet, retrying next pass (${name}): ${(err as Error).message}`)
      }
      continue
    }
    let text: string
    try {
      text = readFileSync(file, 'utf8')
    } catch (err) {
      // Vanishing between claim and read means an outside hand cleared the
      // outbox (the supervisor's ghost sweep, say). Anything else is worth a
      // line in the log.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') pending.push({ file, original, problem: `read failed: ${(err as Error).message}` })
      continue
    }
    try {
      const record = parseOutboxRecord(JSON.parse(text))
      if (record) pending.push({ file, original, record })
      else pending.push({ file, original, problem: 'record is missing recordId or required counters' })
    } catch (err) {
      pending.push({ file, original, problem: `not valid JSON: ${(err as Error).message}` })
    }
  }
  // Oldest first, so a backlog drains in request order.
  return pending.sort((a, b) => (a.record?.recordedAt ?? '').localeCompare(b.record?.recordedAt ?? ''))
}

/**
 * Park an unreadable record in `quarantineDir` instead of deleting it: a record
 * we cannot parse is evidence about a bug, and silently dropping it would also
 * silently drop the user's tokens. A quarantine that will not take the file
 * hands the claim back, because a `.claimed` name is invisible to every later
 * scan and the record would sit there until this window exits.
 */
function quarantine(item: Pending, quarantineDir: string, reason: string, log: IngestLog): void {
  try {
    mkdirSync(quarantineDir, { recursive: true })
    // Quarantine holds evidence and a rename silently replaces on Windows, so a
    // collision gets a suffix and the artifact keeps the name the harness wrote.
    const name = path.basename(item.file).replace(CLAIMED, '$1')
    let target = path.join(quarantineDir, name)
    for (let i = 0; existsSync(target); i++) {
      target = path.join(quarantineDir, `${name.replace(/\.json$/, '')}.${Date.now()}-${i}.rejected`)
    }
    renameSync(item.file, target)
    log.warn(`outbox record quarantined (${reason}): ${name}`)
  } catch (err) {
    // Leave the file alone rather than lose it; it will be retried next pass,
    // under the name the harness wrote, not this pass's claim scratch name.
    log.warn(`could not quarantine ${path.basename(item.original)} (${reason}): ${(err as Error).message}`)
    releaseClaim(item, log)
  }
}

/**
 * Hand an unsettled claim back: rename the claimed file to its original
 * `.json` name so any window's next pass may pick it up again. An unsettled
 * record is never settled evidence; keeping it claimed is how a deferred
 * record silently vanishes from every later scan.
 */
function releaseClaim(item: Pending, log: IngestLog): void {
  if (item.file === item.original) return // never claimed: it never left the pool
  try {
    renameSync(item.file, item.original)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      log.warn(`could not release claim on ${path.basename(item.original)} for retry: ${(err as Error).message}`)
    }
  }
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

/**
 * One ingestion pass. Returns counters for the status bar and the boot rail.
 * A batch whose handoff threw leaves its files in place for the next pass: a
 * transient failure is a reason to wait, not a reason to discard.
 *
 * @param record the ledger's own handoff (`recordExternalRequests`). Every id
 * it names in accepted/duplicate/preReset/rejected is settled and its file
 * deleted; an id it does not mention stays queued.
 */
export async function ingestOutbox(
  opts: {
    outboxDir: string
    quarantineDir: string
    record: (records: readonly ExternalRequestRecord[]) => Promise<ExternalRequestOutcome>
    log?: IngestLog
  },
): Promise<IngestOutcome> {
  const log = opts.log ?? { info() {}, warn() {} }
  const outcome = emptyOutcome()
  const pending = readPending(opts.outboxDir, log)
  if (pending.length === 0) return outcome

  for (const item of pending) {
    if (item.problem) {
      quarantine(item, opts.quarantineDir, item.problem, log)
      outcome.malformed++
    }
  }

  const valid = pending.filter((p): p is Pending & { record: ExternalRequestRecord } => p.record !== undefined)
  if (valid.length === 0) return outcome

  for (const batch of chunk(valid, BATCH_SIZE)) {
    let result: ExternalRequestOutcome
    try {
      result = await opts.record(batch.map((b) => b.record))
    } catch (err) {
      log.warn(`ledger handoff failed, keeping ${batch.length} record(s) for retry: ${(err as Error).message}`)
      outcome.deferred += batch.length
      for (const item of batch) releaseClaim(item, log)
      continue
    }
    const settled = new Set([...result.accepted, ...result.duplicate, ...result.preReset, ...result.rejected])
    outcome.accepted += result.accepted.length
    outcome.duplicate += result.duplicate.length
    outcome.preReset += result.preReset.length
    outcome.rejected += result.rejected.length
    if (result.rejected.length) {
      log.warn(`ledger refused ${result.rejected.length} usage record(s) as unaccountable: ${result.rejected.join(', ')}`)
    }
    for (const item of batch) {
      if (!settled.has(item.record.recordId)) {
        // The owner did not account for this id: keep it, do not guess.
        outcome.deferred++
        releaseClaim(item, log)
        continue
      }
      try {
        rmSync(item.file, { force: true })
      } catch (err) {
        // The ledger has already paid for this id, so a second delivery is
        // harmless: put the file back so a later pass redelivers and dedups
        // rather than stranding it under this window's claim.
        releaseClaim(item, log)
        log.warn(`record acknowledged but not deleted (will dedup next pass): ${(err as Error).message}`)
      }
    }
  }
  return outcome
}

/**
 * Count in-flight markers for the drain decision. Unreadable marker files
 * count as active: a restart that waits one extra beat is cheap, a restart
 * that truncates a live request is not.
 */
export function countActiveRequests(activeDir: string): number {
  try {
    return readdirSync(activeDir).filter((n) => n.endsWith('.json')).length
  } catch {
    return 0
  }
}

/**
 * Wait for in-flight harness requests to finish, up to `timeoutMs`. Returns
 * whether the queue actually drained; the caller decides whether to restart
 * anyway, and must say so out loud rather than truncating turns in silence.
 */
export async function drainActiveRequests(
  activeDir: string,
  timeoutMs: number,
  opts: { intervalMs?: number; onProgress?(remaining: number): void } = {},
): Promise<{ drained: boolean; remaining: number }> {
  const interval = opts.intervalMs ?? 500
  const deadline = Date.now() + Math.max(0, timeoutMs)
  for (;;) {
    const remaining = countActiveRequests(activeDir)
    if (remaining === 0) return { drained: true, remaining: 0 }
    opts.onProgress?.(remaining)
    if (Date.now() >= deadline) return { drained: false, remaining }
    await new Promise((resolve) => setTimeout(resolve, interval))
  }
}
