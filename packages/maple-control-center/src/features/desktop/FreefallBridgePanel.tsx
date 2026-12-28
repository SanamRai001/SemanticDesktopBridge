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
  const [port, setPort] = useState('8765');
  const [appName, setAppName] = useState('notepad');
  const [pollStale, setPollStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [axBusy, setAxBusy] = useState(false);
  const [axOutput, setAxOutput] = useState<string | null>(null);
  const pollInFlight = useRef(false);
  const appEditedRef = useRef(false);

  const refresh = useCallback(async () => {
    try {
      const next = await api.freefallStatus();
      setStatus(next);
      setPollStale(false);
      if (!appEditedRef.current && next.connected && next.session?.target_app) {
        setAppName(next.session.target_app);
      }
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
          if (!appEditedRef.current && next.connected && next.session?.target_app) {
            setAppName(next.session.target_app);
          }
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

  const parsedPort = Number(port);
  const validPort = Number.isInteger(parsedPort) && parsedPort >= 1024 && parsedPort <= 65535;
  const connectUrl = status?.url || `ws://127.0.0.1:${validPort ? parsedPort : 8765}/v1/session`;
  const targetApp = appName.trim() || 'notepad';
  const cliCommand = `freefall-windows.exe --brain ${connectUrl} --mode dry-run --private ${targetApp} --text "inspect" --seconds 300`;

  const handleStart = async () => {
    if (!validPort) return;
    setBusy(true);
    try {
      await api.freefallStart({ port: parsedPort });
      onInfo(`Freefall bridge listening on ws://127.0.0.1:${parsedPort}/v1/session.`);
      await refresh();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleStop = async () => {
    setBusy(true);
    try {
      await api.freefallStop();
      setAxOutput(null);
      onInfo('Freefall bridge stopped.');
      await refresh();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(cliCommand);
      onInfo('Copied freefall-windows dry-run command.');
    } catch (err) {
      onError(err);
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

  const badgeClass = status?.connected
    ? 'badge badge-allow'
    : status?.listening
      ? 'badge badge-ask'
      : 'badge badge-neutral';
  const badgeLabel = status?.connected
    ? 'Connected'
    : status?.listening
      ? 'Waiting for client'
      : 'Stopped';

  return (
    <div className="section-stack">
      <div className="panel section-stack">
        <div className="panel-header">
          <div>
            <h3>Freefall Desktop Bridge (Windows)</h3>
            <p className="muted" style={{ marginTop: 4, fontSize: 13 }}>
              Loopback-only WebSocket endpoint speaking <code className="mono">freefall-protocol.v1.json</code>.
              Starts stopped by default; <code className="mono">maple_freefall_act</code> stays Rank 3 owner-gated.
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

        <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label className="field" style={{ width: 130 }}>
            <span>Loopback Port</span>
            <input
              type="number"
              min={1024}
              max={65535}
              value={port}
              disabled={Boolean(status?.listening) || busy}
              onChange={e => setPort(e.target.value)}
            />
          </label>
          {!status?.listening ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !validPort}
              onClick={handleStart}
            >
              {busy ? 'Starting…' : 'Start Bridge'}
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-danger"
              disabled={busy}
              onClick={handleStop}
            >
              {busy ? 'Stopping…' : 'Stop Bridge'}
            </button>
          )}
          <button type="button" className="btn" onClick={refresh} disabled={busy}>
            Refresh
          </button>
        </div>

        <div className="panel" style={{ background: 'var(--surface-subtle)', padding: 12 }}>
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <span className="muted" style={{ fontSize: 12 }}>Test command (office / test laptop, safe dry-run)</span>
            <button type="button" className="btn btn-sm" onClick={handleCopy}>Copy Command</button>
          </div>
          <pre className="mono" style={{ margin: '6px 0 0', whiteSpace: 'pre-wrap', fontSize: 12 }}>
            {cliCommand}
          </pre>
        </div>

        {status?.connected && status.session && (
          <div className="grid-3" style={{ gap: 10 }}>
            <div className="panel" style={{ padding: 10 }}>
              <div className="muted" style={{ fontSize: 11 }}>Session Mode</div>
              <div className="mono" style={{ marginTop: 2 }}>{status.session.mode}</div>
            </div>
            <div className="panel" style={{ padding: 10 }}>
              <div className="muted" style={{ fontSize: 11 }}>Bound Target App</div>
              <div className="mono" style={{ marginTop: 2 }}>{status.session.target_app || 'fullscreen'}</div>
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
            <h3>Read-Only Window &amp; UI Inspection</h3>
            <p className="muted" style={{ marginTop: 4, fontSize: 13 }}>
              Password managers are blocked automatically. Actions (<code className="mono">maple_freefall_act</code>) support up to 20 batched steps and require Rank 3 approval outside dry-run.
            </p>
          </div>
        </div>

        <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label className="field" style={{ flex: '1 1 200px' }}>
            <span>App Name</span>
            <input
              type="text"
              value={appName}
              placeholder="notepad"
              onChange={e => { appEditedRef.current = true; setAppName(e.target.value); }}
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
            {axBusy ? 'Querying…' : 'Inspect App Elements'}
          </button>
        </div>

        {!status?.connected && (
          <div className="empty">Connect <code className="mono">freefall-windows.exe</code> to enable live inspection.</div>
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

      <details className="panel">
        <summary style={{ cursor: 'pointer', fontWeight: 600 }}>
          CapCut &amp; Video Editor Shortcuts (Tip for Faster Batches)
        </summary>
        <p className="muted" style={{ marginTop: 8, fontSize: 13 }}>
          For heavy edits (trim, concat, extract audio, thumbnails, transcode), use Maple&apos;s typed FFmpeg tools
          (<code className="mono">maple_media_probe</code> / <code className="mono">maple_media_ffmpeg</code>).
          For GUI shortcuts, batch up to 20 commands in one <code className="mono">maple_freefall_act</code> call:
        </p>
        <div className="mono" style={{ fontSize: 12, display: 'grid', gap: 4, marginTop: 6 }}>
          <div>Space — Play / Pause</div>
          <div>Ctrl+B — Split clip at playhead</div>
          <div>Delete — Delete selected clip</div>
          <div>Ctrl+Z — Undo</div>
          <div>Ctrl+E — Open Export dialog</div>
          <div>Left / Right — Step frame</div>
        </div>
      </details>
    </div>
  );
}
