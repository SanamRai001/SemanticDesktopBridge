import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type NocaBrowserStatus } from '../../api';

type NocaStatus = Awaited<ReturnType<typeof api.nocaStatus>>;

function formatExecutableStem(executablePath: string | null | undefined): string {
  if (!executablePath) return 'Not detected';
  const base = executablePath.split(/[\\/]/).pop() || '';
  const stem = base.replace(/\.exe$/i, '').trim();
  return stem || 'Configured';
}

export function NocaDesktopPanel({
  onError,
  onInfo,
}: {
  onError: (err: unknown) => void;
  onInfo: (msg: string) => void;
}) {
  const [status, setStatus] = useState<NocaStatus | null>(null);
  const [browserStatus, setBrowserStatus] = useState<NocaBrowserStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [browserBusy, setBrowserBusy] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refreshDesktop = useCallback(async ({ silent = false } = {}) => {
    try {
      const next = await api.nocaStatus();
      if (mountedRef.current) setStatus(next);
    } catch (err) {
      if (!silent && mountedRef.current) onError(err);
    }
  }, [onError]);

  const refreshBrowser = useCallback(async ({ silent = false } = {}) => {
    try {
      const next = await api.nocaBrowserStatus();
      if (mountedRef.current) setBrowserStatus(next);
    } catch (err) {
      if (!silent && mountedRef.current) onError(err);
    }
  }, [onError]);

  useEffect(() => {
    void Promise.allSettled([
      refreshDesktop({ silent: true }),
      refreshBrowser({ silent: true }),
    ]);
    const id = window.setInterval(() => {
      void Promise.allSettled([
        refreshDesktop({ silent: true }),
        refreshBrowser({ silent: true }),
      ]);
    }, 5000);
    return () => window.clearInterval(id);
  }, [refreshDesktop, refreshBrowser]);

  const handleStart = async () => {
    setBusy(true);
    try {
      const next = await api.nocaStart();
      if (!mountedRef.current) return;
      setStatus(next);
      onInfo(`NOCA desktop controller ready on ${next.host}:${next.port}.`);
    } catch (err) {
      if (mountedRef.current) onError(err);
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleStop = async () => {
    setBusy(true);
    try {
      await api.nocaStop();
      await refreshDesktop({ silent: true });
      if (mountedRef.current) onInfo('NOCA desktop controller stopped.');
    } catch (err) {
      if (mountedRef.current) onError(err);
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleBrowserStart = async () => {
    setBrowserBusy(true);
    try {
      const next = await api.nocaBrowserStart();
      if (!mountedRef.current) return;
      setBrowserStatus(next);
      onInfo(`NOCA browser controller ready on ${next.host}:${next.port}.`);
    } catch (err) {
      if (mountedRef.current) onError(err);
    } finally {
      if (mountedRef.current) setBrowserBusy(false);
    }
  };

  const handleBrowserStop = async () => {
    setBrowserBusy(true);
    try {
      await api.nocaBrowserStop();
      await refreshBrowser({ silent: true });
      if (mountedRef.current) onInfo('NOCA browser controller stopped.');
    } catch (err) {
      if (mountedRef.current) onError(err);
    } finally {
      if (mountedRef.current) setBrowserBusy(false);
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

  const browserReady = Boolean(browserStatus?.ready);
  const browserRunning = Boolean(browserStatus?.running);
  const browserBadgeClass = browserReady
    ? 'badge badge-allow'
    : browserRunning
      ? 'badge badge-ask'
      : 'badge';
  const browserBadgeLabel = browserReady ? 'Ready' : browserRunning ? 'Starting…' : 'Stopped';
  const activeSessions = browserStatus?.activeSessions ?? 0;
  const maxSessions = browserStatus?.maxSessions ?? 5;
  const browserHost = browserStatus?.host ?? '127.0.0.1';
  const browserPort = browserStatus?.port ?? 8001;
  const executableStem = formatExecutableStem(browserStatus?.executablePath);

  return (
    <div className="section-stack">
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
          <button type="button" className="btn" disabled={busy} onClick={() => void refreshDesktop()}>
            Refresh
          </button>
          {status && (
            <span className="muted mono" style={{ fontSize: 12 }}>
              https://{status.host}:{status.port}{status.pid ? ` · PID ${status.pid}` : ''}
            </span>
          )}
        </div>

        {status?.cleanupUnknown === true && (
          <div className="banner banner-error" style={{ fontSize: 12 }}>
            <strong>Cleanup unverified (<code>cleanup_unknown</code>):</strong>{' '}
            NOCA could not verify held key or mouse button cleanup after an action.
            Stop and restart NOCA Desktop or inspect hardware input state before dispatching further actions.
          </div>
        )}

        {status?.lastError && !isReady && (
          <div className="banner banner-error" style={{ fontSize: 12 }}>
            {status.lastError}
          </div>
        )}
      </div>

      <div className="panel section-stack">
        <div className="panel-header">
          <div>
            <h3>Browser Controller (NVIDIA NOCA · Chromium/CDP)</h3>
            <p className="muted" style={{ marginTop: 4, fontSize: 13 }}>
              Dedicated loopback Chromium/CDP controller for state-bound web navigation, tab inspection,
              and DOM interactions. Uses your Rank 3 browser grant.
            </p>
          </div>
          <div className="row" style={{ gap: 6 }}>
            <span className={browserBadgeClass}>{browserBadgeLabel}</span>
            <span className="badge tabular">
              {activeSessions}/{maxSessions} sessions
            </span>
          </div>
        </div>

        <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          {!browserRunning && !browserReady ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled={browserBusy}
              onClick={() => void handleBrowserStart()}
            >
              {browserBusy ? 'Starting…' : 'Start NOCA Browser'}
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-danger"
              disabled={browserBusy}
              onClick={() => void handleBrowserStop()}
            >
              {browserBusy ? 'Stopping…' : 'Stop NOCA Browser'}
            </button>
          )}
          <button
            type="button"
            className="btn"
            disabled={browserBusy}
            onClick={() => void refreshBrowser()}
          >
            Refresh
          </button>
          <span className="muted mono" style={{ fontSize: 12 }}>
            https://{browserHost}:{browserPort}
            {browserStatus?.pid ? ` · PID ${browserStatus.pid}` : ''}
            {browserStatus ? ` · ${executableStem}` : ''}
          </span>
        </div>

        {browserStatus?.lastError && (
          <div className="banner banner-error" style={{ fontSize: 12 }}>
            {browserStatus.lastError}
          </div>
        )}
      </div>
    </div>
  );
}
