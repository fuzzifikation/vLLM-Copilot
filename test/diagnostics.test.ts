import { afterEach, describe, it, expect } from 'vitest';
import * as vscode from 'vscode';
import { collectEgressReadings, EGRESS_SETTINGS, formatReport } from '../src/vscode/ui/diagnostics.js';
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
  // The count comes from the watched list rather than a literal, so the day a ninth
  // door lands this test reports the new door instead of reddening over a number.
  it('prints the effective value, flags an open door, and names what leaves', () => {
    const text = formatReport(makeReport({
      egress: {
        'sessions.list.needsYou.enabled': { open: true, value: true },
        'chat.copilot.modelRouter.enabled': { open: false, value: false },
        'telemetry.telemetryLevel': { open: true, value: 'all' },
        'github.copilot.chat.otel.enabled': { open: true, value: false, armedBy: 'OTEL_EXPORTER_OTLP_ENDPOINT' },
      },
    }));
    const doorCount = EGRESS_SETTINGS.filter(spec => spec.baseline === undefined).length;
    expect(text).toContain('sessions.list.needsYou.enabled = true');
    expect(text).toContain('\u26a0 session titles and the last agent message');
    // Two opened doors here (the decision model and the env-armed exporter), while the
    // telemetry line sits in its own baseline summary instead of inflating that count.
    expect(text).toContain(`2 of ${doorCount} doors are open`);
    expect(text).toContain('Product baseline, open out of the box');
    expect(text).toContain('telemetry="all"');
    expect(text).toContain('chat.copilot.modelRouter.enabled = false');
    expect(text).not.toContain('\u26a0 your model-router text');
    // An enum switch prints its VALUE: `= true` would tell the reader of a pasted
    // report nothing about which telemetry level the machine is running.
    expect(text).toContain('telemetry.telemetryLevel = "all"');
    // The one switch that ships open says so, so its open state does not read as
    // something somebody did.
    expect(text).toContain('[ships open]');
    // Closed setting, open path: the report has to carry both halves or it lies.
    expect(text).toContain(
      'github.copilot.chat.otel.enabled = false  [armed by $OTEL_EXPORTER_OTLP_ENDPOINT, setting is closed]',
    );
    expect(text).toContain('\u26a0 every model call and tool run is exported');
  });

  it('reports no open path when every reading is closed', () => {
    const text = formatReport(makeReport({
      egress: { 'sessions.list.needsYou.enabled': { open: false, value: false } },
    }));
    expect(text).toContain(`None of the ${EGRESS_SETTINGS.filter(s => s.baseline === undefined).length} doors is open.`);
    expect(text).not.toContain('Product baseline');
    expect(text).not.toContain('\u26a0');
  });
});

/**
 * The reading half, where the two rules that matter live: an unset key is a closed
 * door and not an open one, and a Copilot exporter that arms from the launch
 * environment is open even though every setting reads off.
 */
describe('collectEgressReadings', () => {
  const ws = vscode.workspace as unknown as { _mockConfig: unknown };
  const seededEnv = ['COPILOT_OTEL_ENABLED', 'OTEL_EXPORTER_OTLP_ENDPOINT', 'COPILOT_OTEL_CAPTURE_CONTENT'];
  const saved = seededEnv.map(name => ({ name, value: process.env[name] }));
  afterEach(() => {
    ws._mockConfig = undefined;
    for (const { name, value } of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it('reads a door from its setting and an exporter from the environment', () => {
    ws._mockConfig = {
      'chat.sessionSync.enabled': true,
      'telemetry.telemetryLevel': 'off',
      'github.copilot.chat.otel.captureContent': false,
    };
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = 'https://collector.example.com:4318';

    const readings = collectEgressReadings();
    expect(readings['chat.sessionSync.enabled'].open).toBe(true);
    expect(readings['chat.sessionSync.enabled'].value).toBe(true);
    // `off` is the one closing value of an enum with four.
    expect(readings['telemetry.telemetryLevel'].open).toBe(false);
    // A key nobody ever wrote is a closed door: an unset value is not evidence of an
    // upload, and a third-party build may not even carry the setting.
    expect(readings['sessions.list.needsYou.enabled'].open).toBe(false);
    // The setting is off and the endpoint is set, which is enough to export.
    expect(readings['github.copilot.chat.otel.enabled'].open).toBe(true);
    expect(readings['github.copilot.chat.otel.enabled'].armedBy).toBe('OTEL_EXPORTER_OTLP_ENDPOINT');
    // No content capture without its own flag, even when export is armed.
    expect(readings['github.copilot.chat.otel.captureContent'].open).toBe(false);
  });

  it('reads an env var that says false as false, and no env var as closed', () => {
    ws._mockConfig = {};
    process.env.COPILOT_OTEL_ENABLED = 'false';
    delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;

    const readings = collectEgressReadings();
    expect(readings['github.copilot.chat.otel.enabled'].open).toBe(false);
    expect(readings['github.copilot.chat.otel.enabled'].armedBy).toBeUndefined();
    expect(readings['telemetry.telemetryLevel'].open).toBe(false);
  });
});
