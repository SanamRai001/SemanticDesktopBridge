import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type ClientRecord } from '../../api';
import { supervisorApi, type SupervisorLifecycleState } from '../../supervisorApi';
import type { ConfigRuntime, McpInboundLink, McpOutboundServer } from '../../configContracts';
import { EmptyState, LoadingState, StatusBadge, UnavailableState } from '../../components/AsyncState';
import {
  clientAccessState,
  gatewayAvailability,
  inboundPresetState,
  mcpEndpointUrl,
  outboundServerTarget,
  transportLabel
} from './mcpPresentation.ts';

type Loadable<T> = { state: 'loading' | 'ready' | 'error'; data: T };

const EMPTY_CLIENTS: Loadable<ClientRecord[]> = { state: 'loading', data: [] };
const EMPTY_INBOUND: Loadable<McpInboundLink[]> = { state: 'loading', data: [] };
const EMPTY_OUTBOUND: Loadable<McpOutboundServer[]> = { state: 'loading', data: [] };
const LIFECYCLE_TIMEOUT_MS = 8000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('request_timeout')), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err) => { clearTimeout(timer); reject(err); }
    );
  });
}

function formatTimestamp(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
}

export function McpView({
  onInfo,
  requestConfirm
}: {
  onInfo?: (message: string) => void;
  requestConfirm: (request: {
    title: string;
    description: string;
    confirmLabel: string;
    onConfirm: () => Promise<void>;
  }) => void;
}) {
  const [clients, setClients] = useState<Loadable<ClientRecord[]>>(EMPTY_CLIENTS);
  const [inbound, setInbound] = useState<Loadable<McpInboundLink[]>>(EMPTY_INBOUND);
  const [outbound, setOutbound] = useState<Loadable<McpOutboundServer[]>>(EMPTY_OUTBOUND);
  const [runtime, setRuntime] = useState<Loadable<ConfigRuntime | null>>({ state: 'loading', data: null });
  const [lifecycle, setLifecycle] = useState<Loadable<SupervisorLifecycleState | null>>({ state: 'loading', data: null });
  const [refreshedAt, setRefreshedAt] = useState<number | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const loadIdRef = useRef(0);

  const load = useCallback((): Promise<void> => {
    const loadId = ++loadIdRef.current;
    const apply = <R, T>(promise: Promise<R>, setter: (next: Loadable<T>) => void, ready: (value: R) => Loadable<T>, failed: Loadable<T>): Promise<void> => {
      return promise.then(
        (value) => { if (loadIdRef.current === loadId) setter(ready(value)); },
        () => { if (loadIdRef.current === loadId) setter(failed); }
      );
    };

    setClients((current) => ({ state: 'loading', data: current.data }));
    setInbound((current) => ({ state: 'loading', data: current.data }));
    setOutbound((current) => ({ state: 'loading', data: current.data }));
    setRuntime((current) => ({ state: 'loading', data: current.data }));
    setLifecycle((current) => ({ state: 'loading', data: current.data }));

    // Each section settles independently so one slow dependency cannot hold the whole page.
    const requests = [
      apply(api.listClients(), setClients, (res) => ({ state: 'ready', data: res.clients }), { state: 'error', data: [] }),
      apply(api.getConfigRuntime(), setRuntime, (res) => ({ state: 'ready', data: res.runtime }), { state: 'error', data: null }),
      apply(api.listMcpInboundLinks(), setInbound, (res) => ({ state: 'ready', data: res.links }), { state: 'error', data: [] }),
      apply(api.listMcpOutboundServers(), setOutbound, (res) => ({ state: 'ready', data: res.servers }), { state: 'error', data: [] }),
      apply(
        withTimeout(supervisorApi.getStatus(), LIFECYCLE_TIMEOUT_MS),
        setLifecycle,
        (res) => ({ state: 'ready', data: res.state }),
        { state: 'error', data: null }
      )
    ];

    return Promise.allSettled(requests).then(() => {
      if (loadIdRef.current === loadId) setRefreshedAt(Date.now());
    });
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const endpoint = mcpEndpointUrl(runtime.data);
  const gatewayState = lifecycle.data?.gateway.state || null;
  const availability = gatewayAvailability(gatewayState);
  const gatewayTone = availability === 'available' ? 'allow' : availability === 'starting' ? 'ask' : availability === 'unavailable' ? 'deny' : 'neutral';
  const gatewayLabel = availability === 'available' ? 'Gateway running' : availability === 'starting' ? 'Gateway starting' : availability === 'unavailable' ? 'Gateway stopped' : 'Gateway state unknown';

  function revoke(client: ClientRecord) {
    requestConfirm({
      title: 'Revoke MCP client access?',
      description: `The bearer token for "${client.name}" (${client.clientId}) stops working immediately. Existing grants and OAuth bindings for this client are revoked. This cannot be undone.`,
      confirmLabel: 'Revoke Client',
      onConfirm: async () => {
        setRevokingId(client.clientId);
        try {
          const result = await api.revokeClient(client.clientId);
          onInfo?.(`Client ${client.clientId} revoked${result.revokedGrants ? ` with ${result.revokedGrants} grant(s)` : ''}.`);
          await load();
        } finally {
          setRevokingId(null);
        }
      }
    });
  }

  return (
    <section aria-labelledby="mcp-page-heading">
      <div className="page-header">
        <div>
          <h2 id="mcp-page-heading">MCP</h2>
          <p>Live inbound client access, plus saved MCP configuration records.</p>
        </div>
        <button type="button" className="btn" onClick={() => void load()}>
          Refresh
        </button>
      </div>

      <div className="card">
        <div className="section-heading">
          <div>
            <h3>Inbound MCP runtime</h3>
            <p className="muted">Loopback Streamable HTTP endpoint with per-client Bearer authentication.</p>
          </div>
          <StatusBadge tone={gatewayTone}>{gatewayLabel}</StatusBadge>
        </div>

        <dl className="mcp-status-grid">
          <div>
            <dt>Local endpoint</dt>
            <dd className="mono">
              {runtime.state === 'error'
                ? 'Unavailable'
                : endpoint || (runtime.state === 'loading' ? 'Loading…' : 'Not configured')}
            </dd>
          </div>
          <div>
            <dt>Authentication</dt>
            <dd>Bearer token required</dd>
          </div>
          <div>
            <dt>Remote OAuth</dt>
            <dd className="mono">
              {runtime.state === 'error'
                ? 'Unavailable'
                : runtime.data?.oauthPublicUrl || 'Not configured'}
            </dd>
          </div>
          <div>
            <dt>Remote access</dt>
            <dd>
              {lifecycle.state !== 'ready'
                ? 'Unknown'
                : lifecycle.data?.tunnel.enabled
                  ? `Tunnel ${lifecycle.data.tunnel.state.toLowerCase()}`
                  : 'Tunnel disabled'}
            </dd>
          </div>
        </dl>

        {lifecycle.state === 'error' && (
          <p className="mcp-inline-warning" role="status">
            Gateway state could not be read. The endpoint may still be reachable; refresh to check again.
          </p>
        )}
      </div>

      <div className="card">
        <div className="section-heading">
          <div>
            <h3>Clients with access</h3>
            <p className="muted">Provisioned MCP clients from the gateway token store. Revocation applies immediately.</p>
          </div>
        </div>

        {clients.state === 'loading' ? (
          <LoadingState label="Loading MCP clients…" />
        ) : clients.state === 'error' ? (
          <UnavailableState
            title="Client access unavailable"
            detail="The Control API did not return the client list."
            onRetry={() => void load()}
          />
        ) : clients.data.length === 0 ? (
          <EmptyState>No MCP clients are provisioned. Use the Maple auth CLI to create a client before connecting a remote assistant.</EmptyState>
        ) : (
          <table className="table" aria-label="MCP clients with access">
            <thead>
              <tr>
                <th>Client</th>
                <th>Client ID</th>
                <th>State</th>
                <th>Generation</th>
                <th>Created</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {clients.data.map((client) => {
                const access = clientAccessState(client.revokedAt);
                const busy = revokingId === client.clientId;
                return (
                  <tr key={client.clientId}>
                    <td>{client.name}</td>
                    <td className="mono">{client.clientId}</td>
                    <td><StatusBadge tone={access.tone}>{access.label}</StatusBadge></td>
                    <td className="mono">{client.generation}</td>
                    <td className="mono">{formatTimestamp(client.createdAt)}</td>
                    <td>
                      {access.active ? (
                        <button
                          type="button"
                          className="btn btn-danger"
                          disabled={busy}
                          onClick={() => revoke(client)}
                        >
                          {busy ? 'Revoking…' : 'Revoke'}
                        </button>
                      ) : (
                        <span className="muted">No access</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <div className="card">
        <div className="section-heading">
          <div>
            <h3>Saved inbound link presets</h3>
            <p className="muted">
              Records stored by the configuration service. The gateway does not currently apply these records to live
              authentication or OAuth linking, so they are inventory only.
            </p>
          </div>
          <StatusBadge tone="neutral">Configuration only</StatusBadge>
        </div>

        {inbound.state === 'loading' ? (
          <LoadingState label="Loading inbound presets…" />
        ) : inbound.state === 'error' ? (
          <UnavailableState
            title="Inbound presets unavailable"
            detail="The configuration API did not return saved inbound links."
            onRetry={() => void load()}
          />
        ) : inbound.data.length === 0 ? (
          <EmptyState>No inbound link presets are saved.</EmptyState>
        ) : (
          <table className="table" aria-label="Saved inbound link presets">
            <thead>
              <tr>
                <th>Label</th>
                <th>Client type</th>
                <th>Transport</th>
                <th>Endpoint</th>
                <th>Config state</th>
              </tr>
            </thead>
            <tbody>
              {inbound.data.map((link) => {
                const state = inboundPresetState(link);
                return (
                  <tr key={link.linkId}>
                    <td>{link.label}</td>
                    <td>{link.clientType}</td>
                    <td>{transportLabel(link.transport)}</td>
                    <td className="mono">{link.endpointUrl || '—'}</td>
                    <td><StatusBadge tone={state.tone}>{state.label}</StatusBadge></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <div className="card">
        <div className="section-heading">
          <div>
            <h3>Outbound MCP servers</h3>
            <p className="muted">
              Server definitions stored by the configuration API. This build has no outbound MCP client or transport,
              so Maple does not connect to these servers yet.
            </p>
          </div>
          <StatusBadge tone="ask">Runtime unavailable</StatusBadge>
        </div>

        {outbound.state === 'loading' ? (
          <LoadingState label="Loading outbound servers…" />
        ) : outbound.state === 'error' ? (
          <UnavailableState
            title="Outbound server records unavailable"
            detail="The configuration API did not return saved outbound servers."
            onRetry={() => void load()}
          />
        ) : outbound.data.length === 0 ? (
          <EmptyState>No outbound server records are saved.</EmptyState>
        ) : (
          <table className="table" aria-label="Saved outbound MCP servers">
            <thead>
              <tr>
                <th>Name</th>
                <th>Transport</th>
                <th>Target</th>
                <th>Config state</th>
              </tr>
            </thead>
            <tbody>
              {outbound.data.map((server) => (
                <tr key={server.serverId}>
                  <td>{server.name}</td>
                  <td>{transportLabel(server.transport)}</td>
                  <td className="mono">{outboundServerTarget(server)}</td>
                  <td>
                    <StatusBadge tone={server.enabled ? 'allow' : 'neutral'}>
                      {server.enabled ? 'Enabled in config' : 'Disabled in config'}
                    </StatusBadge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {refreshedAt && (
        <p className="muted" role="status">
          Last refreshed {formatTimestamp(refreshedAt)}.
        </p>
      )}
    </section>
  );
}
