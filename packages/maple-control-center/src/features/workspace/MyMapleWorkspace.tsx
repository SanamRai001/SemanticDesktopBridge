import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  api,
  type OwnerPreference,
  type PersonalWorkspaceSnapshot,
  type WorkspaceDailySummary,
  type WorkspaceSearchHit
} from '../../api';
import {
  computeLocalStreak,
  computeLocalSummary,
  loadLocalWorkspace,
  makeLocalId,
  saveLocalWorkspace,
  searchLocalWorkspace,
  todayKey
} from './localWorkspaceStore';

type WorkspaceSection = 'today' | 'tasks' | 'projects' | 'notes' | 'habits' | 'memory';

export function MyMapleWorkspace({
  gatewayConnected,
  theme,
  onToggleTheme,
  onSwitchToControlCenter,
  onError,
  onInfo
}: {
  gatewayConnected: boolean;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onSwitchToControlCenter: () => void;
  onError: (err: unknown) => void;
  onInfo: (msg: string) => void;
}) {
  const [section, setSection] = useState<WorkspaceSection>('today');
  const [workspace, setWorkspace] = useState<PersonalWorkspaceSnapshot>(() => loadLocalWorkspace());
  const [summary, setSummary] = useState<WorkspaceDailySummary>(() => computeLocalSummary(loadLocalWorkspace()));
  const [syncState, setSyncState] = useState<'local-only' | 'syncing' | 'synced'>(gatewayConnected ? 'syncing' : 'local-only');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchHits, setSearchHits] = useState<WorkspaceSearchHit[]>([]);

  // Today inputs
  const [intentionDraft, setIntentionDraft] = useState('');
  const [priorityDraft, setPriorityDraft] = useState('');
  const [focusNoteDraft, setFocusNoteDraft] = useState('');

  // Task & Reminder inputs
  const [taskTitle, setTaskTitle] = useState('');
  const [taskPriority, setTaskPriority] = useState<'p1' | 'p2' | 'p3'>('p2');
  const [taskDue, setTaskDue] = useState('');
  const [reminderTitle, setReminderTitle] = useState('');
  const [reminderDue, setReminderDue] = useState('');

  // Project & Goal inputs
  const [projName, setProjName] = useState('');
  const [projSummary, setProjSummary] = useState('');
  const [goalTitle, setGoalTitle] = useState('');
  const [goalTarget, setGoalTarget] = useState('');

  // Note & Learning inputs
  const [noteTitle, setNoteTitle] = useState('');
  const [noteFolder, setNoteFolder] = useState('general');
  const [noteBody, setNoteBody] = useState('');
  const [learnTopic, setLearnTopic] = useState('');
  const [learnMilestone, setLearnMilestone] = useState('');

  // Habit & Review inputs
  const [habitName, setHabitName] = useState('');
  const [habitCadence, setHabitCadence] = useState<'daily' | 'weekdays' | 'weekly'>('daily');
  const [reviewPeriod, setReviewPeriod] = useState<'daily' | 'weekly'>('daily');
  const [reviewWins, setReviewWins] = useState('');
  const [reviewBlockers, setReviewBlockers] = useState('');
  const [reviewNext, setReviewNext] = useState('');

  // Personal Memory inputs
  const [memKey, setMemKey] = useState('');
  const [memValue, setMemValue] = useState('');
  const [memNote, setMemNote] = useState('');
  const [preferences, setPreferences] = useState<OwnerPreference[]>([]);

  const applyLocal = useCallback((next: PersonalWorkspaceSnapshot) => {
    saveLocalWorkspace(next);
    setWorkspace(next);
    setSummary(computeLocalSummary(next));
    setIntentionDraft(next.today.intention || '');
    setFocusNoteDraft(next.today.focusNote || '');
  }, []);

  const syncWithGateway = useCallback(async () => {
    if (!gatewayConnected) {
      setSyncState('local-only');
      return;
    }
    setSyncState('syncing');
    try {
      const local = loadLocalWorkspace();
      const synced = await api.syncWorkspaceSnapshot(local);
      applyLocal(synced.snapshot);
      if (Array.isArray(synced.snapshot.personalMemory)) {
        setPreferences(synced.snapshot.personalMemory);
      }
      const sumRes = await api.getWorkspaceSummary().catch(() => null);
      if (sumRes?.summary) setSummary(sumRes.summary);
      setSyncState('synced');
    } catch {
      setSyncState('local-only');
    }
  }, [gatewayConnected, applyLocal]);

  useEffect(() => {
    const initial = loadLocalWorkspace();
    setIntentionDraft(initial.today.intention || '');
    setFocusNoteDraft(initial.today.focusNote || '');
    if (gatewayConnected) {
      void syncWithGateway();
    } else {
      setSyncState('local-only');
    }
  }, [gatewayConnected, syncWithGateway]);

  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) {
      setSearchHits([]);
      return;
    }
    const timer = window.setTimeout(async () => {
      if (gatewayConnected && syncState === 'synced') {
        try {
          const res = await api.searchWorkspace(q, 20);
          setSearchHits(res.results || []);
          return;
        } catch {}
      }
      setSearchHits(searchLocalWorkspace(workspace, q));
    }, 150);
    return () => window.clearTimeout(timer);
  }, [searchQuery, gatewayConnected, syncState, workspace]);

  async function saveTodayPlan(e: React.FormEvent) {
    e.preventDefault();
    const nextPriorities = priorityDraft.trim()
      ? [...workspace.today.priorities, { id: makeLocalId('pri'), text: priorityDraft.trim(), done: false }].slice(0, 5)
      : workspace.today.priorities;
    setPriorityDraft('');
    const updatedToday = {
      dateKey: todayKey(),
      intention: intentionDraft.trim(),
      priorities: nextPriorities,
      focusNote: focusNoteDraft
    };
    const nextWs = { ...workspace, today: updatedToday };
    applyLocal(nextWs);
    if (gatewayConnected) {
      try {
        await api.updateWorkspaceToday(updatedToday);
      } catch (err) {
        onError(err);
      }
    }
    onInfo('Saved Today plan.');
  }

  async function togglePriority(id: string) {
    const updatedToday = {
      ...workspace.today,
      priorities: workspace.today.priorities.map(p => (p.id === id ? { ...p, done: !p.done } : p))
    };
    applyLocal({ ...workspace, today: updatedToday });
    if (gatewayConnected) {
      try { await api.updateWorkspaceToday(updatedToday); } catch {}
    }
  }

  async function handleAddTask(e: React.FormEvent) {
    e.preventDefault();
    if (!taskTitle.trim()) return;
    const iso = new Date().toISOString();
    const draft = {
      id: makeLocalId('ptask'),
      title: taskTitle.trim(),
      status: 'todo' as const,
      priority: taskPriority,
      dueDate: taskDue.trim() || null,
      projectId: null,
      goalId: null,
      tags: [],
      notes: '',
      createdAt: iso,
      updatedAt: iso
    };
    setTaskTitle('');
    setTaskDue('');
    if (gatewayConnected) {
      try {
        const res = await api.upsertWorkspaceTask(draft);
        applyLocal({ ...workspace, tasks: [res.task, ...workspace.tasks] });
        onInfo(`Added task "${res.task.title}".`);
        return;
      } catch (err) {
        onError(err);
      }
    }
    applyLocal({ ...workspace, tasks: [draft, ...workspace.tasks] });
    onInfo(`Saved task locally (${draft.title}).`);
  }

  async function handleToggleTaskStatus(id: string) {
    const target = workspace.tasks.find(t => t.id === id);
    if (!target) return;
    const nextStatus: 'todo' | 'in_progress' | 'done' =
      target.status === 'todo' ? 'in_progress' : target.status === 'in_progress' ? 'done' : 'todo';
    const updated = { ...target, status: nextStatus, updatedAt: new Date().toISOString() };
    applyLocal({ ...workspace, tasks: workspace.tasks.map(t => (t.id === id ? updated : t)) });
    if (gatewayConnected) {
      try { await api.upsertWorkspaceTask(updated); } catch {}
    }
  }

  async function handleDeleteTask(id: string) {
    applyLocal({ ...workspace, tasks: workspace.tasks.filter(t => t.id !== id) });
    if (gatewayConnected) {
      try { await api.deleteWorkspaceTask(id); } catch {}
    }
  }

  async function handleAddReminder(e: React.FormEvent) {
    e.preventDefault();
    if (!reminderTitle.trim()) return;
    const iso = new Date().toISOString();
    const draft = {
      id: makeLocalId('rem'),
      title: reminderTitle.trim(),
      dueAt: reminderDue.trim() || todayKey(),
      recurring: null,
      completed: false,
      category: 'personal',
      createdAt: iso,
      updatedAt: iso
    };
    setReminderTitle('');
    setReminderDue('');
    if (gatewayConnected) {
      try {
        const res = await api.upsertWorkspaceReminder(draft);
        applyLocal({ ...workspace, reminders: [res.reminder, ...workspace.reminders] });
        return;
      } catch {}
    }
    applyLocal({ ...workspace, reminders: [draft, ...workspace.reminders] });
  }

  async function handleToggleReminder(id: string) {
    const target = workspace.reminders.find(r => r.id === id);
    if (!target) return;
    const updated = { ...target, completed: !target.completed, updatedAt: new Date().toISOString() };
    applyLocal({ ...workspace, reminders: workspace.reminders.map(r => (r.id === id ? updated : r)) });
    if (gatewayConnected) {
      try { await api.upsertWorkspaceReminder(updated); } catch {}
    }
  }

  async function handleAddProject(e: React.FormEvent) {
    e.preventDefault();
    if (!projName.trim()) return;
    const iso = new Date().toISOString();
    const draft = {
      id: makeLocalId('proj'),
      name: projName.trim(),
      summary: projSummary.trim(),
      status: 'active' as const,
      folderPath: null,
      linkedSkillSlugs: [],
      createdAt: iso,
      updatedAt: iso
    };
    setProjName('');
    setProjSummary('');
    if (gatewayConnected) {
      try {
        const res = await api.upsertWorkspaceProject(draft);
        applyLocal({ ...workspace, projects: [res.project, ...workspace.projects] });
        return;
      } catch {}
    }
    applyLocal({ ...workspace, projects: [draft, ...workspace.projects] });
  }

  async function handleAddGoal(e: React.FormEvent) {
    e.preventDefault();
    if (!goalTitle.trim()) return;
    const iso = new Date().toISOString();
    const draft = {
      id: makeLocalId('goal'),
      title: goalTitle.trim(),
      targetDate: goalTarget.trim() || null,
      progressPct: 0,
      status: 'active' as const,
      milestones: [],
      notes: '',
      createdAt: iso,
      updatedAt: iso
    };
    setGoalTitle('');
    setGoalTarget('');
    if (gatewayConnected) {
      try {
        const res = await api.upsertWorkspaceGoal(draft);
        applyLocal({ ...workspace, goals: [res.goal, ...workspace.goals] });
        return;
      } catch {}
    }
    applyLocal({ ...workspace, goals: [draft, ...workspace.goals] });
  }

  async function handleStepGoal(id: string, delta: number) {
    const g = workspace.goals.find(item => item.id === id);
    if (!g) return;
    const nextPct = Math.max(0, Math.min(100, g.progressPct + delta));
    const updated = {
      ...g,
      progressPct: nextPct,
      status: (nextPct >= 100 ? 'completed' : 'active') as 'active' | 'completed' | 'paused',
      updatedAt: new Date().toISOString()
    };
    applyLocal({ ...workspace, goals: workspace.goals.map(item => (item.id === id ? updated : item)) });
    if (gatewayConnected) {
      try { await api.upsertWorkspaceGoal(updated); } catch {}
    }
  }

  async function handleAddNote(e: React.FormEvent) {
    e.preventDefault();
    if (!noteTitle.trim()) return;
    const iso = new Date().toISOString();
    const slug = noteTitle.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || makeLocalId('note');
    const draft = {
      id: makeLocalId('note'),
      slug,
      title: noteTitle.trim(),
      folder: noteFolder.trim() || 'general',
      projectId: null,
      tags: [],
      body: noteBody,
      createdAt: iso,
      updatedAt: iso
    };
    setNoteTitle('');
    setNoteBody('');
    if (gatewayConnected) {
      try {
        const res = await api.upsertWorkspaceNote(draft);
        applyLocal({ ...workspace, notes: [res.note, ...workspace.notes.filter(n => n.id !== res.note.id)] });
        onInfo(`Saved Markdown note "${res.note.title}".`);
        return;
      } catch {}
    }
    applyLocal({ ...workspace, notes: [draft, ...workspace.notes] });
    onInfo(`Saved note locally (${draft.title}).`);
  }

  async function handleAddLearning(e: React.FormEvent) {
    e.preventDefault();
    if (!learnTopic.trim()) return;
    const iso = new Date().toISOString();
    const draft = {
      id: makeLocalId('learn'),
      topic: learnTopic.trim(),
      level: 'intermediate',
      progressPct: 0,
      nextMilestone: learnMilestone.trim(),
      resources: [],
      createdAt: iso,
      updatedAt: iso
    };
    setLearnTopic('');
    setLearnMilestone('');
    if (gatewayConnected) {
      try {
        const res = await api.upsertWorkspaceLearning(draft);
        applyLocal({ ...workspace, learningPlans: [res.learningPlan, ...workspace.learningPlans] });
        return;
      } catch {}
    }
    applyLocal({ ...workspace, learningPlans: [draft, ...workspace.learningPlans] });
  }

  async function handleAddHabit(e: React.FormEvent) {
    e.preventDefault();
    if (!habitName.trim()) return;
    const iso = new Date().toISOString();
    const draft = {
      id: makeLocalId('hab'),
      name: habitName.trim(),
      cadence: habitCadence,
      completedDates: [],
      streak: 0,
      createdAt: iso,
      updatedAt: iso
    };
    setHabitName('');
    if (gatewayConnected) {
      try {
        const res = await api.upsertWorkspaceHabit(draft);
        applyLocal({ ...workspace, habits: [res.habit, ...workspace.habits] });
        return;
      } catch {}
    }
    applyLocal({ ...workspace, habits: [draft, ...workspace.habits] });
  }

  async function handleHabitCheckin(id: string) {
    const key = todayKey();
    if (gatewayConnected) {
      try {
        const res = await api.toggleWorkspaceHabitCheckin(id, key);
        applyLocal({ ...workspace, habits: workspace.habits.map(h => (h.id === id ? res.habit : h)) });
        return;
      } catch {}
    }
    applyLocal({
      ...workspace,
      habits: workspace.habits.map(h => {
        if (h.id !== id) return h;
        const set = new Set(h.completedDates || []);
        if (set.has(key)) set.delete(key);
        else set.add(key);
        const dates = [...set].sort();
        return { ...h, completedDates: dates, streak: computeLocalStreak(dates), updatedAt: new Date().toISOString() };
      })
    });
  }

  async function handleSaveReview(e: React.FormEvent) {
    e.preventDefault();
    const iso = new Date().toISOString();
    const draft = {
      id: makeLocalId('rev'),
      period: reviewPeriod,
      dateKey: todayKey(),
      wins: reviewWins.trim(),
      blockers: reviewBlockers.trim(),
      nextFocus: reviewNext.trim(),
      generatedSummary: summary.headline,
      createdAt: iso,
      updatedAt: iso
    };
    setReviewWins('');
    setReviewBlockers('');
    setReviewNext('');
    if (gatewayConnected) {
      try {
        const res = await api.saveWorkspaceReview(draft);
        applyLocal({ ...workspace, reviews: [res.review, ...workspace.reviews] });
        onInfo(`Saved ${reviewPeriod} review.`);
        return;
      } catch {}
    }
    applyLocal({ ...workspace, reviews: [draft, ...workspace.reviews] });
    onInfo(`Saved ${reviewPeriod} review locally.`);
  }

  async function handleSaveMemory(e: React.FormEvent) {
    e.preventDefault();
    if (!memKey.trim() || !memValue.trim()) return;
    if (gatewayConnected) {
      try {
        await api.setPreference({ key: memKey.trim(), value: memValue.trim(), scope: 'global', note: memNote.trim() });
        const list = await api.listPreferences();
        setPreferences(list.preferences || []);
        setMemKey('');
        setMemValue('');
        setMemNote('');
        onInfo('Saved Personal Memory preference to Maple Gateway.');
        return;
      } catch (err) {
        onError(err);
      }
    }
    const localPref: OwnerPreference = {
      id: makeLocalId('pref'),
      key: memKey.trim(),
      value: memValue.trim(),
      scope: 'global',
      repoPath: null,
      note: memNote.trim() || null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      supersededAt: null
    };
    const nextPrefs = [localPref, ...preferences.filter(p => p.key !== localPref.key)];
    setPreferences(nextPrefs);
    applyLocal({ ...workspace, personalMemory: nextPrefs });
    setMemKey('');
    setMemValue('');
    setMemNote('');
    onInfo('Saved preference locally (will sync when Gateway connects).');
  }

  const navItems = useMemo(
    () => [
      { id: 'today' as const, label: 'Today & Summary' },
      { id: 'tasks' as const, label: 'Tasks & Reminders' },
      { id: 'projects' as const, label: 'Projects & Goals' },
      { id: 'notes' as const, label: 'Notes & Learning' },
      { id: 'habits' as const, label: 'Habits & Reviews' },
      { id: 'memory' as const, label: 'Personal Memory' }
    ],
    []
  );

  const todayStr = todayKey();

  return (
    <div className="app-shell">
      <aside className="sidebar" aria-label="My Maple workspace navigation">
        <div className="brand-row">
          <img
            src="/assets/aistudio/maple-app-light-512_358f78c3.png"
            alt="Maple"
            className="brand-logo"
            referrerPolicy="no-referrer"
          />
          <div>
            <div className="brand-title">My Maple</div>
            <div className="brand-sub">Personal Workspace</div>
          </div>
        </div>

        <nav className="nav-list">
          {navItems.map(item => (
            <button
              key={item.id}
              type="button"
              className={`nav-item ${section === item.id ? 'active' : ''}`}
              onClick={() => setSection(item.id)}
            >
              <span>{item.label}</span>
            </button>
          ))}
        </nav>

        <div className="sidebar-footer">
          <div className="muted mono" style={{ fontSize: 11, padding: '0 6px' }}>
            {syncState === 'synced'
              ? 'Gateway Synced · Local Files'
              : syncState === 'syncing'
                ? 'Syncing…'
                : 'Offline Mode · Browser Local'}
          </div>
          <button type="button" className="btn btn-primary btn-sm" onClick={onSwitchToControlCenter}>
            Control Center
          </button>
          <button type="button" className="btn btn-sm" onClick={onToggleTheme}>
            {theme === 'dark' ? 'Switch to Light' : 'Switch to Dark'}
          </button>
        </div>
      </aside>

      <div className="main-column">
        <header className="topbar">
          <div className="topbar-left">
            <span className="topbar-crumb">My Maple</span>
            <span className="meta-sep">/</span>
            <span className="topbar-title">{navItems.find(n => n.id === section)?.label}</span>
            <span className="meta-sep">·</span>
            <span className="topbar-crumb mono">{todayStr}</span>
          </div>
          <div className="topbar-right row">
            <input
              type="search"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="Search tasks, notes, goals…"
              style={{ width: 220 }}
            />
            {gatewayConnected && (
              <button type="button" className="btn btn-sm" onClick={() => void syncWithGateway()}>
                Sync Now
              </button>
            )}
          </div>
        </header>

        <main className="main-content section-stack">
          {searchQuery.trim() && (
            <section className="panel section-stack">
              <div className="row-between">
                <h3>Search Results ({searchHits.length})</h3>
                <button type="button" className="btn btn-sm" onClick={() => setSearchQuery('')}>Clear</button>
              </div>
              {searchHits.length === 0 ? (
                <p className="muted">No personal workspace entries matched "{searchQuery}".</p>
              ) : (
                <div className="section-stack">
                  {searchHits.map(hit => (
                    <div key={`${hit.kind}-${hit.id}`} className="row-between" style={{ borderTop: '1px solid var(--border)', paddingTop: 8 }}>
                      <div>
                        <strong>{hit.title}</strong>
                        <div className="muted mono" style={{ fontSize: 12 }}>
                          {hit.kind.toUpperCase()} · {hit.subtitle}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {section === 'today' && (
            <div className="section-stack">
              <section className="panel section-stack">
                <div className="row-between">
                  <div>
                    <h2>Daily Summary</h2>
                    <p className="panel-subtitle">{summary.headline}</p>
                  </div>
                  <span className={syncState === 'synced' ? 'status-text status-allow' : 'status-text status-ask'}>
                    {syncState === 'synced' ? 'Local + Gateway Synced' : 'Offline Local Mode'}
                  </span>
                </div>
                <div className="grid-4">
                  <div className="stat-box">
                    <div className="stat-label">Open Tasks</div>
                    <div className="stat-value mono">{summary.counts.openTasks}</div>
                  </div>
                  <div className="stat-box">
                    <div className="stat-label">Habits Today</div>
                    <div className="stat-value mono">{summary.counts.habitsCheckedToday}/{summary.counts.totalHabits}</div>
                  </div>
                  <div className="stat-box">
                    <div className="stat-label">Active Projects</div>
                    <div className="stat-value mono">{summary.counts.activeProjects}</div>
                  </div>
                  <div className="stat-box">
                    <div className="stat-label">Reminders</div>
                    <div className="stat-value mono">{summary.counts.pendingReminders}</div>
                  </div>
                </div>
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
                  {summary.bullets.map((b, i) => (
                    <li key={i} style={{ marginBottom: 4 }}>{b}</li>
                  ))}
                </ul>
              </section>

              <form className="panel section-stack" onSubmit={saveTodayPlan}>
                <div>
                  <h3>Today's Plan</h3>
                  <p className="panel-subtitle">Set one clear intention and up to 5 top priorities for {todayStr}.</p>
                </div>
                <label className="field">
                  Daily Intention
                  <input
                    value={intentionDraft}
                    onChange={e => setIntentionDraft(e.target.value)}
                    placeholder="What matters most today?"
                  />
                </label>
                <div className="row">
                  <input
                    value={priorityDraft}
                    onChange={e => setPriorityDraft(e.target.value)}
                    placeholder="Add a top priority…"
                    style={{ flex: 1 }}
                  />
                  <button type="submit" className="btn btn-primary">Save Today</button>
                </div>
                {workspace.today.priorities.length > 0 && (
                  <div className="section-stack">
                    {workspace.today.priorities.map(p => (
                      <label key={p.id} className="row" style={{ cursor: 'pointer', fontSize: 13 }}>
                        <input type="checkbox" checked={p.done} onChange={() => void togglePriority(p.id)} />
                        <span style={{ textDecoration: p.done ? 'line-through' : 'none', opacity: p.done ? 0.65 : 1 }}>
                          {p.text}
                        </span>
                      </label>
                    ))}
                  </div>
                )}
                <label className="field">
                  Scratchpad / Focus Note
                  <textarea
                    rows={3}
                    value={focusNoteDraft}
                    onChange={e => setFocusNoteDraft(e.target.value)}
                    placeholder="Quick notes, links, or context for today…"
                  />
                </label>
              </form>
            </div>
          )}

          {section === 'tasks' && (
            <div className="grid-2">
              <section className="panel section-stack">
                <h3>Personal Tasks</h3>
                <form className="section-stack" onSubmit={handleAddTask}>
                  <input
                    value={taskTitle}
                    onChange={e => setTaskTitle(e.target.value)}
                    placeholder="Add a task…"
                  />
                  <div className="row">
                    <select value={taskPriority} onChange={e => setTaskPriority(e.target.value as 'p1' | 'p2' | 'p3')}>
                      <option value="p1">P1 · High</option>
                      <option value="p2">P2 · Normal</option>
                      <option value="p3">P3 · Low</option>
                    </select>
                    <input type="date" value={taskDue} onChange={e => setTaskDue(e.target.value)} />
                    <button type="submit" className="btn btn-primary">Add Task</button>
                  </div>
                </form>
                {workspace.tasks.length === 0 ? (
                  <p className="muted">No personal tasks yet. Add your first task above.</p>
                ) : (
                  <div className="section-stack">
                    {workspace.tasks.map(t => (
                      <div key={t.id} className="row-between" style={{ borderTop: '1px solid var(--border)', paddingTop: 8 }}>
                        <div>
                          <div style={{ textDecoration: t.status === 'done' ? 'line-through' : 'none' }}>
                            <strong>{t.title}</strong>
                          </div>
                          <div className="muted mono" style={{ fontSize: 12 }}>
                            {t.priority.toUpperCase()} · {t.status} {t.dueDate ? `· due ${t.dueDate}` : ''}
                          </div>
                        </div>
                        <div className="row">
                          <button type="button" className="btn btn-sm" onClick={() => void handleToggleTaskStatus(t.id)}>
                            {t.status === 'done' ? 'Reopen' : t.status === 'in_progress' ? 'Complete' : 'Start'}
                          </button>
                          <button type="button" className="btn btn-sm" onClick={() => void handleDeleteTask(t.id)}>
                            Remove
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="panel section-stack">
                <h3>Calendar & Reminders</h3>
                <form className="section-stack" onSubmit={handleAddReminder}>
                  <input
                    value={reminderTitle}
                    onChange={e => setReminderTitle(e.target.value)}
                    placeholder="Reminder title…"
                  />
                  <div className="row">
                    <input type="datetime-local" value={reminderDue} onChange={e => setReminderDue(e.target.value)} style={{ flex: 1 }} />
                    <button type="submit" className="btn btn-primary">Add Reminder</button>
                  </div>
                </form>
                {workspace.reminders.length === 0 ? (
                  <p className="muted">No reminders scheduled.</p>
                ) : (
                  <div className="section-stack">
                    {workspace.reminders.map(r => (
                      <div key={r.id} className="row-between" style={{ borderTop: '1px solid var(--border)', paddingTop: 8 }}>
                        <label className="row" style={{ cursor: 'pointer' }}>
                          <input type="checkbox" checked={r.completed} onChange={() => void handleToggleReminder(r.id)} />
                          <div>
                            <div style={{ textDecoration: r.completed ? 'line-through' : 'none' }}>{r.title}</div>
                            <div className="muted mono" style={{ fontSize: 12 }}>{r.dueAt} · {r.category}</div>
                          </div>
                        </label>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}

          {section === 'projects' && (
            <div className="grid-2">
              <section className="panel section-stack">
                <h3>Projects</h3>
                <form className="section-stack" onSubmit={handleAddProject}>
                  <input value={projName} onChange={e => setProjName(e.target.value)} placeholder="Project name…" />
                  <input value={projSummary} onChange={e => setProjSummary(e.target.value)} placeholder="Short outcome or scope…" />
                  <button type="submit" className="btn btn-primary">Create Project</button>
                </form>
                {workspace.projects.length === 0 ? (
                  <p className="muted">No projects created yet.</p>
                ) : (
                  workspace.projects.map(p => (
                    <div key={p.id} style={{ borderTop: '1px solid var(--border)', paddingTop: 8 }}>
                      <div className="row-between">
                        <strong>{p.name}</strong>
                        <span className="muted mono" style={{ fontSize: 12 }}>{p.status}</span>
                      </div>
                      {p.summary && <p className="muted" style={{ margin: '4px 0 0', fontSize: 13 }}>{p.summary}</p>}
                    </div>
                  ))
                )}
              </section>

              <section className="panel section-stack">
                <h3>Goals</h3>
                <form className="section-stack" onSubmit={handleAddGoal}>
                  <input value={goalTitle} onChange={e => setGoalTitle(e.target.value)} placeholder="Goal statement…" />
                  <div className="row">
                    <input type="date" value={goalTarget} onChange={e => setGoalTarget(e.target.value)} style={{ flex: 1 }} />
                    <button type="submit" className="btn btn-primary">Add Goal</button>
                  </div>
                </form>
                {workspace.goals.length === 0 ? (
                  <p className="muted">No goals tracked yet.</p>
                ) : (
                  workspace.goals.map(g => (
                    <div key={g.id} className="row-between" style={{ borderTop: '1px solid var(--border)', paddingTop: 8 }}>
                      <div>
                        <strong>{g.title}</strong>
                        <div className="muted mono" style={{ fontSize: 12 }}>
                          {g.progressPct}% · {g.status} {g.targetDate ? `· target ${g.targetDate}` : ''}
                        </div>
                      </div>
                      <div className="row">
                        <button type="button" className="btn btn-sm" onClick={() => void handleStepGoal(g.id, -10)}>-10%</button>
                        <button type="button" className="btn btn-sm" onClick={() => void handleStepGoal(g.id, 10)}>+10%</button>
                      </div>
                    </div>
                  ))
                )}
              </section>
            </div>
          )}

          {section === 'notes' && (
            <div className="grid-2">
              <section className="panel section-stack">
                <h3>Markdown Notes</h3>
                <form className="section-stack" onSubmit={handleAddNote}>
                  <div className="row">
                    <input value={noteTitle} onChange={e => setNoteTitle(e.target.value)} placeholder="Note title…" style={{ flex: 1 }} />
                    <input value={noteFolder} onChange={e => setNoteFolder(e.target.value)} placeholder="folder" style={{ width: 120 }} />
                  </div>
                  <textarea rows={4} value={noteBody} onChange={e => setNoteBody(e.target.value)} placeholder="Write Markdown notes…" />
                  <button type="submit" className="btn btn-primary">Save Note</button>
                </form>
                {workspace.notes.length === 0 ? (
                  <p className="muted">No Markdown notes saved yet.</p>
                ) : (
                  workspace.notes.map(n => (
                    <div key={n.id} style={{ borderTop: '1px solid var(--border)', paddingTop: 8 }}>
                      <div className="row-between">
                        <strong>{n.title}</strong>
                        <span className="muted mono" style={{ fontSize: 12 }}>{n.folder}/{n.slug}.md</span>
                      </div>
                      {n.body && <p className="muted" style={{ margin: '4px 0 0', fontSize: 13, whiteSpace: 'pre-wrap' }}>{n.body.slice(0, 220)}</p>}
                    </div>
                  ))
                )}
              </section>

              <section className="panel section-stack">
                <h3>Learning Plans</h3>
                <form className="section-stack" onSubmit={handleAddLearning}>
                  <input value={learnTopic} onChange={e => setLearnTopic(e.target.value)} placeholder="Topic or skill to master…" />
                  <input value={learnMilestone} onChange={e => setLearnMilestone(e.target.value)} placeholder="Next milestone…" />
                  <button type="submit" className="btn btn-primary">Add Learning Plan</button>
                </form>
                {workspace.learningPlans.length === 0 ? (
                  <p className="muted">No learning plans added yet.</p>
                ) : (
                  workspace.learningPlans.map(l => (
                    <div key={l.id} style={{ borderTop: '1px solid var(--border)', paddingTop: 8 }}>
                      <div className="row-between">
                        <strong>{l.topic}</strong>
                        <span className="muted mono" style={{ fontSize: 12 }}>{l.level} · {l.progressPct}%</span>
                      </div>
                      {l.nextMilestone && <div className="muted" style={{ fontSize: 13 }}>Next: {l.nextMilestone}</div>}
                    </div>
                  ))
                )}
              </section>
            </div>
          )}

          {section === 'habits' && (
            <div className="grid-2">
              <section className="panel section-stack">
                <h3>Habits</h3>
                <form className="row" onSubmit={handleAddHabit}>
                  <input value={habitName} onChange={e => setHabitName(e.target.value)} placeholder="Habit name…" style={{ flex: 1 }} />
                  <select value={habitCadence} onChange={e => setHabitCadence(e.target.value as 'daily' | 'weekdays' | 'weekly')}>
                    <option value="daily">Daily</option>
                    <option value="weekdays">Weekdays</option>
                    <option value="weekly">Weekly</option>
                  </select>
                  <button type="submit" className="btn btn-primary">Add</button>
                </form>
                {workspace.habits.length === 0 ? (
                  <p className="muted">No habits tracked yet.</p>
                ) : (
                  workspace.habits.map(h => {
                    const doneToday = (h.completedDates || []).includes(todayStr);
                    return (
                      <div key={h.id} className="row-between" style={{ borderTop: '1px solid var(--border)', paddingTop: 8 }}>
                        <div>
                          <strong>{h.name}</strong>
                          <div className="muted mono" style={{ fontSize: 12 }}>
                            {h.cadence} · {h.streak} day streak
                          </div>
                        </div>
                        <button
                          type="button"
                          className={`btn btn-sm ${doneToday ? 'btn-primary' : ''}`}
                          onClick={() => void handleHabitCheckin(h.id)}
                        >
                          {doneToday ? 'Checked In' : 'Check In'}
                        </button>
                      </div>
                    );
                  })
                )}
              </section>

              <section className="panel section-stack">
                <h3>Daily & Weekly Reviews</h3>
                <form className="section-stack" onSubmit={handleSaveReview}>
                  <select value={reviewPeriod} onChange={e => setReviewPeriod(e.target.value as 'daily' | 'weekly')}>
                    <option value="daily">Daily Review</option>
                    <option value="weekly">Weekly Review</option>
                  </select>
                  <textarea rows={2} value={reviewWins} onChange={e => setReviewWins(e.target.value)} placeholder="Wins & completed work…" />
                  <textarea rows={2} value={reviewBlockers} onChange={e => setReviewBlockers(e.target.value)} placeholder="Blockers or friction…" />
                  <input value={reviewNext} onChange={e => setReviewNext(e.target.value)} placeholder="Focus for next cycle…" />
                  <button type="submit" className="btn btn-primary">Save Review</button>
                </form>
                {workspace.reviews.slice(0, 5).map(rev => (
                  <div key={rev.id} style={{ borderTop: '1px solid var(--border)', paddingTop: 8, fontSize: 13 }}>
                    <div className="muted mono" style={{ fontSize: 12 }}>{rev.period.toUpperCase()} · {rev.dateKey}</div>
                    {rev.wins && <div><strong>Wins:</strong> {rev.wins}</div>}
                    {rev.nextFocus && <div><strong>Next:</strong> {rev.nextFocus}</div>}
                  </div>
                ))}
              </section>
            </div>
          )}

          {section === 'memory' && (
            <section className="panel section-stack">
              <div>
                <h3>Personal Memory & Owner Preferences</h3>
                <p className="panel-subtitle">
                  Shared directly with Maple's local atomic preferences store so connected AIs and specialist agents respect your standing rules.
                </p>
              </div>
              <form className="section-stack" onSubmit={handleSaveMemory}>
                <div className="row">
                  <input value={memKey} onChange={e => setMemKey(e.target.value)} placeholder="preference.key (e.g. coding.style)" style={{ flex: 1 }} />
                  <input value={memValue} onChange={e => setMemValue(e.target.value)} placeholder="Preference value…" style={{ flex: 2 }} />
                </div>
                <div className="row">
                  <input value={memNote} onChange={e => setMemNote(e.target.value)} placeholder="Optional rationale note…" style={{ flex: 1 }} />
                  <button type="submit" className="btn btn-primary">Save Memory</button>
                </div>
              </form>
              {preferences.length === 0 ? (
                <p className="muted">No personal memory preferences recorded yet.</p>
              ) : (
                preferences.map(pref => (
                  <div key={pref.id} style={{ borderTop: '1px solid var(--border)', paddingTop: 8 }}>
                    <div className="row-between">
                      <code className="mono">{pref.key}</code>
                      <span className="muted mono" style={{ fontSize: 12 }}>{pref.scope}</span>
                    </div>
                    <div style={{ fontSize: 13, marginTop: 2 }}>{pref.value}</div>
                    {pref.note && <div className="muted" style={{ fontSize: 12 }}>{pref.note}</div>}
                  </div>
                ))
              )}
            </section>
          )}
        </main>
      </div>
    </div>
  );
}
