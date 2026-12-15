import React, { useCallback, useEffect, useState } from 'react';
import {
  api,
  type ExtensionSessionRecord,
  type ExtensionSiteAdapter
} from '../../api';
import type { ConfirmRequest } from '../../components/ConfirmDialog';

export function BrowserExtensionPanel({
  onError,
  onInfo,
  requestConfirm
}: {
  onError: (err: unknown) => void;
  onInfo: (msg: string) => void;
  requestConfirm: (req: ConfirmRequest) => void;
}) {
  const [sites, setSites] = useState<ExtensionSiteAdapter[]>([]);
  const [sessions, setSessions] = useState<ExtensionSessionRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [label, setLabel] = useState('Chrome / Edge Side Panel');
  const [pairingResult, setPairingResult] = useState<{ pairingCode: string; expiresAt: string; ttlSeconds: number } | null>(null);
  const [issuing, setIssuing] = useState(false);
  const [contextPreview, setContextPreview] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listExtensionSessions();
      setSites(res.sites || []);
      setSessions(res.sessions || []);
    } catch (err) {
      onError(err);
    } finally {
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleGeneratePairingCode(e: React.FormEvent) {
    e.preventDefault();
    setIssuing(true);
    try {
      const issued = await api.issueExtensionPairingCode(label.trim() || 'Chrome / Edge Side Panel');
      setPairingResult({
        pairingCode: issued.pairingCode,
        expiresAt: issued.expiresAt,
        ttlSeconds: issued.ttlSeconds
      });
      onInfo('Issued single-use 5-minute pairing code for the Maple Browser Extension.');
    } catch (err) {
      onError(err);
    } finally {
      setIssuing(false);
    }
  }

  async function handleToggleSite(site: ExtensionSiteAdapter) {
    try {
      const res = await api.toggleExtensionSite(site.id, !site.enabled);
      setSites(res.sites || []);
      onInfo(`${site.enabled ? 'Disabled' : 'Enabled'} adapter for ${site.label}.`);
    } catch (err) {
      onError(err);
    }
  }

  function handleRevoke(session: ExtensionSessionRecord) {
    requestConfirm({
      title: `Revoke extension session "${session.label}"?`,
      description: 'Immediately terminates this paired browser extension token so it can no longer invoke Maple tools or read skills.',
      confirmLabel: 'Revoke Session',
      danger: true,
      onConfirm: async () => {
        await api.revokeExtensionSession(session.sessionId);
        onInfo(`Revoked extension session ${session.sessionId}.`);
        await load();
      }
    });
  }

  async function handlePreviewContext() {
    setPreviewing(true);
    try {
      const res = await api.previewExtensionContext({
        includeAgents: ['terminal', 'browser', 'desktop'],
        includePlugins: true
      });
      setContextPreview(res.prompt);
    } catch (err) {
      onError(err);
    } finally {
      setPreviewing(false);
    }
  }

  const activeSessions = sessions.filter(s => !s.revokedAt);

  return (
    <div className="section-stack">
      <div className="panel section-stack">
        <div className="panel-header" style={{ marginBottom: 0 }}>
          <div>
            <h3>Non-MCP Web AI Browser Extension (DeepSeek, Google AI Studio &amp; Beyond)</h3>
            <p className="panel-subtitle">
              Load <code className="mono">packages/maple-browser-extension</code> as an unpacked Chrome/Edge Manifest V3 extension, then pair it below so web AI chats without native MCP support can safely use Maple Skills, Plugins, and Specialist Agents via the Side Panel.
            </p>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => void load()} disabled={loading}>
            Refresh
          </button>
        </div>

        <form className="row" style={{ alignItems: 'flex-end', gap: 10 }} onSubmit={handleGeneratePairingCode}>
          <label className="field" style={{ flex: 1 }}>
            Extension Label
            <input
              type="text"
              value={label}
              onChange={e => setLabel(e.target.value)}
              placeholder="e.g. Edge Work Profile"
            />
          </label>
          <button type="submit" className="btn btn-primary" disabled={issuing}>
            {issuing ? 'Generating...' : 'Generate Pairing Code'}
          </button>
        </form>

        {pairingResult && (
          <div className="banner banner-info" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 6 }}>
            <div>
              <strong>One-Time Pairing Code:</strong>{' '}
              <code className="mono" style={{ fontSize: 15, fontWeight: 700 }}>{pairingResult.pairingCode}</code>
            </div>
            <div className="muted" style={{ fontSize: 12 }}>
              Expires in {Math.floor(pairingResult.ttlSeconds / 60)} minutes ({new Date(pairingResult.expiresAt).toLocaleTimeString()}). Transport pairing never bypasses Rank 2/3 approval gates.
            </div>
          </div>
        )}
      </div>

      <div className="grid-2">
        <div className="panel section-stack">
          <div className="panel-header" style={{ marginBottom: 0 }}>
            <div>
              <h3>Supported Web AI Sites</h3>
              <p className="panel-subtitle">Auto-detects <code className="mono">maple-tool</code> blocks and inserts scrubbed results.</p>
            </div>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Web AI Site</th>
                  <th>Host Pattern</th>
                  <th>State</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {sites.map(site => (
                  <tr key={site.id}>
                    <td style={{ fontWeight: 600 }}>{site.label}</td>
                    <td className="mono">{site.hostPattern}</td>
                    <td>
                      <span className={`status-text ${site.enabled ? 'status-allow' : 'status-neutral'}`}>
                        {site.enabled ? 'Enabled' : 'Disabled'}
                      </span>
                    </td>
                    <td>
                      <button type="button" className="btn btn-sm" onClick={() => void handleToggleSite(site)}>
                        {site.enabled ? 'Disable' : 'Enable'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="panel section-stack">
          <div className="panel-header" style={{ marginBottom: 0 }}>
            <div>
              <h3>Paired Extension Sessions ({activeSessions.length} active)</h3>
              <p className="panel-subtitle">Bound strictly to loopback 127.0.0.1 and explicit extension origins.</p>
            </div>
          </div>
          {sessions.length === 0 ? (
            <div className="empty-state">
              No paired browser extensions yet. Generate a pairing code above and enter it in the Maple Side Panel.
            </div>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Session</th>
                    <th>Origin</th>
                    <th>Status</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {sessions.map(s => (
                    <tr key={s.sessionId}>
                      <td>
                        <div style={{ fontWeight: 600 }}>{s.label}</div>
                        <div className="muted mono" style={{ fontSize: 11.5 }}>{s.sessionId}</div>
                      </td>
                      <td className="mono" style={{ fontSize: 11.5 }}>{s.extensionOrigin}</td>
                      <td>
                        <span className={`status-text ${s.revokedAt ? 'status-deny' : 'status-allow'}`}>
                          {s.revokedAt ? 'Revoked' : 'Paired'}
                        </span>
                      </td>
                      <td>
                        {!s.revokedAt && (
                          <button type="button" className="btn btn-sm btn-danger" onClick={() => handleRevoke(s)}>
                            Revoke
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <div className="panel section-stack">
        <div className="panel-header" style={{ marginBottom: 0 }}>
          <div>
            <h3>Maple Web AI Protocol Preamble Preview</h3>
            <p className="panel-subtitle">
              Inspect the exact deterministic tool &amp; skill protocol injected into DeepSeek or Google AI Studio when you click Inject Maple Context.
            </p>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => void handlePreviewContext()} disabled={previewing}>
            {previewing ? 'Building...' : 'Preview Protocol Prompt'}
          </button>
        </div>
        {contextPreview && (
          <pre className="code-block mono" style={{ maxHeight: 260, overflow: 'auto' }}>{contextPreview}</pre>
        )}
      </div>
    </div>
  );
}
