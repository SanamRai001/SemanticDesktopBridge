// Reads a newly generated pairing code from an open Maple Control Center tab
// so the user can pair the extension in one click without copy-pasting.
(function initControlCenterPairBridge() {
  'use strict';
  if (typeof chrome === 'undefined' || !chrome.runtime) return;

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.type !== 'MAPLE_GET_PAIRING_CODE') return false;
    const el = document.querySelector('[data-maple-pairing-code]');
    const code = el ? String(el.getAttribute('data-maple-pairing-code') || '').trim() : '';
    sendResponse({ ok: Boolean(code), pairingCode: code || null });
    return true;
  });
})();
