import React, { useCallback, useEffect, useState } from 'react';
import {
  api,
  type ConnectivitySettings,
  type DevicePairingCodeRecord,
  type LanEndpointRecord,
  type MobileApprovalRecord,
  type PairedDeviceRecord
} from '../../api';
import type { ConfirmRequest } from '../../components/ConfirmDialog';

export function DevicesConnectivityPanel({
  onError,
  onInfo,
  requestConfirm
}: {
  onError: (err: unknown) => void;
  onInfo: (msg: string) => void;
  requestConfirm: (req: ConfirmRequest) => void;
}) {
  const [settings, setSettings] = useState<ConnectivitySettings | null>(null);
  const [devices, setDevices] = useState<PairedDeviceRecord[]>([]);
  const [lanEndpoints, setLanEndpoints] = useState<LanEndpointRecord[]>([]);
  const [approvals, setApprovals] = useState<MobileApprovalRecord[]>([]);
  const [loading, setLoading] = useState(true);

  const [label, setLabel] = useState('Maple Android');
  const [transport, setTransport] = useState<'local-wifi' | 'remote-tunnel'>('local-wifi');
  const [pairing, setPairing] = useState<DevicePairingCodeRecord | null>(null);
  const [creatingCode, setCreatingCode] = useState(false);

  const [relayUrlDraft, setRelayUrlDraft] = useState('');
  const [testApprovalTitle, setTestApprovalTitle] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [devRes, aprRes] = await Promise.all([
        api.listDevices(),
        api.listApprovals()
      ]);
      setSettings(devRes.settings);
      setRelayUrlDraft(devRes.settings.remoteRelayUrl || '');
      setDevices(devRes.devices || []);
      setLanEndpoints(devRes.lanEndpoints || []);
      setApprovals(aprRes.approvals || []);
    } catch (err) {
      onError(err);
    } finally {
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleGenerateCode(e: React.FormEvent) {
    e.preventDefault();
    setCreatingCode(true);
    try {
      const res = await api.createDevicePairCode({
        label: label.trim() || 'Maple Android',
        platform: 'android',
        transport
      });
      setPairing(res.pairing);
      onInfo(`Generated 5-minute single-use pairing code for "${res.pairing.label}".`);
    } catch (err) {
      onError(err);
    } finally {
      setCreatingCode(false);
    }
  }

  function handleToggleRemote() {
    if (!settings) return;
    const enabling = !settings.remoteAccessEnabled;
    if (enabling) {
      requestConfirm({
        title: 'Enable opt-in remote mobile connectivity?',
        description: 'Remote connectivity allows paired devices to connect over your explicit HTTPS relay URL. Local Wi-Fi remains primary and remote mutations still require explicit approval.',
        confirmLabel: 'Enable Remote Access',
        danger: true,
        onConfirm: async () => {
          await api.updateConnectivitySettings({
            remoteAccessEnabled: true,
            remoteRelayUrl: relayUrlDraft.trim() || null
          });
          onInfo('Enabled opt-in remote device connectivity.');
          await load();
        }
      });
    } else {
      void api.updateConnectivitySettings({ remoteAccessEnabled: false })
        .then(() => {
          onInfo('Disabled remote device connectivity; local Wi-Fi only.');
          return load();
        })
        .catch(onError);
    }
  }

  async function handleSaveRelayUrl() {
    try {
      await api.updateConnectivitySettings({ remoteRelayUrl: relayUrlDraft.trim() || null });
      onInfo('Saved HTTPS remote relay endpoint.');
      await load();
    } catch (err) {
      onError(err);
    }
  }

  function handleRevoke(dev: PairedDeviceRecord) {
    requestConfirm({
      title: `Revoke device "${dev.label}"?`,
      description: 'Immediately invalidates this paired companion token so it can no longer sync tasks, view activity, or approve actions.',
      confirmLabel: 'Revoke Device',
      danger: true,
      onConfirm: async () => {
        await api.revokeDevice(dev.deviceId);
        onInfo(`Revoked device "${dev.label}".`);
        await load();
      }
    });
  }

  async function handleCreateApproval(e: React.FormEvent) {
    e.preventDefault();
    if (!testApprovalTitle.trim()) return;
    try {
      await api.createApprovalRequest({
        title: testApprovalTitle.trim(),
        summary: 'Queued from Control Center for Windows or Maple Android confirmation.',
        tool: 'maple_dev_git_commit',
        riskRank: 2
      });
      setTestApprovalTitle('');
      onInfo('Queued approval card for companion review.');
      await load();
    } catch (err) {
      onError(err);
    }
  }

  async function handleResolve(approvalId: string, decision: 'approved' | 'denied') {
    try {
      const res = await api.resolveApproval(approvalId, decision);
      const execStatus = res.approval?.executionStatus;
      const execSuffix = execStatus ? ` · Auto-execution: ${execStatus}` : '';
      onInfo(`Marked approval ${decision}${res.receiptId ? ` (${res.receiptId})` : ''}${execSuffix}.`);
      await load();
    } catch (err) {
      onError(err);
    }
  }

  const pendingApprovals = approvals.filter(a => a.status === 'pending');

  return (
    <div className="section-stack">
      <section className="panel section-stack">
        <div className="row-between">
          <div>
            <h2>Device Connectivity &amp; Maple Android Companion</h2>
            <p className="panel-subtitle">
              Pair Maple Android over same-Wi-Fi or explicit opt-in remote HTTPS relay. Remote access stays disabled by default until you opt in.
            </p>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => void load()}>Refresh</button>
        </div>

        {settings && (
          <div className="grid-2">
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10 }}>
              <div className="row-between">
                <div>
                  <strong>Same-Wi-Fi Local Connectivity</strong>
                  <div className="muted" style={{ fontSize: 12 }}>Primary transport for companion devices on your home/office LAN.</div>
                </div>
                <span className={settings.localWifiEnabled ? 'status-text status-allow' : 'status-text status-deny'}>
                  {settings.localWifiEnabled ? 'Enabled' : 'Disabled'}
                </span>
              </div>
              {lanEndpoints.length > 0 && (
                <div className="section-stack" style={{ marginTop: 8, gap: 6 }}>
                  <div className="muted" style={{ fontSize: 11.5 }}>Detected Local Wi-Fi / LAN Endpoints:</div>
                  {lanEndpoints.slice(0, 3).map(ep => (
                    <div key={ep.url} className="row-between" style={{ gap: 8 }}>
                      <code className="mono" style={{ fontSize: 12 }}>
                        {ep.url} <span className="muted">({ep.interface})</span>
                      </code>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          void navigator.clipboard?.writeText(ep.url);
                          onInfo(`Copied LAN URL ${ep.url} to clipboard.`);
                        }}
                      >
                        Copy URL
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10 }}>
              <div className="row-between">
                <div>
                  <strong>Opt-In Remote Access</strong>
                  <div className="muted" style={{ fontSize: 12 }}>Explicitly off by default. Remote mutations require approval cards.</div>
                </div>
                <button
                  type="button"
                  className={`btn btn-sm ${settings.remoteAccessEnabled ? '' : 'btn-danger'}`}
                  onClick={handleToggleRemote}
                >
                  {settings.remoteAccessEnabled ? 'Disable Remote' : 'Enable Remote'}
                </button>
              </div>
              <div className="row" style={{ marginTop: 8 }}>
                <input
                  value={relayUrlDraft}
                  onChange={e => setRelayUrlDraft(e.target.value)}
                  placeholder="https://your-maple-relay.example.com"
                  style={{ flex: 1 }}
                />
                <button type="button" className="btn btn-sm" onClick={() => void handleSaveRelayUrl()}>Save URL</button>
              </div>
            </div>
          </div>
        )}
      </section>

      <section className="panel section-stack">
        <h3>Pair Maple Android Device</h3>
        <form className="row" onSubmit={handleGenerateCode}>
          <input
            value={label}
            onChange={e => setLabel(e.target.value)}
            placeholder="Device label (e.g. Pixel 9 Pro)"
            style={{ flex: 1 }}
          />
          <select value={transport} onChange={e => setTransport(e.target.value as 'local-wifi' | 'remote-tunnel')}>
            <option value="local-wifi">Local Wi-Fi</option>
            <option value="remote-tunnel" disabled={!settings?.remoteAccessEnabled}>
              Remote Opt-In {settings?.remoteAccessEnabled ? '' : '(Disabled)'}
            </option>
          </select>
          <button type="submit" className="btn btn-primary" disabled={creatingCode}>
            {creatingCode ? 'Generating…' : 'Generate Pairing Code'}
          </button>
        </form>

        {pairing && (
          <div className="banner banner-info section-stack" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
            <div className="row-between">
              <strong>Single-Use Pairing Code (Expires in 5m)</strong>
              <div className="row">
                <code className="mono" style={{ fontSize: 16, fontWeight: 700 }}>{pairing.code}</code>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    void navigator.clipboard?.writeText(pairing.qrPayload);
                    onInfo('Copied QR pairing JSON payload for Maple Android.');
                  }}
                >
                  Copy Pairing JSON
                </button>
              </div>
            </div>
            <div className="muted mono" style={{ fontSize: 12 }}>
              {pairing.label} · {pairing.transport}
              {pairing.endpoint ? ` · ${pairing.endpoint}` : ''}
              {' · '}expires {new Date(pairing.expiresAt).toLocaleTimeString()}
            </div>
            <pre className="code-block" style={{ margin: 0 }}>{pairing.qrPayload}</pre>
          </div>
        )}
      </section>

      <div className="grid-2">
        <section className="panel section-stack">
          <h3>Paired Devices ({devices.filter(d => d.active).length} Active)</h3>
          {loading ? (
            <p className="muted">Loading paired devices…</p>
          ) : devices.length === 0 ? (
            <p className="muted">No companion devices paired yet. Generate a single-use code above and enter it in Maple Android → Devices.</p>
          ) : (
            devices.map(dev => (
              <div key={dev.deviceId} className="row-between" style={{ borderTop: '1px solid var(--border)', paddingTop: 8 }}>
                <div>
                  <strong>{dev.label}</strong>
                  <div className="muted mono" style={{ fontSize: 12 }}>
                    {dev.platform} · {dev.transport} · {dev.active ? 'ACTIVE' : 'REVOKED'}
                  </div>
                  <div className="muted mono" style={{ fontSize: 11 }}>
                    Scopes: {dev.scopes.join(', ')}
                  </div>
                </div>
                {dev.active && (
                  <button type="button" className="btn btn-danger btn-sm" onClick={() => handleRevoke(dev)}>
                    Revoke
                  </button>
                )}
              </div>
            ))
          )}
        </section>

        <section className="panel section-stack">
          <h3>Shared Approval Queue ({pendingApprovals.length} Pending)</h3>
          <form className="row" onSubmit={handleCreateApproval}>
            <input
              value={testApprovalTitle}
              onChange={e => setTestApprovalTitle(e.target.value)}
              placeholder="Queue approval item for mobile/desktop…"
              style={{ flex: 1 }}
            />
            <button type="submit" className="btn btn-sm">Queue</button>
          </form>
          {approvals.length === 0 ? (
            <p className="muted">No pending or recent approval cards.</p>
          ) : (
            approvals.slice(0, 10).map(apr => (
              <div key={apr.approvalId} style={{ borderTop: '1px solid var(--border)', paddingTop: 8 }}>
                <div className="row-between">
                  <div>
                    <strong>{apr.title}</strong>
                    <div className="muted mono" style={{ fontSize: 12 }}>
                      Rank {apr.riskRank} · {apr.tool} · {apr.status.toUpperCase()}
                      {apr.receiptId ? ` · ${apr.receiptId}` : ''}
                      {apr.executionStatus ? ` · Exec: ${apr.executionStatus}` : ''}
                    </div>
                    {apr.executionSummary && (
                      <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                        {apr.executionSummary}
                        {apr.executionReceiptId ? ` (${apr.executionReceiptId})` : ''}
                      </div>
                    )}
                  </div>
                  {apr.status === 'pending' && (
                    <div className="row">
                      <button type="button" className="btn btn-primary btn-sm" onClick={() => void handleResolve(apr.approvalId, 'approved')}>
                        Approve
                      </button>
                      <button type="button" className="btn btn-danger btn-sm" onClick={() => void handleResolve(apr.approvalId, 'denied')}>
                        Deny
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ))
          )}
        </section>
      </div>
    </div>
  );
}
