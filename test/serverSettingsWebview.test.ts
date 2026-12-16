import * as fs from 'node:fs';
import * as path from 'node:path';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

const script = fs.readFileSync(
  path.resolve('resources/serverSettings.js'),
  'utf8',
);
// Vendored searchable-picker library - loaded into the harness exactly like
// the webview does (plain script tag, exposes window.Choices).
const choicesScript = fs.readFileSync(
  path.resolve('resources/choices.min.js'),
  'utf8',
);

function loadWebview(
  modelModes: Record<string, Record<string, unknown>>,
  serverModelIds: string[] = ['wire-model'],
  extraServers: any[] = [],
  providersByModel: Record<string, any[]> = {},
  serverType?: string,
  initialProvider?: string,
  initialRoutingMode?: string,
  withChoices = true,
) {
  const dom = new JSDOM(
    '<!doctype html><body>' +
      '<div id="root"></div>' +
      '<div class="modal-overlay" id="modal"><div id="modalBody"></div></div>' +
    '</body>',
    { runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://webview.test/' },
  );
  const posted: any[] = [];
  (dom.window as any).acquireVsCodeApi = () => ({
    postMessage: (message: unknown) => posted.push(message),
  });
  if (withChoices) {
    (dom.window as any).eval(choicesScript);
  }
  dom.window.eval(script);
  const servers = [{
    key: 'srv-k1',
    serverId: 'entry-1',
    url: 'http://server:8000',
    serverModelIds,
    ...(serverType ? { serverType } : {}),
    models: [{
      id: 'model-config',
      vllmModelId: 'wire-model',
      server: 'entry-1',
      ...(initialProvider !== undefined ? { provider: initialProvider } : {}),
      ...(initialRoutingMode !== undefined ? { routingMode: initialRoutingMode } : {}),
      defaultParams: { parallel_tool_calls: true },
      modelModes,
    }],
  }, ...extraServers];
  dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
    data: {
      type: 'data',
      servers,
      selectedServerKey: servers[0].key,
      selectedModelId: 'model-config',
      knownParams: {
        parallel_tool_calls: {
          label: 'Parallel Tool Calls',
          type: 'string',
          options: ['true', 'false'],
        },
      },
      providersByModel,
      personalities: [],
      activePersonalities: {},
      systemMessageCapture: false,
    },
  }));
  return { dom, posted };
}

describe('Model Settings webview', () => {
  it('posts boolean false values as booleans, not strings', () => {
    const { dom, posted } = loadWebview({
      Think: { parallel_tool_calls: true },
    });
    const document = dom.window.document;
    const defaultSelect = document.querySelector<HTMLSelectElement>(
      '#dpList select[data-dk="parallel_tool_calls"]',
    )!;
    const modeSelect = document.querySelector<HTMLSelectElement>(
      '.mode-card select[data-mk="parallel_tool_calls"]',
    )!;
    defaultSelect.value = 'false';
    modeSelect.value = 'false';
    defaultSelect.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    document.getElementById('saveBtn')!.click();

    const save = [...posted].reverse().find((message: any) => message.type === 'save');
    expect(save.config.defaultParams.parallel_tool_calls).toBe(false);
    expect(save.config.modelModes.Think.parallel_tool_calls).toBe(false);
  });

  it('wraps the model picker in Choices.js and re-wraps cleanly after a commit', () => {
    // The OpenRouter groups report the whole catalog (~415 ids); the searchable
    // dropdown is the only navigable way through it. Pins the three load-bearing
    // behaviors: the vendored dist loads, the picker is enhanced, and the
    // commit path (change on the backing select) re-renders with exactly ONE
    // live wrapper - render() must destroy() the old instance, or every commit
    // would leak a Choices instance with live listeners on detached DOM.
    const { dom } = loadWebview({ Think: {} }, ['wire-model', 'acme/open-model', 'other/closed-model']);
    const document = dom.window.document;
    expect((dom.window as any).Choices).toBeTypeOf('function');
    expect(document.querySelectorAll('.choices').length).toBe(1);
    const sel = document.getElementById('mSel') as HTMLSelectElement;
    expect(sel.options.length).toBe(3);

    // What a Choices selection ends in: the backing select's value, then 'change'.
    sel.value = 'acme/open-model';
    sel.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    const sel2 = document.getElementById('mSel') as HTMLSelectElement;
    expect(sel2.value).toBe('acme/open-model');
    expect(document.querySelectorAll('.choices').length).toBe(1);
  });

  it('falls back to the native select when the Choices script is missing', () => {
    // Degradation path: no window.Choices - the picker must stay a usable
    // native select and the commit path must still re-render.
    const { dom } = loadWebview({ Think: {} }, ['wire-model', 'acme/open-model'], [], {}, undefined, undefined, undefined, false);
    const document = dom.window.document;
    expect((dom.window as any).Choices).toBeUndefined();
    expect(document.querySelectorAll('.choices').length).toBe(0);
    const sel = document.getElementById('mSel') as HTMLSelectElement;
    sel.value = 'acme/open-model';
    sel.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    expect((document.getElementById('mSel') as HTMLSelectElement).value).toBe('acme/open-model');
  });

  it('greys out Remove Model for unconfigured server models', () => {
    // An unconfigured server model is a live stub with no settings entry, so
    // removal could only confirm a deletion and then find nothing (the flow
    // before 2026-09-18). Pins: enabled for the configured selection, disabled
    // with a reason after switching to the stub, and the disabled click posts
    // nothing (jsdom honors disabled, exactly like the webview's Chromium).
    const { dom, posted } = loadWebview({ Think: {} }, ['wire-model', 'ghost-model']);
    const document = dom.window.document;
    const btn = document.getElementById('removeModelBtn') as HTMLButtonElement;
    expect(btn.disabled).toBe(false);

    const sel = document.getElementById('mSel') as HTMLSelectElement;
    sel.value = 'ghost-model';
    sel.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    const btn2 = document.getElementById('removeModelBtn') as HTMLButtonElement;
    expect(btn2.disabled).toBe(true);
    expect(btn2.getAttribute('title')).toContain('not configured');
    btn2.click();
    expect(posted.some((m: any) => m.type === 'removeModel')).toBe(false);

    // And back to the configured entry re-enables it (state follows the selection).
    const sel3 = document.getElementById('mSel') as HTMLSelectElement;
    sel3.value = 'model-config';
    sel3.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    expect((document.getElementById('removeModelBtn') as HTMLButtonElement).disabled).toBe(false);
  });
});

// The DeepSeek Harness section in Model Settings: session-wide rows that only
// ROUTE to harness commands. It never holds model state, and a harness click
// must never post a model save - the two interfaces have independent truths.
describe('DeepSeek Harness session section (routing only)', () => {
  function loadWithHarness(harness: unknown) {
    const dom = new JSDOM('<!doctype html><body><div id="root"></div></body>', {
      runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://webview.test/',
    });
    const posted: any[] = [];
    (dom.window as any).acquireVsCodeApi = () => ({ postMessage: (m: unknown) => posted.push(m) });
    dom.window.eval(script);
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: {
        type: 'data',
        servers: [{
          key: 'srv-k1', serverId: 'entry-1', url: 'http://server:8000', serverModelIds: ['wire-model'],
          models: [{ id: 'model-config', vllmModelId: 'wire-model', server: 'entry-1', modelModes: {} }],
        }],
        selectedServerKey: 'srv-k1', selectedModelId: 'model-config',
        knownParams: {}, providersByModel: {}, personalities: [], activePersonalities: {},
        systemMessageCapture: false,
        ...(harness !== undefined ? { harness } : {}),
      },
    }));
    return { dom, posted };
  }

  it('labels Copilot controls as Copilot and routes harness rows to the three commands', () => {
    const { dom, posted } = loadWithHarness({
      personality: 'My Harness Personality', isDefault: false, personalityPath: 'G:/files/my-harness-personality.json',
      recording: true, recordingMarker: 'on',
    });
    const document = dom.window.document;
    const text = document.body.textContent || '';
    expect(text).toContain('Copilot Personality');
    expect(text).toContain('Record Copilot system prompts');
    expect(text).toContain('My Harness Personality');
    expect(text).toContain('ON - stored locally');
    document.getElementById('harnessPersBtn')!.click();
    document.getElementById('harnessRecBtn')!.click();
    document.getElementById('harnessRecOpenBtn')!.click();
    expect(posted.filter((m: any) => m.type === 'harnessCommand').map((m: any) => m.command)).toEqual([
      'vllm-copilot.harness.setPersonality',
      'vllm-copilot.harness.toggleRecording',
      'vllm-copilot.harness.openRecording',
    ]);
    // Routing only: no model-form write rides along with a harness click.
    expect(posted.some((m: any) => m.type === 'save' || m.type === 'applyPersonality' || m.type === 'setSystemMessageCapture')).toBe(false);
    // A running toggle offers the honest next state as its button text.
    expect((document.getElementById('harnessRecBtn') as HTMLButtonElement).textContent).toContain('OFF');
  });

  it('renders Default/OFF when the payload carries no harness state at all', () => {
    const { dom } = loadWithHarness(undefined);
    const text = dom.window.document.body.textContent || '';
    expect(text).toContain('Default (upstream DeepSeek Harness prompt)');
    expect(text).toContain('OFF - nothing is recorded');
  });

  it('refreshes the harness card while a dirty Copilot draft survives unsaved', () => {
    const servers = [{
      key: 'srv-k1', serverId: 'entry-1', url: 'http://server:8000', serverModelIds: ['wire-model'],
      models: [{ id: 'model-config', vllmModelId: 'wire-model', server: 'entry-1', modelModes: {} }],
    }];
    const { dom, posted } = loadWithHarness({
      personality: 'Default (upstream DeepSeek Harness prompt)', isDefault: true, personalityPath: '', recording: false,
    });
    const document = dom.window.document;
    expect(document.body.textContent || '').toContain('OFF - nothing is recorded');
    // Dirty the Copilot form with an unsaved edit (delegated markDirty input).
    const field = document.querySelector('#root input[data-f]') as HTMLInputElement;
    expect(field).not.toBeNull();
    const draftValue = field.value + '-DRAFT';
    field.value = draftValue;
    field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    // Host answers a harness toggle with a fresh payload while the form is dirty.
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: {
        type: 'data', servers, selectedServerKey: 'srv-k1', selectedModelId: 'model-config',
        knownParams: {}, providersByModel: {}, personalities: [], activePersonalities: {},
        systemMessageCapture: false,
        harness: { personality: 'My Voice', isDefault: false, personalityPath: 'my-voice.json', recording: true, recordingMarker: 'on' },
      },
    }));
    // The source-independent harness section refreshed...
    const text = document.body.textContent || '';
    expect(text).toContain('ON - stored locally');
    expect(text).toContain('My Voice');
    // ...while the draft survived the partial update (no full re-render).
    expect((document.querySelector('#root input[data-f]') as HTMLInputElement).value).toBe(draftValue);
    // And the re-wired buttons still route to the real command.
    document.getElementById('harnessRecBtn')!.click();
    expect(posted.some((m: any) => m.type === 'harnessCommand' && m.command === 'vllm-copilot.harness.toggleRecording')).toBe(true);
  });

  it('never claims "nothing is recorded" while a stale ON marker still records', () => {
    // Setting OFF, marker write failed, live marker ON: the card must name the
    // mismatch - the setting alone would lie about privacy.
    const { dom } = loadWithHarness({
      personality: 'Default (upstream DeepSeek Harness prompt)', isDefault: true, personalityPath: '',
      recording: false, recordingMarker: 'on',
    });
    const text = dom.window.document.body.textContent || '';
    expect(text).toContain('OFF requested; the live marker is still ON');
    expect(text).not.toContain('OFF - nothing is recorded');
  });

  it('pre-install ON says "starts when the harness next starts", not "recording"', () => {
    const { dom } = loadWithHarness({
      personality: 'Default (upstream DeepSeek Harness prompt)', isDefault: true, personalityPath: '',
      recording: true, recordingMarker: 'absent',
    });
    const text = dom.window.document.body.textContent || '';
    expect(text).toContain('Enabled - starts recording when the harness next starts');
    expect(text).not.toContain('ON - stored locally');
  });

  it('renders the session harness card even with no server configured', () => {
    // The card needs no model, no server and no harness install - the
    // empty-state early return must not swallow it.
    const dom = new JSDOM('<!doctype html><body><div id="root"></div></body>', {
      runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://webview.test/',
    });
    const posted: any[] = [];
    (dom.window as any).acquireVsCodeApi = () => ({ postMessage: (m: unknown) => posted.push(m) });
    dom.window.eval(script);
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: {
        type: 'data', servers: [], selectedServerKey: '', selectedModelId: '',
        knownParams: {}, providersByModel: {}, personalities: [], activePersonalities: {},
        systemMessageCapture: false,
        harness: { personality: 'Default (upstream DeepSeek Harness prompt)', isDefault: true, personalityPath: '', recording: false },
      },
    }));
    const document = dom.window.document;
    const text = document.body.textContent || '';
    expect(text).toContain('No servers configured');
    expect(document.getElementById('harnessSection')).not.toBeNull();
    expect(text).toContain('OFF - nothing is recorded');
    document.getElementById('harnessPersBtn')!.click();
    expect(posted.some((m: any) => m.type === 'harnessCommand' && m.command === 'vllm-copilot.harness.setPersonality')).toBe(true);
  });
});

// Cluster D regressions. (1) A pinned provider must survive a Save even when
// the fetched endpoint list is empty or stale — an option-less pin renders as
// Auto, and the next Save silently wipes the user's pin (and re-enables the
// Routing dropdown). (2) The defaultMode dropdown is rendered from persisted
// state, so add/rename/remove of mode cards must keep it in sync or a Save
// posts a defaultMode naming a vanished/renamed-away mode. (3) An emptied mode
// list is the store's CLEAR signal (''), never a vestigial {}.
describe('Model Settings webview — provider pin + defaultMode integrity', () => {
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const findSave = (posted: any[]) => [...posted].reverse().find((m: any) => m.type === 'save');

  it('a pinned provider survives save with NO endpoint list, and Routing stays disabled', () => {
    const { dom, posted } = loadWebview({}, ['wire-model'], [], {}, 'openrouter', 'vendor/tag');
    const document = dom.window.document;
    const providerSel = document.querySelector('select[data-f="provider"]') as HTMLSelectElement;
    // The pin renders as a selected fallback option instead of silently
    // dropping to Auto (the value a Save would then have collected).
    expect(providerSel.value).toBe('vendor/tag');
    expect([...providerSel.options].some(o => (o.textContent || '').includes('not listed'))).toBe(true);
    // syncRoutingMode keys off the LIVE selection - a pin means disabled.
    expect((document.querySelector('select[data-f="routingMode"]') as HTMLSelectElement).disabled).toBe(true);

    // A fresh render has Save disabled (clean form): mark dirty, then save.
    const field = document.querySelector('#root input[data-f]') as HTMLInputElement;
    field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    document.getElementById('saveBtn')!.click();
    expect(findSave(posted).config.provider).toBe('vendor/tag');
  });

  it('a pinned provider survives save when the endpoint list omits its tag', () => {
    const { dom, posted } = loadWebview(
      {}, ['wire-model'], [], { 'wire-model': [{ tag: 'other/tag', providerName: 'Other Host' }] },
      'openrouter', 'vendor/tag',
    );
    const document = dom.window.document;
    const providerSel = document.querySelector('select[data-f="provider"]') as HTMLSelectElement;
    expect(providerSel.value).toBe('vendor/tag');
    expect((document.querySelector('select[data-f="routingMode"]') as HTMLSelectElement).disabled).toBe(true);
    const field = document.querySelector('#root input[data-f]') as HTMLInputElement;
    field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    document.getElementById('saveBtn')!.click();
    expect(findSave(posted).config.provider).toBe('vendor/tag');
  });

  it('renaming the default mode follows defaultMode to the new name', async () => {
    const { dom, posted } = loadWebview({ Think: { temperature: 0.5 } });
    const document = dom.window.document;
    const defaultSel = document.querySelector('select[data-f="defaultMode"]') as HTMLSelectElement;
    defaultSel.value = 'Think';

    (document.querySelector('.mode-card .rename-mode-btn') as HTMLElement).click();
    (document.getElementById('modalInput') as HTMLInputElement).value = 'Deep';
    document.getElementById('modalOk')!.click();
    await flush();

    // The dropdown tracks the rename live - no stale 'Think' option left behind.
    expect(defaultSel.value).toBe('Deep');
    expect([...defaultSel.options].map(o => o.value)).toEqual(['', 'Deep']);
    document.getElementById('saveBtn')!.click();
    const save = findSave(posted);
    expect(save.config.defaultMode).toBe('Deep');
    expect(save.config.modelModes).toEqual({ Deep: { temperature: 0.5 } });
  });

  it('removing the default mode clears defaultMode to the "" signal (and an empty mode list saves as "")', async () => {
    const { dom, posted } = loadWebview({ Think: { temperature: 0.5 } });
    const document = dom.window.document;
    const defaultSel = document.querySelector('select[data-f="defaultMode"]') as HTMLSelectElement;
    defaultSel.value = 'Think';

    (document.querySelector('.mode-card .remove-mode-btn') as HTMLElement).click();
    document.getElementById('modalOk')!.click(); // webviewConfirm
    await flush();

    expect(defaultSel.value).toBe('');
    document.getElementById('saveBtn')!.click();
    const save = findSave(posted);
    // '' is the store's explicit CLEAR — a dangling defaultMode would trip the
    // activation validator on every load.
    expect(save.config.defaultMode).toBe('');
    // And the emptied mode list clears as a signal, never a vestigial {}.
    expect(save.config.modelModes).toBe('');
  });

  it('an added mode is immediately selectable as defaultMode and saves', async () => {
    const { dom, posted } = loadWebview({});
    const document = dom.window.document;
    const defaultSel = document.querySelector('select[data-f="defaultMode"]') as HTMLSelectElement;
    expect([...defaultSel.options].map(o => o.value)).toEqual(['']);

    document.getElementById('addModeBtn')!.click();
    (document.getElementById('modalInput') as HTMLInputElement).value = 'Fast';
    document.getElementById('modalOk')!.click();
    await flush();

    expect([...defaultSel.options].map(o => o.value)).toEqual(['', 'Fast']);
    defaultSel.value = 'Fast';
    document.getElementById('saveBtn')!.click();
    const save = findSave(posted);
    expect(save.config.defaultMode).toBe('Fast');
    expect(save.config.modelModes).toEqual({ Fast: {} });
  });
});

// Round-2 regressions for the same form: (1) a capture toggle flipped anywhere
// else (Settings, a command, another window) must reach the checkbox EVEN while
// the form holds unsaved edits — the dirty-draft merge path refreshed the
// harness card and left the capture row lying. (2) An unavailable provider list
// must be named WITH a pin too, not only in bare Auto: the pin renders on a
// fallback option the list never offered, so "no hint" implied the list was
// fine. (3) A pin switched back to Auto has to clear on Save. (4) A mode name
// carrying `" < &` must survive the LIVE defaultMode rebuild, not just the
// initial render.
describe('Model Settings webview — capture sync, provider honesty, mode-name escaping', () => {
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const findSave = (posted: any[]) => [...posted].reverse().find((m: any) => m.type === 'save');
  const servers = () => [{
    key: 'srv-k1', serverId: 'entry-1', url: 'http://server:8000', serverModelIds: ['wire-model'],
    models: [{ id: 'model-config', vllmModelId: 'wire-model', server: 'entry-1', modelModes: {} }],
  }];

  /** Load with a chosen capture state and a handle to re-post 'data'. */
  function loadWithCapture(systemMessageCapture: boolean) {
    const dom = new JSDOM('<!doctype html><body><div id="root"></div></body>', {
      runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://webview.test/',
    });
    const posted: any[] = [];
    (dom.window as any).acquireVsCodeApi = () => ({ postMessage: (m: unknown) => posted.push(m) });
    dom.window.eval(script);
    const send = (capture: boolean) => dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: {
        type: 'data', servers: servers(), selectedServerKey: 'srv-k1', selectedModelId: 'model-config',
        knownParams: {}, providersByModel: {}, personalities: [], activePersonalities: {},
        systemMessageCapture: capture,
      },
    }));
    send(systemMessageCapture);
    return { dom, posted, send };
  }

  it('an external capture toggle reaches the checkbox while the draft is unsaved', () => {
    const { dom, posted, send } = loadWithCapture(false);
    const document = dom.window.document;
    expect((document.getElementById('captureCb') as HTMLInputElement).checked).toBe(false);

    // An unsaved edit in the model form: the next 'data' message must merge,
    // not re-render — which is exactly the path that used to skip the checkbox.
    const field = document.querySelector('#root input[data-f]') as HTMLInputElement;
    const draft = field.value + '-DRAFT';
    field.value = draft;
    field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));

    send(true);

    expect((document.getElementById('captureCb') as HTMLInputElement).checked).toBe(true);
    // The draft survived the partial update (no full re-render).
    expect((document.querySelector('#root input[data-f]') as HTMLInputElement).value).toBe(draft);
    // And nothing about the toggle smuggled a model save out of the draft.
    expect(posted.some((m: any) => m.type === 'save' || m.type === 'setSystemMessageCapture')).toBe(false);

    // Flipping back off tracks too (the checkbox mirrors the setting, always).
    send(false);
    expect((document.getElementById('captureCb') as HTMLInputElement).checked).toBe(false);
  });

  it('names an unavailable provider list with a pin, and keeps Auto-only honest', () => {
    const hints = (dom: any) => [...dom.window.document.querySelectorAll('.field-hint')]
      .map((d: any) => String(d.textContent));

    const pinned = loadWebview({}, ['wire-model'], [], {}, 'openrouter', 'vendor/tag');
    expect(hints(pinned.dom).some(t => t.startsWith(
      'Provider list unavailable - keeping your pinned provider. Check the connection and reopen Model Settings.'))).toBe(true);
    // The fallback option's wording is plain ASCII (no em-dash surprises).
    const pinnedOpt = [...(pinned.dom.window.document.querySelector('select[data-f="provider"]') as any).options]
      .find((o: any) => o.value === 'vendor/tag');
    expect(String(pinnedOpt.textContent)).toBe('vendor/tag (not listed - provider list may be stale)');

    const auto = loadWebview({}, ['wire-model'], [], {}, 'openrouter');
    expect(hints(auto.dom).some(t => t.startsWith(
      'Provider list unavailable - only Auto. Check the connection and reopen Model Settings.'))).toBe(true);

    // A NON-empty list never claims the list is unavailable — pin or no pin.
    const listed = loadWebview(
      {}, ['wire-model'], [], { 'wire-model': [{ tag: 'other/tag', providerName: 'Other Host' }] },
      'openrouter', 'vendor/tag',
    );
    expect(hints(listed.dom).some(t => t.startsWith('Provider list unavailable'))).toBe(false);
  });

  it('switching a pinned provider back to Auto clears provider on Save and re-enables Routing', () => {
    const { dom, posted } = loadWebview(
      {}, ['wire-model'], [], { 'wire-model': [{ tag: 'other/tag', providerName: 'Other Host' }] },
      'openrouter', 'vendor/tag',
    );
    const document = dom.window.document;
    const providerSel = document.querySelector('select[data-f="provider"]') as HTMLSelectElement;
    const routingSel = document.querySelector('select[data-f="routingMode"]') as HTMLSelectElement;
    expect(providerSel.value).toBe('vendor/tag');
    expect(routingSel.disabled).toBe(true);

    providerSel.value = ''; // the Auto option
    providerSel.dispatchEvent(new dom.window.Event('change', { bubbles: true }));

    // Live sync (no save-and-re-render detour): Routing is selectable again and
    // the "Routing is fixed when a provider is pinned" hint steps aside.
    expect(routingSel.disabled).toBe(false);
    expect((document.getElementById('routingHint') as HTMLElement).hidden).toBe(true);
    document.getElementById('saveBtn')!.click();

    const save = findSave(posted);
    // '' is the store's CLEAR signal — anything else leaves the pin in place.
    expect(save.config.provider).toBe('');
    // Standard is the default, so it maps to omission too.
    expect(save.config.routingMode).toBe('');
  });

  it('a mode name carrying " < & round-trips through the live defaultMode rebuild', async () => {
    const NAME = 'Think "Deep" <x> & co';
    const { dom, posted } = loadWebview({ [NAME]: { temperature: 0.5 } });
    const document = dom.window.document;
    const defaultSel = document.querySelector('select[data-f="defaultMode"]') as HTMLSelectElement;
    // Initial render escapes into the attribute and unescapes back out.
    expect([...defaultSel.options].map(o => o.value)).toEqual(['', NAME]);
    defaultSel.value = NAME;
    expect(defaultSel.value).toBe(NAME);

    // Add a mode: syncDefaultModeSelect() rebuilds every option from the live
    // .mode-card dataset, which is where a half-escaped name would mangle.
    document.getElementById('addModeBtn')!.click();
    (document.getElementById('modalInput') as HTMLInputElement).value = 'Fast';
    document.getElementById('modalOk')!.click();
    await flush();

    expect([...defaultSel.options].map(o => o.value)).toEqual(['', NAME, 'Fast']);
    expect(defaultSel.value).toBe(NAME); // selection followed the rebuild verbatim
    document.getElementById('saveBtn')!.click();
    const save = findSave(posted);
    expect(save.config.defaultMode).toBe(NAME);
    expect(Object.keys(save.config.modelModes)).toEqual([NAME, 'Fast']);
  });
});

// The cross-OS personality bug, pinned at the dropdown: a shipped preset is
// identified by NAME (data-name), not by the machine-bound path - the same
// settings entry must select the right option on every OS, and applying it
// must post the name so the host stores the portable reference.
describe('personality dropdown (portable name references)', () => {
  const ROBOT_PATH = 'G:/globalStorage/personalities/prompt-replacements-sarcastic-robot.json';
  const personalities = [
    { name: 'Sarcastic Robot', description: 'chrome-plated asshole', sourcePath: ROBOT_PATH, bundled: true },
    { name: 'My Fork', description: 'user file', sourcePath: 'G:/globalStorage/personalities/my-fork.json' },
  ];

  function loadPersonality(modelExtras: Record<string, unknown>, activePersonalities: Record<string, string | null>) {
    const dom = new JSDOM('<!doctype html><body><div id="root"></div></body>', {
      runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://webview.test/',
    });
    const posted: any[] = [];
    (dom.window as any).acquireVsCodeApi = () => ({ postMessage: (m: unknown) => posted.push(m) });
    dom.window.eval(script);
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: {
        type: 'data',
        servers: [{
          key: 'srv-k1', serverId: 'entry-1', url: 'http://server:8000', serverModelIds: ['wire-model'],
          models: [{ id: 'model-config', vllmModelId: 'wire-model', server: 'entry-1', modelModes: {}, ...modelExtras }],
        }],
        selectedServerKey: 'srv-k1', selectedModelId: 'model-config',
        knownParams: {}, providersByModel: {}, personalities, activePersonalities, systemMessageCapture: false,
      },
    }));
    return { dom, posted };
  }

  it('a stored NAME selects the bundled option and re-applies as a name reference', () => {
    const { dom, posted } = loadPersonality({ personality: 'Sarcastic Robot' }, { 'model-config': 'Sarcastic Robot' });
    const sel = dom.window.document.getElementById('personalitySel') as HTMLSelectElement;
    // Selected option is the bundled preset (its value is the local path —
    // selection proves the data-name match, not any path equality).
    expect(sel.value).toBe(ROBOT_PATH);
    expect(sel.options[sel.selectedIndex].textContent).toBe('Sarcastic Robot');
    // No phantom "(user file)" option: the name matched a real entry.
    expect([...sel.options].some(o => o.textContent.includes('(user file)'))).toBe(false);

    // Re-applying the same preset posts the NAME (portable), not just the path.
    sel.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    expect(posted.at(-1)).toEqual({
      type: 'applyPersonality', server: 'entry-1', id: 'model-config',
      sourcePath: ROBOT_PATH, name: 'Sarcastic Robot',
    });
  });

  it('choosing a bundled preset posts the name; a user file option posts no name', () => {
    const { dom, posted } = loadPersonality({}, {});
    const sel = dom.window.document.getElementById('personalitySel') as HTMLSelectElement;

    sel.value = ROBOT_PATH; // shipped preset
    sel.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    expect(posted.at(-1).name).toBe('Sarcastic Robot');

    sel.value = 'G:/globalStorage/personalities/my-fork.json'; // user-dropped file
    sel.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    expect(posted.at(-1).name).toBeUndefined();
    expect(posted.at(-1).sourcePath).toBe('G:/globalStorage/personalities/my-fork.json');
  });

  it('a foreign-machine path naming no option still renders the honest user-file option', () => {
    // Pre-migration shape on a new machine: stored path is unreachable and
    // matches nothing - the dropdown shows the label, never a false Default.
    const { dom } = loadPersonality(
      { systemMessageReplacementsFile: 'c:\\Users\\me\\personalities\\my-fork.json' },
      { 'model-config': 'My Fork' },
    );
    const sel = dom.window.document.getElementById('personalitySel') as HTMLSelectElement;
    const text = [...sel.options].map(o => o.textContent);
    expect(text.some(t => t.includes('(user file)'))).toBe(true);
    expect(sel.selectedIndex).toBe(sel.options.length - 1);
  });

  it('Default still clears with no name field attached', () => {
    const { dom, posted } = loadPersonality({ personality: 'Sarcastic Robot' }, { 'model-config': 'Sarcastic Robot' });
    const sel = dom.window.document.getElementById('personalitySel') as HTMLSelectElement;
    sel.value = ''; // Default (no personality)
    sel.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    expect(posted.at(-1)).toEqual({ type: 'applyPersonality', server: 'entry-1', id: 'model-config', clear: true });
  });

  it('a typed replacements file clears the preset name; an untouched one keeps it', () => {
    // The preset NAME outranks systemMessageReplacementsFile when the request is
    // built, so a path typed next to a preset would be silently ignored: Save
    // must drop the name alongside the path.
    const typed = loadPersonality({ personality: 'Sarcastic Robot' }, {});
    const document = typed.dom.window.document;
    const path = document.querySelector('[data-f="systemMessageReplacementsFile"]') as HTMLInputElement;
    path.value = 'G:/me/my-fork.json';
    path.dispatchEvent(new typed.dom.window.Event('input', { bubbles: true }));
    document.getElementById('saveBtn')!.click();
    const saved = typed.posted.at(-1).config;
    expect(saved.systemMessageReplacementsFile).toBe('G:/me/my-fork.json');
    expect(saved.personality).toBe('');

    // Nothing typed → nothing to demote: the stored preset rides along untouched.
    const kept = loadPersonality({ personality: 'Sarcastic Robot' }, {});
    const doc2 = kept.dom.window.document;
    (doc2.querySelector('#root input[data-f]') as HTMLInputElement)
      .dispatchEvent(new kept.dom.window.Event('input', { bubbles: true }));
    doc2.getElementById('saveBtn')!.click();
    expect(kept.posted.at(-1).config.personality).toBe('Sarcastic Robot');
  });
});

// The draft guard and the modals: navigation re-renders from the persisted
// store, so it asks before discarding unsaved edits — and every dialog has to be
// workable from the keyboard (Escape / Enter / focus), including the parameter
// picker whose control is a <select>, not an <input>.
describe('Model Settings webview — draft guard and keyboard-operable modals', () => {
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const settle = () => new Promise((r) => setTimeout(r, 80)); // showModal's focus timer
  const MODEL = { id: 'model-config', vllmModelId: 'wire-model', server: 'entry-1', modelModes: {} };

  function load(servers: any[], knownParams: Record<string, unknown> = {}, selectedModelId = 'model-config') {
    const dom = new JSDOM(
      '<!doctype html><body><div id="root"></div>' +
        '<div class="modal-overlay" id="modal"><div id="modalBody"></div></div></body>',
      { runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://webview.test/' },
    );
    const posted: any[] = [];
    (dom.window as any).acquireVsCodeApi = () => ({ postMessage: (m: unknown) => posted.push(m) });
    dom.window.eval(choicesScript); // the real form wraps #mSel in Choices.js
    dom.window.eval(script);
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: {
        type: 'data', servers, selectedServerKey: servers[0].key, selectedModelId,
        knownParams, providersByModel: {}, personalities: [], activePersonalities: {},
        systemMessageCapture: false,
      },
    }));
    return { posted, document: dom.window.document, window: dom.window as any };
  }
  const server = (models: any[], key = 'srv-k1') => ({
    key, serverId: key === 'srv-k1' ? 'entry-1' : 'entry-2', url: `http://${key}:8000`,
    serverModelIds: ['wire-model'], models,
  });
  const draft = (dom: any) => {
    const field = dom.document.querySelector('#root input[data-f="displayName"]') as HTMLInputElement;
    field.value = 'DRAFT';
    field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    return field;
  };
  const key = (dom: any, target: Element, k: string) =>
    target.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: k, bubbles: true }));

  it('switching the model while dirty asks, and Cancel keeps model, draft and dirty', async () => {
    const second = { ...MODEL, id: 'second', vllmModelId: 'wire-2' };
    const dom = load([server([MODEL, second])]);
    draft(dom);
    expect((dom.document.getElementById('saveBtn') as HTMLButtonElement).disabled).toBe(false);

    const sel = () => dom.document.getElementById('mSel') as HTMLSelectElement;
    sel().value = 'second';
    sel().dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    expect(dom.document.getElementById('modal')!.classList.contains('show')).toBe(true);
    expect(dom.document.getElementById('modalBody')!.textContent).toContain('unsaved changes');
    dom.document.getElementById('modalCancel')!.click();
    await flush();

    // Cancelled: the picker (and its Choices wrapper) is back on the model the
    // form still shows, and nothing re-rendered — the draft and dirty survive.
    expect(sel().value).toBe('model-config');
    expect(dom.document.querySelectorAll('.choices').length).toBe(1);
    expect((dom.document.querySelector('#root input[data-f="displayName"]') as HTMLInputElement).value).toBe('DRAFT');
    expect(dom.document.getElementById('dirtyStatus')!.textContent).toContain('Unsaved changes');

    // Confirmed: the switch lands and the form resets to persisted state.
    sel().value = 'second';
    sel().dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    dom.document.getElementById('modalOk')!.click();
    await flush();
    expect(sel().value).toBe('second');
    expect((dom.document.querySelector('#root input[data-f="displayName"]') as HTMLInputElement).value).not.toBe('DRAFT');
    expect((dom.document.getElementById('saveBtn') as HTMLButtonElement).disabled).toBe(true);
  });

  it('switching the server while dirty asks, and Cancel keeps the current server', async () => {
    const dom = load([server([MODEL]), server([{ ...MODEL, id: 'other' }], 'srv-k2')]);
    draft(dom);

    const sSel = dom.document.getElementById('sSel') as HTMLSelectElement;
    sSel.value = 'srv-k2';
    sSel.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    expect(dom.document.getElementById('modal')!.classList.contains('show')).toBe(true);
    dom.document.getElementById('modalCancel')!.click();
    await flush();

    expect((dom.document.getElementById('sSel') as HTMLSelectElement).value).toBe('srv-k1');
    expect((dom.document.querySelector('#root input[data-f="displayName"]') as HTMLInputElement).value).toBe('DRAFT');
    expect((dom.document.getElementById('saveBtn') as HTMLButtonElement).disabled).toBe(false);

    sSel.value = 'srv-k2';
    sSel.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    dom.document.getElementById('modalOk')!.click();
    await flush();
    expect((dom.document.getElementById('sSel') as HTMLSelectElement).value).toBe('srv-k2');
    expect((dom.document.getElementById('saveBtn') as HTMLButtonElement).disabled).toBe(true);
  });

  it('a clean form switches without asking', () => {
    const second = { ...MODEL, id: 'second', vllmModelId: 'wire-2' };
    const dom = load([server([MODEL, second])]);
    const sel = dom.document.getElementById('mSel') as HTMLSelectElement;
    sel.value = 'second';
    sel.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    expect(dom.document.getElementById('modal')!.classList.contains('show')).toBe(false);
    expect((dom.document.getElementById('mSel') as HTMLSelectElement).value).toBe('second');
  });

  it('Escape cancels a modal, Enter submits one, and the listener dies with it', async () => {
    const dom = load([server([MODEL])]);
    const body = dom.document.getElementById('modalBody')!;
    const cards = () => dom.document.querySelectorAll('.mode-card').length;

    dom.document.getElementById('addModeBtn')!.click();
    (dom.document.getElementById('modalInput') as HTMLInputElement).value = 'Fast';
    key(dom, body, 'Enter');
    await flush();
    expect(cards()).toBe(1);
    expect(dom.document.getElementById('modal')!.classList.contains('show')).toBe(false);

    dom.document.getElementById('addModeBtn')!.click();
    key(dom, body, 'Escape');
    await flush();
    expect(cards()).toBe(1);
    expect(dom.document.getElementById('modal')!.classList.contains('show')).toBe(false);

    // Closed dialogs stop owning the keyboard: a stray Enter adds nothing.
    key(dom, body, 'Enter');
    await flush();
    expect(cards()).toBe(1);
  });

  it('the parameter picker focuses its <select> and Enter commits the pick', async () => {
    const dom = load([server([{ ...MODEL, defaultParams: {} }])], {
      top_p: { label: 'Top P', type: 'number' },
    });
    dom.document.getElementById('addDpBtn')!.click();
    const pick = dom.document.getElementById('modalInput') as HTMLSelectElement;
    expect(pick.tagName).toBe('SELECT');
    await settle();
    expect(dom.document.activeElement).toBe(pick);

    key(dom, pick, 'Enter');
    await flush();
    expect(dom.document.querySelector('#dpList [data-dk="top_p"]')).not.toBeNull();
    expect((dom.document.getElementById('saveBtn') as HTMLButtonElement).disabled).toBe(false);
  });

  it('asks for a free-form parameter name once every known parameter is used', async () => {
    const dom = load(
      [server([{ ...MODEL, defaultParams: { parallel_tool_calls: true } }])],
      { parallel_tool_calls: { label: 'Parallel Tool Calls', type: 'string', options: ['true', 'false'] } },
    );
    dom.document.getElementById('addDpBtn')!.click();
    expect(dom.document.getElementById('modalBody')!.textContent).toContain('Parameter name (snake_case):');
    (dom.document.getElementById('modalInput') as HTMLInputElement).value = 'mirostat';
    dom.document.getElementById('modalOk')!.click();
    await flush();

    const input = dom.document.querySelector<HTMLInputElement>('#dpList input[data-dk="mirostat"]')!;
    expect(input).not.toBeNull();
    input.value = '2';
    dom.document.getElementById('saveBtn')!.click();
    expect(dom.posted.at(-1).config.defaultParams).toEqual({ parallel_tool_calls: true, mirostat: 2 });

    // The same name twice is refused, not duplicated.
    dom.document.getElementById('addDpBtn')!.click();
    (dom.document.getElementById('modalInput') as HTMLInputElement).value = 'mirostat';
    dom.document.getElementById('modalOk')!.click();
    await flush();
    expect(dom.document.querySelectorAll('#dpList input[data-dk="mirostat"]').length).toBe(1);
  });
});

// A Unified Mixers gateway lists BARE catalog ids in its model list while this
// extension puts its own `:Mode` suffix on the wire id. Joining the two without
// stripping the suffix made every mode-suffixed model read as stale — labelled
// "(inactive)" — and offered the same bare catalog row a second time as an
// unconfigured stub. On a real vLLM server the whole wire id IS the served id,
// so a suffixed model there is genuinely not running and must stay marked.
describe('Model Settings webview — umixer `:Mode` wire ids against bare catalog rows', () => {
  function modelOptionLabels(server: any): string[] {
    const dom = new JSDOM(
      '<!doctype html><body><div id="root"></div>' +
        '<div class="modal-overlay" id="modal"><div id="modalBody"></div></div></body>',
      { runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://webview.test/' },
    );
    (dom.window as any).acquireVsCodeApi = () => ({ postMessage: () => {} });
    dom.window.eval(choicesScript);
    dom.window.eval(script);
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: {
        type: 'data', servers: [server], selectedServerKey: server.key,
        selectedModelId: server.models[0].id,
        knownParams: {}, providersByModel: {}, personalities: [], activePersonalities: {},
        systemMessageCapture: false,
      },
    }));
    const sel = dom.window.document.getElementById('mSel') as HTMLSelectElement;
    return [...sel.options].map((o: HTMLOptionElement) => o.textContent ?? '');
  }

  const gatewayServer = (serverType: string) => ({
    key: 'srv-k1', serverId: 'entry-1', url: 'http://gateway:8000',
    serverType, serverModelIds: ['qwen3.8'],
    models: [{ id: 'qwen3.8:Think', vllmModelId: 'qwen3.8:Think', server: 'entry-1', modelModes: { Think: {} } }],
  });

  it('does not mark a `:Mode` model inactive nor duplicate its catalog row', () => {
    const labels = modelOptionLabels(gatewayServer('umixer'));
    expect(labels).toEqual(['qwen3.8:Think']);
    expect(labels.join('\n')).not.toContain('(inactive)');
    expect(labels).not.toContain('qwen3.8 (not configured)');
  });

  it('still marks a `:Mode` model inactive on a plain vLLM server', () => {
    // Here the wire id is the served id: `qwen3.8:Think` is genuinely absent,
    // so the stale marker stands and the bare row remains an unconfigured stub.
    const labels = modelOptionLabels(gatewayServer('vllm'));
    expect(labels).toEqual(['qwen3.8:Think (inactive)', 'qwen3.8 (not configured)']);
  });
});
