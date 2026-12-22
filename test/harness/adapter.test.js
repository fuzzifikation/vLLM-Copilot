/**
 * Gate-2 fixtures. Every test names the breakage it catches; delete a test and
 * that named failure becomes shippable again. Backend: loopback wiretap mock,
 * never proof of real-backend compatibility (gate 4 owns that).
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as core from 'vllm-copilot-core'
import { LlmError, textOnlyImageText } from '@deepseek-ai/dsh-llm'
import { createVllmcAdapter } from '../../dsh/plugin/adapter.js'
import { startDemoBackend } from './demo-backend.mjs'

const quietLog = { appendLine: () => {} }

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value) && !(value instanceof AbortSignal)) {
    Object.freeze(value)
    for (const child of Object.values(value)) deepFreeze(child)
  }
  return value
}

function buildSnapshot(baseUrl) {
  // `autoContinueRetries: 0` on every entry: these fixtures own their retry
  // leg explicitly (see `retrySnapshot`), so an accidental core-default retry
  // can never answer a scripted turn twice. The retry knob lives on the MODEL
  // entry - a snapshot-wide `maxRetries` was dead config the adapter read.
  return {
    version: 1,
    config: {
      servers: [{ id: 's1', serverUrl: baseUrl, serverType: 'vllm', requestHeaders: { 'X-Test-Header': 'header-proof' } }],
      models: [
        {
          id: 'm1',
          server: 's1',
          vllmModelId: 'demo-model',
          displayName: 'Demo One',
          maxOutputTokens: 256,
          autoContinueRetries: 0,
          defaultParams: { temperature: 0.55, top_k: 20, chat_template_kwargs: { thinking: true } },
        },
        { id: 'cheap', server: 's1', vllmModelId: 'cheap-model', maxOutputTokens: 64, autoContinueRetries: 0 },
        {
          id: 'modes',
          server: 's1',
          vllmModelId: 'demo-model',
          maxOutputTokens: 128,
          autoContinueRetries: 0,
          defaultParams: { temperature: 0.55 },
          modelModes: { fast: { temperature: 0.2 }, smart: { temperature: 0.8 } },
          defaultMode: 'smart',
        },
      ],
    },
    defaultModelId: 'm1',
    aux: { 'session-title': { modelId: 'cheap', maxTokens: 32 } },
  }
}

let backend
let outbox
let activeDir
let adapter

async function setup(snapshotMutate, extraDeps = {}) {
  const snapshot = buildSnapshot(backend.url)
  snapshotMutate?.(snapshot)
  adapter = createVllmcAdapter({ core, snapshot, deps: { outboxDir: outbox, activeDir, log: quietLog, ...extraDeps } })
}

function options(over = {}) {
  return deepFreeze({
    provider: 'vllmc',
    model: 'm1',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
    ...over,
  })
}

async function collect(generator) {
  const chunks = []
  for await (const chunk of generator) chunks.push(chunk)
  return chunks
}

function userTurn(body) {
  return body.messages.find((m) => m.role === 'user')
}

beforeAll(async () => {
  backend = await startDemoBackend()
})
afterAll(async () => {
  await backend.close()
})
beforeEach(() => {
  backend.reset()
  core.clearRuntimeLimitsCache()
  outbox = mkdtempSync(path.join(tmpdir(), 'vllmc-outbox-'))
  activeDir = mkdtempSync(path.join(tmpdir(), 'vllmc-active-'))
})
afterEach(() => {
  rmSync(outbox, { recursive: true, force: true })
  rmSync(activeDir, { recursive: true, force: true })
  adapter = undefined
})

describe('request ownership (ruling 6)', () => {
  it('catches unconfigured passthrough: our params and headers reach the wire; harness vocabulary and output caps do not', async () => {
    await setup()
    const frozen = options()
    const before = JSON.stringify(frozen.messages)
    await collect(adapter.stream(frozen))

    const { headers, body } = backend.requests.at(-1)
    expect(body.model).toBe('demo-model')
    expect(body.temperature).toBe(0.55)
    expect(body.top_k).toBe(20)
    expect(body.chat_template_kwargs).toEqual({ thinking: true })
    // The harness route carries no output cap unless the config or an aux
    // purpose sets one explicitly: vLLM grows the response into the window.
    expect('max_tokens' in body).toBe(false)
    expect(body.stream).toBe(true)
    expect(headers['x-test-header']).toBe('header-proof')
    expect('compat' in body).toBe(false)
    expect('store' in body).toBe(false)

    // The loop deep-freezes GenerateOptions: a mutating adapter would have
    // thrown on frozen input, and a referencing adapter would leak harness
    // object identity into the wire body.
    expect(JSON.stringify(frozen.messages)).toBe(before)
    expect(body.messages).not.toBe(frozen.messages)
    expect(userTurn(body).content).toBe('hi')
  })

  it('catches mode-mapping loss: default mode applies without an effort, reasoningEffort selects a mode', async () => {
    await setup()
    await collect(adapter.stream(options({ model: 'modes' })))
    expect(backend.requests.at(-1).body.temperature).toBe(0.8)

    await collect(adapter.stream(options({ model: 'modes', reasoningEffort: 'fast' })))
    expect(backend.requests.at(-1).body.temperature).toBe(0.2)
  })

  it('catches a harness-capped turn: dsh-supplied maxTokens never reaches vllm', async () => {
    await setup()
    await collect(adapter.stream(options({ maxTokens: 4000 })))
    expect('max_tokens' in backend.requests.at(-1).body).toBe(false)
  })

  it('catches configured-budget loss: defaultParams max_tokens still rides the wire', async () => {
    await setup((snapshot) => {
      snapshot.config.models[0].defaultParams = { ...snapshot.config.models[0].defaultParams, max_tokens: 128 }
    })
    await collect(adapter.stream(options()))
    expect(backend.requests.at(-1).body.max_tokens).toBe(128)
  })

  it('does not alias an unsupported effort to the default mode; DSH owns validation and defaults', async () => {
    await setup((snapshot) => {
      snapshot.config.models[2].modelModes.smart.max_tokens = 96
    })
    // Direct adapter calls bypass LlmRuntime, which rejects this choice before
    // dispatch. The adapter must not quietly make it mean "smart".
    await collect(adapter.stream(options({ model: 'modes', reasoningEffort: 'high' })))
    expect(backend.requests.at(-1).body.max_tokens).toBeUndefined()
  })
})

describe('system prompt projection', () => {
  it('catches lost loop prompts: a leading system message reaches the wire as system role', async () => {
    await setup()
    await collect(
      adapter.stream(
        options({
          messages: [
            { role: 'system', content: [{ type: 'text', text: 'LOOP PERSONA' }] },
            { role: 'user', content: [{ type: 'text', text: 'hi' }] },
          ],
        }),
      ),
    )
    const body = backend.requests.at(-1).body
    expect(body.messages[0]).toEqual({ role: 'system', content: 'LOOP PERSONA' })
  })

  it('catches lost one-shot prompts: GenerateOptions.system becomes a leading system message', async () => {
    await setup()
    await collect(adapter.stream(options({ system: 'ONE SHOT' })))
    expect(backend.requests.at(-1).body.messages[0]).toEqual({ role: 'system', content: 'ONE SHOT' })
  })
})

// Harness personality + prompt recording, through the real adapter transform.
// Synthetic strings only. The personality file is the HARNESS session choice
// (snapshot.personalityFile); Copilot's per-model fields play no part here.
describe('harness personality and recording', () => {
  let workDir
  let flagFile
  let snapshotFile
  let targetFile
  let personalityFile

  beforeEach(() => {
    workDir = mkdtempSync(path.join(tmpdir(), 'vllmc-rec-'))
    flagFile = path.join(workDir, 'capture.flag')
    // The recorder resolves its target from the snapshot, exactly like the
    // real plugin: a workspace path named by the bridge, not a home guess.
    targetFile = path.join(workDir, 'ws', '.vllm', 'dsh-system-messages.json')
    snapshotFile = path.join(workDir, 'snapshot.json')
    writeFileSync(snapshotFile, JSON.stringify({ version: 1, captureFile: targetFile }), 'utf8')
    personalityFile = path.join(workDir, 'harness-personality.json')
  })
  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true })
  })

  function writeRules(rules) {
    writeFileSync(personalityFile, JSON.stringify({ meta: { name: 'Test Voice', description: 'synthetic' }, rules }), 'utf8')
  }

  /**
   * The flush promises the adapter deliberately drops on the floor. Production
   * must never block a turn on a disk write (adapter.js fires the capture and
   * only logs a rejection), so the ONLY honest wait for a record is the
   * recorder's own completion - the real signal, which the wrapper below
   * keeps a handle on.
   *
   * Polling the recording file instead is NOT a neutral read. The commit is an
   * atomic `rename(tmp -> target)` running on the libuv threadpool, and on
   * Windows a replace is refused outright while any handle has the target open:
   * a waitFor that reads the file every 50 ms is therefore a writer-racing
   * reader that can kill the commit it is waiting for (EPERM, and before the
   * commit retry landed, that dropped the record for good). Measured: 18/25
   * captures lost with a 1 ms poll loop, 0/25 awaiting the flush - which is
   * also why raising the waitFor timeout could never have fixed this: the
   * record was gone, not slow (worst observed flush, 22 ms).
   */
  let flushes
  beforeEach(() => {
    flushes = []
  })

  function trackFlushes(recorder) {
    return (entries) => {
      const done = recorder(entries)
      flushes.push(done)
      return done
    }
  }

  /** Await every capture this test has fired, then forget them. */
  async function awaitFlushes() {
    await Promise.all(flushes)
    flushes = []
  }

  async function withRecorder(snapshotMutate) {
    const { createRecorder } = await import('../../dsh/plugin/capture.js')
    const lines = []
    const log = { appendLine: (l) => lines.push(l) }
    // The recorder AND the adapter share the tap, so warnings are assertable.
    await setup(snapshotMutate, {
      log,
      capture: trackFlushes(createRecorder({ core, flagFile, snapshotFile, log })),
    })
    return lines
  }

  function readCapture() {
    return JSON.parse(readFileSync(targetFile, 'utf8'))
  }

  it('applies the personality per request and records before/after/rules even with no persona', async () => {
    core.writeCaptureConsent(flagFile, true)
    writeRules([{ ruleName: 'persona', find: 'UPSTREAM PERSONA', replace: 'TEST VOICE' }])
    await withRecorder((s) => { s.personalityFile = personalityFile })
    await collect(adapter.stream(options({ system: 'UPSTREAM PERSONA stays honest' })))
    expect(backend.requests.at(-1).body.messages[0].content).toBe('TEST VOICE stays honest')

    // Recording: before/after/rulesApplied at the real seam. Awaiting the
    // recorder's own completion, not a guess about how long the disk takes.
    await awaitFlushes()
    expect(readCapture()).toEqual([
      { receivedContent: 'UPSTREAM PERSONA stays honest', deliveredContent: 'TEST VOICE stays honest', rulesApplied: ['persona'] },
    ])

    // No persona (Default): the wire prompt is untouched AND still recorded,
    // rulesApplied empty - that is what lets users build rules from recordings.
    const adapter2 = createVllmcAdapter({ core, snapshot: buildSnapshot(backend.url), deps: { outboxDir: outbox, activeDir, log: quietLog, capture: trackFlushes((await import('../../dsh/plugin/capture.js')).createRecorder({ core, flagFile, snapshotFile, log: quietLog })) } })
    await collect(adapter2.stream(options({ system: 'VANILLA PROMPT' })))
    await awaitFlushes()
    expect(readCapture().length).toBe(2)
    expect(backend.requests.at(-1).body.messages[0].content).toBe('VANILLA PROMPT')
    expect(readCapture()[1]).toEqual({ receivedContent: 'VANILLA PROMPT', deliveredContent: 'VANILLA PROMPT', rulesApplied: [] })
  })

  it('consent off means NOTHING on disk - the request still gets its personality', async () => {
    writeRules([{ ruleName: 'persona', find: 'UPSTREAM PERSONA', replace: 'TEST VOICE' }])
    // No capture.flag at all = fail closed (absent is off, never a fallback to on).
    await withRecorder((s) => { s.personalityFile = personalityFile })
    await collect(adapter.stream(options({ system: 'UPSTREAM PERSONA' })))
    expect(backend.requests.at(-1).body.messages[0].content).toBe('TEST VOICE')
    // The recorder ran and DID NOT WRITE: awaiting it means "nothing on disk"
    // is a verdict, not a race the late write might lose later.
    await awaitFlushes()
    expect(existsSync(targetFile)).toBe(false)
  })

  it('a broken personality file warns and sends the prompt untouched - the turn survives', async () => {
    core.writeCaptureConsent(flagFile, true)
    writeFileSync(personalityFile, '{ this is not json', 'utf8')
    const lines = await withRecorder((s) => { s.personalityFile = personalityFile })
    await collect(adapter.stream(options({ system: 'UPSTREAM PERSONA' })))
    expect(backend.requests.at(-1).body.messages[0].content).toBe('UPSTREAM PERSONA')
    expect(lines.some((l) => /personality rules could not load/.test(l))).toBe(true)
    // The recording still happens (no rules applied), so the user can SEE the
    // untouched prompt; the warning carries no prompt bytes.
    await awaitFlushes()
    expect(readCapture().length).toBe(1)
    expect(readCapture()[0].rulesApplied).toEqual([])
  })

  it('a corrupt personality file logs class and path - never the file contents', async () => {
    core.writeCaptureConsent(flagFile, true)
    const RED = 'ZZRED-7731' // short: the V8 excerpt must quote it IN FULL to be red
    // Bare-token array: V8 QUOTES the excerpt ("Unexpected token 'Z',
    // \"[ZZ-RED...\" is not valid JSON"), so a raw err.message here really
    // would copy file content into the harness log - the red-capable shape.
    writeFileSync(personalityFile, `[${RED} squishy meatbags]`, 'utf8')
    const lines = await withRecorder((s) => { s.personalityFile = personalityFile })
    await collect(adapter.stream(options({ system: 'UPSTREAM PERSONA' })))
    expect(backend.requests.at(-1).body.messages[0].content).toBe('UPSTREAM PERSONA')
    expect(lines.some((l) => /personality rules could not load .*\(invalid JSON\)/.test(l))).toBe(true)
    expect(lines.join('\n')).not.toContain(RED)
  })

  it('a rule-validation failure names the class without echoing the rule text', async () => {
    core.writeCaptureConsent(flagFile, true)
    const RED = 'ZZRED-4419'
    // Entry missing "replace": core's validation error JSON-stringifies the
    // entry - the log line must carry the class, not that echo.
    writeFileSync(personalityFile, JSON.stringify({ rules: [{ find: RED + ' secret voice anchor' }] }), 'utf8')
    const lines = await withRecorder((s) => { s.personalityFile = personalityFile })
    await collect(adapter.stream(options({ system: 'UPSTREAM PERSONA' })))
    expect(backend.requests.at(-1).body.messages[0].content).toBe('UPSTREAM PERSONA')
    expect(lines.some((l) => /personality rules could not load .*\(invalid rules\)/.test(l))).toBe(true)
    expect(lines.join('\n')).not.toContain(RED)
  })

  it('edits to the personality file apply on the NEXT request - no restart, no re-attach', async () => {
    core.writeCaptureConsent(flagFile, true)
    writeRules([{ ruleName: 'persona', find: 'AHHH', replace: 'FIRST VOICE' }])
    await withRecorder((s) => { s.personalityFile = personalityFile })
    await collect(adapter.stream(options({ system: 'AHHH prompt' })))
    expect(backend.requests.at(-1).body.messages[0].content).toBe('FIRST VOICE prompt')
    // Different LENGTH, so the mtime+size cache re-reads even on coarse clocks.
    writeRules([{ ruleName: 'persona', find: 'AHHH', replace: 'A MUCH SHORTER SECOND VOICE' }])
    await collect(adapter.stream(options({ system: 'AHHH prompt' })))
    expect(backend.requests.at(-1).body.messages[0].content).toBe('A MUCH SHORTER SECOND VOICE prompt')
  })

  it('Copilot per-model personality fields reach NOTHING here - the harness file or nothing', async () => {
    core.writeCaptureConsent(flagFile, true)
    // Copilot's OWN references, valid on disk, pointing at real rules. The
    // harness snapshot must ignore both: only snapshot.personalityFile (the
    // session choice) may apply. This is the leak the whole feature closed.
    writeRules([{ ruleName: 'persona', find: 'UPSTREAM PERSONA', replace: 'TEST VOICE' }])
    await withRecorder((s) => {
      const m = s.config.models[0]
      m.personality = 'Sarcastic Robot'
      m.systemMessageReplacementsFile = personalityFile
    })
    await collect(adapter.stream(options({ system: 'UPSTREAM PERSONA' })))
    expect(backend.requests.at(-1).body.messages[0].content).toBe('UPSTREAM PERSONA')
    await vi.waitFor(() => expect(existsSync(targetFile)).toBe(true))
    // And the recording proves it: no rule applied, prompt delivered as sent.
    expect(readCapture()[0]).toEqual({ receivedContent: 'UPSTREAM PERSONA', deliveredContent: 'UPSTREAM PERSONA', rulesApplied: [] })
  })

  it('a dying recorder never eats the turn and never erases applied replacements', async () => {
    writeRules([{ ruleName: 'persona', find: 'UPSTREAM PERSONA', replace: 'TEST VOICE' }])
    const lines = []
    const log = { appendLine: (l) => lines.push(l) }
    await setup((s) => { s.personalityFile = personalityFile }, { log, capture: async () => { throw new Error('recorder died') } })
    await collect(adapter.stream(options({ system: 'UPSTREAM PERSONA' })))
    // The delivered prompt keeps its replacements - a recording failure is a
    // recording failure, not a personality rollback.
    expect(backend.requests.at(-1).body.messages[0].content).toBe('TEST VOICE')
    await vi.waitFor(() => expect(lines.some((l) => /capture failed .*recording skipped/.test(l))).toBe(true))
    expect(lines.some((l) => /proceeds untouched/.test(l))).toBe(false)
  })
})

describe('tool round-trip', () => {
  const toolCallChunks = [
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'get_time', arguments: '{"cit' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'y":"Paris"}' } }] } }] },
    { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
    { choices: [], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } },
  ]

  it('catches name-splitting and argument corruption: finalized calls emit name exactly once with full arguments', async () => {
    await setup()
    backend.script({ chunks: toolCallChunks })
    const chunks = await collect(
      adapter.stream(
        options({
          tools: [{ name: 'get_time', description: 'clock', parameters: { type: 'object', properties: {} } }],
        }),
      ),
    )
    const nameDeltas = chunks.filter((c) => c.type === 'tool-call-delta' && c.name !== undefined)
    expect(nameDeltas).toHaveLength(1)
    const delta = chunks.find((c) => c.type === 'tool-call-delta')
    expect(delta.id).toBe('call_1')
    expect(delta.argumentsDelta).toBe('{"city":"Paris"}')
    const end = chunks.find((c) => c.type === 'block-end' && c.block?.type === 'tool-call')
    expect(end.block).toEqual({ type: 'tool-call', id: 'call_1', name: 'get_time', arguments: '{"city":"Paris"}' })
    expect(chunks.at(-1).reason).toEqual({ kind: 'tool-calls' })

    const sentTool = backend.requests.at(-1).body.tools[0]
    expect(sentTool.function.name).toBe('get_time')
    expect(sentTool.function.parameters).toEqual({ type: 'object', properties: {} })
  })

  it('catches broken replay: assistant tool calls and error results return as wire messages', async () => {
    await setup()
    await collect(
      adapter.stream(
        options({
          messages: [
            { role: 'user', content: [{ type: 'text', text: 'time?' }] },
            {
              role: 'assistant',
              content: [{ type: 'tool-call', id: 'call_1', name: 'get_time', arguments: '{"city":"Paris"}' }],
            },
            { role: 'tool', toolCallId: 'call_1', isError: true, content: [{ type: 'text', text: 'boom' }] },
          ],
        }),
      ),
    )
    const body = backend.requests.at(-1).body
    const assistant = body.messages.find((m) => m.role === 'assistant')
    expect(assistant.tool_calls).toEqual([
      { id: 'call_1', type: 'function', function: { name: 'get_time', arguments: '{"city":"Paris"}' } },
    ])
    expect(body.messages).toContainEqual({ role: 'tool', tool_call_id: 'call_1', content: 'Error: boom' })
  })
})

describe('reasoning replay', () => {
  it('catches lost thinking: reasoning deltas stream as reasoning blocks and replay via the assistant reasoning field', async () => {
    await setup()
    backend.script({
      chunks: [
        { choices: [{ delta: { reasoning_content: 'thinking hard' } }] },
        { choices: [{ delta: { content: 'therefore 42' } }] },
        { choices: [{ delta: {}, finish_reason: 'stop' }] },
        { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } },
      ],
    })
    const chunks = await collect(adapter.stream(options()))
    expect(chunks.some((c) => c.type === 'block-start' && c.blockType === 'reasoning')).toBe(true)
    expect(chunks.filter((c) => c.type === 'reasoning-delta').map((c) => c.text).join('')).toBe('thinking hard')
    const reasoningEnd = chunks.find((c) => c.type === 'block-end' && c.block?.type === 'reasoning')
    expect(reasoningEnd.block.text).toBe('thinking hard')

    await collect(
      adapter.stream(
        options({
          messages: [
            { role: 'user', content: [{ type: 'text', text: 'hi' }] },
            {
              role: 'assistant',
              content: [
                { type: 'reasoning', text: 'thinking hard' },
                { type: 'text', text: 'therefore 42' },
              ],
            },
            { role: 'user', content: [{ type: 'text', text: 'and again' }] },
          ],
        }),
      ),
    )
    const assistant = backend.requests.at(-1).body.messages.find((m) => m.role === 'assistant')
    expect(assistant.reasoning).toBe('thinking hard')
    expect(assistant.content).toBe('therefore 42')
  })
})

describe('usage accounting', () => {
  it('catches double-counted cache: dsh usage is cache-disjoint with the authoritative total preserved', async () => {
    await setup()
    backend.script({
      reply: 'ok',
      usage: {
        prompt_tokens: 1000,
        completion_tokens: 100,
        total_tokens: 1100,
        prompt_tokens_details: { cached_tokens: 800 },
        completion_tokens_details: { reasoning_tokens: 40 },
      },
    })
    const chunks = await collect(adapter.stream(options()))
    const usage = chunks.at(-2)
    expect(usage.type).toBe('usage')
    expect(chunks.at(-1).type).toBe('finish')
    expect(usage.usage).toEqual({
      inputTokens: 200,
      outputTokens: 100,
      totalTokens: 1100,
      cacheReadTokens: 800,
      reasoningTokens: 40,
    })

    // The ledger needs the CORE aggregate (1000 prompt incl. cache), not the harness projection.
    const file = readdirSync(outbox)[0]
    const record = JSON.parse(readFileSync(path.join(outbox, file), 'utf8'))
    expect(record.lastRequest.promptTokens).toBe(1000)
    expect(record.lastRequest.cachedTokens).toBe(800)
    expect(record.lastRequest.modelId).toBe('demo-model')
  })
})

describe('retried turns (core attemptRestart contract)', () => {
  // The core yields a bare { attemptRestart: true } between attempts. The
  // first production adapter walked event.finishedToolCalls on it and died
  // with a TypeError on every retried turn, invisible because every fixture
  // pinned the retry count to 0. These fixtures keep the retry leg of the
  // contract under current: nudge, colon continuation, per-attempt metering.
  // The count is the MODEL ENTRY's `autoContinueRetries` (the snapshot-wide
  // `maxRetries` the adapter used to read is not a real setting).
  function retrySnapshot(snapshot) {
    snapshot.config.models[0].autoContinueRetries = 1
  }

  it('catches the retry crash: an empty-reply nudge ends as the retried answer, not a request failure', async () => {
    await setup(retrySnapshot)
    backend.script({ reply: '' }, { reply: 'RETRY-OK' })
    const chunks = await collect(adapter.stream(options()))
    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
    const text = chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')
    expect(text).toBe('RETRY-OK')
    expect(backend.requests).toHaveLength(2)
    // Nudged first call was billed too: one metered record per attempt, and the
    // usage chunk carries the summed turn (2 x 500/40 from the demo default).
    expect(readdirSync(outbox)).toHaveLength(2)
    const usage = chunks.filter((c) => c.type === 'usage')
    expect(usage).toHaveLength(1)
    expect(usage[0].usage).toEqual({ inputTokens: 1000, outputTokens: 80, totalTokens: 1080 })
  })

  it('catches the merged replay: a colon continuation closes the streamed block before the retry opens its own', async () => {
    await setup(retrySnapshot)
    backend.script({ reply: 'wait:' }, { reply: 'the rest' })
    const chunks = await collect(adapter.stream(options()))
    const ends = chunks.filter((c) => c.type === 'block-end')
    expect(ends.map((c) => c.block.text)).toEqual(['wait:', 'the rest'])
    expect(ends[0].index).not.toBe(ends[1].index)
    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
  })

  it('catches a snapshot-wide retry knob: the count lives on the model entry (0 never re-asks, 1 re-asks once, omitted is the core default)', async () => {
    // 0 on the entry: an empty reply IS the answer. No nudge, no second call,
    // no second metered record - the config said "do not re-ask".
    await setup()
    backend.reset()
    backend.script({ reply: '' }, { reply: 'MUST-NOT-BE-ASKED' })
    const suppressed = await collect(adapter.stream(options()))
    expect(backend.requests).toHaveLength(1)
    expect(suppressed.filter((c) => c.type === 'text-delta')).toEqual([])
    expect(suppressed.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
    expect(readdirSync(outbox)).toHaveLength(1)

    // 1 on the same entry: exactly one retry, and the retry's answer wins.
    await setup((snapshot) => {
      snapshot.config.models[0].autoContinueRetries = 1
    })
    backend.reset()
    backend.script({ reply: '' }, { reply: 'ONCE' }, { reply: 'MUST-NOT-BE-ASKED' })
    const retried = await collect(adapter.stream(options()))
    expect(backend.requests).toHaveLength(2)
    expect(retried.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')).toBe('ONCE')

    // Omitted: the core default (1) applies - not 0, and not the snapshot-wide
    // value the adapter used to read.
    await setup((snapshot) => {
      delete snapshot.config.models[0].autoContinueRetries
    })
    backend.reset()
    backend.script({ reply: '' }, { reply: 'FROM DEFAULT' }, { reply: 'MUST-NOT-BE-ASKED' })
    const byDefault = await collect(adapter.stream(options()))
    expect(backend.requests).toHaveLength(2)
    expect(byDefault.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')).toBe('FROM DEFAULT')
  })

  it('catches unclean resolveModel failures: a dead server is a classified LlmError, never a raw core throw', async () => {
    await setup((snapshot) => {
      snapshot.config.servers[0].serverUrl = 'http://127.0.0.1:1'
    })
    await expect(adapter.resolveModel('vllmc', 'm1')).rejects.toBeInstanceOf(LlmError)
  })
})

describe('server resolution (one resolver, one effective URL)', () => {
  it('catches a doubled /v1: a serverUrl copied as the OpenAI base still probes exactly /v1/models', async () => {
    await setup((snapshot) => {
      // The shape users paste: the OpenAI base URL, `/v1` included. The raw
      // entry went straight to the limits probe, which asked `/v1//v1/models`
      // for a model the server does serve.
      snapshot.config.servers[0].serverUrl = `${backend.url}/v1/`
    })
    const resolved = await adapter.resolveModel('vllmc', 'm1')
    expect(resolved.context.contextWindow).toBe(200000)
    expect(backend.modelProbes).toEqual(['/v1/models'])

    // A streamed turn rides the same normalized base: one probe, one request.
    await collect(adapter.stream(options()))
    expect(backend.modelProbes).toEqual(['/v1/models'])
    expect(backend.requests).toHaveLength(1)
  })

  it('catches the sentinel misroute: an entry with no usable serverUrl is INVALID_ARGS, never a probe of the localhost default', async () => {
    await setup((snapshot) => {
      snapshot.config.servers[0].serverUrl = 'http://' // hand-edited garbage
    })
    await expect(adapter.resolveModel('vllmc', 'm1')).rejects.toMatchObject({
      name: 'LlmError',
      code: 'INVALID_ARGS',
      message: /has no usable serverUrl/,
    })
    await expect(collect(adapter.stream(options()))).rejects.toMatchObject({ name: 'LlmError', code: 'INVALID_ARGS' })
    expect(backend.modelProbes).toEqual([])
  })
})

describe('auxiliary calls', () => {
  it('catches premium-title burn: session-title routes to the snapshot cheap model and its purpose budget lands on the wire', async () => {
    await setup()
    await collect(adapter.stream(options({ purpose: 'session-title' })))
    expect(backend.requests.at(-1).body.model).toBe('cheap-model')
    // 32 (the purpose budget) outranks 64 (the advertised model budget): the
    // aux cap used to be buried by the core's re-assertion; now it IS the cap.
    expect(backend.requests.at(-1).body.max_tokens).toBe(32)
    const record = JSON.parse(readFileSync(path.join(outbox, readdirSync(outbox)[0]), 'utf8'))
    expect(record.purpose).toBe('session-title')
    expect(record.model).toBe('cheap')
  })

  it('honours the cap dsh states on an auxiliary request instead of discarding it', async () => {
    // dsh's `session-title-llm` passes its own `maxOutputTokens` (4096 by default,
    // a setting in dsh's own UI) on every title request. This route ignored
    // `options.maxTokens` everywhere, so the vendor's number evaporated and the
    // title call ran uncapped. Our vLLM-Copilot setting for it is gone (standing
    // ruling 12), which makes honouring dsh's the only honest behaviour left.
    await setup((snapshot) => {
      delete snapshot.aux['session-title']
    })
    await collect(adapter.stream(options({ purpose: 'session-title', maxTokens: 4096 })))
    expect(backend.requests.at(-1).body.max_tokens).toBe(4096)
  })

  it('still refuses to let dsh cap a conversation request', async () => {
    // The asymmetry is the point: a conversation carries no output budget from us
    // so vLLM grows the reply into the remaining context and dsh's compaction
    // reacts to overflow (ruling 3). An auxiliary budget must not leak into that.
    await setup((snapshot) => {
      delete snapshot.aux['session-title']
    })
    await collect(adapter.stream(options()))
    const baseline = backend.requests.at(-1).body.max_tokens
    await collect(adapter.stream(options({ maxTokens: 4096 })))
    expect(backend.requests.at(-1).body.max_tokens).toBe(baseline)
    expect(backend.requests.at(-1).body.max_tokens).not.toBe(4096)
  })
})

describe('cancellation', () => {
  it('catches a hung harness turn: abort mid-stream settles with an aborted finish, never a hang', async () => {
    await setup()
    backend.script({ chunks: [{ choices: [{ delta: { content: 'partial' } }] }], hold: true })
    const controller = new AbortController()
    const chunks = []
    for await (const chunk of adapter.stream(options({ signal: controller.signal }))) {
      chunks.push(chunk)
      if (chunk.type === 'text-delta') controller.abort()
    }
    expect(chunks.at(-1)).toEqual({
      type: 'finish',
      reason: { kind: 'aborted', failure: { message: 'request aborted', code: 'ABORTED' } },
    })
  })
})

describe('restart drain markers', () => {
  it('catches a truncated in-flight turn: a marker exists while a request streams and clears when it ends', async () => {
    await setup()
    backend.script({ reply: 'drained' })
    expect(readdirSync(activeDir)).toEqual([])
    const iterator = adapter.stream(options())
    const first = await iterator.next()
    // The marker is down before the first chunk is handed back, so a restart
    // that begins now sees the request and waits instead of killing it.
    expect(readdirSync(activeDir)).toHaveLength(1)
    while (!(await iterator.next()).done) {
      /* drain to completion */
    }
    expect(readdirSync(activeDir)).toEqual([])
    expect(first.done).toBe(false)
  })

  it('catches a marker orphaned by an aborted turn: the finally clears it so the next restart is not wedged', async () => {
    await setup()
    backend.script({ chunks: [{ choices: [{ delta: { content: 'partial' } }] }], hold: true })
    const controller = new AbortController()
    for await (const chunk of adapter.stream(options({ signal: controller.signal }))) {
      if (chunk.type === 'text-delta') controller.abort()
    }
    expect(readdirSync(activeDir)).toEqual([])
  })
})

describe('error taxonomy', () => {
  async function expectLlmError(spec, code) {
    await setup()
    backend.script(spec, spec)
    await expect(collect(adapter.stream(options()))).rejects.toMatchObject({ name: 'LlmError', code })
  }

  it('catches leaked OpenAI envelopes: 401 maps to AUTH', () => expectLlmError({ status: 401, json: { error: { message: 'Invalid API key' } } }, 'AUTH'))
  it('catches silent rate-limit thrash: 429 maps to RATE_LIMIT', () => expectLlmError({ status: 429, errorText: 'Too Many Requests' }, 'RATE_LIMIT'))
  it('catches the unhelpful context error: overflow wording maps to CONTEXT_WINDOW_EXCEEDED', () =>
    expectLlmError(
      { status: 400, errorText: "This model's maximum context length is 4096 tokens, however you requested 9000 tokens" },
      'CONTEXT_WINDOW_EXCEEDED',
    ))

  it('catches LlmError class loss: thrown failures are dsh LlmError instances', async () => {
    await setup()
    backend.script({ status: 401, json: { error: { message: 'nope' } } }, { status: 401, json: { error: { message: 'nope' } } })
    await expect(collect(adapter.stream(options()))).rejects.toBeInstanceOf(LlmError)
  })

  it('catches silent model drift: unknown model ids fail loudly as INVALID_ARGS', async () => {
    await setup()
    await expect(collect(adapter.stream(options({ model: 'ghost' })))).rejects.toMatchObject({ name: 'LlmError', code: 'INVALID_ARGS' })
  })
})

describe('catalog for the GUI', () => {
  it('catches an empty model picker: listModels and resolveModel answer from the snapshot with probed windows', async () => {
    await setup()
    const models = await adapter.listModels('vllmc')
    expect(models.map((m) => m.id)).toEqual(['m1', 'cheap', 'modes'])

    const resolved = await adapter.resolveModel('vllmc', 'm1')
    expect(resolved.context.contextWindow).toBe(200000)
    // No output budget is ever reported to dsh: a reported cap materializes
    // into every harness request and reserves compaction room there.
    expect('defaultMaxTokens' in resolved).toBe(false)
    expect(resolved.name).toBe('Demo One')

    const withModes = await adapter.resolveModel('vllmc', 'modes')
    expect(withModes.reasoning.efforts.map((e) => e.id)).toEqual(['fast', 'smart'])
    expect(withModes.reasoning.defaultEffort).toBe('smart')
  })
})

describe('image forwarding', () => {
  const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const pngUrl = `data:image/png;base64,${Buffer.from(pngBytes).toString('base64')}`
  const ref = { attachmentId: 'sha256:0123456789abcdef', mediaType: 'image/png', bytes: 8, width: 64, height: 32, name: 'shot.png' }

  function withVision(snapshot) {
    snapshot.config.models.push({
      id: 'vision',
      server: 's1',
      vllmModelId: 'demo-model',
      maxOutputTokens: 128,
      capabilities: { toolCalling: true, imageInput: true },
    })
  }

  function fakeStore(readImage) {
    const calls = []
    return {
      calls,
      readImage: async (r, signal) => {
        calls.push(r.attachmentId)
        if (readImage) return readImage(r)
        return { ref: r, data: pngBytes }
      },
    }
  }

  function imageTurn(extra = []) {
    return [{ role: 'user', content: [{ type: 'text', text: 'look:' }, { type: 'image', attachment: ref }, ...extra] }]
  }

  it('catches the modality lie: imageInput capabilities reach the catalog and the resolved route', async () => {
    await setup(withVision)
    const models = await adapter.listModels('vllmc')
    expect(models.find((m) => m.id === 'vision').inputModalities).toEqual(['text', 'image'])
    expect(models.find((m) => m.id === 'm1').inputModalities).toEqual(['text'])
    const resolved = await adapter.resolveModel('vllmc', 'vision')
    expect(resolved.inputModalities).toEqual(['text', 'image'])
  })

  it('catches the blind eye: a pasted image reaches the wire as an image_url data URL', async () => {
    const store = fakeStore()
    await setup(withVision, { resolveAttachments: () => store })
    await collect(adapter.stream(options({ model: 'vision', messages: imageTurn() })))
    expect(userTurn(backend.requests.at(-1).body).content).toEqual([
      { type: 'text', text: 'look:' },
      { type: 'image_url', image_url: { url: pngUrl } },
    ])
    expect(store.calls).toEqual([ref.attachmentId])
  })

  it('passes through DSH’s text-only image projection without reading the store or substituting our own text', async () => {
    const store = fakeStore()
    await setup(withVision, { resolveAttachments: () => store })
    // LlmRuntime projects this before adapter dispatch because the model
    // advertises text-only input. The adapter must not keep a second policy.
    const projected = imageTurn().map((message) => ({
      ...message,
      content: message.content.map((block) => block.type === 'image' ? { type: 'text', text: textOnlyImageText(block.attachment) } : block),
    }))
    await collect(adapter.stream(options({ messages: projected })))
    expect(store.calls).toEqual([])
    expect(userTurn(backend.requests.at(-1).body).content).toBe(`look:${textOnlyImageText(ref)}`)
  })

  it('catches the fake eye: a vision model without an attachment service degrades to honest text', async () => {
    await setup(withVision)
    await collect(adapter.stream(options({ model: 'vision', messages: imageTurn() })))
    expect(userTurn(backend.requests.at(-1).body).content).toBe('look:[image attached to this message; not forwarded by the bridge]')
  })

  it('catches the corrupt-bytes failure: one unreadable attachment placeholders, the turn still runs', async () => {
    const store = fakeStore(() => {
      throw new Error('attachment purged')
    })
    await setup(withVision, { resolveAttachments: () => store })
    const chunks = await collect(adapter.stream(options({ model: 'vision', messages: imageTurn() })))
    expect(chunks.at(-1).reason).toEqual({ kind: 'stop' })
    expect(userTurn(backend.requests.at(-1).body).content).toContain('not forwarded by the bridge')
  })

  it('catches re-reading an offloaded image: offloaded occurrences use harness text, the store stays untouched', async () => {
    const store = fakeStore()
    await setup(withVision, { resolveAttachments: () => store })
    await collect(
      adapter.stream(
        options({
          model: 'vision',
          messages: [{ role: 'user', content: [{ type: 'image', attachment: ref, offloaded: true }] }],
        }),
      ),
    )
    expect(store.calls).toEqual([])
    const content = userTurn(backend.requests.at(-1).body).content
    expect(typeof content).toBe('string')
    expect(content).toContain('image omitted to fit request image limits')
  })

  it('catches the dropped screenshot: an image in a tool result replays as wire parts', async () => {
    const store = fakeStore()
    await setup(withVision, { resolveAttachments: () => store })
    await collect(
      adapter.stream(
        options({
          model: 'vision',
          messages: [
            { role: 'user', content: [{ type: 'text', text: 'read it' }] },
            { role: 'assistant', content: [{ type: 'tool-call', id: 'call_r', name: 'read_image', arguments: '{"path":"a.png"}' }] },
            { role: 'tool', toolCallId: 'call_r', content: [{ type: 'text', text: 'PNG 64x32' }, { type: 'image', attachment: ref }] },
          ],
        }),
      ),
    )
    const toolMsg = backend.requests.at(-1).body.messages.find((m) => m.role === 'tool')
    expect(toolMsg.content).toEqual([
      { type: 'text', text: 'PNG 64x32' },
      { type: 'image_url', image_url: { url: pngUrl } },
    ])
  })
})
