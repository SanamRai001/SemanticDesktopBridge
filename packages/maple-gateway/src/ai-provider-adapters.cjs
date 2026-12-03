'use strict';
// Phase 4.1B live AI provider adapters built on Maple's connection-level
// DNS-rebinding-safe HTTP transport (zero external runtime dependencies).
//
// Implemented adapters:
// 1. Ollama (local-first, no API key required): GET /api/tags, POST /api/chat
// 2. LM Studio (local-first, no API key required): GET /models, POST /chat/completions
// 3. OpenRouter (optional cloud provider, OpenAI-compatible): GET /models, POST /chat/completions
const { PROVIDER_DEFINITIONS, validateProviderEndpoint, createProviderAdapterRegistry } = require('./ai-provider-contract.cjs');
const { safeJsonRequest } = require('./safe-http-transport.cjs');
const { scrubSecrets } = require('./provider-credential-store.cjs');

function parseRetryAfterMs(headers) {
  const raw = headers && (headers['retry-after'] || headers['Retry-After']);
  if (!raw) return null;
  const secs = Number(raw);
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(secs * 1000, 300_000);
  }
  const ts = Date.parse(String(raw));
  if (Number.isFinite(ts)) {
    return Math.min(Math.max(0, ts - Date.now()), 300_000);
  }
  return null;
}

function classifyHttpStatus(status, headers, { isLocal, providerName }) {
  if (status === 401 || status === 403) {
    return { errorCode: 'auth_failed', safeMessage: `${providerName} authentication failed (HTTP ${status}).`, retryAfterMs: null };
  }
  if (status === 429) {
    return { errorCode: 'rate_limited', safeMessage: `${providerName} rate limit exceeded (HTTP 429).`, retryAfterMs: parseRetryAfterMs(headers) };
  }
  if (status === 402) {
    return { errorCode: 'quota_exhausted', safeMessage: `${providerName} account balance or quota exhausted (HTTP 402).`, retryAfterMs: null };
  }
  if (status === 404) {
    return { errorCode: 'model_unavailable', safeMessage: `${providerName} endpoint or model not found (HTTP 404).`, retryAfterMs: null };
  }
  if (status >= 400 && status < 500) {
    return { errorCode: 'invalid_request', safeMessage: `${providerName} rejected the request (HTTP ${status}).`, retryAfterMs: null };
  }
  if (status >= 500) {
    return { errorCode: 'provider_error', safeMessage: `${providerName} server error (HTTP ${status}).`, retryAfterMs: null };
  }
  return {
    errorCode: isLocal ? 'local_server_unavailable' : 'network_error',
    safeMessage: `${providerName} returned unexpected HTTP ${status}.`,
    retryAfterMs: null
  };
}

function classifyTransportError(err, { isLocal, providerName, baseUrl, secrets = [] }) {
  const code = err?.code || 'network_error';
  if (code === 'connection_refused') {
    return {
      errorCode: 'connection_refused',
      safeMessage: isLocal
        ? `${providerName} local server is not running or unreachable at ${baseUrl}. Start ${providerName} and retry.`
        : `${providerName} refused connection.`
    };
  }
  if (code === 'timeout') {
    return { errorCode: 'timeout', safeMessage: `${providerName} request timed out.` };
  }
  if (code === 'request_cancelled') {
    return { errorCode: 'request_cancelled', safeMessage: 'Request was cancelled.' };
  }
  if (code === 'redirect_blocked') {
    return { errorCode: 'redirect_blocked', safeMessage: `${providerName} attempted an HTTP redirect, which is blocked for credential safety.` };
  }
  if (/^dns_rebinding_|^ssrf_|^untrusted_|^https_required|^credentials_in_url/.test(String(code))) {
    return { errorCode: String(code), safeMessage: `Blocked unsafe endpoint destination (${code}).` };
  }
  return { errorCode: String(code), safeMessage: scrubSecrets(err?.message || `${providerName} network failure.`, secrets) };
}

function createOllamaAdapter({ requestFn = safeJsonRequest, dnsLookup } = {}) {
  const def = PROVIDER_DEFINITIONS.ollama;
  return Object.freeze({
    kind: 'ollama',
    displayName: def.displayName,
    deployment: def.deployment,
    requiresApiKey: false,
    capabilities: def.capabilities,
    validateEndpoint: rawUrl => validateProviderEndpoint('ollama', rawUrl),

    async listModels({ baseUrl, timeoutMs = 8000, signal = null } = {}) {
      const target = baseUrl || def.defaultBaseUrl;
      const began = Date.now();
      try {
        const res = await requestFn({
          kind: 'ollama',
          baseUrl: target,
          pathSuffix: 'api/tags',
          method: 'GET',
          timeoutMs,
          signal,
          dnsLookup
        });
        if (res.status !== 200) {
          const c = classifyHttpStatus(res.status, res.headers, { isLocal: true, providerName: 'Ollama' });
          return { ok: false, models: [], latencyMs: Date.now() - began, ...c };
        }
        if (!res.json || !Array.isArray(res.json.models)) {
          return { ok: false, models: [], latencyMs: Date.now() - began, errorCode: 'malformed_response', safeMessage: 'Ollama returned malformed /api/tags payload.' };
        }
        const models = res.json.models
          .filter(m => m && typeof m.name === 'string' && m.name.trim())
          .map(m => ({
            id: m.name.trim(),
            displayName: m.name.trim(),
            isFree: true,
            pricing: null,
            sizeBytes: Number.isFinite(m.size) ? m.size : null
          }));
        return { ok: true, models, latencyMs: Date.now() - began, errorCode: null, safeMessage: null };
      } catch (err) {
        const c = classifyTransportError(err, { isLocal: true, providerName: 'Ollama', baseUrl: target });
        return { ok: false, models: [], latencyMs: Date.now() - began, ...c };
      }
    },

    async testConnection({ baseUrl, timeoutMs = 8000, signal = null } = {}) {
      const listed = await this.listModels({ baseUrl, timeoutMs, signal });
      if (!listed.ok) {
        return {
          ok: false,
          status: listed.errorCode === 'connection_refused' ? 'unavailable' : 'error',
          latencyMs: listed.latencyMs,
          modelCount: 0,
          errorCode: listed.errorCode,
          safeMessage: listed.safeMessage
        };
      }
      if (listed.models.length === 0) {
        return {
          ok: true,
          status: 'connected_no_models',
          latencyMs: listed.latencyMs,
          modelCount: 0,
          errorCode: 'no_models_installed',
          safeMessage: 'Ollama is running, but no models are installed yet (run: ollama pull <model>).'
        };
      }
      return {
        ok: true,
        status: 'connected',
        latencyMs: listed.latencyMs,
        modelCount: listed.models.length,
        errorCode: null,
        safeMessage: `Connected to Ollama (${listed.models.length} local model${listed.models.length === 1 ? '' : 's'} available).`
      };
    },

    async completeTurn({ baseUrl, model, messages, maxTokens = 1024, timeoutMs = 30000, signal = null } = {}) {
      const target = baseUrl || def.defaultBaseUrl;
      if (typeof model !== 'string' || !model.trim()) {
        return { ok: false, assistantText: '', toolCalls: [], finishReason: 'error', usage: null, costUsd: 0, errorCode: 'model_required', safeMessage: 'Select a local Ollama model first.' };
      }
      const began = Date.now();
      try {
        const res = await requestFn({
          kind: 'ollama',
          baseUrl: target,
          pathSuffix: 'api/chat',
          method: 'POST',
          body: {
            model: model.trim(),
            messages: Array.isArray(messages) ? messages : [],
            stream: false,
            options: { num_predict: Math.max(1, Math.min(Number(maxTokens) || 1024, 16384)) }
          },
          timeoutMs,
          signal,
          dnsLookup
        });
        if (res.status !== 200) {
          const c = classifyHttpStatus(res.status, res.headers, { isLocal: true, providerName: 'Ollama' });
          return { ok: false, assistantText: '', toolCalls: [], finishReason: 'error', usage: null, costUsd: 0, latencyMs: Date.now() - began, ...c };
        }
        if (!res.json || typeof res.json.message?.content !== 'string') {
          return { ok: false, assistantText: '', toolCalls: [], finishReason: 'error', usage: null, costUsd: 0, latencyMs: Date.now() - began, errorCode: 'malformed_response', safeMessage: 'Ollama returned malformed /api/chat response.' };
        }
        return {
          ok: true,
          assistantText: res.json.message.content,
          toolCalls: [],
          finishReason: res.json.done_reason || 'stop',
          usage: {
            inputTokens: Number.isInteger(res.json.prompt_eval_count) ? res.json.prompt_eval_count : 0,
            outputTokens: Number.isInteger(res.json.eval_count) ? res.json.eval_count : 0
          },
          costUsd: 0,
          latencyMs: Date.now() - began,
          errorCode: null,
          safeMessage: null
        };
      } catch (err) {
        const c = classifyTransportError(err, { isLocal: true, providerName: 'Ollama', baseUrl: target });
        return { ok: false, assistantText: '', toolCalls: [], finishReason: 'error', usage: null, costUsd: 0, latencyMs: Date.now() - began, ...c };
      }
    }
  });
}

function createOpenAiWireAdapter({ kind, providerName, isLocal, extraHeaders = null, requestFn = safeJsonRequest, dnsLookup }) {
  const def = PROVIDER_DEFINITIONS[kind];
  return Object.freeze({
    kind,
    displayName: def.displayName,
    deployment: def.deployment,
    requiresApiKey: def.requiresApiKey,
    capabilities: def.capabilities,
    validateEndpoint: rawUrl => validateProviderEndpoint(kind, rawUrl),

    async listModels({ baseUrl, apiKey = null, timeoutMs = 10000, signal = null } = {}) {
      const target = baseUrl || def.defaultBaseUrl;
      if (def.requiresApiKey && (typeof apiKey !== 'string' || !apiKey.trim())) {
        return { ok: false, models: [], latencyMs: 0, errorCode: 'credential_missing', safeMessage: `${providerName} requires an API key.` };
      }
      const began = Date.now();
      const headers = {
        ...(extraHeaders || {}),
        ...(apiKey ? { Authorization: `Bearer ${apiKey.trim()}` } : {})
      };
      const secrets = apiKey ? [apiKey.trim()] : [];
      try {
        const res = await requestFn({
          kind,
          baseUrl: target,
          pathSuffix: 'models',
          method: 'GET',
          headers,
          timeoutMs,
          signal,
          secretsToScrub: secrets,
          dnsLookup
        });
        if (res.status !== 200) {
          const c = classifyHttpStatus(res.status, res.headers, { isLocal, providerName });
          return { ok: false, models: [], latencyMs: Date.now() - began, ...c };
        }
        if (!res.json || !Array.isArray(res.json.data)) {
          return { ok: false, models: [], latencyMs: Date.now() - began, errorCode: 'malformed_response', safeMessage: `${providerName} returned malformed /models payload.` };
        }
        const models = res.json.data
          .filter(m => m && typeof m.id === 'string' && m.id.trim())
          .map(m => {
            const pPrompt = m.pricing && m.pricing.prompt !== undefined ? Number(m.pricing.prompt) : NaN;
            const pComp = m.pricing && m.pricing.completion !== undefined ? Number(m.pricing.completion) : NaN;
            const hasPricing = Number.isFinite(pPrompt) && Number.isFinite(pComp) && pPrompt >= 0 && pComp >= 0;
            return {
              id: m.id.trim(),
              displayName: (typeof m.name === 'string' && m.name.trim()) ? m.name.trim() : m.id.trim(),
              isFree: isLocal ? true : (hasPricing ? (pPrompt === 0 && pComp === 0) : false),
              pricing: hasPricing ? { promptPerTokenUsd: pPrompt, completionPerTokenUsd: pComp } : null
            };
          });
        return { ok: true, models, latencyMs: Date.now() - began, errorCode: null, safeMessage: null };
      } catch (err) {
        const c = classifyTransportError(err, { isLocal, providerName, baseUrl: target, secrets });
        return { ok: false, models: [], latencyMs: Date.now() - began, ...c };
      }
    },

    async testConnection({ baseUrl, apiKey = null, timeoutMs = 10000, signal = null } = {}) {
      const listed = await this.listModels({ baseUrl, apiKey, timeoutMs, signal });
      if (!listed.ok) {
        return {
          ok: false,
          status: listed.errorCode === 'connection_refused' ? 'unavailable' : 'error',
          latencyMs: listed.latencyMs,
          modelCount: 0,
          errorCode: listed.errorCode,
          safeMessage: listed.safeMessage
        };
      }
      if (listed.models.length === 0) {
        return {
          ok: true,
          status: 'connected_no_models',
          latencyMs: listed.latencyMs,
          modelCount: 0,
          errorCode: 'no_models_installed',
          safeMessage: isLocal
            ? `${providerName} is running, but no models are currently loaded.`
            : `Connected to ${providerName}, but no models were returned.`
        };
      }
      return {
        ok: true,
        status: 'connected',
        latencyMs: listed.latencyMs,
        modelCount: listed.models.length,
        errorCode: null,
        safeMessage: `Connected to ${providerName} (${listed.models.length} model${listed.models.length === 1 ? '' : 's'} discovered).`
      };
    },

    async completeTurn({ baseUrl, apiKey = null, model, messages, maxTokens = 1024, timeoutMs = 30000, signal = null } = {}) {
      const target = baseUrl || def.defaultBaseUrl;
      if (def.requiresApiKey && (typeof apiKey !== 'string' || !apiKey.trim())) {
        return { ok: false, assistantText: '', toolCalls: [], finishReason: 'error', usage: null, costUsd: null, errorCode: 'credential_missing', safeMessage: `${providerName} requires an API key.` };
      }
      if (typeof model !== 'string' || !model.trim()) {
        return { ok: false, assistantText: '', toolCalls: [], finishReason: 'error', usage: null, costUsd: isLocal ? 0 : null, errorCode: 'model_required', safeMessage: `Select a ${providerName} model first.` };
      }
      const began = Date.now();
      const headers = {
        ...(extraHeaders || {}),
        ...(apiKey ? { Authorization: `Bearer ${apiKey.trim()}` } : {})
      };
      const secrets = apiKey ? [apiKey.trim()] : [];
      try {
        const res = await requestFn({
          kind,
          baseUrl: target,
          pathSuffix: 'chat/completions',
          method: 'POST',
          headers,
          body: {
            model: model.trim(),
            messages: Array.isArray(messages) ? messages : [],
            max_tokens: Math.max(1, Math.min(Number(maxTokens) || 1024, 16384)),
            stream: false
          },
          timeoutMs,
          signal,
          secretsToScrub: secrets,
          dnsLookup
        });
        if (res.status !== 200) {
          const c = classifyHttpStatus(res.status, res.headers, { isLocal, providerName });
          return { ok: false, assistantText: '', toolCalls: [], finishReason: 'error', usage: null, costUsd: isLocal ? 0 : null, latencyMs: Date.now() - began, ...c };
        }
        const choice = Array.isArray(res.json?.choices) ? res.json.choices[0] : null;
        if (!choice || typeof choice.message?.content !== 'string') {
          return { ok: false, assistantText: '', toolCalls: [], finishReason: 'error', usage: null, costUsd: isLocal ? 0 : null, latencyMs: Date.now() - began, errorCode: 'malformed_response', safeMessage: `${providerName} returned malformed /chat/completions response.` };
        }
        const reportedCost = isLocal
          ? 0
          : (typeof res.json?.usage?.cost === 'number' && Number.isFinite(res.json.usage.cost) && res.json.usage.cost >= 0 ? res.json.usage.cost : null);
        return {
          ok: true,
          assistantText: choice.message.content,
          toolCalls: [],
          finishReason: choice.finish_reason || 'stop',
          usage: res.json.usage ? {
            inputTokens: Number.isInteger(res.json.usage.prompt_tokens) ? res.json.usage.prompt_tokens : 0,
            outputTokens: Number.isInteger(res.json.usage.completion_tokens) ? res.json.usage.completion_tokens : 0
          } : null,
          costUsd: reportedCost,
          latencyMs: Date.now() - began,
          errorCode: null,
          safeMessage: null
        };
      } catch (err) {
        const c = classifyTransportError(err, { isLocal, providerName, baseUrl: target, secrets });
        return { ok: false, assistantText: '', toolCalls: [], finishReason: 'error', usage: null, costUsd: isLocal ? 0 : null, latencyMs: Date.now() - began, ...c };
      }
    }
  });
}

function createLmStudioAdapter(opts = {}) {
  return createOpenAiWireAdapter({ kind: 'lmstudio', providerName: 'LM Studio', isLocal: true, ...opts });
}

function createOpenRouterAdapter(opts = {}) {
  return createOpenAiWireAdapter({
    kind: 'openrouter',
    providerName: 'OpenRouter',
    isLocal: false,
    extraHeaders: { 'X-Title': 'Maple Local Control Center' },
    ...opts
  });
}

function createLiveProviderAdapterRegistry(opts = {}) {
  const registry = createProviderAdapterRegistry();
  registry.registerAdapter(createOllamaAdapter(opts));
  registry.registerAdapter(createLmStudioAdapter(opts));
  registry.registerAdapter(createOpenRouterAdapter(opts));
  return registry;
}

module.exports = {
  createOllamaAdapter,
  createLmStudioAdapter,
  createOpenRouterAdapter,
  createLiveProviderAdapterRegistry
};
