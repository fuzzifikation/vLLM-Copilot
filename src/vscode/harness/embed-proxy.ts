/**
 * The embedded-GUI seam: a cookie-jar reverse proxy that lets a chromeless
 * webview panel host the harness UI, which Chromium otherwise refuses to let
 * any frame load.
 *
 * The problem, precisely: the harness authenticates its browser session with
 * an HttpOnly `SameSite=Strict` cookie (dsh-client-connection stamps the
 * attributes itself), the webview page lives on the `vscode-webview://`
 * origin, and Chromium never sends Strict cookies across that boundary — a
 * direct iframe only ever reaches the server's 401 text (certified the hard
 * way in 0.0.10/0.0.11, and upstream discussion 9002). The attributes are
 * BROWSER policy, not wire validation: to the harness, a `Cookie:` header is
 * a `Cookie:` header whoever wrote it. So the extension writes it.
 *
 * The shape: a loopback HTTP server on a stable port. It logs in to the
 * token-bearing harness URL once (following the 303 and keeping every
 * Set-Cookie in a server-side jar), strips cookies from what the webview
 * could store, and injects the jar into every forwarded request — plain,
 * SSE (`/plugins/events`), RPC POST, and the WebSocket upgrade alike (raw
 * socket splice after header rewrite; no `ws` dependency, keeping the
 * extension's zero-runtime-dependency rule). Same-origin from the page's
 * point of view, so relative routes, the module preload list, and the mux
 * WebSocket all just work.
 *
 * The gift that keeps giving: the port is stable across harness restarts,
 * so the one URL the panel (or a pinned browser window) holds never rots.
 * The token never enters the browser — the panel's iframe src carries no
 * secret, and a harness restart is a `setTarget` call plus an iframe reload,
 * not a new URL to chase.
 *
 * Security shape, honestly: bound to 127.0.0.1 only; the jar and the token
 * never leave the extension host. The door is a stable loopback port, which
 * is the SAME trust domain the harness itself publishes (any loopback process
 * can already read the token from the pid record); the proxy adds no new
 * exposure, and rewrites the harness's own request checks into the truth of
 * the proxied exchange — Host and Origin become the harness's own origin,
 * which is exactly what its loopback trust check expects, and the shell's
 * `Sec-Fetch-Site: cross-site` word is dropped at this boundary because our
 * gate has already judged it and the rewritten request IS same-origin (dsh
 * 0.3.0 403s any forwarded cross-site marker, which rendered the panel as
 * the bare word "forbidden"). In a remote window the panel's
 * Chromium sits on the CLIENT and reaches this loopback only through the
 * workbench's port forwarding; `allowOrigin` registers the forwarded origin
 * the extension resolved via asExternalUri, so panel traffic keeps its
 * same-origin word and a stranger on another origin still eats the 403.
 *
 * No `vscode` import: plain node, testable like `control-server.ts`.
 */
import { createServer, request as nodeRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { connect as netConnect } from 'node:net'
import { formatClientLogReport } from './client-log.js'

export interface EmbedProxyLog {
  info(message: string): void
  warn(message: string): void
  /** Debug tier: one line per proxied request and upgrade when present. */
  debug?(message: string): void
}

export interface EmbedProxyDeps {
  /** Preferred fixed port so the panel's URL survives harness restarts; 0 picks any free port. */
  port: number
  log: EmbedProxyLog
  /**
   * Same-origin back channel: the title beacon the proxy stamps into the
   * index POSTs the frame's document.title here (view id + title), and the
   * extension renames the owning panel. The parent.postMessage route stays
   * as a second opinion; either half arriving renames the tab.
   */
  onTitle?: (view: string, title: string) => void
  /**
   * The chord twin of the title beacon's back channel: the frame fetches
   * its unconsumed modifier chord to `/__dsh-key`, and the extension runs
   * it if it is on the whitelist. Same trust, same fire-and-forget shape,
   * because the parent.postMessage road has proven unreliable in webviews
   * and a shortcut may not depend on one hop.
   */
  onKey?: (chord: string) => void
  /**
   * The link twin of the two beacons above: a link the frame clicked that its
   * own app never opens arrives as a URL, and the extension hands it to the OS.
   * One route only, never the `parent.postMessage` second opinion the title and
   * chord ride, because opening a URL twice opens two tabs: an open is not
   * idempotent, so exactly one transport may carry it.
   */
  onOpen?: (url: string) => void
  /** A bounded, already-redacted browser diagnostic, ready for the host log. */
  onClientLog?: (line: string) => void
}

/** The login walk hops at most this far before declaring the target unusable. */
const MAX_LOGIN_HOPS = 6
const CLIENT_LOG_PATH = '/__dsh-client-log'
const MAX_CLIENT_LOG_BODY = 16_384
const MAX_CLIENT_LOG_REPORTS = 40
const CLIENT_LOG_WINDOW_MS = 60_000

/**
 * The proxy exists to host DSH inside the harness panel. A response that tells
 * the browser not to allow framing produces an unexplained blank pane, so an
 * HTML response loses only its frame-ancestors directive; every other CSP
 * restriction on the page stays intact.
 */
function withoutFrameAncestors(policy: string): string {
  return policy
    .split(';')
    .filter((part) => !/^\s*frame-ancestors(?:\s|$)/i.test(part))
    .join(';')
    .trim()
}

/**
 * Runs inside the embedded harness document. It only observes: original error
 * and rejection behavior is preserved, no thrown value or console argument is
 * JSON-dumped, and all transmission is best-effort. The proxy independently
 * bounds, validates and redacts at the trust boundary.
 */
function installClientErrorHook(w: any): void {
  // No DOM lib in this Node-hosted project: every browser global is reached
  // through the passed page window. The function is serialized into the page.
  const g = w
  if (w.top === w) return
  const sendNative = w.fetch.bind(w)
  const seen = new Set<string>()
  let sent = 0
  const clip = (value: unknown, max: number): string => {
    let text: string
    try {
      text = typeof value === 'string' ? value : String(value)
    } catch {
      text = '[unprintable]'
    }
    return text.length <= max ? text : text.slice(0, max)
  }
  const describe = (value: unknown): { name: string; message: string; stack: string } => {
    try {
      if (value && typeof value === 'object') {
        const e = value as { name?: unknown; message?: unknown; stack?: unknown }
        // A stack is the interchange feature of a real exception. A plain
        // object with a `message` may be arbitrary application data, so its
        // prose is never classified as an Error.
        if (typeof e.stack === 'string') {
          return {
            name: clip(typeof e.name === 'string' ? e.name : 'Error', 120),
            message: clip(typeof e.message === 'string' ? e.message : '', 1000),
            stack: clip(e.stack, 2500),
          }
        }
      }
      // DOMException and similar platform failures carry no stack in Chromium.
      // Their built-in class tag is safe, useful, and contains no app prose.
      const tag = Object.prototype.toString.call(value)
      const brand = tag !== '[object Object]' && tag.startsWith('[object ') ? tag.slice(8, -1) : 'NonError'
      return { name: brand, message: 'non-Error value omitted', stack: '' }
    } catch {
      return { name: 'NonError', message: 'non-Error value omitted', stack: '' }
    }
  }
  const post = (payload: Record<string, unknown>): void => {
    try {
      void sendNative('/__dsh-client-log', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        keepalive: true,
        credentials: 'same-origin',
      }).catch(() => {})
    } catch {
      /* logging must never alter app behavior */
    }
  }
  const emit = (kind: string, detail: { name: string; message: string; stack: string }): void => {
    // Repeated noise from one render loop is one diagnostic, even when each
    // Error instance carries a different stack column. Type-only markers stay
    // distinct per failure channel (console, unhandled rejection, load error).
    const typeOnly = detail.message === 'non-Error value omitted'
    const key = typeOnly ? `${kind}\n${detail.name}` : `${detail.name}\n${detail.message}`
    if (seen.has(key)) return
    if (sent >= 40) {
      if (sent === 40) {
        sent++
        post({ kind: 'client-log-suppressed', message: 'further browser error reports suppressed for this page' })
      }
      return
    }
    seen.add(key)
    sent++
    post({ kind, name: detail.name, message: detail.message, stack: detail.stack })
  }
  try {
    w.addEventListener('error', (event: any) => {
      try {
        const target = event.target ?? null
        if (!event.message && !event.error && target && typeof target.tagName === 'string') {
          emit('error', { name: 'resource-error', message: `${target.tagName || 'resource'} failed to load`, stack: '' })
          return
        }
        emit('error', describe(event.error ?? event.message))
      } catch {
        /* observer only */
      }
    }, true)
    w.addEventListener('unhandledrejection', (event: any) => {
      try {
        emit('unhandledrejection', describe(event.reason))
      } catch {
        /* observer only */
      }
    })
    const originalError = g.console.error
    g.console.error = function (this: unknown, ...args: unknown[]) {
      try {
        const details = args.slice(0, 6).map(describe)
        const firstStack = details.find((d) => d.stack)
        const firstNamed = details.find((d) => d.message !== 'non-Error value omitted')
        if (!firstNamed) {
          emit('console.error', details[0] ?? { name: 'NonError', message: 'non-Error value omitted', stack: '' })
          return Reflect.apply(originalError, this, args)
        }
        emit('console.error', {
          name: firstNamed.name,
          message: firstNamed.message.slice(0, 1000),
          stack: firstStack?.stack ?? '',
        })
      } catch {
        /* observer only */
      }
      return Reflect.apply(originalError, this, args)
    }
    // DSH reports client-module sync failures as rendered state rather than an
    // exception. Watch for its notice so this failure class also reaches the log.
    const seenNotices = new WeakSet<object>()
    let pending = false
    const scan = (): void => {
      for (const notice of g.document.querySelectorAll('[data-client-sync-failure]')) {
        if (seenNotices.has(notice)) continue
        const text = (notice.textContent ?? '').replace(/\s+/g, ' ').trim()
        if (!text) continue
        seenNotices.add(notice)
        emit('client-sync', { name: '', message: text, stack: '' })
      }
    }
    const schedule = (): void => {
      if (pending) return
      pending = true
      g.setTimeout(() => {
        pending = false
        try { scan() } catch { /* observer only */ }
      }, 250)
    }
    const startObserver = (): void => {
      try {
        new g.MutationObserver(schedule).observe(g.document.documentElement, { childList: true, subtree: true, characterData: true })
        scan()
      } catch {
        /* observer only */
      }
    }
    if (g.document.readyState === 'loading') g.document.addEventListener('DOMContentLoaded', startObserver, { once: true })
    else startObserver()
  } catch {
    /* an observer failure must not affect the harness UI */
  }
}

export class EmbedProxy {
  private server: Server | undefined
  private address: string | undefined
  private target: URL | undefined
  /** Cookie name → latest value. A harness restart rotates the values; setTarget clears the jar. */
  private jar = new Map<string, string>()
  /** Rolling one-minute cap for browser diagnostics, independent of the page's limiter. */
  private clientLogReports = 0
  private clientLogWindowStarted = 0
  private login: Promise<boolean> | undefined
  /** Live WebSocket relay legs, so close() can tear down what pipe() alone leaves hanging. */
  private readonly relays = new Set<import('node:stream').Duplex>()
  /**
   * Extra origins the panel legitimately carries when the webview's Chromium
   * fetches through a port-forwarding tunnel (remote SSH/WSL windows: the UI
   * process is on the CLIENT, the proxy on the SERVER, and the forwarded local
   * port may not equal the loopback port down here). The extension registers
   * what asExternalUri handed it; nothing else turns a same-origin fetch into
   * a jar ride.
   */
  private readonly forwardedOrigins = new Set<string>()

  constructor(private readonly deps: EmbedProxyDeps) {}

  /** Proxy root including port, e.g. http://127.0.0.1:43171. Undefined when not listening. */
  get url(): string | undefined {
    return this.address
  }

  async listen(): Promise<string> {
    if (this.address) return this.address
    const server = createServer((req, res) => void this.handle(req, res))
    server.on('upgrade', (req, socket, head) => void this.handleUpgrade(req, socket, head))
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(this.deps.port, '127.0.0.1', () => resolve())
      })
    } catch (err) {
      // A second window (or a leftover) holds the stable port: an ephemeral
      // port still serves this window, it just trades away URL stability.
      if (this.deps.port === 0) throw err
      this.deps.log.warn(`embed port ${this.deps.port} is taken; using an ephemeral port (the panel URL will not be stable across restarts)`)
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, '127.0.0.1', () => resolve())
      })
    }
    this.server = server
    const bound = server.address()
    if (bound === null || typeof bound === 'string') throw new Error('embed proxy did not bind to a TCP port')
    this.address = `http://127.0.0.1:${bound.port}`
    this.deps.log.info(`embed proxy listening at ${this.address}`)
    return this.address
  }

  close(): void {
    this.server?.close()
    this.server?.closeAllConnections()
    for (const relay of this.relays) relay.destroy()
    this.relays.clear()
    this.server = undefined
    this.address = undefined
  }

  /**
   * Point the proxy at a harness root (the token-bearing URL from the pid
   * record or the announcing window). Clears the jar: a new harness process
   * means a new session, and re-login is one hop.
   */
  setTarget(rawUrl: string): void {
    const next = new URL(rawUrl)
    if (this.target?.origin === next.origin && this.target?.pathname === next.pathname && String(this.target?.search) === String(next.search)) return
    this.target = next
    this.jar.clear()
    this.login = undefined
    this.clientLogReports = 0
    this.clientLogWindowStarted = 0
    this.deps.log.info(`embed proxy targeting harness at ${next.origin}`)
  }

  /** Perform (or join) the login walk. Resolves false when no target or the walk failed. */
  private ensureSession(): Promise<boolean> {
    if (this.jar.size > 0) return Promise.resolve(true)
    const target = this.target
    if (!target) return Promise.resolve(false)
    this.login ??= this.walkLogin(target).finally(() => {
      // A failed walk must be retryable: the harness may have needed a moment
      // (or a restart this window does not own); keeping the rejection cached
      // would wedge the panel until the next explicit setTarget.
      if (this.jar.size === 0) this.login = undefined
    })
    return this.login
  }

  private walkLogin(start: URL): Promise<boolean> {
    return new Promise((resolve) => {
      let next = start
      let hops = 0
      const hop = (): void => {
        const req = nodeRequest(
          {
            agent: false,
            host: next.hostname,
            port: next.port === '' ? 80 : Number(next.port),
            method: 'GET',
            path: `${next.pathname}${next.search}`,
            headers: { host: next.host, cookie: this.cookieHeader() },
          },
          (res) => {
            this.ingestCookies(res.headers['set-cookie'])
            const location = res.headers.location
            if (res.statusCode !== undefined && res.statusCode >= 300 && res.statusCode < 400 && location && hops < MAX_LOGIN_HOPS) {
              hops += 1
              next = new URL(location, next)
              // Redirects that leave the harness origin are a misconfiguration,
              // not a login chain: the jar check below decides, and a walk that
              // ends off-origin has acquired nothing.
              res.resume()
              hop()
              return
            }
            res.resume()
            const ok = this.jar.size > 0
            if (ok) this.deps.log.debug?.(`embed proxy acquired harness session cookie (${this.jar.size})`)
            else this.deps.log.warn('embed proxy login returned no session cookie')
            resolve(ok)
          },
        )
        req.on('error', (err: Error) => {
          this.deps.log.warn(`embed proxy login failed: ${err.message}`)
          resolve(false)
        })
        req.end()
      }
      hop()
    })
  }

  private cookieHeader(): string {
    return [...this.jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
  }

  private ingestCookies(raw: string[] | undefined): void {
    for (const line of raw ?? []) {
      const pair = line.split(';')[0] ?? ''
      const eq = pair.indexOf('=')
      if (eq > 0) this.jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim())
    }
  }

  /**
   * Whitelist one origin the webview really carries when its requests reach
   * this proxy through a forwarded port (remote windows). Called by the
   * extension with the origin `asExternalUri` returned for this proxy root.
   * Idempotent; clearing happens only with close(), a fresh proxy.
   */
  allowOrigin(origin: string): void {
    if (!origin) return
    const normalized = origin.replace(/\/+$/, '')
    if (normalized && !this.forwardedOrigins.has(normalized)) {
      this.forwardedOrigins.add(normalized)
      this.deps.log.info(`embed proxy accepts forwarded origin ${normalized}`)
    }
  }

  /** Rewrite absolute same-target Location headers so the browser stays on the proxy. */
  private rewriteLocation(location: string | undefined): string | undefined {
    if (!location || !this.target || !this.address) return location
    if (location.startsWith(this.target.origin)) return this.address + location.slice(this.target.origin.length)
    return location
  }

  /**
   * The drive-by gate. The browser traffic this proxy may serve is exactly
   * two things: same-origin requests from the harness panel's own document
   * (beacons, app traffic, websockets) and the GET navigations whose fetch
   * destination says iframe/document - the one jump from the webview shell
   * into this origin. Anything that announces itself - Origin header or
   * Sec-Fetch-* - as coming from ANY other site, including other local
   * ports, is refused before it reads a byte, rings a beacon, or rides the
   * cookie jar the harness's SameSite=Strict defense keeps browsers away
   * from. Requests carrying no browser identity are local tools, the same
   * trust domain the harness itself grants them; only the browser's own
   * word can condemn a request.
   */
  private crossSite(req: IncomingMessage): boolean {
    const origin = req.headers.origin
    if (typeof origin === 'string' && origin !== this.address && !this.forwardedOrigins.has(origin.replace(/\/+$/, ''))) return true
    const site = req.headers['sec-fetch-site']
    if (typeof site !== 'string' || site === 'same-origin' || site === 'none') return false
    const method = (req.method ?? 'GET').toUpperCase()
    const dest = req.headers['sec-fetch-dest']
    return !((method === 'GET' || method === 'HEAD') && (dest === 'iframe' || dest === 'document'))
  }

  /**
   * The beacons write into the editor - a chord runs a workbench command, a
   * title renames a tab, a link opens a window outside it - so they never get
   * the cross-site navigation exemption an iframe load legitimately needs. Only
   * the frame's own document may ring them: `same-origin`, `none`, or no
   * browser identity at all. A foreign `Origin` is already refused by
   * `crossSite` above.
   */
  private beaconForbidden(req: IncomingMessage): boolean {
    const url = req.url ?? '/'
    if (!url.startsWith('/__dsh-title') && !url.startsWith('/__dsh-key') && !url.startsWith('/__dsh-open') && !url.startsWith(CLIENT_LOG_PATH)) return false
    const site = req.headers['sec-fetch-site']
    return typeof site === 'string' && site !== 'same-origin' && site !== 'none'
  }

  private refuse(req: IncomingMessage, res: ServerResponse): void {
    this.deps.log.debug?.(`embed proxy refused a foreign request (${req.headers['sec-fetch-site'] ?? req.headers.origin ?? '?'}) for ${(req.url ?? '/').split('?')[0]}`)
    res.writeHead(403, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: 'cross-origin request refused' }))
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (this.crossSite(req) || this.beaconForbidden(req)) {
      this.refuse(req, res)
      return
    }
    if ((req.url ?? '').startsWith('/__dsh-title')) {
      // The beacon's own report: writes one string into the extension's map,
      // reads nothing, so it answers before auth and forwards nothing.
      const q = new URL(req.url ?? '/', 'http://127.0.0.1')
      const view = q.searchParams.get('v') ?? ''
      const title = q.searchParams.get('t') ?? ''
      this.deps.log.debug?.(`embed title beacon${view ? ` (${view})` : ''}: ${title}`)
      this.deps.onTitle?.(view, title)
      res.writeHead(204)
      res.end()
      return
    }
    if ((req.url ?? '').startsWith('/__dsh-key')) {
      // The chord's own report, shaped exactly like the title's: writes one
      // string into the extension, reads nothing, so it answers pre-auth and
      // forwards nothing.
      const q = new URL(req.url ?? '/', 'http://127.0.0.1')
      const chord = q.searchParams.get('c') ?? ''
      this.deps.log.debug?.(`embed key beacon: ${chord}`)
      if (chord) this.deps.onKey?.(chord)
      res.writeHead(204)
      res.end()
      return
    }
    if ((req.url ?? '').startsWith(CLIENT_LOG_PATH)) {
      if ((req.method ?? 'GET').toUpperCase() !== 'POST') {
        res.writeHead(405, { allow: 'POST' })
        res.end()
        return
      }
      const now = Date.now()
      if (now - this.clientLogWindowStarted >= CLIENT_LOG_WINDOW_MS) {
        this.clientLogWindowStarted = now
        this.clientLogReports = 0
      }
      if (this.clientLogReports >= MAX_CLIENT_LOG_REPORTS) {
        req.resume()
        res.writeHead(204)
        res.end()
        return
      }
      const body = await new Promise<string | undefined>((resolve) => {
        const chunks: Buffer[] = []
        let size = 0
        let settled = false
        const finish = (value: string | undefined): void => {
          if (settled) return
          settled = true
          resolve(value)
        }
        req.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > MAX_CLIENT_LOG_BODY) {
            finish(undefined)
            req.resume()
            return
          }
          chunks.push(chunk)
        })
        req.on('end', () => finish(Buffer.concat(chunks).toString('utf8')))
        req.on('error', () => finish(undefined))
      })
      if (body === undefined) {
        res.writeHead(413)
        res.end()
        return
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(body)
      } catch {
        res.writeHead(400)
        res.end()
        return
      }
      const line = formatClientLogReport(parsed)
      if (line !== undefined) {
        this.clientLogReports++
        this.deps.onClientLog?.(line)
      }
      res.writeHead(204)
      res.end()
      return
    }
    if ((req.url ?? '').startsWith('/__dsh-open')) {
      // The link beacon, same shape as the two above: one string into the
      // extension, reads nothing, answers pre-auth, forwards nothing. The
      // scheme policy is NOT decided here: the extension owns it, so the only
      // copy of that law sits in the code that can actually open a window.
      const q = new URL(req.url ?? '/', 'http://127.0.0.1')
      const link = (q.searchParams.get('u') ?? '').trim()
      // The scheme, never the URL: standing ruling 9 keeps private addresses out
      // of the log. This line is what separates "the frame never rang" from "the
      // extension declined", and without it an open that vanished leaves no trace
      // at all, which is the rule the title and chord beacons already obey.
      let scheme = 'no url'
      if (link) {
        try {
          scheme = new URL(link).protocol
        } catch {
          scheme = 'unparseable'
        }
      }
      this.deps.log.debug?.(`embed link beacon: ${scheme}`)
      if (link) this.deps.onOpen?.(link)
      res.writeHead(204)
      res.end()
      return
    }
    const target = this.target
    if (!target) {
      res.writeHead(503, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: 'harness is not started' }))
      return
    }
    this.deps.log.debug?.(`embed ${req.method} ${(req.url ?? '/').split('?')[0]}`)
    if (!(await this.ensureSession())) {
      res.writeHead(502, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: 'harness session unavailable' }))
      return
    }
    const headers: Record<string, string | string[]> = {}
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined) continue
      const lower = k.toLowerCase()
      // Host/Origin/Referer become the harness's own (its loopback trust check
      // reads Host; Origin checks see a same-origin page); Cookie becomes the
      // jar; hop-by-hop and browser-identity headers are ours to manage.
      // accept-encoding is dropped so the HTML injection below always sees text,
      // never gzip bytes it must not touch.
      // sec-fetch-site is dropped, not forwarded: the webview shell's iframe
      // navigation arrives cross-site (vscode-webview:// -> loopback), our own
      // gate above has already judged it, and dsh 0.3.0's source policy
      // (isTrustedApiRequest) 403s any cross-site marker it sees — the panel
      // would render the bare word "forbidden" as its whole page. After the
      // Host/Origin rewrite below, the forwarded request IS the harness's own
      // origin; forwarding the shell's cross-site word would be the lie.
      if (['host', 'origin', 'referer', 'cookie', 'connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'accept-encoding', 'sec-fetch-site', 'sec-websocket-key', 'sec-websocket-version', 'sec-websocket-extensions'].includes(lower)) continue
      headers[lower] = v as string | string[]
    }
    headers['host'] = target.host
    headers['origin'] = target.origin
    if (this.jar.size > 0) headers['cookie'] = this.cookieHeader()
    const upstream = nodeRequest({ agent: false, host: target.hostname, port: target.port === '' ? 80 : Number(target.port), method: req.method, path: req.url, headers }, (up) => {
      this.ingestCookies(up.headers['set-cookie'])
      const status = up.statusCode ?? 502
      const contentType = String(up.headers['content-type'] ?? '').toLowerCase()
      // XHTML renders a frame-blocked page exactly like HTML does, so it needs the
      // same treatment; `text/html` alone left it a blank pane.
      const isHtmlResponse = contentType.includes('text/html') || contentType.includes('application/xhtml')
      const isHtmlPage = status === 200 && isHtmlResponse && (req.url ?? '/').split('?')[0] === '/'
      const out: Record<string, string | string[]> = {}
      for (const [k, v] of Object.entries(up.headers)) {
        if (v === undefined) continue
        const lower = k.toLowerCase()
        // The jar lives here, not in the webview: the browser must not keep
        // cookie state it could not send anyway. Framing (length/chunking)
        // is Node's to decide on this response, never a copy of upstream's.
        if (lower === 'set-cookie' || lower === 'transfer-encoding' || lower === 'content-length') continue
        if (lower === 'location') {
          const rewritten = this.rewriteLocation(Array.isArray(v) ? v[0] : String(v))
          if (rewritten !== undefined) out['location'] = rewritten
          continue
        }
        if (lower === 'content-security-policy' && isHtmlResponse) {
          // A comma separates policies, and Node hands a duplicated header back as
          // ONE comma-joined string. Judging that string as a single directive is
          // how a policy opening with `frame-ancestors` would take every later
          // policy down with it, so each policy is filtered on its own and the
          // survivors stay separate: several policies AND together, and collapsing
          // them into one would let the first `default-src` silence the second.
          const policies = (Array.isArray(v) ? v : [String(v)])
            .flatMap((one) => one.split(','))
            .map((one) => withoutFrameAncestors(one))
            .filter((one) => one.length > 0)
          if (policies.length === 1) out[lower] = policies[0]
          else if (policies.length > 1) out[lower] = policies
          continue
        }
        out[lower] = v as string | string[]
      }
      if (isHtmlPage) {
        // The one page we own knowledge about: the GUI reflects the open chat
        // into document.title (dsh-client-ui-layout stamps it). A webview on
        // the other side of this proxy cannot read a cross-origin title, so
        // the server that renders the page whispers it to the parent frame
        // on change. No secrets, no DOM surgery, one fixed-shape message.
        const chunks: Buffer[] = []
        up.on('data', (c: Buffer) => chunks.push(c))
        up.on('end', () => {
          let body = Buffer.concat(chunks).toString('utf8')
          // Title beacon plus keyboard bridge plus link bridge. Keydowns with a
          // modifier (or F1) that the app did not consume (defaultPrevented says
          // it did) travel to the shell as a normalized chord. VS Code 1.145
          // removed the old vscode-keydown forwarding protocol, and DOM events
          // cannot escape an iframe, so this injected hop is the only lawful road
          // for chords. Links need the same road for a worse reason: the webview's
          // Chromium sandbox has no `allow-popups`, so dsh's own `window.open`
          // silently returns null, and its markdown renderer attaches no handler
          // at all to a non-http `href`, which leaves the browser's default action
          // live - one `mailto:` link and the frame navigates itself out of
          // existence, which is the black panel. So the injected half does two
          // things and decides nothing: `window.open` becomes a report (covering
          // http/https links and every button dsh opens a window for), and a
          // bubble-phase click listener takes the default action away from any
          // cross-origin or custom-scheme anchor dsh left unhandled. Bubble phase,
          // so dsh's own handler runs first and `defaultPrevented` means "the app
          // has this"; same-origin http links are left alone entirely, because
          // those are dsh's own router. An anchor carrying a `download` attribute
          // is skipped unconditionally: dsh saves files by appending an `<a
          // download href="blob:…">` to document.body and clicking it itself
          // (dsh-client-ui-file-actions, and the PDF viewer's _triggerDownload),
          // so cancelling that is cancelling the save while the app still reports
          // "Started download". Both transports normalize with `new URL(h,
          // location.href)` before reporting, so the extension sees one shape from
          // either road, and report the raw string when the URL cannot parse at
          // all, because the verdict is the extension's to state out loud.
          const beacon = '<script>(()=>{if(window.top===window)return;const v=new URLSearchParams(location.search).get("dshView")||"";let t="";const s=()=>{const x=document.title;if(x===t)return;t=x;try{parent.postMessage({dshEmbedTitle:x,v:v},"*")}catch(e){}try{fetch("/__dsh-title?v="+encodeURIComponent(v)+"&t="+encodeURIComponent(x))}catch(e){}};s();setInterval(s,1500);document.addEventListener("keydown",(e)=>{if(e.repeat)return;if(!(e.ctrlKey||e.metaKey||e.key==="F1"||e.altKey))return;if(e.key==="Control"||e.key==="Meta"||e.key==="Alt"||e.key==="Shift")return;setTimeout(()=>{if(e.defaultPrevented)return;const n=e.key===","?"Comma":(e.key.length===1?e.key.toUpperCase():e.key);const c=(e.ctrlKey?"Ctrl+":"")+(e.metaKey&&!e.ctrlKey?"Cmd+":"")+(e.altKey?"Alt+":"")+(e.shiftKey&&e.key!=="Shift"?"Shift+":"")+n;try{parent.postMessage({dshKey:c,v:v},"*")}catch(e2){}try{fetch("/__dsh-key?c="+encodeURIComponent(c))}catch(e3){}},0)},true);const LU=(h)=>{try{return new URL(h,location.href)}catch{return null}};const LE=(q)=>q===null?true:q.protocol==="http:"||q.protocol==="https:"?q.origin!==location.origin:true;const LB=(u)=>{try{fetch("/__dsh-open?u="+encodeURIComponent(u))}catch{}};const LN=window.open;window.open=function(u){const w=u==null?"":String(u);if(w&&w!=="about:blank"){const q=LU(w);if(LE(q)){LB(q===null?w:q.href);return null}}return LN?LN.apply(this,arguments):null};document.addEventListener("click",(k)=>{const g=k.target;if(!(g instanceof Element))return;const p=g.closest("a[href]");if(!p||p.hasAttribute("download"))return;const h=p.getAttribute("href");if(!h||h.charAt(0)==="#")return;const q=LU(h);if(!LE(q)||k.defaultPrevented)return;k.preventDefault();LB(q===null?h:q.href)},false)})()</script>'
          // Separate observer for browser diagnostics. It runs after the main
          // beacon and before deferred module scripts execute, so its handlers
          // see application startup failures; it never changes what they throw.
          const errorBeacon = `<script>(${installClientErrorHook.toString()})(window)</script>`
          const at = body.lastIndexOf('</body>')
          const injected = beacon + errorBeacon
          body = at >= 0 ? body.slice(0, at) + injected + body.slice(at) : body + injected
          out['content-length'] = String(Buffer.byteLength(body))
          res.writeHead(status, out)
          res.end(body)
        })
        return
      }
      res.writeHead(status, out)
      up.pipe(res)
    })
    upstream.on('error', (err: Error) => {
      this.deps.log.debug?.(`embed forward failed: ${err.message}`)
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'harness unavailable' }))
      } else res.destroy()
    })
    req.pipe(upstream)
  }

  /** WebSocket relay: rewrite the handshake, then splice raw bytes both ways. */
  private async handleUpgrade(req: IncomingMessage, client: import('node:stream').Duplex, head: Buffer): Promise<void> {
    if (this.crossSite(req)) {
      client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
    }
    const target = this.target
    if (!target || !(await this.ensureSession())) {
      client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n')
      return
    }
    this.deps.log.debug?.(`embed ws upgrade ${(req.url ?? '/').split('?')[0]}`)
    const upstream = netConnect(Number(target.port) || 80, target.hostname)
    const fail = (): void => {
      this.relays.delete(upstream)
      client.destroy()
      upstream.destroy()
    }
    // pipe() only ends the peer on a clean FIN or an error; a destroyed
    // socket (tab closed, proxy reloaded) must tear the other leg down too,
    // or both ends hang each other's graceful close forever.
    this.relays.add(upstream)
    upstream.on('close', () => {
      this.relays.delete(upstream)
      client.destroy()
    })
    client.on('close', () => upstream.destroy())
    upstream.once('error', fail)
    client.once('error', fail)
    upstream.once('connect', () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`, `Host: ${target.host}`, `Origin: ${target.origin}`]
      for (const [k, v] of Object.entries(req.headers)) {
        const lower = k.toLowerCase()
        if (v === undefined) continue
        // Same law as the HTTP path: our gate has judged sec-fetch-site, the
        // harness must not re-judge the shell's cross-site word on the rewrite.
        if (['host', 'origin', 'cookie', 'sec-fetch-site'].includes(lower)) continue
        const value = Array.isArray(v) ? v.join(', ') : v
        lines.push(`${k}: ${value}`)
      }
      if (this.jar.size > 0) lines.push(`Cookie: ${this.cookieHeader()}`)
      upstream.write(`${lines.join('\r\n')}\r\n\r\n`)
      if (head.length > 0) upstream.write(head)
      upstream.pipe(client)
      client.pipe(upstream)
    })
  }
}
