'use strict';
// Extensible AI Provider abstraction contract and SSRF / endpoint validation.
// Phase 4.1A: defines provider kinds, capability metadata, safe endpoint validation,
// redirect prohibition, and adapter registration contract without granting any
// local execution permissions to AI providers.
const net = require('node:net');

const PROVIDER_KINDS = Object.freeze([
  'openai',
  'gemini',
  'anthropic',
  'openrouter',
  'ollama',
  'lmstudio',
  'openai_compatible'
]);

const PROVIDER_KIND_SET = new Set(PROVIDER_KINDS);

const SELECTION_STRATEGIES = Object.freeze(['priority', 'round_robin', 'failover']);
const SELECTION_STRATEGY_SET = new Set(SELECTION_STRATEGIES);

// Canonical definitions for supported provider kinds.
// Cloud providers pin their canonical hostname so credentials cannot be redirected
// to an untrusted host by editing baseUrl.
const PROVIDER_DEFINITIONS = Object.freeze({
  openai: Object.freeze({
    kind: 'openai',
    displayName: 'OpenAI',
    deployment: 'cloud',
    defaultBaseUrl: 'https://api.openai.com/v1',
    allowedHosts: Object.freeze(['api.openai.com']),
    requiresApiKey: true,
    capabilities: Object.freeze({
      nativeToolCalling: true,
      structuredJsonOutput: true,
      modelDiscovery: true,
      streaming: true
    })
  }),
  gemini: Object.freeze({
    kind: 'gemini',
    displayName: 'Google Gemini',
    deployment: 'cloud',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    allowedHosts: Object.freeze(['generativelanguage.googleapis.com']),
    requiresApiKey: true,
    capabilities: Object.freeze({
      nativeToolCalling: true,
      structuredJsonOutput: true,
      modelDiscovery: true,
      streaming: true
    })
  }),
  anthropic: Object.freeze({
    kind: 'anthropic',
    displayName: 'Anthropic Claude',
    deployment: 'cloud',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    allowedHosts: Object.freeze(['api.anthropic.com']),
    requiresApiKey: true,
    capabilities: Object.freeze({
      nativeToolCalling: true,
      structuredJsonOutput: true,
      modelDiscovery: true,
      streaming: true
    })
  }),
  openrouter: Object.freeze({
    kind: 'openrouter',
    displayName: 'OpenRouter',
    deployment: 'cloud',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    allowedHosts: Object.freeze(['openrouter.ai']),
    requiresApiKey: true,
    capabilities: Object.freeze({
      nativeToolCalling: true,
      structuredJsonOutput: true,
      modelDiscovery: true,
      streaming: true
    })
  }),
  ollama: Object.freeze({
    kind: 'ollama',
    displayName: 'Ollama (Local)',
    deployment: 'local',
    defaultBaseUrl: 'http://127.0.0.1:11434',
    allowedHosts: null,
    requiresApiKey: false,
    capabilities: Object.freeze({
      nativeToolCalling: true,
      structuredJsonOutput: true,
      modelDiscovery: true,
      streaming: true
    })
  }),
  lmstudio: Object.freeze({
    kind: 'lmstudio',
    displayName: 'LM Studio (Local)',
    deployment: 'local',
    defaultBaseUrl: 'http://127.0.0.1:1234/v1',
    allowedHosts: null,
    requiresApiKey: false,
    capabilities: Object.freeze({
      nativeToolCalling: true,
      structuredJsonOutput: true,
      modelDiscovery: true,
      streaming: true
    })
  }),
  openai_compatible: Object.freeze({
    kind: 'openai_compatible',
    displayName: 'OpenAI-Compatible',
    deployment: 'custom',
    defaultBaseUrl: '',
    allowedHosts: null,
    requiresApiKey: true,
    capabilities: Object.freeze({
      nativeToolCalling: true,
      structuredJsonOutput: true,
      modelDiscovery: true,
      streaming: true
    })
  })
});

// Enforced on all outbound provider fetch calls so credentials are never forwarded across redirects.
const SAFE_FETCH_OPTIONS = Object.freeze({
  redirect: 'error'
});

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const BLOCKED_METADATA_HOSTS = new Set([
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data'
]);

function isLoopbackHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  if (LOOPBACK_HOSTS.has(h)) return true;
  if (net.isIPv4(h) && h.startsWith('127.')) return true;
  return false;
}

function isBlockedPrivateOrMetadataIp(hostname) {
  const raw = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (BLOCKED_METADATA_HOSTS.has(raw) || raw.endsWith('.internal') || raw.endsWith('.local')) {
    return true;
  }

  // Reject integer/octal/hex obfuscated IPv4 literals (e.g., 2130706433, 0x7f000001, 0177.0.0.1)
  if (/^\d+$/.test(raw) || /^0x[0-9a-f]+$/i.test(raw)) {
    return true;
  }
  if (/^[0-9.]+$/.test(raw) && raw.split('.').some(part => part.length > 1 && part.startsWith('0'))) {
    return true;
  }

  if (net.isIPv4(raw)) {
    const parts = raw.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0) return true;                          // 0.0.0.0/8
    if (a === 10) return true;                         // 10.0.0.0/8 RFC1918
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a === 127) return false;                       // loopback handled separately
    if (a === 169 && b === 254) return true;           // 169.254.0.0/16 link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;  // 172.16.0.0/12 RFC1918
    if (a === 192 && b === 168) return true;           // 192.168.0.0/16 RFC1918
    if (a >= 224) return true;                         // multicast / reserved
    return false;
  }

  if (net.isIPv6(raw)) {
    if (raw === '::' || raw === '::0') return true;
    if (raw === '::1') return false; // loopback handled separately
    if (raw.startsWith('fe8') || raw.startsWith('fe9') || raw.startsWith('fea') || raw.startsWith('feb')) return true; // fe80::/10 link-local
    if (raw.startsWith('fc') || raw.startsWith('fd')) return true; // fc00::/7 ULA private
    if (raw.startsWith('ff')) return true; // multicast
    if (raw.startsWith('::ffff:')) {
      const mapped = raw.slice('::ffff:'.length);
      if (isLoopbackHost(mapped)) return false;
      return isBlockedPrivateOrMetadataIp(mapped);
    }
    return false;
  }

  return false;
}

/**
 * Validates and normalizes a provider baseUrl against SSRF, credential-in-URL,
 * protocol downgrade, and untrusted credential destination attacks.
 */
function validateProviderEndpoint(kind, rawUrl) {
  if (!PROVIDER_KIND_SET.has(kind)) {
    return { ok: false, reason: 'invalid_provider_kind', normalizedUrl: null };
  }
  const def = PROVIDER_DEFINITIONS[kind];
  const candidate = (typeof rawUrl === 'string' && rawUrl.trim()) ? rawUrl.trim() : def.defaultBaseUrl;
  if (!candidate || candidate.length > 512 || /[\0\r\n\t\s]/.test(candidate)) {
    return { ok: false, reason: 'invalid_endpoint_url', normalizedUrl: null };
  }

  // Reject obfuscated integer/hex/octal IPv4 literals BEFORE WHATWG URL normalizes them (e.g. 2130706433 -> 127.0.0.1)
  const rawAuthMatch = candidate.match(/^https?:\/\/([^/?#]+)/i);
  if (rawAuthMatch) {
    const rawHostOnly = rawAuthMatch[1].replace(/^.*@/, '').replace(/:\d+$/, '').toLowerCase();
    if (/^\d+$/.test(rawHostOnly) || /^0x[0-9a-f]+$/i.test(rawHostOnly) ||
        (/^[0-9.]+$/.test(rawHostOnly) && rawHostOnly.split('.').some(part => part.length > 1 && part.startsWith('0')))) {
      return { ok: false, reason: 'ssrf_private_or_metadata_host_blocked', normalizedUrl: null };
    }
  }

  let u;
  try {
    u = new URL(candidate);
  } catch {
    return { ok: false, reason: 'invalid_endpoint_url', normalizedUrl: null };
  }

  if (u.username || u.password) {
    return { ok: false, reason: 'credentials_in_url_forbidden', normalizedUrl: null };
  }
  if (u.hash || u.search) {
    return { ok: false, reason: 'endpoint_query_or_fragment_forbidden', normalizedUrl: null };
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    return { ok: false, reason: 'unsupported_endpoint_protocol', normalizedUrl: null };
  }

  const hostLower = u.hostname.toLowerCase();
  const loopback = isLoopbackHost(hostLower);

  // Canonical cloud providers must use HTTPS and their pinned official host.
  if (def.allowedHosts) {
    if (u.protocol !== 'https:') {
      return { ok: false, reason: 'https_required_for_cloud_provider', normalizedUrl: null };
    }
    if (!def.allowedHosts.includes(hostLower)) {
      return { ok: false, reason: 'untrusted_cloud_provider_host', normalizedUrl: null };
    }
    if (u.port && u.port !== '443') {
      return { ok: false, reason: 'non_standard_cloud_port_forbidden', normalizedUrl: null };
    }
    return { ok: true, reason: null, normalizedUrl: u.toString().replace(/\/+$/, '') };
  }

  // Local and custom OpenAI-compatible endpoints:
  // Block link-local, metadata, private LAN, multicast, and obfuscated IP SSRF targets.
  if (!loopback && isBlockedPrivateOrMetadataIp(hostLower)) {
    return { ok: false, reason: 'ssrf_private_or_metadata_host_blocked', normalizedUrl: null };
  }

  // Plain HTTP is strictly restricted to explicit loopback hosts only.
  if (u.protocol === 'http:' && !loopback) {
    return { ok: false, reason: 'https_required_for_non_loopback_endpoint', normalizedUrl: null };
  }

  // Local providers (ollama, lmstudio) default to loopback; reject arbitrary remote hosts over http.
  if (def.deployment === 'local' && !loopback && u.protocol !== 'https:') {
    return { ok: false, reason: 'local_provider_requires_loopback_or_https', normalizedUrl: null };
  }

  return { ok: true, reason: null, normalizedUrl: u.toString().replace(/\/+$/, '') };
}

function createStubAdapter(def) {
  return Object.freeze({
    kind: def.kind,
    displayName: def.displayName,
    deployment: def.deployment,
    requiresApiKey: def.requiresApiKey,
    capabilities: def.capabilities,
    validateEndpoint: rawUrl => validateProviderEndpoint(def.kind, rawUrl),
    async testConnection() {
      return { ok: false, errorCode: 'adapter_transport_not_enabled', safeMessage: 'Live provider transport is deferred beyond Phase 4.1A.' };
    },
    async listModels() {
      return { ok: false, models: [], errorCode: 'adapter_transport_not_enabled' };
    },
    async completeTurn() {
      return { ok: false, assistantText: '', toolCalls: [], finishReason: 'error', usage: null, errorCode: 'adapter_transport_not_enabled' };
    }
  });
}

function createProviderAdapterRegistry() {
  const adapters = new Map();
  for (const kind of PROVIDER_KINDS) {
    adapters.set(kind, createStubAdapter(PROVIDER_DEFINITIONS[kind]));
  }

  function registerAdapter(adapter) {
    if (!adapter || typeof adapter !== 'object' || !PROVIDER_KIND_SET.has(adapter.kind)) {
      throw new TypeError('invalid_provider_adapter_kind');
    }
    for (const fn of ['validateEndpoint', 'testConnection', 'listModels', 'completeTurn']) {
      if (typeof adapter[fn] !== 'function') {
        throw new TypeError(`provider_adapter_missing_${fn}`);
      }
    }
    adapters.set(adapter.kind, Object.freeze({ ...adapter }));
  }

  function getAdapter(kind) {
    return adapters.get(kind) || null;
  }

  function listSupportedKinds() {
    return PROVIDER_KINDS.map(kind => {
      const def = PROVIDER_DEFINITIONS[kind];
      return {
        kind: def.kind,
        displayName: def.displayName,
        deployment: def.deployment,
        defaultBaseUrl: def.defaultBaseUrl,
        requiresApiKey: def.requiresApiKey,
        capabilities: def.capabilities
      };
    });
  }

  return Object.freeze({
    registerAdapter,
    getAdapter,
    listSupportedKinds
  });
}

module.exports = {
  PROVIDER_KINDS,
  PROVIDER_KIND_SET,
  SELECTION_STRATEGIES,
  SELECTION_STRATEGY_SET,
  PROVIDER_DEFINITIONS,
  SAFE_FETCH_OPTIONS,
  isLoopbackHost,
  isBlockedPrivateOrMetadataIp,
  validateProviderEndpoint,
  createProviderAdapterRegistry
};
