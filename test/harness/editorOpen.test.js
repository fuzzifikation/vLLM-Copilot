import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ControlServer } from '../../src/vscode/harness/control-server.ts'
import { pickFileOpenViewColumn } from '../../src/vscode/harness/editor-tools.ts'
import {
  createEditorOpenHandlers,
  isPreviewMediaPath,
  isVscodeApplication,
  parseFileAddress,
  patchDesktopFilesOpen,
  resolveWithinRoot,
} from '../../dsh/plugin/editor-open.js'

const noopLog = { info() {}, warn() {}, debug() {} }

const tempDirs = []
function makeTempDir(prefix) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true })
  }
})

describe('ControlServer /v1/open-file & live openFilesInEditor ping', () => {
  it('enforces bearer auth, validates payloads, and dispatches to onOpenFile', async () => {
    const activeDir = makeTempDir('vllmc-ctrl-open-')
    let mode = 'code'
    const calls = []
    const server = new ControlServer({
      token: 'secret-token',
      activeDir,
      mcp: { tools: () => [], serverInfo: { name: 'vllmc-editor', version: '1.0.0' } },
      openFilesInEditor: () => mode,
      onOpenFile: async (req) => {
        calls.push(req)
        return { ok: true, path: req.path }
      },
      log: noopLog,
    })
    const url = await server.listen()
    try {
      // Unauthenticated request rejected.
      const unauth = await fetch(`${url}/v1/open-file`, { method: 'POST', body: '{}' })
      expect(unauth.status).toBe(401)

      // Live mode echoed on /v1/ping without restart.
      const ping1 = await fetch(`${url}/v1/ping`, { headers: { authorization: 'Bearer secret-token' } })
      expect(await ping1.json()).toEqual({ ok: true, product: 'vllm-copilot-bridge', openFilesInEditor: 'code' })
      mode = 'off'
      const ping2 = await fetch(`${url}/v1/ping`, { headers: { authorization: 'Bearer secret-token' } })
      expect((await ping2.json()).openFilesInEditor).toBe('off')

      // Validation errors.
      const badMethod = await fetch(`${url}/v1/open-file`, {
        method: 'GET',
        headers: { authorization: 'Bearer secret-token' },
      })
      expect(badMethod.status).toBe(405)

      const badPath = await fetch(`${url}/v1/open-file`, {
        method: 'POST',
        headers: { authorization: 'Bearer secret-token', 'content-type': 'application/json' },
        body: JSON.stringify({ path: 'bad\0path' }),
      })
      expect(badPath.status).toBe(400)

      // Valid open with line + diff.
      const okRes = await fetch(`${url}/v1/open-file`, {
        method: 'POST',
        headers: { authorization: 'Bearer secret-token', 'content-type': 'application/json' },
        body: JSON.stringify({ path: '/repo/src/a.ts', line: 24.9, diff: true }),
      })
      expect(okRes.status).toBe(200)
      expect(await okRes.json()).toEqual({ ok: true, path: '/repo/src/a.ts' })
      expect(calls).toEqual([{ path: '/repo/src/a.ts', line: 24, diff: true }])
    } finally {
      server.close()
    }
  })
})

describe('dsh/plugin/editor-open.js path grammar & confinement', () => {
  it('parses session, POSIX absolute, Windows drive, and UNC file addresses', () => {
    expect(parseFileAddress('dsh-resource://file/session/sess-1/src/my%20file.ts')).toEqual({
      scope: 'session',
      sessionId: 'sess-1',
      path: 'src/my file.ts',
    })
    expect(parseFileAddress('dsh-resource://file/absolute/home/user/a.ts#L10')).toEqual({
      scope: 'absolute',
      path: '/home/user/a.ts',
    })
    expect(parseFileAddress('dsh-resource://file/absolute/C:/Users/dev/app.ts')).toEqual({
      scope: 'absolute',
      path: 'C:/Users/dev/app.ts',
    })
    expect(parseFileAddress('dsh-resource://file/absolute//server/share/file.txt')).toEqual({
      scope: 'absolute',
      path: '//server/share/file.txt',
    })
    expect(parseFileAddress('https://example.com/a.ts')).toBeUndefined()
  })

  it('rejects relative paths escaping the session workspace root', () => {
    const root = makeTempDir('vllmc-root-')
    expect(resolveWithinRoot(root, 'src/a.ts')).toBe(path.resolve(root, 'src/a.ts'))
    expect(resolveWithinRoot(root, '../escape.txt')).toBeUndefined()
    expect(resolveWithinRoot(root, 'a/../../escape.txt')).toBeUndefined()
  })

  it('classifies preview media extensions cleanly', () => {
    expect(isPreviewMediaPath('shots/demo.PNG')).toBe(true)
    expect(isPreviewMediaPath('docs/report.pdf')).toBe(true)
    expect(isPreviewMediaPath('docs/deck.pptx')).toBe(true)
    expect(isPreviewMediaPath('src/index.ts')).toBe(false)
    expect(isPreviewMediaPath('README.md')).toBe(false)
  })

  it('matches VS Code-family applications while leaving other OS apps untouched', () => {
    expect(isVscodeApplication(undefined)).toBe(true)
    expect(isVscodeApplication('C:\\Users\\me\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe')).toBe(true)
    expect(isVscodeApplication('C:\\Users\\me\\AppData\\Local\\Programs\\Microsoft VS Code Insiders\\Code - Insiders.exe')).toBe(true)
    expect(isVscodeApplication('/Applications/Visual Studio Code.app')).toBe(true)
    expect(isVscodeApplication('/Applications/Visual Studio Code - Insiders.app')).toBe(true)
    expect(isVscodeApplication('/usr/share/applications/code.desktop')).toBe(true)
    expect(isVscodeApplication('/usr/share/applications/codium.desktop')).toBe(true)
    expect(isVscodeApplication('C:\\Users\\me\\AppData\\Local\\Programs\\cursor\\Cursor.exe')).toBe(true)
    expect(isVscodeApplication('C:\\Windows\\System32\\notepad.exe')).toBe(false)
    expect(isVscodeApplication('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe')).toBe(false)
    expect(isVscodeApplication('/Applications/Preview.app')).toBe(false)
  })

  it('intercepts desktopFiles.open through a Cordis proxy for VS Code / default opens only', async () => {
    const workspace = makeTempDir('vllmc-desktop-')
    const file = path.join(workspace, 'notes.md')
    writeFileSync(file, '# hi\n')
    const clip = path.join(workspace, 'shot.png')
    writeFileSync(clip, 'x')

    const origCalls = []
    class FakeDesktopFiles {
      async open(req) {
        origCalls.push(req)
        return { opened: true, native: true }
      }
    }
    const target = new FakeDesktopFiles()
    const shadow = Object.create(target)
    // Emulate Cordis createTraceable: reads return from target, writes go to shadow,
    // and Symbol.for('cordis.original') exposes the shared target instance.
    const proxy = new Proxy(target, {
      get(t, prop) {
        if (prop === Symbol.for('cordis.original')) return t
        return Reflect.get(t, prop)
      },
      set(_t, prop, value) {
        return Reflect.set(shadow, prop, value)
      },
    })

    const forwarded = []
    let forwardOk = true
    let status = { available: true, mode: 'all', editorName: 'VS Code' }
    const unpatch = patchDesktopFilesOpen(proxy, {
      queryStatus: async () => status,
      forwardOpen: async (p) => {
        forwarded.push(p)
        return forwardOk ? { ok: true, path: p } : { ok: false, error: 'bridge down' }
      },
    })

    // Picking a VS Code-family app from dsh's "Open with" list routes to the live window.
    const r1 = await target.open({
      path: file,
      application: 'C:\\Users\\me\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe',
    })
    expect(r1).toEqual({ opened: true })
    expect(forwarded).toEqual([file])
    expect(origCalls).toHaveLength(0)

    // Default-app open (no application field) also routes to the live window.
    await target.open({ path: file })
    expect(forwarded).toHaveLength(2)
    expect(origCalls).toHaveLength(0)

    // "Reveal in File Explorer" bypasses interception and runs natively.
    await target.open({ path: file, action: 'reveal' })
    expect(origCalls).toHaveLength(1)

    // Non-VS-Code app (Notepad) bypasses interception and runs natively.
    await target.open({ path: file, application: 'C:\\Windows\\notepad.exe' })
    expect(origCalls).toHaveLength(2)

    // A directory is not a regular file, so the native opener keeps it.
    await target.open({ path: workspace })
    expect(origCalls).toHaveLength(3)

    // When ControlServer is unreachable, falls back cleanly to native opener.
    forwardOk = false
    await target.open({ path: file })
    expect(origCalls).toHaveLength(4)
    expect(forwarded).toHaveLength(3)

    // openFilesInEditor: off hands the file back to the OS handler. The setting is
    // asked on this path too, so it does not only mean off inside the browser GUI.
    forwardOk = true
    status = { available: true, mode: 'off', editorName: 'VS Code' }
    await target.open({ path: file })
    expect(origCalls).toHaveLength(5)
    expect(forwarded).toHaveLength(3)

    // mode `code` keeps a media file with the native handler and still takes a text file.
    status = { available: true, mode: 'code', editorName: 'VS Code' }
    await target.open({ path: clip })
    expect(origCalls).toHaveLength(6)
    expect(forwarded).toHaveLength(3)
    await target.open({ path: file })
    expect(origCalls).toHaveLength(6)
    expect(forwarded).toHaveLength(4)

    // No window answering is no window to hand the file to: native handler.
    status = { available: false, mode: 'all', editorName: 'VS Code' }
    await target.open({ path: file })
    expect(origCalls).toHaveLength(7)
    expect(forwarded).toHaveLength(4)

    // Unpatching cleanly removes the own-property wrapper and restores prototype lookup.
    unpatch()
    expect(Object.prototype.hasOwnProperty.call(target, 'open')).toBe(false)
    forwardOk = true
    await target.open({ path: file })
    expect(origCalls).toHaveLength(8)
  })
})

describe('dsh/plugin/editor-open.js end-to-end against ControlServer', () => {
  it('resolves session addresses, deliverable actionUrls, and enforces live mode + confinement', async () => {
    const workspace = makeTempDir('vllmc-ws-')
    const activeDir = makeTempDir('vllmc-active-')
    mkdirSync(path.join(workspace, 'src'), { recursive: true })
    const tsFile = path.join(workspace, 'src', 'app.ts')
    const pngFile = path.join(workspace, 'src', 'shot.png')
    writeFileSync(tsFile, 'export const x = 1\n')
    writeFileSync(pngFile, 'not-a-real-png')

    let mode = 'code'
    const opened = []
    const control = new ControlServer({
      token: 'tok-e2e',
      activeDir,
      mcp: { tools: () => [], serverInfo: { name: 'vllmc-editor', version: '1.0.0' } },
      openFilesInEditor: () => mode,
      onOpenFile: async (req) => {
        opened.push(req)
        return { ok: true, path: req.path }
      },
      log: noopLog,
    })
    const url = await control.listen()

    const handlers = createEditorOpenHandlers({
      getEndpoints: () => [{ url, token: 'tok-e2e' }],
      sessionQuery: {
        readSession: async (id) =>
          id === 's1'
            ? {
                // Exact DSH SessionLogSnapshot shape: `session: SessionHeader` (not `header`).
                session: { cwd: workspace },
                events: [
                  { seq: 9, type: 'deliverables/presented', data: { files: [{ path: 'src/app.ts' }] } },
                ],
              }
            : undefined,
      },
      workspaceChanges: {
        summary: (id, seq) =>
          id === 's1' && seq === 5 ? { cwd: workspace, files: [{ path: 'src/app.ts' }] } : undefined,
      },
    })

    try {
      // Status reflects live ControlServer mode and editorName.
      const statusRes = await handlers.handleStatus()
      expect(await statusRes.json()).toEqual({ available: true, mode: 'code', editorName: 'VS Code' })

      // Default click on .ts opens in VS Code with line number.
      const res1 = await handlers.handleOpen(
        JSON.stringify({
          address: 'dsh-resource://file/session/s1/src/app.ts',
          line: 12,
          fromDefaultClick: true,
        }),
      )
      expect(await res1.json()).toEqual({ ok: true, path: tsFile })
      expect(opened.at(-1)).toEqual({ path: tsFile, line: 12 })

      // Default click on .png in `code` mode returns fallback: true without opening VS Code.
      const resMedia = await handlers.handleOpen(
        JSON.stringify({
          address: 'dsh-resource://file/session/s1/src/shot.png',
          fromDefaultClick: true,
        }),
      )
      expect(await resMedia.json()).toEqual({ ok: false, fallback: true, reason: 'media' })
      expect(opened).toHaveLength(1)

      // Switching live mode to `all` opens .png in VS Code on next click.
      mode = 'all'
      const resMediaAll = await handlers.handleOpen(
        JSON.stringify({
          address: 'dsh-resource://file/session/s1/src/shot.png',
          fromDefaultClick: true,
        }),
      )
      expect((await resMediaAll.json()).ok).toBe(true)
      expect(opened.at(-1)).toEqual({ path: pngFile })

      // Switching live mode to `off` immediately disables default click.
      mode = 'off'
      const resOff = await handlers.handleOpen(
        JSON.stringify({
          address: 'dsh-resource://file/session/s1/src/app.ts',
          fromDefaultClick: true,
        }),
      )
      expect(await resOff.json()).toEqual({ ok: false, fallback: true, reason: 'disabled' })

      // Explicit deliverable actionUrls still open in VS Code even when default-click is `off`.
      const resChanges = await handlers.handleOpen(
        JSON.stringify({ actionUrl: 'api/changes.open?sessionId=s1&seq=5&index=0' }),
      )
      expect((await resChanges.json()).ok).toBe(true)

      const resPresent = await handlers.handleOpen(
        JSON.stringify({ actionUrl: 'api/present.open?sessionId=s1&seq=9&index=0' }),
      )
      expect((await resPresent.json()).ok).toBe(true)

      // Traversal escape via session-relative path rejected with 403.
      const resEscape = await handlers.handleOpen(
        JSON.stringify({ address: 'dsh-resource://file/session/s1/../../etc/passwd' }),
      )
      expect(resEscape.status).toBe(403)
    } finally {
      control.close()
    }
  })
  it('opens the file in the window whose folder the session works in, not the one that booted', async () => {
    // Named breakage: one dsh process serves every VS Code window, so a burned-in
    // control URL opens the file in whichever window prepared last — the user
    // clicks a path in a session of window B and the file appears in window A.
    // Two REAL ControlServers, two phonebook entries, and the window the user
    // last focused is deliberately the WRONG answer for this click.
    const { apply } = await import('../../dsh/plugin/editor-open.js')
    const { registerEditorWindow } = await import('../../src/vscode/harness/supervisor.ts')
    const wsA = makeTempDir('vllmc-route-a-')
    const wsB = makeTempDir('vllmc-route-b-')
    const activeDir = makeTempDir('vllmc-route-active-')
    const fileA = path.join(wsA, 'notes-a.md')
    const fileB = path.join(wsB, 'notes-b.md')
    writeFileSync(fileA, '# a\n')
    writeFileSync(fileB, '# b\n')

    const opened = { a: [], b: [] }
    async function window(key, folders, focusedAt) {
      const token = `tok-route-${key}`
      const control = new ControlServer({
        token,
        activeDir,
        mcp: { tools: () => [], serverInfo: { name: `win-${key}`, version: '1' } },
        openFilesInEditor: () => 'code',
        onOpenFile: async (req) => {
          opened[key].push(req)
          return { ok: true, path: req.path }
        },
        log: noopLog,
      })
      const url = await control.listen()
      return { control, url, token, folders, focusedAt }
    }

    const a = await window('a', [wsA], 900) // the focused window: the trap
    const b = await window('b', [wsB], 100)
    const editorsDir = path.join(makeTempDir('vllmc-phonebook-'), 'vllmc', 'editors')
    mkdirSync(editorsDir, { recursive: true })
    registerEditorWindow(editorsDir, 'a', {
      pid: process.pid,
      url: a.url,
      token: a.token,
      folders: a.folders,
      focusedAt: a.focusedAt,
    })
    registerEditorWindow(editorsDir, 'b', {
      pid: process.pid,
      url: b.url,
      token: b.token,
      folders: b.folders,
      focusedAt: b.focusedAt,
    })

    // Drive the plugin through its real Cordis seam so the routing runs exactly
    // as it does inside dsh: `apply` registers the host route, the route runs
    // `handleOpen`, and `handleOpen` resolves the window per request.
    const routes = new Map()
    apply(
      {
        connection: {
          fetch: {
            register: (route) => {
              routes.set(route.path, route)
              return () => {}
            },
          },
        },
        sessions: new Map(),
        sessionQuery: {
          readSession: async (id) =>
            id === 's-a' ? { session: { cwd: wsA }, events: [] } : id === 's-b' ? { session: { cwd: wsB }, events: [] } : undefined,
        },
        // cordis has no `dispose` event; `effect` is the only disposal seam, so the
        // fake offers that and nothing else.
        effect: () => {},
      },
      { editorsDir },
    )
    const openRoute = routes.get('/api/vllmc.open-file')
    expect(openRoute, 'editor-open mounted no host route').toBeDefined()
    const click = (sessionId, rel, line) =>
      openRoute.fetch({ text: async () => JSON.stringify({ address: `dsh-resource://file/session/${sessionId}/${rel}`, line, fromDefaultClick: true }) })

    try {
      // A session of window B: the click must reach B even though window A holds
      // the focus the phonebook would otherwise fall back to.
      const resB = await click('s-b', 'notes-b.md', 3)
      expect(await resB.json()).toEqual({ ok: true, path: fileB })
      expect(opened.b).toEqual([{ path: fileB, line: 3 }])
      expect(opened.a).toEqual([])

      // And the other window's session still gets its own window.
      const resA = await click('s-a', 'notes-a.md')
      expect((await resA.json()).ok).toBe(true)
      expect(opened.a).toEqual([{ path: fileA }])
      expect(opened.b).toHaveLength(1)

      // The status route answers with the focused window, which is what the
      // panel badge asks for when no folder is in play.
      const status = await routes.get('/api/vllmc.editor-status').fetch()
      expect(await status.json()).toEqual({ available: true, mode: 'code', editorName: 'VS Code' })
    } finally {
      a.control.close()
      b.control.close()
    }
  })

  it('asks the live mode on a native open gesture, over the wire and not from a fake', async () => {
    // Named breakage: the desktopFiles wrapper handed every editor-family open
    // straight to the editor, so a user who set Open Files in Host Editor to `off`
    // still had the harness's own gestures hijacked, and `code` still dragged a
    // screenshot into an editor tab. The mode lives in the window, not in the
    // plugin, so nothing less than the real chain proves the fix: apply() installs
    // the injection, the injection patches the service, and the patched service
    // dials a live /v1/ping on the routed window before it dials /v1/open-file.
    // ControlServer answers the mode on /v1/ping only and never consults it on
    // /v1/open-file, so a pass here means the plugin asked and not the server.
    const { apply } = await import('../../dsh/plugin/editor-open.js')
    const { registerEditorWindow } = await import('../../src/vscode/harness/supervisor.ts')
    const ws = makeTempDir('vllmc-native-')
    const activeDir = makeTempDir('vllmc-native-active-')
    const codeFile = path.join(ws, 'notes.md')
    const pngFile = path.join(ws, 'shot.png')
    writeFileSync(codeFile, '# n\n')
    writeFileSync(pngFile, 'not-a-real-png')

    let mode = 'code'
    const opened = []
    const control = new ControlServer({
      token: 'tok-native',
      activeDir,
      mcp: { tools: () => [], serverInfo: { name: 'vllmc-editor', version: '1.0.0' } },
      openFilesInEditor: () => mode,
      onOpenFile: async (req) => {
        opened.push(req)
        return { ok: true, path: req.path }
      },
      log: noopLog,
    })
    const url = await control.listen()
    const editorsDir = path.join(makeTempDir('vllmc-native-book-'), 'vllmc', 'editors')
    mkdirSync(editorsDir, { recursive: true })
    registerEditorWindow(editorsDir, 'w1', {
      pid: process.pid,
      url,
      token: 'tok-native',
      folders: [ws],
      focusedAt: 1,
    })

    const native = []
    class FakeDesktopFiles {
      async open(req) {
        native.push(req)
        return { opened: true, native: true }
      }
    }
    const target = new FakeDesktopFiles()
    let install = null
    apply(
      {
        connection: { fetch: { register: () => () => {} } },
        sessions: new Map(),
        sessionQuery: {},
        // cordis fires no `dispose` event, so `apply` disposes its own routes
        // through `effect`; the fake offers that seam and nothing else.
        effect: () => {},
        inject: (keys, callback) => {
          if (keys.includes('desktopFiles')) install = callback
        },
      },
      { editorsDir },
    )
    expect(install, 'editor-open mounted no desktopFiles injection').toBeTruthy()
    install({ desktopFiles: target, effect: (fn) => fn() })

    let down = false
    try {
      // `code` takes the text file, and leaves the screenshot with the OS handler.
      expect(await target.open({ path: codeFile })).toEqual({ opened: true })
      expect(opened).toEqual([{ path: codeFile }])
      expect(await target.open({ path: pngFile })).toEqual({ opened: true, native: true })
      expect(opened).toHaveLength(1)
      expect(native).toEqual([{ path: pngFile }])

      // `off` hands both back: the setting was read, not assumed.
      mode = 'off'
      expect(await target.open({ path: codeFile })).toEqual({ opened: true, native: true })
      expect(opened).toHaveLength(1)

      // `all` takes the screenshot as well, on that same live read.
      mode = 'all'
      expect(await target.open({ path: pngFile })).toEqual({ opened: true })
      expect(opened).toEqual([{ path: codeFile }, { path: pngFile }])

      // A window that stopped answering is no window: the native handler keeps the
      // file rather than the open dying in transit.
      control.close()
      down = true
      expect(await target.open({ path: codeFile })).toEqual({ opened: true, native: true })
      expect(opened).toHaveLength(2)
    } finally {
      if (!down) control.close()
    }
  })

  it('opens the file in the next live window when the routed one is deaf', async () => {
    // Named breakage: a phonebook entry is a claim a window made about itself,
    // and a window that died hard leaves the claim behind with a port nobody
    // owns. A click routed to that port must not stop there and answer "bridge
    // is not connected" while the user's editor sits open two entries down —
    // the same failover the tool child runs, on the other half of the bridge.
    const { apply } = await import('../../dsh/plugin/editor-open.js')
    const { registerEditorWindow } = await import('../../src/vscode/harness/supervisor.ts')
    const wsDead = makeTempDir('vllmc-dead-ws-')
    const wsLive = makeTempDir('vllmc-live-ws-')
    const activeDir = makeTempDir('vllmc-dead-active-')
    const file = path.join(wsDead, 'notes.md')
    writeFileSync(file, '# notes\n')

    // A window that really existed, with a real port, and then closed: exactly
    // the stale entry a hard-killed window leaves in the book.
    const deadToken = 'tok-dead-window'
    const dead = new ControlServer({
      token: deadToken,
      activeDir,
      mcp: { tools: () => [], serverInfo: { name: 'dead', version: '1' } },
      openFilesInEditor: () => 'code',
      log: noopLog,
    })
    const deadUrl = await dead.listen()
    dead.close()

    const opened = []
    const live = new ControlServer({
      token: 'tok-live-window',
      activeDir,
      mcp: { tools: () => [], serverInfo: { name: 'live', version: '1' } },
      openFilesInEditor: () => 'code',
      onOpenFile: async (req) => {
        opened.push(req)
        return { ok: true, path: req.path }
      },
      log: noopLog,
    })
    const liveUrl = await live.listen()

    const editorsDir = path.join(makeTempDir('vllmc-dead-book-'), 'vllmc', 'editors')
    mkdirSync(editorsDir, { recursive: true })
    // The DEAD window owns the folder the click belongs to, so it is the first
    // candidate; the live one is only reachable through the failover.
    registerEditorWindow(editorsDir, 'dead', {
      pid: process.pid,
      url: deadUrl,
      token: deadToken,
      folders: [wsDead],
      focusedAt: 900,
    })
    registerEditorWindow(editorsDir, 'live', {
      pid: process.pid,
      url: liveUrl,
      token: 'tok-live-window',
      folders: [wsLive],
      focusedAt: 10,
    })

    const routes = new Map()
    apply(
      {
        connection: { fetch: { register: (route) => { routes.set(route.path, route); return () => {} } } },
        sessions: new Map(),
        sessionQuery: { readSession: async () => ({ session: { cwd: wsDead }, events: [] }) },
        effect: () => {},
      },
      { editorsDir },
    )
    try {
      const res = await routes.get('/api/vllmc.open-file').fetch({
        text: async () => JSON.stringify({ address: 'dsh-resource://file/session/s1/notes.md', fromDefaultClick: true }),
      })
      expect(await res.json()).toEqual({ ok: true, path: file })
      expect(opened).toEqual([{ path: file }])

      // The badge fails over the same way: the deaf window answers nothing, and
      // the answer the panel gets is the live window's mode, not "unavailable".
      const status = await routes.get('/api/vllmc.editor-status').fetch()
      expect(await status.json()).toEqual({ available: true, mode: 'code', editorName: 'VS Code' })
    } finally {
      live.close()
    }
  })
})

describe('dsh/plugin/client.js browser integration', () => {
  function loadClientPlugin(fetchMock) {
    const src = readFileSync(path.resolve(import.meta.dirname, '../../dsh/plugin/client.js'), 'utf8')
    let registered
    const listeners = new Map()
    const sandbox = {
      console,
      setTimeout,
      clearTimeout,
      fetch: fetchMock,
      window: {
        __ModuleLoader__: {
          load(entry) {
            registered = entry
          },
        },
        addEventListener(evt, fn) {
          listeners.set(evt, fn)
        },
        removeEventListener(evt) {
          listeners.delete(evt)
        },
      },
    }
    vm.runInNewContext(src, sandbox, { filename: 'dsh/plugin/client.js' })
    const fakeReact = {
      createElement: (...args) => ({ args }),
      useState: (init) => [init, () => {}],
      useEffect: () => {},
      useRef: (init) => ({ current: init }),
    }
    const exports = registered.factory((id) => {
      if (id === 'react') return fakeReact
      throw new Error(`unexpected require(${id})`)
    })
    return { registered, exports, listeners }
  }

  it('intercepts default code-file clicks, bypasses media/explicit-kind, falls back on error, and disposes through ctx.effect', async () => {
    let openResponse = { ok: true, path: '/repo/src/a.ts' }
    const posted = []
    const fetchMock = vi.fn(async (url, init) => {
      if (url === 'api/vllmc.editor-status') {
        return new Response(JSON.stringify({ available: true, mode: 'code', editorName: 'VSCodium' }), { status: 200 })
      }
      if (url === 'api/vllmc.open-file') {
        posted.push(JSON.parse(init.body))
        return new Response(JSON.stringify(openResponse), { status: 200 })
      }
      return new Response('{}', { status: 404 })
    })

    const { registered, exports } = loadClientPlugin(fetchMock)
    expect(registered.id).toBe('dsh-adapter-vllmc')
    // Must be required services so Cordis waits until all three are mounted before calling apply().
    expect(exports.inject).toEqual(['slots', 'sidebarRight', 'contextMenus'])

    const origOpen = vi.fn()
    const origOpenIn = vi.fn()
    const sidebarRight = { openResource: origOpen, openResourceIn: origOpenIn }
    const menuRegs = []
    const slotRegs = []
    const disposers = []
    const ctx = {
      sidebarRight,
      contextMenus: {
        register: (c) => {
          menuRegs.push(c)
          return () => {}
        },
        notify: vi.fn(),
      },
      slots: {
        inject: (_name, fn) => fn(),
        register: (meta, comp) => slotRegs.push({ meta, comp }),
      },
      effect: (fn) => {
        const d = fn()
        if (typeof d === 'function') disposers.push(d)
      },
    }

    exports.apply(ctx)
    // Wait for initial editor-status fetch to settle.
    await new Promise((r) => setTimeout(r, 10))

    // 1. Default click on code file opens in VS Code with line number, without invoking origOpen.
    sidebarRight.openResource('dsh-resource://file/session/s1/src/a.ts', { params: { line: 42 } })
    await new Promise((r) => setTimeout(r, 10))
    expect(posted.at(-1)).toEqual({
      address: 'dsh-resource://file/session/s1/src/a.ts',
      line: 42,
      fromDefaultClick: true,
    })
    expect(origOpen).not.toHaveBeenCalled()

    // 2. Media file in `code` mode goes straight to DSH preview.
    sidebarRight.openResource('dsh-resource://file/session/s1/assets/logo.png')
    expect(origOpen).toHaveBeenCalledTimes(1)

    // 3. Explicit destination or kind always goes to DSH preview.
    sidebarRight.openResourceIn('s1', 'dsh-resource://file/session/s1/src/a.ts', { destination: 'sidebar' })
    expect(origOpenIn).toHaveBeenCalledTimes(1)
    sidebarRight.openResource('dsh-resource://file/session/s1/src/a.ts', { kind: 'text' })
    expect(origOpen).toHaveBeenCalledTimes(2)

    // 4. Failed open-file seamlessly falls back to DSH preview.
    openResponse = { ok: false, fallback: true, reason: 'disabled' }
    sidebarRight.openResource('dsh-resource://file/session/s1/src/b.ts')
    await new Promise((r) => setTimeout(r, 10))
    expect(origOpen).toHaveBeenCalledTimes(3)

    // 5. Context menu uses dynamic editorName (e.g. VSCodium) for Open & Open Git Diff.
    expect(menuRegs).toHaveLength(1)
    const actions = menuRegs[0].resolve({ sessionId: 's1', path: 'src/a.ts', line: 7 })
    expect(actions.map((a) => a.label)).toEqual(['Open in VSCodium', 'Open Git Diff in VSCodium'])
    openResponse = { ok: true }
    await actions[0].run()
    expect(posted.at(-1)).toEqual({ sessionId: 's1', path: 'src/a.ts', line: 7 })
    await actions[1].run()
    expect(posted.at(-1)).toEqual({ sessionId: 's1', path: 'src/a.ts', line: 7, diff: true })

    // 6. All expected slots registered.
    expect(slotRegs.map((s) => s.meta.name)).toEqual([
      'contextMenu.icon',
      'sidebar.right.tab.document.actions',
      'sidebar.right.tab.document.unpreviewable',
      'deliverables.file.actions',
      'deliverables.review.file.actions',
    ])

    // 7. Disposing restores original sidebarRight methods.
    for (const d of disposers) d()
    expect(sidebarRight.openResource).toBe(origOpen)
    expect(sidebarRight.openResourceIn).toBe(origOpenIn)
  })
})

describe('pickFileOpenViewColumn — keep DSH panel separate from opened files', () => {
  const VC = { Active: -1, Beside: -2 }

  it('splits beside when only the DSH panel group exists', () => {
    const dshGroup = { viewColumn: 1, activeTab: { label: 'DSH — chat', input: { viewType: 'mainThreadWebview-vllm-copilot.harnessPanel' } }, tabs: [] }
    const col = pickFileOpenViewColumn('/repo/a.ts', { all: [dshGroup], activeTabGroup: dshGroup }, new Set([1]), VC)
    expect(col).toBe(VC.Beside)
  })

  it('reuses an existing non-DSH group instead of creating runaway splits', () => {
    const dshGroup = { viewColumn: 1, activeTab: { label: 'DSH — chat' }, tabs: [] }
    const codeGroup = { viewColumn: 2, activeTab: { label: 'other.ts', input: { uri: { fsPath: '/repo/other.ts' } } }, tabs: [{ input: { uri: { fsPath: '/repo/other.ts' } } }] }
    const col = pickFileOpenViewColumn('/repo/a.ts', { all: [dshGroup, codeGroup], activeTabGroup: dshGroup }, new Set([1]), VC)
    expect(col).toBe(2)
  })

  it('reuses the non-DSH group where the file is already open', () => {
    const code1 = { viewColumn: 1, tabs: [{ input: { uri: { fsPath: '/repo/other.ts' } } }] }
    const dshGroup = { viewColumn: 2, activeTab: { label: 'DSH — chat' }, tabs: [] }
    const code3 = { viewColumn: 3, tabs: [{ input: { uri: { fsPath: '/repo/target.ts' } } }] }
    const col = pickFileOpenViewColumn('/repo/target.ts', { all: [code1, dshGroup, code3], activeTabGroup: dshGroup }, new Set([2]), VC)
    expect(col).toBe(3)
  })

  it('uses ViewColumn.Active when the active group is already a regular code group', () => {
    const codeGroup = { viewColumn: 1, activeTab: { label: 'a.ts', input: { uri: { fsPath: '/repo/a.ts' } } }, tabs: [] }
    const dshGroup = { viewColumn: 2, activeTab: { label: 'DSH — chat' }, tabs: [] }
    const col = pickFileOpenViewColumn('/repo/b.ts', { all: [codeGroup, dshGroup], activeTabGroup: codeGroup }, new Set([2]), VC)
    expect(col).toBe(VC.Active)
  })

  it('also recognizes embedded browser and VSCodium Simple Browser DSH tabs', () => {
    const embeddedDsh = { viewColumn: 1, activeTab: { label: 'DeepSeek Harness', input: {} }, tabs: [] }
    expect(pickFileOpenViewColumn('/repo/a.ts', { all: [embeddedDsh], activeTabGroup: embeddedDsh }, new Set(), VC)).toBe(VC.Beside)
    const simpleBrowser = { viewColumn: 1, activeTab: { label: 'Simple Browser', input: { viewType: 'mainThreadWebview-simpleBrowser.view' } }, tabs: [] }
    expect(pickFileOpenViewColumn('/repo/a.ts', { all: [simpleBrowser], activeTabGroup: simpleBrowser }, new Set(), VC)).toBe(VC.Beside)
  })
})
