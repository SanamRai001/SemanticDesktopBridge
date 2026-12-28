import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api';

type FreefallStatus = Awaited<ReturnType<typeof api.freefallStatus>>;

export function FreefallBridgePanel({
  onError,
  onInfo
}: {
  onError: (err: unknown) => void;
  onInfo: (msg: string) => void;
}) {
  const [status, setStatus] = useState<FreefallStatus | null>(null);
  const [appName, setAppName] = useState('');
  const [pollStale, setPollStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [axBusy, setAxBusy] = useState(false);
  const [axOutput, setAxOutput] = useState<string | null>(null);
  const pollInFlight = useRef(false);

  const refresh = useCallback(async () => {
    try {
      const next = await api.freefallStatus();
      setStatus(next);
      setPollStale(false);
    } catch (err) {
      onError(err);
    }
  }, [onError]);

  useEffect(() => {
    void refresh();
    const id = window.setInterval(() => {
      if (pollInFlight.current) return;
      pollInFlight.current = true;
      void api.freefallStatus()
        .then(next => {
          setStatus(next);
          setPollStale(false);
        })
        .catch(() => {
          setPollStale(true);
        })
        .finally(() => {
          pollInFlight.current = false;
        });
    }, 4000);
    return () => window.clearInterval(id);
  }, [refresh]);

  const handleConnect = async () => {
    setBusy(true);
    try {
      await api.freefallLaunchClient({});
      onInfo('Connected full desktop via Freefall. Press Esc twice or click Disconnect anytime to stop.');
      await refresh();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async () => {
    setBusy(true);
    try {
      await api.freefallStop();
      setAxOutput(null);
      onInfo('Desktop disconnected.');
      await refresh();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleQuery = async (windowsOnly: boolean) => {
    setAxBusy(true);
    try {
      const res = await api.freefallQueryAx(
        windowsOnly ? { windowsOnly: true } : { app: appName.trim() || undefined }
      );
      setAxOutput(JSON.stringify(res.result, null, 2));
    } catch (err) {
      onError(err);
    } finally {
      setAxBusy(false);
    }
  };

  const clientFailed = Boolean(!status?.connected && !status?.clientProc?.running && status?.clientProc?.lastLine && status.clientProc.lastLine !== 'Launching…');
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
            <h3>Desktop Control (Freefall)</h3>
            <p className="muted" style={{ marginTop: 4, fontSize: 13 }}>
              Full Windows desktop control through Maple with no time limit. Press <strong>Esc twice</strong> or click <strong>Disconnect</strong> anytime to stop.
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
              {busy ? 'Connecting…' : 'Connect Desktop'}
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
          <button type="button" className="btn" onClick={refresh} disabled={busy}>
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
              Password managers are blocked automatically. Actions (<code className="mono">maple_freefall_act</code>) support up to 20 batched steps.
            </p>
          </div>
        </div>

        <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label className="field" style={{ flex: '1 1 200px' }}>
            <span>Filter App (optional)</span>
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
            onClick={() => handleQuery(true)}
          >
            {axBusy ? 'Querying…' : 'Inspect Windows'}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!status?.connected || axBusy}
            onClick={() => handleQuery(false)}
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
