import { useCallback, useEffect, useState } from 'react';
import { api, type AuditEvent } from '../api';

function decisionTone(d: string | null | undefined): string {
  const up = (d || '').toUpperCase();
  if (up === 'ALLOW' || up === 'ALLOWED' || up === 'GRANTED') return 'status-text status-allow';
  if (up === 'ASK' || up === 'UNKNOWN') return 'status-text status-ask';
  if (up === 'DENY' || up === 'DENIED' || up === 'REVOKED' || up === 'BLOCKED') return 'status-text status-deny';
  return 'status-text status-neutral';
}

export function ActivityView({ onError }: { onError: (err: unknown) => void }) {
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [decisionFilter, setDecisionFilter] = useState('');
  const [toolFilter, setToolFilter] = useState('');
  const [clientFilter, setClientFilter] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listActivity({
        limit: 100,
        decision: decisionFilter || undefined,
        tool: toolFilter.trim() || undefined,
        clientId: clientFilter.trim() || undefined
      });
      setEvents(res.events || []);
      setTotal(res.total || 0);
    } catch (err) {
      onError(err);
    } finally {
      setLoading(false);
    }
  }, [decisionFilter, toolFilter, clientFilter, onError]);

  useEffect(() => { void load(); }, [load]);

  return (
    <div className="section-stack">
      <div className="page-header">
        <div>
          <h2>Activity &amp; Audit</h2>
          <p>
            Immutable security and authorization ledger across Control API, MCP tool calls, grants, and revocations.
          </p>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => void load()} disabled={loading}>
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      <div className="panel">
        <div className="grid-3" style={{ marginBottom: 14 }}>
          <label className="field">
            Decision
            <select value={decisionFilter} onChange={e => setDecisionFilter(e.target.value)}>
              <option value="">All decisions</option>
              <option value="ALLOW">ALLOW</option>
              <option value="ASK">ASK</option>
              <option value="DENIED">DENIED</option>
              <option value="REVOKED">REVOKED</option>
            </select>
          </label>
          <label className="field">
            Tool / Action
            <input
              type="text"
              value={toolFilter}
              onChange={e => setToolFilter(e.target.value)}
              placeholder="Filter by tool name…"
            />
          </label>
          <label className="field">
            Client ID
            <input
              type="text"
              value={clientFilter}
              onChange={e => setClientFilter(e.target.value)}
              placeholder="Filter by client…"
            />
          </label>
        </div>

        <div className="row-between" style={{ marginBottom: 10 }}>
          <span className="muted mono" style={{ fontSize: 12 }}>
            Showing {events.length} of {total} recorded events
          </span>
          <span className="muted mono" style={{ fontSize: 11.5 }}>
            CLI: maple audit list --limit 50
          </span>
        </div>

        {loading && events.length === 0 ? (
          <div className="section-stack" style={{ gap: 8 }}>
            <div className="skeleton" />
            <div className="skeleton" />
            <div className="skeleton" />
          </div>
        ) : events.length === 0 ? (
          <div className="empty">No audit events match the current filter.</div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Decision</th>
                  <th>Tool / Event</th>
                  <th>Client</th>
                  <th>Transport</th>
                  <th>Reason</th>
                </tr>
              </thead>
              <tbody>
                {events.map((ev, i) => (
                  <tr key={`${ev.ts}-${i}`}>
                    <td className="mono muted" style={{ whiteSpace: 'nowrap' }}>
                      {ev.ts ? new Date(ev.ts).toLocaleTimeString() : '—'}
                    </td>
                    <td>
                      <span className={decisionTone(ev.decision || ev.status)}>
                        {ev.decision || ev.status || '—'}
                      </span>
                    </td>
                    <td className="mono">{ev.tool || ev.eventType || '—'}</td>
                    <td className="mono muted">{ev.clientId || ev.mapleClientId || '—'}</td>
                    <td className="muted">{ev.transport || '—'}</td>
                    <td style={{ fontSize: 12.5 }}>{ev.reason || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
