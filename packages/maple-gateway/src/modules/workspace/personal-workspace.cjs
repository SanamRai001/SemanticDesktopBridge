'use strict';
// Phase 4 — My Maple Personal Workspace Store (F4).
// Lock-ordered atomic JSON + Markdown local persistence decoupled from Gateway execution runtime.
// Reuses Maple's existing LOCK_RANK.WORKSPACE_STORE, writeAtomicProtectedFile, scrubSecrets,
// and stemmed tokenization from Skillful's hybrid-search module.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { LOCK_RANK, withFileLock } = require('../../file-lock.cjs');
const { writeAtomicProtectedFile } = require('../../hub-tokens.cjs');
const { scrubSecrets } = require('../../provider-credential-store.cjs');
const { stemToken } = require('../skillful/hybrid-search.cjs');

const WORKSPACE_SCHEMA = 'maple.personal-workspace/1';
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const VALID_TASK_STATUSES = new Set(['todo', 'in_progress', 'done']);
const VALID_PRIORITIES = new Set(['p1', 'p2', 'p3']);
const VALID_GOAL_STATUSES = new Set(['active', 'completed', 'paused']);
const VALID_PROJECT_STATUSES = new Set(['active', 'on_hold', 'completed']);
const VALID_HABIT_CADENCES = new Set(['daily', 'weekdays', 'weekly']);
const VALID_REVIEW_PERIODS = new Set(['daily', 'weekly']);

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
}

function defaultWorkspaceRoot(env = process.env) {
  const base = env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'Maple', 'personal-workspace');
}

function cleanText(raw, maxLen = 500) {
  return scrubSecrets(String(raw ?? '').trim()).slice(0, maxLen);
}

function cleanBody(raw, maxLen = 40000) {
  return scrubSecrets(String(raw ?? '')).slice(0, maxLen);
}

function cleanTags(arr, max = 16) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const item of arr) {
    if (typeof item !== 'string') continue;
    const t = cleanText(item, 48).toLowerCase();
    if (t && !out.includes(t)) out.push(t);
    if (out.length >= max) break;
  }
  return out;
}

function slugify(raw, prefix = 'note') {
  const s = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 56);
  return SLUG_RE.test(s) ? s : `${prefix}-${crypto.randomBytes(4).toString('hex')}`;
}

function todayDateKey(nowMs = Date.now()) {
  const d = new Date(nowMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function computeHabitStreak(completedDates, nowMs = Date.now()) {
  if (!Array.isArray(completedDates) || completedDates.length === 0) return 0;
  const set = new Set(completedDates.filter(d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)));
  let streak = 0;
  let cursor = new Date(nowMs);
  // Allow streak to start either today or yesterday so unfinished today doesn't prematurely zero streak.
  if (!set.has(todayDateKey(cursor.getTime()))) {
    cursor = new Date(cursor.getTime() - 86400_000);
  }
  while (set.has(todayDateKey(cursor.getTime())) && streak < 3650) {
    streak += 1;
    cursor = new Date(cursor.getTime() - 86400_000);
  }
  return streak;
}

function emptyWorkspaceState(nowMs = Date.now()) {
  return {
    schema: WORKSPACE_SCHEMA,
    storeVersion: 0,
    updatedAt: new Date(nowMs).toISOString(),
    today: {
      dateKey: todayDateKey(nowMs),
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
    reviews: []
  };
}

function renderNoteMarkdown(note) {
  const fm = [
    '---',
    `id: ${note.id}`,
    `slug: ${note.slug}`,
    `title: ${JSON.stringify(note.title)}`,
    `folder: ${JSON.stringify(note.folder || 'general')}`,
    `projectId: ${JSON.stringify(note.projectId || null)}`,
    `tags: ${JSON.stringify(note.tags || [])}`,
    `updatedAt: ${note.updatedAt}`,
    '---',
    ''
  ];
  return fm.join('\n') + String(note.body || '').trim() + '\n';
}

function tokenizeQuery(q) {
  return String(q || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map(stemToken);
}

function scoreMatch(tokens, text) {
  if (tokens.length === 0) return 1;
  const hay = String(text || '').toLowerCase();
  const words = hay.split(/[^a-z0-9]+/).filter(Boolean).map(stemToken);
  let score = 0;
  for (const tok of tokens) {
    if (words.includes(tok)) score += 4;
    else if (words.some(w => w.startsWith(tok))) score += 2;
    else if (hay.includes(tok)) score += 1;
  }
  return score;
}

function createPersonalWorkspaceStore({
  coordinationDir = null,
  rootDir = null,
  memoryStore = null,
  receiptStore = null,
  now = () => Date.now(),
  lockTimeoutMs = 2000,
  staleLockMs = 10000
} = {}) {
  const baseDir = rootDir || (coordinationDir ? path.join(coordinationDir, 'personal-workspace') : defaultWorkspaceRoot());
  const statePath = path.join(baseDir, 'workspace.json');
  const notesDir = path.join(baseDir, 'notes');
  const lockPath = path.join(baseDir, 'workspace.lock');
  const recoverLockPath = path.join(baseDir, 'workspace.recover.lock');

  function ensureDirs() {
    fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(notesDir, { recursive: true, mode: 0o700 });
  }

  function withWorkspaceLock(fn) {
    ensureDirs();
    return withFileLock({
      lockPath,
      recoverLockPath,
      rank: LOCK_RANK.WORKSPACE_STORE,
      lockTimeoutMs,
      staleLockMs,
      timeoutError: 'workspace_store_lock_timeout'
    }, fn);
  }

  function readStateRaw() {
    if (!fs.existsSync(statePath)) {
      return emptyWorkspaceState(now());
    }
    const st = fs.lstatSync(statePath);
    if (!st.isFile() || st.isSymbolicLink() || st.size > 4 * 1024 * 1024) {
      throw new Error('invalid_workspace_store');
    }
    const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    if (!isPlainObject(parsed) || parsed.schema !== WORKSPACE_SCHEMA) {
      throw new Error('malformed_workspace_store');
    }
    return {
      ...emptyWorkspaceState(now()),
      ...parsed
    };
  }

  function writeStateLocked(state) {
    const ts = new Date(now()).toISOString();
    const next = {
      ...state,
      schema: WORKSPACE_SCHEMA,
      storeVersion: (Number.isInteger(state.storeVersion) ? state.storeVersion : 0) + 1,
      updatedAt: ts
    };
    writeAtomicProtectedFile(statePath, JSON.stringify(next, null, 2) + '\n');
    return next;
  }

  function noteFilePath(slug) {
    if (!SLUG_RE.test(slug)) throw new Error('invalid_note_slug');
    const resolved = path.resolve(notesDir, `${slug}.md`);
    if (!resolved.startsWith(path.resolve(notesDir) + path.sep)) {
      throw new Error('note_path_escape_blocked');
    }
    return resolved;
  }

  function getSnapshot() {
    const state = readStateRaw();
    const ts = now();
    const habits = (state.habits || []).map(h => ({
      ...h,
      streak: computeHabitStreak(h.completedDates || [], ts)
    }));
    const preferences = memoryStore && typeof memoryStore.listPreferences === 'function'
      ? memoryStore.listPreferences()
      : [];
    return {
      ...state,
      habits,
      personalMemory: preferences
    };
  }

  function updateToday({ intention, priorities, focusNote } = {}) {
    return withWorkspaceLock(() => {
      const state = readStateRaw();
      const dateKey = todayDateKey(now());
      const nextToday = {
        dateKey,
        intention: intention !== undefined ? cleanText(intention, 240) : (state.today?.intention || ''),
        focusNote: focusNote !== undefined ? cleanBody(focusNote, 4000) : (state.today?.focusNote || ''),
        priorities: priorities !== undefined
          ? (Array.isArray(priorities) ? priorities.slice(0, 5).map(p => ({
              id: typeof p?.id === 'string' && p.id ? p.id : `pri_${crypto.randomBytes(4).toString('hex')}`,
              text: cleanText(typeof p === 'string' ? p : p?.text, 200),
              done: Boolean(p?.done)
            })).filter(p => p.text) : [])
          : (state.today?.priorities || [])
      };
      state.today = nextToday;
      const saved = writeStateLocked(state);
      return { today: saved.today, storeVersion: saved.storeVersion };
    });
  }

  function upsertTask({ id, title, status = 'todo', priority = 'p2', dueDate = null, projectId = null, goalId = null, tags = [], notes = '' } = {}) {
    const cleanTitle = cleanText(title, 200);
    if (!cleanTitle) throw new Error('task_title_required');
    const normStatus = VALID_TASK_STATUSES.has(status) ? status : 'todo';
    const normPriority = VALID_PRIORITIES.has(priority) ? priority : 'p2';
    return withWorkspaceLock(() => {
      const state = readStateRaw();
      const ts = new Date(now()).toISOString();
      const idx = id ? state.tasks.findIndex(t => t.id === id) : -1;
      const record = {
        id: idx >= 0 ? state.tasks[idx].id : `ptask_${crypto.randomBytes(5).toString('hex')}`,
        title: cleanTitle,
        status: normStatus,
        priority: normPriority,
        dueDate: typeof dueDate === 'string' && dueDate.trim() ? cleanText(dueDate, 32) : null,
        projectId: typeof projectId === 'string' && projectId.trim() ? cleanText(projectId, 64) : null,
        goalId: typeof goalId === 'string' && goalId.trim() ? cleanText(goalId, 64) : null,
        tags: cleanTags(tags),
        notes: cleanBody(notes, 4000),
        createdAt: idx >= 0 ? state.tasks[idx].createdAt : ts,
        updatedAt: ts
      };
      if (idx >= 0) state.tasks[idx] = record;
      else state.tasks.unshift(record);
      state.tasks = state.tasks.slice(0, 500);
      const saved = writeStateLocked(state);
      return { task: record, storeVersion: saved.storeVersion };
    });
  }

  function deleteTask(id) {
    return withWorkspaceLock(() => {
      const state = readStateRaw();
      const before = state.tasks.length;
      state.tasks = state.tasks.filter(t => t.id !== id);
      if (state.tasks.length === before) return { deleted: false };
      const saved = writeStateLocked(state);
      return { deleted: true, storeVersion: saved.storeVersion };
    });
  }

  function upsertGoal({ id, title, targetDate = null, progressPct = 0, status = 'active', milestones = [], notes = '' } = {}) {
    const cleanTitle = cleanText(title, 180);
    if (!cleanTitle) throw new Error('goal_title_required');
    const normStatus = VALID_GOAL_STATUSES.has(status) ? status : 'active';
    const pct = Math.max(0, Math.min(100, Math.round(Number(progressPct) || 0)));
    return withWorkspaceLock(() => {
      const state = readStateRaw();
      const ts = new Date(now()).toISOString();
      const idx = id ? state.goals.findIndex(g => g.id === id) : -1;
      const normMilestones = Array.isArray(milestones)
        ? milestones.slice(0, 20).map(m => ({
            id: typeof m?.id === 'string' && m.id ? m.id : `ms_${crypto.randomBytes(3).toString('hex')}`,
            text: cleanText(typeof m === 'string' ? m : m?.text, 160),
            done: Boolean(m?.done)
          })).filter(m => m.text)
        : (idx >= 0 ? state.goals[idx].milestones || [] : []);
      const record = {
        id: idx >= 0 ? state.goals[idx].id : `goal_${crypto.randomBytes(5).toString('hex')}`,
        title: cleanTitle,
        targetDate: typeof targetDate === 'string' && targetDate.trim() ? cleanText(targetDate, 32) : null,
        progressPct: pct,
        status: normStatus,
        milestones: normMilestones,
        notes: cleanBody(notes, 4000),
        createdAt: idx >= 0 ? state.goals[idx].createdAt : ts,
        updatedAt: ts
      };
      if (idx >= 0) state.goals[idx] = record;
      else state.goals.unshift(record);
      state.goals = state.goals.slice(0, 120);
      const saved = writeStateLocked(state);
      return { goal: record, storeVersion: saved.storeVersion };
    });
  }

  function deleteGoal(id) {
    return withWorkspaceLock(() => {
      const state = readStateRaw();
      const before = state.goals.length;
      state.goals = state.goals.filter(g => g.id !== id);
      if (state.goals.length === before) return { deleted: false };
      const saved = writeStateLocked(state);
      return { deleted: true, storeVersion: saved.storeVersion };
    });
  }

  function upsertProject({ id, name, summary = '', status = 'active', folderPath = null, linkedSkillSlugs = [] } = {}) {
    const cleanName = cleanText(name, 140);
    if (!cleanName) throw new Error('project_name_required');
    const normStatus = VALID_PROJECT_STATUSES.has(status) ? status : 'active';
    return withWorkspaceLock(() => {
      const state = readStateRaw();
      const ts = new Date(now()).toISOString();
      const idx = id ? state.projects.findIndex(p => p.id === id) : -1;
      const record = {
        id: idx >= 0 ? state.projects[idx].id : `proj_${crypto.randomBytes(5).toString('hex')}`,
        name: cleanName,
        summary: cleanText(summary, 600),
        status: normStatus,
        folderPath: typeof folderPath === 'string' && folderPath.trim() ? cleanText(folderPath, 260) : null,
        linkedSkillSlugs: cleanTags(linkedSkillSlugs, 20),
        createdAt: idx >= 0 ? state.projects[idx].createdAt : ts,
        updatedAt: ts
      };
      if (idx >= 0) state.projects[idx] = record;
      else state.projects.unshift(record);
      state.projects = state.projects.slice(0, 120);
      const saved = writeStateLocked(state);
      return { project: record, storeVersion: saved.storeVersion };
    });
  }

  function deleteProject(id) {
    return withWorkspaceLock(() => {
      const state = readStateRaw();
      const before = state.projects.length;
      state.projects = state.projects.filter(p => p.id !== id);
      if (state.projects.length === before) return { deleted: false };
      const saved = writeStateLocked(state);
      return { deleted: true, storeVersion: saved.storeVersion };
    });
  }

  function upsertNote({ id, slug, title, body = '', folder = 'general', projectId = null, tags = [] } = {}) {
    const cleanTitle = cleanText(title, 180);
    if (!cleanTitle) throw new Error('note_title_required');
    return withWorkspaceLock(() => {
      const state = readStateRaw();
      const ts = new Date(now()).toISOString();
      const idx = id
        ? state.notes.findIndex(n => n.id === id)
        : (slug ? state.notes.findIndex(n => n.slug === slug) : -1);
      const finalSlug = idx >= 0 ? state.notes[idx].slug : slugify(slug || cleanTitle, 'note');
      const record = {
        id: idx >= 0 ? state.notes[idx].id : `note_${crypto.randomBytes(5).toString('hex')}`,
        slug: finalSlug,
        title: cleanTitle,
        folder: cleanText(folder || 'general', 60) || 'general',
        projectId: typeof projectId === 'string' && projectId.trim() ? cleanText(projectId, 64) : null,
        tags: cleanTags(tags),
        body: cleanBody(body, 40000),
        createdAt: idx >= 0 ? state.notes[idx].createdAt : ts,
        updatedAt: ts
      };
      writeAtomicProtectedFile(noteFilePath(finalSlug), renderNoteMarkdown(record));
      if (idx >= 0) state.notes[idx] = record;
      else state.notes.unshift(record);
      state.notes = state.notes.slice(0, 500);
      const saved = writeStateLocked(state);
      return { note: record, storeVersion: saved.storeVersion };
    });
  }

  function deleteNote(idOrSlug) {
    return withWorkspaceLock(() => {
      const state = readStateRaw();
      const existing = state.notes.find(n => n.id === idOrSlug || n.slug === idOrSlug);
      if (!existing) return { deleted: false };
      state.notes = state.notes.filter(n => n.id !== existing.id);
      try {
        const fp = noteFilePath(existing.slug);
        if (fs.existsSync(fp)) fs.unlinkSync(fp);
      } catch {}
      const saved = writeStateLocked(state);
      return { deleted: true, storeVersion: saved.storeVersion };
    });
  }

  function upsertLearningPlan({ id, topic, level = 'intermediate', progressPct = 0, nextMilestone = '', resources = [] } = {}) {
    const cleanTopic = cleanText(topic, 160);
    if (!cleanTopic) throw new Error('learning_topic_required');
    return withWorkspaceLock(() => {
      const state = readStateRaw();
      const ts = new Date(now()).toISOString();
      const idx = id ? state.learningPlans.findIndex(l => l.id === id) : -1;
      const record = {
        id: idx >= 0 ? state.learningPlans[idx].id : `learn_${crypto.randomBytes(5).toString('hex')}`,
        topic: cleanTopic,
        level: cleanText(level, 32) || 'intermediate',
        progressPct: Math.max(0, Math.min(100, Math.round(Number(progressPct) || 0))),
        nextMilestone: cleanText(nextMilestone, 240),
        resources: Array.isArray(resources)
          ? resources.slice(0, 20).map(r => cleanText(r, 240)).filter(Boolean)
          : [],
        createdAt: idx >= 0 ? state.learningPlans[idx].createdAt : ts,
        updatedAt: ts
      };
      if (idx >= 0) state.learningPlans[idx] = record;
      else state.learningPlans.unshift(record);
      state.learningPlans = state.learningPlans.slice(0, 100);
      const saved = writeStateLocked(state);
      return { learningPlan: record, storeVersion: saved.storeVersion };
    });
  }

  function deleteLearningPlan(id) {
    return withWorkspaceLock(() => {
      const state = readStateRaw();
      const before = state.learningPlans.length;
      state.learningPlans = state.learningPlans.filter(l => l.id !== id);
      if (state.learningPlans.length === before) return { deleted: false };
      const saved = writeStateLocked(state);
      return { deleted: true, storeVersion: saved.storeVersion };
    });
  }

  function upsertHabit({ id, name, cadence = 'daily' } = {}) {
    const cleanName = cleanText(name, 120);
    if (!cleanName) throw new Error('habit_name_required');
    const normCadence = VALID_HABIT_CADENCES.has(cadence) ? cadence : 'daily';
    return withWorkspaceLock(() => {
      const state = readStateRaw();
      const ts = now();
      const iso = new Date(ts).toISOString();
      const idx = id ? state.habits.findIndex(h => h.id === id) : -1;
      const completedDates = idx >= 0 ? (state.habits[idx].completedDates || []) : [];
      const record = {
        id: idx >= 0 ? state.habits[idx].id : `hab_${crypto.randomBytes(5).toString('hex')}`,
        name: cleanName,
        cadence: normCadence,
        completedDates,
        streak: computeHabitStreak(completedDates, ts),
        createdAt: idx >= 0 ? state.habits[idx].createdAt : iso,
        updatedAt: iso
      };
      if (idx >= 0) state.habits[idx] = record;
      else state.habits.unshift(record);
      state.habits = state.habits.slice(0, 80);
      const saved = writeStateLocked(state);
      return { habit: record, storeVersion: saved.storeVersion };
    });
  }

  function toggleHabitCheckin(id, dateKeyInput = null) {
    return withWorkspaceLock(() => {
      const state = readStateRaw();
      const ts = now();
      const key = typeof dateKeyInput === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateKeyInput)
        ? dateKeyInput
        : todayDateKey(ts);
      const idx = state.habits.findIndex(h => h.id === id);
      if (idx < 0) throw new Error('habit_not_found');
      const dates = new Set(state.habits[idx].completedDates || []);
      let checkedIn;
      if (dates.has(key)) {
        dates.delete(key);
        checkedIn = false;
      } else {
        dates.add(key);
        checkedIn = true;
      }
      const nextDates = [...dates].sort().slice(-400);
      state.habits[idx] = {
        ...state.habits[idx],
        completedDates: nextDates,
        streak: computeHabitStreak(nextDates, ts),
        updatedAt: new Date(ts).toISOString()
      };
      const saved = writeStateLocked(state);
      return { habit: state.habits[idx], checkedIn, dateKey: key, storeVersion: saved.storeVersion };
    });
  }

  function deleteHabit(id) {
    return withWorkspaceLock(() => {
      const state = readStateRaw();
      const before = state.habits.length;
      state.habits = state.habits.filter(h => h.id !== id);
      if (state.habits.length === before) return { deleted: false };
      const saved = writeStateLocked(state);
      return { deleted: true, storeVersion: saved.storeVersion };
    });
  }

  function upsertReminder({ id, title, dueAt, recurring = null, completed = false, category = 'general' } = {}) {
    const cleanTitle = cleanText(title, 180);
    if (!cleanTitle) throw new Error('reminder_title_required');
    return withWorkspaceLock(() => {
      const state = readStateRaw();
      const ts = new Date(now()).toISOString();
      const idx = id ? state.reminders.findIndex(r => r.id === id) : -1;
      const record = {
        id: idx >= 0 ? state.reminders[idx].id : `rem_${crypto.randomBytes(5).toString('hex')}`,
        title: cleanTitle,
        dueAt: typeof dueAt === 'string' && dueAt.trim() ? cleanText(dueAt, 48) : ts,
        recurring: typeof recurring === 'string' && recurring.trim() ? cleanText(recurring, 32) : null,
        completed: Boolean(completed),
        category: cleanText(category || 'general', 40) || 'general',
        createdAt: idx >= 0 ? state.reminders[idx].createdAt : ts,
        updatedAt: ts
      };
      if (idx >= 0) state.reminders[idx] = record;
      else state.reminders.unshift(record);
      state.reminders = state.reminders.slice(0, 200);
      const saved = writeStateLocked(state);
      return { reminder: record, storeVersion: saved.storeVersion };
    });
  }

  function deleteReminder(id) {
    return withWorkspaceLock(() => {
      const state = readStateRaw();
      const before = state.reminders.length;
      state.reminders = state.reminders.filter(r => r.id !== id);
      if (state.reminders.length === before) return { deleted: false };
      const saved = writeStateLocked(state);
      return { deleted: true, storeVersion: saved.storeVersion };
    });
  }

  function saveReview({ id, period = 'daily', dateKey = null, wins = '', blockers = '', nextFocus = '' } = {}) {
    const normPeriod = VALID_REVIEW_PERIODS.has(period) ? period : 'daily';
    return withWorkspaceLock(() => {
      const state = readStateRaw();
      const ts = now();
      const iso = new Date(ts).toISOString();
      const finalDateKey = typeof dateKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateKey)
        ? dateKey
        : todayDateKey(ts);
      const idx = id ? state.reviews.findIndex(r => r.id === id) : -1;
      const summary = generateDailySummaryFromState(state, ts);
      const record = {
        id: idx >= 0 ? state.reviews[idx].id : `rev_${crypto.randomBytes(5).toString('hex')}`,
        period: normPeriod,
        dateKey: finalDateKey,
        wins: cleanBody(wins, 4000),
        blockers: cleanBody(blockers, 4000),
        nextFocus: cleanBody(nextFocus, 4000),
        generatedSummary: summary.headline,
        createdAt: idx >= 0 ? state.reviews[idx].createdAt : iso,
        updatedAt: iso
      };
      if (idx >= 0) state.reviews[idx] = record;
      else state.reviews.unshift(record);
      state.reviews = state.reviews.slice(0, 120);
      const saved = writeStateLocked(state);
      return { review: record, storeVersion: saved.storeVersion };
    });
  }

  function generateDailySummaryFromState(state, ts = now()) {
    const key = todayDateKey(ts);
    const openTasks = (state.tasks || []).filter(t => t.status !== 'done');
    const p1Tasks = openTasks.filter(t => t.priority === 'p1');
    const doneTasks = (state.tasks || []).filter(t => t.status === 'done');
    const pendingReminders = (state.reminders || []).filter(r => !r.completed);
    const checkedHabitsToday = (state.habits || []).filter(h => (h.completedDates || []).includes(key));
    const activeGoals = (state.goals || []).filter(g => g.status === 'active');
    const recentReceipts = receiptStore && typeof receiptStore.listReceipts === 'function'
      ? receiptStore.listReceipts({ limit: 5 })
      : [];

    const bullets = [];
    if (state.today?.intention) bullets.push(`Today's intention: ${state.today.intention}`);
    bullets.push(`Open tasks: ${openTasks.length} (${p1Tasks.length} high-priority) · Completed: ${doneTasks.length}`);
    bullets.push(`Habits checked in today: ${checkedHabitsToday.length}/${(state.habits || []).length}`);
    if (pendingReminders.length > 0) {
      bullets.push(`Upcoming reminders: ${pendingReminders.slice(0, 3).map(r => r.title).join(', ')}`);
    }
    if (activeGoals.length > 0) {
      const avg = Math.round(activeGoals.reduce((acc, g) => acc + (Number(g.progressPct) || 0), 0) / activeGoals.length);
      bullets.push(`Active goals: ${activeGoals.length} (average progress ${avg}%)`);
    }
    if (recentReceipts.length > 0) {
      bullets.push(`Recent Maple Gateway receipts: ${recentReceipts.length} recorded`);
    }

    return {
      dateKey: key,
      generatedAt: new Date(ts).toISOString(),
      headline: `${openTasks.length} open task(s), ${checkedHabitsToday.length}/${(state.habits || []).length} habit(s) complete, ${pendingReminders.length} reminder(s) active`,
      counts: {
        openTasks: openTasks.length,
        p1Tasks: p1Tasks.length,
        doneTasks: doneTasks.length,
        activeProjects: (state.projects || []).filter(p => p.status === 'active').length,
        activeGoals: activeGoals.length,
        notes: (state.notes || []).length,
        habitsCheckedToday: checkedHabitsToday.length,
        totalHabits: (state.habits || []).length,
        pendingReminders: pendingReminders.length
      },
      bullets
    };
  }

  function generateDailySummary() {
    const state = readStateRaw();
    return generateDailySummaryFromState(state, now());
  }

  function searchWorkspace(query, { limit = 25 } = {}) {
    const state = readStateRaw();
    const tokens = tokenizeQuery(query);
    const hits = [];

    const pushIfMatched = (kind, id, title, subtitle, text) => {
      const score = scoreMatch(tokens, `${title} ${subtitle} ${text}`);
      if (score > 0) {
        hits.push({ kind, id, title, subtitle, score });
      }
    };

    for (const t of state.tasks || []) pushIfMatched('task', t.id, t.title, `${t.priority.toUpperCase()} · ${t.status}`, `${t.notes} ${(t.tags || []).join(' ')}`);
    for (const g of state.goals || []) pushIfMatched('goal', g.id, g.title, `${g.progressPct}% · ${g.status}`, g.notes);
    for (const p of state.projects || []) pushIfMatched('project', p.id, p.name, p.status, p.summary);
    for (const n of state.notes || []) pushIfMatched('note', n.id, n.title, `${n.folder} · ${n.slug}`, `${n.body} ${(n.tags || []).join(' ')}`);
    for (const l of state.learningPlans || []) pushIfMatched('learning', l.id, l.topic, `${l.level} · ${l.progressPct}%`, l.nextMilestone);
    for (const h of state.habits || []) pushIfMatched('habit', h.id, h.name, h.cadence, '');
    for (const r of state.reminders || []) pushIfMatched('reminder', r.id, r.title, `${r.category} · ${r.dueAt}`, '');

    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, Math.max(1, Math.min(100, Number(limit) || 25)));
  }

  // Merge an offline snapshot into the local atomic file store by newest updatedAt per entity ID.
  function syncFromOfflineSnapshot(incoming) {
    if (!isPlainObject(incoming)) throw new Error('invalid_sync_snapshot');
    return withWorkspaceLock(() => {
      const state = readStateRaw();

      function mergeById(existingList, incomingList, maxLen) {
        const map = new Map();
        for (const item of existingList || []) {
          if (item && typeof item.id === 'string') map.set(item.id, item);
        }
        for (const item of Array.isArray(incomingList) ? incomingList : []) {
          if (!item || typeof item.id !== 'string') continue;
          const prev = map.get(item.id);
          const prevTime = prev?.updatedAt ? Date.parse(prev.updatedAt) : 0;
          const nextTime = item.updatedAt ? Date.parse(item.updatedAt) : 0;
          if (!prev || nextTime >= prevTime) {
            map.set(item.id, item);
          }
        }
        return [...map.values()]
          .sort((a, b) => (Date.parse(b.updatedAt || 0) || 0) - (Date.parse(a.updatedAt || 0) || 0))
          .slice(0, maxLen);
      }

      if (isPlainObject(incoming.today)) {
        const incIntent = cleanText(incoming.today.intention || '', 240);
        const incFocus = cleanBody(incoming.today.focusNote || '', 4000);
        if (incIntent && !state.today.intention) state.today.intention = incIntent;
        if (incFocus && !state.today.focusNote) state.today.focusNote = incFocus;
        if (Array.isArray(incoming.today.priorities) && incoming.today.priorities.length > 0 && state.today.priorities.length === 0) {
          state.today.priorities = incoming.today.priorities.slice(0, 5);
        }
      }

      state.tasks = mergeById(state.tasks, incoming.tasks, 500);
      state.goals = mergeById(state.goals, incoming.goals, 120);
      state.projects = mergeById(state.projects, incoming.projects, 120);
      state.notes = mergeById(state.notes, incoming.notes, 500);
      state.learningPlans = mergeById(state.learningPlans, incoming.learningPlans, 100);
      state.habits = mergeById(state.habits, incoming.habits, 80);
      state.reminders = mergeById(state.reminders, incoming.reminders, 200);
      state.reviews = mergeById(state.reviews, incoming.reviews, 120);

      for (const note of state.notes) {
        if (note && SLUG_RE.test(note.slug || '')) {
          writeAtomicProtectedFile(noteFilePath(note.slug), renderNoteMarkdown(note));
        }
      }

      const saved = writeStateLocked(state);
      return {
        synced: true,
        storeVersion: saved.storeVersion,
        snapshot: getSnapshot()
      };
    });
  }

  return {
    baseDir,
    getSnapshot,
    updateToday,
    upsertTask,
    deleteTask,
    upsertGoal,
    deleteGoal,
    upsertProject,
    deleteProject,
    upsertNote,
    deleteNote,
    upsertLearningPlan,
    deleteLearningPlan,
    upsertHabit,
    toggleHabitCheckin,
    deleteHabit,
    upsertReminder,
    deleteReminder,
    saveReview,
    generateDailySummary,
    searchWorkspace,
    syncFromOfflineSnapshot
  };
}

module.exports = {
  WORKSPACE_SCHEMA,
  computeHabitStreak,
  todayDateKey,
  createPersonalWorkspaceStore
};
