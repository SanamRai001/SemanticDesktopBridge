import { useCallback, useEffect, useState } from 'react';
import {
  api,
  type AdapterStatusRecord,
  type RuntimeStatusResponse
} from '../api';
import { LifecycleControls, type LifecycleConfirmRequest } from '../LifecycleControls';
import type { TabId } from '../navigation';

function formatUptime(ms: number | null | undefined): string {
  if (!Number.isFinite(ms) || !ms || ms < 0) return '—';
  const secs = Math.floor(ms / 1000);
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function toneForStatus(status: string): string {
  if (['current', 'ready', 'RUNNING', 'active'].includes(status)) return 'status-text status-allow';
  if (['degraded', 'stale', 'unknown', 'STARTING', 'RECOVERING'].includes(status)) return 'status-text status-ask';
  if (['disabled', 'unavailable', 'missing', 'STOPPED', 'FAILED'].includes(status)) return 'status-text status-deny';
  return 'status-text status-neutral';
}

export function OverviewView({
  onNavigate,
  onError,
  onInfo,
  requestConfirm,
  onSessionInvalidated
}: {
  onNavigate: (tab: TabId) => void;
  onError: (err: unknown) => void;
  onInfo: (msg: string) => void;
  requestConfirm: (req: LifecycleConfirmRequest) => void;
  onSessionInvalidated: (msg: string) => void;
}) {
  const [runtime, setRuntime] = useState<RuntimeStatusResponse | null>(null);
  const [adapters, setAdapters] = useState<AdapterStatusRecord[]>([]);
  const [activeGrantCount, setActiveGrantCount] = useState<number | null>(null);
  const [activeClientCount, setActiveClientCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [rotating, setRotating] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [rt, ad, gr, cl] = await Promise.all([
        api.getRuntimeStatus(),
        api.getAdapters().catch(() => ({ adapters: [] })),
        api.listGrants().catch(() => ({ grants: [] })),
        api.listClients().catch(() => ({ clients: [] }))
      ]);
      setRuntime(rt);
      setAdapters(ad.adapters || []);
      setActiveGrantCount((gr.grants || []).filter(g => g.status === 'ACTIVE').length);
      setActiveClientCount((cl.clients || []).filter(c => !c.revokedAt).length);
    } catch (err) {
      onError(err);
    } finally {
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => { void load(); }, [load]);

  function handleRotateBootstrap() {
    requestConfirm({
      title: 'Rotate Bootstrap Token?',
      description: 'Generates a fresh owner bootstrap token and rewrites maple-control-bootstrap.token atomically. Your current browser session remains signed in unless you log out.',
      confirmLabel: 'Rotate Token',
      onConfirm: async () => {
        setRotating(true);
        try {
          const res = await api.rotateBootstrapToken(false);
          onInfo(`Bootstrap token rotated at ${new Date(res.rotatedAt).toLocaleTimeString()}.`);
        } finally {
          setRotating(false);
        }
      }
    });
  }

  return (
    <div className="section-stack">
      <div className="page-header">
        <div>
          <h2>Runtime Overview</h2>
          <p>
            Single-plane status of Maple Hub, supervisor lifecycle, execution adapters, and owner session security.
          </p>
        </div>
        <div className="row">
          <button type="button" className="btn" onClick={handleRotateBootstrap} disabled={rotating}>
            {rotating ? 'Rotating…' : 'Rotate Bootstrap Token'}
          </button>
          <button type="button" className="btn btn-primary" onClick={() => void load()} disabled={loading}>
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </div>

      {/* Primary KPI Strip */}
      <div className="kpi-strip">
        <div className="kpi-cell">
          <div className="kpi-label">Hub Process</div>
          <div className="kpi-value">{runtime ? `PID ${runtime.hub.pid}` : '—'}</div>
          <div className="kpi-meta">Uptime {formatUptime(runtime?.hub.uptimeMs)}</div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Registry &amp; Code</div>
          <div className="kpi-value">
            <span className={toneForStatus(runtime?.registry.status || 'unknown')}>
              {runtime?.registry.status || '—'}
            </span>
          </div>
          <div className="kpi-meta">Code freshness: {runtime?.codeFreshness.status || '—'}</div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Active Grants</div>
          <div className="kpi-value">{activeGrantCount ?? '—'}</div>
          <div className="kpi-meta">
            <button type="button" className="btn btn-ghost btn-sm" style={{ padding: 0, height: 'auto' }} onClick={() => onNavigate('permissions')}>
              Manage permissions →
            </button>
          </div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">MCP Clients</div>
          <div className="kpi-value">{activeClientCount ?? '—'}</div>
          <div className="kpi-meta">
            <button type="button" className="btn btn-ghost btn-sm" style={{ padding: 0, height: 'auto' }} onClick={() => onNavigate('mcp')}>
              Open MCP &amp; Integrations →
            </button>
          </div>
        </div>
      </div>

      {runtime?.codeFreshness.status === 'stale' && (
        <div className="banner banner-warn">
          <div>
            <strong>Source files changed on disk since Hub start:</strong>{' '}
            <span className="mono">{runtime.codeFreshness.staleFiles.join(', ')}</span>. Restart the Gateway below to load updated code.
          </div>
        </div>
      )}

      {/* Supervisor Lifecycle Controls */}
      <LifecycleControls
        onLifecycleChange={load}
        onError={onError}
        onInfo={onInfo}
        requestConfirm={requestConfirm}
        onSessionInvalidated={onSessionInvalidated}
      />

      {/* Execution Adapters Matrix */}
      <div className="panel">
        <div className="panel-header">
          <div>
            <h3>Execution Adapters</h3>
            <p className="panel-subtitle">
              Live preflight health across Maple&apos;s workspace, terminal, browser, desktop UIA, and outbound MCP adapters.
            </p>
          </div>
          <span className="muted mono">
            {adapters.filter(a => a.status === 'ready').length}/{adapters.length} ready
          </span>
        </div>
        {adapters.length === 0 ? (
          <div className="empty">No adapter diagnostics reported.</div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Adapter</th>
                  <th>Domain</th>
                  <th>Status</th>
                  <th>Capabilities</th>
                  <th>Live Detail</th>
                </tr>
              </thead>
              <tbody>
                {adapters.map(a => (
                  <tr key={a.id}>
                    <td>
                      <strong>{a.name}</strong>
                      <div className="mono muted" style={{ fontSize: 11 }}>{a.id}</div>
                    </td>
                    <td className="muted">{a.domain}</td>
                    <td>
                      <span className={toneForStatus(a.status)}>{a.status}</span>
                    </td>
                    <td className="mono muted" style={{ fontSize: 11.5 }}>{a.capabilities.join(', ')}</td>
                    <td style={{ fontSize: 12.5 }}>{a.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Runtime Components Table */}
      {runtime && runtime.components.length > 0 && (
        <div className="panel">
          <div className="panel-header">
            <h3>Registered Runtime Processes</h3>
            <span className="muted mono">
              Dispatcher: {runtime.agentDispatcherAvailable ? 'ready' : 'unavailable'}
            </span>
          </div>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Role</th>
                  <th>Lifecycle</th>
                  <th className="num-col">PID</th>
                  <th className="num-col">Port</th>
                  <th>Liveness</th>
                </tr>
              </thead>
              <tbody>
                {runtime.components.map(c => (
                  <tr key={`${c.role}-${c.pid}`}>
                    <td>
                      <strong>{c.role}</strong>
                      {c.isCurrentHub && <span className="muted"> · current</span>}
                    </td>
                    <td><span className={toneForStatus(c.lifecycle)}>{c.lifecycle}</span></td>
                    <td className="num-col mono">{c.pid}</td>
                    <td className="num-col mono">{c.port ?? '—'}</td>
                    <td>
                      <span className={c.alive === true ? 'status-text status-allow' : c.alive === false ? 'status-text status-deny' : 'status-text status-neutral'}>
                        {c.alive === true ? 'Alive' : c.alive === false ? 'Dead' : 'Unknown'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
