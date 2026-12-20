/**
 * Editor workspace handoff for vLLM-Copilot.
 *
 * One owner-authenticated route for the extension:
 *   - POST /api/vllmc.workspace  { "path": "<editor folder>" } -> { ok, workspaceId, path }
 *
 * The harness UI keeps no server-side record of "the folder this window is
 * working in": a new session lands in whichever REGISTERED workspace has the
 * newest session, falling back to the newest `createdAt` (dsh-client-ui-workspace
 * `recentWorkspace`). A folder dsh does not know is therefore not a folder the
 * user can work in, so every window that starts, adopts, or focuses the harness
 * hands its own folder over here.
 *
 * dsh does the writing. `storages/workspace.json` is live user data owned by
 * dsh's storage layer, whose units are memory-authoritative and written whole,
 * so a file written under a running harness is invisible to its in-memory
 * registry, gets replaced by its next atomic save, and never reaches the
 * `workspace/follow` frames the open UIs listen to. `workspaceRegistry.create`
 * is the same call the UI's own "Add folder" makes: it canonicalizes through
 * `fs.realpath` (a row whose spelling dsh cannot attach a session to kills
 * every session in it, the lowercase-drive lesson of 2026-10-05), and for a NEW
 * path it writes durably, prepends the registry order, and tells every live
 * client. For a canonical path dsh already owns it returns the existing entity
 * and writes nothing, which is why this route is safe to call on every window
 * focus: a repeat can never reset the row's `sessionIds`.
 *
 * Auth is dsh's own too: this sits on the owner-authenticated Connection Fetch
 * channel beside `/api/vllmc.open-file`, so no second secret exists to mint,
 * distribute, or get wrong.
 */
import { isAbsoluteFilePath } from './editor-open.js'

export const name = 'vllmc-workspace-handoff'
export const inject = {
  connection: { required: true },
  workspaceRegistry: { required: true },
}

const NO_STORE_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
}

function jsonResponse(status, payload) {
  return new Response(JSON.stringify(payload), { status, headers: NO_STORE_HEADERS })
}

/** Build the pure route handler (exported for unit testing without a Cordis host). */
export function createWorkspaceHandoffHandler(deps) {
  return async function handleRegister(rawBody) {
    let body
    try {
      body = typeof rawBody === 'string' ? JSON.parse(rawBody) : rawBody
    } catch {
      return jsonResponse(400, { ok: false, error: 'request body must be valid JSON' })
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return jsonResponse(400, { ok: false, error: 'request body must be a JSON object' })
    }
    const dir = typeof body.path === 'string' ? body.path.trim() : ''
    if (!dir || dir.includes('\0')) return jsonResponse(400, { ok: false, error: 'path is required' })
    // Only a fully qualified directory reaches dsh. `realpath` resolves a
    // relative path against the HARNESS process's cwd, so a relative spelling
    // would register some other directory and the editor would keep showing
    // the wrong folder while every check here read as success.
    if (!isAbsoluteFilePath(dir)) return jsonResponse(400, { ok: false, error: 'path must be absolute' })
    try {
      const workspace = await deps.registry.create(dir)
      return jsonResponse(200, { ok: true, workspaceId: workspace.id, path: workspace.path, title: workspace.title })
    } catch (err) {
      // dsh rejects a missing path, a file, and anything it cannot canonicalize.
      // Its reason is the user's diagnostic; the harness keeps running either way.
      return jsonResponse(500, { ok: false, error: err instanceof Error ? err.message : String(err) })
    }
  }
}

export function apply(ctx) {
  if (!ctx.connection?.fetch?.register) return
  const registry = ctx.workspaceRegistry
  if (typeof registry?.create !== 'function') return
  const handleRegister = createWorkspaceHandoffHandler({ registry })
  const disposeRoute = ctx.connection.fetch.register({
    path: '/api/vllmc.workspace',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => handleRegister(typeof request?.text === 'function' ? await request.text() : ''),
  })
  ctx.effect(
    () => () => {
      if (typeof disposeRoute === 'function') void disposeRoute()
    },
    'vllmc: workspace handoff route',
  )
}
