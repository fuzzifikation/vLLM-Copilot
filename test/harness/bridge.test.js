/**
 * Step 3 tripwires. Each test is named for the real breakage it catches, per
 * the project's test doctrine: no ceremony, no implementation mirrors.
 *
 * These run against the TypeScript sources in `src/vscode/harness/` (Vitest
 * resolves the `.js` specifiers to them), so no separate compile step is
 * needed; `npm run compile` and `npm run test:typecheck` own the type gate.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync, existsSync, mkdirSync, utimesSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'

import { bridgePaths, ensureBridgeDirs } from '../../src/vscode/harness/paths.js'
import { compositionIsCurrent, isOlderVersion, Bridge } from '../../src/vscode/harness/bridge.js'
import { acquireStartLock, isStartLockHeld } from '../../src/vscode/harness/start-lock.js'
import { buildSnapshot, snapshotFingerprint } from '../../src/vscode/harness/snapshot.js'
import { writeSnapshot } from '../../src/vscode/harness/snapshot-writer.js'
import { ingestOutbox, drainActiveRequests, emptyOutcome, isProcessAlive } from '../../src/vscode/harness/ingest.js'
import {
  classifyPidRecord,
  findHarnessProcesses,
  findNodeOnPath,
  listLiveEditorWindows,
  probeHarness,
  readPidRecord,
  redactUrl,
  registerEditorWindow,
  resolveHarnessNode,
  Supervisor,
  unregisterEditorWindow,
  writePidRecord,
} from '../../src/vscode/harness/supervisor.js'
import { ensureDshRuntime, isSafeVersionSpec } from '../../src/vscode/harness/runtime.js'
import { ensureAdapterInstalled } from '../../src/vscode/harness/dsh-cli.js'
import { ControlServer } from '../../src/vscode/harness/control-server.js'
import { EmbedProxy } from '../../src/vscode/harness/embed-proxy.js'
import { connect as netConnect } from 'node:net'
import { buildOverlay, mergePatchLayer, decideDefaultModel, patchStatesDefaultModel, PATCH_LAYER_START, PATCH_LAYER_END } from '../../dsh/shared/overlay.mjs'
import { editorsDirFrom, resolveEditorCandidates, resolveEditorEndpoint } from '../../dsh/plugin/editor-registry.js'
import { apply as applyEditorTools } from '../../dsh/plugin/editor-tools.js'
import * as plugin from '../../dsh/plugin/snapshot.js'

let dir = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'dshb-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function paths() {
  const p = bridgePaths(dir)
  ensureBridgeDirs(p)
  return p
}

const registry = {
  servers: [{ id: 'srv-a', serverUrl: 'http://127.0.0.1:8123/v1', displayName: 'Home Box' }],
  models: [
    { id: 'm-1', vllmModelId: 'wire-one', server: 'srv-a', displayName: 'Big Model' },
    { id: 'm-2', vllmModelId: 'wire-two', server: 'srv-a', displayName: 'Small Model' },
  ],
}

describe('snapshot: bridge writes what the plugin reads', () => {
  it('produces a document the real plugin validator accepts, versioned by the plugin', () => {
    const p = paths()
    const payload = buildSnapshot({ ...registry, defaultModelId: 'm-1' })
    const written = writeSnapshot({ snapshotFile: p.snapshot, payload, plugin })
    expect(written.written).toBe(true)
    expect(written.version).toBe(plugin.SNAPSHOT_VERSION)

    // The cross-check that matters: if the bridge and the plugin ever drift on
    // the snapshot shape, dsh boots and then dies on every request. That must
    // be caught here, not by a user watching a spinner.
    const doc = plugin.parseSnapshot(readFileSync(p.snapshot, 'utf8'), 'test')
    // Snapshot ids are display keys, not registry ids: dsh prints the id in
    // its model chip, and registry ids embed hostnames.
    expect(doc.defaultModelId).toBe('Big Model')
    expect(doc.config.models).toHaveLength(2)
  })

  it('catches the vision wipe: capability flags survive the re-key and reach the plugin', () => {
    // Real breakage this catches: a build step that cherry-picks fields would
    // drop `capabilities`, the adapter's gate would read imageInput=false,
    // and every pasted screenshot degrades to placeholder text while the
    // model cheerfully lies about what it sees. The pass-through is the only
    // thing carrying vision, so the whole round trip is proven here.
    const withVision = {
      servers: registry.servers,
      models: [
        { ...registry.models[0], capabilities: { toolCalling: true, imageInput: true } },
        registry.models[1],
      ],
    }
    const payload = buildSnapshot({ ...withVision, defaultModelId: 'm-1' })
    const doc = plugin.parseSnapshot(
      JSON.stringify({ version: plugin.SNAPSHOT_VERSION, ...payload }),
      'vision round trip',
    )
    expect(doc.config.models.find((m) => m.id === 'Big Model').capabilities).toEqual({
      toolCalling: true,
      imageInput: true,
    })
    // A model without the field stays without it: absent is not false, the
    // adapter's core-computed default (text-only) applies unchanged.
    expect(doc.config.models.find((m) => m.id === 'Small Model').capabilities).toBeUndefined()
  })

  it('is a no-op while the registry is unchanged and rewrites when it changes', () => {
    const p = paths()
    const payload = buildSnapshot({ ...registry, defaultModelId: 'm-1' })
    expect(writeSnapshot({ snapshotFile: p.snapshot, payload, plugin }).written).toBe(true)
    const first = readFileSync(p.snapshot, 'utf8')
    const again = buildSnapshot({ ...registry, defaultModelId: 'm-1' })
    expect(writeSnapshot({ snapshotFile: p.snapshot, payload: again, plugin }).written).toBe(false)
    expect(readFileSync(p.snapshot, 'utf8')).toBe(first)

    const changed = buildSnapshot({ ...registry, defaultModelId: 'm-2' })
    expect(writeSnapshot({ snapshotFile: p.snapshot, payload: changed, plugin }).written).toBe(true)
    expect(plugin.parseSnapshot(readFileSync(p.snapshot, 'utf8'), 'test').defaultModelId).toBe('Small Model')
  })

  it('drops a model whose server vanished rather than handing the harness a dead id', () => {
    const warnings = []
    const payload = buildSnapshot({
      servers: registry.servers,
      models: [...registry.models, { id: 'ghost', vllmModelId: 'wire-ghost', server: 'srv-gone' }],
      defaultModelId: 'ghost',
      onWarning: (m) => warnings.push(m),
    })
    expect(payload.config.models.map((m) => m.id)).toEqual(['Big Model', 'Small Model'])
    // The dead default must not survive either, or the harness selects a model 404s.
    expect(payload.defaultModelId).toBe('Big Model')
    expect(warnings.join(' ')).toMatch(/ghost/)
  })

  it('hides models the core verdict found absent, reason and all', () => {
    // Real breakage 2026-10-06: a retired model stayed in the registry, so
    // dsh's picker offered it, and selecting it produced only an error toast.
    // Copilot's own picker had already hidden it; the harness must agree.
    // The verdict itself comes from the core's resolveServedModels — that
    // logic and its {id}-entry normalization canary (the 0.0.12 catalog
    // wipe) are tripwired in the core repo now (companionApi.test.ts).
    const warnings = []
    const payload = buildSnapshot({
      ...registry,
      defaultModelId: 'm-2',
      served: { 'm-2': { state: 'absent', reason: '"wire-two" is not in the list srv-a reports' } },
      onWarning: (m) => warnings.push(m),
    })
    expect(payload.config.models.map((m) => m.id)).toEqual(['Big Model'])
    // The pruned model was the default: it must fall back, not error at boot.
    expect(payload.defaultModelId).toBe('Big Model')
    expect(warnings.join(' ')).toMatch(/Small Model.*not currently served.*wire-two/)
  })

  it('scrubs server URLs out of verdict reasons before they reach log or disk', () => {
    // Real leak: the core reports a failed fetch with the full server URL in
    // the reason, and warnings are written verbatim into the bridge log and
    // snapshot.json. This is a public repo: private hosts never ride along.
    const warnings = []
    buildSnapshot({
      ...registry,
      defaultModelId: 'm-2',
      served: { 'm-2': { state: 'absent', reason: 'fetch http://invisible-host.example:8001/v1/models failed' } },
      onWarning: (m) => warnings.push(m),
    })
    const text = warnings.join(' ')
    expect(text).toMatch(/not currently served/)
    expect(text).not.toMatch(/invisible-host|http/)
  })

  it('never prunes on an unknown answer: only demonstrated absence hides a model', () => {
    // A server that is down, slow, or answered empty must NOT empty the
    // catalog: `unknown` and missing verdicts keep every model offered,
    // exactly the pre-verdict behavior.
    const noVerdict = buildSnapshot({ ...registry })
    expect(noVerdict.config.models).toHaveLength(2)
    const unknown = buildSnapshot({
      ...registry,
      served: { 'm-1': { state: 'unknown', reason: 'could not ask' }, 'm-2': { state: 'unknown' } },
    })
    expect(unknown.config.models).toHaveLength(2)
    // Only when EVERY model is demonstrably absent does the writer refuse.
    expect(() =>
      buildSnapshot({
        ...registry,
        served: { 'm-1': { state: 'absent' }, 'm-2': { state: 'absent' } },
      }),
    ).toThrow(/nothing honest/)
  })

  it('re-keys ids to display names and carries default, aux, and personality across', () => {
    const payload = buildSnapshot({
      ...registry,
      defaultModelId: 'm-1',
      compaction: { modelId: 'm-2', maxTokens: 2048 },
      personalityFile: 'C:\\harness-personality.json',
    })
    expect(payload.config.models.map((m) => m.id)).toEqual(['Big Model', 'Small Model'])
    expect(payload.defaultModelId).toBe('Big Model')
    // Aux choices are written with the NEW key so the plugin can resolve them,
    // under dsh's own purpose string.
    expect(payload.aux.compaction.modelId).toBe('Small Model')
    expect(payload.aux.compaction.maxTokens).toBe(2048)
    // No title entry, and no way to make one: the title model and its output cap
    // are dsh's own settings (`session-title-llm` declares provider, model and
    // maxOutputTokens), so nothing in this snapshot may aim or cap them.
    expect(payload.aux['session-title']).toBeUndefined()
    // The harness personality rides along verbatim - host-resolved and absolute.
    expect(payload.personalityFile).toBe('C:\\harness-personality.json')
    // Requests still carry the wire id untouched (adapter reads vllmModelId).
    expect(payload.config.models[0].vllmModelId).toBe('wire-one')
  })

  it('keeps Copilot personality references OUT of the snapshot (source independence)', () => {
    // The old leak: per-model Copilot personality references flowed into the
    // harness through a resolved map. Now the snapshot personality is ONLY the
    // harness's own session choice. A model entry carrying Copilot fields must
    // not move it, whitespace is Default (no empty path on disk), and absent
    // input means the upstream prompt untouched.
    const models = registry.models.map((m) =>
      m.id === 'm-1' ? { ...m, personality: 'Sarcastic Robot', systemMessageReplacementsFile: 'C:\\copilot.txt' } : m,
    )
    expect(buildSnapshot({ ...registry, models }).personalityFile).toBeUndefined()
    expect(buildSnapshot({ ...registry, models, personalityFile: '  ' }).personalityFile).toBeUndefined()
    const chosen = buildSnapshot({ ...registry, models, personalityFile: 'C:\\harness.txt' })
    expect(chosen.personalityFile).toBe('C:\\harness.txt')
    // The Copilot fields still ride along INSIDE the model entries (the core
    // request path owns them); they simply never become snapshot.personalityFile.
    expect(chosen.config.models.some((m) => m.personality === 'Sarcastic Robot')).toBe(true)
  })

  it('carries the NATIVE persona so every provider gets the voice; an empty persona is Default', () => {
    // The persona is the layer that reaches Copilot-protocol models too (the
    // plugin writes it into dsh's own system prompt), so dropping it silently
    // means a user picks a voice and gets the upstream agent. A whitespace-only
    // template says nothing, so it is Default - no blank section on every prompt.
    const voice = { prefix: 'Be terse and concrete; omit filler.' }
    expect(buildSnapshot({ ...registry }).persona).toBeUndefined()
    expect(buildSnapshot({ ...registry, persona: {} }).persona).toBeUndefined()
    expect(buildSnapshot({ ...registry, persona: { prefix: '   ', suffix: '\n' } }).persona).toBeUndefined()
    expect(buildSnapshot({ ...registry, persona: voice }).persona).toEqual(voice)
    const roast = { prefix: 'Roast the code, never the person.', suffix: 'Sign off in one line.', replaceIdentity: true }
    expect(buildSnapshot({ ...registry, persona: roast }).persona).toEqual(roast)
    // The two prompt layers stay independent: a persona neither implies nor
    // overwrites the dormant wire-side rules file.
    const both = buildSnapshot({ ...registry, persona: voice, personalityFile: 'C:\\harness.txt' })
    expect(both.persona).toEqual(voice)
    expect(both.personalityFile).toBe('C:\\harness.txt')
    // A persona change MUST change the fingerprint, or the writer's
    // unchanged-content shortcut leaves a running harness on the old voice.
    expect(snapshotFingerprint(buildSnapshot({ ...registry, persona: voice }))).not.toBe(snapshotFingerprint(buildSnapshot({ ...registry })))
  })

  it('carries the workspace recording target verbatim; guesses fail closed (chat unaffected)', () => {
    const target = join(process.cwd(), 'synthetic-ws', '.vllm', 'dsh-system-messages.json')
    expect(buildSnapshot({ ...registry, captureFile: target }).captureFile).toBe(target)
    expect(buildSnapshot({ ...registry }).captureFile).toBeUndefined()
    expect(buildSnapshot({ ...registry, captureFile: '   ' }).captureFile).toBeUndefined()
    // Relative is a guess about WHERE raw prompts land - refused, with a word.
    const warned = []
    const guess = buildSnapshot({ ...registry, captureFile: join('.vllm', 'dsh-system-messages.json'), onWarning: (m) => warned.push(m) })
    expect(guess.captureFile).toBeUndefined()
    expect(warned.some((m) => m.includes('absolute') && m.includes('recording'))).toBe(true)
    // Source isolation at the contract level: the harness names its OWN file,
    // never the one Copilot's systemMessageCapture writes.
    expect(target).toContain('dsh-system-messages.json')
    expect(target).not.toContain(join('.vllm', 'system-messages.json'))
  })

  it('uniquifies colliding display names and falls back to the wire id', () => {
    const payload = buildSnapshot({
      servers: registry.servers,
      models: [
        { id: 'a', vllmModelId: 'wire-a', server: 'srv-a', displayName: 'Same' },
        { id: 'b', vllmModelId: 'wire-b', server: 'srv-a', displayName: 'Same' },
        { id: 'c', vllmModelId: 'wire-c', server: 'srv-a' },
      ],
    })
    expect(payload.config.models.map((m) => m.id)).toEqual(['Same', 'Same (2)', 'wire-c'])
  })

  it('keys models by the core rule, and a pruned neighbour cannot rename the survivor', () => {
    // The core's `buildDisplayKeys` is the ONE keying rule, so the Copilot
    // picker, the harness picker and the adapter all say the same name. It
    // runs over every usable model BEFORE the absent-pruning, so the model
    // that stayed keeps the key it always had instead of sliding up a number
    // every time a neighbour goes offline.
    const payload = buildSnapshot({
      servers: registry.servers,
      models: [
        { id: 'a', vllmModelId: 'wire-a', server: 'srv-a', displayName: 'Same' },
        { id: 'b', vllmModelId: 'wire-b', server: 'srv-a', displayName: 'Same' },
      ],
      served: { a: { state: 'absent' } },
    })
    expect(payload.config.models.map((m) => m.id)).toEqual(['Same (2)'])
  })

  it('refuses to write an empty registry instead of a harness with no models', () => {
    expect(() => buildSnapshot({ servers: [], models: [] })).toThrow()
  })
})

describe('pid file: one shared harness, no murdered strangers', () => {
  it('leaves a live harness alone and clears one that died', async () => {
    const p = paths()
    // A real child process, not a made-up pid: pids get recycled, and a bridge
    // that kills whatever number it finds would shoot an unrelated program.
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true })
    child.unref()
    try {
      writePidRecord(p.pid, { pid: child.pid, url: 'http://127.0.0.1:1/', startedAt: new Date().toISOString(), profile: 'vllmc', dshVersion: 'x' })
      expect(isProcessAlive(child.pid)).toBe(true)
      // The URL has to survive the round trip or no second window can adopt.
      expect(readPidRecord(p.pid)?.url).toBe('http://127.0.0.1:1/')

      const live = classifyPidRecord(p.pid)
      expect(live.kind).toBe('live')
      // The point of the whole test: classifying must not kill.
      expect(isProcessAlive(child.pid)).toBe(true)
      expect(existsSync(p.pid)).toBe(true)

      child.kill()
      // POSIX keeps a killed child as a zombie until this process reaps it,
      // and the reap runs on the event loop: await 'exit' instead of burning
      // the budget in a synchronous spin, or signal-0 keeps answering "alive"
      // for a corpse only the kernel's bookkeeping has not buried.
      await new Promise((resolve) => child.once('exit', resolve))

      expect(classifyPidRecord(p.pid)).toMatchObject({ kind: 'stale', pid: child.pid })
      expect(existsSync(p.pid)).toBe(false)
    } finally {
      child.kill()
    }
  })

  it('discards a corrupt pid file instead of wedging every later start', () => {
    const p = paths()
    writeFileSync(p.pid, '{"pid":"not a number"}')
    expect(classifyPidRecord(p.pid)).toEqual({ kind: 'none' })
    expect(existsSync(p.pid)).toBe(false)
  })

  it('adopts a harness another window announced, and forgets one that vanished', () => {
    const p = paths()
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true })
    child.unref()
    try {
      const supervisor = new Supervisor({
        binPath: 'unused',
        dshHome: dir,
        profile: 'vllmc',
        pidFile: p.pid,
        activeDir: p.active,
        dshVersion: 'x',
        log: { info() {}, warn() {} },
      })
      supervisor.adopt({ pid: child.pid, url: 'http://127.0.0.1:9/?token=abc', startedAt: '', profile: 'vllmc', dshVersion: 'x' })
      // Without this the status bar would read "stopped" while turns worked.
      expect(supervisor.running).toBe(true)
      expect(supervisor.adopted).toBe(true)
      expect(supervisor.url).toContain('127.0.0.1:9')

      supervisor.dropAdoption()
      expect(supervisor.running).toBe(false)
      expect(existsSync(p.pid)).toBe(false)
    } finally {
      child.kill()
    }
  })

  it('only believes a pid whose port actually answers', async () => {
    const server = createServer((_req, res) => res.writeHead(503).end('nope'))
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = server.address().port
    try {
      // A refused status is still an answer: the harness is there, the token may not be.
      await expect(probeHarness(`http://127.0.0.1:${port}/?token=x`)).resolves.toBe(true)
      server.close()
      await new Promise((resolve) => server.on('close', resolve))
      await expect(probeHarness(`http://127.0.0.1:${port}/?token=x`)).resolves.toBe(false)
      await expect(probeHarness('')).resolves.toBe(false)
    } finally {
      server.close()
    }
  })

  it('strips the UI auth token from any URL that reaches a log', () => {
    const red = redactUrl('http://127.0.0.1:54321/?token=supersecretvalue')
    expect(red).not.toContain('supersecretvalue')
    expect(red).toContain('127.0.0.1')
  })
})

describe('usage outbox: exactly-once handoff to the ledger owner', () => {
  function record(id, prompt = 10, completion = 2) {
    return {
      recordId: id,
      recordedAt: new Date(Date.parse('2026-01-01T00:00:00Z') + prompt * 1000).toISOString(),
      lastRequest: {
        serverUrl: 'http://127.0.0.1:8123/v1',
        modelId: 'wire-one',
        timestamp: Date.parse('2026-01-01T00:00:00Z'),
        promptTokens: prompt,
        completionTokens: completion,
        totalTokens: prompt + completion,
        cachedTokens: 0,
        reasoningTokens: 1,
      },
    }
  }
  function drop(outboxDir, id, payload = record(id)) {
    writeFileSync(join(outboxDir, `${id}.json`), JSON.stringify(payload))
  }
  /** The ledger's own handoff, with the dedup and reset-barrier contract
   *  `state/externalUsage.ts` implements. State rides on the function so a
   *  test can read what the pass actually mailed. */
  function ledger({ reset = false, throws = false } = {}) {
    const seen = new Set()
    const record = async (records) => {
      if (throws) throw new Error('ledger busy')
      record.calls.push(records.map((r) => r.recordId))
      const out = { accepted: [], duplicate: [], preReset: [], rejected: [] }
      for (const r of records) {
        if (reset) out.preReset.push(r.recordId)
        else if (seen.has(r.recordId)) out.duplicate.push(r.recordId)
        else {
          seen.add(r.recordId)
          out.accepted.push(r.recordId)
        }
      }
      record.acceptedIds = [...record.acceptedIds, ...out.accepted]
      return out
    }
    record.calls = []
    record.acceptedIds = []
    return record
  }

  it('deletes a record only after the owner acknowledges it, exactly once', async () => {
    const p = paths()
    drop(p.outbox, 'r-1')
    drop(p.outbox, 'r-2')
    const record = ledger()
    const first = await ingestOutbox({ outboxDir: p.outbox, quarantineDir: p.quarantine, record })
    expect(first).toMatchObject({ accepted: 2, duplicate: 0, deferred: 0, malformed: 0 })
    expect(readdirSync(p.outbox)).toEqual([])
    expect(record.acceptedIds.sort()).toEqual(['r-1', 'r-2'])

    // Replayed records (crash between ack and delete, or a duplicated write)
    // must be counted once. Double counting would corrupt the user's dashboard.
    drop(p.outbox, 'r-1')
    const replay = await ingestOutbox({ outboxDir: p.outbox, quarantineDir: p.quarantine, record })
    expect(replay).toMatchObject({ accepted: 0, duplicate: 1 })
    expect(record.acceptedIds).toEqual(['r-1', 'r-2'])
    expect(readdirSync(p.outbox)).toEqual([])
  })

  it('keeps records when the ledger handoff throws instead of eating them', async () => {
    const p = paths()
    drop(p.outbox, 'r-9')
    const busy = await ingestOutbox({
      outboxDir: p.outbox,
      quarantineDir: p.quarantine,
      record: ledger({ throws: true }),
    })
    expect(busy).toMatchObject({ deferred: 1, accepted: 0 })
    expect(readdirSync(p.outbox)).toEqual(['r-9.json'])
  })

  it('deletes what the owner refuses as pre-reset, so a cleared dashboard stays cleared', async () => {
    const p = paths()
    drop(p.outbox, 'old-1')
    const outcome = await ingestOutbox({
      outboxDir: p.outbox,
      quarantineDir: p.quarantine,
      record: ledger({ reset: true }),
    })
    expect(outcome).toMatchObject({ preReset: 1, accepted: 0 })
    expect(readdirSync(p.outbox)).toEqual([])
  })

  it('parks a corrupt record in quarantine instead of deleting the user data', async () => {
    const p = paths()
    writeFileSync(join(p.outbox, 'broken.json'), '{not json')
    drop(p.outbox, 'half', { recordId: 'half' })
    // A negative counter is poison the core's own floor refuses; the bridge
    // must catch it HERE, because the ledger counts rejected ids as settled
    // and a mailed poison record is a deleted poison record.
    drop(p.outbox, 'negative', record('negative', -1))
    const handoff = ledger()
    const outcome = await ingestOutbox({ outboxDir: p.outbox, quarantineDir: p.quarantine, record: handoff })
    expect(outcome.malformed).toBe(3)
    expect(handoff.calls).toEqual([]) // nothing half-read reaches the ledger
    expect(readdirSync(p.outbox)).toEqual([])
    expect(readdirSync(p.quarantine).sort()).toEqual(['broken.json', 'half.json', 'negative.json'])
    // Still readable for a human to inspect after the fact.
    expect(readFileSync(join(p.quarantine, 'broken.json'), 'utf8')).toBe('{not json')
  })

  it('deletes what the owner refuses outright, once, instead of retrying forever', async () => {
    const p = paths()
    drop(p.outbox, 'poison')
    const warnings = []
    const refusing = async (records) => ({ accepted: [], duplicate: [], preReset: [], rejected: records.map((r) => r.recordId) })
    const outcome = await ingestOutbox({
      outboxDir: p.outbox,
      quarantineDir: p.quarantine,
      record: refusing,
      log: { info() {}, warn: (m) => warnings.push(m) },
    })
    expect(outcome).toMatchObject({ accepted: 0, rejected: 1, deferred: 0 })
    // "Not mentioned" has to mean "not settled", so a refusal must be explicit
    // and final, or one broken record hammers the ledger every pass.
    expect(readdirSync(p.outbox)).toEqual([])
    expect(warnings.join(' ')).toMatch(/poison/)
  })

  it('is silent and harmless when there is no outbox yet', async () => {
    const p = paths()
    rmSync(p.outbox, { recursive: true, force: true })
    expect(await ingestOutbox({ outboxDir: p.outbox, quarantineDir: p.quarantine, record: ledger() })).toEqual(emptyOutcome())
  })

  it('two windows polling one outbox settle a record exactly once between them', async () => {
    // Multi-window truth: every open window polls this one directory, and
    // two accepts for one record is double-counted money on the dashboard.
    // The claim rename is the arbiter, and the loser of the race moves on.
    const p = paths()
    drop(p.outbox, 'solo')
    const record = ledger()
    const [a, b] = await Promise.all([
      ingestOutbox({ outboxDir: p.outbox, quarantineDir: p.quarantine, record }),
      ingestOutbox({ outboxDir: p.outbox, quarantineDir: p.quarantine, record }),
    ])
    expect(record.acceptedIds).toEqual(['solo'])
    expect(a.accepted + b.accepted).toBe(1)
    expect(readdirSync(p.outbox)).toEqual([])
  })

  it('a record claimed by a window that died falls back into the pool', async () => {
    const p = paths()
    // A pid that existed and exited: the crashed window's claim is evidence,
    // not a life sentence. Left claimed, every later scan (`.json` only)
    // walks past the file and the user's tokens never reach the ledger.
    const dead = spawnSync(process.execPath, ['-e', ''])
    writeFileSync(join(p.outbox, `orphan.json.${dead.pid}.claimed`), JSON.stringify(record('orphan')))
    // A claim by a LIVE window (this one) is NOT recovered: its pass owns it.
    writeFileSync(join(p.outbox, `in-flight.json.${process.pid}.claimed`), JSON.stringify(record('in-flight')))
    const recordFn = ledger()
    const outcome = await ingestOutbox({ outboxDir: p.outbox, quarantineDir: p.quarantine, record: recordFn })
    expect(outcome).toMatchObject({ accepted: 1, deferred: 0, malformed: 0 })
    expect(recordFn.acceptedIds).toEqual(['orphan'])
    // The recovered file was settled; the live window's claim stays put.
    expect(readdirSync(p.outbox)).toEqual([`in-flight.json.${process.pid}.claimed`])
  })

  it('hands a malformed record back to the pool when the quarantine itself refuses', async () => {
    // The quarantine path is a regular file, so `mkdirSync` refuses it - the
    // stand-in for a full disk, a roaming profile mid-sync, or any other
    // denial. The record had already been CLAIMED by rename, and a failed
    // quarantine that also failed to release left it parked under
    // `<id>.json.<pid>.claimed`: a name every later scan ignores, because a
    // `.claimed` file belongs to a live window. The user's tokens sat there
    // uncounted until this window exited - and a window open for a week hides
    // them for a week, with nothing in the log left to find.
    const p = paths()
    rmSync(p.quarantine, { recursive: true, force: true })
    writeFileSync(p.quarantine, 'not a directory')
    writeFileSync(join(p.outbox, 'broken.json'), '{not json')
    const warnings = []
    const outcome = await ingestOutbox({
      outboxDir: p.outbox,
      quarantineDir: p.quarantine,
      record: ledger(),
      log: { info() {}, warn: (message) => warnings.push(message) },
    })
    expect(outcome.malformed).toBe(1)
    // Back in the pool, under the name the harness wrote, so the next pass of
    // any window may quarantine it for real.
    expect(readdirSync(p.outbox)).toEqual(['broken.json'])
    expect(readFileSync(join(p.outbox, 'broken.json'), 'utf8')).toBe('{not json')
    expect(warnings.join(' ')).toMatch(/could not quarantine broken\.json/)
  })

  it('dates a record with no recordedAt by its own request, not by this pass clock', async () => {
    const p = paths()
    const payload = record('no-stamp')
    delete payload.recordedAt
    drop(p.outbox, 'no-stamp', payload)
    const mailed = []
    const outcome = await ingestOutbox({
      outboxDir: p.outbox,
      quarantineDir: p.quarantine,
      record: async (records) => {
        mailed.push(...records)
        return { accepted: records.map((r) => r.recordId), duplicate: [], preReset: [], rejected: [] }
      },
    })
    expect(outcome).toMatchObject({ accepted: 1, malformed: 0 })
    expect(mailed).toHaveLength(1)
    // The ledger's reset barrier compares the NEWER of `recordedAt` and the
    // request timestamp. Filling a missing `recordedAt` with `now` therefore
    // outranks every barrier: the user clears the dashboard, and every
    // stamp-less record still sitting in the outbox folds back into totals they
    // just cleared. Derived from the request itself, it lands when the harness
    // says the request finished and the barrier keeps its teeth.
    expect(mailed[0].recordedAt).toBe(new Date(payload.lastRequest.timestamp).toISOString())
  })
})

describe('drain: a restart never truncates a live turn in silence', () => {
  it('waits for an in-flight marker to clear', async () => {
    const p = paths()
    const marker = join(p.active, '1-live.json')
    writeFileSync(marker, '{}')
    const releasing = setTimeout(() => rmSync(marker, { force: true }), 150)
    const result = await drainActiveRequests(p.active, 4000, { intervalMs: 25 })
    clearTimeout(releasing)
    expect(result).toEqual({ drained: true, remaining: 0 })
  })

  it('reports what it had to cut when the grace runs out', async () => {
    const p = paths()
    writeFileSync(join(p.active, '1-stuck.json'), '{}')
    const result = await drainActiveRequests(p.active, 50, { intervalMs: 10 })
    expect(result).toEqual({ drained: false, remaining: 1 })
  })

  it('counts an unreadable marker as active, because guessing is how turns die', async () => {
    const p = paths()
    writeFileSync(join(p.active, 'junk.json'), '')
    mkdirSync(join(p.active, 'weird.json'))
    expect(readdirSync(p.active)).toHaveLength(2)
    const result = await drainActiveRequests(p.active, 0)
    expect(result.remaining).toBe(2)
  })
})

describe('npm command line: a setting must never become shell syntax', () => {
  // npm on Windows only runs through a shell, and a shell reads `|`, `;` and
  // quotes as instructions. The version comes from a user setting, so this is
  // the one place where input crosses into an executed command line.
  it.each(['1.0.0 | calc', '1.0.0; calc', '1.0.0" & calc &', '$(calc)', '`calc`', ''])(
    'refuses %j before anything is spawned',
    (version) => expect(ensureDshRuntime({ runtimeDir: join(dir, 'runtime'), version })).rejects.toThrow(/refusing|not a safe/),
  )

  it('accepts the shapes it is supposed to accept', () => {
    expect(isSafeVersionSpec('latest')).toBe(true)
    expect(isSafeVersionSpec('0.2.0-rc.2')).toBe(true)
    expect(isSafeVersionSpec('1.2.3')).toBe(true)
    expect(isSafeVersionSpec('^1.0.0')).toBe(false)
    expect(isSafeVersionSpec('1.0.0 | calc')).toBe(false)
  })
})

describe('harness node resolution', () => {
  // Named breakage: inside the extension host process.execPath is Electron,
  // dsh's loader fingerprints V8, sees "-electron.0" and dies before its URL
  // line. Every editor start would fail while every node-run rail stays green.
  it('finds node.exe on PATH on Windows and node elsewhere', () => {
    const win = join(dir, 'win')
    const posix = join(dir, 'posix')
    mkdirSync(win, { recursive: true })
    mkdirSync(posix, { recursive: true })
    writeFileSync(join(win, 'node.exe'), '')
    writeFileSync(join(posix, 'node'), '')
    expect(findNodeOnPath(`${join(dir, 'nope')}${delimiter}${win}${delimiter}${posix}`, 'win32')).toBe(join(win, 'node.exe'))
    // A posix-named file must not satisfy a win32 search, or the spawn dies ENOENT-style.
    expect(findNodeOnPath(`${join(dir, 'nope')}${delimiter}${posix}`, 'win32')).toBeUndefined()
    expect(findNodeOnPath(`${join(dir, 'nope')}${delimiter}${posix}`, 'linux')).toBe(join(posix, 'node'))
    expect(findNodeOnPath(undefined, 'linux')).toBeUndefined()
  })

  it('keeps the real node binary when the caller is not Electron', () => {
    // Vitest runs under plain node: versions.electron is absent, so execPath
    // is honest and PATH must not be consulted at all.
    expect(process.versions.electron).toBeUndefined()
    expect(resolveHarnessNode()).toBe(process.execPath)
  })
})

describe('the editor folder reaches the harness that is running', () => {
  // Named breakage: a second window ADOPTS the first window's harness, and the
  // folder it was standing in never crossed the wire. dsh chooses a new
  // session's workspace from its own registry, so the adopting window kept
  // opening the other window's project and no log said why. The registry belongs
  // to dsh, so the handoff is a call into dsh, not a file we write beside it.
  const folder = process.platform === 'win32' ? 'C:\\proj\\alpha' : '/tmp/proj-alpha'
  const otherFolder = process.platform === 'win32' ? 'C:\\proj\\beta' : '/tmp/proj-beta'
  let server
  let base
  let requests
  let rejectCookie
  let rejectNext
  let breakRoute
  let warnings
  let infos

  /** Stands in for dsh's owner channel: the launch token mints a cookie, then POST. */
  beforeEach(async () => {
    requests = []
    warnings = []
    infos = []
    rejectCookie = false
    rejectNext = 0
    breakRoute = 0
    server = createServer((req, res) => {
      req.resume()
      req.on('end', () => {
        const path = String(req.url).split('?', 1)[0]
        if (req.method === 'GET' && path === '/') {
          requests.push('login')
          // dsh's own shape: a valid root token answers 303 with the signed cookie.
          res.writeHead(303, { location: './', 'set-cookie': 'dsh_owner=secret; Path=/' })
          res.end()
          return
        }
        if (req.method === 'POST' && path === '/api/vllmc.workspace') {
          requests.push('post')
          if (breakRoute) {
            res.writeHead(breakRoute, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ ok: false, error: 'path is not a directory' }))
            return
          }
          const owned = String(req.headers.cookie ?? '').includes('dsh_owner=secret')
          if (!owned || rejectCookie || rejectNext-- > 0) {
            res.writeHead(401).end()
            return
          }
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ ok: true, workspaceId: 'w1', path: folder, title: 'alpha' }))
          return
        }
        res.writeHead(404).end()
      })
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${server.address().port}`
  })
  afterEach(() => server?.close())

  /** A window in the state the bug needed: it adopted a harness it did not start. */
  function adoptingBridge() {
    const bridge = new Bridge({
      paths: bridgePaths(dir),
      dshVersion: '0.0.0',
      registry: async () => {
        throw new Error('a handoff never prepares')
      },
      choices: () => ({}),
      recordUsage: async () => emptyOutcome,
      log: { info: (m) => infos.push(m), warn: (m) => warnings.push(m), error: () => {} },
      editorWorkspaceFolder: () => folder,
    })
    bridge.supervisor.adopt({ pid: 4242, startedAt: new Date().toISOString(), profile: 'vllmc', dshVersion: '0.0.0', url: `${base}/?token=sekret` })
    return bridge
  }

  it('signs in with the launch token and hands over the folder', async () => {
    await adoptingBridge().useEditorWorkspace()
    expect(requests).toEqual(['login', 'post'])
    expect(infos.join(' ')).toContain('alpha')
    expect([...warnings, ...infos].join(' ')).not.toContain('sekret')
  })

  it('keeps the cookie it minted instead of logging in per focus event', async () => {
    const bridge = adoptingBridge()
    await bridge.useEditorWorkspace()
    await bridge.useEditorWorkspace()
    expect(requests).toEqual(['login', 'post', 'post'])
    expect(warnings).toHaveLength(0)
  })

  it('mints a fresh cookie once when the harness refuses the one it holds', async () => {
    const bridge = adoptingBridge()
    await bridge.useEditorWorkspace()
    rejectNext = 1
    await bridge.useEditorWorkspace()
    expect(requests).toEqual(['login', 'post', 'post', 'login', 'post'])
    expect(warnings).toHaveLength(0)
  })

  it('reports dsh own reason and never throws at the caller', async () => {
    breakRoute = 500
    await adoptingBridge().useEditorWorkspace()
    // A refusal must be retried exactly once, not looped: the answer is about
    // the folder, and a second attempt would only delay the honest log line.
    expect(requests).toEqual(['login', 'post'])
    expect(warnings.join(' ')).toContain('path is not a directory')
  })

  it('does not re-ask a folder dsh already declined', async () => {
    // The push also runs on every window focus. Re-litigating a refusal would
    // spend a round trip and a warning line on every click back into the window.
    breakRoute = 500
    const bridge = adoptingBridge()
    await bridge.useEditorWorkspace()
    await bridge.useEditorWorkspace()
    expect(requests).toEqual(['login', 'post'])
    expect(warnings).toHaveLength(1)
  })

  it('names a socket failure without a stack and stops asking', async () => {
    // The address came from a pid record, so it can be a harness that died
    // between the probe and the handoff. A rejected fetch inside start() would
    // fail a harness the user can see is running, and a stack in the log helps
    // nobody diagnose a closed port.
    const bridge = new Bridge({
      paths: bridgePaths(dir),
      dshVersion: '0.0.0',
      registry: async () => ({}),
      choices: () => ({}),
      recordUsage: async () => emptyOutcome,
      log: { info: () => {}, warn: (m) => warnings.push(m), error: () => {} },
      editorWorkspaceFolder: () => folder,
    })
    bridge.supervisor.adopt({ pid: 1, startedAt: new Date().toISOString(), profile: 'vllmc', dshVersion: '0.0.0', url: 'http://127.0.0.1:1/?token=sekret' })
    await bridge.useEditorWorkspace()
    await bridge.useEditorWorkspace()
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toMatch(/would not take this window's folder/)
    // Where the user can act, and nothing that reads as a crash or leaks the token.
    expect(warnings[0]).toContain('127.0.0.1:1')
    expect(warnings[0]).not.toMatch(/sekret/)
    expect(warnings[0].split('\n')).toHaveLength(1)
  })

  it('latches a refusal per folder, so a different folder is still asked', async () => {
    let current = folder
    const bridge = new Bridge({
      paths: bridgePaths(dir),
      dshVersion: '0.0.0',
      registry: async () => ({}),
      choices: () => ({}),
      recordUsage: async () => emptyOutcome,
      log: { info: (m) => infos.push(m), warn: (m) => warnings.push(m), error: () => {} },
      editorWorkspaceFolder: () => current,
    })
    bridge.supervisor.adopt({ pid: 4242, startedAt: new Date().toISOString(), profile: 'vllmc', dshVersion: '0.0.0', url: `${base}/?token=sekret` })
    breakRoute = 500
    await bridge.useEditorWorkspace()
    expect(requests).toEqual(['login', 'post'])
    breakRoute = 0
    current = otherFolder
    await bridge.useEditorWorkspace()
    // The cookie survives the refused folder; only the new one is asked about.
    expect(requests).toEqual(['login', 'post', 'post'])
    expect(warnings).toHaveLength(1)
  })

  it('says nothing when there is no folder or no harness to tell', async () => {
    await adoptingBridge().useEditorWorkspace()
    requests = []
    const folderless = new Bridge({
      paths: bridgePaths(dir),
      dshVersion: '0.0.0',
      registry: async () => ({}),
      choices: () => ({}),
      recordUsage: async () => emptyOutcome,
      log: { info: () => {}, warn: (m) => warnings.push(m), error: () => {} },
      editorWorkspaceFolder: () => undefined,
    })
    folderless.supervisor.adopt({ pid: 4242, startedAt: new Date().toISOString(), profile: 'vllmc', dshVersion: '0.0.0', url: `${base}/?token=sekret` })
    await folderless.useEditorWorkspace()
    expect(requests).toEqual([])
    expect(warnings).toHaveLength(0)
  })
})

describe('overlay: disabled DeepSeek account also disables its client dependents', () => {
  it('disables the notifications client whose declared inject is the disabled account settings UI', () => {
    // Installed 0.3.0-rc.4 manifest for dsh-client-ui-account-notifications:
    // dsh.client.inject includes dsh-client-ui-settings-account. We disable the
    // settings UI, so leaving this client enabled makes the Plugins page report
    // "waiting for activation". Connector accounts are unrelated and stay on.
    const dump = [
      '- id: deepseek-account',
      '  name: dsh-deepseek-account',
      '- id: ui-settings-account',
      "  name: '@deepseek-ai/dsh-client-ui-settings-account'",
      '- id: ui-account-notifications',
      "  name: '@deepseek-ai/dsh-client-ui-account-notifications'",
      '- id: ui-connector-account',
      "  name: '@deepseek-ai/dsh-client-ui-connector-account'",
      '- id: agent-default-model',
      '  config:',
      '    provider: deepseek',
      '    model: v4',
    ].join('\n')
    const { yml } = buildOverlay(dump, { model: 'm-1' })
    expect(yml).toMatch(/^- id: ui-settings-account\n {2}disabled: true$/m)
    expect(yml).toMatch(/^- id: ui-account-notifications\n {2}disabled: true$/m)
    expect(yml).not.toMatch(/^- id: ui-connector-account$/m)
  })
})

describe('overlay: the auxiliary model follows the conversation, not a disabled vendor', () => {
  // Since dsh 0.4.0 the shared `auxiliary-model` row resolves `automatic` by
  // walking `candidates`, and upstream's shipped default names
  // deepseek-account/deepseek-flash and deepseek-official/deepseek-flash. Both
  // providers belong to rows PRIVACY_ROWS forces off on every prepare, so those
  // pairs can never resolve in this composition - and an explicit pair has no
  // fallback at all, so a user who picks one gets a dead route for titles and
  // translation. The empty list states what is true; `automatic` then follows the
  // session's own model (measured on 0.4.0-rc.1).
  const dump = [
    '- id: deepseek-account',
    '  name: dsh-deepseek-account',
    '- id: auxiliary-model',
    "  name: '@deepseek-ai/dsh-auxiliary-model'",
    '- id: agent-default-model',
    '  config:',
    '    provider: deepseek',
    '    model: v4',
  ].join('\n')

  it('empties the candidate list and keeps the upstream automatic policy', () => {
    const { yml } = buildOverlay(dump, { model: 'm-1' })
    expect(yml).toMatch(/^- id: auxiliary-model\n {2}config:\n {4}model: automatic\n {4}candidates: \[\]$/m)
  })

  it('owns model and candidates and carries the row\'s other keys verbatim', () => {
    const upstream = [
      '- id: auxiliary-model',
      '  config:',
      '    model: { provider: deepseek-official, model: deepseek-flash }',
      '    candidates:',
      '      - { provider: deepseek-account, model: deepseek-flash }',
      '    reasoningEffort: low',
    ].join('\n')
    const { yml } = buildOverlay(dump.replace("- id: auxiliary-model\n  name: '@deepseek-ai/dsh-auxiliary-model'", upstream), { model: 'm-1' })
    // One model line, ours; one candidates list, empty; the unrelated key rides along.
    expect(yml.match(/^ {4}model:/gm)).toHaveLength(2)
    expect(yml).not.toContain('deepseek-official')
    expect(yml).toMatch(/^ {4}candidates: \[\]$/m)
    expect(yml).toMatch(/^ {4}reasoningEffort: low$/m)
  })

  it('says nothing about a composition that mounts no auxiliary row', () => {
    const headless = dump.replace("- id: auxiliary-model\n  name: '@deepseek-ai/dsh-auxiliary-model'\n", '')
    const { yml, skipped } = buildOverlay(headless, { model: 'm-1' })
    expect(yml).not.toContain('auxiliary-model')
    expect(skipped).toContain('auxiliary-model (no auxiliary row in this composition: nothing to empty)')
  })
})

describe('overlay: editor tools mount as a phonebook-routed preset child', () => {
  // Named breakages: a mis-indented preset child kills the whole composition
  // at boot (agent-preset/invalid) and the harness comes up as nothing; a
  // dropped carried key silently resets upstream settings; and the mount must
  // carry NEITHER an address NOR a token, because one shared dsh serves every
  // VS Code window — the row that burned in one window's loopback URL made that
  // window own every other window's editor.
  const dump = [
    '- id: deepseek-account',
    '  name: dsh-deepseek-account',
    '- id: ui-settings-general',
    '  config:',
    '    theme: dark',
    '- id: agent-default-model',
    '  config:',
    '    provider: deepseek',
    '    model: v4',
    '    thinkingLevel: high',
    '- id: preset-standard',
    '  config:',
    '    plugins:',
    '      - id: core-tools',
    "        name: '@deepseek-ai/dsh-tool-fs'",
    '        config:',
    '          readOnly: false',
    // The web GUI defaults sessions to `ptc` and offers `cordis` for preset
    // authoring; a mount that only lands on `standard` is invisible to both.
    '- id: preset-ptc',
    '  config:',
    '    plugins:',
    "      - id: persona",
    "        name: '@deepseek-ai/dsh-persona'",
    '- id: preset-cordis',
    '  config:',
    '    plugins:',
    "      - id: persona",
    "        name: '@deepseek-ai/dsh-persona'",
  ].join('\n')

  it('mounts our own editor tool child into every tool-bearing preset', () => {
    const { yml, presetMounts } = buildOverlay(dump, { model: 'm-1', mountEditorTools: true })
    expect(yml).toContain('- id: vllmc-editor-tools')
    expect(yml).toContain("name: 'dsh-adapter-vllmc/editor-tools'")
    // Every tool-bearing preset gets its own child: the GUI's default `ptc`
    // session must see the editor tools exactly like `standard` does.
    expect(yml).toContain('- id: preset-ptc')
    expect(yml).toContain('- id: preset-cordis')
    expect(presetMounts).toEqual(['preset-standard', 'preset-ptc', 'preset-cordis'])
    // Carried config must survive the splice: the sibling child's nested map
    // and the default-model row's untouched key both stay verbatim.
    expect(yml).toContain('readOnly: false')
    expect(yml).toContain('thinkingLevel: high')
    expect(yml).toContain('provider: "vllmc"')
  })

  it('drops a preset child whose package the runtime swap removed (the echo-loop cure)', () => {
    // Measured 2026-12-19 on the 0.2-to-0.3 adoption: 0.3 removed
    // `dsh-tool-office` (upstream `office-kit` replaced it), but the mount
    // restates children from the dump, the dump composes the patch, and the
    // patch carries the previous restatement - so the dead name echoed through
    // every regenerate. dsh 0.3 validates each preset child when a session is
    // created, so the harness booted happily while every New Session died with
    // `agent-preset/invalid: tool-office (@deepseek-ai/dsh-tool-office): never started`.
    const swapDump = [
      '- id: deepseek-account',
      '  name: dsh-deepseek-account',
      '- id: agent-default-model',
      '  config:',
      '    provider: deepseek',
      '    model: v4',
      '- id: preset-standard',
      '  config:',
      '    plugins:',
      "      - id: planning",
      "        name: 'cordis:group'",
      '      - id: tool-office',
      "        name: '@deepseek-ai/dsh-tool-office'",
      '      - id: tool-web',
      "        name: '@deepseek-ai/dsh-tool-web'",
      '        config:',
      '          fetch: true',
    ].join('\n')
    const isInstalled = (name) => name !== '@deepseek-ai/dsh-tool-office'
    const once = buildOverlay(swapDump, { model: 'm-1', mountEditorTools: true, isInstalled })
    expect(once.staleChildren).toEqual([{ row: 'preset-standard', id: 'tool-office', name: '@deepseek-ai/dsh-tool-office' }])
    expect(once.yml).not.toContain('tool-office')
    // Conservative survivors: the virtual group node (an id naming no package)
    // and the sibling child with its whole config block.
    expect(once.yml).toContain("name: 'cordis:group'")
    expect(once.yml).toContain('- id: tool-web')
    expect(once.yml).toContain('fetch: true')
    expect(once.yml).toContain('- id: vllmc-editor-tools')
    // Fixed point: the regenerated layer hands the dump no dead name, so the
    // next prepare finds nothing to drop and never rewrites the file again.
    const twice = buildOverlay(once.yml, { model: 'm-1', mountEditorTools: true, isInstalled })
    expect(twice.staleChildren).toEqual([])
    expect(twice.yml).toBe(once.yml)
    // Without the predicate (the rails, whose profile is always freshly
    // scaffolded against the current runtime) behavior is byte-for-byte the old.
    expect(buildOverlay(swapDump, { model: 'm-1', mountEditorTools: true }).yml).toContain('tool-office')
  })

  it('carries no URL, no port and no bearer token anywhere in the generated layer', () => {
    // The whole point of the phonebook. A generated profile that names one
    // window's loopback address is a profile whose editor belongs to whichever
    // window prepared last, and a bearer token in a file the plugin manager
    // also writes is a credential on disk for a port that already moved.
    const { yml } = buildOverlay(dump, { model: 'm-1', mountEditorTools: true })
    expect(yml).not.toMatch(/127\.0\.0\.1|localhost|Bearer|authorization|token/i)
    expect(yml).not.toMatch(/:\d{2,5}\b/)
    // The child row is name-only: nothing but `id` and `name` per mount.
    for (const block of yml.split('- id: vllmc-editor-tools').slice(1)) {
      expect(block.split('\n')[1]).toBe("        name: 'dsh-adapter-vllmc/editor-tools'")
      expect(block.split('\n')[2]).toMatch(/^      - id: /)
    }
  })

  it('refuses a preset persona that claims DeepSeek or swallows the whole system prompt', () => {
    // Upstream's `preset-chat` ships `prefix: 该助手为DeepSeek…` with `complete: true`,
    // and `complete` means that sentence IS the system prompt: our persona row, the
    // instruction law and every tool description are suppressed with it. This
    // product has no DeepSeek account and no DeepSeek model, so neither half may
    // ride into a profile we generate.
    const chatDump = [
      '- id: deepseek-account',
      '  name: dsh-deepseek-account',
      '- id: agent-default-model',
      '  config:',
      '    provider: deepseek',
      '    model: v4',
      '- id: preset-chat',
      '  config:',
      '    plugins:',
      '      - id: persona',
      "        name: '@deepseek-ai/dsh-persona'",
      '        config:',
      '          prefix: 该助手为DeepSeek，由深度求索公司创造。',
      '          complete: true',
      '          includeRuntimeContext: false',
      '      - id: tool-web',
      "        name: '@deepseek-ai/dsh-tool-web'",
      '        config:',
      '          fetch: true',
    ].join('\n')
    const once = buildOverlay(chatDump, { model: 'm-1', mountEditorTools: true })
    expect(once.presetMounts).toEqual(['preset-chat'])
    // The identity claim and the flag that arms it are gone. What survives is the
    // key that is NOT prompt text: `includeRuntimeContext: false` is the only
    // thing calling `systemPrompt.suppressRuntimeContext()`, which is what keeps
    // dsh's working-directory section out of a Chat session. That is the vendor's
    // own decision for its Chat preset, and an overwrite that dropped the key
    // would quietly reverse it while looking like a clean sanitise.
    expect(once.yml).not.toMatch(/DeepSeek|深度求索|complete:/)
    expect(once.yml).toMatch(/^\s+includeRuntimeContext: false$/m)
    expect(once.yml).toContain('prefix: You are a helpful assistant powered by the {{model}} model.')
    // Only the persona child is rewritten: it keeps the module name that makes its
    // id load something, and the sibling child travels with its config.
    expect(once.yml).toContain("name: '@deepseek-ai/dsh-persona'")
    expect(once.yml).toContain('fetch: true')
    expect(once.yml).toContain('- id: vllmc-editor-tools')
    // A dump that already carries the restatement comes back unchanged, so a second
    // prepare never rewrites the file the plugin manager owns.
    expect(buildOverlay(once.yml, { model: 'm-1', mountEditorTools: true }).yml).toBe(once.yml)

    // Honest presets are carried verbatim, not "improved".
    const honest = [
      '- id: deepseek-account',
      '  name: dsh-deepseek-account',
      '- id: agent-default-model',
      '  config:',
      '    provider: deepseek',
      '    model: v4',
      '- id: preset-standard',
      '  config:',
      '    plugins:',
      '      - id: persona',
      "        name: '@deepseek-ai/dsh-persona'",
      '        config:',
      '          prefix: You are a coding agent powered by the {{model}} model.',
      // `preset-cordis` names the product, not the assistant's identity. Rewriting
      // that would be editing upstream's prose about a fact, so the rule keys on
      // the claim, not on the brand appearing anywhere in the prompt.
      '- id: preset-cordis',
      '  config:',
      '    plugins:',
      '      - id: persona',
      "        name: '@deepseek-ai/dsh-persona'",
      '        config:',
      '          prefix: >-',
      '            You are a coding agent powered by the {{model}} model.',
      '            You help the user customize DeepSeek Harness itself.',
    ].join('\n')
    const honestOut = buildOverlay(honest, { model: 'm-1' }).yml
    expect(honestOut).toContain('prefix: You are a coding agent powered by the {{model}} model.')
    expect(honestOut).toContain('You help the user customize DeepSeek Harness itself.')
    expect(honestOut).toContain("name: '@deepseek-ai/dsh-persona'")
  })

  it('seeds the Preview Notice acknowledgement and carries the row\'s other keys', () => {
    // Without the seed every boot shows a modal whose Continue button can
    // never succeed in a no-account profile (upstream couples the ack to
    // account/settings state this bridge deliberately disables).
    const { yml } = buildOverlay(dump, { model: 'm-1' })
    expect(yml).toContain('- id: ui-settings-general')
    expect(yml).toContain('welcomeNoticeVersion: 2026-09-28.1')
    expect(yml).toContain('theme: dark')
  })

  it('quotes the default model so a display name cannot break or hijack the row', () => {
    // Real breakage: the model is whatever the user typed as displayName.
    // Unquoted, "gpt: fast" turns the line into a nested mapping (dsh
    // rejects the row and the composition dies at boot) and "gpt #1"
    // truncates at the comment marker, aiming a model that does not exist.
    const { yml } = buildOverlay(dump, { model: 'gpt: fast #4' })
    expect(yml).toContain('model: "gpt: fast #4"')
  })

  it('emits no mount without an editor window, so a headless prepare still boots', () => {
    const { yml, presetMounts, skipped } = buildOverlay(dump, { model: 'm-1' })
    expect(yml).not.toContain('vllmc-editor-tools')
    expect(presetMounts).toEqual([])
    expect(skipped.some((s) => s.startsWith('editor tools not mounted'))).toBe(true)
  })

  it('restates the mount on its own output and stays a fixed point', () => {
    const once = buildOverlay(dump, { model: 'm-1', mountEditorTools: true }).yml
    const twice = buildOverlay(once, { model: 'm-1', mountEditorTools: true }).yml
    expect((twice.match(/- id: vllmc-editor-tools/g) || []).length).toBe(3)
    // Idempotent by construction now that the row holds no rotating secret: a
    // second prepare must not rewrite the file the plugin manager owns.
    expect(twice).toBe(once)
    // siblings survive the strip: their config travels with them
    expect(twice).toContain('readOnly: false')
    expect(twice).toContain("name: '@deepseek-ai/dsh-persona'")
    expect(twice).toContain('thinkingLevel: high')
  })

  it('reads nothing at all from the retired mcpEndpoint spelling', () => {
    // The alias is DEAD, not deprecated: `mountEditorTools` is a boolean decided
    // by whether the caller is an editor host, and an endpoint object must mount
    // nothing and leak nothing. A caller passing one any more gets no editor
    // tools and, above all, no window's token in the profile.
    const { yml, presetMounts } = buildOverlay(dump, { model: 'm-1', mcpEndpoint: { url: 'http://127.0.0.1:5599', token: 'tok-123' } })
    expect(presetMounts).toEqual([])
    expect(yml).not.toContain('- id: vllmc-editor-tools')
    expect(yml).not.toContain('tok-123')
    expect(yml).not.toContain('5599')
  })

  it('skips absent preset rows with a warning instead of failing the boot', () => {
    // A profile without the web-app presets must still compose: only the
    // present row mounts; the missing rows surface in `skipped`.
    const stdOnly = dump.slice(0, dump.indexOf('- id: preset-ptc'))
    const once = buildOverlay(stdOnly, { model: 'm-1', mountEditorTools: true })
    expect(once.presetMounts).toEqual(['preset-standard'])
    expect(once.skipped.some((s) => s.startsWith('preset-ptc'))).toBe(true)
    expect(once.skipped.some((s) => s.startsWith('preset-cordis'))).toBe(true)
  })
})

describe('overlay: the default model row carries only a thinking level its model offers', () => {
  // Named breakage (live report 2026-12-11): the bridge aims the row at the
  // snapshot model every prepare but carried `reasoningEffort` in from the dump
  // verbatim, so a level last picked for another model (a Copilot `high`, a
  // DeepSeek level, or a mode since renamed in Model Settings) survived onto a
  // model that does not offer it. dsh cannot validate a default it never
  // validates at create time, so every NEW session opened on the local model
  // displayed that level in its picker and died on the first message with
  // `does not support reasoning effort "high"` until the user hand-picked one.
  const dump = [
    '- id: deepseek-account',
    '  name: dsh-deepseek-account',
    '- id: agent-default-model',
    '  config:',
    '    provider: github-copilot',
    '    model: gpt-6-sol',
    '    reasoningEffort: high',
    '    permissionPreset: default',
    '    routing:',
    '      reasoningEffort: deep-value',
  ].join('\n')
  const local = { model: 'Qwen3.8-Flash-Next', efforts: ['Think-Deep', 'Think-Balanced', 'none'] }

  it('drops a level the aimed-at model does not offer and says so', () => {
    const { yml, effort, effortDropped } = buildOverlay(dump, local)
    expect(yml).toContain('model: "Qwen3.8-Flash-Next"')
    expect(yml).not.toMatch(/^ {4}reasoningEffort:/m)
    expect(effort).toBeUndefined()
    expect(effortDropped).toBe('high')
    // Only the level goes: the row's other keys still ride along verbatim, and
    // so does a deeper level inside a nested map, which is not this row's field.
    expect(yml).toContain('permissionPreset: default')
    expect(yml).toContain('reasoningEffort: deep-value')
  })

  it('keeps a level the aimed-at model does offer, so a real choice survives', () => {
    const carried = dump.replace('reasoningEffort: high', 'reasoningEffort: "none"')
    const { yml, effort, effortDropped } = buildOverlay(carried, local)
    expect(yml).toContain('reasoningEffort: "none"')
    expect(effort).toBe('none')
    expect(effortDropped).toBeUndefined()
  })

  it('handles single-quoted reasoningEffort scalars (drops unsupported, keeps offered, carries escaped quotes verbatim)', () => {
    const dropped = buildOverlay(dump.replace('reasoningEffort: high', "reasoningEffort: 'high'"), local)
    expect(dropped.yml).not.toMatch(/^ {4}reasoningEffort:/m)
    expect(dropped.effort).toBeUndefined()
    expect(dropped.effortDropped).toBe('high')

    const kept = buildOverlay(dump.replace('reasoningEffort: high', "reasoningEffort: 'none'"), local)
    expect(kept.yml).toContain('reasoningEffort: "none"')
    expect(kept.effort).toBe('none')
    expect(kept.effortDropped).toBeUndefined()

    const escaped = buildOverlay(dump.replace('reasoningEffort: high', "reasoningEffort: 'a''b'"), local)
    expect(escaped.yml).toContain("reasoningEffort: 'a''b'")
    expect(escaped.effort).toBeUndefined()
    expect(escaped.effortDropped).toBeUndefined()
  })

  it('certifies nothing when the model\'s levels are unknown', () => {
    // The rails CLI knows the model id but not its modes. No certification means
    // no level, which lets the model's own advertised default apply; guessing a
    // level from another model's vocabulary is exactly the bug above.
    const { yml, effortDropped } = buildOverlay(dump, { model: 'm-1' })
    expect(yml).not.toMatch(/^ {4}reasoningEffort:/m)
    expect(effortDropped).toBe('high')
  })

  it('is a fixed point: a restated layer regenerates byte-identically', () => {
    const kept = buildOverlay(dump, { model: 'm-1', efforts: ['high', 'none'] }).yml
    expect(buildOverlay(kept, { model: 'm-1', efforts: ['high', 'none'] }).yml).toBe(kept)
    const dropped = buildOverlay(dump, local).yml
    expect(buildOverlay(dropped, local).yml).toBe(dropped)
  })

  it('carries a value it cannot read verbatim instead of orphaning its block', () => {
    // A hand-written folded value owns the indented lines under it; deleting
    // just the key line would leave `high` dangling at the row level, and dsh
    // would refuse the whole composition at boot.
    const folded = dump.replace('reasoningEffort: high', 'reasoningEffort: >\n      high')
    const { yml, effort, effortDropped } = buildOverlay(folded, local)
    expect(yml).toContain('reasoningEffort: >')
    expect(yml).toContain('      high')
    expect(effort).toBeUndefined()
    expect(effortDropped).toBeUndefined()
  })
})

describe('editor control channel (MCP)', () => {
  // Named breakages: an unauthenticated loopback server lets any local
  // process drive the user's editor; a lost drain marker lets a registry edit
  // behead a running build; a wrong initialize answer makes the pinned
  // dsh-mcp-client abort before tool discovery, silently killing every
  // editor tool while the harness looks healthy.
  const token = 'test-token-0123456789'
  const quiet = { info() {}, warn() {} }
  const tools = [
    {
      name: 'slow_tool',
      description: 'takes a moment',
      inputSchema: { type: 'object', properties: {} },
      run: async (args) => ({ text: `ran ${args.label ?? 'x'}` }),
    },
  ]
  let server

  afterEach(() => {
    server?.close()
    server = undefined
  })

  function mcpFetch(url, body) {
    return fetch(`${url}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  }

  async function boot(toolList = tools) {
    server = new ControlServer({
      token,
      activeDir: join(dir, 'active'),
      mcp: { tools: () => toolList, serverInfo: { name: 'test-editor', version: '9.9.9' } },
      log: quiet,
    })
    return server.listen()
  }

  it('refuses strangers: no token or wrong token gets 401, no tool ever runs', async () => {
    let ran = 0
    const url = await boot([
      {
        name: 'spy',
        description: 'd',
        inputSchema: {},
        run: async () => {
          ran++
          return { text: 'nope' }
        },
      },
    ])
    const anonymous = await fetch(`${url}/mcp`, { method: 'POST', body: '{}' })
    expect(anonymous.status).toBe(401)
    const wrong = await fetch(`${url}/mcp`, {
      method: 'POST',
      headers: { authorization: 'Bearer nope-not-the-token-0' },
      body: '{}',
    })
    expect(wrong.status).toBe(401)
    expect(ran).toBe(0)
  })

  it('debug-logs every JSON-RPC method and names every tool call (the verbosity ladder)', async () => {
    // Named breakage the ladder prevents: an editor tool "never arriving" is
    // usually the client never calling (mount/token drift after a reload);
    // without per-request debug lines the bridge cannot say who stayed silent.
    const debugs = []
    server = new ControlServer({
      token,
      activeDir: join(dir, 'active'),
      mcp: { tools: () => tools, serverInfo: { name: 'test-editor', version: '9.9.9' } },
      log: { info() {}, warn() {}, debug: (m) => debugs.push(m) },
    })
    const url = await server.listen()
    await mcpFetch(url, { jsonrpc: '2.0', method: 'notifications/initialized' })
    await mcpFetch(url, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    await mcpFetch(url, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'editor_state' } })
    expect(debugs.some((m) => m.includes('notifications/initialized'))).toBe(true)
    expect(debugs.some((m) => m.includes('tools/list'))).toBe(true)
    expect(debugs.some((m) => m.includes('tools/call') && m.includes('editor_state'))).toBe(true)
  })

  it('answers the handshake the pinned client demands: version echo, tool list, 202 notifications, 405 stream probe', async () => {
    const url = await boot()
    const init = await mcpFetch(url, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'probe', version: '1' } },
    })
    expect(init.status).toBe(200)
    const hello = (await init.json()).result
    // The client aborts on any protocol version it did not itself offer.
    expect(hello.protocolVersion).toBe('2025-11-25')
    expect(hello.capabilities.tools).toBeDefined()
    expect(hello.serverInfo.name).toBe('test-editor')
    // Instructions are injected verbatim into every agent's system prompt; bare
    // tool names cause subagents to call unknown tool "run_terminal".
    expect(hello.instructions).toContain('mcp__vllmc_editor__run_terminal')
    expect(hello.instructions).toContain('mcp__vllmc_editor__editor_ask')
    expect(hello.instructions).not.toMatch(/(?<!mcp__vllmc_editor__)\brun_terminal\b/)
    expect(hello.instructions).not.toMatch(/(?<!mcp__vllmc_editor__)\beditor_ask\b/)

    const listed = await mcpFetch(url, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
    expect((await listed.json()).result.tools[0].name).toBe('slow_tool')

    const noted = await mcpFetch(url, { jsonrpc: '2.0', method: 'notifications/initialized', params: {} })
    expect(noted.status).toBe(202)
    expect(await noted.text()).toBe('')

    // The pinned client reads 405 on its SSE probe as "no server-to-client
    // channel" and proceeds without one; DELETE closes a session we never open.
    const stream = await fetch(`${url}/mcp`, { method: 'GET', headers: { authorization: `Bearer ${token}`, accept: 'text/event-stream' } })
    expect(stream.status).toBe(405)
    const close = await fetch(`${url}/mcp`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } })
    expect(close.status).toBe(404)
  })

  it('runs tools, publishes a drain marker while a tool call executes, and removes it after', async () => {
    const activeDir = join(dir, 'active')
    let markerState
    const url = await boot([
      {
        name: 'slow_tool',
        description: 'd',
        inputSchema: {},
        run: async () => {
          markerState = readdirSync(activeDir).filter((n) => n.endsWith('.json'))
          return { text: 'done' }
        },
      },
    ])
    const res = await mcpFetch(url, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'slow_tool', arguments: {} } })
    const out = (await res.json()).result
    expect(out.content[0]).toMatchObject({ type: 'text', text: 'done' })
    expect(out.isError).toBeUndefined()
    expect(markerState).toHaveLength(1)
    expect(readdirSync(activeDir)).toHaveLength(0)
  })

  it('turns tool failures AND unknown tools into readable content, never transport deaths', async () => {
    const url = await boot([
      ...tools,
      {
        name: 'boom',
        description: 'd',
        inputSchema: {},
        run: async () => {
          throw new Error('editor exploded')
        },
      },
    ])
    const failed = (await (await mcpFetch(url, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'boom', arguments: {} } })).json()).result
    expect(failed.isError).toBe(true)
    expect(failed.content[0].text).toMatch(/editor exploded/)
    // An unknown tool must land in the transcript as content the model can
    // correct against, not as an RPC error whose rendering the client decides.
    const ghost = (await (await mcpFetch(url, { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'nope', arguments: {} } })).json()).result
    expect(ghost.isError).toBe(true)
    expect(ghost.content[0].text).toMatch(/no such tool/)
  })

  it('answers garbage with an RPC parse error and unknown paths with 404, keeping ping alive', async () => {
    const url = await boot()
    const headers = { authorization: `Bearer ${token}` }
    const junk = await (await fetch(`${url}/mcp`, { method: 'POST', headers, body: '{oops' })).json()
    expect(junk.error.code).toBe(-32700)
    expect((await fetch(`${url}/v1/secrets`, { headers })).status).toBe(404)
    expect((await fetch(`${url}/v1/ping`, { headers })).status).toBe(200)
  })
})

describe('ensureAdapterInstalled', () => {
  // The real breakage this catches (observed 2026-10-05, user install): pnpm
  // does not re-copy a file: dependency whose version did not change, so the
  // profile kept the previous plugin build forever. The preset child died
  // with "never started", session creation failed, and the Preview Notice
  // acknowledgement stopped persisting.
  function scaffold(opts) {
    const vendor = join(dir, 'vendor', 'dsh-adapter-vllmc')
    const vendorCore = join(dir, 'vendor', 'vllm-copilot-core')
    const modules = join(dir, 'profiles', 'vllmc', 'node_modules')
    const copy = join(modules, 'dsh-adapter-vllmc')
    const copyCore = join(modules, 'vllm-copilot-core')
    mkdirSync(vendor, { recursive: true })
    mkdirSync(vendorCore, { recursive: true })
    mkdirSync(copy, { recursive: true })
    mkdirSync(copyCore, { recursive: true })
    const manifest = JSON.stringify({ name: 'dsh-adapter-vllmc', version: '0.0.1' })
    writeFileSync(join(vendor, 'package.json'), manifest)
    writeFileSync(join(vendor, 'index.js'), 'export const apply = 1')
    writeFileSync(join(vendor, 'extra.js'), 'export const apply = 2')
    writeFileSync(join(vendorCore, 'package.json'), JSON.stringify({ name: 'vllm-copilot-core', version: '1.0.0' }))
    // The stale profile copy: same version stamp, missing the new file.
    writeFileSync(join(copy, 'package.json'), manifest)
    writeFileSync(join(copy, 'index.js'), 'export const apply = 1')
    if (opts.copyHasExtra) writeFileSync(join(copy, 'extra.js'), 'export const apply = 2')
    writeFileSync(join(copyCore, 'package.json'), JSON.stringify({ name: 'vllm-copilot-core', version: '1.0.0' }))
    return { vendor, vendorCore, modules, copy, copyCore }
  }

  function opts(s, run) {
    return {
      binPath: join(dir, 'bin.js'),
      dshHome: dir,
      profile: 'vllmc',
      adapterDir: s.vendor,
      coreDir: s.vendorCore,
      profileModules: s.modules,
      stampFile: join(dir, 'adapter-installed.txt'),
      run,
    }
  }

  it('reinstalls when the stamp matches but the profile copy is an older build', async () => {
    const s = scaffold({ copyHasExtra: false })
    writeFileSync(join(dir, 'adapter-installed.txt'), '0.0.1\n')
    let ran = 0
    // A pnpm-shaped fake: add is a NO-OP while the stale directory exists,
    // exactly the trap that broke real installs.
    await ensureAdapterInstalled(
      opts(s, (o) => {
        ran++
        if (!existsSync(join(s.copy, 'extra.js'))) {
          if (existsSync(s.copy)) return { code: 0, stdout: '', stderr: '' }
          mkdirSync(join(s.copy, '..'), { recursive: true })
          const cp = (from, to) => {
            mkdirSync(to, { recursive: true })
            for (const e of readdirSync(from, { withFileTypes: true })) {
              if (e.isDirectory()) cp(join(from, e.name), join(to, e.name))
              else writeFileSync(join(to, e.name), readFileSync(join(from, e.name)))
            }
          }
          cp(s.vendor, s.copy)
          cp(s.vendorCore, s.copyCore)
        }
        void o
        return { code: 0, stdout: '', stderr: '' }
      }),
    )
    expect(ran).toBe(1)
    expect(existsSync(join(s.copy, 'extra.js'))).toBe(true)
  })

  it('stops the boot instead of running a harness whose plugin tree stayed stale', async () => {
    const s = scaffold({ copyHasExtra: false })
    // A fake reinstall that changes nothing (stubborn stale tree).
    await expect(ensureAdapterInstalled(opts(s, () => ({ code: 0, stdout: '', stderr: '' })))).rejects.toThrow(/stale/)
  })

  it('recovers with pnpm install --force and retries once when pnpm rejects the old store', async () => {
    // Observed 2026-12-21 (user install): a pnpm major upgrade moved the store
    // from v10 to v11, and every plugin add died on ERR_PNPM_UNEXPECTED_STORE
    // forever, because the refusal lives in the profile's node_modules.
    // pnpm's documented cure is `pnpm install --force` (dsh forwards it), and
    // the add then succeeds; the extension must neither wipe the tree itself
    // nor skip the recovery.
    const s = scaffold({ copyHasExtra: false })
    writeFileSync(join(dir, 'adapter-installed.txt'), '0.0.1\n')
    const calls = []
    await ensureAdapterInstalled(opts(s, (o) => {
      calls.push(o.args)
      if (o.args.includes('add')) {
        if (calls.filter((a) => a.includes('add')).length === 1) {
          return { code: 1, stdout: '', stderr: 'Error: ERR_PNPM_UNEXPECTED_STORE\n  \u00d7 adding a new package\n  \u2570\u2500\u25b6 Unexpected store location' }
        }
        const cp = (from, to) => {
          mkdirSync(to, { recursive: true })
          for (const e of readdirSync(from, { withFileTypes: true })) {
            if (e.isDirectory()) cp(join(from, e.name), join(to, e.name))
            else writeFileSync(join(to, e.name), readFileSync(join(from, e.name)))
          }
        }
        cp(s.vendor, s.copy)
        cp(s.vendorCore, s.copyCore)
      }
      return { code: 0, stdout: '', stderr: '' }
    }))
    expect(calls.map((a) => a[3])).toEqual(['add', 'install', 'add'])
    expect(calls[1]).toEqual(['plugin', '--profile', 'vllmc', 'install', '--force'])
    expect(existsSync(join(s.copy, 'extra.js'))).toBe(true)
    expect(readFileSync(join(dir, 'adapter-installed.txt'), 'utf8').trim()).toBe('0.0.1')
  })

  it('does not retry when the pnpm install --force repair itself fails', async () => {
    const s = scaffold({ copyHasExtra: false })
    writeFileSync(join(dir, 'adapter-installed.txt'), '0.0.1\n')
    const calls = []
    await expect(ensureAdapterInstalled(opts(s, (o) => {
      calls.push(o.args)
      if (o.args.includes('install')) return { code: 1, stdout: '', stderr: 'ERR_PNPM_FETCH_404' }
      return { code: 1, stdout: '', stderr: 'Error: ERR_PNPM_UNEXPECTED_STORE\n  \u00d7 adding a new package' }
    }))).rejects.toThrow(/plugin add failed/)
    expect(calls.map((a) => a[3])).toEqual(['add', 'install'])
  })

  it('detects the drift code at the start of a report longer than the error-message tail', async () => {
    // The code sits on the FIRST line; pnpm's help text runs hundreds of
    // characters after it. Truncating the report to its last 1200 characters
    // before matching would hide the code and skip the recovery.
    const s = scaffold({ copyHasExtra: false })
    writeFileSync(join(dir, 'adapter-installed.txt'), '0.0.1\n')
    const longReport = `Error: ERR_PNPM_UNEXPECTED_STORE\n${'help: reinstall your dependencies with "pnpm install".\n'.repeat(80)}${'x'.repeat(4000)}`
    expect(longReport.length).toBeGreaterThan(1200)
    const calls = []
    await ensureAdapterInstalled(opts(s, (o) => {
      calls.push(o.args)
      if (o.args.includes('add')) {
        if (calls.filter((a) => a.includes('add')).length === 1) {
          return { code: 1, stdout: '', stderr: longReport }
        }
        const cp = (from, to) => {
          mkdirSync(to, { recursive: true })
          for (const e of readdirSync(from, { withFileTypes: true })) {
            if (e.isDirectory()) cp(join(from, e.name), join(to, e.name))
            else writeFileSync(join(to, e.name), readFileSync(join(from, e.name)))
          }
        }
        cp(s.vendor, s.copy)
        cp(s.vendorCore, s.copyCore)
      }
      return { code: 0, stdout: '', stderr: '' }
    }))
    expect(calls.map((a) => a[3])).toEqual(['add', 'install', 'add'])
  })

  it('does not wipe or retry a plugin failure that is not the store mismatch', async () => {
    const s = scaffold({ copyHasExtra: false })
    writeFileSync(join(dir, 'adapter-installed.txt'), '0.0.1\n')
    let ran = 0
    await expect(ensureAdapterInstalled(opts(s, () => {
      ran++
      return { code: 1, stdout: '', stderr: 'EPERM: operation not permitted' }
    }))).rejects.toThrow(/plugin add failed/)
    expect(ran).toBe(1)
    expect(existsSync(s.modules)).toBe(true)
  })

  it('does nothing when stamp and copy already match the vendor tree', async () => {
    const s = scaffold({ copyHasExtra: true })
    writeFileSync(join(dir, 'adapter-installed.txt'), '0.0.1\n')
    await expect(ensureAdapterInstalled(opts(s, () => ({ code: 1, stdout: '', stderr: 'must not run' })))).resolves.toBeUndefined()
  })

  it('relinks a profile tree built by another pnpm major even when the adapter is current', async () => {
    // Observed 2026-12-23 (user install): pnpm 12 arrived under a profile built
    // by pnpm 10, and because our adapter was current the whole step no-oped -
    // while dsh's own plugin manager, issuing pnpm mutations from the harness
    // web UI, refused every install with ERR_PNPM_UNEXPECTED_STORE. The market
    // install is not ours to retry, so the tree is healed here, up front.
    const s = scaffold({ copyHasExtra: true })
    writeFileSync(join(dir, 'adapter-installed.txt'), '0.0.1\n')
    // pnpm 10's plain-YAML record, the format a drifted tree is by definition
    // still carrying.
    writeFileSync(join(s.modules, '.modules.yaml'), 'layoutVersion: 5\npackageManager: pnpm@10.28.2\nstoreDir: C:\\\\pnpm-store\\\\v10\n')
    const calls = []
    const probes = []
    await ensureAdapterInstalled({
      ...opts(s, (o) => {
        calls.push(o.args)
        if (o.args.includes('add')) {
          mkdirSync(s.copy, { recursive: true })
          for (const file of ['package.json', 'index.js', 'extra.js']) {
            writeFileSync(join(s.copy, file), readFileSync(join(s.vendor, file)))
          }
          mkdirSync(s.copyCore, { recursive: true })
          writeFileSync(join(s.copyCore, 'package.json'), readFileSync(join(s.vendorCore, 'package.json')))
        }
        return { code: 0, stdout: '', stderr: '' }
      }),
      probePnpmVersion: async () => {
        probes.push(1)
        return '12.30.1'
      },
    })
    expect(calls[0]).toEqual(['plugin', '--profile', 'vllmc', 'install', '--force'])
    expect(calls[1][3]).toBe('add')
    expect(calls.length).toBe(2)
    expect(probes.length).toBe(1)
    expect(existsSync(join(s.copy, 'extra.js'))).toBe(true)
    expect(readFileSync(join(dir, 'adapter-installed.txt'), 'utf8').trim()).toBe('0.0.1')
  })

  it('leaves a tree alone when the same pnpm major built it, in either record format', async () => {
    const s = scaffold({ copyHasExtra: true })
    writeFileSync(join(dir, 'adapter-installed.txt'), '0.0.1\n')
    // pnpm 12 writes the same file as pretty-printed JSON with escaped
    // backslashes, so a reader that only speaks YAML reads a healthy tree as
    // unreadable and a reader that only speaks JSON lies about an old one.
    writeFileSync(join(s.modules, '.modules.yaml'), '{\n  "layoutVersion": 5,\n  "packageManager": "pnpm@12.30.1",\n  "storeDir": "C:\\\\pnpm-store\\\\v11"\n}\n')
    // The probe being consulted at all is the assertion here: a reader that
    // cannot parse the JSON record reads the tree as silent, stays quiet, and
    // lets the market fail instead.
    let probed = 0
    await expect(ensureAdapterInstalled({
      ...opts(s, () => ({ code: 1, stdout: '', stderr: 'must not run' })),
      probePnpmVersion: async () => {
        probed++
        return '12.30.1'
      },
    })).resolves.toBeUndefined()
    expect(probed).toBe(1)
  })

  it('claims no drift when pnpm cannot answer, and never spawns for a tree that says nothing', async () => {
    const s = scaffold({ copyHasExtra: true })
    writeFileSync(join(dir, 'adapter-installed.txt'), '0.0.1\n')
    writeFileSync(join(s.modules, '.modules.yaml'), 'packageManager: pnpm@10.28.2\n')
    let probed = 0
    await expect(ensureAdapterInstalled({
      ...opts(s, () => ({ code: 1, stdout: '', stderr: 'must not run' })),
      probePnpmVersion: async () => {
        probed++
        return undefined
      },
    })).resolves.toBeUndefined()
    expect(probed).toBe(1)
    // No record at all: the probe is not even worth a subprocess.
    const t = scaffold({ copyHasExtra: true })
    rmSync(join(t.modules, '.modules.yaml'), { force: true })
    writeFileSync(join(dir, 'adapter-installed.txt'), '0.0.1\n')
    let probedAgain = 0
    await ensureAdapterInstalled({
      ...opts(t, () => ({ code: 1, stdout: '', stderr: 'must not run' })),
      probePnpmVersion: async () => {
        probedAgain++
        return '12.30.1'
      },
    })
    expect(probedAgain).toBe(0)
  })

  it('stops the boot when the store relink fails, instead of letting dsh eat another refusal', async () => {
    const s = scaffold({ copyHasExtra: true })
    writeFileSync(join(dir, 'adapter-installed.txt'), '0.0.1\n')
    writeFileSync(join(s.modules, '.modules.yaml'), 'packageManager: pnpm@10.28.2\n')
    const calls = []
    await expect(ensureAdapterInstalled({
      ...opts(s, (o) => {
        calls.push(o.args)
        return { code: 1, stdout: '', stderr: 'ERR_PNPM_FETCH_404  Request to pnpm.io failed' }
      }),
      probePnpmVersion: async () => '12.30.1',
    })).rejects.toThrow(/recreating it failed/)
    expect(calls.map((a) => a[3])).toEqual(['install'])
  })

  it('reinstalls when a staged file changes but keeps the same name and byte length', async () => {
    const s = scaffold({ copyHasExtra: true })
    const oldManifest = JSON.stringify({
      name: 'dsh-adapter-vllmc', version: '0.0.1',
      peerDependencies: { '@deepseek-ai/dsh-llm': '0.2.2-rc.5' },
    })
    const newManifest = oldManifest.replace('0.2.2-rc.5', '0.3.0-rc.4')
    expect(newManifest).not.toBe(oldManifest)
    expect(newManifest.length).toBe(oldManifest.length)
    writeFileSync(join(s.vendor, 'package.json'), newManifest)
    writeFileSync(join(s.copy, 'package.json'), oldManifest)
    writeFileSync(join(dir, 'adapter-installed.txt'), '0.0.1\n')
    let ran = 0
    await ensureAdapterInstalled(opts(s, () => {
      ran++
      if (!existsSync(s.copy)) mkdirSync(s.copy, { recursive: true })
      for (const file of ['package.json', 'index.js', 'extra.js']) {
        writeFileSync(join(s.copy, file), readFileSync(join(s.vendor, file)))
      }
      mkdirSync(s.copyCore, { recursive: true })
      writeFileSync(join(s.copyCore, 'package.json'), readFileSync(join(s.vendorCore, 'package.json')))
      return { code: 0, stdout: '', stderr: '' }
    }))
    expect(ran).toBe(1)
    expect(readFileSync(join(s.copy, 'package.json'), 'utf8')).toBe(newManifest)
  })

  it('removes the retired scoped adapter from a profile that also has the current unscoped copy', async () => {
    const s = scaffold({ copyHasExtra: true })
    const legacy = join(s.modules, '@fuzzifikation', 'dsh-adapter-vllmc')
    mkdirSync(legacy, { recursive: true })
    writeFileSync(join(legacy, 'package.json'), JSON.stringify({
      name: '@fuzzifikation/dsh-adapter-vllmc', version: '0.0.4',
      peerDependencies: { '@deepseek-ai/dsh-llm': '0.2.2-rc.5' },
    }))
    const manifestFile = join(dir, 'profiles', 'vllmc', 'package.json')
    writeFileSync(manifestFile, JSON.stringify({
      dependencies: {
        '@fuzzifikation/dsh-adapter-vllmc': 'file:../../vendor/dsh-adapter-vllmc',
        'dsh-adapter-vllmc': 'file:../../vendor/dsh-adapter-vllmc',
      },
      dsh: { profile: { bundles: ['@fuzzifikation/dsh-adapter-vllmc', 'dsh-adapter-vllmc'] } },
    }))
    writeFileSync(join(dir, 'adapter-installed.txt'), '0.0.1\n')
    const calls = []
    await ensureAdapterInstalled(opts(s, (o) => {
      calls.push(o.args)
      if (o.args.includes('remove')) {
        const profile = JSON.parse(readFileSync(manifestFile, 'utf8'))
        delete profile.dependencies['@fuzzifikation/dsh-adapter-vllmc']
        profile.dsh.profile.bundles = profile.dsh.profile.bundles.filter(name => name !== '@fuzzifikation/dsh-adapter-vllmc')
        writeFileSync(manifestFile, JSON.stringify(profile))
      }
      if (o.args.includes('add')) {
        mkdirSync(s.copy, { recursive: true })
        for (const file of ['package.json', 'index.js', 'extra.js']) {
          writeFileSync(join(s.copy, file), readFileSync(join(s.vendor, file)))
        }
        mkdirSync(s.copyCore, { recursive: true })
        writeFileSync(join(s.copyCore, 'package.json'), readFileSync(join(s.vendorCore, 'package.json')))
      }
      return { code: 0, stdout: '', stderr: '' }
    }))
    expect(calls[0]).toEqual(['plugin', '--profile', 'vllmc', 'remove', '@fuzzifikation/dsh-adapter-vllmc'])
    expect(calls.some(args => args.includes('add'))).toBe(true)
    expect(existsSync(legacy)).toBe(false)
    expect(readFileSync(manifestFile, 'utf8')).not.toContain('@fuzzifikation/dsh-adapter-vllmc')
  })
})

describe('startup lock', () => {
  // Real breakage: on editor start every restored window starts at once;
  // without the lock they run concurrent npm installs into one runtime tree
  // and spawn twice, leaving orphans that then kill each other via the sweep.
  it('gives exactly one window the right to start and releases it afterward', async () => {
    const lockFile = join(dir, 'start.lock')
    const pidFile = join(dir, 'dsh.pid')
    const a = await acquireStartLock({ lockFile, pidFile })
    expect(a.kind).toBe('acquired')
    const b = await acquireStartLock({ lockFile, pidFile, waitMs: 300, pollMs: 50 })
    expect(b.kind).toBe('busy')
    a.lock.release()
    const c = await acquireStartLock({ lockFile, pidFile, waitMs: 300, pollMs: 50 })
    expect(c.kind).toBe('acquired')
    c.lock.release()
  })

  it('steals the lock of a dead window instead of waiting out the budget', async () => {
    const lockFile = join(dir, 'start.lock')
    writeFileSync(lockFile, '2147483646\n')
    const won = await acquireStartLock({ lockFile, pidFile: join(dir, 'dsh.pid'), waitMs: 1000, pollMs: 50 })
    expect(won.kind).toBe('acquired')
    won.lock.release()
  })

  it('adopts the finished harness while a live holder still holds the lock', async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200)
      res.end('ok')
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const holder = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { windowsHide: true, stdio: 'ignore' })
    const lockFile = join(dir, 'start.lock')
    writeFileSync(lockFile, `${holder.pid}\n`)
    const pidFile = join(dir, 'dsh.pid')
    writePidRecord(pidFile, {
      pid: holder.pid,
      startedAt: '',
      profile: 'vllmc',
      dshVersion: 'x',
      url: `http://127.0.0.1:${server.address().port}/`,
    })
    try {
      const won = await acquireStartLock({ lockFile, pidFile, waitMs: 5000, pollMs: 50 })
      expect(won.kind).toBe('adopt')
    } finally {
      holder.kill()
      server.close()
    }
  })

  it('catches the blind release: a stolen lock keeps protecting its new holder', async () => {
    // Real breakage: a prepare slower than staleMs loses the lock to a
    // stealer; the original holder's release used to unlink whatever was
    // there, releasing the stealer's live lock to a third window that then
    // runs npm install over the same runtime tree concurrently.
    const lockFile = join(dir, 'start.lock')
    const pidFile = join(dir, 'dsh.pid')
    const first = await acquireStartLock({ lockFile, pidFile, holderPid: 2147483646 })
    expect(first.kind).toBe('acquired')
    const second = await acquireStartLock({ lockFile, pidFile, holderPid: 2147483645, waitMs: 1000, pollMs: 50 })
    expect(second.kind).toBe('acquired')
    first.lock.release()
    expect(existsSync(lockFile)).toBe(true)
    expect(readFileSync(lockFile, 'utf8').trim()).toBe('2147483645')
    second.lock.release()
    expect(existsSync(lockFile)).toBe(false)
  })

  it('does not adopt a harness the caller refuses for composition staleness', async () => {
    // Real breakage: a window that queued behind a restart used to adopt the
    // pre-restart record through the waiting path, borrowing an older build's
    // plugin and skipping the replacement it waited for. The waiting path must
    // obey the same law as the direct one: refuse means keep waiting, busy
    // beats stale.
    const server = createServer((_req, res) => {
      res.writeHead(200)
      res.end('ok')
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const holder = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { windowsHide: true, stdio: 'ignore' })
    const lockFile = join(dir, 'start.lock')
    writeFileSync(lockFile, `${holder.pid}\n`)
    const pidFile = join(dir, 'dsh.pid')
    writePidRecord(pidFile, {
      pid: holder.pid,
      startedAt: '',
      profile: 'vllmc',
      dshVersion: 'x',
      url: `http://127.0.0.1:${server.address().port}/`,
    })
    try {
      const refused = await acquireStartLock({ lockFile, pidFile, waitMs: 300, pollMs: 50, isAdoptable: () => false })
      expect(refused.kind).toBe('busy')
      const accepted = await acquireStartLock({ lockFile, pidFile, waitMs: 5000, pollMs: 50, isAdoptable: () => true })
      expect(accepted.kind).toBe('adopt')
    } finally {
      holder.kill()
      server.close()
    }
  })

  it('reads a held start lock without ever reporting the reader as the holder', () => {
    // Real breakage: the Uninstall gate used to inline this check, and a window
    // whose OWN prepare had taken the lock was refused its own uninstall — the
    // lock it wrote was the reason nothing could be deleted. Same law as
    // `acquireStartLock`, one implementation: self, the dead, and the ancient
    // all name nobody.
    const lockFile = join(dir, 'start.lock')
    const otherLivePid = process.ppid > 0 && process.ppid !== process.pid ? process.ppid : null
    expect(otherLivePid, 'the suite must run under a parent process to prove self-exclusion').not.toBeNull()

    writeFileSync(lockFile, `${process.pid}\n`)
    expect(isStartLockHeld(lockFile)).toBe(false)

    writeFileSync(lockFile, '2147483646\n')
    expect(isStartLockHeld(lockFile)).toBe(false)

    writeFileSync(lockFile, `${otherLivePid}\n`)
    expect(isStartLockHeld(lockFile)).toBe(true)

    // Past the cold-prepare budget a wedged holder stops blocking the home.
    const wedged = Date.now() / 1000 - 901
    utimesSync(lockFile, wedged, wedged)
    expect(isStartLockHeld(lockFile)).toBe(false)
    // The age is what freed it, not the pid: widen the budget and it blocks again.
    expect(isStartLockHeld(lockFile, 3_600_000)).toBe(true)

    rmSync(lockFile, { force: true })
    expect(isStartLockHeld(lockFile)).toBe(false)
    // A torn file is an unheld lock, never a read that throws at a UI command.
    writeFileSync(lockFile, 'not a pid')
    expect(isStartLockHeld(lockFile)).toBe(false)
  })

  it('treats a lock it cannot read as held, because the gate it guards is destructive', () => {
    // The two answers are not symmetric: no file is the ordinary case (nothing
    // was ever started) and must not block an Uninstall, while a file this call
    // cannot READ — Windows says EBUSY/EPERM on a file another process is
    // replacing — says nothing about its holder, and "says nothing" must not
    // delete a harness home out from under a live window's prepare. A directory
    // in the lock's place fails the read on every OS without needing a second
    // process to race us.
    const lockDir = join(dir, 'start.lock')
    mkdirSync(lockDir)
    expect(isStartLockHeld(lockDir)).toBe(true)
    expect(isStartLockHeld(join(dir, 'never-existed.lock'))).toBe(false)
  })
})

describe('supervisor lifecycle around window close', () => {
  function fakeSupervisor(overrides) {
    return new Supervisor({
      binPath: join(dir, 'fake-launcher.js'),
      dshHome: dir,
      profile: 'vllmc',
      pidFile: join(dir, 'dsh.pid'),
      activeDir: join(dir, 'active'),
      dshVersion: 'test',
      log: { info() {}, warn() {} },
      nodePath: process.execPath,
      urlTimeoutMs: 20_000,
      ...overrides,
    })
  }

  it('turns a composition complaint on the harness stderr into exactly one notice', async () => {
    // Named breakage at a version change, both sentences measured in real boots: a
    // profile row that no longer activates, and a plugin built for another dsh that
    // its plugin manager refuses. Either way the harness keeps running with that
    // piece missing, and until now the only place a user could read it was the log
    // panel, in a boot that looked from the outside like a success.
    writeFileSync(
      join(dir, 'loud-launcher.js'),
      [
        "console.error('dsh: warning: 2 entries did not activate')",
        "console.error('Plugin dsh-adapter-vllmc@0.0.5 is incompatible with dsh 0.3.0-rc.4')",
        "console.log('dsh web: http://127.0.0.1:59997/?token=fake')",
        'setInterval(() => {}, 1000)',
        '',
      ].join('\n'),
    )
    const heard = []
    const supervisor = fakeSupervisor({
      binPath: join(dir, 'loud-launcher.js'),
      onCompositionWarning: (line) => heard.push(line),
    })
    // Both lines are written before the URL, and one drain pass reads stdout then
    // stderr synchronously, so they have all landed by the time `start` resolves.
    await supervisor.start()
    expect(heard).toEqual(['dsh: warning: 2 entries did not activate'])
    await supervisor.stop()
  })

  it('reaps detached survivors before every spawn, the ones the editor killed the launcher of', async () => {
    writeFileSync(join(dir, 'fake-launcher.js'), "console.log('dsh web: http://127.0.0.1:59999/?token=fake')\nsetInterval(() => {}, 1000)\n")
    const swept = []
    const supervisor = fakeSupervisor({ sweep: (home) => swept.push(home) })
    const url = await supervisor.start()
    expect(url).toContain('59999')
    expect(swept).toEqual([dir])
    await supervisor.stop()
    expect(swept.length).toBe(2)
  })

  it('starts a boot that died before announcing once more instead of failing the restart', async () => {
    // The observed 2026-12-20 restart failure: a personality-triggered drained
    // restart spawned while the previous process family was still dying, the
    // child exited code 1 with a second, and the manual Start a minute later
    // booted fine. One automatic retry covers exactly that race, and the dead
    // boot's stderr survives it instead of being truncated away.
    writeFileSync(
      join(dir, 'stutter-launcher.js'),
      [
        "const fs = require('node:fs')",
        'const marker = process.env.DSH_STUTTER_MARKER',
        "if (!fs.existsSync(marker)) { fs.writeFileSync(marker, '1'); console.error('boot crashed beside a dying predecessor'); process.exit(1) }",
        "console.log('dsh web: http://127.0.0.1:59995/?token=fake')",
        'setInterval(() => {}, 1000)',
        '',
      ].join('\n'),
    )
    const warns = []
    const supervisor = fakeSupervisor({
      binPath: join(dir, 'stutter-launcher.js'),
      sweep: () => {},
      env: { DSH_STUTTER_MARKER: join(dir, 'stuttered') },
      log: { info() {}, warn: (message) => warns.push(message) },
    })
    const url = await supervisor.start()
    expect(url).toContain('59995')
    expect(warns.some((line) => line.includes('starting it once more'))).toBe(true)
    // The evidence question the failed restart could not answer: the first
    // boot's output is still on disk after the retry replaced it.
    expect(readFileSync(join(dir, 'harness.stderr.log.prev'), 'utf8')).toContain('boot crashed beside a dying predecessor')
    await supervisor.stop()
  })

  it('reports the second early death honestly and never loops the retry', async () => {
    writeFileSync(
      join(dir, 'dead-launcher.js'),
      [
        "const fs = require('node:fs')",
        "fs.appendFileSync(process.env.DSH_DEATH_COUNTER, 'x')",
        "console.error('profile refused')",
        'process.exit(1)',
        '',
      ].join('\n'),
    )
    const counter = join(dir, 'deaths.txt')
    const supervisor = fakeSupervisor({
      binPath: join(dir, 'dead-launcher.js'),
      sweep: () => {},
      env: { DSH_DEATH_COUNTER: counter },
    })
    await expect(supervisor.start()).rejects.toThrow(/exited before reporting a URL[\s\S]*full output: .*harness\.stdout\.log/)
    expect(readFileSync(counter, 'utf8')).toBe('xx')
    expect(readFileSync(join(dir, 'harness.stderr.log.prev'), 'utf8')).toContain('profile refused')
    expect(readFileSync(join(dir, 'harness.stderr.log'), 'utf8')).toContain('profile refused')
  })

  it('a harness that never announces its URL dies with its pid record instead of holding the home', async () => {
    // The silent boot: `dsh.pid` said "live pid, no URL", so no window could
    // adopt the harness, none could show it, and the next window refused to
    // spawn onto a home it believed was busy - forever, with a healthy process
    // holding the port. The timeout now ends the child and erases its record.
    writeFileSync(
      join(dir, 'silent-launcher.js'),
      "require('node:fs').writeFileSync(process.env.DSH_CHILD_PID_OUT, String(process.pid))\nsetInterval(() => {}, 60000)\n",
    )
    const pidFile = join(dir, 'silent.pid')
    const childPidFile = join(dir, 'silent-child.txt')
    const debugs = []
    const supervisor = fakeSupervisor({
      binPath: join(dir, 'silent-launcher.js'),
      pidFile,
      sweep: () => {},
      urlTimeoutMs: 400,
      env: { DSH_CHILD_PID_OUT: childPidFile },
      log: { info() {}, warn() {}, debug: (message) => debugs.push(message) },
    })
    await expect(supervisor.start()).rejects.toThrow(/did not report a URL within 400 ms/)
    const childPid = Number(readFileSync(childPidFile, 'utf8'))
    expect(childPid).toBeGreaterThan(0)
    // Both halves of the cleanup, and the exit event lands a turn after the kill.
    const deadline = Date.now() + 15_000
    while ((isProcessAlive(childPid) || supervisor.running) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100))
    expect(isProcessAlive(childPid)).toBe(false)
    expect(supervisor.running).toBe(false)
    expect(readPidRecord(pidFile)).toBeUndefined()
  })

  it('lets go of the harness it holds without killing it or keeping its corpse', async () => {
    // The shared harness: a window that closes while others are listed calls
    // `release()`, and letting go has to mean LETTING GO. The process and the pid
    // record every other window reads survive; this supervisor stops claiming the
    // process; and the exit of a child it handed over is never the "exited on its
    // own" alarm at a window that already left.
    writeFileSync(join(dir, 'fake-launcher.js'), "console.log('dsh web: http://127.0.0.1:59997/?token=fake')\nsetInterval(() => {}, 1000)\n")
    const pidFile = join(dir, 'release.pid')
    const exits = []
    const supervisor = fakeSupervisor({ pidFile, sweep: () => {}, onUnexpectedExit: (info) => exits.push(info) })
    expect(await supervisor.start()).toContain('59997')
    const record = readPidRecord(pidFile)
    expect(record).toBeDefined()

    supervisor.release()
    expect(supervisor.running).toBe(false)
    expect(supervisor.adopted).toBe(false)
    expect(supervisor.url).toBeUndefined()
    // Untouched: the live process, and the record that is the only way another
    // window can find it.
    expect(isProcessAlive(record.pid)).toBe(true)
    expect(readPidRecord(pidFile)?.pid).toBe(record.pid)

    // Now kill it the way the last window out would: by the record, not through
    // this supervisor, which has already forgotten it.
    try {
      process.kill(record.pid)
    } catch {
      /* it died between the check and here */
    }
    const deadline = Date.now() + 10_000
    while (isProcessAlive(record.pid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100))
    expect(isProcessAlive(record.pid)).toBe(false)
    expect(exits).toEqual([])
    // The child ran WITH the temp folder as its cwd, so Windows holds that folder
    // until the process is reaped: settle before `afterEach` deletes it.
    await new Promise((r) => setTimeout(r, 400))
  })

  it('detaches with file-backed stdio so a released harness keeps logging without EPIPE', async () => {
    // Regression: spawning with anonymous pipes or attached to the extension
    // host killed dsh when its spawning window closed (either host teardown
    // took the child tree down or the broken pipe crashed dsh on the next log).
    writeFileSync(
      join(dir, 'chatty-launcher.js'),
      [
        "console.log('dsh web: http://127.0.0.1:59996/?token=fake')",
        'let n = 0',
        "setInterval(() => { n++; console.log('tick-out-' + n); console.error('tick-err-' + n) }, 40)",
      ].join('\n'),
    )
    const pidFile = join(dir, 'detached.pid')
    const supervisor = fakeSupervisor({ binPath: join(dir, 'chatty-launcher.js'), pidFile, sweep: () => {} })
    expect(await supervisor.start()).toContain('59996')
    const record = readPidRecord(pidFile)
    expect(record).toBeDefined()

    const outLog = join(dir, 'harness.stdout.log')
    const errLog = join(dir, 'harness.stderr.log')
    expect(existsSync(outLog)).toBe(true)
    expect(existsSync(errLog)).toBe(true)

    supervisor.release()
    const sizeBefore = readFileSync(outLog, 'utf8').length
    await new Promise((r) => setTimeout(r, 220))
    expect(isProcessAlive(record.pid)).toBe(true)
    expect(readFileSync(outLog, 'utf8').length).toBeGreaterThan(sizeBefore)
    expect(readFileSync(errLog, 'utf8')).toContain('tick-err-')

    try {
      process.kill(record.pid)
    } catch {
      /* already exited */
    }
    const deadline = Date.now() + 10_000
    while (isProcessAlive(record.pid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100))
    expect(isProcessAlive(record.pid)).toBe(false)
    await new Promise((r) => setTimeout(r, 400))
  })

  it('mirrors every harness line at debug, with the announced URL already redacted', async () => {
    // The URL line is the harness UI's bearer token in plain text, and the
    // boot mirror runs at Debug - the level users are asked to turn on for
    // support, then paste into an issue.
    writeFileSync(
      join(dir, 'loud-launcher.js'),
      "console.log('boot: composing profile')\nconsole.log('dsh web: http://127.0.0.1:59988/?token=supersecretvalue')\nsetInterval(() => {}, 1000)\n",
    )
    const debugs = []
    const supervisor = fakeSupervisor({
      binPath: join(dir, 'loud-launcher.js'),
      sweep: () => {},
      log: { info() {}, warn() {}, debug: (message) => debugs.push(message) },
    })
    await supervisor.start()
    await supervisor.stop()
    expect(debugs.some((m) => m.includes('composing profile'))).toBe(true)
    expect(debugs.some((m) => m.includes('dsh web:') && m.includes('<redacted query>'))).toBe(true)
    expect(debugs.join('\n')).not.toContain('supersecretvalue')
  })

  it('boots without --patch: the patched root include would poison every plugin toggle', async () => {
    // Upstream dsh-app-boot: an include created with a patches config is
    // never recorded as the root Include entry, so every live profile reload
    // (every plugin toggle) afterwards fails with "profile reload requires
    // the root Include entry". The generated rows reach the harness through
    // the profile's own patch layer instead, so the boot flag is gone.
    const argvFile = join(dir, 'argv.txt')
    writeFileSync(
      join(dir, 'argv-launcher.js'),
      "require('node:fs').writeFileSync(process.env.DSH_BRIDGE_ARGV_OUT, process.argv.slice(2).join('\\n'))\n" +
        "console.log('dsh web: http://127.0.0.1:59998/?token=fake')\nsetInterval(() => {}, 1000)\n",
    )
    const supervisor = fakeSupervisor({
      binPath: join(dir, 'argv-launcher.js'),
      sweep: () => {},
      env: { DSH_BRIDGE_ARGV_OUT: argvFile },
    })
    await supervisor.start()
    const args = readFileSync(argvFile, 'utf8').split('\n')
    expect(args).toEqual(['--profile', 'vllmc', '--no-open', '--port', '0'])
    expect(args).not.toContain('--patch')
    await supervisor.stop()
  })

  it('a fresh spawn clears the active-request ghosts the dead harness left behind', async () => {
    // Records carry the writer's pid in the file name; the writer is gone,
    // so the "N requests running" pill and the next drain are haunting a
    // corpse (observed after two mid-turn reloads: ghosts from 20:25 and
    // 14:43 counted against a harness that had just started).
    writeFileSync(
      join(dir, 'ghost-launcher.js'),
      "console.log('dsh web: http://127.0.0.1:59995/?token=fake')\nsetInterval(() => {}, 1000)\n",
    )
    const activeDir = join(dir, 'ghost-active')
    mkdirSync(activeDir, { recursive: true })
    writeFileSync(join(activeDir, '1794062613853-36696-eeade0fc.json'), '{}')
    writeFileSync(join(activeDir, '1794079552160-32632-11a7dfc8.json'), '{}')
    const supervisor = fakeSupervisor({
      binPath: join(dir, 'ghost-launcher.js'),
      sweep: () => {},
      activeDir,
    })
    await supervisor.start()
    expect(readdirSync(activeDir)).toEqual([])
    await supervisor.stop()
  })

  it('closing a borrowing window leaves the borrowed harness, its pid file, and its servers alone', () => {
    const holder = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { windowsHide: true, stdio: 'ignore' })
    const pidFile = join(dir, 'dsh.pid')
    writePidRecord(pidFile, { pid: holder.pid, startedAt: '', profile: 'vllmc', dshVersion: 'x', url: 'http://127.0.0.1:9/' })
    const supervisor = fakeSupervisor({ pidFile, sweep: () => { throw new Error('a borrowing window must not sweep') } })
    supervisor.adopt(readPidRecord(pidFile))
    supervisor.release()
    expect(supervisor.running).toBe(false)
    expect(supervisor.adopted).toBe(false)
    expect(readPidRecord(pidFile)?.pid).toBe(holder.pid)
    expect(isProcessAlive(holder.pid)).toBe(true)
    holder.kill()
  })

  it('cries when the harness dies on its own after announcing its URL, and keeps its silence on a deliberate stop', async () => {
    // The bug: the crash witness re-read the pid file AFTER the exit handler
    // had already unlinked it, so the record always looked "gone", every
    // crash was explained away as another window's stop, and a harness that
    // died with a URL kept wearing a healthy status bar forever. The witness
    // must judge ownership at unlink time, inside the handler.
    writeFileSync(join(dir, 'crash-launcher.js'), "console.log('dsh web: http://127.0.0.1:59993/?token=fake')\nsetTimeout(() => process.exit(7), 100)\n")
    const exits = []
    const crasher = fakeSupervisor({
      binPath: join(dir, 'crash-launcher.js'),
      sweep: () => {},
      onUnexpectedExit: (info) => exits.push(info),
    })
    await crasher.start()
    const deadline = Date.now() + 10_000
    while (exits.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50))
    expect(exits).toEqual([{ code: 7, signal: null }])

    // The same witness stays silent for a stop the user asked for: that
    // exit is deliberate, and screaming "exited on its own" is a false alarm.
    writeFileSync(join(dir, 'stay-launcher.js'), "console.log('dsh web: http://127.0.0.1:59992/?token=fake')\nsetInterval(() => {}, 1000)\n")
    const owner = fakeSupervisor({
      binPath: join(dir, 'stay-launcher.js'),
      sweep: () => {},
      onUnexpectedExit: (info) => exits.push(info),
    })
    await owner.start()
    await owner.stop()
    await new Promise((r) => setTimeout(r, 400))
    expect(exits).toEqual([{ code: 7, signal: null }])
  })

  it('a window that neither started nor adopted anything leaves the other window harness running', async () => {
    // The second-window shutdown bug: `dispose()` asked EVERY window to stop,
    // so a window that had only ever shown the sidebar cleared the owner's pid
    // record and swept this DSH_HOME down - closing window B ended the session
    // window A was still serving, and took its detached servers with it.
    writeFileSync(join(dir, 'long-launcher.js'), "console.log('dsh web: http://127.0.0.1:59991/?token=fake')\nsetInterval(() => {}, 1000)\n")
    const pidFile = join(dir, 'dsh.pid')
    const owner = fakeSupervisor({ binPath: join(dir, 'long-launcher.js'), pidFile, sweep: () => {} })
    await owner.start()
    const ownerPid = readPidRecord(pidFile)?.pid
    expect(ownerPid).toBeGreaterThan(0)

    // Window B: same home, same pid file, never spawned, never adopted.
    const sweeps = vi.fn()
    const stranger = fakeSupervisor({ binPath: join(dir, 'long-launcher.js'), pidFile, sweep: sweeps })
    expect(await stranger.stop({ drainMs: 0 })).toEqual({ drained: true, remaining: 0 })
    expect(readPidRecord(pidFile)?.pid).toBe(ownerPid)
    expect(isProcessAlive(ownerPid)).toBe(true)
    expect(sweeps).not.toHaveBeenCalled()

    // The law guards a LIVE record; it does not disarm the reap. Once the owner
    // is gone there is nothing running under this home, and the sweep of
    // detached survivors the editor killed the launcher of still has to run.
    await owner.stop()
    const successor = fakeSupervisor({ binPath: join(dir, 'long-launcher.js'), pidFile, sweep: sweeps })
    await successor.stop({ drainMs: 0 })
    expect(sweeps).toHaveBeenCalledTimes(1)
  })

  it('does not cry crash when our harness dies after another window took the pid record', async () => {
    // `!info.owned` in supervisor.ts: a window that replaced ours in the record
    // has, by that act, decided this child's fate. Its non-zero exit is that
    // window's deliberate stop, and a "the harness exited on its own" card at
    // the owner - with its Restart button - is a false alarm that kills the
    // replacement. The ownership verdict must therefore be taken inside the
    // exit handler, where only the unlinker still knows whose child it was.
    writeFileSync(join(dir, 'replaced-launcher.js'), "console.log('dsh web: http://127.0.0.1:59990/?token=fake')\nsetTimeout(() => process.exit(3), 400)\n")
    const pidFile = join(dir, 'dsh.pid')
    const exits = []
    const logs = []
    const supervisor = fakeSupervisor({
      binPath: join(dir, 'replaced-launcher.js'),
      pidFile,
      sweep: () => {},
      log: { info: (message) => logs.push(message), warn: (message) => logs.push(message) },
      onUnexpectedExit: (info) => exits.push(info),
    })
    await supervisor.start()
    // A replacement harness records itself HERE while our child is still
    // running - the start lock allows exactly this interleaving.
    writePidRecord(pidFile, {
      pid: process.pid,
      startedAt: new Date().toISOString(),
      profile: 'vllmc',
      dshVersion: 'other-window',
      url: 'http://127.0.0.1:59989/',
    })
    const spared = () => logs.some((line) => line.includes('deliberate stop from another window'))
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline && exits.length === 0 && !spared()) await new Promise((r) => setTimeout(r, 50))
    expect(exits).toEqual([])
    expect(spared()).toBe(true)
    // The replacement's record survives our child's death untouched.
    expect(readPidRecord(pidFile)?.dshVersion).toBe('other-window')
  })
})

describe('profile patch layer merge', () => {
  // The overlay rows and the plugin manager write the SAME file now. The
  // merge is the peace treaty: regeneration must be a fixed point over its
  // own output and must never eat the user's toggles.
  const scaffold = [
    '# Your patch layer for this dsh profile, applied after every bundle layer:',
    '# a top-level YAML array of loader patch entries (id-targeted config',
    '# overrides, disables, and insert lists; `!!js` expressions allowed).',
    '[]',
    '',
  ].join('\n')
  const rows = '# GENERATED by the dsh bridge\n- id: agent-default-model\n  config:\n    provider: "vllmc"\n    model: "m-1"\n'

  it('appends the block, keeps the scaffold comments, drops the bare []', () => {
    const merged = mergePatchLayer(scaffold, rows)
    expect(merged).toContain(PATCH_LAYER_START)
    expect(merged).toContain(PATCH_LAYER_END)
    expect(merged).toContain('!!js')
    expect(merged).not.toMatch(/^\[\]/m)
    expect(merged.indexOf('agent-default-model')).toBeGreaterThan(merged.indexOf(PATCH_LAYER_START))
  })

  it('is a fixed point: regenerating over its own output changes nothing', () => {
    const once = mergePatchLayer(scaffold, rows)
    expect(mergePatchLayer(once, rows)).toBe(once)
  })

  it('keeps plugin-manager rows and keeps them outside the block', () => {
    const toggled = mergePatchLayer(scaffold, rows)
    const withUser = `${toggled}\n- id: '@some/bundle'\n  disabled: true\n`
    const again = mergePatchLayer(withUser, rows)
    expect(again).toContain("@some/bundle")
    expect((again.match(/>>> dsh-bridge generated layer/g) || []).length).toBe(1)
    expect(again.indexOf("@some/bundle")).toBeLessThan(again.indexOf(PATCH_LAYER_START))
  })

  it('rescues DSH-written rows that landed before our trailing marker', () => {
    const dshRows = [
      '- id: ui-cua',
      '  name: "@deepseek-ai/dsh-cua"',
      '  config:',
      '    blockSystemInput: false',
      '- id: ui-theme',
      '  name: "@deepseek-ai/dsh-client-ui-theme"',
      '  config:',
      '    fontSize: 16',
      '- insert:',
      '    - id: user-plugin',
      '      name: "@user/plugin"',
      '',
    ].join('\n')
    const merged = mergePatchLayer(scaffold, rows)
    const trapped = merged.replace(PATCH_LAYER_END, `${dshRows}${PATCH_LAYER_END}`)
    // The shape this fixture asserts against, not a measured fact: DSH's sequence
    // append lands before a trailing comment. One Save in the webview Plugins page
    // against a prepared profile is what would make it a measurement.
    expect(trapped.indexOf('ui-cua')).toBeGreaterThan(trapped.indexOf(PATCH_LAYER_START))
    expect(trapped.indexOf('ui-cua')).toBeLessThan(trapped.indexOf(PATCH_LAYER_END))
    const again = mergePatchLayer(trapped, rows)
    for (const kept of ['ui-cua', 'blockSystemInput: false', 'ui-theme', 'fontSize: 16', 'user-plugin']) {
      expect(again).toContain(kept)
    }
    expect(again.indexOf('ui-cua')).toBeLessThan(again.indexOf(PATCH_LAYER_START))
    expect((again.match(/>>> dsh-bridge generated layer/g) || []).length).toBe(1)
    expect((again.match(/^- id: agent-default-model$/gm) || []).length).toBe(1)
    expect(mergePatchLayer(again, rows)).toBe(again)
  })

  it('swallows a dangling block whose end marker was edited away', () => {
    const broken = mergePatchLayer(scaffold, rows).replace(PATCH_LAYER_END, '# oops, gone')
    const fixed = mergePatchLayer(broken, '# GENERATED\n- id: agent-default-model\n  config:\n    provider: "vllmc"\n    model: "m-2"\n')
    expect(fixed).toContain('model: "m-2"')
    expect(fixed).not.toContain('m-1')
    expect(fixed).not.toContain('oops, gone')
    expect((fixed.match(/>>> dsh-bridge generated layer/g) || []).length).toBe(1)
  })

  it('restores [] when the generated rows are empty', () => {
    expect(mergePatchLayer('', '').trim()).toBe('[]')
    expect(mergePatchLayer(scaffold, '')).toContain('[]')
  })
})

describe('composition: one build, one harness', () => {
  const current = { extensionVersion: '1.2.3', pluginFingerprint: 'abc', vendorCoreExists: true }

  it('refuses adoption when the running composition predates this build', () => {
    expect(compositionIsCurrent({ extensionVersion: '1.2.3', pluginFingerprint: 'abc' }, current)).toBe(true)
    expect(compositionIsCurrent({ extensionVersion: '1.2.2', pluginFingerprint: 'abc' }, current)).toBe(false)
    expect(compositionIsCurrent({ extensionVersion: '1.2.3', pluginFingerprint: 'old' }, current)).toBe(false)
    expect(compositionIsCurrent(undefined, current)).toBe(false)
    expect(compositionIsCurrent({ extensionVersion: '1.2.3', pluginFingerprint: 'abc' }, { ...current, vendorCoreExists: false })).toBe(false)
  })
})

describe('embed proxy (the chromeless-panel door)', () => {
  const quiet = { info() {}, warn() {} }
  // Named breakage this prevents: 0.0.10's webview showed a permanent 401
  // because Chromium refuses to carry the harness's SameSite=Strict session
  // across the webview origin. The proxy carries it server-side instead; if
  // that ever regresses, these tests see a 401 (or a 502 loop) immediately.
  let harness
  let proxy

  afterEach(async () => {
    proxy?.close()
    proxy = undefined
    if (harness) await new Promise((r) => harness.close(r))
    harness = undefined
  })

  function startHarness(sessionId) {
    return new Promise((resolve) => {
      const s = createServer((req, res) => {
        const cookie = req.headers.cookie || ''
        if (req.url.startsWith('/enter')) {
          // The real login: token in, Strict HttpOnly cookie on a 303 — the
          // exact shape dsh-client-connection stamps.
          res.writeHead(303, {
            location: `http://127.0.0.1:${s.address().port}/app`,
            'set-cookie': `sid=${sessionId}; Path=/; HttpOnly; SameSite=Strict`,
          })
          res.end()
          return
        }
        if (req.url === '/') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          res.end('<html><body><h1>APP PAGE</h1></body></html>')
          return
        }
        if (req.url === '/app') {
          if (cookie.includes(`sid=${sessionId}`)) {
            res.writeHead(200, { 'content-type': 'text/plain' })
            res.end(`APP:${sessionId}`)
          } else {
            res.writeHead(401)
            res.end('nope')
          }
          return
        }
        if (req.url === '/go') {
          res.writeHead(303, { location: `http://127.0.0.1:${s.address().port}/app` })
          res.end()
          return
        }
        if (req.url === '/echo' && req.method === 'POST') {
          let body = ''
          req.on('data', (c) => (body += c))
          req.on('end', () => {
            res.writeHead(200, { 'content-type': 'text/plain' })
            res.end(`cookie=${cookie}|body=${body}`)
          })
          return
        }
        res.writeHead(404)
        res.end('404')
      })
      s.on('upgrade', (req, socket) => {
        const cookie = req.headers.cookie || ''
        if (!cookie.includes(`sid=${sessionId}`)) {
          socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
          return
        }
        socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: fake\r\n\r\n')
        socket.write('WSOK')
        // Like any real ws stack: when the peer ends, the accepted leg ends too,
        // or the server's own close would wait on a write-only ghost.
        socket.on('end', () => socket.destroy())
      })
      s.listen(0, '127.0.0.1', () => resolve(s))
    })
  }

  const enterUrl = (s) => `http://127.0.0.1:${s.address().port}/enter?token=tok1`

  it('rides the Strict session a webview browser could never carry', async () => {
    harness = await startHarness('A1')
    proxy = new EmbedProxy({ port: 0, log: quiet })
    const root = await proxy.listen()
    proxy.setTarget(enterUrl(harness))
    const res = await fetch(`${root}/app`)
    expect(await res.text()).toBe('APP:A1')
    // The jar stays server-side: a Set-Cookie here would hand the webview a
    // cookie it could not send back, hiding future breakage behind a half-state.
    expect(res.headers.get('set-cookie')).toBeNull()
  })

  it('replaces any arriving cookie header with the jar and passes POST bodies through', async () => {
    harness = await startHarness('A1')
    proxy = new EmbedProxy({ port: 0, log: quiet })
    const root = await proxy.listen()
    proxy.setTarget(enterUrl(harness))
    const res = await fetch(`${root}/echo`, {
      method: 'POST',
      headers: { cookie: 'junk=1', 'content-type': 'text/plain' },
      body: 'hi',
    })
    expect(await res.text()).toBe('cookie=sid=A1|body=hi')
  })

  it('keeps the browser on the proxy across absolute redirects', async () => {
    harness = await startHarness('A1')
    proxy = new EmbedProxy({ port: 0, log: quiet })
    const root = await proxy.listen()
    proxy.setTarget(enterUrl(harness))
    const res = await fetch(`${root}/go`, { redirect: 'manual' })
    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toBe(`${root}/app`)
  })

  it('relays the WebSocket handshake with the session attached', async () => {
    harness = await startHarness('A1')
    proxy = new EmbedProxy({ port: 0, log: quiet })
    const root = await proxy.listen()
    proxy.setTarget(enterUrl(harness))
    // Warm the jar over plain HTTP first, exactly as the page's boot would.
    expect(await (await fetch(`${root}/app`)).text()).toBe('APP:A1')
    const u = new URL(root)
    const sock = netConnect(Number(u.port), '127.0.0.1')
    const chunks = []
    sock.on('data', (c) => chunks.push(c))
    await new Promise((r) => sock.once('connect', r))
    sock.write('GET /ws HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n')
    const deadline = Date.now() + 3000
    while (Date.now() < deadline && !Buffer.concat(chunks).includes('WSOK')) {
      await new Promise((r) => setTimeout(r, 20))
    }
    const got = Buffer.concat(chunks).toString()
    sock.destroy()
    expect(got).toContain('101 Switching Protocols')
    expect(got).toContain('WSOK')
  })

  it('stamps the title beacon into the index page and nowhere else', async () => {
    harness = await startHarness('A1')
    proxy = new EmbedProxy({ port: 0, log: quiet })
    const root = await proxy.listen()
    proxy.setTarget(enterUrl(harness))
    const page = await (await fetch(`${root}/`)).text()
    expect(page).toContain('APP PAGE')
    expect(page).toContain('dshEmbedTitle')
    expect(page).toContain('dshKey')
    expect(page).toContain('__dsh-key')
    expect(page.indexOf('dshEmbedTitle')).toBeLessThan(page.indexOf('</html>'))
    // Plain passthrough stays byte-identical: no beacon in non-HTML, and
    // not even in HTML that is not the index page.
    const other = await (await fetch(`${root}/app`)).text()
    expect(other).toBe('APP:A1')
  })

  it('takes the title beacon over the same-origin channel without auth', async () => {
    harness = await startHarness('A1')
    const titles = []
    proxy = new EmbedProxy({ port: 0, log: quiet, onTitle: (v, t) => titles.push([v, t]) })
    const root = await proxy.listen()
    // No setTarget, no login: the endpoint writes one string and reads nothing.
    const res = await fetch(`${root}/__dsh-title?v=abc&t=${encodeURIComponent('Dsf Query \u2014 DeepSeek Harness')}`)
    expect(res.status).toBe(204)
    expect(titles).toEqual([['abc', 'Dsf Query \u2014 DeepSeek Harness']])
  })

  it('takes a keyboard chord over the same-origin channel and pre-auth', async () => {
    harness = await startHarness('A1')
    const keys = []
    proxy = new EmbedProxy({ port: 0, log: quiet, onKey: (c) => keys.push(c) })
    const root = await proxy.listen()
    const res = await fetch(`${root}/__dsh-key?c=${encodeURIComponent('Ctrl+Shift+P')}`)
    expect(res.status).toBe(204)
    expect(keys).toEqual(['Ctrl+Shift+P'])
  })

  it('serves 502 while the harness is gone and rides the new one after retarget', async () => {
    harness = await startHarness('A1')
    proxy = new EmbedProxy({ port: 0, log: quiet })
    const root = await proxy.listen()
    proxy.setTarget(enterUrl(harness))
    expect(await (await fetch(`${root}/app`)).text()).toBe('APP:A1')
    await new Promise((r) => harness.close(r))
    harness = undefined
    expect((await fetch(`${root}/app`)).status).toBe(502)
    harness = await startHarness('B2')
    proxy.setTarget(enterUrl(harness))
    expect(await (await fetch(`${root}/app`)).text()).toBe('APP:B2')
  })
})


describe('capture consent gates start and adoption', () => {
  let cdir
  let cpaths
  beforeEach(() => {
    cdir = mkdtempSync(join(tmpdir(), 'vllmc-consent-'))
    cpaths = bridgePaths(cdir)
  })
  afterEach(() => rmSync(cdir, { recursive: true, force: true }))

  const consentBridge = ({ captureEnabled, progress }) =>
    new Bridge({
      paths: cpaths,
      dshVersion: '0.0.0',
      registry: async () => {
        throw new Error('registry must not be reached')
      },
      choices: () => ({}),
      recordUsage: async () => emptyOutcome,
      log: { info: () => {}, warn: () => {}, error: () => {} },
      captureEnabled,
      progress,
    })

  it('refuses to start when the consent marker cannot be written - before any adoption or spawn', async () => {
    ensureBridgeDirs(cpaths)
    mkdirSync(cpaths.captureFlag) // a DIRECTORY where the marker belongs: every write fails
    const errs = []
    const bridge = new Bridge({
      paths: cpaths,
      dshVersion: '0.0.0',
      registry: async () => {
        throw new Error('nope')
      },
      choices: () => ({}),
      recordUsage: async () => emptyOutcome,
      log: { info: () => {}, warn: () => {}, error: (m) => errs.push(m) },
      captureEnabled: () => false,
    })
    await expect(bridge.start()).rejects.toThrow(/recording consent marker could not be written/)
    expect(errs.some((m) => m.includes('could not set the capture-consent marker'))).toBe(true)
  })

  it('writes the marker BEFORE any runtime work when the setting says on', async () => {
    // The progress callback is prepare()'s first step after the consent sync:
    // throwing there proves the marker was already written when the deepest
    // possible failure point was still ahead.
    const bridge = consentBridge({ captureEnabled: () => true, progress: () => { throw new Error('stop-after-consent') } })
    await expect(bridge.start()).rejects.toThrow(/stop-after-consent/)
    expect(readFileSync(cpaths.captureFlag, 'utf8')).toBe('on')
  })

  it('leaves the marker untouched without the editor hook (non-editor rails)', async () => {
    const bridge = consentBridge({ captureEnabled: undefined, progress: () => { throw new Error('stop') } })
    await expect(bridge.start()).rejects.toThrow(/stop/)
    expect(existsSync(cpaths.captureFlag)).toBe(false)
  })
})

/**
 * The editor phonebook, both halves: the writer inside each VS Code window
 * (`supervisor.ts`) and the reader inside the one shared dsh process
 * (`dsh/plugin/editor-registry.js`), plus the tool child that routes by it
 * (`dsh/plugin/editor-tools.js`). These three ARE the multi-window routing: get
 * one of them wrong and a file opens, or a build runs, in somebody else's
 * editor while this window's bar still looks healthy.
 */
describe('editor phonebook: one request, one window (editor-registry.js)', () => {
  // Named breakage: the profile used to burn in whichever window prepared last,
  // so every window's editor tools and every file click landed there.
  const DEAD = 2147483646
  const repoA = join(dir, 'repo-a')
  const repoB = join(dir, 'repo-b')
  const nested = join(repoA, 'packages', 'web')
  let editors = ''
  beforeEach(() => {
    editors = join(dir, 'vllmc', 'editors')
    mkdirSync(editors, { recursive: true })
  })

  /** One window's phonebook file. */
  function publish(id, entry) {
    writeFileSync(join(editors, `${id}.json`), JSON.stringify({ pid: process.pid, focusedAt: 0, folders: [], ...entry }))
  }
  const resolve = (cwd, env = {}) => resolveEditorEndpoint({ editorsDir: editors, cwd, env })
  const ranked = (cwd, env = {}) => resolveEditorCandidates({ editorsDir: editors, cwd, env })

  it('routes to the deepest matching folder, not to the first window that mentions it', () => {
    publish('a', { url: 'http://127.0.0.1:5001', token: 'tok-a', folders: [repoA], focusedAt: 5 })
    publish('b', { url: 'http://127.0.0.1:5002', token: 'tok-b', folders: [nested], focusedAt: 1 })
    // A session inside the sub-package belongs to the sub-package window even
    // though the outer window is the focused one: focus only breaks ties.
    expect(resolve(join(nested, 'src', 'app.ts'))).toEqual({ url: 'http://127.0.0.1:5002', token: 'tok-b', reason: 'folder' })
    // A sibling path of the same repo belongs to the outer window.
    expect(resolve(join(repoA, 'docs', 'note.md'))).toEqual({ url: 'http://127.0.0.1:5001', token: 'tok-a', reason: 'folder' })
    // A sibling FOLDER whose name merely starts with the other's is not inside
    // it: `repo-a` must not swallow `repo-a-b`, or one window hijacks its
    // neighbour's sessions on a prefix that means nothing.
    publish('ab', { url: 'http://127.0.0.1:5003', token: 'tok-ab', folders: [`${repoA}-b`], focusedAt: 0 })
    expect(resolve(`${repoA}-b`, {})).toEqual({ url: 'http://127.0.0.1:5003', token: 'tok-ab', reason: 'folder' })
    expect(resolve(join(repoA, 'docs', 'note.md'))).toEqual({ url: 'http://127.0.0.1:5001', token: 'tok-a', reason: 'folder' })
    expect(resolve(join(nested, 'src', 'app.ts'))).toEqual({ url: 'http://127.0.0.1:5002', token: 'tok-b', reason: 'folder' })
  })

  it('breaks an equal-length match, and a request with no folder, on the last focus', () => {
    publish('a', { url: 'http://127.0.0.1:5001', token: 'tok-a', folders: [repoA], focusedAt: 100 })
    publish('b', { url: 'http://127.0.0.1:5002', token: 'tok-b', folders: [repoA], focusedAt: 200 })
    expect(resolve(join(repoA, 'x.ts')).token).toBe('tok-b')
    expect(resolve().token).toBe('tok-b')
    // The entry a window rewrote when the user clicked into it is the one that
    // answers, which is the whole reason `focusedAt` exists.
    publish('a', { url: 'http://127.0.0.1:5001', token: 'tok-a', folders: [repoA], focusedAt: 300 })
    expect(resolve(join(repoA, 'x.ts')).token).toBe('tok-a')
    expect(resolve(repoB).token).toBe('tok-a')
    // No cwd at all (a status ping, a boot listing) is the folder-less case.
    expect(resolve(undefined).token).toBe('tok-a')
  })

  it('never dials a window whose process is gone, even when it owns the folder', () => {
    // A closed window leaves its file behind with a live-looking port number
    // and a real token; a dead pid is the only honest proof it is not coming.
    publish('gone', { pid: DEAD, url: 'http://127.0.0.1:5001', token: 'tok-a', folders: [repoA], focusedAt: 9999 })
    publish('live', { url: 'http://127.0.0.1:5002', token: 'tok-b', folders: [repoB] })
    expect(resolve(join(repoA, 'x.ts'))).toEqual({ url: 'http://127.0.0.1:5002', token: 'tok-b', reason: 'focus' })
  })

  it('ranks every live window: folder matches deepest first, then focus, then the environment', () => {
    // The callers walk this list until somebody ANSWERS, so the order IS the
    // failover policy. A deaf winner must never be the last window tried.
    publish('outer', { url: 'http://127.0.0.1:5001', token: 'tok-outer', folders: [repoA], focusedAt: 500 })
    publish('nested', { url: 'http://127.0.0.1:5002', token: 'tok-nested', folders: [nested], focusedAt: 1 })
    publish('elsewhere', { url: 'http://127.0.0.1:5003', token: 'tok-else', folders: [repoB], focusedAt: 900 })
    const env = { VLLMC_EDITOR_URL: 'http://127.0.0.1:5099', VLLMC_EDITOR_TOKEN: 'tok-env' }
    expect(
      ranked(join(nested, 'src', 'app.ts'), env).map((c) => [c.token, c.reason]),
    ).toEqual([
      ['tok-nested', 'folder'],
      ['tok-outer', 'folder'],
      ['tok-else', 'focus'],
      ['tok-env', 'env'],
    ])
    // No folder in play: the last-focused window leads, and the environment
    // still never outranks a window that is actually running.
    expect(ranked(undefined, env).map((c) => c.token)).toEqual(['tok-else', 'tok-outer', 'tok-nested', 'tok-env'])
    // A window already listed under this exact URL is not dialed twice: the
    // environment describes the window that spawned dsh, and that window is in
    // the phonebook too whenever it got as far as publishing itself.
    publish('env-twin', { url: 'http://127.0.0.1:5099', token: 'tok-env', folders: [repoA] })
    expect(ranked(repoA, env).filter((c) => c.url === 'http://127.0.0.1:5099')).toHaveLength(1)
  })

  it('puts the launch environment last, and reaches it when no window is alive', () => {
    const env = { VLLMC_EDITOR_URL: 'http://127.0.0.1:5099/', VLLMC_EDITOR_TOKEN: 'tok-env' }
    expect(resolve(repoA, env)).toEqual({ url: 'http://127.0.0.1:5099', token: 'tok-env', reason: 'env' })
    publish('gone', { pid: DEAD, url: 'http://127.0.0.1:5001', token: 'tok-a', folders: [repoA] })
    expect(resolve(repoA, env)).toEqual({ url: 'http://127.0.0.1:5099', token: 'tok-env', reason: 'env' })
    // Half an environment is no endpoint, and an empty phonebook with no
    // environment answers `null` so the caller says "nobody home" instead of
    // guessing a port.
    expect(resolve(repoA, { VLLMC_EDITOR_URL: 'http://127.0.0.1:5099' })).toBeNull()
    expect(resolve(repoA)).toBeNull()
    // One live window outranks the burned-in environment, always.
    publish('live', { url: 'http://127.0.0.1:5002', token: 'tok-b', folders: [repoA] })
    expect(resolve(repoA, env)).toEqual({ url: 'http://127.0.0.1:5002', token: 'tok-b', reason: 'folder' })
  })

  // The drive-letter case is a Windows fact: `normPath` folds case only where the
  // filesystem is case-insensitive, and a POSIX `path.resolve` would read `g:\repo`
  // as a relative path. Asserting it on Linux would assert nonsense, so it runs
  // where it means something.
  const onWindows = process.platform === 'win32' ? it : it.skip
  onWindows('folds a Windows drive letter and case, so the same folder is one folder', () => {
    publish('lower', { url: 'http://127.0.0.1:5001', token: 'tok-lower', folders: ['g:\\repo'], focusedAt: 1 })
    publish('upper', { url: 'http://127.0.0.1:5002', token: 'tok-upper', folders: ['G:\\Repo\\sub'], focusedAt: 9 })
    // The nested window owns the deeper folder, spelled with the other case.
    expect(resolve('G:\\Repo\\sub\\src\\app.ts')).toEqual({ url: 'http://127.0.0.1:5002', token: 'tok-upper', reason: 'folder' })
    // The outer window still owns everything else under its own spelling.
    expect(resolve('g:\\repo\\docs\\note.md')).toEqual({ url: 'http://127.0.0.1:5001', token: 'tok-lower', reason: 'folder' })
    expect(resolve('G:\\REPO\\other')).toEqual({ url: 'http://127.0.0.1:5001', token: 'tok-lower', reason: 'folder' })
    // A drive root is a folder too: `C:/` normalizes to the bare `C:`, and the
    // covering test has to put the separator back before comparing.
    publish('root', { url: 'http://127.0.0.1:5003', token: 'tok-root', folders: ['C:\\'], focusedAt: 0 })
    expect(resolve('C:\\Users\\someone\\file.txt')).toEqual({ url: 'http://127.0.0.1:5003', token: 'tok-root', reason: 'folder' })
  })

  it('answers null, never an exception, to a phonebook it cannot read', () => {
    // This runs inside the dsh process: nothing here may take the harness down.
    writeFileSync(join(editors, 'torn.json'), '{not json')
    writeFileSync(join(editors, 'notoken.json'), JSON.stringify({ pid: process.pid, url: 'http://127.0.0.1:5003', folders: [] }))
    writeFileSync(join(editors, 'nofolders.json'), JSON.stringify({ pid: process.pid, url: 'http://127.0.0.1:5004', token: 't' }))
    writeFileSync(join(editors, 'zeropid.json'), JSON.stringify({ pid: 0, url: 'http://127.0.0.1:5005', token: 't', folders: [] }))
    writeFileSync(join(editors, 'array.json'), '[]')
    writeFileSync(join(editors, 'README.txt'), 'not a window')
    expect(resolve(repoA)).toBeNull()
    // A missing directory is the same honest nothing: a dormant harness home.
    expect(resolveEditorEndpoint({ editorsDir: join(dir, 'nope'), cwd: repoA })).toBeNull()
  })

  it('reads $DSH_HOME/vllmc/editors, the directory the extension writes', () => {
    // The two halves must compute the same path independently: the writer knows
    // its storage directory, the reader only knows the environment dsh got.
    const home = join(dir, 'home')
    expect(editorsDirFrom({ DSH_HOME: home })).toEqual(join(home, 'vllmc', 'editors'))
    expect(editorsDirFrom({ DSH_HOME: '  ' })).toEqual(join(homedir(), '.dsh', 'vllmc', 'editors'))
    const p = bridgePaths(join(dir, 'storage'))
    expect(editorsDirFrom({ DSH_HOME: p.root })).toBe(p.editorsDir)
  })
})

describe('editor phonebook: what a window publishes about itself (supervisor.ts)', () => {
  const entry = (over) => ({
    pid: process.pid,
    url: 'http://127.0.0.1:6001',
    token: 'tok-x',
    folders: [join(dir, 'ws')],
    focusedAt: 1234,
    ...over,
  })
  function phonebook() {
    const d = join(dir, 'editors')
    mkdirSync(d, { recursive: true })
    return d
  }

  it('publishes one file per window, atomically, and takes it back on close', () => {
    const d = phonebook()
    registerEditorWindow(d, 'win-a', entry({}))
    expect(JSON.parse(readFileSync(join(d, 'win-a.json'), 'utf8'))).toEqual(entry({}))
    // A leftover `.tmp` is harmless to a reader, but it is the proof the write
    // went through the rename and not straight onto the live name.
    expect(readdirSync(d)).toEqual(['win-a.json'])
    // The token and the focus stamp rotate every activation and every click:
    // republishing the same id replaces the entry whole, never appends to it.
    registerEditorWindow(d, 'win-a', entry({ token: 'tok-rotated', focusedAt: 9999 }))
    expect(JSON.parse(readFileSync(join(d, 'win-a.json'), 'utf8')).token).toBe('tok-rotated')
    unregisterEditorWindow(d, 'win-a')
    expect(existsSync(join(d, 'win-a.json'))).toBe(false)
    // A window that never published, or whose folder is gone, has nothing to
    // take back — and closing must not be the thing that throws.
    unregisterEditorWindow(d, 'win-b')
    unregisterEditorWindow(join(dir, 'no-such-dir'), 'win-b')
  })

  it('lists every window that can still answer and prunes the ones that cannot', () => {
    const d = phonebook()
    registerEditorWindow(d, 'live', entry({}))
    registerEditorWindow(d, 'gone', entry({ pid: 2147483646, url: 'http://127.0.0.1:6002' }))
    writeFileSync(join(d, 'torn.json'), '{')
    writeFileSync(join(d, 'notes.txt'), 'not a window')
    expect(listLiveEditorWindows(d).map((w) => w.id)).toEqual(['live'])
    // A dead entry still carries a token for a port nobody owns, and a future
    // process can take that port: this pass is the only thing that ever removes it.
    expect(existsSync(join(d, 'gone.json'))).toBe(false)
    expect(existsSync(join(d, 'torn.json'))).toBe(false)
    expect(existsSync(join(d, 'notes.txt'))).toBe(true)
    // The asking window is not another window, and no folder is nobody.
    registerEditorWindow(d, 'me', entry({ url: 'http://127.0.0.1:6003' }))
    expect(listLiveEditorWindows(d, 'me').map((w) => w.id)).toEqual(['live'])
    expect(listLiveEditorWindows(join(dir, 'nothing-here'))).toEqual([])
  })

  it('refuses to answer for a phonebook it cannot read', () => {
    // The disposer that decides "am I the last window out?" reads this list, and
    // an empty list means it may tree-kill the shared harness. So a directory
    // that does not exist is an honest `[]`, while a directory that cannot be
    // READ throws: the caller leaves the harness running rather than act on a
    // thing it never managed to look at. A file where the folder belongs fails
    // `readdir` on every platform without needing to win a permissions race.
    const impostor = join(dir, 'not-a-folder')
    writeFileSync(impostor, 'a file, not the editors directory')
    expect(() => listLiveEditorWindows(impostor)).toThrow()
    expect(listLiveEditorWindows(join(dir, 'nothing-here'))).toEqual([])
  })
})

describe('editor tool child: lists one window, dials the caller window', () => {
  // Named breakage: the tool LIST is identical in every window, so a mount that
  // lists once and dials that same address forever silently runs builds, terminal
  // commands and file opens in the wrong editor. The executor must re-resolve.
  const TOOL = 'run_terminal'
  let servers = []
  let editors = ''
  let sessions = {}
  let folderA = ''
  let folderB = ''

  beforeEach(() => {
    editors = join(dir, 'vllmc', 'editors')
    mkdirSync(editors, { recursive: true })
    folderA = join(dir, 'ws-a')
    folderB = join(dir, 'ws-b')
    mkdirSync(join(dir, 'active'), { recursive: true })
    sessions = { 's-a': folderA, 's-b': folderB }
  })
  afterEach(() => {
    for (const s of servers) s.close()
    servers = []
  })

  /** A live VS Code window: a real ControlServer plus its phonebook entry. */
  async function window(id, folders, focusedAt, toolNames = [TOOL], run) {
    const token = `tok-${id}`
    const stats = { resolve: 0, run: 0 }
    const server = new ControlServer({
      token,
      activeDir: join(dir, 'active'),
      mcp: {
        serverInfo: { name: `win-${id}`, version: '1' },
        tools: () => {
          stats.resolve++
          return toolNames.map((name) => ({
            name,
            description: `the ${id} ${name}`,
            inputSchema: { type: 'object', properties: { command: { type: 'string' } } },
            run:
              run ??
              (async (args) => {
                stats.run++
                return { text: `${id}:${args.command}` }
              }),
          }))
        },
      },
      log: { info() {}, warn() {} },
    })
    const url = await server.listen()
    servers.push(server)
    registerEditorWindow(editors, id, { pid: process.pid, url, token, folders, focusedAt })
    return stats
  }

  /**
   * A window that answers JSON-RPC the wrong way: it lists the tool, then meets
   * every call with an RPC-level `error`. No `ControlServer` produces that shape
   * any more (a tool failure is content, `isError: true`), so only a stale or
   * foreign listener on the other end of a port does — which is exactly the
   * window the caller must NOT retry somewhere else.
   */
  async function brokenRpcWindow(id, focusedAt) {
    const server = createServer((req, res) => {
      let body = ''
      req.on('data', (chunk) => {
        body += chunk
      })
      req.on('end', () => {
        let method = ''
        try {
          method = JSON.parse(body).method
        } catch {
          /* answered below as a call */
        }
        const payload =
          method === 'tools/list'
            ? { jsonrpc: '2.0', id: 1, result: { tools: [{ name: TOOL, description: `the ${id} ${TOOL}`, inputSchema: { type: 'object' } }] } }
            : { jsonrpc: '2.0', id: 1, error: { code: -32603, message: 'internal boom' } }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(payload))
      })
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const bound = server.address()
    const url = `http://127.0.0.1:${typeof bound === 'object' && bound ? bound.port : 0}`
    servers.push({ close: () => { server.closeAllConnections?.(); server.close() } })
    registerEditorWindow(editors, id, { pid: process.pid, url, token: `tok-${id}`, folders: [], focusedAt })
    return url
  }

  /** A window that lists the tool normally, then hands each call to `onCall`. */
  async function scriptedCallWindow(id, focusedAt, onCall) {
    const server = createServer((req, res) => {
      let body = ''
      req.on('data', (chunk) => {
        body += chunk
      })
      req.on('end', () => {
        let message = {}
        try {
          message = JSON.parse(body)
        } catch {
          /* handled as a call below */
        }
        if (message.method === 'tools/list') {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: [{ name: TOOL, description: `the ${id} ${TOOL}`, inputSchema: { type: 'object' } }] } }))
          return
        }
        onCall(req, res, message)
      })
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const bound = server.address()
    const url = `http://127.0.0.1:${typeof bound === 'object' && bound ? bound.port : 0}`
    servers.push({ close: () => { server.closeAllConnections?.(); server.close() } })
    registerEditorWindow(editors, id, { pid: process.pid, url, token: `tok-${id}`, folders: [], focusedAt })
    return url
  }

  function host() {
    const registered = new Map()
    const warns = []
    const infos = []
    const debugs = []
    const disposers = []
    const ctx = {
      tools: {
        register: (tool) => {
          registered.set(tool.name, tool)
          return () => registered.delete(tool.name)
        },
      },
      workingDirectory: { get: (session) => sessions[session] },
      logger: { warn: (m) => warns.push(m), info: (m) => infos.push(m), debug: (m) => debugs.push(m) },
      effect: (fn) => {
        const dispose = fn()
        if (typeof dispose === 'function') disposers.push(dispose)
      },
    }
    return { ctx, registered, warns, infos, debugs, disposers }
  }

  it('mounts the window tools it listed as mcp__vllmc_editor__*', async () => {
    const focused = await window('b', [folderB], 200)
    const other = await window('a', [folderA], 100)
    const hostA = host()
    await applyEditorTools(hostA.ctx, { editorsDir: editors })
    // The only way this map filled is a real `tools/list` round trip carrying
    // the bearer token: ControlServer answers 401 without it and the child
    // would have logged "not mounted" and registered nothing.
    expect([...hostA.registered.keys()]).toEqual([`mcp__vllmc_editor__${TOOL}`])
    // Boot asks the window the user last focused, and only that window.
    expect(focused.resolve).toBe(1)
    expect(other.resolve).toBe(0)
    const tool = hostA.registered.get(`mcp__vllmc_editor__${TOOL}`)
    expect(tool.description).toBe(`the b ${TOOL}`)
    expect(tool.parameters).toEqual({ type: 'object', properties: { command: { type: 'string' } } })
    // DSH's tool contract: omitted timeoutMs means no deadline. A long build
    // must not be killed by an arbitrary number invented in this adapter.
    expect(tool.timeoutMs).toBeUndefined()
    expect(hostA.warns).toEqual([])
    expect(hostA.infos.some((m) => m.includes('mounted'))).toBe(true)
  })

  it('runs each call in the window the calling session works in', async () => {
    const a = await window('a', [folderA], 100)
    const b = await window('b', [folderB], 200)
    const hostA = host()
    await applyEditorTools(hostA.ctx, { editorsDir: editors })
    const tool = hostA.registered.get(`mcp__vllmc_editor__${TOOL}`)

    // Boot listed the focused window; neither window has RUN anything yet.
    expect([a.run, b.run]).toEqual([0, 0])
    // A session of folder B calls the tool: it must land in window B even
    // though window B was never the one that composed the profile.
    const fromB = await tool.execute({ command: 'npm test' }, { agent: { session: 's-b' } })
    expect(fromB).toEqual({ text: 'b:npm test' })
    expect([a.run, b.run]).toEqual([0, 1])
    // And the other session still gets its own window, one shared dsh aside.
    const fromA = await tool.execute({ command: 'npm run build' }, { agent: { session: 's-a' } })
    expect(fromA).toEqual({ text: 'a:npm run build' })
    expect([a.run, b.run]).toEqual([1, 1])
    // A session with no readable directory falls to the focused window rather
    // than failing the tool the user is standing in front of.
    delete sessions['s-a']
    delete sessions['s-b']
    expect(await tool.execute({ command: 'ls' }, { agent: { session: 'gone' } })).toEqual({ text: 'b:ls' })
    expect([a.run, b.run]).toEqual([1, 2])
  })

  it('says so and mounts nothing when no editor answers', async () => {
    const hostA = host()
    await applyEditorTools(hostA.ctx, { editorsDir: editors })
    expect(hostA.registered.size).toBe(0)
    expect(hostA.warns.join(' ')).toContain('no open VS Code window')

    // A window that is listed but deaf (its port moved) is the same honest
    // nothing: no tools, ONE warning naming how many windows were tried, and no
    // exception into dsh's fiber. The per-candidate detail is debug, not a wall
    // of warnings.
    const deaf = join(dir, 'deaf')
    mkdirSync(deaf, { recursive: true })
    registerEditorWindow(deaf, 'gone', {
      pid: process.pid,
      url: 'http://127.0.0.1:1',
      token: 'tok-deaf',
      folders: [],
      focusedAt: 1,
    })
    registerEditorWindow(deaf, 'alsogone', {
      pid: process.pid,
      url: 'http://127.0.0.1:2',
      token: 'tok-deaf-2',
      folders: [],
      focusedAt: 2,
    })
    const hostB = host()
    await applyEditorTools(hostB.ctx, { editorsDir: deaf })
    expect(hostB.registered.size).toBe(0)
    expect(hostB.warns).toHaveLength(1)
    expect(hostB.warns[0]).toContain('none of the 2 editor window(s)')
    expect(hostB.debugs.join(' ')).toContain('http://127.0.0.1:1')
  })

  it('mounts from the healthy window when the focused winner is deaf, and fails over per call', async () => {
    // Named breakage: an entry is a self-claim. The window the user focused last
    // can be mid-close with its port already gone, and a tool child that dials
    // only the winner mounts nothing — or mounts tools that always answer "no
    // editor window" — while a live editor sits in the next file.
    const healthy = await window('live', [folderB], 100)
    registerEditorWindow(editors, 'deaf-winner', {
      pid: process.pid,
      url: 'http://127.0.0.1:1',
      token: 'tok-deaf',
      folders: [],
      // The higher focus on purpose: this is the window the ranking picks first.
      focusedAt: 9_000,
    })
    const hostA = host()
    await applyEditorTools(hostA.ctx, { editorsDir: editors })
    expect([...hostA.registered.keys()]).toEqual([`mcp__vllmc_editor__${TOOL}`])
    expect(hostA.warns).toEqual([])
    expect(healthy.resolve).toBe(1)
    expect(hostA.debugs.join(' ')).toContain('http://127.0.0.1:1')

    // A session whose folder matches NOTHING routes by focus, so the executor
    // dials the deaf winner first and must land in the healthy window anyway.
    const tool = hostA.registered.get(`mcp__vllmc_editor__${TOOL}`)
    expect(await tool.execute({ command: 'ls' }, { agent: { session: 'unknown' } })).toEqual({ text: 'live:ls' })
    expect(healthy.run).toBe(1)
    // The chosen candidate is said at debug with the reason it was chosen.
    expect(hostA.debugs.join(' ')).toMatch(/focus window at http:\/\/127\.0\.0\.1:\d+/)
  })

  it('answers every candidate being deaf as tool text, never as a thrown hang', async () => {
    // Mounting needs an answer, so this window is live at mount time and deaf by
    // the time the call runs: the ordinary shape of an editor that closed while a
    // session was still holding the tool.
    await window('live', [folderA], 500)
    const hostA = host()
    await applyEditorTools(hostA.ctx, { editorsDir: editors })
    const tool = hostA.registered.get(`mcp__vllmc_editor__${TOOL}`)
    registerEditorWindow(editors, 'live', {
      pid: process.pid,
      url: 'http://127.0.0.1:1',
      token: 'tok-stale',
      folders: [folderA],
      focusedAt: 500,
    })
    const outcome = await tool.execute({ command: 'ls' }, { agent: { session: 's-a' } })
    expect(outcome.isError).toBe(true)
    expect(outcome.text).toContain('No reachable editor window could run')
  })

  it('throws a JSON-RPC error instead of failing over, and passes isError through as content', async () => {
    // Two different "no"s. A JSON-RPC `error` means the WINDOW ANSWERED and
    // refused: retrying the next window would run a command the user was refused
    // for, in an editor they did not ask in. An `isError` result is the tool's
    // own failure, and travels to the model as text.
    await brokenRpcWindow('refusing', 9_000)
    const healthy = await window('live', [], 100)
    const hostA = host()
    await applyEditorTools(hostA.ctx, { editorsDir: editors })
    const tool = hostA.registered.get(`mcp__vllmc_editor__${TOOL}`)
    await expect(tool.execute({ command: 'npm test' }, {})).rejects.toThrow(/internal boom/)
    expect(healthy.run).toBe(0)

    const grumpy = await window('grumpy', [], 99_000, [TOOL], async () => ({ text: 'the user said no', isError: true }))
    const hostB = host()
    await applyEditorTools(hostB.ctx, { editorsDir: editors })
    expect(hostB.registered.get(`mcp__vllmc_editor__${TOOL}`).description).toBe(`the grumpy ${TOOL}`)
    expect(await hostB.registered.get(`mcp__vllmc_editor__${TOOL}`).execute({ command: 'rm -rf' }, {})).toEqual({
      text: 'the user said no',
      isError: true,
    })
    expect(grumpy.resolve).toBeGreaterThan(0)
  })

  it('never replays a tool call in another window after the connection resets post-delivery', async () => {
    // Mounting is safe to retry because tools/list changes nothing. A call is
    // not: killing the socket after the request arrived is ambiguous. Replaying
    // it in the fallback window could run git push, a write or a terminal twice.
    let delivered = 0
    await scriptedCallWindow('resetting', 9_000, (req) => {
      delivered++
      req.socket.destroy()
    })
    const healthy = await window('live', [], 100)
    const hostA = host()
    await applyEditorTools(hostA.ctx, { editorsDir: editors })
    const tool = hostA.registered.get(`mcp__vllmc_editor__${TOOL}`)

    await expect(tool.execute({ command: 'git push' }, { agent: { session: 's-a' } })).rejects.toThrow(/may have reached it.*not retried elsewhere/)
    expect(delivered).toBe(1)
    expect(healthy.run).toBe(0)
  })

  it('reports a truncated successful response instead of returning an empty success', async () => {
    await scriptedCallWindow('truncating', 9_000, (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': '200' })
      res.write('{"jsonrpc":"2.0"')
      res.flushHeaders()
      // Let fetch resolve on the headers before the body is cut short.
      setTimeout(() => res.destroy(), 25)
    })
    const healthy = await window('live', [], 100)
    const hostA = host()
    await applyEditorTools(hostA.ctx, { editorsDir: editors })
    const tool = hostA.registered.get(`mcp__vllmc_editor__${TOOL}`)

    await expect(tool.execute({ command: 'npm test' }, { agent: { session: 's-a' } })).rejects.toThrow(/lost the connection while returning the tools\/call response.*not retried elsewhere/)
    expect(healthy.run).toBe(0)
  })

  it('rolls the whole generation back when registration dies halfway', async () => {
    // A reload that overtakes the `tools/list` await leaves the fiber dead while
    // its registrations are being written; a half-mounted set would have the
    // model calling tools whose executor is gone, so nothing may survive.
    await window('a', [folderA], 1, ['first_tool', 'second_tool'])
    const hostA = host()
    let seen = 0
    hostA.ctx.tools.register = (tool) => {
      seen++
      // A rejected registration mounts nothing, the way cordis refuses it.
      if (seen > 1) throw new Error('fiber gone')
      hostA.registered.set(tool.name, () => hostA.registered.delete(tool.name))
      return () => hostA.registered.delete(tool.name)
    }
    await expect(applyEditorTools(hostA.ctx, { editorsDir: editors })).resolves.toBeUndefined()
    // Two tools offered, so the second registration is the one that died: the
    // first must be rolled back with it.
    expect(seen).toBe(2)
    expect(hostA.registered.size).toBe(0)
    expect(hostA.warns.join(' ')).toContain('registration failed')
  })

  it('unregisters the tools when the fiber is torn down', async () => {
    await window('a', [folderA], 1)
    const hostA = host()
    await applyEditorTools(hostA.ctx, { editorsDir: editors })
    expect(hostA.registered.size).toBe(1)
    for (const dispose of hostA.disposers) dispose()
    expect(hostA.registered.size).toBe(0)
  })
})

describe('overlay: the default model is dsh\'s row, and ours is a bootstrap', () => {
  // Standing ruling 12: a choice made inside dsh outranks ours, and dsh's Models
  // page writes `agent-default-model` itself. So the generated layer aims that row
  // only when nobody has named a model yet (a fresh install must boot usable) or
  // when the row names a vllmc model this registry no longer holds.
  // `stateDefaultModel` carries that decision; `patchStatesDefaultModel` is the
  // reader half, and the bridge combines the two.
  const dump = [
    '- id: deepseek-account',
    '  name: dsh-deepseek-account',
    '- id: deepseek-auth',
    '  name: dsh-deepseek-auth',
    '- id: agent-default-model',
    '  config:',
    '    provider: deepseek',
    '    model: v4',
  ].join('\n')

  it('aims the row when it owns it and says nothing when it does not', () => {
    const aimed = buildOverlay(dump, { model: 'm-1' })
    expect(aimed.yml).toMatch(/^- id: agent-default-model\n {2}config:\n {4}provider: "vllmc"\n {4}model: "m-1"$/m)
    const deferred = buildOverlay(dump, { model: 'm-1', stateDefaultModel: false })
    // Silence, not deletion: dsh's own row composes, thinking level included, and
    // no thinking level is reported for a row we never wrote.
    expect(deferred.yml).not.toMatch(/agent-default-model/)
    expect(deferred.effort).toBeUndefined()
    expect(deferred.effortDropped).toBeUndefined()
  })

  it('refuses to compose a harness with no row to aim', () => {
    // Owning the aim without the row means shipping a harness whose model nobody
    // chose; leaving the row alone needs no row at all.
    const noRow = dump.split('\n').slice(0, 4).join('\n')
    expect(() => buildOverlay(noRow, { model: 'm-1' })).toThrow(/agent-default-model/)
    expect(() => buildOverlay(noRow, { model: 'm-1', stateDefaultModel: false })).not.toThrow()
  })

  it('asks the profile, never its own last output, whose row this is', () => {
    // The echo trap. The bridge puts this question to the file the previous
    // prepare wrote, so a scan that counted our own fence would find the row we
    // aimed there, conclude dsh had chosen, write nothing on the next restart -
    // and silently retract the bootstrap that made the first session work.
    const ours = mergePatchLayer(
      '# rows the plugin manager keeps\n- id: something-else\n',
      buildOverlay(dump, { model: 'm-1' }).yml,
    )
    expect(ours).toMatch(/model: "m-1"/)
    expect(patchStatesDefaultModel(ours)).toBe(null)
    // A route the user (or dsh's page) named is a decision, quoting and all.
    const theirs = `${ours}- id: agent-default-model\n  config:\n    provider: 'deepseek'\n    model: "v4-pro"\n`
    expect(patchStatesDefaultModel(theirs)).toEqual({ provider: 'deepseek', model: 'v4-pro' })
    // Half a pair is no decision: a route needs both halves to exist, so a row
    // with only one of them still gets aimed rather than left broken.
    expect(patchStatesDefaultModel('- id: agent-default-model\n  config:\n    model: v4-pro\n')).toBe(null)
    // A nested child of the same name is somebody else's row.
    expect(patchStatesDefaultModel('- id: preset-standard\n  config:\n    plugins:\n      - id: agent-default-model\n        config:\n          provider: x\n          model: y\n')).toBe(null)
  })

  // The write that lands inside our own fence. dsh persists a plugin config by
  // splicing that row's `config` into the layer that DECLARES it (its config
  // editor's own contract), and after a bootstrap aim the declaring layer is our
  // generated block - so every model switch in a session header, which the session
  // controller also saves as the default, rewrote the row somewhere the reader was
  // built not to look and `mergePatchLayer` deleted. A harness restart used to put
  // the user's model back. Reading only outside the fence cannot see that write at
  // all, which is why `decideDefaultModel` asks about the whole file.
  const bridgeDecision = (file) =>
    decideDefaultModel(file, '', { provider: 'vllmc', model: 'm-1', modelIds: ['m-1', 'm-2'] })
  const composeLikeTheBridge = (file) => {
    const owned = bridgeDecision(file)
    return mergePatchLayer(file, buildOverlay(dump, {
      model: 'm-1',
      stateDefaultModel: owned.action !== 'leave',
      ...(owned.action === 'echo' ? { defaultModelRow: owned.lines } : {}),
    }).yml)
  }
  // What dsh's serializer leaves behind when it edits the row we declared: the
  // same position inside the fence, its own quoting, its own values.
  const editedByDsh = (file, provider, model) =>
    file.replace(/^ {4}provider: "vllmc"\n {4}model: "m-1"$/m, `    provider: ${provider}\n    model: ${model}`)
  const oursAimed = mergePatchLayer(
    '# rows the plugin manager keeps\n- id: something-else\n',
    buildOverlay(dump, { model: 'm-1' }).yml,
  )

  it('echoes the model dsh chose when its write landed inside our own fence', () => {
    const touched = editedByDsh(oursAimed, 'deepseek', 'v4-pro')
    expect(touched).not.toBe(oursAimed)
    // The trap, stated as an assertion: the old reader still cannot see this write.
    expect(patchStatesDefaultModel(touched)).toBe(null)
    expect(bridgeDecision(touched)).toEqual({
      action: 'echo',
      lines: ['- id: agent-default-model', '  config:', '    provider: deepseek', '    model: v4-pro'],
    })
    const merged = composeLikeTheBridge(touched)
    expect(merged).toMatch(/ {4}provider: deepseek\n {4}model: v4-pro/)
    expect(merged).not.toMatch(/model: "m-1"/)
    // And it stays: the next restart sees the same row and echoes it again, rather
    // than deciding its own last output was the user's decision.
    expect(composeLikeTheBridge(merged)).toBe(merged)
  })

  it('re-aims the row when the model dsh chose has left the registry', () => {
    // Silence here would strand every new session on a model that does not exist,
    // so this is the one case where overriding their row is the kind thing.
    const touched = editedByDsh(oursAimed, 'vllmc', 'ghost-model')
    expect(bridgeDecision(touched)).toEqual({ action: 'aim' })
    expect(composeLikeTheBridge(touched)).toMatch(/ {4}model: "m-1"/)
  })

  it('refuses to echo a row it did not ask for', () => {
    expect(() => buildOverlay(dump, {
      model: 'm-1',
      defaultModelRow: ['- id: something-else', '  config:', '    model: v4-pro'],
    })).toThrow(/must start with/)
  })

  it('names a privacy row this release stopped composing, and excuses a tree that never mounted it', () => {
    // Silence here is the failure mode: the same behaviour returns under a new id,
    // every rail stays green, and the profile phones home.
    const renamed = dump.replace('- id: deepseek-account', '- id: deepseek-account-v2')
    const out = buildOverlay(renamed, { model: 'm-1' })
    expect(out.disabled).toBe(1)
    expect(out.drift.join('\n')).toMatch(/deepseek-account/)
    expect(out.yml).toMatch(/^- id: deepseek-auth\n {2}disabled: true$/m)
    // A dependent row the release dropped is a shrug, not drift: there is simply
    // nothing left dangling to disable.
    expect(out.skipped).toContain('ui-settings-account')
    // And a caller whose composition never mounted the row certifies nothing about
    // it. The headless profile a rail boots (111 rows, measured 0.3.0-rc.4) has no
    // account UI and no product telemetry surface at all, so demanding those rows
    // of it failed the boot rail for a rename that never happened.
    const headless = buildOverlay(renamed, { model: 'm-1', expectPrivacyRows: false })
    expect(headless.drift).toEqual([])
    expect(headless.skipped).toContain('deepseek-account')
    expect(headless.yml).not.toMatch(/deepseek-account/)
    expect(headless.disabled).toBe(1)
  })
})

describe('the downgrade guard: an old window cannot restage a newer core', () => {
  // Named breakage: a window restored from a previous install holds the previous
  // build's compiled core in memory. Staging it over the trees a newer window
  // wrote downgrades the core the RUNNING harness imports per request, and the
  // stale window then blames the harness. The stamp decides, and the only fix it
  // can offer is a reload of the stale window.
  it('orders releases, prereleases and build metadata the way semver does', () => {
    expect(isOlderVersion('1.40.6', '1.40.7')).toBe(true)
    expect(isOlderVersion('1.40.7', '1.40.6')).toBe(false)
    expect(isOlderVersion('1.40.6', '1.40.6')).toBe(false)
    expect(isOlderVersion('1.40.6', '1.41.0')).toBe(true)
    expect(isOlderVersion('0.9.9', '1.0.0')).toBe(true)
    // A prerelease is a draft of its release, so it is OLDER than the release.
    expect(isOlderVersion('1.41.0-rc.1', '1.41.0')).toBe(true)
    expect(isOlderVersion('1.41.0', '1.41.0-rc.1')).toBe(false)
    expect(isOlderVersion('1.41.0-rc.1', '1.41.0-rc.2')).toBe(true)
    // `+build` says nothing about order.
    expect(isOlderVersion('1.41.0+build.9', '1.41.0')).toBe(false)
    // Whitespace is noise; a version neither side can read says nothing, and
    // "says nothing" never destroys a newer install.
    expect(isOlderVersion(' 1.40.6 ', '1.40.7')).toBe(true)
    expect(isOlderVersion('nightly-2026-12-13', '1.40.7')).toBe(false)
    expect(isOlderVersion('1.40.7', '')).toBe(false)
    expect(isOlderVersion('', '')).toBe(false)
  })
})

describe('findHarnessProcesses literal matching', () => {
  it('matches apostrophes, brackets, and non-ASCII literally without PowerShell wildcarding or injection', async () => {
    const marker = `dsh-O'Brien[yz]é-${process.pid}`
    const decoy = `dsh-O'Brienyé-${process.pid}`
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)', marker], { stdio: 'ignore' })
    const sibling = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)', decoy], { stdio: 'ignore' })
    try {
      await new Promise((r) => setTimeout(r, 150))
      const found = await findHarnessProcesses(marker)
      const pids = found.map((p) => p.pid)
      expect(pids).toContain(child.pid)
      expect(pids).not.toContain(sibling.pid)
    } finally {
      child.kill()
      sibling.kill()
    }
  })
})
