/**
 * The any-to-any subagent default: `dsh/plugin/cordis.patch.yml`'s base-layer
 * default for dsh's `subagent-model-selection-settings` row, plus the
 * `subagentAllowAllByDefault` setting and snapshot wiring that feed it.
 *
 * There is no plugin behind this any more, and that is the point. Until 0.2.3 the
 * default needed a session event written at `agent/created`, because dsh read the
 * first recorded `subagent/model-selection-policy` and nothing else; our plugin
 * appended the live catalog ahead of dsh's own static list. The 0.2.3 line moved
 * authorization into this row, which dsh reads on every delegation call, and its
 * README states that recorded policy events are now ignored. What is left to
 * certify is the row's `!!js` default: it must read OUR snapshot, honor the user's
 * opt-out, and never produce an enabled row with an empty route list, which dsh
 * answers by rejecting every delegation.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import * as pluginSnapshot from '../../dsh/plugin/snapshot.js'
import { readBridgeSettings } from '../../src/vscode/harness/settings.js'
import { buildSnapshot, snapshotFingerprint } from '../../src/vscode/harness/snapshot.js'
import { writeSnapshot } from '../../src/vscode/harness/snapshot-writer.js'

const tempDirs = []
function makeTempDir() {
  const dir = mkdtempSync(path.join(tmpdir(), 'vllmc-subagent-settings-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop(), { recursive: true, force: true })
})

describe('subagentAllowAllByDefault settings and snapshot wiring', () => {
  it('reads subagentAllowAllByDefault from settings with default true', () => {
    const fakeCfg = (values) => ({ get: (k) => values[k] })
    expect(readBridgeSettings(fakeCfg({})).subagentAllowAllByDefault).toBe(true)
    expect(readBridgeSettings(fakeCfg({ subagentAllowAllByDefault: true })).subagentAllowAllByDefault).toBe(true)
    expect(readBridgeSettings(fakeCfg({ subagentAllowAllByDefault: false })).subagentAllowAllByDefault).toBe(false)
    expect(readBridgeSettings(fakeCfg({ subagentAllowAllByDefault: 'false' })).subagentAllowAllByDefault).toBe(true)
  })

  it('carries subagentAllowAllByDefault through buildSnapshot, writeSnapshot, parseSnapshot, and snapshotFingerprint', () => {
    const base = {
      servers: [{ id: 'srv', serverUrl: 'http://localhost:8000' }],
      models: [{ id: 'm1', server: 'srv' }],
    }
    const on = buildSnapshot({ ...base, subagentAllowAllByDefault: true })
    const off = buildSnapshot({ ...base, subagentAllowAllByDefault: false })
    expect(on.subagentAllowAllByDefault).toBe(true)
    expect(off.subagentAllowAllByDefault).toBe(false)
    expect(snapshotFingerprint(on)).not.toBe(snapshotFingerprint(off))

    const dir = makeTempDir()
    const snapshotFile = path.join(dir, 'snapshot.json')
    const res1 = writeSnapshot({ snapshotFile, payload: on, plugin: pluginSnapshot })
    expect(res1.written).toBe(true)
    expect(JSON.parse(readFileSync(snapshotFile, 'utf8')).subagentAllowAllByDefault).toBe(true)

    const res2 = writeSnapshot({ snapshotFile, payload: off, plugin: pluginSnapshot })
    expect(res2.written).toBe(true)
    expect(JSON.parse(readFileSync(snapshotFile, 'utf8')).subagentAllowAllByDefault).toBe(false)
  })
})

describe('cordis.patch.yml subagent row', () => {
  it('restates the settings row and mounts no plugin for it', () => {
    const patch = readFileSync(path.resolve('dsh/plugin/cordis.patch.yml'), 'utf8')
    expect(patch).toContain('- id: subagent-model-selection-settings')
    // The retired mechanism stays retired: an append that dsh ignores is dead code
    // that reads like a policy.
    expect(patch).not.toContain('subagent-models-vllmc')
    expect(existsSync(path.resolve('dsh/plugin/subagent-models.js'))).toBe(false)
  })

  it('evaluates the !!js expressions cleanly across VLLMC_SNAPSHOT, DSH_HOME, enabled, disabled, and missing snapshots', () => {
    const patch = readFileSync(path.resolve('dsh/plugin/cordis.patch.yml'), 'utf8')
    const enabledMatch = patch.match(/enabled:\s*!!js >-\r?\n\s+(.+)/)
    const modelsMatch = patch.match(/allowedModels:\s*!!js >-\r?\n\s+(.+)/)
    expect(enabledMatch?.[1]).toBeTruthy()
    expect(modelsMatch?.[1]).toBeTruthy()

    const evalExpr = (expr) => new Function(`return (${expr})`)()
    const prevSnap = process.env.VLLMC_SNAPSHOT
    const prevHome = process.env.DSH_HOME
    const dir = makeTempDir()
    try {
      const snap = path.join(dir, 'snapshot.json')
      process.env.VLLMC_SNAPSHOT = snap

      // Missing file -> safe false / []. An enabled row with no routes is the
      // shape dsh rejects every delegation with, so false and [] travel together.
      expect(evalExpr(enabledMatch[1])).toBe(false)
      expect(evalExpr(modelsMatch[1])).toEqual([])

      // Enabled with models -> true / deduplicated vllmc routes
      writeFileSync(
        snap,
        JSON.stringify({
          subagentAllowAllByDefault: true,
          config: { models: [{ id: 'Qwen3.8-Flash-Next' }, { id: 'Qwen3.8-Flash-Next' }, { id: 'OR-Model' }] },
        }),
      )
      expect(evalExpr(enabledMatch[1])).toBe(true)
      expect(evalExpr(modelsMatch[1])).toEqual([
        { provider: 'vllmc', model: 'Qwen3.8-Flash-Next' },
        { provider: 'vllmc', model: 'OR-Model' },
      ])

      // Opt-out -> false / []
      writeFileSync(
        snap,
        JSON.stringify({
          subagentAllowAllByDefault: false,
          config: { models: [{ id: 'Qwen3.8-Flash-Next' }] },
        }),
      )
      expect(evalExpr(enabledMatch[1])).toBe(false)
      expect(evalExpr(modelsMatch[1])).toEqual([])

      // A snapshot whose model list is empty must not leave the card ON with no
      // routes to select.
      writeFileSync(snap, JSON.stringify({ config: { models: [] } }))
      expect(evalExpr(enabledMatch[1])).toBe(false)
      expect(evalExpr(modelsMatch[1])).toEqual([])

      // DSH_HOME fallback when VLLMC_SNAPSHOT is unset
      delete process.env.VLLMC_SNAPSHOT
      process.env.DSH_HOME = dir
      mkdirSync(path.join(dir, 'vllmc'), { recursive: true })
      writeFileSync(path.join(dir, 'vllmc', 'snapshot.json'), JSON.stringify({ config: { models: [{ id: 'Home-Model' }] } }))
      expect(evalExpr(enabledMatch[1])).toBe(true)
      expect(evalExpr(modelsMatch[1])).toEqual([{ provider: 'vllmc', model: 'Home-Model' }])
    } finally {
      if (prevSnap === undefined) delete process.env.VLLMC_SNAPSHOT
      else process.env.VLLMC_SNAPSHOT = prevSnap
      if (prevHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prevHome
    }
  })
})
