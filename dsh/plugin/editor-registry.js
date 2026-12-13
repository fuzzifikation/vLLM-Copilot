/**
 * The editor phonebook: which VS Code windows can serve an editor request, and
 * which of them should serve THIS one.
 *
 * One dsh process is shared by every VS Code window, so an editor action (a
 * tool call, a file click) cannot ride one burned-in URL the way it did when
 * the profile carried a single `dsh-mcp-client` row: whichever window prepared
 * last owned everybody's editor. Instead every window publishes itself into
 * `$DSH_HOME/vllmc/editors/<windowId>.json` (`src/vscode/harness/supervisor.ts`
 * writes it, with its live control URL and token), and each request resolves
 * its target here: the window whose workspace folder contains the session's
 * `cwd`, else the window the user focused last. The answer is a RANKED LIST and
 * not one address, because a phonebook entry is a claim made whenever a window
 * published itself, and a claim goes stale the moment that window closes hard,
 * its port moves or its token rotates. The best candidate is tried first and the
 * rest are the failover; a caller that stops at the first dead entry routes one
 * bad claim into a tool call that answers "no editor window" in a room full of
 * open editors.
 *
 * Plain ESM, only node builtins: this runs inside the dsh process, next to the
 * model adapter, and nothing may make `dsh` crash — a broken or empty phonebook
 * is an honest `null`, never an exception.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

/** `$DSH_HOME/vllmc/editors`, the same directory the extension writes. */
export function editorsDirFrom(env = process.env) {
  const home = String(env.DSH_HOME ?? '').trim() || path.join(homedir(), '.dsh')
  return path.join(home, 'vllmc', 'editors')
}

/**
 * One comparable spelling of a path. Resolved, forward-slashed, without a
 * trailing separator, and case-folded on Windows only - where the filesystem
 * is case-insensitive, so `g:\Repo` and `G:\repo` are one folder and must
 * compare equal, while on POSIX they honestly are not.
 */
function normPath(value) {
  if (typeof value !== 'string' || !value.trim()) return ''
  let text
  try {
    text = path.resolve(value.trim())
  } catch {
    return ''
  }
  text = text.replace(/\\/g, '/')
  if (process.platform === 'win32') text = text.toLowerCase()
  while (text.length > 1 && text.endsWith('/')) text = text.slice(0, -1)
  return text
}

/**
 * Whether `normCwd` is this folder or lives inside it. The child prefix is the
 * folder plus a separator. Two roots need it: POSIX `/` already ends with one,
 * and `normPath` strips a trailing separator off anything longer than one
 * character, so a Windows drive root arrives here as the bare `C:` (`C:/` ->
 * `C:`) and gets its separator back right here.
 */
function folderCovers(normFolder, normCwd) {
  if (normCwd === normFolder) return true
  const prefix = normFolder.endsWith('/') ? normFolder : `${normFolder}/`
  return normCwd.startsWith(prefix)
}

/** A dead pid is a closed window. EPERM means alive but unsignalable. */
function pidAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err?.code === 'EPERM'
  }
}

/** One phonebook file, or undefined when it names no reachable window. */
function readEntry(file) {
  let raw
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const pid = raw.pid
  const url = typeof raw.url === 'string' ? raw.url.trim().replace(/\/+$/, '') : ''
  const token = typeof raw.token === 'string' ? raw.token.trim() : ''
  if (!Number.isInteger(pid) || pid <= 0 || !url || !token || !Array.isArray(raw.folders)) return undefined
  const focusedAt = typeof raw.focusedAt === 'number' && Number.isFinite(raw.focusedAt) ? raw.focusedAt : 0
  return { pid, url, token, folders: raw.folders, focusedAt }
}

/** Every window still running, oldest junk left on disk for the next prune. */
function liveWindows(editorsDir) {
  let names
  try {
    names = readdirSync(editorsDir).filter((name) => name.endsWith('.json')).sort()
  } catch {
    return []
  }
  const live = []
  for (const name of names) {
    const entry = readEntry(path.join(editorsDir, name))
    if (entry && pidAlive(entry.pid)) live.push(entry)
  }
  return live
}

/** The endpoint the profile used to burn in, for a phonebook-less deployment. */
function envEndpoint(env) {
  const url = String(env.VLLMC_EDITOR_URL ?? '').trim().replace(/\/+$/, '')
  const token = String(env.VLLMC_EDITOR_TOKEN ?? '').trim()
  return url && token ? { url, token } : null
}

/**
 * The editor windows worth dialling, best first, each tagged with WHY it is
 * where it is: `folder` (it owns a folder covering `cwd`), `focus` (the user
 * last worked in it), `env` (the launch environment, a phonebook-less
 * deployment's last resort).
 *
 * `cwd` wins when a window owns that folder — the deepest matching folder
 * decides, so a window opened on `repo/pkg` beats one opened on `repo`, and a
 * sibling window on another branch loses out to neither. Its matches come first,
 * deepest first with `focusedAt` breaking ties, and then the same windows that
 * did not match by focus: an entry is a self-claim, and a window that closed
 * hard, moved its port or rotated its token is still listed until somebody
 * prunes it, so the callers walk this list until a window ANSWERS. With nothing
 * live at all, the launch environment is the last resort; an empty list means no
 * editor is reachable and the caller must say so instead of guessing.
 */
export function resolveEditorCandidates({ editorsDir = editorsDirFrom(), cwd, env = process.env } = {}) {
  const live = liveWindows(editorsDir)
  const normCwd = typeof cwd === 'string' && cwd.trim() ? normPath(cwd) : ''
  // Longest folder of each window that covers `cwd`; a window naming none of it
  // is not a folder candidate, however loudly its `focusedAt` shouts.
  const matching = []
  if (normCwd) {
    for (const entry of live) {
      let depth = -1
      for (const folder of entry.folders) {
        const normFolder = normPath(folder)
        if (normFolder && folderCovers(normFolder, normCwd) && normFolder.length > depth) depth = normFolder.length
      }
      if (depth >= 0) matching.push({ entry, depth })
    }
  }
  const byFocus = (a, b) => (b.focusedAt ?? 0) - (a.focusedAt ?? 0)
  matching.sort((a, b) => b.depth - a.depth || byFocus(a.entry, b.entry))
  const ownsFolder = new Set(matching.map((m) => m.entry))

  const candidates = []
  const seen = new Set()
  const push = (endpoint, reason) => {
    if (seen.has(endpoint.url)) return
    seen.add(endpoint.url)
    candidates.push({ url: endpoint.url, token: endpoint.token, reason })
  }
  for (const { entry } of matching) push(entry, 'folder')
  for (const entry of live.filter((entry) => !ownsFolder.has(entry)).sort(byFocus)) push(entry, 'focus')
  const fromEnv = envEndpoint(env)
  if (fromEnv) push(fromEnv, 'env')
  return candidates
}

/**
 * The one window to try first: the head of `resolveEditorCandidates`, or `null`
 * when nothing is reachable. A caller that can fail over wants the list.
 */
export function resolveEditorEndpoint(opts) {
  return resolveEditorCandidates(opts)[0] ?? null
}
