/**
 * The four bundled harness voice presets at their REAL seams: the shipped files
 * through the real persona loader, plus the template validator and the
 * name-vs-file resolver policy. The contract proven here is BEHAVIOR: a voice is
 * a NATIVE persona template (`{ meta, prefix, suffix?, replaceIdentity? }`) that
 * dsh's own `dsh-system-prompt` renders for EVERY provider - so what matters is
 * that the shipped files parse as personas, that a roast voice replaces the
 * upstream identity while a restrained voice only adds its style line, and that
 * nothing in a harness voice carries Copilot flavour. The old proof - "one rule
 * rewrites exactly the identity sentence" - died with the find/replace layer,
 * which is now the dormant wire-side path and is still tested here as the kind
 * of file it is. Synthetic strings only; no real prompt is copied into this file.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import {
  ALLOWED_PERSONA_VARIABLES,
  HARNESS_VOICE_PRESETS,
  classifyHarnessPersonalityFile,
  findHarnessVoicePreset,
  harnessBundledPersonalitiesDir,
  loadHarnessPersona,
  readHarnessPersonaMeta,
  resolveHarnessPersonality,
} from '../../src/vscode/harness/harnessPersonalities.js'

const BUNDLED_DIR = fileURLToPath(new URL('../../harness-personalities/', import.meta.url))

/** The voices that substitute their own identity for dsh's, not decorate it. */
const ROAST_VOICES = new Set(['Critical Senior Dev', 'Sarcastic Robot'])

/** The captured identity sentence of the upstream harness prompt (first line). */
const IDENTITY = 'You are an AI agent powered by DeepSeek Harness.'

describe('bundled harness voices (real files, real persona loader)', () => {
  it('the shipped set is exactly the four approved voices, each a native persona template with no rules array', () => {
    expect(HARNESS_VOICE_PRESETS.map((p) => p.name)).toEqual(['Supportive Mentor', 'Critical Senior Dev', 'Sarcastic Robot', 'Spartan'])
    for (const p of HARNESS_VOICE_PRESETS) {
      const file = path.join(BUNDLED_DIR, p.file)
      const raw = JSON.parse(readFileSync(file, 'utf8'))
      expect(raw.meta.name).toBe(p.name)
      // The find/replace era is over: no voice may smuggle rules back in, or the
      // resolver would route it to the dormant wire-side layer instead of dsh.
      expect(raw.rules).toBeUndefined()
      expect(typeof raw.prefix).toBe('string')
      expect(classifyHarnessPersonalityFile(file)).toBe('persona')

      const persona = loadHarnessPersona(file)
      expect(persona.prefix?.trim().length).toBeGreaterThan(0)
      // A roast voice replaces dsh's identity sentence; a restrained voice does
      // not, so it must not restate it either - that sentence ships either way.
      expect(persona.replaceIdentity === true).toBe(ROAST_VOICES.has(p.name))
      if (ROAST_VOICES.has(p.name)) expect(persona.prefix).not.toContain(IDENTITY)
      // Voice blocks stay short: a voice is a paragraph, not a second system prompt.
      expect((persona.prefix ?? '').length + (persona.suffix ?? '').length).toBeLessThan(1600)
      // Source isolation: no Copilot flavour anywhere in a harness preset.
      expect(JSON.stringify(raw)).not.toMatch(/copilot|microsoft|vs code/i)
    }
  })

  it('the shipped texts are loadable personas: no stray {{...}} that dsh would choke on', () => {
    for (const p of HARNESS_VOICE_PRESETS) {
      // dsh THROWS while assembling a prompt that holds an unknown or malformed
      // {{reference}}, so a shipped voice carrying one would break every turn.
      // loadHarnessPersona is the gate that promises it cannot happen.
      expect(() => loadHarnessPersona(path.join(BUNDLED_DIR, p.file))).not.toThrow()
    }
    expect(ALLOWED_PERSONA_VARIABLES).toEqual(['model', 'provider'])
  })
})

describe('loadHarnessPersona', () => {
  let tmp: string
  beforeEach(() => {
    tmp = mkdtempSync(path.join(tmpdir(), 'vllmc-persona-'))
  })
  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true })
  })
  const write = (name: string, value: unknown): string => {
    const file = path.join(tmp, name)
    writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value), 'utf8')
    return file
  }

  it('accepts the variables, trims both fields, and omits what is absent', () => {
    const file = write('ok.json', { meta: { name: 'Ok', description: 'd' }, prefix: '  Voice of {{model}}.  ', suffix: '  Close with the file list.  ', replaceIdentity: false })
    expect(loadHarnessPersona(file)).toEqual({ prefix: 'Voice of {{model}}.', suffix: 'Close with the file list.' })
    expect(loadHarnessPersona(write('roast.json', { prefix: 'Roast.', replaceIdentity: true }))).toEqual({ prefix: 'Roast.', replaceIdentity: true })
    expect(loadHarnessPersona(write('suffix-only.json', { suffix: 'Only a tail.' }))).toEqual({ suffix: 'Only a tail.' })
  })

  it('accepts exactly the references dsh substitutes - and prose that only looks like one', () => {
    expect(() => loadHarnessPersona(write('vars.json', { prefix: 'You are powered by {{model}} on {{provider}}.' }))).not.toThrow()
    expect(() => loadHarnessPersona(write('plain.json', { prefix: 'No variables at all, just a voice.' }))).not.toThrow()
    // A lone `{{` with no later `}}` is literal prose in dsh's interpolate(), so a
    // persona may show a JSON example without the loader calling it a bug.
    expect(() => loadHarnessPersona(write('lone.json', { suffix: 'Write a JSON object that opens with {{ and a key.' }))).not.toThrow()
  })

  it('refuses every reference dsh would throw on mid-assembly, naming what is allowed', () => {
    // dsh validates during prompt assembly, so each of these would kill the
    // user's turn with an error that names nothing they recognise. Refusing the
    // file at pick time is the only honest place to say it.
    const cases = ['{{cwd}}', '{{unknown}}', '{{model1 }}', '{{ bad name }}', '{{MODEL}}', '{{1model}}', '{{}}']
    for (const [index, bad] of cases.entries()) {
      const file = write(`bad-${index}.json`, { prefix: `You are ${bad}.` })
      let err: Error | undefined
      try {
        loadHarnessPersona(file)
      } catch (e) {
        err = e as Error
      }
      expect(err, `${bad} must be rejected`).toBeDefined()
      expect(err!.message).toContain('prefix')
      expect(err!.message).toContain('{{model}}')
      expect(err!.message).toContain('{{provider}}')
    }
  })

  it('refuses everything that is not a persona: rules files, non-objects, empty personas, wrong field types', () => {
    expect(() => loadHarnessPersona(write('rules.json', { meta: { name: 'R' }, rules: [] }))).toThrow(/find\/replace rules/)
    expect(() => loadHarnessPersona(write('array.json', []))).toThrow(/JSON object/)
    expect(() => loadHarnessPersona(write('scalar.json', '"just a string"'))).toThrow(/JSON object/)
    expect(() => loadHarnessPersona(write('empty.json', { prefix: '   ', suffix: '' }))).toThrow(/non-empty/)
    expect(() => loadHarnessPersona(write('meta-only.json', { meta: { name: 'M', description: 'd' } }))).toThrow(/non-empty/)
    expect(() => loadHarnessPersona(write('bad-prefix.json', { prefix: 7 }))).toThrow(/"prefix" must be a string/)
    expect(() => loadHarnessPersona(write('bad-flag.json', { prefix: 'x', replaceIdentity: 'yes' }))).toThrow(/"replaceIdentity" must be a boolean/)
    expect(() => loadHarnessPersona(write('bad-var.json', { suffix: 'Powered by {{cwd}}.' }))).toThrow(/unknown variable \{\{cwd\}\}/)
    expect(() => loadHarnessPersona(write('broken.json', '{ not json'))).toThrow()
  })

  it('readHarnessPersonaMeta labels a persona from its own meta and never throws', () => {
    // Why this exists: the CORE meta reader refuses a file with no `rules`
    // array, so without it the picker and the Model Settings webview would print
    // a bare path where the user wrote a name.
    expect(readHarnessPersonaMeta(write('labelled.json', { meta: { name: '  My Voice  ', description: 'd' }, prefix: 'x' }))).toEqual({ name: 'My Voice', description: 'd' })
    expect(readHarnessPersonaMeta(write('no-desc.json', { meta: { name: 'N' }, prefix: 'x' }))).toEqual({ name: 'N', description: '' })
    expect(readHarnessPersonaMeta(write('no-meta.json', { prefix: 'x' }))).toBeNull()
    expect(readHarnessPersonaMeta(write('blank-name.json', { meta: { name: '   ', description: 'd' }, prefix: 'x' }))).toBeNull()
    expect(readHarnessPersonaMeta(write('broken.json', '{ nope'))).toBeNull()
    expect(readHarnessPersonaMeta(path.join(tmp, 'gone.json'))).toBeNull()
    // A rules file has a readable meta too - the reader is format-agnostic, the
    // CALLER decides which reader a given kind deserves.
    expect(readHarnessPersonaMeta(write('rules.json', { meta: { name: 'R', description: 'd' }, rules: [] }))).toEqual({ name: 'R', description: 'd' })
  })

  it('classifyHarnessPersonalityFile names what a file IS, and survives every failure', () => {    expect(classifyHarnessPersonalityFile(write('p.json', { prefix: 'Voice.' }))).toBe('persona')
    expect(classifyHarnessPersonalityFile(write('s.json', { suffix: 'Tail.' }))).toBe('persona')
    expect(classifyHarnessPersonalityFile(write('r.json', { rules: [] }))).toBe('rules')
    expect(classifyHarnessPersonalityFile(write('neither.json', { meta: { name: 'M' }, verboseness: 3 }))).toBe('invalid')
    expect(classifyHarnessPersonalityFile(write('garbage.json', '{ nope'))).toBe('invalid')
    expect(classifyHarnessPersonalityFile(path.join(tmp, 'does-not-exist.json'))).toBe('invalid')
  })
})

describe('harness personality resolver (portable name vs file)', () => {
  let tmp: string
  beforeEach(() => {
    tmp = mkdtempSync(path.join(tmpdir(), 'vllmc-hvoices-'))
  })
  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true })
  })
  const write = (name: string, value: unknown): string => {
    const file = path.join(tmp, name)
    writeFileSync(file, JSON.stringify(value), 'utf8')
    return file
  }

  it('Default - no name, no file - resolves to nothing, so dsh ships its own prompt untouched', () => {
    expect(resolveHarnessPersonality({ personality: '', personalityFile: '' }, BUNDLED_DIR)).toBeUndefined()
  })

  it('every shipped voice NAME resolves to this install\'s file as a native persona, tagged as the preset', () => {
    for (const p of HARNESS_VOICE_PRESETS) {
      const r = resolveHarnessPersonality({ personality: p.name, personalityFile: '' }, BUNDLED_DIR)
      expect(r?.preset).toBe(p.name)
      expect(r?.kind).toBe('persona')
      expect(r?.persona?.prefix?.trim().length).toBeGreaterThan(0)
      expect(r && existsSync(r.sourcePath)).toBe(true)
    }
    expect(findHarnessVoicePreset('  Spartan ')).toBeDefined()
    expect(findHarnessVoicePreset('')).toBeUndefined()
  })

  it('the NAME alone survives an alternate extension root - copied install dir, no stored install path', () => {
    const altRoot = path.join(tmp, 'extension-9.9.9')
    const altDir = harnessBundledPersonalitiesDir(altRoot)
    mkdirSync(altDir, { recursive: true })
    cpSync(BUNDLED_DIR, altDir, { recursive: true })
    const r = resolveHarnessPersonality({ personality: 'Spartan', personalityFile: '' }, altDir)
    expect(r?.preset).toBe('Spartan')
    expect(r!.sourcePath).toBe(path.join(altDir, 'spartan.json'))
  })

  it('the preset name wins when both references are present', () => {
    const file = write('mine.json', { prefix: 'My own voice.' })
    const r = resolveHarnessPersonality({ personality: 'Spartan', personalityFile: file }, BUNDLED_DIR)
    expect(r?.preset).toBe('Spartan')
    expect(r?.sourcePath).not.toBe(file)
  })

  it('an unknown name or a voice missing from a broken install degrades to the file reference with a named log', () => {
    const file = write('mine.json', { prefix: 'My own voice.' })
    const logs: string[] = []
    const unknown = resolveHarnessPersonality({ personality: 'Shakespearean Bard', personalityFile: file }, BUNDLED_DIR, { onLog: (m) => logs.push(m) })
    expect(unknown).toEqual({ kind: 'persona', sourcePath: file, persona: { prefix: 'My own voice.' } })
    const brokenInstall = resolveHarnessPersonality({ personality: 'Spartan', personalityFile: file }, path.join(tmp, 'nothing-here'), { onLog: (m) => logs.push(m) })
    expect(brokenInstall?.sourcePath).toBe(file)
    expect(logs.some((m) => m.includes('Shakespearean Bard'))).toBe(true)
    expect(logs.some((m) => m.includes('Spartan'))).toBe(true)
  })

  it('a user persona template is a native persona; a legacy rules file stays the wire-side layer', () => {
    const personaFile = write('voice.json', { meta: { name: 'V', description: 'd' }, prefix: 'Terse. {{provider}}.', replaceIdentity: false })
    const persona = resolveHarnessPersonality({ personality: '', personalityFile: personaFile }, BUNDLED_DIR)
    expect(persona).toEqual({ kind: 'persona', sourcePath: personaFile, persona: { prefix: 'Terse. {{provider}}.' } })

    const rulesFile = write('rules.json', { meta: { name: 'Surgery', description: 'd' }, rules: [{ ruleName: 'r', find: IDENTITY, replace: 'Something else.' }] })
    expect(resolveHarnessPersonality({ personality: '', personalityFile: rulesFile }, BUNDLED_DIR)).toEqual({ kind: 'rules', sourcePath: rulesFile })
  })

  it('a broken persona file and a file that is neither kind both fail closed with a named log', () => {
    const logs: string[] = []
    const broken = write('broken.json', { prefix: 'Powered by {{cwd}}.' })
    expect(resolveHarnessPersonality({ personality: '', personalityFile: broken }, BUNDLED_DIR, { onLog: (m) => logs.push(m) })).toBeUndefined()
    const neither = write('neither.json', { meta: { name: 'M', description: 'd' } })
    expect(resolveHarnessPersonality({ personality: '', personalityFile: neither }, BUNDLED_DIR, { onLog: (m) => logs.push(m) })).toBeUndefined()
    expect(logs.some((m) => m.includes(broken) && m.includes('{{cwd}}'))).toBe(true)
    expect(logs.some((m) => m.includes(neither))).toBe(true)
  })

  it('file-only keeps the existing semantics: relative paths route through the caller adapter, a missing file resolves to nothing', () => {
    const abs = write('mine.json', { prefix: 'My own voice.' })
    const r = resolveHarnessPersonality({ personality: '', personalityFile: 'mine.json' }, BUNDLED_DIR, { resolveRelativePath: (f) => path.join(tmp, f) })
    expect(r?.sourcePath).toBe(abs)
    expect(resolveHarnessPersonality({ personality: '', personalityFile: 'gone.json' }, BUNDLED_DIR, { resolveRelativePath: (f) => path.join(tmp, f) })).toBeUndefined()
  })
})
