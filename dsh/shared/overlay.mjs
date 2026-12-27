/**
 * Single source of truth for the bridge's dsh overlay. Consumed by
 * `scripts/harness/generate-overlay.mjs` (CLI, plain node, no build) and by
 * the extension at runtime (dynamic import off `context.extensionPath`). Both
 * must agree on which rows are privacy rows and how the default-model row is
 * rewritten, so there is exactly one copy of that list, here.
 *
 * Input is `dsh --dump-default-config` output from `bridge.ts` (or a fresh
 * profile's `--dump-config` in the CLI rails). Every emitted row id is checked
 * against the composed tree: dsh's semver is decorative, so a vanished or
 * renamed row must fail loudly rather than compose a profile that quietly keeps
 * phoning home or points at the wrong provider.
 *
 * Patch semantics (certified against 0.2.0-rc.2): an override entry replaces
 * the WHOLE `config` of the targeted row. Restating `agent-default-model`
 * therefore has to carry every key it already had, not just provider+model, or
 * a future key added upstream would be silently dropped from the composed tree.
 * One key is deliberately NOT carried blind: `reasoningEffort` names a thinking
 * mode of the model the row names, and this generator is about to name its own,
 * so that level is restated only when the model now aimed at offers it (see
 * `restateDefaultModelEffort`).
 */

/**
 * Rows that reach a DeepSeek service or export telemetry. Each maps to a package
 * that either names a `deepseek.com` endpoint in its shipped code or asks the
 * `deepseekAuth` credential service to open one, which is the derivation that
 * matters: `dsh-speech-to-text-deepseek` and `dsh-text-to-speech-deepseek` carry
 * no URL string of their own and would pass a host scan as local.
 * Re-derived against the 0.3.0-rc.4 packages on 2026-12-19, and against the
 * 0.2.0-rc.2 packages before that.
 *
 * Voice input and read-aloud are absent on purpose. They arrive only through the
 * optional `dsh-experimental-voice-input-bundle` and `dsh-read-aloud-bundle`,
 * which a profile has to install, and no row exists to disable until someone
 * installs one. Upstream defaults that bundle's recognizer to its cloud service,
 * so a user who installs it chose the network; forcing a local recognizer from
 * our overlay would be a guard over a row we do not mount.
 *
 * `otel` and `credentials` stay enabled on purpose: the first is the SDK the
 * exporters plug into (no exporter, no egress, and disabling it breaks rows
 * that inject it), the second is `dsh-credentials-local`, a local store.
 */
export const PRIVACY_ROWS = [
  'deepseek-account', // dsh-deepseek-account: account/login platform endpoints
  'deepseek-auth', // dsh-deepseek-auth (0.3 base row): the credential door every row below asks to open
  'llm-deepseek', // api-key-backed DeepSeek provider: must not be reachable at all
  'llm-deepseek-account', // same provider, account-bound
  'session-log-deepseek', // session transcripts to DeepSeek
  'plugin-package-inventory-deepseek', // installed-plugin inventory to DeepSeek
  'web-search-deepseek', // web search queries to DeepSeek
  'web-deepseek-api', // the Search/Fetch API rows: api.deepseek.com/v1/tools, inert only while no DeepSeek key exists
  'session-telemetry-otel', // OTLP session telemetry exporter
  'desktop-product-telemetry', // OTLP product telemetry (present only in web/desktop compositions)
  'deepseek-chat-import', // dsh-deepseek-chat-import (0.3 web row): imports chats from the DeepSeek app
]

/**
 * Rows that exist only to serve a disabled feature. Disabling the service rows
 * above without these leaves the composition warning `pending (waiting for
 * service: deepseekAccount)` on every boot, or strands a browser client whose
 * declared inject is disabled, which the Plugins page reports as a sync
 * failure. Disabling the dependents composes the tree clean. Verified against
 * the 0.3.0-rc.4 web composition. Connector accounts are unrelated and stay
 * enabled. A row a release removed is reported as `drift`, not carried here
 * as a wish.
 */
export const DEPENDENT_ROWS = [
  'ui-settings-account',
  // Its client declares ui-settings-account in `inject`; leaving this host row
  // enabled strands the browser module as "waiting for activation" and makes
  // the Plugins page report a sync failure. Connector accounts are separate.
  'ui-account-notifications',
]

export const DEFAULT_MODEL_ROW = 'agent-default-model'

/**
 * The thinking level the default-model row pins, at exactly the row config's
 * indent (a deeper one belongs to a nested map and stays verbatim, like the
 * row's provider/model keys).
 */
const DEFAULT_EFFORT_KEY_LINE = /^ {4}['"]?reasoningEffort['"]?[ \t]*:[ \t]*(.*)$/

/**
 * Read one plain YAML scalar (`off`, "off", 'off'), or nothing at all. Anything
 * structured, folded, anchored, commented, or otherwise unverifiable returns
 * undefined, because the caller's fallback is to keep the line verbatim rather
 * than guess at a shape it cannot rewrite.
 * @param raw {string} the text after the colon
 * @returns {string|undefined} the scalar's value, or undefined when unreadable
 */
function yamlScalar(raw) {
  const text = String(raw ?? '').trim()
  if (text === '' || '#&*|>{['.includes(text[0])) return undefined
  const quote = text[0]
  if (quote === '"' || quote === "'") {
    if (text.length < 2 || text[text.length - 1] !== quote) return undefined
    if (quote === "'") {
      const inner = text.slice(1, -1)
      return inner.includes("'") ? undefined : inner
    }
    try {
      const parsed = JSON.parse(text)
      return typeof parsed === 'string' ? parsed : undefined
    } catch {
      return undefined
    }
  }
  // A trailing ` #` comment may or may not belong to the value; unreadable.
  return /[ \t]#/.test(text) ? undefined : text
}

/**
 * Decide what the restated default-model row says about the thinking level.
 *
 * `reasoningEffort` is the only key in that row that belongs to a MODEL rather
 * than to the route, and the dump carries whatever the user last picked for
 * whatever model the harness aimed at then - a Copilot model's `high`, a
 * DeepSeek level, or a mode of this very model since renamed in Model Settings.
 * The bridge re-aims provider and model every prepare, so carrying that name
 * across restates a level the newly named model may not offer; dsh then starts
 * the next new session with a thinking mode its own picker will not list, and
 * the first message dies with `does not support reasoning effort "high"` until
 * the user hand-picks one. So a level survives only when the target model
 * actually offers it; otherwise the key is dropped and dsh falls back to the
 * level the adapter publishes as that model's default.
 * @param carried {string[]} the row's config lines, verbatim
 * @param efforts {string[]|undefined} level ids the target model offers; absent
 *   means unknown, which certifies nothing, so no level is restated
 * @returns {{ lines: string[], effort: string|undefined, dropped: string|undefined }}
 *   the lines to carry, the level to restate, and the level removed
 */
function restateDefaultModelEffort(carried, efforts) {
  const lines = []
  const seen = []
  for (let i = 0; i < carried.length; i++) {
    const match = carried[i].match(DEFAULT_EFFORT_KEY_LINE)
    if (!match) {
      lines.push(carried[i])
      continue
    }
    // The key owns every more-indented line under it (a folded scalar, a
    // sequence): dropping the key alone would orphan them into broken YAML.
    let end = i + 1
    while (end < carried.length && /^ {5,}\S/.test(carried[end])) end++
    const value = yamlScalar(match[1])
    if (value === undefined) {
      // A value this file cannot read (a flow map, an anchor, a trailing comment)
      // is also a value it must not rewrite: carry the key and its continuation
      // lines verbatim and certify nothing, which reports no level and drops none.
      for (; i < end; i++) lines.push(carried[i])
      i--
      continue
    }
    // An empty string IS a readable value (and a broken one: dsh would name it
    // as a level), so it goes without a word. Only a real level name is reported.
    if (value !== '') seen.push(value)
    i = end - 1 // drop the key line and its continuation
  }
  // A duplicated key is last-one-wins for every YAML loader, so certify the last.
  const last = seen.length ? seen[seen.length - 1] : undefined
  const effort = last !== undefined && Array.isArray(efforts) && efforts.includes(last) ? last : undefined
  return { lines, effort, ...((last !== undefined && effort === undefined) ? { dropped: last } : {}) }
}

/**
 * The Preview Notice row and the acknowledgement the client renders against.
 * Upstream gates the notice on `ui-settings-general.welcomeNoticeVersion`
 * equalling `WELCOME_NOTICE_VERSION` exactly (certified in
 * `@deepseek-ai/dsh-client-ui-settings-models/lib/client.js`, welcome-store),
 * and its Continue button persists through a settings path that never sticks
 * in a no-account profile: the ack has failed silently in every bridge
 * composition since the first boot (the owner has seen "The acknowledgement
 * could not be saved" for as long as this extension exists). The row config
 * is a legitimate patch target, so the bridge states the acknowledgement the
 * owner ruled to give: the notice stops rendering instead of nagging behind a
 * button that cannot work. Re-verified `'2026-09-28.1'` in `0.3.0-rc.4` and again
 * in `0.4.0-rc.1` (`dsh-client-ui-settings-models/lib/client.js`, unchanged
 * bytes). Bump or drop this row whenever a pin bump updates or fixes that notice
 * constant.
 */
export const WELCOME_NOTICE_ROW = 'ui-settings-general'
export const WELCOME_NOTICE_ACK_FIELD = 'welcomeNoticeVersion'
export const WELCOME_NOTICE_ACK_VERSION = '2026-09-28.1'

/**
 * The auxiliary model's candidate list, emptied. Since dsh 0.4.0 the shared
 * `auxiliary-model` row resolves `model: automatic` by walking `candidates` in
 * order, and upstream's shipped default names `deepseek-account/deepseek-flash`
 * and `deepseek-official/deepseek-flash`. Both providers are impossible in this
 * composition, by our own hand: `deepseek-official` is registered by
 * `@deepseek-ai/dsh-llm-deepseek-api-key` (the `llm-deepseek` row) and
 * `deepseek-account` by its account-bound sibling (the `llm-deepseek-account`
 * row), and `PRIVACY_ROWS` forces both off on every prepare, so no user of this
 * profile can ever make them resolvable. Leaving the default in place therefore
 * shows a Settings field holding a value that can never be true, and a user who
 * picks one of those pairs explicitly gets a dead route, because an explicit
 * pair has no fallback (only `automatic` falls back, and it falls back to the
 * primary model when no candidate exists). An empty list states the truth: this
 * composition has no auxiliary candidate, so every auxiliary task follows the
 * conversation's model, which is exactly where its content already lives. It
 * removes an impossibility rather than substituting a preference: `model` stays
 * `automatic` and the four `auxiliary-model-<task>` rows are left alone.
 * Restating the row replaces its whole config, so the emit carries the dumped
 * keys verbatim and owns only `model` and `candidates`.
 */
export const AUXILIARY_MODEL_ROW = 'auxiliary-model'

/**
 * Agent presets that get the bridge's editor tool surface as an extra child
 * plugin. The child is OUR OWN `dsh-adapter-vllmc/editor-tools`: it reads the
 * editor phonebook ($DSH_HOME/vllmc/editors), lists the tools the reachable VS
 * Code window offers, and republishes them in dsh's `tools` service, resolving
 * the target window again on every call from the calling session's working
 * directory. Mounting as a preset child is not optional: the `tools` service
 * exists only inside preset child fibers (verified on 0.2.0-rc.2: a
 * profile-root module can never see it), the same way the composed tree mounts
 * `dsh-plugin-manager/tools` under `preset-standard`. Restating the row
 * replaces its WHOLE config, so the emit carries the dumped config verbatim
 * and splices one child entry in right after `plugins:`.
 *
 * The mount carries NO url and NO bearer token, and that is the point: the
 * previous shape burned one window's loopback address and token into this file,
 * so the window that prepared last owned every other window's editor. An
 * address that rotates with the window belongs in the phonebook, not in a
 * profile a running harness reloads.
 *
 * Upstream ships five presets and this list holds four; `preset-minimal` is the
 * one left out. The shipped `agent-preset-registry` row defaults sessions to
 * `standard`, so the other ids are modes a user picks, each with its own reason
 * to carry the mount: `preset-ptc` earns its entry from a live incident on
 * 2026-11-07, where a GUI session on that preset saw zero editor tools while the
 * overlay logged a successful mount on its one preset; `preset-cordis` authors
 * presets and must be able to test the editor surface it composes; `preset-chat`
 * arrives with 0.3.0 and is the ordinary conversation mode, so its users get the
 * same editor surface as everyone else, and upstream's declaration of it limits
 * the model's tools to search and fetch, which is their choice about what the
 * model may call and does not remove what our children mount.
 *
 * Leaving `preset-minimal` out is a placement choice, not a safety property:
 * that preset is not read-only. Its filesystem tool has read, write and edit
 * off, but it mounts a persistent shell, bash off Windows and pwsh on it, so
 * commands run there and our mount would offer an editor surface, not execution
 * the mode already lacks. Whether that mode should carry the surface is an open
 * call, and adding the id is one line. Absent rows skip gracefully, so a
 * composition without the web-app presets is unaffected.
 */
export const TOOL_PRESET_ROWS = ['preset-standard', 'preset-ptc', 'preset-cordis', 'preset-chat']

/** The preset child ids spliced into each row above. Double as dedupe needles. */
export const EDITOR_TOOLS_CHILD_ID = 'vllmc-editor-tools'
export const COPILOT_INSTRUCTIONS_CHILD_ID = 'vllmc-copilot-instructions'

const MANAGED_PRESET_CHILD_IDS = new Set([
  EDITOR_TOOLS_CHILD_ID,
  COPILOT_INSTRUCTIONS_CHILD_ID,
])

/** Preset child row mounting our own phonebook-routed editor tool surface. */
export function editorToolsChildLines() {
  return [
    `      - id: ${EDITOR_TOOLS_CHILD_ID}`,
    "        name: 'dsh-adapter-vllmc/editor-tools'",
  ]
}

/** Preset child row mounting the repository Copilot instruction loader. */
export function copilotInstructionsChildLines() {
  return [
    `      - id: ${COPILOT_INSTRUCTIONS_CHILD_ID}`,
    "        name: 'dsh-adapter-vllmc/copilot-instructions'",
  ]
}

/**
 * Remove every bridge-managed preset child (`vllmc-editor-tools` and
 * `vllmc-copilot-instructions`) from a preset's config lines, so the mounts
 * can be restated fresh. Necessary because the generated rows feed the dump
 * through the profile patch layer: a previous mount travels back verbatim.
 */
export function stripManagedChildLines(cfgLines) {
  const out = []
  for (let i = 0; i < cfgLines.length; i++) {
    const m = cfgLines[i].match(/^(\s*)- id: '?([\w.@-]+)'?\s*$/)
    if (!m || !MANAGED_PRESET_CHILD_IDS.has(m[2])) {
      out.push(cfgLines[i])
      continue
    }
    const indent = m[1].length
    while (++i < cfgLines.length) {
      const line = cfgLines[i]
      if (line.trim() === '') continue
      if (line.match(/^\s*/)[0].length > indent) continue
      i-- // a sibling or a dedent: it survives; this loop ate only the child
      break
    }
  }
  return out
}

/**
 * Drop preset child entries whose `name:` names a package nothing installs.
 *
 * This guards against a preset child whose package is absent from the current
 * runtime (either from a caller passing a `--dump-config` capture that echoed a
 * previous mount, or from a bundle layer naming an uninstalled package). That
 * is not cosmetic: dsh 0.3 validates every preset child at session creation, so
 * one dead name (`tool-office`, removed in 0.3 in favour of `office-kit`) makes
 * every New Session die with `agent-preset/invalid: ... never started` while
 * the harness itself boots happily. The measured incident, 2026-12-19.
 *
 * Conservative by construction: only an entry with a readable scalar `name:`
 * that `isInstalled` rejects is dropped. Id-only overrides (they name a child
 * that exists), virtual group nodes (`cordis:group`, no package at all) and
 * any scalar this parser cannot read all survive verbatim.
 *
 * @param cfgLines one preset row's config lines, as carried by the mount
 * @param isInstalled full package name -> whether the runtime or the profile tree holds it
 * @returns {{lines: string[], dropped: Array<{id: string, name: string}>}}
 */
export function dropUnresolvableChildLines(cfgLines, isInstalled) {
  const out = []
  const dropped = []
  for (let i = 0; i < cfgLines.length; i++) {
    const m = cfgLines[i].match(/^(\s*)- id: '?(\w[\w.@-]*)'?\s*$/)
    if (!m) {
      out.push(cfgLines[i])
      continue
    }
    const indent = m[1].length
    let end = i + 1
    for (; end < cfgLines.length; end++) {
      const line = cfgLines[end]
      if (line.trim() === '') continue
      if (line.match(/^\s*/)[0].length > indent) continue
      break
    }
    const block = cfgLines.slice(i, end)
    const nameLine = block.slice(1).find((l) => /^\s+name:\s*\S/.test(l))
    const name = nameLine === undefined ? undefined : yamlScalar(nameLine.match(/^\s*name:\s*(\S.*)$/)[1])
    if (name !== undefined && !name.includes(':') && !isInstalled(name)) {
      dropped.push({ id: m[2], name })
      i = end - 1
      continue
    }
    out.push(...block)
    i = end - 1
  }
  return { lines: out, dropped }
}

/** The identity a preset persona gets when it claims the assistant IS DeepSeek. */
const HONEST_PRESET_PERSONA = 'You are a helpful assistant powered by the {{model}} model.'

/**
 * Persona config keys a sanitised preset keeps verbatim: switches, never prompt
 * text. Keep this list short and named — every entry is a promise that we know
 * what the key does and that it cannot carry an identity claim.
 */
const PERSONA_CARRY_KEYS = ['includeRuntimeContext']

/**
 * An assistant's own identity claim, not a sentence that happens to contain the
 * brand. `preset-cordis` legitimately says the user is customizing DeepSeek Harness,
 * which is the name of the application this product runs; rewriting that would be
 * editing upstream's prose about a fact. What cannot ship here is a persona that
 * tells the model it IS DeepSeek: `preset-chat` says so in as many words, and no
 * user of ours has a DeepSeek account or a DeepSeek model.
 *
 * The Chinese half is measured, in the shipped `preset-chat`. The English half is
 * that same sentence in another language, and it is there because a missed claim is
 * silent while a false rewrite of a persona we are already restating is not.
 */
const ASSISTANT_IS_DEEPSEEK =
  /深度求索|助手\s*[为是]\s*DeepSeek|(?:I am|this assistant is|the assistant is|created by|developed by|made by|built by)\s+DeepSeek/i

/**
 * Restate a preset's `persona` child so the emitted composition never ships two
 * things it cannot stand behind. dsh's `preset-chat` sets the prefix
 * `该助手为DeepSeek，由深度求索公司创造。` together with `complete: true`, and
 * `@deepseek-ai/dsh-persona` documents `complete` as "make the prefix the complete
 * system prompt, suppressing the suffix and every other section": in a Chat session
 * that one sentence replaces our persona row, the instruction law and every tool
 * description. Both halves are disqualifying here. The harness runs the user's own
 * models with no DeepSeek account, so no session of ours may claim otherwise; and a
 * session whose system prompt is one line is a session where the editor tools we
 * mounted and the repository law we inject were never announced. So a prefix that
 * identifies the assistant as DeepSeek becomes the sentence the `chat` preset can
 * stand behind, and `complete` never survives into our profiles. A persona child
 * with neither trait is carried verbatim, which is what `standard`, `ptc` and
 * `cordis` get: their "coding agent powered by the {{model}} model" is true here.
 */
export function sanitizePresetPersonaLines(cfgLines) {
  const out = []
  for (let i = 0; i < cfgLines.length; i++) {
    const m = cfgLines[i].match(/^(\s*)- id: '?persona'?\s*$/)
    if (!m) {
      out.push(cfgLines[i])
      continue
    }
    out.push(cfgLines[i])
    const childIndent = m[1].length
    let j = i + 1
    for (; j < cfgLines.length; j++) {
      const line = cfgLines[j]
      if (line.trim() === '') continue
      if (line.match(/^\s*/)[0].length <= childIndent) break
    }
    const block = cfgLines.slice(i + 1, j)
    const cAt = block.findIndex((l) => /^\s*config:\s*$/.test(l))
    if (cAt === -1) {
      out.push(...block)
      i = j - 1
      continue
    }
    const configIndent = block[cAt].match(/^\s*/)[0].length
    let k = cAt + 1
    for (; k < block.length; k++) {
      const line = block[k]
      if (line.trim() === '') continue
      if (line.match(/^\s*/)[0].length <= configIndent) break
    }
    const body = block.slice(cAt + 1, k)
    // One replacement rather than a line edit: the claim can sit in a folded
    // block scalar, and `complete: true` exists to serve that claim — it makes
    // the persona the whole system prompt, which is how a preset declares the
    // assistant to be DeepSeek and forbids everything else. The `prefix` swap
    // alone is not enough, because 0.2 and 0.3 also shipped a persona with
    // `complete: true` WITHOUT any claim: the flag on its own is the bug, so
    // both directions strip it and let dsh's own sections back in.
    //
    // What is NOT prompt text survives the swap, because it is a switch and not
    // a claim, and dropping it quietly undoes an upstream decision: 0.3's Chat
    // preset pairs `complete: true` with `includeRuntimeContext: false`, and
    // that second key is the only thing calling
    // `systemPrompt.suppressRuntimeContext()` — which is what keeps the
    // working-directory line out of a Chat session, and the vendor's
    // v0.3.0-rc.2 `chat-tools` guide says to keep it out. A key
    // `PERSONA_CARRY_KEYS` does not name is dropped with the body on purpose:
    // the next `complete`-class landmine must not earn a free pass by sitting
    // in the same block.
    const claim = ASSISTANT_IS_DEEPSEEK.test(body.join('\n'))
    const carried = body.filter((l) => PERSONA_CARRY_KEYS.some((key) => l.trimStart().startsWith(`${key}:`)))
    const restated = claim
      ? [`${' '.repeat(configIndent + 2)}prefix: ${HONEST_PRESET_PERSONA}`, ...carried]
      : body.filter((l) => !/^\s*complete:\s*['"]?true['"]?\s*$/i.test(l))
    out.push(...block.slice(0, cAt), block[cAt], ...restated, ...block.slice(k))
    i = j - 1
  }
  return out
}

/**
 * Top-level row ids only: rows live at column 0 in a dump, and a nested
 * `- id:` (a preset child named like a row) must never convince the generator
 * that a privacy row exists. A false positive there skips the row's disable
 * line and phones home with a smile.
 */
export function rowIds(dumpText) {
  const ids = new Set()
  for (const line of dumpText.split(/\r?\n/)) {
    const m = line.match(/^- id:\s*'?([\w.@/-]+)'?\s*$/)
    if (m) ids.add(m[1])
  }
  return ids
}

/**
 * The literal `config:` block lines belonging to a top-level `- id:` row, minus
 * the leading `config:` line. Indentation travels verbatim - children are
 * recognised at four spaces and re-emitted exactly as they came - so scalars,
 * nested maps, and `!!js` tags survive a regenerate unchanged. Empty when the
 * row has no config or is absent.
 */
export function rowConfigLines(dumpText, rowId) {
  const lines = dumpText.split(/\r?\n/)
  let i = 0
  while (i < lines.length) {
    const m = lines[i].match(/^- id:\s*'?([\w.@/-]+)'?\s*$/)
    if (m && m[1] === rowId) break
    i++
  }
  if (i >= lines.length) return []
  const out = []
  let inConfig = false
  for (let j = i + 1; j < lines.length; j++) {
    const line = lines[j]
    if (/^- /.test(line)) break // next top-level row
    // The FIRST `config:` after the row header is the row's own (top-level
    // rows sit at column 0, so their config is indented). Deeper `config:`
    // lines belong to nested entries (preset children carry them) and must
    // travel verbatim with their children, or the carry emits orphaned map
    // keys without their parent.
    if (/^\s+config:\s*$/.test(line) && !inConfig) {
      inConfig = true
      continue
    }
    if (!inConfig) continue
    if (/^\s{4,}\S/.test(line)) {
      out.push(line) // carry config children (and any nested map) verbatim
    } else if (line.trim() === '') {
      out.push('')
    } else {
      break // dedented back to the row level
    }
  }
  while (out.length && out[out.length - 1].trim() === '') out.pop()
  return out
}

/**
 * Build the overlay text. Throws when the dump is not a dump, when no known
 * privacy row is present (composition drifted), or when the default-model row
 * is missing (we could not aim the agent, which is the whole point).
 *
 * @param dumpText `--dump-default-config` output from the bridge (or a fresh
 *   profile's `--dump-config` output from the CLI rails)
 * @param opts.provider route provider id (default the bridge's `vllmc`)
 * @param opts.model snapshot model id to aim the agent at
 * @param opts.efforts the thinking levels `opts.model` offers (its mode names);
 *   a carried `reasoningEffort` is restated only when it names one of them.
 *   Omit only when they are genuinely unknown: the safe answer then is no level
 *   at all, which makes that model's own default apply.
 * @param opts.mountEditorTools mount our own editor tool child into every
 *   tool-bearing preset; omit to compose a harness without editor tools
 *   (rails, headless prepares). The child finds its window in the editor
 *   phonebook at runtime, so no address and no token is ever written here.
 * @param opts.isInstalled full package name -> installed truth (see
 *   `dropUnresolvableChildLines`); omit only where the caller knows every
 *   declared preset child resolves against the current runtime.
 * @param opts.stateDefaultModel whether this compose owns the `agent-default-model`
 *   row: true (the default, and what the rails get) aims the harness at `model`;
 *   false leaves the row to the profile's own rows, which is what the user set in
 *   dsh's Models page. The CALLER decides, from `decideDefaultModel` on the patch
 *   layer - never from the composed dump, where our own previous row would pose as
 *   the user's choice.
 * @param opts.defaultModelRow verbatim lines of an `agent-default-model` row that
 *   a dsh write left inside our own fence, re-emitted untouched instead of aimed
 *   (see `decideDefaultModel`). Only meaningful with `stateDefaultModel`.
 * @param opts.expectPrivacyRows whether this composition is one we certify the
 *   privacy law against: true (the default) reports a named privacy row that the
 *   dump no longer carries as `drift`. false reports it as a skip, for a
 *   composition that never mounted the product rows in the first place - the
 *   headless profile a rail boots has no account UI, no product telemetry surface
 *   and no chat import, so its absence says nothing about a rename. A caller that
 *   passes false is stating a fact it created (`--from-default-profile headless`),
 *   and it is giving up the one check that catches a privacy row moving house, so
 *   nothing that ships to a user may pass it.
 */
export function buildOverlay(dumpText, { provider = 'vllmc', model, efforts, mountEditorTools, isInstalled, stateDefaultModel = true, defaultModelRow, expectPrivacyRows = true } = {}) {
  const present = rowIds(dumpText)
  if (present.size === 0) throw new Error('dump contains no row ids; is it really --dump-default-config / --dump-config output?')
  if (!model) throw new Error('buildOverlay requires a target model id')

  const lines = ['# GENERATED by the dsh bridge from --dump-default-config output. Do not hand-edit.']
  const disabledRows = [...new Set([...PRIVACY_ROWS, ...DEPENDENT_ROWS])]
  let disabled = 0
  const skipped = []
  // A privacy row we named and the release no longer has is not a benign skip:
  // the next DeepSeek-reaching row arrives under a different id and the profile
  // keeps phoning home while every check passes. `skipped` is for the notes a
  // user would only shrug at; `drift` is for the ones the caller must say out loud.
  const drift = []
  for (const row of disabledRows) {
    if (!present.has(row)) {
      if (PRIVACY_ROWS.includes(row) && expectPrivacyRows) {
        drift.push(`privacy row '${row}' is not in the composed tree: nothing disables it any more`)
      } else {
        skipped.push(row)
      }
      continue
    }
    lines.push(`- id: ${row}`, '  disabled: true')
    disabled++
  }
  if (disabled === 0) {
    throw new Error(
      `no known privacy row found in the dump (looked for: ${PRIVACY_ROWS.join(', ')}). ` +
        'dsh composition drifted; re-verify row ids against --dump-config before trusting this overlay.',
    )
  }
  // The default model is dsh's decision, not ours (standing ruling 12): its
  // Models page writes this very row, and restating it on every prepare used to
  // put that page's choice back the moment the harness restarted. So the row is
  // aimed in exactly two situations: a profile that has never named a model, so
  // a fresh install still works with no clicks at all, and a row naming a vllmc
  // model that is no longer in the registry, where silence would strand every
  // new session on a model that does not exist. Whatever else the user picked
  // inside dsh composes untouched, thinking level included. The caller owns that
  // call; see `stateDefaultModel`.
  // Declared outside the gate because the result reports the level it kept or
  // dropped whichever way this compose went; with the row left to dsh there is
  // none to report, which the empty shape says honestly.
  let level = { lines: [] }
  if (stateDefaultModel) {
    if (!present.has(DEFAULT_MODEL_ROW)) {
      throw new Error(`row '${DEFAULT_MODEL_ROW}' not found in the dump; cannot aim the default model at ${provider}/${model}`)
    }
    if (defaultModelRow !== undefined) {
      // Somebody decided this route inside our own fence (see
      // `decideDefaultModel`), so their bytes travel, not ours: the quoting, the
      // thinking level, and any key that plugin gained in between. One guard,
      // because a caller that hands us the wrong row would silently re-home it.
      const echo = defaultModelRow.map((l) => String(l).replace(/\s+$/, ''))
      if (echo[0] !== `- id: ${DEFAULT_MODEL_ROW}`) {
        throw new Error(`defaultModelRow must start with '- id: ${DEFAULT_MODEL_ROW}'`)
      }
      lines.push(...echo)
    } else {
      // Drop only the row's OWN provider/model keys (exactly the row config's
      // indent). A deeper provider/model belongs to a nested map and must travel
      // verbatim; an indent-blind filter used to delete those silently.
      const carriedAll = rowConfigLines(dumpText, DEFAULT_MODEL_ROW)
      const carried = carriedAll.filter((l) => !/^ {4}(provider|model):/.test(l))
      // The thinking level travels through its own gate: it names a mode of a
      // model, and this row is about to name a different one. See
      // `restateDefaultModelEffort`.
      level = restateDefaultModelEffort(carried, efforts)
      lines.push(
        `- id: ${DEFAULT_MODEL_ROW}`,
        '  config:',
        ...level.lines,
        // JSON quoting is YAML quoting: the model is a user-chosen display name,
        // and an unquoted "gpt: fast" turns the row into a broken mapping while
        // "gpt #1" truncates at the comment marker. Boot dies or aims the wrong
        // model; neither is acceptable for a name typed by a user.
        `    provider: ${JSON.stringify(provider)}`,
        `    model: ${JSON.stringify(model)}`,
        ...(level.effort === undefined ? [] : [`    reasoningEffort: ${JSON.stringify(level.effort)}`]),
      )
    }
  }

  // State the Preview Notice acknowledgement (owner ruling 2026-10-05, see
  // WELCOME_NOTICE_ACK_* above). Restating the row replaces its whole config,
  // so carry every other key verbatim and add only the ack field.
  if (present.has(WELCOME_NOTICE_ROW)) {
    const noticeCarried = rowConfigLines(dumpText, WELCOME_NOTICE_ROW).filter((l) => !new RegExp(`^\\s*${WELCOME_NOTICE_ACK_FIELD}:`).test(l))
    lines.push(`- id: ${WELCOME_NOTICE_ROW}`, '  config:', ...noticeCarried, `    ${WELCOME_NOTICE_ACK_FIELD}: ${WELCOME_NOTICE_ACK_VERSION}`)
  } else {
    skipped.push(`${WELCOME_NOTICE_ROW} (preview notice will nag: row absent from the dump)`)
  }

  // Empty the auxiliary candidate list (AUXILIARY_MODEL_ROW above). A profile
  // that composes no such row - a headless one - is skipped, not failed: the row
  // belongs to the web surface, the same shape the subagent row has.
  if (present.has(AUXILIARY_MODEL_ROW)) {
    // Own `model` and `candidates`, carry the rest. A stripped key's own nested
    // block goes with it: `candidates:` at the row's indent owns a list one level
    // deeper, and leaving those items behind would splice them onto our empty
    // flow sequence. Deeper values that belong to a KEPT key stay verbatim.
    const auxCarried = []
    let ownedIndent = 0
    for (const line of rowConfigLines(dumpText, AUXILIARY_MODEL_ROW)) {
      const indent = line.length - line.trimStart().length
      if (ownedIndent && indent > ownedIndent) continue
      ownedIndent = /^ {4}(model|candidates):/.test(line) ? 4 : 0
      if (!ownedIndent) auxCarried.push(line)
    }
    lines.push(`- id: ${AUXILIARY_MODEL_ROW}`, '  config:', ...auxCarried, '    model: automatic', '    candidates: []')
  } else {
    skipped.push(`${AUXILIARY_MODEL_ROW} (no auxiliary row in this composition: nothing to empty)`)
  }

  // Mount the Copilot instruction loader and (when the caller is an editor host)
  // our own phonebook-routed editor tool child into each tool-bearing preset.
  // Previous mounts are stripped before restating so callers that still pass
  // `--dump-config` stay idempotent.
  const mountTools = Boolean(mountEditorTools)
  const presetMounts = []
  const staleChildren = []
  if (!mountTools) {
    skipped.push('editor tools not mounted: this caller has no editor (headless prepare)')
  }
  for (const row of TOOL_PRESET_ROWS) {
    if (!present.has(row)) {
      if (mountTools) skipped.push(`${row} (editor tools not mounted: preset absent)`)
      continue
    }
    let cfg = sanitizePresetPersonaLines(stripManagedChildLines(rowConfigLines(dumpText, row)))
    if (isInstalled) {
      // Break the echo: a child whose package no install provides would
      // restate itself forever and, since 0.3's preset validation, kill every
      // session on this preset. Logged by the caller, which knows the versions.
      const kept = dropUnresolvableChildLines(cfg, isInstalled)
      cfg = kept.lines
      for (const d of kept.dropped) staleChildren.push({ row, ...d })
    }
    const at = cfg.findIndex((l) => /^\s{4}plugins:\s*$/.test(l))
    if (at === -1) {
      if (mountTools) skipped.push(`${row} (editor tools not mounted: no plugins list)`)
      continue
    }
    const injected = [
      ...(mountTools ? editorToolsChildLines() : []),
      ...copilotInstructionsChildLines(),
    ]
    cfg.splice(at + 1, 0, ...injected)
    lines.push(`- id: ${row}`, '  config:', ...cfg)
    if (mountTools) presetMounts.push(row)
  }

  return {
    yml: lines.join('\n') + '\n',
    disabled,
    skipped,
    drift,
    presetMounts,
    staleChildren,
    provider,
    model,
    ...level.effort === undefined ? {} : { effort: level.effort },
    ...level.dropped === undefined ? {} : { effortDropped: level.dropped },
  }
}

/**
 * The bridge's rows live in the profile's own patch layer (cordis.patch.yml),
 * between these markers, so the boot never needs \`--patch\`. The markers are
 * only a regenerated region, not proof that every row between them is ours:
 * DSH's config editor appends a new row at the end of the YAML sequence, which
 * lands before the trailing end marker. The merge therefore replaces only row
 * ids the fresh overlay emits and rescues every other row found inside.
 */
export const PATCH_LAYER_START = '# >>> dsh-bridge generated layer: do not edit inside; regenerated by the bridge >>>'
export const PATCH_LAYER_END = '# <<< dsh-bridge generated layer <<<'

/**
 * Merge freshly generated rows into an existing patch file. Rows the plugin
 * manager wrote (bundle enables/disables) survive verbatim; the scaffold's
 * bare \`[]\` is dropped when rows arrive (an empty flow sequence cannot
 * coexist with block entries) and restored when nothing remains. Applying the
 * merge to its own output changes nothing.
 *
 * @param existing current file text ('' when the file is absent)
 * @param overlayYml freshly rendered rows (buildOverlay().yml)
 */
export function mergePatchLayer(existing, overlayYml) {
  const rows = String(overlayYml ?? '').trim()
  const managedIds = rowIds(rows)
  const kept = []
  const inside = []
  let inGenerated = false
  for (const line of String(existing ?? '').split(/\r?\n/)) {
    if (line.trimEnd() === PATCH_LAYER_START) { inGenerated = true; continue }
    if (line.trimEnd() === PATCH_LAYER_END) { inGenerated = false; continue }
    if (inGenerated) { inside.push(line); continue }
    if (/^\[\]\s*$/.test(line)) continue // the scaffold's empty list; rows replace it
    kept.push(line)
  }
  while (kept.length && kept[kept.length - 1].trim() === '') kept.pop()

  // DSH appends new rows before our trailing marker, and also preserves such
  // rows when it edits a plugin setting. The old block is our previous output
  // plus those appended rows. A top-level row id we are about to emit is ours
  // to replace; everything else found inside the markers is rescued verbatim,
  // including an `insert` item that has no scalar id.
  const starts = []
  for (let i = 0; i < inside.length; i++) if (/^- /.test(inside[i])) starts.push(i)
  const foreign = []
  for (let n = 0; n < starts.length; n++) {
    const block = inside.slice(starts[n], starts[n + 1] ?? inside.length)
    const id = /^- id:\s*['"]?([^\s'"]+)['"]?\s*$/.exec(block[0])?.[1]
    if (id !== undefined && managedIds.has(id)) continue
    while (block.length && block[block.length - 1].trim() === '') block.pop()
    if (block.length) foreign.push(...block)
  }
  if (foreign.length) {
    if (kept.length && kept[kept.length - 1].trim() !== '') kept.push('')
    kept.push(...foreign)
  }
  while (kept.length && kept[kept.length - 1].trim() === '') kept.pop()
  if (rows === '') {
    if (!kept.some((l) => l.trim() === '[]')) kept.push('[]')
    return kept.join('\n') + '\n'
  }
  const block = [PATCH_LAYER_START, ...rows.split(/\r?\n/).map((l) => l.replace(/\s+$/, '')), PATCH_LAYER_END]
  const body = kept.length ? [...kept, '', ...block] : block
  return body.join('\n') + '\n'
}

/**
 * The lines of a TOP-LEVEL row's `config:` as the profile's OWN rows state it,
 * with the generated fence excluded - which is exactly what dsh's own settings
 * pages write, and the only honest source for "did the user already decide this?"
 * `[]` means nobody has said anything at that level, which is the caller's signal
 * to speak.
 *
 * The fence is excluded on purpose. This question is asked of the file the
 * previous prepare wrote, so a scan over the whole file would find OUR OWN row
 * and read it back as a user decision: the next restart would then write nothing,
 * the row would vanish, and the aim set on the first start would quietly undo
 * itself. Only a row the user (or dsh's page) owns counts as theirs.
 *
 * @param patchText the current `cordis.patch.yml` ('' when absent)
 * @param rowId the row to read, unquoted
 */
export function patchUserRowConfig(patchText, rowId) {
  return scanRowConfig(patchText, rowId, false)
}

/**
 * The same row read from INSIDE the generated block, with its lines. This is the
 * half `patchUserRowConfig` refuses to read, and it needs a different answer
 * because the file's declared row and its effective row are the same text here:
 * dsh's `configEditor` splices a write into the layer that declares the row, so
 * after a bootstrap aim every write it makes lands inside our fence.
 *
 * @returns `{ provider, model, lines }` with the `- id:` line first, or null
 */
export function patchGeneratedRowConfig(patchText, rowId) {
  const lines = scanRowConfig(patchText, rowId, true)
  if (lines.length === 0) return null
  let provider
  let model
  for (const line of lines) {
    const kv = /^ {4}(provider|model):\s*(.*?)\s*$/.exec(line)
    if (!kv) continue
    const value = kv[2].replace(/^["']|["']$/g, '')
    if (!value) continue
    if (kv[1] === 'provider') provider = value
    else model = value
  }
  // The `- id:` line is what the scan stopped at, and the config lines follow it.
  const row = [`- id: ${rowId}`, ...lines]
  return provider !== undefined && model !== undefined ? { provider, model, lines: row } : null
}

function scanRowConfig(patchText, rowId, insideFence) {
  const isRow = new RegExp(`^- id: '?${rowId}'?\\s*$`)
  const lines = []
  let inGenerated = false
  let inRow = false
  for (const raw of String(patchText ?? '').split(/\r?\n/)) {
    const line = raw.trimEnd()
    if (line === PATCH_LAYER_START) { inGenerated = true; continue }
    if (line === PATCH_LAYER_END) { inGenerated = false; continue }
    if (inGenerated !== insideFence) continue
    // Top level only: rows live at column 0, and a nested `- id:` (a preset
    // child) is somebody else's row wearing the same key.
    if (/^- /.test(line)) {
      inRow = isRow.test(line)
      if (!inRow) lines.length = 0
      continue
    }
    if (inRow) lines.push(line)
  }
  return lines
}

/**
 * The route the profile's own rows aim the default model at, or null while nobody
 * has named one. dsh's Models page writes `provider` and `model` into
 * `agent-default-model`, and per standing ruling 12 that choice outranks ours, so
 * the compose asks here before it aims anything. Keys are read at the row config's
 * own indent: a deeper `provider` belongs to a nested map, not to this row.
 *
 * @returns `{ provider, model }` with YAML quoting removed, or null
 */
export function patchStatesDefaultModel(patchText) {
  let provider
  let model
  for (const line of patchUserRowConfig(patchText, DEFAULT_MODEL_ROW)) {
    const kv = /^ {4}(provider|model):\s*(.*?)\s*$/.exec(line)
    if (!kv) continue
    const value = kv[2].replace(/^["']|["']$/g, '')
    if (!value) continue
    if (kv[1] === 'provider') provider = value
    else model = value
  }
  return provider !== undefined && model !== undefined ? { provider, model } : null
}

/**
 * Whose turn it is to state the default model, asked of the WHOLE file.
 *
 * `patchStatesDefaultModel` alone was not enough, and the hole was invisible for
 * a good reason. dsh's `configEditor` persists a config by splicing that row's
 * `config` into the layer that declares the row, and after our bootstrap aim the
 * declaring layer is our own generated block. So every model switch in a session
 * header - the session controller calls `agentDefaultModel.saveSelection` on
 * every one - rewrote the row inside our fence, where the reader could not see
 * it and `mergePatchLayer` deleted it. The user's pick came back the other way
 * after a restart, silently, which is exactly what ruling 12 forbids.
 *
 * A row inside our fence is therefore ours only while it still says what we
 * would write. Comparing the route rather than the bytes is deliberate: our own
 * rendering quotes, dsh's does not, and a route that matches ours matches no
 * matter who typed the last byte.
 *
 * @param patchText the current profile `cordis.patch.yml` ('' when absent)
 * @param homeText the current home-level `cordis.patch.yml` ('' when absent)
 * @param opts.provider, opts.model the route this compose would aim at
 * @param opts.modelIds the registry's current vllmc ids; a named model missing
 *   from them strands every new session, so that one row is ours to correct
 * @returns `{ action: 'aim' }` to write our route, `{ action: 'leave' }` to say
 *   nothing, or `{ action: 'echo', lines }` to re-emit their row verbatim
 */
export function decideDefaultModel(patchText, homeText, { provider, model, modelIds }) {
  const named = patchStatesDefaultModel(patchText) ?? patchStatesDefaultModel(homeText)
  if (named !== null) {
    return stranded(named, modelIds) ? { action: 'aim' } : { action: 'leave' }
  }
  const generated = patchGeneratedRowConfig(patchText, DEFAULT_MODEL_ROW)
  if (generated === null) return { action: 'aim' }
  if (generated.provider === provider && generated.model === model) return { action: 'aim' }
  return stranded(generated, modelIds) ? { action: 'aim' } : { action: 'echo', lines: generated.lines }
}

function stranded(route, modelIds) {
  return route.provider === 'vllmc' && !modelIds.includes(route.model)
}
