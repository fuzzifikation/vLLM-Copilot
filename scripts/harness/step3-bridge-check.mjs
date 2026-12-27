#!/usr/bin/env node
/**
 * Step 3 manual rail (harness gate 3).
 *
 * Drives the COMPILED extension modules (`out/vscode/harness/*.js`) with no VS
 * Code present, which is the point: the same code the editor runs has to boot
 * a real dsh, discover its URL, share it with a second window instead of
 * fighting it, survive a real agent turn, and hand the resulting usage to a
 * ledger.
 *
 * Proves, in order:
 *   1. prepare(): runtime install, core staged from this repo's compiled
 *      out/core, profile created from the web default, adapter installed,
 *      snapshot and overlay composed.
 *   2. start(): web boot, URL discovered from stdout, token never logged.
 *   3. adoption: a second Bridge reuses the live harness, and a pid whose port
 *      does not answer is never adopted. The adopting window's own folder lands
 *      in dsh's workspace registry anyway, which is where the harness UI looks
 *      for it when it opens.
 *   4. a completed-request record written by the staged plugin module waits in
 *      the outbox when no ledger accepts it and is handed over exactly once when
 *      one does. (The turn itself through a live harness is Step 4: the web
 *      profile is the entry mode and takes no subcommand here.)
 *   5. stop(): pid file gone, nothing left in flight.
 *
 * Usage: npm run harness:bridge-check  (node scripts/harness/step3-bridge-check.mjs)
 * Requires Node >= 22, npm, pnpm on PATH.
 */
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { bridgePaths, ensureBridgeDirs } from '../../out/vscode/harness/paths.js'
import { Bridge } from '../../out/vscode/harness/bridge.js'
import { isProcessAlive } from '../../out/vscode/harness/ingest.js'
import { classifyPidRecord, probeHarness, registerEditorWindow } from '../../out/vscode/harness/supervisor.js'
import { startDemoBackend } from '../../test/harness/demo-backend.mjs'
import { describeDshVersion } from './dsh-version.mjs'

const root = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))))
const work = path.join(root, 'temp', 'step3')
const { version: DSH_VERSION } = describeDshVersion()

const WIRE_MODEL = 'wire-rail'
const MODEL_ID = 'rail-model'
const PROFILE = 'vllmc'

function fail(step, detail) {
  console.error(`FAIL: ${step}`)
  if (detail !== undefined) console.error(typeof detail === 'string' ? detail : JSON.stringify(detail, null, 2).slice(0, 4000))
  // A failed run that leaves a harness alive poisons the NEXT run: the pid
  // record, the port, and the lock all say "healthy" to whoever runs the
  // rail next. Best effort, and never allowed to mask the real failure.
  try {
    const rec = JSON.parse(readFileSync(paths.pid, 'utf8'))
    if (rec && typeof rec.pid === 'number') {
      if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(rec.pid), '/T', '/F'], { stdio: 'ignore' })
      else process.kill(rec.pid)
    }
  } catch {
    /* nothing running, or not ours to kill */
  }
  process.exit(1)
}
function ok(step, detail = '') {
  console.log(`ok: ${step}${detail ? ` (${detail})` : ''}`)
}

if (!existsSync(path.join(root, 'out', 'core', 'index.js'))) {
  fail(`no compiled core under ${path.join(root, 'out', 'core')}; run npm run compile first`)
}
const mainVersion = String(JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version ?? 'unknown')

// The rail is a gate, so it starts clean. KEEP=1 skips the wipe while iterating
// on a failure, which otherwise costs a full dsh reinstall per attempt.
if (!process.env.KEEP) rmSync(work, { recursive: true, force: true })
mkdirSync(work, { recursive: true })

const backend = await startDemoBackend({ models: [{ id: WIRE_MODEL, max_model_len: 200000 }] })
const paths = bridgePaths(work)
ensureBridgeDirs(paths)

// The rail owns its child environment. A terminal opened inside a VS Code window
// running this extension inherits that process's `VLLMC_*` overrides, and the
// first one is the developer's LIVE snapshot: the harness this rail spawns would
// then drive a real registry instead of the rail's and refuse the rail's own
// model. A gate that inherits the machine's state is not a gate.
for (const key of Object.keys(process.env)) {
  if (key.startsWith('VLLMC_')) delete process.env[key]
}

// Two real folders, because the workspace handoff has to name a directory dsh
// can `realpath` and stat: it refuses anything that is not there.
const workspaceA = path.join(work, 'ws-a')
const workspaceB = path.join(work, 'ws-b')
mkdirSync(workspaceA, { recursive: true })
mkdirSync(workspaceB, { recursive: true })

// Stub editor control channel: the rail has no VS Code, so this stands in for the
// window ControlServer. What it PROVES is the phonebook question end to end: our
// own `dsh-adapter-vllmc/editor-tools` child has to resolve the target window
// from `$DSH_HOME/vllmc/editors`, list its tools over MCP carrying THAT window's
// bearer token, and leave the other live window's channel untouched. A wrong
// package name, a dangling import, or a resolver that dials the wrong window all
// land here — as a timeout, or as a count that should have stayed zero.
//
// Three credentials answer on this one socket, and the bearer IS the identity of
// whichever path supplied it: the focused window's phonebook entry, the UNFOCUSED
// window's entry, and the `VLLMC_EDITOR_URL`/`_TOKEN` the supervisor drops into
// dsh's environment as a fallback. Every request is served, so the counts say
// exactly which route the credential came from: a mount that answered out of the
// environment instead of the phonebook looks identical anywhere else.
const mcpStub = {
  token: randomUUID(), // the window the phonebook says the user is looking at
  otherToken: randomUUID(), // a second live window nobody asked to talk to
  envToken: randomUUID(), // the launch-environment fallback credential
  hits: { initialize: 0, toolsList: 0, toolsCall: 0, ping: 0, unauthorized: 0, otherWindow: 0, envFallback: 0 },
}
const EDITOR_TOOL = {
  name: 'rail_editor_probe',
  description: 'A rail stand-in for one real editor tool.',
  inputSchema: { type: 'object', properties: { text: { type: 'string' } }, additionalProperties: false },
}
const stub = createServer((req, res) => {
  const bearer = req.headers.authorization
  const dialed =
    bearer === `Bearer ${mcpStub.token}` ? 'own' : bearer === `Bearer ${mcpStub.otherToken}` ? 'other' : bearer === `Bearer ${mcpStub.envToken}` ? 'env' : 'none'
  if (dialed === 'other') mcpStub.hits.otherWindow++
  if (dialed === 'env') mcpStub.hits.envFallback++
  if (req.url === '/v1/ping' && req.method === 'GET') {
    if (dialed === 'none') {
      mcpStub.hits.unauthorized++
      res.writeHead(401).end()
      return
    }
    mcpStub.hits.ping++
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true, product: 'vllm-copilot-bridge', openFilesInEditor: 'code' }))
    return
  }
  if (req.url !== '/mcp' || req.method === 'DELETE') {
    res.writeHead(404).end()
    return
  }
  if (req.method !== 'POST') {
    res.writeHead(405).end()
    return
  }
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => {
    if (dialed === 'none') {
      mcpStub.hits.unauthorized++
      res.writeHead(401).end()
      return
    }
    let msg
    try {
      msg = JSON.parse(body)
    } catch {
      res.writeHead(400).end()
      return
    }
    if (msg.id === undefined) {
      res.writeHead(202).end()
      return
    }
    const result =
      msg.method === 'initialize'
        ? { protocolVersion: msg.params?.protocolVersion ?? '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'rail-mcp-stub', version: '0' } }
        : msg.method === 'tools/list'
          ? // NOT empty: a window with no tools mounts no tools, and a rail that
            // certifies a mount with nothing in it certifies a dead bar.
            { tools: [EDITOR_TOOL] }
          : msg.method === 'tools/call'
            ? { content: [{ type: 'text', text: `rail editor tool ran: ${msg.params?.name ?? '?'}` }] }
            : {}
    if (msg.method === 'initialize') mcpStub.hits.initialize++
    if (msg.method === 'tools/list') mcpStub.hits.toolsList++
    if (msg.method === 'tools/call') mcpStub.hits.toolsCall++
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }))
  })
})
await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve))
const stubUrl = `http://127.0.0.1:${stub.address().port}`

/**
 * Ledger stand-in running the REAL accept/duplicate/preReset/rejected decision
 * from the staged core (usage/ingest.js imports nothing, so it loads with no
 * node_modules). A hand-rolled dedupe here once kept the rail green while the
 * shipped decision code drifted; the rail certifies against the shipped
 * judgment or it certifies nothing.
 */
async function realLedgerRecord() {
  const ingestFile = path.join(paths.vendor.core, 'core', 'usage', 'ingest.js')
  if (!existsSync(ingestFile)) fail('the staged core carries no usage/ingest.js: run `npm run harness:stage` first')
  const { ingestExternalUsage } = await import(pathToFileURL(ingestFile).href)
  let seenIds = []
  return async (records) => {
    const { outcome, nextSeenIds } = ingestExternalUsage(records, { seenIds, barriers: {} })
    seenIds = nextSeenIds
    return outcome
  }
}

/** The handoff while no ledger exists in this process: a throw makes
 *  ingestOutbox keep every record queued, never drop one. */
const noLedger = async () => {
  throw new Error('no ledger attached in this rail process')
}
let recordSink = noLedger
const logLines = []
const log = {
  info: (m) => {
    logLines.push(m)
    console.log(`   [bridge] ${m}`)
  },
  warn: (m) => {
    logLines.push(m)
    console.log(`   [bridge warn] ${m}`)
  },
  error: (m) => console.log(`   [bridge error] ${m}`),
}

function makeBridge(editorFolder) {
  return new Bridge({
    extensionRoot: root,
    extensionVersion: mainVersion,
    paths,
    log,
    dshVersion: DSH_VERSION,
    editorWorkspaceFolder: () => editorFolder,
    registry: async () => ({
      servers: [{ id: 'rail-server', serverUrl: `${backend.url}/v1`, displayName: 'Loopback Wiretap', requestHeaders: { 'x-rail': '1' } }],
      models: [
        { id: MODEL_ID, vllmModelId: WIRE_MODEL, server: 'rail-server', displayName: 'Rail Model' },
        // Not in the wiretap's /v1/models: the core resolver the bridge runs
        // must verdict it absent and prepare must drop it from the snapshot.
        // This is the gate's only proof that resolveServedModels runs; without
        // it the served verdicts would be exercised solely by fakes echoing
        // themselves.
        { id: 'retired-model', vllmModelId: 'wire-retired', server: 'rail-server', displayName: 'Rail Retired' },
      ],
      fixEmptyToolParameters: true,
    }),
    choices: () => ({ defaultModelId: MODEL_ID, drainTimeoutMs: 5000 }),
    recordUsage: (records) => recordSink(records),
    // Its PRESENCE is what makes the bridge mount the editor tool child at all
    // (a headless prepare composes no editor mount); its value travels only into
    // dsh's environment as the fallback credential, which the certification below
    // counts and requires to stay unused: the phonebook is what must answer.
    controlEndpoint: () => ({ url: stubUrl, token: mcpStub.envToken }),
  })
}

const bridge = makeBridge(workspaceA)
// The editor phonebook, published exactly the way the extension publishes it —
// and BEFORE the spawn, because a window's control channel exists before its
// harness does: one file per VS Code window carrying that window's pid, control
// URL, its OWN bearer token, and the folders it has open. Two windows, because a
// one-entry phonebook cannot tell a router from a hard-coded URL.
registerEditorWindow(paths.editorsDir, 'rail-window-a', {
  pid: process.pid,
  url: stubUrl,
  token: mcpStub.token,
  folders: [workspaceA],
  focusedAt: Date.now(),
})
registerEditorWindow(paths.editorsDir, 'rail-window-b', {
  pid: process.pid,
  url: stubUrl,
  token: mcpStub.otherToken,
  folders: [workspaceB],
  focusedAt: Date.now() - 60_000,
})
let prepared
try {
  prepared = await bridge.prepare()
} catch (err) {
  await backend.close()
  fail(`prepare with dsh ${DSH_VERSION} against vLLM-Copilot ${mainVersion}`, err.message)
}
ok('prepare', `dsh ${prepared.dshVersion}, core ${prepared.coreVersion}, snapshot v${prepared.snapshotVersion}, ${prepared.rowsDisabled} rows disabled`)
// The web composition is the only one that carries the excluded rows this count
// covers. Current overlay source emits twelve: eleven named `PRIVACY_ROWS` plus
// the `ui-settings-account` dependent. The minimum below is a loose historical
// tripwire, not an exact set assertion: losing one row while another appears can
// still pass it. Until the rail compares the composed ids and values, only the
// generator's strict named-row drift verdict is exact about those names.
if (prepared.rowsDisabled < 11) fail('overlay disabled fewer privacy rows than certified', prepared.rowsDisabled)

const snapshot = JSON.parse(readFileSync(paths.snapshot, 'utf8'))
// Snapshot ids are display keys since 0.0.12 (dsh prints the id as the active
// model; registry ids embed hostnames).
if (snapshot.defaultModelId !== 'Rail Model') fail('snapshot default model is not the configured one', snapshot.defaultModelId)
{
  const modelIds = snapshot.config.models.map((m) => m.id)
  if (!modelIds.includes('Rail Model')) fail('snapshot lost the model the server serves', modelIds)
  if (modelIds.includes('Rail Retired')) {
    fail(
      'the core resolver did not prune the model the wiretap does not serve',
      modelIds,
    )
  }
  if (!prepared.warnings.some((w) => w.includes('Rail Retired'))) {
    fail('pruning the absent model happened without a warning the user can read', prepared.warnings)
  }
  ok('served catalog', 'the real core resolver pruned the unserved model and said why')
}

const url = await bridge.start().catch((err) => fail('web boot', err.message))
if (!/^http:\/\/127\.0\.0\.1:\d+\/?\?token=/.test(url)) fail('discovered URL is not a loopback token URL', url)
ok('start', `URL ${url.replace(/\?.*$/, '?<token redacted>')}`)

const state = classifyPidRecord(paths.pid)
if (state.kind !== 'live') fail('the running harness is not recorded as live', state)
if (!(await probeHarness(state.record.url))) fail('the recorded URL does not answer', state.record.pid)
ok('pid record', `pid ${state.record.pid} answers its port`)

// Second window: must reuse, not spawn a rival harness or kill the first.
const second = makeBridge(workspaceB)
const url2 = await second.start().catch((err) => fail('second window start', err.message))
if (!second.supervisor.adopted) fail('second window spawned a rival harness instead of adopting')
if (url2 !== url) fail('second window reports a different URL', url2)
ok('adoption', 'second window reused the running harness')

// Workspace handoff, live. The harness UI has no server-side notion of "the
// folder this client is working in": a new session lands in whichever
// registered folder has the newest activity, so a folder that is not in
// dsh's own registry simply does not exist for the user. Both windows must
// therefore get their folder registered — the window that SPAWNED the harness
// and the window that ADOPTED it — and it has to go in through dsh's own
// registry, because a file written under a running harness is invisible to
// its in-memory state and gets clobbered by its next save.
{
  const registryFile = path.join(paths.root, 'storages', 'workspace.json')
  const spell = (p) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  // Read straight from the bytes, and NOT through `readSessionRegistry`: a rail
  // that borrows the reader it is auditing proves nothing about the file dsh
  // actually wrote. Since dsh 0.4.0 the workspace row carries no path; it names a
  // `defaultEnvironmentId` and the directory is a `kind: dir` resource of that
  // environment, so the folder is followed through the table the same way a user
  // in the sidebar would meet it. Pre-0.4.0 rows keep their own path.
  const readStore = () => {
    try {
      return JSON.parse(readFileSync(registryFile, 'utf8'))
    } catch {
      return undefined
    }
  }
  const rowFolder = (row, tables) => {
    if (typeof row?.path === 'string') return row.path
    const resources = tables.environments?.[row?.defaultEnvironmentId]?.resources
    return (Array.isArray(resources) ? resources : []).find((resource) => resource?.kind === 'dir' && typeof resource.path === 'string')?.path
  }
  const entries = () => {
    const tables = readStore()?.tables ?? {}
    return Object.entries(tables.workspaces ?? {}).map(([id, row]) => ({ id, row, folder: rowFolder(row, tables) }))
  }
  const folders = () => entries().map((entry) => entry.folder)
  const registered = (folder) => folders().some((p) => typeof p === 'string' && spell(p) === spell(folder))
  const awaitRow = async (folder, label) => {
    const deadline = Date.now() + 20_000
    while (!registered(folder) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 500))
    if (!registered(folder)) {
      await backend.close()
      stub.close()
      fail(`${label}: "${path.basename(folder)}" never reached dsh's workspace registry`, {
        folder,
        registry: folders(),
      })
    }
  }
  await awaitRow(workspaceA, 'workspace handoff (spawning window)')
  await awaitRow(workspaceB, 'workspace handoff (adopting window)')
  // dsh canonicalizes with realpath, so the row is a spelling dsh itself can
  // attach a session to - the lesson the hand-written registry writer learned
  // the hard way from a lowercase drive letter. And dsh PREPENDS a new
  // workspace to its order, which is what a UI "Add folder" click does: proof
  // the row came from dsh's registry and not from somebody editing its file.
  const store = readStore()
  const entryOf = (folder) => entries().find((entry) => typeof entry.folder === 'string' && spell(entry.folder) === spell(folder))
  if (!entryOf(workspaceB)?.row?.createdAt) fail('the adopting window row has no createdAt, so dsh did not create it', entryOf(workspaceB)?.row)
  if (store.global?.workspaceIds?.[0] !== entryOf(workspaceB)?.id) {
    fail('dsh did not lead its own registry order with the folder the adopting window handed over', store.global?.workspaceIds)
  }
  // Both windows now re-hand the SAME folders, which is exactly what a click
  // back into a window does: the panel-visible and window-focus triggers push
  // again. dsh's createCanonical answers a path it already owns with the
  // EXISTING entity - no write, no reorder, and above all no fresh `sessionIds`,
  // which would orphan every session in the folder the user is standing in. An
  // acknowledged success from each window plus byte-identical storage is the
  // whole claim, and it is the claim the file-writing design could never make.
  const before = readFileSync(registryFile, 'utf8')
  const acks = () => logLines.filter((m) => m.includes('registered for this window')).length
  const first = acks()
  await second.useEditorWorkspace()
  await bridge.useEditorWorkspace()
  if (first !== 2 || acks() !== 4) {
    fail('a window re-handing a folder the harness already knows did not come back as a success', { first, after: acks() })
  }
  await new Promise((r) => setTimeout(r, 1500))
  if (readFileSync(registryFile, 'utf8') !== before) {
    fail('re-handing a known folder rewrote dsh workspace registry, which resets its sessions', { folder: path.basename(workspaceB) })
  }
  if (entries().length !== 2) fail('a re-hand created a duplicate workspace row', folders())
  ok('workspace handoff', `both folders registered by dsh itself (${entries().length} row(s), latest folder first), and a re-hand changed nothing on disk`)
}

// The editor tool mount must survive REAL composition, not just overlay text
// math: dsh has to resolve the generated `vllmc-editor-tools` preset child
// (`dsh-adapter-vllmc/editor-tools`), and that child lists the window's tools by
// reading the phonebook and dialing the window it found. The profile carries
// NEITHER an address NOR a credential any more, so this is the only place the
// whole chain — generated row, package resolve, phonebook read, bearer header —
// is certified together. Wrong indent, a wrong package name or a dangling import
// all land here as a timeout; a resolver that picks the wrong window lands here
// as a dial with the other window's token.
{
  const profile = readFileSync(path.join(paths.profile, 'cordis.patch.yml'), 'utf8')
  // The law the phonebook exists for: one dsh serves every window, so a composed
  // profile that names one window's loopback port or carries its bearer token
  // makes that window own every other window's editor.
  for (const leak of [stubUrl, stubUrl.replace(/^http:\/\//, ''), mcpStub.token, mcpStub.otherToken, 'Bearer', 'authorization']) {
    if (profile.includes(leak)) fail('the composed profile carries an editor address or credential', { leak })
  }
  const deadline = Date.now() + 60_000
  while (mcpStub.hits.toolsList === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 1000))
  if (mcpStub.hits.toolsList === 0) {
    await backend.close()
    stub.close()
    fail(
      'editor tool mount',
      mcpStub.hits.unauthorized
        ? 'the harness dialed an editor window WITHOUT a valid bearer token (phonebook token or header wiring broken)'
        : 'the harness never listed the editor window tools (preset child not resolved, or the phonebook unreadable from the dsh process: re-certify the timing)',
    )
  }
  // The counts are the contract, not decoration. `tools/list` is the mount: our
  // child speaks no `initialize`, so a nonzero initialize means the retired
  // upstream MCP client crept back into the composition, and a dial carrying the
  // UNFOCUSED window's token means the resolver answered for the wrong window.
  if (mcpStub.hits.unauthorized > 0) fail('the harness dialed an editor window without a valid bearer token', mcpStub.hits)
  if (mcpStub.hits.otherWindow > 0) fail('the harness dialed the editor window the user is not looking at', mcpStub.hits)
  if (mcpStub.hits.envFallback > 0) {
    fail('the harness answered out of VLLMC_EDITOR_URL/_TOKEN instead of the editor phonebook', mcpStub.hits)
  }
  if (mcpStub.hits.initialize > 0) fail('the retired dsh-mcp-client is mounted again: our tool child sends no initialize', mcpStub.hits)
  ok(
    'editor tool mount',
    `tools/list x${mcpStub.hits.toolsList} against the focused window, unauthorized ${mcpStub.hits.unauthorized}, wrong-window ${mcpStub.hits.otherWindow}, out-of-environment ${mcpStub.hits.envFallback}, initialize ${mcpStub.hits.initialize}; the profile carries no address or token`,
  )
}

// Editor-open bridge certification: proves both the client bundle is enrolled in
// `__DSH_BOOT__` and the host route `/api/vllmc.editor-status` reaches an editor
// window through the phonebook (catches upstream DSH API drift). A request that
// names no folder belongs to the window the phonebook says the user last focused,
// so this is also the second proof that the resolver reads the book: a route
// falling back to the launch environment would answer with the env token here.
{
  const before = { ...mcpStub.hits }
  const baseUrl = url.replace(/\?.*$/, '').replace(/\/$/, '')
  const pageRes = await fetch(url, { redirect: 'manual' })
  const cookie = (pageRes.headers.getSetCookie?.() ?? [])
    .map((c) => c.split(';', 1)[0])
    .filter(Boolean)
    .join('; ')
  const htmlRes = pageRes.status >= 300 && pageRes.status < 400
    ? await fetch(baseUrl + '/', { headers: cookie ? { cookie } : {} })
    : pageRes
  const html = await htmlRes.text()
  if (!html.includes('dsh-adapter-vllmc/client.js')) {
    fail('web boot HTML missing dsh-adapter-vllmc/client.js', html.slice(0, 400))
  }
  const statusRes = await fetch(`${baseUrl}/api/vllmc.editor-status`, {
    headers: cookie ? { cookie } : {},
  })
  const statusBody = await statusRes.json().catch(() => null)
  if (!statusRes.ok || !statusBody || statusBody.available !== true || statusBody.mode !== 'code') {
    fail('editor-open host route failed live bridge probe', { status: statusRes.status, body: statusBody })
  }
  ok('editor-open bridge', 'client bundle in __DSH_BOOT__ and /api/vllmc.editor-status reached control channel (mode=code)')
  if (mcpStub.hits.otherWindow !== before.otherWindow || mcpStub.hits.envFallback !== before.envFallback) {
    fail('the editor-open route reached its editor window through the wrong credential', { before, after: mcpStub.hits })
  }
}

// A pid that is alive but does not answer must never be adopted: that is a
// recycled pid belonging to somebody else's program.
const stranger = spawn(process.execPath, ['-e', 'setTimeout(()=>{},20000)'], { stdio: 'ignore', windowsHide: true })
stranger.unref()
try {
  writeFileSync(paths.pid, JSON.stringify({ pid: stranger.pid, startedAt: new Date().toISOString(), profile: PROFILE, dshVersion: DSH_VERSION, url: 'http://127.0.0.1:9/?token=wrong' }))
  const probe = await probeHarness('http://127.0.0.1:9/?token=wrong')
  if (probe) fail('a dead port answered the probe')
  ok('probe', 'an unanswered port is not adopted')
} finally {
  stranger.kill()
  // Put the honest record back: the rail overwrote it to simulate a stranger.
  writeFileSync(paths.pid, JSON.stringify({ ...state.record, url }))
}

// Usage handoff, written by the STAGED plugin module, which is the file that
// actually runs inside the dsh process. A turn driven from the harness UI is
// Step 4's job (the web profile takes no subcommand: the profile is the entry
// mode), so this proves the cross-process record contract, not the UI.
const stagedWriter = path.join(paths.vendor.adapter, 'usage-convert.js')
if (!existsSync(stagedWriter)) fail(`staged plugin missing at ${stagedWriter}`)
const { writeUsageRecord } = await import(pathToFileURL(stagedWriter).href)
writeUsageRecord(paths.outbox, {
  sessionId: 'rail-session',
  purpose: 'agent',
  model: 'Rail Model',
  wireModelId: WIRE_MODEL,
  elapsedMs: 1234,
  lastRequest: {
    serverUrl: `${backend.url}/v1`,
    modelId: WIRE_MODEL,
    timestamp: Date.now(),
    promptTokens: 1200,
    completionTokens: 80,
    totalTokens: 1280,
    cachedTokens: 0,
    reasoningTokens: 12,
    totalTimeMs: 1234,
  },
})
ok('request path', `harness up on the bridge profile, snapshot v${snapshot.version} in force`)

const outboxFiles = () => readdirSync(paths.outbox).filter((f) => f.endsWith('.json'))
const before = outboxFiles()
if (before.length === 0) fail('usage outbox received no completed-request record')
const kept = path.join(work, 'replay-record.json')
copyFileSync(path.join(paths.outbox, before[0]), kept)
ok('outbox', `${before.length} record(s) written by the plugin`)

// No ledger available: records must wait, never be dropped.
recordSink = noLedger
const deferred = await bridge.ingest()
if (deferred.deferred !== before.length || outboxFiles().length !== before.length) {
  fail('records were not preserved while no ledger accepts them', deferred)
}
ok('ingest without a ledger', `${deferred.deferred} record(s) kept for later`)

recordSink = await realLedgerRecord()
const firstPass = await bridge.ingest()
if (firstPass.accepted !== before.length || outboxFiles().length !== 0) {
  fail('records were not handed over exactly once', firstPass)
}
ok('ingest with a ledger', `${firstPass.accepted} record(s) accepted, outbox empty`)

// A replayed record (crash between ack and delete) must dedup, not double count.
copyFileSync(kept, path.join(paths.outbox, 'replayed.json'))
const replay = await bridge.ingest()
if (replay.duplicate !== 1 || replay.accepted !== 0) fail('a replayed record was counted twice', replay)
ok('idempotence', 'replayed record recognized as duplicate')

const stopped = await bridge.stop()
if (!stopped.drained) fail('stop reported undrained requests', stopped)
if (existsSync(paths.pid)) fail('pid file survived stop()')
if (classifyPidRecord(paths.pid).kind !== 'none') fail('pid record still readable after stop')
// The file vanishing is not the proof; the PROCESS dying is. A stop that
// deletes records around a live harness is the orphan factory.
if (isProcessAlive(state.record.pid)) fail('the harness process survived stop()', state.record.pid)
ok('stop', 'pid cleared, process gone, nothing in flight')

await backend.close()
stub.close()
console.log(`\nPASS: gate 3 holds for dsh ${DSH_VERSION} with vLLM-Copilot core ${mainVersion}`)
