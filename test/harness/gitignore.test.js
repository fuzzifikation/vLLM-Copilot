/**
 * The `.vllm` ignore reader and its one-writer. Two things are under test here,
 * and the second one matters more than the first:
 *
 * 1. Does a repository ignore `.vllm/`? (The prompt recordings live there, so a
 *    wrong `ignored` is a leak and a wrong `not-ignored` is only a tip.)
 * 2. What is this module ALLOWED to write? A workspace that is not a repo gets
 *    nothing at all; an already-covered repo gets nothing at all; a symlinked
 *    `.gitignore` gets nothing at all; and the one case that does write leaves
 *    every existing byte alone.
 *
 * Fixtures are real directories under the OS temp folder with a real `.git`
 * (a directory for a clone, a `gitdir:` FILE for a linked worktree) because the
 * module's whole job is reading what git itself put there.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  addVllmToGitignore,
  checkVllmGitignore,
  ignoreFileVerdict,
  isGitRepo,
  resolveGitDir,
} from '../../src/vscode/harness/gitignore.ts'

const tempDirs = []
function tempRoot() {
  const dir = mkdtempSync(path.join(tmpdir(), 'vllmc-gitignore-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true })
  }
})

/** Write `files` (forward-slash keys, nested allowed) under `root`. */
function withFiles(root, files = {}) {
  for (const [name, contents] of Object.entries(files)) {
    const target = path.join(root, ...name.split('/'))
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, contents)
  }
  return root
}

/** A workspace that IS a git clone: `.git` as a directory. */
function gitRepo(files = {}) {
  const root = tempRoot()
  mkdirSync(path.join(root, '.git'), { recursive: true })
  return withFiles(root, files)
}

/** The gitdir a linked worktree points at — outside the worktree, as git puts it. */
function externalGitDir(files = {}) {
  return withFiles(tempRoot(), files)
}

/** A linked worktree / submodule: `.git` is a FILE naming the real gitdir. */
function worktree(gitDirPointer, files = {}) {
  const root = tempRoot()
  writeFileSync(path.join(root, '.git'), `gitdir: ${gitDirPointer}\n`, 'utf8')
  return withFiles(root, files)
}

const ignoreFile = root => path.join(root, '.gitignore')
const readIgnore = root => readFileSync(ignoreFile(root), 'utf8')
const leftOverTemps = root => readdirSync(root).filter(name => name.includes('.vllm-copilot-'))

describe('isGitRepo / resolveGitDir', () => {
  it('a .git DIRECTORY is a repo and its own gitdir', () => {
    const root = gitRepo()
    expect(isGitRepo(root)).toBe(true)
    expect(resolveGitDir(root)).toBe(path.join(root, '.git'))
  })

  it('a bare folder is not a repo, not even with a .gitignore', () => {
    const root = withFiles(tempRoot(), { '.gitignore': 'build/\n' })
    expect(isGitRepo(root)).toBe(false)
    expect(resolveGitDir(root)).toBeUndefined()
  })

  it('a .git FILE resolves through gitdir:, absolute or relative to the worktree', () => {
    const shared = externalGitDir()
    const absolute = worktree(shared)
    expect(isGitRepo(absolute)).toBe(true)
    expect(resolveGitDir(absolute)).toBe(shared)

    // Submodules write a relative pointer; it belongs to the worktree, not to cwd.
    const nested = withFiles(tempRoot(), { 'sub/.git': 'gitdir: ../.git/modules/sub\n' })
    expect(resolveGitDir(path.join(nested, 'sub'))).toBe(path.join(nested, '.git', 'modules', 'sub'))
  })

  it('a .git FILE that is not a gitdir pointer resolves to nothing', () => {
    const root = withFiles(tempRoot(), { '.git': 'nonsense\n' })
    expect(isGitRepo(root)).toBe(true) // a .git file still means "somebody's tree"
    expect(resolveGitDir(root)).toBeUndefined()
  })
})

describe('ignoreFileVerdict', () => {
  it('an absent or unreadable file says nothing', () => {
    const root = tempRoot()
    expect(ignoreFileVerdict(path.join(root, 'nope'))).toBe('none')
    expect(ignoreFileVerdict(root)).toBe('none') // a DIRECTORY is not a file
  })

  it('every spelling of "ignore .vllm" it may meet is recognized', () => {
    for (const pattern of ['.vllm', '.vllm/', '/.vllm/', '.vllm/*', '.vllm/**', '**/.vllm/', '/\\.vllm', '/.vllm']) {
      const root = tempRoot()
      expect(ignoreFileVerdict(writePattern(root, pattern)), pattern).toBe('ignore')
    }
  })

  it('trailing spaces are noise, an escaped one is content', () => {
    const root = tempRoot()
    expect(ignoreFileVerdict(writePattern(root, '.vllm/  \t'))).toBe('ignore')
    // `\ ` is a literal trailing space: this is some OTHER directory's name.
    expect(ignoreFileVerdict(writePattern(root, '.vllm/\\ '))).toBe('none')
  })

  it('anything that is not the top-level .vllm is not an ignore', () => {
    for (const pattern of ['# .vllm/', '   # .vllm/', 'build/.vllm/', '/.vllm/notes', 'vllm/', '!.vllm/x']) {
      const root = tempRoot()
      expect(ignoreFileVerdict(writePattern(root, pattern)), pattern).toBe('none')
    }
    for (const pattern of ['!.vllm', '!.vllm/']) {
      const root = tempRoot()
      expect(ignoreFileVerdict(writePattern(root, pattern)), pattern).toBe('unignore')
    }
  })

  it('still a glob means unknown, and unknown is NOT "ignored"', () => {
    // Claiming `ignored` off `.v*` would silence the tip on a folder git may
    // happily commit, so a glob is never read as coverage.
    for (const pattern of ['.v*', '.vllm?', '[.]vllm', '.vllm[abc]/']) {
      const root = tempRoot()
      expect(ignoreFileVerdict(writePattern(root, pattern)), pattern).toBe('none')
    }
  })

  it('the LAST line wins, as it does in git', () => {
    const ignoredThenUnignored = tempRoot()
    expect(ignoreFileVerdict(writePattern(ignoredThenUnignored, 'node_modules\n.vllm/\n!.vllm/\n'))).toBe('unignore')
    const unignoredThenIgnored = tempRoot()
    expect(ignoreFileVerdict(writePattern(unignoredThenIgnored, '!.vllm/\n.vllm/\n'))).toBe('ignore')
  })

  function writePattern(root, contents) {
    const file = path.join(root, '.gitignore')
    writeFileSync(file, contents)
    return file
  }
})

describe('checkVllmGitignore', () => {
  it('a folder that is not a repository is reported as such, whatever it holds', () => {
    const root = withFiles(tempRoot(), { '.gitignore': '.vllm/\n' })
    expect(checkVllmGitignore(root)).toBe('not-a-git-repo')
  })

  it('a repository with no .gitignore at all is not-ignored', () => {
    expect(checkVllmGitignore(gitRepo())).toBe('not-ignored')
  })

  it('a .gitignore carrying .vllm in any usual spelling is ignored', () => {
    expect(checkVllmGitignore(gitRepo({ '.gitignore': '# local harness recordings\n.vllm/\n' }))).toBe('ignored')
    expect(checkVllmGitignore(gitRepo({ '.gitignore': '.vllm\n' }))).toBe('ignored')
    expect(checkVllmGitignore(gitRepo({ '.gitignore': '/.vllm/*\n' }))).toBe('ignored')
  })

  it('a commented-out or negated line is not an ignore', () => {
    expect(checkVllmGitignore(gitRepo({ '.gitignore': '# .vllm/\n' }))).toBe('not-ignored')
    expect(checkVllmGitignore(gitRepo({ '.gitignore': '.vllm/\n!.vllm/\n' }))).toBe('not-ignored')
  })

  it('.git/info/exclude covers the folder too - the local, untracked half of git', () => {
    const root = gitRepo()
    expect(checkVllmGitignore(root)).toBe('not-ignored')
    withFiles(root, { '.git/info/exclude': '# local only\n.vllm/\n' })
    expect(checkVllmGitignore(root)).toBe('ignored')
    // And a negation there un-ignores it just like a negation in .gitignore.
    withFiles(root, { '.git/info/exclude': '.vllm/\n!.vllm/\n' })
    expect(checkVllmGitignore(root)).toBe('not-ignored')
  })

  it('a linked worktree reads the exclude file of the gitdir its .git FILE names', () => {
    const shared = externalGitDir({ 'info/exclude': '.vllm/\n' })
    expect(checkVllmGitignore(worktree(shared))).toBe('ignored')
    // No coverage anywhere: the tip must still fire in a worktree.
    expect(checkVllmGitignore(worktree(externalGitDir({ 'info/exclude': '*.log\n' })))).toBe('not-ignored')
  })
})

describe('addVllmToGitignore', () => {
  it('writes NOTHING outside a repository', () => {
    const root = withFiles(tempRoot(), { 'notes.md': 'x\n' })
    expect(addVllmToGitignore(root)).toEqual({ status: 'not-a-git-repo' })
    expect(existsSync(ignoreFile(root))).toBe(false)
    expect(leftOverTemps(root)).toEqual([])
  })

  it('writes NOTHING when the folder is already ignored - in either file', () => {
    const covered = gitRepo({ '.gitignore': 'build/\n.vllm/\n' })
    expect(addVllmToGitignore(covered)).toEqual({ status: 'already-ignored' })
    expect(readIgnore(covered)).toBe('build/\n.vllm/\n')

    const excluded = gitRepo({ '.git/info/exclude': '.vllm/\n' })
    expect(addVllmToGitignore(excluded)).toEqual({ status: 'already-ignored' })
    expect(existsSync(ignoreFile(excluded))).toBe(false)
  })

  it('creates a missing .gitignore with exactly one line', () => {
    const root = gitRepo()
    const result = addVllmToGitignore(root)
    expect(result).toEqual({ status: 'added', path: ignoreFile(root) })
    expect(readIgnore(root)).toBe('.vllm/\n')
    expect(leftOverTemps(root)).toEqual([]) // the temp really was renamed away
  })

  it('appends to an existing file and keeps every byte that was there', () => {
    const root = gitRepo({ '.gitignore': 'node_modules/\nbuild/\n' })
    expect(addVllmToGitignore(root).status).toBe('added')
    expect(readIgnore(root)).toBe('node_modules/\nbuild/\n.vllm/\n')
  })

  it('keeps CRLF files on CRLF', () => {
    const root = gitRepo({ '.gitignore': 'dist/\r\n*.log\r\n' })
    expect(addVllmToGitignore(root).status).toBe('added')
    expect(readIgnore(root)).toBe('dist/\r\n*.log\r\n.vllm/\r\n')
  })

  it('supplies the newline a file was missing, in that file\'s own ending', () => {
    const lf = gitRepo({ '.gitignore': 'secrets.json' })
    addVllmToGitignore(lf)
    expect(readIgnore(lf)).toBe('secrets.json\n.vllm/\n')

    const crlf = gitRepo({ '.gitignore': 'secrets.json\r\nother\r\nno-newline' })
    addVllmToGitignore(crlf)
    expect(readIgnore(crlf)).toBe('secrets.json\r\nother\r\nno-newline\r\n.vllm/\r\n')
  })

  it('an empty .gitignore stays empty apart from the new line', () => {
    const root = gitRepo({ '.gitignore': '' })
    expect(addVllmToGitignore(root).status).toBe('added')
    expect(readIgnore(root)).toBe('.vllm/\n')
  })

  it('preserves a BOM and non-ASCII bytes instead of re-encoding them', () => {
    const root = tempRoot()
    mkdirSync(path.join(root, '.git'), { recursive: true })
    const original = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('# Ünïcode —\n', 'utf8')])
    writeFileSync(ignoreFile(root), original)
    expect(addVllmToGitignore(root).status).toBe('added')
    const written = readFileSync(ignoreFile(root))
    expect([...written.subarray(0, original.length)]).toEqual([...original])
    expect(written.subarray(original.length).toString('utf8')).toBe('.vllm/\n')
  })

  it('is idempotent: the second call changes nothing on disk', () => {
    const root = gitRepo({ '.gitignore': 'build/\n' })
    expect(addVllmToGitignore(root).status).toBe('added')
    const once = readFileSync(ignoreFile(root))
    expect(addVllmToGitignore(root)).toEqual({ status: 'already-ignored' })
    expect(addVllmToGitignore(root)).toEqual({ status: 'already-ignored' })
    expect(readFileSync(ignoreFile(root)).equals(once)).toBe(true)
    expect(readIgnore(root).match(/\.vllm\//g)).toHaveLength(1)
  })

  it('refuses a .gitignore that is a DIRECTORY and leaves it alone', () => {
    const root = gitRepo()
    mkdirSync(ignoreFile(root))
    const result = addVllmToGitignore(root)
    expect(result.status).toBe('error')
    expect(result.error).toMatch(/not a regular file/)
    expect(readdirSync(ignoreFile(root))).toEqual([])
    expect(leftOverTemps(root)).toEqual([])
  })

  const canSymlink = (() => {
    const probe = tempRoot()
    try {
      writeFileSync(path.join(probe, 'target'), 'x')
      symlinkSync(path.join(probe, 'target'), path.join(probe, 'link'))
      return true
    } catch {
      return false // Windows without developer mode / privileges
    }
  })()

  it.runIf(canSymlink)('refuses a .gitignore that is a SYMLINK - the file behind it is not ours to edit', () => {
    const root = gitRepo()
    const outside = path.join(root, 'everybody-settings.txt')
    writeFileSync(outside, 'shared\n')
    symlinkSync(outside, ignoreFile(root))
    const result = addVllmToGitignore(root)
    expect(result.status).toBe('error')
    expect(result.error).toMatch(/not a regular file/)
    expect(readFileSync(outside, 'utf8')).toBe('shared\n') // untouched, byte for byte
    expect(leftOverTemps(root)).toEqual([])
  })

  it('gives root .gitignore negation precedence over .git/info/exclude (matching git)', () => {
    const root = gitRepo({
      '.git/info/exclude': '.vllm/\n',
      '.gitignore': '!.vllm/\n',
    })
    expect(checkVllmGitignore(root)).toBe('not-ignored')
  })
})
