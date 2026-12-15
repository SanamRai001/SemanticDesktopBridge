// Maple Web AI Bridge — Manifest V3 Background Service Worker.
// Opens the Maple Side Panel on toolbar click and relays detected tool blocks safely.
'use strict';

if (chrome.sidePanel && chrome.sidePanel.setPanelBehavior) {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;

  if (msg.type === 'MAPLE_TOOL_BLOCKS_DETECTED') {
    chrome.runtime.sendMessage({
      ...msg,
      tabId: sender?.tab?.id || null
    }).catch(() => {});
    sendResponse({ ok: true });
    return true;
  }

  return false;
});
