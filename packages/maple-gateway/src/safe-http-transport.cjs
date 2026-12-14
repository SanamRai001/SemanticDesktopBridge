'use strict';
// Connection-level DNS-rebinding-safe HTTP/HTTPS transport for Maple AI providers.
// Phase 4.1B:
// - Uses Node.js built-in node:http / node:https with a custom socket-level `lookup`
//   callback so the resolved IP address is validated AT THE ACTUAL CONNECTION BOUNDARY
//   (no TOCTOU second DNS lookup between validation and TCP connect).
// - Preserves TLS SNI (`servername`) and certificate verification for HTTPS hosts.
// - Strictly rejects ALL 3xx redirects without following them (never forwards credentials).
// - Enforces response size bounds, request timeout, AbortSignal cancellation, and secret scrubbing.
const dns = require('node:dns');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const {
  isLoopbackHost,
  isBlockedPrivateOrMetadataIp,
  validateProviderEndpoint
} = require('./ai-provider-contract.cjs');
const { scrubSecrets } = require('./provider-credential-store.cjs');

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

function isAllowedResolvedIp(ip, { expectLoopback }) {
  const clean = String(ip || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!net.isIP(clean)) return { ok: false, reason: 'invalid_resolved_ip' };

  const loopback = isLoopbackHost(clean) || clean === '::ffff:127.0.0.1';
  if (expectLoopback) {
    return loopback
      ? { ok: true, reason: null }
      : { ok: false, reason: 'dns_rebinding_non_loopback_ip_blocked' };
  }

  // Remote endpoint: reject loopback AND all private/link-local/metadata/reserved IPs.
  if (loopback) {
    return { ok: false, reason: 'dns_rebinding_loopback_ip_blocked' };
  }
  if (isBlockedPrivateOrMetadataIp(clean)) {
    return { ok: false, reason: 'dns_rebinding_private_or_metadata_ip_blocked' };
  }
  return { ok: true, reason: null };
}

function createSafeLookup({ expectLoopback, dnsLookup = dns.lookup }) {
  return function safeLookup(hostname, options, callback) {
    const opts = typeof options === 'function' ? {} : (options || {});
    const cb = typeof options === 'function' ? options : callback;
    const wantAll = opts.all === true;

    // Direct IP literal: validate immediately without DNS lookup.
    if (net.isIP(hostname)) {
      const check = isAllowedResolvedIp(hostname, { expectLoopback });
      if (!check.ok) {
        const err = new Error(check.reason);
        err.code = check.reason;
        cb(err);
        return;
      }
      const family = net.isIPv6(hostname) ? 6 : 4;
      if (wantAll) {
        cb(null, [{ address: hostname, family }]);
      } else {
        cb(null, hostname, family);
      }
      return;
    }

    dnsLookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
      if (err) {
        cb(err);
        return;
      }
      const list = Array.isArray(addresses) ? addresses : (addresses ? [addresses] : []);
      if (list.length === 0) {
        const e = new Error('dns_resolution_empty');
        e.code = 'dns_resolution_empty';
        cb(e);
        return;
      }
      // Every resolved IP must be safe (prevents partial-poison / round-robin rebinding).
      for (const entry of list) {
        const check = isAllowedResolvedIp(entry.address, { expectLoopback });
        if (!check.ok) {
          const e = new Error(check.reason);
          e.code = check.reason;
          cb(e);
          return;
        }
      }
      if (wantAll) {
        cb(null, list.map(a => ({ address: a.address, family: a.family || (net.isIPv6(a.address) ? 6 : 4) })));
      } else {
        const first = list[0];
        cb(null, first.address, first.family || (net.isIPv6(first.address) ? 6 : 4));
      }
    });
  };
}

/**
 * Performs a safe, bounded HTTP/HTTPS JSON request pinned at the socket-connection
 * lookup layer. Rejects 3xx redirects, enforces timeouts and AbortSignal cancellation,
 * and scrubs secrets from any error message.
 */
function safeJsonRequest({
  kind,
  baseUrl,
  pathSuffix = '',
  method = 'GET',
  headers = {},
  body = null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,
  signal = null,
  secretsToScrub = [],
  dnsLookup = dns.lookup,
  httpModule = http,
  httpsModule = https
}) {
  const ep = validateProviderEndpoint(kind, baseUrl);
  if (!ep.ok) {
    return Promise.reject(Object.assign(new Error(ep.reason), { code: ep.reason }));
  }

  let urlObj;
  try {
    const cleanSuffix = String(pathSuffix || '').replace(/^\/+/, '');
    const joined = cleanSuffix ? `${ep.normalizedUrl}/${cleanSuffix}` : ep.normalizedUrl;
    urlObj = new URL(joined);
  } catch {
    return Promise.reject(Object.assign(new Error('invalid_request_url'), { code: 'invalid_request_url' }));
  }

  if (urlObj.username || urlObj.password) {
    return Promise.reject(Object.assign(new Error('credentials_in_url_forbidden'), { code: 'credentials_in_url_forbidden' }));
  }

  const expectLoopback = isLoopbackHost(urlObj.hostname);
  const isHttps = urlObj.protocol === 'https:';
  const transport = isHttps ? httpsModule : httpModule;
  const payload = body !== null && body !== undefined ? JSON.stringify(body) : null;

  const reqHeaders = {
    Accept: 'application/json',
    ...headers
  };
  if (payload !== null) {
    reqHeaders['Content-Type'] = reqHeaders['Content-Type'] || 'application/json';
    reqHeaders['Content-Length'] = Buffer.byteLength(payload);
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    let req = null;

    const finishErr = (code, rawMsg) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      const err = new Error(scrubSecrets(rawMsg || code, secretsToScrub));
      err.code = code;
      reject(err);
    };

    const finishOk = result => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      resolve(result);
    };

    const onAbort = () => {
      if (req) {
        try { req.destroy(); } catch {}
      }
      finishErr('request_cancelled', 'request_cancelled');
    };

    if (signal?.aborted) {
      finishErr('request_cancelled', 'request_cancelled');
      return;
    }
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const reqOptions = {
      protocol: urlObj.protocol,
      hostname: urlObj.hostname,
      port: urlObj.port ? Number(urlObj.port) : (isHttps ? 443 : 80),
      path: `${urlObj.pathname}${urlObj.search}`,
      method: method.toUpperCase(),
      headers: reqHeaders,
      agent: false,
      lookup: createSafeLookup({ expectLoopback, dnsLookup }),
      ...(isHttps ? { servername: urlObj.hostname, rejectUnauthorized: true } : {})
    };

    try {
      req = transport.request(reqOptions, res => {
        const status = res.statusCode || 0;
        // Never follow redirects — reject 3xx immediately so credentials cannot leak.
        if (status >= 300 && status < 400) {
          res.resume();
          try { req.destroy(); } catch {}
          finishErr('redirect_blocked', `redirect_blocked:${status}`);
          return;
        }

        const chunks = [];
        let total = 0;
        res.on('data', chunk => {
          total += chunk.length;
          if (total > maxResponseBytes) {
            res.destroy();
            try { req.destroy(); } catch {}
            finishErr('response_too_large', 'response_too_large');
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          if (text.trim()) {
            try { json = JSON.parse(text); } catch { json = null; }
          }
          finishOk({ status, headers: res.headers || {}, text, json });
        });
        res.on('error', err => {
          finishErr(err?.code || 'network_error', err?.message || 'network_error');
        });
      });
    } catch (err) {
      finishErr(err?.code || 'network_error', err?.message || 'network_error');
      return;
    }

    timer = setTimeout(() => {
      try { req.destroy(); } catch {}
      finishErr('timeout', 'request_timeout');
    }, Math.max(100, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));
    timer.unref?.();

    req.on('error', err => {
      const nestedCode = Array.isArray(err?.errors) && err.errors.length > 0 ? err.errors[0]?.code : null;
      const code = err?.code || nestedCode || 'network_error';
      if (code === 'ECONNREFUSED') {
        finishErr('connection_refused', 'connection_refused');
      } else if (/^dns_rebinding_|^invalid_resolved_ip|^dns_resolution_/.test(String(code))) {
        finishErr(code, code);
      } else if (code === 'ETIMEDOUT') {
        finishErr('timeout', 'request_timeout');
      } else {
        finishErr('network_error', err?.message || 'network_error');
      }
    });

    if (payload !== null) {
      req.write(payload);
    }
    req.end();
  });
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  DEFAULT_MAX_RESPONSE_BYTES,
  isAllowedResolvedIp,
  createSafeLookup,
  safeJsonRequest
};
