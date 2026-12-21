/**
 * Tripwires for the 2026-11-11 drive-by gate (review F1/F2). Named breakages:
 *  - the gate too strict: the panel's own traffic (iframe navigation from the
 *    webview shell, same-origin app fetches, beacons) stops working, which is
 *    the flagship feature dying quietly behind a 403 nobody logs;
 *  - the gate too loose: a page on another origin can ring /__dsh-key (chords
 *    execute as VS Code commands) or ride the injected session jar past the
 *    harness's SameSite=Strict defense.
 * Headerless local tools keep the harness's own trust domain: no test here
 * asks them to be refused.
 */
import { it, expect } from 'vitest'
import { createServer } from 'node:http'
import { JSDOM, VirtualConsole } from 'jsdom'
import { EmbedProxy } from '../../src/vscode/harness/embed-proxy.js'

const log = { info() {}, warn() {}, debug() {} }

function fakeHarness() {
  const seen = []
  const server = createServer((req, res) => {
    seen.push({ url: req.url, cookie: req.headers.cookie, site: req.headers['sec-fetch-site'] })
    if (req.url === '/?token=***') {
      res.writeHead(303, { location: '/home' })
      res.end()
      return
    }
    if (req.url === '/home' && !req.headers.cookie) {
      res.writeHead(200, { 'set-cookie': 'dsh_session=s3cret; HttpOnly; SameSite=Strict' })
      res.end('login')
      return
    }
    if (req.url === '/home') {
      res.writeHead(200)
      res.end('home')
      return
    }
    if ((req.url ?? '/').split('?')[0] === '/') {
      // The GUI shell: the one page the proxy rewrites, so the beacons live here.
      // Path-only match on purpose, because the panel loads `/?dshView=<id>`.
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end('<!doctype html><html><head></head><body>gui</body></html>')
      return
    }
    if (req.url === '/api/turn') {
      if (req.headers.cookie !== 'dsh_session=s3cret') {
        res.writeHead(401)
        res.end('nope')
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"ok":true}')
      return
    }
    res.writeHead(404)
    res.end()
  })
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({ server, seen, origin: `http://127.0.0.1:${server.address().port}` }),
    ),
  )
}

it('the embed proxy gate refuses foreign browser traffic and keeps every panel road open', async () => {
  const harness = await fakeHarness()
  const keys = []
  const proxy = new EmbedProxy({ port: 0, log, onKey: (c) => keys.push(c) })
  const addr = await proxy.listen()
  proxy.setTarget(`${harness.origin}/?token=***`)
  try {
    // A local tool without browser identity: forwarded, and with the session jar.
    let r = await fetch(`${addr}/api/turn`)
    expect(r.status).toBe(200)

    // The panel document's own traffic: same-origin, with the headers Chromium sends.
    r = await fetch(`${addr}/api/turn`, {
      headers: { origin: addr, 'sec-fetch-site': 'same-origin', 'sec-fetch-dest': 'empty' },
    })
    expect(r.status).toBe(200)

    // The one cross-site jump that exists: the webview shell loading the iframe.
    r = await fetch(`${addr}/home`, {
      headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'iframe' },
    })
    expect(r.status).toBe(200)
    // And the word "cross-site" stops at this proxy. dsh 0.3.0's source policy
    // 403s any request whose Sec-Fetch-Site says cross-site, so forwarding the
    // shell's marker rendered the whole panel as the bare word "forbidden".
    // The gate above has already judged the header; the harness must not
    // re-judge a browser identity the Host/Origin rewrite just replaced.
    expect(harness.seen.every((s) => s.site === undefined)).toBe(true)

    // Drive-by, shape one: a page on another origin pointing an <img> at the jar.
    r = await fetch(`${addr}/api/turn`, {
      headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'image' },
    })
    expect(r.status).toBe(403)

    // Drive-by, shape two: a foreign-origin form POST, riding the jar as its own.
    r = await fetch(`${addr}/api/turn`, { method: 'POST', headers: { origin: 'http://evil.example' } })
    expect(r.status).toBe(403)

    // The chord beacon: same-origin rings the workbench, cross-site never reaches it.
    r = await fetch(`${addr}/__dsh-key?c=Ctrl%2BW`)
    expect(r.status).toBe(204)
    expect(keys).toEqual(['Ctrl+W'])
    r = await fetch(`${addr}/__dsh-key?c=Ctrl%2BShift%2BP`, {
      headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'empty' },
    })
    expect(r.status).toBe(403)
    expect(keys).toEqual(['Ctrl+W'])

    // Beacons are answered here and never forwarded, refused or not.
    expect(harness.seen.some((s) => s.url.startsWith('/__dsh'))).toBe(false)
    // The refused forwards never touched the harness with the jar in hand.
    expect(harness.seen.filter((s) => s.url === '/api/turn').every((s) => s.cookie === 'dsh_session=s3cret')).toBe(true)
  } finally {
    proxy.close()
    harness.server.close()
  }
})

it('the beacons never ride the cross-site iframe navigation exemption', async () => {
  // The gate's one GET exemption exists for the webview shell loading the
  // iframe. A beacon is not a navigation: it executes a workbench chord and
  // renames a tab, so a foreign page that points an iframe-shaped GET at
  // `/__dsh-key` must eat a 403 instead of pressing the shortcut for the user.
  const harness = await fakeHarness()
  const keys = []
  const titles = []
  const proxy = new EmbedProxy({ port: 0, log, onKey: (c) => keys.push(c), onTitle: (v, t) => titles.push([v, t]) })
  const addr = await proxy.listen()
  proxy.setTarget(`${harness.origin}/?token=***`)
  try {
    for (const dest of ['iframe', 'document']) {
      for (const route of ['/__dsh-key?c=Ctrl%2BW', '/__dsh-title?v=v1&t=Chat']) {
        const r = await fetch(`${addr}${route}`, { headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': dest } })
        expect(r.status, `${route} as ${dest}`).toBe(403)
      }
    }
    expect(keys).toEqual([])
    expect(titles).toEqual([])
    // The panel's own frame still rings both, and the iframe jump it really
    // needs still lands on the harness.
    expect((await fetch(`${addr}/__dsh-key?c=Ctrl%2BW`, { headers: { 'sec-fetch-site': 'same-origin' } })).status).toBe(204)
    expect((await fetch(`${addr}/__dsh-title?v=v1&t=Chat`, { headers: { origin: addr, 'sec-fetch-site': 'same-origin', 'sec-fetch-dest': 'empty' } })).status).toBe(204)
    expect((await fetch(`${addr}/home`, { headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'iframe' } })).status).toBe(200)
    expect(keys).toEqual(['Ctrl+W'])
    expect(titles).toEqual([['v1', 'Chat']])
    expect(harness.seen.some((s) => s.url.startsWith('/__dsh'))).toBe(false)
  } finally {
    proxy.close()
    harness.server.close()
  }
})

it('the link beacon reaches the extension, logs only its scheme, and stays shut to strangers', async () => {
  const harness = await fakeHarness()
  const opened = []
  const logged = []
  const proxy = new EmbedProxy({
    port: 0,
    log: { info() {}, warn() {}, debug: (m) => logged.push(m) },
    onOpen: (u) => opened.push(u),
  })
  const addr = await proxy.listen()
  proxy.setTarget(`${harness.origin}/?token=***`)
  try {
    // The panel loads the index carrying its view id, so that is the page the
    // beacon has to live on: a path-only injection test would miss the query.
    const page = await (await fetch(`${addr}/?dshView=v1`, { headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'iframe' } })).text()
    expect(/<script>[^<]*__dsh-open[^<]*<\/script>/.test(page), 'the proxy stamps the link beacon into the served page').toBe(true)

    for (const link of ['https://example.com/a', 'mailto:someone@example.com']) {
      const r = await fetch(`${addr}/__dsh-open?u=${encodeURIComponent(link)}`, { headers: { 'sec-fetch-site': 'same-origin' } })
      expect(r.status).toBe(204)
    }
    expect(opened).toEqual(['https://example.com/a', 'mailto:someone@example.com'])

    // An absent or blank u is answered and reported to nobody: a malformed beacon
    // must not buy the user a warning about a link that does not exist.
    for (const tail of ['', '?u=', '?u=%20']) {
      expect((await fetch(`${addr}/__dsh-open${tail}`, { headers: { 'sec-fetch-site': 'same-origin' } })).status).toBe(204)
    }
    expect(opened.length).toBe(2)

    // The iframe-navigation exemption is not a link door, in any destination shape.
    for (const dest of ['iframe', 'document', 'empty']) {
      const r = await fetch(`${addr}/__dsh-open?u=${encodeURIComponent('https://evil.example')}`, {
        headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': dest },
      })
      expect(r.status, dest).toBe(403)
    }
    expect(opened.length).toBe(2)

    // Beacons are answered here and never forwarded, refused or not.
    expect(harness.seen.some((s) => s.url.startsWith('/__dsh'))).toBe(false)
    // Standing ruling 9: the log carries the scheme and never the address.
    expect(logged.filter((m) => m.startsWith('embed link beacon: '))).toEqual([
      'embed link beacon: https:',
      'embed link beacon: mailto:',
      'embed link beacon: no url',
      'embed link beacon: no url',
      'embed link beacon: no url',
    ])
  } finally {
    proxy.close()
    harness.server.close()
  }
})

/** Boots the beacon the proxy stamped into the served page, as a framed document. */
function bootFrame(body, { framed = true } = {}) {
  const errors = []
  const vc = new VirtualConsole()
  vc.on('jsdomError', (e) => errors.push(String(e?.message ?? e)))
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'http://127.0.0.1:43171/?dshView=v1',
    runScripts: 'dangerously',
    virtualConsole: vc,
  })
  const { window } = dom
  const reported = []
  const natives = []
  window.fetch = (u) => {
    const s = String(u)
    if (s.startsWith('/__dsh-open')) reported.push(s)
    return Promise.resolve({ ok: true })
  }
  window.setInterval = () => 0
  // The payload runs byte-for-byte. Only its `window` binding is a stand-in, and
  // only for the two members the guard and the patch touch: `top` (jsdom refuses
  // to make the real one configurable) and `open` (the real one is unimplemented
  // noise here, and the beacon captures it as its native fallback at boot).
  const frame = {
    top: framed ? { postMessage() {} } : null,
    open: (u) => {
      natives.push(String(u))
      return { native: true }
    },
  }
  if (!framed) frame.top = frame
  window.__w = frame
  window.eval(`(function(window){${body}})(window.__w)`)
  return { window, frame, reported, natives, errors }
}

/** Clicks an anchor the way dsh does: attached to the document, bubbling, cancelable. */
function clickAnchor(window, href, { download, handled = false } = {}) {
  const a = window.document.createElement('a')
  a.setAttribute('href', href)
  if (download !== undefined) a.setAttribute('download', download)
  if (handled) a.addEventListener('click', (e) => e.preventDefault())
  window.document.body.append(a)
  const event = new window.MouseEvent('click', { bubbles: true, cancelable: true })
  a.dispatchEvent(event)
  a.remove()
  return event.defaultPrevented
}

/** The addresses a run actually put on the wire, decoded. */
const wireUrls = (list) => list.map((u) => new URL(u, 'http://127.0.0.1:43171').searchParams.get('u'))

it('the injected link hooks cancel the clicks that would navigate the frame and spare every click dsh owns', async () => {
  // String assertions cannot catch a predicate mutation, so this runs the shipped
  // injection against a real DOM and asserts behaviour instead of spelling.
  const harness = await fakeHarness()
  const proxy = new EmbedProxy({ port: 0, log })
  const addr = await proxy.listen()
  proxy.setTarget(`${harness.origin}/?token=***`)
  let boot
  try {
    const page = await (await fetch(`${addr}/?dshView=v1`)).text()
    const body = /<script>([\s\S]*?)<\/script>/.exec(page)[1]
    boot = bootFrame(body)
    const { window, frame, reported, natives, errors } = boot

    // A cross-origin web link: the app has no road out, so take the default action
    // away (it navigates the frame) and report it exactly once.
    expect(clickAnchor(window, 'https://example.com/docs')).toBe(true)
    // dsh's own router, in-page jumps, and relative paths stay untouched.
    expect(clickAnchor(window, '/api/session.export?sessionId=7')).toBe(false)
    expect(clickAnchor(window, '#top')).toBe(false)
    expect(clickAnchor(window, 'README.md')).toBe(false)
    // The save gesture: dsh appends `<a download href="blob:…">` to its own body
    // and clicks it. Cancelling that cancels the save while the app reports it.
    expect(clickAnchor(window, 'blob:http://127.0.0.1:43171/ce13', { download: 'cat.png' })).toBe(false)
    // The same blob with no download really would navigate the frame away.
    expect(clickAnchor(window, 'blob:http://127.0.0.1:43171/ce13')).toBe(true)
    // Schemes dsh attaches no handler to at all: the black-panel class.
    expect(clickAnchor(window, 'mailto:someone@example.com')).toBe(true)
    expect(clickAnchor(window, 'vscode://file/c:/x')).toBe(true)
    // One click, one report: the app took this one, so the beacon stays quiet.
    expect(clickAnchor(window, 'https://example.com/taken', { handled: true })).toBe(true)
    // An address nothing can parse goes to the extension to be refused out loud,
    // and must not die here on a second parse throwing after preventDefault.
    expect(clickAnchor(window, 'http://')).toBe(true)

    expect(wireUrls(reported)).toEqual([
      'https://example.com/docs',
      'blob:http://127.0.0.1:43171/ce13',
      'mailto:someone@example.com',
      'vscode://file/c:/x',
      'http://',
    ])

    // The other road: window.open normalizes identically and never fakes success.
    expect(frame.open('https://example.com/popup')).toBeNull()
    // A same-origin open belongs to the app, so the native call still happens.
    frame.open('/inner')
    expect(frame.open('http://')).toBeNull()
    expect(natives).toEqual(['/inner'])
    expect(wireUrls(reported).slice(-2)).toEqual(['https://example.com/popup', 'http://'])

    // An uncaught error in a listener is a click that died with nothing on the wire.
    expect(errors).toEqual([])

    // In a real browser tab the whole thing is inert: nothing patched, nothing
    // reported, the browser's own behaviour intact.
    const plain = bootFrame(body, { framed: false })
    try {
      expect(clickAnchor(plain.window, 'https://example.com/docs')).toBe(false)
      expect(plain.reported).toEqual([])
      // `open` was never replaced: it still hands back the native result, not the
      // null the patched one returns for a link it reported.
      expect(plain.frame.open('https://example.com/docs')).toEqual({ native: true })
      expect(plain.natives).toEqual(['https://example.com/docs'])
    } finally {
      plain.window.close()
    }
  } finally {
    boot?.window.close()
    proxy.close()
    harness.server.close()
  }
})

it('a forwarded remote window is the panel, an unregistered origin is still a drive-by', async () => {
  const harness = await fakeHarness()
  const proxy = new EmbedProxy({ port: 0, log })
  const addr = await proxy.listen()
  proxy.setTarget(`${harness.origin}/?token=***`)
  // What asExternalUri hands a remote window: the forwarded local port, not
  // the server-side one the proxy actually listens on.
  const tunneled = 'http://127.0.0.1:59999'
  proxy.allowOrigin(tunneled)
  try {
    // The panel's same-origin fetch, arriving with the tunnel origin: forwarded with the jar.
    let r = await fetch(`${addr}/api/turn`, {
      headers: { origin: tunneled, 'sec-fetch-site': 'same-origin', 'sec-fetch-dest': 'empty' },
    })
    expect(r.status).toBe(200)
    // The chord beacon from the tunnel origin: rings the workbench.
    r = await fetch(`${addr}/__dsh-key?c=Ctrl%2BP`, { headers: { origin: tunneled, 'sec-fetch-site': 'same-origin' } })
    expect(r.status).toBe(204)
    // A foreign origin that merely guesses the tunnel shape: still refused.
    r = await fetch(`${addr}/api/turn`, { method: 'POST', headers: { origin: 'http://127.0.0.1:60001' } })
    expect(r.status).toBe(403)
    expect(harness.seen.some((s) => s.url === '/api/turn' && s.cookie !== 'dsh_session=s3cret')).toBe(false)
  } finally {
    proxy.close()
    harness.server.close()
  }
})
