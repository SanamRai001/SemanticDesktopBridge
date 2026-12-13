import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type RuntimeStatusResponse } from '../api';
import { LifecycleControls, type LifecycleConfirmRequest } from '../LifecycleControls';

function formatDuration(ms: number | null | undefined): string {
  if (!Number.isFinite(ms) || ms === null || ms === undefined) return 'Unavailable';
  const totalSeconds = Math.floor(Math.max(0, ms) / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return hours + 'h ' + minutes + 'm';
  if (minutes > 0) return minutes + 'm ' + seconds + 's';
  return seconds + 's';
}

function formatTime(value: number | null | undefined): string {
  if (!Number.isFinite(value) || !value) return 'Unavailable';
  return new Date(value).toLocaleString();
}

function stateLabel(value: string | null | undefined): string {
  if (value === 'current') return 'Current';
  if (value === 'degraded') return 'Degraded';
  if (value === 'stale') return 'Stale';
  if (value === 'unknown') return 'Unknown';
  if (value === 'missing') return 'Not reported';
  return value || 'Unknown';
}

function stateClass(value: string | null | undefined): string {
  if (value === 'current' || value === 'RUNNING' || value === 'true') return 'badge badge-allow';
  if (value === 'degraded' || value === 'stale' || value === 'false' || value === 'DEGRADED' || value === 'STOPPED') return 'badge badge-deny';
  return 'badge badge-ask';
}

function runtimeReasonMessage(code: string): string {
  const messages: Record<string, string> = {
    registry_record_missing: 'No supervisor registry record is available.',
    supervisor_not_alive: 'The recorded supervisor process is not running.',
    hub_pid_mismatch: 'The Hub process does not match the PID recorded by the supervisor.',
    hub_record_missing: 'The supervisor registry has no Hub process record.',
    source_runtime_drift: 'Runtime source files changed after startup. Use Restart Gateway for Hub files or Full Restart when supervisor source changed.',
    supervisor_source_drift: 'unified-local-supervisor.cjs changed after the supervisor started. Use Full Restart to replace the supervisor process.',
    source_freshness_unknown: 'Source freshness could not be verified because runtime metadata or source files are unavailable.',
    process_liveness_unknown: 'One or more process-liveness checks could not be completed.',
    component_process_not_alive: 'At least one registered component process is not running.',
    component_lifecycle_degraded: 'At least one registered component reports a degraded lifecycle.',
    component_lifecycle_stopped: 'At least one registered component reports a stopped lifecycle.'
  };
  return messages[code] || 'Runtime diagnostic: ' + code.replaceAll('_', ' ') + '.';
}

export function RuntimeStatusView({
  onError,
  onInfo,
  requestConfirm,
  onSessionInvalidated
}: {
  onError: (err: unknown) => void;
  onInfo?: (message: string) => void;
  requestConfirm?: (request: LifecycleConfirmRequest) => void;
  onSessionInvalidated?: (message: string) => void;
}) {
  const [status, setStatus] = useState<RuntimeStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [lastCheckedAt, setLastCheckedAt] = useState<number | null>(null);
  const [refreshSignal, setRefreshSignal] = useState(0);
  const inFlight = useRef(false);
  const errorNotified = useRef(false);

  const refresh = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const result = await api.getRuntimeStatus();
      setStatus(result);
      setLastCheckedAt(Date.now());
      errorNotified.current = false;
    } catch (err) {
      if (!errorNotified.current) {
        errorNotified.current = true;
        onError(err);
      }
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 15000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const registry = status?.registry;
  const supervisor = status?.supervisor;
  const hub = status?.hub;
  const freshness = status?.codeFreshness;
  const dispatcherReady = status?.agentDispatcherAvailable === true;

  return (
    <section className="runtime-view">
      <div className="page-header">
        <div>
          <h2>Runtime Status</h2>
          <p>Understand whether Maple is running, degraded, or serving older code.</p>
        </div>
        <button
          type="button"
          className="btn"
          onClick={() => {
            setLoading(true);
            setRefreshSignal(n => n + 1);
            void refresh();
          }}
          disabled={loading}
        >
          {loading ? 'Checking…' : 'Refresh'}
        </button>
      </div>

      <LifecycleControls
        refreshSignal={refreshSignal}
        onLifecycleChange={refresh}
        onError={onError}
        onInfo={onInfo}
        requestConfirm={requestConfirm}
        onSessionInvalidated={onSessionInvalidated}
      />

      <div className="grid-2 runtime-summary">
        <div className="card runtime-summary-card">
          <div>
            <span className="muted">Hub connection</span>
            <strong>{status ? 'Control API reachable' : loading ? 'Checking connection' : 'Connection unavailable'}</strong>
            <p className="muted">{status ? 'Last successful response from the local Hub.' : 'Waiting for a response from the local Hub.'}</p>
          </div>
          <span className={status ? 'badge badge-allow' : loading ? 'badge badge-ask' : 'badge badge-deny'}>
            {status ? 'Connected' : loading ? 'Checking' : 'Unavailable'}
          </span>
        </div>
        <div className="card runtime-summary-card">
          <div>
            <span className="muted">Supervisor registry</span>
            <strong>{stateLabel(registry?.status)}</strong>
            <p className="muted">
              {registry?.generation ? 'Generation ' + registry.generation : 'No current runtime record'}
              {registry?.updatedAtMs ? ' · Updated ' + formatTime(registry.updatedAtMs) : ''}
            </p>
          </div>
          <span className={stateClass(registry?.status)}>{stateLabel(registry?.status)}</span>
        </div>
      </div>

      {registry?.reasonCodes?.length ? (
        <div className="banner banner-error" role="status" aria-live="polite">
          <strong>Runtime needs attention</strong>
          <ul>
            {registry.reasonCodes.map((code) => <li key={code}>{runtimeReasonMessage(code)}</li>)}
          </ul>
        </div>
      ) : null}
      {status && !dispatcherReady && (
        <div className="banner banner-error" role="status">
          The task dispatcher is unavailable. Maple can show and manage stored tasks, but new tasks cannot be executed right now.
        </div>
      )}

      <div className="card">
        <div className="runtime-card-heading">
          <h3>Components</h3>
          <span className="muted">Process liveness is checked locally by the Hub</span>
        </div>
        {!registry || status?.components.length === 0 ? (
          <p className="muted">No supervisor component records are available. The Hub connection above is independently confirmed.</p>
        ) : (
          <div className="runtime-components">
            {status.components.map((component) => (
              <div className="runtime-component" key={component.role}>
                <div className="runtime-component-info">
                  <strong>
                    {component.role === 'supervisor' ? 'Runtime Supervisor'
                      : component.role === 'hub' ? 'Maple Hub'
                      : component.role === 'native-child' ? 'Native Child'
                      : component.role === 'ui' ? 'Control Center UI'
                      : component.role === 'tunnel' ? 'Remote Tunnel'
                      : component.role}
                  </strong>
                  <span className="muted">
                    {component.port ? 'Port ' + component.port : component.role === 'hub' && component.isCurrentHub ? 'This active Hub session' : 'Local process'}
                  </span>
                </div>
                <div className="runtime-component-state">
                  <span className={stateClass(component.lifecycle)}>{component.lifecycle}</span>
                  <span className={stateClass(String(component.alive))}>
                    {component.alive === true ? 'Process exists' : component.alive === false ? 'Process not found' : 'Liveness unknown'}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="grid-2">
        <div className="card">
          <h3>Code freshness</h3>
          <div className="runtime-freshness">
            <span className={stateClass(freshness?.status)}>{stateLabel(freshness?.status)}</span>
            <span className="muted">Compared source-file modification times with the recorded runtime start.</span>
          </div>
          {freshness?.staleFiles?.length ? (
            <ul className="runtime-stale-files">
              {freshness.staleFiles.map((file) => <li key={file}>{file}</li>)}
            </ul>
          ) : (
            <p className="muted">{freshness?.status === 'current' ? 'No newer tracked runtime source files were detected.' : 'Freshness could not be established from the available metadata.'}</p>
          )}
        </div>
        <div className="card">
          <h3>Execution readiness</h3>
          <div className="runtime-freshness">
            <span className={stateClass(status ? String(dispatcherReady) : undefined)}>{!status ? 'Checking' : dispatcherReady ? 'Ready' : 'Unavailable'}</span>
            <span className="muted">Agent task dispatcher</span>
          </div>
          <p className="muted">
            {!status
              ? 'Waiting for the Hub to report task readiness.'
              : dispatcherReady
                ? 'The Hub reports that the agent loop is accepting tasks.'
                : 'The Hub reports no active task dispatcher. Task creation should fail clearly rather than pretending work has started.'}
          </p>
        </div>
      </div>

      <details className="card runtime-diagnostics">
        <summary>Runtime diagnostics</summary>
        <dl className="runtime-diagnostics-grid">
          <dt>Supervisor PID</dt><dd>{supervisor?.pid ?? 'Unavailable'}</dd>
          <dt>Supervisor process</dt><dd>{supervisor?.alive === true ? 'Present' : supervisor?.alive === false ? 'Not found' : 'Unknown'}</dd>
          <dt>Hub PID</dt><dd>{hub?.pid ?? 'Unavailable'}</dd>
          <dt>Component PIDs</dt><dd>{status?.components.map(component => component.role + ': ' + component.pid).join(', ') || 'Unavailable'}</dd>
          <dt>Hub uptime</dt><dd>{formatDuration(hub?.uptimeMs)}</dd>
          <dt>Hub matches registry</dt><dd>{hub?.matchesRegistry === true ? 'Yes' : hub?.matchesRegistry === false ? 'No' : 'Unknown'}</dd>
          <dt>Runtime started</dt><dd>{formatTime(registry?.startedAtMs)}</dd>
          <dt>Registry updated</dt><dd>{formatTime(registry?.updatedAtMs)}</dd>
          <dt>Last checked</dt><dd>{formatTime(lastCheckedAt)}</dd>
        </dl>
      </details>

      <p className="muted runtime-footer">
        Refreshes automatically every 15 seconds. Lifecycle actions are serialized by the supervisor and only act on
        child processes it owns.
      </p>
    </section>
  );
}
