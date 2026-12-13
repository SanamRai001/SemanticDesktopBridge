#!/usr/bin/env node
'use strict';
// Maple authorization CLI — a terminal-facing peer of the Control Center.
//
// It talks ONLY to the loopback Control API (same session/CSRF model and the same
// policy evaluator as the UI). It never reads or edits grant storage directly and
// it never forges owner approval: grant creation requires an explicit --confirm
// (or an interactive yes on a TTY).

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

const DEFAULT_CONTROL_URL = 'http://127.0.0.1:47823';
const CONTROL_URL = process.env.MAPLE_CONTROL_URL || DEFAULT_CONTROL_URL;
const SESSION_PATH = '/api/v1/auth/session';
const SESSION_COOKIE_NAME = 'maple_ctl_sid';

function parseUrl(base) {
  const u = new URL(base);
  if (u.protocol !== 'http:' || !['127.0.0.1', 'localhost', '::1', '[::1]'].includes(u.hostname.toLowerCase())) {
    throw new Error('control_api_must_be_loopback');
  }
  return u;
}

function bootstrapToken() {
  const envToken = process.env.MAPLE_CONTROL_BOOTSTRAP_TOKEN;
  if (envToken && envToken.trim()) return envToken.trim();
  const configuredFile = process.env.MAPLE_CONTROL_BOOTSTRAP_FILE;
  const localAppData = process.env.LOCALAPPDATA;
  if (configuredFile && !path.isAbsolute(configuredFile)) return null;
  if (!configuredFile && (!localAppData || !path.isAbsolute(localAppData))) return null;
  const fileCandidate = configuredFile || path.join(localAppData, 'Maple', 'maple-control-bootstrap.token');
  try {
    const st = fs.lstatSync(fileCandidate);
    if (!st.isFile() || st.isSymbolicLink() || st.size > 4096) return null;
    const token = fs.readFileSync(fileCandidate, 'utf8').trim();
    return token || null;
  } catch {
    return null;
  }
}

function httpRequest(urlObj, { method = 'GET', pathname = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const bodyBuf = body === null ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
    const req = http.request({
      hostname: urlObj.hostname,
      port: urlObj.port || 80,
      path: pathname,
      method,
      headers: {
        Host: `${urlObj.hostname}:${urlObj.port || 80}`,
        ...(bodyBuf ? { 'Content-Type': 'application/json', 'Content-Length': bodyBuf.length } : {}),
        ...headers
      },
      timeout: 20000
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        let parsed = null;
        const text = Buffer.concat(chunks).toString('utf8');
        try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
        resolve({ statusCode: res.statusCode, headers: res.headers, body: parsed, raw: text });
      });
    });
    req.on('timeout', () => req.destroy(new Error('control_api_timeout')));
    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

class ControlClient {
  constructor() {
    this.url = parseUrl(CONTROL_URL);
    this.cookie = null;
    this.csrf = null;
  }

  async login() {
    const token = bootstrapToken();
    if (!token) {
      throw new Error('missing_bootstrap_token:Set MAPLE_CONTROL_BOOTSTRAP_TOKEN or ensure %LOCALAPPDATA%\\Maple\\maple-control-bootstrap.token exists.');
    }
    const res = await httpRequest(this.url, {
      method: 'POST',
      pathname: SESSION_PATH,
      body: { bootstrapToken: token }
    });
    if (res.statusCode !== 200 || !res.body || !res.body.csrfToken) {
      const err = new Error(`login_failed:${res.statusCode}`);
      err.status = res.statusCode;
      throw err;
    }
    const setCookie = res.headers['set-cookie'];
    const list = Array.isArray(setCookie) ? setCookie : [setCookie];
    for (const raw of list) {
      if (typeof raw !== 'string') continue;
      const m = raw.match(new RegExp(`^${SESSION_COOKIE_NAME}=([^;]+)`));
      if (m) { this.cookie = `${SESSION_COOKIE_NAME}=${m[1]}`; break; }
    }
    if (!this.cookie) throw new Error('login_failed:no_session_cookie');
    this.csrf = res.body.csrfToken;
  }

  async request(method, pathname, body) {
    const headers = {};
    if (this.cookie) headers.Cookie = this.cookie;
    if (['POST', 'PATCH', 'DELETE'].includes(method) && this.csrf) {
      headers['X-Maple-Csrf'] = this.csrf;
    }
    const res = await httpRequest(this.url, { method, pathname, headers, body });
    if (res.statusCode === 401) {
      // One retry: the session may have expired; re-login and retry once.
      await this.login();
      const headers2 = { Cookie: this.cookie, 'X-Maple-Csrf': this.csrf };
      const retry = await httpRequest(this.url, { method, pathname, headers: headers2, body });
      return retry;
    }
    return res;
  }
}

function formatDuration(ms) {
  if (ms == null) return '—';
  const h = Math.floor(ms / 3600000);
  const m = Math.round((ms % 3600000) / 60000);
  return h > 0 ? `${h}h${m > 0 ? ` ${m}m` : ''}` : `${m}m`;
}

function printHuman(command, res) {
  switch (command) {
    case 'status': {
      const data = res.body || {};
      console.log(`Control API: ${CONTROL_URL}`);
      console.log(`Dev writes (Tier B): ${data.httpDevWritesEnabled ? 'ENABLED' : 'read-only'} · Global epoch: ${data.globalEpoch ?? '—'}`);
      const grants = data.grants || [];
      if (grants.length === 0) {
        console.log('No active grants.');
      } else {
        console.log(`Active grants (${grants.length}):`);
        for (const g of grants) {
          const repo = g.target?.canonicalPath || '?';
          const branch = g.target?.branch || '?';
          console.log(`  - ${g.capability} · ${g.clientId} · ${repo}@${branch} · expires ${g.expiresAt || 'never'}`);
        }
      }
      break;
    }
    case 'clients': {
      const clients = res.body?.clients || [];
      for (const c of clients) {
        console.log(`${c.clientId} (${c.name}) gen=${c.generation} ${c.revokedAt ? 'REVOKED' : 'active'}`);
      }
      break;
    }
    case 'repos': {
      const repos = res.body?.repos || [];
      for (const r of repos) {
        console.log(`${r.id} — ${r.path} [${r.status}]`);
      }
      break;
    }
    case 'inspect': {
      const repo = res.body?.repo;
      if (!repo) { console.log('Repository not found.'); break; }
      console.log(`id: ${repo.id}`);
      console.log(`path: ${repo.path}`);
      console.log(`branch: ${repo.branch || '(none)'}`);
      console.log(`protected: ${repo.protectedBranch}`);
      console.log(`package scripts: ${(repo.packageScripts || []).map(p => `${p.cwd}(${p.availableScripts.join(',')})`).join(' ') || 'none'}`);
      console.log(`test files: ${(repo.nodeTests || []).map(t => t.relPath).join(', ') || 'none'}`);
      break;
    }
    case 'profiles': {
      const profiles = res.body?.profiles || [];
      for (const p of profiles) {
        const caps = p.grantCapabilities.length ? p.grantCapabilities.join(', ') : 'none (read-only)';
        console.log(`${p.id} — ${p.name}: ${caps}`);
      }
      break;
    }
    case 'explain': {
      const eff = res.body?.effective;
      if (!eff) { console.log('No decision returned.'); break; }
      console.log(`decision: ${eff.decision}`);
      console.log(`reason: ${eff.reason || '—'}`);
      for (const step of eff.trace || []) console.log(`  · ${step}`);
      break;
    }
    case 'grant-preview': {
      const data = res.body || {};
      console.log(`Preview for ${data.clientId} on ${data.canonicalPath} (${data.branch}) — ${data.profile?.name || 'profile'} (${formatDuration(data.ttlMs)})`);
      for (const w of data.warnings || []) console.log(`warning: ${w}`);
      if ((data.drafts || []).length === 0) {
        console.log('No development grant required for this profile.');
      }
      for (const d of data.drafts || []) {
        const c = d.constraints;
        const detail = c
          ? `[${(c.allowedTestOps || []).join(',')}]` +
            `${c.allowedNpmScripts ? ` script=${c.allowedNpmScripts.join(',')}` : ''}` +
            `${c.cwd ? ` cwd=${c.cwd}` : ''}` +
            `${c.testPath ? ` file=${c.testPath}` : ''}` +
            `${c.recipePinned ? ' pinned' : ''}`
          : '';
        console.log(`  ${d.capability} ${detail}`);
      }
      break;
    }
    default:
      console.log(JSON.stringify(res.body, null, 2));
  }
}

function parseArgv(argv) {
  const out = { _: [] };
  const set = (key, value) => {
    if (Object.hasOwn(out, key)) {
      if (!Array.isArray(out[key])) out[key] = [out[key]];
      out[key].push(value);
    } else {
      out[key] = value;
    }
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const key = eq >= 0 ? a.slice(2, eq) : a.slice(2);
      if (eq >= 0) {
        set(key, a.slice(eq + 1));
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        set(key, argv[++i]);
      } else {
        set(key, true);
      }
    } else {
      out._.push(a);
    }
  }
  return out;
}

async function interactiveConfirm(promptText) {
  if (!process.stdin.isTTY) return false;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise(resolve => rl.question(`${promptText} (yes/no) `, resolve));
  rl.close();
  return answer.trim().toLowerCase() === 'yes';
}

async function main() {
  const args = parseArgv(process.argv.slice(2));
  const command = args._[0];
  const jsonOut = Boolean(args.json);
  if (!command || ['help', '--help', '-h'].includes(command)) {
    console.log(`Usage: maple auth <command> [options]

Commands:
  status                      Show dev-writes state and active grants.
  clients                     List connected clients.
  repos                       List discovered repositories.
  inspect <repoId>            Inspect a repository (branch, protection, test discovery).
  profiles                    List authorization profiles.
  explain <tool> [--path P]   Explain an authorization decision for a tool.
  grant ...                   Preview/issue a development grant (see below).
  revoke --grant <id>         Revoke a grant.

Grant options:
  --client <id>   --repo <id>   --profile <read-only|development|custom>
  --cap <cap>     (repeat for custom)   --ttl-hours <1|4|8>
  --test-op <npm_script|node_test>  --script <name>  --cwd <dir>  --test-path <file>
  --preview       Preview only (no write).  --confirm  Actually issue the grant.

Security: grant issuance always requires your explicit --confirm (or an interactive yes).
`);
    process.exit(0);
  }

  const client = new ControlClient();
  await client.login();

  if (command === 'status') {
    const res = await client.request('GET', '/api/v1/security/grants');
    if (jsonOut) { console.log(JSON.stringify(res.body, null, 2)); return; }
    printHuman(command, res);
    return;
  }
  if (command === 'clients') {
    const res = await client.request('GET', '/api/v1/clients');
    if (jsonOut) { console.log(JSON.stringify(res.body, null, 2)); return; }
    printHuman(command, res);
    return;
  }
  if (command === 'repos') {
    const res = await client.request('GET', '/api/v1/security/repos');
    if (jsonOut) { console.log(JSON.stringify(res.body, null, 2)); return; }
    printHuman(command, res);
    return;
  }
  if (command === 'inspect') {
    const repoId = args._[1] || args.repo;
    if (!repoId) { console.error('inspect requires a repo id'); process.exit(2); }
    const res = await client.request('GET', `/api/v1/security/repos?repoId=${encodeURIComponent(repoId)}`);
    if (res.statusCode !== 200) {
      console.error(res.body?.error || `request_failed:${res.statusCode}`);
      process.exit(1);
    }
    if (jsonOut) { console.log(JSON.stringify(res.body, null, 2)); return; }
    printHuman(command, res);
    return;
  }
  if (command === 'profiles') {
    const res = await client.request('GET', '/api/v1/security/profiles');
    if (jsonOut) { console.log(JSON.stringify(res.body, null, 2)); return; }
    printHuman(command, res);
    return;
  }
  if (command === 'explain') {
    const tool = args._[1];
    if (!tool) { console.error('explain requires a tool name'); process.exit(2); }
    const payload = { tool };
    if (args.path) payload.path = args.path;
    const res = await client.request('POST', '/api/v1/security/effective', payload);
    if (jsonOut) { console.log(JSON.stringify(res.body, null, 2)); return; }
    printHuman(command, res);
    return;
  }
  if (command === 'grant') {
    const clientId = args.client;
    const repoId = args.repo;
    if (!clientId || !repoId) {
      console.error('grant requires --client and --repo');
      process.exit(2);
    }
    const profile = args.profile || 'development';
    const ttlHours = args['ttl-hours'] !== undefined ? Number(args['ttl-hours']) : 4;
    const payload = {
      clientId,
      repoId,
      profile,
      ttlMs: ttlHours * 3600 * 1000
    };
    if (profile === 'custom') {
      const caps = Array.isArray(args.cap) ? args.cap : (args.cap ? [args.cap] : []);
      if (caps.length === 0) { console.error('custom profile requires at least one --cap'); process.exit(2); }
      payload.capabilities = caps;
    }
    if (args['test-op']) {
      payload.testOp = args['test-op'];
      if (payload.testOp === 'npm_script') {
        payload.script = args.script || 'test';
        payload.cwd = args.cwd || '.';
      } else {
        payload.testPath = args['test-path'] || '';
      }
    }
    const isPreview = Boolean(args.preview);
    const previewRes = await client.request('POST', '/api/v1/security/grants/preview', payload);
    if (previewRes.statusCode !== 200) {
      const b = previewRes.body || {};
      console.error(`preview_rejected:${b.error || previewRes.statusCode}${b.guidance ? ` — ${b.guidance}` : ''}`);
      process.exit(1);
    }
    if (jsonOut) {
      if (isPreview) { console.log(JSON.stringify(previewRes.body, null, 2)); }
    } else {
      printHuman('grant-preview', previewRes);
    }
    if (isPreview) return;

    const drafts = previewRes.body?.drafts || [];
    if (drafts.length === 0) {
      if (jsonOut) { console.log(JSON.stringify({ ok: true, grants: [], refreshed: false, warnings: previewRes.body?.warnings || [] }, null, 2)); }
      else { console.log('Read-only profile: no grant required.'); }
      return;
    }
    const confirmed = args.confirm === true || (typeof args.confirm === 'string' && args.confirm.toLowerCase() === 'true');
    if (!confirmed) {
      const ok = await interactiveConfirm(`Approve ${drafts.map(d => d.capability).join(', ')} for ${clientId} on ${repoId}?`);
      if (!ok) { console.error('grant_cancelled:no_confirmation'); process.exit(1); }
    }
    const createPayload = { ...payload, expectedBranch: previewRes.body.branch, expectedCanonicalPath: previewRes.body.canonicalPath, expectedPreviewFingerprint: previewRes.body.previewFingerprint };
    const createRes = await client.request('POST', '/api/v1/security/grants', createPayload);
    if (createRes.statusCode !== 200 && createRes.statusCode !== 201) {
      const b = createRes.body || {};
      console.error(`grant_failed:${b.error || createRes.statusCode}${b.guidance ? ` — ${b.guidance}` : ''}`);
      process.exit(1);
    }
    if (jsonOut) { console.log(JSON.stringify(createRes.body, null, 2)); }
    else {
      const grants = createRes.body?.grants || [];
      for (const g of grants) {
        console.log(`granted: ${g.capability} · ${g.clientId} · expires ${g.expiresAt}`);
      }
      if (createRes.body?.refreshed) console.log('(existing identical grant refreshed)');
    }
    return;
  }
  if (command === 'revoke') {
    const grantId = args.grant;
    if (!grantId) { console.error('revoke requires --grant <id>'); process.exit(2); }
    const confirmed = args.confirm === true || (typeof args.confirm === 'string' && args.confirm.toLowerCase() === 'true');
    if (!confirmed) {
      const ok = await interactiveConfirm(`Revoke grant ${grantId}?`);
      if (!ok) { console.error('revoke_cancelled:no_confirmation'); process.exit(1); }
    }
    const res = await client.request('DELETE', `/api/v1/security/grants/${encodeURIComponent(grantId)}`);
    if (res.statusCode !== 200) {
      console.error(res.body?.error || `revoke_failed:${res.statusCode}`);
      process.exit(1);
    }
    if (jsonOut) { console.log(JSON.stringify(res.body, null, 2)); }
    else { console.log(`revoked: ${res.body?.status || 'REVOKED'}`); }
    return;
  }

  console.error(`unknown_command:${command}`);
  process.exit(2);
}

main().catch(err => {
  console.error(err?.message || 'cli_error');
  process.exit(1);
});
