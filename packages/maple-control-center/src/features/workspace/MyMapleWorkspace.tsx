import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, type AgentSessionDetail, type PersonalWorkspaceSnapshot } from '../../api';
import {
  computeLocalStreak,
  loadLocalWorkspace,
  makeLocalId,
  saveLocalWorkspace,
  todayKey
} from './localWorkspaceStore';

type TaskFilter = 'open' | 'done';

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

  // Focus & objectives
  const [intentionDraft, setIntentionDraft] = useState(() => loadLocalWorkspace().today.intention || '');
  const [objectiveDraft, setObjectiveDraft] = useState('');

  // Tasks
  const [taskTitle, setTaskTitle] = useState('');
  const [taskPriority, setTaskPriority] = useState<'p1' | 'p2' | 'p3'>('p2');
  const [taskFilter, setTaskFilter] = useState<TaskFilter>('open');

  // Habits (collapsed by default for zero clutter)
  const [habitName, setHabitName] = useState('');
  const [habitsOpen, setHabitsOpen] = useState(false);

  // Bottom Ask Maple bar
  const [quickPrompt, setQuickPrompt] = useState('');
  const [quickBusy, setQuickBusy] = useState(false);
  const [quickSession, setQuickSession] = useState<AgentSessionDetail | null>(null);
  const [quickError, setQuickError] = useState<string | null>(null);
  const [quickResolving, setQuickResolving] = useState(false);

  const focusedInputRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const applyLocal = useCallback((next: PersonalWorkspaceSnapshot) => {
    saveLocalWorkspace(next);
    setWorkspace(next);
  }, []);

  const syncWithGateway = useCallback(async ({ silent = false } = {}) => {
    if (!gatewayConnected) {
      setSyncState('local');
      return;
    }
    if (!silent) setSyncState('syncing');
    try {
      if (silent) {
        const res = await api.getWorkspaceSnapshot();
        if (!mountedRef.current || !res.workspace) return;
        applyLocal(res.workspace);
        if (!focusedInputRef.current) {
          setIntentionDraft(res.workspace.today.intention || '');
        }
        setSyncState('synced');
      } else {
        const local = loadLocalWorkspace();
        const synced = await api.syncWorkspaceSnapshot(local);
        if (!mountedRef.current) return;
        applyLocal(synced.snapshot);
        setIntentionDraft(synced.snapshot.today.intention || '');
        setSyncState('synced');
      }
    } catch {
      if (mountedRef.current && !silent) setSyncState('local');
    }
  }, [gatewayConnected, applyLocal]);

  useEffect(() => {
    if (gatewayConnected) {
      void syncWithGateway();
      const id = window.setInterval(() => {
        if (!focusedInputRef.current) {
          void syncWithGateway({ silent: true });
        }
      }, 8000);
      return () => window.clearInterval(id);
    }
    setSyncState('local');
  }, [gatewayConnected, syncWithGateway]);

  // --- Ask Maple Handlers ---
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
      setQuickError('Open Settings to connect Maple Gateway for live AI.');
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
      setQuickError(err instanceof Error ? err.message : 'Unable to reach Maple.');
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

  // --- Today's Focus & Objectives ---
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

  // --- Tasks ---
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
      } catch (err) {
        onError(err);
      }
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
      } catch (err) {
        onError(err);
      }
    }
  }

  // --- Habits ---
  async function handleAddHabit(e: React.FormEvent) {
    e.preventDefault();
    const title = habitName.trim();
    if (!title) return;
    const iso = new Date().toISOString();
    const draft = {
      id: makeLocalId('hab'),
      name: title,
      cadence: 'daily' as const,
      streak: 0,
      completedDates: [],
      createdAt: iso,
      updatedAt: iso
    };
    setHabitName('');
    applyLocal({ ...workspace, habits: [...workspace.habits, draft] });
    if (gatewayConnected) {
      try {
        const res = await api.upsertWorkspaceHabit(draft);
        applyLocal({
          ...workspace,
          habits: [...workspace.habits.filter(h => h.id !== draft.id && h.id !== res.habit.id), res.habit]
        });
      } catch (err) {
        onError(err);
      }
    }
  }

  async function handleCheckinHabit(id: string) {
    const key = todayKey();
    const target = workspace.habits.find(h => h.id === id);
    if (!target) return;
    const exists = target.completedDates.includes(key);
    const nextDates = exists
      ? target.completedDates.filter(d => d !== key)
      : [...target.completedDates, key].sort();
    applyLocal({
      ...workspace,
      habits: workspace.habits.map(h => (h.id === id ? { ...h, completedDates: nextDates } : h))
    });
    if (gatewayConnected) {
      try {
        const res = await api.toggleWorkspaceHabitCheckin(id, key);
        applyLocal({
          ...workspace,
          habits: workspace.habits.map(h => (h.id === id ? res.habit : h))
        });
      } catch (err) {
        onError(err);
      }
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
      } catch (err) {
        onError(err);
      }
    }
  }

  const today = todayKey();
  const openTasks = workspace.tasks.filter(t => t.status !== 'done');
  const doneTasks = workspace.tasks.filter(t => t.status === 'done');
  const visibleTasks = taskFilter === 'open' ? openTasks : doneTasks;
  const doneHabits = workspace.habits.filter(h => h.completedDates.includes(today)).length;
  const lastAssistantMsg = (quickSession?.messages || [])
    .filter(m => m.role === 'assistant')
    .slice(-1)[0];

  return (
    <div className="sheet-shell">
      <header className="sheet-topbar">
        <div className="sheet-brand">
          <img
            src="/assets/aistudio/maple-app-light-512_358f78c3.png"
            alt="Maple"
            className="brand-logo"
            referrerPolicy="no-referrer"
          />
          <span className="sheet-brand-name">Maple</span>
          <span className={`live-pill ${syncState === 'synced' ? 'is-live' : ''}`}>
            <span className="live-dot" aria-hidden="true" />
            {syncState === 'synced' ? 'Synced' : syncState === 'syncing' ? 'Syncing' : 'Local'}
          </span>
        </div>

        <div className="row" style={{ gap: 6 }}>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onToggleTheme}>
            {theme === 'dark' ? 'Light' : 'Dark'}
          </button>
          {onOpenAgent && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onOpenAgent(quickSession?.sessionId)}>
              Agent
            </button>
          )}
          <button type="button" className="btn btn-sm" onClick={onSwitchToControlCenter}>
            Settings
          </button>
        </div>
      </header>

      <main className="sheet-main">
        {/* Date & Focus headline */}
        <section className="sheet-hero">
          <div className="sheet-date">{formatReadableDate()}</div>
          <input
            type="text"
            className="focus-headline"
            value={intentionDraft}
            placeholder="What matters most today?"
            aria-label="Today's focus"
            onFocus={() => { focusedInputRef.current = true; }}
            onChange={e => setIntentionDraft(e.target.value)}
            onBlur={() => {
              focusedInputRef.current = false;
              handleSaveIntention();
            }}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                e.currentTarget.blur();
              }
            }}
          />
        </section>

        {/* Objectives */}
        <section className="sheet-section">
          <div className="sheet-section-head">
            <h3>Objectives</h3>
            {workspace.today.priorities.length > 0 && (
              <span className="muted" style={{ fontSize: 12.5 }}>
                {workspace.today.priorities.filter(p => p.done).length}/{workspace.today.priorities.length}
              </span>
            )}
          </div>

          <div className="checklist">
            {workspace.today.priorities.map(p => (
              <div key={p.id} className={`checklist-row ${p.done ? 'is-done' : ''}`}>
                <button
                  type="button"
                  className={`check-circle ${p.done ? 'is-checked' : ''}`}
                  aria-label={p.done ? `Mark "${p.text}" incomplete` : `Complete "${p.text}"`}
                  onClick={() => handleToggleObjective(p.id)}
                >
                  {p.done && (
                    <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M2.5 6.2 5 8.6 9.5 3.5" />
                    </svg>
                  )}
                </button>
                <span className="checklist-text">{p.text}</span>
                <button
                  type="button"
                  className="row-remove"
                  aria-label={`Remove "${p.text}"`}
                  onClick={() => handleRemoveObjective(p.id)}
                >
                  ×
                </button>
              </div>
            ))}
          </div>

          {workspace.today.priorities.length < 6 && (
            <form className="sheet-add-row" onSubmit={handleAddObjective}>
              <input
                type="text"
                className="sheet-inline-input"
                value={objectiveDraft}
                placeholder="+ Add an objective and press Enter…"
                onFocus={() => { focusedInputRef.current = true; }}
                onBlur={() => { focusedInputRef.current = false; }}
                onChange={e => setObjectiveDraft(e.target.value)}
              />
              {objectiveDraft.trim() && (
                <button type="submit" className="btn btn-primary btn-sm">Add</button>
              )}
            </form>
          )}
        </section>

        {/* Tasks */}
        <section className="sheet-section">
          <div className="sheet-section-head">
            <h3>Tasks</h3>
            <div className="sheet-filter">
              <button
                type="button"
                className={`filter-pill ${taskFilter === 'open' ? 'active' : ''}`}
                onClick={() => setTaskFilter('open')}
              >
                Open ({openTasks.length})
              </button>
              <button
                type="button"
                className={`filter-pill ${taskFilter === 'done' ? 'active' : ''}`}
                onClick={() => setTaskFilter('done')}
              >
                Done ({doneTasks.length})
              </button>
            </div>
          </div>

          <form className="sheet-add-row" onSubmit={handleAddTask}>
            <input
              type="text"
              className="sheet-inline-input"
              value={taskTitle}
              placeholder="+ Add a task and press Enter…"
              onFocus={() => { focusedInputRef.current = true; }}
              onBlur={() => { focusedInputRef.current = false; }}
              onChange={e => setTaskTitle(e.target.value)}
            />
            {taskTitle.trim() && (
              <>
                <select
                  aria-label="Priority"
                  className="priority-select"
                  value={taskPriority}
                  onChange={e => setTaskPriority(e.target.value as 'p1' | 'p2' | 'p3')}
                >
                  <option value="p1">High</option>
                  <option value="p2">Normal</option>
                  <option value="p3">Low</option>
                </select>
                <button type="submit" className="btn btn-primary btn-sm">Add</button>
              </>
            )}
          </form>

          {visibleTasks.length === 0 ? (
            <div className="sheet-empty">
              {taskFilter === 'open'
                ? 'All clear. Ask ChatGPT or type above to add a task.'
                : 'No completed tasks yet.'}
            </div>
          ) : (
            <div className="checklist">
              {visibleTasks.map(task => (
                <div key={task.id} className={`checklist-row ${task.status === 'done' ? 'is-done' : ''}`}>
                  <button
                    type="button"
                    className={`check-circle ${task.status === 'done' ? 'is-checked' : ''}`}
                    aria-label={task.status === 'done' ? `Reopen "${task.title}"` : `Complete "${task.title}"`}
                    onClick={() => void handleToggleTaskDone(task.id)}
                  >
                    {task.status === 'done' && (
                      <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M2.5 6.2 5 8.6 9.5 3.5" />
                      </svg>
                    )}
                  </button>
                  <span className="checklist-text">{task.title}</span>
                  {task.priority === 'p1' && task.status !== 'done' && (
                    <span className="priority-dot" title="High priority" aria-label="High priority" />
                  )}
                  <button
                    type="button"
                    className="row-remove"
                    aria-label={`Delete "${task.title}"`}
                    onClick={() => void handleDeleteTask(task.id)}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Quiet collapsible Habits strip */}
        <section className="sheet-section sheet-habits">
          <button
            type="button"
            className="habits-toggle"
            aria-expanded={habitsOpen}
            onClick={() => setHabitsOpen(v => !v)}
          >
            <span>Daily habits</span>
            <span className="muted" style={{ fontSize: 12.5 }}>
              {workspace.habits.length > 0 ? `${doneHabits}/${workspace.habits.length} today` : 'Optional'}
              {' '}{habitsOpen ? '▾' : '▸'}
            </span>
          </button>

          {habitsOpen && (
            <div className="habits-body">
              <div className="habit-pills">
                {workspace.habits.map(h => {
                  const checked = h.completedDates.includes(today);
                  const streak = computeLocalStreak(h.completedDates);
                  return (
                    <div key={h.id} className={`habit-pill ${checked ? 'is-checked' : ''}`}>
                      <button
                        type="button"
                        className="habit-pill-btn"
                        onClick={() => void handleCheckinHabit(h.id)}
                      >
                        <span>{checked ? '✓' : '○'}</span>
                        <span>{h.name}</span>
                        {streak > 0 && <span className="habit-streak">{streak}d</span>}
                      </button>
                      <button
                        type="button"
                        className="row-remove"
                        aria-label={`Remove habit "${h.name}"`}
                        onClick={() => void handleDeleteHabit(h.id)}
                      >
                        ×
                      </button>
                    </div>
                  );
                })}
              </div>
              <form className="sheet-add-row" onSubmit={handleAddHabit}>
                <input
                  type="text"
                  className="sheet-inline-input"
                  value={habitName}
                  placeholder="+ Add a daily habit…"
                  onFocus={() => { focusedInputRef.current = true; }}
                  onBlur={() => { focusedInputRef.current = false; }}
                  onChange={e => setHabitName(e.target.value)}
                />
                {habitName.trim() && (
                  <button type="submit" className="btn btn-primary btn-sm">Add</button>
                )}
              </form>
            </div>
          )}
        </section>

        {/* Inline AI reply / approval if present */}
        {(quickError || quickSession?.pendingApproval || lastAssistantMsg) && (
          <section className="sheet-ai-reply">
            {quickError && <div className="status-deny" style={{ fontSize: 13 }}>{quickError}</div>}
            {quickSession?.pendingApproval && (
              <div className="row-between" style={{ gap: 10, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 13 }}>
                  Approval needed for <strong className="mono">{quickSession.pendingApproval.tool}</strong>
                </span>
                <div className="row" style={{ gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={quickResolving}
                    onClick={() => void handleQuickApproval('approve')}
                  >
                    Approve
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
            )}
            {lastAssistantMsg && !quickSession?.pendingApproval && (
              <div className="row-between" style={{ gap: 12, alignItems: 'flex-start' }}>
                <p style={{ margin: 0, fontSize: 13.5, color: 'var(--text)' }}>
                  {lastAssistantMsg.text || ''}
                </p>
                <button
                  type="button"
                  className="row-remove"
                  style={{ opacity: 0.7 }}
                  aria-label="Clear reply"
                  onClick={() => setQuickSession(null)}
                >
                  ×
                </button>
              </div>
            )}
          </section>
        )}
      </main>

      {/* Bottom floating Ask Maple bar */}
      <div className="ask-bar-wrap">
        <form className="ask-bar" onSubmit={handleQuickAsk}>
          <input
            type="text"
            className="ask-bar-input"
            value={quickPrompt}
            placeholder="Ask Maple to add a task, update focus, or plan today…"
            onFocus={() => { focusedInputRef.current = true; }}
            onBlur={() => { focusedInputRef.current = false; }}
            onChange={e => setQuickPrompt(e.target.value)}
            disabled={quickBusy}
          />
          <button
            type="submit"
            className="btn btn-primary btn-sm"
            disabled={quickBusy || !quickPrompt.trim()}
          >
            {quickBusy ? 'Thinking…' : 'Ask'}
          </button>
        </form>
      </div>
    </div>
  );
}
