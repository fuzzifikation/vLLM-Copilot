/**
 * The editor tool surface inside dsh, mounted as an agent-preset child.
 *
 * The tool IMPLEMENTATIONS live in the extension (`src/vscode/harness/editor-tools.ts`),
 * served as MCP over each window's loopback control channel. What this plugin
 * owns is the routing: it reads the editor phonebook (`editor-registry.js`),
 * asks the reachable window which tools it offers, republishes each one as
 * `mcp__vllmc_editor__<tool>` in dsh's `tools` service, and on every call
 * resolves the target window again from the CALLING SESSION's working
 * directory. That per-call resolution is the whole point: one shared dsh now
 * serves several VS Code windows, and a tool call belongs to the window whose
 * folder the session is running in - not to whichever window started the
 * harness.
 *
 * No URL and no bearer token ever lands in `cordis.patch.yml`: the profile
 * mounts this child by name alone, and the addresses stay in the phonebook,
 * where they die with the window that wrote them.
 *
 * Plain ESM, only node builtins. Nothing here may take dsh down: a window that
 * does not answer is stepped over on the way to the next phonebook candidate,
 * and only an editor scene with NOTHING living in it means no tools, said once
 * in the log, with a call that finds nobody answering with honest text.
 */
import { editorsDirFrom, resolveEditorCandidates } from './editor-registry.js'

export const name = 'editor-tools-vllmc'

/** `tools` exists only inside a preset child fiber, which is what this is. */
export const inject = ['tools', 'workingDirectory']

const MCP_PATH = '/mcp'

/** Failures that prove no HTTP request reached a listener; a reset after send is not among them. */
const UNDELIVERED_CODES = new Set([
  'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'ERR_INVALID_URL',
])

function undelivered(err) {
  const queue = [err]
  const seen = new Set()
  while (queue.length > 0) {
    const current = queue.shift()
    if (!current || typeof current !== 'object' || seen.has(current)) continue
    seen.add(current)
    if (typeof current.code === 'string' && UNDELIVERED_CODES.has(current.code)) return true
    // Node refuses its blocked-port list before opening a socket. The phonebook
    // tests use port 1 as a dead endpoint and real stale entries may name one.
    if (current.message === 'bad port') return true
    if (Array.isArray(current.errors)) queue.push(...current.errors)
    if (current.cause) queue.push(current.cause)
  }
  return false
}

/**
 * One JSON-RPC round trip against a window's control channel.
 *
 * Only a proven failure to deliver may fail over to another window. A generic
 * fetch rejection can arrive after the command started, so retrying it would
 * execute a mutating tool twice. `retryAnyTransport` is reserved for the
 * read-only boot listing, whose retries have no side effects.
 */
async function callMcp(endpoint, method, params, signal, retryAnyTransport = false) {
  let res
  try {
    res = await fetch(`${endpoint.url}${MCP_PATH}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${endpoint.token}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal,
    })
  } catch (err) {
    if (signal?.aborted) throw err
    const retry = retryAnyTransport || undelivered(err)
    const detail = err?.cause?.message ?? err?.message ?? err
    throw Object.assign(new Error(retry
      ? `the editor window at ${endpoint.url} did not answer (${detail})`
      : `the connection to the editor window at ${endpoint.url} failed after ${method} may have reached it (${detail}); the tool may have run and was not retried elsewhere`), {
      transport: retry,
    })
  }
  let text = ''
  let readError
  try {
    text = await res.text()
  } catch (err) {
    if (signal?.aborted) throw err
    readError = err
  }
  let body
  if (text) {
    try {
      body = JSON.parse(text)
    } catch {
      if (res.ok) throw new Error(`the editor window at ${endpoint.url} returned invalid JSON for ${method}; the tool may have run and was not retried elsewhere`)
      body = null
    }
  }
  if (!res.ok) {
    const reason = typeof body?.error?.message === 'string' ? body.error.message : `HTTP ${res.status}`
    throw new Error(`the editor window at ${endpoint.url} refused the request (${reason})`)
  }
  if (readError) {
    throw new Error(`the editor window at ${endpoint.url} lost the connection while returning the ${method} response (${readError?.message ?? readError}); the tool may have run and was not retried elsewhere`)
  }
  if (!text) {
    throw new Error(`the editor window at ${endpoint.url} returned an empty ${method} response; the tool may have run and was not retried elsewhere`)
  }
  if (body?.error) {
    throw new Error(`the editor window reported: ${body.error.message ?? JSON.stringify(body.error)}`)
  }
  if (!body || typeof body !== 'object' || !Object.prototype.hasOwnProperty.call(body, 'result')) {
    throw new Error(`the editor window at ${endpoint.url} returned an incomplete ${method} response; the tool may have run and was not retried elsewhere`)
  }
  return body?.result
}

/** The model-facing text of one MCP `tools/call` result. */
function resultText(result) {
  return Array.isArray(result?.content)
    ? result.content.filter((block) => block?.type === 'text').map((block) => block.text).join('\n')
    : ''
}

export async function apply(ctx, config = {}) {
  const editorsDir = config.editorsDir || editorsDirFrom()
  const candidates = resolveEditorCandidates({ editorsDir })
  if (candidates.length === 0) {
    ctx.logger?.warn?.(
      'vllmc editor tools not mounted: no open VS Code window is listed in the editor phonebook. ' +
        `Start the harness from the editor (it publishes itself into ${editorsDir}), or open a file from the harness panel once a window is running.`,
    )
    return
  }

  // The boot listing asks the best candidate and, when that window is deaf, the
  // next one. Every window serves the same tool list, so the FIRST window that
  // answers is as good a mount as any: the alternative — giving up because the
  // window the user focused last happens to be closing — leaves the harness with
  // no editor tools at all while an editor sits right there.
  let usable = []
  for (const candidate of candidates) {
    let listed
    try {
      listed = await callMcp(candidate, 'tools/list', {}, AbortSignal.timeout(10_000), true)
    } catch (err) {
      ctx.logger?.debug?.(
        `vllmc editor tools: no tool list from the ${candidate.reason} window at ${candidate.url} ` +
          `(${err?.message ?? err}); trying the next phonebook candidate.`,
      )
      continue
    }
    const found = (Array.isArray(listed?.tools) ? listed.tools : []).filter((t) => t && typeof t.name === 'string' && t.name)
    if (found.length === 0) {
      ctx.logger?.debug?.(
        `vllmc editor tools: the ${candidate.reason} window at ${candidate.url} reported no tools; trying the next phonebook candidate.`,
      )
      continue
    }
    usable = found
    break
  }
  if (usable.length === 0) {
    ctx.logger?.warn?.(
      `vllmc editor tools not mounted: none of the ${candidates.length} editor window(s) in the phonebook could list them.`,
    )
    return
  }

  const disposers = []
  try {
    for (const tool of usable) {
      const disposer = ctx.tools.register({
        name: `mcp__vllmc_editor__${tool.name}`,
        description: tool.description,
        parameters: tool.inputSchema,
        // No timeoutMs: DSH's tool contract defines omission as no deadline.
        // The editor window owns cancellation of its own command.
        output: {
          schema: {
            type: 'object',
            properties: { text: { type: 'string' }, isError: { type: 'boolean' } },
            required: ['text'],
            additionalProperties: false,
          },
          render: (_args, val) => [{ type: 'text', text: String(val?.text ?? '') }],
        },
        execute: async (args, exec) => {
          let cwd
          try {
            cwd = exec?.agent?.session ? ctx.workingDirectory.get(exec.agent.session) : undefined
          } catch {
            /* no session directory to route by: the focused window will do */
          }
          const targets = resolveEditorCandidates({ editorsDir, cwd })
          if (targets.length === 0) return { text: 'No open editor window is reachable for this workspace.', isError: true }
          const params = { name: tool.name, arguments: args && typeof args === 'object' ? args : {} }
          let lastError
          for (const target of targets) {
            ctx.logger?.debug?.(`vllmc editor tool ${tool.name} → the ${target.reason} window at ${target.url}`)
            try {
              const result = await callMcp(target, 'tools/call', params, exec?.signal)
              if (!result || typeof result !== 'object' || !Array.isArray(result.content)) {
                throw new Error(`the editor window at ${target.url} returned a malformed tools/call result for ${tool.name}; the tool may have run and was not retried elsewhere`)
              }
              return { text: resultText(result), ...(result?.isError ? { isError: true } : {}) }
            } catch (err) {
              // A window that answered is a window with an answer to report:
              // the tool error goes to the model as thrown, and so does the
              // user's own cancel. Only proven non-delivery dials again.
              if (!err?.transport) throw err
              lastError = err
              ctx.logger?.debug?.(
                `vllmc editor tool ${tool.name} unreachable at the ${target.reason} window (${err.message}); trying the next phonebook candidate.`,
              )
            }
          }
          return {
            text: `No reachable editor window could run ${tool.name}: ${lastError?.message ?? lastError}`,
            isError: true,
          }
        },
      })
      if (typeof disposer === 'function') disposers.push(disposer)
    }
    ctx.effect(() => () => {
      for (const d of disposers) d()
    })
  } catch (err) {
    // Registration is scoped to this fiber, and the listings above are awaits an
    // editor reload can overtake: a half-mounted tool set would have the model
    // calling tools whose executor died with the old fiber. Roll the whole
    // generation back and say so — the harness runs fine without editor tools.
    for (const d of disposers) {
      try {
        d()
      } catch {
        /* already gone with the fiber */
      }
    }
    ctx.logger?.warn?.(`vllmc editor tools not mounted: registration failed (${err?.message ?? err}).`)
    return
  }
  ctx.logger?.info?.(`vllmc editor tools mounted: ${usable.length} tool(s), routed per session through ${editorsDir}`)
}
