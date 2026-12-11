/**
 * Disk arithmetic and realpath containment for the harness janitor, uninstall
 * report, and privacy data map. Pure node: walks use `lstat` (never following
 * symlinks), an unreadable entry counts as nothing, and a missing directory
 * has no files and zero bytes.
 */
import { lstatSync, readdirSync, realpathSync } from 'node:fs'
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
