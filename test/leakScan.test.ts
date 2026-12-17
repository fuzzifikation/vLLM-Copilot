import { describe, expect, it } from 'vitest';
import { scanText, scanTracked, BLOCKING_KINDS, type LeakFinding } from '../scripts/leak-scan.mjs';

/**
 * Tripwires for the leak rail (scripts/leak-scan.mjs), which guards the rule in
 * AGENTS.md: keys and server hostnames do not live in tracked files. VSCE already
 * runs secretlint, but only over the staged VSIX - `.vscodeignore` keeps `test/`,
 * `docs/` and `scripts/` out of the package, and the two leaks this repository
 * actually shipped were in exactly those folders.
 *
 * Every payload below is ASSEMBLED AT RUNTIME. This file is tracked, the rail
 * scans `test/`, and a literal would make the guard's own tests a finding - which
 * is how scanners get exempted and then stop being read.
 */
const hits = (line: string, prose = false): LeakFinding[] =>
  scanText('under-test', line, { prose }).filter(f => BLOCKING_KINDS.includes(f.kind));

const join = (...parts: string[]) => parts.join('');

describe('leak-scan rules', () => {
  it('sees a GitHub token, an OpenAI-format key, a PEM header and a JWT', () => {
    expect(hits(`const t = "${join('ghp_', 'ABCDEFGHIJKLMNOPQRSTUVWX')}";`).map(h => h.detail)).toContain('github-token');
    expect(hits(`Authorization: Bearer ${join('sk-proj-', 'abcdefghijklmnopqrstuvwxyz1234')}`).map(h => h.detail)).toContain('openai-style-key');
    expect(hits(join('-----BEGIN RSA PRIVATE', ' KEY-----')).map(h => h.detail)).toContain('pem-private-key');
    const jwt = join('eyJhbGciOiJIUzI1NiJ9', '.', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', '.', 'dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk');
    expect(hits(`const sess = "${jwt}"`).map(h => h.detail)).toContain('jwt');
  });

  it('fails a credential on a real host and reads one on a reserved host as documentation', () => {
    const line = `const p = "https://${join('bob:hunter2', '@git.acme-corp.com')}/x";`;
    expect(hits(line).map(h => h.detail).join()).toContain('basic-auth-url');
    // The sentence in src/vscode/ui/diagnostics.ts that teaches the redaction.
    expect(hits('Proxy URLs carry credentials (`http://user:pass@host:8080`)')).toEqual([]);
    expect(hits('server: http://user:secret@proxy.corp:8080')).toEqual([]);
  });

  it('names an infrastructure host in prose and in a URL anywhere, and leaves file names alone', () => {
    expect(hits(`the gateway answers on ${join('gw.prod-acme', '.io')}`, true).map(h => h.detail)).toContain('gw.prod-acme.io');
    expect(hits(`poll https://${join('vllm.our-lab', '.dev')}/v1/models`).map(h => h.detail)).toContain('vllm.our-lab.dev');
    expect(hits('docs/manual.md and config.ts and 1.40.9')).toEqual([]);
    // Member access is not infrastructure; that noise is why untested scanners get muted.
    expect(hits('gains.sort((a, b) => (b.score / b.total) - (a.n.key).length);')).toEqual([]);
  });

  it('accepts the product site and every reserved form, rejects a subdomain nobody blessed', () => {
    expect(hits('the project page is <https://www.unifiedmixers.org> and `unifiedmixers.org`', true)).toEqual([]);
    expect(hits('https://api.example.com/v1 and http://node-7.test:8000 and registry.internal', true)).toEqual([]);
    expect(hits(`point it at ${join('vllm.unifiedmixers', '.org')}`, true).map(h => h.detail)).toContain('vllm.unifiedmixers.org');
  });

  it('flags a person home directory and ignores the fixture names docs and tests use', () => {
    expect(hits(`read ${join('C:\\Users\\', 'dieter')}\\.ssh`).map(h => h.kind)).toContain('home-path');
    expect(hits(join('/home/', 'diete') + '/.config/thing').map(h => h.kind)).toContain('home-path');
    expect(hits('C:/Users/tester/AppData/Roaming/Code and /home/user/x and file:///c%3A/Users/<user>/y')).toEqual([]);
  });

  it('treats an example or RFC1918 address as an example, and everything routable as news', () => {
    expect(hits('probe 1.2.3.4:8443 and 192.168.1.20:8000 and 203.0.113.7')).toEqual([]);
    expect(hits('Chrome/131.0.0.0 Safari/537.36')).toEqual([]);
    expect(hits(`tailscale says ${join('100.101.', '9.4')} is this box`).map(h => h.kind)).toContain('address');
    expect(hits('mirror at http://198.51.100.99:8000/metrics')).toEqual([]);   // RFC 5737
    expect(hits(`mirror at http://${join('198.51.101.', '99')}:8000/metrics`).map(h => h.kind)).toContain('address');
    expect(hits(`relay at https://[${join('2001:db8:1::', '42')}]:8443/v1`)).toEqual([]);   // RFC 3849
    expect(hits(`relay at https://[${join('2001:4860:8000:', ':68')}]:8443/v1`).map(h => h.kind)).toContain('address');
  });

  it('honours a line a human signed, and nothing else on that line escapes', () => {
    const fake = `const SECRET_CANARY = "${join('sk-SECRET-canary', '-abcdef')}"`;
    expect(hits(`${fake} // leak-scan:allow a fake the test proves stays unprinted`)).toEqual([]);
    expect(hits(fake).map(h => h.detail)).toContain('openai-style-key');
  });

  it('finds nothing blocking in the tracked tree it is wired to guard', { timeout: 120000 }, () => {
    const { findings, files } = scanTracked();
    const blocking = findings.filter(f => BLOCKING_KINDS.includes(f.kind));
    expect(blocking.map(f => `${f.kind} ${f.source}:${f.lineNo} ${f.detail}`)).toEqual([]);
    expect(files).toBeGreaterThan(300);   // a tree that stopped being scanned is a green lie
  });
});
