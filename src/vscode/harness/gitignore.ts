/**
 * Is the workspace's `.vllm/` ignored by git — and may this extension add the
 * line?
 *
 * The harness records prompt transcripts into the workspace at
 * `.vllm/dsh-system-messages.json` (Copilot's own capture writes
 * `.vllm/system-messages.json` into the same folder). Those files carry the
 * literal system-prompt text of one machine's chats. Turning recording ON
 * inside a git working tree that does not ignore the folder therefore has one
 * honest answer: say so, offer the fix, and touch the repository ONLY on the
 * click that accepts it. This module is the half of that which needs no editor:
 * `node:fs` and `node:path`, so `harness-node-only` keeps applying to it and
 * the unit tests read the same code the extension runs.
 *
 * What "ignored" means here, and what it deliberately does not:
 *
 * - A narrow reader, not a gitignore engine. One question, one answer: does
 *   some line in `<root>/.gitignore` or `<gitDir>/info/exclude` name the
 *   TOP-LEVEL `.vllm` directory? Lines are matched by name, not by git's
 *   globbing, so `build/.vllm/` (which cannot cover the root) reads as
 *   unrelated, and anything still glob-shaped (`.v*`, `?.vllm`, `[.]vllm`)
 *   reads as unknown.
 * - Unknown resolves to `not-ignored`, and that direction is the whole safety
 *   argument: the cost of a false `not-ignored` is offering one line a repo may
 *   already carry in another spelling; the cost of a false `ignored` is staying
 *   silent while prompt transcripts walk into a commit. Ambiguity buys silence
 *   for nobody, so it never buys it here.
 * - Later lines win, as they do in git: `.vllm/` followed by `!.vllm/` is an
 *   UNIGNORED folder, and the state after the last line is the state reported.
 * - Nested `.gitignore` files, `core.excludesFile` and `git check-ignore` are
 *   out of reach on purpose. The first two want a config reader and a walk,
 *   the third wants spawning git in a window that may have no repository at
 *   all — and none of them changes what this command may promise: an
 *   appended, commented line in the file the user can see in `git status`.
 */
import { randomBytes } from 'node:crypto'
import { chmodSync, lstatSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/** Whether the workspace's `.vllm/` is safe from `git add .`. */
export type VllmGitignoreStatus = 'not-a-git-repo' | 'ignored' | 'not-ignored'

/** What an add attempt did. Nothing is ever written outside `path`. */
export interface VllmGitignoreAddResult {
  status: 'added' | 'already-ignored' | 'not-a-git-repo' | 'error'
  /** The `.gitignore` written, or the one that could not be written. */
  path?: string
  /** Why nothing was written; only ever set with `status: 'error'`. */
  error?: string
}

/** The directory every prompt recording lives in, in its two spellings. */
const VLLM_DIR = '.vllm'
const VLLM_LINE = '.vllm/'

const LF = '\n'
const CRLF = '\r\n'

/** What a single ignore-file line says about the top-level `.vllm/`. */
type LineEffect = 'ignore' | 'unignore' | 'other'

/**
 * A working tree owns `.git`: a DIRECTORY normally, a small FILE in a linked
 * worktree or submodule. Either counts as a repository; a missing or dangling
 * `.git` is not one, and nothing here may assume a repo from a `.gitignore`
 * alone — an ignored folder nobody can commit into is not the user's problem.
 */
export function isGitRepo(workspaceRoot: string): boolean {
  try {
    const entry = statSync(path.join(workspaceRoot, '.git'))
    return entry.isDirectory() || entry.isFile()
  } catch {
    return false
  }
}

/**
 * Where `.git/info/exclude` actually lives, so a linked worktree gets the same
 * reading as a plain clone: git points those at a shared gitdir through a
 * `gitdir: <path>` file, and the exclude file that governs this worktree sits
 * in THAT directory. undefined = no resolvable gitdir.
 */
export function resolveGitDir(workspaceRoot: string): string | undefined {
  const dotGit = path.join(workspaceRoot, '.git')
  let entry
  try {
    entry = statSync(dotGit)
  } catch {
    return undefined
  }
  if (entry.isDirectory()) return dotGit
  if (!entry.isFile()) return undefined
  let pointer: string
  try {
    pointer = readFileSync(dotGit, 'utf8')
  } catch {
    return undefined
  }
  const first = pointer.replace(/^\uFEFF/, '').split(/\r?\n/)[0]?.trim() ?? ''
  const match = /^gitdir:[ \t]*(.*)$/.exec(first)
  if (!match) return undefined
  let target = match[1].trim()
  if (target.length > 1 && target.startsWith('"') && target.endsWith('"')) {
    target = target.replace(/\\(["\\])/g, '$1')
  }
  // Git writes absolute paths here and relative ones are legal (submodules);
  // `resolve` makes both read the same way, relative to THIS worktree.
  return target ? path.resolve(workspaceRoot, target) : undefined
}

/** One line, one verdict about the top-level `.vllm`. */
function lineEffect(line: string): LineEffect {
  // Trailing spaces are separators to git, unless escaped as `\ `.
  let end = line.length
  while (end > 0) {
    const last = line[end - 1]
    if (last === '\t') {
      end--
      continue
    }
    if (last !== ' ') break
    let backslashes = 0
    for (let i = end - 2; i >= 0 && line[i] === '\\'; i--) backslashes++
    if (backslashes % 2 === 1) break
    end--
  }
  let text = line.slice(0, end)
  if (text === '' || /^[ \t]*#/.test(text)) return 'other'
  let negate = false
  if (text.startsWith('!')) {
    negate = true
    text = text.slice(1)
  } else if (text.startsWith('\\!') || text.startsWith('\\#')) {
    text = text.slice(1) // escaped first character: `\!foo` is a file named `!foo`
  }
  if (text.startsWith('/')) text = text.slice(1)
  else if (text.startsWith('**/')) text = text.slice(3)
  if (text.endsWith('/**')) text = text.slice(0, -3)
  else if (text.endsWith('/*')) text = text.slice(0, -2)
  else if (text.endsWith('/')) text = text.slice(0, -1)
  // Unescape literal characters; any remaining glob (`*`, `?`, `[`) reads as unknown.
  let literal = ''
  let escaped = false
  for (const ch of text) {
    if (escaped) {
      literal += ch
      escaped = false
      continue
    }
    if (ch === '\\') {
      escaped = true
      continue
    }
    if (ch === '*' || ch === '?' || ch === '[') return 'other'
    literal += ch
  }
  if (escaped || literal !== VLLM_DIR) return 'other'
  return negate ? 'unignore' : 'ignore'
}

/**
 * Last matching verdict of one ignore file about the top-level `.vllm`: later
 * lines win, comments are noise, and an absent or unreadable file answers
 * `'none'` rather than throwing.
 */
export function ignoreFileVerdict(filePath: string): 'ignore' | 'unignore' | 'none' {
  let contents: string
  try {
    contents = readFileSync(filePath, 'utf8')
  } catch {
    return 'none'
  }
  let verdict: 'ignore' | 'unignore' | 'none' = 'none'
  for (const line of contents.replace(/^\uFEFF/, '').split(/\r?\n|\r/)) {
    const effect = lineEffect(line)
    if (effect === 'ignore') verdict = 'ignore'
    else if (effect === 'unignore') verdict = 'unignore'
  }
  return verdict
}

/**
 * Is `.vllm/` ignored in this workspace? Git ranks the root `.gitignore` above
 * `<gitDir>/info/exclude`, so an explicit `!.vllm/` in `.gitignore` overrides a
 * `.vllm/` in `info/exclude` (never OR the two — an unignore in `.gitignore`
 * must stay `'not-ignored'`).
 */
export function checkVllmGitignore(workspaceRoot: string): VllmGitignoreStatus {
  if (!isGitRepo(workspaceRoot)) return 'not-a-git-repo'
  const rootVerdict = ignoreFileVerdict(path.join(workspaceRoot, '.gitignore'))
  if (rootVerdict === 'ignore') return 'ignored'
  if (rootVerdict === 'unignore') return 'not-ignored'
  const gitDir = resolveGitDir(workspaceRoot)
  if (gitDir && ignoreFileVerdict(path.join(gitDir, 'info', 'exclude')) === 'ignore') return 'ignored'
  return 'not-ignored'
}

/**
 * Append the one line `.vllm/` to `<workspaceRoot>/.gitignore`.
 *
 * Every rule here exists because this writes into somebody's repository:
 *
 * - Re-checks first and writes NOTHING when the folder is already covered or
 *   this is not a repository at all — a double click must not append twice,
 *   and a folder-less window must not gain a stray `.gitignore`.
 * - `lstat`, never `stat`: a `.gitignore` that is a SYMLINK points at a file
 *   this workspace does not own, and following it would edit that one. Refused.
 * - Existing bytes are preserved byte for byte (read as a Buffer, not
 *   re-encoded through a string), its line ending is kept, and a file without
 *   a trailing newline gets one before the new line rather than a glued pair.
 * - temp file + rename IN THE SAME DIRECTORY: the reader sees either the old
 *   bytes or the old bytes plus one line, never half of a rewrite. The temp is
 *   removed when anything in between fails.
 */
export function addVllmToGitignore(workspaceRoot: string): VllmGitignoreAddResult {
  const status = checkVllmGitignore(workspaceRoot)
  if (status === 'not-a-git-repo') return { status: 'not-a-git-repo' }
  if (status === 'ignored') return { status: 'already-ignored' }
  const target = path.join(workspaceRoot, '.gitignore')
  const temp = path.join(workspaceRoot, `.gitignore.vllm-copilot-${process.pid}-${randomBytes(4).toString('hex')}.tmp`)
  try {
    let existing: Buffer | undefined
    let existingMode: number | undefined
    try {
      const stat = lstatSync(target)
      if (!stat.isFile()) {
        throw new Error(`${target} is not a regular file (symlink or directory) - refusing to write through it`)
      }
      existingMode = stat.mode & 0o777
      existing = readFileSync(target)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      // ENOENT: no .gitignore yet, which is the friendly case.
    }
    const body = existing ?? Buffer.alloc(0)
    const eol = body.includes(CRLF) ? CRLF : LF
    const needsBreak = body.length > 0 && body[body.length - 1] !== 0x0a
    const addition = `${needsBreak ? eol : ''}${VLLM_LINE}${eol}`
    writeFileSync(
      temp,
      Buffer.concat([body, Buffer.from(addition, 'utf8')]),
      existingMode !== undefined ? { mode: existingMode } : undefined,
    )
    if (process.platform !== 'win32' && existingMode !== undefined) {
      try {
        chmodSync(temp, existingMode)
      } catch {
        // best-effort POSIX mode preservation
      }
    }
    renameSync(temp, target)
    return { status: 'added', path: target }
  } catch (err) {
    try {
      rmSync(temp, { force: true })
    } catch {
      // a temp that never got that far leaves nothing to clean up
    }
    return { status: 'error', path: target, error: err instanceof Error ? err.message : String(err) }
  }
}
