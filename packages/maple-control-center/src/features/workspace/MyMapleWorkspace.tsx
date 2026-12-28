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
type AddMode = 'task' | 'objective' | 'focus' | 'habit';

function formatReadableDate(): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      weekday: 'long',
      month: 'long',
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
  const [taskFilter, setTaskFilter] = useState<TaskFilter>('open');

  // Single Quick-Add Modal (keeps the dashboard completely free of cluttered input boxes!)
  const [addOpen, setAddOpen] = useState(false);
  const [addMode, setAddMode] = useState<AddMode>('task');
  const [draftText, setDraftText] = useState('');
  const [draftPriority, setDraftPriority] = useState<'p1' | 'p2' | 'p3'>('p2');
  const modalInputRef = useRef<HTMLInputElement | null>(null);

  // Bottom Ask Maple bar
  const [quickPrompt, setQuickPrompt] = useState('');
  const [quickBusy, setQuickBusy] = useState(false);
  const [quickSession, setQuickSession] = useState<AgentSessionDetail | null>(null);
  const [quickError, setQuickError] = useState<string | null>(null);
  const [quickResolving, setQuickResolving] = useState(false);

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
        setSyncState('synced');
      } else {
        const local = loadLocalWorkspace();
        const synced = await api.syncWorkspaceSnapshot(local);
        if (!mountedRef.current) return;
        applyLocal(synced.snapshot);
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
        if (!addOpen) void syncWithGateway({ silent: true });
      }, 8000);
      return () => window.clearInterval(id);
    }
    setSyncState('local');
  }, [gatewayConnected, syncWithGateway, addOpen]);

  // Keyboard shortcuts: 'n' opens quick add, Escape closes modal
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && addOpen) {
        setAddOpen(false);
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (e.key.toLowerCase() === 'n' && !addOpen && tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT' && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        openQuickAdd('task');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [addOpen]);

  useEffect(() => {
    if (addOpen) {
      window.setTimeout(() => modalInputRef.current?.focus(), 40);
    }
  }, [addOpen, addMode]);

  function openQuickAdd(mode: AddMode) {
    setAddMode(mode);
    setDraftText(mode === 'focus' ? (workspace.today.intention || '') : '');
    setAddOpen(true);
  }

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
        if (res.workspace) applyLocal(res.workspace);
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

  // --- Data Mutations ---
  async function persistToday(updatedToday: PersonalWorkspaceSnapshot['today']) {
    applyLocal({ ...workspace, today: updatedToday });
    if (gatewayConnected) {
      try {
        await api.updateWorkspaceToday(updatedToday);
      } catch (err) {
        onError(err);
      }
    }
  }

  async function handleModalSubmit(e: React.FormEvent) {
    e.preventDefault();
    const text = draftText.trim();
    if (!text && addMode !== 'focus') return;

    if (addMode === 'focus') {
      await persistToday({
        ...workspace.today,
        dateKey: todayKey(),
        intention: text
      });
    } else if (addMode === 'objective') {
      const nextPriorities = [
        ...workspace.today.priorities,
        { id: makeLocalId('pri'), text, done: false }
      ].slice(0, 6);
      await persistToday({
        ...workspace.today,
        dateKey: todayKey(),
        priorities: nextPriorities
      });
    } else if (addMode === 'task') {
      const iso = new Date().toISOString();
      const draft = {
        id: makeLocalId('ptask'),
        title: text,
        status: 'todo' as const,
        priority: draftPriority,
        dueDate: null,
        projectId: null,
        goalId: null,
        tags: [],
        notes: '',
        createdAt: iso,
        updatedAt: iso
      };
      setTaskFilter('open');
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
    } else if (addMode === 'habit') {
      const iso = new Date().toISOString();
      const draft = {
        id: makeLocalId('hab'),
        name: text,
        cadence: 'daily' as const,
        streak: 0,
        completedDates: [],
        createdAt: iso,
        updatedAt: iso
      };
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

    setDraftText('');
    setAddOpen(false);
  }

  function handleToggleObjective(id: string) {
    void persistToday({
      ...workspace.today,
      dateKey: todayKey(),
      priorities: workspace.today.priorities.map(p => (p.id === id ? { ...p, done: !p.done } : p))
    });
  }

  function handleRemoveObjective(id: string) {
    void persistToday({
      ...workspace.today,
      dateKey: todayKey(),
      priorities: workspace.today.priorities.filter(p => p.id !== id)
    });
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

  const today = todayKey();
  const objectives = workspace.today.priorities || [];
  const objDone = objectives.filter(p => p.done).length;
  const objPct = objectives.length > 0 ? Math.round((objDone / objectives.length) * 100) : 0;

  const openTasks = workspace.tasks.filter(t => t.status !== 'done');
  const doneTasks = workspace.tasks.filter(t => t.status === 'done');
  const visibleTasks = taskFilter === 'open' ? openTasks : doneTasks;

  const lastAssistantMsg = (quickSession?.messages || [])
    .filter(m => m.role === 'assistant')
    .slice(-1)[0];

  return (
    <div className="dash-shell">
      <header className="dash-topbar">
        <div className="sheet-brand">
          <img
            src="/assets/aistudio/maple-app-light-512_358f78c3.png"
            alt="Maple"
            className="brand-logo"
            referrerPolicy="no-referrer"
          />
          <span className="sheet-brand-name">Maple</span>
          <span className="dash-date">{formatReadableDate()}</span>
          <span className={`live-pill ${syncState === 'synced' ? 'is-live' : ''}`}>
            <span className="live-dot" aria-hidden="true" />
            {syncState === 'synced' ? 'Synced' : syncState === 'syncing' ? 'Syncing' : 'Local'}
          </span>
        </div>

        <div className="row" style={{ gap: 8 }}>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => openQuickAdd('task')}
            title="Shortcut: N"
          >
            + Add
          </button>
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

      <main className="dash-main">
        {/* Huge Focus Hero Card */}
        <section
          className="dash-hero-card"
          onClick={() => openQuickAdd('focus')}
          role="button"
          tabIndex={0}
          onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') openQuickAdd('focus'); }}
          aria-label="Edit today's focus"
        >
          <div className="dash-card-label">Today's focus</div>
          <h1 className={`dash-hero-title ${workspace.today.intention ? '' : 'is-placeholder'}`}>
            {workspace.today.intention || 'Set the one thing that matters most today.'}
          </h1>
          <div className="dash-hero-meta">
            <span>{openTasks.length} open {openTasks.length === 1 ? 'task' : 'tasks'}</span>
            <span>{objDone}/{objectives.length} objectives done</span>
          </div>
        </section>

        {/* Two HUGE Side-by-Side Dashboard Cards */}
        <div className="dash-grid">
          {/* Objectives Card */}
          <section className="dash-big-card">
            <div className="dash-card-head">
              <div>
                <h2>Objectives</h2>
                <span className="dash-card-sub">
                  {objectives.length > 0 ? `${objDone} of ${objectives.length} completed` : 'Your priorities for today'}
                </span>
              </div>
              <button
                type="button"
                className="icon-plus-btn"
                aria-label="Add objective"
                title="Add objective"
                onClick={() => openQuickAdd('objective')}
              >
                +
              </button>
            </div>

            {objectives.length > 0 && (
              <div className="dash-progress" aria-hidden="true">
                <div className="dash-progress-bar" style={{ width: `${objPct}%` }} />
              </div>
            )}

            {objectives.length === 0 ? (
              <div className="dash-empty">
                <p>No objectives yet.</p>
                <span className="muted">Ask ChatGPT to plan your day, or click <strong>+</strong>.</span>
              </div>
            ) : (
              <div className="dash-list">
                {objectives.map(p => (
                  <div key={p.id} className={`dash-row ${p.done ? 'is-done' : ''}`}>
                    <button
                      type="button"
                      className={`check-circle ${p.done ? 'is-checked' : ''}`}
                      aria-label={p.done ? `Mark "${p.text}" incomplete` : `Complete "${p.text}"`}
                      onClick={() => handleToggleObjective(p.id)}
                    >
                      {p.done && (
                        <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M2.5 6.2 5 8.6 9.5 3.5" />
                        </svg>
                      )}
                    </button>
                    <span className="dash-row-text">{p.text}</span>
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
            )}
          </section>

          {/* Tasks Card */}
          <section className="dash-big-card">
            <div className="dash-card-head">
              <div>
                <h2>Tasks</h2>
                <span className="dash-card-sub">
                  {openTasks.length} remaining
                </span>
              </div>
              <div className="row" style={{ gap: 6 }}>
                <div className="sheet-filter">
                  <button
                    type="button"
                    className={`filter-pill ${taskFilter === 'open' ? 'active' : ''}`}
                    onClick={() => setTaskFilter('open')}
                  >
                    Open
                  </button>
                  <button
                    type="button"
                    className={`filter-pill ${taskFilter === 'done' ? 'active' : ''}`}
                    onClick={() => setTaskFilter('done')}
                  >
                    Done ({doneTasks.length})
                  </button>
                </div>
                <button
                  type="button"
                  className="icon-plus-btn"
                  aria-label="Add task"
                  title="Add task"
                  onClick={() => openQuickAdd('task')}
                >
                  +
                </button>
              </div>
            </div>

            {visibleTasks.length === 0 ? (
              <div className="dash-empty">
                <p>{taskFilter === 'open' ? 'You are all caught up.' : 'Nothing completed yet.'}</p>
                {taskFilter === 'open' && (
                  <span className="muted">Ask ChatGPT to add tasks, or press <strong>N</strong>.</span>
                )}
              </div>
            ) : (
              <div className="dash-list">
                {visibleTasks.map(task => (
                  <div key={task.id} className={`dash-row ${task.status === 'done' ? 'is-done' : ''}`}>
                    <button
                      type="button"
                      className={`check-circle ${task.status === 'done' ? 'is-checked' : ''}`}
                      aria-label={task.status === 'done' ? `Reopen "${task.title}"` : `Complete "${task.title}"`}
                      onClick={() => void handleToggleTaskDone(task.id)}
                    >
                      {task.status === 'done' && (
                        <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M2.5 6.2 5 8.6 9.5 3.5" />
                        </svg>
                      )}
                    </button>
                    <span className="dash-row-text">{task.title}</span>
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
        </div>

        {/* Quiet Habits Pill Row (only shown when habits exist) */}
        {workspace.habits.length > 0 && (
          <section className="dash-habits-row">
            <span className="dash-card-label">Daily habits</span>
            <div className="habit-pills">
              {workspace.habits.map(h => {
                const checked = h.completedDates.includes(today);
                const streak = computeLocalStreak(h.completedDates);
                return (
                  <button
                    key={h.id}
                    type="button"
                    className={`habit-pill habit-pill-btn ${checked ? 'is-checked' : ''}`}
                    onClick={() => void handleCheckinHabit(h.id)}
                  >
                    <span>{checked ? '✓' : '○'}</span>
                    <span>{h.name}</span>
                    {streak > 0 && <span className="habit-streak">{streak}d</span>}
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* Inline AI reply / approval */}
        {(quickError || quickSession?.pendingApproval || lastAssistantMsg) && (
          <section className="sheet-ai-reply">
            {quickError && <div className="status-deny" style={{ fontSize: 13 }}>{quickError}</div>}
            {quickSession?.pendingApproval && (
              <div className="row-between" style={{ gap: 10, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 13 }}>
                  Approval needed for <strong className="mono">{quickSession.pendingApproval.tool}</strong>
                </span>
                <div className="row" style={{ gap: 6 }}>
                  <button type="button" className="btn btn-primary btn-sm" disabled={quickResolving} onClick={() => void handleQuickApproval('approve')}>
                    Approve
                  </button>
                  <button type="button" className="btn btn-sm" disabled={quickResolving} onClick={() => void handleQuickApproval('deny')}>
                    Deny
                  </button>
                </div>
              </div>
            )}
            {lastAssistantMsg && !quickSession?.pendingApproval && (
              <div className="row-between" style={{ gap: 12, alignItems: 'flex-start' }}>
                <p style={{ margin: 0, fontSize: 14, color: 'var(--text)' }}>{lastAssistantMsg.text || ''}</p>
                <button type="button" className="row-remove" style={{ opacity: 0.7 }} aria-label="Clear reply" onClick={() => setQuickSession(null)}>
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
            placeholder="Ask Maple to add a task, update objectives, or plan your day…"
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

      {/* Single Clean Quick-Add Modal */}
      {addOpen && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Add to Maple" onClick={() => setAddOpen(false)}>
          <form className="modal-card" onClick={e => e.stopPropagation()} onSubmit={handleModalSubmit}>
            <div className="row-between">
              <div className="sheet-filter">
                {(['task', 'objective', 'focus', 'habit'] as AddMode[]).map(mode => (
                  <button
                    key={mode}
                    type="button"
                    className={`filter-pill ${addMode === mode ? 'active' : ''}`}
                    onClick={() => {
                      setAddMode(mode);
                      setDraftText(mode === 'focus' ? (workspace.today.intention || '') : '');
                    }}
                  >
                    {mode[0].toUpperCase() + mode.slice(1)}
                  </button>
                ))}
              </div>
              <button type="button" className="row-remove" style={{ opacity: 0.7 }} onClick={() => setAddOpen(false)} aria-label="Close">
                ×
              </button>
            </div>

            <input
              ref={modalInputRef}
              type="text"
              value={draftText}
              onChange={e => setDraftText(e.target.value)}
              placeholder={
                addMode === 'focus'
                  ? 'What matters most today?'
                  : addMode === 'objective'
                    ? 'Add an objective for today…'
                    : addMode === 'habit'
                      ? 'Add a daily habit…'
                      : 'What needs to get done?'
              }
            />

            <div className="row-between">
              {addMode === 'task' ? (
                <select
                  aria-label="Priority"
                  className="priority-select"
                  value={draftPriority}
                  onChange={e => setDraftPriority(e.target.value as 'p1' | 'p2' | 'p3')}
                >
                  <option value="p1">High priority</option>
                  <option value="p2">Normal priority</option>
                  <option value="p3">Low priority</option>
                </select>
              ) : <span />}
              <div className="row" style={{ gap: 8 }}>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAddOpen(false)}>Cancel</button>
                <button type="submit" className="btn btn-primary btn-sm" disabled={addMode !== 'focus' && !draftText.trim()}>
                  {addMode === 'focus' ? 'Save Focus' : 'Add'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
