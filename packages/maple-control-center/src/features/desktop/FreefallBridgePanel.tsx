import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import type { ConfirmRequest } from '../../components/ConfirmDialog';

type FreefallStatus = Awaited<ReturnType<typeof api.freefallStatus>>;

export function FreefallBridgePanel({
  onError,
  onInfo,
  requestConfirm
}: {
  onError: (err: unknown) => void;
  onInfo: (msg: string) => void;
  requestConfirm?: (req: ConfirmRequest) => void;
}) {
  const [status, setStatus] = useState<FreefallStatus | null>(null);
  const [appName, setAppName] = useState('');
  const [pollStale, setPollStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [axBusy, setAxBusy] = useState(false);
  const [axOutput, setAxOutput] = useState<string | null>(null);
  const pollInFlight = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const refresh = useCallback(async ({ silent = false } = {}) => {
    try {
      const next = await api.freefallStatus();
      if (!mountedRef.current) return;
      setStatus(next);
      setPollStale(false);
    } catch (err) {
      if (!mountedRef.current) return;
      setPollStale(true);
      if (!silent) onError(err);
    }
  }, [onError]);

  useEffect(() => {
    void refresh();
    const id = window.setInterval(() => {
      if (pollInFlight.current) return;
      pollInFlight.current = true;
      void api.freefallStatus()
        .then(next => {
          if (!mountedRef.current) return;
          setStatus(next);
          setPollStale(false);
        })
        .catch(() => {
          if (!mountedRef.current) return;
          setPollStale(true);
        })
        .finally(() => {
          pollInFlight.current = false;
        });
    }, 4000);
    return () => window.clearInterval(id);
  }, [refresh]);

  const doConnect = async () => {
    setBusy(true);
    try {
      await api.freefallLaunchClient({});
      if (!mountedRef.current) return;
      onInfo('Launching Freefall desktop client… waiting for connection.');
      await refresh({ silent: true });
    } catch (err) {
      if (mountedRef.current) onError(err);
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleConnect = () => {
    const req: ConfirmRequest = {
      title: 'Share full screen with Maple (Freefall)?',
      description:
        'This starts Freefall in full-screen guide mode with no automatic time limit so Maple can observe your desktop UI. ' +
        'Guide mode supports read-only inspection (not unattended clicking). ' +
        'Press Esc twice or click Disconnect anytime to stop.',
      confirmLabel: 'Connect Desktop',
      onConfirm: doConnect
    };
    if (requestConfirm) requestConfirm(req);
    else void doConnect();
  };

  const handleDisconnect = async () => {
    setBusy(true);
    try {
      await api.freefallStop();
      if (!mountedRef.current) return;
      setAxOutput(null);
      onInfo('Desktop disconnected.');
      await refresh({ silent: true });
    } catch (err) {
      if (mountedRef.current) onError(err);
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleQuery = async (windowsOnly: boolean) => {
    setAxBusy(true);
    try {
      const res = await api.freefallQueryAx(
        windowsOnly ? { windowsOnly: true } : { app: appName.trim() || undefined }
      );
      if (mountedRef.current) setAxOutput(JSON.stringify(res.result, null, 2));
    } catch (err) {
      if (mountedRef.current) onError(err);
    } finally {
      if (mountedRef.current) setAxBusy(false);
    }
  };

  const clientFailed = Boolean(!status?.connected && !status?.clientProc?.running && status?.clientProc?.failed === true);
  const isActive = Boolean(status?.connected || status?.clientProc?.running);
  const badgeClass = status?.connected
    ? 'badge badge-allow'
    : clientFailed
      ? 'badge badge-deny'
      : status?.clientProc?.running
        ? 'badge badge-ask'
        : 'badge badge-neutral';
  const badgeLabel = status?.connected
    ? 'Connected'
    : clientFailed
      ? 'Failed'
      : status?.clientProc?.running
        ? 'Connecting…'
        : 'Disconnected';

  return (
    <div className="section-stack">
      <div className="panel section-stack">
        <div className="panel-header">
          <div>
            <h3>Desktop Bridge (Freefall)</h3>
            <p className="muted" style={{ marginTop: 4, fontSize: 13 }}>
              Shares your Windows screen with Maple in <strong>guide</strong> mode (UI inspection; no time limit).
              Press <strong>Esc twice</strong> or click <strong>Disconnect</strong> anytime to stop.
            </p>
          </div>
          <div className="row" style={{ gap: 6 }}>
            <span className={badgeClass}>{badgeLabel}</span>
            {pollStale && (
              <span className="badge badge-ask" title="Last background refresh failed — showing last known state">
                Stale
              </span>
            )}
          </div>
        </div>

        <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          {!isActive ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={handleConnect}
            >
              {busy ? 'Launching…' : 'Connect Desktop'}
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-danger"
              disabled={busy}
              onClick={handleDisconnect}
            >
              {busy ? 'Disconnecting…' : 'Disconnect'}
            </button>
          )}
          <button type="button" className="btn" onClick={() => void refresh()} disabled={busy}>
            Refresh
          </button>
        </div>

        {!status?.connected && status?.clientProc?.lastLine && (
          <div className={clientFailed ? 'banner banner-error' : 'muted mono'} style={{ fontSize: 12 }}>
            {status.clientProc.lastLine}
          </div>
        )}

        {status?.connected && (
          <div className="grid-3" style={{ gap: 10 }}>
            <div className="panel" style={{ padding: 10 }}>
              <div className="muted" style={{ fontSize: 11 }}>Scope</div>
              <div className="mono" style={{ marginTop: 2 }}>{status.session?.target_app || 'Full desktop'}</div>
            </div>
            <div className="panel" style={{ padding: 10 }}>
              <div className="muted" style={{ fontSize: 11 }}>Mode</div>
              <div className="mono" style={{ marginTop: 2 }}>{status.session?.mode || 'guide'}</div>
            </div>
            <div className="panel" style={{ padding: 10 }}>
              <div className="muted" style={{ fontSize: 11 }}>Latest Frame</div>
              <div className="mono" style={{ marginTop: 2 }}>
                {status.hasFrame
                  ? `#${status.frameMeta?.seq ?? '?'} · ${status.frameBytes} B`
                  : 'No frames yet'}
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="panel section-stack">
        <div className="panel-header">
          <div>
            <h3>Inspect Windows &amp; Apps</h3>
            <p className="muted" style={{ marginTop: 4, fontSize: 13 }}>
              Password managers are blocked from inspection and cleared from stored frames when foregrounded.
            </p>
          </div>
        </div>

        <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label className="field" style={{ flex: '1 1 200px' }}>
            <span>App Name (for Inspect UI only)</span>
            <input
              type="text"
              value={appName}
              placeholder="All apps (or e.g. capcut, notepad)"
              onChange={e => setAppName(e.target.value)}
            />
          </label>
          <button
            type="button"
            className="btn"
            disabled={!status?.connected || axBusy}
            onClick={() => void handleQuery(true)}
          >
            {axBusy ? 'Querying…' : 'Inspect All Windows'}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!status?.connected || axBusy}
            onClick={() => void handleQuery(false)}
          >
            {axBusy ? 'Querying…' : 'Inspect UI'}
          </button>
        </div>

        {!status?.connected && (
          <div className="empty">Click <strong>Connect Desktop</strong> above to start live inspection.</div>
        )}

        {axOutput && (
          <pre
            className="mono"
            style={{
              margin: 0,
              padding: 12,
              maxHeight: 320,
              overflow: 'auto',
              fontSize: 12,
              background: 'var(--surface-subtle)',
              borderRadius: 'var(--radius-md)'
            }}
          >
            {axOutput}
          </pre>
        )}
      </div>
    </div>
  );
}
