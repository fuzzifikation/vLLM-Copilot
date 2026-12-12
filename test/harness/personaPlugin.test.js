/**
 * The native harness voice (`dsh/plugin/persona.js`): a `system-prompt/assemble`
 * listener that writes the snapshot's persona into dsh's own slots —
 * `harness:identity` removed for a roast voice, `deployment:persona-prefix` and
 * `deployment:persona-suffix` written for both — so the voice reaches EVERY
 * provider in dsh and stays visible in Trajectory. Proven here at the pure
 * seams (`applyPersonaToAssembly`, `readSnapshotPersona`) plus the Cordis
 * registration with a mock ctx, including the fail-open contract: a persona
 * that cannot be read leaves the upstream assembly untouched.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  HARNESS_IDENTITY_SECTION,
  PERSONA_PREFIX_SECTION,
  PERSONA_SUFFIX_SECTION,
  apply,
  applyPersonaToAssembly,
  inject,
  readSnapshotPersona,
} from '../../dsh/plugin/persona.js'

const tempDirs = []
function makeTempDir() {
  const dir = mkdtempSync(path.join(tmpdir(), 'vllmc-persona-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop(), { recursive: true, force: true })
})

const IDENTITY = 'You are an AI agent powered by DeepSeek Harness.\n\nYou are a coding agent powered by {{model}}.'
/** A multi-line first-party contribution that must survive untouched. */
const CORDIS_TEXT = '## Runtime topology\nThe editor bridge is optional.\nTool calls land in the workspace host.'
/** Voice text carrying dsh prompt variables, which must stay interpolable. */
const ROAST = 'You are a scarred senior engineer. Name the defect. Say "do not ship that" out loud.'

/** Shaped like a real `PromptPresentation`: sections already in render order. */
function makeAssembly({ withPrefix = false, withSuffix = false } = {}) {
  const sections = [{ name: HARNESS_IDENTITY_SECTION, text: IDENTITY }]
  if (withPrefix) sections.push({ name: PERSONA_PREFIX_SECTION, text: 'Deployment voice on {{provider}}, model {{model}}.' })
  sections.push({ name: 'preset-cordis', text: CORDIS_TEXT, interpolate: false })
  if (withSuffix) sections.push({ name: PERSONA_SUFFIX_SECTION, text: 'Deployment tail.' })
  sections.push({ name: 'harness:source', text: 'Harness source at /dsh' })
  return {
    sections,
    contexts: [{ name: 'working-directory:current', text: 'C:\\repo', interpolate: false }],
    variables: { model: 'Qwen3.8-Flash-Next', provider: 'vllmc' },
  }
}

const textOf = (assembly, name) => assembly.sections.find((s) => s.name === name)?.text
const namesOf = (assembly) => assembly.sections.map((s) => s.name)

describe('applyPersonaToAssembly (restrained voice, replaceIdentity false)', () => {
  it('keeps harness:identity verbatim and opens a persona prefix right after it', () => {
    const base = makeAssembly()
    const out = applyPersonaToAssembly(base, { prefix: 'Be terse and concrete; omit filler.' })

    expect(namesOf(out)).toEqual([HARNESS_IDENTITY_SECTION, PERSONA_PREFIX_SECTION, 'preset-cordis', 'harness:source'])
    expect(textOf(out, HARNESS_IDENTITY_SECTION)).toBe(IDENTITY)
    expect(textOf(out, PERSONA_PREFIX_SECTION)).toBe('Be terse and concrete; omit filler.')
    // Everything else ships byte-identical, flags included.
    expect(out.sections[2]).toEqual({ name: 'preset-cordis', text: CORDIS_TEXT, interpolate: false })
    expect(out.contexts).toEqual(base.contexts)
    expect(out.variables).toEqual(base.variables)
    expect(out).not.toBe(base)
  })

  it('appends under an existing persona prefix and preserves its multi-line text', () => {
    const base = makeAssembly()
    base.sections.splice(1, 0, { name: PERSONA_PREFIX_SECTION, text: CORDIS_TEXT })
    const out = applyPersonaToAssembly(base, { prefix: 'Be patient and encouraging; explain without patronizing.' })

    expect(textOf(out, PERSONA_PREFIX_SECTION)).toBe(`${CORDIS_TEXT}\n\nBe patient and encouraging; explain without patronizing.`)
    expect(out.sections.filter((s) => s.name === PERSONA_PREFIX_SECTION)).toHaveLength(1)
  })

  it('replaces a whitespace-only prefix instead of stacking blank lines under it', () => {
    const base = makeAssembly()
    base.sections.splice(1, 0, { name: PERSONA_PREFIX_SECTION, text: '   \n ' })
    expect(textOf(applyPersonaToAssembly(base, { prefix: 'Be terse.' }), PERSONA_PREFIX_SECTION)).toBe('Be terse.')
  })

  it('leads the assembly when the composition carries no identity section', () => {
    const base = makeAssembly()
    base.sections = base.sections.filter((s) => s.name !== HARNESS_IDENTITY_SECTION)
    expect(namesOf(applyPersonaToAssembly(base, { prefix: 'Be terse.' }))[0]).toBe(PERSONA_PREFIX_SECTION)
  })

  it('never mutates the incoming assembly or its section objects', () => {
    const base = makeAssembly({ withPrefix: true, withSuffix: true })
    const before = structuredClone(base)
    applyPersonaToAssembly(base, { prefix: 'Be terse.', suffix: 'Sign off.' })
    expect(base).toEqual(before)
  })
})

describe('applyPersonaToAssembly (roast voice, replaceIdentity true)', () => {
  it('drops harness:identity and writes the voice into the persona prefix slot', () => {
    const base = makeAssembly({ withPrefix: true })
    const out = applyPersonaToAssembly(base, { prefix: ROAST, replaceIdentity: true })

    expect(namesOf(out)).not.toContain(HARNESS_IDENTITY_SECTION)
    expect(namesOf(out)[0]).toBe(PERSONA_PREFIX_SECTION)
    // Replaced, not appended: the old deployment text must not survive inside it.
    expect(textOf(out, PERSONA_PREFIX_SECTION)).toBe(ROAST)
    expect(out.sections.filter((s) => s.name === PERSONA_PREFIX_SECTION)).toHaveLength(1)
    expect(out.sections.find((s) => s.name === 'preset-cordis')).toEqual({ name: 'preset-cordis', text: CORDIS_TEXT, interpolate: false })
  })

  it('leaves the prefix interpolable, so {{model}} and {{provider}} still resolve', () => {
    const out = applyPersonaToAssembly(makeAssembly({ withPrefix: true }), {
      prefix: 'You are {{model}} on {{provider}}, and out of patience.',
      replaceIdentity: true,
    })
    expect(out.sections.find((s) => s.name === PERSONA_PREFIX_SECTION).interpolate).toBeUndefined()
    expect(textOf(out, PERSONA_PREFIX_SECTION)).toContain('{{model}}')
  })

  it('opens the prefix slot at the front when the composition registered none', () => {
    const out = applyPersonaToAssembly(makeAssembly(), { prefix: ROAST, replaceIdentity: true })
    expect(namesOf(out)).toEqual([PERSONA_PREFIX_SECTION, 'preset-cordis', 'harness:source'])
  })

  it('clears an existing prefix when replaceIdentity is set with no prefix text', () => {
    const out = applyPersonaToAssembly(makeAssembly({ withPrefix: true }), { replaceIdentity: true })
    expect(textOf(out, PERSONA_PREFIX_SECTION)).toBe('')
    expect(namesOf(out)).not.toContain(HARNESS_IDENTITY_SECTION)
  })
})

describe('applyPersonaToAssembly (suffix)', () => {
  it('appends to an existing suffix with a blank line', () => {
    const out = applyPersonaToAssembly(makeAssembly({ withSuffix: true }), { suffix: 'Answer in Markdown.' })
    expect(textOf(out, PERSONA_SUFFIX_SECTION)).toBe('Deployment tail.\n\nAnswer in Markdown.')
  })

  it('adds the suffix section at the end when absent, and keeps identity untouched', () => {
    const out = applyPersonaToAssembly(makeAssembly(), { prefix: 'Be terse.', suffix: 'Answer in Markdown.' })
    expect(namesOf(out).at(-1)).toBe(PERSONA_SUFFIX_SECTION)
    expect(textOf(out, PERSONA_SUFFIX_SECTION)).toBe('Answer in Markdown.')
    expect(textOf(out, HARNESS_IDENTITY_SECTION)).toBe(IDENTITY)
  })

  it('a suffix alone still lands without any prefix work', () => {
    const out = applyPersonaToAssembly(makeAssembly(), { suffix: 'Answer in Markdown.' })
    expect(namesOf(out)).toEqual([HARNESS_IDENTITY_SECTION, 'preset-cordis', 'harness:source', PERSONA_SUFFIX_SECTION])
  })
})

describe('applyPersonaToAssembly (input guards)', () => {
  it('passes a non-assembly or an empty persona straight through', () => {
    expect(applyPersonaToAssembly(undefined, { prefix: 'x' })).toBeUndefined()
    expect(applyPersonaToAssembly({ sections: 'nope' }, { prefix: 'x' })).toEqual({ sections: 'nope' })
    const base = makeAssembly()
    expect(applyPersonaToAssembly(base, undefined)).toBe(base)
    expect(applyPersonaToAssembly(base, { prefix: '   ', suffix: '' })).toEqual(base)
  })
})

describe('readSnapshotPersona', () => {
  it('returns undefined for a missing file, invalid JSON, and a snapshot without a usable persona', () => {
    const dir = makeTempDir()
    expect(readSnapshotPersona(path.join(dir, 'missing.json'))).toBeUndefined()

    const broken = path.join(dir, 'broken.json')
    writeFileSync(broken, '{ not json')
    expect(readSnapshotPersona(broken)).toBeUndefined()

    for (const [i, persona] of [undefined, null, 'Be terse.', [], {}, { prefix: '   ' }, { suffix: '' }, { replaceIdentity: false }].entries()) {
      const file = path.join(dir, `no-persona-${i}.json`)
      writeFileSync(file, JSON.stringify({ version: 1, ...(persona === undefined ? {} : { persona }) }))
      expect(readSnapshotPersona(file)).toBeUndefined()
    }
  })

  it('returns the persona for a prefix, a suffix, or replaceIdentity alone', () => {
    const dir = makeTempDir()
    const personas = [
      { prefix: 'Be terse and concrete; omit filler.' },
      { suffix: 'Answer in Markdown.' },
      { replaceIdentity: true },
      { prefix: 'ROAST', replaceIdentity: true },
    ]
    for (const [i, persona] of personas.entries()) {
      const file = path.join(dir, `ok-persona-${i}.json`)
      writeFileSync(file, JSON.stringify({ version: 1, persona }))
      expect(readSnapshotPersona(file)).toEqual(persona)
    }
  })
})

describe('persona plugin registration', () => {
  function makeCtx(readPersona, snapshotFile) {
    const listeners = []
    const logger = { info: vi.fn(), warn: vi.fn() }
    const ctx = {
      on(event, fn) {
        listeners.push({ event, fn })
      },
      logger,
    }
    apply(ctx, {}, { readPersona, ...(snapshotFile ? { snapshotFile } : {}) })
    return { ctx, listeners, logger }
  }

  const run = async (fn, assembly) => fn(assembly, { agent: undefined }, async () => assembly)

  it('registers one system-prompt/assemble listener and injects only the systemPrompt service', async () => {
    const { listeners } = makeCtx(() => undefined)
    expect(listeners).toHaveLength(1)
    expect(listeners[0].event).toBe('system-prompt/assemble')
    expect(inject).toEqual(['systemPrompt'])
  })

  it('leaves the assembly untouched when no persona is active (Default)', async () => {
    const { listeners } = makeCtx(() => undefined)
    const base = makeAssembly()
    await expect(run(listeners[0].fn, base)).resolves.toBe(base)
  })

  it('applies an active persona to what the rest of the waterfall produced', async () => {
    const { listeners } = makeCtx(() => ({ prefix: ROAST, replaceIdentity: true }))
    const out = await run(listeners[0].fn, makeAssembly({ withPrefix: true }))
    expect(namesOf(out)).not.toContain(HARNESS_IDENTITY_SECTION)
    expect(textOf(out, PERSONA_PREFIX_SECTION)).toBe(ROAST)
  })

  it('reads the persona from the snapshot file per assembly, so a rewrite applies on the next assembly', async () => {
    const dir = makeTempDir()
    mkdirSync(path.join(dir, 'vllmc'), { recursive: true })
    const snapshotFile = path.join(dir, 'vllmc', 'snapshot.json')
    const { listeners } = makeCtx(undefined, snapshotFile)

    const base = makeAssembly()
    await expect(run(listeners[0].fn, base)).resolves.toBe(base)

    writeFileSync(snapshotFile, JSON.stringify({ version: 1, persona: { prefix: 'Be terse and concrete; omit filler.' } }))
    const out = await run(listeners[0].fn, makeAssembly())
    expect(textOf(out, PERSONA_PREFIX_SECTION)).toBe('Be terse and concrete; omit filler.')
  })

  it('fails open: a throwing persona read warns and returns the assembly untouched', async () => {
    const { listeners, logger } = makeCtx(() => {
      throw new Error('EACCES snapshot.json')
    })
    const base = makeAssembly()
    await expect(run(listeners[0].fn, base)).resolves.toBe(base)
    expect(logger.warn).toHaveBeenCalledTimes(1)
    expect(logger.warn.mock.calls[0][0]).toContain('EACCES snapshot.json')
  })
})

describe('persona bundle wiring', () => {
  it('exports ./persona in dsh/plugin/package.json pointing at an existing file', () => {
    const manifest = JSON.parse(readFileSync(path.resolve('dsh/plugin/package.json'), 'utf8'))
    expect(manifest.exports['./persona']).toBe('./persona.js')
    expect(existsSync(path.resolve('dsh/plugin', manifest.exports['./persona']))).toBe(true)
  })

  it('mounts persona-vllmc as its own root row in cordis.patch.yml', () => {
    const patch = readFileSync(path.resolve('dsh/plugin/cordis.patch.yml'), 'utf8').replace(/\r\n/g, '\n')
    expect(patch).toContain("- id: persona-vllmc\n      name: 'dsh-adapter-vllmc/persona'")
  })
})
