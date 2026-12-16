import React, { useCallback, useEffect, useState } from 'react';
import {
  api,
  type OwnerPreference,
  type SavedSkill,
  type SkillHistory,
  type TaskEvent,
  type TaskRecord,
  type TaskStatus
} from '../api';
import type { ConfirmRequest } from '../components/ConfirmDialog';
import { SkillfulCatalogPanel } from '../features/tasks/SkillfulCatalogPanel';
import { SpecialistAgentsPanel } from '../features/tasks/SpecialistAgentsPanel';
import { ScheduledWorkflowsPanel } from '../features/tasks/ScheduledWorkflowsPanel';
import { F8CapabilitiesPanel } from '../features/tasks/F8CapabilitiesPanel';

type TasksSubTab = 'agent' | 'specialists' | 'skillful' | 'workflows' | 'packages';

function taskTone(status: TaskStatus | string): string {
  const up = String(status || '').toUpperCase();
  if (['COMPLETED', 'SUCCEEDED', 'OK', 'RUNNING', 'ACTIVE', 'READY'].includes(up)) return 'status-text status-allow';
  if (['PLANNING', 'EXECUTING_STEP', 'VERIFYING', 'RECOVERING', 'CREATED', 'QUEUED', 'STARTING'].includes(up)) {
    return 'status-text status-info';
  }
  if (['WAITING_INPUT', 'WAITING_APPROVAL', 'PAUSED', 'PARTIAL', 'UNKNOWN', 'CANCEL_REQUESTED'].includes(up)) {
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
  const [subTab, setSubTab] = useState<TasksSubTab>('agent');
  const [showLegacy, setShowLegacy] = useState(false);
  const [agentMode, setAgentMode] = useState<'tasks' | 'jobs'>('tasks');
  const [specialistMode, setSpecialistMode] = useState<'agents' | 'legacy'>('agents');
  const [skillfulMode, setSkillfulMode] = useState<'catalog' | 'preferences'>('catalog');

  // --- Sub-tab 1: Task Agent ---
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [corruptedCount, setCorruptedCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [events, setEvents] = useState<TaskEvent[]>([]);
  const [goal, setGoal] = useState('');
  const [creating, setCreating] = useState(false);
  const [inputDraft, setInputDraft] = useState('');
  const [busyAction, setBusyAction] = useState(false);
  const [reconcileRes, setReconcileRes] = useState<'completed' | 'failed' | 'cancelled' | 'paused'>('cancelled');
  const [reconcileNote, setReconcileNote] = useState('');

  // --- Sub-tab 2: Durable Jobs & Managed Services ---
  const [jobs, setJobs] = useState<Array<Record<string, unknown>>>([]);
  const [jobsAvailable, setJobsAvailable] = useState(true);
  const [services, setServices] = useState<Array<Record<string, unknown>>>([]);
  const [servicesAvailable, setServicesAvailable] = useState(true);
  const [jobsLoading, setJobsLoading] = useState(false);
  const [logTitle, setLogTitle] = useState('');
  const [logOutput, setLogOutput] = useState('');
  const [logOffset, setLogOffset] = useState(0);
  const [logSource, setLogSource] = useState<{ kind: 'job' | 'service'; id: string } | null>(null);

  // --- Sub-tab 3: Owner Preferences & Versioned Markdown Skills ---
  const [preferences, setPreferences] = useState<OwnerPreference[]>([]);
  const [skills, setSkills] = useState<SavedSkill[]>([]);
  const [memoryLoading, setMemoryLoading] = useState(false);
  const [prefKey, setPrefKey] = useState('');
  const [prefValue, setPrefValue] = useState('');
  const [prefScope, setPrefScope] = useState<'global' | 'repo'>('global');
  const [prefNote, setPrefNote] = useState('');
  const [skillSlug, setSkillSlug] = useState('');
  const [skillTitle, setSkillTitle] = useState('');
  const [skillTags, setSkillTags] = useState('');
  const [skillBody, setSkillBody] = useState('');
  const [selectedHistory, setSelectedHistory] = useState<SkillHistory | null>(null);

  // --- Sub-tab 4: Browser & Desktop Automation ---
  const [browserStatus, setBrowserStatus] = useState<{ managed: Record<string, unknown> | null; existing: Record<string, unknown> } | null>(null);
  const [desktopStatus, setDesktopStatus] = useState<{ platform: string; windowsSupported: boolean; status: Record<string, unknown> } | null>(null);
  const [autoLoading, setAutoLoading] = useState(false);
  const [browserUrl, setBrowserUrl] = useState('');
  const [autoResult, setAutoResult] = useState<string>('');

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

  const loadJobsAndServices = useCallback(async () => {
    setJobsLoading(true);
    try {
      const [jb, sv] = await Promise.all([
        api.listJobs(30).catch(() => ({ ok: true, available: false, jobs: [] })),
        api.listServices().catch(() => ({ ok: true, available: false, services: [] }))
      ]);
      setJobsAvailable(jb.available !== false);
      setJobs(jb.jobs || []);
      setServicesAvailable(sv.available !== false);
      setServices(sv.services || []);
    } catch (err) {
      onError(err);
    } finally {
      setJobsLoading(false);
    }
  }, [onError]);

  const loadMemory = useCallback(async () => {
    setMemoryLoading(true);
    try {
      const [pr, sk] = await Promise.all([
        api.listPreferences(),
        api.listSkills()
      ]);
      setPreferences(pr.preferences || []);
      setSkills(sk.skills || []);
    } catch (err) {
      onError(err);
    } finally {
      setMemoryLoading(false);
    }
  }, [onError]);

  const loadAutomation = useCallback(async () => {
    setAutoLoading(true);
    try {
      const [br, dt] = await Promise.all([
        api.getBrowserStatus().catch(() => null),
        api.getDesktopStatus().catch(() => null)
      ]);
      if (br) setBrowserStatus({ managed: br.managed, existing: br.existing });
      if (dt) setDesktopStatus({ platform: dt.platform, windowsSupported: dt.windowsSupported, status: dt.status });
    } catch (err) {
      onError(err);
    } finally {
      setAutoLoading(false);
    }
  }, [onError]);

  useEffect(() => { void loadTasks(); }, [loadTasks]);

  useEffect(() => {
    if (selectedId) void loadEvents(selectedId);
    else setEvents([]);
  }, [selectedId, loadEvents]);

  useEffect(() => {
    if (subTab === 'agent' && agentMode === 'jobs') void loadJobsAndServices();
    if (subTab === 'skillful' && skillfulMode === 'preferences') void loadMemory();
    if (subTab === 'specialists' && specialistMode === 'legacy') void loadAutomation();
  }, [subTab, agentMode, skillfulMode, specialistMode, loadJobsAndServices, loadMemory, loadAutomation]);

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

  async function handleSaveTaskAsSkill(task: TaskRecord) {
    setBusyAction(true);
    try {
      const res = await api.draftSkillFromTask({ taskId: task.taskId, save: true });
      onInfo(`Saved reusable skill "${res.skill.slug}" (v${res.skill.version}) from task ${task.taskId}.`);
      await loadMemory();
    } catch (err) {
      onError(err);
    } finally {
      setBusyAction(false);
    }
  }

  async function inspectLog(kind: 'job' | 'service', id: string, offset = 0) {
    try {
      const res = kind === 'job'
        ? await api.getJobOutput(id, offset, 16384)
        : await api.getServiceOutput(id, offset, 16384);
      const chunk = String(res.result?.output ?? res.result?.chunk ?? res.result?.data ?? '');
      const next = Number(res.result?.nextOffset ?? offset + chunk.length);
      setLogSource({ kind, id });
      setLogTitle(`${kind === 'job' ? 'Job' : 'Service'} ${id}`);
      setLogOutput(offset === 0 ? (chunk || '(No log output yet)') : `${logOutput}${chunk}`);
      setLogOffset(Number.isFinite(next) ? next : offset);
    } catch (err) {
      onError(err);
    }
  }

  async function handleAddPreference(e: React.FormEvent) {
    e.preventDefault();
    if (!prefKey.trim() || !prefValue.trim()) return;
    try {
      await api.setPreference({
        key: prefKey.trim(),
        value: prefValue.trim(),
        scope: prefScope,
        note: prefNote.trim() || undefined
      });
      setPrefKey('');
      setPrefValue('');
      setPrefNote('');
      onInfo('Saved owner preference to atomic JSON memory.');
      await loadMemory();
    } catch (err) {
      onError(err);
    }
  }

  async function handleSaveSkill(e: React.FormEvent) {
    e.preventDefault();
    if (!skillSlug.trim() || !skillTitle.trim() || !skillBody.trim()) return;
    try {
      const tags = skillTags.split(',').map(s => s.trim()).filter(Boolean);
      const res = await api.saveSkill({
        slug: skillSlug.trim(),
        title: skillTitle.trim(),
        tags,
        body: skillBody
      });
      onInfo(`Saved skill "${res.skill.slug}" (v${res.skill.version}).`);
      setSelectedHistory(null);
      await loadMemory();
    } catch (err) {
      onError(err);
    }
  }

  async function runBrowserQuickAction(payload: Record<string, unknown>, label: string) {
    try {
      const res = await api.browserAction(payload);
      setAutoResult(JSON.stringify(res.result, null, 2));
      onInfo(`Browser action "${label}" completed.`);
      await loadAutomation();
    } catch (err) {
      onError(err);
    }
  }

  async function runDesktopQuickAction(payload: Record<string, unknown>, label: string) {
    try {
      const res = await api.desktopAction(payload);
      setAutoResult(JSON.stringify(res.result, null, 2));
      onInfo(`Desktop action "${label}" completed.`);
      await loadAutomation();
    } catch (err) {
      onError(err);
    }
  }

  const unknownCount = tasks.filter(t => t.status === 'UNKNOWN').length;

  return (
    <div className="section-stack">
      <div className="page-header">
        <div>
          <h2>Tasks &amp; Automation</h2>
          <p>
            Run local-first agent tasks, specialist agents, skills, scheduled workflows, and voice intents.
          </p>
        </div>
        <div className="row">
          <button
            type="button"
            className={`btn ${showLegacy ? 'btn-primary' : ''}`}
            aria-pressed={showLegacy}
            onClick={() => {
              setShowLegacy(prev => {
                const next = !prev;
                if (!next) {
                  setAgentMode('tasks');
                  setSpecialistMode('agents');
                  setSkillfulMode('catalog');
                }
                return next;
              });
            }}
          >
            {showLegacy ? 'Hide Legacy Controls' : 'Advanced / Legacy'}
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              if (subTab === 'agent') {
                if (agentMode === 'tasks') void loadTasks();
                else void loadJobsAndServices();
              } else if (subTab === 'skillful' && skillfulMode === 'preferences') {
                void loadMemory();
              } else if (subTab === 'specialists' && specialistMode === 'legacy') {
                void loadAutomation();
              } else {
                void loadTasks();
              }
            }}
          >
            Refresh
          </button>
        </div>
      </div>

      <div className="subtabs" role="tablist">
        <button type="button" className={`subtab ${subTab === 'agent' ? 'active' : ''}`} onClick={() => setSubTab('agent')}>
          Task Agent ({tasks.length})
        </button>
        <button type="button" className={`subtab ${subTab === 'specialists' ? 'active' : ''}`} onClick={() => setSubTab('specialists')}>
          Specialist Agents
        </button>
        <button type="button" className={`subtab ${subTab === 'skillful' ? 'active' : ''}`} onClick={() => setSubTab('skillful')}>
          Skills &amp; Catalog
        </button>
        <button type="button" className={`subtab ${subTab === 'workflows' ? 'active' : ''}`} onClick={() => setSubTab('workflows')}>
          Scheduled Workflows
        </button>
        <button type="button" className={`subtab ${subTab === 'packages' ? 'active' : ''}`} onClick={() => setSubTab('packages')}>
          Packages &amp; Voice
        </button>
      </div>

      {/* Secondary legacy mode toggles — hidden unless Advanced / Legacy is active */}
      {showLegacy && subTab === 'agent' && (
        <div className="row" style={{ gap: 8 }}>
          <button
            type="button"
            className={`btn btn-sm ${agentMode === 'tasks' ? 'btn-primary' : ''}`}
            onClick={() => setAgentMode('tasks')}
          >
            Task Agent ({tasks.length})
          </button>
          <button
            type="button"
            className={`btn btn-sm ${agentMode === 'jobs' ? 'btn-primary' : ''}`}
            onClick={() => setAgentMode('jobs')}
          >
            Jobs &amp; Services ({jobs.length + services.length})
          </button>
        </div>
      )}

      {showLegacy && subTab === 'specialists' && (
        <div className="row" style={{ gap: 8 }}>
          <button
            type="button"
            className={`btn btn-sm ${specialistMode === 'agents' ? 'btn-primary' : ''}`}
            onClick={() => setSpecialistMode('agents')}
          >
            Modular Specialist Agents
          </button>
          <button
            type="button"
            className={`btn btn-sm ${specialistMode === 'legacy' ? 'btn-primary' : ''}`}
            onClick={() => setSpecialistMode('legacy')}
          >
            Direct Browser &amp; Desktop Controls
          </button>
        </div>
      )}

      {showLegacy && subTab === 'skillful' && (
        <div className="row" style={{ gap: 8 }}>
          <button
            type="button"
            className={`btn btn-sm ${skillfulMode === 'catalog' ? 'btn-primary' : ''}`}
            onClick={() => setSkillfulMode('catalog')}
          >
            Skills &amp; Subagents Catalog
          </button>
          <button
            type="button"
            className={`btn btn-sm ${skillfulMode === 'preferences' ? 'btn-primary' : ''}`}
            onClick={() => setSkillfulMode('preferences')}
          >
            Owner Preferences &amp; Markdown Skills ({preferences.length})
          </button>
        </div>
      )}

      {/* SUBTAB 1a: Task Agent */}
      {subTab === 'agent' && agentMode === 'tasks' && (
        <div className="section-stack">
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
                placeholder="Describe the bounded goal for Maple's local-first agent loop (built-in + bridged MCP tools)…"
                style={{ flex: 1, minWidth: 260 }}
              />
              <button type="submit" className="btn btn-primary" disabled={creating || !goal.trim()}>
                {creating ? 'Starting…' : 'Start Task'}
              </button>
            </div>
          </form>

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
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={busyAction}
                        onClick={() => void handleSaveTaskAsSkill(selectedTask)}
                      >
                        Save as Skill
                      </button>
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
      )}

      {/* SUBTAB 1b: Durable Jobs & Managed Services */}
      {subTab === 'agent' && agentMode === 'jobs' && (
        <div className="section-stack">
          <div className="grid-2" style={{ alignItems: 'start' }}>
            <div className="panel">
              <div className="panel-header">
                <div>
                  <h3>Durable Background Jobs</h3>
                  <p className="panel-subtitle">Long-running commands with byte-cursor log streaming and safe cancellation.</p>
                </div>
                <span className="muted mono" style={{ fontSize: 11.5 }}>CLI: maple jobs list</span>
              </div>
              {jobsLoading ? (
                <div className="empty">Loading durable jobs…</div>
              ) : !jobsAvailable ? (
                <div className="empty">Durable job runner is not active in this gateway runtime.</div>
              ) : jobs.length === 0 ? (
                <div className="empty">No durable background jobs recorded yet.</div>
              ) : (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Job ID</th>
                        <th>Status</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {jobs.map((j, idx) => {
                        const jid = String(j.jobId || j.id || idx);
                        const st = String(j.status || j.state || 'unknown');
                        return (
                          <tr key={jid}>
                            <td className="mono">{jid}</td>
                            <td><span className={taskTone(st)}>{st}</span></td>
                            <td>
                              <div className="row">
                                <button type="button" className="btn btn-sm" onClick={() => void inspectLog('job', jid, 0)}>
                                  Logs
                                </button>
                                {!['COMPLETED', 'FAILED', 'CANCELLED'].includes(st.toUpperCase()) && (
                                  <button
                                    type="button"
                                    className="btn btn-danger btn-sm"
                                    onClick={async () => {
                                      try {
                                        await api.cancelJob(jid);
                                        onInfo(`Cancel requested for job ${jid}.`);
                                        await loadJobsAndServices();
                                      } catch (err) { onError(err); }
                                    }}
                                  >
                                    Cancel
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="panel">
              <div className="panel-header">
                <div>
                  <h3>Managed Services</h3>
                  <p className="panel-subtitle">Tracked dev servers and background processes supervised by Maple.</p>
                </div>
                <span className="muted mono" style={{ fontSize: 11.5 }}>CLI: maple services list</span>
              </div>
              {jobsLoading ? (
                <div className="empty">Loading managed services…</div>
              ) : !servicesAvailable ? (
                <div className="empty">Managed service runner is not active in this gateway runtime.</div>
              ) : services.length === 0 ? (
                <div className="empty">No managed services currently tracked.</div>
              ) : (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Service ID</th>
                        <th>Status</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {services.map((s, idx) => {
                        const sid = String(s.processId || s.id || idx);
                        const st = String(s.status || s.state || 'unknown');
                        return (
                          <tr key={sid}>
                            <td className="mono">{sid}</td>
                            <td><span className={taskTone(st)}>{st}</span></td>
                            <td>
                              <div className="row">
                                <button type="button" className="btn btn-sm" onClick={() => void inspectLog('service', sid, 0)}>
                                  Logs
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-danger btn-sm"
                                  onClick={async () => {
                                    try {
                                      await api.stopService(sid);
                                      onInfo(`Stop requested for service ${sid}.`);
                                      await loadJobsAndServices();
                                    } catch (err) { onError(err); }
                                  }}
                                >
                                  Stop
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          {logSource && (
            <div className="panel section-stack">
              <div className="panel-header" style={{ marginBottom: 0 }}>
                <div>
                  <h3>{logTitle} Output</h3>
                  <div className="mono muted" style={{ fontSize: 11.5 }}>Byte cursor offset: {logOffset}</div>
                </div>
                <div className="row">
                  <button type="button" className="btn btn-sm" onClick={() => void inspectLog(logSource.kind, logSource.id, logOffset)}>
                    Load Next Chunk
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => setLogSource(null)}>
                    Close
                  </button>
                </div>
              </div>
              <pre className="log-pre">{logOutput}</pre>
            </div>
          )}
        </div>
      )}

      {/* SUBTAB 3b: Owner Preferences & Legacy Markdown Skills */}
      {subTab === 'skillful' && skillfulMode === 'preferences' && (
        <div className="section-stack">
          <div className="grid-2" style={{ alignItems: 'start' }}>
            <div className="panel section-stack">
              <div className="panel-header" style={{ marginBottom: 0 }}>
                <div>
                  <h3>Owner Preferences</h3>
                  <p className="panel-subtitle">Lock-ordered atomic JSON preferences injected automatically into Task Agent planning.</p>
                </div>
                <span className="muted mono" style={{ fontSize: 11.5 }}>CLI: maple prefs list</span>
              </div>

              <form className="section-stack" style={{ gap: 10 }} onSubmit={handleAddPreference}>
                <div className="grid-2">
                  <label className="field">
                    Key
                    <input type="text" value={prefKey} onChange={e => setPrefKey(e.target.value)} placeholder="e.g. git.commit_style" required />
                  </label>
                  <label className="field">
                    Scope
                    <select value={prefScope} onChange={e => setPrefScope(e.target.value as 'global' | 'repo')}>
                      <option value="global">global</option>
                      <option value="repo">repo</option>
                    </select>
                  </label>
                </div>
                <label className="field">
                  Preference Value
                  <input type="text" value={prefValue} onChange={e => setPrefValue(e.target.value)} placeholder="Use concise conventional commits" required />
                </label>
                <div className="row">
                  <input
                    type="text"
                    value={prefNote}
                    onChange={e => setPrefNote(e.target.value)}
                    placeholder="Optional note"
                    style={{ flex: 1 }}
                  />
                  <button type="submit" className="btn btn-primary btn-sm" disabled={!prefKey.trim() || !prefValue.trim()}>
                    Save Preference
                  </button>
                </div>
              </form>

              {memoryLoading ? (
                <div className="empty">Loading preferences…</div>
              ) : preferences.length === 0 ? (
                <div className="empty">No owner preferences saved yet.</div>
              ) : (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Key</th>
                        <th>Value</th>
                        <th>Scope</th>
                        <th>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preferences.map(p => (
                        <tr key={p.id}>
                          <td className="mono">{p.key}</td>
                          <td>{p.value}</td>
                          <td className="muted">{p.scope}</td>
                          <td>
                            <button
                              type="button"
                              className="btn btn-danger btn-sm"
                              onClick={async () => {
                                try {
                                  await api.forgetPreference(p.id);
                                  onInfo(`Forgot preference "${p.key}".`);
                                  await loadMemory();
                                } catch (err) { onError(err); }
                              }}
                            >
                              Forget
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="panel section-stack">
              <div className="panel-header" style={{ marginBottom: 0 }}>
                <div>
                  <h3>Saved Versioned Markdown Skills</h3>
                  <p className="panel-subtitle">Reusable workflows with automatic revision history archived on every update.</p>
                </div>
                <span className="muted mono" style={{ fontSize: 11.5 }}>CLI: maple skills list</span>
              </div>

              <form className="section-stack" style={{ gap: 10 }} onSubmit={handleSaveSkill}>
                <div className="grid-2">
                  <label className="field">
                    Slug
                    <input type="text" value={skillSlug} onChange={e => setSkillSlug(e.target.value)} placeholder="release-preflight" required />
                  </label>
                  <label className="field">
                    Title
                    <input type="text" value={skillTitle} onChange={e => setSkillTitle(e.target.value)} placeholder="Release Preflight Checklist" required />
                  </label>
                </div>
                <label className="field">
                  Tags (comma-separated)
                  <input type="text" value={skillTags} onChange={e => setSkillTags(e.target.value)} placeholder="git, tests, release" />
                </label>
                <label className="field">
                  Markdown Steps
                  <textarea
                    value={skillBody}
                    onChange={e => setSkillBody(e.target.value)}
                    placeholder={'## Steps\n1. Inspect git status\n2. Run unit test suite'}
                    required
                  />
                </label>
                <div>
                  <button type="submit" className="btn btn-primary btn-sm" disabled={!skillSlug.trim() || !skillTitle.trim() || !skillBody.trim()}>
                    Save Skill Revision
                  </button>
                </div>
              </form>

              {skills.length === 0 ? (
                <div className="empty">No Markdown skills saved yet. Create one above or click Save as Skill on a task.</div>
              ) : (
                <div className="list-divider">
                  {skills.map(sk => (
                    <div key={sk.slug} className="row-between">
                      <div>
                        <strong>{sk.title}</strong>
                        <span className="meta-sep">·</span>
                        <span className="mono muted">{sk.slug}</span>
                        <span className="meta-sep">·</span>
                        <span className="mono muted">v{sk.version}</span>
                        {sk.tags.length > 0 && (
                          <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>{sk.tags.join(' · ')}</div>
                        )}
                      </div>
                      <div className="row">
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            setSkillSlug(sk.slug);
                            setSkillTitle(sk.title);
                            setSkillTags(sk.tags.join(', '));
                            setSkillBody(sk.body);
                          }}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={async () => {
                            try {
                              const res = await api.getSkillHistory(sk.slug);
                              setSelectedHistory(res.history);
                            } catch (err) { onError(err); }
                          }}
                        >
                          History
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          onClick={async () => {
                            try {
                              await api.deleteSkill(sk.slug);
                              onInfo(`Deleted skill "${sk.slug}".`);
                              setSelectedHistory(null);
                              await loadMemory();
                            } catch (err) { onError(err); }
                          }}
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {selectedHistory && (
                <div className="section-stack" style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
                  <div className="row-between">
                    <strong>Revision History: {selectedHistory.slug} (current v{selectedHistory.currentVersion})</strong>
                    <button type="button" className="btn btn-sm" onClick={() => setSelectedHistory(null)}>Close</button>
                  </div>
                  {selectedHistory.revisions.length === 0 ? (
                    <div className="muted" style={{ fontSize: 12.5 }}>No previous archived revisions yet.</div>
                  ) : (
                    selectedHistory.revisions.map(rev => (
                      <details key={rev.file}>
                        <summary className="mono muted" style={{ cursor: 'pointer', fontSize: 12 }}>
                          v{rev.version} · {rev.file}
                        </summary>
                        <pre className="code-block" style={{ marginTop: 6 }}>{rev.raw}</pre>
                      </details>
                    ))
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* SUBTAB 2b: Direct Browser & Desktop Quick Controls */}
      {subTab === 'specialists' && specialistMode === 'legacy' && (
        <div className="section-stack">
          <div className="grid-2" style={{ alignItems: 'start' }}>
            <div className="panel section-stack">
              <div className="panel-header" style={{ marginBottom: 0 }}>
                <div>
                  <h3>Browser Automation (Managed &amp; Signed-In)</h3>
                  <p className="panel-subtitle">
                    Playwright managed sessions plus signed-in existing-browser DOM writes with key-only secret redaction and origin revalidation.
                  </p>
                </div>
                <span className="muted mono" style={{ fontSize: 11.5 }}>CLI: maple browser status</span>
              </div>

              <div className="code-well" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 4 }}>
                <div>
                  Managed Playwright:{' '}
                  <strong>{browserStatus?.managed ? String(browserStatus.managed.status || (browserStatus.managed.active ? 'active' : 'idle')) : (autoLoading ? 'loading…' : 'idle')}</strong>
                </div>
                <div>
                  Signed-In Existing Browser:{' '}
                  <strong>{browserStatus?.existing?.active ? 'Paired & Active' : 'Not paired'}</strong>
                </div>
              </div>

              <div className="row">
                <input
                  type="url"
                  value={browserUrl}
                  onChange={e => setBrowserUrl(e.target.value)}
                  placeholder="https://example.com"
                  style={{ flex: 1 }}
                />
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={!browserUrl.trim()}
                  onClick={() => void runBrowserQuickAction({ action: 'open', url: browserUrl.trim() }, 'open')}
                >
                  Open Managed Tab
                </button>
              </div>
              <div className="row">
                <button type="button" className="btn btn-sm" onClick={() => void runBrowserQuickAction({ action: 'status' }, 'status')}>
                  Inspect Status
                </button>
                <button type="button" className="btn btn-sm" onClick={() => void runBrowserQuickAction({ action: 'close' }, 'close')}>
                  Close Managed Session
                </button>
                <button type="button" className="btn btn-danger btn-sm" onClick={() => void runBrowserQuickAction({ action: 'existing_revoke' }, 'existing_revoke')}>
                  Revoke Signed-In Pairing
                </button>
              </div>
            </div>

            <div className="panel section-stack">
              <div className="panel-header" style={{ marginBottom: 0 }}>
                <div>
                  <h3>Desktop UIA &amp; Bounded Capture</h3>
                  <p className="panel-subtitle">
                    Window-scoped Windows UIA automation with strict safe-key allowlist, dry-run action plans, and bounded PrintWindow capture.
                  </p>
                </div>
                <span className="muted mono" style={{ fontSize: 11.5 }}>CLI: maple desktop status</span>
              </div>

              <div className="code-well" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 4 }}>
                <div>
                  Host Platform:{' '}
                  <strong>{desktopStatus ? `${desktopStatus.platform} (${desktopStatus.windowsSupported ? 'Windows UIA supported' : 'Non-Windows host'})` : (autoLoading ? 'loading…' : '—')}</strong>
                </div>
                <div>
                  Selected Window Scope:{' '}
                  <strong>{desktopStatus?.status?.active ? String(desktopStatus.status.windowTitle || 'Active') : 'No window selected'}</strong>
                </div>
              </div>

              <div className="row">
                <button type="button" className="btn btn-sm" onClick={() => void runDesktopQuickAction({ action: 'list_windows' }, 'list_windows')}>
                  List Windows
                </button>
                <button type="button" className="btn btn-sm" onClick={() => void runDesktopQuickAction({ action: 'inspect' }, 'inspect')}>
                  Inspect Selected
                </button>
                <button type="button" className="btn btn-danger btn-sm" onClick={() => void runDesktopQuickAction({ action: 'release' }, 'release')}>
                  Release Window Scope
                </button>
              </div>
            </div>
          </div>

          {autoResult && (
            <div className="panel section-stack">
              <div className="row-between">
                <h4>Last Automation Response</h4>
                <button type="button" className="btn btn-sm" onClick={() => setAutoResult('')}>Clear</button>
              </div>
              <pre className="code-block">{autoResult}</pre>
            </div>
          )}
        </div>
      )}
      {/* SUBTAB 2a: Modular Specialist Agents (Terminal, Browser, Desktop) */}
      {subTab === 'specialists' && specialistMode === 'agents' && (
        <SpecialistAgentsPanel onError={onError} onInfo={onInfo} />
      )}

      {/* SUBTAB 3a: Native Skillful Catalog */}
      {subTab === 'skillful' && skillfulMode === 'catalog' && (
        <SkillfulCatalogPanel
          onError={onError}
          onInfo={onInfo}
          requestConfirm={requestConfirm}
        />
      )}

      {/* SUBTAB: Phase 4 Scheduled Workflows & Automation */}
      {subTab === 'workflows' && (
        <ScheduledWorkflowsPanel
          onError={onError}
          onInfo={onInfo}
          requestConfirm={requestConfirm}
        />
      )}

      {/* SUBTAB: Phase 6 Capability Packages & F8 Evolution */}
      {subTab === 'packages' && (
        <F8CapabilitiesPanel
          onError={onError}
          onInfo={onInfo}
          requestConfirm={requestConfirm}
        />
      )}
    </div>
  );
}
