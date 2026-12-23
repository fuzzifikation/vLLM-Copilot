/**
 * The any-to-any subagent default: `dsh/plugin/cordis.patch.yml`'s base-layer
 * default for dsh's `subagent-model-selection-settings` row.
 *
 * There is no plugin behind this and, since standing ruling 12 in
 * `docs/harness.md`, no vLLM-Copilot setting either: dsh's
 * **Plugins -> Official -> Subagent** card offers the same choice, so a key here
 * would only be a second switch for one wire - and ours was restated on every
 * start, which made the card's own answer lose. What the base layer still does is
 * derive a working default from the snapshot ("the registry has a live model"),
 * and any Save in that card writes a user override outside our generated block,
 * which then outranks this layer.
 *
 * There is no plugin behind the row at all, and that is the point. Until 0.2.3 the
 * default needed a session event written at `agent/created`, because dsh read the
 * first recorded `subagent/model-selection-policy` and nothing else; our plugin
 * appended the live catalog ahead of dsh's own static list. The 0.2.3 line moved
 * authorization into this row, which dsh reads on every delegation call, and its
 * README states that recorded policy events are now ignored. What is left to
 * certify is the row's `!!js` default: it must read OUR snapshot, never emit an
 * enabled row with an empty route list (which dsh answers by rejecting every
 * delegation), and ignore anything a retired setting once put in the snapshot.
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

const registry = {
  servers: [{ id: 'srv', serverUrl: 'http://localhost:8000' }],
  models: [{ id: 'm1', server: 'srv' }],
}

describe('the subagent default has no setting of ours to shadow dsh\'s card', () => {
  it('reads no such key and stores no such flag', () => {
    const fakeCfg = (values) => ({ get: (k) => values[k] })
    // Absent from the reader entirely: a key that reads `true` while nothing
    // consumes it is a settings entry that lies about having an effect.
    expect('subagentAllowAllByDefault' in readBridgeSettings(fakeCfg({}))).toBe(false)
    expect('subagentAllowAllByDefault' in readBridgeSettings(fakeCfg({ subagentAllowAllByDefault: false }))).toBe(false)

    const snapshot = buildSnapshot({ ...registry, subagentAllowAllByDefault: false })
    expect(snapshot.subagentAllowAllByDefault).toBeUndefined()
    // And a leftover value in the payload must not churn the file: a flag that
    // changes the fingerprint would restart a harness for a dead setting.
    expect(snapshotFingerprint(snapshot)).toBe(snapshotFingerprint(buildSnapshot(registry)))

    const dir = makeTempDir()
    const snapshotFile = path.join(dir, 'snapshot.json')
    expect(writeSnapshot({ snapshotFile, payload: snapshot, plugin: pluginSnapshot }).written).toBe(true)
    expect(JSON.parse(readFileSync(snapshotFile, 'utf8')).subagentAllowAllByDefault).toBeUndefined()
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

  it('evaluates the !!js expressions cleanly across VLLMC_SNAPSHOT, DSH_HOME, enabled, empty, and missing snapshots', () => {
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

      // Models -> true / deduplicated vllmc routes
      writeFileSync(
        snap,
        JSON.stringify({
          config: { models: [{ id: 'Qwen3.8-Flash-Next' }, { id: 'Qwen3.8-Flash-Next' }, { id: 'OR-Model' }] },
        }),
      )
      expect(evalExpr(enabledMatch[1])).toBe(true)
      expect(evalExpr(modelsMatch[1])).toEqual([
        { provider: 'vllmc', model: 'Qwen3.8-Flash-Next' },
        { provider: 'vllmc', model: 'OR-Model' },
      ])

      // A snapshot still carrying the retired flag changes nothing: the card is
      // the switch, and this layer must not grow a secret second input.
      writeFileSync(
        snap,
        JSON.stringify({
          subagentAllowAllByDefault: false,
          config: { models: [{ id: 'Qwen3.8-Flash-Next' }] },
        }),
      )
      expect(evalExpr(enabledMatch[1])).toBe(true)
      expect(evalExpr(modelsMatch[1])).toEqual([{ provider: 'vllmc', model: 'Qwen3.8-Flash-Next' }])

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
