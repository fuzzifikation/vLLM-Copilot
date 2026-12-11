/**
 * Disk arithmetic and realpath containment for the harness janitor, uninstall
 * report, and privacy data map. No `vscode`, and every walk uses `lstat` (never
 * following symlinks); an unreadable entry counts as nothing, and a missing
 * directory has no files and zero bytes.
 */
import { lstatSync, readdirSync, rmSync, realpathSync } from 'node:fs'
import path from 'node:path'

/**
 * Count regular files and bytes below `dir`, or `undefined` when `dir` is
 * absent or not a real directory. Uses `lstat` so symlinks/junctions are never
 * followed; `skipDirs` lets callers skip package trees (e.g. `runtime`/`node_modules`).
 */
export function countFiles(dir: string, skipDirs?: ReadonlySet<string>): { files: number; bytes: number } | undefined {
  try {
    if (!lstatSync(dir).isDirectory()) return undefined
  } catch {
    return undefined
  }
  let files = 0
  let bytes = 0
  const stack = [dir]
  while (stack.length > 0) {
    const current = stack.pop() as string
    let entries
    try {
      entries = readdirSync(current, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (skipDirs?.has(entry.name)) continue
      const full = path.join(current, entry.name)
      try {
        const stat = lstatSync(full)
        if (stat.isDirectory()) stack.push(full)
        else if (stat.isFile()) {
          files++
          bytes += stat.size
        }
      } catch {
        // unreadable entries are nobody's bytes
      }
    }
  }
  return { files, bytes }
}

export function directorySize(dir: string): number {
  return countFiles(dir)?.bytes ?? 0
}

/** One-decimal human sizing for reports and confirmation modals. */
export function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return unit === 0 ? `${bytes} B` : `${value.toFixed(1)} ${units[unit]}`
}

/**
 * Whether `target` (file or directory) resolves strictly inside `boundary` once
 * symlinks and junctions are followed, never the boundary itself. Case folding
 * is a Windows-only courtesy: NTFS answers a wrong-case path with the same
 * entry, whereas on a case-sensitive filesystem `Dsh-home` is a different
 * sibling and realpath must be compared byte-exact.
 */
export function resolvesInside(target: string, boundary: string): boolean {
  try {
    const foldCase = process.platform === 'win32'
    const norm = (p: string): string => {
      const trimmed = p.replace(/[\\/]+$/, '')
      return foldCase ? trimmed.toLowerCase() : trimmed
    }
    const real = norm(realpathSync(target))
    const root = norm(realpathSync(boundary))
    return real !== root && real.startsWith(root + path.sep)
  } catch {
    return false
  }
}

/**
 * Whether `dir` may be recursively deleted, given `boundary` is the directory
 * this bridge owns: resolves strictly inside `boundary` AND lands on a real
 * directory.
 */
export function deletableWithin(dir: string, boundary: string): boolean {
  try {
    if (!resolvesInside(dir, boundary)) return false
    return lstatSync(realpathSync(dir)).isDirectory()
  } catch {
    return false
  }
}

/**
 * Delete a tree, forgiving the way Windows denies a delete that is otherwise
 * perfectly legal.
 *
 * A harness that has just been stopped can still own its own files. The pid dies
 * first and the loader unmaps its views a moment later; and since dsh spawns
 * children of its own, a tree kill can leave a grandchild holding a file long
 * after the pid anyone recorded is gone. Windows answers that with EPERM or
 * EBUSY on the whole `rmSync`, naming only the path it was handed and never the
 * file that actually blocked it. It clears itself within seconds, so this retries
 * with a growing pause.
 *
 * Two things measured on node 24 rather than assumed, both of them reasons this
 * loop stays short: a read-only file does NOT defeat `rmSync({force:true})` here
 * (so there is no attribute to clear, whatever the folklore says), and neither
 * does a handle another process holds on a file. What does defeat it is a process
 * parked INSIDE the tree: Windows refuses the delete disposition on a directory
 * something is standing in, and it reports the directory rather than the culprit.
 * Measured, holder proved alive: a parked process leaves every item of the tree
 * untouched and the error names the root, while the same delete one directory
 * deeper deletes most of the tree and names that directory. Killing the holder
 * frees the folder again in about 100 ms, so no amount of patience helps a holder
 * that is alive - which is why a denied delete also stops trying to delete the
 * whole tree over and over.
 *
 * The fallback is therefore not a repeat, it is a different order: the children
 * one by one, `prioritize` first, then the folder itself. On the parked-process
 * case that succeeds completely except for the folder, because Windows locks the
 * directory being stood in and not what is inside it. Every child gets a turn in
 * every pass, so `prioritize` is not what makes the delete complete: it is what
 * makes a delete that never finishes, this window closed mid-walk or the machine
 * asleep, leave re-downloadable packages behind rather than the few KB of
 * credentials, transcripts, and uploads this tree is built around. And once the
 * children are gone, a retry is one call on an empty folder instead of a
 * hundred-thousand-file walk.
 *
 * This is the module's one async export, and deliberately: the waiting IS the
 * fix, and a synchronous sleep here would freeze every spinner in the window.
 * Nothing here is parameterised for the convenience of a suite: the tests park a
 * real process in a real tree, and the patience below is the part that ships.
 */
export async function removeTree(
  root: string,
  opts: { onAttempt?: (message: string) => void; prioritize?: string[] } = {},
): Promise<void> {
  const attempts = 6
  for (let attempt = 1; ; attempt++) {
    try {
      if (attempt === 1) {
        rmSync(root, { recursive: true, force: true })
      } else {
        removeChildren(root, opts.prioritize)
        rmSync(root, { recursive: true, force: true })
      }
      return
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? ''
      // ENOTEMPTY is a delete that lost a race with a writer: children appeared
      // behind the walk, which another pass can reach.
      const retryable = code === 'EPERM' || code === 'EBUSY' || code === 'ENOTEMPTY'
      if (!retryable || attempt === attempts) throw err as Error
      opts.onAttempt?.(`delete still denied (${code}), retrying (${attempt + 1} of ${attempts})`)
      await new Promise((resolve) => setTimeout(resolve, 500 * attempt))
    }
  }
}

/**
 * Delete every child of `root`, named ones first, giving each child its turn even
 * when one of them refuses. The first refusal is what gets reported, and every
 * child that did go stays gone, so the next pass starts where this one stopped.
 */
function removeChildren(root: string, prioritize: string[] = []): void {
  let names: string[]
  try {
    names = readdirSync(root)
  } catch {
    // Another pass, or another window, already took the folder apart. The delete
    // is done as far as anyone can tell, and the caller's own `rmSync` on a
    // missing folder is a success, not a report of failure.
    return
  }
  const first = prioritize.filter((name) => names.includes(name))
  const order = [...first, ...names.filter((name) => !first.includes(name))]
  let refusal: unknown
  for (const name of order) {
    try {
      rmSync(path.join(root, name), { recursive: true, force: true })
    } catch (err) {
      refusal ??= err
    }
  }
  if (refusal) throw refusal
}
