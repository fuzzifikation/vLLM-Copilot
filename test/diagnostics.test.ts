import { describe, it, expect } from 'vitest';
import { formatReport } from '../src/vscode/ui/diagnostics.js';
import type { DiagnosticReport } from '../src/vscode/ui/diagnostics.js';

/**
 * formatReport tests — focused on the "Transport comparison" block, which must
 * only suggest a certificate-chain problem when the Node fetch failure is
 * actually TLS-related — and even then as a possibility, not an asserted fact
 * (the two transport paths can differ in proxy routing or trust stores). A
 * non-TLS failure (e.g. a proxy routing issue) while the direct/system
 * transport succeeds is the proxy case, not a cert-chain case.
 */
function makeReport(overrides: Partial<DiagnosticReport> = {}): DiagnosticReport {
  return {
    extensionVersion: 'test',
    nodeVersion: 'v22.0.0',
    vscodeVersion: '1.125.0',
    platform: 'linux',
    targetUrl: 'https://host:8000',
    settings: {},
    env: {},
    egress: {},
    nodeFetch: { ok: false, error: 'fetch failed', backend: 'OpenSSL (Node)' },
    nodeDirectFetch: { ok: true, status: 200, backend: 'Node https.request (direct transport)' },
    conclusion:
      "VS Code's fetch failed but direct Node transport succeeded — possible proxy or VS Code network configuration issue.",
    ...overrides,
  };
}

describe('formatReport credential redaction', () => {
  it('redacts user:password from the proxy server line', () => {
    const text = formatReport(makeReport({
      proxyInfo: { source: 'winhttp', server: 'http://user:secret@proxy.corp:8080', bypass: '<local>' },
    }));
    expect(text).not.toContain('secret');
    expect(text).toContain('http://<redacted>@proxy.corp:8080');
  });

  it('redacts user:password from the IE proxy server line', () => {
    const text = formatReport(makeReport({
      ieProxyInfo: { source: 'registry', enabled: true, server: 'http://alice:topsecret@ie-proxy:8080', bypass: '<local>' },
    }));
    expect(text).not.toContain('topsecret');
    expect(text).toContain('http://<redacted>@ie-proxy:8080');
  });

  it('redacts user:password from env proxy vars and the http.proxy setting', () => {
    const text = formatReport(makeReport({
      targetUrl: 'https://admin:sekret@host:8000',
      settings: { 'http.proxy': 'http://user:pw@proxy.corp:8080' },
      env: { HTTPS_PROXY: 'http://user:pw@proxy.corp:8080', NO_PROXY: '<local>' },
    }));
    expect(text).not.toContain('sekret');
    expect(text).not.toContain('pw@');
    expect(text).toContain('https://<redacted>@host:8000');
    expect(text).toContain('http://<redacted>@proxy.corp:8080');
  });
});

/**
 * The egress section is the report's answer to "does anything besides my server
 * see my chat". VS Code can flip these features on through an experiment, so a
 * report that hides an enabled one is worse than no report.
 */
describe('formatReport egress section', () => {
  it('flags an enabled upload path and names what leaves', () => {
    const text = formatReport(makeReport({
      egress: {
        'sessions.list.needsYou.enabled': true,
        'chat.copilot.modelRouter.enabled': false,
      },
    }));
    expect(text).toContain('sessions.list.needsYou.enabled = true');
    expect(text).toContain('\u26a0 session titles and the last agent message');
    expect(text).toContain('1 of 5 enabled');
    expect(text).toContain('chat.copilot.modelRouter.enabled = false');
    expect(text).not.toContain('\u26a0 your model-router text');
  });

  it('reports no enabled feature when every flag is off', () => {
    const text = formatReport(makeReport({ egress: {} }));
    expect(text).toContain('None of these is enabled.');
    expect(text).not.toContain('\u26a0');
  });
});
