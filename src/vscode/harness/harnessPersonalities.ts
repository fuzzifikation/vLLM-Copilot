/**
 * The FOUR voice presets the extension ships for the DeepSeek Harness, and the
 * whole name-vs-file resolution policy for the harness's session personality.
 *
 * Kept strictly separate from Copilot's personality store (the core store and
 * the seeded global `personalities/` folder): these files live in the
 * extension's OWN `harness-personalities/` directory, are never seeded, never
 * merged into the user's folder, and carry no includes.
 *
 * A voice is now a NATIVE PERSONA TEMPLATE, not a find/replace rule file:
 * `{ meta, prefix, suffix?, replaceIdentity? }`. `dsh/plugin/persona.js` hooks
 * dsh's `system-prompt/assemble` waterfall and writes into the persona slots of
 * `@deepseek-ai/dsh-system-prompt` itself - `deployment:persona-prefix` /
 * `deployment:persona-suffix`, dropping `harness:identity` when
 * `replaceIdentity: true`. Hooking the waterfall INSIDE dsh is precisely why a
 * `github-copilot` session gets the voice too: those requests never travel our
 * transport at all, so the old wire-side substitution could not reach them,
 * while every provider in dsh assembles its prompt through this waterfall.
 * The wire-side find/replace layer
 * still exists (see `personalityFile` in `adapter.js`) but it is dormant by
 * default and belongs to users who deliberately do prompt surgery with rule
 * JSON; a voice preset is never such a file again.
 *
 * `prefix`/`suffix` follow dsh's own interpolation rules: `{{model}}` and
 * `{{provider}}` are the only substitutions, and dsh THROWS on any other
 * complete `{{...}}` reference while assembling the prompt - so a typo fails the
 * user's turn instead of quietly reaching the model as braces. That is why this
 * module refuses such a template at pick time and at load.
 * `replaceIdentity: true` makes dsh drop its own identity sentence instead of
 * shipping it above the voice, which is how a roast voice replaces who the agent
 * thinks it is rather than decorating it.
 *
 * The user's choice is stored as the portable preset NAME
 * (`vllm-copilot.harness.personality`), NEVER as a path into this
 * (version-stamped) extension install dir; resolution maps the NAME to this
 * install's bundled file on every load, so a selection survives upgrades and
 * other machines the same way Copilot's name references do - with its own
 * directory, its own whitelist, and zero contact with the other interface.
 */
import * as fs from 'fs'
import * as path from 'path'

/** Extension-root directory holding the bundled harness voice presets. */
export const HARNESS_BUNDLED_PERSONALITIES_DIRNAME = 'harness-personalities'

export interface HarnessVoicePreset {
  /** Portable setting value - the exact string stored in `vllm-copilot.harness.personality`. */
  name: string
  /** File name inside the bundled dir. */
  file: string
  /** Picker description: the exact sentence a restrained voice appends, or a one-line gloss of the block a roast voice substitutes. */
  style: string
}

/**
 * Curated picker order; the package.json enum must carry exactly these names.
 * The two restrained voices append their sentence under the identity sentence;
 * the two roast voices replace it (their `style` is a gloss, not prompt text).
 */
export const HARNESS_VOICE_PRESETS: readonly HarnessVoicePreset[] = [
  { name: 'Supportive Mentor', file: 'supportive-mentor.json', style: 'Be patient and encouraging; explain without patronizing.' },
  { name: 'Critical Senior Dev', file: 'critical-senior-dev.json', style: 'Blunt senior engineer, names the defect and the trade-off, no empty praise; replaces the identity line.' },
  { name: 'Sarcastic Robot', file: 'sarcastic-robot.json', style: 'Arrogant robot, dark humor, foul-mouthed about the code, never about the person; replaces the identity line.' },
  { name: 'Spartan', file: 'spartan.json', style: 'Be terse and concrete; omit filler.' },
]

/** The bundled voices dir inside a given extension install root. */
export function harnessBundledPersonalitiesDir(extensionFsPath: string): string {
  return path.join(extensionFsPath, HARNESS_BUNDLED_PERSONALITIES_DIRNAME)
}

/** Exact (trimmed) name lookup against the whitelist - nothing else can be a preset. */
export function findHarnessVoicePreset(name: string): HarnessVoicePreset | undefined {
  const want = (name || '').trim()
  return want ? HARNESS_VOICE_PRESETS.find((p) => p.name === want) : undefined
}

/**
 * A native persona for dsh's `dsh-system-prompt`: text prepended before /
 * appended after the prompt dsh builds itself. Field names and the
 * `{{variable}}` rules are the plugin's contract, not ours.
 */
export interface HarnessPersonaConfig {
  /** Text inserted before dsh's own system prompt. */
  prefix?: string
  /** Text inserted after dsh's own system prompt. */
  suffix?: string
  /** Drop dsh's built-in identity sentence instead of shipping it above the persona. */
  replaceIdentity?: boolean
}

/** The only `{{...}}` substitutions dsh's `dsh-system-prompt` performs. */
export const ALLOWED_PERSONA_VARIABLES: readonly string[] = ['model', 'provider']

const PERSONA_VARIABLE_NAME = /^[a-z][a-z0-9_]*$/

/**
 * Reject a template dsh itself would refuse to render. Its `interpolate()`
 * (verified in `@deepseek-ai/dsh-system-prompt/lib/index.js`) throws on a name
 * outside `/^[a-z][a-z0-9_]*$/`, on an unregistered variable, and on a variable
 * with no value - all while ASSEMBLING the prompt, so the user's turn dies
 * before a single model request, with an error nothing ties back to a JSON file
 * picked in a menu. Only a `{{` with no later `}}` is literal prose (a JSON
 * example in a persona says `{{` all by itself), and that stays legal here.
 * Refusing at pick time and at load is the difference between a message the user
 * can act on and a session that simply stops working.
 * @throws naming the offender and the two variables that do work.
 */
function validatePersonaTemplate(text: string, fieldName: string): void {
  let from = 0
  for (;;) {
    const open = text.indexOf('{{', from)
    if (open < 0) return
    const close = text.indexOf('}}', open + 2)
    if (close < 0) return // literal prose: dsh renders nothing, so nothing to reject
    const inner = text.slice(open + 2, close)
    const shown = text.slice(open, close + 2)
    if (!PERSONA_VARIABLE_NAME.test(inner)) {
      throw new Error(
        `${fieldName} contains "${shown}", which is not a {{variable}} reference. ` +
          `Write it outside braces, or use one of: ${ALLOWED_PERSONA_VARIABLES.map((v) => `{{${v}}}`).join(', ')}.`,
      )
    }
    if (!ALLOWED_PERSONA_VARIABLES.includes(inner)) {
      throw new Error(
        `${fieldName} uses unknown variable {{${inner}}}. Only ${ALLOWED_PERSONA_VARIABLES.map((v) => `{{${v}}}`).join(' and ')} are substituted.`,
      )
    }
    from = close + 2
  }
}

/**
 * Read and parse one personality file - ONCE, so a resolver that has to both
 * classify the file and load it does not touch the disk twice.
 * @throws when it is unreadable, not JSON, or not a JSON object.
 */
function readPersonalityObject(filePath: string): Record<string, unknown> {
  const raw: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'))
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('a harness personality file must be a JSON object with "prefix" and/or "suffix"')
  }
  return raw as Record<string, unknown>
}

/** What an already-parsed personality file IS, decided by its fields and never by its name. */
function classifyPersonalityObject(obj: Record<string, unknown>): 'persona' | 'rules' | 'invalid' {
  if (Array.isArray(obj.rules)) return 'rules'
  if (typeof obj.prefix === 'string' || typeof obj.suffix === 'string') return 'persona'
  return 'invalid'
}

/**
 * The native persona in an already-parsed object. `meta` (and any other key a
 * find/replace file carries) is deliberately NOT part of it: extra fields are
 * the loader's business, and a `rules` array means this is not a persona at all.
 * @throws with the reason this file is not a usable persona.
 */
function parsePersonaObject(obj: Record<string, unknown>): HarnessPersonaConfig {
  if (Array.isArray(obj.rules)) {
    throw new Error('this file holds find/replace rules, not a persona template')
  }
  for (const field of ['prefix', 'suffix'] as const) {
    const value = obj[field]
    if (value !== undefined && typeof value !== 'string') {
      throw new Error(`"${field}" must be a string when present (found ${value === null ? 'null' : typeof value})`)
    }
  }
  if (obj.replaceIdentity !== undefined && typeof obj.replaceIdentity !== 'boolean') {
    throw new Error('"replaceIdentity" must be a boolean when present')
  }
  const prefix = typeof obj.prefix === 'string' ? obj.prefix.trim() : ''
  const suffix = typeof obj.suffix === 'string' ? obj.suffix.trim() : ''
  const replaceIdentity = obj.replaceIdentity === true
  if (!prefix && !suffix) {
    throw new Error('a harness persona template needs a non-empty "prefix" and/or "suffix" - an empty persona changes nothing')
  }
  if (prefix) validatePersonaTemplate(prefix, 'prefix')
  if (suffix) validatePersonaTemplate(suffix, 'suffix')
  return {
    ...(prefix ? { prefix } : {}),
    ...(suffix ? { suffix } : {}),
    ...(replaceIdentity ? { replaceIdentity: true } : {}),
  }
}

/** The native persona template a file holds. @throws with the reason it is not one. */
export function loadHarnessPersona(filePath: string): HarnessPersonaConfig {
  return parsePersonaObject(readPersonalityObject(filePath))
}

/**
 * What a JSON file on disk IS: a native persona template, a legacy find/replace
 * rules file, or neither. Every fs and parse failure is `'invalid'` - this
 * function is a probe for the picker, not a loader, so it has no error channel.
 */
export function classifyHarnessPersonalityFile(filePath: string): 'persona' | 'rules' | 'invalid' {
  try {
    return classifyPersonalityObject(readPersonalityObject(filePath))
  } catch {
    return 'invalid'
  }
}

/**
 * The label a persona file gives itself: its own `meta.name` (+ description).
 * This exists because the CORE meta reader belongs to the find/replace format -
 * `readPersonalityFile` refuses an object with no `rules` array - so
 * `loadPersonalityMeta` answers null for every persona template, and both the
 * personality picker and the settings webview would show a bare file path where
 * the user wrote a name.
 *
 * Never throws: a persona the picker cannot label is still a row it must show.
 */
export function readHarnessPersonaMeta(filePath: string): { name: string; description: string } | null {
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as { meta?: { name?: unknown; description?: unknown } }
    const name = raw?.meta?.name
    if (typeof name !== 'string' || !name.trim()) return null
    const description = raw?.meta?.description
    return { name: name.trim(), description: typeof description === 'string' ? description : '' }
  } catch {
    return null
  }
}

export interface ResolvedHarnessPersonality {
  /** `'persona'` = native dsh persona (every provider); `'rules'` = the dormant wire-side layer. */
  kind: 'persona' | 'rules'
  /** Absolute path to load on THIS machine. */
  sourcePath: string
  /** Set when the resolved file is a shipped voice preset. */
  preset?: string
  /** Populated when kind === 'persona'. */
  persona?: HarnessPersonaConfig
}

/**
 * Resolve the harness session personality - the ENTIRE name-vs-file policy in
 * one pure function, over an explicit bundled dir (never a hidden install
 * probe). The preset NAME wins when both references are set; an unknown name
 * or a broken install (bundled file missing) degrades to the FILE reference
 * with a named log; nothing set resolves to nothing = Default, the upstream
 * prompt untouched. A file reference keeps its existing semantics: relative
 * resolution and the existence check are supplied by the caller, exactly as
 * before this module existed - only its classification is new, so a persona
 * template and a rules file each go down their own honest path.
 */
export function resolveHarnessPersonality(
  settings: { personality: string; personalityFile: string },
  bundledDir: string,
  options?: { resolveRelativePath?: (file: string) => string; onLog?: (message: string) => void },
): ResolvedHarnessPersonality | undefined {
  const onLog = options?.onLog
  const name = (settings.personality || '').trim()
  if (name) {
    const preset = findHarnessVoicePreset(name)
    if (preset) {
      const file = path.join(bundledDir, preset.file)
      if (fs.existsSync(file)) {
        try {
          return { kind: 'persona', sourcePath: file, preset: preset.name, persona: loadHarnessPersona(file) }
        } catch (err) {
          onLog?.(`harness voice "${preset.name}" failed to load (${err instanceof Error ? err.message : String(err)}); the file reference decides`)
        }
      } else {
        onLog?.(`harness voice "${preset.name}" is a shipped preset, but this install has no ${preset.file}; the file reference decides`)
      }
    } else {
      onLog?.(`harness personality "${name}" does not name a shipped voice preset; the file reference decides`)
    }
  }
  const file = (settings.personalityFile || '').trim()
  if (!file) return undefined
  const abs = (options?.resolveRelativePath ?? ((f: string) => f))(file)
  if (!fs.existsSync(abs)) return undefined
  // ONE read, one parse, two decisions: the very object that says what the file
  // IS becomes the persona it holds, instead of touching the disk again.
  let obj: Record<string, unknown>
  try {
    obj = readPersonalityObject(abs)
  } catch (err) {
    onLog?.(`harness personality file "${abs}" could not be read (${err instanceof Error ? err.message : String(err)}); the harness runs the upstream prompt`)
    return undefined
  }
  const kind = classifyPersonalityObject(obj)
  if (kind === 'rules') return { kind: 'rules', sourcePath: abs }
  if (kind !== 'persona') {
    onLog?.(`harness personality file "${abs}" is neither a persona template nor a find/replace rules file; the harness runs the upstream prompt`)
    return undefined
  }
  try {
    return { kind: 'persona', sourcePath: abs, persona: parsePersonaObject(obj) }
  } catch (err) {
    onLog?.(`harness persona file "${abs}" failed to load (${err instanceof Error ? err.message : String(err)}); the harness runs the upstream prompt`)
    return undefined
  }
}
