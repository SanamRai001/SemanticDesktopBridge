// Content script observing non-MCP web AI chat turns for structured maple-tool blocks
// and safely inserting Maple context or scrubbed tool results into the active composer.
(function initMapleContentScript() {
  'use strict';
  const adapters = window.MapleSiteAdapters;
  if (!adapters || typeof chrome === 'undefined' || !chrome.runtime) return;

  const activeAdapter = adapters.detectSiteAdapter(window.location.hostname);
  const reportedIds = new Set();
  let scanTimer = null;

  function scanAndNotify() {
    try {
      if (adapters.isStreaming && adapters.isStreaming(document, activeAdapter)) {
        scheduleScan();
        return;
      }
      const detected = adapters.collectAssistantBlocks(document, activeAdapter);
      const fresh = detected.filter(c => !reportedIds.has(c.id));
      if (fresh.length === 0) return;
      for (const c of fresh) reportedIds.add(c.id);
      chrome.runtime.sendMessage({
        type: 'MAPLE_TOOL_BLOCKS_DETECTED',
        siteId: activeAdapter.id,
        siteLabel: activeAdapter.label,
        pageUrl: window.location.origin + window.location.pathname,
        calls: fresh
      }).catch(() => {});
    } catch {
      // Never disturb host web page on transient DOM changes
    }
  }

  function scheduleScan() {
    if (scanTimer) clearTimeout(scanTimer);
    scanTimer = setTimeout(scanAndNotify, 550);
  }

  const observer = new MutationObserver(scheduleScan);
  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  }
  scheduleScan();

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== 'object') return false;
    if (msg.type === 'MAPLE_GET_SITE_INFO') {
      sendResponse({
        ok: true,
        siteId: activeAdapter.id,
        siteLabel: activeAdapter.label,
        hostname: window.location.hostname,
        detectedCalls: adapters.collectAssistantBlocks(document, activeAdapter)
      });
      return true;
    }
    if (msg.type === 'MAPLE_INSERT_TEXT') {
      const res = adapters.insertTextIntoComposer(document, activeAdapter, msg.text || '');
      if (res && res.ok && msg.autoSubmit === true && adapters.submitComposer) {
        setTimeout(() => {
          try { adapters.submitComposer(document, activeAdapter); } catch {}
        }, 180);
      }
      sendResponse({ ...res, autoSubmitted: Boolean(res?.ok && msg.autoSubmit === true) });
      return true;
    }
    if (msg.type === 'MAPLE_RESCAN_PAGE') {
      reportedIds.clear();
      const detected = adapters.collectAssistantBlocks(document, activeAdapter);
      for (const c of detected) reportedIds.add(c.id);
      const bodyText = document.body ? document.body.textContent || '' : '';
      const selectorCounts = {};
      for (const sel of activeAdapter.messageSelectors) {
        try { selectorCounts[sel] = document.querySelectorAll(sel).length; } catch { selectorCounts[sel] = -1; }
      }
      sendResponse({
        ok: true,
        calls: detected,
        siteId: activeAdapter.id,
        siteLabel: activeAdapter.label,
        debug: {
          scriptVersion: 'detector-v3',
          pageMentionsMapleTool: bodyText.includes('maple-tool'),
          pageMentionsToolJson: /"tool"\s*:\s*"maple_/.test(bodyText),
          selectorCounts
        }
      });
      return true;
    }
    return false;
  });
})();
