#!/usr/bin/env node
'use strict';
// Unified Maple CLI — full terminal control over Maple's Control API & Supervisor Lifecycle API.
// Zero external dependencies. Loopback-only. Supports --json, --preview/--dry-run, and --confirm.
const {
  EXIT,
  createControlClient,
  createLifecycleClient,
  parseArgv,
  flagString,
  flagList,
  flagBool,
  formatTable,
  ensureConfirmed
} = require('./lib/maple-cli-client.cjs');

const HELP_TEXT = `Maple Unified CLI

Usage:
  maple <domain> <command> [args] [options]

Global options:
  --url <http://127.0.0.1:47823>   Control API loopback URL
  --bootstrap-file <path>          Control API bootstrap token file
  --lifecycle-url <url>            Supervisor lifecycle loopback URL
  --json                           Emit structured JSON output
  --preview, --dry-run             Inspect planned change without mutating
  --confirm, --yes                 Explicitly confirm mutating actions

Domains:
  status | runtime                 Live Hub, runtime registry, and code freshness
  doctor [--qualify]               Full local health diagnostics (and qualification scorecard)
  lifecycle <status|start|stop|restart|full-restart|shutdown>
  auth <status|profiles|explain|preview|grant|revoke|revoke-all|rotate-bootstrap>
  permissions <folders|blocks|features|autonomy> <subcommand>
  workspace-grants <list|mint|revoke>
  repos <list|find|browse|select>
  git <status|diff|stage|commit|push-review>
  clients <list|provision|revoke|formats|config>
  mcp <status|inbound|outbound> ...
  tunnel <status|set>
  config <show|runtime|ai|secrets|workspaces>
  providers <list|add|update|remove|test|models|budget>
  tasks <list|create|show|events|input|cancel|resume|reconcile>
  jobs <list|status|output|cancel>
  services <list|output|stop>
  receipts <list|show|reconcile>
  prefs <list|set|forget>
  skills <list|show|save|from-task|history|delete>
  agent <status|sessions|show|ask|approve|deny|delete>
  tools <list|run>
  browser <status|action>
  desktop <status|action>
  audit <list|tail>
`;

function emit(io, flags, data, humanFormatter) {
  if (flagBool(flags, 'json')) {
    io.stdout.write(JSON.stringify(data, null, 2) + '\n');
  } else {
    io.stdout.write(String(humanFormatter ? humanFormatter(data) : JSON.stringify(data, null, 2)) + '\n');
  }
}

function reqFlag(flags, name, usageHint) {
  const val = flagString(flags, name);
  if (!val) {
    throw Object.assign(new Error(`Missing required option --${name}${usageHint ? ` (${usageHint})` : ''}`), { exitCode: EXIT.USAGE });
  }
  return val;
}

async function handleStatusOrRuntime(client, flags, io) {
  const [runtime, adapters] = await Promise.all([
    client.request('GET', '/api/v1/runtime'),
    client.request('GET', '/api/v1/adapters').catch(() => ({ adapters: [] }))
  ]);
  emit(io, flags, { runtime, adapters }, () => {
    const lines = [
      `Hub PID: ${runtime.hub?.pid ?? '-'} · Uptime: ${Math.round((runtime.hub?.uptimeMs || 0) / 1000)}s`,
      `Registry: ${runtime.registry?.status ?? 'unknown'} · Code freshness: ${runtime.codeFreshness?.status ?? 'unknown'}`,
      `Task dispatcher: ${runtime.agentDispatcherAvailable ? 'available' : 'unavailable'}`,
      '',
      'Adapters:',
      formatTable(
        [
          { label: 'ID', get: a => a.id },
          { label: 'STATUS', get: a => a.status },
          { label: 'DETAIL', get: a => a.detail }
        ],
        adapters.adapters || []
      )
    ];
    return lines.join('\n');
  });
}

async function handleDoctor(client, flags, io) {
  const [runtime, adapters, autonomy, folders, blocks, grants, clients, providers, outbound, config] = await Promise.all([
    client.request('GET', '/api/v1/runtime'),
    client.request('GET', '/api/v1/adapters').catch(() => ({ adapters: [] })),
    client.request('GET', '/api/v1/security/autonomy'),
    client.request('GET', '/api/v1/security/folders'),
    client.request('GET', '/api/v1/security/blocks'),
    client.request('GET', '/api/v1/security/grants'),
    client.request('GET', '/api/v1/clients'),
    client.request('GET', '/api/v1/providers').catch(() => ({ providers: [] })),
    client.request('GET', '/api/v1/mcp/outbound/status').catch(() => ({ servers: [] })),
    client.request('GET', '/api/v1/config').catch(() => ({ config: null }))
  ]);

  const activeGrants = (grants.grants || []).filter(g => !g.revokedAt);
  const activeClients = (clients.clients || []).filter(c => !c.revokedAt);
  const enabledProviders = (providers.providers || []).filter(p => p.enabled);
  const connectedMcp = (outbound.servers || []).filter(s => s.status === 'connected');
  const checks = [
    { area: 'Hub Registry', status: runtime.registry?.status || 'unknown', detail: `PID ${runtime.hub?.pid ?? '-'}, code=${runtime.codeFreshness?.status || 'unknown'}` },
    { area: 'Autonomy & Policy', status: 'ok', detail: `profile=${autonomy.autonomy?.globalDefault || 'unknown'}, folders=${(folders.folders || []).length}, blocks=${(blocks.blocks || []).length}` },
    { area: 'Clients & Grants', status: 'ok', detail: `${activeClients.length} active clients, ${activeGrants.length} active grants` },
    { area: 'AI Providers', status: enabledProviders.length > 0 ? 'ok' : 'warn', detail: `${enabledProviders.length} enabled / ${(providers.providers || []).length} total` },
    { area: 'Outbound MCP', status: 'ok', detail: `${connectedMcp.length}/${(outbound.servers || []).length} connected` },
    { area: 'Config Store', status: config.config ? 'ok' : 'warn', detail: config.config ? `v${config.config.storeVersion}` : 'unavailable' }
  ];
  for (const a of adapters.adapters || []) {
    checks.push({ area: `Adapter:${a.id}`, status: a.status, detail: a.detail });
  }
  let qualification = null;
  if (flagBool(flags, 'qualify')) {
    const qRes = await client.request('POST', '/api/v1/qualification/run', {}).catch(() => null);
    qualification = qRes?.qualification || null;
    if (qualification) {
      for (const g of qualification.gates || []) {
        checks.push({ area: `Gate:${g.id}`, status: g.status, detail: g.detail });
      }
    }
  }
  const report = { ok: true, checks, runtime, adapters: adapters.adapters || [], ...(qualification ? { qualification } : {}) };
  emit(io, flags, report, () => formatTable(
    [
      { label: 'CHECK', get: c => c.area },
      { label: 'STATUS', get: c => c.status },
      { label: 'DETAIL', get: c => c.detail }
    ],
    checks
  ));
}

async function handleLifecycle(sub, flags, io) {
  const lc = createLifecycleClient({
    url: flagString(flags, 'lifecycle-url'),
    tokenFile: flagString(flags, 'supervisor-token-file')
  });
  const action = sub || 'status';
  if (action === 'status') {
    const res = await lc.request('GET', '/lifecycle/status');
    emit(io, flags, res, () => `Supervisor state: ${res.state || res.status || 'running'} · Hub: ${res.hub?.status || 'unknown'}`);
    return;
  }
  const routeMap = {
    start: '/lifecycle/start',
    stop: '/lifecycle/stop',
    restart: '/lifecycle/restart',
    'full-restart': '/lifecycle/full-restart',
    shutdown: '/lifecycle/shutdown'
  };
  const route = routeMap[action];
  if (!route) throw Object.assign(new Error(`Unknown lifecycle action: ${action}`), { exitCode: EXIT.USAGE });
  if (flagBool(flags, 'preview', 'dry-run')) {
    emit(io, flags, { preview: true, action, endpoint: route }, () => `[preview] POST ${route}`);
    return;
  }
  if (['stop', 'shutdown', 'full-restart'].includes(action)) {
    await ensureConfirmed(`Execute supervisor lifecycle '${action}'`, flags, io);
  }
  const res = await lc.request('POST', route, {});
  emit(io, flags, res, () => `Lifecycle '${action}': ${res.status || (res.ok ? 'OK' : 'FAILED')}`);
}

async function handleAuth(client, args, flags, io) {
  const sub = args[0] || 'status';
  if (sub === 'status') {
    const [autonomy, grants] = await Promise.all([
      client.request('GET', '/api/v1/security/autonomy'),
      client.request('GET', '/api/v1/security/grants')
    ]);
    emit(io, flags, { autonomy: autonomy.autonomy, policyVersion: autonomy.policyVersion, grants: grants.grants }, () => {
      const active = (grants.grants || []).filter(g => !g.revokedAt);
      return [
        `Autonomy profile: ${autonomy.autonomy?.globalDefault} · Policy v${autonomy.policyVersion}`,
        `Active grants: ${active.length} (total ${grants.grants?.length || 0})`,
        '',
        formatTable(
          [
            { label: 'GRANT ID', get: g => g.grantId },
            { label: 'CLIENT', get: g => g.clientId },
            { label: 'CAPABILITY', get: g => g.capability },
            { label: 'LIFETIME', get: g => g.lifetime || g.scope || '-' },
            { label: 'TARGET', get: g => g.target?.path || '-' }
          ],
          active
        )
      ].join('\n');
    });
    return;
  }

  if (sub === 'profiles') {
    const res = await client.request('GET', '/api/v1/security/profiles');
    emit(io, flags, res, () => formatTable(
      [
        { label: 'PROFILE', get: p => p.id },
        { label: 'LABEL', get: p => p.name || p.id },
        { label: 'CAPABILITIES', get: p => (p.grantCapabilities || []).join(', ') || 'read-only' }
      ],
      res.profiles || []
    ));
    return;
  }

  if (sub === 'explain') {
    const payload = {
      tool: flagString(flags, 'tool', ''),
      path: flagString(flags, 'path'),
      capability: flagString(flags, 'capability'),
      command: flagString(flags, 'command'),
      app: flagString(flags, 'app'),
      domain: flagString(flags, 'domain')
    };
    for (const k of Object.keys(payload)) {
      if (payload[k] === null) delete payload[k];
    }
    const res = await client.request('POST', '/api/v1/security/effective', payload);
    const eff = res.effective || res;
    emit(io, flags, res, () => `Decision: ${eff.decision || 'UNKNOWN'} · Reason: ${eff.reason || '-'}`);
    return;
  }

  if (sub === 'preview' || sub === 'grant') {
    const clientId = reqFlag(flags, 'client', 'active Maple client ID');
    const repoId = reqFlag(flags, 'repo', 'discovered repo ID');
    const profile = flagString(flags, 'profile');
    const capabilities = flagList(flags, 'capability');
    const lifetime = flagString(flags, 'lifetime', 'temporary');
    const ttlMinutes = Number.parseInt(flagString(flags, 'ttl', '240'), 10);
    const body = {
      clientId,
      repoId,
      ...(profile ? { profile } : {}),
      ...(capabilities.length > 0 ? { capabilities } : {}),
      lifetime,
      ...(lifetime === 'temporary' ? { ttlMs: ttlMinutes * 60 * 1000 } : {})
    };
    const preview = await client.request('POST', '/api/v1/security/grants/preview', body);
    if (sub === 'preview' || flagBool(flags, 'preview', 'dry-run')) {
      emit(io, flags, preview, () => [
        `Preview for ${clientId} on ${preview.repoId || repoId} (${preview.canonicalPath || '-'})`,
        `Capabilities: ${(preview.capabilities || []).join(', ')}`,
        `Blockers: ${(preview.blockers || []).length} · Warnings: ${(preview.warnings || []).length}`
      ].join('\n'));
      return;
    }
    await ensureConfirmed(`Issue ${lifetime} grant for ${clientId} on ${repoId}`, flags, io);
    const issued = await client.request('POST', '/api/v1/security/grants', {
      ...body,
      ...(preview.previewFingerprint ? { expectedPreviewFingerprint: preview.previewFingerprint } : {})
    });
    emit(io, flags, issued, () => `Issued ${(issued.grants || []).length || 1} grant(s) for ${clientId}.`);
    return;
  }

  if (sub === 'revoke') {
    const grantId = args[1] || reqFlag(flags, 'grant', 'grant ID');
    if (flagBool(flags, 'preview', 'dry-run')) {
      emit(io, flags, { preview: true, action: 'revoke', grantId }, () => `[preview] Revoke grant ${grantId}`);
      return;
    }
    await ensureConfirmed(`Revoke grant ${grantId}`, flags, io);
    const res = await client.request('DELETE', `/api/v1/security/grants/${encodeURIComponent(grantId)}`);
    emit(io, flags, res, () => `Revoked grant ${grantId}.`);
    return;
  }

  if (sub === 'revoke-all') {
    if (flagBool(flags, 'preview', 'dry-run')) {
      emit(io, flags, { preview: true, action: 'revoke-all' }, () => '[preview] Global emergency revoke of all grants');
      return;
    }
    await ensureConfirmed('Emergency revoke ALL active grants globally', flags, io);
    const res = await client.request('POST', '/api/v1/security/grants/revoke-all', {});
    emit(io, flags, res, () => `Emergency revocation completed (status=${res.status ?? 'REVOKED'}).`);
    return;
  }

  if (sub === 'rotate-bootstrap') {
    const revokeSessions = flagBool(flags, 'revoke-sessions');
    if (flagBool(flags, 'preview', 'dry-run')) {
      emit(io, flags, { preview: true, action: 'rotate-bootstrap', revokeSessions }, () => `[preview] Rotate Control API bootstrap token (revokeSessions=${revokeSessions})`);
      return;
    }
    await ensureConfirmed(`Rotate Control API bootstrap token${revokeSessions ? ' and revoke all sessions' : ''}`, flags, io);
    const res = await client.request('POST', '/api/v1/auth/rotate-bootstrap', { revokeSessions });
    emit(io, flags, res, () => `Bootstrap token rotated at ${new Date(res.rotatedAt).toISOString()} (sessionsRevoked=${res.sessionsRevoked}).`);
    return;
  }

  throw Object.assign(new Error(`Unknown auth subcommand: ${sub}`), { exitCode: EXIT.USAGE });
}

async function handlePermissions(client, args, flags, io) {
  const domain = args[0];
  const action = args[1] || 'list';

  if (domain === 'folders') {
    if (action === 'list') {
      const res = await client.request('GET', '/api/v1/security/folders');
      const folders = res.folders || [];
      emit(io, flags, res, () => formatTable(
        [
          { label: 'ID', get: f => f.id },
          { label: 'PATH', get: f => f.path },
          { label: 'READ', get: f => f.capabilities?.read },
          { label: 'WRITE', get: f => f.capabilities?.write },
          { label: 'DELETE', get: f => f.capabilities?.delete },
          { label: 'EXEC', get: f => f.capabilities?.execute }
        ],
        folders
      ));
      return;
    }
    if (action === 'add') {
      const folderPath = reqFlag(flags, 'path', 'folder path');
      const capabilities = {
        read: flagString(flags, 'read', 'allow'),
        list: flagString(flags, 'list', 'allow'),
        write: flagString(flags, 'write', 'ask'),
        create: flagString(flags, 'create', 'ask'),
        delete: flagString(flags, 'delete', 'deny'),
        execute: flagString(flags, 'execute', 'deny')
      };
      const payload = {
        path: folderPath,
        capabilities,
        inherit: !flagBool(flags, 'no-inherit'),
        note: flagString(flags, 'note'),
        confirmRelaxation: flagBool(flags, 'confirm', 'yes')
      };
      if (flagBool(flags, 'preview', 'dry-run')) {
        emit(io, flags, { preview: true, payload }, () => `[preview] Add folder rule for ${folderPath}`);
        return;
      }
      await ensureConfirmed(`Add folder permission rule for ${folderPath}`, flags, io);
      payload.confirmRelaxation = true;
      const res = await client.request('POST', '/api/v1/security/folders', payload);
      emit(io, flags, res, () => `Folder rule saved for ${folderPath} (${res.rule?.id || 'ok'}).`);
      return;
    }
    if (action === 'revoke' || action === 'remove') {
      const folderId = args[2] || reqFlag(flags, 'id', 'folder rule ID');
      if (flagBool(flags, 'preview', 'dry-run')) {
        emit(io, flags, { preview: true, action: 'delete_folder', folderId }, () => `[preview] Remove folder rule ${folderId}`);
        return;
      }
      await ensureConfirmed(`Remove folder rule ${folderId}`, flags, io);
      const res = await client.request('DELETE', `/api/v1/security/folders/${encodeURIComponent(folderId)}`);
      emit(io, flags, res, () => `Removed folder rule ${folderId}.`);
      return;
    }
  }

  if (domain === 'blocks') {
    if (action === 'list') {
      const res = await client.request('GET', '/api/v1/security/blocks');
      const blocks = res.blocks || [];
      emit(io, flags, res, () => formatTable(
        [
          { label: 'ID', get: b => b.id },
          { label: 'KIND', get: b => b.kind },
          { label: 'PATTERN', get: b => b.pattern },
          { label: 'REASON', get: b => b.reason || '-' }
        ],
        blocks
      ));
      return;
    }
    if (action === 'add') {
      const kind = reqFlag(flags, 'kind', 'path|app|domain|tool|command');
      const pattern = flagString(flags, 'pattern') || reqFlag(flags, 'target', 'pattern to block');
      const reason = flagString(flags, 'reason', 'Owner block via CLI');
      const payload = { kind, pattern, reason };
      if (flagBool(flags, 'preview', 'dry-run')) {
        emit(io, flags, { preview: true, payload }, () => `[preview] Add ${kind} block: ${pattern}`);
        return;
      }
      await ensureConfirmed(`Add ${kind} block for '${pattern}'`, flags, io);
      const res = await client.request('POST', '/api/v1/security/blocks', payload);
      emit(io, flags, res, () => `Added ${kind} block for '${pattern}' (${res.block?.id || 'ok'}).`);
      return;
    }
    if (action === 'remove' || action === 'delete') {
      const blockId = args[2] || reqFlag(flags, 'id', 'block ID');
      if (flagBool(flags, 'preview', 'dry-run')) {
        emit(io, flags, { preview: true, action: 'remove_block', blockId }, () => `[preview] Remove block ${blockId}`);
        return;
      }
      await ensureConfirmed(`Remove block rule ${blockId}`, flags, io);
      const res = await client.request('DELETE', `/api/v1/security/blocks/${encodeURIComponent(blockId)}`, { confirmRelaxation: true });
      emit(io, flags, res, () => `Removed block ${blockId}.`);
      return;
    }
  }

  if (domain === 'features') {
    if (action === 'list') {
      const res = await client.request('GET', '/api/v1/security/features');
      const entries = Object.entries(res.features || {}).map(([name, state]) => ({ name, state }));
      emit(io, flags, res, () => formatTable(
        [
          { label: 'FEATURE', get: e => e.name },
          { label: 'STATE', get: e => e.state }
        ],
        entries
      ));
      return;
    }
    if (action === 'set') {
      const feature = args[2] || reqFlag(flags, 'feature', 'feature name');
      const state = args[3] || reqFlag(flags, 'state', 'disabled|ask_only|enabled');
      const payload = { state };
      if (flagBool(flags, 'preview', 'dry-run')) {
        emit(io, flags, { preview: true, feature, state }, () => `[preview] Set feature ${feature} -> ${state}`);
        return;
      }
      await ensureConfirmed(`Set feature '${feature}' to '${state}'`, flags, io);
      const res = await client.request('PATCH', `/api/v1/security/features/${encodeURIComponent(feature)}`, payload);
      emit(io, flags, res, () => `Feature '${feature}' updated to '${state}'.`);
      return;
    }
  }

  if (domain === 'autonomy') {
    if (action === 'get' || action === 'list') {
      const res = await client.request('GET', '/api/v1/security/autonomy');
      emit(io, flags, res, () => `Autonomy profile: ${res.autonomy?.globalDefault} (strictFolderDefaultDeny=${res.strictFolderDefaultDeny})`);
      return;
    }
    if (action === 'set') {
      const profile = args[2] || reqFlag(flags, 'profile', 'strict|balanced|maximum');
      const payload = { globalDefault: profile, confirmRelaxation: true };
      if (flagBool(flags, 'preview', 'dry-run')) {
        emit(io, flags, { preview: true, profile }, () => `[preview] Set autonomy profile -> ${profile}`);
        return;
      }
      await ensureConfirmed(`Set autonomy profile to '${profile}'`, flags, io);
      const res = await client.request('PATCH', '/api/v1/security/autonomy', payload);
      emit(io, flags, res, () => `Autonomy profile set to '${profile}'.`);
      return;
    }
  }

  throw Object.assign(new Error(`Unknown permissions command: ${args.join(' ')}`), { exitCode: EXIT.USAGE });
}

async function handleWorkspaceGrants(client, args, flags, io) {
  const sub = args[0] || 'list';
  if (sub === 'list') {
    const res = await client.request('GET', '/api/v1/security/workspace-grants');
    emit(io, flags, res, () => formatTable(
      [
        { label: 'CLIENT', get: g => g.clientId || '-' },
        { label: 'RANK', get: g => g.rank },
        { label: 'REPO', get: g => g.repository || '-' },
        { label: 'STATUS', get: g => g.status }
      ],
      res.grants || []
    ));
    return;
  }
  if (sub === 'mint') {
    const clientId = reqFlag(flags, 'client');
    const repoId = reqFlag(flags, 'repo');
    const payload = { clientId, repoId };
    if (flagBool(flags, 'preview', 'dry-run')) {
      emit(io, flags, { preview: true, payload }, () => `[preview] Mint workspace grant for ${clientId} on ${repoId}`);
      return;
    }
    await ensureConfirmed(`Mint workspace grant for ${clientId} on ${repoId}`, flags, io);
    const res = await client.request('POST', '/api/v1/security/workspace-grants', payload);
    emit(io, flags, res, () => `Workspace grant: ${res.status || 'ok'}`);
    return;
  }
  if (sub === 'revoke') {
    const clientId = reqFlag(flags, 'client');
    const repoId = reqFlag(flags, 'repo');
    if (flagBool(flags, 'preview', 'dry-run')) {
      emit(io, flags, { preview: true, clientId, repoId }, () => `[preview] Revoke workspace grant for ${clientId} on ${repoId}`);
      return;
    }
    await ensureConfirmed(`Revoke workspace grant for ${clientId} on ${repoId}`, flags, io);
    const res = await client.request('DELETE', '/api/v1/security/workspace-grants', { clientId, repoId });
    emit(io, flags, res, () => `Workspace grant revoked: ${res.status || 'ok'}.`);
    return;
  }
  throw Object.assign(new Error(`Unknown workspace-grants subcommand: ${sub}`), { exitCode: EXIT.USAGE });
}

async function handleRepos(client, args, flags, io) {
  const sub = args[0] || 'list';
  if (sub === 'list') {
    const res = await client.request('GET', '/api/v1/security/repos');
    emit(io, flags, res, () => formatTable(
      [
        { label: 'ID', get: r => r.id },
        { label: 'STATUS', get: r => r.status || '-' },
        { label: 'PATH', get: r => r.path }
      ],
      res.repos || []
    ));
    return;
  }
  if (sub === 'find') {
    const query = args[1] || flagString(flags, 'query', '');
    const res = await client.request('GET', `/api/v1/security/repos?search=${encodeURIComponent(query)}`);
    emit(io, flags, res, () => formatTable(
      [
        { label: 'ID', get: r => r.id },
        { label: 'PATH', get: r => r.path }
      ],
      res.matches || res.repos || []
    ));
    return;
  }
  if (sub === 'select') {
    const repoPath = args[1] || reqFlag(flags, 'path');
    if (flagBool(flags, 'preview', 'dry-run')) {
      emit(io, flags, { preview: true, path: repoPath }, () => `[preview] Select repository ${repoPath}`);
      return;
    }
    const res = await client.request('POST', '/api/v1/security/repos', { path: repoPath });
    emit(io, flags, res, () => `Selected repository: ${res.repo?.id || repoPath}`);
    return;
  }
  throw Object.assign(new Error(`Unknown repos subcommand: ${sub}`), { exitCode: EXIT.USAGE });
}

async function handleClients(client, args, flags, io) {
  const sub = args[0] || 'list';
  if (sub === 'list') {
    const res = await client.request('GET', '/api/v1/clients');
    emit(io, flags, res, () => formatTable(
      [
        { label: 'CLIENT ID', get: c => c.clientId },
        { label: 'NAME', get: c => c.name || '-' },
        { label: 'GEN', get: c => c.generation },
        { label: 'STATUS', get: c => c.revokedAt ? 'revoked' : 'active' }
      ],
      res.clients || []
    ));
    return;
  }
  if (sub === 'provision') {
    const clientId = args[1] || reqFlag(flags, 'client', 'client ID');
    const name = flagString(flags, 'name', clientId);
    const replace = flagBool(flags, 'replace');
    if (flagBool(flags, 'preview', 'dry-run')) {
      emit(io, flags, { preview: true, clientId, name, replace }, () => `[preview] Provision client ${clientId} (replace=${replace})`);
      return;
    }
    await ensureConfirmed(`Provision MCP client '${clientId}'${replace ? ' (rotating existing token)' : ''}`, flags, io);
    const res = await client.request('POST', '/api/v1/clients', { clientId, name, replace });
    emit(io, flags, res, () => `Provisioned client '${res.client.clientId}' (gen ${res.client.generation}).\nOne-time token: ${res.oneTimeToken}`);
    return;
  }
  if (sub === 'revoke') {
    const clientId = args[1] || reqFlag(flags, 'client');
    if (flagBool(flags, 'preview', 'dry-run')) {
      emit(io, flags, { preview: true, clientId }, () => `[preview] Revoke client ${clientId}`);
      return;
    }
    await ensureConfirmed(`Revoke client '${clientId}' and all its active grants`, flags, io);
    const res = await client.request('POST', `/api/v1/clients/${encodeURIComponent(clientId)}/revoke`, {});
    emit(io, flags, res, () => `Revoked client '${clientId}' (revokedGrants=${res.revokedGrants ?? 0}).`);
    return;
  }
  if (sub === 'formats') {
    const res = await client.request('GET', '/api/v1/clients/config-formats');
    emit(io, flags, res, () => formatTable(
      [
        { label: 'FORMAT', get: f => f.id },
        { label: 'NAME', get: f => f.name },
        { label: 'TRANSPORT', get: f => f.transport },
        { label: 'FILE', get: f => f.filename }
      ],
      res.formats || []
    ));
    return;
  }
  if (sub === 'config') {
    const clientId = args[1] || reqFlag(flags, 'client', 'client ID');
    const format = flagString(flags, 'format', 'claude-desktop');
    const hubUrl = flagString(flags, 'hub-url');
    const qs = new URLSearchParams({ format });
    if (hubUrl) qs.set('hubUrl', hubUrl);
    const res = await client.request('GET', `/api/v1/clients/${encodeURIComponent(clientId)}/config?${qs.toString()}`);
    emit(io, flags, res, () => [
      `Client: ${res.config?.clientName || clientId} · Format: ${res.config?.format} · File: ${res.config?.filename}`,
      `Contains secret: ${res.config?.containsSecret ? 'YES' : 'NO (zero-secret placeholder)'}`,
      '',
      res.config?.configText || '',
      ...(res.config?.cliCommand ? ['', `CLI: ${res.config.cliCommand}`] : [])
    ].join('\n'));
    return;
  }
  throw Object.assign(new Error(`Unknown clients subcommand: ${sub}`), { exitCode: EXIT.USAGE });
}

async function handleMcp(client, args, flags, io) {
  const sub = args[0] || 'status';
  if (sub === 'status') {
    const [clients, inbound, outboundCfg, outboundLive] = await Promise.all([
      client.request('GET', '/api/v1/clients'),
      client.request('GET', '/api/v1/config/mcp/inbound'),
      client.request('GET', '/api/v1/config/mcp/outbound'),
      client.request('GET', '/api/v1/mcp/outbound/status')
    ]);
    emit(io, flags, { clients: clients.clients, inbound: inbound.links, outboundConfig: outboundCfg.servers, outboundLive: outboundLive.servers }, () => [
      `Inbound clients: ${(clients.clients || []).filter(c => !c.revokedAt).length} active · Inbound presets: ${(inbound.links || []).length}`,
      `Outbound servers: ${(outboundLive.servers || []).filter(s => s.status === 'connected').length}/${(outboundCfg.servers || []).length} connected`,
      '',
      formatTable(
        [
          { label: 'SERVER ID', get: s => s.serverId },
          { label: 'TRANSPORT', get: s => s.transport },
          { label: 'STATUS', get: s => s.status },
          { label: 'TOOLS', get: s => s.toolCount }
        ],
        outboundLive.servers || []
      )
    ].join('\n'));
    return;
  }

  if (sub === 'inbound') {
    const action = args[1] || 'list';
    if (action === 'list') {
      const res = await client.request('GET', '/api/v1/config/mcp/inbound');
      emit(io, flags, res, () => formatTable(
        [
          { label: 'LINK ID', get: l => l.linkId },
          { label: 'LABEL', get: l => l.label },
          { label: 'CLIENT TYPE', get: l => l.clientType },
          { label: 'TRANSPORT', get: l => l.transport },
          { label: 'ENABLED', get: l => l.enabled ? 'yes' : 'no' }
        ],
        res.links || []
      ));
      return;
    }
    if (action === 'add') {
      const payload = {
        ...(flagString(flags, 'id') ? { linkId: flagString(flags, 'id') } : {}),
        label: reqFlag(flags, 'label'),
        clientType: flagString(flags, 'client-type', 'custom'),
        transport: flagString(flags, 'transport', 'stdio-http-proxy'),
        endpointUrl: flagString(flags, 'endpoint'),
        clientId: flagString(flags, 'client'),
        enabled: !flagBool(flags, 'disabled')
      };
      if (flagBool(flags, 'preview', 'dry-run')) {
        emit(io, flags, { preview: true, payload }, () => `[preview] Add inbound MCP preset '${payload.label}'`);
        return;
      }
      await ensureConfirmed(`Save inbound MCP preset '${payload.label}'`, flags, io);
      const res = await client.request('POST', '/api/v1/config/mcp/inbound', payload);
      emit(io, flags, res, () => `Saved inbound MCP preset '${res.link.linkId}'.`);
      return;
    }
    if (action === 'remove') {
      const linkId = args[2] || reqFlag(flags, 'id');
      await ensureConfirmed(`Remove inbound MCP preset '${linkId}'`, flags, io);
      const res = await client.request('DELETE', `/api/v1/config/mcp/inbound/${encodeURIComponent(linkId)}`);
      emit(io, flags, res, () => `Removed inbound MCP preset '${linkId}'.`);
      return;
    }
  }

  if (sub === 'outbound') {
    const action = args[1] || 'list';
    if (action === 'list') {
      const res = await client.request('GET', '/api/v1/mcp/outbound/status');
      emit(io, flags, res, () => formatTable(
        [
          { label: 'SERVER ID', get: s => s.serverId },
          { label: 'NAME', get: s => s.name },
          { label: 'TRANSPORT', get: s => s.transport },
          { label: 'ENABLED', get: s => s.enabled ? 'yes' : 'no' },
          { label: 'STATUS', get: s => s.status },
          { label: 'TOOLS', get: s => s.toolCount }
        ],
        res.servers || []
      ));
      return;
    }
    if (action === 'add') {
      const transport = flagString(flags, 'transport', 'stdio');
      const payload = {
        ...(flagString(flags, 'id') ? { serverId: flagString(flags, 'id') } : {}),
        name: reqFlag(flags, 'name'),
        transport,
        ...(transport === 'stdio' ? { command: reqFlag(flags, 'command'), args: flagList(flags, 'arg') } : {}),
        ...(transport === 'http' ? { endpointUrl: reqFlag(flags, 'endpoint') } : {}),
        envVarNames: flagList(flags, 'env'),
        enabled: !flagBool(flags, 'disabled')
      };
      if (flagBool(flags, 'preview', 'dry-run')) {
        emit(io, flags, { preview: true, payload }, () => `[preview] Add outbound MCP server '${payload.name}' (${transport})`);
        return;
      }
      await ensureConfirmed(`Save outbound MCP server '${payload.name}' (${transport})`, flags, io);
      const res = await client.request('POST', '/api/v1/config/mcp/outbound', payload);
      emit(io, flags, res, () => `Saved outbound MCP server '${res.server.serverId}'.`);
      return;
    }
    if (action === 'remove') {
      const serverId = args[2] || reqFlag(flags, 'id');
      await ensureConfirmed(`Remove outbound MCP server '${serverId}'`, flags, io);
      const res = await client.request('DELETE', `/api/v1/config/mcp/outbound/${encodeURIComponent(serverId)}`);
      emit(io, flags, res, () => `Removed outbound MCP server '${serverId}'.`);
      return;
    }
    if (['connect', 'disconnect', 'test'].includes(action)) {
      const serverId = args[2] || reqFlag(flags, 'id');
      const res = await client.request('POST', `/api/v1/mcp/outbound/${encodeURIComponent(serverId)}/${action}`, {});
      emit(io, flags, res, () => `${action} '${serverId}': ${res.server?.status || (res.ok ? `OK (${res.latencyMs ?? 0}ms, ${res.toolCount ?? 0} tools)` : 'FAILED')}`);
      return;
    }
    if (action === 'tools') {
      const serverId = args[2] || flagString(flags, 'id');
      const route = serverId ? `/api/v1/mcp/outbound/${encodeURIComponent(serverId)}/tools` : '/api/v1/mcp/outbound/tools';
      const res = await client.request('GET', route);
      emit(io, flags, res, () => formatTable(
        [
          { label: 'TOOL', get: t => t.namespacedName },
          { label: 'SERVER', get: t => t.serverId },
          { label: 'DESCRIPTION', get: t => t.description || '-' }
        ],
        res.tools || []
      ));
      return;
    }
    if (action === 'call') {
      const serverId = args[2] || reqFlag(flags, 'id');
      const tool = args[3] || reqFlag(flags, 'tool');
      const argsJson = flagString(flags, 'args', '{}');
      let parsedArgs;
      try { parsedArgs = JSON.parse(argsJson); } catch {
        throw Object.assign(new Error('Invalid JSON for --args'), { exitCode: EXIT.USAGE });
      }
      const confirm = flagBool(flags, 'confirm', 'yes');
      const res = await client.request('POST', `/api/v1/mcp/outbound/${encodeURIComponent(serverId)}/call`, {
        tool,
        args: parsedArgs,
        confirm
      });
      emit(io, flags, res, () => JSON.stringify(res.result, null, 2));
      return;
    }
  }

  throw Object.assign(new Error(`Unknown mcp command: ${args.join(' ')}`), { exitCode: EXIT.USAGE });
}

async function handleTunnel(client, args, flags, io) {
  const sub = args[0] || 'status';
  if (sub === 'status') {
    const res = await client.request('GET', '/api/v1/config/tunnels');
    emit(io, flags, res, () => [
      `Primary tunnel: ${res.tunnels.primary}`,
      `Cloudflare: enabled=${res.tunnels.cloudflare.enabled} · url=${res.tunnels.cloudflare.publicUrl || '-'}`,
      `Legacy: enabled=${res.tunnels.legacy.enabled} · profile=${res.tunnels.legacy.profileName}`
    ].join('\n'));
    return;
  }
  if (sub === 'set') {
    const patch = {};
    if (flagString(flags, 'primary')) patch.primary = flagString(flags, 'primary');
    if (flags['cloudflare-enabled'] !== undefined || flagString(flags, 'cloudflare-url')) {
      patch.cloudflare = {};
      if (flags['cloudflare-enabled'] !== undefined) patch.cloudflare.enabled = flagBool(flags, 'cloudflare-enabled');
      if (flagString(flags, 'cloudflare-url')) patch.cloudflare.publicUrl = flagString(flags, 'cloudflare-url');
    }
    if (flagBool(flags, 'preview', 'dry-run')) {
      emit(io, flags, { preview: true, patch }, () => `[preview] Update tunnel config: ${JSON.stringify(patch)}`);
      return;
    }
    await ensureConfirmed('Update Maple tunnel configuration', flags, io);
    const res = await client.request('PATCH', '/api/v1/config/tunnels', patch);
    emit(io, flags, res, () => `Updated tunnel config (primary=${res.tunnels.primary}).`);
    return;
  }
  throw Object.assign(new Error(`Unknown tunnel subcommand: ${sub}`), { exitCode: EXIT.USAGE });
}

async function handleConfig(client, args, flags, io) {
  const sub = args[0] || 'show';
  if (sub === 'show') {
    const res = await client.request('GET', '/api/v1/config');
    emit(io, flags, res);
    return;
  }
  if (sub === 'secrets') {
    const res = await client.request('GET', '/api/v1/config/secrets');
    emit(io, flags, res, () => formatTable(
      [
        { label: 'NAMESPACE', get: s => s.namespace },
        { label: 'ID', get: s => s.secretId },
        { label: 'LABEL', get: s => s.label || '-' },
        { label: 'PREVIEW', get: s => s.maskedPreview }
      ],
      res.secrets || []
    ));
    return;
  }
  if (sub === 'workspaces') {
    const res = await client.request('GET', '/api/v1/config/workspaces');
    emit(io, flags, res, () => formatTable(
      [
        { label: 'ID', get: w => w.workspaceId },
        { label: 'NAME', get: w => w.name },
        { label: 'ACTIVE', get: w => w.workspaceId === res.activeWorkspaceId ? 'yes' : 'no' },
        { label: 'REPO PATH', get: w => w.repoPath }
      ],
      res.workspaces || []
    ));
    return;
  }
  if (sub === 'runtime' || sub === 'ai') {
    const res = await client.request('GET', `/api/v1/config/${sub}`);
    emit(io, flags, res);
    return;
  }
  throw Object.assign(new Error(`Unknown config subcommand: ${sub}`), { exitCode: EXIT.USAGE });
}

async function handleProviders(client, args, flags, io) {
  const sub = args[0] || 'list';
  if (sub === 'list') {
    const res = await client.request('GET', '/api/v1/providers');
    emit(io, flags, res, () => formatTable(
      [
        { label: 'PROVIDER ID', get: p => p.providerId },
        { label: 'KIND', get: p => p.kind },
        { label: 'MODEL', get: p => p.defaultModel || '-' },
        { label: 'ENABLED', get: p => p.enabled ? 'yes' : 'no' },
        { label: 'CREDENTIAL', get: p => p.hasCredential ? 'configured' : 'none' }
      ],
      res.providers || []
    ));
    return;
  }
  if (sub === 'test') {
    const id = args[1] || reqFlag(flags, 'id');
    const res = await client.request('POST', `/api/v1/providers/${encodeURIComponent(id)}/test`, {});
    emit(io, flags, res, () => `Provider '${id}' test: ${res.ok ? 'OK' : (res.error || 'FAILED')}`);
    return;
  }
  if (sub === 'models') {
    const id = args[1] || reqFlag(flags, 'id');
    const res = await client.request('GET', `/api/v1/providers/${encodeURIComponent(id)}/models`);
    emit(io, flags, res, () => (res.models || []).map(m => (typeof m === 'string' ? m : m.id)).join('\n') || '(none)');
    return;
  }
  if (sub === 'budget') {
    const res = await client.request('GET', '/api/v1/providers/cost-policy');
    emit(io, flags, res);
    return;
  }
  if (sub === 'remove') {
    const id = args[1] || reqFlag(flags, 'id');
    await ensureConfirmed(`Delete AI provider '${id}'`, flags, io);
    const res = await client.request('DELETE', `/api/v1/providers/${encodeURIComponent(id)}`);
    emit(io, flags, res, () => `Removed AI provider '${id}'.`);
    return;
  }
  throw Object.assign(new Error(`Unknown providers subcommand: ${sub}`), { exitCode: EXIT.USAGE });
}

async function handleTasks(client, args, flags, io) {
  const sub = args[0] || 'list';
  if (sub === 'list') {
    const status = flagString(flags, 'status');
    const q = status ? `?status=${encodeURIComponent(status)}` : '';
    const res = await client.request('GET', `/api/v1/tasks${q}`);
    emit(io, flags, res, () => formatTable(
      [
        { label: 'TASK ID', get: t => t.taskId },
        { label: 'STATUS', get: t => t.status },
        { label: 'GOAL', get: t => String(t.goal || '').slice(0, 60) }
      ],
      res.tasks || []
    ));
    return;
  }
  if (sub === 'show') {
    const id = args[1] || reqFlag(flags, 'id');
    const res = await client.request('GET', `/api/v1/tasks/${encodeURIComponent(id)}`);
    emit(io, flags, res);
    return;
  }
  if (sub === 'events') {
    const id = args[1] || reqFlag(flags, 'id');
    const res = await client.request('GET', `/api/v1/tasks/${encodeURIComponent(id)}/events`);
    emit(io, flags, res, () => formatTable(
      [
        { label: 'SEQ', get: e => e.seq },
        { label: 'TYPE', get: e => e.type },
        { label: 'TIME', get: e => new Date(e.ts).toISOString() }
      ],
      res.events || []
    ));
    return;
  }
  if (sub === 'create') {
    const goal = args.slice(1).join(' ').trim() || reqFlag(flags, 'goal');
    if (flagBool(flags, 'preview', 'dry-run')) {
      emit(io, flags, { preview: true, goal }, () => `[preview] Create task: ${goal}`);
      return;
    }
    const res = await client.request('POST', '/api/v1/tasks', { goal });
    emit(io, flags, res, () => `Task ${res.task.taskId} created (${res.task.status}).`);
    return;
  }
  if (sub === 'cancel') {
    const id = args[1] || reqFlag(flags, 'id');
    const reason = flagString(flags, 'reason', 'owner_cli_cancel');
    await ensureConfirmed(`Cancel task ${id}`, flags, io);
    const res = await client.request('POST', `/api/v1/tasks/${encodeURIComponent(id)}/cancel`, { reason });
    emit(io, flags, res, () => `Task ${id} -> ${res.task.status}`);
    return;
  }
  if (sub === 'resume') {
    const id = args[1] || reqFlag(flags, 'id');
    await ensureConfirmed(`Resume task ${id}`, flags, io);
    const res = await client.request('POST', `/api/v1/tasks/${encodeURIComponent(id)}/resume`, {});
    emit(io, flags, res, () => `Task ${id} -> ${res.task.status}`);
    return;
  }
  if (sub === 'input') {
    const id = args[1] || reqFlag(flags, 'id');
    const input = args.slice(2).join(' ').trim() || reqFlag(flags, 'input');
    const res = await client.request('POST', `/api/v1/tasks/${encodeURIComponent(id)}/input`, { input });
    emit(io, flags, res, () => `Submitted input to task ${id} (${res.task.status}).`);
    return;
  }
  if (sub === 'reconcile') {
    const id = args[1] || reqFlag(flags, 'id');
    const resolution = reqFlag(flags, 'resolution', 'completed|failed|cancelled|paused');
    const note = flagString(flags, 'note');
    if (flagBool(flags, 'preview', 'dry-run')) {
      emit(io, flags, { preview: true, taskId: id, resolution, note }, () => `[preview] Reconcile UNKNOWN task ${id} -> ${resolution}`);
      return;
    }
    await ensureConfirmed(`Explicitly reconcile UNKNOWN task ${id} as '${resolution}'`, flags, io);
    const res = await client.request('POST', `/api/v1/tasks/${encodeURIComponent(id)}/reconcile`, {
      resolution,
      ...(note ? { note } : {})
    });
    emit(io, flags, res, () => `Reconciled task ${id} -> ${res.task.status}.`);
    return;
  }
  throw Object.assign(new Error(`Unknown tasks subcommand: ${sub}`), { exitCode: EXIT.USAGE });
}

async function handleAudit(client, args, flags, io) {
  const sub = args[0] || 'list';
  if (sub === 'list') {
    const limit = Number.parseInt(flagString(flags, 'limit', '50'), 10);
    const decision = flagString(flags, 'decision');
    const params = new URLSearchParams({ limit: String(Number.isFinite(limit) ? limit : 50) });
    if (decision) params.set('decision', decision);
    const res = await client.request('GET', `/api/v1/security/activity?${params.toString()}`);
    emit(io, flags, res, () => formatTable(
      [
        { label: 'TIME', get: e => e.ts ? new Date(e.ts).toISOString() : '-' },
        { label: 'DECISION', get: e => e.decision || '-' },
        { label: 'TOOL/ACTION', get: e => e.tool || e.eventType || '-' },
        { label: 'REASON', get: e => e.reason || '-' }
      ],
      res.events || []
    ));
    return;
  }
  if (sub === 'tail') {
    await client.streamSse('/api/v1/events', ev => {
      if (flagBool(flags, 'json')) {
        io.stdout.write(JSON.stringify(ev) + '\n');
      } else {
        io.stdout.write(`[${ev.event}] ${typeof ev.data === 'string' ? ev.data : JSON.stringify(ev.data)}\n`);
      }
    });
    return;
  }
  throw Object.assign(new Error(`Unknown audit subcommand: ${sub}`), { exitCode: EXIT.USAGE });
}

async function handleGit(client, args, flags, io) {
  const sub = args[0] || 'status';
  const repo = flagString(flags, 'repo') || args[1];
  if (!repo) throw Object.assign(new Error('Missing required option --repo <repoId|path>'), { exitCode: EXIT.USAGE });
  if (sub === 'status') {
    const res = await client.request('GET', `/api/v1/git/status?repo=${encodeURIComponent(repo)}`);
    emit(io, flags, res, () => `Branch: ${res.result?.branch || '-'} · HEAD: ${res.result?.head || '-'} · Protected: ${res.protectedBranch ? 'YES' : 'NO'}\n${res.result?.output || ''}`);
    return;
  }
  if (sub === 'diff') {
    const staged = flagBool(flags, 'staged');
    const res = await client.request('GET', `/api/v1/git/diff?repo=${encodeURIComponent(repo)}&staged=${staged}`);
    emit(io, flags, res, () => res.result?.diff || res.result?.output || '(clean)');
    return;
  }
  if (sub === 'stage') {
    const paths = flagList(flags, 'path');
    const payload = { repo, paths, expectedBranch: reqFlag(flags, 'branch'), expectedHead: reqFlag(flags, 'head') };
    if (flagBool(flags, 'preview', 'dry-run')) { emit(io, flags, { preview: true, payload }); return; }
    await ensureConfirmed(`Stage ${paths.length} file(s) in ${repo}`, flags, io);
    const res = await client.request('POST', '/api/v1/git/stage', payload);
    emit(io, flags, res, () => `Stage: ${res.result?.status || (res.ok ? 'OK' : 'FAILED')}`);
    return;
  }
  if (sub === 'commit') {
    const paths = flagList(flags, 'path');
    const payload = {
      repo,
      ...(paths.length > 0 ? { paths } : {}),
      message: reqFlag(flags, 'message'),
      expectedBranch: reqFlag(flags, 'branch'),
      expectedHead: reqFlag(flags, 'head')
    };
    if (flagBool(flags, 'preview', 'dry-run')) { emit(io, flags, { preview: true, payload }); return; }
    await ensureConfirmed(`Commit on ${payload.expectedBranch} in ${repo}`, flags, io);
    const res = await client.request('POST', '/api/v1/git/commit', payload);
    emit(io, flags, res, () => `Commit: ${res.result?.status} (HEAD ${res.result?.afterHead || '-'})`);
    return;
  }
  if (sub === 'push-review') {
    const payload = {
      repo,
      expectedBranch: reqFlag(flags, 'branch'),
      expectedHead: reqFlag(flags, 'head'),
      reviewBranch: reqFlag(flags, 'review-branch', 'review/<name>')
    };
    if (flagBool(flags, 'preview', 'dry-run')) { emit(io, flags, { preview: true, payload }); return; }
    await ensureConfirmed(`Non-force push HEAD to ${payload.reviewBranch}`, flags, io);
    const res = await client.request('POST', '/api/v1/git/push-review', payload);
    emit(io, flags, res, () => `Push review: ${res.result?.status}`);
    return;
  }
  throw Object.assign(new Error(`Unknown git subcommand: ${sub}`), { exitCode: EXIT.USAGE });
}

async function handleJobs(client, args, flags, io) {
  const sub = args[0] || 'list';
  if (sub === 'list') {
    const res = await client.request('GET', `/api/v1/jobs?limit=${encodeURIComponent(flagString(flags, 'limit', '25'))}`);
    emit(io, flags, res, () => formatTable(
      [
        { label: 'JOB ID', get: j => j.jobId || j.id || '-' },
        { label: 'STATUS', get: j => j.status || '-' },
        { label: 'COMMAND', get: j => j.command || j.label || '-' }
      ],
      res.jobs || []
    ));
    return;
  }
  const jobId = args[1] || reqFlag(flags, 'id', 'job ID');
  if (sub === 'status') {
    const res = await client.request('GET', `/api/v1/jobs/${encodeURIComponent(jobId)}/status`);
    emit(io, flags, res);
    return;
  }
  if (sub === 'output') {
    const offset = flagString(flags, 'offset', '0');
    const maxBytes = flagString(flags, 'max-bytes', '16384');
    const res = await client.request('GET', `/api/v1/jobs/${encodeURIComponent(jobId)}/output?offset=${encodeURIComponent(offset)}&maxBytes=${encodeURIComponent(maxBytes)}`);
    emit(io, flags, res, () => res.result?.text || JSON.stringify(res.result, null, 2));
    return;
  }
  if (sub === 'cancel') {
    await ensureConfirmed(`Cancel durable job ${jobId}`, flags, io);
    const res = await client.request('POST', `/api/v1/jobs/${encodeURIComponent(jobId)}/cancel`, {});
    emit(io, flags, res, () => `Cancel job ${jobId}: ${res.result?.status || 'OK'}`);
    return;
  }
  throw Object.assign(new Error(`Unknown jobs subcommand: ${sub}`), { exitCode: EXIT.USAGE });
}

async function handleServices(client, args, flags, io) {
  const sub = args[0] || 'list';
  if (sub === 'list') {
    const res = await client.request('GET', '/api/v1/services');
    emit(io, flags, res, () => formatTable(
      [
        { label: 'PROCESS ID', get: s => s.processId || s.id || '-' },
        { label: 'STATUS', get: s => s.status || '-' },
        { label: 'LABEL', get: s => s.label || s.command || '-' }
      ],
      res.services || []
    ));
    return;
  }
  const processId = args[1] || reqFlag(flags, 'id', 'process ID');
  if (sub === 'output') {
    const offset = flagString(flags, 'offset', '0');
    const res = await client.request('GET', `/api/v1/services/output?processId=${encodeURIComponent(processId)}&offset=${encodeURIComponent(offset)}`);
    emit(io, flags, res, () => res.result?.text || JSON.stringify(res.result, null, 2));
    return;
  }
  if (sub === 'stop') {
    await ensureConfirmed(`Stop managed service ${processId}`, flags, io);
    const res = await client.request('POST', '/api/v1/services/stop', { processId });
    emit(io, flags, res, () => `Stop service ${processId}: ${res.result?.status || 'OK'}`);
    return;
  }
  throw Object.assign(new Error(`Unknown services subcommand: ${sub}`), { exitCode: EXIT.USAGE });
}

async function handleReceipts(client, args, flags, io) {
  const sub = args[0] || 'list';
  if (sub === 'list') {
    const qs = new URLSearchParams({ limit: flagString(flags, 'limit', '50') });
    if (flagBool(flags, 'needs-reconciliation')) qs.set('needsReconciliation', 'true');
    const res = await client.request('GET', `/api/v1/receipts?${qs.toString()}`);
    emit(io, flags, res, () => formatTable(
      [
        { label: 'RECEIPT ID', get: r => r.receiptId },
        { label: 'OUTCOME', get: r => r.outcome },
        { label: 'TOOL', get: r => r.tool },
        { label: 'RECONCILE', get: r => r.needsReconciliation ? 'REQUIRED' : 'ok' }
      ],
      res.receipts || []
    ));
    return;
  }
  const receiptId = args[1] || reqFlag(flags, 'id', 'receipt ID');
  if (sub === 'show') {
    const res = await client.request('GET', `/api/v1/receipts/${encodeURIComponent(receiptId)}`);
    emit(io, flags, res);
    return;
  }
  if (sub === 'reconcile') {
    const resolution = reqFlag(flags, 'resolution', 'CONFIRMED_APPLIED|CONFIRMED_NOT_APPLIED|ROLLED_BACK|DISMISSED');
    const note = flagString(flags, 'note', '');
    await ensureConfirmed(`Reconcile receipt ${receiptId} as ${resolution}`, flags, io);
    const res = await client.request('POST', `/api/v1/receipts/${encodeURIComponent(receiptId)}/reconcile`, { resolution, note });
    emit(io, flags, res, () => `Receipt ${receiptId} reconciled (${resolution}).`);
    return;
  }
  throw Object.assign(new Error(`Unknown receipts subcommand: ${sub}`), { exitCode: EXIT.USAGE });
}

async function handlePrefs(client, args, flags, io) {
  const sub = args[0] || 'list';
  if (sub === 'list') {
    const res = await client.request('GET', '/api/v1/memory/preferences');
    emit(io, flags, res, () => formatTable(
      [
        { label: 'ID', get: p => p.id },
        { label: 'SCOPE', get: p => p.scope },
        { label: 'KEY', get: p => p.key },
        { label: 'VALUE', get: p => p.value }
      ],
      res.preferences || []
    ));
    return;
  }
  if (sub === 'set') {
    const payload = {
      key: args[1] || reqFlag(flags, 'key'),
      value: args[2] || reqFlag(flags, 'value'),
      scope: flagString(flags, 'scope', 'global'),
      ...(flagString(flags, 'repo') ? { repoPath: flagString(flags, 'repo') } : {}),
      ...(flagString(flags, 'note') ? { note: flagString(flags, 'note') } : {})
    };
    const res = await client.request('POST', '/api/v1/memory/preferences', payload);
    emit(io, flags, res, () => `Saved preference '${res.preference.key}' (${res.preference.id}).`);
    return;
  }
  if (sub === 'forget') {
    const id = args[1] || reqFlag(flags, 'id');
    await ensureConfirmed(`Forget preference ${id}`, flags, io);
    const res = await client.request('DELETE', `/api/v1/memory/preferences/${encodeURIComponent(id)}`);
    emit(io, flags, res, () => `Removed preference ${id}.`);
    return;
  }
  throw Object.assign(new Error(`Unknown prefs subcommand: ${sub}`), { exitCode: EXIT.USAGE });
}

async function handleSkills(client, args, flags, io) {
  const sub = args[0] || 'list';
  if (sub === 'list') {
    const res = await client.request('GET', '/api/v1/memory/skills');
    emit(io, flags, res, () => formatTable(
      [
        { label: 'SLUG', get: s => s.slug },
        { label: 'VER', get: s => `v${s.version}` },
        { label: 'TITLE', get: s => s.title },
        { label: 'TAGS', get: s => (s.tags || []).join(', ') }
      ],
      res.skills || []
    ));
    return;
  }
  if (sub === 'show') {
    const slug = args[1] || reqFlag(flags, 'slug');
    const res = await client.request('GET', `/api/v1/memory/skills/${encodeURIComponent(slug)}`);
    emit(io, flags, res, () => res.skill?.raw || JSON.stringify(res.skill, null, 2));
    return;
  }
  if (sub === 'history') {
    const slug = args[1] || reqFlag(flags, 'slug');
    const res = await client.request('GET', `/api/v1/memory/skills/${encodeURIComponent(slug)}/history`);
    emit(io, flags, res, () => `Skill '${slug}' current v${res.history?.currentVersion} · archived revisions: ${(res.history?.revisions || []).length}`);
    return;
  }
  if (sub === 'save') {
    const payload = {
      slug: args[1] || reqFlag(flags, 'slug'),
      title: reqFlag(flags, 'title'),
      body: reqFlag(flags, 'body'),
      tags: flagList(flags, 'tag')
    };
    const res = await client.request('POST', '/api/v1/memory/skills', payload);
    emit(io, flags, res, () => `Saved skill '${res.skill.slug}' (v${res.skill.version}).`);
    return;
  }
  if (sub === 'from-task') {
    const taskId = args[1] || reqFlag(flags, 'task');
    const res = await client.request('POST', '/api/v1/memory/skills/from-task', {
      taskId,
      ...(flagString(flags, 'slug') ? { slug: flagString(flags, 'slug') } : {}),
      ...(flagString(flags, 'title') ? { title: flagString(flags, 'title') } : {})
    });
    emit(io, flags, res, () => `Drafted & saved skill '${res.skill.slug}' (v${res.skill.version}) from task ${taskId}.`);
    return;
  }
  if (sub === 'delete') {
    const slug = args[1] || reqFlag(flags, 'slug');
    await ensureConfirmed(`Delete skill '${slug}'`, flags, io);
    const res = await client.request('DELETE', `/api/v1/memory/skills/${encodeURIComponent(slug)}`);
    emit(io, flags, res, () => `Deleted skill '${slug}'.`);
    return;
  }
  throw Object.assign(new Error(`Unknown skills subcommand: ${sub}`), { exitCode: EXIT.USAGE });
}

async function handleSurface(client, surface, args, flags, io) {
  const sub = args[0] || 'status';
  if (sub === 'status') {
    const res = await client.request('GET', `/api/v1/${surface}/status`);
    emit(io, flags, res);
    return;
  }
  if (sub === 'action') {
    const rawJson = flagString(flags, 'args', '{}');
    let parsed;
    try { parsed = JSON.parse(rawJson); } catch {
      throw Object.assign(new Error('Invalid JSON for --args'), { exitCode: EXIT.USAGE });
    }
    const actionName = args[1] || flagString(flags, 'action') || parsed.action;
    const payload = { ...parsed, ...(actionName ? { action: actionName } : {}) };
    const res = await client.request('POST', `/api/v1/${surface}/action`, payload);
    emit(io, flags, res);
    return;
  }
  throw Object.assign(new Error(`Unknown ${surface} subcommand: ${sub}`), { exitCode: EXIT.USAGE });
}

async function handleTools(client, args, flags, io) {
  const sub = args[0] || 'list';
  if (sub === 'list') {
    const scope = flagString(flags, 'scope', 'all');
    const domain = flagString(flags, 'domain', '');
    const qs = new URLSearchParams();
    if (scope) qs.set('scope', scope);
    if (domain) qs.set('domain', domain);
    const res = await client.request('GET', `/api/v1/tools/catalog?${qs.toString()}`);
    emit(io, flags, res, () => formatTable(
      [
        { label: 'TOOL', get: t => t.name },
        { label: 'DOMAIN', get: t => t.domain },
        { label: 'RANK', get: t => `R${t.riskRank}` },
        { label: 'MODE', get: t => (t.requiresApproval ? 'approval' : 'auto-read') },
        { label: 'DESCRIPTION', get: t => String(t.description || '').slice(0, 60) }
      ],
      res.tools || []
    ));
    return;
  }
  if (sub === 'run') {
    const toolName = args[1] || reqFlag(flags, 'tool', 'unified Maple tool name');
    const rawArgs = flagString(flags, 'args', '{}');
    let parsedArgs;
    try {
      parsedArgs = JSON.parse(rawArgs);
    } catch {
      throw Object.assign(new Error('Invalid JSON for --args'), { exitCode: EXIT.USAGE });
    }
    const approved = flagBool(flags, 'confirm') || flagBool(flags, 'yes');
    const workspaceRoot = flagString(flags, 'repo') || flagString(flags, 'workspace') || undefined;
    try {
      const res = await client.request('POST', '/api/v1/tools/execute', {
        tool: toolName,
        args: parsedArgs,
        approved,
        ...(workspaceRoot ? { workspaceRoot } : {})
      });
      emit(io, flags, res, () => {
        const out = res.result || res;
        return `Tool '${toolName}' (${out.status || (res.ok ? 'OK' : 'FAILED')})${out.receiptId ? ` · receipt ${out.receiptId}` : ''}\n${JSON.stringify(out.data ?? out, null, 2)}`;
      });
    } catch (err) {
      if (err.status === 409) {
        throw Object.assign(
          new Error(`Tool '${toolName}' requires owner approval (Risk Rank 2+). Re-run with --confirm to execute.`),
          { exitCode: EXIT.POLICY_DENIED || EXIT.ERROR, status: 409 }
        );
      }
      throw err;
    }
    return;
  }
  throw Object.assign(new Error(`Unknown tools subcommand: ${sub}`), { exitCode: EXIT.USAGE });
}

function formatAgentSessionHuman(session) {
  const lines = [
    `Session: ${session.sessionId} · ${session.title || 'Maple Agent'}`,
    `Status: ${session.status} · Engine: ${session.activeEngine || session.engineMode} · Scope: ${session.scope}`
  ];
  const messages = session.messages || [];
  for (const m of messages) {
    if (m.role === 'user') {
      lines.push(`\n[YOU] ${m.text || ''}`);
    } else if (m.role === 'tool') {
      lines.push(`  [TOOL ${m.tool}] ${m.error ? `ERROR: ${m.error}` : `${m.status || 'VERIFIED'}${m.receiptId ? ` (${m.receiptId})` : ''}`}`);
    } else if (m.role === 'approval_request') {
      lines.push(`  [APPROVAL PAUSED ${m.approvalId}] ${m.tool}: ${m.summary || ''}`);
    } else if (m.role === 'assistant') {
      lines.push(`\n[MAPLE] ${m.text || ''}`);
    }
  }
  if (session.pendingApproval) {
    const p = session.pendingApproval;
    lines.push(
      '',
      `Pending approval: ${p.approvalId} (${p.tool}, Risk Rank ${p.riskRank})`,
      `Summary: ${p.summary}`,
      `Approve: maple agent approve ${session.sessionId} ${p.approvalId}`,
      `Deny:    maple agent deny ${session.sessionId} ${p.approvalId}`
    );
  }
  return lines.join('\n');
}

async function handleAgent(client, args, flags, io) {
  const sub = args[0] || 'status';
  if (sub === 'status') {
    const res = await client.request('GET', '/api/v1/agent/status');
    emit(io, flags, res, () => [
      `Gemini primary: ${res.geminiConfigured ? `ready (${res.geminiModel})` : 'not configured'}`,
      `Local fallback: ${res.localFallbackAvailable ? 'available' : 'unavailable'} · Default mode: ${res.defaultMode}`,
      `Unified tools: ${res.toolCount}`
    ].join('\n'));
    return;
  }
  if (sub === 'sessions' || sub === 'list') {
    const res = await client.request('GET', '/api/v1/agent/sessions');
    emit(io, flags, res, () => formatTable(
      [
        { label: 'SESSION ID', get: s => s.sessionId },
        { label: 'STATUS', get: s => s.hasPendingApproval ? 'WAITING_APPROVAL' : s.status },
        { label: 'SCOPE', get: s => s.scope },
        { label: 'MSGS', get: s => String(s.messageCount) },
        { label: 'TITLE', get: s => String(s.title || '').slice(0, 48) }
      ],
      res.sessions || []
    ));
    return;
  }
  if (sub === 'show') {
    const sid = args[1] || reqFlag(flags, 'session', 'agent session ID');
    const res = await client.request('GET', `/api/v1/agent/sessions/${encodeURIComponent(sid)}`);
    emit(io, flags, res, () => formatAgentSessionHuman(res.session));
    return;
  }
  if (sub === 'ask') {
    const text = args.slice(1).join(' ').trim() || flagString(flags, 'prompt') || flagString(flags, 'text');
    if (!text) {
      throw Object.assign(new Error('Prompt text is required. Example: maple agent ask "Summarize today"'), { exitCode: EXIT.USAGE });
    }
    const payload = {
      text,
      ...(flagString(flags, 'session') ? { sessionId: flagString(flags, 'session') } : {}),
      ...(flagString(flags, 'engine') ? { engineMode: flagString(flags, 'engine') } : {}),
      ...(flagString(flags, 'scope') ? { scope: flagString(flags, 'scope') } : {}),
      ...(flagString(flags, 'repo') ? { activeRepoPath: flagString(flags, 'repo') } : {})
    };
    const res = await client.request('POST', '/api/v1/agent/ask', payload);
    emit(io, flags, res, () => formatAgentSessionHuman(res.session));
    return;
  }
  if (sub === 'approve' || sub === 'deny') {
    const sid = args[1] || reqFlag(flags, 'session', 'agent session ID');
    const approvalId = args[2] || reqFlag(flags, 'approval', 'pending approval ID');
    const decision = sub === 'approve' ? 'approve' : 'deny';
    const res = await client.request(
      'POST',
      `/api/v1/agent/sessions/${encodeURIComponent(sid)}/approvals/${encodeURIComponent(approvalId)}`,
      { decision }
    );
    emit(io, flags, res, () => formatAgentSessionHuman(res.session));
    return;
  }
  if (sub === 'delete') {
    const sid = args[1] || reqFlag(flags, 'session', 'agent session ID');
    await ensureConfirmed(`Delete agent session '${sid}'`, flags, io);
    const res = await client.request('DELETE', `/api/v1/agent/sessions/${encodeURIComponent(sid)}`);
    emit(io, flags, res, () => `Deleted agent session '${sid}'.`);
    return;
  }
  throw Object.assign(new Error(`Unknown agent subcommand: ${sub}`), { exitCode: EXIT.USAGE });
}

async function runCli(argv, io = { stdout: process.stdout, stderr: process.stderr, stdin: process.stdin }) {
  const { positionals, flags } = parseArgv(argv);
  const domain = positionals[0];

  if (!domain || domain === 'help' || flagBool(flags, 'help')) {
    io.stdout.write(HELP_TEXT);
    return EXIT.OK;
  }

  if (domain === 'lifecycle') {
    try {
      await handleLifecycle(positionals[1], flags, io);
      return EXIT.OK;
    } catch (err) {
      io.stderr.write(`Error: ${err.message}\n`);
      return err.exitCode || EXIT.ERROR;
    }
  }

  const client = createControlClient({
    url: flagString(flags, 'url'),
    bootstrapFile: flagString(flags, 'bootstrap-file')
  });

  try {
    if (domain === 'status' || domain === 'runtime') {
      await handleStatusOrRuntime(client, flags, io);
    } else if (domain === 'doctor') {
      await handleDoctor(client, flags, io);
    } else if (domain === 'auth') {
      await handleAuth(client, positionals.slice(1), flags, io);
    } else if (domain === 'permissions') {
      await handlePermissions(client, positionals.slice(1), flags, io);
    } else if (domain === 'workspace-grants') {
      await handleWorkspaceGrants(client, positionals.slice(1), flags, io);
    } else if (domain === 'repos') {
      await handleRepos(client, positionals.slice(1), flags, io);
    } else if (domain === 'git') {
      await handleGit(client, positionals.slice(1), flags, io);
    } else if (domain === 'clients') {
      await handleClients(client, positionals.slice(1), flags, io);
    } else if (domain === 'mcp') {
      await handleMcp(client, positionals.slice(1), flags, io);
    } else if (domain === 'tunnel') {
      await handleTunnel(client, positionals.slice(1), flags, io);
    } else if (domain === 'config') {
      await handleConfig(client, positionals.slice(1), flags, io);
    } else if (domain === 'providers') {
      await handleProviders(client, positionals.slice(1), flags, io);
    } else if (domain === 'tasks') {
      await handleTasks(client, positionals.slice(1), flags, io);
    } else if (domain === 'jobs') {
      await handleJobs(client, positionals.slice(1), flags, io);
    } else if (domain === 'services') {
      await handleServices(client, positionals.slice(1), flags, io);
    } else if (domain === 'receipts') {
      await handleReceipts(client, positionals.slice(1), flags, io);
    } else if (domain === 'prefs') {
      await handlePrefs(client, positionals.slice(1), flags, io);
    } else if (domain === 'skills') {
      await handleSkills(client, positionals.slice(1), flags, io);
    } else if (domain === 'tools') {
      await handleTools(client, positionals.slice(1), flags, io);
    } else if (domain === 'agent') {
      await handleAgent(client, positionals.slice(1), flags, io);
    } else if (domain === 'browser' || domain === 'desktop') {
      await handleSurface(client, domain, positionals.slice(1), flags, io);
    } else if (domain === 'audit') {
      await handleAudit(client, positionals.slice(1), flags, io);
    } else {
      throw Object.assign(new Error(`Unknown command domain: ${domain}. Run 'maple --help'.`), { exitCode: EXIT.USAGE });
    }
    return EXIT.OK;
  } catch (err) {
    if (flagBool(flags, 'json')) {
      io.stderr.write(JSON.stringify({ ok: false, error: err.message, status: err.status ?? null }) + '\n');
    } else {
      io.stderr.write(`Error: ${err.message}\n`);
    }
    return err.exitCode || EXIT.ERROR;
  } finally {
    await client.logout();
  }
}

if (require.main === module) {
  void runCli(process.argv.slice(2)).then(code => process.exit(code));
}

module.exports = {
  runCli,
  EXIT
};
