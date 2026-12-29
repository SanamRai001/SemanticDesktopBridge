import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api';

type NocaStatus = Awaited<ReturnType<typeof api.nocaStatus>>;

export function NocaDesktopPanel({
  onError,
  onInfo,
}: {
  onError: (err: unknown) => void;
  onInfo: (msg: string) => void;
}) {
  const [status, setStatus] = useState<NocaStatus | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async ({ silent = false } = {}) => {
    try {
      const next = await api.nocaStatus();
      setStatus(next);
    } catch (err) {
      if (!silent) onError(err);
    }
  }, [onError]);

  useEffect(() => {
    void refresh({ silent: true });
    const id = window.setInterval(() => void refresh({ silent: true }), 5000);
    return () => window.clearInterval(id);
  }, [refresh]);

  const handleStart = async () => {
    setBusy(true);
    try {
      const next = await api.nocaStart();
      setStatus(next);
      onInfo(`NOCA desktop controller ready on ${next.host}:${next.port}.`);
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleStop = async () => {
    setBusy(true);
    try {
      await api.nocaStop();
      await refresh({ silent: true });
      onInfo('NOCA desktop controller stopped.');
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  const isReady = Boolean(status?.ready);
  const isRunning = Boolean(status?.running);
  const badgeClass = isReady
    ? 'badge badge-allow'
    : isRunning
      ? 'badge badge-ask'
      : 'badge';
  const badgeLabel = isReady ? 'Ready' : isRunning ? 'Starting…' : 'Stopped';
  const readyCount = status?.components?.filter((c) => c.status === 'ready').length ?? 0;

  return (
    <div className="panel section-stack">
      <div className="panel-header">
        <div>
          <h3>Desktop Controller (NVIDIA NOCA)</h3>
          <p className="muted" style={{ marginTop: 4, fontSize: 13 }}>
            Preferred native Windows controller — state-bound <strong>SendInput</strong> (real{' '}
            <code>Ctrl+T</code> / hotkeys, drag, scroll) + <strong>UIA</strong> snapshots.
            No yellow border, no time limit. Uses your Rank 3 grant below.
          </p>
        </div>
        <div className="row" style={{ gap: 6 }}>
          <span className={badgeClass}>{badgeLabel}</span>
          {status?.components && status.components.length > 0 && (
            <span className="badge">{readyCount}/{status.components.length} ready</span>
          )}
        </div>
      </div>

      <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        {!isRunning && !isReady ? (
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void handleStart()}>
            {busy ? 'Starting…' : 'Start NOCA Desktop'}
          </button>
        ) : (
          <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void handleStop()}>
            {busy ? 'Stopping…' : 'Stop NOCA Desktop'}
          </button>
        )}
        <button type="button" className="btn" disabled={busy} onClick={() => void refresh()}>
          Refresh
        </button>
        {status && (
          <span className="muted mono" style={{ fontSize: 12 }}>
            https://{status.host}:{status.port}{status.pid ? ` · PID ${status.pid}` : ''}
          </span>
        )}
      </div>

      {status?.lastError && !isReady && (
        <div className="banner banner-error" style={{ fontSize: 12 }}>
          {status.lastError}
        </div>
      )}
    </div>
  );
}
