import { useCallback, useEffect, useState } from 'react';
import {
  api,
  type AdapterStatusRecord,
  type QualificationReport,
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
  if (['current', 'ready', 'RUNNING', 'active', 'PASS'].includes(status)) return 'status-text status-allow';
  if (['degraded', 'stale', 'unknown', 'STARTING', 'RECOVERING', 'WARN'].includes(status)) return 'status-text status-ask';
  if (['disabled', 'unavailable', 'missing', 'STOPPED', 'FAILED', 'FAIL'].includes(status)) return 'status-text status-deny';
  if (status === 'deferred') return 'status-text status-deferred';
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
  const [qualification, setQualification] = useState<QualificationReport | null>(null);
  const [activeGrantCount, setActiveGrantCount] = useState<number | null>(null);
  const [activeClientCount, setActiveClientCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [rotating, setRotating] = useState(false);
  const [qualifying, setQualifying] = useState(false);
  const [showDiagnostics, setShowDiagnostics] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [rt, ad, gr, cl, qual] = await Promise.all([
        api.getRuntimeStatus(),
        api.getAdapters().catch(() => ({ adapters: [] })),
        api.listGrants().catch(() => ({ grants: [] })),
        api.listClients().catch(() => ({ clients: [] })),
        api.getQualificationStatus().catch(() => ({ qualification: null }))
      ]);
      setRuntime(rt);
      setAdapters(ad.adapters || []);
      setActiveGrantCount((gr.grants || []).filter(g => g.status === 'ACTIVE').length);
      setActiveClientCount((cl.clients || []).filter(c => !c.revokedAt).length);
      setQualification(qual.qualification || null);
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

  async function handleRunQualification() {
    setQualifying(true);
    try {
      const res = await api.runQualification();
      setQualification(res.qualification);
      onInfo(
        `Qualification complete: ${res.qualification.overall} (${res.qualification.summary.passed} pass, ${res.qualification.summary.warned} warn, ${res.qualification.summary.failed} fail).`
      );
    } catch (err) {
      onError(err);
    } finally {
      setQualifying(false);
    }
  }

  const readyAdapters = adapters.filter(a => a.status === 'ready').length;
  const deferredAdapters = adapters.filter(a => a.status === 'deferred').length;

  return (
    <div className="section-stack">
      <div className="page-header">
        <div>
          <h2>Runtime Overview</h2>
          <p>
            Live status of Maple Hub, supervisor lifecycle, active grants, and connected clients.
          </p>
        </div>
        <div className="row">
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
            <button type="button" className="btn btn-ghost btn-sm" style={{ padding: 0, height: 'auto' }} onClick={() => onNavigate('connect')}>
              Open Connect →
            </button>
          </div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">System Health</div>
          <div className="kpi-value">
            <span className={toneForStatus(qualification?.overall || runtime?.registry.status || 'unknown')}>
              {qualification?.overall || runtime?.registry.status || '—'}
            </span>
          </div>
          <div className="kpi-meta">
            {readyAdapters}/{adapters.length} adapters ready · code {runtime?.codeFreshness.status || '—'}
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

      {/* Collapsible Advanced Diagnostics Bar */}
      <div className="disclosure-bar">
        <div className="disclosure-meta">
          <span className="disclosure-title">System Diagnostics, QA Gates &amp; Adapters</span>
          <span className="disclosure-sub">
            {qualification
              ? `${qualification.overall} (${qualification.summary.passed}/${qualification.summary.total} gates)`
              : 'Qualification not evaluated'}{' '}
            · {readyAdapters}/{adapters.length} adapters ready · {runtime?.components.length || 0} processes
          </span>
        </div>
        <div className="row">
          {showDiagnostics && (
            <button type="button" className="btn btn-sm" onClick={handleRotateBootstrap} disabled={rotating}>
              {rotating ? 'Rotating…' : 'Rotate Bootstrap Token'}
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm"
            aria-expanded={showDiagnostics}
            onClick={() => setShowDiagnostics(v => !v)}
          >
            {showDiagnostics ? 'Hide Diagnostics' : 'Show Diagnostics'}
          </button>
        </div>
      </div>

      {showDiagnostics && (
      <div className="section-stack">
      {/* Release Qualification Scorecard */}
      <div className="panel">
        <div className="panel-header">
          <div>
            <h3>Release Qualification Scorecard</h3>
            <p className="panel-subtitle">
              Cross-platform contract verification across Rank 2 Git, fail-closed receipts, desktop/browser guards, MCP bridge, and host platform readiness.
            </p>
          </div>
          <div className="row">
            <span className="muted mono" style={{ fontSize: 11.5 }}>CLI: maple doctor --qualify</span>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => void handleRunQualification()}
              disabled={qualifying}
            >
              {qualifying ? 'Running Gates…' : 'Run Qualification'}
            </button>
          </div>
        </div>
        {!qualification ? (
          <div className="empty">Qualification report unavailable. Click Run Qualification to evaluate all 6 release gates.</div>
        ) : (
          <div className="section-stack">
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Core Gate</th>
                    <th>Domain</th>
                    <th>Status</th>
                    <th className="num-col">Checks</th>
                    <th>Detail</th>
                  </tr>
                </thead>
                <tbody>
                  {qualification.gates.map(g => {
                    const passedChecks = g.checks.filter(c => c.pass).length;
                    return (
                      <tr key={g.id}>
                        <td>
                          <strong>{g.name}</strong>
                          <div className="mono muted" style={{ fontSize: 11 }}>{g.id}</div>
                        </td>
                        <td className="muted">{g.domain}</td>
                        <td>
                          <span className={toneForStatus(g.status)}>{g.status}</span>
                        </td>
                        <td className="num-col mono">{passedChecks}/{g.checks.length}</td>
                        <td style={{ fontSize: 12.5 }}>{g.detail}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {qualification.acceptanceGates && qualification.acceptanceGates.length > 0 && (
              <div className="section-stack">
                <div className="panel-header" style={{ marginBottom: 0 }}>
                  <h4>Master Brief Acceptance Criteria (Gates A–H)</h4>
                  {qualification.acceptanceSummary && (
                    <span className="muted mono" style={{ fontSize: 12 }}>
                      {qualification.acceptanceSummary.passed} pass · {qualification.acceptanceSummary.warned} host-pending · {qualification.acceptanceSummary.failed} fail
                    </span>
                  )}
                </div>
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Gate</th>
                        <th>Status</th>
                        <th>Verification</th>
                        <th>Summary</th>
                      </tr>
                    </thead>
                    <tbody>
                      {qualification.acceptanceGates.map(ag => (
                        <tr key={ag.code}>
                          <td>
                            <strong>Gate {ag.code} · {ag.name}</strong>
                          </td>
                          <td><span className={toneForStatus(ag.status)}>{ag.status}</span></td>
                          <td className="mono muted" style={{ fontSize: 11.5 }}>{ag.verificationLevel}</td>
                          <td style={{ fontSize: 12.5 }}>{ag.detail}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {qualification.liveVerificationChecklist && qualification.liveVerificationChecklist.length > 0 && (
              <div className="section-stack">
                <h4>Live Hardware Acceptance Checklist (Windows PC &amp; Android Device)</h4>
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Check</th>
                        <th>Host Requirement</th>
                        <th>Steps</th>
                      </tr>
                    </thead>
                    <tbody>
                      {qualification.liveVerificationChecklist.map(item => (
                        <tr key={item.id}>
                          <td><strong>{item.title}</strong></td>
                          <td className="mono muted" style={{ fontSize: 11.5 }}>{item.status}</td>
                          <td style={{ fontSize: 12.5 }}>{item.steps}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Execution Adapters Matrix */}
      <div className="panel">
        <div className="panel-header">
          <div>
            <h3>Execution Adapters</h3>
            <p className="panel-subtitle">
              Live preflight health across Maple&apos;s active execution adapters and honestly reported deferred roadmap domains.
            </p>
          </div>
          <span className="muted mono">
            {readyAdapters} ready · {deferredAdapters} deferred · {adapters.length} total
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
      )}
    </div>
  );
}
