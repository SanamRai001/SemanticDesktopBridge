import React, { useCallback, useEffect, useState } from 'react';
import { api, type ScheduledWorkflowRecord, type WorkflowTickerStatus } from '../../api';
import type { ConfirmRequest } from '../../components/ConfirmDialog';

export function ScheduledWorkflowsPanel({
  onError,
  onInfo,
  requestConfirm
}: {
  onError: (err: unknown) => void;
  onInfo: (msg: string) => void;
  requestConfirm: (req: ConfirmRequest) => void;
}) {
  const [workflows, setWorkflows] = useState<ScheduledWorkflowRecord[]>([]);
  const [ticker, setTicker] = useState<WorkflowTickerStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [ticking, setTicking] = useState(false);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [scheduleType, setScheduleType] = useState<'manual' | 'interval' | 'daily'>('daily');
  const [dailyTime, setDailyTime] = useState('09:00');
  const [intervalMinutes, setIntervalMinutes] = useState('60');
  const [targetType, setTargetType] = useState<'daily_summary' | 'specialist_agent' | 'skill' | 'plugin_tool'>('daily_summary');
  const [agentId, setAgentId] = useState('terminal');
  const [agentAction, setAgentAction] = useState('status');
  const [slugOrTool, setSlugOrTool] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listWorkflows();
      setWorkflows(res.workflows || []);
      setTicker(res.ticker || null);
    } catch (err) {
      onError(err);
    } finally {
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    try {
      const payload: Record<string, unknown> =
        targetType === 'specialist_agent'
          ? { agentId, action: agentAction, args: {} }
          : targetType === 'skill'
            ? { slug: slugOrTool.trim() }
            : targetType === 'plugin_tool'
              ? { toolName: slugOrTool.trim(), args: {} }
              : {};

      const res = await api.upsertWorkflow({
        name: name.trim(),
        description: description.trim(),
        enabled: true,
        scheduleType,
        dailyTime: scheduleType === 'daily' ? dailyTime : undefined,
        intervalMinutes: scheduleType === 'interval' ? Number.parseInt(intervalMinutes, 10) || 60 : undefined,
        targetType,
        payload
      });
      setName('');
      setDescription('');
      setSlugOrTool('');
      onInfo(`Created workflow "${res.workflow.name}".`);
      await load();
    } catch (err) {
      onError(err);
    } finally {
      setSaving(false);
    }
  }

  async function handleRun(wf: ScheduledWorkflowRecord) {
    setRunningId(wf.id);
    try {
      const res = await api.runWorkflowNow(wf.id);
      onInfo(`Workflow "${wf.name}" finished with status ${res.status}${res.run.receiptId ? ` (${res.run.receiptId})` : ''}.`);
      await load();
    } catch (err) {
      onError(err);
    } finally {
      setRunningId(null);
    }
  }

  async function handleToggle(wf: ScheduledWorkflowRecord) {
    try {
      await api.upsertWorkflow({
        id: wf.id,
        name: wf.name,
        description: wf.description,
        enabled: !wf.enabled,
        scheduleType: wf.scheduleType,
        dailyTime: wf.dailyTime || undefined,
        intervalMinutes: wf.intervalMinutes || undefined,
        targetType: wf.targetType,
        payload: wf.payload
      });
      await load();
    } catch (err) {
      onError(err);
    }
  }

  function handleDelete(wf: ScheduledWorkflowRecord) {
    requestConfirm({
      title: `Remove workflow "${wf.name}"?`,
      description: 'Deletes this scheduled workflow definition and its local run history.',
      confirmLabel: 'Remove Workflow',
      danger: true,
      onConfirm: async () => {
        await api.deleteWorkflow(wf.id);
        onInfo(`Removed workflow "${wf.name}".`);
        await load();
      }
    });
  }

  async function handleTickDue() {
    setTicking(true);
    try {
      const res = await api.tickWorkflows();
      onInfo(`Checked due schedules: ${res.executed} workflow(s) executed.`);
      await load();
    } catch (err) {
      onError(err);
    } finally {
      setTicking(false);
    }
  }

  return (
    <div className="section-stack">
      <section className="panel section-stack">
        <div className="row-between">
          <div>
            <h2>Scheduled Workflows & Automation</h2>
            <p className="panel-subtitle">
              Automate daily summaries, specialist checks, saved skills, and plugin tools through Maple's centralized authorization and receipt ledger.
            </p>
            {ticker && (
              <div className="muted mono" style={{ fontSize: 11.5, marginTop: 4 }}>
                Auto-ticker: {ticker.running ? `Active (every ${Math.round(ticker.intervalMs / 1000)}s)` : 'Manual only'}
                {ticker.lastTickAt ? ` · Last check ${new Date(ticker.lastTickAt).toLocaleTimeString()} (${ticker.lastTickExecuted} ran)` : ' · Waiting for first cycle'}
              </div>
            )}
          </div>
          <button type="button" className="btn btn-sm" disabled={ticking} onClick={() => void handleTickDue()}>
            {ticking ? 'Checking…' : 'Run Due Schedules'}
          </button>
        </div>

        <form className="section-stack" onSubmit={handleCreate}>
          <div className="grid-2">
            <label className="field">
              Workflow Name
              <input value={name} onChange={e => setName(e.target.value)} placeholder="Morning Daily Summary" required />
            </label>
            <label className="field">
              Target Action
              <select
                value={targetType}
                onChange={e => setTargetType(e.target.value as 'daily_summary' | 'specialist_agent' | 'skill' | 'plugin_tool')}
              >
                <option value="daily_summary">My Maple · Daily Summary</option>
                <option value="specialist_agent">Specialist Agent Action</option>
                <option value="skill">Skillful · Load Saved Skill</option>
                <option value="plugin_tool">Plugins Hub · Run Federated Tool</option>
              </select>
            </label>
          </div>

          <div className="grid-3">
            <label className="field">
              Schedule Type
              <select value={scheduleType} onChange={e => setScheduleType(e.target.value as 'manual' | 'interval' | 'daily')}>
                <option value="daily">Daily at Time</option>
                <option value="interval">Every N Minutes</option>
                <option value="manual">Manual Trigger Only</option>
              </select>
            </label>

            {scheduleType === 'daily' && (
              <label className="field">
                Daily Time (24h)
                <input type="time" value={dailyTime} onChange={e => setDailyTime(e.target.value)} />
              </label>
            )}

            {scheduleType === 'interval' && (
              <label className="field">
                Interval (Minutes)
                <input type="number" min={5} max={10080} value={intervalMinutes} onChange={e => setIntervalMinutes(e.target.value)} />
              </label>
            )}

            <label className="field">
              Description
              <input value={description} onChange={e => setDescription(e.target.value)} placeholder="Optional purpose…" />
            </label>
          </div>

          {targetType === 'specialist_agent' && (
            <div className="grid-2">
              <label className="field">
                Specialist Agent
                <select value={agentId} onChange={e => setAgentId(e.target.value)}>
                  <option value="terminal">Terminal Agent</option>
                  <option value="browser">Browser Agent</option>
                  <option value="desktop">Desktop Agent</option>
                </select>
              </label>
              <label className="field">
                Action
                <input value={agentAction} onChange={e => setAgentAction(e.target.value)} placeholder="status" />
              </label>
            </div>
          )}

          {(targetType === 'skill' || targetType === 'plugin_tool') && (
            <label className="field">
              {targetType === 'skill' ? 'Skill Slug' : 'Federated Tool Name'}
              <input
                value={slugOrTool}
                onChange={e => setSlugOrTool(e.target.value)}
                placeholder={targetType === 'skill' ? 'e.g. code-review-checklist' : 'e.g. plugin_workspace_diagnostics__node_version'}
              />
            </label>
          )}

          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button type="submit" className="btn btn-primary" disabled={saving || !name.trim()}>
              {saving ? 'Saving…' : 'Create Workflow'}
            </button>
          </div>
        </form>
      </section>

      <section className="panel section-stack">
        <h3>Configured Workflows ({workflows.length})</h3>
        {loading ? (
          <p className="muted">Loading workflows…</p>
        ) : workflows.length === 0 ? (
          <p className="muted">No scheduled workflows configured yet. Create a daily summary or specialist check above.</p>
        ) : (
          <div className="section-stack">
            {workflows.map(wf => (
              <div key={wf.id} style={{ borderTop: '1px solid var(--border)', paddingTop: 10 }}>
                <div className="row-between">
                  <div>
                    <strong>{wf.name}</strong>
                    <div className="muted mono" style={{ fontSize: 12 }}>
                      {wf.targetType} · {wf.scheduleType}
                      {wf.scheduleType === 'daily' && wf.dailyTime ? ` @ ${wf.dailyTime}` : ''}
                      {wf.scheduleType === 'interval' && wf.intervalMinutes ? ` / ${wf.intervalMinutes}m` : ''}
                      {' · '}
                      {wf.enabled ? 'ENABLED' : 'PAUSED'}
                      {wf.lastStatus ? ` · Last: ${wf.lastStatus}` : ''}
                    </div>
                  </div>
                  <div className="row">
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={runningId === wf.id}
                      onClick={() => void handleRun(wf)}
                    >
                      {runningId === wf.id ? 'Running…' : 'Run Now'}
                    </button>
                    <button type="button" className="btn btn-sm" onClick={() => void handleToggle(wf)}>
                      {wf.enabled ? 'Pause' : 'Enable'}
                    </button>
                    <button type="button" className="btn btn-sm" onClick={() => handleDelete(wf)}>
                      Remove
                    </button>
                  </div>
                </div>
                {wf.lastOutputPreview && (
                  <div className="muted mono" style={{ fontSize: 12, marginTop: 4 }}>
                    Output: {wf.lastOutputPreview}
                    {wf.lastReceiptId ? ` · Receipt ${wf.lastReceiptId}` : ''}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
