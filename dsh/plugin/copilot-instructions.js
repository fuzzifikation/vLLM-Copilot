/**
 * Copilot instruction loader for DeepSeek Harness (dsh).
 *
 * This plugin mirrors the instruction behavior of the VS Code Copilot agent
 * harness and nothing else. Verified against `microsoft/vscode` `main` on
 * 2026-12-14: `platform/customInstructions/common/promptTypes.ts` (the two
 * `copilot-instructions.md` paths), `platform/customInstructions/common/customInstructionsService.ts`
 * (`getAgentInstructions`), `platform/promptSyntax/config/promptFileLocations.ts`
 * (`DEFAULT_INSTRUCTIONS_SOURCE_FOLDERS`), `platform/promptSyntax/utils/promptFilesLocator.ts`
 * (`MAX_INSTRUCTIONS_RECURSION_DEPTH`), and the `applyTo` matcher in
 * `platform/promptFiles/node/automaticInstructionsCollector.ts`.
 *
 * It exists because `@deepseek-ai/dsh-agent-instructions` loads only root
 * `AGENTS.md` / `CLAUDE.md`: `resolveInstructionFileCandidates` drops any
 * candidate containing `/` or `\`, so a nested instruction path can never load
 * there. Copilot reads those nested files, so this plugin does too.
 *   1. On the first eligible `agent/pre-step`, one durable `<system-reminder>`
 *      user message carries the always-on set in this order:
 *      `.github/copilot-instructions.md` (skipped when byte-identical after
 *      trimming to the root `AGENTS.md` or `CLAUDE.md` that dsh already loaded),
 *      the discovered files whose `applyTo` is one of Copilot's three always-on
 *      patterns, then `~/.copilot/copilot-instructions.md`. Repository law leads
 *      and personal law trails because the byte budget a few lines down is our
 *      own constraint, not one Copilot has.
 *   2. On successful `read` / `write` / `edit` tool results, the remaining files
 *      match the touched project-relative path with Copilot's own rule: split on
 *      commas outside brace and bracket groups, treat the patterns in
 *      `ALWAYS_ON_GLOBS` as matching
 *      anything, prefix a pattern that starts with neither `/` nor a recursive
 *      glob with a recursive glob, and match case-insensitively. A match is only
 *      queued here, never injected: the callback fires once per tool result, so
 *      injecting from it would put one block per read into the transcript. The
 *      next accepted `agent/pre-step` drains the whole queue into ONE message —
 *      after the baseline message on the step that loads it — and marks those
 *      files injected only there, so a rejected step leaves them pending.
 *
 * Absent on purpose, because the Copilot harness does not do it: no root
 * `copilot-instructions.md` (the path is hardcoded to `.github/` in core), no
 * `CLAUDE.md` or `.claude/rules` (Claude harness, and the retired Local harness),
 * no default `applyTo` when the field is missing, and no nested `AGENTS.md`
 * (dsh's own loader covers the root-to-cwd chain). The harness process may not
 * import `vscode`, so this mirrors Copilot's setting defaults and not its
 * toggles: a user who turns off `chat.includeApplyingInstructions` or re-points
 * `chat.instructionsFilesLocations` in the editor is not obeyed here.
 *
 * Plain JS, zero third-party dependencies, zero `@deepseek-ai/*` runtime imports.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

export const SOURCE_KIND = 'vllmc-copilot-instructions'
const DEFAULT_MAX_BYTES = 65_536
const DEFAULT_MAX_SOURCE_BYTES = 1_048_576

/** Copilot's always-on `applyTo` patterns, and only these three. */
const ALWAYS_ON_GLOBS = new Set(['**', '**/*', '*'])
/** Mirrors `MAX_INSTRUCTIONS_RECURSION_DEPTH` in core's `promptFilesLocator`. */
const MAX_INSTRUCTIONS_RECURSION_DEPTH = 5
const FILE_TOUCH_TOOLS = new Set(['read', 'write', 'edit'])
const DEDUPE_ROOT_FILES = ['AGENTS.md', 'CLAUDE.md']

/**
 * What has already been injected into each session, held at module scope so every
 * instance of this plugin shares one answer.
 *
 * The generated profile mounts this child into every tool-bearing preset, and a boot
 * with two patch rows naming one module imports the module TWICE and registers two
 * listeners on each hook (measured on 0.3.0-rc.4: one import failure line per row id
 * when both rows were broken at once). Today the duplication stays off the wire
 * because dsh threads an accepted pre-step decision into the next listener, so the
 * second copy sees the first one's block (measured: reverting this shared state
 * changed nothing on the boot rail's wire) - which is a vendor chaining order, not a
 * guarantee we own. "Have I already said this?" is a fact about the session, so the
 * copies share the answer, and `tools/result` firing once per copy can no longer
 * queue one touched file twice. The per-step transcript read below carries the same
 * answer into a resumed session or a rebuilt state. `homeDir` is part of the entry
 * because the test seam can point copies at different homes; production always
 * resolves it to undefined, so real mounts share one entry per session.
 */
const sessionState = new WeakMap()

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
 * Split an `applyTo` value on commas outside `{}` and `[]` groups: a naive split
 * cuts a brace alternative in half and both halves then match nothing. Port of
 * core's `splitGlobAware` (`base/common/glob.ts`), brackets included and quotes
 * deliberately not tracked, because that is what upstream does; a quoted comma
 * splits here exactly as it splits in Copilot. (Glob literals stay out of this
 * comment on purpose: a `**` sequence followed by a slash closes the block.)
 */
function splitGlobs(value) {
  const parts = []
  let inBraces = false
  let inBrackets = false
  let buffer = ''
  for (const char of value) {
    if (char === ',' && !inBraces && !inBrackets) {
      if (buffer) parts.push(buffer)
      buffer = ''
      continue
    }
    if (char === '{') inBraces = true
    if (char === '}') inBraces = false
    if (char === '[') inBrackets = true
    if (char === ']') inBrackets = false
    buffer += char
  }
  if (buffer) parts.push(buffer)
  return parts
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
      for (const part of splitGlobs(stripped)) {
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

/** Match a repo-relative path against one or more `applyTo` globs, the way Copilot matches them. */
export function matchesApplyTo(relPosixPath, globs) {
  if (!relPosixPath || !Array.isArray(globs) || globs.length === 0) return false
  const target = relPosixPath.replace(/\\/g, '/').toLowerCase()
  for (const rawGlob of globs) {
    let glob = String(rawGlob).trim().replace(/\\/g, '/')
    if (!glob) continue
    if (ALWAYS_ON_GLOBS.has(glob)) return true
    // A leading `/` anchors the pattern at the repository root. The target is
    // already root-relative, so the anchor drops and nothing is prepended; keeping
    // it asked `path.posix` to match `/src/**` against `src/a.ts`, which matches
    // nothing (measured 2026-12-17).
    if (glob.startsWith('/')) glob = glob.slice(1)
    // Copilot anchors nothing: `src/**/*.ts` also matches `packages/app/src/a.ts`.
    else if (!glob.startsWith('**/')) glob = `**/${glob}`
    try {
      if (path.posix.matchesGlob(target, glob.toLowerCase())) return true
    } catch {
      /* invalid glob syntax: skip */
    }
  }
  return false
}

function readBoundedFile(filePath) {
  try {
    const info = statSync(filePath)
    if (!info.isFile() || info.size > DEFAULT_MAX_SOURCE_BYTES) return undefined
    const text = readFileSync(filePath, 'utf8')
    return text.trim().length > 0 ? text : undefined
  } catch {
    return undefined
  }
}

/**
 * Collect `*.instructions.md` files under `dir`. Subdirectories are walked only
 * while `depth` is under Copilot's limit, and each entry carries the display
 * path Copilot would show (`~/` prefix for the personal folder).
 */
function collectInstructionFiles(dir, baseDir, displayPrefix, out, depth = 0) {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (depth < MAX_INSTRUCTIONS_RECURSION_DEPTH) {
        collectInstructionFiles(full, baseDir, displayPrefix, out, depth + 1)
      }
    } else if ((entry.isFile() || entry.isSymbolicLink()) && entry.name.endsWith('.instructions.md')) {
      const rel = path.relative(baseDir, full).replace(/\\/g, '/')
      out.push({ full, displayPath: `${displayPrefix}${rel}` })
    }
  }
}

/**
 * Discover the instruction files the Copilot harness would read, partitioned
 * into `alwaysOn` and glob-`scoped` entries. Sources: `.github/copilot-instructions.md`,
 * then the `.github/instructions` and `~/.copilot/instructions` trees together
 * in codepoint order, then `~/.copilot/copilot-instructions.md`.
 */
export function discoverCopilotInstructions(projectRoot, opts = {}) {
  const homeDir = opts.homeDir ?? homedir()
  const alwaysOn = []
  const scoped = []

  // Deduplicate `.github/copilot-instructions.md` against root `AGENTS.md` /
  // `CLAUDE.md` that `@deepseek-ai/dsh-agent-instructions` already loads.
  const existingRoots = new Set()
  for (const name of DEDUPE_ROOT_FILES) {
    const content = readBoundedFile(path.join(projectRoot, name))
    if (content !== undefined) existingRoots.add(content.trim())
  }

  const repoFileContent = readBoundedFile(path.join(projectRoot, '.github', 'copilot-instructions.md'))
  if (repoFileContent !== undefined && !existingRoots.has(repoFileContent.trim())) {
    alwaysOn.push({
      displayPath: '.github/copilot-instructions.md',
      content: repoFileContent.trim(),
      applyTo: ['**'],
    })
  }

  const discovered = []
  collectInstructionFiles(path.join(projectRoot, '.github', 'instructions'), projectRoot, '', discovered)
  collectInstructionFiles(path.join(homeDir, '.copilot', 'instructions'), homeDir, '~/', discovered)
  // Codepoint order, deliberately not `localeCompare`: `~` against `.` collates
  // differently across ICU locales, and which law arrives first cannot depend on
  // the machine's locale.
  discovered.sort((a, b) => (a.displayPath < b.displayPath ? -1 : a.displayPath > b.displayPath ? 1 : 0))

  for (const { full, displayPath } of discovered) {
    const raw = readBoundedFile(full)
    if (raw === undefined) continue
    const { applyTo, body } = parseInstructionFrontmatter(raw)
    const trimmed = body.trim()
    if (!trimmed || applyTo.length === 0) continue
    const entry = { displayPath, content: trimmed, applyTo }
    if (isAlwaysOnApplyTo(applyTo)) alwaysOn.push(entry)
    else scoped.push(entry)
  }

  // Last, because the byte budget below is our own constraint and one person's
  // personal file must not squeeze the repository's own law out of a session.
  const personalContent = readBoundedFile(path.join(homeDir, '.copilot', 'copilot-instructions.md'))
  if (personalContent !== undefined) {
    alwaysOn.push({
      displayPath: '~/.copilot/copilot-instructions.md',
      content: personalContent.trim(),
      applyTo: ['**'],
    })
  }

  return { alwaysOn, scoped }
}

/** Escape literal closing tags so repository text cannot close the system-reminder frame. */
function escapeFrame(text) {
  return text.replace(/<\/system-reminder/gi, '<\\/system-reminder')
}

/**
 * Render instruction entries into one `<system-reminder>` block bounded by
 * `maxBytes` (UTF-8), returning both the rendered text and the exact
 * `displayPath`s that fit so callers only mark delivered files as injected.
 */
function renderInstructionsBlockWithPaths(entries, opts = {}) {
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES
  if (!entries.length || maxBytes <= 0 || !Number.isFinite(maxBytes)) return { text: '', includedPaths: [] }
  const intro =
    opts.intro ??
    'The following repository Copilot instructions apply to your work. Use them as guidance when applicable. They do not override system, developer, or direct user instructions.'
  const header = `<system-reminder>\n${intro}\n`
  const footer = '\n</system-reminder>'
  const frameBytes = Buffer.byteLength(header + footer, 'utf8')
  const bodyBudget = maxBytes - frameBytes
  if (bodyBudget <= 0) return { text: '', includedPaths: [] }

  const sections = []
  const includedPaths = []
  let used = 0
  for (const entry of entries) {
    const title = `\nInstructions from: ${escapeFrame(entry.displayPath)}\n\n`
    const body = escapeFrame(entry.content)
    const block = title + body
    // The sections join with a newline, and that separator is part of the block
    // that has to fit, or the rendered total quietly exceeds `maxBytes`.
    const separatorBytes = sections.length ? 1 : 0
    const blockBytes = Buffer.byteLength(block, 'utf8')
    if (used + separatorBytes + blockBytes <= bodyBudget) {
      sections.push(block)
      includedPaths.push(entry.displayPath)
      used += separatorBytes + blockBytes
      continue
    }
    const remaining = bodyBudget - used - separatorBytes
    const titleBytes = Buffer.byteLength(title, 'utf8')
    const suffix = '\n[truncated to fit instruction budget]'
    const suffixBytes = Buffer.byteLength(suffix, 'utf8')
    // Below this, the stub would carry a title and an apology and no instruction.
    const minBodyBytes = 32
    if (remaining > titleBytes + suffixBytes + minBodyBytes) {
      const sliceBudget = remaining - titleBytes - suffixBytes
      const truncated = Buffer.from(body, 'utf8').subarray(0, sliceBudget).toString('utf8')
      sections.push(title + truncated + suffix)
      includedPaths.push(entry.displayPath)
    }
    break
  }
  if (!sections.length) return { text: '', includedPaths: [] }
  return { text: header + sections.join('\n') + footer, includedPaths }
}

/**
 * Render instruction entries into one `<system-reminder>` block bounded by
 * `maxBytes` (UTF-8).
 */
export function renderInstructionsBlock(entries, opts = {}) {
  return renderInstructionsBlockWithPaths(entries, opts).text
}

/**
 * Build the durable user message carrying one rendered block. `form` and
 * `changes` are dsh's structured source fields: without them the Web GUI shows
 * an opaque injected block instead of an instruction disclosure listing the
 * files it came from. `meta` keeps `baseline` and `paths`, which
 * `collectLoadedState` reads back.
 */
function createInstructionsMessage(text, meta) {
  const paths = Array.isArray(meta?.paths) ? meta.paths : []
  return Object.freeze({
    id: randomUUID(),
    role: 'user',
    content: Object.freeze([Object.freeze({ type: 'text', text })]),
    source: Object.freeze({
      kind: SOURCE_KIND,
      form: 'instructions',
      changes: Object.freeze(paths.map((p) => Object.freeze({ action: 'set', path: p }))),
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
  // Test seam only: production resolves the real home, the way core resolves `~`.
  // The size budgets are deliberately not configurable: the overlay mounts this
  // child with an id and a name and nothing else, and `stripManagedChildLines`
  // erases whatever a user typed under it on the next regenerate, so a knob here
  // could never be turned.
  const homeDir = typeof config?.homeDir === 'string' && config.homeDir.length > 0 ? config.homeDir : undefined

  /** Per-session cache of `{ projectRoot, scoped, injectedPaths, pendingScoped }` for on-touch matching. */
  const ensureSessionState = (agent, cwd) => {
    const projectRoot = findProjectRoot(cwd)
    const existing = sessionState.get(agent.session)
    if (existing && existing.projectRoot === projectRoot && existing.homeDir === homeDir) return existing
    const { alwaysOn, scoped } = discoverCopilotInstructions(projectRoot, { homeDir })
    const { hasBaseline, loadedPaths } = collectLoadedState(agent)
    const state = {
      projectRoot,
      homeDir,
      alwaysOn,
      scoped,
      hasBaseline,
      injectedPaths: loadedPaths,
      pendingScoped: [],
    }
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
      // Ask the transcript every step, not only this module's memory: a resumed
      // session, or a state rebuilt after the working directory moved to another
      // project root, must still see what the model already holds before adding to
      // it. Anything found there counts as injected.
      const loaded = collectLoadedState(agent, [...messages, ...decision.messages])
      for (const p of loaded.loadedPaths) state.injectedPaths.add(p)
      const hasBaseline = loaded.hasBaseline || state.hasBaseline
      const additions = []

      if (!hasBaseline) {
        state.hasBaseline = true
        const { text: baselineText, includedPaths } = renderInstructionsBlockWithPaths(state.alwaysOn)
        if (baselineText) {
          for (const p of includedPaths) state.injectedPaths.add(p)
          additions.push(createInstructionsMessage(baselineText, { baseline: true, paths: includedPaths }))
        }
      }

      if (state.pendingScoped.length > 0) {
        const queued = state.pendingScoped.splice(0).filter((e) => !state.injectedPaths.has(e.displayPath))
        if (queued.length > 0) {
          const intro =
            'Additional repository Copilot instructions apply to the file you just accessed. Use them as guidance when applicable. They do not override system, developer, or direct user instructions.'
          const { text: scopedText, includedPaths } = renderInstructionsBlockWithPaths(queued, { intro })
          if (scopedText) {
            const includedSet = new Set(includedPaths)
            for (const p of includedPaths) state.injectedPaths.add(p)
            additions.push(createInstructionsMessage(scopedText, { baseline: false, paths: includedPaths }))
            // Entries that did not fit this step's byte budget stay queued for
            // the next accepted step instead of being silently dropped forever.
            const overflow = queued.filter((e) => !includedSet.has(e.displayPath))
            if (overflow.length) state.pendingScoped.unshift(...overflow)
          } else {
            state.pendingScoped.unshift(...queued)
          }
        }
      }

      if (additions.length === 0) return decision
      const lastClaimedIndex = decision.messages.findLastIndex((m) => messages.includes(m))
      const entered = decision.messages.toSpliced(lastClaimedIndex + 1, 0, ...additions)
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

    // Queue, never inject here: this callback fires once per tool result, so
    // three reads in one step would put three blocks into the transcript. The
    // next accepted `agent/pre-step` drains the queue into one message and marks
    // the entries injected there, so a rejected step leaves them pending.
    const newlyMatched = state.scoped.filter(
      (entry) =>
        !state.injectedPaths.has(entry.displayPath) &&
        !state.pendingScoped.some((p) => p.displayPath === entry.displayPath) &&
        matchesApplyTo(rel, entry.applyTo),
    )
    if (newlyMatched.length) state.pendingScoped.push(...newlyMatched)
  })
}
