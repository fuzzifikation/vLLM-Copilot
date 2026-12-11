/**
 * GitHub Copilot as an extra model door for the harness - the logic layer,
 * no VS Code imports, so the YAML surgery and the login runner are testable.
 *
 * What the command does (field-verified on a GitHub Enterprise seat, and
 * re-verified here against the pinned dsh runtime's own code):
 *
 * 1. `pi-ai login github-copilot` (the CLI ships inside the pinned harness
 *    runtime) runs GitHub's device-code OAuth. Its one interactive question is
 *    the GitHub Enterprise domain - blank means github.com - and the answer is
 *    stored INSIDE the credential (`enterpriseUrl`); every endpoint (device,
 *    token, Copilot proxy) derives from the credential afterwards. So one
 *    code path serves github.com and any company's GHE domain, and the config
 *    file never carries a baseURL or a token.
 * 2. The credential lands in the harness credential store as the record
 *    `llm-pi-ai/github-copilot` with the `{kind: grant, payload}` envelope -
 *    the exact shape `dsh-llm-pi-ai`'s authorization seam writes, so a bare
 *    payload would resolve as "no credential". The running harness watches
 *    this file and hot-publishes the record; no restart.
 * 3. The profile's own patch layer gets a `github-copilot:` provider row on
 *    the `llm-pi-ai` route, OUTSIDE the bridge's generated block (the
 *    generated block is the bridge's property; rows outside it survive every
 *    regeneration). The model list is the SIGNED-IN ACCOUNT's own picker
 *    (`availableModelIds` recorded by the login), so nothing is hardcoded:
 *    each plan serves exactly its own models, and pi-ai's installed catalog
 *    supplies every capability default per id.
 *
 * Token law: the access/refresh tokens cross this module only as an in-memory
 * object and a 0600 file write. They are never logged, never returned in an
 * error, never placed in a user-facing string. The device code IS shown on
 * purpose - it is GitHub's short-lived public pairing code.
 */
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

/** Credential-store key of the sign-in (`<scope>/<id>` grammar of the seam). */
export const COPILOT_CREDENTIAL_KEY = 'llm-pi-ai/github-copilot'

/** The patch-layer row this command manages, fenced so re-runs replace in place. */
export const COPILOT_BLOCK_START = '# >>> vLLM-Copilot: GitHub Copilot provider row (managed; refreshed by "Add GitHub Copilot Models...") >>>'
export const COPILOT_BLOCK_END = '# <<< vLLM-Copilot: GitHub Copilot provider row <<<'

/** The bridge's own generated block; the command must never write inside it. */
const GENERATED_BLOCK_START = '# >>> dsh-bridge generated layer'
const GENERATED_BLOCK_END = '# <<< dsh-bridge generated layer'

/** A patch row that targets the same profile row the managed block targets. */
const FOREIGN_ROW_VALUES = new Set(['llm-pi-ai', '@deepseek-ai/dsh-llm-pi-ai'])

/**
 * Validate the enterprise domain answer (trim; empty is the github.com
 * default; a bare host or a pasted URL both yield the host; anything else is
 * refused before a device flow starts). The rules are deliberately stricter
 * than "a URL can be built from it": a mangled host does not fail, it
 * silently becomes a DIFFERENT host, and the user burns a device code
 * discovering that at the browser.
 */
const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i
export function normalizeCopilotDomain(input: string): { domain?: string; error?: string } {
  const trimmed = input.trim()
  if (!trimmed) return {}
  let host = trimmed
  if (trimmed.includes('://')) {
    try {
      host = new URL(trimmed).hostname
    } catch {
      return { error: 'Not a valid domain or URL.' }
    }
  }
  if (!HOST_LABEL.test(host)) return { error: 'Not a valid domain or URL.' }
  return { domain: host.toLowerCase() }
}

/**
 * The managed block: one patch-layer row mounting the provider on the
 * already-enabled `llm-pi-ai` adapter. No `baseURL`: the stored sign-in
 * carries the account's endpoint (GitHub returns a `proxy-ep` in its token
 * and pi-ai derives the API host from it, falling back to
 * `copilot-api.<enterpriseUrl>`), which is what makes one row correct for
 * github.com and every GHE domain alike.
 *
 * @param modelIds the signed-in account's picker models; empty omits the
 *   list and lets the installed pi-ai catalog stand (each entry with only an
 *   id inherits every capability default from that catalog).
 */
export function buildCopilotBlock(modelIds: readonly string[]): string {
  const models = modelIds.length
    ? ['        models:', ...modelIds.map((id) => `          - id: ${JSON.stringify(id)}`)]
    : []
  return [
    COPILOT_BLOCK_START,
    '# Models below are the picker of YOUR Copilot plan as recorded at sign-in;',
    '# re-run the command to refresh them after a plan change. Tokens and',
    '# endpoints live in the harness credential store, never in this file.',
    "- name: '@deepseek-ai/dsh-llm-pi-ai'",
    '  id: llm-pi-ai',
    '  config:',
    '    providers:',
    '      github-copilot:',
    '        displayName: GitHub Copilot',
    ...models,
    COPILOT_BLOCK_END,
  ].join('\n')
}

export interface UpsertResult {
  text: string
  changed: boolean
  /** Set when a hand-written llm-pi-ai row exists outside the managed block. */
  conflict?: boolean
}

/**
 * Insert (or in-place replace) the managed block in the profile patch layer.
 * Everything else is carried verbatim - scaffold comments, plugin-manager
 * rows, the bridge's generated block. Mirrors the law of `mergePatchLayer`:
 * a bare `[]` scaffold cannot coexist with block entries and is dropped, and
 * applying the result to itself changes nothing.
 *
 * A hand-written `llm-pi-ai` row elsewhere in the file is refused, not
 * merged: patch entries replace the targeted row's WHOLE config, so writing
 * our own row next to the user's would silently wipe their gateway - and
 * merging into arbitrary hand-written text is exactly the silent-mangle this
 * command exists to never do. The caller says what to edit instead.
 */
export function upsertCopilotBlock(patchText: string, block = buildCopilotBlock([])): UpsertResult {
  const lines = String(patchText ?? '').split(/\r?\n/)
  if (lines.length && lines[lines.length - 1] === '') lines.pop()

  const keep: string[] = []
  let inGenerated = false
  let blockEmitted = false
  const emitBlock = (): void => {
    if (blockEmitted) return
    blockEmitted = true
    while (keep.length && keep[keep.length - 1].trim() === '') keep.pop()
    if (keep.length) keep.push('')
    keep.push(...block.split('\n'), '')
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (inGenerated) {
      keep.push(line)
      if (line.trimEnd().startsWith(GENERATED_BLOCK_END)) inGenerated = false
      continue
    }
    if (line.trimEnd().startsWith(GENERATED_BLOCK_START)) {
      emitBlock() // managed rows live above the fence, like the FAQ recipe
      keep.push(line)
      inGenerated = true
      continue
    }
    if (line.trimEnd() === COPILOT_BLOCK_START) {
      // Skip our old block to its END marker, which emitBlock replaces in
      // place. But a managed block whose END marker was edited, indented, or
      // deleted has no reliable end: scanning on for an exact-END match would
      // swallow everything to EOF (the generated layer, the user's rows) and
      // re-add only ours - real data lost behind a success toast. So bound the
      // search: if the next START, the generated fence, or EOF comes first, the
      // block is malformed and we refuse the whole write rather than guess.
      let closed = false
      for (let j = i + 1; j < lines.length; j++) {
        const t = lines[j].trimEnd()
        if (t === COPILOT_BLOCK_END) {
          closed = true
          i = j
          break
        }
        if (t === COPILOT_BLOCK_START || t.startsWith(GENERATED_BLOCK_START) || t.startsWith(GENERATED_BLOCK_END)) break
      }
      if (!closed) return { text: patchText, changed: false, conflict: true }
      continue
    }
    if (/^\[\]\s*$/.test(line)) continue // the empty-list scaffold
    if (isForeignRowLine(line)) return { text: patchText, changed: false, conflict: true }
    keep.push(line)
  }
  emitBlock() // no generated fence in the file (or none left): append
  while (keep.length && keep[keep.length - 1].trim() === '') keep.pop()
  const text = `${keep.join('\n')}\n`
  return { text, changed: text !== patchText }
}

/**
 * True for the header (`-` at column 0, any spacing after the dash) or the
 * depth-1 `id`/`name` field (exactly two-space indent) of a top-level patch
 * entry that targets the `llm-pi-ai` row - quoted or bare value, trailing
 * comment tolerated. Deeper lines belong to nested maps (someone's insert
 * list legitimately names this very adapter) and stay their business. The
 * rare flow style (`- {id: llm-pi-ai}`) is not detected; if it ever reaches
 * the loader, the colliding rows fail loud there instead.
 */
function isForeignRowLine(line: string): boolean {
  const m = line.match(/^(?:-[\t ]+| {2})['"]?(?:id|name)['"]?[ \t]*:[ \t]*(.*)$/)
  if (!m) return false
  const raw = m[1].trim()
  const quoted = raw.match(/^(['"])((?:[^'"\\]|\\.)*)\1/)
  const value = (quoted ? quoted[2] : raw.split(/\s+#|\s/)[0]).trim()
  return FOREIGN_ROW_VALUES.has(value)
}

/**
 * Read the grant `pi-ai login` wrote into its `auth.json`, verbatim, plus the
 * model ids the login recorded for that account. Shape-checked (a surprise
 * shape stops the command - half-adopted credentials are worse than none),
 * payload never rebuilt field by field so pi-ai keeps owning its own format.
 */
export function extractCopilotGrant(authJsonText: string): { payload: Record<string, unknown>; modelIds: string[] } {
  const parsed = JSON.parse(authJsonText) as Record<string, unknown>
  const grant = parsed['github-copilot']
  if (typeof grant !== 'object' || grant === null || Array.isArray(grant)) {
    throw new Error('the login did not write a github-copilot credential')
  }
  const record = grant as Record<string, unknown>
  if (record.type !== 'oauth' || typeof record.refresh !== 'string' || typeof record.access !== 'string') {
    throw new Error('the stored github-copilot credential has an unexpected shape')
  }
  const modelIds = Array.isArray(record.availableModelIds)
    ? (record.availableModelIds as unknown[]).filter((id): id is string => typeof id === 'string')
    : []
  return { payload: record, modelIds }
}

/**
 * Store the grant as the record `llm-pi-ai/github-copilot` in a credentials
 * document - the `{kind: grant, payload}` envelope the seam's own writer
 * uses. No YAML parser rides here (the harness half imports no npm package -
 * the same law that makes `mergePatchLayer` a text merge), and none is
 * needed: a credentials document's own record is written as ONE flow line
 * whose value is JSON, which is valid YAML by inclusion, so the surgery only
 * ever touches the top-level `records:` line and one depth-2 entry. Every
 * other line - refs, comments, other records - travels byte for byte.
 * Anything under `records` this law cannot address is refused, never
 * rewritten blind.
 */
export function mergeGrantIntoCredentials(existing: string, payload: Record<string, unknown>): string {
  const src = String(existing ?? '')
  const eol = /\r\n/.test(src) ? '\r\n' : '\n' // the file's own line endings are kept
  const text = src.trim()
  const json = JSON.stringify({ kind: 'grant', payload })
  if (text === '') {
    return ['version: 1', 'records:', `  '${COPILOT_CREDENTIAL_KEY}': ${json}`, 'refs: {}', ''].join(eol)
  }
  const lines = text.split(/\r?\n/)
  const firstContent = lines.find((l) => l.trim() !== '' && !l.trimStart().startsWith('#'))
  if (firstContent && /^- /.test(firstContent)) {
    throw new Error('the credentials document is a sequence, not the mapping this build can read; refusing to rewrite it')
  }
  // A column-0 `records` key, in any spelling YAML allows. Anything but the
  // plain form means an unknown writer owns this document's style - refuse.
  const recIdx = lines.findIndex((l) => /^['"]?records['"]?\s*:/.test(l))
  let out: string[]
  if (recIdx === -1) {
    while (lines.length && lines[lines.length - 1].trim() === '') lines.pop()
    out = [...lines, 'records:', `  '${COPILOT_CREDENTIAL_KEY}': ${json}`]
  } else {
    if (!lines[recIdx].startsWith('records:')) {
      throw new Error('the credentials document writes its records key in an unusual form (quoted or spaced); refusing to rewrite it')
    }
    const inline = lines[recIdx].slice('records:'.length).trim()
    if (inline !== '' && inline !== '{}') {
      // No file content in the message: a credentials line is credential data,
      // and this error's text surfaces in a toast.
      throw new Error(`the credentials document keeps its records in an inline form this build cannot read (${inline.length} characters, not shown); refusing to rewrite it`)
    }
    // The records block: following lines indented deeper, ending at the next
    // column-0 content line (blank lines belong to the block only while a
    // deeper line follows).
    let end = recIdx + 1
    while (end < lines.length) {
      if (/^ {1,}\S/.test(lines[end])) {
        end++
      } else if (lines[end].trim() === '' || lines[end].trimStart().startsWith('#')) {
        let ahead = end + 1
        while (ahead < lines.length && (lines[ahead].trim() === '' || lines[ahead].trimStart().startsWith('#'))) ahead++
        if (ahead < lines.length && /^ {1,}\S/.test(lines[ahead])) end = ahead
        else break
      } else break
    }
    while (end > recIdx + 1 && lines[end - 1].trim() === '') end--
    const block = lines.slice(recIdx + 1, end)
    // Our entry must join the block's existing style: the same indent as the
    // first real entry (a mismatched indent breaks the WHOLE document, every
    // stored door, not just ours), and a sequence under `records` is a shape
    // this law does not cover - refuse rather than splice into it.
    const firstEntry = block.find((l) => l.trim() !== '' && !l.trimStart().startsWith('#'))
    if (firstEntry && /^\s*-\s/.test(firstEntry)) {
      throw new Error('the credentials document keeps its records as a sequence; refusing to rewrite it')
    }
    const indent = firstEntry ? firstEntry.slice(0, firstEntry.length - firstEntry.trimStart().length) : '  '
    const entryLine = `${indent}'${COPILOT_CREDENTIAL_KEY}': ${json}`
    // Drop any previous copilot entry (whatever indent or quoting style a
    // previous writer used) and everything deeper than its own line.
    const entryKey = /^[ \t]+['"]?llm-pi-ai\/github-copilot['"]?\s*:/
    const children: string[] = []
    for (let k = 0; k < block.length; k++) {
      if (entryKey.test(block[k])) {
        const depth = block[k].length - block[k].trimStart().length
        // Consume the dropped entry's own deeper children (blank lines only
        // while a deeper line still follows).
        while (k + 1 < block.length) {
          const next = block[k + 1]
          if (next.trim() === '') {
            let ahead = k + 2
            while (ahead < block.length && block[ahead].trim() === '') ahead++
            if (ahead < block.length && block[ahead].length - block[ahead].trimStart().length > depth) {
              k++
              continue
            }
            break
          }
          if (next.length - next.trimStart().length > depth) {
            k++
            continue
          }
          break
        }
        continue
      }
      children.push(block[k])
    }
    out = [...lines.slice(0, recIdx), 'records:', entryLine, ...children, ...lines.slice(end)]
    // Belt and invariant: one copilot entry, or nothing leaves this function.
    const hits = out.filter((l) => /^[ \t]+['"]?llm-pi-ai\/github-copilot['"]?\s*:/.test(l)).length
    if (hits !== 1) {
      throw new Error(`the credentials document holds ${hits} copilot entries after merging; refusing to write a file the store could not parse`)
    }
  }
  if (!out.some((l) => /^version:/.test(l))) out = ['version: 1', ...out]
  const rendered = out.join(eol)
  return rendered.endsWith(eol) ? rendered : `${rendered}${eol}`
}

/** The `pi-ai` CLI entry inside the installed harness runtime. */
export function resolvePiAiCli(runtimeDir: string): string {
  const pkgDir = path.join(runtimeDir, 'node_modules', '@earendil-works', 'pi-ai')
  try {
    const manifest = JSON.parse(readFileSync(path.join(pkgDir, 'package.json'), 'utf8')) as { bin?: unknown }
    const bin = manifest.bin
    const rel = typeof bin === 'string' ? bin : typeof bin === 'object' && bin !== null ? String(Object.values(bin as Record<string, unknown>)[0]) : undefined
    const entry = rel ? path.join(pkgDir, rel) : path.join(pkgDir, 'dist', 'cli.js')
    if (existsSync(entry)) return entry
  } catch {
    /* fall through to the loud error below */
  }
  throw new Error(`the installed harness runtime at ${runtimeDir} has no pi-ai login CLI`)
}

export interface LoginRunOptions {
  /** Real node binary, never the editor's Electron (same law as runDsh). */
  nodePath: string
  cliPath: string
  /** GitHub Enterprise domain; undefined = github.com. */
  domain?: string
  /** Called once when the device code appears; show it to the human. */
  onDeviceCode: (info: { code: string; url: string }) => void
  /** Checked on a slow interval; abort kills the waiting login. */
  signal?: { aborted: boolean }
  /** Hands the kill function out the moment the child exists, so a window
   * teardown can reap it instead of orphaning a polling CLI. */
  onSpawn?: (kill: () => void) => void
  timeoutMs?: number
}

export interface LoginRunResult {
  /** Raw text of the auth.json the login wrote. */
  authJson: string
  /** Delete the scratch directory that held it. */
  cleanup: () => void
}

/**
 * Drive `pi-ai login github-copilot` to completion. The CLI prompts for the
 * enterprise domain on stdin, prints the verification URL and the user code,
 * polls until the human approves in a browser, and writes `auth.json` into
 * its cwd. The scratch cwd is ours alone and is deleted by `cleanup()`; the
 * child's output is parsed for the pairing code only - its exit status is
 * the whole success signal, and its words reach errors minus any credential
 * (the CLI prints tokens to no stream, but the tail is user output all the
 * same, so it is capped and only ever shown as failure context).
 */
export async function runCopilotLogin(opts: LoginRunOptions): Promise<LoginRunResult> {
  const scratch = mkdtempSync(path.join(tmpdir(), 'vllmc-copilot-login-'))
  const authFile = path.join(scratch, 'auth.json')
  const cleanup = (): void => rmSync(scratch, { recursive: true, force: true })

  const env = { ...process.env } as NodeJS.ProcessEnv
  delete env.ELECTRON_RUN_AS_NODE
  // A synchronous spawn throw (bad cwd, blocked exec on some platforms) must
  // not leave the scratch directory - with a token grant - behind.
  let child: ReturnType<typeof spawn>
  try {
    child = spawn(opts.nodePath, [opts.cliPath, 'login', 'github-copilot'], {
      cwd: scratch,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
  } catch (err) {
    cleanup()
    throw err
  }
  const killChild = (): void => {
    try {
      child.kill('SIGKILL')
    } catch {
      /* already dead */
    }
  }
  opts.onSpawn?.(killChild)
  // The domain answer goes in immediately; the CLI's readline consumes it
  // when its prompt attaches to the piped stdin. Blank line = github.com.
  // A login that dies before reading stdin must surface as its exit code,
  // not as an unhandled EPIPE on this stream.
  child.stdin?.on('error', () => {
    /* the close handler reports the real failure */
  })
  child.stdin?.write(`${opts.domain ?? ''}\n`)

  const timeoutMs = opts.timeoutMs ?? 16 * 60_000 // GitHub's device code expires at ~15 min; the CLI reports that itself, this belt only catches a wedged poll
  return new Promise<LoginRunResult>((resolve, reject) => {
    let stdout = ''
    let stderrTail = ''
    let settled = false
    let notified = false
    const settle = (fn: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearInterval(watch)
      fn()
    }
    const watch = setInterval(() => {
      if (opts.signal?.aborted) {
        settle(() => {
          killChild()
          cleanup()
          reject(Object.assign(new Error('cancelled'), { cancelled: true }))
        })
      }
    }, 500)
    watch.unref?.()
    const timer = setTimeout(() => {
      settle(() => {
        killChild()
        cleanup()
        reject(new Error('the GitHub sign-in did not finish in time (the device code expires after about 15 minutes); nothing was changed'))
      })
    }, timeoutMs)

    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk
      if (!notified) {
        const code = stdout.match(/Enter code:\s*(\S+)/)?.[1]
        const url = stdout.match(/Open this URL in your browser:\s*(\S+)/)?.[1]
        if (code && url) {
          notified = true
          // A throw from the host-side presentation must not become an
          // uncaught exception in the stdout stream (which would leave this
          // promise waiting for the full timeout with no code shown).
          try {
            opts.onDeviceCode({ code, url })
          } catch (err) {
            stderrTail += `\n(device-code presentation failed: ${String(err)})`
          }
        }
      }
    })
    child.stderr?.on('data', (chunk: string) => {
      stderrTail = (stderrTail + chunk).slice(-2000)
    })
    child.on('error', (err) => {
      settle(() => {
        cleanup()
        reject(new Error(`the pi-ai sign-in could not start: ${err.message}`))
      })
    })
    child.on('close', (exitCode) => {
      settle(() => {
        if (exitCode === 0 && existsSync(authFile)) {
          resolve({ authJson: readFileSync(authFile, 'utf8'), cleanup })
          return
        }
        cleanup()
        // The tail is user output and reaches a toast - so anything shaped
        // like a GitHub token is scrubbed before it can be echoed. Today's
        // CLI prints tokens to no stream; this keeps a future one honest.
        const raw = stderrTail.trim() || stdout.trim().split('\n').filter(Boolean).pop() || 'no output'
        const reason = raw.replace(/(?:gh[uoprse]_[A-Za-z0-9]{12,}|github_pat_[A-Za-z0-9_]{12,})/g, '[redacted]')
        reject(new Error(`the GitHub sign-in did not complete (exit ${exitCode}): ${reason.slice(-500)}`))
      })
    })
  })
}

/**
 * The JS the catalog probe child runs: import the installed pi-ai's provider
 * catalog and print the GitHub Copilot route's model ids behind a marker.
 * The URL enters through `JSON.stringify`, so a quote, a `#`, or a `%` in the
 * install path stays data and never re-opens the string; `spawn` passes this
 * script as one argv slot without any shell in between.
 */
export function catalogProbeScript(allJsFileUrl: string): string {
  return `import(${JSON.stringify(allJsFileUrl)}).then((m) => console.log('VLLMCIDS' + JSON.stringify(m.getBuiltinModels('github-copilot').map((x) => x.id)))).catch(() => process.exit(3))`
}

/** Parse the probe child's output; `undefined` for anything unexpected. */
export function parseCatalogProbe(stdout: string): string[] | undefined {
  const line = stdout.split('\n').find((l) => l.startsWith('VLLMCIDS'))
  if (!line) return undefined
  try {
    const ids: unknown = JSON.parse(line.slice('VLLMCIDS'.length))
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : undefined
  } catch {
    return undefined
  }
}

export interface CatalogProbeOptions {
  nodePath: string
  /** The installed harness runtime directory (holds `node_modules/@earendil-works/pi-ai`). */
  runtimeDir: string
  timeoutMs?: number
}

/**
 * The model ids the INSTALLED pi-ai catalog describes for github-copilot.
 * Why this exists: the adapter resolves a configured `models:` id it does not
 * know against the route's shared protocol - and the Copilot route spans
 * several protocols - so one account-reported id the pinned catalog has not
 * caught up with makes the strict config-write validator reject the WHOLE
 * config, not just that model. So we only list ids the installed catalog
 * knows; `undefined` on any trouble, and the caller omits `models:` entirely
 * (the full installed catalog then serves - degraded but never rejected).
 */
export async function probeInstalledCopilotCatalog(opts: CatalogProbeOptions): Promise<string[] | undefined> {
  const allJs = path.join(opts.runtimeDir, 'node_modules', '@earendil-works', 'pi-ai', 'dist', 'providers', 'all.js')
  if (!existsSync(allJs)) return undefined
  // The URL is a URL, not a concatenated string: apostrophes (O'Connor),
  // spaces, `#` and `%` in the install path must arrive at `import()` as the
  // exact file they name, or the probe dies at 3 and the command silently
  // ships without a models: list.
  const url = pathToFileURL(allJs).href
  const env = { ...process.env } as NodeJS.ProcessEnv
  delete env.ELECTRON_RUN_AS_NODE
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(opts.nodePath, ['--input-type=module', '-e', catalogProbeScript(url)], { env, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
    } catch {
      resolve(undefined)
      return
    }
    let stdout = ''
    let settled = false
    const done = (value: string[] | undefined): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        child.kill('SIGKILL')
      } catch {
        /* already gone */
      }
      resolve(value)
    }
    const timer = setTimeout(() => done(undefined), opts.timeoutMs ?? 15_000)
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk
      if (stdout.includes('VLLMCIDS')) {
        const parsed = parseCatalogProbe(stdout)
        if (parsed) done(parsed)
      }
    })
    child.on('close', () => done(parseCatalogProbe(stdout)))
    child.on('error', () => done(undefined))
  })
}

/**
 * Atomic owner-only write: temp file in the same directory, 0600 before the
 * rename, then a same-directory rename. On POSIX this is the mode dsh's
 * credential store demands (it refuses group/other-readable files); on
 * Windows the mode bits are advisory and dsh skips its owner-only check
 * there, so the inherited %APPDATA% ACL carries the protection. The temp name
 * is unique per write so two windows cannot stage onto one temp file and
 * cross-rename; the loser of the rename then simply rewrites, never reading a
 * half-staged file.
 */
let tmpCounter = 0
export function writePrivateFile(file: string, content: string): void {
  const tmp = `${file}.vllmc-${process.pid}-${Date.now().toString(36)}-${(tmpCounter = (tmpCounter + 1) % 36).toString(36)}.tmp`
  try {
    writeFileSync(tmp, content, { mode: 0o600 })
    try {
      chmodSync(tmp, 0o600)
    } catch {
      /* best effort on platforms without POSIX bits */
    }
    renameSync(tmp, file)
  } catch (err) {
    rmSync(tmp, { force: true })
    throw err
  }
}
