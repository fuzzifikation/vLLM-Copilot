/**
 * The harness voice, applied natively: a `system-prompt/assemble` listener that
 * writes the user's chosen persona into dsh's own persona slots.
 *
 * Why this exists. The harness voice used to be a find/replace rule applied by
 * the adapter to the system message on the way out, which meant it only existed
 * for requests leaving through `vllmc`: a session led by `github-copilot` or any
 * other provider got the upstream prompt, and nothing of it showed in dsh's
 * Trajectory UI. `@deepseek-ai/dsh-system-prompt` runs a cooperative
 * `system-prompt/assemble` waterfall BEFORE any provider adapter is called, and
 * it owns three slots for exactly this job:
 *
 *   - `harness:identity`          the upstream identity section (order -1000)
 *   - `deployment:persona-prefix` the deployment voice (order 0)
 *   - `deployment:persona-suffix` the deployment tail   (order 10200)
 *
 * Hooking that waterfall therefore lands the voice on EVERY provider in dsh,
 * shows it in Trajectory like any other first-party section, and leaves
 * `{{model}}` / `{{provider}}` interpolation to dsh because the sections stay
 * uninterpolated until `renderPrompt` (which is also why this plugin must NOT
 * set `interpolate: false` on the prefix).
 *
 * Two shapes of voice, matching the two owner-approved flavours:
 *   - RESTRAINED (`replaceIdentity` absent/false): the upstream identity section
 *     is kept byte-identical and the style sentence goes into the persona prefix.
 *   - ROAST (`replaceIdentity: true`): the identity section is dropped and the
 *     persona prefix carries the voice instead of decorating it.
 *
 * The persona arrives through the snapshot the extension writes
 * (`snapshot.json`'s `persona` field), read per assembly like the subagent
 * plugin reads its flag, so a snapshot rewrite applies on the next assembly
 * without restarting the plugin (the extension rewrites the file at prepare /
 * drained restart). Sibling bundle entry (`dsh-adapter-vllmc/persona`),
 * zero `@deepseek-ai/*` runtime imports, and a read that ever throws fails open
 * to the untouched upstream assembly: a broken voice file can never take the
 * system prompt down with it.
 */
import { readFileSync } from 'node:fs'
import { snapshotPathFrom } from './snapshot.js'

/** Upstream identity section: a roast voice removes it, a restrained voice keeps it verbatim. */
export const HARNESS_IDENTITY_SECTION = 'harness:identity'
/** dsh's own deployment voice slot (section order 0, straight after the identity). */
export const PERSONA_PREFIX_SECTION = 'deployment:persona-prefix'
/** dsh's own deployment tail slot (section order 10200, last). */
export const PERSONA_SUFFIX_SECTION = 'deployment:persona-suffix'

export const inject = ['systemPrompt']

/**
 * The persona recorded in the snapshot, or `undefined` for Default (the upstream
 * prompt untouched). Absent file, unreadable JSON, a missing/`null`/array
 * `persona`, and a persona with nothing to say all mean Default — this is on the
 * system-prompt path of every request, so it may never throw.
 */
export function readSnapshotPersona(snapshotFile = snapshotPathFrom()) {
  try {
    const parsed = JSON.parse(readFileSync(snapshotFile, 'utf8'))
    const persona = parsed?.persona
    if (!persona || typeof persona !== 'object' || Array.isArray(persona)) return undefined
    const saysSomething = (value) => typeof value === 'string' && value.trim().length > 0
    if (saysSomething(persona.prefix) || saysSomething(persona.suffix) || persona.replaceIdentity === true) return persona
    return undefined
  } catch {
    return undefined
  }
}

/**
 * Apply a persona to an assembled presentation. Pure: the incoming assembly and
 * its section objects are never mutated (dsh keeps the accepted assembly around
 * for runtime-context refreshes), and every section is shallow-cloned so the
 * untouched ones keep `interpolate` / `complete` exactly as registered.
 */
export function applyPersonaToAssembly(assembly, persona) {
  if (!persona || !assembly || !Array.isArray(assembly.sections)) return assembly
  const sections = assembly.sections.map((s) => ({ ...s }))
  const prefix = typeof persona.prefix === 'string' ? persona.prefix.trim() : ''
  const suffix = typeof persona.suffix === 'string' ? persona.suffix.trim() : ''

  if (persona.replaceIdentity === true) {
    for (let i = sections.length - 1; i >= 0; i--) {
      if (sections[i].name === HARNESS_IDENTITY_SECTION) sections.splice(i, 1)
    }
    const slot = sections.find((s) => s.name === PERSONA_PREFIX_SECTION)
    if (slot) slot.text = prefix
    else if (prefix) sections.unshift({ name: PERSONA_PREFIX_SECTION, text: prefix })
  } else if (prefix) {
    const slot = sections.find((s) => s.name === PERSONA_PREFIX_SECTION)
    if (slot) {
      slot.text = String(slot.text ?? '').trim() ? `${slot.text}\n\n${prefix}` : prefix
    } else {
      // Right after the identity, which is where the slot sits by order anyway
      // (identity -1000, persona prefix 0); with no identity section it leads.
      const identity = sections.findIndex((s) => s.name === HARNESS_IDENTITY_SECTION)
      sections.splice(identity < 0 ? 0 : identity + 1, 0, { name: PERSONA_PREFIX_SECTION, text: prefix })
    }
  }

  if (suffix) {
    const slot = sections.find((s) => s.name === PERSONA_SUFFIX_SECTION)
    if (slot) {
      slot.text = String(slot.text ?? '').trim() ? `${slot.text}\n\n${suffix}` : suffix
    } else {
      sections.push({ name: PERSONA_SUFFIX_SECTION, text: suffix })
    }
  }

  return { ...assembly, sections }
}

export function apply(ctx, _config, deps = {}) {
  const getPersona = deps.readPersona ?? (() => readSnapshotPersona(deps.snapshotFile ?? snapshotPathFrom()))
  ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
    const assembly = await next()
    let persona
    try {
      persona = getPersona()
    } catch (err) {
      ctx.logger?.warn?.(`vllmc persona: could not read the harness persona (${err?.message ?? err}); the upstream prompt ships untouched`)
      return assembly
    }
    return persona ? applyPersonaToAssembly(assembly, persona) : assembly
  })
  ctx.logger?.info?.('vllmc persona registered: harness voice applies to every provider through system-prompt/assemble')
}
