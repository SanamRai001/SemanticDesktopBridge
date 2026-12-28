import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type ActionReceipt } from '../api';
import type { ConfirmRequest } from '../components/ConfirmDialog';
import type { TabId } from '../navigation';
import { supervisorApi } from '../supervisorApi';

type FreefallStatus = Awaited<ReturnType<typeof api.freefallStatus>>;

function formatShortTime(iso: string): string {
  try {
    return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
  } catch {
    return '';
  }
}

function outcomeTone(outcome: string): string {
  if (['OK', 'OBSERVED_EXPECTED', 'COMPLETED', 'VERIFIED'].includes(outcome)) return 'status-allow';
  if (['BLOCKED', 'DENIED', 'UNKNOWN', 'PARTIAL'].includes(outcome)) return 'status-ask';
  return 'status-deny';
}

export function HomeView({
  onNavigate,
  onError,
  onInfo,
  requestConfirm
}: {
  onNavigate: (tab: TabId) => void;
  onError: (err: unknown) => void;
  onInfo: (msg: string) => void;
  requestConfirm: (req: ConfirmRequest) => void;
}) {
  const [tunnelState, setTunnelState] = useState<string>('UNKNOWN');
  const [tunnelConfigured, setTunnelConfigured] = useState<boolean>(false);
  const [freefall, setFreefall] = useState<FreefallStatus | null>(null);
  const [grantCount, setGrantCount] = useState<number>(0);
  const [wsGrantCount, setWsGrantCount] = useState<number>(0);
  const [receipts, setReceipts] = useState<ActionReceipt[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const pollInFlight = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const load = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    try {
      const [life, cred, ff, gr, ws, rcp] = await Promise.all([
        supervisorApi.getStatus().catch(() => null),
        api.getLegacyTunnelCredentialStatus().catch(() => ({ configured: false })),
        api.freefallStatus().catch(() => null),
        api.listGrants().catch(() => ({ grants: [] })),
        api.listWorkspaceGrants().catch(() => ({ grants: [] })),
        api.listReceipts({ limit: 5 }).catch(() => ({ receipts: [] }))
      ]);
      if (!mountedRef.current) return;
      setTunnelState(life?.state?.tunnel?.state || 'UNKNOWN');
      setTunnelConfigured(Boolean(cred?.configured));
      setFreefall(ff);
      setGrantCount((gr.grants || []).filter(g => g.status === 'ACTIVE').length);
      setWsGrantCount((ws.grants || []).length);
      setReceipts(Array.isArray(rcp.receipts) ? rcp.receipts.slice(0, 5) : []);
    } catch (err) {
      if (mountedRef.current && !silent) onError(err);
    } finally {
      if (mountedRef.current && !silent) setLoading(false);
    }
  }, [onError]);

  useEffect(() => {
    void load();
    const id = window.setInterval(() => {
      if (pollInFlight.current) return;
      pollInFlight.current = true;
      void load({ silent: true }).finally(() => {
        pollInFlight.current = false;
      });
    }, 5000);
    return () => window.clearInterval(id);
  }, [load]);

  const tunnelRunning = tunnelState === 'RUNNING';
  const ffConnected = Boolean(freefall?.connected);
  const ffActive = Boolean(freefall?.connected || freefall?.clientProc?.running);
  const controlGrant = freefall?.controlGrant?.active ? freefall.controlGrant : null;
  const controlMin = controlGrant ? Math.max(1, Math.ceil(controlGrant.remainingMs / 60000)) : 0;
  const totalGrants = grantCount + wsGrantCount + (controlGrant ? 1 : 0);

  async function runAction(key: string, fn: () => Promise<void>) {
    setBusyKey(key);
    try {
      await fn();
      if (mountedRef.current) await load({ silent: true });
    } catch (err) {
      if (mountedRef.current) onError(err);
    } finally {
      if (mountedRef.current) setBusyKey(null);
    }
  }

  function handleEnableAllApps() {
    requestConfirm({
      title: 'Enable Rank 3 App Control (15 min)?',
      description:
        'ChatGPT (chatgpt-tunnel) can click, type, scroll, open apps, and press media keys on any non-blocked Windows app for 15 minutes. ' +
        'Password managers and shells (cmd, PowerShell, WindowsTerminal) remain permanently blocked. In-memory only.',
      confirmLabel: 'Enable for 15 min',
      onConfirm: async () => {
        await runAction('grant', async () => {
          await api.freefallGrantControl({
            clientId: 'chatgpt-tunnel',
            apps: ['*'],
            ttlMinutes: 15,
            allowMediaControl: true
          });
          onInfo('Enabled App Control (All Safe Apps) for 15 minutes.');
        });
      }
    });
  }

  function handleRevokeAll() {
    requestConfirm({
      title: 'Revoke all active grants?',
      description:
        'Immediately clears capability grants, workspace grants, and any active Freefall desktop control grant.',
      confirmLabel: 'Revoke All',
      onConfirm: async () => {
        await runAction('revoke-all', async () => {
          await Promise.all([
            api.revokeAllGrants(),
            api.freefallRevokeControl().catch(() => null)
          ]);
          onInfo('All active grants revoked.');
        });
      }
    });
  }

  return (
    <div className="section-stack home-cockpit">
      <div className="page-header">
        <div>
          <h2>Welcome back</h2>
          <p>
            {tunnelRunning
              ? 'Maple is live and ready — manage your tunnel, desktop access, and activity here.'
              : 'Your warm, local-first control space for ChatGPT, desktop access, and repos.'}
          </p>
        </div>
        <button type="button" className="btn btn-sm" onClick={() => void load()} disabled={loading}>
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      <div className="cockpit-grid">
        {/* Card 1: ChatGPT Tunnel */}
        <section className="cockpit-card">
          <div className="cockpit-card-top">
            <span className="cockpit-label">ChatGPT Tunnel</span>
            <span className={`live-pill ${tunnelRunning ? 'is-live' : ''}`}>
              <span className="live-dot" aria-hidden="true" />
              {tunnelRunning ? 'Running' : tunnelState === 'UNKNOWN' ? 'Checking' : 'Stopped'}
            </span>
          </div>
          <div className="cockpit-metric">
            {tunnelRunning ? 'Connected' : tunnelConfigured ? 'Ready to start' : 'Key needed'}
          </div>
          <p className="cockpit-sub">
            {tunnelRunning
              ? 'ChatGPT Web can reach your local Maple Hub.'
              : tunnelConfigured
                ? 'Your DPAPI tunnel key is saved securely.'
                : 'Save your tunnel key once under Connect.'}
          </p>
          <div className="cockpit-actions">
            {tunnelRunning ? (
              <button
                type="button"
                className="btn btn-danger btn-sm"
                disabled={busyKey !== null}
                onClick={() => void runAction('tunnel', async () => {
                  await supervisorApi.stopTunnel();
                  onInfo('ChatGPT tunnel stopped.');
                })}
              >
                {busyKey === 'tunnel' ? 'Stopping…' : 'Stop Tunnel'}
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={busyKey !== null || !tunnelConfigured}
                onClick={() => void runAction('tunnel', async () => {
                  await supervisorApi.startTunnel();
                  onInfo('ChatGPT tunnel started.');
                })}
              >
                {busyKey === 'tunnel' ? 'Starting…' : 'Start Tunnel'}
              </button>
            )}
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onNavigate('connect')}>
              Configure →
            </button>
          </div>
        </section>

        {/* Card 2: Desktop Control (Freefall) */}
        <section className="cockpit-card">
          <div className="cockpit-card-top">
            <span className="cockpit-label">Desktop Control</span>
            <span className={`live-pill ${controlGrant ? 'is-live' : ffConnected ? 'is-warn' : ''}`}>
              <span className="live-dot" aria-hidden="true" />
              {controlGrant ? `Active (${controlMin}m)` : ffConnected ? 'View Only' : 'Off'}
            </span>
          </div>
          <div className="cockpit-metric">
            {controlGrant
              ? (controlGrant.apps.includes('*') ? 'All Safe Apps' : controlGrant.apps.join(', '))
              : ffConnected
                ? 'Inspect ready'
                : 'Disconnected'}
          </div>
          <p className="cockpit-sub">
            {controlGrant
              ? 'Shells & password managers stay blocked. Press Esc twice to stop.'
              : 'In-memory Rank 3 grant (max 30 min) with instant revoke.'}
          </p>
          <div className="cockpit-actions">
            {controlGrant ? (
              <button
                type="button"
                className="btn btn-danger btn-sm"
                disabled={busyKey !== null}
                onClick={() => void runAction('revoke-ff', async () => {
                  await api.freefallRevokeControl();
                  onInfo('App control revoked.');
                })}
              >
                {busyKey === 'revoke-ff' ? 'Revoking…' : 'Revoke Control'}
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={busyKey !== null}
                onClick={handleEnableAllApps}
              >
                Enable Safe Control
              </button>
            )}
            {ffActive ? (
              <button
                type="button"
                className="btn btn-sm"
                disabled={busyKey !== null}
                onClick={() => void runAction('ff-stop', async () => {
                  await api.freefallStop();
                  onInfo('Desktop disconnected.');
                })}
              >
                Disconnect
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={busyKey !== null}
                onClick={() => void runAction('ff-start', async () => {
                  await api.freefallLaunchClient({});
                  onInfo('Connecting Freefall desktop bridge…');
                })}
              >
                Connect Screen
              </button>
            )}
          </div>
        </section>

        {/* Card 3: Workspace Access & Kill Switch */}
        <section className="cockpit-card">
          <div className="cockpit-card-top">
            <span className="cockpit-label">Active Access</span>
            <span className={`live-pill ${totalGrants > 0 ? 'is-warn' : ''}`}>
              <span className="live-dot" aria-hidden="true" />
              {totalGrants} active
            </span>
          </div>
          <div className="cockpit-metric tabular">
            {grantCount + wsGrantCount} {grantCount + wsGrantCount === 1 ? 'grant' : 'grants'}
          </div>
          <p className="cockpit-sub">
            {grantCount} capability · {wsGrantCount} workspace{controlGrant ? ' · 1 desktop' : ''}.
          </p>
          <div className="cockpit-actions">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => onNavigate('permissions')}
            >
              Manage Grants
            </button>
            <button
              type="button"
              className="btn btn-danger btn-sm"
              disabled={busyKey !== null || totalGrants === 0}
              onClick={handleRevokeAll}
            >
              Revoke All
            </button>
          </div>
        </section>
      </div>

      {/* Compact Recent Activity */}
      <section className="panel section-stack" style={{ gap: 12 }}>
        <div className="panel-header">
          <div>
            <h3>Recent Activity</h3>
            <span className="muted" style={{ fontSize: 12 }}>Latest 5 verified Action Receipts</span>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => onNavigate('permissions')}>
            View full ledger →
          </button>
        </div>

        {receipts.length === 0 ? (
          <div className="empty">No recent actions yet. Connect ChatGPT or run a tool to see receipts here.</div>
        ) : (
          <div className="activity-strip">
            {receipts.map(r => (
              <div key={r.receiptId} className="activity-row">
                <span className={`status-text ${outcomeTone(r.outcome)}`}>{r.outcome}</span>
                <span className="mono activity-tool">{r.tool}</span>
                <span className="muted activity-summary">{r.summary || '—'}</span>
                <span className="muted mono activity-time">{formatShortTime(r.ts)}</span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
