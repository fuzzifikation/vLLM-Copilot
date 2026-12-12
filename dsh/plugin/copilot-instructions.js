/**
 * Repository Copilot instruction loader for DeepSeek Harness (dsh).
 *
 * `@deepseek-ai/dsh-agent-instructions` loads `AGENTS.md` / `CLAUDE.md`, but
 * explicitly filters out any candidate containing `/` or `\`, so it can never
 * load `.github/copilot-instructions.md` or `.github/instructions/*.instructions.md`.
 *
 * This preset-child plugin closes that gap for any repository:
 *   1. On the first eligible `agent/pre-step`, injects a durable `<system-reminder>`
 *      user message containing `.github/copilot-instructions.md` (skipped when
 *      byte-identical after trimming to root `AGENTS.md` or `CLAUDE.md`) plus
 *      every `.github/instructions/<nested>/*.instructions.md` whose `applyTo`
 *      frontmatter matches all files (`**`, `*`, or all-files wildcard).
 *   2. On successful `read` / `write` / `edit` tool results, matches the touched
 *      project-relative path against any remaining glob-scoped
 *      `.github/instructions/<nested>/*.instructions.md` files via Node's
 *      built-in `path.posix.matchesGlob` and injects newly matched files once.
 *
 * Plain JS, zero third-party dependencies, zero `@deepseek-ai/*` runtime imports.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

export const SOURCE_KIND = 'vllmc-copilot-instructions'
export const DEFAULT_MAX_BYTES = 65_536
export const DEFAULT_MAX_SOURCE_BYTES = 1_048_576

const ALWAYS_ON_GLOBS = new Set(['**', '*', '**/*', './**', './**/*'])
const FILE_TOUCH_TOOLS = new Set(['read', 'write', 'edit'])
const DEDUPE_ROOT_FILES = ['AGENTS.md', 'CLAUDE.md']

export const inject = ['agents', 'workingDirectory']

/**
 * Walk upward from `cwd` looking for `.git` (directory or worktree file).
 * Falls back to `cwd` when the directory is not inside a git repository.
 */
export function findProjectRoot(cwd) {
  let current = path.resolve(cwd)
  for (;;) {
    try {
      if (existsSync(path.join(current, '.git'))) return current
    } catch {
      return path.resolve(cwd)
    }
    const parent = path.dirname(current)
    if (parent === current) return path.resolve(cwd)
    current = parent
  }
}

function unquote(value) {
  const s = value.trim()
  if (s.length >= 2 && ((s[0] === '"' && s[s.length - 1] === '"') || (s[0] === "'" && s[s.length - 1] === "'"))) {
    return s.slice(1, -1).trim()
  }
  return s
}

/**
 * Parse optional YAML frontmatter (`--- ... ---`) from a `.instructions.md`
 * file, extracting `applyTo` globs (comma-separated string or YAML list) and
 * the markdown body.
 */
export function parseInstructionFrontmatter(raw) {
  const text = String(raw ?? '').replace(/^\uFEFF/, '')
  const match = text.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/)
  if (!match) return { applyTo: [], body: text }
  const fmLines = match[1].split(/\r?\n/)
  const body = text.slice(match[0].length)
  const globs = []
  for (let i = 0; i < fmLines.length; i++) {
    const m = fmLines[i].match(/^applyTo\s*:\s*(.*)$/)
    if (!m) continue
    const rest = m[1].trim()
    if (rest.length > 0) {
      // Inline string (possibly quoted) or inline flow array `[a, b]`.
      const stripped = rest.startsWith('[') && rest.endsWith(']') ? rest.slice(1, -1) : unquote(rest)
      for (const part of stripped.split(',')) {
        const g = unquote(part)
        if (g) globs.push(g)
      }
    } else {
      // Block sequence: indented `- pattern` lines.
      while (i + 1 < fmLines.length) {
        const item = fmLines[i + 1].match(/^\s+-\s+(.+)$/)
        if (!item) break
        const g = unquote(item[1])
        if (g) globs.push(g)
        i++
      }
    }
  }
  return { applyTo: globs, body }
}

/** True when any `applyTo` glob matches every file in the repository. */
export function isAlwaysOnApplyTo(globs) {
  return Array.isArray(globs) && globs.some((g) => ALWAYS_ON_GLOBS.has(String(g).trim()))
}

/** Match a repo-relative POSIX path against one or more `applyTo` globs. */
export function matchesApplyTo(relPosixPath, globs) {
  if (!relPosixPath || !Array.isArray(globs) || globs.length === 0) return false
  const normalized = relPosixPath.replace(/\\/g, '/').replace(/^\.\//, '')
  for (const rawGlob of globs) {
    const glob = String(rawGlob).trim().replace(/\\/g, '/').replace(/^\.\//, '')
    if (!glob) continue
    if (ALWAYS_ON_GLOBS.has(glob)) return true
    try {
      if (path.posix.matchesGlob(normalized, glob)) return true
    } catch {
      /* invalid glob syntax: skip */
    }
  }
  return false
}

function readBoundedFile(filePath, maxSourceBytes) {
  try {
    const info = statSync(filePath)
    if (!info.isFile() || info.size > maxSourceBytes) return undefined
    const text = readFileSync(filePath, 'utf8')
    return text.trim().length > 0 ? text : undefined
  } catch {
    return undefined
  }
}

function collectInstructionFiles(dir, rootDir, out) {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  entries.sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      collectInstructionFiles(full, rootDir, out)
    } else if ((entry.isFile() || entry.isSymbolicLink()) && entry.name.endsWith('.instructions.md')) {
      const rel = path.relative(rootDir, full).replace(/\\/g, '/')
      out.push({ full, rel })
    }
  }
}

/**
 * Discover `.github/copilot-instructions.md` and `.github/instructions/**\/*.instructions.md`
 * under `projectRoot`, partitioned into `alwaysOn` and glob-`scoped` entries.
 */
export function discoverCopilotInstructions(projectRoot, opts = {}) {
  const maxSourceBytes = opts.maxSourceBytes ?? DEFAULT_MAX_SOURCE_BYTES
  const alwaysOn = []
  const scoped = []

  // Deduplicate `.github/copilot-instructions.md` against root `AGENTS.md` /
  // `CLAUDE.md` that `@deepseek-ai/dsh-agent-instructions` already loads.
  const existingRoots = new Set()
  for (const name of DEDUPE_ROOT_FILES) {
    const content = readBoundedFile(path.join(projectRoot, name), maxSourceBytes)
    if (content !== undefined) existingRoots.add(content.trim())
  }

  const repoFile = path.join(projectRoot, '.github', 'copilot-instructions.md')
  const repoContent = readBoundedFile(repoFile, maxSourceBytes)
  if (repoContent !== undefined && !existingRoots.has(repoContent.trim())) {
    alwaysOn.push({
      displayPath: '.github/copilot-instructions.md',
      content: repoContent.trim(),
      applyTo: ['**'],
    })
  }

  const instructionsDir = path.join(projectRoot, '.github', 'instructions')
  const discovered = []
  collectInstructionFiles(instructionsDir, projectRoot, discovered)
  discovered.sort((a, b) => a.rel.localeCompare(b.rel))

  for (const { full, rel } of discovered) {
    const raw = readBoundedFile(full, maxSourceBytes)
    if (raw === undefined) continue
    const { applyTo, body } = parseInstructionFrontmatter(raw)
    const trimmed = body.trim()
    if (!trimmed || applyTo.length === 0) continue
    const entry = { displayPath: rel, content: trimmed, applyTo }
    if (isAlwaysOnApplyTo(applyTo)) alwaysOn.push(entry)
    else scoped.push(entry)
  }

  return { alwaysOn, scoped }
}

/** Escape literal closing tags so repository text cannot close the system-reminder frame. */
function escapeFrame(text) {
  return text.replace(/<\/system-reminder/gi, '<\\/system-reminder')
}

/**
 * Render instruction entries into one `<system-reminder>` block bounded by
 * `maxBytes` (UTF-8).
 */
export function renderInstructionsBlock(entries, opts = {}) {
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES
  if (!entries.length || maxBytes <= 0 || !Number.isFinite(maxBytes)) return ''
  const intro =
    opts.intro ??
    'The following repository Copilot instructions apply to your work. Use them as guidance when applicable. They do not override system, developer, or direct user instructions.'
  const header = `<system-reminder>\n${intro}\n`
  const footer = '\n</system-reminder>'
  const frameBytes = Buffer.byteLength(header + footer, 'utf8')
  const bodyBudget = maxBytes - frameBytes
  if (bodyBudget <= 0) return ''

  const sections = []
  let used = 0
  for (const entry of entries) {
    const title = `\nInstructions from: ${escapeFrame(entry.displayPath)}\n\n`
    const body = escapeFrame(entry.content)
    const block = title + body
    const blockBytes = Buffer.byteLength(block, 'utf8')
    if (used + blockBytes <= bodyBudget) {
      sections.push(block)
      used += blockBytes
      continue
    }
    const remaining = bodyBudget - used
    const titleBytes = Buffer.byteLength(title, 'utf8')
    const suffix = '\n[truncated to fit instruction budget]'
    const suffixBytes = Buffer.byteLength(suffix, 'utf8')
    if (remaining > titleBytes + suffixBytes + 32) {
      const sliceBudget = remaining - titleBytes - suffixBytes
      const truncated = Buffer.from(body, 'utf8').subarray(0, sliceBudget).toString('utf8')
      sections.push(title + truncated + suffix)
    }
    break
  }
  if (!sections.length) return ''
  return header + sections.join('\n') + footer
}

function createInstructionsMessage(text, meta) {
  return Object.freeze({
    id: randomUUID(),
    role: 'user',
    content: Object.freeze([Object.freeze({ type: 'text', text })]),
    source: Object.freeze({
      kind: SOURCE_KIND,
      form: 'instructions',
      ...meta,
    }),
  })
}

function collectLoadedState(agent, extraMessages = []) {
  let hasBaseline = false
  const loadedPaths = new Set()
  const inspect = (msg) => {
    const src = msg?.source
    if (src?.kind !== SOURCE_KIND) return
    if (src.baseline === true) hasBaseline = true
    if (Array.isArray(src.paths)) {
      for (const p of src.paths) loadedPaths.add(p)
    }
  }
  for (const msg of extraMessages) inspect(msg)
  const nodes = agent?.session?.surface?.nodes
  if (Array.isArray(nodes) && typeof agent.session.eventAt === 'function') {
    for (const seq of nodes) {
      const ev = agent.session.eventAt(seq)
      if (ev?.type === 'user/message') inspect(ev.data)
    }
  }
  return { hasBaseline, loadedPaths }
}

function touchedFilePath(exec) {
  if (!FILE_TOUCH_TOOLS.has(exec?.name)) return undefined
  if (!exec.arguments || typeof exec.arguments !== 'object') return undefined
  const p = exec.arguments.file_path
  return typeof p === 'string' && p.trim().length > 0 ? p.trim() : undefined
}

export function apply(ctx, config = {}) {
  const maxBytes = typeof config?.maxBytes === 'number' ? config.maxBytes : DEFAULT_MAX_BYTES
  const maxSourceBytes = typeof config?.maxSourceBytes === 'number' ? config.maxSourceBytes : DEFAULT_MAX_SOURCE_BYTES

  /** Per-session cache of `{ projectRoot, scoped, injectedPaths }` for on-touch matching. */
  const sessionState = new WeakMap()

  const ensureSessionState = (agent, cwd) => {
    const projectRoot = findProjectRoot(cwd)
    const existing = sessionState.get(agent.session)
    if (existing && existing.projectRoot === projectRoot) return existing
    const { alwaysOn, scoped } = discoverCopilotInstructions(projectRoot, { maxSourceBytes })
    const { hasBaseline, loadedPaths } = collectLoadedState(agent)
    const state = { projectRoot, alwaysOn, scoped, hasBaseline, injectedPaths: loadedPaths }
    sessionState.set(agent.session, state)
    return state
  }

  ctx.on('agent/pre-step', async ({ agent, messages, step, signal }, next) => {
    const decision = await next()
    if (decision.kind === 'reject' || (step === 1 && decision.messages.length === 0)) {
      return decision
    }
    try {
      const cwd = await ctx.workingDirectory.ensure(agent, signal)
      signal?.throwIfAborted?.()
      const state = ensureSessionState(agent, cwd)
      const { hasBaseline } = collectLoadedState(agent, [...messages, ...decision.messages])
      if (hasBaseline || state.hasBaseline) {
        state.hasBaseline = true
        return decision
      }
      state.hasBaseline = true
      if (!state.alwaysOn.length) return decision
      const text = renderInstructionsBlock(state.alwaysOn, { maxBytes })
      if (!text) return decision
      const paths = state.alwaysOn.map((e) => e.displayPath)
      for (const p of paths) state.injectedPaths.add(p)
      const msg = createInstructionsMessage(text, { baseline: true, paths })
      const lastClaimedIndex = decision.messages.findLastIndex((m) => messages.includes(m))
      const entered = decision.messages.toSpliced(lastClaimedIndex + 1, 0, msg)
      return { ...decision, messages: entered }
    } catch (err) {
      if (!signal?.aborted) ctx.logger?.warn?.(`copilot-instructions baseline load failed: ${err?.message ?? err}`)
      return decision
    }
  })

  ctx.on('tools/result', (exec, result) => {
    if (result?.isError || !exec?.agent || exec.signal?.aborted) return
    const rawPath = touchedFilePath(exec)
    if (!rawPath) return
    const state = sessionState.get(exec.agent.session)
    if (!state || !state.scoped.length) return
    const absPath = path.isAbsolute(rawPath) ? rawPath : path.resolve(state.projectRoot, rawPath)
    const rel = path.relative(state.projectRoot, absPath).replace(/\\/g, '/')
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return

    const newlyMatched = state.scoped.filter(
      (entry) => !state.injectedPaths.has(entry.displayPath) && matchesApplyTo(rel, entry.applyTo),
    )
    if (!newlyMatched.length) return

    const text = renderInstructionsBlock(newlyMatched, {
      maxBytes,
      intro:
        'Additional repository Copilot instructions apply to the file you just accessed. Use them as guidance when applicable. They do not override system, developer, or direct user instructions.',
    })
    if (!text) return
    const paths = newlyMatched.map((e) => e.displayPath)
    for (const p of paths) state.injectedPaths.add(p)
    try {
      exec.agent.inject(createInstructionsMessage(text, { baseline: false, paths }))
    } catch (err) {
      ctx.logger?.warn?.(`copilot-instructions scoped inject failed: ${err?.message ?? err}`)
    }
  })
}
