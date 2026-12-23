#!/usr/bin/env node
/**
 * Step 2 manual boot check (harness gate 2, real-dsh half).
 *
 * Boots real dsh headless with the STAGED core + plugin (the production
 * vendor/ sibling layout: plugin depends on vllm-copilot-core via a relative
 * file: specifier, resolved by pnpm into the profile) pointed at a loopback
 * wiretap backend. Proves the outbound chat-completions body carries OUR
 * sampling params and headers while dsh's model `compat` stays unset (ruling 6),
 * and that completed requests reach the usage outbox.
 *
 * It also certifies two of the three seams that fail SOFT. Every plugin seam is
 * duck-typed (`typeof ctx.x === 'function'`), so an upstream move costs a warning
 * in a log nobody reads and a product quietly missing a feature; a green boot
 * meant nothing about them. Now the rail puts a marker through each one it can
 * reach and reads it back off the wire:
 *
 *   - the harness VOICE, written into the snapshot's `persona` and expected in the
 *     assembled system prompt (the `system-prompt/assemble` waterfall);
 *   - an always-on INSTRUCTION file, written into the scratch project root and
 *     expected on the wire (our four Copilot instruction locations, the
 *     frontmatter parse, and the injection);
 *   - the WEB_SEARCH answer: the staged guidance on the wire, and zero requests on
 *     the loopback tripwire. Not a soft seam but the arbiter's own promise, and the
 *     tripwire is what turns "sends nothing" into a measurement rather than a claim.
 *
 * The subagent model policy is certified elsewhere because this rail's version of it
 * is gone: ruling 12 dropped the policy session event on 2026-12-19, and the provider
 * listing that bullet used to prove is `npm run harness:bridge-check`'s.
 *
 * The remaining soft seam, the EDITOR TOOLS, is not reachable from a headless boot:
 * there is no editor on the other end of the MCP hop. It is certified by
 * `npm run harness:bridge-check` and by hand, and this rail does not pretend.
 *
 * Usage: npm run harness:boot-check  (node scripts/harness/step2-boot-check.mjs [--fresh])
 * Requires Node >= 22, npm, pnpm on PATH. It reads no compressed session log, so it
 * carries no Node floor of its own beyond what the pinned dsh demands.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, appendFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { startDemoBackend, startSearchTripwire, toolCallChunks } from '../../test/harness/demo-backend.mjs'
import { COPILOT_INSTRUCTIONS_CHILD_ID, EDITOR_TOOLS_CHILD_ID, copilotInstructionsChildLines } from '../../dsh/shared/overlay.mjs'
import { describeDshVersion } from './dsh-version.mjs'

const { version: DSH_VERSION, overridden } = describeDshVersion()
const PROFILE = 'vllmc-step2'

// This profile belongs to the rail. A manual `dsh --profile vllmc-step2
// --from-default-profile web --dump-config` writes the web composition into this
// scratch `DSH_HOME`, and the next boot answers `error: too many arguments. Expected
// 0 arguments but got 1: ping` because the headless CLI surface is gone (measured
// 2026-12-19). Manual experiments get their own profile name; a scratch directory
// already poisoned gets `--fresh`.

// The rail owns its child environment. A shell opened inside a running harness
// inherits that process's `VLLMC_*` overrides, and the first one is a live
// `VLLMC_SNAPSHOT`: the harness this rail spawns would then read somebody else's
// registry instead of the rail's and answer the rail's own model with
// `model 'probe' is not in the vLLM-Copilot snapshot`. A gate that inherits the
// machine's state is not a gate, so every override goes before anything runs.
for (const key of Object.keys(process.env)) {
  if (key.startsWith('VLLMC_')) delete process.env[key]
}

const root = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))))
const work = path.join(root, 'temp', 'step2')
const dshHome = path.join(work, 'dsh-home')
const dshBin = path.join(work, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
const pluginStage = path.join(root, 'temp', 'stage', 'dsh-adapter-vllmc')
if (!existsSync(path.join(pluginStage, 'package.json'))) {
  console.error('FAIL: staged plugin missing; run `npm run harness:stage` first')
  process.exit(1)
}

// The guidance the boot must hand back is read from the STAGED plugin, because
// that is the module the boot loads: a rail that imported the source tree instead
// would certify the bytes it wrote against while the stage shipped something else,
// which is the same hazard the adapter-byte check below exists for.
const { GUIDANCE } = await import(pathToFileURL(path.join(pluginStage, 'search.js')).href)

const run = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, {
    cwd: opts.cwd ?? work,
    env: { ...process.env, DSH_HOME: dshHome },
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    shell: opts.shell === true,
  })
  if (r.error) throw r.error
  return r
}
const dsh = (args, opts) => run(process.execPath, [dshBin, ...args], opts)
const fail = (label, r) => {
  console.error(`FAIL: ${label} (exit ${r?.status})`)
  if (r) console.error('--- stdout\n' + (r.stdout ?? '').slice(-3000) + '\n--- stderr\n' + (r.stderr ?? '').slice(-3000))
  process.exit(1)
}

/** A message's content as text: a plain string, or OpenAI-style parts. */
const wireText = (body) =>
  (body.messages ?? [])
    .map((m) => (typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((p) => p?.text ?? '').join('') : ''))
    .join('\n')

/** The dsh version the scratch directory actually holds, or '' when it holds none. */
function installedDshVersion() {
  try {
    return JSON.parse(readFileSync(path.join(work, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'), 'utf8')).version ?? ''
  } catch {
    return ''
  }
}

if (process.argv.includes('--fresh')) rmSync(work, { recursive: true, force: true })
// A scratch directory is only a shortcut while it holds the version this run is
// about to ask for, and nothing on its face says which version that is. So a
// `--probe` that certified a candidate left the NEXT ordinary run booting that
// candidate with the certified peer still declared, and dsh's plugin manager
// answered `Plugin dsh-adapter-vllmc@0.0.4 is incompatible with dsh 0.3.0-rc.4`
// about a release nobody had asked to test (measured 2026-12-17, and it reads
// exactly like a real adoption blocker). The installed manifest is the only
// honest label on the directory, so read it and start clean on a mismatch. The
// version nobody mentioned stays put, which is the whole point of the directory:
// `--fresh` on every run would spend a real install per attempt to buy nothing.
const installed = installedDshVersion()
if (installed && installed !== DSH_VERSION) {
  console.log(`scratch holds dsh ${installed}, not ${DSH_VERSION}: starting clean`)
  rmSync(work, { recursive: true, force: true })
}
mkdirSync(work, { recursive: true })
console.log(`dsh ${DSH_VERSION}${overridden ? ' (DSH_VERSION override, not the certified pin)' : ''}`)
if (!existsSync(dshBin)) {
  writeFileSync(path.join(work, 'package.json'), JSON.stringify({ name: 'dsh-step2-scratch', private: true }, null, 2) + '\n')
  const install = run('npm', ['install', '--no-audit', '--no-fund', `@deepseek-ai/dsh@${DSH_VERSION}`], { cwd: work, shell: true })
  if (install.status !== 0) fail('npm install dsh', install)
}

// Loopback wiretap: serves /v1/models and answers chat completions, recording bodies.
const backend = await startDemoBackend({
  models: [
    { id: 'wire-probe', max_model_len: 131072 },
    { id: 'wire-cheap', max_model_len: 8192 },
  ],
})
// The search tripwire. Its address is handed to NOBODY: the arbiter has no engine
// to be pointed at, so an empty request record is the contract and any entry in it
// is a search that left the machine.
const tripwire = await startSearchTripwire()
const SEARCH_QUERY = 'vllm kv cache offload rail probe'
// Markers for the two prompt seams. Synthetic on purpose: no real prompt text
// belongs in a fixture or a log (harness law).
const PERSONA_MARKER = 'VLLMC-STEP2-PERSONA: the restrained harness voice the rail writes.'
const INSTRUCTION_MARKER = 'VLLMC-STEP2-INSTRUCTION: the rail owns this instruction file.'

// Turn one asks for the tool, turn two answers with the marker. Both follow-up
// specs carry the marker so the check below never depends on which request (main
// or aux title call) consumed which spec.
backend.script(
  { chunks: toolCallChunks('web_search', { queries: [SEARCH_QUERY] }) },
  { reply: 'VLLMC-STEP2-MARKER: the guidance arrived and the rail answered with it' },
  { reply: 'VLLMC-STEP2-MARKER: short title' },
)

// Prompt recording rides the REAL integration: the snapshot names a
// WORKSPACE target file (the bridge's job in production) and consent is the
// bare `on` marker beside the snapshot. The staged plugin must land records
// in the workspace file and write NOTHING into the harness home.
const workspaceRec = path.join(work, 'workspace', '.vllm', 'dsh-system-messages.json')
const snapshot = {
  version: 1,
  config: {
    servers: [{ id: 'wire-server', serverUrl: backend.url, serverType: 'vllm', requestHeaders: { 'X-Vllmc-Boot': '1' } }],
    models: [
      { id: 'probe', server: 'wire-server', vllmModelId: 'wire-probe', displayName: 'Probe', maxOutputTokens: 128, defaultParams: { temperature: 0.42, top_k: 7 } },
      { id: 'cheap', server: 'wire-server', vllmModelId: 'wire-cheap', maxOutputTokens: 64 },
    ],
  },
  defaultModelId: 'probe',
  aux: { 'session-title': { modelId: 'cheap', maxTokens: 64 } },
  maxRetries: 0,
  captureFile: workspaceRec,
  // The harness voice arrives exactly the way the extension delivers it: a
  // `persona` field beside the registry. `dsh/plugin/persona.js` reads it per
  // assembly and writes it into dsh's own persona slots, so if that waterfall hook
  // moved upstream, the marker below simply stops appearing on the wire - and the
  // user's chosen voice is silently gone while every other check stays green.
  persona: { prefix: PERSONA_MARKER },
}
const snapDir = path.join(dshHome, 'vllmc')
mkdirSync(snapDir, { recursive: true })
writeFileSync(path.join(snapDir, 'snapshot.json'), JSON.stringify(snapshot, null, 2))
writeFileSync(path.join(snapDir, 'capture.flag'), 'on')

const outboxDir = path.join(snapDir, 'usage-outbox')

try {
  if (!existsSync(path.join(dshHome, 'profiles', PROFILE, 'package.json'))) {
    const created = dsh(['--profile', PROFILE, '--from-default-profile', 'headless', '--dump-config'])
    if (created.status !== 0) fail('profile creation', created)
  }

  // Force a genuine re-link from the CURRENT stage. A file: dependency whose
  // copy already sits in the profile's store makes `plugin add` a silent
  // no-op, and the boot check then certifies the PREVIOUS plugin build: a
  // broken adapter sails through a green gate. Nuke the resolved tree, keep
  // the lockfile so the store does the fast work.
  rmSync(path.join(dshHome, 'profiles', PROFILE, 'node_modules'), { recursive: true, force: true })
  const added = dsh(['plugin', '--profile', PROFILE, 'add', 'file:' + pluginStage.replace(/\\/g, '/')])
  if (added.status !== 0) fail('dsh plugin add (staged plugin with core file: dep)', added)

  // Certify the claim instead of trusting the command's exit code: the bytes
  // the profile resolves must be the bytes we just staged.
  const linkedAdapter = path.join(dshHome, 'profiles', PROFILE, 'node_modules', 'dsh-adapter-vllmc', 'adapter.js')
  if (
    !existsSync(linkedAdapter) ||
    readFileSync(linkedAdapter, 'utf8') !== readFileSync(path.join(pluginStage, 'adapter.js'), 'utf8')
  ) {
    fail('the profile does not run the staged adapter (stale link)', null)
  }

  const dumped = dsh(['--profile', PROFILE, '--dump-config'])
  if (dumped.status !== 0) fail('dump-config', dumped)
  const dumpFile = path.join(work, 'dump-config.yml')
  writeFileSync(dumpFile, dumped.stdout)
  if (!dumped.stdout.includes('vllmc-adapter')) fail('composed tree missing the vllmc-adapter bundle row', dumped)
  if (!dumped.stdout.includes('web-search-vllmc')) fail('composed tree missing the web-search-vllmc bundle row', dumped)
  if (!dumped.stdout.includes('persona-vllmc')) fail('composed tree missing the persona-vllmc bundle row', dumped)
  if (!dumped.stdout.includes('editor-open-vllmc')) fail('composed tree missing the editor-open-vllmc bundle row', dumped)
  if (!dumped.stdout.includes('workspace-handoff-vllmc')) fail('composed tree missing the workspace-handoff-vllmc bundle row', dumped)

  // Editor tools are the fourth soft seam, and a headless boot cannot certify them
  // positively: with no window in the editor phonebook the plugin warns and returns
  // before registering anything, and a headless stderr carries only dsh's own
  // diagnostics, so not even that warning arrives here. `harness:bridge-check` owns
  // the positive proof. What this rail pins is the inverse invariant, that the
  // composition offers no tool surface nobody is present to answer.
  if (dumped.stdout.includes(EDITOR_TOOLS_CHILD_ID)) fail('the headless composition mounts editor tools no editor can serve', dumped)
  if (existsSync(path.join(dshHome, 'vllmc', 'editors'))) fail('an editor phonebook exists in a headless run', null)

  const overlay = path.join(work, 'overlay.yml')
  // This profile was created `--from-default-profile headless` above, so it never
  // mounted the vendor's product rows; telling the generator that keeps a row it
  // never had from being reported as a rename. A composition that ships to a user
  // gets no such pass.
  const gen = run(process.execPath, [path.join(root, 'scripts', 'harness', 'generate-overlay.mjs'), '--dump', dumpFile, '--out', overlay, '--model', 'probe', '--composition', 'headless'])
  if (gen.status !== 0) fail('overlay generation', gen)

  // The instruction loader rides an AGENT PRESET child in the product's overlay,
  // and the headless profile this rail boots carries no preset rows at all, so
  // `buildOverlay` skips the mount (absent rows skip gracefully, by design). That
  // is why the seam was invisible here: nothing loaded the loader. The rail gives
  // it the parent it lacks, the profile root, which is the level the adapter's own
  // sibling rows ride, and takes the row text from the shared composer so it
  // cannot mount a module name the product does not use.
  // Skipping the insert when the composition already carries the row matters: two
  // listeners would each compute `hasBaseline` before either message lands, and the
  // baseline block would ship to the model twice.
  if (!readFileSync(overlay, 'utf8').includes(COPILOT_INSTRUCTIONS_CHILD_ID)) {
    appendFileSync(
      overlay,
      // A NEW row in a patch is an `insert:`, the shape the plugin's own
      // cordis.patch.yml uses for its sibling rows; a bare `- id:` only overrides a
      // row that exists and is dropped with `patch: entry not found` (measured the
      // hard way 2026-12-17).
      `- insert:\n${copilotInstructionsChildLines()
        .map((line, index) => `${index === 0 ? '    ' : '      '}${line.trimStart()}`)
        .join('\n')}\n` +
        // The loader also reads `~/.copilot/instructions` and the personal
        // `~/.copilot/copilot-instructions.md`. Pointed at the real home, a machine
        // carrying personal law injects it into a certification run and spends the
        // repository law's byte budget on it, so the row sends `homeDir` to the
        // scratch, which holds neither file.
        `      config:\n        homeDir: ${JSON.stringify(work)}\n`,
    )
  }

  // Mount the `workspace-files` row, the one that carries dsh's `desktopFiles`
  // service and the seam `editor-open.js` hooks for native file opens. What this
  // buys is narrow and measured: the row resolves against the candidate's own
  // module graph, so a package upstream renames or a row it deletes fails this boot
  // instead of the user's next open. Nothing more. A headless `ping` leaves
  // `editor-open-vllmc` pending on `connection`, which is a web-only service, so
  // this rail never runs that plugin's body, never registers its injection, and
  // cannot see the wrapper installed or a click land. `harness:bridge-check` owns
  // that seam end to end, and `test/harness/editorOpen.test.js` owns its rules
  // against a real ControlServer.
  if (!dumped.stdout.includes('- id: workspace-files')) {
    appendFileSync(overlay, `- insert:\n  - id: workspace-files\n    name: '@deepseek-ai/dsh-api-workspace-files'\n`)
  }

  // Two copies, on purpose. A boot with two patch rows naming this module imports
  // the module twice and registers both on the same hooks (measured on 0.3.0-rc.4),
  // which is the shape the product's per-preset mounts can create. What this run
  // certifies, and only this: the module still resolves when a second copy names it,
  // and the always-on block still reaches the wire ONCE. It is a guard, not the proof
  // of the shared state - driving the shared state out of the plugin left this
  // assertion green, because dsh threads each accepted decision into the next
  // listener - and the same-step case it does not reach is pinned in
  // `test/harness/copilotInstructions.test.js`, which goes red without it.
  // Same `homeDir` on both, because the shared per-session entry is keyed on it.
  appendFileSync(
    overlay,
    `- insert:\n${copilotInstructionsChildLines()
      .map((line) => line.replace(COPILOT_INSTRUCTIONS_CHILD_ID, `${COPILOT_INSTRUCTIONS_CHILD_ID}-second`))
      .map((line, index) => `${index === 0 ? '    ' : '      '}${line.trimStart()}`)
      .join('\n')}\n` + `      config:\n        homeDir: ${JSON.stringify(work)}\n`,
  )

  // Hermetic project root. The instruction plugin walks UP from the boot's cwd
  // looking for `.git`, and this scratch sits inside the checkout, so a boot
  // measured 2026-12-17 came in carrying the developer's own `AGENTS.md`: 10 776
  // characters of machine law inside a certification run, and no way for the rail
  // to place a fixture of its own without writing into the repository. Making the
  // scratch its own git root ends both: the run reads only what the rail writes.
  if (!existsSync(path.join(work, '.git'))) {
    const init = run('git', ['init', '--quiet', work])
    if (init.status !== 0) fail('git init of the scratch workspace', init)
  }
  // The instruction seam needs a file the loader will ALWAYS inject. This
  // repository's own `.github/instructions/*.instructions.md` are every one
  // glob-scoped (ruling 10: no default `applyTo`), so a `ping` turn that touches
  // no file injects none of them and the seam stays invisible in a green boot.
  const instructionDir = path.join(work, '.github', 'instructions')
  mkdirSync(instructionDir, { recursive: true })
  writeFileSync(path.join(instructionDir, 'rail.instructions.md'), `---\napplyTo: "**"\n---\n\n${INSTRUCTION_MARKER}\n`)

  // The subagent seam is not observable here, and this rail says so instead of
  // pretending otherwise: the row that authorizes subagent routes
  // (`subagent-model-selection-settings`) is mounted by the web composition, and
  // a headless profile has no such row to configure. Measured on 0.3.0-rc.4, the
  // loader answers our bundle's default for it with
  // `patch: entry "subagent-model-selection-settings" not found` and composes on.
  // `harness:bridge-check` boots the composition that carries the row and counts
  // the disabled rows there; `test/harness/subagentSettings.test.js` evaluates the
  // `!!js` expressions that decide what the row authorizes.

  // MUST be async: the wiretap server shares this event loop, and spawnSync
  // would freeze it while the child is trying to call it.
  const { spawn } = await import('node:child_process')
  // No `VLLMC_WEB_SEARCH` here on purpose: unset IS the shipped default (`guide`),
  // and that is the mode worth certifying end to end, since it is the one every
  // user boots into. `hide` only flips `ready()`, which the unit suite pins; proof
  // of it in this rail would need a second full boot, and one boot is what this
  // gate costs. That is the known gap, named rather than papered over.
  const boot = await new Promise((resolve) => {
    const child = spawn(process.execPath, [dshBin, '--profile', PROFILE, '--patch', overlay, 'ping'], {
      cwd: work,
      env: { ...process.env, DSH_HOME: dshHome },
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => (stdout += d))
    child.stderr.on('data', (d) => (stderr += d))
    const watchdog = setTimeout(() => child.kill(), 180_000)
    child.on('close', (status) => {
      clearTimeout(watchdog)
      resolve({ status, stdout, stderr })
    })
  })
  if (boot.status !== 0) fail('headless boot', boot)
  if (!boot.stdout.includes('VLLMC-STEP2-MARKER')) fail('marker absent from session output', boot)

  const chat = backend.requests.filter((r) => r.body && r.body.messages)
  if (chat.length === 0) fail('wiretap recorded no chat completion request', boot)
  const main = chat.find((r) => r.body.model === 'wire-probe')
  if (!main) fail('no request reached the configured wire-probe model', boot)
  const body = main.body
  if (body.temperature !== 0.42 || body.top_k !== 7) {
    fail(`outbound body missing our sampling params (got temperature=${body.temperature} top_k=${body.top_k})`, boot)
  }
  if (main.headers['x-vllmc-boot'] !== '1') fail('configured server header did not reach the wire', boot)
  if ('compat' in body) fail('dsh compat leaked into the outbound body (ruling 6 violation)', boot)

  // Soft seam one, the voice: our persona rides dsh's assembled system prompt, so
  // a moved waterfall shows up as a prompt that simply does not carry it.
  const systemSeen = (body.messages ?? []).filter((m) => m.role === 'system').map((m) => String(m.content)).join('\n')
  if (!systemSeen.includes(PERSONA_MARKER)) {
    fail(`the harness persona never reached the system prompt (marker absent, ${systemSeen.length} chars of system prompt seen)`, { stdout: systemSeen.slice(0, 1500), stderr: boot.stderr })
  }
  // Soft seam two, the instructions: ours arrive as a reminder block, in a message
  // of their own, so the proof is across every recorded body rather than the
  // system role alone. The harness's own stderr rides along in the failure because
  // a seam that moved says so there and nowhere else.
  const markerCounts = chat.map((request) => wireText(request.body).split(INSTRUCTION_MARKER).length - 1)
  if (!markerCounts.some((n) => n > 0)) {
    const first = chat[0] ? wireText(chat[0].body) : ''
    fail('the always-on instruction file never reached the wire (the loader, the frontmatter parse, or the injection moved)', { stdout: first.slice(0, 1500), stderr: boot.stderr })
  }
  // Twice is as broken as never: two mounts of the loader each holding their own
  // notion of what they already injected ship the same law two or four times, and
  // the model reads a stutter while every "did it arrive" check stays green.
  const shipped = Math.max(...markerCounts)
  if (shipped > 1) {
    const body = chat.find((request) => wireText(request.body).split(INSTRUCTION_MARKER).length - 1 === shipped)
    fail(`the always-on instruction block reached the wire ${shipped} times in one request: the loader instances both injected the same file (the shared per-session state moved)`, { stdout: wireText(body.body).slice(0, 1500), stderr: boot.stderr })
  }

  const records = existsSync(outboxDir) ? readdirSync(outboxDir).filter((f) => f.endsWith('.json')) : []
  if (records.length === 0) fail('usage outbox received no completed-request record', boot)

  // web_search, end to end through the composition: the row mounted, the arbiter
  // registered, the tool reached the model, and the call came back with the
  // guidance instead of a search. That last step is also the only proof here that
  // dsh still SELECTS our entry: the overlay disables the native DeepSeek search
  // rows, so with nothing else registered the unique-usable rule picks us and the
  // user reads a sentence rather than a bare `WEB_PROVIDER_UNAVAILABLE`. A release
  // that ships one of those rows live would flip our `available()` to false, and
  // this check would go red instead of the guidance quietly vanishing.
  const offered = (body.tools ?? []).map((tool) => tool.function?.name ?? tool.name).filter(Boolean)
  if (!offered.includes('web_search')) fail(`web_search was not offered to the model (offered: ${offered.join(', ') || 'nothing'})`, boot)
  // Before the guidance check, because a search that left the machine also breaks
  // the guidance check, and only one of those two sentences names the real cause.
  if (tripwire.requests.length > 0) {
    const first = tripwire.requests.map((r) => `${r.method} ${r.url}`).join(', ')
    fail(
      `A SEARCH LEFT THE MACHINE: the arbiter promises zero outbound requests and the loopback tripwire at ${tripwire.url} received ${tripwire.requests.length} (${first.slice(0, 300)})`,
      boot,
    )
  }
  const toolResults = chat.flatMap((request) => request.body.messages ?? []).filter((message) => message.role === 'tool')
  if (!wireText({ messages: toolResults }).includes(GUIDANCE)) {
    fail(
      `the web_search result carried no guidance (${toolResults.length} tool result(s) on the wire, none containing the GUIDANCE text the staged plugin exports)`,
      { stdout: wireText({ messages: toolResults }).slice(0, 1500), stderr: boot.stderr },
    )
  }
  // What this buys that the unit suite structurally cannot: the seam declares
  // `truncated` a REQUIRED member of `WebSearchResult`, `capSources` backfills
  // nothing below the cap, and `dsh-tool-web` copies `result.truncated` into the
  // tool output, so a provider that omits the field hands dsh an own key holding
  // `undefined` - which its output snapshot rejects as `value is not lossless
  // JSON`, and the model reads an error where it should read the guidance. Vitest's
  // `toEqual` cannot tell a missing key from an undefined one, so only a real boot
  // sees it (measured 2026-12-23, on the arbiter's first one).

  // Recording, end to end through the staged plugin: consent `on` beside the
  // snapshot + a workspace target named IN the snapshot must produce the
  // workspace file, and the harness home must stay free of recording debris.
  const systemMessages = (body.messages ?? []).filter((m) => m.role === 'system')
  if (systemMessages.length > 0) {
    if (!existsSync(workspaceRec)) fail('recording was ON and the snapshot named a workspace target, but nothing was recorded', workspaceRec)
    const recorded = JSON.parse(readFileSync(workspaceRec, 'utf8'))
    if (!Array.isArray(recorded) || recorded.length === 0) fail('the workspace recording file holds no entries', recorded)
    if (!recorded.every((e) => typeof e.receivedContent === 'string' && typeof e.deliveredContent === 'string' && Array.isArray(e.rulesApplied))) fail('workspace recording entries malformed', recorded)
    if (!recorded.some((e) => systemMessages.some((m) => m.content === e.receivedContent))) fail('recorded receivedContent matches no system message the wiretap saw', recorded.map((e) => e.receivedContent.slice(0, 60)))
    console.log(`       prompt recording: ${recorded.length} entry(ies) in ${path.relative(work, workspaceRec)} (workspace target from the snapshot)`)
  }
  const homeStrays = readdirSync(snapDir).filter((f) => f.startsWith('system-messages-') || f === 'dsh-system-messages.json' || f.endsWith('.tmp'))
  if (homeStrays.length > 0) fail('the harness home caught recording debris - the workspace target must be the ONLY destination', homeStrays)
  // The capture lock is a gate, not decoration: after a quiet harness, the
  // recording folder holds NEITHER a lock NOR a temp.
  const recDir = path.dirname(workspaceRec)
  if (existsSync(recDir)) {
    const recStrays = readdirSync(recDir).filter((f) => f.endsWith('.lock') || f.endsWith('.tmp'))
    if (recStrays.length > 0) fail('capture lock/temp debris in the workspace recording folder - a writer did not release cleanly', recStrays)
  }

  console.log('PASS: real dsh routed a turn through the staged vLLM-Copilot core')
  console.log(`       wire body: model=${body.model} temperature=${body.temperature} top_k=${body.top_k}, server header present, compat unset`)
  console.log(`       usage outbox records: ${records.length}`)
  console.log(`       web_search: offered and answered with the staged guidance text; the loopback tripwire received ${tripwire.requests.length} request(s), and zero is the promise`)
  console.log(`       soft seams: persona on the system prompt, an always-on instruction file on the wire (the subagent row lives only in the web composition; see bridge-check)`)
} finally {
  await backend.close()
  await tripwire.close()
}
