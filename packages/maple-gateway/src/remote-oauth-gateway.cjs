'use strict';
// Local OAuth 2.1 Front-Door & MCP Reverse Proxy for Maple (Option B).
// Binds strictly to 127.0.0.1 behind a user-managed HTTPS tunnel (e.g. Cloudflare Tunnel).
// Authenticates remote AI web clients (e.g. Gemini Web) via OAuth 2.1 + PKCE S256 + RFC 8707
// and proxies ONLY /mcp to the existing local loopback Maple Hub using Maple's internal
// per-client Bearer credential. Never bypasses Maple's authorization engine or grant store.
const { execFile } = require('node:child_process');
const http = require('node:http');
const path = require('node:path');

const {
  buildProtectedResourceMetadata,
  buildAuthorizationServerMetadata,
  buildWwwAuthenticateHeader
} = require('./oauth-discovery.cjs');
const {
  ALLOWED_GOOGLE_REDIRECT_HOSTS,
  validatePublicUrl,
  validateDcrPayload,
  validateResourceIndicator,
  validateAuthorizeParams,
  extractClientAuth
} = require('./oauth-validation.cjs');
const {
  DEFAULT_MAX_SESSIONS,
  DEFAULT_IDLE_TTL_MS,
  createOAuthSessionManager
} = require('./oauth-session-manager.cjs');

const MAX_OAUTH_BODY_BYTES = 64 * 1024;
const MAX_MCP_BODY_BYTES = 1024 * 1024;
const PS = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

// Dedicated local Windows TopMost owner consent dialog for Remote OAuth Account Linking.
// Explicitly distinguishes account linking from individual tool-operation authorization.
const OAUTH_CONSENT_PS = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$text = [Console]::In.ReadToEnd()
if ([string]::IsNullOrWhiteSpace($text) -or $text.Length -ne [int]$env:MAPLE_OAUTH_LENGTH) { exit 3 }
$form = New-Object System.Windows.Forms.Form
$form.Text = 'Maple — Remote Account Linking Approval'
$form.Size = New-Object System.Drawing.Size(760,480)
$form.MinimumSize = New-Object System.Drawing.Size(600,380)
$form.StartPosition = 'CenterScreen'
$form.ShowInTaskbar = $true
$form.TopMost = $true
$details = New-Object System.Windows.Forms.RichTextBox
$details.ReadOnly = $true
$details.Multiline = $true
$details.WordWrap = $true
$details.DetectUrls = $false
$details.MaxLength = 16384
$details.ScrollBars = 'Vertical'
$details.Dock = 'Fill'
$details.Font = New-Object System.Drawing.Font('Segoe UI', 10)
$details.Text = $text
if ($details.Text.Replace([string][char]13,'') -cne $text.Replace([string][char]13,'')) { $form.Dispose(); exit 3 }
$buttons = New-Object System.Windows.Forms.FlowLayoutPanel
$buttons.Dock = 'Bottom'
$buttons.Height = 54
$buttons.FlowDirection = 'RightToLeft'
$deny = New-Object System.Windows.Forms.Button
$deny.Text = 'Deny'
$deny.Size = New-Object System.Drawing.Size(120,40)
$deny.DialogResult = 'Cancel'
$allow = New-Object System.Windows.Forms.Button
$allow.Text = 'Approve Account Link'
$allow.Size = New-Object System.Drawing.Size(210,40)
$allow.DialogResult = 'OK'
$buttons.Controls.Add($deny)
$buttons.Controls.Add($allow)
$form.Controls.Add($details)
$form.Controls.Add($buttons)
$form.AcceptButton = $deny
$form.CancelButton = $deny
$form.Add_Shown({$form.Activate();$form.BringToFront();$deny.Focus()})
$result = $form.ShowDialog()
$form.Dispose()
if ($result -eq [System.Windows.Forms.DialogResult]::OK) {[Console]::Out.Write('MAPLE_OAUTH_APPROVE')}
else {[Console]::Out.Write('MAPLE_OAUTH_DENY')}
`;
const OAUTH_CONSENT_ENCODED = Buffer.from(OAUTH_CONSENT_PS, 'utf16le').toString('base64');

function requestOAuthLinkApproval({ clientName, oauthClientId, mapleClientId, resource, scope, redirectUri }, { runner = execFile } = {}) {
  const lines = [
    'REMOTE ACCOUNT LINKING REQUEST (NOT a tool-execution grant)',
    '',
    `Requesting application: ${clientName} (${oauthClientId})`,
    `Mapped Maple identity: ${mapleClientId}`,
    `Requested MCP resource: ${resource}`,
    `Requested scope: ${scope}`,
    `OAuth callback: ${redirectUri}`,
    '',
    'Approving links this remote AI client to your local Maple identity.',
    'Default access is Tier A read-only. Individual Rank 2/3 operations still require separate Maple authorization.',
    'Deny is the default. You can revoke this client anytime via Maple CLI (--revoke).'
  ];
  const prompt = lines.join('\n');
  if (/[\0\x01-\x08\x0b-\x1f\x7f]/.test(prompt) || prompt.length > 8192) {
    return Promise.resolve({ status: 'BLOCKED', reason: 'invalid_consent_preview' });
  }
  return new Promise(resolve => {
    try {
      const child = runner(PS, ['-NoProfile', '-NonInteractive', '-Sta', '-EncodedCommand', OAUTH_CONSENT_ENCODED], {
        timeout: 30000,
        maxBuffer: 1024,
        encoding: 'utf8',
        windowsHide: false,
        shell: false,
        env: {
          SystemRoot: process.env.SystemRoot || 'C:\\Windows',
          WINDIR: process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows',
          TEMP: process.env.TEMP || 'C:\\Windows\\Temp',
          MAPLE_OAUTH_LENGTH: String(prompt.length)
        }
      }, (err, out) => {
        if (err?.killed === true) return resolve({ status: 'BLOCKED', reason: 'owner_consent_timed_out' });
        if (err || typeof out !== 'string') return resolve({ status: 'BLOCKED', reason: 'owner_consent_unavailable' });
        const token = out.trim();
        if (token === 'MAPLE_OAUTH_APPROVE') return resolve({ status: 'APPROVED' });
        if (token === 'MAPLE_OAUTH_DENY') return resolve({ status: 'DENIED', reason: 'owner_declined' });
        return resolve({ status: 'BLOCKED', reason: 'invalid_consent_receipt' });
      });
      if (!child?.stdin) return resolve({ status: 'BLOCKED', reason: 'owner_consent_unavailable' });
      child.stdin.on('error', () => resolve({ status: 'BLOCKED', reason: 'owner_consent_unavailable' }));
      child.stdin.end(prompt, 'utf8');
    } catch {
      resolve({ status: 'BLOCKED', reason: 'owner_consent_unavailable' });
    }
  });
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Pragma': 'no-cache',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders
  });
  res.end(body);
}

function readBoundedBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const fail = err => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    req.on('data', chunk => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        req.pause();
        const err = new Error('payload_too_large');
        err.code = 'PAYLOAD_TOO_LARGE';
        fail(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', fail);
  });
}

function createRateLimiter({ maxPerWindow = 60, windowMs = 60000, now = () => Date.now() } = {}) {
  const buckets = new Map();
  return function allow(key) {
    const ts = now();
    let arr = buckets.get(key);
    if (!arr) {
      arr = [];
      buckets.set(key, arr);
    }
    while (arr.length > 0 && ts - arr[0] > windowMs) arr.shift();
    if (arr.length >= maxPerWindow) return false;
    arr.push(ts);
    if (buckets.size > 256) buckets.clear();
    return true;
  };
}

function createRemoteOAuthGateway({
  publicUrl,
  hubUrl,
  mapleClientId = 'gemini-web',
  mapleInternalToken,
  oauthStore,
  tokenStore,
  auditLogger = null,
  host = '127.0.0.1',
  port = 0,
  allowedRedirectHosts = ALLOWED_GOOGLE_REDIRECT_HOSTS,
  approveConsent = requestOAuthLinkApproval,
  maxSessions = DEFAULT_MAX_SESSIONS,
  idleSessionTtlMs = DEFAULT_IDLE_TTL_MS,
  sweepIntervalMs = 2000,
  oauthRateLimitPerMin = 60,
  mcpRateLimitPerMin = 240,
  now = () => Date.now()
} = {}) {
  if (host !== '127.0.0.1') {
    throw new Error('loopback_only_binding_required');
  }
  const { issuer, resource: expectedResource } = validatePublicUrl(publicUrl);
  let hubUrlObj;
  try {
    hubUrlObj = new URL(hubUrl);
  } catch {
    throw new Error('invalid_hub_url');
  }
  if (hubUrlObj.protocol !== 'http:' || hubUrlObj.hostname !== '127.0.0.1' || hubUrlObj.pathname !== '/mcp') {
    throw new Error('hub_url_must_be_loopback_mcp');
  }
  if (typeof mapleInternalToken !== 'string' || !mapleInternalToken.trim()) {
    throw new Error('maple_internal_token_required');
  }
  if (!oauthStore || typeof oauthStore.validateAccessToken !== 'function') {
    throw new TypeError('oauth_store_required');
  }
  if (!tokenStore || typeof tokenStore.getActiveClient !== 'function') {
    throw new TypeError('token_store_required');
  }
  if (typeof approveConsent !== 'function') {
    throw new TypeError('approve_consent_required');
  }

  const internalAuthHeader = `Bearer ${mapleInternalToken.trim()}`;
  const hubPort = Number(hubUrlObj.port) || 80;
  const hubHostHeader = `127.0.0.1:${hubPort}`;
  const prmDoc = buildProtectedResourceMetadata(issuer);
  const asmDoc = buildAuthorizationServerMetadata(issuer);
  const wwwAuthDefault = buildWwwAuthenticateHeader(issuer);

  const allowOAuthRate = createRateLimiter({ maxPerWindow: oauthRateLimitPerMin, windowMs: 60000, now });
  const allowMcpRate = createRateLimiter({ maxPerWindow: mcpRateLimitPerMin, windowMs: 60000, now });

  let pendingConsentActive = false;
  let boundPort = port;
  let closed = false;

  function auditOAuth(event) {
    try {
      auditLogger?.recordOAuthEvent?.(event);
    } catch {}
  }

  function deleteUpstreamSession(sessionId) {
    return new Promise(resolve => {
      const req = http.request({
        hostname: '127.0.0.1',
        port: hubPort,
        path: '/mcp',
        method: 'DELETE',
        headers: {
          Host: hubHostHeader,
          Authorization: internalAuthHeader,
          'Mcp-Session-Id': sessionId
        },
        timeout: 3000
      }, res => {
        res.resume();
        res.on('end', () => resolve());
      });
      req.on('error', () => resolve());
      req.on('timeout', () => { try { req.destroy(); } catch {} resolve(); });
      req.end();
    });
  }

  const sessionManager = createOAuthSessionManager({
    maxSessions,
    idleTtlMs: idleSessionTtlMs,
    onDeleteUpstream: sid => deleteUpstreamSession(sid),
    onEvicted: info => {
      auditOAuth({
        eventType: 'oauth_session_evicted',
        oauthClientId: info.oauthClientId,
        mapleClientId: info.mapleClientId,
        familyId: info.familyId,
        sessionId: info.sessionId,
        decision: 'EVICTED',
        reason: info.reason
      });
    },
    now
  });

  function syncRevocationState() {
    const active = tokenStore.getActiveClient(mapleClientId);
    if (!active.ok) {
      const revStore = oauthStore.revokeByMapleClient(mapleClientId);
      const revSess = sessionManager.revokeByMapleClient(mapleClientId, 'maple_client_revoked');
      if (revStore.revokedCount > 0 || revSess > 0) {
        auditOAuth({
          eventType: 'oauth_client_revoked',
          mapleClientId,
          decision: 'REVOKED',
          reason: 'maple_client_inactive'
        });
      }
    }
    sessionManager.evictIdleSessions();
  }

  const sweepTimer = setInterval(() => {
    if (!closed) syncRevocationState();
  }, Math.max(100, Math.min(30000, sweepIntervalMs)));
  sweepTimer.unref();

  function forwardMcpPostOrDelete(req, res, { method, bodyBuf, tokenInfo }) {
    const incomingSid = typeof req.headers['mcp-session-id'] === 'string' ? req.headers['mcp-session-id'].trim() : '';
    const incomingProto = typeof req.headers['mcp-protocol-version'] === 'string' ? req.headers['mcp-protocol-version'].trim() : '';
    const isDelete = method === 'DELETE';

    let isInitialize = false;
    if (method === 'POST') {
      try {
        const parsed = JSON.parse(bodyBuf.toString('utf8'));
        isInitialize = parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.method === 'initialize';
      } catch {}
    }

    if (incomingSid) {
      const tracked = sessionManager.getSession(incomingSid);
      if (tracked && tracked.mapleClientId !== tokenInfo.mapleClientId) {
        sendJson(res, 403, { error: 'session_client_mismatch' });
        return;
      }
      if (!tracked && !isDelete) {
        sendJson(res, 404, {
          error: 'session_not_found',
          reason: sessionManager.wasEvicted(incomingSid) ? 'session_evicted' : 'unknown_session',
          reinitializeRequired: true,
          message: 'MCP session expired or terminated. Start a new session with initialize without Mcp-Session-Id.'
        });
        return;
      }
      if (!isDelete) {
        sessionManager.beginRequest(incomingSid);
      }
    } else if (isInitialize) {
      if (!sessionManager.ensureCapacity()) {
        sendJson(res, 503, { error: 'max_sessions_reached' });
        return;
      }
    }

    const upstreamHeaders = {
      Host: hubHostHeader,
      Authorization: internalAuthHeader,
      ...(req.headers['content-type'] ? { 'Content-Type': String(req.headers['content-type']) } : {}),
      ...(req.headers.accept ? { Accept: String(req.headers.accept) } : {}),
      ...(incomingSid ? { 'Mcp-Session-Id': incomingSid } : {}),
      ...(incomingProto ? { 'MCP-Protocol-Version': incomingProto } : {}),
      ...(bodyBuf ? { 'Content-Length': bodyBuf.length } : {})
    };

    const upReq = http.request({
      hostname: '127.0.0.1',
      port: hubPort,
      path: '/mcp',
      method,
      headers: upstreamHeaders
    }, upRes => {
      const chunks = [];
      upRes.on('data', c => chunks.push(c));
      upRes.on('end', () => {
        if (incomingSid && !isDelete) {
          sessionManager.endRequest(incomingSid);
        }
        const outSid = typeof upRes.headers['mcp-session-id'] === 'string' ? upRes.headers['mcp-session-id'].trim() : '';
        if (isInitialize && upRes.statusCode === 200 && outSid) {
          sessionManager.registerSession({
            sessionId: outSid,
            mapleClientId: tokenInfo.mapleClientId,
            oauthClientId: tokenInfo.oauthClientId,
            familyId: tokenInfo.familyId
          });
        }
        if (isDelete && incomingSid) {
          sessionManager.removeSession(incomingSid, 'client_deleted');
        }
        const respBuf = Buffer.concat(chunks);
        const respHeaders = {
          'Cache-Control': 'no-store',
          ...(upRes.headers['content-type'] ? { 'Content-Type': upRes.headers['content-type'] } : {}),
          ...(outSid ? { 'Mcp-Session-Id': outSid } : {}),
          ...(upRes.headers['mcp-protocol-version'] ? { 'MCP-Protocol-Version': upRes.headers['mcp-protocol-version'] } : {}),
          ...(upRes.statusCode !== 204 ? { 'Content-Length': respBuf.length } : {})
        };
        res.writeHead(upRes.statusCode || 502, respHeaders);
        res.end(upRes.statusCode === 204 ? undefined : respBuf);
      });
    });

    upReq.on('error', () => {
      if (incomingSid && !isDelete) sessionManager.endRequest(incomingSid);
      if (!res.headersSent) sendJson(res, 502, { error: 'upstream_hub_unavailable' });
    });

    if (bodyBuf && bodyBuf.length > 0) upReq.write(bodyBuf);
    upReq.end();
  }

  function forwardMcpSse(req, res, { tokenInfo }) {
    const incomingSid = typeof req.headers['mcp-session-id'] === 'string' ? req.headers['mcp-session-id'].trim() : '';
    const incomingProto = typeof req.headers['mcp-protocol-version'] === 'string' ? req.headers['mcp-protocol-version'].trim() : '';
    if (!incomingSid) {
      sendJson(res, 400, { error: 'missing_session_id' });
      return;
    }
    const tracked = sessionManager.getSession(incomingSid);
    if (tracked && tracked.mapleClientId !== tokenInfo.mapleClientId) {
      sendJson(res, 403, { error: 'session_client_mismatch' });
      return;
    }
    if (!tracked) {
      sendJson(res, 404, {
        error: 'session_not_found',
        reason: sessionManager.wasEvicted(incomingSid) ? 'session_evicted' : 'unknown_session',
        reinitializeRequired: true,
        message: 'MCP session expired or terminated. Start a new session with initialize without Mcp-Session-Id.'
      });
      return;
    }
    const upReq = http.request({
      hostname: '127.0.0.1',
      port: hubPort,
      path: '/mcp',
      method: 'GET',
      headers: {
        Host: hubHostHeader,
        Authorization: internalAuthHeader,
        Accept: String(req.headers.accept || 'text/event-stream'),
        'Mcp-Session-Id': incomingSid,
        ...(incomingProto ? { 'MCP-Protocol-Version': incomingProto } : {})
      }
    }, upRes => {
      if (upRes.statusCode !== 200) {
        const chunks = [];
        upRes.on('data', c => chunks.push(c));
        upRes.on('end', () => {
          const buf = Buffer.concat(chunks);
          res.writeHead(upRes.statusCode || 502, {
            'Content-Type': upRes.headers['content-type'] || 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            'Content-Length': buf.length
          });
          res.end(buf);
        });
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'Mcp-Session-Id': incomingSid,
        ...(upRes.headers['mcp-protocol-version'] ? { 'MCP-Protocol-Version': upRes.headers['mcp-protocol-version'] } : {})
      });
      sessionManager.attachSse(incomingSid, res);
      upRes.pipe(res);
      const cleanup = () => {
        sessionManager.detachSse(incomingSid, res);
        try { upReq.destroy(); } catch {}
      };
      req.on('close', cleanup);
      res.on('close', cleanup);
    });
    upReq.on('error', () => {
      if (!res.headersSent) sendJson(res, 502, { error: 'upstream_hub_unavailable' });
    });
    upReq.end();
  }

  async function handleRequest(req, res) {
    if (closed) {
      sendJson(res, 503, { error: 'oauth_gateway_shutting_down' });
      return;
    }

    let urlObj;
    try {
      urlObj = new URL(req.url || '/', issuer);
    } catch {
      sendJson(res, 400, { error: 'invalid_request_url' });
      return;
    }
    const p = urlObj.pathname;
    const method = req.method || 'GET';

    // 1. RFC 9728 Protected Resource Metadata
    if (p === '/.well-known/oauth-protected-resource' || p === '/.well-known/oauth-protected-resource/mcp') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return;
      }
      sendJson(res, 200, prmDoc);
      return;
    }

    // 2. RFC 8414 Authorization Server Metadata
    if (p === '/.well-known/oauth-authorization-server') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return;
      }
      sendJson(res, 200, asmDoc);
      return;
    }

    // 3. RFC 7591 Dynamic Client Registration
    if (p === '/register') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return;
      }
      if (!allowOAuthRate('register')) {
        sendJson(res, 429, { error: 'rate_limit_exceeded' });
        return;
      }
      let raw;
      try {
        raw = await readBoundedBody(req, MAX_OAUTH_BODY_BYTES);
      } catch (err) {
        sendJson(res, err?.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err?.code === 'PAYLOAD_TOO_LARGE' ? 'payload_too_large' : 'invalid_request' });
        return;
      }
      let body;
      try { body = JSON.parse(raw); } catch {
        sendJson(res, 400, { error: 'invalid_client_metadata' });
        return;
      }
      const checked = validateDcrPayload(body, { allowedRedirectHosts });
      if (!checked.ok) {
        auditOAuth({ eventType: 'oauth_dcr', mapleClientId, decision: 'DENIED', reason: checked.reason });
        sendJson(res, 400, { error: checked.error, error_description: checked.reason });
        return;
      }
      try {
        const created = oauthStore.registerClient(checked.metadata);
        auditOAuth({
          eventType: 'oauth_dcr',
          oauthClientId: created.client_id,
          mapleClientId,
          authMethod: created.token_endpoint_auth_method,
          decision: 'ALLOW',
          reason: 'dcr_registered'
        });
        sendJson(res, 201, created);
      } catch (err) {
        const isLimit = err?.message === 'oauth_registration_limit_reached';
        auditOAuth({ eventType: 'oauth_dcr', mapleClientId, decision: 'BLOCKED', reason: err?.message || 'dcr_failed' });
        sendJson(res, isLimit ? 429 : 500, { error: isLimit ? 'registration_limit_reached' : 'server_error' });
      }
      return;
    }

    // 4. Authorization Endpoint (PKCE S256 + RFC 8707 + Local Windows Owner Consent)
    if (p === '/oauth/authorize') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return;
      }
      if (!allowOAuthRate('authorize')) {
        sendJson(res, 429, { error: 'rate_limit_exceeded' });
        return;
      }
      const clientId = urlObj.searchParams.get('client_id') || '';
      const client = oauthStore.getClient(clientId);
      const checked = validateAuthorizeParams(urlObj.searchParams, {
        expectedResource,
        client,
        allowedRedirectHosts
      });
      if (!checked.ok) {
        auditOAuth({ eventType: 'oauth_authorize_denied', oauthClientId: clientId || null, mapleClientId, decision: 'DENIED', reason: checked.reason });
        if (checked.safeToRedirect && checked.redirectUri) {
          const redir = new URL(checked.redirectUri);
          redir.searchParams.set('error', 'invalid_request');
          redir.searchParams.set('error_description', checked.reason);
          if (checked.state) redir.searchParams.set('state', checked.state);
          res.writeHead(302, { Location: redir.toString(), 'Cache-Control': 'no-store' });
          res.end();
          return;
        }
        sendJson(res, 400, { error: 'invalid_request', error_description: checked.reason });
        return;
      }

      if (pendingConsentActive) {
        auditOAuth({ eventType: 'oauth_authorize_denied', oauthClientId: client.clientId, mapleClientId, decision: 'BLOCKED', reason: 'consent_already_pending' });
        sendJson(res, 429, { error: 'temporarily_unavailable', error_description: 'consent_already_pending' });
        return;
      }

      const activeBefore = tokenStore.getActiveClient(mapleClientId);
      if (!activeBefore.ok) {
        auditOAuth({ eventType: 'oauth_authorize_denied', oauthClientId: client.clientId, mapleClientId, decision: 'BLOCKED', reason: 'maple_client_not_active' });
        sendJson(res, 403, { error: 'access_denied', error_description: 'maple_client_not_active' });
        return;
      }

      auditOAuth({
        eventType: 'oauth_authorize_requested',
        oauthClientId: client.clientId,
        mapleClientId,
        mapleClientGeneration: activeBefore.generation,
        resource: checked.params.resource,
        decision: 'PENDING'
      });

      pendingConsentActive = true;
      let consent;
      try {
        consent = await approveConsent({
          clientName: client.clientName,
          oauthClientId: client.clientId,
          mapleClientId,
          resource: checked.params.resource,
          scope: checked.params.scope,
          redirectUri: checked.params.redirectUri
        });
      } catch {
        consent = { status: 'BLOCKED', reason: 'owner_consent_error' };
      } finally {
        pendingConsentActive = false;
      }

      const redir = new URL(checked.params.redirectUri);
      redir.searchParams.set('state', checked.params.state);

      if (consent?.status !== 'APPROVED') {
        auditOAuth({
          eventType: 'oauth_authorize_denied',
          oauthClientId: client.clientId,
          mapleClientId,
          mapleClientGeneration: activeBefore.generation,
          resource: checked.params.resource,
          decision: consent?.status === 'DENIED' ? 'DENIED' : 'BLOCKED',
          reason: consent?.reason || 'owner_declined'
        });
        redir.searchParams.set('error', 'access_denied');
        res.writeHead(302, { Location: redir.toString(), 'Cache-Control': 'no-store' });
        res.end();
        return;
      }

      const activeAfter = tokenStore.getActiveClient(mapleClientId);
      if (!activeAfter.ok || activeAfter.generation !== activeBefore.generation) {
        auditOAuth({
          eventType: 'oauth_authorize_denied',
          oauthClientId: client.clientId,
          mapleClientId,
          decision: 'BLOCKED',
          reason: 'maple_client_revoked_during_consent'
        });
        redir.searchParams.set('error', 'access_denied');
        res.writeHead(302, { Location: redir.toString(), 'Cache-Control': 'no-store' });
        res.end();
        return;
      }

      let code;
      try {
        code = oauthStore.issueAuthorizationCode({
          oauthClientId: client.clientId,
          mapleClientId,
          mapleClientGeneration: activeAfter.generation,
          redirectUri: checked.params.redirectUri,
          codeChallenge: checked.params.codeChallenge,
          resource: checked.params.resource,
          scope: checked.params.scope
        });
      } catch (err) {
        auditOAuth({ eventType: 'oauth_authorize_denied', oauthClientId: client.clientId, mapleClientId, decision: 'BLOCKED', reason: err?.message || 'code_issue_failed' });
        redir.searchParams.set('error', 'server_error');
        res.writeHead(302, { Location: redir.toString(), 'Cache-Control': 'no-store' });
        res.end();
        return;
      }

      auditOAuth({
        eventType: 'oauth_authorize_approved',
        oauthClientId: client.clientId,
        mapleClientId,
        mapleClientGeneration: activeAfter.generation,
        resource: checked.params.resource,
        decision: 'ALLOW'
      });
      redir.searchParams.set('code', code);
      res.writeHead(302, { Location: redir.toString(), 'Cache-Control': 'no-store' });
      res.end();
      return;
    }

    // 5. Token Endpoint (authorization_code + refresh_token)
    if (p === '/oauth/token') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return;
      }
      if (!allowOAuthRate('token')) {
        sendJson(res, 429, { error: 'rate_limit_exceeded' });
        return;
      }
      const ct = String(req.headers['content-type'] || '').toLowerCase();
      if (!ct.startsWith('application/x-www-form-urlencoded')) {
        sendJson(res, 400, { error: 'invalid_request', error_description: 'form_urlencoded_required' });
        return;
      }
      let raw;
      try {
        raw = await readBoundedBody(req, MAX_OAUTH_BODY_BYTES);
      } catch (err) {
        sendJson(res, err?.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: 'invalid_request' });
        return;
      }
      const form = new URLSearchParams(raw);
      const auth = extractClientAuth(req.headers, form);
      if (!auth.ok) {
        sendJson(res, 401, { error: 'invalid_client', error_description: auth.reason });
        return;
      }
      const verifiedClient = oauthStore.verifyClientCredentials(auth);
      if (!verifiedClient.ok) {
        auditOAuth({ eventType: 'oauth_token_revoked', oauthClientId: auth.clientId, mapleClientId, authMethod: auth.method, decision: 'DENIED', reason: verifiedClient.reason });
        sendJson(res, 401, { error: 'invalid_client' });
        return;
      }

      const resCheck = validateResourceIndicator(form.get('resource') || '', expectedResource);
      if (!resCheck.ok) {
        sendJson(res, 400, { error: 'invalid_target', error_description: resCheck.reason });
        return;
      }

      const grantType = form.get('grant_type') || '';
      if (grantType === 'authorization_code') {
        const active = tokenStore.getActiveClient(mapleClientId);
        if (!active.ok) {
          sendJson(res, 400, { error: 'invalid_grant', error_description: 'maple_client_not_active' });
          return;
        }
        const ex = oauthStore.exchangeAuthorizationCode({
          rawCode: form.get('code') || '',
          oauthClientId: verifiedClient.client.clientId,
          redirectUri: form.get('redirect_uri') || '',
          codeVerifier: form.get('code_verifier') || '',
          expectedResource
        });
        if (!ex.ok) {
          auditOAuth({ eventType: 'oauth_token_revoked', oauthClientId: verifiedClient.client.clientId, mapleClientId, authMethod: auth.method, decision: 'DENIED', reason: ex.reason });
          sendJson(res, 400, { error: 'invalid_grant' });
          return;
        }
        if (ex.mapleClientGeneration !== active.generation) {
          oauthStore.revokeTokenFamily(ex.familyId);
          sendJson(res, 400, { error: 'invalid_grant' });
          return;
        }
        auditOAuth({
          eventType: 'oauth_token_issued',
          oauthClientId: verifiedClient.client.clientId,
          mapleClientId: ex.mapleClientId,
          mapleClientGeneration: ex.mapleClientGeneration,
          familyId: ex.familyId,
          authMethod: auth.method,
          resource: expectedResource,
          decision: 'ALLOW'
        });
        sendJson(res, 200, {
          access_token: ex.accessToken,
          token_type: 'Bearer',
          expires_in: ex.expiresIn,
          refresh_token: ex.refreshToken,
          scope: ex.scope
        });
        return;
      }

      if (grantType === 'refresh_token') {
        const rot = oauthStore.rotateRefreshToken({
          rawRefreshToken: form.get('refresh_token') || '',
          oauthClientId: verifiedClient.client.clientId,
          expectedResource,
          getActiveMapleClient: id => tokenStore.getActiveClient(id)
        });
        if (!rot.ok) {
          if (rot.reason === 'refresh_token_reuse_detected' && rot.familyId) {
            sessionManager.revokeByFamily(rot.familyId, 'refresh_token_reuse_detected');
            auditOAuth({
              eventType: 'oauth_refresh_reuse_detected',
              oauthClientId: verifiedClient.client.clientId,
              mapleClientId: rot.mapleClientId || mapleClientId,
              familyId: rot.familyId,
              authMethod: auth.method,
              decision: 'REVOKED',
              reason: 'refresh_token_reuse_detected'
            });
          } else if (rot.familyId) {
            sessionManager.revokeByFamily(rot.familyId, rot.reason);
            auditOAuth({
              eventType: 'oauth_token_revoked',
              oauthClientId: verifiedClient.client.clientId,
              mapleClientId: rot.mapleClientId || mapleClientId,
              familyId: rot.familyId,
              authMethod: auth.method,
              decision: 'REVOKED',
              reason: rot.reason
            });
          }
          sendJson(res, 400, { error: 'invalid_grant' });
          return;
        }
        auditOAuth({
          eventType: 'oauth_token_refreshed',
          oauthClientId: verifiedClient.client.clientId,
          mapleClientId: rot.mapleClientId,
          mapleClientGeneration: rot.mapleClientGeneration,
          familyId: rot.familyId,
          authMethod: auth.method,
          resource: expectedResource,
          decision: 'ALLOW'
        });
        sendJson(res, 200, {
          access_token: rot.accessToken,
          token_type: 'Bearer',
          expires_in: rot.expiresIn,
          refresh_token: rot.refreshToken,
          scope: rot.scope
        });
        return;
      }

      sendJson(res, 400, { error: 'unsupported_grant_type' });
      return;
    }

    // 6. MCP Reverse Proxy (/mcp ONLY; never exposes /health or any other hub route)
    if (p === '/mcp') {
      if (!['HEAD', 'POST', 'GET', 'DELETE'].includes(method)) {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'HEAD, POST, GET, DELETE' });
        return;
      }
      if (!allowMcpRate('mcp')) {
        sendJson(res, 429, { error: 'rate_limit_exceeded' });
        return;
      }

      const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
      const rawToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      const tokenInfo = oauthStore.validateAccessToken({ rawAccessToken: rawToken, expectedResource });
      if (!tokenInfo.ok) {
        if (rawToken) {
          auditOAuth({
            eventType: 'oauth_token_rejected',
            mapleClientId,
            decision: 'DENIED',
            reason: tokenInfo.reason || 'invalid_access_token',
            resource: expectedResource
          });
        }
        const hdr = buildWwwAuthenticateHeader(issuer, { error: 'invalid_token' });
        if (method === 'HEAD') {
          res.writeHead(401, { 'WWW-Authenticate': hdr, 'Cache-Control': 'no-store' });
          res.end();
          return;
        }
        sendJson(res, 401, { error: 'unauthorized' }, { 'WWW-Authenticate': hdr });
        return;
      }

      // Live Maple client activity & generation check on EVERY authenticated /mcp request.
      const active = tokenStore.getActiveClient(tokenInfo.mapleClientId);
      if (!active.ok || active.generation !== tokenInfo.mapleClientGeneration) {
        oauthStore.revokeTokenFamily(tokenInfo.familyId);
        sessionManager.revokeByFamily(tokenInfo.familyId, 'maple_client_revoked_or_generation_mismatch');
        auditOAuth({
          eventType: 'oauth_token_revoked',
          oauthClientId: tokenInfo.oauthClientId,
          mapleClientId: tokenInfo.mapleClientId,
          mapleClientGeneration: active.ok ? active.generation : null,
          familyId: tokenInfo.familyId,
          decision: 'REVOKED',
          reason: active.ok ? 'client_generation_mismatch' : 'maple_client_not_active'
        });
        const hdr = buildWwwAuthenticateHeader(issuer, { error: 'invalid_token' });
        if (method === 'HEAD') {
          res.writeHead(401, { 'WWW-Authenticate': hdr, 'Cache-Control': 'no-store' });
          res.end();
          return;
        }
        sendJson(res, 401, { error: 'unauthorized' }, { 'WWW-Authenticate': hdr });
        return;
      }

      if (method === 'HEAD') {
        res.writeHead(200, { 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      if (method === 'GET') {
        forwardMcpSse(req, res, { tokenInfo });
        return;
      }
      if (method === 'DELETE') {
        forwardMcpPostOrDelete(req, res, { method: 'DELETE', bodyBuf: null, tokenInfo });
        return;
      }

      let rawBody;
      try {
        rawBody = await readBoundedBody(req, MAX_MCP_BODY_BYTES);
      } catch (err) {
        sendJson(res, err?.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err?.code === 'PAYLOAD_TOO_LARGE' ? 'payload_too_large' : 'request_read_failed' });
        return;
      }
      forwardMcpPostOrDelete(req, res, { method: 'POST', bodyBuf: Buffer.from(rawBody, 'utf8'), tokenInfo });
      return;
    }

    sendJson(res, 404, { error: 'not_found' });
  }

  const server = http.createServer((req, res) => {
    void handleRequest(req, res).catch(() => {
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'internal_oauth_gateway_error' });
      } else {
        try { res.end(); } catch {}
      }
    });
  });

  function listen() {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject);
        const addr = server.address();
        boundPort = typeof addr === 'object' && addr ? addr.port : port;
        resolve({ host: '127.0.0.1', port: boundPort, url: `http://127.0.0.1:${boundPort}`, publicUrl: issuer, resource: expectedResource });
      });
    });
  }

  async function close() {
    if (closed) return;
    closed = true;
    clearInterval(sweepTimer);
    sessionManager.closeAll();
    if (typeof server.closeAllConnections === 'function') {
      server.closeAllConnections();
    }
    await new Promise(resolve => server.close(() => resolve()));
  }

  return Object.freeze({
    listen,
    close,
    syncRevocationState,
    sessionManager,
    getAddress: () => ({ host: '127.0.0.1', port: boundPort, url: `http://127.0.0.1:${boundPort}`, publicUrl: issuer, resource: expectedResource }),
    wwwAuthDefault
  });
}

module.exports = {
  createRemoteOAuthGateway,
  requestOAuthLinkApproval,
  MAX_OAUTH_BODY_BYTES,
  MAX_MCP_BODY_BYTES
};
