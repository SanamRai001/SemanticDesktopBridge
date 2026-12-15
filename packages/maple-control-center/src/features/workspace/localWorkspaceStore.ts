// Offline-first local browser mirror for My Maple Personal Workspace (F4).
// Operates cleanly even when the Windows execution Gateway is stopped or unauthenticated,
// and syncs bidirectionally with /api/v1/workspace/sync when connected.
import type {
  PersonalWorkspaceSnapshot,
  WorkspaceDailySummary,
  WorkspaceSearchHit
} from '../../api';

const STORAGE_KEY = 'maple_my_maple_workspace_v1';

export function todayKey(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function createEmptyWorkspace(): PersonalWorkspaceSnapshot {
  const iso = new Date().toISOString();
  return {
    schema: 'maple.personal-workspace/1',
    storeVersion: 0,
    updatedAt: iso,
    today: {
      dateKey: todayKey(),
      intention: '',
      priorities: [],
      focusNote: ''
    },
    tasks: [],
    goals: [],
    projects: [],
    notes: [],
    learningPlans: [],
    habits: [],
    reminders: [],
    reviews: [],
    personalMemory: []
  };
}

export function loadLocalWorkspace(): PersonalWorkspaceSnapshot {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return createEmptyWorkspace();
    const parsed = JSON.parse(raw) as Partial<PersonalWorkspaceSnapshot>;
    return {
      ...createEmptyWorkspace(),
      ...parsed,
      today: {
        ...createEmptyWorkspace().today,
        ...(parsed.today || {})
      }
    };
  } catch {
    return createEmptyWorkspace();
  }
}

export function saveLocalWorkspace(snapshot: PersonalWorkspaceSnapshot): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({
      ...snapshot,
      updatedAt: new Date().toISOString()
    }));
  } catch {}
}

export function computeLocalStreak(completedDates: string[]): number {
  const set = new Set(completedDates);
  let streak = 0;
  let cursor = new Date();
  const fmt = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  if (!set.has(fmt(cursor))) {
    cursor = new Date(cursor.getTime() - 86400_000);
  }
  while (set.has(fmt(cursor)) && streak < 3650) {
    streak += 1;
    cursor = new Date(cursor.getTime() - 86400_000);
  }
  return streak;
}

export function computeLocalSummary(ws: PersonalWorkspaceSnapshot): WorkspaceDailySummary {
  const key = todayKey();
  const openTasks = ws.tasks.filter(t => t.status !== 'done');
  const p1Tasks = openTasks.filter(t => t.priority === 'p1');
  const doneTasks = ws.tasks.filter(t => t.status === 'done');
  const pendingReminders = ws.reminders.filter(r => !r.completed);
  const checkedHabitsToday = ws.habits.filter(h => (h.completedDates || []).includes(key));
  const activeGoals = ws.goals.filter(g => g.status === 'active');

  const bullets: string[] = [];
  if (ws.today.intention) bullets.push(`Today's intention: ${ws.today.intention}`);
  bullets.push(`Open tasks: ${openTasks.length} (${p1Tasks.length} high-priority) · Completed: ${doneTasks.length}`);
  bullets.push(`Habits checked in today: ${checkedHabitsToday.length}/${ws.habits.length}`);
  if (pendingReminders.length > 0) {
    bullets.push(`Upcoming reminders: ${pendingReminders.slice(0, 3).map(r => r.title).join(', ')}`);
  }
  if (activeGoals.length > 0) {
    const avg = Math.round(activeGoals.reduce((acc, g) => acc + (g.progressPct || 0), 0) / activeGoals.length);
    bullets.push(`Active goals: ${activeGoals.length} (average progress ${avg}%)`);
  }

  return {
    dateKey: key,
    generatedAt: new Date().toISOString(),
    headline: `${openTasks.length} open task(s), ${checkedHabitsToday.length}/${ws.habits.length} habit(s) complete, ${pendingReminders.length} reminder(s) active`,
    counts: {
      openTasks: openTasks.length,
      p1Tasks: p1Tasks.length,
      doneTasks: doneTasks.length,
      activeProjects: ws.projects.filter(p => p.status === 'active').length,
      activeGoals: activeGoals.length,
      notes: ws.notes.length,
      habitsCheckedToday: checkedHabitsToday.length,
      totalHabits: ws.habits.length,
      pendingReminders: pendingReminders.length
    },
    bullets
  };
}

export function searchLocalWorkspace(ws: PersonalWorkspaceSnapshot, query: string): WorkspaceSearchHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const hits: WorkspaceSearchHit[] = [];
  const check = (kind: string, id: string, title: string, subtitle: string, body: string) => {
    const hay = `${title} ${subtitle} ${body}`.toLowerCase();
    if (hay.includes(q)) {
      hits.push({ kind, id, title, subtitle, score: title.toLowerCase().includes(q) ? 5 : 2 });
    }
  };
  for (const t of ws.tasks) check('task', t.id, t.title, `${t.priority.toUpperCase()} · ${t.status}`, t.notes);
  for (const g of ws.goals) check('goal', g.id, g.title, `${g.progressPct}% · ${g.status}`, g.notes);
  for (const p of ws.projects) check('project', p.id, p.name, p.status, p.summary);
  for (const n of ws.notes) check('note', n.id, n.title, `${n.folder} · ${n.slug}`, n.body);
  for (const l of ws.learningPlans) check('learning', l.id, l.topic, `${l.level} · ${l.progressPct}%`, l.nextMilestone);
  for (const h of ws.habits) check('habit', h.id, h.name, h.cadence, '');
  for (const r of ws.reminders) check('reminder', r.id, r.title, `${r.category} · ${r.dueAt}`, '');
  return hits.sort((a, b) => b.score - a.score).slice(0, 25);
}

export function makeLocalId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}
