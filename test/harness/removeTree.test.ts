import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { removeTree } from '../../src/vscode/harness/disk.js'

/**
 * The uninstall path deletes a tree Windows may still consider busy, and this is
 * the one function that decides whether a half-deleted harness home is left
 * behind. The cases here are the ones the product reaches: a tree that is there, a
 * tree another window already took away, and a tree with a process parked inside
 * it, which is the real refusal and the reason the delete falls back to taking the
 * children one at a time. A parked process cannot be conjured on POSIX, where
 * unlink succeeds regardless, so that case is Windows-only by nature.
 */
const itWindows = process.platform === 'win32' ? it : it.skip
let dir = ''
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = ''
})

/** A tree shaped like the harness home: nested dirs, files at every level. */
function makeTree(): string {
  dir = mkdtempSync(path.join(tmpdir(), 'dsh-rmtree-'))
  mkdirSync(path.join(dir, 'runtime', 'node_modules', 'pkg', 'dist'), { recursive: true })
  mkdirSync(path.join(dir, 'vllmc', 'node_modules'), { recursive: true })
  writeFileSync(path.join(dir, '.install-complete'), '')
  writeFileSync(path.join(dir, 'runtime', 'node_modules', 'pkg', 'dist', 'index.js'), 'x')
  writeFileSync(path.join(dir, 'vllmc', 'node_modules', '.modules.yaml'), 'x')
  return dir
}

describe('removeTree', () => {
  it('deletes a nested tree whole', async () => {
    const root = makeTree()
    await removeTree(root)
    expect(existsSync(root)).toBe(false)
  })

  it('treats a home that is already gone as success', async () => {
    const root = makeTree()
    rmSync(root, { recursive: true, force: true })
    await expect(removeTree(root)).resolves.toBeUndefined()
  })

  it('says nothing when the tree goes in one pass', async () => {
    // A clean uninstall must not narrate: the progress card saying "retrying"
    // while nothing is wrong is its own kind of alarm.
    const said: string[] = []
    await removeTree(makeTree(), { onAttempt: (m) => said.push(m) })
    expect(said).toEqual([])
  })

  itWindows('takes everything but the folder when a process stands inside it', async () => {
    const root = makeTree()
    mkdirSync(path.join(root, 'sessions'), { recursive: true })
    writeFileSync(path.join(root, '.credentials.yaml'), 'a secret')
    writeFileSync(path.join(root, 'sessions', 'one.json'), '{}')
    const proof = path.join(root, 'proof.txt')
    const holder = spawn(
      process.execPath,
      ['-e', 'require("fs").writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 60000)', proof],
      { cwd: root, stdio: 'ignore', windowsHide: true },
    )
    // What the tree looks like at each retry, captured before the next pass runs.
    const seen: { private: boolean; runtime: boolean }[] = []
    const said: string[] = []
    try {
      const began = Date.now()
      while (!existsSync(proof) && Date.now() - began < 10_000) await new Promise((resolve) => setTimeout(resolve, 50))
      expect(existsSync(proof)).toBe(true)
      await removeTree(root, {
        prioritize: ['.credentials.yaml', 'sessions'],
        onAttempt: (message) => {
          said.push(message)
          seen.push({
            private: existsSync(path.join(root, '.credentials.yaml')) || existsSync(path.join(root, 'sessions')),
            runtime: existsSync(path.join(root, 'runtime')),
          })
          // The second pass is the one that works through the children; once it
          // has reported, let go, which is the user closing the terminal.
          if (seen.length >= 2) holder.kill()
        },
      })
    } finally {
      holder.kill()
    }
    // Pass one tried the tree as a whole and Windows gave it nothing. Pass two went
    // child by child and took all of it, the credentials first, leaving only the
    // folder the holder was standing in.
    expect(said.length).toBeGreaterThanOrEqual(2)
    expect(seen[0]).toEqual({ private: true, runtime: true })
    expect(seen[1]).toEqual({ private: false, runtime: false })
    expect(existsSync(root)).toBe(false)
  }, 30_000)
})
