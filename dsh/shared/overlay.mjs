/**
 * Single source of truth for the bridge's dsh overlay. Consumed by
 * `scripts/generate-overlay.mjs` (CLI, plain node, no build) and by the
 * extension at runtime (dynamic import off `context.extensionPath`). Both must
 * agree on which rows are privacy rows and how the default-model row is
 * rewritten, so there is exactly one copy of that list, here.
 *
 * Input is `dsh --dump-config` output. Every emitted row id is checked against
 * the composed tree: dsh's semver is decorative, so a vanished or renamed row
 * must fail loudly rather than compose a profile that quietly keeps phoning
 * home or points at the wrong provider.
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
 * Rows that reach a DeepSeek service or export telemetry. Verified against the
 * 0.2.0-rc.2 packages, not against their names: each maps to a bundle holding
 * `deepseek.com` endpoints or an OTLP exporter.
 *
 * `otel` and `credentials` stay enabled on purpose: the first is the SDK the
 * exporters plug into (no exporter, no egress, and disabling it breaks rows
 * that inject it), the second is `dsh-credentials-local`, a local store.
 */
export const PRIVACY_ROWS = [
  'deepseek-account', // dsh-deepseek-account-platform: account/login platform endpoints
  'llm-deepseek', // api-key-backed DeepSeek provider: must not be reachable at all
  'llm-deepseek-account', // same provider, account-bound
  'session-log-deepseek', // session transcripts to DeepSeek
  'plugin-package-inventory-deepseek', // installed-plugin inventory to DeepSeek
  'web-search-deepseek', // web search queries to DeepSeek
  'web-deepseek-api', // the Search/Fetch API rows: api.deepseek.com/v1/tools, inert only while no DeepSeek key exists
  'session-telemetry-otel', // OTLP session telemetry exporter
  'desktop-product-telemetry', // OTLP product telemetry (present only in web/desktop compositions)
]

/**
 * Rows that exist only to serve a disabled feature. Disabling the service rows
 * above without these leaves the composition warning `pending (waiting for
 * service: deepseekAccount)` on every single boot, which trains the user to
 * ignore warnings; disabling the dependents composes the tree clean. Verified
 * against the 0.2.0-rc.2 web composition, where `account-controller` was the
 * one entry left dangling by disabling `deepseek-account`.
 */
export const DEPENDENT_ROWS = [
  'account-controller',
  'ui-settings-account',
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
 * button that cannot work. Bump `version` together with the dsh pin whenever
 * upstream bumps their notice constant, or the notice reappears.
 */
export const WELCOME_NOTICE_ROW = 'ui-settings-general'
export const WELCOME_NOTICE_ACK_FIELD = 'welcomeNoticeVersion'
export const WELCOME_NOTICE_ACK_VERSION = '2026-09-28.1'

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
 * Every tool-bearing preset is listed, not just `standard`: the Web GUI
 * defaults its sessions to the `ptc` preset (live incident 2026-11-07: a GUI
 * session on `preset-ptc` saw zero editor tools while the overlay logged a
 * successful mount on its one preset). `preset-cordis` authors presets and
 * must be able to test the editor surface it composes. `preset-minimal` is
 * deliberately read-only-by-design and stays unmounted. Absent rows skip
 * gracefully, so a composition without the web-app presets is unaffected.
 */
export const TOOL_PRESET_ROWS = ['preset-standard', 'preset-ptc', 'preset-cordis']

/** The preset child ids spliced into each row above. Double as dedupe needles. */
export const EDITOR_TOOLS_CHILD_ID = 'vllmc-editor-tools'
export const COPILOT_INSTRUCTIONS_CHILD_ID = 'vllmc-copilot-instructions'
/** Retired: the upstream MCP client row carrying one window's URL and token.
 *  Listed so an upgrade strips it out of the profile instead of shipping a
 *  second, dead editor tool surface beside ours. */
export const MCP_PRESET_CHILD_ID = 'vllmc-editor-mcp'

const MANAGED_PRESET_CHILD_IDS = new Set([
  EDITOR_TOOLS_CHILD_ID,
  COPILOT_INSTRUCTIONS_CHILD_ID,
  MCP_PRESET_CHILD_ID,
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
 * Remove every bridge-managed preset child (`vllmc-editor-tools`,
 * `vllmc-copilot-instructions`, and the retired `vllmc-editor-mcp`) from a
 * preset's config lines, so the mounts can be restated fresh. Necessary because
 * the generated rows feed the dump through the profile patch layer: a previous
 * mount travels back verbatim, and the MCP row among them carried the token and
 * port of the editor that generated it.
 */
export function stripMcpChildLines(cfgLines) {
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
 * @param dumpText `--dump-config` output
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
 */
export function buildOverlay(dumpText, { provider = 'vllmc', model, efforts, mountEditorTools } = {}) {
  const present = rowIds(dumpText)
  if (present.size === 0) throw new Error('dump contains no row ids; is it really --dump-config output?')
  if (!model) throw new Error('buildOverlay requires a target model id')

  const lines = ['# GENERATED by the dsh bridge from --dump-config output. Do not hand-edit.']
  const disabledRows = [...new Set([...PRIVACY_ROWS, ...DEPENDENT_ROWS])]
  let disabled = 0
  const skipped = []
  for (const row of disabledRows) {
    if (!present.has(row)) {
      skipped.push(row)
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
  if (!present.has(DEFAULT_MODEL_ROW)) {
    throw new Error(`row '${DEFAULT_MODEL_ROW}' not found in the dump; cannot aim the default model at ${provider}/${model}`)
  }

  // Drop only the row's OWN provider/model keys (exactly the row config's
  // indent). A deeper provider/model belongs to a nested map and must travel
  // verbatim; an indent-blind filter used to delete those silently.
  const carriedAll = rowConfigLines(dumpText, DEFAULT_MODEL_ROW)
  const carried = carriedAll.filter((l) => !/^ {4}(provider|model):/.test(l))
  // The thinking level travels through its own gate: it names a mode of a
  // model, and this row is about to name a different one. See
  // `restateDefaultModelEffort`.
  const level = restateDefaultModelEffort(carried, efforts)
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

  // State the Preview Notice acknowledgement (owner ruling 2026-10-05, see
  // WELCOME_NOTICE_ACK_* above). Restating the row replaces its whole config,
  // so carry every other key verbatim and add only the ack field.
  if (present.has(WELCOME_NOTICE_ROW)) {
    const noticeCarried = rowConfigLines(dumpText, WELCOME_NOTICE_ROW).filter((l) => !new RegExp(`^\\s*${WELCOME_NOTICE_ACK_FIELD}:`).test(l))
    lines.push(`- id: ${WELCOME_NOTICE_ROW}`, '  config:', ...noticeCarried, `    ${WELCOME_NOTICE_ACK_FIELD}: ${WELCOME_NOTICE_ACK_VERSION}`)
  } else {
    skipped.push(`${WELCOME_NOTICE_ROW} (preview notice will nag: row absent from the dump)`)
  }

  // Mount the Copilot instruction loader and (when the caller is an editor host)
  // our own phonebook-routed editor tool child into each tool-bearing preset. The
  // rows live in the profile's own patch layer, so every dump since the first
  // prepare already carries the previous mounts: they are stripped and restated
  // fresh, never skipped — and the strip is also what retires the old
  // `vllmc-editor-mcp` row with its burned-in port and token.
  const mountTools = Boolean(mountEditorTools)
  const presetMounts = []
  if (!mountTools) {
    skipped.push('editor tools not mounted: this caller has no editor (headless prepare)')
  }
  for (const row of TOOL_PRESET_ROWS) {
    if (!present.has(row)) {
      if (mountTools) skipped.push(`${row} (editor tools not mounted: preset absent)`)
      continue
    }
    const cfg = stripMcpChildLines(rowConfigLines(dumpText, row))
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
    presetMounts,
    provider,
    model,
    ...level.effort === undefined ? {} : { effort: level.effort },
    ...level.dropped === undefined ? {} : { effortDropped: level.dropped },
  }
}

/**
 * The bridge's rows live in the profile's own patch layer (cordis.patch.yml),
 * between these markers, and the boot must never pass \`--patch\`: an include
 * created with a \`patches\` config is not recorded as the root Include entry,
 * and every live profile reload afterwards fails with "profile reload requires
 * the root Include entry" (upstream dsh-app-boot; docs/harness-upstream-issues.md).
 * The patch layer is also the file the plugin manager edits comment-
 * preservingly when the user toggles a plugin, so regeneration preserves
 * everything outside the generated block.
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
  const kept = []
  let skipping = false
  for (const line of String(existing ?? '').split(/\r?\n/)) {
    if (line.trimEnd() === PATCH_LAYER_START) { skipping = true; continue }
    if (line.trimEnd() === PATCH_LAYER_END) { skipping = false; continue }
    if (skipping) continue
    if (/^\[\]\s*$/.test(line)) continue // the scaffold's empty list; rows replace it
    kept.push(line)
  }
  while (kept.length && kept[kept.length - 1].trim() === '') kept.pop()
  const rows = String(overlayYml ?? '').trim()
  if (rows === '') {
    if (!kept.some((l) => l.trim() === '[]')) kept.push('[]')
    return kept.join('\n') + '\n'
  }
  const block = [PATCH_LAYER_START, ...rows.split(/\r?\n/).map((l) => l.replace(/\s+$/, '')), PATCH_LAYER_END]
  const body = kept.length ? [...kept, '', ...block] : block
  return body.join('\n') + '\n'
}
