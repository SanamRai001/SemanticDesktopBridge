import { useCallback, useEffect, useState } from 'react';
import {
  api,
  type ActionReceipt,
  type AuditEvent,
  type ReceiptSummary
} from '../api';

type ActivitySubTab = 'audit' | 'receipts';

function decisionTone(d: string | null | undefined): string {
  const up = (d || '').toUpperCase();
  if (['ALLOW', 'ALLOWED', 'GRANTED', 'OBSERVED_EXPECTED', 'CONFIRMED_APPLIED'].includes(up)) {
    return 'status-text status-allow';
  }
  if (['ASK', 'UNKNOWN', 'PARTIAL', 'RECONCILE_FIRST', 'DISPATCHED_UNVERIFIED'].includes(up)) {
    return 'status-text status-ask';
  }
  if (['DENY', 'DENIED', 'REVOKED', 'BLOCKED', 'FAILED', 'OBSERVED_DIFFERENT'].includes(up)) {
    return 'status-text status-deny';
  }
  return 'status-text status-neutral';
}

export function ActivityView({
  onError,
  onInfo
}: {
  onError: (err: unknown) => void;
  onInfo?: (msg: string) => void;
}) {
  const [subTab, setSubTab] = useState<ActivitySubTab>('audit');
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [decisionFilter, setDecisionFilter] = useState('');
  const [toolFilter, setToolFilter] = useState('');
  const [clientFilter, setClientFilter] = useState('');

  // Action Receipts state
  const [receipts, setReceipts] = useState<ActionReceipt[]>([]);
  const [summary, setSummary] = useState<ReceiptSummary>({ total: 0, needsReconciliation: 0, byOutcome: {} });
  const [needsOnly, setNeedsOnly] = useState(false);
  const [reconcilingId, setReconcilingId] = useState<string | null>(null);
  const [reconcileChoice, setReconcileChoice] = useState<'CONFIRMED_APPLIED' | 'CONFIRMED_NOT_APPLIED' | 'ROLLED_BACK' | 'DISMISSED'>('CONFIRMED_NOT_APPLIED');
  const [reconcileNote, setReconcileNote] = useState('');

  const loadAudit = useCallback(async () => {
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

  const loadReceipts = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listReceipts({
        limit: 100,
        needsReconciliation: needsOnly
      });
      setReceipts(res.receipts || []);
      setSummary(res.summary || { total: 0, needsReconciliation: 0, byOutcome: {} });
    } catch (err) {
      onError(err);
    } finally {
      setLoading(false);
    }
  }, [needsOnly, onError]);

  useEffect(() => {
    if (subTab === 'audit') void loadAudit();
    else void loadReceipts();
  }, [subTab, loadAudit, loadReceipts]);

  async function handleReconcile(receiptId: string) {
    try {
      await api.reconcileReceipt(receiptId, {
        resolution: reconcileChoice,
        note: reconcileNote.trim() || undefined
      });
      setReconcilingId(null);
      setReconcileNote('');
      onInfo?.(`Reconciled receipt ${receiptId} as ${reconcileChoice}.`);
      await loadReceipts();
    } catch (err) {
      onError(err);
    }
  }

  return (
    <div className="section-stack">
      <div className="page-header">
        <div>
          <h2>Activity, Audit &amp; Action Receipts</h2>
          <p>
            Immutable security audit trail and scrubbed <code className="mono">maple.receipt/1</code> execution receipts with fail-closed reconciliation for uncertain outcomes.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => void (subTab === 'audit' ? loadAudit() : loadReceipts())}
          disabled={loading}
        >
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      <div className="subtabs" role="tablist">
        <button type="button" className={`subtab ${subTab === 'audit' ? 'active' : ''}`} onClick={() => setSubTab('audit')}>
          Audit Stream ({total})
        </button>
        <button type="button" className={`subtab ${subTab === 'receipts' ? 'active' : ''}`} onClick={() => setSubTab('receipts')}>
          Action Receipts ({summary.total}{summary.needsReconciliation > 0 ? ` · ${summary.needsReconciliation} pending` : ''})
        </button>
      </div>

      {subTab === 'audit' && (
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
      )}

      {subTab === 'receipts' && (
        <div className="section-stack">
          <div className="kpi-strip">
            <div className="kpi-cell">
              <div className="kpi-label">Total Receipts</div>
              <div className="kpi-value">{summary.total}</div>
              <div className="kpi-meta">Secret-scrubbed maple.receipt/1</div>
            </div>
            <div className="kpi-cell">
              <div className="kpi-label">Needs Reconciliation</div>
              <div className="kpi-value">
                <span className={summary.needsReconciliation > 0 ? 'status-text status-ask' : 'status-text status-allow'}>
                  {summary.needsReconciliation}
                </span>
              </div>
              <div className="kpi-meta">UNKNOWN / PARTIAL fail-closed items</div>
            </div>
            <div className="kpi-cell">
              <div className="kpi-label">Observed Expected</div>
              <div className="kpi-value">{summary.byOutcome?.OBSERVED_EXPECTED || 0}</div>
              <div className="kpi-meta">Verified outcomes</div>
            </div>
          </div>

          <div className="panel">
            <div className="panel-header">
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={needsOnly}
                  onChange={e => setNeedsOnly(e.target.checked)}
                />
                Show only receipts requiring owner reconciliation
              </label>
              <span className="muted mono" style={{ fontSize: 11.5 }}>CLI: maple receipts list</span>
            </div>

            {receipts.length === 0 ? (
              <div className="empty">No action receipts recorded for this filter.</div>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Time</th>
                      <th>Tool</th>
                      <th className="num-col">Rank</th>
                      <th>Outcome</th>
                      <th>Retry Policy</th>
                      <th>Summary</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {receipts.map(r => (
                      <tr key={r.receiptId}>
                        <td className="mono muted" style={{ whiteSpace: 'nowrap' }}>
                          {r.ts ? new Date(r.ts).toLocaleTimeString() : '—'}
                        </td>
                        <td>
                          <div className="mono">{r.tool}</div>
                          <div className="mono muted" style={{ fontSize: 11 }}>{r.receiptId}</div>
                        </td>
                        <td className="num-col mono">{r.riskRank}</td>
                        <td><span className={decisionTone(r.outcome)}>{r.outcome}</span></td>
                        <td><span className={decisionTone(r.retryPolicy)}>{r.retryPolicy}</span></td>
                        <td style={{ fontSize: 12.5 }}>
                          <div>{r.summary || '—'}</div>
                          {r.reconciliation && (
                            <div className="muted" style={{ fontSize: 11.5 }}>
                              Reconciled: {r.reconciliation.resolution}{r.reconciliation.note ? ` · ${r.reconciliation.note}` : ''}
                            </div>
                          )}
                        </td>
                        <td>
                          {r.needsReconciliation ? (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              onClick={() => setReconcilingId(r.receiptId)}
                            >
                              Reconcile
                            </button>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {reconcilingId && (
            <div className="panel section-stack">
              <div className="row-between">
                <h3>Reconcile Receipt {reconcilingId}</h3>
                <button type="button" className="btn btn-sm" onClick={() => setReconcilingId(null)}>Cancel</button>
              </div>
              <div className="grid-2">
                <label className="field">
                  Owner Resolution
                  <select value={reconcileChoice} onChange={e => setReconcileChoice(e.target.value as typeof reconcileChoice)}>
                    <option value="CONFIRMED_NOT_APPLIED">CONFIRMED_NOT_APPLIED</option>
                    <option value="CONFIRMED_APPLIED">CONFIRMED_APPLIED</option>
                    <option value="ROLLED_BACK">ROLLED_BACK</option>
                    <option value="DISMISSED">DISMISSED</option>
                  </select>
                </label>
                <label className="field">
                  Verification Note
                  <input
                    type="text"
                    value={reconcileNote}
                    onChange={e => setReconcileNote(e.target.value)}
                    placeholder="Verified real-world state on disk/browser"
                  />
                </label>
              </div>
              <div>
                <button type="button" className="btn btn-primary btn-sm" onClick={() => void handleReconcile(reconcilingId)}>
                  Record Reconciliation
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
