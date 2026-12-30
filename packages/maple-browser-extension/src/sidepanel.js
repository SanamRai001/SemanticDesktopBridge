// Maple Web AI Bridge Side Panel controller.
// Pairs with local Maple Gateway (127.0.0.1), injects Skills/Subagents/Specialist Agent context
// into DeepSeek, Google AI Studio, ChatGPT, or Claude Web, and runs owner-approved detected tool calls.
(function initSidePanel() {
  'use strict';

  const STORAGE_KEY = 'maple_bridge_session_v1';
  const PREFS_KEY = 'maple_bridge_prefs_v1';
  // Strictly Rank 1 read-only tools that may auto-run when "Auto-run safe reads" is enabled.
  // Writes, edits, git stage/commit, and terminal runs always require an explicit click.
  const SAFE_AUTO_READ_TOOLS = new Set([
    'maple_status',
    'maple_code_repos',
    'maple_code_list_files',
    'maple_code_read_file',
    'maple_code_search',
    'maple_code_git_status',
    'maple_personal_daily_summary',
    'maple_personal_search',
    'maple_skillful_search',
    'maple_skillful_get',
    'maple_plugins_list',
    'maple_workflows_list',
    'maple_devices_status',
    'maple_receipts_recent',
    'maple_browser_status',
    'maple_desktop_status',
    'maple_desktop_inspect',
    'maple_noca_status',
    'maple_noca_windows',
    'maple_freefall_status',
    'maple_terminal_bg_output'
  ]);
  const state = {
    gatewayUrl: 'http://127.0.0.1:47823',
    sessionToken: null,
    sessionId: null,
    siteId: 'unknown',
    siteLabel: 'Web AI Tab',
    activeTabId: null,
    catalog: { skills: [], subagents: [], plugins: [], agents: [] },
    detectedCalls: [],
    autoRunReads: false,
    autoSendResults: false,
    handledCallIds: new Set()
  };

  const els = {
    banner: document.getElementById('banner'),
    connPill: document.getElementById('conn-pill'),
    siteLabel: document.getElementById('site-label'),
    pairView: document.getElementById('pair-view'),
    workspaceView: document.getElementById('workspace-view'),
    autoPairBtn: document.getElementById('auto-pair-btn'),
    gatewayUrl: document.getElementById('gateway-url'),
    pairingCode: document.getElementById('pairing-code'),
    pairBtn: document.getElementById('pair-btn'),
    refreshBtn: document.getElementById('refresh-btn'),
    subagentSelect: document.getElementById('subagent-select'),
    skillsChecklist: document.getElementById('skills-checklist'),
    chkTerminal: document.getElementById('chk-terminal'),
    chkBrowser: document.getElementById('chk-browser'),
    chkDesktop: document.getElementById('chk-desktop'),
    chkPlugins: document.getElementById('chk-plugins'),
    chkAutoReads: document.getElementById('chk-auto-reads'),
    chkAutoSend: document.getElementById('chk-auto-send'),
    injectContextBtn: document.getElementById('inject-context-btn'),
    rescanBtn: document.getElementById('rescan-btn'),
    callsList: document.getElementById('calls-list'),
    sessionMeta: document.getElementById('session-meta'),
    unpairBtn: document.getElementById('unpair-btn')
  };

  function showBanner(msg, kind = 'info') {
    els.banner.textContent = msg;
    els.banner.className = `banner ${kind}`;
  }

  function clearBanner() {
    els.banner.className = 'banner hidden';
    els.banner.textContent = '';
  }

  function assertLoopbackUrl(raw) {
    const u = new URL(String(raw || '').trim());
    if (u.protocol !== 'http:' || (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost')) {
      throw new Error('Gateway URL must point to http://127.0.0.1:<port>');
    }
    return u.origin;
  }

  async function bridgeFetch(path, options = {}) {
    const base = assertLoopbackUrl(state.gatewayUrl);
    const extOrigin = typeof chrome !== 'undefined' && chrome.runtime?.getURL
      ? chrome.runtime.getURL('').replace(/\/+$/, '')
      : '';
    const headers = {
      'Content-Type': 'application/json',
      ...(extOrigin ? { 'X-Maple-Extension-Origin': extOrigin } : {}),
      ...(state.sessionToken ? { Authorization: `Bearer ${state.sessionToken}` } : {}),
      ...(options.headers || {})
    };
    const res = await fetch(`${base}${path}`, { mode: 'cors', ...options, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  async function queryActiveTab(message) {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs && tabs[0];
    if (!tab || !tab.id) return null;
    return chrome.tabs.sendMessage(tab.id, message).catch(() => null);
  }

  async function saveSession() {
    await chrome.storage.local.set({
      [STORAGE_KEY]: {
        gatewayUrl: state.gatewayUrl,
        sessionToken: state.sessionToken,
        sessionId: state.sessionId
      }
    });
  }

  async function clearSession() {
    state.sessionToken = null;
    state.sessionId = null;
    await chrome.storage.local.remove(STORAGE_KEY);
    renderViews();
  }

  function renderViews() {
    const paired = Boolean(state.sessionToken);
    els.pairView.classList.toggle('hidden', paired);
    els.workspaceView.classList.toggle('hidden', !paired);
    els.siteLabel.textContent = state.siteLabel;
    if (els.connPill) {
      els.connPill.textContent = paired ? 'Connected' : 'Unpaired';
      els.connPill.className = `conn-pill ${paired ? 'conn-on' : 'conn-off'}`;
    }
    if (paired) {
      els.sessionMeta.textContent = `${state.gatewayUrl.replace('http://', '')} · ${state.sessionId || 'paired'}`;
    }
  }

  function renderCatalog() {
    // Subagents select
    els.subagentSelect.textContent = '';
    const defaultOpt = document.createElement('option');
    defaultOpt.value = '';
    defaultOpt.textContent = 'None (Standard Maple Protocol)';
    els.subagentSelect.appendChild(defaultOpt);

    for (const sub of state.catalog.subagents || []) {
      const opt = document.createElement('option');
      opt.value = sub.slug;
      opt.textContent = `${sub.name} (${sub.slug})`;
      els.subagentSelect.appendChild(opt);
    }

    // Skills checklist
    els.skillsChecklist.textContent = '';
    if (!state.catalog.skills || state.catalog.skills.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-note';
      empty.textContent = 'No skills saved yet. Create skills in Maple Control Center.';
      els.skillsChecklist.appendChild(empty);
      return;
    }

    for (const sk of state.catalog.skills) {
      const label = document.createElement('label');
      label.className = 'check-item';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.value = sk.slug;
      input.className = 'skill-checkbox';
      label.appendChild(input);
      const txt = document.createTextNode(`${sk.title} (${sk.slug})`);
      label.appendChild(txt);
      els.skillsChecklist.appendChild(label);
    }
  }

  function renderDetectedCalls() {
    els.callsList.textContent = '';
    if (state.detectedCalls.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-note';
      empty.textContent = 'Waiting for a maple-tool block in the AI reply.';
      els.callsList.appendChild(empty);
      return;
    }

    for (const call of state.detectedCalls) {
      const card = document.createElement('div');
      card.className = 'call-card';

      const header = document.createElement('div');
      header.className = 'row-between';
      const title = document.createElement('strong');
      title.className = 'mono';
      title.textContent = call.tool;
      const meta = document.createElement('span');
      const statusText = call.status || (SAFE_AUTO_READ_TOOLS.has(call.tool) ? 'Queued' : 'Needs approval');
      const isOk = /\b(OK|VERIFIED|COMPLETED|DONE)\b/i.test(statusText);
      const isErr = /Failed|BLOCKED|DENIED|FAILED/i.test(statusText);
      meta.className = `status-badge ${isOk ? 'status-ok' : (isErr ? 'status-err' : 'status-wait')}`;
      meta.textContent = statusText;
      header.appendChild(title);
      header.appendChild(meta);
      card.appendChild(header);

      if (call.note) {
        const noteEl = document.createElement('div');
        noteEl.className = 'call-meta';
        noteEl.textContent = call.note;
        card.appendChild(noteEl);
      }

      if (call.args && Object.keys(call.args).length > 0) {
        const details = document.createElement('details');
        details.className = 'args-toggle';
        const summary = document.createElement('summary');
        summary.textContent = 'Args';
        const pre = document.createElement('pre');
        pre.className = 'call-args mono';
        pre.textContent = JSON.stringify(call.args, null, 2);
        details.appendChild(summary);
        details.appendChild(pre);
        card.appendChild(details);
      }

      const actions = document.createElement('div');
      actions.className = 'call-actions';

      if (!isOk) {
        const runBtn = document.createElement('button');
        runBtn.type = 'button';
        runBtn.className = 'btn btn-sm btn-primary';
        runBtn.textContent = 'Approve & Run';
        runBtn.addEventListener('click', () => void executeDetectedCall(call));
        actions.appendChild(runBtn);
      }

      if (call.formattedResult) {
        const insertBtn = document.createElement('button');
        insertBtn.type = 'button';
        insertBtn.className = 'btn btn-sm';
        insertBtn.textContent = 'Insert';
        insertBtn.addEventListener('click', () => void insertTextToChat(call.formattedResult));
        actions.appendChild(insertBtn);
      }

      const dismissBtn = document.createElement('button');
      dismissBtn.type = 'button';
      dismissBtn.className = 'btn btn-sm';
      dismissBtn.textContent = 'Dismiss';
      dismissBtn.addEventListener('click', () => {
        state.detectedCalls = state.detectedCalls.filter(c => c.id !== call.id);
        renderDetectedCalls();
      });
      actions.appendChild(dismissBtn);

      card.appendChild(actions);
      els.callsList.appendChild(card);
    }
  }

  async function insertTextToChat(text, { autoSubmit = false } = {}) {
    const res = await queryActiveTab({ type: 'MAPLE_INSERT_TEXT', text, autoSubmit });
    if (res && res.ok) {
      showBanner(autoSubmit ? 'Inserted and sent result to web AI chat.' : 'Inserted into active web AI chat composer.', 'info');
      return true;
    } else {
      try {
        await navigator.clipboard.writeText(text);
        showBanner('Copied to clipboard (composer not detected on this tab).', 'info');
      } catch {
        showBanner('Could not locate chat input on this tab.', 'error');
      }
      return false;
    }
  }

  async function executeDetectedCall(call, { autoTriggered = false } = {}) {
    clearBanner();
    call.status = autoTriggered ? 'Auto-running...' : 'Running...';
    renderDetectedCalls();
    try {
      const data = await bridgeFetch('/api/v1/extension-bridge/execute', {
        method: 'POST',
        body: JSON.stringify({
          tool: call.tool,
          args: call.args || {},
          ownerApproved: !autoTriggered,
          siteId: state.siteId
        })
      });
      const result = data.result || {};
      call.status = `${result.status || 'DONE'}${result.receiptId ? ` · ${result.receiptId}` : ''}`;
      call.formattedResult = result.formattedResult || '';
      renderDetectedCalls();
      if (state.autoSendResults && call.formattedResult) {
        await insertTextToChat(call.formattedResult, { autoSubmit: true });
      } else {
        showBanner(`Executed ${call.tool} (${result.status || 'DONE'}).`, 'info');
      }
    } catch (err) {
      call.status = 'Failed';
      renderDetectedCalls();
      showBanner(`Execution failed: ${err.message}`, 'error');
    }
  }

  async function loadCatalog() {
    try {
      const data = await bridgeFetch('/api/v1/extension-bridge/catalog', { method: 'GET' });
      state.catalog = {
        skills: data.skills || [],
        subagents: data.subagents || [],
        plugins: data.plugins || [],
        agents: data.agents || []
      };
      renderCatalog();
    } catch (err) {
      if (err?.status === 401) {
        await clearSession();
        showBanner('Extension session was revoked or expired. Pair again.', 'error');
      } else {
        showBanner(`Could not load Maple catalog: ${err.message}`, 'error');
      }
    }
  }

  async function refreshSiteInfo() {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    state.activeTabId = tabs && tabs[0] && tabs[0].id ? tabs[0].id : null;
    const info = await queryActiveTab({ type: 'MAPLE_GET_SITE_INFO' });
    if (info && info.ok) {
      state.siteId = info.siteId;
      state.siteLabel = info.siteLabel;
      mergeDetectedCalls(info.detectedCalls || []);
    } else {
      state.siteLabel = 'Open ChatGPT, Gemini, AI Studio, DeepSeek, or Claude';
    }
    renderViews();
  }

  function mergeDetectedCalls(incoming, { allowAutoRun = true } = {}) {
    const existingIds = new Set(state.detectedCalls.map(c => c.id));
    const newlyAdded = [];
    for (const c of incoming) {
      if (!existingIds.has(c.id)) {
        state.detectedCalls.unshift(c);
        existingIds.add(c.id);
        newlyAdded.push(c);
      }
    }
    state.detectedCalls = state.detectedCalls.slice(0, 20);
    renderDetectedCalls();

    if (allowAutoRun && state.autoRunReads && state.sessionToken && newlyAdded.length > 0) {
      for (const call of newlyAdded) {
        if (!state.handledCallIds.has(call.id) && SAFE_AUTO_READ_TOOLS.has(call.tool)) {
          state.handledCallIds.add(call.id);
          void executeDetectedCall(call, { autoTriggered: true });
        }
      }
    }
  }

  async function completePairingWithCode(code) {
    state.gatewayUrl = assertLoopbackUrl(els.gatewayUrl.value);
    const res = await bridgeFetch('/api/v1/extension-bridge/pair', {
      method: 'POST',
      body: JSON.stringify({ pairingCode: code, browserName: 'Chrome/Edge' })
    });
    state.sessionToken = res.sessionToken;
    state.sessionId = res.sessionId;
    await saveSession();
    renderViews();
    await loadCatalog();
    showBanner('Connected to local Maple Gateway.', 'info');
  }

  if (els.autoPairBtn) {
    els.autoPairBtn.addEventListener('click', async () => {
      clearBanner();
      try {
        const tabs = await chrome.tabs.query({ url: ['http://127.0.0.1:5173/*', 'http://localhost:5173/*'] });
        let foundCode = '';
        for (const tab of tabs || []) {
          if (!tab.id) continue;
          const resp = await chrome.tabs.sendMessage(tab.id, { type: 'MAPLE_GET_PAIRING_CODE' }).catch(() => null);
          if (resp && resp.ok && resp.pairingCode) {
            foundCode = resp.pairingCode;
            break;
          }
        }
        if (!foundCode) {
          throw new Error('Open Control Center (Connect -> Web AI Bridge) and click Generate Pairing Code first.');
        }
        await completePairingWithCode(foundCode);
      } catch (err) {
        showBanner(err.message || 'Auto-pair failed.', 'error');
      }
    });
  }

  // Event handlers
  els.pairBtn.addEventListener('click', async () => {
    clearBanner();
    try {
      const code = els.pairingCode.value.trim();
      if (!code) throw new Error('Enter the pairing code from Maple Control Center.');
      await completePairingWithCode(code);
    } catch (err) {
      showBanner(`Pairing failed: ${err.message}`, 'error');
    }
  });

  els.refreshBtn.addEventListener('click', () => {
    void loadCatalog();
    void refreshSiteInfo();
  });

  els.rescanBtn.addEventListener('click', async () => {
    const res = await queryActiveTab({ type: 'MAPLE_RESCAN_PAGE' });
    if (res && res.ok) {
      mergeDetectedCalls(res.calls || []);
      const count = res.calls?.length || 0;
      if (count > 0) {
        showBanner(`Scanned ${res.siteLabel}: ${count} tool request(s) found.`, 'info');
      } else {
        showBanner(`No Maple tool requests found in ${res.siteLabel} yet. Ask the AI to run a Maple tool and try again.`, 'info');
      }
    }
  });

  els.injectContextBtn.addEventListener('click', async () => {
    clearBanner();
    try {
      const selectedSkills = [...document.querySelectorAll('.skill-checkbox:checked')].map(el => el.value);
      const includeAgents = [];
      if (els.chkTerminal.checked) includeAgents.push('terminal');
      if (els.chkBrowser.checked) includeAgents.push('browser');
      if (els.chkDesktop.checked) includeAgents.push('desktop');

      const data = await bridgeFetch('/api/v1/extension-bridge/context-prompt', {
        method: 'POST',
        body: JSON.stringify({
          skillSlugs: selectedSkills,
          subagentSlug: els.subagentSelect.value || null,
          includeAgents,
          includePlugins: els.chkPlugins.checked
        })
      });
      await insertTextToChat(data.prompt || '');
    } catch (err) {
      showBanner(`Failed to build context: ${err.message}`, 'error');
    }
  });

  els.unpairBtn.addEventListener('click', async () => {
    try {
      if (state.sessionToken) {
        await bridgeFetch('/api/v1/extension-bridge/revoke-self', { method: 'POST', body: '{}' }).catch(() => {});
      }
    } finally {
      await clearSession();
      showBanner('Disconnected and revoked extension session.', 'info');
    }
  });

  chrome.runtime.onMessage.addListener(msg => {
    if (msg && msg.type === 'MAPLE_TOOL_BLOCKS_DETECTED') {
      if (state.activeTabId !== null && msg.tabId && msg.tabId !== state.activeTabId) {
        return;
      }
      state.siteId = msg.siteId || state.siteId;
      state.siteLabel = msg.siteLabel || state.siteLabel;
      mergeDetectedCalls(msg.calls || []);
      renderViews();
    }
  });

  function savePrefs() {
    chrome.storage.local.set({
      [PREFS_KEY]: {
        autoRunReads: state.autoRunReads,
        autoSendResults: state.autoSendResults
      }
    }).catch(() => {});
  }

  if (els.chkAutoReads) {
    els.chkAutoReads.addEventListener('change', () => {
      state.autoRunReads = Boolean(els.chkAutoReads.checked);
      savePrefs();
    });
  }
  if (els.chkAutoSend) {
    els.chkAutoSend.addEventListener('change', () => {
      state.autoSendResults = Boolean(els.chkAutoSend.checked);
      savePrefs();
    });
  }

  if (typeof chrome !== 'undefined' && chrome.tabs?.onActivated) {
    chrome.tabs.onActivated.addListener(() => {
      void refreshSiteInfo();
    });
  }
  if (typeof chrome !== 'undefined' && chrome.tabs?.onUpdated) {
    chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
      if (tabId === state.activeTabId && (changeInfo.url || changeInfo.status === 'complete')) {
        void refreshSiteInfo();
      }
    });
  }

  // Bootstrap from storage
  chrome.storage.local.get([STORAGE_KEY, PREFS_KEY]).then(async stored => {
    const prefs = stored && stored[PREFS_KEY];
    if (prefs && typeof prefs === 'object') {
      if (typeof prefs.autoRunReads === 'boolean') state.autoRunReads = prefs.autoRunReads;
      if (typeof prefs.autoSendResults === 'boolean') state.autoSendResults = prefs.autoSendResults;
    }
    if (els.chkAutoReads) els.chkAutoReads.checked = state.autoRunReads;
    if (els.chkAutoSend) els.chkAutoSend.checked = state.autoSendResults;
    const saved = stored && stored[STORAGE_KEY];
    if (saved && saved.sessionToken) {
      state.gatewayUrl = saved.gatewayUrl || state.gatewayUrl;
      state.sessionToken = saved.sessionToken;
      state.sessionId = saved.sessionId || null;
      els.gatewayUrl.value = state.gatewayUrl;
    }
    renderViews();
    await refreshSiteInfo();
    if (state.sessionToken) {
      await loadCatalog();
    }
  });
})();
