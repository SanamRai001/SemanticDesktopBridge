'use strict';
// Lock-ordered atomic JSON Owner Preferences & Versioned Markdown Skills store.
// Zero external dependencies. Uses LOCK_RANK.MEMORY_STORE + writeAtomicProtectedFile.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { LOCK_RANK, withFileLock } = require('./file-lock.cjs');
const { writeAtomicProtectedFile } = require('./hub-tokens.cjs');
const { scrubSecrets } = require('./provider-credential-store.cjs');

const PREF_SCHEMA = 'maple.preferences/1';
const SKILL_INDEX_SCHEMA = 'maple.skills-index/1';
const VALID_SCOPES = new Set(['global', 'workspace', 'repo']);
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const PREF_KEY_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/;

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
}

function defaultMemoryRoot(env = process.env) {
  const base = env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'Maple', 'memory');
}

function slugify(raw) {
  const s = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return SLUG_RE.test(s) ? s : `skill-${crypto.randomBytes(4).toString('hex')}`;
}

function normalizeList(arr, maxItems = 20, maxLen = 120) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const item of arr) {
    if (typeof item !== 'string') continue;
    const clean = scrubSecrets(item.trim()).slice(0, maxLen);
    if (clean && !out.includes(clean)) out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}

function renderSkillMarkdown(skill) {
  const fm = [
    '---',
    `slug: ${skill.slug}`,
    `title: ${JSON.stringify(skill.title)}`,
    `version: ${skill.version}`,
    `description: ${JSON.stringify(skill.description || '')}`,
    `tags: ${JSON.stringify(skill.tags || [])}`,
    `triggers: ${JSON.stringify(skill.triggers || [])}`,
    `sourceTaskId: ${JSON.stringify(skill.sourceTaskId || null)}`,
    `updatedAt: ${skill.updatedAt}`,
    '---',
    ''
  ];
  return fm.join('\n') + String(skill.body || '').trim() + '\n';
}

function createMemoryStore({
  coordinationDir = null,
  rootDir = null,
  lockTimeoutMs = 2000,
  staleLockMs = 10000
} = {}) {
  const baseDir = rootDir || (coordinationDir ? path.join(coordinationDir, 'memory') : defaultMemoryRoot());
  const prefsPath = path.join(baseDir, 'preferences.json');
  const skillsDir = path.join(baseDir, 'skills');
  const skillsHistoryDir = path.join(skillsDir, 'history');
  const skillsIndexPath = path.join(skillsDir, 'index.json');
  const lockPath = path.join(baseDir, 'memory.lock');
  const recoverLockPath = path.join(baseDir, 'memory.recover.lock');

  function ensureDirs() {
    fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(skillsDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(skillsHistoryDir, { recursive: true, mode: 0o700 });
  }

  function withMemoryLock(fn) {
    ensureDirs();
    return withFileLock({
      lockPath,
      recoverLockPath,
      rank: LOCK_RANK.MEMORY_STORE,
      lockTimeoutMs,
      staleLockMs,
      timeoutError: 'memory_store_lock_timeout'
    }, fn);
  }

  // --- Owner Preferences ---
  function readPrefsRaw() {
    if (!fs.existsSync(prefsPath)) {
      return { schema: PREF_SCHEMA, storeVersion: 0, updatedAt: null, preferences: [] };
    }
    const st = fs.lstatSync(prefsPath);
    if (!st.isFile() || st.isSymbolicLink() || st.size > 1024 * 1024) {
      throw new Error('invalid_preferences_store');
    }
    const parsed = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
    if (!isPlainObject(parsed) || parsed.schema !== PREF_SCHEMA || !Array.isArray(parsed.preferences)) {
      throw new Error('malformed_preferences_store');
    }
    return parsed;
  }

  function writePrefsLocked(store) {
    const next = {
      schema: PREF_SCHEMA,
      storeVersion: (Number.isInteger(store.storeVersion) ? store.storeVersion : 0) + 1,
      updatedAt: new Date().toISOString(),
      preferences: store.preferences.slice(0, 400)
    };
    writeAtomicProtectedFile(prefsPath, JSON.stringify(next, null, 2) + '\n');
    return next;
  }

  function listPreferences({ scope = null, repoPath = null, includeSuperseded = false } = {}) {
    const store = readPrefsRaw();
    let items = store.preferences;
    if (!includeSuperseded) {
      items = items.filter(p => !p.supersededAt && !p.forgottenAt);
    }
    if (scope && VALID_SCOPES.has(scope)) {
      items = items.filter(p => p.scope === scope);
    }
    if (typeof repoPath === 'string' && repoPath.trim()) {
      items = items.filter(p => p.repoPath === repoPath.trim());
    }
    return items;
  }

  function setPreference({ key, value, scope = 'global', repoPath = null, note = '' } = {}) {
    if (typeof key !== 'string' || !PREF_KEY_RE.test(key.trim())) {
      throw new Error('invalid_preference_key');
    }
    if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) {
      throw new Error('invalid_preference_value');
    }
    if (!VALID_SCOPES.has(scope)) {
      throw new Error('invalid_preference_scope');
    }
    const cleanKey = key.trim();
    const cleanRepoPath = scope === 'global'
      ? null
      : (typeof repoPath === 'string' && repoPath.trim() ? scrubSecrets(repoPath.trim()).slice(0, 260) : null);
    const cleanValue = typeof value === 'string'
      ? scrubSecrets(value.trim()).slice(0, 500)
      : scrubSecrets(String(value)).slice(0, 500);
    const cleanNote = typeof note === 'string' && note.trim()
      ? scrubSecrets(note.trim()).slice(0, 300)
      : null;

    return withMemoryLock(() => {
      const store = readPrefsRaw();
      const nowIso = new Date().toISOString();
      const id = `prf_${crypto.randomBytes(10).toString('hex')}`;
      const updated = store.preferences.map(item => {
        if (!item.supersededAt && !item.forgottenAt &&
            item.key === cleanKey && item.scope === scope && item.repoPath === cleanRepoPath) {
          return { ...item, supersededAt: nowIso, updatedAt: nowIso };
        }
        return item;
      });
      const record = {
        id,
        key: cleanKey,
        value: cleanValue,
        scope,
        repoPath: cleanRepoPath,
        note: cleanNote,
        createdAt: nowIso,
        updatedAt: nowIso,
        supersededAt: null
      };
      updated.unshift(record);
      writePrefsLocked({ ...store, preferences: updated });
      return Object.freeze(record);
    });
  }

  function forgetPreference(idOrKey, { scope = null } = {}) {
    if (typeof idOrKey !== 'string' || !idOrKey.trim()) {
      return { removed: false, deleted: false, count: 0 };
    }
    const target = idOrKey.trim();
    return withMemoryLock(() => {
      const store = readPrefsRaw();
      const nowIso = new Date().toISOString();
      let count = 0;
      const updated = store.preferences.map(item => {
        if (item.supersededAt || item.forgottenAt) return item;
        const matchId = item.id === target;
        const matchKey = item.key === target && (!scope || item.scope === scope);
        if (matchId || matchKey) {
          count++;
          return { ...item, forgottenAt: nowIso, supersededAt: nowIso, updatedAt: nowIso };
        }
        return item;
      });
      if (count > 0) {
        writePrefsLocked({ ...store, preferences: updated });
      }
      return { removed: count > 0, deleted: count > 0, count };
    });
  }

  function buildAgentContext({ repoPath = null, goal = '' } = {}) {
    try {
      const sections = [];
      const activePrefs = listPreferences({ includeSuperseded: false });
      const relevantPrefs = activePrefs.filter(p =>
        p.scope === 'global' ||
        (repoPath && p.repoPath && (p.repoPath === repoPath || repoPath.startsWith(p.repoPath)))
      );
      if (relevantPrefs.length > 0) {
        sections.push(
          'Owner Preferences:\n' +
          relevantPrefs.slice(0, 15).map(p => `- [${p.scope}] ${p.key}: ${p.value}`).join('\n')
        );
      }
      const allSkills = listSkills();
      if (allSkills.length > 0) {
        const lowGoal = String(goal || '').toLowerCase();
        const matching = allSkills.filter(s =>
          !lowGoal ||
          lowGoal.includes(s.slug) ||
          s.tags.some(t => lowGoal.includes(t.toLowerCase())) ||
          s.triggers.some(tr => lowGoal.includes(tr.toLowerCase()))
        ).slice(0, 5);
        const picks = matching.length > 0 ? matching : allSkills.slice(0, 3);
        sections.push(
          'Saved Skills:\n' +
          picks.map(s => `- ${s.title} (${s.slug}, v${s.version}): ${s.description || s.tags.join(', ')}`).join('\n')
        );
      }
      return sections.join('\n\n');
    } catch {
      return '';
    }
  }

  // --- Versioned Markdown Skills ---
  function readSkillIndexRaw() {
    if (!fs.existsSync(skillsIndexPath)) {
      return { schema: SKILL_INDEX_SCHEMA, storeVersion: 0, updatedAt: null, skills: [] };
    }
    const st = fs.lstatSync(skillsIndexPath);
    if (!st.isFile() || st.isSymbolicLink() || st.size > 1024 * 1024) {
      throw new Error('invalid_skills_index');
    }
    const parsed = JSON.parse(fs.readFileSync(skillsIndexPath, 'utf8'));
    if (!isPlainObject(parsed) || parsed.schema !== SKILL_INDEX_SCHEMA || !Array.isArray(parsed.skills)) {
      throw new Error('malformed_skills_index');
    }
    return parsed;
  }

  function writeSkillIndexLocked(index) {
    const next = {
      schema: SKILL_INDEX_SCHEMA,
      storeVersion: (Number.isInteger(index.storeVersion) ? index.storeVersion : 0) + 1,
      updatedAt: new Date().toISOString(),
      skills: index.skills
    };
    writeAtomicProtectedFile(skillsIndexPath, JSON.stringify(next, null, 2) + '\n');
    return next;
  }

  function listSkills({ tag = null, query = null } = {}) {
    const index = readSkillIndexRaw();
    let items = index.skills;
    if (tag) {
      const low = String(tag).toLowerCase();
      items = items.filter(s => Array.isArray(s.tags) && s.tags.some(t => t.toLowerCase() === low));
    }
    if (query) {
      const q = String(query).toLowerCase();
      items = items.filter(s =>
        s.slug.includes(q) ||
        String(s.title || '').toLowerCase().includes(q) ||
        String(s.description || '').toLowerCase().includes(q)
      );
    }
    return items;
  }

  function getSkill(slug) {
    if (typeof slug !== 'string' || !slug.trim()) return null;
    const q = slug.trim();
    const index = readSkillIndexRaw();
    const meta = index.skills.find(s => s.slug === q);
    if (!meta) return null;
    const mdPath = path.join(skillsDir, `${meta.slug}.md`);
    let raw = '';
    try {
      if (fs.existsSync(mdPath) && !fs.lstatSync(mdPath).isSymbolicLink()) {
        raw = fs.readFileSync(mdPath, 'utf8');
      }
    } catch {}
    return { ...meta, raw, filePath: mdPath };
  }

  function saveSkill(input = {}) {
    if (!isPlainObject(input)) throw new Error('invalid_skill_input');
    const title = typeof input.title === 'string' && input.title.trim()
      ? scrubSecrets(input.title.trim()).slice(0, 120)
      : (typeof input.name === 'string' && input.name.trim() ? scrubSecrets(input.name.trim()).slice(0, 120) : null);
    if (!title) throw new Error('skill_title_required');
    const body = typeof input.body === 'string' && input.body.trim()
      ? scrubSecrets(input.body.trim()).slice(0, 16000)
      : null;
    if (!body) throw new Error('skill_body_required');

    const slug = typeof input.slug === 'string' && SLUG_RE.test(input.slug.trim())
      ? input.slug.trim()
      : slugify(title);
    const description = typeof input.description === 'string' ? scrubSecrets(input.description.trim()).slice(0, 400) : '';
    const tags = normalizeList(input.tags, 12, 40);
    const triggers = normalizeList(input.triggers, 12, 120);
    const sourceTaskId = typeof input.sourceTaskId === 'string' && input.sourceTaskId.trim()
      ? input.sourceTaskId.trim().slice(0, 80)
      : null;

    return withMemoryLock(() => {
      const index = readSkillIndexRaw();
      const existingIdx = index.skills.findIndex(s => s.slug === slug);
      const existing = existingIdx >= 0 ? index.skills[existingIdx] : null;
      const nowIso = new Date().toISOString();
      const version = existing ? existing.version + 1 : 1;
      const mdPath = path.join(skillsDir, `${slug}.md`);

      if (existing && fs.existsSync(mdPath)) {
        const prevContent = fs.readFileSync(mdPath, 'utf8');
        const historyFile = path.join(skillsHistoryDir, `${slug}.v${existing.version}.md`);
        writeAtomicProtectedFile(historyFile, prevContent);
      }

      const record = {
        slug,
        title,
        description,
        version,
        tags,
        triggers,
        sourceTaskId,
        body,
        createdAt: existing ? existing.createdAt : nowIso,
        updatedAt: nowIso
      };
      const markdown = renderSkillMarkdown(record);
      writeAtomicProtectedFile(mdPath, markdown);

      const nextSkills = [...index.skills];
      if (existingIdx >= 0) nextSkills[existingIdx] = record;
      else nextSkills.unshift(record);
      writeSkillIndexLocked({ ...index, skills: nextSkills });
      return Object.freeze({ ...record, raw: markdown, filePath: mdPath });
    });
  }

  function deleteSkill(slug) {
    if (typeof slug !== 'string' || !slug.trim()) return { removed: false, deleted: false };
    const q = slug.trim();
    return withMemoryLock(() => {
      const index = readSkillIndexRaw();
      const target = index.skills.find(s => s.slug === q);
      if (!target) return { removed: false, deleted: false };
      const mdPath = path.join(skillsDir, `${target.slug}.md`);
      try { if (fs.existsSync(mdPath)) fs.unlinkSync(mdPath); } catch {}
      const nextSkills = index.skills.filter(s => s.slug !== target.slug);
      writeSkillIndexLocked({ ...index, skills: nextSkills });
      return { removed: true, deleted: true, slug: target.slug };
    });
  }

  function getSkillHistory(slug) {
    const skill = getSkill(slug);
    if (!skill) return { slug, currentVersion: null, revisions: [] };
    ensureDirs();
    const prefix = `${skill.slug}.v`;
    const revisions = [];
    for (const file of fs.readdirSync(skillsHistoryDir)) {
      if (!file.startsWith(prefix) || !file.endsWith('.md')) continue;
      const verStr = file.slice(prefix.length, -3);
      const version = Number.parseInt(verStr, 10);
      if (!Number.isInteger(version)) continue;
      const fullPath = path.join(skillsHistoryDir, file);
      const raw = fs.readFileSync(fullPath, 'utf8');
      revisions.push({ version, file, raw });
    }
    revisions.sort((a, b) => b.version - a.version);
    return Object.freeze({
      slug: skill.slug,
      currentVersion: skill.version,
      revisions
    });
  }

  function draftSkillFromTask(task, { slug = null, title = null } = {}) {
    if (!task || typeof task !== 'object') throw new Error('invalid_task_for_skill_draft');
    const resolvedTitle = (typeof title === 'string' && title.trim())
      ? title.trim()
      : (typeof task.goal === 'string' && task.goal.trim() ? task.goal.trim().slice(0, 80) : 'Verified Task Workflow');
    const resolvedSlug = (typeof slug === 'string' && SLUG_RE.test(slug.trim()))
      ? slug.trim()
      : slugify(resolvedTitle);
    const planSteps = Array.isArray(task.plan) ? task.plan : [];
    const lines = ['# ' + resolvedTitle, '', '## Steps'];
    if (planSteps.length > 0) {
      planSteps.forEach((step, idx) => {
        const tool = step?.tool || step?.action || 'step';
        const desc = step?.summary || step?.description || step?.goal || '';
        lines.push(`${idx + 1}. \`${tool}\`${desc ? ` — ${desc}` : ''}`);
      });
    } else {
      lines.push(`1. Execute goal: ${task.goal || resolvedTitle}`);
    }
    lines.push('', '## Verification', `- Source task: ${task.taskId || 'unknown'} (${task.status || 'COMPLETED'})`);
    return {
      slug: resolvedSlug,
      title: resolvedTitle,
      description: `Reusable workflow drafted from task ${task.taskId || 'completed'}.`,
      tags: ['task-draft', 'verified'],
      triggers: [resolvedTitle.toLowerCase()],
      sourceTaskId: task.taskId || null,
      body: lines.join('\n')
    };
  }

  return Object.freeze({
    rootDir: baseDir,
    prefsPath,
    skillsDir,
    listPreferences,
    setPreference,
    forgetPreference,
    buildAgentContext,
    listSkills,
    getSkill,
    saveSkill,
    deleteSkill,
    getSkillHistory,
    draftSkillFromTask
  });
}

module.exports = {
  PREF_SCHEMA,
  SKILL_INDEX_SCHEMA,
  VALID_SCOPES,
  defaultMemoryRoot,
  createMemoryStore
};
