import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import type { ConfirmRequest } from '../../components/ConfirmDialog';

type FreefallStatus = Awaited<ReturnType<typeof api.freefallStatus>>;

export function DesktopControlGrantPanel({
  onError,
  onInfo,
  requestConfirm
}: {
  onError: (err: unknown) => void;
  onInfo: (msg: string) => void;
  requestConfirm?: (req: ConfirmRequest) => void;
}) {
  const [status, setStatus] = useState<FreefallStatus | null>(null);
  const [grantScope, setGrantScope] = useState<'all' | 'specific'>('all');
  const [grantAppsInput, setGrantAppsInput] = useState('firefox, notepad');
  const [grantMinutes, setGrantMinutes] = useState(15);
  const [grantAllowMedia, setGrantAllowMedia] = useState(true);
  const [grantAllowRemoteTerminal, setGrantAllowRemoteTerminal] = useState(false);
  const [grantBusy, setGrantBusy] = useState(false);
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
    } catch (err) {
      if (!mountedRef.current) return;
      if (!silent) onError(err);
    }
  }, [onError]);

  useEffect(() => {
    void refresh({ silent: true });
    const id = window.setInterval(() => {
      if (pollInFlight.current) return;
      pollInFlight.current = true;
      void api.freefallStatus()
        .then(next => {
          if (mountedRef.current) setStatus(next);
        })
        .catch(() => {})
        .finally(() => {
          pollInFlight.current = false;
        });
    }, 4000);
    return () => window.clearInterval(id);
  }, [refresh]);

  const doEnableControl = async (apps: string[]) => {
    setGrantBusy(true);
    const effectiveMinutes = grantAllowRemoteTerminal ? Math.min(grantMinutes, 15) : grantMinutes;
    try {
      await api.freefallGrantControl({
        clientId: 'chatgpt-tunnel',
        apps,
        ttlMinutes: effectiveMinutes,
        allowMediaControl: grantAllowMedia,
        allowRemoteTerminal: grantAllowRemoteTerminal
      });
      if (!mountedRef.current) return;
      onInfo(
        `Enabled Rank 3 app control for ${apps.join(', ')} (${effectiveMinutes} min)` +
        `${grantAllowRemoteTerminal ? ' with remote background terminal (high risk)' : ''}.`
      );
      await refresh({ silent: true });
    } catch (err) {
      if (mountedRef.current) onError(err);
    } finally {
      if (mountedRef.current) setGrantBusy(false);
    }
  };

  const handleEnableControl = () => {
    const apps = grantScope === 'all'
      ? ['*']
      : grantAppsInput
          .split(',')
          .map(s => s.trim())
          .filter(Boolean);
    if (apps.length === 0) {
      onError(new Error('Enter at least one app name (for example: firefox, notepad).'));
      return;
    }
    const scopeText = grantScope === 'all'
      ? 'any non-blocked Windows app (including opening apps)'
      : apps.join(', ');
    const effectiveMinutes = grantAllowRemoteTerminal ? Math.min(grantMinutes, 15) : grantMinutes;
    const req: ConfirmRequest = {
      title: grantAllowRemoteTerminal
        ? 'Enable Rank 3 App Control + Remote Terminal?'
        : 'Enable Rank 3 App Control for ChatGPT?',
      description:
        `ChatGPT (chatgpt-tunnel) will be allowed to click, type, scroll, and press keys inside: ${scopeText} ` +
        `for ${effectiveMinutes} minute${effectiveMinutes === 1 ? '' : 's'}${grantAllowMedia ? ' plus media playback keys' : ''}. ` +
        (grantAllowRemoteTerminal
          ? 'HIGH RISK: Remote background terminal (maple_terminal_bg_start/input/stop) will also be enabled (capped at 15 min max). Password managers remain permanently blocked. '
          : 'Password managers and shells (cmd, PowerShell, WindowsTerminal) remain permanently blocked. ') +
        'This grant stays in memory only and stops immediately when revoked or disconnected.',
      confirmLabel: grantAllowRemoteTerminal ? 'Enable Control + Terminal' : 'Enable App Control',
      onConfirm: () => doEnableControl(apps)
    };
    if (requestConfirm) requestConfirm(req);
    else void doEnableControl(apps);
  };

  const handleRevokeControl = async () => {
    setGrantBusy(true);
    try {
      await api.freefallRevokeControl();
      if (!mountedRef.current) return;
      onInfo('App control revoked.');
      await refresh({ silent: true });
    } catch (err) {
      if (mountedRef.current) onError(err);
    } finally {
      if (mountedRef.current) setGrantBusy(false);
    }
  };

  const controlGrant = status?.controlGrant?.active ? status.controlGrant : null;
  const remainingMin = controlGrant ? Math.max(1, Math.ceil(controlGrant.remainingMs / 60000)) : 0;

  return (
    <div className="panel section-stack">
      <div className="panel-header">
        <div>
          <h3>App Control Grant (Rank 3)</h3>
          <p className="muted" style={{ marginTop: 4, fontSize: 13 }}>
            Temporarily authorizes ChatGPT across <strong>NOCA Desktop</strong>, <strong>NOCA Browser</strong>,{' '}
            <strong>Media Control</strong>, and legacy Freefall. Stored in memory only (max 30 min).
            Shells and password managers are always blocked.
          </p>
        </div>
        <span className={controlGrant ? 'badge badge-allow' : 'badge badge-neutral'}>
          {controlGrant ? `Control Active (${remainingMin}m)` : 'Control Off'}
        </span>
      </div>

      {!controlGrant ? (
        <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label className="field" style={{ width: 170 }}>
            <span>Scope</span>
            <select
              value={grantScope}
              onChange={e => setGrantScope(e.target.value === 'specific' ? 'specific' : 'all')}
            >
              <option value="all">All Safe Apps (*)</option>
              <option value="specific">Specific Apps</option>
            </select>
          </label>
          {grantScope === 'specific' && (
            <label className="field" style={{ flex: '1 1 220px' }}>
              <span>Allowed App(s), comma-separated</span>
              <input
                type="text"
                value={grantAppsInput}
                placeholder="e.g. firefox, notepad, capcut, spotify"
                onChange={e => setGrantAppsInput(e.target.value)}
              />
            </label>
          )}
          <label className="field" style={{ width: 120 }}>
            <span>Duration</span>
            <select
              value={grantMinutes}
              onChange={e => setGrantMinutes(Number(e.target.value))}
            >
              <option value={5}>5 min</option>
              <option value={15}>15 min</option>
              <option value={30} disabled={grantAllowRemoteTerminal}>30 min</option>
            </select>
          </label>
          <label className="row" style={{ gap: 6, alignItems: 'center', fontSize: 13, paddingBottom: 8 }}>
            <input
              type="checkbox"
              checked={grantAllowMedia}
              onChange={e => setGrantAllowMedia(e.target.checked)}
            />
            <span>Allow media playback keys</span>
          </label>
          <label className="row" style={{ gap: 6, alignItems: 'center', fontSize: 13, paddingBottom: 8 }}>
            <input
              type="checkbox"
              checked={grantAllowRemoteTerminal}
              onChange={e => {
                const checked = e.target.checked;
                setGrantAllowRemoteTerminal(checked);
                if (checked && grantMinutes > 15) setGrantMinutes(15);
              }}
            />
            <span>Allow remote background terminal (high risk, max 15 min)</span>
          </label>
          <button
            type="button"
            className="btn btn-primary"
            disabled={grantBusy}
            onClick={handleEnableControl}
          >
            {grantBusy ? 'Enabling…' : 'Enable App Control (Rank 3)'}
          </button>
        </div>
      ) : (
        <div className="section-stack" style={{ gap: 10 }}>
          <div className="grid-3" style={{ gap: 10 }}>
            <div className="panel" style={{ padding: 10 }}>
              <div className="muted" style={{ fontSize: 11 }}>Allowed Apps</div>
              <div className="mono" style={{ marginTop: 2 }}>
                {controlGrant.apps.includes('*')
                  ? 'All Safe Apps (excluding shells & password managers)'
                  : controlGrant.apps.join(', ')}
              </div>
            </div>
            <div className="panel" style={{ padding: 10 }}>
              <div className="muted" style={{ fontSize: 11 }}>Time Remaining</div>
              <div className="mono" style={{ marginTop: 2 }}>~{remainingMin} min</div>
            </div>
            <div className="panel" style={{ padding: 10 }}>
              <div className="muted" style={{ fontSize: 11 }}>Media Playback Keys</div>
              <div className="mono" style={{ marginTop: 2 }}>{controlGrant.allowMediaControl ? 'Enabled' : 'Disabled'}</div>
            </div>
            <div className="panel" style={{ padding: 10 }}>
              <div className="muted" style={{ fontSize: 11 }}>Remote Terminal</div>
              <div className="mono" style={{ marginTop: 2 }}>{controlGrant.allowRemoteTerminal ? 'Enabled (High Risk)' : 'Off'}</div>
            </div>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button
              type="button"
              className="btn btn-danger"
              disabled={grantBusy}
              onClick={() => void handleRevokeControl()}
            >
              {grantBusy ? 'Revoking…' : 'Revoke Control'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
