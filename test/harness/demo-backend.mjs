import http from 'node:http'

/**
 * OpenAI-compatible loopback mock: the deterministic wiretap. Records every
 * request (headers + parsed body), answers from a scripted queue with a
 * sensible default, and can hold a response open for cancellation tests.
 * Also answers `/v1/models` so the core's runtime-limits probe succeeds - on
 * the EXACT path only, and every other path that asks for the model list is
 * recorded and refused: a base URL carrying its own `/v1` must not turn the
 * probe into `/v1/v1/models`, and an `includes('/v1/models')` match would
 * answer that wrong path and hide the bug.
 */
export async function startDemoBackend({ models } = {}) {
  const served = models ?? [
    { id: 'demo-model', max_model_len: 200000 },
    { id: 'cheap-model', max_model_len: 8192 },
  ]
  const requests = []
  /** Every model-list probe path, exact, in arrival order (`modelProbes`). */
  const modelProbes = []
  const queue = []
  const held = []

  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
    if (req.method === 'GET' && /\/models\/?$/.test(pathname)) {
      modelProbes.push(pathname)
      if (pathname !== '/v1/models') {
        res.writeHead(404, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: { message: `demo backend serves GET /v1/models only, saw GET ${pathname}` } }))
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ object: 'list', data: served.map((m) => ({ object: 'model', id: m.id, root: m.id, max_model_len: m.max_model_len })) }))
      return
    }
    if (req.method === 'POST' && pathname.endsWith('/v1/chat/completions')) {
      let raw = ''
      req.on('data', (c) => (raw += c))
      req.on('end', () => {
        let body
        try {
          body = JSON.parse(raw)
        } catch {
          // A test bug must fail the test, not kill the rail process with an
          // uncaught exception inside the request handler.
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: { message: 'demo backend received a non-JSON request body' } }))
          return
        }
        requests.push({ headers: req.headers, body })
        const spec = queue.shift() ?? { reply: 'mock reply' }
        if (spec.status) {
          res.writeHead(spec.status, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(spec.json ?? { error: { message: spec.errorText ?? 'mock error' } }))
          return
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        const write = (chunk) => res.write(`data: ${JSON.stringify(chunk)}\n\n`)
        for (const chunk of spec.chunks ?? textChunks(spec.reply, spec.usage)) write(chunk)
        res.write('data: [DONE]\n\n')
        if (spec.hold) held.push(res)
        else res.end()
      })
      return
    }
    res.writeHead(404)
    res.end()
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    modelProbes,
    script(...specs) {
      queue.push(...specs)
    },
    reset() {
      queue.length = 0
      requests.length = 0
      modelProbes.length = 0
    },
    close() {
      for (const res of held) res.destroy()
      return new Promise((resolve) => server.close(resolve))
    },
  }
}

export function textChunks(text = 'mock reply', usage) {
  const chunks = []
  const size = 16
  for (let i = 0; i < String(text).length; i += size) {
    chunks.push({ choices: [{ delta: { content: String(text).slice(i, i + size) } }] })
  }
  chunks.push({ choices: [{ delta: {}, finish_reason: 'stop' }] })
  if (usage !== null) {
    chunks.push({ choices: [], usage: usage ?? { prompt_tokens: 500, completion_tokens: 40, total_tokens: 540 } })
  }
  return chunks
}

/**
 * The same wire shape for a turn that asks for a tool instead of text: the
 * arguments stream in fragments, exactly as vLLM sends them, and the calls
 * finalise on `finish_reason: tool_calls` (src/core/request/sseParser.ts).
 *
 * @param name - the tool the model is calling.
 * @param args - the arguments object, serialised and then split on the wire.
 * @param usage - token usage, or null to omit the usage chunk.
 * @returns SSE chunks for `script()`.
 */
export function toolCallChunks(name, args, usage) {
  const wire = JSON.stringify(args)
  const chunks = [
    { choices: [{ delta: { role: 'assistant', tool_calls: [{ index: 0, id: `call-${name}`, type: 'function', function: { name, arguments: '' } }] } }] },
  ]
  for (let i = 0; i < wire.length; i += 12) {
    chunks.push({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: wire.slice(i, i + 12) } }] } }] })
  }
  chunks.push({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })
  if (usage !== null) {
    chunks.push({ choices: [], usage: usage ?? { prompt_tokens: 600, completion_tokens: 20, total_tokens: 620 } })
  }
  return chunks
}

/**
 * The search tripwire: a loopback listener that serves nothing a search could use
 * and records every request that reaches it. It is what remains of the SearXNG
 * stand-in the boot rail used to hand to our deleted engine chain through the
 * harness environment. The arbiter in `dsh/plugin/search.js` has no engine to be
 * handed, so this address goes to NOBODY and the rail asserts the record stays
 * empty - any entry is a search that left the machine.
 *
 * Be exact about what that certifies. It catches a build that wires a search back
 * to an engine address a rail can hand it, or that hardcodes one this listener can
 * see. It cannot see a provider phoning a public vendor, so the promise that the
 * arbiter opens no connection is pinned where it can be - `test/harness/
 * webSearchProvider.test.js` holds a tripwire over `fetch` itself.
 *
 * @returns `{ url, requests, close }`. `url` exists so a failure message can name
 *   the address that caught something; no caller may put it in a child environment.
 */
export async function startSearchTripwire() {
  const requests = []
  const server = http.createServer((req, res) => {
    req.resume()
    requests.push({ method: req.method, url: req.url ?? '', headers: req.headers })
    // 503, never a plausible answer: a stray caller that reaches this address must
    // fail visibly in its own logs too, not read a body we invented.
    res.writeHead(503, { 'Content-Type': 'text/plain' })
    res.end('vLLM-Copilot rail: no search may reach this address\n')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}
