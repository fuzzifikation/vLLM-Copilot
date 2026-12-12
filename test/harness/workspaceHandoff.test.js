/**
 * Tripwires for the workspace handoff route inside the dsh process.
 *
 * The one decision worth defending here is which paths the route refuses to
 * hand on. dsh canonicalizes with `fs.realpath`, which resolves a relative
 * spelling against the HARNESS process's working directory, so a relative path
 * would register a perfectly real directory that has nothing to do with the
 * editor - the panel then shows a folder, every check reads success, and the
 * user works somewhere else.
 */
import { describe, it, expect } from 'vitest'

import { createWorkspaceHandoffHandler } from '../../dsh/plugin/workspace-handoff.js'

const absolute = process.platform === 'win32' ? 'G:\\project\\alpha' : '/project/alpha'

function harness(create) {
  const calls = []
  const handler = createWorkspaceHandoffHandler({
    registry: {
      create: async (dir) => {
        calls.push(dir)
        return create(dir)
      },
    },
  })
  return { handler, calls }
}

async function body(value) {
  return typeof value === 'string' ? value : JSON.stringify(value)
}

describe('dsh/plugin/workspace-handoff.js', () => {
  it('registers the folder through dsh and answers with dsh own spelling', async () => {
    const canonical = process.platform === 'win32' ? 'G:\\project\\alpha' : '/real/project/alpha'
    const { handler, calls } = harness(async () => ({ id: 'w1', path: canonical, title: 'alpha' }))
    const res = await handler(await body({ path: `  ${absolute}  ` }))
    expect(res.status).toBe(200)
    // Trimmed before the call: a trailing space is a path dsh cannot stat.
    expect(calls).toEqual([absolute])
    expect(await res.json()).toEqual({ ok: true, workspaceId: 'w1', path: canonical, title: 'alpha' })
  })

  it('refuses a relative path instead of registering the harness cwd', async () => {
    for (const path of ['project/alpha', '.', '..', 'C:alpha', '']) {
      const { handler, calls } = harness(async () => ({ id: 'w1', path }))
      const res = await handler(await body({ path }))
      expect(res.status, path).toBe(400)
      expect(calls).toEqual([])
    }
  })

  it('passes dsh own reason up when the directory is not there', async () => {
    const { handler } = harness(async () => {
      throw new Error('ENOENT: no such file or directory, realpath')
    })
    const res = await handler(await body({ path: absolute }))
    expect(res.status).toBe(500)
    expect((await res.json()).error).toContain('ENOENT')
  })

  it('rejects anything that is not a JSON object without touching the registry', async () => {
    for (const payload of ['{not json', '[]', '"a path"', 'null', {}]) {
      const { handler, calls } = harness(async () => ({ id: 'w1', path: absolute }))
      const res = await handler(await body(payload))
      expect(res.status, JSON.stringify(payload)).toBe(400)
      expect(calls).toEqual([])
    }
  })

  it('refuses a NUL and a non-string path rather than coercing them', async () => {
    for (const path of [`G:\\proj\0ect`, 42, { dir: absolute }]) {
      const { handler, calls } = harness(async () => ({ id: 'w1', path: absolute }))
      const res = await handler(await body({ path }))
      expect(res.status, String(path)).toBe(400)
      expect(calls).toEqual([])
    }
  })
})
