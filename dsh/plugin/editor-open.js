/**
 * Host-side editor-open bridge for vLLM-Copilot.
 *
 * Exposes two owner-authenticated Connection Fetch routes for the browser half
 * (`client.js`):
 *   - GET  /api/vllmc.editor-status  -> live availability + openFilesInEditor mode
 *   - POST /api/vllmc.open-file      -> validate/resolve target & forward to VS Code ControlServer
 *
 * Security & cross-platform posture:
 *   - Runs behind DSH's owner-Peer Connection admission (403 for non-owners).
 *   - Supports Windows drive letters, UNC paths, WSL, and POSIX paths equally.
 *   - Relative paths and `dsh-resource://file/session/...` paths are resolved
 *     against the session's workspace `cwd` and confined inside it (no `..` escape).
 *   - Deliverable `actionUrl` coordinates (`changes.open` / `present.open`) are
 *     resolved server-side via `workspaceChanges` / `sessionQuery`.
 *   - Every resolved path must exist as a regular file on disk before forwarding.
 *   - Resolves the target VS Code windows per request through the editor
 *     phonebook (`editor-registry.js`): the window whose workspace folder
 *     contains the file first, then the window the user focused last, and every
 *     live window after it — a request walks that list until one ANSWERS,
 *     because a listed window can be closing with its port already gone. One dsh
 *     is shared by every window, so a burned-in URL would open the file in
 *     somebody else's editor. `VLLMC_EDITOR_URL` / `VLLMC_EDITOR_TOKEN` remain
 *     the fallback for a phonebook-less deployment.
 */
import { statSync } from 'node:fs'
import path from 'node:path'
import { editorsDirFrom, resolveEditorCandidates } from './editor-registry.js'

export const name = 'vllmc-editor-open'
export const inject = {
  connection: { required: true },
  sessions: { required: false },
  sessionQuery: { required: false },
  workspaceChanges: { required: false },
}

const FILE_ADDRESS_PREFIX = 'dsh-resource://file/'

/** Extensions DSH previews natively (media/documents) that stay in DSH under `code` mode. */
export const PREVIEW_MEDIA_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.ico', '.bmp', '.avif',
  '.pdf', '.docx', '.xlsx', '.pptx',
  '.mp3', '.mp4', '.wav', '.webm', '.ogg', '.m4a', '.mov',
  '.zip', '.tar', '.gz', '.7z', '.rar',
])

const NO_STORE_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
}

function jsonResponse(status, payload) {
  return new Response(JSON.stringify(payload), { status, headers: NO_STORE_HEADERS })
}

/** Whether a decoded first segment is a Windows drive letter (`C:`). */
function isDriveSegment(segment) {
  return typeof segment === 'string' && /^[A-Za-z]:$/.test(segment)
}

/** Whether `p` is absolute on POSIX, Windows drive, or UNC. */
export function isAbsoluteFilePath(p) {
  return typeof p === 'string' && (p.startsWith('/') || /^[A-Za-z]:[/\\]/.test(p) || p.startsWith('\\\\') || p.startsWith('//'))
}

/** Whether `filePath` has an extension kept in DSH preview under `code` mode. */
export function isPreviewMediaPath(filePath) {
  if (typeof filePath !== 'string' || !filePath) return false
  const clean = filePath.split(/[?#]/, 1)[0]
  const dot = clean.lastIndexOf('.')
  const slash = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'))
  if (dot <= slash) return false
  return PREVIEW_MEDIA_EXTENSIONS.has(clean.slice(dot).toLowerCase())
}

/**
 * Parse a `dsh-resource://file/...` URI using DSH's exact workspace-path grammar
 * (`@deepseek-ai/dsh-util-workspace-path`).
 */
export function parseFileAddress(address) {
  if (typeof address !== 'string' || !address.startsWith(FILE_ADDRESS_PREFIX)) return undefined
  try {
    const end = address.search(/[?#]/)
    const parts = address.slice(FILE_ADDRESS_PREFIX.length, end === -1 ? undefined : end).split('/')
    const [scope, ...rest] = parts
    if (scope === 'session') {
      const [id, ...segments] = rest
      if (!id || segments.length === 0) return undefined
      const sessionId = decodeURIComponent(id)
      const relOrAbs = segments.map(decodeURIComponent).join('/')
      if (!sessionId || !relOrAbs) return undefined
      return { scope: 'session', sessionId, path: relOrAbs }
    }
    if (scope === 'absolute') {
      const unc = rest[0] === '' && rest.length > 1
      const segments = (unc ? rest.slice(1) : rest).map(decodeURIComponent)
      if (segments.length === 0 || segments[0] === '') return undefined
      if (unc) return { scope: 'absolute', path: `//${segments.join('/')}` }
      return {
        scope: 'absolute',
        path: isDriveSegment(segments[0]) ? segments.join('/') : `/${segments.join('/')}`,
      }
    }
    return undefined
  } catch {
    return undefined
  }
}

/**
 * Resolve `relativePath` inside `rootDir`, returning `undefined` if it escapes `rootDir`.
 * Handles both POSIX and Windows paths via `node:path`.
 */
export function resolveWithinRoot(rootDir, relativePath, pathMod = path) {
  if (typeof rootDir !== 'string' || !rootDir.trim()) return undefined
  if (typeof relativePath !== 'string' || !relativePath.trim() || relativePath.includes('\0')) return undefined
  const base = pathMod.resolve(rootDir)
  const resolved = pathMod.resolve(base, relativePath)
  const rel = pathMod.relative(base, resolved)
  if (rel === '..' || rel.startsWith(`..${pathMod.sep}`) || pathMod.isAbsolute(rel)) {
    return undefined
  }
  return resolved
}

/** Extract `cwd` from a `sessionQuery.readSession()` snapshot across DSH shapes. */
function extractSessionCwd(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return undefined
  if (typeof snapshot.cwd === 'string' && snapshot.cwd.trim()) return snapshot.cwd.trim()
  if (snapshot.session && typeof snapshot.session.cwd === 'string' && snapshot.session.cwd.trim()) {
    return snapshot.session.cwd.trim()
  }
  if (snapshot.header && typeof snapshot.header.cwd === 'string' && snapshot.header.cwd.trim()) {
    return snapshot.header.cwd.trim()
  }
  const events = Array.isArray(snapshot) ? snapshot : Array.isArray(snapshot.events) ? snapshot.events : []
  for (const ev of events) {
    if (ev && typeof ev === 'object' && ev.data && typeof ev.data.cwd === 'string' && ev.data.cwd.trim()) {
      return ev.data.cwd.trim()
    }
  }
  return undefined
}

/**
 * Resolve a deliverable `actionUrl` (`api/changes.open?...` or `api/present.open?...`)
 * into a concrete filesystem path using server-side DSH services.
 */
export async function resolveActionUrlTarget(actionUrl, deps) {
  if (typeof actionUrl !== 'string' || !actionUrl.trim()) {
    return { error: 'actionUrl is required', status: 400 }
  }
  let parsed
  try {
    parsed = new URL(actionUrl, 'http://localhost/')
  } catch {
    return { error: 'invalid actionUrl', status: 400 }
  }
  const sessionId = parsed.searchParams.get('sessionId') ?? ''
  const seq = Number(parsed.searchParams.get('seq'))
  const index = Number(parsed.searchParams.get('index'))
  if (!sessionId || !Number.isSafeInteger(seq) || !Number.isSafeInteger(index) || index < 0) {
    return { error: 'invalid deliverable coordinates', status: 400 }
  }

  const pathname = parsed.pathname
  if (pathname.endsWith('/changes.open') || pathname.endsWith('changes.open')) {
    const summary = deps.workspaceChanges?.summary?.(sessionId, seq)
    const file = summary?.files?.[index]
    if (!file || typeof file.path !== 'string') {
      return { error: 'change summary is no longer available for this turn', status: 404 }
    }
    const cwd = (typeof summary.cwd === 'string' && summary.cwd) || (await deps.readSessionCwd(sessionId))
    return resolveCandidatePath(file.path, cwd, true, deps.pathMod)
  }

  if (pathname.endsWith('/present.open') || pathname.endsWith('present.open')) {
    const snapshot = await deps.readSession(sessionId)
    const events = Array.isArray(snapshot) ? snapshot : Array.isArray(snapshot?.events) ? snapshot.events : []
    const event = events.find((ev) => ev && ev.seq === seq && ev.type === 'deliverables/presented')
    const file = event?.data?.files?.[index]
    if (!file || typeof file.path !== 'string') {
      return { error: 'presented file entry not found', status: 404 }
    }
    const cwd = extractSessionCwd(snapshot)
    return resolveCandidatePath(file.path, cwd, false, deps.pathMod)
  }

  return { error: 'unsupported deliverable actionUrl', status: 400 }
}

function resolveCandidatePath(candidate, cwd, confineRelative, pathMod = path) {
  if (typeof candidate !== 'string' || !candidate.trim() || candidate.includes('\0')) {
    return { error: 'path is required', status: 400 }
  }
  const trimmed = candidate.trim()
  if (isAbsoluteFilePath(trimmed)) {
    return { path: pathMod.resolve(trimmed), ...(cwd ? { cwd } : {}) }
  }
  if (!cwd) {
    return { error: 'session workspace directory is unavailable for relative path', status: 400 }
  }
  const resolved = confineRelative ? resolveWithinRoot(cwd, trimmed, pathMod) : pathMod.resolve(cwd, trimmed)
  if (!resolved) {
    return { error: 'relative path escapes the session workspace', status: 403 }
  }
  return { path: resolved, cwd }
}

/**
 * Resolve any supported open request body (`actionUrl`, `address`, or `path` + `sessionId`)
 * to a normalized, verified file path. The session's `cwd` travels with it when
 * the request carried one, because that is what picks the VS Code window.
 */
export async function resolveTargetPath(body, deps) {
  const pathMod = deps.pathMod ?? path
  const checkFile = deps.isRegularFile ?? ((p) => {
    try {
      return statSync(p).isFile()
    } catch {
      return false
    }
  })

  let result
  if (typeof body.actionUrl === 'string' && body.actionUrl.trim()) {
    result = await resolveActionUrlTarget(body.actionUrl, { ...deps, pathMod })
  } else if (typeof body.address === 'string' && body.address.trim()) {
    const parsed = parseFileAddress(body.address.trim())
    if (!parsed) return { error: 'invalid file resource address', status: 400 }
    if (parsed.scope === 'session') {
      const cwd = await deps.readSessionCwd(parsed.sessionId)
      result = resolveCandidatePath(parsed.path, cwd, true, pathMod)
    } else {
      result = resolveCandidatePath(parsed.path, undefined, false, pathMod)
    }
  } else if (typeof body.path === 'string' && body.path.trim()) {
    const cwd =
      typeof body.sessionId === 'string' && body.sessionId.trim()
        ? await deps.readSessionCwd(body.sessionId.trim())
        : undefined
    result = resolveCandidatePath(body.path, cwd, true, pathMod)
  } else {
    return { error: 'address, path, or actionUrl is required', status: 400 }
  }

  if (result.error) return result
  if (result.path.includes('\0')) return { error: 'invalid path', status: 400 }
  if (!checkFile(result.path)) return { error: 'file does not exist', status: 404 }
  return { path: result.path, ...(result.cwd ? { cwd: result.cwd } : {}) }
}

/**
 * Whether a native desktop open names a VS Code-family
 * editor (or the OS default app when `application` is omitted). Routing those through
 * our ControlServer opens the file in the *currently open* VS Code window instead of
 * spawning a new window (or launching regular VS Code when running Insiders/VSCodium).
 */
export function isVscodeApplication(application) {
  if (application === undefined || application === null || application === '') return true
  if (typeof application !== 'string') return false
  const normalized = application.replace(/\\/g, '/').replace(/\/+$/, '')
  const base = (normalized.split('/').pop() ?? '').toLowerCase()
  return (
    /^(code(\s*-\s*insiders|\s+insiders)?|visual\s+studio\s+code(\s*-\s*insiders|\s+insiders)?|vscodium|codium|cursor|windsurf)(\.(exe|cmd|app|desktop))?$/.test(base) ||
    /(^|[\s_-])(vscode|code-insiders|vscodium)([\s_.-]|$)/i.test(base)
  )
}

/** Build the pure route handlers (exported for unit testing without a Cordis host). */
export function createEditorOpenHandlers(deps) {
  const fetchFn = deps.fetch ?? globalThis.fetch
  const getSessions = typeof deps.getSessions === 'function' ? deps.getSessions : () => deps.sessions
  const getSessionQuery = typeof deps.getSessionQuery === 'function' ? deps.getSessionQuery : () => deps.sessionQuery
  const getWorkspaceChanges =
    typeof deps.getWorkspaceChanges === 'function' ? deps.getWorkspaceChanges : () => deps.workspaceChanges

  async function readSession(sessionId) {
    const sq = getSessionQuery()
    if (!sessionId || !sq?.readSession) return undefined
    try {
      return await sq.readSession(sessionId)
    } catch {
      return undefined
    }
  }

  async function readSessionCwd(sessionId) {
    // Fast path for live sessions: avoid re-reading and replay-validating the
    // full session JSONL log on every file click.
    const live = getSessions()?.get?.(sessionId)
    const liveCwd = extractSessionCwd(live)
    if (liveCwd) return liveCwd
    return extractSessionCwd(await readSession(sessionId))
  }

  async function queryStatus(cwd) {
    // Every candidate until one answers: a phonebook entry is a self-claim, and
    // the window that made it can be closing, deaf, or mid-token-rotation. A
    // window that REFUSES (`!res.ok`) is an answer; one that never replies is not.
    for (const ep of deps.getEndpoints(cwd)) {
      try {
        const res = await fetchFn(`${ep.url}/v1/ping`, {
          method: 'GET',
          headers: { authorization: `Bearer ${ep.token}` },
          signal: AbortSignal.timeout(2000),
        })
        if (!res.ok) return { available: false, mode: 'off' }
        const data = await res.json().catch(() => null)
        const raw = data && typeof data === 'object' ? data.openFilesInEditor : undefined
        const mode = raw === 'all' || raw === 'off' ? raw : 'code'
        const editorName =
          data && typeof data === 'object' && typeof data.editorName === 'string' && data.editorName.trim()
            ? data.editorName.trim()
            : 'VS Code'
        return { available: true, mode, editorName }
      } catch {
        /* this window did not answer: the next candidate may */
      }
    }
    return { available: false, mode: 'off' }
  }

  async function handleStatus() {
    return jsonResponse(200, await queryStatus())
  }

  async function forwardOpen(resolvedPath, { line, diff, cwd } = {}) {
    const endpoints = deps.getEndpoints(cwd)
    if (endpoints.length === 0) return { ok: false, error: 'VS Code editor bridge is not connected' }
    let lastError = 'VS Code editor bridge is not connected'
    for (const ep of endpoints) {
      let res
      try {
        res = await fetchFn(`${ep.url}/v1/open-file`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${ep.token}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            path: resolvedPath,
            ...(line !== undefined ? { line } : {}),
            ...(diff ? { diff: true } : {}),
          }),
          signal: AbortSignal.timeout(5000),
        })
      } catch (err) {
        // Transport failure only: this window is gone, the next one may be the
        // user's actual editor, and a click that dies on the first dead port is
        // the bug this list exists to kill.
        lastError = err instanceof Error ? err.message : String(err)
        continue
      }
      const data = await res.json().catch(() => null)
      if (!res.ok || !data || data.ok !== true) {
        return { ok: false, error: (data && typeof data.error === 'string' && data.error) || `HTTP ${res.status}` }
      }
      return { ok: true, path: data.path ?? resolvedPath }
    }
    return { ok: false, error: lastError }
  }

  async function handleOpen(rawBody) {
    let body
    try {
      body = typeof rawBody === 'string' ? JSON.parse(rawBody) : rawBody
    } catch {
      return jsonResponse(400, { ok: false, error: 'request body must be valid JSON' })
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return jsonResponse(400, { ok: false, error: 'request body must be a JSON object' })
    }

    const fromDefaultClick = body.fromDefaultClick === true
    if (deps.getEndpoints().length === 0) {
      return jsonResponse(200, {
        ok: false,
        fallback: fromDefaultClick,
        error: 'VS Code editor bridge is not connected',
      })
    }

    const resolved = await resolveTargetPath(body, {
      workspaceChanges: getWorkspaceChanges(),
      readSession,
      readSessionCwd,
      isRegularFile: deps.isRegularFile,
      pathMod: deps.pathMod,
    })
    if (resolved.error) {
      return jsonResponse(resolved.status ?? 400, {
        ok: false,
        fallback: fromDefaultClick,
        error: resolved.error,
      })
    }

    // The routing key for this click: the session's folder when the request
    // carried one, else the resolved path itself - the phonebook matches both
    // against every live window's folders, so the file opens in the window the
    // user is working in, not in whichever window booted the harness.
    const routeKey = resolved.cwd ?? resolved.path

    if (fromDefaultClick) {
      const status = await queryStatus(routeKey)
      if (!status.available || status.mode === 'off') {
        return jsonResponse(200, { ok: false, fallback: true, reason: 'disabled' })
      }
      if (status.mode === 'code' && isPreviewMediaPath(resolved.path)) {
        return jsonResponse(200, { ok: false, fallback: true, reason: 'media' })
      }
    }

    const line =
      typeof body.line === 'number' && Number.isFinite(body.line) && body.line >= 1
        ? Math.trunc(body.line)
        : undefined
    const diff = body.diff === true

    const forwarded = await forwardOpen(resolved.path, { line, diff, cwd: routeKey })
    if (!forwarded.ok) {
      return jsonResponse(200, { ok: false, fallback: fromDefaultClick, error: forwarded.error })
    }
    return jsonResponse(200, { ok: true, path: forwarded.path })
  }

  return { handleStatus, handleOpen, queryStatus, forwardOpen }
}

const CORDIS_ORIGINAL = Symbol.for('cordis.original')

/** Unwrap a Cordis traceable service proxy so method patches reach the shared instance. */
function unwrapCordisService(service) {
  if (!service || typeof service !== 'object') return service
  const orig = Reflect.get(service, CORDIS_ORIGINAL)
  return orig && typeof orig === 'object' ? orig : service
}

/**
 * Intercept dsh's `desktopFiles.open` so a native file-open gesture (the file
 * context menu, the Document Preview toolbar, the Edited Files and Present cards)
 * lands in the VS Code window that owns the path instead of spawning a new window
 * or a different editor build. 0.2.3 moved these gestures out of the `session`
 * remote namespace into this service, `desktopFiles/open` in place of
 * `session/openWorkspacePath`.
 *
 * The override is visible to remote callers because a direct Typert call resolves
 * the method per invocation (`const call = Reflect.get(receiver, method)` in
 * `dsh-typert-protocol`), so an own property on the instance is exactly what the
 * gateway invokes; nothing captures the prototype's function at registration.
 *
 * What runs natively: `reveal`, a non-editor application, and anything the user's
 * `openFilesInEditor` mode excludes. That mode is asked here rather than assumed,
 * so `off` really returns the file to the OS handler and `code` leaves media files
 * alone, the same two rules the browser click path applies. Before that check was
 * here, this path forwarded unconditionally and `off` only meant off in the GUI.
 */
export function patchDesktopFilesOpen(desktopFiles, handlers, deps = {}) {
  const target = unwrapCordisService(desktopFiles)
  if (!target || typeof target.open !== 'function') {
    return () => {}
  }
  const hadOwn = Object.prototype.hasOwnProperty.call(target, 'open')
  const orig = target.open
  const pathMod = deps.pathMod ?? path
  const checkFile = deps.isRegularFile ?? ((p) => {
    try {
      return statSync(p).isFile()
    } catch {
      return false
    }
  })

  async function vllmcDesktopOpen(request, signal) {
    if (
      request &&
      typeof request === 'object' &&
      request.action !== 'reveal' &&
      typeof request.path === 'string' &&
      request.path.trim() &&
      !request.path.includes('\0') &&
      isVscodeApplication(request.application)
    ) {
      const resolved = pathMod.resolve(request.path.trim())
      if (checkFile(resolved)) {
        // The clicked path is itself the routing key: the window whose folder
        // contains it is the one that should open it.
        const status = await handlers.queryStatus(resolved)
        const wanted = status.available && status.mode !== 'off' && !(status.mode === 'code' && isPreviewMediaPath(resolved))
        if (wanted) {
          const res = await handlers.forwardOpen(resolved, { cwd: resolved })
          if (res.ok) return { opened: true }
        }
      }
    }
    return orig.call(this, request, signal)
  }

  target.open = vllmcDesktopOpen
  return () => {
    if (target.open === vllmcDesktopOpen) {
      if (hadOwn) target.open = orig
      else delete target.open
    }
  }
}

export function apply(ctx, config = {}) {
  if (!ctx.connection?.fetch?.register) return

  // Which windows serve one request, best first: the phonebook (every live
  // window, routed by the folder the request belongs to), then the explicit
  // config seam the tests use, then the launch environment. A request walks the
  // list until a window answers, so one stale entry cannot strand a file click
  // while the user's editor is open two entries down.
  const editorsDir = config.editorsDir || editorsDirFrom()
  const getEndpoints = (cwd) => {
    const url = String(config.controlUrl ?? '').trim().replace(/\/+$/, '')
    const token = String(config.controlToken ?? '').trim()
    if (url && token) return [{ url, token }]
    return resolveEditorCandidates({ editorsDir, cwd })
  }

  const handlers = createEditorOpenHandlers({
    getEndpoints,
    getSessions: () => ctx.sessions,
    getSessionQuery: () => ctx.sessionQuery,
    getWorkspaceChanges: () => ctx.workspaceChanges,
  })

  const dStatus = ctx.connection.fetch.register({
    path: '/api/vllmc.editor-status',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async () => handlers.handleStatus(),
  })

  const dOpen = ctx.connection.fetch.register({
    path: '/api/vllmc.open-file',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      const raw = typeof request?.text === 'function' ? await request.text() : ''
      return handlers.handleOpen(raw)
    },
  })

  // Route dsh's own native file-open gestures through our ControlServer once the
  // desktop file service is active. It rides the `workspace-files` row, which the
  // web composition mounts and a headless profile does not, and `effect` is the
  // only disposal seam cordis has: it fires no `dispose` event.
  if (typeof ctx.inject === 'function') {
    ctx.inject(['desktopFiles'], (subCtx) => {
      subCtx.effect(
        () => patchDesktopFilesOpen(subCtx.desktopFiles, handlers),
        'vllmc: desktopFiles open patch',
      )
    })
  } else if (ctx.desktopFiles) {
    ctx.effect(() => patchDesktopFilesOpen(ctx.desktopFiles, handlers), 'vllmc: desktopFiles open patch')
  }

  ctx.effect(
    () => () => {
      if (typeof dStatus === 'function') void dStatus()
      if (typeof dOpen === 'function') void dOpen()
    },
    'vllmc: editor-open routes',
  )
}
