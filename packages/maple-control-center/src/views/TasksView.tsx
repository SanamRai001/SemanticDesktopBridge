import React, { useCallback, useEffect, useState } from 'react';
import {
  api,
  type TaskEvent,
  type TaskRecord,
  type TaskStatus
} from '../api';
import type { ConfirmRequest } from '../components/ConfirmDialog';

function taskTone(status: TaskStatus): string {
  if (status === 'COMPLETED') return 'status-text status-allow';
  if (['RUNNING', 'PLANNING', 'EXECUTING_STEP', 'VERIFYING', 'RECOVERING', 'CREATED'].includes(status)) {
    return 'status-text status-info';
  }
  if (['WAITING_INPUT', 'WAITING_APPROVAL', 'PAUSED', 'PARTIAL', 'UNKNOWN', 'CANCEL_REQUESTED'].includes(status)) {
    return 'status-text status-ask';
  }
  return 'status-text status-deny';
}

export function TasksView({
  onError,
  onInfo,
  requestConfirm
}: {
  onError: (err: unknown) => void;
  onInfo: (msg: string) => void;
  requestConfirm: (req: ConfirmRequest) => void;
}) {
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [corruptedCount, setCorruptedCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [events, setEvents] = useState<TaskEvent[]>([]);
  const [goal, setGoal] = useState('');
  const [creating, setCreating] = useState(false);
  const [inputDraft, setInputDraft] = useState('');
  const [busyAction, setBusyAction] = useState(false);

  // Explicit reconciliation form for UNKNOWN tasks
  const [reconcileRes, setReconcileRes] = useState<'completed' | 'failed' | 'cancelled' | 'paused'>('cancelled');
  const [reconcileNote, setReconcileNote] = useState('');

  const loadTasks = useCallback(async () => {
    try {
      const res = await api.listTasks(50);
      setTasks(res.tasks || []);
      setCorruptedCount(res.corruptedCount || 0);
      if (!selectedId && res.tasks?.length) {
        setSelectedId(res.tasks[0].taskId);
      }
    } catch (err) {
      onError(err);
    } finally {
      setLoading(false);
    }
  }, [onError, selectedId]);

  const loadEvents = useCallback(async (taskId: string) => {
    try {
      const res = await api.getTaskEvents(taskId, 0);
      setEvents(res.events || []);
    } catch {
      setEvents([]);
    }
  }, []);

  useEffect(() => { void loadTasks(); }, [loadTasks]);

  useEffect(() => {
    if (selectedId) void loadEvents(selectedId);
    else setEvents([]);
  }, [selectedId, loadEvents]);

  // Live SSE updates for task state changes
  useEffect(() => {
    let es: EventSource | null = null;
    try {
      es = new EventSource('/api/v1/events', { withCredentials: true });
      es.onmessage = () => {
        void loadTasks();
        if (selectedId) void loadEvents(selectedId);
      };
    } catch {}
    return () => { es?.close(); };
  }, [loadTasks, loadEvents, selectedId]);

  const selectedTask = tasks.find(t => t.taskId === selectedId) || null;

  async function handleCreateTask(e: React.FormEvent) {
    e.preventDefault();
    if (!goal.trim()) return;
    setCreating(true);
    try {
      const key = `cc_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
      const res = await api.createTask(goal.trim(), key);
      setGoal('');
      setSelectedId(res.task.taskId);
      onInfo(`Created task ${res.task.taskId}.`);
      await loadTasks();
    } catch (err) {
      onError(err);
    } finally {
      setCreating(false);
    }
  }

  async function handleSubmitInput(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedTask || !inputDraft.trim()) return;
    setBusyAction(true);
    try {
      await api.submitTaskInput(selectedTask.taskId, inputDraft.trim());
      setInputDraft('');
      onInfo(`Submitted owner input to ${selectedTask.taskId}.`);
      await loadTasks();
      await loadEvents(selectedTask.taskId);
    } catch (err) {
      onError(err);
    } finally {
      setBusyAction(false);
    }
  }

  function handleCancel(task: TaskRecord) {
    requestConfirm({
      title: 'Cancel Task?',
      description: `Request cancellation for task ${task.taskId}. If an active external step cannot be confirmed stopped, Maple will mark the task UNKNOWN rather than guessing.`,
      confirmLabel: 'Cancel Task',
      danger: true,
      onConfirm: async () => {
        await api.cancelTask(task.taskId);
        onInfo(`Cancellation processed for ${task.taskId}.`);
        await loadTasks();
        await loadEvents(task.taskId);
      }
    });
  }

  async function handleResume(task: TaskRecord) {
    setBusyAction(true);
    try {
      await api.resumeTask(task.taskId);
      onInfo(`Resumed task ${task.taskId}.`);
      await loadTasks();
      await loadEvents(task.taskId);
    } catch (err) {
      onError(err);
    } finally {
      setBusyAction(false);
    }
  }

  function handleReconcile(task: TaskRecord) {
    requestConfirm({
      title: `Reconcile UNKNOWN Task as ${reconcileRes.toUpperCase()}?`,
      description: `Maple never auto-retries uncertain steps. Confirm that you have verified the real-world outcome and want to mark ${task.taskId} as ${reconcileRes.toUpperCase()}.`,
      confirmLabel: `Mark ${reconcileRes.toUpperCase()}`,
      onConfirm: async () => {
        await api.reconcileTask(task.taskId, {
          resolution: reconcileRes,
          note: reconcileNote.trim() || undefined
        });
        setReconcileNote('');
        onInfo(`Reconciled ${task.taskId} -> ${reconcileRes.toUpperCase()}.`);
        await loadTasks();
        await loadEvents(task.taskId);
      }
    });
  }

  const unknownCount = tasks.filter(t => t.status === 'UNKNOWN').length;

  return (
    <div className="section-stack">
      <div className="page-header">
        <div>
          <h2>Tasks &amp; Execution Queue</h2>
          <p>
            Durable agent tasks with step budgets, live event streaming, and explicit reconciliation for uncertain crash outcomes.
          </p>
        </div>
        <button type="button" className="btn" onClick={() => void loadTasks()} disabled={loading}>
          Refresh
        </button>
      </div>

      {corruptedCount > 0 && (
        <div className="banner banner-warn">
          {corruptedCount} corrupted task record(s) detected on disk and preserved for manual inspection.
        </div>
      )}

      {unknownCount > 0 && (
        <div className="banner banner-warn">
          {unknownCount} task(s) are in UNKNOWN state following an interrupted step and require explicit owner reconciliation.
        </div>
      )}

      {/* Create Task */}
      <form className="panel" onSubmit={handleCreateTask}>
        <div className="panel-header">
          <h3>Dispatch New Task</h3>
          <span className="muted mono" style={{ fontSize: 11.5 }}>CLI: maple tasks create &quot;&lt;goal&gt;&quot;</span>
        </div>
        <div className="row" style={{ alignItems: 'stretch' }}>
          <input
            type="text"
            value={goal}
            onChange={e => setGoal(e.target.value)}
            placeholder="Describe the bounded goal for Maple's agent loop…"
            style={{ flex: 1, minWidth: 260 }}
          />
          <button type="submit" className="btn btn-primary" disabled={creating || !goal.trim()}>
            {creating ? 'Starting…' : 'Start Task'}
          </button>
        </div>
      </form>

      {/* Split Workspace: Task Queue + Inspector */}
      <div className="grid-2" style={{ alignItems: 'start' }}>
        <div className="panel">
          <div className="panel-header">
            <h3>Task Ledger</h3>
            <span className="muted mono">{tasks.length} tasks</span>
          </div>
          {loading ? (
            <div className="empty">Loading tasks…</div>
          ) : tasks.length === 0 ? (
            <div className="empty">No tasks recorded yet.</div>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Status</th>
                    <th>Goal</th>
                    <th className="num-col">Steps</th>
                  </tr>
                </thead>
                <tbody>
                  {tasks.map(t => (
                    <tr
                      key={t.taskId}
                      onClick={() => setSelectedId(t.taskId)}
                      style={{
                        cursor: 'pointer',
                        background: t.taskId === selectedId ? 'var(--accent-soft)' : undefined
                      }}
                    >
                      <td><span className={taskTone(t.status)}>{t.status}</span></td>
                      <td>
                        <div style={{ fontWeight: 500 }}>{t.goal}</div>
                        <div className="mono muted" style={{ fontSize: 11 }}>
                          {t.taskId} · {new Date(t.updatedAt).toLocaleTimeString()}
                        </div>
                      </td>
                      <td className="num-col mono">
                        {t.budgets.usedSteps}/{t.budgets.maxSteps}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="panel section-stack">
          {!selectedTask ? (
            <div className="empty">Select a task from the ledger to inspect its timeline and controls.</div>
          ) : (
            <>
              <div className="row-between">
                <div>
                  <h3>{selectedTask.goal}</h3>
                  <div className="mono muted" style={{ fontSize: 11.5, marginTop: 3 }}>
                    {selectedTask.taskId} · <span className={taskTone(selectedTask.status)}>{selectedTask.status}</span>
                    {selectedTask.lastReason ? ` · ${selectedTask.lastReason}` : ''}
                  </div>
                </div>
                <div className="row">
                  {['PAUSED', 'BLOCKED'].includes(selectedTask.status) && (
                    <button type="button" className="btn btn-primary btn-sm" disabled={busyAction} onClick={() => void handleResume(selectedTask)}>
                      Resume
                    </button>
                  )}
                  {!['COMPLETED', 'FAILED', 'CANCELLED', 'UNKNOWN'].includes(selectedTask.status) && (
                    <button type="button" className="btn btn-danger btn-sm" disabled={busyAction} onClick={() => handleCancel(selectedTask)}>
                      Cancel
                    </button>
                  )}
                </div>
              </div>

              {/* Explicit UNKNOWN Reconciliation Panel */}
              {selectedTask.status === 'UNKNOWN' && (
                <div className="banner banner-warn" style={{ flexDirection: 'column', alignItems: 'stretch', marginBottom: 0 }}>
                  <strong>Explicit Reconciliation Required</strong>
                  <p style={{ margin: '4px 0 8px', fontSize: 12.5 }}>
                    An execution step was interrupted without a verified terminal signal. Verify side effects on disk or in external systems, then choose the authoritative outcome:
                  </p>
                  <div className="grid-2" style={{ marginBottom: 8 }}>
                    <label className="field">
                      Verified Outcome
                      <select value={reconcileRes} onChange={e => setReconcileRes(e.target.value as typeof reconcileRes)}>
                        <option value="cancelled">Cancelled (did not take effect / aborted)</option>
                        <option value="failed">Failed (partial or errored)</option>
                        <option value="completed">Completed (effect verified)</option>
                        <option value="paused">Paused (safe to resume manually)</option>
                      </select>
                    </label>
                    <label className="field">
                      Owner Note (optional)
                      <input
                        type="text"
                        value={reconcileNote}
                        onChange={e => setReconcileNote(e.target.value)}
                        placeholder="e.g. Verified git status clean"
                      />
                    </label>
                  </div>
                  <div>
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => handleReconcile(selectedTask)}>
                      Reconcile Outcome
                    </button>
                  </div>
                </div>
              )}

              {/* Waiting Input Prompt */}
              {selectedTask.status === 'WAITING_INPUT' && (
                <form onSubmit={handleSubmitInput} className="section-stack" style={{ gap: 8 }}>
                  <div className="banner banner-info" style={{ marginBottom: 0 }}>
                    <strong>Waiting for owner input:</strong>{' '}
                    {typeof selectedTask.pendingQuestion === 'string'
                      ? selectedTask.pendingQuestion
                      : JSON.stringify(selectedTask.pendingQuestion || 'Provide guidance to continue.')}
                  </div>
                  <div className="row">
                    <input
                      type="text"
                      value={inputDraft}
                      onChange={e => setInputDraft(e.target.value)}
                      placeholder="Type response…"
                      style={{ flex: 1 }}
                    />
                    <button type="submit" className="btn btn-primary btn-sm" disabled={busyAction || !inputDraft.trim()}>
                      Send Input
                    </button>
                  </div>
                </form>
              )}

              {/* Timeline */}
              <div>
                <h4 style={{ marginBottom: 8 }}>Event Timeline ({events.length})</h4>
                {events.length === 0 ? (
                  <div className="muted" style={{ fontSize: 12.5 }}>No events recorded for this task.</div>
                ) : (
                  <div className="table-wrap" style={{ maxHeight: 340, overflowY: 'auto' }}>
                    <table className="table">
                      <thead>
                        <tr>
                          <th>#</th>
                          <th>Type</th>
                          <th>Detail</th>
                        </tr>
                      </thead>
                      <tbody>
                        {events.map(ev => (
                          <tr key={ev.seq}>
                            <td className="mono muted">{ev.seq}</td>
                            <td className="mono">{ev.type}</td>
                            <td className="mono muted" style={{ fontSize: 11.5 }}>
                              {JSON.stringify(ev.payload).slice(0, 140)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
