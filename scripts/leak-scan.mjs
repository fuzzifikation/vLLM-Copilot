/**
 * Leak rail: no credential, no infrastructure name, no home path leaves this repo.
 *
 * Why this exists next to the scan that `vsce package` already runs: VSCE runs
 * secretlint over the STAGED VSIX, and `.vscodeignore` keeps `test/`, `docs/`,
 * `scripts/`, `bench/` and `AGENTS.md` out of the package. Two real leaks this
 * repository shipped lived in exactly those excluded folders (a Windows account
 * name in a redaction fixture, an operator home path in a pasted field report),
 * and secretlint's preset cannot see either class anyway: it matches credential
 * formats, not hostnames, not home paths, not the name of the machine.
 * AGENTS.md makes "keys or server hostnames in tracked files" a stop-the-line
 * event; this file is the machine that enforces it instead of a hope.
 *
 * Hard failures (exit 1) - each is a shape that has no business in a public repo:
 *   credential    a key, token, PEM block, JWT, basic-auth URL or credential-context entropy
 *   host          a dotted hostname outside ALLOWED_HOSTS and outside the reserved TLDs
 *   home-path     a user home directory whose owner is not a documented fixture name
 *   address       a CGNAT/link-local address, or any public address inside a URL
 * Reported, never failed - legitimate content that a human should still see:
 *   rfc1918       example LAN addresses in docs and fixtures (RFC 1918 is reserved)
 *   email         addresses that ship with author metadata and third-party notices
 *
 * `--history` adds every line ever added on any ref, as a census: history is
 * published and (per the ruling in docs/code-review.md) not ours to rewrite, so
 * only a credential shape there is actionable. `--json` dumps the findings.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const TEXT_EXT = new Set(['.ts', '.js', '.mjs', '.cjs', '.json', '.md', '.yml', '.yaml', '.txt', '.html', '.css', '.ps1', '.sh', '.py', '.toml', '.cjs', '.code-workspace', '.ignore', '.gitignore', '.vscodeignore', '.npmignore']);
const SELF = 'scripts/leak-scan.mjs';

export const SECRET_RULES = [
  ['pem-private-key', /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/],
  ['openai-style-key', /\bsk-(?:proj-|or-v1-|ant-)?[A-Za-z0-9_-]{16,}\b/],
  ['github-token', /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/],
  ['aws-access-key', /\b(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}\b/],
  ['google-api-key', /\bAIza[0-9A-Za-z_-]{30,}\b/],
  ['huggingface-token', /\bhf_[A-Za-z0-9]{20,}\b/],
  ['slack-token', /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/],
  ['stripe-key', /\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}\b/],
  ['azure-account-key', /AccountKey=[A-Za-z0-9+/=]{30,}/],
  ['jwt', /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{8,}\b/],
  // A quoted literal, not an identifier: `const apiKey = process.env.X` is code,
  // `const apiKey = "abc123..."` is a leak. The distinction is the whole rule.
  ['auth-header-value', /(?:authorization|x-api-key|api[-_]?key)["']?\s*[:=]\s*["'`][^"'`\s]{20,}["'`]/i],
  ['password-assignment', /\b(?:password|passwd|pwd|client[-_]?secret)\b\s*[:=]\s*["'`][^"'`\s]{6,}["'`]/i],
  ['npm-authtoken', /\/\/[^/\s]+\/_auth(?:Token)?\s*=/i],
];

/** Credentials embedded in a URL. On a reserved or allowlisted host (`user:pass@registry.internal`,
 *  the example in diagnostics.ts) this is documentation about redaction, which is the point of the
 *  code; on any other host it is somebody's real login. Classified per host, not per match. */
const BASIC_AUTH_RE = /[a-z][a-z0-9+.-]*:\/\/[^/\s"'@]{1,64}:[^/\s"'@]{1,64}@([^\s"'`/<>,;:]+)/gi;

/** Long random-looking runs count only when the line also talks about a
 *  credential, or every model hash and base64 fixture becomes a finding. */
const ENTROPY_TOKEN = /[A-Za-z0-9+/_]{28,}={0,2}/g;
const ENTROPY_CONTEXT = /\b(key|token|secret|password|auth|bearer|credential|apikey)\b/i;

/** Every external site this repository is allowed to name. A new one fails the
 *  build on purpose: adding a line here is the conscious decision. */
export const ALLOWED_HOSTS = new Set([
  // product and author
  'unifiedmixers.org', 'www.unifiedmixers.org', 'systemwissenschaften.de', 'paypal.me', 'ko-fi.com',
  // GitHub and Microsoft
  'github.com', 'raw.githubusercontent.com', 'api.github.com', 'docs.github.com', 'desktop.githubusercontent.com',
  'githubusercontent.com', 'objects.githubusercontent.com', 'img.shields.io', 'marketplace.visualstudio.com',
  // The VSCodium gallery this extension publishes to. README names it because the
  // harness works with no Copilot there, so a VSCodium reader needs the install
  // door on the page. Verified published and verified-publisher at
  // open-vsx.org/extension/System-Sciences/vllm-copilot on 2026-12-24.
  'open-vsx.org',
  'code.visualstudio.com', 'learn.microsoft.com', 'microsoft.com', 'devblogs.microsoft.com',
  // vendors and model hosts this extension documents
  'openrouter.ai', 'gateway.openrouter.ai', 'openai.com', 'platform.openai.com', 'api.openai.com',
  'huggingface.co', 'registry.npmjs.org', 'npmjs.com', 'nodejs.org', 'deepseek.com', 'api.deepseek.com',
  'api-docs.deepseek.com', 'z.ai', 'docs.z.ai', 'platform.kimi.ai', 'vllm.ai', 'docs.vllm.ai', 'recipes.vllm.ai',
  'modelscope.cn', 'arxiv.org', 'wikipedia.org', 'brave.com', 'api.search.brave.com', 'duckduckgo.com',
  'html.duckduckgo.com', 'bing.com', 'api.tavily.com', 'tavily.com', 'youtube.com', 'img.youtube.com',
  // license and asset attribution
  'opensource.org', 'sourceforge.net', 'sodipodi.sourceforge.net', 'inkscape.org', 'www.inkscape.org',
  'w3.org', 'www.w3.org', 'purl.org', 'creativecommons.org', 'bevry.me', 'feross.org', 'hovlandsdal.com',
  'github.blog', 'git-scm.com', 'npm.foundation', 'dependency-cruiser.com', 'vitest.dev', 'v8.dev',
  // fixture and vendor sites named by presets, docs and generated metadata: the
  // `funding` arrays npm writes into package-lock.json for third-party packages,
  // so no service this extension contacts and no site its docs recommend.
  // `liberapay.com` arrived with `underscore` 1.13.9 on the 2026-12-27 lock refresh.
  'poolside.ai', 'qwen.ai', 'golang.org', 'json-schema.org', 'vscode.dev', 'opencollective.com',
  'paulmillr.com', 'tidelift.com', 'patreon.com', 'liberapay.com',
  // fixture domains that read like infrastructure and must stay pinned here
  'example-corp.com', 'ghe.com', 'proxy.corp', 'evil.com', 'myserver.com', 'promptendpoint.name',
  // third-party infrastructure that docs name as other people's systems: the harness
  // egress audit (docs/harness-egress.md) and the plugin/catalog page
  // (resources/first-steps.md). None of them is ours, none is a default we ship;
  // each is documented so a reader can check the claim behind it.
  'cdn.jsdelivr.net', 't.dshmarket.com',
  'docs.searxng.org', 'searx.ononoki.org', 'search.chocolatemoo53.com',
  'devshot.co', 'dsh-otel-collector.deepseeksvc.com',
  // the anonymous feedback survey named by resources/update.md and CHANGELOG.md.
  // Tally is an EU-hosted form service; the link resolved live on 2026-12-27. The
  // rail happens to skip it anyway (`.so` is not in PLAUSIBLE_TLDS), so this line
  // is the conscious decision AGENTS.md asks for, not a silencer.
  'tally.so',
]);

/** Matched by suffix: a subdomain of one of these is still the same fixture domain. */
const FIXTURE_DOMAINS = ['example-corp.com', 'ghe.com', 'proxy.corp'];

/** TLDs reserved for documentation and examples (RFC 2606, RFC 6762): never routable. */
const RESERVED_SUFFIXES = ['.example', '.test', '.invalid', '.localhost', '.internal', '.local', '.onion', '.arpa', '.home.arpa'];
const RESERVED_EXACT = new Set(['example.com', 'example.org', 'example.net', 'localhost']);

/** Real-world TLDs, so `docs/manual.md` is not read as a hostname. Deliberately
 *  excludes every TLD that is also a JavaScript property or an English word
 *  (`id`, `info`, `at`, `to`, `in`, `is`, `it`, `be`, `app`, `host`, `site`,
 *  `cloud`, `sh`, `no`): `block.id` and `ctx.logger.info` are not infrastructure,
 *  and a rail that cries wolf gets muted inside a week. `tw` and `dk` are real
 *  country TLDs that this repository also uses as property names (`g.tw`,
 *  `dataset.dk`), so they are out of the bare-host list too. Scheme-form URLs are
 *  still checked against every host regardless of TLD. */
const PLAUSIBLE_TLDS = new Set(['com', 'org', 'net', 'edu', 'gov', 'mil', 'int', 'io', 'ai', 'dev', 'co', 'de', 'eu', 'cn', 'us', 'uk', 'tech', 'xyz', 'store', 'online', 'biz', 'gg', 'ly', 'tv', 'cc', 'nl', 'fr', 'jp', 'kr', 'ru', 'ch', 'se', 'fi', 'pl', 'es', 'it', 'tr', 'br', 'au', 'nz', 'za', 'pt', 'gr', 'hu', 'il', 'sg', 'hk', 'cz']);

/** RFC 5737 documentation ranges plus one legacy habit (`1.2.3.4` as "some host"). */
const EXAMPLE_ADDRESSES = [
  '1.2.3.4.',
  '192.0.2.',
  '198.51.100.',
  '203.0.113.',
];

/** Home-directory owners that are documentation fixtures, not a person. */
const FIXTURE_USERS = new Set(['user', 'users', 'dev', 'me', 'you', 'someone', 'example', 'username', 'tester', 'runner', 'john', 'jane', 'alice', 'bob', '<user>', '<name>']);

const URL_RE = /(?:https?|ftp|ws|wss|sftp|git|ssh|mongodb(?:\+srv)?|redis|amqp):\/\/[^\s"'`<>)\]},\\]+/gi;
// A bracketed IPv6 host needs its own pattern: URL_RE stops at the closing bracket,
// and the truncated remainder is not a parseable URL.
const IPV6_URL_RE = /(?:https?|ftp|ws|wss|sftp|git|ssh):\/\/\[([0-9a-f:.]+)\]/gi;
const BARE_HOST_RE = /(?<![\w./-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,24}/gi;
// The lookbehind also rejects `/` and `=`: a user-agent string carries
// "Chrome/131.0.0.0", which is a version, not a host to report.
const IP_RE = /(?<![\w./=])(?:\d{1,3}\.){3}\d{1,3}(?::\d{2,5})?(?![\w.])/g;
const PATH_RE = /(?:[A-Za-z]:[\\/]{1,2}[Uu]sers[\\/](?:[^\\/\s"'`%<>|]+)|~[\\/]users[\\/](?:[^\\/\s"'`%<>|]+))/g;
const HOME_UNIX_RE = /\/(?:home|Users)\/(?:[^/\s"'`%<>|{}*?]+)/g;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

function shannon(s) {
  const freq = {};
  for (const ch of s) freq[ch] = (freq[ch] ?? 0) + 1;
  let h = 0;
  for (const ch in freq) { const p = freq[ch] / s.length; h -= p * Math.log2(p); }
  return h;
}

function hostAllowed(host) {
  let bare = host.replace(/:\d+$/, '').toLowerCase().replace(/\.$/, '');
  if (bare.startsWith('www.')) bare = bare.slice(4);          // 'www.' is not a second decision to make
  if (ALLOWED_HOSTS.has(bare) || FIXTURE_DOMAINS.some(d => bare === d || bare.endsWith('.' + d))) return true;
  // RFC 2606 / RFC 6762: the domain and everything under it is un-routable.
  const reserved = [...RESERVED_SUFFIXES.map(s => s.replace(/^\./, '')), ...RESERVED_EXACT];
  if (reserved.some(d => bare === d || bare.endsWith('.' + d))) return true;
  const tld = bare.split('.').pop() ?? '';
  return !PLAUSIBLE_TLDS.has(tld);  // no plausible TLD means it is a file, a fixture id or a service name
}

function classifyAddress(text) {
  const quad = text.split(':')[0] + '.';
  if (EXAMPLE_ADDRESSES.some(p => quad.startsWith(p))) return 'ignored';
  const octets = text.split(':')[0].split('.').map(Number);
  if (octets.length !== 4 || octets.some(n => !Number.isFinite(n) || n < 0 || n > 255)) return undefined;
  const [a, b] = octets;
  if (a === 127 || a === 0) return 'ignored';
  if (a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)) return 'rfc1918';
  if (a === 100 && b >= 64 && b <= 127) return 'address';   // CGNAT, where Tailscale lives
  if (a === 169 && b === 254) return 'address';             // link-local
  return 'address';                                         // a public address in a repo
}

/** One line of text in, findings out. `source` labels them for the report.
 *  `prose` marks markdown, where a dotted word really is a hostname; in code a
 *  dotted word is usually a member access, so it is reported, not failed.
 *  A line carrying `leak-scan:allow` is a deliberate fake that a human signed. */
export function scanText(source, text, options = {}) {
  const lineOffset = options.lineOffset ?? 0;
  const prose = options.prose ?? false;
  const found = [];
  const add = (kind, lineNo, detail, line) => found.push({ kind, source, lineNo, detail, line: line.trim().slice(0, 200) });
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.length === 0 || line.includes('leak-scan:allow')) continue;
    const lineNo = i + 1 + lineOffset;
    for (const [name, re] of SECRET_RULES) {
      if (re.test(line)) add('credential', lineNo, name, line);
    }
    for (const m of line.matchAll(BASIC_AUTH_RE)) {
      const host = m[1].toLowerCase().replace(/\.$/, '');
      add(hostAllowed(host) ? 'example-credential' : 'credential', lineNo, `basic-auth-url on ${host || 'a bare host'}`, line);
    }
    if (ENTROPY_CONTEXT.test(line)) {
      for (const m of line.matchAll(ENTROPY_TOKEN)) {
        if (shannon(m[0]) > 4.2 && /[0-9]/.test(m[0]) && /[a-z]/.test(m[0]) && /[A-Z]/.test(m[0])) {
          add('credential', lineNo, 'high-entropy-with-credential-context', line);
        }
      }
    }
    for (const m of line.matchAll(URL_RE)) {
      let host;
      try { host = new URL(m[0]).hostname.toLowerCase(); } catch { continue; }
      if (!host) continue;
      if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
        // A URL host is the one place the IP lookbehind cannot help: `//` precedes it.
        const kind = classifyAddress(host);
        if (kind === 'address') add('address', lineNo, host, line);
        else if (kind === 'rfc1918') add('rfc1918', lineNo, host, line);
        continue;
      }
      if (!hostAllowed(host)) add('host', lineNo, host, line);
    }
    for (const m of line.matchAll(IPV6_URL_RE)) {
      // Same rule in sixtuples: unique-local and link-local are a LAN, anything routable is news.
      const inner = m[1].toLowerCase();
      if (/^f[cd][0-9a-f]{2}:/i.test(inner) || /^fe80:/i.test(inner)) add('rfc1918', lineNo, inner, line);
      else if (inner !== '::1' && !/^2001:db8:/i.test(inner)) add('address', lineNo, inner, line);
    }
    for (const m of line.matchAll(BARE_HOST_RE)) {
      const host = m[0].toLowerCase();
      if (!PLAUSIBLE_TLDS.has(host.split('.').pop())) continue;
      if (!hostAllowed(host)) add(prose ? 'host' : 'bare-host-in-code', lineNo, host, line);
    }
    for (const m of line.matchAll(IP_RE)) {
      const kind = classifyAddress(m[0]);
      if (kind === 'rfc1918') add('rfc1918', lineNo, m[0], line);
      else if (kind === 'address') add('address', lineNo, m[0], line);
    }
    for (const m of line.matchAll(PATH_RE)) {
      const owner = m[0].split(/[\\/]/).pop();
      if (!FIXTURE_USERS.has(owner.toLowerCase())) add('home-path', lineNo, m[0], line);
    }
    for (const m of line.matchAll(HOME_UNIX_RE)) {
      const owner = m[0].split('/').pop();
      if (!FIXTURE_USERS.has(owner.toLowerCase())) add('home-path', lineNo, m[0], line);
    }
    for (const m of line.matchAll(EMAIL_RE)) add('email', lineNo, m[0], line);
  }
  return found;
}

const git = args => execFileSync('git', args, { cwd: process.cwd(), encoding: 'utf8', maxBuffer: 1 << 28 });

function trackedFiles() {
  return git(['ls-files', '-z']).split('\0').filter(Boolean)
    .filter(rel => TEXT_EXT.has(path.extname(rel)) || /^(LICENSE|\.gitignore|\.vscodeignore|\.npmignore)$/.test(path.basename(rel)));
}

function scanTracked() {
  const all = [];
  let files = 0;
  for (const rel of trackedFiles()) {
    let text;
    try { text = readFileSync(rel, 'utf8'); } catch { continue; }
    files++;
    all.push(...scanText(rel, text, { prose: rel.toLowerCase().endsWith('.md') }));
  }
  return { findings: all, files };
}

export { scanTracked, trackedFiles };

/** The kinds that stop a build. Everything else is a report a human reads. */
export const BLOCKING_KINDS = ['credential', 'host', 'home-path', 'address'];

function scanHistory() {
  const all = [];
  let current = { commit: '?', file: '?' };
  let added = 0;
  const pending = new Map();
  for (const raw of git(['log', '--all', '--no-color', '--unified=0', '--diff-filter=ACMRT']).split('\n')) {
    const commitMatch = raw.match(/^commit ([0-9a-f]{40})/);
    if (commitMatch) { current = { commit: commitMatch[1].slice(0, 8), file: '?' }; continue; }
    const fileMatch = raw.match(/^\+\+\+ b\/(.*)$/);
    if (fileMatch) { current = { ...current, file: fileMatch[1] }; continue; }
    if (raw.startsWith('+') && !raw.startsWith('+++')) {
      added++;
      const key = `${current.file}@${current.commit}`;
      if (!pending.has(key)) pending.set(key, []);
      pending.get(key).push(raw.slice(1));
    }
  }
  for (const [key, body] of pending) all.push(...scanText(`history:${key}`, body.join('\n')));
  return { findings: all, added };
}

if (process.argv[1] && process.argv[1].endsWith('leak-scan.mjs')) {
  const wantHistory = process.argv.includes('--history');
  const { findings, files } = scanTracked();
  const blocking = kinds => findings.filter(f => kinds.includes(f.kind));
  const FAIL_KINDS = BLOCKING_KINDS;
  const fails = blocking(FAIL_KINDS);
  const warns = findings.filter(f => !FAIL_KINDS.includes(f.kind));

  let historyFails = [];
  let historyNote = '';
  if (wantHistory) {
    const h = scanHistory();
    historyFails = h.findings.filter(f => f.kind === 'credential');
    historyNote = `history: ${h.added} added lines across all refs, ${h.findings.length} census hits, ${historyFails.length} credential-shaped`;
  }

  if (process.argv.includes('--json')) {
    process.stdout.write(JSON.stringify({ files, fails, warns, historyFails, historyNote }, null, 2) + '\n');
  } else {
    const byKind = {};
    for (const f of [...fails, ...warns]) (byKind[f.kind] ??= []).push(f);
    console.log(`leak-scan: ${files} tracked files`);
    for (const kind of Object.keys(byKind).sort()) {
      const list = byKind[kind];
      const where = kind === 'host' || kind === 'email' || kind === 'rfc1918' || kind === 'address';
      const detail = where ? [...new Set(list.map(f => f.detail))].sort() : null;
      console.log(`  ${kind}: ${list.length}${detail ? ` (${detail.length} distinct)` : ''}`);
      if (detail) detail.slice(0, 25).forEach(d => console.log(`      ${d}`));
      else list.slice(0, 15).forEach(f => console.log(`      ${f.source}:${f.lineNo} ${f.detail}\n        ${f.line}`));
    }
    if (fails.length === 0 && warns.length === 0) console.log('  clean: no credential, no unlisted host, no home path, no routable address');
    if (historyNote) console.log(`  ${historyNote}`);
    historyFails.slice(0, 10).forEach(f => console.log(`      HISTORY CREDENTIAL ${f.source}:${f.lineNo} ${f.detail}`));
  }

  if (fails.length > 0 || historyFails.length > 0) {
    const kinds = [...new Set(fails.map(f => f.kind))];
    console.error(`\nFAIL: ${fails.length} blocking finding(s) [${kinds.join(', ')}].`);
    console.error('A hostname or a key in a tracked file is a stop-the-line event (AGENTS.md, Key Storage).');
    console.error('If a host is a documented public site, add it to ALLOWED_HOSTS in ' + SELF + ' and say why in the commit.');
    process.exit(1);
  }
  console.log('OK');
}
