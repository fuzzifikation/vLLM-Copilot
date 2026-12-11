/**
 * Browser half of `@fuzzifikation/dsh-adapter-vllmc`.
 *
 * Makes the hosting VS Code window the default editor for code/text files
 * clicked inside DeepSeek Harness (preserving `#L24` line jumps) and adds
 * native-styled "Open in VS Code" / "Open Git Diff in VS Code" controls to:
 *   - file context menus (chat links, workspace tree, edited-files cards)
 *   - right-sidebar Document Preview toolbar (+ unpreviewable state)
 *   - edited-files cards and changed-files review tab
 *
 * Every action delegates to the authenticated Host routes in `editor-open.js`,
 * which forward validated file targets to the VS Code extension's ControlServer.
 * Plain JS, zero build step, zero third-party dependencies.
 */
window.__ModuleLoader__.load({
  id: '@fuzzifikation/dsh-adapter-vllmc',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useRef, useState } = React

    const FILE_ADDRESS_PREFIX = 'dsh-resource://file/'
    const PREVIEW_MEDIA_EXTENSIONS = new Set([
      '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.ico', '.bmp', '.avif',
      '.pdf', '.docx', '.xlsx', '.pptx',
      '.mp3', '.mp4', '.wav', '.webm', '.ogg', '.m4a', '.mov',
      '.zip', '.tar', '.gz', '.7z', '.rar',
    ])

    const TOKEN = {
      border: 'var(--dsw-alias-border-l4, rgba(128,128,128,0.28))',
      text: 'var(--dsw-alias-label-primary, inherit)',
      muted: 'var(--dsw-alias-label-secondary, inherit)',
      hover: 'var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.12))',
      error: 'var(--dsw-alias-state-error-primary, #e5484d)',
      radius: 'var(--dsw-radius-sm, 6px)',
      font: 'var(--dsw-font-family, inherit)',
    }

    function isPreviewMediaAddress(address) {
      if (typeof address !== 'string') return false
      const clean = address.split(/[?#]/, 1)[0]
      let decoded = clean
      try {
        decoded = decodeURIComponent(clean)
      } catch {
        // Keep raw address if any percent sequence is malformed.
      }
      const dot = decoded.lastIndexOf('.')
      const slash = Math.max(decoded.lastIndexOf('/'), decoded.lastIndexOf('\\'))
      if (dot <= slash) return false
      return PREVIEW_MEDIA_EXTENSIONS.has(decoded.slice(dot).toLowerCase())
    }

    function extractLine(options) {
      const line = options && options.params ? options.params.line : undefined
      return typeof line === 'number' && Number.isFinite(line) && line >= 1 ? Math.trunc(line) : undefined
    }

    async function fetchEditorStatus() {
      try {
        const res = await fetch('api/vllmc.editor-status', { method: 'GET', cache: 'no-store' })
        if (!res.ok) return { available: false, mode: 'off' }
        const data = await res.json()
        if (!data || typeof data !== 'object' || data.available !== true) {
          return { available: false, mode: 'off' }
        }
        const mode = data.mode === 'all' || data.mode === 'off' ? data.mode : 'code'
        const editorName = typeof data.editorName === 'string' && data.editorName.trim() ? data.editorName.trim() : 'VS Code'
        return { available: true, mode, editorName }
      } catch {
        return { available: false, mode: 'off', editorName: 'VS Code' }
      }
    }

    async function postOpenFile(payload) {
      try {
        const res = await fetch('api/vllmc.open-file', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        })
        const data = await res.json().catch(() => null)
        if (!res.ok) {
          const msg = data && typeof data.error === 'string' ? data.error : 'HTTP ' + String(res.status)
          return { ok: false, fallback: Boolean(data && data.fallback), error: msg }
        }
        if (data && typeof data === 'object' && data.ok === true) {
          return { ok: true, path: data.path }
        }
        return {
          ok: false,
          fallback: Boolean(data && data.fallback),
          error: (data && typeof data.error === 'string' && data.error) || 'Failed to open file in VS Code',
        }
      } catch (err) {
        return { ok: false, fallback: true, error: String(err) }
      }
    }

    /** Compact inline SVG icon matching DSH toolbar icon geometry (no external asset fetch). */
    function EditorIcon({ size }) {
      const dim = size || 14
      return h(
        'svg',
        {
          width: dim,
          height: dim,
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: '1.4',
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
          style: { display: 'block', flexShrink: 0 },
        },
        h('path', { d: 'M9.5 2.5h4v4' }),
        h('path', { d: 'M13.5 2.5L7.5 8.5' }),
        h('path', { d: 'M12.5 9.2V12.5a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1H6.8' }),
      )
    }

    /** Small DSH-themed button shared by Document Preview and Deliverables slots. */
    function makeOpenButton(statusStore, getPayload, options) {
      const compact = Boolean(options && options.compact)

      return function OpenInEditorButton(props) {
        const [status, setStatus] = useState(statusStore.get())
        const [busy, setBusy] = useState(false)
        const [hover, setHover] = useState(false)
        const [error, setError] = useState('')
        const timerRef = useRef(null)

        useEffect(() => {
          setStatus(statusStore.get())
          return statusStore.subscribe(setStatus)
        }, [])

        useEffect(() => () => {
          if (timerRef.current !== null) clearTimeout(timerRef.current)
        }, [])

        const payload = getPayload(props)
        if (!status.available || !payload) return null
        const editorName = status.editorName || 'VS Code'
        const baseTitle = 'Open in ' + editorName

        const onClick = (event) => {
          if (event && typeof event.stopPropagation === 'function') event.stopPropagation()
          if (busy) return
          setBusy(true)
          setError('')
          postOpenFile(payload).then((res) => {
            setBusy(false)
            if (res.ok) return
            setError(res.error || 'Failed')
            if (timerRef.current !== null) clearTimeout(timerRef.current)
            timerRef.current = setTimeout(() => {
              timerRef.current = null
              setError('')
            }, 5000)
          })
        }

        const style = {
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: compact ? 0 : 4,
          height: 24,
          minWidth: 24,
          padding: compact ? '0 5px' : '0 7px',
          border: '0.5px solid ' + (error ? TOKEN.error : TOKEN.border),
          borderRadius: TOKEN.radius,
          background: hover ? TOKEN.hover : 'transparent',
          color: error ? TOKEN.error : TOKEN.text,
          fontFamily: TOKEN.font,
          fontSize: 12,
          lineHeight: 1,
          cursor: busy ? 'wait' : 'pointer',
          opacity: busy ? 0.65 : 1,
          transition: 'background 120ms ease',
        }

        return h(
          'button',
          {
            type: 'button',
            style,
            disabled: busy,
            title: error ? baseTitle + ' — ' + error : baseTitle,
            'aria-label': baseTitle,
            onClick,
            onMouseEnter: () => setHover(true),
            onMouseLeave: () => setHover(false),
          },
          h(EditorIcon, { size: 13 }),
          compact ? null : h('span', null, editorName),
        )
      }
    }

    /** Create a tiny reactive store for the live editor status so UI controls & interceptors stay in sync. */
    function createStatusStore() {
      let current = { available: false, mode: 'off', editorName: 'VS Code' }
      const listeners = new Set()
      const set = (next) => {
        if (next.available === current.available && next.mode === current.mode && next.editorName === current.editorName) return
        current = next
        for (const fn of listeners) {
          try { fn(current) } catch {}
        }
      }
      const refresh = () => fetchEditorStatus().then((next) => { set(next); return next })
      return {
        get: () => current,
        refresh,
        subscribe(fn) {
          listeners.add(fn)
          return () => { listeners.delete(fn) }
        },
      }
    }

    // Must be required services so Cordis waits until slots, sidebarRight, and
    // contextMenus are mounted before running apply(ctx). Marking all three
    // optional would run apply(ctx) at tick 0 while every service is undefined.
    const inject = ['slots', 'sidebarRight', 'contextMenus']

    function apply(ctx) {
      const statusStore = createStatusStore()
      void statusStore.refresh()

      const onFocus = () => { void statusStore.refresh() }
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('focus', onFocus)
        if (typeof ctx.on === 'function') {
          ctx.on('dispose', () => window.removeEventListener('focus', onFocus))
        }
      }

      // 1. Default click-through editor: intercept file opens in `ctx.sidebarRight`
      //    when no explicit `kind` or `destination` was requested, so clicking a file
      //    link in chat or the workspace tree opens directly in VS Code with zero
      //    right-sidebar flicker (and seamlessly falls back to DSH preview if the
      //    setting was turned off, the file is media, or the bridge is offline).
      const srRaw = ctx.sidebarRight
      const sr = (srRaw && typeof srRaw === 'object' && Reflect.get(srRaw, Symbol.for('cordis.original'))) || srRaw
      if (sr && typeof sr.openResource === 'function') {
        const hadOwnOpen = Object.prototype.hasOwnProperty.call(sr, 'openResource')
        const hadOwnOpenIn = Object.prototype.hasOwnProperty.call(sr, 'openResourceIn')
        const origOpenResource = sr.openResource
        const origOpenResourceIn = typeof sr.openResourceIn === 'function' ? sr.openResourceIn : null

        const shouldIntercept = (address, options) => {
          if (typeof address !== 'string' || !address.startsWith(FILE_ADDRESS_PREFIX)) return false
          if (options && (options.kind !== undefined || options.destination !== undefined)) return false
          const status = statusStore.get()
          if (!status.available || status.mode === 'off') return false
          if (status.mode === 'code' && isPreviewMediaAddress(address)) return false
          return true
        }

        sr.openResource = function vllmcOpenResource(address, options) {
          if (!shouldIntercept(address, options)) {
            return origOpenResource.call(this, address, options)
          }
          const self = this
          const line = extractLine(options)
          void postOpenFile({
            address,
            ...(line !== undefined ? { line } : {}),
            fromDefaultClick: true,
          }).then((res) => {
            if (!res.ok) origOpenResource.call(self, address, options)
          })
        }

        if (origOpenResourceIn) {
          sr.openResourceIn = function vllmcOpenResourceIn(sessionId, address, options) {
            if (!shouldIntercept(address, options)) {
              return origOpenResourceIn.call(this, sessionId, address, options)
            }
            const self = this
            const line = extractLine(options)
            void postOpenFile({
              address,
              ...(line !== undefined ? { line } : {}),
              fromDefaultClick: true,
            }).then((res) => {
              if (!res.ok) origOpenResourceIn.call(self, sessionId, address, options)
            })
          }
        }

        const restore = () => {
          if (sr.openResource && sr.openResource.name === 'vllmcOpenResource') {
            if (hadOwnOpen) sr.openResource = origOpenResource
            else delete sr.openResource
          }
          if (origOpenResourceIn && sr.openResourceIn && sr.openResourceIn.name === 'vllmcOpenResourceIn') {
            if (hadOwnOpenIn) sr.openResourceIn = origOpenResourceIn
            else delete sr.openResourceIn
          }
        }
        if (typeof ctx.effect === 'function') {
          ctx.effect(() => restore, 'vllmc: sidebarRight default editor')
        } else if (typeof ctx.on === 'function') {
          ctx.on('dispose', restore)
        }
      }

      // 2. File context menu: "Open in VS Code" (preserving line) & "Open Git Diff in VS Code".
      //    DSH's own "Open in sidebar" / "Open in float" already pass `destination`, so
      //    they naturally remain available for previewing any file inside DSH.
      if (ctx.contextMenus && typeof ctx.contextMenus.register === 'function') {
        const reg = ctx.contextMenus.register({
          id: 'vllmc.file.open-in-vscode',
          target: 'file',
          order: 50,
          resolve(target) {
            const st = statusStore.get()
            if (!st.available || !target || !target.path) return []
            const editorName = st.editorName || 'VS Code'
            const runOpen = async (diff) => {
              const res = await postOpenFile({
                sessionId: target.sessionId,
                path: target.path,
                ...(typeof target.line === 'number' ? { line: target.line } : {}),
                ...(diff ? { diff: true } : {}),
              })
              if (!res.ok && typeof ctx.contextMenus.notify === 'function') {
                ctx.contextMenus.notify(res.error || 'Could not open file in ' + editorName, false)
              }
            }
            return [
              {
                id: 'vllmc.open-in-vscode',
                label: 'Open in ' + editorName,
                icon: { key: 'vllmc.vscode' },
                run: () => runOpen(false),
              },
              {
                id: 'vllmc.open-diff-in-vscode',
                label: 'Open Git Diff in ' + editorName,
                icon: { key: 'vllmc.vscode' },
                run: () => runOpen(true),
              },
            ]
          },
        })
        if (typeof ctx.on === 'function' && typeof reg === 'function') {
          ctx.on('dispose', reg)
        }
      }

      // 3. Toolbar & deliverable card buttons + context-menu icon.
      if (ctx.slots && typeof ctx.slots.inject === 'function' && typeof ctx.slots.register === 'function') {
        ctx.slots.inject('contextMenu.icon', () =>
          ctx.slots.register(
            { name: 'contextMenu.icon', key: 'vllmc.vscode' },
            () => h(EditorIcon, { size: 14 }),
          ),
        )

        const DocOpenBtn = makeOpenButton(
          statusStore,
          (props) => (props && typeof props.absolutePath === 'string' && props.absolutePath ? { path: props.absolutePath } : null),
          { compact: false },
        )

        const DeliverableOpenBtn = makeOpenButton(
          statusStore,
          (props) => (props && typeof props.actionUrl === 'string' && props.actionUrl ? { actionUrl: props.actionUrl } : null),
          { compact: true },
        )

        ctx.slots.inject('sidebar.right.tab.document.actions', () =>
          ctx.slots.register({ name: 'sidebar.right.tab.document.actions', id: 'vllmc-open-in-vscode', order: 15 }, DocOpenBtn),
        )
        ctx.slots.inject('sidebar.right.tab.document.unpreviewable', () =>
          ctx.slots.register({ name: 'sidebar.right.tab.document.unpreviewable', id: 'vllmc-open-in-vscode', order: 15 }, DocOpenBtn),
        )
        ctx.slots.inject('deliverables.file.actions', () =>
          ctx.slots.register({ name: 'deliverables.file.actions', id: 'vllmc-open-in-vscode', order: 15 }, DeliverableOpenBtn),
        )
        ctx.slots.inject('deliverables.review.file.actions', () =>
          ctx.slots.register({ name: 'deliverables.review.file.actions', id: 'vllmc-open-in-vscode', order: 15 }, DeliverableOpenBtn),
        )
      }
    }

    return {
      name: 'vllmc-editor-open-client',
      inject,
      apply,
      __test__: { isPreviewMediaAddress, extractLine },
    }
  },
})
