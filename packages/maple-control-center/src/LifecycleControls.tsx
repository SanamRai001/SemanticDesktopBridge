import { useCallback, useEffect, useRef, useState } from 'react';
import {
  supervisorApi,
  lifecycleActionMessage,
  lifecycleFailureNotice,
  lifecycleOutcomeNotice,
  LifecycleApiError,
  type LifecycleNotice,
  type SupervisorLifecycleState
} from './supervisorApi';

export interface LifecycleConfirmRequest {
  title: string;
  description: string;
  confirmLabel: string;
  onConfirm: () => Promise<void>;
}

interface LifecycleControlsProps {
  compact?: boolean;
  refreshSignal?: number;
  onLifecycleChange?: () => void | Promise<void>;
  onError?: (err: unknown) => void;
  onInfo?: (message: string) => void;
  requestConfirm?: (request: LifecycleConfirmRequest) => void;
  onSessionInvalidated?: (message: string) => void;
}

const POLL_MS = 4000;

function stateBadgeClass(state: string | null | undefined): string {
  if (state === 'RUNNING') return 'badge badge-allow';
  if (state === 'STARTING' || state === 'RECOVERING' || state === 'STOPPING' || state === 'UNKNOWN') return 'badge badge-ask';
  if (state === 'DEGRADED' || state === 'FAILED') return 'badge badge-deny';
  return 'badge badge-neutral';
}

function friendlyReason(reason: string | null | undefined): string {
  if (!reason) return '';
  const map: Record<string, string> = {
    not_started: 'The Gateway has not been started in this supervisor session.',
    manual_stop: 'Stopped deliberately from the Control Center.',
    manual_restart: 'Restarted deliberately from the Control Center.',
    hub_exited_unexpectedly: 'The Gateway exited unexpectedly; recovery is running.',
    recovery_exhausted: 'Recovery attempts were exhausted. Start the Gateway again or check the logs.',
    native_child_not_running: 'The Gateway is up but its native execution child is not running.',
    stop_unconfirmed: 'The Gateway did not acknowledge a graceful stop; the process was terminated.',
    supervisor_shutdown: 'Maple is shutting down.'
  };
  if (map[reason]) return map[reason];
  if (reason.startsWith('start_failed')) return 'The last Gateway start failed. The supervisor remains available.';
  if (reason.startsWith('recovery_attempt_')) return 'Recovery is retrying the Gateway.';
  return reason.replaceAll('_', ' ');
}

export function LifecycleControls({
  compact = false,
  refreshSignal = 0,
  onLifecycleChange,
  onError,
  onInfo,
  requestConfirm,
  onSessionInvalidated
}: LifecycleControlsProps) {
  const [state, setState] = useState<SupervisorLifecycleState | null>(null);
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<LifecycleNotice | null>(null);
  const inFlight = useRef(false);

  const refresh = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const result = await supervisorApi.getStatus();
      setState(result.state);
      setUnavailable(null);
    } catch (err) {
      setUnavailable(lifecycleActionMessage(err));
      if (err instanceof LifecycleApiError && err.status !== 503) {
        onError?.(err);
      }
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    if (refreshSignal > 0) {
      void refresh();
    }
  }, [refreshSignal, refresh]);

  const run = useCallback(async (
    action: 'start' | 'stop' | 'restart' | 'full-restart' | 'shutdown',
    successMessage: string
  ) => {
    setBusy(action);
    setNotice(null);
    try {
      const call = action === 'start' ? supervisorApi.start()
        : action === 'stop' ? supervisorApi.stop()
          : action === 'restart' ? supervisorApi.restart()
            : action === 'full-restart' ? supervisorApi.fullRestart()
              : supervisorApi.shutdown();
      const result = await call;
      const outcomeNotice = lifecycleOutcomeNotice(
        action,
        result.decision,
        successMessage,
        result.state?.gateway.state ?? null
      );
      setNotice(outcomeNotice);
      if (outcomeNotice.kind === 'info') {
        onInfo?.(outcomeNotice.message);
      } else if (outcomeNotice.kind === 'error') {
        // Surface unconfirmed shutdowns in the global banner as errors, not info.
        onError?.(new Error(outcomeNotice.message));
      }
      if (result.reauthenticationRequired && action !== 'shutdown') {
        onSessionInvalidated?.(
          action === 'full-restart'
            ? 'Full Maple restart initiated. Wait a few seconds for the new supervisor and Gateway to come up, then sign in again.'
            : action === 'restart'
              ? 'Gateway restarted. Hub sessions are not persisted — sign in again with your bootstrap token.'
              : 'Gateway started. Sign in again with your bootstrap token.'
        );
      }
    } catch (err) {
      setNotice(lifecycleFailureNotice(err));
      onError?.(err);
    } finally {
      setBusy(null);
      if (action !== 'shutdown' && action !== 'full-restart') {
        await refresh();
        await onLifecycleChange?.();
      }
    }
  }, [onError, onInfo, onLifecycleChange, onSessionInvalidated, refresh]);

  const confirmAndRun = useCallback((
    action: 'stop' | 'restart' | 'full-restart' | 'shutdown',
    title: string,
    description: string,
    confirmLabel: string,
    successMessage: string
  ) => {
    const execute = async () => { await run(action, successMessage); };
    if (requestConfirm) {
      requestConfirm({ title, description, confirmLabel, onConfirm: execute });
    } else {
      void execute();
    }
  }, [requestConfirm, run]);

  const gatewayState = state?.gateway.state ?? 'UNKNOWN';
  const supervisorState = state?.supervisor.state ?? 'UNKNOWN';
  const transition = state?.transition ?? null;
  const canStart = !transition && !busy && ['STOPPED', 'FAILED', 'DEGRADED'].includes(gatewayState);
  const canStop = !transition && !busy && ['RUNNING', 'DEGRADED', 'RECOVERING'].includes(gatewayState);
  const canRestart = !transition && !busy && ['RUNNING', 'DEGRADED'].includes(gatewayState);

  if (compact) {
    return (
      <div className="card lifecycle-card lifecycle-compact">
        <div className="lifecycle-heading">
          <h3>Maple lifecycle</h3>
          <div className="row" style={{ gap: 6 }}>
            <span className={stateBadgeClass(gatewayState)}>Gateway {gatewayState}</span>
            {state?.tunnel && (
              <span className={stateBadgeClass(state.tunnel.state)}>Tunnel {state.tunnel.state}</span>
            )}
          </div>
        </div>
        {unavailable ? (
          <p className="muted lifecycle-note">{unavailable}</p>
        ) : (
          <p className="muted lifecycle-note">
            Supervisor {supervisorState}. Gateway {gatewayState}
            {state?.gateway.reason ? ` — ${friendlyReason(state.gateway.reason)}` : '.'}
          </p>
        )}
        {notice && (
          <p
            className={`lifecycle-notice lifecycle-notice-${notice.kind}`}
            role={notice.kind === 'info' ? 'status' : 'alert'}
          >
            {notice.message}
          </p>
        )}
        <div className="lifecycle-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={!canStart || Boolean(unavailable && gatewayState === 'UNKNOWN')}
            onClick={() => void run('start', 'Gateway started. Sign in above to continue.')}
          >
            {busy === 'start' ? 'Starting…' : gatewayState === 'RUNNING' ? 'Gateway running' : 'Start Gateway'}
          </button>
          {gatewayState === 'RUNNING' && (
            <span className="muted lifecycle-hint">Sign in above to manage Maple.</span>
          )}
        </div>
        {unavailable && (
          <p className="muted lifecycle-note">
            If Maple is not running at all, start it from the Maple launcher.
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="card lifecycle-card">
      <div className="runtime-card-heading">
        <h3>Lifecycle</h3>
        <span className="muted">Supervisor-owned, loopback-only control endpoint</span>
      </div>
      <div className="lifecycle-levels">
        <div className="lifecycle-level">
          <span className="muted">Supervisor</span>
          <span className={stateBadgeClass(supervisorState)}>{supervisorState}</span>
          <span className="muted mono">{state?.supervisor.pid ?? '—'}</span>
        </div>
        <div className="lifecycle-level">
          <span className="muted">Gateway</span>
          <span className={stateBadgeClass(gatewayState)}>{gatewayState}</span>
          <span className="muted mono">{state?.gateway.pid ?? '—'}</span>
        </div>
        <div className="lifecycle-level">
          <span className="muted">Native child</span>
          <span className={stateBadgeClass(state?.nativeChild.state)}>{state?.nativeChild.state ?? 'UNKNOWN'}</span>
          <span className="muted mono">{state?.nativeChild.pid ?? '—'}</span>
        </div>
        <div className="lifecycle-level">
          <span className="muted">Control Center</span>
          <span className={stateBadgeClass(state?.controlCenter.state)}>{state?.controlCenter.state ?? 'UNKNOWN'}</span>
          <span className="muted mono">{state?.controlCenter.pid ?? '—'}</span>
        </div>
        <div className="lifecycle-level">
          <span className="muted">Tunnel</span>
          <span className={stateBadgeClass(state?.tunnel.state)}>{state?.tunnel.state ?? 'UNKNOWN'}</span>
          <span className="muted mono">{state?.tunnel.pid ?? '—'}</span>
        </div>
      </div>
      {unavailable ? (
        <div className="banner banner-error" role="status">{unavailable}</div>
      ) : state?.gateway.reason ? (
        <p className="muted lifecycle-note">{friendlyReason(state.gateway.reason)}</p>
      ) : null}
      {notice && (
        <p
          className={`lifecycle-notice lifecycle-notice-${notice.kind}`}
          role={notice.kind === 'info' ? 'status' : 'alert'}
        >
          {notice.message}
        </p>
      )}
      {transition && (
        <p className="muted lifecycle-note" role="status">
          {transition.action} in progress since {new Date(transition.startedAtMs).toLocaleTimeString()}.
        </p>
      )}
      <div className="lifecycle-actions">
        <button type="button" className="btn btn-primary" disabled={!canStart} onClick={() => void run('start', 'Gateway started.')}>
          {busy === 'start' ? 'Starting…' : 'Start Gateway'}
        </button>
        <button
          type="button"
          className="btn"
          disabled={!canStop}
          onClick={() => confirmAndRun(
            'stop',
            'Stop the Gateway?',
            'This stops the Maple Gateway and its native execution child. The supervisor and Control Center stay available so you can start again.',
            'Stop Gateway',
            'Gateway stopped. The supervisor and Control Center remain available.'
          )}
        >
          {busy === 'stop' ? 'Stopping…' : 'Stop Gateway'}
        </button>
        <button
          type="button"
          className="btn"
          disabled={!canRestart}
          onClick={() => confirmAndRun(
            'restart',
            'Restart the Gateway?',
            'This restarts only the Gateway and its native child. The supervisor PID stays the same. Hub sessions are cleared, so you will need to sign in again.',
            'Restart Gateway',
            'Gateway restarted.'
          )}
        >
          {busy === 'restart' ? 'Restarting…' : 'Restart Gateway'}
        </button>
        <button
          type="button"
          className="btn"
          disabled={Boolean(busy) || Boolean(transition) || supervisorState === 'STOPPED'}
          onClick={() => confirmAndRun(
            'full-restart',
            'Full Restart (Supervisor + Gateway)?',
            'This shuts down the current supervisor, Gateway, and Control Center, then starts a fresh supervisor process loading current source files. Wait a few seconds and reload.',
            'Full Restart',
            'Full Maple restart initiated. A new supervisor process is starting.'
          )}
        >
          {busy === 'full-restart' ? 'Restarting Maple…' : 'Full Restart'}
        </button>
        <button
          type="button"
          className="btn btn-danger"
          disabled={Boolean(busy) || Boolean(transition) || supervisorState === 'STOPPED'}
          onClick={() => confirmAndRun(
            'shutdown',
            'Shut down Maple?',
            'This stops the tunnel, the Gateway, its native child, the Control Center, and exits the supervisor. Start Maple again from Maple.cmd.',
            'Shut Down Maple',
            'Maple shut down confirmed. Supervisor is exiting.'
          )}
        >
          {busy === 'shutdown' ? 'Shutting down…' : 'Shut Down Maple'}
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => {
            setLoading(true);
            void refresh();
            void onLifecycleChange?.();
          }}
          disabled={loading || Boolean(busy)}
        >
          {loading ? 'Checking…' : 'Refresh'}
        </button>
      </div>
      <p className="muted lifecycle-note">
        A Hub-served static UI cannot start a stopped Hub; this control requires the local Vite Control Center.
      </p>
    </div>
  );
}
