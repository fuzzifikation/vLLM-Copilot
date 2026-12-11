/**
 * Default any-to-any subagent model authorization (`dsh/plugin/subagent-models.js`,
 * `dsh/plugin/cordis.patch.yml`, and `snapshot.ts` wiring).
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  POLICY_EVENT_TYPE,
  SUBAGENT_SETTINGS_ID,
  apply,
  authorizeFreshSession,
  collectAllLiveRoutes,
  hasUserSubagentOverride,
  isAllowAllByDefault,
} from '../../dsh/plugin/subagent-models.js'
import * as pluginSnapshot from '../../dsh/plugin/snapshot.js'
import { readBridgeSettings } from '../../src/vscode/harness/settings.js'
import { buildSnapshot, snapshotFingerprint } from '../../src/vscode/harness/snapshot.js'
import { writeSnapshot } from '../../src/vscode/harness/snapshot-writer.js'

const tempDirs = []
function makeTempDir() {
  const dir = mkdtempSync(path.join(tmpdir(), 'vllmc-subagent-models-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop(), { recursive: true, force: true })
})

function makeSession({ origin = 'user', firstLiveSeq = 0, isSeeded = false, inheritedEventCount = 0, events = [] } = {}) {
  const log = [...events]
  const appended = []
  return {
    header: { origin, isSeeded },
    firstLiveSeq,
    inheritedEventCount,
    get seq() {
      return log.length
    },
    eventAt(i) {
      return log[i]
    },
    append(type, data) {
      const ev = { type, data }
      log.push(ev)
      appended.push(ev)
    },
    appended,
  }
}

function makeCtx({ providers = [], modelsByProvider = {}, override = {}, logger } = {}) {
  return {
    llm: {
      listProviders: () => providers,
      listModels: async (id) => {
        const entry = modelsByProvider[id]
        if (typeof entry === 'function') return entry()
        return entry ?? []
      },
    },
    get(name) {
      if (name === 'configEditor') {
        return {
          configuration: () => [{ entry: { options: { id: SUBAGENT_SETTINGS_ID } }, override }],
        }
      }
      return undefined
    },
    logger: logger ?? { info: vi.fn(), warn: vi.fn() },
  }
}

describe('subagent-models plugin', () => {
  it('authorizes every live model across all registered providers by default', async () => {
    const dir = makeTempDir()
    const snap = path.join(dir, 'snapshot.json')
    writeFileSync(snap, JSON.stringify({ subagentAllowAllByDefault: true }))

    const ctx = makeCtx({
      providers: [
        { id: 'vllmc', name: 'vLLM-Copilot' },
        { id: 'github-copilot', name: 'GitHub Copilot' },
        { id: 'openai', name: 'OpenAI' },
      ],
      modelsByProvider: {
        vllmc: [{ id: 'Qwen3.8-Flash-Next' }, { id: 'Qwen3.8-Flash-Next' }, { id: 'openrouter/deepseek' }],
        'github-copilot': [{ id: 'gemini-4-neon' }, { id: 'claude-sonnet-5.5' }],
        openai: [{ id: 'gpt-5' }],
      },
    })
    const session = makeSession()
    await authorizeFreshSession(ctx, { session }, snap)

    expect(session.appended).toEqual([
      {
        type: POLICY_EVENT_TYPE,
        data: {
          allowedModels: [
            { provider: 'vllmc', model: 'Qwen3.8-Flash-Next' },
            { provider: 'vllmc', model: 'openrouter/deepseek' },
            { provider: 'github-copilot', model: 'gemini-4-neon' },
            { provider: 'github-copilot', model: 'claude-sonnet-5.5' },
            { provider: 'openai', model: 'gpt-5' },
          ],
        },
      },
    ])
  })

  it('defaults to enabled when snapshot is missing or omits subagentAllowAllByDefault', () => {
    const dir = makeTempDir()
    expect(isAllowAllByDefault(path.join(dir, 'missing.json'))).toBe(true)

    const omitted = path.join(dir, 'omitted.json')
    writeFileSync(omitted, JSON.stringify({ config: { models: [] } }))
    expect(isAllowAllByDefault(omitted)).toBe(true)

    const disabled = path.join(dir, 'disabled.json')
    writeFileSync(disabled, JSON.stringify({ subagentAllowAllByDefault: false }))
    expect(isAllowAllByDefault(disabled)).toBe(false)
  })

  it('stands aside when snapshot explicitly disables subagentAllowAllByDefault', async () => {
    const dir = makeTempDir()
    const snap = path.join(dir, 'snapshot.json')
    writeFileSync(snap, JSON.stringify({ subagentAllowAllByDefault: false }))

    const ctx = makeCtx({
      providers: [{ id: 'vllmc' }],
      modelsByProvider: { vllmc: [{ id: 'Qwen3.8-Flash-Next' }] },
    })
    const session = makeSession()
    await authorizeFreshSession(ctx, { session }, snap)
    expect(session.appended).toEqual([])
  })

  it('stands aside when user saved an explicit override in Plugins -> Subagent', async () => {
    const dir = makeTempDir()
    const snap = path.join(dir, 'snapshot.json')
    writeFileSync(snap, JSON.stringify({ subagentAllowAllByDefault: true }))

    const ctxOff = makeCtx({
      providers: [{ id: 'vllmc' }],
      modelsByProvider: { vllmc: [{ id: 'Qwen3.8-Flash-Next' }] },
      override: { enabled: false },
    })
    expect(hasUserSubagentOverride(ctxOff)).toBe(true)
    const sessionOff = makeSession()
    await authorizeFreshSession(ctxOff, { session: sessionOff }, snap)
    expect(sessionOff.appended).toEqual([])

    const ctxCustom = makeCtx({
      providers: [{ id: 'vllmc' }, { id: 'github-copilot' }],
      modelsByProvider: { vllmc: [{ id: 'Qwen3.8-Flash-Next' }], 'github-copilot': [{ id: 'gemini-4-neon' }] },
      override: { enabled: true, allowedModels: [{ provider: 'vllmc', model: 'Qwen3.8-Flash-Next' }] },
    })
    const sessionCustom = makeSession()
    await authorizeFreshSession(ctxCustom, { session: sessionCustom }, snap)
    expect(sessionCustom.appended).toEqual([])
  })

  it('authorizes a resumed blank top-level draft that has never run a turn', async () => {
    const dir = makeTempDir()
    const snap = path.join(dir, 'snapshot.json')
    writeFileSync(snap, JSON.stringify({ subagentAllowAllByDefault: true }))

    const ctx = makeCtx({
      providers: [{ id: 'vllmc' }, { id: 'github-copilot' }],
      modelsByProvider: {
        vllmc: [{ id: 'Qwen3.8-Flash-Next' }],
        'github-copilot': [{ id: 'gemini-4-hydrogen' }],
      },
    })
    // Mirrors a pre-reload blank tab resumed with only permission + end-seed events.
    const blankDraft = makeSession({
      firstLiveSeq: 3,
      events: [
        { type: 'permission/preset' },
        { type: 'sandbox/mode' },
        { type: 'approval/policy' },
        { type: 'session/end-seed' },
      ],
    })
    await authorizeFreshSession(ctx, { session: blankDraft }, snap)
    expect(blankDraft.appended).toEqual([
      {
        type: POLICY_EVENT_TYPE,
        data: {
          allowedModels: [
            { provider: 'vllmc', model: 'Qwen3.8-Flash-Next' },
            { provider: 'github-copilot', model: 'gemini-4-hydrogen' },
          ],
        },
      },
    ])
  })

  it('skips child subagent sessions, started sessions, seeded/forked sessions, and sessions with an existing policy', async () => {
    const dir = makeTempDir()
    const snap = path.join(dir, 'snapshot.json')
    writeFileSync(snap, JSON.stringify({ subagentAllowAllByDefault: true }))

    const ctx = makeCtx({
      providers: [{ id: 'vllmc' }],
      modelsByProvider: { vllmc: [{ id: 'Qwen3.8-Flash-Next' }] },
    })

    for (const session of [
      makeSession({ origin: 'subagent' }),
      makeSession({ firstLiveSeq: 5, events: [{ type: 'turn/start' }] }),
      makeSession({ firstLiveSeq: 5, events: [{ type: 'user/message' }] }),
      makeSession({ isSeeded: true }),
      makeSession({ inheritedEventCount: 4 }),
      makeSession({ events: [{ type: POLICY_EVENT_TYPE, data: { allowedModels: [{ provider: 'vllmc', model: 'other' }] } }] }),
    ]) {
      await authorizeFreshSession(ctx, { session }, snap)
      expect(session.appended).toEqual([])
    }
  })

  it('skips failing providers without blocking healthy ones and never appends an empty policy', async () => {
    const logger = { info: vi.fn(), warn: vi.fn() }
    const ctx = makeCtx({
      providers: [{ id: 'broken' }, { id: 'vllmc' }],
      modelsByProvider: {
        broken: async () => {
          throw new Error('offline')
        },
        vllmc: [{ id: 'Qwen3.8-Flash-Next' }],
      },
      logger,
    })

    const routes = await collectAllLiveRoutes(ctx.llm, logger)
    expect(routes).toEqual([{ provider: 'vllmc', model: 'Qwen3.8-Flash-Next' }])
    expect(logger.warn).toHaveBeenCalledTimes(1)

    const emptyCtx = makeCtx({ providers: [{ id: 'vllmc' }], modelsByProvider: { vllmc: [] } })
    const session = makeSession()
    await authorizeFreshSession(emptyCtx, { session }, path.join(makeTempDir(), 'absent.json'))
    expect(session.appended).toEqual([])
  })

  it('registers agent/created with prepend: true and swallows listener failures', async () => {
    const listeners = []
    const logger = { info: vi.fn(), warn: vi.fn() }
    const ctx = {
      llm: {
        listProviders: () => {
          throw new Error('boom')
        },
        listModels: async () => [],
      },
      on(event, fn, opts) {
        listeners.push({ event, fn, opts })
      },
      logger,
    }
    apply(ctx)
    expect(listeners).toHaveLength(1)
    expect(listeners[0].event).toBe('agent/created')
    expect(listeners[0].opts).toEqual({ prepend: true })

    // Must not throw out of agent/created.
    await expect(listeners[0].fn({ agent: { session: makeSession() } })).resolves.toBeUndefined()
    expect(logger.warn).toHaveBeenCalledTimes(1)
  })
})

describe('snapshot + settings + cordis.patch.yml subagent defaults', () => {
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

  it('exports ./subagent-models in dsh/plugin/package.json pointing at an existing file', () => {
    const manifest = JSON.parse(readFileSync(path.resolve('dsh/plugin/package.json'), 'utf8'))
    expect(manifest.exports['./subagent-models']).toBe('./subagent-models.js')
    expect(existsSync(path.resolve('dsh/plugin', manifest.exports['./subagent-models']))).toBe(true)
  })

  it('evaluates cordis.patch.yml !!js expressions cleanly across VLLMC_SNAPSHOT, DSH_HOME, enabled, disabled, and missing snapshots', () => {
    const patch = readFileSync(path.resolve('dsh/plugin/cordis.patch.yml'), 'utf8')
    expect(patch).toContain("name: '@fuzzifikation/dsh-adapter-vllmc/subagent-models'")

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

      // Missing file -> safe false / []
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

      // Disabled -> false / []
      writeFileSync(
        snap,
        JSON.stringify({
          subagentAllowAllByDefault: false,
          config: { models: [{ id: 'Qwen3.8-Flash-Next' }] },
        }),
      )
      expect(evalExpr(enabledMatch[1])).toBe(false)
      expect(evalExpr(modelsMatch[1])).toEqual([])

      // DSH_HOME fallback when VLLMC_SNAPSHOT is unset
      delete process.env.VLLMC_SNAPSHOT
      process.env.DSH_HOME = dir
      mkdirSync(path.join(dir, 'vllmc'), { recursive: true })
      writeFileSync(
        path.join(dir, 'vllmc', 'snapshot.json'),
        JSON.stringify({ config: { models: [{ id: 'Home-Model' }] } }),
      )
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
