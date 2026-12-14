// extract-lsp.mjs — headless LSP call-graph extractor for Rust (rust-analyzer)
// and C/C++ (clangd). Part of the portable structural-review toolchain: this
// script only produces the canonical graph JSON that analyze.mjs reads.
//
// usage: node extract-lsp.mjs --project=DIR [--src=src/] --lang=rust|cpp
//        [--cmd=rust-analyzer] [--args=--,--] [--compile-commands=DIR]
//        [--ext=.rs] [--wait-ms=8000] [--timeout-ms=15000]
//        [--out=.tools/structural/graph.json]
//
// --src:    comma-separated path prefixes counted as production code.
// --lang:   rust|cpp. Omit only when --cmd and --ext are both given (an
//           unlisted language on a server that speaks LSP 3.17 callHierarchy).
// --wait-ms:  indexing readiness wait. The run finishes early once every
//           `$/progress` token that began has ended and progress stays quiet
//           for 400ms; capped at this value.
// --timeout-ms: per-LSP-request timeout. A slow file degrades to fewer edges,
//           never to a hung run.
//
// Pure node stdlib: no npm dependencies, no build step, no project mutation.
// Determinism: byte-exact JSON-RPC framing (Buffer offsets, never string
// lengths), sorted walk, sorted node/edge output, codepoint comparator.
// Run twice and `cmp` the output before trusting any report.

import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, readdirSync, mkdirSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const argVal = (name, dflt) => {
  const a = argv.find((s) => s.startsWith(`--${name}=`));
  return a ? a.split('=').slice(1).join('=') : dflt;
};
const hasFlag = (name) => argv.includes(`--${name}`);

const USAGE = `usage: node extract-lsp.mjs [--project=DIR] [--src=DIRS] --lang=rust|cpp [options]

  --project=DIR            project root (default: .)
  --src=DIRS               comma-separated production source prefixes (default: src)
  --lang=rust|cpp          selects defaults for --cmd/--ext/--wait-ms
  --cmd=BIN                LSP server binary (default: rust-analyzer | clangd)
  --args=A,B               extra LSP server args, comma-separated
  --compile-commands=DIR   clangd: append --compile-commands-dir=DIR
  --ext=.a,.b              file extensions to collect
                           (default: .rs | .c,.cc,.cpp,.cxx,.h,.hh,.hpp,.hxx)
  --wait-ms=MS             indexing readiness wait (default: 8000 rust, 3000 cpp)
  --timeout-ms=MS          per-LSP-request timeout (default: 15000)
  --out=PATH               graph output (default: .tools/structural/graph.json)

Emits the canonical graph schema consumed by analyze.mjs. Deterministic: run
twice and cmp. Requires rust-analyzer or clangd on PATH.`;

if (hasFlag('help')) { console.log(USAGE); process.exit(0); }

const PROJECT = argVal('project', '.');
const SRC_PREFIXES = argVal('src', 'src').split(',').map((s) => s.trim()).filter(Boolean);
const LANG = argVal('lang', '').toLowerCase();
const OUT = argVal('out', path.join('.tools', 'structural', 'graph.json'));
const TIMEOUT_MS = parseInt(argVal('timeout-ms', '15000'), 10);
const QUIET_MS = 400; // progress must stay silent this long before we proceed

const LANG_DEFAULTS = {
  rust: { cmd: 'rust-analyzer', ext: '.rs', wait: 8000, languageId: 'rust' },
  cpp: {
    cmd: 'clangd',
    ext: '.c,.cc,.cpp,.cxx,.h,.hh,.hpp,.hxx',
    wait: 3000,
    languageId: 'cpp',
  },
};
const langDefaults = LANG ? LANG_DEFAULTS[LANG] : null;
const fail = (msg) => { console.error(`extract-lsp: ${msg}`); process.exit(1); };
if (LANG && !langDefaults) fail(`unknown --lang=${LANG} (rust|cpp, or omit --lang and pass --cmd with --ext)`);
if (!langDefaults && !(argVal('cmd', '') && argVal('ext', ''))) {
  fail('--lang=rust|cpp is required unless both --cmd and --ext are given\n\n' + USAGE);
}
const CMD = argVal('cmd', langDefaults ? langDefaults.cmd : '');
const EXTS = new Set(argVal('ext', langDefaults ? langDefaults.ext : '')
  .split(',').map((s) => s.trim()).filter(Boolean).map((s) => (s.startsWith('.') ? s : `.${s}`)).map((s) => s.toLowerCase()));
const LANGUAGE_ID = LANG === 'cpp' ? 'cpp' : LANG === 'rust' ? 'rust' : (argVal('ext', '').includes('.rs') ? 'rust' : 'cpp');
const WAIT_MS = parseInt(argVal('wait-ms', String(langDefaults ? langDefaults.wait : 5000)), 10);
const SERVER_ARGS = argVal('args', '').split(',').map((s) => s.trim()).filter(Boolean);
const COMPILE_DB = argVal('compile-commands', '');
if (COMPILE_DB) SERVER_ARGS.push(`--compile-commands-dir=${COMPILE_DB}`);

try { process.chdir(PROJECT); } catch { fail(`cannot enter --project=${PROJECT}`); }
const norm = (f) => f.split(path.sep).join('/').replaceAll('\\', '/');
const rel = (f) => norm(path.relative(process.cwd(), f));
// Deterministic comparator: codepoint order, locale-independent output.
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const warn = (m) => console.error(`extract-lsp: ${m}`);

// ---------- collect source files ----------
const SKIP_DIRS = new Set(['target', 'build', 'node_modules', '.git', '.tools']);
function collect(prefix) {
  const abs = path.resolve(process.cwd(), prefix);
  if (!existsSync(abs)) { warn(`--src prefix not found: ${prefix}`); return []; }
  if (statSync(abs).isFile()) {
    return EXTS.has(path.extname(abs).toLowerCase()) ? [rel(abs)] : [];
  }
  const out = [];
  const stack = [abs];
  while (stack.length) {
    const dir = stack.pop();
    let entries = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    entries.sort((a, b) => cmp(a.name, b.name));
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) stack.push(p); continue; }
      if (!e.isFile()) continue;
      if (!EXTS.has(path.extname(e.name).toLowerCase())) continue;
      out.push(rel(p));
    }
  }
  return out;
}
const FILES = [...new Set(SRC_PREFIXES.flatMap(collect))].sort(cmp);
if (!FILES.length) {
  fail(`no ${[...EXTS].sort(cmp).join(', ')} files under --src=${SRC_PREFIXES.join(',')} in ${process.cwd()}`);
}

// ---------- LSP 3.17 client over stdio ----------
const ROOT_URI = pathToFileURL(process.cwd()).href;
const child = spawn(CMD, SERVER_ARGS, { cwd: process.cwd(), stdio: ['pipe', 'pipe', 'pipe'] });
const stderrTail = [];
let exited = false;
let exitInfo = null;

child.on('error', (e) => {
  const hint = LANG === 'cpp' || CMD === 'clangd'
    ? 'install clangd (LLVM) or pass --cmd=<binary>'
    : 'install rust-analyzer (rustup component add rust-analyzer) or pass --cmd=<binary>';
  fail(`cannot spawn LSP server '${CMD}'${e?.code === 'ENOENT' ? ' (ENOENT: not found on PATH)' : ` (${e?.message ?? e})`} - ${hint}`);
});
child.stderr.on('data', (d) => {
  for (const line of String(d).split(/\r?\n/).filter(Boolean)) {
    stderrTail.push(line);
    if (stderrTail.length > 60) stderrTail.shift();
  }
});
child.on('exit', (code, signal) => {
  exited = true;
  exitInfo = `code=${code} signal=${signal}`;
  for (const [, p] of pending) { clearTimeout(p.timer); p.reject(new Error(`LSP server exited (${exitInfo})`)); }
  pending.clear();
});

let nextId = 0;
const pending = new Map(); // id -> { resolve, reject, timer, method }

function writeMsg(msg) {
  const body = Buffer.from(JSON.stringify(msg), 'utf8');
  // Content-Length counts BYTES, so the header is built from the buffer length.
  child.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
  child.stdin.write(body);
}
function request(method, params) {
  return new Promise((resolve, reject) => {
    if (exited) { reject(new Error(`LSP server exited (${exitInfo})`)); return; }
    const id = ++nextId;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`timeout after ${TIMEOUT_MS}ms: ${method}`));
    }, TIMEOUT_MS);
    pending.set(id, { resolve, reject, timer, method });
    try { writeMsg({ jsonrpc: '2.0', id, method, params }); }
    catch (e) { clearTimeout(timer); pending.delete(id); reject(e); }
  });
}
const notify = (method, params) => { try { writeMsg({ jsonrpc: '2.0', method, params }); } catch { /* dead pipe */ } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Server-to-client requests must be answered or both servers stall forever.
function onServerRequest(msg) {
  try { writeMsg({ jsonrpc: '2.0', id: msg.id, result: null }); } catch { /* dead pipe */ }
}

// $/progress bookkeeping: readiness = every begun token ended, then silence.
const progress = { open: new Set(), seen: false, lastQuiet: 0 };
function onMessage(msg) {
  if (msg.method && msg.id !== undefined && msg.id !== null) { onServerRequest(msg); return; }
  if (msg.id !== undefined && msg.id !== null) {
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.code} ${msg.error.message}`));
    else p.resolve(msg.result);
    return;
  }
  if (msg.method !== '$/progress') return; // notifications (diagnostics, showMessage) are noise here
  const v = msg.params?.value;
  const kind = v?.kind;
  if (kind !== 'begin' && kind !== 'report' && kind !== 'end') return;
  const tok = String(msg.params?.token ?? '');
  progress.seen = true;
  progress.lastQuiet = Date.now();
  if (kind === 'end') progress.open.delete(tok); else progress.open.add(tok);
}

// Byte-offset framing: a multi-byte UTF-8 payload must never split on length.
let inbuf = Buffer.alloc(0);
child.stdout.on('data', (chunk) => {
  inbuf = Buffer.concat([inbuf, chunk]);
  for (;;) {
    const head = inbuf.indexOf('\r\n\r\n');
    if (head < 0) break;
    const header = inbuf.subarray(0, head).toString('ascii');
    const m = /content-length:\s*(\d+)/i.exec(header);
    const bodyStart = head + 4;
    if (!m) { inbuf = inbuf.subarray(bodyStart); continue; }
    const len = parseInt(m[1], 10);
    if (inbuf.length < bodyStart + len) break;
    const body = inbuf.subarray(bodyStart, bodyStart + len).toString('utf8');
    inbuf = inbuf.subarray(bodyStart + len);
    let msg;
    try { msg = JSON.parse(body); } catch { continue; }
    onMessage(msg);
  }
});

async function waitReady() {
  const deadline = Date.now() + WAIT_MS;
  while (Date.now() < deadline) {
    await sleep(100);
    if (progress.seen && progress.open.size === 0 && Date.now() - progress.lastQuiet >= QUIET_MS) return;
  }
}

async function shutdown() {
  try { await request('shutdown', null); } catch { /* already gone */ }
  notify('exit', null);
  if (!exited) {
    await Promise.race([new Promise((r) => child.once('exit', r)), sleep(500)]);
    if (!exited) { try { child.kill('SIGTERM'); } catch { /* already gone */ } }
  }
  try { child.stdin.end(); } catch { /* already gone */ }
}

// ---------- symbol -> node ----------
const KIND_CALLABLE = new Set([6, 9, 12]); // Method, Constructor, Function
const KIND_CONTAINER = new Set([2, 3, 5, 11, 23]); // Module, Namespace, Class, Interface, Struct
const nodes = new Map(); // id -> {id,file,name,line}
const selPos = new Map(); // id -> {line,character} (0-based, for callHierarchy)

function addSymbol(file, sym, container) {
  const sel = sym.selectionRange ?? sym.location?.range; // DocumentSymbol vs SymbolInformation
  const start = sel?.start ?? null;
  if (start && KIND_CALLABLE.has(sym.kind)) {
    // Qualified with its container chain (mod#Type#method) so same-named impls
    // in one file stay distinct instead of collapsing into one fake mega-node.
    const name = container ? `${container}#${sym.name}` : sym.name;
    const id = `${file}::${name}`;
    if (!nodes.has(id)) {
      nodes.set(id, { id, file, name, line: start.line + 1 });
      selPos.set(id, { line: start.line, character: start.character ?? 0 });
    }
  }
  const next = KIND_CONTAINER.has(sym.kind) ? (container ? `${container}#${sym.name}` : sym.name) : container;
  for (const c of sym.children ?? []) addSymbol(file, c, next);
}

// ---------- target mapping ----------
const fileUri = new Map(); // rel path -> uri
const collected = new Set();
const byLine = new Map(); // "file\0line" -> id
const byName = new Map(); // "file\0bareName" -> id | null (null = ambiguous)

const uriToRel = (uri) => {
  let abs;
  try { abs = fileURLToPath(uri); } catch { return null; }
  if (!abs || !path.isAbsolute(abs)) return null;
  const r = rel(path.resolve(abs));
  if (!r || r.startsWith('..')) return null; // outside the repo: external, not unresolved
  return collected.has(r) ? r : null;
};
const bareName = (n) => String(n ?? '').replace(/\s*\(.*$/, '').split('<')[0].split('::').filter(Boolean).pop() ?? '';

// Rust: `static mut` is the file-scope mutable state the state test wants.
// C++: a column-0, non-const definition that ends in ';' and opens no block.
function fileMutable(file, text) {
  if (LANGUAGE_ID === 'rust') return /\bstatic\s+mut\b/.test(text);
  for (const line of text.split(/\r?\n/)) {
    if (!/^[A-Za-z_]/.test(line)) continue;
    if (/^(const|constexpr|extern|typedef|using|namespace|class|struct|enum|union|template|public|private|protected|friend|static_assert)\b/.test(line)) continue;
    if (/[{(]\s*$/.test(line)) continue; // block opener: function or class, not a global
    if (/^[\w:<>,*&\s]+[\w>]\s+\**\w+\s*(?:=[^=][^;]*)?;/.test(line)) return true;
  }
  return false;
}

const callDir = new Map(); // "from\0to" -> count
const stats = { files: 0, nodes: 0, call: 0, callSame: 0, unresolved: 0, external: 0, patches: 0 };
function addCall(a, b) {
  if (a === b || !nodes.has(a) || !nodes.has(b)) return;
  const k = `${a}\u0000${b}`;
  callDir.set(k, (callDir.get(k) ?? 0) + 1);
}

// ---------- run ----------
let initResult;
try {
  initResult = await request('initialize', {
    processId: process.pid,
    rootUri: ROOT_URI,
    workspaceFolders: [{ uri: ROOT_URI, name: path.basename(process.cwd()) }],
    capabilities: {
      textDocument: {
        documentSymbol: { hierarchicalDocumentSymbolSupport: true },
        callHierarchy: {},
      },
    },
  });
  notify('initialized', {});

  for (const f of FILES) {
    let text;
    try { text = readFileSync(f, 'utf8'); } catch { continue; }
    // CRLF -> LF keeps line numbers identical and character offsets stable.
    const uri = pathToFileURL(path.resolve(process.cwd(), f)).href;
    fileUri.set(f, uri);
    collected.add(f);
    notify('textDocument/didOpen', {
      textDocument: { uri, languageId: LANGUAGE_ID, version: 1, text: text.replace(/\r\n/g, '\n') },
    });
  }
  stats.files = collected.size;
  if (!stats.files) fail('no file could be opened');

  await waitReady();

  for (const f of [...collected].sort(cmp)) {
    let syms = null;
    try { syms = await request('textDocument/documentSymbol', { textDocument: { uri: fileUri.get(f) } }); }
    catch (e) { warn(`documentSymbol ${f}: ${e.message}`); continue; }
    for (const s of syms ?? []) addSymbol(f, s, null);
  }
  stats.nodes = nodes.size;

  for (const [id, n] of [...nodes].sort((a, b) => cmp(a[0], b[0]))) {
    const lk = `${n.file}\u0000${n.line}`;
    if (!byLine.has(lk)) byLine.set(lk, id);
    const bare = n.name.includes('#') ? n.name.slice(n.name.lastIndexOf('#') + 1) : n.name;
    const nk = `${n.file}\u0000${bare}`;
    byName.set(nk, byName.has(nk) ? null : id); // ambiguous name: never guess
  }

  let hierarchyWarned = false;
  for (const id of [...nodes.keys()].sort(cmp)) {
    const n = nodes.get(id);
    const pos = selPos.get(id);
    let items = [];
    try {
      items = (await request('textDocument/prepareCallHierarchy', {
        textDocument: { uri: fileUri.get(n.file) }, position: pos,
      })) ?? [];
    } catch (e) {
      if (!hierarchyWarned) { warn(`prepareCallHierarchy unavailable (${e.message}) - no call edges from here on`); hierarchyWarned = true; }
      continue;
    }
    for (const item of items) {
      let outs = [];
      try { outs = (await request('callHierarchy/outgoingCalls', { item })) ?? []; }
      catch (e) { warn(`outgoingCalls ${id}: ${e.message}`); continue; }
      for (const o of outs) {
        const to = o?.to;
        if (!to) continue;
        const tf = uriToRel(to.uri);
        if (!tf) { stats.external++; continue; } // third-party / std / header outside --src
        const tl = (to.selectionRange?.start?.line ?? to.range?.start?.line ?? -1) + 1;
        let target = byLine.get(`${tf}\u0000${tl}`) ?? null;
        if (!target) {
          const cand = byName.get(`${tf}\u0000${bareName(to.name)}`);
          if (cand) target = cand;
        }
        if (!target) { stats.unresolved++; continue; }
        if (target === id) { stats.call++; stats.callSame++; continue; } // self-recursion: resolved, no self-loop edge
        addCall(id, target);
        stats.call++;
        if (nodes.get(target).file === n.file) stats.callSame++;
      }
    }
  }

  await shutdown();
} catch (e) {
  await shutdown().catch(() => {});
  if (stderrTail.length) console.error(stderrTail.slice(-8).join('\n'));
  fail(`${e.message}`);
}

// ---------- emit canonical JSON ----------
const callList = [];
for (const [k, w] of callDir) {
  const [from, to] = k.split('\u0000');
  callList.push({ from, to, w });
}
callList.sort((a, b) => cmp(a.from, b.from) || cmp(a.to, b.to));
const nodeList = [...nodes.values()].sort((a, b) => cmp(a.id, b.id));
const fileMeta = [...collected].sort(cmp).map((p) => {
  let text = '';
  try { text = readFileSync(p, 'utf8'); } catch { /* unreadable: not mutable by proof */ }
  let fns = 0;
  for (const n of nodeList) if (n.file === p) fns++;
  return { path: p, fns, mutable: fileMutable(p, text) };
});
fileMeta.sort((a, b) => cmp(a.path, b.path));

const graph = {
  meta: {
    extractor: 'extract-lsp', project: path.basename(path.resolve('.')),
    lang: LANG || 'custom', cmd: CMD, stats,
  },
  nodes: nodeList,
  calls: callList,
  patches: [],
  files: fileMeta,
};
mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
writeFileSync(OUT, JSON.stringify(graph, null, 1));
console.log(`extract-lsp: ${nodeList.length} nodes, ${callList.length} call pairs, 0 patch pairs -> ${OUT}`);
console.log(`stats: ${JSON.stringify(stats)}`);
if (initResult?.serverInfo?.name) console.log(`server: ${initResult.serverInfo.name} ${initResult.serverInfo.version ?? ''}`.trim());
