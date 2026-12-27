// Modular per-site DOM adapters for non-MCP web AI chat interfaces.
// Supports DeepSeek, Google AI Studio, ChatGPT Web, Claude Web, and a generic fallback.
// Security invariant: never uses innerHTML; interacts strictly with textContent and native input values.
(function initMapleSiteAdapters(globalScope) {
  'use strict';

  const ADAPTERS = [
    {
      id: 'deepseek',
      label: 'DeepSeek Web',
      matches: host => host === 'chat.deepseek.com' || host.endsWith('.deepseek.com'),
      composerSelectors: [
        'textarea#chat-input',
        'textarea[placeholder*="DeepSeek"]',
        'textarea[placeholder*="Message"]',
        'textarea'
      ],
      messageSelectors: [
        '.ds-markdown',
        '[class*="markdown"]',
        'pre code'
      ],
      sendSelectors: [
        'div[role="button"][aria-disabled="false"]:has(svg)',
        'button[aria-label*="Send"]',
        'button[type="submit"]'
      ],
      stopSelectors: [
        'button[aria-label*="Stop"]'
      ]
    },
    {
      id: 'gemini-web',
      label: 'Gemini Web',
      matches: host => host === 'gemini.google.com',
      composerSelectors: [
        'rich-textarea .ql-editor[contenteditable="true"]',
        'div[contenteditable="true"][role="textbox"]',
        'textarea'
      ],
      messageSelectors: [
        'model-response .markdown',
        'message-content',
        '.response-content',
        'pre code'
      ],
      sendSelectors: [
        'button.send-button:not([disabled])',
        'button[aria-label*="Send"]:not([disabled])',
        'button[mattooltip*="Send"]:not([disabled])'
      ],
      stopSelectors: [
        'button[aria-label*="Stop"]'
      ]
    },
    {
      id: 'google-ai-studio',
      label: 'Google AI Studio',
      matches: host => host === 'aistudio.google.com',
      composerSelectors: [
        'textarea[aria-label*="Type something"]',
        'textarea[aria-label*="prompt"]',
        'ms-autosize-textarea textarea',
        'textarea',
        '[contenteditable="true"][role="textbox"]'
      ],
      messageSelectors: [
        'ms-chat-turn .model-prompt-container',
        'ms-text-chunk',
        '.turn-content',
        'pre code'
      ],
      sendSelectors: [
        'button.run-button:not([disabled])',
        'button[aria-label*="Run"]:not([disabled])',
        'button[type="submit"]:not([disabled])'
      ],
      stopSelectors: [
        'button[aria-label*="Stop"]'
      ]
    },
    {
      id: 'chatgpt-web',
      label: 'ChatGPT Web',
      matches: host => host === 'chatgpt.com' || host === 'chat.openai.com',
      composerSelectors: [
        '#prompt-textarea',
        'div[contenteditable="true"]#prompt-textarea',
        'textarea'
      ],
      messageSelectors: [
        '[data-message-author-role="assistant"]',
        '.markdown',
        '.cm-content',
        'pre',
        'pre code',
        'code'
      ],
      sendSelectors: [
        'button[data-testid="send-button"]:not([disabled])',
        'button[aria-label*="Send prompt"]:not([disabled])',
        'form button[type="submit"]:not([disabled])'
      ],
      stopSelectors: [
        'button[data-testid="stop-button"]',
        'button[aria-label*="Stop streaming"]'
      ]
    },
    {
      id: 'claude-web',
      label: 'Claude Web',
      matches: host => host === 'claude.ai',
      composerSelectors: [
        'div.ProseMirror[contenteditable="true"]',
        '[contenteditable="true"][role="textbox"]',
        'textarea'
      ],
      messageSelectors: [
        '[data-is-streaming]',
        '.font-claude-message',
        'pre code'
      ],
      sendSelectors: [
        'button[aria-label*="Send message"]:not([disabled])',
        'button[type="submit"]:not([disabled])'
      ],
      stopSelectors: [
        'button[aria-label*="Stop response"]'
      ]
    },
    {
      id: 'generic',
      label: 'Generic Web AI Chat',
      matches: () => true,
      composerSelectors: [
        'textarea:not([disabled])',
        '[contenteditable="true"][role="textbox"]',
        '[contenteditable="true"]'
      ],
      messageSelectors: [
        'article',
        'main pre code',
        'pre code'
      ],
      sendSelectors: [
        'button[aria-label*="Send"]:not([disabled])',
        'button[type="submit"]:not([disabled])'
      ],
      stopSelectors: []
    }
  ];

  function detectSiteAdapter(hostname = globalScope.location?.hostname || '') {
    const cleanHost = String(hostname || '').toLowerCase();
    return ADAPTERS.find(a => a.matches(cleanHost)) || ADAPTERS[ADAPTERS.length - 1];
  }

  function findFirstVisible(doc, selectors) {
    if (!doc) return null;
    for (const sel of selectors) {
      const nodes = doc.querySelectorAll(sel);
      for (const el of nodes) {
        const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { width: 1, height: 1 };
        if (rect.width > 0 && rect.height > 0) return el;
      }
    }
    return null;
  }

  function isStreaming(doc, adapter) {
    if (!doc || !Array.isArray(adapter?.stopSelectors) || adapter.stopSelectors.length === 0) return false;
    return Boolean(findFirstVisible(doc, adapter.stopSelectors));
  }

  function submitComposer(doc, adapter) {
    if (!doc) return { ok: false, reason: 'no_document' };
    const sendBtn = findFirstVisible(doc, adapter?.sendSelectors || []);
    if (sendBtn && !sendBtn.disabled) {
      sendBtn.click();
      return { ok: true, method: 'button' };
    }
    const composer = findFirstVisible(doc, adapter?.composerSelectors || []);
    if (composer) {
      composer.focus();
      composer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
      return { ok: true, method: 'enter_key' };
    }
    return { ok: false, reason: 'send_control_not_found' };
  }

  function insertTextIntoComposer(doc, adapter, text) {
    const composer = findFirstVisible(doc, adapter.composerSelectors);
    if (!composer) return { ok: false, reason: 'composer_not_found' };

    const safeText = String(text || '');
    composer.focus();

    if (composer.tagName === 'TEXTAREA' || composer.tagName === 'INPUT') {
      const proto = composer.tagName === 'TEXTAREA'
        ? globalScope.HTMLTextAreaElement?.prototype
        : globalScope.HTMLInputElement?.prototype;
      const setter = proto && Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      const existing = composer.value || '';
      const combined = existing ? `${existing}\n\n${safeText}` : safeText;
      if (setter) setter.call(composer, combined);
      else composer.value = combined;
      composer.dispatchEvent(new Event('input', { bubbles: true }));
      composer.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, mode: 'textarea', siteId: adapter.id };
    }

    if (composer.isContentEditable) {
      let inserted = false;
      try {
        if (typeof doc.execCommand === 'function') {
          inserted = doc.execCommand('insertText', false, safeText);
        }
      } catch {}
      if (!inserted) {
        const existing = composer.textContent || '';
        const combined = existing ? `${existing}\n\n${safeText}` : safeText;
        composer.textContent = combined;
        composer.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: safeText }));
      }
      return { ok: true, mode: 'contenteditable', siteId: adapter.id };
    }

    return { ok: false, reason: 'unsupported_composer_element' };
  }

  const MAPLE_TOOL_NAME_RE = /^(maple_|plugin_|skillful_|mcp\.)[a-zA-Z0-9._-]{2,110}$/;

  function parseMapleToolJsonObject(rawJson) {
    try {
      const parsed = JSON.parse(String(rawJson || '').trim());
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
      if (typeof parsed.tool !== 'string') return null;
      const toolName = parsed.tool.trim();
      if (!toolName || toolName.length > 120) return null;
      // Ignore placeholder examples from the injected protocol prompt
      if (toolName.includes('<') || toolName.includes('>') || toolName === 'maple_tool_name') return null;
      return {
        tool: toolName,
        args: parsed.args && typeof parsed.args === 'object' && !Array.isArray(parsed.args) ? parsed.args : {},
        note: typeof parsed.note === 'string' ? parsed.note.slice(0, 200) : ''
      };
    } catch {
      return null;
    }
  }

  function extractBalancedToolObjects(rawText) {
    const text = String(rawText || '');
    const results = [];
    const markerRe = /\{\s*"tool"\s*:/g;
    let m;
    while ((m = markerRe.exec(text)) !== null) {
      let depth = 0;
      let inStr = false;
      let escaped = false;
      let endIdx = -1;
      for (let i = m.index; i < text.length && i < m.index + 8192; i++) {
        const ch = text[i];
        if (inStr) {
          if (escaped) {
            escaped = false;
          } else if (ch === '\\') {
            escaped = true;
          } else if (ch === '"') {
            inStr = false;
          }
        } else if (ch === '"') {
          inStr = true;
        } else if (ch === '{') {
          depth++;
        } else if (ch === '}') {
          depth--;
          if (depth === 0) {
            endIdx = i;
            break;
          }
        }
      }
      if (endIdx > m.index) {
        const parsed = parseMapleToolJsonObject(text.slice(m.index, endIdx + 1));
        if (parsed && MAPLE_TOOL_NAME_RE.test(parsed.tool)) {
          results.push(parsed);
        }
        markerRe.lastIndex = endIdx + 1;
      }
    }
    return results;
  }

  function extractMapleToolBlocksFromText(rawText) {
    const text = String(rawText || '');
    const results = [];
    const fencedRe = /```maple-tool\s*\r?\n([\s\S]*?)```/gi;
    let m;
    while ((m = fencedRe.exec(text)) !== null) {
      const parsed = parseMapleToolJsonObject(m[1]);
      if (parsed) results.push(parsed);
    }
    if (results.length === 0 && text.includes('"tool"')) {
      return extractBalancedToolObjects(text);
    }
    return results;
  }

  function collectAssistantBlocks(doc, adapter) {
    if (!doc) return [];
    const seen = new Set();
    const calls = [];
    for (const sel of adapter.messageSelectors) {
      const nodes = doc.querySelectorAll(sel);
      for (const el of nodes) {
        if (el.closest && el.closest('[data-message-author-role="user"], user-query, .ds-message:not(:has(.ds-markdown)), [data-testid="user-message"]')) continue;
        const txt = el.textContent || '';
        if (!txt.includes('maple-tool') && !txt.includes('"tool"')) continue;
        // 1. Fenced ```maple-tool blocks in raw markdown text
        let found = extractMapleToolBlocksFromText(txt);
        // 2. Rendered <code> elements (ChatGPT/Gemini/DeepSeek often strip unknown fence labels)
        if (found.length === 0 && el.tagName === 'CODE') {
          const langClass = String(el.className || '');
          const containerTxt = String(el.closest?.('pre')?.textContent || '');
          const prevTxt = String(el.parentElement?.previousElementSibling?.textContent || '');
          const hasLabel = langClass.includes('maple-tool')
            || prevTxt.toLowerCase().includes('maple-tool')
            || containerTxt.toLowerCase().startsWith('maple-tool');
          const parsed = parseMapleToolJsonObject(txt);
          if (parsed && (hasLabel || MAPLE_TOOL_NAME_RE.test(parsed.tool))) {
            found = [parsed];
          }
        }
        // 3. Inline single-line JSON tool calls rendered directly in assistant paragraphs
        if (found.length === 0 && el.tagName !== 'CODE' && txt.includes('"tool"')) {
          const codeNodes = el.querySelectorAll ? el.querySelectorAll('code') : [];
          for (const codeEl of codeNodes) {
            const parsed = parseMapleToolJsonObject(codeEl.textContent || '');
            if (parsed && MAPLE_TOOL_NAME_RE.test(parsed.tool)) {
              found.push(parsed);
            }
          }
        }
        for (const c of found) {
          const key = `${c.tool}::${JSON.stringify(c.args)}`;
          if (seen.has(key)) continue;
          seen.add(key);
          calls.push({
            id: `det_${simpleHash(key)}`,
            ...c,
            siteId: adapter.id,
            detectedAt: new Date().toISOString()
          });
        }
      }
    }
    return calls;
  }

  function simpleHash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  const exported = {
    ADAPTERS,
    detectSiteAdapter,
    insertTextIntoComposer,
    submitComposer,
    isStreaming,
    extractMapleToolBlocksFromText,
    collectAssistantBlocks
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  } else {
    globalScope.MapleSiteAdapters = exported;
  }
})(typeof window !== 'undefined' ? window : globalThis);
