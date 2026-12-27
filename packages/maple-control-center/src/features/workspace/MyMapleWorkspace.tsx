import React, { useCallback, useEffect, useState } from 'react';
import { api, type AgentSessionDetail, type PersonalWorkspaceSnapshot } from '../../api';
import {
  computeLocalStreak,
  loadLocalWorkspace,
  makeLocalId,
  saveLocalWorkspace,
  todayKey
} from './localWorkspaceStore';

type TaskFilter = 'open' | 'done' | 'all';

function formatReadableDate(): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      weekday: 'long',
      month: 'short',
      day: 'numeric'
    }).format(new Date());
  } catch {
    return todayKey();
  }
}

export function MyMapleWorkspace({
  gatewayConnected,
  theme,
  onToggleTheme,
  onSwitchToControlCenter,
  onOpenAgent,
  onError
}: {
  gatewayConnected: boolean;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onSwitchToControlCenter: () => void;
  onOpenAgent?: (sessionId?: string | null) => void;
  onError: (err: unknown) => void;
  onInfo?: (msg: string) => void;
}) {
  const [workspace, setWorkspace] = useState<PersonalWorkspaceSnapshot>(() => loadLocalWorkspace());
  const [syncState, setSyncState] = useState<'local' | 'syncing' | 'synced'>(gatewayConnected ? 'syncing' : 'local');

  // Quick Ask Maple bar state
  const [quickPrompt, setQuickPrompt] = useState('');
  const [quickBusy, setQuickBusy] = useState(false);
  const [quickSession, setQuickSession] = useState<AgentSessionDetail | null>(null);
  const [quickError, setQuickError] = useState<string | null>(null);
  const [quickResolving, setQuickResolving] = useState(false);

  // Block 1: Daily Focus & Top Objectives
  const [intentionDraft, setIntentionDraft] = useState(() => loadLocalWorkspace().today.intention || '');
  const [objectiveDraft, setObjectiveDraft] = useState('');

  // Block 2: Personal Tasks
  const [taskTitle, setTaskTitle] = useState('');
  const [taskPriority, setTaskPriority] = useState<'p1' | 'p2' | 'p3'>('p2');
  const [taskFilter, setTaskFilter] = useState<TaskFilter>('open');

  // Block 3: Daily Habits & Streaks
  const [habitName, setHabitName] = useState('');

  const applyLocal = useCallback((next: PersonalWorkspaceSnapshot) => {
    saveLocalWorkspace(next);
    setWorkspace(next);
  }, []);

  const syncWithGateway = useCallback(async () => {
    if (!gatewayConnected) {
      setSyncState('local');
      return;
    }
    setSyncState('syncing');
    try {
      const local = loadLocalWorkspace();
      const synced = await api.syncWorkspaceSnapshot(local);
      applyLocal(synced.snapshot);
      setIntentionDraft(synced.snapshot.today.intention || '');
      setSyncState('synced');
    } catch {
      setSyncState('local');
    }
  }, [gatewayConnected, applyLocal]);

  useEffect(() => {
    if (gatewayConnected) {
      void syncWithGateway();
    } else {
      setSyncState('local');
    }
  }, [gatewayConnected, syncWithGateway]);

  // --- Quick Ask Maple Bar Handlers ---
  async function refreshIfPersonalToolsMutated(session: AgentSessionDetail) {
    const mutated = (session.messages || []).some(
      m =>
        m.role === 'tool' &&
        ['OK', 'VERIFIED', 'COMPLETED'].includes(m.status || '') &&
        typeof m.tool === 'string' &&
        m.tool.startsWith('maple_personal_') &&
        m.tool !== 'maple_personal_get_today'
    );
    if (mutated && gatewayConnected) {
      try {
        const res = await api.getWorkspaceSnapshot();
        if (res.workspace) {
          applyLocal(res.workspace);
          setIntentionDraft(res.workspace.today.intention || '');
        }
      } catch {}
    }
  }

  async function handleQuickAsk(e: React.FormEvent) {
    e.preventDefault();
    const text = quickPrompt.trim();
    if (!text || quickBusy) return;
    if (!gatewayConnected) {
      setQuickError('Connect to Maple Gateway via Control Center to run live AI tools.');
      return;
    }
    setQuickBusy(true);
    setQuickError(null);
    try {
      const res = await api.askMapleAgent({
        sessionId: quickSession?.sessionId || null,
        text,
        scope: 'all'
      });
      setQuickSession(res.session);
      setQuickPrompt('');
      await refreshIfPersonalToolsMutated(res.session);
    } catch (err) {
      setQuickError(err instanceof Error ? err.message : 'Unable to reach Maple Agent.');
    } finally {
      setQuickBusy(false);
    }
  }

  async function handleQuickApproval(decision: 'approve' | 'deny') {
    if (!quickSession?.pendingApproval || quickResolving) return;
    setQuickResolving(true);
    setQuickError(null);
    try {
      const res = await api.resolveAgentApproval(
        quickSession.sessionId,
        quickSession.pendingApproval.approvalId,
        decision
      );
      setQuickSession(res.session);
      await refreshIfPersonalToolsMutated(res.session);
    } catch (err) {
      setQuickError(err instanceof Error ? err.message : 'Unable to resolve approval.');
    } finally {
      setQuickResolving(false);
    }
  }

  // --- Block 1 Handlers: Daily Focus & Top Objectives ---
  async function persistToday(updatedToday: PersonalWorkspaceSnapshot['today']) {
    const nextWs: PersonalWorkspaceSnapshot = { ...workspace, today: updatedToday };
    applyLocal(nextWs);
    if (gatewayConnected) {
      try {
        await api.updateWorkspaceToday(updatedToday);
      } catch (err) {
        onError(err);
      }
    }
  }

  function handleSaveIntention() {
    const trimmed = intentionDraft.trim();
    if (trimmed === (workspace.today.intention || '')) return;
    void persistToday({
      ...workspace.today,
      dateKey: todayKey(),
      intention: trimmed
    });
  }

  function handleAddObjective(e: React.FormEvent) {
    e.preventDefault();
    const text = objectiveDraft.trim();
    if (!text) return;
    setObjectiveDraft('');
    const nextPriorities = [
      ...workspace.today.priorities,
      { id: makeLocalId('pri'), text, done: false }
    ].slice(0, 6);
    void persistToday({
      ...workspace.today,
      dateKey: todayKey(),
      intention: intentionDraft.trim(),
      priorities: nextPriorities
    });
  }

  function handleToggleObjective(id: string) {
    const nextPriorities = workspace.today.priorities.map(p =>
      p.id === id ? { ...p, done: !p.done } : p
    );
    void persistToday({
      ...workspace.today,
      dateKey: todayKey(),
      priorities: nextPriorities
    });
  }

  function handleRemoveObjective(id: string) {
    const nextPriorities = workspace.today.priorities.filter(p => p.id !== id);
    void persistToday({
      ...workspace.today,
      dateKey: todayKey(),
      priorities: nextPriorities
    });
  }

  // --- Block 2 Handlers: Personal Tasks ---
  async function handleAddTask(e: React.FormEvent) {
    e.preventDefault();
    const title = taskTitle.trim();
    if (!title) return;
    const iso = new Date().toISOString();
    const draft = {
      id: makeLocalId('ptask'),
      title,
      status: 'todo' as const,
      priority: taskPriority,
      dueDate: null,
      projectId: null,
      goalId: null,
      tags: [],
      notes: '',
      createdAt: iso,
      updatedAt: iso
    };
    setTaskTitle('');
    if (taskFilter === 'done') setTaskFilter('open');
    applyLocal({ ...workspace, tasks: [draft, ...workspace.tasks] });
    if (gatewayConnected) {
      try {
        const res = await api.upsertWorkspaceTask(draft);
        applyLocal({
          ...workspace,
          tasks: [res.task, ...workspace.tasks.filter(t => t.id !== draft.id && t.id !== res.task.id)]
        });
      } catch (err) {
        onError(err);
      }
    }
  }

  async function handleToggleTaskDone(id: string) {
    const target = workspace.tasks.find(t => t.id === id);
    if (!target) return;
    const nextStatus: 'todo' | 'done' = target.status === 'done' ? 'todo' : 'done';
    const updated = { ...target, status: nextStatus, updatedAt: new Date().toISOString() };
    applyLocal({
      ...workspace,
      tasks: workspace.tasks.map(t => (t.id === id ? updated : t))
    });
    if (gatewayConnected) {
      try {
        await api.upsertWorkspaceTask(updated);
      } catch {}
    }
  }

  async function handleDeleteTask(id: string) {
    applyLocal({
      ...workspace,
      tasks: workspace.tasks.filter(t => t.id !== id)
    });
    if (gatewayConnected) {
      try {
        await api.deleteWorkspaceTask(id);
      } catch {}
    }
  }

  // --- Block 3 Handlers: Daily Habits & Streaks ---
  async function handleAddHabit(e: React.FormEvent) {
    e.preventDefault();
    const name = habitName.trim();
    if (!name) return;
    const iso = new Date().toISOString();
    const draft = {
      id: makeLocalId('hab'),
      name,
      cadence: 'daily' as const,
      completedDates: [],
      streak: 0,
      createdAt: iso,
      updatedAt: iso
    };
    setHabitName('');
    applyLocal({ ...workspace, habits: [draft, ...workspace.habits] });
    if (gatewayConnected) {
      try {
        const res = await api.upsertWorkspaceHabit(draft);
        applyLocal({
          ...workspace,
          habits: [res.habit, ...workspace.habits.filter(h => h.id !== draft.id && h.id !== res.habit.id)]
        });
      } catch {}
    }
  }

  async function handleHabitCheckin(id: string) {
    const key = todayKey();
    applyLocal({
      ...workspace,
      habits: workspace.habits.map(h => {
        if (h.id !== id) return h;
        const set = new Set(h.completedDates || []);
        if (set.has(key)) set.delete(key);
        else set.add(key);
        const dates = [...set].sort();
        return {
          ...h,
          completedDates: dates,
          streak: computeLocalStreak(dates),
          updatedAt: new Date().toISOString()
        };
      })
    });
    if (gatewayConnected) {
      try {
        const res = await api.toggleWorkspaceHabitCheckin(id, key);
        applyLocal({
          ...workspace,
          habits: workspace.habits.map(h => (h.id === id ? res.habit : h))
        });
      } catch {}
    }
  }

  async function handleDeleteHabit(id: string) {
    applyLocal({
      ...workspace,
      habits: workspace.habits.filter(h => h.id !== id)
    });
    if (gatewayConnected) {
      try {
        await api.deleteWorkspaceHabit(id);
      } catch {}
    }
  }

  const todayStr = todayKey();
  const readableDate = formatReadableDate();

  const objectives = workspace.today.priorities || [];
  const objectivesDone = objectives.filter(p => p.done).length;

  const openTasks = workspace.tasks.filter(t => t.status !== 'done');
  const doneTasks = workspace.tasks.filter(t => t.status === 'done');
  const visibleTasks =
    taskFilter === 'open' ? openTasks : taskFilter === 'done' ? doneTasks : workspace.tasks;

  const habitsCheckedToday = workspace.habits.filter(h =>
    (h.completedDates || []).includes(todayStr)
  ).length;

  return (
    <div className="personal-shell">
      <header className="personal-topbar-wrap">
        <div className="personal-topbar">
          {/* Zone 1: Brand + Today Date */}
          <div className="personal-brand">
            <img
              src="/assets/aistudio/maple-app-light-512_358f78c3.png"
              alt="Maple"
              className="brand-logo"
              referrerPolicy="no-referrer"
            />
            <span className="personal-brand-name">Maple</span>
            <span className="meta-sep" aria-hidden="true">·</span>
            <span className="muted" style={{ fontSize: 13 }}>{readableDate}</span>
          </div>

          {/* Zone 2: Quiet sync state (unboxed text only) */}
          <div className="muted" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
            {syncState === 'synced' ? 'Synced' : syncState === 'syncing' ? 'Syncing…' : 'Local'}
          </div>

          {/* Zone 3: Theme toggle + Agent + Control Center switch */}
          <div className="row" style={{ gap: 8, flexShrink: 0 }}>
            {onOpenAgent && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onOpenAgent(quickSession?.sessionId || null)}
                style={{ whiteSpace: 'nowrap' }}
              >
                Agent
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm"
              onClick={onToggleTheme}
              style={{ whiteSpace: 'nowrap' }}
            >
              {theme === 'dark' ? 'Light' : 'Dark'}
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={onSwitchToControlCenter}
              style={{ whiteSpace: 'nowrap' }}
            >
              Control Center
            </button>
          </div>
        </div>
      </header>

      <main className="personal-main">
        {/* Quiet Single-Line Ask Maple Quick Bar */}
        <section className="quick-ask-card" aria-label="Ask Maple assistant">
          <form className="quick-ask-form" onSubmit={e => void handleQuickAsk(e)}>
            <input
              type="text"
              value={quickPrompt}
              onChange={e => setQuickPrompt(e.target.value)}
              disabled={quickBusy || Boolean(quickSession?.pendingApproval)}
              placeholder={
                quickSession?.pendingApproval
                  ? 'Approve or deny the pending Maple action below…'
                  : 'Ask Maple about today’s focus, tasks, habits, code, or git…'
              }
              aria-label="Ask Maple"
              style={{ flex: 1 }}
            />
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={quickBusy || Boolean(quickSession?.pendingApproval) || !quickPrompt.trim()}
              style={{ whiteSpace: 'nowrap' }}
            >
              {quickBusy ? 'Thinking…' : 'Ask Maple'}
            </button>
            {onOpenAgent && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onOpenAgent(quickSession?.sessionId || null)}
                style={{ whiteSpace: 'nowrap' }}
              >
                Full Agent →
              </button>
            )}
          </form>

          {quickError && (
            <div className="quick-ask-error">
              <span>{quickError}</span>
              <button
                type="button"
                className="icon-remove-btn"
                aria-label="Dismiss error"
                onClick={() => setQuickError(null)}
              >
                ×
              </button>
            </div>
          )}

          {quickSession && (() => {
            const recentTools = (quickSession.messages || []).filter(m => m.role === 'tool').slice(-3);
            const lastAssistant = [...(quickSession.messages || [])].reverse().find(m => m.role === 'assistant');
            const pending = quickSession.pendingApproval;
            if (!lastAssistant && !pending && recentTools.length === 0) return null;
            return (
              <div className="quick-ask-result">
                {recentTools.length > 0 && (
                  <div className="quick-ask-tools muted mono">
                    Grounded via {recentTools.map(t => `${t.tool} (${t.status})`).join(' · ')}
                  </div>
                )}

                {pending ? (
                  <div className="agent-approval-card pending" style={{ marginTop: 8 }}>
                    <div className="agent-approval-head">
                      <div>
                        <div className="agent-approval-title">Approve Maple Action</div>
                        <div className="muted" style={{ fontSize: 12.5 }}>{pending.summary}</div>
                      </div>
                      <span className="muted mono" style={{ fontSize: 11.5 }}>{pending.tool}</span>
                    </div>
                    <div className="agent-approval-actions">
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={quickResolving}
                        onClick={() => void handleQuickApproval('approve')}
                      >
                        {quickResolving ? 'Running…' : 'Approve & Run'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={quickResolving}
                        onClick={() => void handleQuickApproval('deny')}
                      >
                        Deny
                      </button>
                    </div>
                  </div>
                ) : lastAssistant ? (
                  <div className="quick-ask-answer">{lastAssistant.text}</div>
                ) : null}

                <div className="quick-ask-footer">
                  {onOpenAgent && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => onOpenAgent(quickSession.sessionId)}
                    >
                      Continue in Agent →
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setQuickSession(null)}
                  >
                    Clear
                  </button>
                </div>
              </div>
            );
          })()}
        </section>

        {/* Block 1: Daily Focus & Top Objectives (Focal Anchor) */}
        <section className="personal-card" aria-label="Daily focus and top objectives">
          <div className="personal-card-header">
            <h2 className="personal-card-title">Today&apos;s Focus &amp; Objectives</h2>
            {objectives.length > 0 && (
              <span className="muted mono" style={{ fontSize: 12 }}>
                {objectivesDone}/{objectives.length} done
              </span>
            )}
          </div>

          <input
            type="text"
            className="intention-input"
            value={intentionDraft}
            onChange={e => setIntentionDraft(e.target.value)}
            onBlur={handleSaveIntention}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                e.currentTarget.blur();
              }
            }}
            placeholder="What is the one thing that matters most today?"
            aria-label="Daily intention"
          />

          {objectives.length > 0 && (
            <div className="personal-list">
              {objectives.map(obj => (
                <div key={obj.id} className="personal-item">
                  <label className="personal-check-label">
                    <input
                      type="checkbox"
                      checked={obj.done}
                      onChange={() => handleToggleObjective(obj.id)}
                    />
                    <span className={obj.done ? 'personal-item-done' : ''}>
                      {obj.text}
                    </span>
                  </label>
                  <button
                    type="button"
                    className="icon-remove-btn"
                    aria-label={`Remove objective ${obj.text}`}
                    onClick={() => handleRemoveObjective(obj.id)}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}

          {objectives.length < 6 && (
            <form className="row" onSubmit={handleAddObjective} style={{ gap: 8 }}>
              <input
                type="text"
                value={objectiveDraft}
                onChange={e => setObjectiveDraft(e.target.value)}
                placeholder="Add a daily objective…"
                style={{ flex: 1 }}
              />
              <button
                type="submit"
                className="btn btn-sm"
                disabled={!objectiveDraft.trim()}
              >
                Add
              </button>
            </form>
          )}
        </section>

        {/* Row 2: Asymmetric 2-Column Split — Personal Tasks + Daily Habits */}
        <div className="personal-split">
          {/* Block 2: Personal Tasks */}
          <section className="personal-card" aria-label="Personal tasks">
            <div className="personal-card-header">
              <div className="row" style={{ gap: 8 }}>
                <h2 className="personal-card-title">Tasks</h2>
                <span className="muted mono" style={{ fontSize: 12 }}>
                  {openTasks.length} open
                </span>
              </div>
              <div className="segmented-control" role="tablist" aria-label="Filter tasks">
                <button
                  type="button"
                  role="tab"
                  aria-selected={taskFilter === 'open'}
                  className={`segmented-btn ${taskFilter === 'open' ? 'active' : ''}`}
                  onClick={() => setTaskFilter('open')}
                >
                  Open
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={taskFilter === 'done'}
                  className={`segmented-btn ${taskFilter === 'done' ? 'active' : ''}`}
                  onClick={() => setTaskFilter('done')}
                >
                  Done ({doneTasks.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={taskFilter === 'all'}
                  className={`segmented-btn ${taskFilter === 'all' ? 'active' : ''}`}
                  onClick={() => setTaskFilter('all')}
                >
                  All
                </button>
              </div>
            </div>

            <form className="row" onSubmit={handleAddTask} style={{ gap: 8, alignItems: 'stretch' }}>
              <input
                type="text"
                value={taskTitle}
                onChange={e => setTaskTitle(e.target.value)}
                placeholder="Add a task and press Enter…"
                style={{ flex: 1, height: 34 }}
              />
              <select
                value={taskPriority}
                onChange={e => setTaskPriority(e.target.value as 'p1' | 'p2' | 'p3')}
                aria-label="Task priority"
                style={{ width: 96, height: 34, padding: '0 8px' }}
              >
                <option value="p1">High</option>
                <option value="p2">Normal</option>
                <option value="p3">Low</option>
              </select>
              <button
                type="submit"
                className="btn btn-primary btn-sm"
                style={{ height: 34 }}
                disabled={!taskTitle.trim()}
              >
                Add
              </button>
            </form>

            {visibleTasks.length === 0 ? (
              <p className="muted" style={{ margin: '8px 0 0', fontSize: 13 }}>
                {taskFilter === 'done'
                  ? 'No completed tasks yet.'
                  : 'All clear. Add a task above whenever something comes up.'}
              </p>
            ) : (
              <div className="personal-list">
                {visibleTasks.map(task => {
                  const isDone = task.status === 'done';
                  return (
                    <div key={task.id} className="personal-item">
                      <label className="personal-check-label">
                        <input
                          type="checkbox"
                          checked={isDone}
                          onChange={() => void handleToggleTaskDone(task.id)}
                        />
                        <span className={isDone ? 'personal-item-done' : ''}>
                          {task.title}
                        </span>
                      </label>
                      <div className="row" style={{ gap: 8, flexShrink: 0 }}>
                        {task.priority === 'p1' && !isDone && (
                          <span className="status-text status-ask" style={{ fontSize: 11.5 }}>
                            High
                          </span>
                        )}
                        {task.priority === 'p3' && !isDone && (
                          <span className="muted" style={{ fontSize: 11.5 }}>
                            Low
                          </span>
                        )}
                        <button
                          type="button"
                          className="icon-remove-btn"
                          aria-label={`Remove task ${task.title}`}
                          onClick={() => void handleDeleteTask(task.id)}
                        >
                          ×
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Block 3: Daily Habits & Streaks */}
          <section className="personal-card" aria-label="Daily habits and streaks">
            <div className="personal-card-header">
              <h2 className="personal-card-title">Daily Habits</h2>
              <span className="muted mono" style={{ fontSize: 12 }}>
                {habitsCheckedToday}/{workspace.habits.length} today
              </span>
            </div>

            {workspace.habits.length === 0 ? (
              <p className="muted" style={{ margin: '4px 0', fontSize: 13 }}>
                Track the daily routines you want to keep consistent.
              </p>
            ) : (
              <div className="personal-list">
                {workspace.habits.map(habit => {
                  const doneToday = (habit.completedDates || []).includes(todayStr);
                  return (
                    <div key={habit.id} className="personal-item">
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div
                          style={{
                            fontSize: 14,
                            fontWeight: 500,
                            color: doneToday ? 'var(--text-muted)' : 'var(--text)',
                            textDecoration: doneToday ? 'line-through' : 'none'
                          }}
                        >
                          {habit.name}
                        </div>
                        <div className="muted mono" style={{ fontSize: 11.5 }}>
                          {habit.streak}d streak
                        </div>
                      </div>
                      <div className="row" style={{ gap: 6, flexShrink: 0 }}>
                        <button
                          type="button"
                          className={`btn btn-sm ${doneToday ? 'btn-primary' : ''}`}
                          onClick={() => void handleHabitCheckin(habit.id)}
                          style={{ whiteSpace: 'nowrap' }}
                        >
                          {doneToday ? 'Done' : 'Check in'}
                        </button>
                        <button
                          type="button"
                          className="icon-remove-btn"
                          aria-label={`Remove habit ${habit.name}`}
                          onClick={() => void handleDeleteHabit(habit.id)}
                        >
                          ×
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <form className="row" onSubmit={handleAddHabit} style={{ gap: 8, marginTop: 'auto' }}>
              <input
                type="text"
                value={habitName}
                onChange={e => setHabitName(e.target.value)}
                placeholder="Add a daily habit…"
                style={{ flex: 1 }}
              />
              <button
                type="submit"
                className="btn btn-sm"
                disabled={!habitName.trim()}
              >
                Add
              </button>
            </form>
          </section>
        </div>
      </main>
    </div>
  );
}
