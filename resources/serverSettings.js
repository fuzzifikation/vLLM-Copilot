// Model Settings Webview - runs inside webview iframe
// Receives data via postMessage from extension

(function() {
  'use strict';

  const vscode = acquireVsCodeApi();
  let S = { servers: [], selServer: '', selModel: '', mc: null, knownParams: {}, personalities: [], activePersonalities: {} };
  const secState = {};

  // Dirty tracking: the form is a draft over the persisted config (S.servers).
  // Any edit marks it dirty; render() (Revert, a server/model switch, or a host
  // refresh after save) resets it. Save All / Revert are enabled only while dirty.
  let dirty = false;
  function markDirty() { if (!dirty) { dirty = true; setDirtyUI(); } }
  function setDirtyUI() {
    const status = document.getElementById('dirtyStatus');
    const saveBtn = document.getElementById('saveBtn');
    const revertBtn = document.getElementById('revertBtn');
    if (status) { status.textContent = dirty ? '\u25CF Unsaved changes' : ''; status.classList.toggle('dirty', dirty); }
    if (saveBtn) saveBtn.disabled = !dirty;
    if (revertBtn) revertBtn.disabled = !dirty;
  }
  // Navigating away from the current server/model re-renders from the persisted
  // store, which throws an unsaved draft away — so ask first, and on Cancel run
  // `restore` INSTEAD of render(): the form fields and the dirty flag survive.
  // Clean forms take the synchronous path (no prompt, no await).
  function guardDraft(apply, restore) {
    if (!dirty) { apply(); return; }
    void webviewConfirm('You have unsaved changes. Discard them?')
      .then(ok => { if (ok) { apply(); } else { restore(); } });
  }
  // Routing mode only applies when routing is Auto. Called on render (initial
  // paint) and whenever the Provider dropdown changes, so the Routing dropdown
  // tracks the LIVE provider selection instead of the last-saved config.
  function syncRoutingMode() {
    const provider = document.querySelector('select[data-f="provider"]');
    const routing = document.querySelector('select[data-f="routingMode"]');
    const hint = document.getElementById('routingHint');
    if (!provider || !routing) return;
    const pinned = provider.value !== '';
    routing.disabled = pinned;
    if (hint) hint.hidden = !pinned;
  }
  // Field edits bubble input/change from inside #root. Navigation and auto-applied
  // controls are excluded: the server/model selects and the Choices.js wrapper
  // around the model picker (their re-render resets dirty), the personality
  // dropdown + capture toggle (auto-save via their own handlers).
  // Modal inputs live outside #root, so they are naturally excluded.
  document.addEventListener('input', e => {
    if (e.target.closest && e.target.closest('#root') && !e.target.closest('#sSel, #mSel, #sTypeSel, #personalitySel, #captureCb, .choices')) markDirty();
  });
  document.addEventListener('change', e => {
    if (e.target.closest && e.target.closest('#root') && !e.target.closest('#sSel, #mSel, #sTypeSel, #personalitySel, #captureCb, .choices')) markDirty();
  });

  // Set before posting a 'save' and consumed by the next 'data' message. A save is
  // answered with a full re-render (the form then reflects persisted state and the
  // dirty indicator resets). Any OTHER 'data' message — an auto-applied personality
  // change, or a models write from another command (auto-configure, add/remove model,
  // Set Personality) — must NOT wipe an open draft: when the form is dirty, state is
  // merged and the draft preserved instead of re-rendering. The decision is made on
  // live state at message time (not a one-shot flag), so it cannot misfire under
  // concurrent refreshes.
  let pendingSave = false;
  // Whether the form was last rendered against a CONFIGURED store entry (as
  // opposed to an unconfigured server-model stub, whose save legitimately
  // creates the entry). The save-time deleted-model guard reads this.
  let lastRenderConfigured = false;
  // Live Choices.js instance wrapping the model select - destroyed at the top
  // of every render() because render() rebuilds the form HTML wholesale.
  let mChoices = null;

  // Wait for data from extension
  window.addEventListener('message', e => {
    // A failed save: the extension answers with 'save-failed' (no 'data' refresh
    // follows, so `pendingSave` would otherwise stay set and the NEXT unrelated
    // 'data' message would be misread as the save's answer and wipe the draft).
    // Clear the stale flag and re-arm the dirty indicator WITHOUT touching field
    // values — the user's unsaved edits stay put, and a later external refresh
    // correctly merges instead of discarding them.
    if (e.data && e.data.type === 'save-failed') {
      pendingSave = false;
      markDirty();
      return;
    }
    if (e.data && e.data.type === 'data') {
      // Preserve the user's current server/model selection across refreshes —
      // the host always posts the first server/first model, which would reset
      // the dropdown to #1 after e.g. applying a personality to a lower model.
      // Fall back to the posted values only when the current selection is gone.
      const prevServer = S.selServer;
      const prevModel = S.selModel;
      S.servers = e.data.servers;
      S.selServer = S.servers.some(s => s.key === prevServer) ? prevServer : e.data.selectedServerKey;
      const sv = S.servers.find(s => s.key === S.selServer);
      const modelExists = !!sv && [...(sv.models || []).map(m => m.id || m.vllmModelId), ...(sv.serverModelIds || [])].includes(prevModel);
      S.selModel = modelExists ? prevModel : e.data.selectedModelId;
      S.knownParams = e.data.knownParams || {};
      S.providersByModel = e.data.providersByModel || {};
      S.personalities = e.data.personalities || [];
      S.activePersonalities = e.data.activePersonalities || {};
      S.systemMessageCapture = e.data.systemMessageCapture === true;
      S.harness = e.data.harness || S.harness || null;
      // External change while the form is dirty (unsaved edits) must not be wiped by
      // a full re-render. After a 'save' (pendingSave), or when the form is clean,
      // re-render so the form reflects the latest persisted state.
      const keepDraft = dirty && !pendingSave;
      pendingSave = false;
      if (keepDraft) {
        // Merge the new baseline without rebuilding the form, so the rest of
        // the draft (unsaved edits) is not discarded.
        // Refresh the model baseline itself too: save() spreads S.mc as the
        // payload base, so a stale entry here would write back fields the form
        // never renders (cost, family, preset metadata) from a pre-refresh
        // snapshot. Draft edits are safe — they live in the form controls, which
        // overwrite the baseline on save. When the entry vanished from the fresh
        // data, S.mc keeps the old shape and the save-time guard refuses.
        if (sv && sv.models) {
          const freshMc = sv.models.find(m => (m.id || m.vllmModelId) === S.selModel);
          if (freshMc) S.mc = freshMc;
        }
        // The harness card is independent of the Copilot draft: refresh that
        // section alone and re-wire its three buttons, so a recording toggle
        // issued while this form is dirty cannot leave a stale ON/OFF on the
        // screen. A full render() would throw the unsaved edits away.
        const harnessSection = document.getElementById('harnessSection');
        if (harnessSection) {
          harnessSection.innerHTML = sec('DeepSeek Harness (session)', harnessCard());
          wireHarness();
        }
        // Same story for the Copilot capture toggle: it lives OUTSIDE the model
        // draft (its own handler posts immediately, and markDirty excludes it),
        // so syncing it cannot clobber an unsaved edit — while skipping the sync
        // left the checkbox lying after a toggle from Settings, a command, or
        // another window arrived while this form happened to be dirty.
        const captureCb = document.getElementById('captureCb');
        if (captureCb) captureCb.checked = S.systemMessageCapture;
      } else {
        try { render(); } catch(err) {
          document.getElementById('root').innerHTML = '<p style="color:var(--vscode-errorForeground)">Render error: ' + E(err.message) + '</p>';
        }
      }
    }
  });
  vscode.postMessage({ type: 'ready' });

  // textContent/innerHTML does NOT escape double quotes, and results land in
  // value="..."/title="..." attributes for third-party strings (CR-27).
  function E(s) { const d = document.createElement('div'); d.textContent = s; return d.innerHTML.replace(/"/g, '&quot;'); }

  // Compact token-count label for provider rows, three significant figures
  // like the dashboard's fmtCount: 32768 → "32.8k", 131072 → "131k",
  // 1234 → "1.23k", trailing zeros trimmed, a near-1M value rolls to "1M"
  // (999500+ → "1M"). null/0 → null.
  // Kept tiny: these are informational annotations on a dropdown option, not
  // precise accounting.
  function fmtTok(n) {
    if (typeof n !== 'number' || !isFinite(n) || n <= 0) return null;
    var trim = function (v) { return String(parseFloat(v.toPrecision(3))); };
    if (n >= 999500) return trim(n / 1e6) + 'M';
    if (n >= 1e3) return trim(n / 1e3) + 'k';
    return String(n);
  }
  // The provider's limits as a compact suffix for the dropdown option, e.g.
  // " · Ctx (131k tot, 2k out)". Both parts are present only when the API
  // reported them — never invented. The exact numbers ride in the hover title.
  function providerLimitsLabel(ep) {
    const ctx = fmtTok(ep.contextLength);
    const out = fmtTok(ep.maxCompletionTokens);
    const parts = [];
    if (ctx) parts.push(ctx + ' tot');
    if (out) parts.push(out + ' out');
    return parts.length > 0 ? ' · Ctx (' + parts.join(', ') + ')' : '';
  }

  // Per-token USD string → per-1M USD, or null when absent/malformed/negative
  // (OpenRouter reports "-1" for unknown dynamic-router prices). Same conversion
  // as the dashboard's perMillion — mirrored here because the webview can't
  // import the TS helper.
  function perM(v) {
    if (typeof v !== 'string' || v.trim() === '') return null;
    const n = Number(v);
    if (!isFinite(n) || n < 0) return null;
    return n * 1e6;
  }
  // Compact per-1M USD: up to 4 decimals, trailing zeros trimmed ("1.2052",
  // "0.66", "3.17"). Locale-independent (always "." decimal, no grouping) —
  // same discipline as the dashboard's money display.
  function fmtUsd(v) {
    if (v === null || !isFinite(v)) return null;
    return '$' + (Math.round(v * 1e4) / 1e4).toString();
  }
  // " · Cost/M (in $0.66, out $1.98[, cache $0.12])" — only present fields are
  // shown; a provider without cache pricing simply omits it. Exact values ride
  // in the hover title (same pattern as the context/output limits).
  function providerPricingLabel(ep) {
    // worst_case = parser's per-field peak over time-of-day windows (present
    // exactly when the provider prices by time of day); base rates otherwise.
    const p0 = (ep && ep.pricing) || {};
    const p = p0.worst_case || p0;
    const parts = [];
    const inRate = fmtUsd(perM(p.prompt));
    const outRate = fmtUsd(perM(p.completion));
    const cacheRate = fmtUsd(perM(p.input_cache_read));
    if (inRate) parts.push('in ' + inRate);
    if (outRate) parts.push('out ' + outRate);
    if (cacheRate) parts.push('cache ' + cacheRate);
    return parts.length > 0 ? ' · Cost/M (' + parts.join(', ') + ')' : '';
  }
  // Full-precision per-1M prices for the hover title, e.g. "prompt $1.2052/M,
  // completion $3.1655/M, cache $0.1205/M".
  function providerPricingTitle(ep) {
    const p0 = (ep && ep.pricing) || {};
    const p = p0.worst_case || p0;
    const parts = [];
    const inRate = perM(p.prompt);
    const outRate = perM(p.completion);
    const cacheRate = perM(p.input_cache_read);
    if (inRate !== null) parts.push('prompt $' + (Math.round(inRate * 1e6) / 1e6) + '/M');
    if (outRate !== null) parts.push('completion $' + (Math.round(outRate * 1e6) / 1e6) + '/M');
    if (cacheRate !== null) parts.push('cache $' + (Math.round(cacheRate * 1e6) / 1e6) + '/M');
    if (p0.worst_case) parts.push('time-of-day pricing - shown at the peak window, check OpenRouter for the windows');
    return parts.join(', ');
  }

  // Selection is keyed by server-group identity (a URL may host several header
  // identities). Messages that target a server need the real display URL.
  function selServerUrl() {
    const sv = S.servers.find(s => s.key === S.selServer) || S.servers[0];
    return sv ? sv.url : '';
  }

  // Registry entry id for the current target: the selected model's own `server`
  // when it has one (configured models and render-time stubs always do), the
  // selected group's primary entry as fallback.
  function selServerId() {
    if (S.mc && S.mc.server) return S.mc.server;
    const sv = S.servers.find(s => s.key === S.selServer) || S.servers[0];
    return sv ? sv.serverId : '';
  }

  function showModal(html, onOk) {
    const overlay = document.getElementById('modal');
    const body = document.getElementById('modalBody');
    body.innerHTML = html;
    overlay.classList.add('show');
    // First CONTROL, not just the first input: webviewParamPick's <select> needs
    // focus so the dialog is operable (and keys land on it) without a mouse.
    const first = body.querySelector('input, select');
    if (first) setTimeout(() => first.focus(), 50);
    return new Promise(resolve => {
      // Capture phase on the document: the dialog owns Escape/Enter while open,
      // wherever the focus sits inside it.
      const onKey = e => {
        const tag = (e.target && e.target.tagName) || '';
        if (e.key === 'Escape') { e.preventDefault(); close(null); }
        // Enter confirms — except where it means something else: a newline in a
        // textarea, or activating the focused button (Cancel stays Cancel).
        else if (e.key === 'Enter' && tag !== 'TEXTAREA' && tag !== 'BUTTON') { e.preventDefault(); close(onOk ? onOk() : null); }
      };
      const close = value => {
        document.removeEventListener('keydown', onKey, true);
        resolve(value);
        overlay.classList.remove('show');
      };
      body.querySelector('#modalOk').onclick = () => close(onOk ? onOk() : null);
      const cancel = body.querySelector('#modalCancel');
      if (cancel) cancel.onclick = () => close(null);
      document.addEventListener('keydown', onKey, true);
    });
  }

  function webviewPrompt(title, defaultVal) {
    return showModal(
      '<label>' + E(title) + '</label><input type="text" id="modalInput" value="' + E(defaultVal || '') + '" />' +
      '<div class="modal-actions"><button id="modalCancel">Cancel</button><button id="modalOk">OK</button></div>',
      () => document.getElementById('modalInput').value
    );
  }

  function webviewConfirm(msg) {
    return showModal(
      '<p>' + E(msg) + '</p><div class="modal-actions"><button id="modalCancel">Cancel</button><button id="modalOk">Confirm</button></div>',
      () => true
    );
  }

  function webviewAlert(msg) {
    return showModal(
      '<p>' + E(msg) + '</p><div class="modal-actions"><button id="modalOk">OK</button></div>',
      () => true
    );
  }

  function render() {
    // The form HTML is rebuilt wholesale below - tear down the searchable
    // model picker first so it detaches cleanly from the old select.
    if (mChoices) { mChoices.destroy(); mChoices = null; }
    const r = document.getElementById('root');
    if (!S.servers.length) {
      // No model form to show - but the session-wide harness card needs no
      // model at all, so it renders here too: the same builder and the same
      // wiring, never a second harness truth. (The sidebar section stays the
      // primary route before install.)
      r.innerHTML = '<p class="empty-state">No servers configured. Run "Add or Reconfigure Server/Model" first.</p>'
        + '<div id="harnessSection">' + sec('DeepSeek Harness (session)', harnessCard()) + '</div>';
      wireHarness();
      return;
    }
    const sv = S.servers.find(s => s.key === S.selServer) || S.servers[0];
    if (sv.key !== S.selServer) S.selServer = sv.key;

    // A Unified Mixers gateway lists BARE catalog ids in `/v1/models` while the
    // extension puts its `:Mode` suffix on the wire id. Every join to the
    // server-reported list therefore compares the catalog half (same rule as
    // gatewayCatalogId in the core). Other backends match their wire id whole.
    const isUmixer = (sv.serverType || sv.detectedServerType) === 'umixer';
    const catalogIdOf = (wire) => {
      if (!isUmixer) return wire;
      const c = wire.indexOf(':');
      return c > 0 ? wire.slice(0, c) : wire;
    };

    // Combined model list: configured models (keyed by the extension `id`) plus
    // server-reported models that have no configured entry (keyed by the server
    // model id). A server model already covered by a configured entry — either by
    // its `id` or its wire `vllmModelId` — is not listed a second time.
    const configKey = (m) => m.id || m.vllmModelId || '';
    const configKeys = new Set(sv.models.map(configKey));
    const coveredWire = new Set(sv.models.map(m => catalogIdOf(m.vllmModelId || m.id || '')));
    const allOptions = [
      ...sv.models.map(m => ({ value: configKey(m), configured: true, mc: m })),
      ...(sv.serverModelIds || [])
        .filter(serverId => !configKeys.has(serverId) && !coveredWire.has(serverId))
        .map(serverId => ({ value: serverId, configured: false, mc: {
          // Unconfigured stub: saving it creates the entry on the group's
          // primary registry entry. Backend type lives on the entry, not here.
          vllmModelId: serverId, id: serverId, server: sv.serverId
        } })),
    ];

    // Find the currently selected model config, or the matching option (unconfigured stub).
    let mc = sv.models.find(m => configKey(m) === S.selModel);
    if (!mc) {
      const opt = allOptions.find(o => o.value === S.selModel);
      if (opt) mc = opt.mc;
    }
    if (!mc) {
      // The selection may be a wire id whose configured entry uses a composite id
      // (e.g. just saved an unconfigured stub — patchModelConfig derives the id).
      // Remap to that entry instead of bouncing to the first model.
      const byWire = allOptions.find(o => o.configured && (o.mc.vllmModelId || o.mc.id) === S.selModel);
      if (byWire) { mc = byWire.mc; S.selModel = byWire.value; }
    }
    if (!mc) { mc = (allOptions[0] && allOptions[0].mc) || null; if (mc) S.selModel = configKey(mc); }
    S.mc = mc;
    lastRenderConfigured = !!(mc && sv.models.indexOf(mc) >= 0);

    // Identity card: server/type/model/(provider)/displayName/actions share
    // one bordered block so the model actions visibly belong to the selected
    // model instead of floating between bare fields (users kept missing them).
    let h = '<div class="identity-card"><div class="selector-row">';
    // Server + Server Type share one row (~70/30): both address the server, and
    // stacked they waste the vertical space of the long form below.
    h += '<div class="selector-pair">';
    h += '<div class="pair-col"><label>Server</label><select id="sSel">';
    // A URL may host several header identities (per-model credentials). The option
    // VALUE is the group key; the label prefers the user-set server display name,
    // falling back to the URL, disambiguated when more than one identity shares it.
    const urlCount = {};
    S.servers.forEach(s => { urlCount[s.url] = (urlCount[s.url] || 0) + 1; });
    const urlSeen = {};
    S.servers.forEach(s => {
      const n = (urlSeen[s.url] || 0) + 1;
      urlSeen[s.url] = n;
      // Prefer the user-set server display name over the URL — trimmed. The
      // name belongs to the registry entry (Rename Server addresses exactly
      // one entry, relays included).
      const nm = String(s.serverDisplayName || '').trim();
      const base = nm || s.url;
      const label = urlCount[s.url] > 1 ? base + ' (identity ' + n + ')' : base;
      h += '<option value="' + E(s.key) + '"' + (s.key === S.selServer ? ' selected' : '') + '>' + E(label) + '</option>';
    });
    h += '</select></div>';
    // Backend type comes from the registry entry; unset shows vllm (policy
    // default). Changing it writes the ENTRY immediately (own 'setServerType'
    // message, excluded from the model-form dirty tracking) — never the model.
    // serverType describes the SERVER, so it sits next to the Server selector —
    // general → specific (serverType → Server → Model).
    h += '<div class="pair-col"><label>Server Type</label><select id="sTypeSel">' +
      ['vllm', 'openrouter', 'llamacpp', 'lmstudio', 'ollama', 'umixer'].map(t =>
      '<option value="' + t + '"' + ((sv.serverType || sv.detectedServerType || 'vllm') === t ? ' selected' : '') + '>' + t + '</option>').join('') +
      '</select></div>';
    h += '</div>';
    h += '<label>Model (vllmModelId)</label>';
    // Enhanced into a searchable dropdown right after the form is wired
    // (Choices.js below): type to narrow, arrows to move, Enter/click to
    // commit - required for OpenRouter's catalog of hundreds of models, applied to every
    // backend so the model picker is one code path.
    h += '<select id="mSel">';
    // Option VALUE is the extension `id` (the key for personalities/settings);
    // the LABEL shows the real vllmModelId. When several presets share a wire id
    // the label is disambiguated with the composite id.
    const wireCounts = {};
    sv.models.forEach(m => { const w = m.vllmModelId || m.id || ''; wireCounts[w] = (wireCounts[w] || 0) + 1; });
    // Only when the server probe succeeded do we know what's actually running.
    // A configured model whose wire id is NOT reported by the server is stale —
    // mark it so the user can see it won't serve requests. Empty probe result
    // (unreachable / non-`/v1/models` backend) means "unknown", not "inactive".
    const knowsRunning = !!sv.serverModelIds && sv.serverModelIds.length > 0;
    allOptions.forEach(opt => {
      let label;
      if (opt.configured) {
        const wire = opt.mc.vllmModelId || opt.mc.id;
        label = wireCounts[wire] > 1 ? wire + ' (' + opt.value + ')' : wire;
        if (knowsRunning && !sv.serverModelIds.includes(catalogIdOf(wire))) {
          label += ' (inactive)';
        }
      } else {
        label = opt.value + ' (not configured)';
      }
      h += '<option value="' + E(opt.value) + '"' + (opt.value === S.selModel ? ' selected' : '') + '>' + E(label) + '</option>';
    });
    h += '</select>';

    // OpenRouter provider pinning — only for OpenRouter models. Options come
    // EXCLUSIVELY from the authoritative per-model provider list
    // (`/api/v1/models/{id}/endpoints`, fetched when Model Settings opened and
    // keyed by wire id in S.providersByModel). The option value is the exact API
    // `tag` — never derived. "Auto" (empty) = let OpenRouter route. If the list
    // is unavailable (fetch failed), only "Auto" shows; nothing is fabricated.
    if (mc && sv.serverType === 'openrouter') {
      const wire = mc.vllmModelId || mc.id || '';
      const endpoints = (S.providersByModel || {})[wire] || [];
      h += '<label>Provider</label><select data-f="provider">';
      h += '<option value=""' + (!mc.provider ? ' selected' : '') + '>Auto</option>';
      endpoints.forEach(ep => {
        const label = ep.providerName + (ep.quantization && ep.quantization !== 'unknown' ? ' (' + ep.quantization + ')' : '');
        // Annotate each provider with its reported context window + output
        // ceiling + per-1M pricing (compact in the label, exact in the hover
        // title) so the user can pick a provider with their eyes open —
        // display-only, never saved.
        const limits = providerLimitsLabel(ep);
        const pricing = providerPricingLabel(ep);
        const titleParts = [];
        if (typeof ep.contextLength === 'number' && ep.contextLength > 0) titleParts.push(ep.contextLength.toLocaleString('en-US') + ' context');
        if (typeof ep.maxCompletionTokens === 'number' && ep.maxCompletionTokens > 0) titleParts.push(ep.maxCompletionTokens.toLocaleString('en-US') + ' max output');
        const pricingTitle = providerPricingTitle(ep);
        if (pricingTitle) titleParts.push(pricingTitle);
        const title = titleParts.length > 0 ? ' title="' + E(ep.providerName + ' - ' + titleParts.join(', ')) + '"' : '';
        h += '<option value="' + E(ep.tag) + '"' + (mc.provider === ep.tag ? ' selected' : '') + title + '>' + E(label + limits + pricing) + '</option>';
      });
      // Honesty + pin preservation (mirrors the personality dropdown's fallback
      // option): a pinned tag the fetched list does not contain — list still
      // loading, fetch failed, provider delisted — must still render as a
      // selected option. Without it the select silently shows "Auto", a Save
      // WIPES the pin, and syncRoutingMode() wrongly re-enables Routing while
      // the stored config still pins a provider.
      if (mc.provider && !endpoints.some(ep => ep.tag === mc.provider)) {
        h += '<option value="' + E(mc.provider) + '" selected>' + E(mc.provider) + ' (not listed - provider list may be stale)</option>';
      }
      h += '</select>';
      // The empty list is ALWAYS worth naming: with a pinned provider "Auto"
      // is not the whole truth — the pin renders on a fallback option the list
      // never offered. Same honesty in both shapes, only the wording differs
      // (a pin survives a stale list; bare Auto means exactly what it says).
      if (endpoints.length === 0) {
        h += '<div class="field-hint">' + (mc.provider
          ? 'Provider list unavailable - keeping your pinned provider. Check the connection and reopen Model Settings.'
          : 'Provider list unavailable - only Auto. Check the connection and reopen Model Settings.') + '</div>';
      }
      // Routing mode — how OpenRouter sorts among providers when routing is Auto.
      // Standard (default) = price-weighted load balancing; Nitro = throughput-first;
      // Exacto = quality/tool-calling-first. Only meaningful when no provider is
      // pinned (sorting a single provider is meaningless) — disabled then.
      // The disabled state is re-synced LIVE when the Provider dropdown changes
      // (see syncRoutingMode) so the user doesn't have to save-and-re-render to
      // pick a mode — this initial value only reflects the persisted config.
      const routingDisabled = !!mc.provider;
      h += '<label>Routing</label><select data-f="routingMode"' + (routingDisabled ? ' disabled' : '') + '>';
      h += '<option value="standard"' + (!mc.routingMode || mc.routingMode === 'standard' ? ' selected' : '') + '>Standard</option>';
      h += '<option value="nitro"' + (mc.routingMode === 'nitro' ? ' selected' : '') + '>Nitro</option>';
      h += '<option value="exacto"' + (mc.routingMode === 'exacto' ? ' selected' : '') + '>Exacto</option>';
      h += '</select>';
      h += '<div class="field-hint" id="routingHint"' + (routingDisabled ? '' : ' hidden') + '>Routing is fixed when a provider is pinned - set Provider to Auto to choose a routing mode.</div>';
      // Anthropic prompt caching — Claude models never cache implicitly, so
      // without the directive every turn re-bills the whole prompt. Shown only
      // for the family the request path actually sends it for (mirrors the
      // /^~?anthropic\// gate in requestBuilder.ts).
      if (/^~?anthropic\//.test(wire)) {
        h += '<label>Prompt cache</label><select data-f="promptCache">';
        h += '<option value="on"' + (!mc.promptCache || mc.promptCache === 'on' ? ' selected' : '') + '>On (5-min, default)</option>';
        h += '<option value="1h"' + (mc.promptCache === '1h' ? ' selected' : '') + '>Extended (1-hour)</option>';
        h += '<option value="off"' + (mc.promptCache === 'off' ? ' selected' : '') + '>Off</option>';
        h += '</select>';
        h += '<div class="field-hint">Claude re-sends the whole prompt every turn; caching bills the repeats at ~0.1x after one 1.25x cache write (5-min TTL, refreshed free on every hit). Extended costs 2x per write and only helps when turns are more than 5 minutes apart.</div>';
      }
    }
    h += '</div>';

    if (mc) {
      // Display name sits right after the model selector — it's the user-facing label.
      h += '<div class="field"><label>displayName</label>' +
        '<input type="text" data-f="displayName" value="' + E(String(mc.displayName || '')) + '">' +
        '<div class="field-hint">Name shown in model picker</div></div>';

      // Action buttons row — these address the model, not the personality.
      // Hierarchy is deliberate: Auto-Configure is the recommended action, so
      // it takes the primary (accent) button style; Remove Model is a ghost
      // danger button (see button.danger-ghost) — visible without begging for
      // the misclick a loud destructive button invites.
      // An unconfigured server model has no settings entry yet (selecting it
      // only shows a live stub), so there is nothing to remove — a greyed
      // button with the reason beats a confirm dialog that deletes nothing.
      h += '<div class="action-btn-row">';
      h += '<button id="autoConfigureBtn">Auto-Configure</button>';
      h += '<button id="removeModelBtn" class="danger-ghost"'
        + (lastRenderConfigured ? '' : ' disabled title="Nothing to remove - this model is not configured yet"')
        + '>Remove Model</button>';
      h += '</div>';
    } else {
      // Nothing to edit: this server has no configured model and reported none
      // (an "Add Server (no model)" registry entry, or an unreachable server).
      // The server-level rows above stay functional; the model form is absent,
      // so mc stays null and save() writes server-level fields only.
      h += '<p class="empty-state">No model to configure on this server yet. Run "Add or Reconfigure Server/Model", or check the server connection.</p>';
    }
    h += '</div>'; // .identity-card — closed after the actions row / empty state

    if (S.mc) {
      const m = S.mc;
      // Personality picker lives in General, alongside the model's identity fields —
      // the Auto-Configure/Remove buttons above address the model, not the personality.
      const isConfigured = configKeys.has(S.selModel);
      // Two cards, one section: the personality picker (who talks) and the
      // raw system-prompt controls (what gets injected / recorded). The card
      // siblings share the identity card's visual language so the section
      // reads as two blocks instead of one card plus stray fields.
      h += sec('Copilot Personality and System Prompt',
        personalityCard(isConfigured) +
        '<div class="subcard"><label>Copilot System Prompt</label>' +
        '<div class="field"><label>systemMessageReplacementsFile</label>' +
        '<input type="text" data-f="systemMessageReplacementsFile" value="' + E(String(m.systemMessageReplacementsFile || '')) + '">' +
        '<div class="field-hint">Path to JSON find/replace rules file (relative paths resolve against the workspace root)</div></div>' +
        '<div class="checkbox-row"><input type="checkbox" id="captureCb" ' + (S.systemMessageCapture ? 'checked' : '') + '><label>Record Copilot system prompts</label></div>' +
        '<div class="field-hint">Capture Copilot system prompts to the workspace\'s .vllm/system-messages.json - used to build replacement rules</div>' +
        '</div>');
      h += sec('Token Budget',
        '<div class="field"><label>maxOutputTokens</label>' +
        '<input type="text" data-f="maxOutputTokens" placeholder="65536, 32768, 16384" value="' + E(Array.isArray(m.maxOutputTokens) ? m.maxOutputTokens.join(', ') : String(m.maxOutputTokens ?? '')) + '">' +
        '<div class="field-hint">Max output tokens - or comma-separated choices (first = default, rest descending) to show the Copilot picker\'s "Output Length" dropdown. Values above the model cap are hidden. Empty = default 4096</div></div>' +
        fields([{ k: 'maxInputTokens', t: 'number', v: m.maxInputTokens ?? '', h: 'Auto-computed; set to reserve headroom' },
        { k: 'estimateCharsPerToken', t: 'number', v: m.estimateCharsPerToken ?? 3.5, h: 'Avg chars/token (default: 3.5)' }]));
      h += sec('Capabilities',
        '<div class="checkbox-row"><input type="checkbox" data-k="caps.toolCalling" ' + ((m.capabilities?.toolCalling ?? true) ? 'checked' : '') + '><label>Tool Calling (default: enabled)</label></div>' +
        '<div class="checkbox-row"><input type="checkbox" data-k="caps.imageInput" ' + (!!m.capabilities?.imageInput ? 'checked' : '') + '><label>Image Input (Vision)</label></div>');
      h += sec('Request Params', '<div class="field-hint">Baseline parameters - overridden by Model Modes</div>' + dpSection(m));
      h += sec('Transport', fields([{ k: 'streamInactivityTimeout', t: 'number', v: m.streamInactivityTimeout ?? 0, h: 'SSE timeout in ms (0 = infinite)' },
        { k: 'initialResponseTimeoutMs', t: 'number', v: m.initialResponseTimeoutMs ?? 600000, h: 'First-response-header timeout in ms (0 = infinite)' },
        { k: 'autoContinueRetries', t: 'number', v: m.autoContinueRetries ?? 1, h: 'Auto-retry count (default: 1)' }]));
      h += sec('Model Modes', modesSection(m));
    }
    // Session-wide, not per-model: the harness personality and its recording
    // belong to the whole harness session. The rows sit OUTSIDE the model form
    // so they cannot be mistaken for model settings, and every button routes
    // to a harness command - this form never holds a second harness truth.
    h += '<div id="harnessSection">' + sec('DeepSeek Harness (session)', harnessCard()) + '</div>';
    r.innerHTML = h;

    if (S.mc) {
      // Sticky action bar — pinned while scrolling the (long) form. Save All
      // commits the draft; Revert discards it and re-renders from persisted
      // state. Both are disabled until a field is edited (see dirty tracking).
      r.insertAdjacentHTML('afterbegin',
        '<div class="action-bar" id="actionBar">' +
        '<span id="dirtyStatus" class="dirty-status"></span>' +
        '<button id="saveBtn">Save All Changes</button>' +
        '<button class="secondary" id="revertBtn">Revert</button>' +
        '</div>');
    }

    r.querySelectorAll('details').forEach(d => {
      const title = d.dataset.sec;
      d.ontoggle = () => { if (title) secState[title] = d.open; };
    });

    const sSel = document.getElementById('sSel');
    sSel.onchange = () => {
      const wanted = sSel.value;
      guardDraft(() => { S.selServer = wanted; render(); }, () => { sSel.value = S.selServer; });
    };
    // Searchable model picker (vendored Choices.js, see resources/choices.min.*).
    // The library builds its own control around the native select: click opens
    // the dropdown, typing filters label AND id, arrow keys move the highlight,
    // Enter/click commits - focus never leaves the control. Commit arrives as a
    // 'change' event on the (now hidden) select, whose .value the library keeps
    // in sync - the same commit path as a plain native select. If the script
    // ever fails to load, the native select stays as-is and still works.
    const mSel = document.getElementById('mSel');
    if (window.Choices) {
      mChoices = new window.Choices(mSel, {
        searchEnabled: true,
        searchPlaceholderValue: 'Search ' + allOptions.length + ' models...',
        searchResultLimit: -1,   // show every match, not the default four
        shouldSort: false,       // configured-first order is deliberate - keep it
        itemSelectText: '',      // no "Press to select" strip eating dropdown rows
        noResultsText: 'No model matches that search',
        allowHTML: false,        // labels are server-reported text - never HTML
      });
      // One matcher for both searchable Webview lists (ruling 2026-09-11):
      // swap the bundled Fuse for the shared quickpick-style matcher
      // (resources/webview-search.js, loaded before this file). _searcher is
      // Choices 11.2.4's private searcher field - a plain instance property
      // read on every keystroke, so replacing it after construction is
      // enough; the in-guard makes a vendor bump that renames it a visible
      // console warning instead of a silent return to Fuse.
      if (window.VllmSearch && '_searcher' in mChoices) {
        mChoices._searcher = window.VllmSearch.searcher();
      } else if (window.VllmSearch) {
        console.warn('Choices.js: _searcher field not found - keeping bundled search. Re-check after a vendor:choices bump.');
      }
    }
    mSel.addEventListener('change', () => {
      const wanted = mSel.value;
      guardDraft(
        () => { S.selModel = wanted; render(); },
        // Cancelled: put BOTH pickers back — the native select and the Choices
        // display built around it (setting .value alone leaves the visible item
        // on the model the form no longer shows).
        () => {
          mSel.value = S.selModel;
          if (mChoices) mChoices.setChoiceByValue(S.selModel);
        },
      );
    });
    // Server type is an entry-level fact — applying it posts immediately and the
    // host's 'vllm-copilot.servers' listener answers with a fresh re-render.
    document.getElementById('sTypeSel').onchange = () => {
      vscode.postMessage({ type: 'setServerType', server: selServerId(), serverType: document.getElementById('sTypeSel').value });
    };
    // Routing mode only makes sense when routing is Auto. The Provider dropdown
    // and Routing dropdown are sibling fields, so react to the provider's LIVE
    // selection — no save-and-re-render needed to enable/disable routing.
    const providerSelect = document.querySelector('select[data-f="provider"]');
    if (providerSelect) {
      providerSelect.onchange = () => syncRoutingMode();
      syncRoutingMode();
    }
    // Harness session rows: pure routers to the three harness commands; the
    // host answers with a fresh 'data' post, so the rows track reality.
    wireHarness();
    const pSel = document.getElementById('personalitySel');
    if (pSel) {
      const activeName = S.activePersonalities[S.selModel] || '';
      // A stored NAME reference (shipped preset) selects the bundled option by
      // its data-name — portable identity: the same settings entry shows the
      // right preset on Windows, Linux and Mac. Only path-form references match
      // by option value (stored paths); there, name matching stays forbidden —
      // two files can share a meta.name and the path names one of them.
      const nameRef = ((S.mc && S.mc.personality) || '').trim();
      let found = false;
      if (nameRef) {
        for (let i = 0; i < pSel.options.length; i++) {
          const o = pSel.options[i];
          if (o.dataset.name === nameRef) { pSel.value = o.value; found = true; break; }
        }
        if (!found) {
          // Name references a shipped preset this scan did not list (should not
          // happen - activation seeds first). Show the name honestly rather than
          // silently selecting Default. The value can never collide with a real
          // option: it is neither '' (Default) nor a filesystem path.
          const opt = document.createElement('option');
          opt.value = '~name:' + nameRef;
          opt.dataset.name = nameRef;
          opt.dataset.desc = 'Shipped preset - resolved to this machine\u2019s copy on every request.';
          opt.textContent = nameRef;
          opt.selected = true;
          pSel.appendChild(opt);
          found = true;
        }
      }
      if (!found) {
        const rawFile = ((S.mc && S.mc.systemMessageReplacementsFile) || '').trim();
        pSel.value = rawFile;
        found = pSel.value === rawFile;
        // Stored paths name the file, not its exact spelling: Windows is
        // case-insensitive and drive-letter casing drifts (VS Code updates,
        // Settings Sync). Before calling an unlisted path a user file, match the
        // options the way the file system would — same path, any casing.
        if (!found && rawFile && /^[a-zA-Z]:/.test(rawFile)) {
          const normP = p => String(p).split('/').join('\\').toLowerCase();
          const want = normP(rawFile);
          for (let i = 0; i < pSel.options.length; i++) {
            const o = pSel.options[i];
            if (o.value && normP(o.value) === want) { pSel.value = o.value; found = true; break; }
          }
        }
        // Honesty: the model references a user file that is not in the list —
        // show it as a first-class option instead of falsely claiming Default.
        if (!found && rawFile && activeName) {
          const opt = document.createElement('option');
          opt.value = rawFile;
          opt.dataset.desc = 'User file - edits apply on the next request. Managed outside the dropdown.';
          opt.textContent = activeName + ' (user file)';
          opt.selected = true;
          pSel.appendChild(opt);
        }
      }
      updatePersonalityDesc(pSel);
      pSel.onchange = () => {
        updatePersonalityDesc(pSel);
        const opt = pSel.options[pSel.selectedIndex];
        const stored = opt.value; // '' for Default — value IS the stored path now (global folder file or user file)
        // A data-name option is a SHIPPED preset: the host stores the portable
        // name reference and clears the path (a path is this-machine-only).
        const nameOpt = opt.dataset.name || '';
        // Sync the raw systemMessageReplacementsFile input so a quick "Save All
        // Changes" writes the new value instead of the stale one — and never a
        // stale path alongside a name reference.
        const pathInput = document.querySelector('[data-f="systemMessageReplacementsFile"]');
        if (pathInput) pathInput.value = nameOpt ? '' : stored;
        // ...and sync the local model object, which save() clones as the payload
        // base. personality is NOT a [data-f] field, so without this a Save All
        // clicked before the host's re-render arrives would write the PREVIOUS
        // personality back over the one just applied.
        if (S.mc) {
          S.mc.personality = nameOpt || '';
          S.mc.systemMessageReplacementsFile = nameOpt ? '' : stored;
        }
        // The host answers with a full re-render; the data handler preserves the
        // draft (merges state) whenever the form is dirty, so no flag is needed here.
        vscode.postMessage(stored === '' && !nameOpt
          ? { type: 'applyPersonality', server: selServerId(), id: S.selModel, clear: true }
          : { type: 'applyPersonality', server: selServerId(), id: S.selModel, sourcePath: stored, name: nameOpt || undefined });
      };
    }
    const newPersBtn = document.getElementById('newPersBtn');
    if (newPersBtn) newPersBtn.onclick = () => vscode.postMessage({ type: 'newPersonality' });
    const pickPersBtn = document.getElementById('pickPersBtn');
    if (pickPersBtn) pickPersBtn.onclick = () => vscode.postMessage({ type: 'pickPersonalityFile', server: selServerId(), id: S.selModel });
    const captureCb = document.getElementById('captureCb');
    if (captureCb) captureCb.onchange = () => {
      vscode.postMessage({ type: 'setSystemMessageCapture', enabled: captureCb.checked });
    };
    const saveButton = document.getElementById('saveBtn');
    if (saveButton) saveButton.onclick = save;
    const revertButton = document.getElementById('revertBtn');
    if (revertButton) revertButton.onclick = render;
    // A freshly rendered form reflects persisted state — nothing to save or revert.
    // Sync unconditionally (not just on a dirty→clean transition) so the buttons
    // render disabled on first paint too.
    dirty = false;
    setDirtyUI();
    const autoCfgBtn = document.getElementById('autoConfigureBtn');
    if (autoCfgBtn) autoCfgBtn.onclick = () => {
      vscode.postMessage({ type: 'autoConfigure', server: selServerId(), id: S.selModel });
    };
    const rmBtn = document.getElementById('removeModelBtn');
    if (rmBtn) rmBtn.onclick = async () => {
      if (await webviewConfirm('Remove model "' + S.selModel + '" from ' + selServerUrl() + '?')) {
        vscode.postMessage({ type: 'removeModel', server: selServerId(), id: S.selModel });
      }
    };
  }

  function sec(title, body) {
    const isOpen = secState[title] !== false;
    return '<details' + (isOpen ? ' open' : '') + ' data-sec="' + E(title) + '"><summary>' + E(title) + '</summary><div class="section-body">' + body + '</div></details>';
  }

  function fields(specs) {
    return specs.map(s => '<div class="field"><label>' + E(s.k) + '</label>' +
      (s.t === 'number'
        ? '<input type="number" data-f="' + E(s.k) + '" value="' + (s.v !== '' ? E(String(s.v)) : '') + '" step="any">'
        : '<input type="text" data-f="' + E(s.k) + '" value="' + E(String(s.v)) + '">') +
      (s.h ? '<div class="field-hint">' + E(s.h) + '</div>' : '') +
      '</div>').join('');
  }

  function updatePersonalityDesc(pSel) {
    const descEl = document.getElementById('personalityDesc');
    if (!descEl) return;
    const opt = pSel ? pSel.options[pSel.selectedIndex] : null;
    if (opt && opt.dataset.desc) {
      descEl.textContent = opt.dataset.desc;
      descEl.style.display = '';
    } else {
      // Default (no personality) — nothing selected, nothing to describe.
      descEl.textContent = '';
      descEl.style.display = 'none';
    }
  }

  // The three harness buttons exist in every render path (full form, empty
  // state, and the draft-preserving partial refresh below), so the wiring is
  // one function instead of three copies.
  function wireHarness() {
    const post = (command) => () => vscode.postMessage({ type: 'harnessCommand', command });
    const hPersBtn = document.getElementById('harnessPersBtn');
    if (hPersBtn) hPersBtn.onclick = post('vllm-copilot.harness.setPersonality');
    const hRecBtn = document.getElementById('harnessRecBtn');
    if (hRecBtn) hRecBtn.onclick = post('vllm-copilot.harness.toggleRecording');
    const hRecOpenBtn = document.getElementById('harnessRecOpenBtn');
    if (hRecOpenBtn) hRecOpenBtn.onclick = post('vllm-copilot.harness.openRecording');
  }

  // The recording line tells the SETTING and the LIVE MARKER apart: after a
  // failed marker write the two disagree, and only the mismatch phrasing is
  // honest. A pre-install ON is "enabled for the next harness start", never
  // an implied "currently recording".
  function recordingStatusLine(hst) {
    const live = hst.recordingMarker || 'absent';
    if (hst.recording) {
      if (live === 'on') return 'ON - stored locally, never leaves this machine';
      if (live === 'absent') return 'Enabled - starts recording when the harness next starts';
      if (live === 'off') return 'ON requested; the live marker is still OFF - recording state could not be updated';
      return 'ON requested; the live marker is ' + E(live) + ' - the harness records nothing until it is fixed';
    }
    return live === 'on'
      ? 'OFF requested; the live marker is still ON - recording state could not be updated'
      : 'OFF - nothing is recorded';
  }

  function harnessCard() {
    const hst = S.harness || {};
    let h = '<div class="subcard"><label>DeepSeek Harness session prompt</label>';
    h += '<div class="field-hint">Session-wide and independent of Copilot: the harness runs its own personality file and its own recording - neither reads this model\'s personality, and nothing here changes Copilot.</div>';
    h += '<div class="field-hint"><strong>Personality:</strong> ' + E(hst.personality || 'Default (upstream DeepSeek Harness prompt)') + '</div>';
    h += '<div class="field-hint"><strong>Prompt recording:</strong> ' + recordingStatusLine(hst) + '</div>';
    h += '<div style="display:flex;gap:8px;margin-top:6px;flex-wrap:wrap">';
    h += '<button class="secondary" id="harnessPersBtn" title="Default, one of your harness personality files, Load or Create a new one (session-wide)">Set Harness Personality\u2026</button>';
    h += '<button class="secondary" id="harnessRecBtn" title="Records the harness system prompts to this workspace\'s .vllm/dsh-system-messages.json - a file of yours; uninstalling the harness runtime does not delete it. Needs a folder open. A running harness starts or stops recording with its next request; OFF also drops queued, not-yet-committed writes on the spot.">' + (hst.recording ? 'Turn Recording OFF' : 'Turn Recording ON') + '</button>';
    h += '<button class="secondary" id="harnessRecOpenBtn" title="Open this workspace\'s .vllm/dsh-system-messages.json harness recording">Open Recording</button>';
    h += '</div>';
    if (hst.personalityPath) {
      h += '<div class="field-hint">File: ' + E(hst.personalityPath) + '</div>';
    }
    h += '<div class="field-hint">Changing the file applies at the next drained restart; edits inside the current file apply on the next request.</div>';
    h += '</div>';
    return h;
  }

  function personalityCard(isConfigured) {
    let h = '<div class="personality-card">';
    h += '<label>Copilot Personality</label>';
    h += '<select id="personalitySel"' + (isConfigured ? '' : ' disabled') + '>';
    h += '<option value="">Default (no personality)</option>';
    S.personalities.forEach(p => {
      // value = the file (global personality folder); a user
      // file attached via "Load" appears here only as the
      // honesty option built at wire time from the model's own path.
      // data-name marks a SHIPPED preset: applying it stores the portable
      // personality NAME (every machine resolves its own seeded copy) instead
      // of this machine's path — the cross-OS carry-over bug.
      // data-desc feeds the live description line under the dropdown; title keeps the
      // hover tooltip for parity with the Set Personality command.
      h += '<option value="' + E(p.sourcePath) + '"' + (p.bundled ? ' data-name="' + E(p.name) + '"' : '') + ' data-desc="' + E(p.description || '') + '" title="' + E(p.description || '') + '">' + E(p.name) + '</option>';
    });
    h += '</select>';
    // Live description of the selected personality — so users know what they're
    // getting into before they commit. Updated on change and on render.
    h += '<div id="personalityDesc" class="personality-desc"></div>';
    // Bring-your-own-personality actions, worded after the card's subject
    // (personalities, not files - the tooltips carry the file detail).
    // "+ New" opens the template in an unsaved editor (needs no model);
    // "Load" needs a configured model to write the path onto, so it follows
    // the select's disabled state. No "Active:" echo below: the select above
    // already shows what is active.
    h += '<div style="display:flex;gap:8px;margin-top:6px">';
    h += '<button class="secondary" id="newPersBtn" title="Open a personality template in a new editor - save it wherever you like">+ New</button>';
    h += '<button class="secondary" id="pickPersBtn" title="Attach a personality replacements file to this model"' + (isConfigured ? '' : ' disabled') + '>Load</button>';
    h += '</div>';
    if (!isConfigured) {
      h += '<div class="field-hint">Configure this model first to set a personality.</div>';
    }
    h += '</div>';
    return h;
  }

  function modesSection(mc) {
    const modes = mc.modelModes || {};
    const modeNames = Object.keys(modes);
    let h = '<div class="field"><label>defaultMode</label>' +
      '<select data-f="defaultMode">' +
      '<option value="">(none)</option>' +
      modeNames.map(n => '<option value="' + E(n) + '"' + (mc.defaultMode === n ? ' selected' : '') + '>' + E(n) + '</option>').join('') +
      '</select>' +
      '<div class="field-hint">Active model mode sent to server</div></div>';
    h += '<div id="modesList">';
    for (const [name, params] of Object.entries(modes)) { h += modeCard(name, params); }
    h += '</div><button class="secondary" id="addModeBtn">+ Add Mode</button>';
    return h;
  }

  function modeCard(name, params) {
    let h = '<div class="mode-card" data-mn="' + E(name) + '">';
    h += '<div class="mode-header"><span class="mode-title">' + E(name) + '</span><div class="mode-actions">';
    h += '<button class="secondary rename-mode-btn">Rename</button>';
    // Same ghost-danger language as the model Remove: destructive, visible,
    // not a solid red target. (.mode-actions stretches both to one height.)
    h += '<button class="danger-ghost remove-mode-btn">Remove</button>';
    h += '</div></div><div class="mode-params">';
    for (const [key, val] of Object.entries(params)) {
      const known = S.knownParams[key];
      h += '<div class="mode-param"><label>' + E(key) + '</label>' +
        (known && known.options
          ? '<select data-mk="' + E(key) + '">' +
            '<option value="">(auto)</option>' +
            known.options.map(o => '<option value="' + E(o) + '"' + (String(val) === o ? ' selected' : '') + '>' + E(o) + '</option>').join('') +
            '</select>'
          : typeof val === 'object'
            ? '<textarea data-mk="' + E(key) + '">' + E(JSON.stringify(val, null, 2)) + '</textarea>'
            : typeof val === 'string'
              ? '<input type="text" data-mk="' + E(key) + '" value="' + E(val) + '">' 
              : '<input type="number" data-mk="' + E(key) + '" value="' + E(String(val)) + '" step="any">') +
        '<button class="secondary remove-param-btn">⊗</button>' +
        '</div>';
    }
    h += '<div style="margin-top:4px"><button class="secondary add-mode-param-btn">+ Add Parameter</button></div>';
    h += '</div></div>';
    return h;
  }

  function dpSection(mc) {
    const dp = mc.defaultParams || {};
    let h = '<div id="dpList">';
    for (const [key, val] of Object.entries(dp)) {
      const known = S.knownParams[key];
      h += '<div class="field-param" data-dk="' + E(key) + '"><label>' + E(key) + '</label>' +
        (known && known.options
          ? '<select data-dk="' + E(key) + '">' +
            '<option value="">(auto)</option>' +
            known.options.map(o => '<option value="' + E(o) + '"' + (String(val) === o ? ' selected' : '') + '>' + E(o) + '</option>').join('') +
            '</select>'
          : typeof val === 'object'
            ? '<textarea data-dk="' + E(key) + '">' + E(JSON.stringify(val, null, 2)) + '</textarea>'
            : typeof val === 'string'
              ? '<input type="text" data-dk="' + E(key) + '" value="' + E(val) + '">' 
              : '<input type="number" data-dk="' + E(key) + '" value="' + E(String(val)) + '" step="any">') +
        '<button class="secondary remove-param-btn" data-dk="' + E(key) + '">⊗</button>' +
        '</div>';
    }
    h += '</div><button class="secondary" id="addDpBtn">+ Add Parameter</button>';
    return h;
  }

  function save() {
    const mc = S.mc;
    if (!mc) return;
    const modeCards = [...document.querySelectorAll('.mode-card')];
    const seenModeNames = new Set();
    for (const card of modeCards) {
      const name = card.dataset.mn;
      if (seenModeNames.has(name)) {
        void webviewAlert('A mode named "' + name + '" already exists. Mode names must be unique.');
        return;
      }
      seenModeNames.add(name);
    }
    const u = { ...mc };
    document.querySelectorAll('[data-f]').forEach(el => {
      const k = el.dataset.f;
      // maxOutputTokens is a number OR number[] — the generic collector would
      // store the raw string; the same input is parsed into a value after this loop.
      if (k === 'maxOutputTokens') return;
      // Empty value is an explicit CLEAR signal: `''` reaches the store, which maps
      // '' → delete for every clearable scalar field (normalizeModelEntry). A typed
      // `0` is a real value and stays (e.g. streamInactivityTimeout 0 = infinite).
      u[k] = el.type === 'number' ? (el.value === '' ? '' : Number(el.value)) : el.value;
    });
    // A personality NAME (preset) outranks systemMessageReplacementsFile when the
    // request is built, so a file typed next to a preset would be silently
    // ignored. Typing a different file IS the decision to leave the preset: drop
    // the name so the typed path actually takes effect.
    if (u.systemMessageReplacementsFile && u.systemMessageReplacementsFile !== (mc.systemMessageReplacementsFile || '')) {
      u.personality = '';
    }
    // maxOutputTokens: scalar cap OR comma-separated vector (Output Length
    // dropdown choices). One value → number; several → number[]. Empty input is
    // the '' CLEAR signal (normalizeModelEntry deletes the key → default,
    // no dropdown). An unparsable entry aborts the save rather than silently
    // dropping menu options.
    const motInput = document.querySelector('[data-f="maxOutputTokens"]');
    if (motInput) {
      const parts = motInput.value.split(',').map(s => s.trim()).filter(s => s !== '');
      const nums = parts.map(Number);
      if (nums.some(n => !Number.isInteger(n) || n <= 0)) {
        void webviewAlert('Max output tokens must be a positive whole number, or comma-separated whole numbers (e.g. 65536, 32768, 16384).');
        return;
      }
      u.maxOutputTokens = nums.length === 0 ? '' : nums.length === 1 ? nums[0] : nums;
    }
    // Routing mode is only meaningful when routing is Auto (no pinned provider).
    // If a provider is pinned, drop the mode — sorting a single provider is
    // meaningless, and the request path ignores it anyway; keep the config honest.
    if (u.provider) u.routingMode = '';
    // "Standard" is the DEFAULT — semantically identical to omitting the field
    // (config doc: `'standard'`/omitted = default price-weighted routing). Storing
    // it explicitly would pollute every Auto-routed OpenRouter config with a
    // meaningless value. Map it to the empty-string CLEAR signal → delete.
    if (u.routingMode === 'standard') u.routingMode = '';
    // Same omission-over-value rule for prompt cache: "On (5-min)" IS the
    // default, so it maps to the CLEAR signal instead of polluting configs.
    if (u.promptCache === 'on') u.promptCache = '';
    const caps = {};
    document.querySelectorAll('[data-k]').forEach(el => {
      if (el.dataset.k === 'caps.toolCalling') caps.toolCalling = el.checked;
      if (el.dataset.k === 'caps.imageInput') caps.imageInput = el.checked;
    });
    u.capabilities = { toolCalling: true, ...caps };
    const modes = {};
    modeCards.forEach(card => {
      const pn = card.dataset.mn;
      const ps = {};
      card.querySelectorAll('[data-mk]').forEach(inp => {
        // Only real controls carry values — same guard the dp collector below
        // got after CR-1. Non-input elements in the harvest range have no
        // .value and would poison the mode params.
        if (!inp.matches('input,textarea,select')) return;
        const k = inp.dataset.mk;
        let v;
        if (inp.tagName === 'TEXTAREA') v = jsonValueOrString(inp.value);
        else if (inp.tagName === 'SELECT') v = inp.value === '' ? undefined : jsonValueOrString(inp.value);
        else if (inp.type === 'text') v = inp.value || undefined;
        else v = inp.value === '' ? undefined : Number(inp.value);
        if (v !== undefined) ps[k] = v;
      });
      modes[pn] = ps;
    });
    // An emptied mode list is an explicit CLEAR, not `{}`: the store maps the
    // '' signal to key deletion (same rule as defaultParams below), so a model
    // with every mode removed ships without a vestigial empty `modelModes`.
    u.modelModes = Object.keys(modes).length ? modes : '';
    // Invariant: defaultMode must name a key of the modes being saved. The live
    // sync above usually holds, but a stale selection must never survive into
    // storage — '' is the CLEAR signal the store deletes.
    if (u.defaultMode && !Object.keys(modes).includes(u.defaultMode)) u.defaultMode = '';
    const dp = {};
    document.querySelectorAll('[data-dk]').forEach(inp => {
      // Only real controls carry values. dpSection/addDp also stamp data-dk on
      // the wrapper div (and the remove button): a DIV has no .value, so the
      // numeric branch computed Number(undefined) = NaN, which JSON.stringify
      // turned into null — and null passed the save filter's !== undefined
      // check, persisting "key": null into defaultParams for every section.
      if (!inp.matches('input,textarea,select')) return;
      const k = inp.dataset.dk;
      let v;
      if (inp.tagName === 'TEXTAREA') v = jsonValueOrString(inp.value);
      else if (inp.tagName === 'SELECT') v = inp.value === '' ? undefined : jsonValueOrString(inp.value);
      else if (inp.type === 'text') v = inp.value || undefined;
      else v = inp.value === '' ? undefined : Number(inp.value);
      if (v !== undefined) dp[k] = v;
    });
    u.defaultParams = Object.keys(dp).length ? dp : ''; // '' = explicit clear (all params removed)
    // `server` rides along on u from the {...mc} spread — configured models and
    // stubs both carry the registry entry id. Identity fields stay identity fields.
    u.vllmModelId = mc.vllmModelId || mc.id;
    u.id = mc.id || mc.vllmModelId;
    // Deleted-model guard: the form was built from a configured store entry, but
    // that entry is gone from the freshest data the webview has (palette delete,
    // another window, the Remove button while the form was dirty). The store
    // APPENDS on no match, so saving now would RESURRECT the deleted entry under
    // a "saved" toast. Refuse honestly. Stub saves (entry never existed) are the
    // documented create path and stay allowed.
    if (lastRenderConfigured) {
      const svNow = S.servers.find(s => s.key === S.selServer) || S.servers[0];
      const stillThere = !!svNow && (svNow.models || []).some(
        m => (m.id || m.vllmModelId) === u.id && m.server === u.server);
      if (!stillThere) {
        void webviewAlert('This model was deleted from settings while the form was open. Your edits were NOT saved (saving would re-create the deleted entry).');
        return;
      }
    }
    pendingSave = true;
    vscode.postMessage({ type: 'save', config: u });
  }

  function jsonValueOrString(s) {
    try { return JSON.parse(s); } catch { return s; }
  }

  function modeNameExists(name, excludedCard) {
    return [...document.querySelectorAll('.mode-card')]
      .some(card => card !== excludedCard && card.dataset.mn === name);
  }

  // Event delegation for dynamically created buttons
  document.addEventListener('click', e => {
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.id === 'addModeBtn') { addMode(); e.preventDefault(); return; }
    if (btn.id === 'addDpBtn') { addDp(); e.preventDefault(); return; }
    if (btn.classList.contains('rename-mode-btn')) { renameMode(btn); e.preventDefault(); return; }
    if (btn.classList.contains('remove-mode-btn')) { removeMode(btn); e.preventDefault(); return; }
    if (btn.classList.contains('add-mode-param-btn')) { addModeParam(btn); e.preventDefault(); return; }
    if (btn.classList.contains('remove-param-btn')) { removeParam(btn); e.preventDefault(); return; }
  });

  // The defaultMode dropdown is rendered from the persisted mode list; the
  // add/rename/remove handlers change the cards LIVE, so the dropdown must
  // follow or a Save posts a stale defaultMode (a vanished mode, or one that
  // just lost its new name). Rebuilt from the LIVE .mode-card set: a rename of
  // the selected entry follows it, a selection that no longer names a card
  // falls back to "(none)" — the same '' the host maps to a key deletion.
  function syncDefaultModeSelect(renamedFrom, renamedTo) {
    const sel = document.querySelector('select[data-f="defaultMode"]');
    if (!sel) return;
    let cur = sel.value;
    if (renamedTo && cur === renamedFrom) cur = renamedTo;
    const names = [...document.querySelectorAll('.mode-card')].map(c => c.dataset.mn);
    if (cur && !names.includes(cur)) cur = '';
    sel.innerHTML = '<option value="">(none)</option>' +
      names.map(n => '<option value="' + E(n) + '">' + E(n) + '</option>').join('');
    sel.value = cur;
  }
  async function addMode() {
    const name = (await webviewPrompt('Mode name (e.g. "Think", "Coding"):') || '').trim();
    if (!name) return;
    if (modeNameExists(name)) {
      await webviewAlert('A mode named "' + name + '" already exists.');
      return;
    }
    document.getElementById('modesList').insertAdjacentHTML('beforeend', modeCard(name, {}));
    syncDefaultModeSelect();
    markDirty();
  }
  async function renameMode(btn) {
    const card = btn.closest('.mode-card');
    const old = card.dataset.mn;
    const nw = (await webviewPrompt('New mode name:', old) || '').trim();
    if (!nw || nw === old) return;
    if (modeNameExists(nw, card)) {
      await webviewAlert('A mode named "' + nw + '" already exists.');
      return;
    }
    card.dataset.mn = nw;
    card.querySelector('.mode-title').textContent = nw;
    syncDefaultModeSelect(old, nw);
    markDirty();
  }
  async function removeMode(btn) {
    const card = btn.closest('.mode-card');
    if (await webviewConfirm('Remove mode "' + card.dataset.mn + '"?')) { card.remove(); syncDefaultModeSelect(); markDirty(); }
  }
  async function addModeParam(btn) {
    const card = btn.closest('.mode-card');
    const used = [...card.querySelectorAll('[data-mk]')].map(el => el.dataset.mk);
    const avail = Object.entries(S.knownParams).filter(([k]) => !used.includes(k));
    if (!avail.length) {
      const k = (await webviewPrompt('Parameter name:') || '').trim();
      if (!k) return;
      if (used.includes(k)) {
        await webviewAlert('Parameter "' + k + '" already exists in this mode.');
        return;
      }
      insertMP(card, k, 'number');
      markDirty();
      return;
    }
    const pick = await webviewParamPick(avail);
    if (!pick) return;
    if (pick.info.options) {
      insertMP(card, pick.key, 'select', pick.info.label, pick.info.options);
    } else {
      insertMP(card, pick.key, pick.info.type === 'json' ? 'textarea' : pick.info.type === 'string' ? 'text' : 'number', pick.info.label);
    }
    markDirty();
  }
  function insertMP(card, key, type, label, options) {
    const cont = card.querySelector('.mode-params');
    const div = document.createElement('div'); div.className = 'mode-param';
    div.innerHTML = '<label>' + E(label || key) + '</label>' +
      (type === 'textarea' ? '<textarea data-mk="' + E(key) + '">{}</textarea>' :
       type === 'select' && options
         ? '<select data-mk="' + E(key) + '">' +
           '<option value="">(auto)</option>' +
           options.map(o => '<option value="' + E(o) + '">' + E(o) + '</option>').join('') +
           '</select>'
         : type === 'text' ? '<input type="text" data-mk="' + E(key) + '">' :
         '<input type="number" data-mk="' + E(key) + '" step="any">') +
      '<button class="secondary remove-param-btn">⊗</button>';
    cont.appendChild(div);
  }
  function removeParam(btn) {
    const el = btn.closest('.mode-param, .field-param');
    if (el) { el.remove(); markDirty(); }
  }
  async function addDp() {
    const used = [...document.querySelectorAll('[data-dk]')].map(el => el.dataset.dk);
    const avail = Object.entries(S.knownParams).filter(([k]) => !used.includes(k));
    let key, info;
    if (avail.length) {
      const pick = await webviewParamPick(avail);
      if (!pick) return;
      key = pick.key; info = pick.info;
    } else {
      // Every known parameter is in use — fall back to a free-form name, exactly
      // like addModeParam: a server flag we do not know about stays reachable.
      key = (await webviewPrompt('Parameter name (snake_case):') || '').trim();
      if (!key) return;
      if (used.includes(key)) {
        await webviewAlert('Parameter "' + key + '" already exists.');
        return;
      }
      info = { label: key, type: 'number' };
    }
    const div = document.createElement('div'); div.className = 'field-param'; div.dataset.dk = key;
    if (info.type === 'json')
      div.innerHTML = '<label>' + E(info.label) + '</label><textarea data-dk="' + E(key) + '">{}</textarea>' +
        '<button class="secondary remove-param-btn" data-dk="' + E(key) + '">⊗</button>';
    else if (info.options)
      div.innerHTML = '<label>' + E(info.label) + '</label><select data-dk="' + E(key) + '">' +
        '<option value="">(auto)</option>' +
        info.options.map(o => '<option value="' + E(o) + '">' + E(o) + '</option>').join('') +
        '</select>' +
        '<button class="secondary remove-param-btn" data-dk="' + E(key) + '">⊗</button>';
    else if (info.type === 'string')
      div.innerHTML = '<label>' + E(info.label) + '</label><input type="text" data-dk="' + E(key) + '">' +
        '<button class="secondary remove-param-btn" data-dk="' + E(key) + '">⊗</button>';
    else
      div.innerHTML = '<label>' + E(info.label) + '</label><input type="number" data-dk="' + E(key) + '" step="any">' +
        '<button class="secondary remove-param-btn" data-dk="' + E(key) + '">⊗</button>';
    document.getElementById('dpList').appendChild(div);
    markDirty();
  }
  function webviewParamPick(avail) {
    let html = '<label>Known Parameters</label><select id="modalInput">';
    avail.forEach(([k, info], i) => { html += '<option value="' + i + '">' + E(info.label || k) + '</option>'; });
    html += '</select>' +
      '<div class="modal-actions"><button id="modalCancel">Cancel</button><button id="modalOk">OK</button></div>';
    return showModal(html, () => {
      const sel = document.getElementById('modalInput');
      const i = parseInt(sel.value);
      if (i >= 0 && i < avail.length) return { key: avail[i][0], info: avail[i][1] };
      return null;
    });
  }
})();
