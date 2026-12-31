import React, { useCallback, useEffect, useState } from 'react';
import {
  api,
  type ClientConfigFormatInfo,
  type ClientRecord,
  type GeneratedClientConfig,
  type OutboundMcpRuntimeStatus
} from '../../api';
import type {
  ConfigRuntime,
  McpClientType,
  McpInboundLink,
  McpInboundTransport,
  McpOutboundServer,
  McpOutboundTransport,
  TunnelConfig
} from '../../configContracts';
import type { ConfirmRequest } from '../../components/ConfirmDialog';
import {
  clientAccessState,
  inboundPresetState,
  mcpEndpointUrl,
  outboundServerTarget,
  transportLabel
} from './mcpPresentation';
import { PluginsHubPanel } from './PluginsHubPanel';
import { BrowserExtensionPanel } from './BrowserExtensionPanel';
import { DevicesConnectivityPanel } from './DevicesConnectivityPanel';

type McpSubTab = 'outbound' | 'plugins' | 'extension' | 'devices' | 'inbound' | 'tunnels';

function statusTone(status: string): string {
  if (status === 'connected') return 'status-text status-allow';
  if (status === 'connecting') return 'status-text status-ask';
  if (status === 'error') return 'status-text status-deny';
  return 'status-text status-neutral';
}

export function McpView({
  embedded = false,
  onError,
  onInfo,
  requestConfirm
}: {
  embedded?: boolean;
  onError: (err: unknown) => void;
  onInfo: (msg: string) => void;
  requestConfirm: (req: ConfirmRequest) => void;
}) {
  const [subTab, setSubTab] = useState<McpSubTab>('outbound');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [loading, setLoading] = useState(true);
  const [runtimeCfg, setRuntimeCfg] = useState<ConfigRuntime | null>(null);
  const [clients, setClients] = useState<ClientRecord[]>([]);
  const [inboundLinks, setInboundLinks] = useState<McpInboundLink[]>([]);
  const [outboundServers, setOutboundServers] = useState<McpOutboundServer[]>([]);
  const [outboundStatus, setOutboundStatus] = useState<OutboundMcpRuntimeStatus[]>([]);
  const [tunnels, setTunnels] = useState<TunnelConfig | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // One-time provisioned client token reveal (memory only, never persisted)
  const [provisionedSecret, setProvisionedSecret] = useState<{ clientId: string; token: string } | null>(null);

  // Add outbound server form
  const [outName, setOutName] = useState('');
  const [outId, setOutId] = useState('');
  const [outTransport, setOutTransport] = useState<McpOutboundTransport>('stdio');
  const [outCommand, setOutCommand] = useState('npx');
  const [outArgs, setOutArgs] = useState('');
  const [outUrl, setOutUrl] = useState('');
  const [outEnvVars, setOutEnvVars] = useState('');
  const [savingOut, setSavingOut] = useState(false);

  // Write-only DPAPI secret form per outbound server
  const [secretServerId, setSecretServerId] = useState<string | null>(null);
  const [secretKeyName, setSecretKeyName] = useState('');
  const [secretValue, setSecretValue] = useState('');
  const [savingSecret, setSavingSecret] = useState(false);

  // Provision inbound client form
  const [newClientId, setNewClientId] = useState('');
  const [newClientName, setNewClientName] = useState('');
  const [provisioning, setProvisioning] = useState(false);

  // Add inbound preset form
  const [presetLabel, setPresetLabel] = useState('');
  const [presetType, setPresetType] = useState<McpClientType>('claude-code');
  const [presetTransport, setPresetTransport] = useState<McpInboundTransport>('stdio-http-proxy');
  const [presetEndpoint, setPresetEndpoint] = useState('http://127.0.0.1:47821/mcp');

  // Tunnel form
  const [cfEnabled, setCfEnabled] = useState(false);
  const [cfUrl, setCfUrl] = useState('');
  const [cfName, setCfName] = useState('');

  // Zero-Secret Client Config Generator state
  const [configFormats, setConfigFormats] = useState<ClientConfigFormatInfo[]>([]);
  const [genClientId, setGenClientId] = useState('');
  const [genFormat, setGenFormat] = useState('claude-desktop');
  const [generatedConfig, setGeneratedConfig] = useState<GeneratedClientConfig | null>(null);
  const [generatingConfig, setGeneratingConfig] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [rt, cl, inb, outCfg, outLive, tun, fmts] = await Promise.all([
        api.getConfigRuntime().catch(() => null),
        api.listClients(),
        api.listMcpInboundLinks().catch(() => ({ links: [] })),
        api.listMcpOutboundServers().catch(() => ({ servers: [] })),
        api.listOutboundMcpStatus().catch(() => ({ servers: [] })),
        api.getTunnelConfig().catch(() => null),
        api.listClientConfigFormats().catch(() => ({ formats: [] }))
      ]);
      setRuntimeCfg(rt?.runtime || null);
      setClients(cl.clients || []);
      setInboundLinks(inb.links || []);
      setOutboundServers(outCfg.servers || []);
      setOutboundStatus(outLive.servers || []);
      setConfigFormats(fmts.formats || []);
      const firstActive = (cl.clients || []).find(c => !c.revokedAt);
      if (!genClientId && firstActive) setGenClientId(firstActive.clientId);
      if (tun?.tunnels) {
        setTunnels(tun.tunnels);
        setCfEnabled(tun.tunnels.cloudflare.enabled);
        setCfUrl(tun.tunnels.cloudflare.publicUrl || '');
        setCfName(tun.tunnels.cloudflare.tunnelName || '');
      }
    } catch (err) {
      onError(err);
    } finally {
      setLoading(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onError]);

  useEffect(() => { void load(); }, [load]);

  const liveById = new Map(outboundStatus.map(s => [s.serverId, s]));
  const endpointUrl = mcpEndpointUrl(runtimeCfg);
  const connectedCount = outboundStatus.filter(s => s.status === 'connected').length;
  const totalTools = outboundStatus.reduce((n, s) => n + s.toolCount, 0);

  async function handleAddOutbound(e: React.FormEvent) {
    e.preventDefault();
    if (!outName.trim()) return;
    setSavingOut(true);
    try {
      const args = outArgs.trim() ? outArgs.trim().split(/\s+/) : [];
      const envVarNames = outEnvVars.trim()
        ? outEnvVars.split(',').map(s => s.trim()).filter(Boolean)
        : [];
      await api.upsertMcpOutboundServer({
        ...(outId.trim() ? { serverId: outId.trim().toLowerCase() } : {}),
        name: outName.trim(),
        transport: outTransport,
        ...(outTransport === 'stdio' ? { command: outCommand.trim(), args } : { endpointUrl: outUrl.trim() }),
        envVarNames,
        enabled: true
      });
      setOutName('');
      setOutId('');
      setOutArgs('');
      setOutUrl('');
      setOutEnvVars('');
      onInfo('Saved outbound MCP server configuration.');
      await load();
    } catch (err) {
      onError(err);
    } finally {
      setSavingOut(false);
    }
  }

  async function handleSaveSecret(serverId: string) {
    const key = secretKeyName.trim();
    if (!key || !secretValue) return;
    setSavingSecret(true);
    try {
      const res = await api.setOutboundMcpSecrets(serverId, { [key]: secretValue });
      setSecretKeyName('');
      setSecretValue('');
      setSecretServerId(null);
      onInfo(`Saved DPAPI-encrypted secret "${key}" for '${serverId}' (${res.keyNames.length} configured).`);
      await load();
    } catch (err) {
      onError(err);
    } finally {
      setSavingSecret(false);
    }
  }

  async function handleOutboundAction(serverId: string, action: 'connect' | 'disconnect' | 'test') {
    setBusyId(`${serverId}:${action}`);
    try {
      if (action === 'connect') {
        const res = await api.connectOutboundMcp(serverId);
        onInfo(`Connected '${serverId}' (${res.server.toolCount} tools discovered).`);
      } else if (action === 'disconnect') {
        await api.disconnectOutboundMcp(serverId);
        onInfo(`Disconnected '${serverId}'.`);
      } else {
        const res = await api.testOutboundMcp(serverId);
        onInfo(`Verified '${serverId}' in ${res.latencyMs}ms (${res.toolCount ?? res.status?.toolCount ?? 0} tools).`);
      }
      await load();
    } catch (err) {
      onError(err);
      await load();
    } finally {
      setBusyId(null);
    }
  }

  async function handleProvisionClient(e: React.FormEvent) {
    e.preventDefault();
    if (!newClientId.trim()) return;
    setProvisioning(true);
    try {
      const res = await api.provisionClient({
        clientId: newClientId.trim(),
        name: newClientName.trim() || newClientId.trim()
      });
      setProvisionedSecret({ clientId: res.client.clientId, token: res.oneTimeToken });
      setNewClientId('');
      setNewClientName('');
      onInfo(`Provisioned MCP client '${res.client.clientId}'. Copy the one-time token now.`);
      await load();
    } catch (err) {
      onError(err);
    } finally {
      setProvisioning(false);
    }
  }

  async function handleAddPreset(e: React.FormEvent) {
    e.preventDefault();
    if (!presetLabel.trim()) return;
    try {
      await api.upsertMcpInboundLink({
        label: presetLabel.trim(),
        clientType: presetType,
        transport: presetTransport,
        endpointUrl: presetEndpoint.trim() || null,
        enabled: true
      });
      setPresetLabel('');
      onInfo('Saved inbound MCP connection preset.');
      await load();
    } catch (err) {
      onError(err);
    }
  }

  async function handleSaveTunnels(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api.updateTunnelConfig({
        primary: 'cloudflare',
        cloudflare: {
          enabled: cfEnabled,
          tunnelName: cfName.trim() || null,
          publicUrl: cfUrl.trim() || null
        }
      });
      onInfo('Updated tunnel configuration.');
      await load();
    } catch (err) {
      onError(err);
    }
  }

  async function handleGenerateConfig(e?: React.FormEvent) {
    if (e) e.preventDefault();
    if (!genClientId) return;
    setGeneratingConfig(true);
    try {
      const res = await api.generateClientConfig(genClientId, genFormat, endpointUrl || undefined);
      setGeneratedConfig(res.config);
    } catch (err) {
      onError(err);
    } finally {
      setGeneratingConfig(false);
    }
  }

  function handleDownloadConfig() {
    if (!generatedConfig) return;
    const blob = new Blob([generatedConfig.configText], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = generatedConfig.filename || `${generatedConfig.format}.json`;
    a.click();
    URL.revokeObjectURL(url);
    onInfo(`Downloaded ${generatedConfig.filename}.`);
  }

  return (
    <div className="section-stack">
      {!embedded ? (
        <div className="page-header">
          <div>
            <h2>MCP &amp; Integrations</h2>
            <p>
              Connect outbound MCP servers, plugins, browser extensions, mobile devices, and inbound AI clients.{' '}
              <span className="mono muted" style={{ fontSize: 12 }}>
                Endpoint: {endpointUrl || 'http://127.0.0.1:47821/mcp'} · {connectedCount}/{outboundServers.length} outbound ({totalTools} tools)
              </span>
            </p>
          </div>
          <div className="row">
            <button
              type="button"
              className={`btn ${showAdvanced ? 'btn-primary' : ''}`}
              aria-pressed={showAdvanced}
              onClick={() => {
                setShowAdvanced(prev => {
                  const next = !prev;
                  if (!next && subTab === 'tunnels') {
                    setSubTab('outbound');
                  }
                  return next;
                });
              }}
            >
              {showAdvanced ? 'Hide Advanced' : 'Advanced'}
            </button>
            <button type="button" className="btn" onClick={() => void load()} disabled={loading}>
              Refresh
            </button>
          </div>
        </div>
      ) : (
        <div className="row-between" style={{ gap: 12 }}>
          <span className="mono muted" style={{ fontSize: 12 }}>
            MCP Endpoint: {endpointUrl || 'http://127.0.0.1:47821/mcp'} · {connectedCount}/{outboundServers.length} outbound ({totalTools} tools)
          </span>
          <div className="row">
            <button
              type="button"
              className={`btn btn-sm ${showAdvanced ? 'btn-primary' : ''}`}
              aria-pressed={showAdvanced}
              onClick={() => {
                setShowAdvanced(prev => {
                  const next = !prev;
                  if (!next && subTab === 'tunnels') setSubTab('outbound');
                  return next;
                });
              }}
            >
              {showAdvanced ? 'Hide Tunnels' : 'Advanced Tunnels'}
            </button>
            <button type="button" className="btn btn-sm" onClick={() => void load()} disabled={loading}>
              Refresh
            </button>
          </div>
        </div>
      )}

      <div className="subtabs" role="tablist">
        <button type="button" className={`subtab ${subTab === 'outbound' ? 'active' : ''}`} onClick={() => setSubTab('outbound')}>
          Outbound MCP ({outboundServers.length})
        </button>
        {!embedded && (
          <>
            <button type="button" className={`subtab ${subTab === 'plugins' ? 'active' : ''}`} onClick={() => setSubTab('plugins')}>
              Plugins Hub
            </button>
            <button type="button" className={`subtab ${subTab === 'extension' ? 'active' : ''}`} onClick={() => setSubTab('extension')}>
              Browser Extension
            </button>
            <button type="button" className={`subtab ${subTab === 'devices' ? 'active' : ''}`} onClick={() => setSubTab('devices')}>
              Devices &amp; Mobile
            </button>
          </>
        )}
        <button type="button" className={`subtab ${subTab === 'inbound' ? 'active' : ''}`} onClick={() => setSubTab('inbound')}>
          Inbound Clients ({clients.filter(c => !c.revokedAt).length})
        </button>
        {showAdvanced && (
          <button type="button" className={`subtab ${subTab === 'tunnels' ? 'active' : ''}`} onClick={() => setSubTab('tunnels')}>
            Tunnel Config ({tunnels?.cloudflare.enabled ? 'On' : 'Off'})
          </button>
        )}
      </div>

      {/* TAB 1: Outbound MCP Servers */}
      {subTab === 'outbound' && (
        <div className="section-stack">
          <form className="panel section-stack" onSubmit={handleAddOutbound}>
            <div className="panel-header" style={{ marginBottom: 0 }}>
              <div>
                <h3>Add Outbound MCP Server</h3>
                <p className="panel-subtitle">
                  Connect external stdio (spawned with <code className="mono">shell: false</code>) or Streamable HTTP MCP servers. Connected tools are automatically bridged into Maple&apos;s Task Agent as <code className="mono">mcp.&lt;serverId&gt;.&lt;tool&gt;</code> under central policy. For Gmail or Google Calendar, point an external Google Workspace MCP server here and add its credentials via the server&apos;s write-only DPAPI secret button below (values are never echoed back).
                </p>
              </div>
              <span className="muted mono" style={{ fontSize: 11.5 }}>CLI: maple mcp outbound add</span>
            </div>
            <div className="grid-3">
              <label className="field">
                Display Name
                <input type="text" value={outName} onChange={e => setOutName(e.target.value)} placeholder="e.g. GitHub MCP" required />
              </label>
              <label className="field">
                Server ID (optional)
                <input type="text" value={outId} onChange={e => setOutId(e.target.value)} placeholder="e.g. github" />
              </label>
              <label className="field">
                Transport
                <select value={outTransport} onChange={e => setOutTransport(e.target.value as McpOutboundTransport)}>
                  <option value="stdio">stdio (local command)</option>
                  <option value="http">Streamable HTTP (URL)</option>
                </select>
              </label>
            </div>
            {outTransport === 'stdio' ? (
              <div className="grid-3">
                <label className="field">
                  Executable
                  <input type="text" value={outCommand} onChange={e => setOutCommand(e.target.value)} placeholder="node or npx" required />
                </label>
                <label className="field">
                  Arguments (space-separated)
                  <input type="text" value={outArgs} onChange={e => setOutArgs(e.target.value)} placeholder="-y @modelcontextprotocol/server-memory" />
                </label>
                <label className="field">
                  Allowlisted Env Var Names (CSV)
                  <input type="text" value={outEnvVars} onChange={e => setOutEnvVars(e.target.value)} placeholder="GITHUB_TOKEN, API_KEY" />
                </label>
              </div>
            ) : (
              <div className="grid-2">
                <label className="field">
                  Streamable HTTP Endpoint URL
                  <input type="url" value={outUrl} onChange={e => setOutUrl(e.target.value)} placeholder="https://mcp.example.com/mcp" required />
                </label>
                <label className="field">
                  Allowlisted Env Var Names (optional CSV)
                  <input type="text" value={outEnvVars} onChange={e => setOutEnvVars(e.target.value)} placeholder="MCP_AUTH_HEADER" />
                </label>
              </div>
            )}
            <div>
              <button type="submit" className="btn btn-primary" disabled={savingOut || !outName.trim()}>
                {savingOut ? 'Saving…' : 'Save Outbound Server'}
              </button>
            </div>
          </form>

          <div className="panel">
            <div className="panel-header">
              <h3>Configured Outbound Servers</h3>
              <span className="muted mono">{connectedCount} connected · {totalTools} tools</span>
            </div>
            {outboundServers.length === 0 ? (
              <div className="empty">No outbound MCP servers configured yet. Add one above to connect external tools into Maple.</div>
            ) : (
              <div className="list-divider">
                {outboundServers.map(srv => {
                  const live = liveById.get(srv.serverId);
                  const st = live?.status || 'disconnected';
                  const tools = live?.tools || [];
                  return (
                    <div key={srv.serverId}>
                      <div className="row-between">
                        <div>
                          <strong>{srv.name}</strong>
                          <span className="meta-sep">·</span>
                          <span className="mono muted">{srv.serverId}</span>
                          <span className="meta-sep">·</span>
                          <span className="muted">{transportLabel(srv.transport)}</span>
                          <span className="meta-sep">·</span>
                          <span className={statusTone(st)}>{st}</span>
                          {live && live.toolCount > 0 && (
                            <>
                              <span className="meta-sep">·</span>
                              <span className="mono muted">{live.toolCount} tools</span>
                            </>
                          )}
                          <div className="mono muted" style={{ fontSize: 11.5, marginTop: 3 }}>
                            {outboundServerTarget(srv)}
                          </div>
                          <div className="mono muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                            DPAPI Secrets: {live?.hasSecrets && live.secretKeyNames?.length ? live.secretKeyNames.join(', ') : 'none configured'}
                          </div>
                          {live?.lastError && (
                            <div className="status-text status-deny" style={{ fontSize: 12, marginTop: 3 }}>
                              Error: {live.lastError}
                            </div>
                          )}
                        </div>
                        <div className="row">
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => {
                              setSecretServerId(prev => prev === srv.serverId ? null : srv.serverId);
                              setSecretKeyName('');
                              setSecretValue('');
                            }}
                          >
                            {secretServerId === srv.serverId ? 'Close Secrets' : 'Secrets'}
                          </button>
                          {st === 'connected' ? (
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled={busyId !== null}
                              onClick={() => void handleOutboundAction(srv.serverId, 'disconnect')}
                            >
                              Disconnect
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              disabled={!srv.enabled || busyId !== null}
                              onClick={() => void handleOutboundAction(srv.serverId, 'connect')}
                            >
                              {busyId === `${srv.serverId}:connect` ? 'Connecting…' : 'Connect'}
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={busyId !== null}
                            onClick={() => void handleOutboundAction(srv.serverId, 'test')}
                          >
                            {busyId === `${srv.serverId}:test` ? 'Testing…' : 'Test'}
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={async () => {
                              try {
                                await api.updateMcpOutboundServer(srv.serverId, { enabled: !srv.enabled });
                                await load();
                              } catch (err) { onError(err); }
                            }}
                          >
                            {srv.enabled ? 'Disable' : 'Enable'}
                          </button>
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            onClick={() => requestConfirm({
                              title: `Remove Outbound Server "${srv.name}"?`,
                              description: 'Disconnects the server if active and deletes its configuration from Maple.',
                              confirmLabel: 'Remove Server',
                              danger: true,
                              onConfirm: async () => {
                                await api.removeMcpOutboundServer(srv.serverId);
                                onInfo(`Removed outbound server '${srv.serverId}'.`);
                                await load();
                              }
                            })}
                          >
                            Remove
                          </button>
                        </div>
                      </div>
                      {secretServerId === srv.serverId && (
                        <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                          <label className="field" style={{ flex: 1, minWidth: 160 }}>
                            Secret Env Key Name
                            <input
                              type="text"
                              value={secretKeyName}
                              onChange={e => setSecretKeyName(e.target.value)}
                              placeholder="e.g. GOOGLE_ACCESS_TOKEN or BEARER_TOKEN"
                            />
                          </label>
                          <label className="field" style={{ flex: 2, minWidth: 220 }}>
                            Secret Value (write-only DPAPI)
                            <input
                              type="password"
                              autoComplete="new-password"
                              value={secretValue}
                              onChange={e => setSecretValue(e.target.value)}
                              placeholder="Stored encrypted; never displayed again"
                            />
                          </label>
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            disabled={savingSecret || !secretKeyName.trim() || !secretValue}
                            onClick={() => void handleSaveSecret(srv.serverId)}
                          >
                            {savingSecret ? 'Saving…' : 'Save Secret'}
                          </button>
                          {live?.hasSecrets && (
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => requestConfirm({
                                title: `Clear DPAPI secrets for "${srv.name}"?`,
                                description: 'Removes all stored encrypted secrets for this outbound MCP server.',
                                confirmLabel: 'Clear Secrets',
                                danger: true,
                                onConfirm: async () => {
                                  await api.clearOutboundMcpSecrets(srv.serverId);
                                  onInfo(`Cleared secrets for '${srv.serverId}'.`);
                                  await load();
                                }
                              })}
                            >
                              Clear All
                            </button>
                          )}
                        </div>
                      )}

                      {tools.length > 0 && (
                        <details style={{ marginTop: 8 }}>
                          <summary className="muted" style={{ cursor: 'pointer', fontSize: 12 }}>
                            Inspect {tools.length} discovered tool(s)
                          </summary>
                          <div className="table-wrap" style={{ marginTop: 8 }}>
                            <table className="table">
                              <thead>
                                <tr>
                                  <th>Namespaced Tool</th>
                                  <th>Description</th>
                                </tr>
                              </thead>
                              <tbody>
                                {tools.map(t => (
                                  <tr key={t.namespacedName}>
                                    <td className="mono">{t.namespacedName}</td>
                                    <td className="muted">{t.description || '—'}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </details>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: Inbound Clients & Presets */}
      {subTab === 'inbound' && (
        <div className="section-stack">
          {provisionedSecret && (
            <div className="banner banner-warn" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
              <div className="row-between">
                <strong>One-Time Token for &quot;{provisionedSecret.clientId}&quot; (shown once)</strong>
                <button type="button" className="btn btn-sm" onClick={() => setProvisionedSecret(null)}>Dismiss</button>
              </div>
              <div className="code-well" style={{ marginTop: 6 }}>
                <code>{provisionedSecret.token}</code>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => { void navigator.clipboard?.writeText(provisionedSecret.token); onInfo('Copied client token to clipboard.'); }}
                >
                  Copy
                </button>
              </div>
            </div>
          )}

          <form className="panel" onSubmit={handleProvisionClient}>
            <div className="panel-header">
              <h3>Provision Inbound MCP Client</h3>
              <span className="muted mono" style={{ fontSize: 11.5 }}>CLI: maple clients provision &lt;id&gt;</span>
            </div>
            <div className="grid-3" style={{ alignItems: 'end' }}>
              <label className="field">
                Client ID
                <input type="text" value={newClientId} onChange={e => setNewClientId(e.target.value)} placeholder="e.g. claude-code" required />
              </label>
              <label className="field">
                Display Name
                <input type="text" value={newClientName} onChange={e => setNewClientName(e.target.value)} placeholder="Claude Code Local" />
              </label>
              <div>
                <button type="submit" className="btn btn-primary" disabled={provisioning || !newClientId.trim()}>
                  {provisioning ? 'Provisioning…' : 'Provision Client'}
                </button>
              </div>
            </div>
          </form>

          <div className="panel">
            <div className="panel-header">
              <h3>Registered MCP Clients</h3>
              <span className="muted mono">{clients.filter(c => !c.revokedAt).length} active</span>
            </div>
            {clients.length === 0 ? (
              <div className="empty">No MCP clients registered yet.</div>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Client</th>
                      <th className="num-col">Gen</th>
                      <th>Access</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {clients.map(c => {
                      const access = clientAccessState(c.revokedAt);
                      return (
                        <tr key={c.clientId}>
                          <td>
                            <strong>{c.name || c.clientId}</strong>
                            <div className="mono muted" style={{ fontSize: 11 }}>{c.clientId}</div>
                          </td>
                          <td className="num-col mono">{c.generation}</td>
                          <td>
                            <span className={access.active ? 'status-text status-allow' : 'status-text status-deny'}>
                              {access.label}
                            </span>
                          </td>
                          <td>
                            {access.active ? (
                              <button
                                type="button"
                                className="btn btn-danger btn-sm"
                                onClick={() => requestConfirm({
                                  title: `Revoke Client "${c.clientId}"?`,
                                  description: 'Immediately invalidates this client token and revokes all grants issued to it.',
                                  confirmLabel: 'Revoke Client',
                                  danger: true,
                                  onConfirm: async () => {
                                    await api.revokeClient(c.clientId);
                                    onInfo(`Revoked client '${c.clientId}'.`);
                                    await load();
                                  }
                                })}
                              >
                                Revoke
                              </button>
                            ) : (
                              <span className="muted">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Zero-Secret Client Config Generator */}
          <form className="panel section-stack" onSubmit={handleGenerateConfig}>
            <div className="panel-header" style={{ marginBottom: 0 }}>
              <div>
                <h3>Client Config Generator (Claude, ChatGPT, Gemini &amp; Generic MCP)</h3>
                <p className="panel-subtitle">
                  Generate ready-to-paste MCP client snippets pointing at Maple Hub. Zero bearer tokens or secrets are ever embedded — supply tokens only via environment variables or OAuth.
                </p>
              </div>
              <span className="status-text status-allow">Zero Secrets Included</span>
            </div>

            <div className="grid-3" style={{ alignItems: 'end' }}>
              <label className="field">
                Registered Client
                <select value={genClientId} onChange={e => setGenClientId(e.target.value)}>
                  <option value="">— Select active client —</option>
                  {clients.filter(c => !c.revokedAt).map(c => (
                    <option key={c.clientId} value={c.clientId}>{c.name || c.clientId} ({c.clientId})</option>
                  ))}
                </select>
              </label>
              <label className="field">
                Target Client Format
                <select value={genFormat} onChange={e => setGenFormat(e.target.value)}>
                  {configFormats.length > 0 ? configFormats.map(f => (
                    <option key={f.id} value={f.id}>{f.name} ({f.transport})</option>
                  )) : (
                    <>
                      <option value="claude-desktop">Claude Desktop</option>
                      <option value="claude-code">Claude Code</option>
                      <option value="chatgpt">ChatGPT</option>
                      <option value="gemini-cli">Gemini CLI</option>
                      <option value="generic-http">Generic HTTP MCP</option>
                      <option value="generic-stdio">Generic Stdio MCP</option>
                    </>
                  )}
                </select>
              </label>
              <div>
                <button type="submit" className="btn btn-primary" disabled={!genClientId || generatingConfig}>
                  {generatingConfig ? 'Generating…' : 'Generate Config'}
                </button>
              </div>
            </div>

            {generatedConfig && (
              <div className="section-stack" style={{ gap: 10 }}>
                <div className="row-between">
                  <div className="mono muted" style={{ fontSize: 12 }}>
                    File: <strong>{generatedConfig.filename}</strong> · Transport: {generatedConfig.transport} · Client: {generatedConfig.clientId}
                  </div>
                  <div className="row">
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => { void navigator.clipboard?.writeText(generatedConfig.configText); onInfo('Copied client config JSON.'); }}
                    >
                      Copy Config
                    </button>
                    <button type="button" className="btn btn-sm" onClick={handleDownloadConfig}>
                      Download {generatedConfig.filename}
                    </button>
                  </div>
                </div>
                <pre className="code-block">{generatedConfig.configText}</pre>
                {generatedConfig.cliCommand && (
                  <div className="code-well">
                    <code>{generatedConfig.cliCommand}</code>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => { void navigator.clipboard?.writeText(generatedConfig.cliCommand!); onInfo('Copied setup command.'); }}
                    >
                      Copy CLI
                    </button>
                  </div>
                )}
                {generatedConfig.instructions.length > 0 && (
                  <div className="muted" style={{ fontSize: 12.5 }}>
                    {generatedConfig.instructions.map((step, i) => (
                      <div key={i}>{i + 1}. {step}</div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </form>

          <form className="panel section-stack" onSubmit={handleAddPreset}>
            <div className="panel-header" style={{ marginBottom: 0 }}>
              <h3>Inbound Connection Presets ({inboundLinks.length})</h3>
            </div>
            <div className="grid-3">
              <label className="field">
                Label
                <input type="text" value={presetLabel} onChange={e => setPresetLabel(e.target.value)} placeholder="Claude Code Workstation" required />
              </label>
              <label className="field">
                Client Type
                <select value={presetType} onChange={e => setPresetType(e.target.value as McpClientType)}>
                  <option value="claude-code">Claude Code</option>
                  <option value="claude-desktop">Claude Desktop</option>
                  <option value="chatgpt">ChatGPT</option>
                  <option value="gemini-cli">Gemini CLI</option>
                  <option value="custom">Custom</option>
                </select>
              </label>
              <label className="field">
                Transport
                <select value={presetTransport} onChange={e => setPresetTransport(e.target.value as McpInboundTransport)}>
                  <option value="stdio-http-proxy">stdio → HTTP proxy</option>
                  <option value="remote-oauth">Remote OAuth</option>
                  <option value="stdio">stdio</option>
                </select>
              </label>
            </div>
            <div className="row" style={{ alignItems: 'end' }}>
              <label className="field" style={{ flex: 1 }}>
                Endpoint URL
                <input type="text" value={presetEndpoint} onChange={e => setPresetEndpoint(e.target.value)} />
              </label>
              <button type="submit" className="btn btn-primary" disabled={!presetLabel.trim()}>Save Preset</button>
            </div>
            {inboundLinks.length > 0 && (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Label</th>
                      <th>Transport</th>
                      <th>Status</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {inboundLinks.map(l => {
                      const st = inboundPresetState(l);
                      return (
                        <tr key={l.linkId}>
                          <td>
                            <strong>{l.label}</strong>
                            <div className="mono muted" style={{ fontSize: 11 }}>{l.endpointUrl || l.clientType}</div>
                          </td>
                          <td className="muted">{transportLabel(l.transport)}</td>
                          <td><span className={st.tone === 'allow' ? 'status-text status-allow' : 'status-text status-neutral'}>{st.label}</span></td>
                          <td>
                            <button
                              type="button"
                              className="btn btn-danger btn-sm"
                              onClick={async () => {
                                try {
                                  await api.removeMcpInboundLink(l.linkId);
                                  await load();
                                } catch (err) { onError(err); }
                              }}
                            >
                              Remove
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </form>
        </div>
      )}

      {/* TAB: Skillful Plugins Hub */}
      {subTab === 'plugins' && (
        <PluginsHubPanel
          onError={onError}
          onInfo={onInfo}
          requestConfirm={requestConfirm}
        />
      )}

      {/* TAB: Non-MCP Web AI Browser Extension */}
      {subTab === 'extension' && (
        <BrowserExtensionPanel
          onError={onError}
          onInfo={onInfo}
          requestConfirm={requestConfirm}
        />
      )}

      {/* TAB: Devices & Maple Android Companion */}
      {subTab === 'devices' && (
        <DevicesConnectivityPanel
          onError={onError}
          onInfo={onInfo}
          requestConfirm={requestConfirm}
        />
      )}

      {/* TAB 3: Tunnels */}
      {subTab === 'tunnels' && (
        <form className="panel section-stack" onSubmit={handleSaveTunnels}>
          <div className="panel-header" style={{ marginBottom: 0 }}>
            <div>
              <h3>Remote Tunnel Metadata</h3>
              <p className="panel-subtitle">
                Configure Cloudflare Tunnel metadata for remote OAuth MCP clients. Tunnel secrets stay in Windows Credential Manager / DPAPI and are never shown here.
              </p>
            </div>
          </div>
          <label className="checkbox-label">
            <input type="checkbox" checked={cfEnabled} onChange={e => setCfEnabled(e.target.checked)} />
            Enable Cloudflare Tunnel in runtime configuration
          </label>
          <div className="grid-2">
            <label className="field">
              Tunnel Name
              <input type="text" value={cfName} onChange={e => setCfName(e.target.value)} placeholder="maple-home" />
            </label>
            <label className="field">
              HTTPS Public URL
              <input type="url" value={cfUrl} onChange={e => setCfUrl(e.target.value)} placeholder="https://maple.example.com" />
            </label>
          </div>
          <div>
            <button type="submit" className="btn btn-primary">Save Tunnel Configuration</button>
          </div>
        </form>
      )}
    </div>
  );
}
