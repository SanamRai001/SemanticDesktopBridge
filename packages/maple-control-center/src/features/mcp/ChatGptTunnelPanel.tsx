import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import type { ConfirmRequest } from '../../components/ConfirmDialog';
import { supervisorApi } from '../../supervisorApi';

export function ChatGptTunnelPanel({
  onError,
  onInfo,
  requestConfirm
}: {
  onError: (err: unknown) => void;
  onInfo: (msg: string) => void;
  requestConfirm: (req: ConfirmRequest) => void;
}) {
  const [configured, setConfigured] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [reason, setReason] = useState<string | null>(null);
  const [tunnelState, setTunnelState] = useState<string>('UNKNOWN');
  const [tunnelPid, setTunnelPid] = useState<number | null>(null);
  const [pollStale, setPollStale] = useState(false);
  const [profileName, setProfileName] = useState('maple-power-managed');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [showKeyForm, setShowKeyForm] = useState(false);
  const pollInFlight = useRef(false);
  const mutationSeq = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const load = useCallback(async () => {
    const seqAtStart = mutationSeq.current;
    setLoading(true);
    try {
      const [cred, cfg, life] = await Promise.all([
        api.getLegacyTunnelCredentialStatus(),
        api.getTunnelConfig().catch(() => null),
        supervisorApi.getStatus().catch(() => null)
      ]);
      setConfigured(Boolean(cred.configured));
      setUpdatedAt(cred.updatedAt || null);
      setReason(cred.reason || null);
      if (cfg?.tunnels?.legacy?.profileName) {
        setProfileName(cfg.tunnels.legacy.profileName);
      }
      if (seqAtStart === mutationSeq.current) {
        if (life?.state?.tunnel) {
          setTunnelState(life.state.tunnel.state || 'UNKNOWN');
          setTunnelPid(life.state.tunnel.pid ?? null);
          setPollStale(false);
        } else {
          setPollStale(true);
        }
      }
    } catch (err) {
      onError(err);
    } finally {
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => {
      if (pollInFlight.current) return;
      const seqAtStart = mutationSeq.current;
      pollInFlight.current = true;
      void supervisorApi.getStatus()
        .then(life => {
          if (!mountedRef.current || seqAtStart !== mutationSeq.current) return;
          if (life?.state?.tunnel) {
            setTunnelState(life.state.tunnel.state || 'UNKNOWN');
            setTunnelPid(life.state.tunnel.pid ?? null);
            setPollStale(false);
          } else {
            setPollStale(true);
          }
        })
        .catch(() => {
          if (!mountedRef.current || seqAtStart !== mutationSeq.current) return;
          // Preserve last known state on transient refresh failure so Start/Stop doesn't flicker.
          setPollStale(true);
        })
        .finally(() => {
          pollInFlight.current = false;
        });
    }, 4000);
    return () => window.clearInterval(timer);
  }, [load]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = apiKeyDraft.trim();
    if (!trimmed) return;
    setSaving(true);
    try {
      const res = await api.saveLegacyTunnelCredential(trimmed);
      setApiKeyDraft('');
      setConfigured(true);
      setUpdatedAt(res.updatedAt);
      setReason(null);
      setShowKeyForm(false);
      onInfo('Saved ChatGPT tunnel key securely with Windows DPAPI.');
    } catch (err) {
      onError(err);
    } finally {
      setSaving(false);
    }
  }

  async function handleStartTunnel() {
    mutationSeq.current += 1;
    setToggling(true);
    try {
      const res = await supervisorApi.startTunnel();
      if (!mountedRef.current) return;
      if (res?.state?.tunnel?.state) {
        setTunnelState(res.state.tunnel.state);
        setTunnelPid(res.state.tunnel.pid ?? null);
        setPollStale(false);
      } else {
        setPollStale(true);
      }
      onInfo('ChatGPT tunnel started inside this Maple session.');
    } catch (err) {
      onError(err);
    } finally {
      setToggling(false);
    }
  }

  async function handleStopTunnel() {
    mutationSeq.current += 1;
    setToggling(true);
    try {
      const res = await supervisorApi.stopTunnel();
      if (!mountedRef.current) return;
      if (res?.state?.tunnel?.state) {
        setTunnelState(res.state.tunnel.state);
        setTunnelPid(res.state.tunnel.pid ?? null);
        setPollStale(false);
      } else {
        setPollStale(true);
      }
      onInfo('ChatGPT tunnel stopped.');
    } catch (err) {
      onError(err);
    } finally {
      setToggling(false);
    }
  }

  function handleClear() {
    requestConfirm({
      title: 'Clear Saved ChatGPT Tunnel Key?',
      description:
        'This deletes the DPAPI-protected tunnel key from this Windows account. You will need to paste it again to start the ChatGPT tunnel.' +
        (isRunning ? ' Note: the currently running tunnel stays up until you click Stop Tunnel.' : ''),
      confirmLabel: 'Clear Key',
      onConfirm: async () => {
        try {
          await api.clearLegacyTunnelCredential();
          setConfigured(false);
          setUpdatedAt(null);
          setReason('not_configured');
          onInfo('Cleared saved ChatGPT tunnel key.');
        } catch (err) {
          onError(err);
        }
      }
    });
  }

  const isRunning = tunnelState === 'RUNNING';
  const startCommand = 'node packages/maple-gateway/scripts/unified-local-supervisor.cjs';

  return (
    <div className="section-stack">
      <div className="card">
        <div className="row-between" style={{ marginBottom: 8, gap: 8, flexWrap: 'wrap' }}>
          <div>
            <h3 style={{ margin: 0 }}>ChatGPT Tunnel</h3>
            <p className="muted" style={{ margin: '2px 0 0', fontSize: 13 }}>
              Key saved once with Windows DPAPI. Start or stop the tunnel right here — no restart needed.
            </p>
          </div>
          <div className="row" style={{ gap: 6 }}>
            <span className={configured ? 'badge badge-allow' : 'badge badge-neutral'}>
              {loading ? 'Checking…' : configured ? 'Key Saved' : 'No Key Saved'}
            </span>
            <span className={isRunning ? 'badge badge-allow' : 'badge badge-neutral'}>
              {isRunning ? `Running${tunnelPid ? ` (PID ${tunnelPid})` : ''}` : `Tunnel: ${tunnelState}`}
            </span>
            {pollStale && (
              <span className="badge badge-ask" title="Last background refresh failed — showing last known state">
                Stale
              </span>
            )}
          </div>
        </div>

        <div className="row" style={{ gap: 8, marginTop: 12, marginBottom: 14, flexWrap: 'wrap' }}>
          {!isRunning ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled={toggling || !configured}
              onClick={() => void handleStartTunnel()}
            >
              {toggling ? 'Starting…' : 'Start ChatGPT Tunnel'}
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-danger"
              disabled={toggling}
              onClick={() => void handleStopTunnel()}
            >
              {toggling ? 'Stopping…' : 'Stop Tunnel'}
            </button>
          )}
          <button type="button" className="btn" onClick={() => void load()} disabled={toggling || loading}>
            Refresh Status
          </button>
          {configured && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setShowKeyForm(v => !v)}
            >
              {showKeyForm ? 'Hide Key Settings' : 'Update Key'}
            </button>
          )}
        </div>

        {(!configured || showKeyForm) && (
          <form onSubmit={handleSave} style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
            <div className="row" style={{ alignItems: 'flex-end', flexWrap: 'wrap', gap: 10 }}>
              <label className="field" style={{ flex: '1 1 280px', marginBottom: 0 }}>
                {configured ? 'Replace Tunnel Key (CONTROL_PLANE_API_KEY)' : 'Tunnel Key (CONTROL_PLANE_API_KEY)'}
                <input
                  type="password"
                  value={apiKeyDraft}
                  onChange={(e) => setApiKeyDraft(e.target.value)}
                  placeholder={configured ? 'Paste a new key to replace the saved key' : 'Paste your ChatGPT tunnel key'}
                  autoComplete="off"
                />
              </label>
              <button type="submit" className="btn" disabled={saving || !apiKeyDraft.trim()}>
                {saving ? 'Saving…' : configured ? 'Update Key' : 'Save Key'}
              </button>
              {configured && (
                <button type="button" className="btn btn-danger" onClick={handleClear} disabled={saving || toggling}>
                  Clear Key
                </button>
              )}
            </div>
          </form>
        )}

        <div className="muted" style={{ fontSize: 12, marginTop: 10 }}>
          Profile: <span className="mono">{profileName}</span>
          {updatedAt ? ` · Updated ${new Date(updatedAt).toLocaleString()}` : ''}
          {!configured && reason && reason !== 'not_configured' ? ` · ${reason}` : ''}
        </div>

        <details style={{ marginTop: 10 }}>
          <summary style={{ cursor: 'pointer', fontSize: 12, color: 'var(--text-muted)', fontWeight: 600 }}>
            Manual CLI command (optional)
          </summary>
          <pre className="mono" style={{ margin: '8px 0 0', padding: 10, borderRadius: 6, background: 'var(--bg-subtle, rgba(0,0,0,0.06))', overflowX: 'auto', fontSize: 12 }}>
            {startCommand}
          </pre>
        </details>
      </div>
    </div>
  );
}
