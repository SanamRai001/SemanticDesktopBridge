'use strict';
// Native Skillful Catalog Store for Maple Gateway.
// Lock-ordered atomic JSON + SHA-256 content-addressed blobs for:
// - Hierarchical Folders
// - Versioned multi-file Skills (SKILL.md + supporting files, diff, rollback, archive)
// - Versioned Subagents (SUBAGENT.md + tool whitelists + permission diffs + linked skills)
// - Backup Export / Import (JSON bundle)
// Zero external database dependencies. Uses LOCK_RANK.CATALOG_STORE.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { LOCK_RANK, withFileLock } = require('../../file-lock.cjs');
const { writeAtomicProtectedFile } = require('../../hub-tokens.cjs');
const { scrubSecrets } = require('../../provider-credential-store.cjs');

const CATALOG_SCHEMA = 'maple.skillful-catalog/1';
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_SUPPORTING_FILES = 32;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_VERSIONS_PER_ITEM = 50;

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
}

function defaultCatalogRoot(env = process.env) {
  const base = env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'Maple', 'skillful-catalog');
}

function sha256Hex(bufOrStr) {
  return crypto.createHash('sha256').update(bufOrStr).digest('hex');
}

function slugify(raw, prefix = 'item') {
  const clean = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return SLUG_RE.test(clean) ? clean : `${prefix}-${crypto.randomBytes(4).toString('hex')}`;
}

function normalizeStringList(arr, maxItems = 30, maxLen = 120) {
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

function validateRelativeFilePath(relPath) {
  if (typeof relPath !== 'string') throw new Error('invalid_supporting_file_path');
  const norm = relPath.replace(/\\/g, '/').trim();
  if (!norm || norm.length > 180 || norm.startsWith('/') || norm.includes('\0')) {
    throw new Error('invalid_supporting_file_path');
  }
  const parts = norm.split('/');
  for (const p of parts) {
    if (!p || p === '.' || p === '..' || /[\u0000-\u001f]/.test(p)) {
      throw new Error('invalid_supporting_file_path');
    }
  }
  return parts.join('/');
}

function computeLineDiff(fromText = '', toText = '') {
  const a = String(fromText || '').split(/\r?\n/);
  const b = String(toText || '').split(/\r?\n/);
  const maxLines = Math.max(a.length, b.length);
  const hunks = [];
  let added = 0;
  let removed = 0;
  for (let i = 0; i < maxLines; i++) {
    const left = i < a.length ? a[i] : null;
    const right = i < b.length ? b[i] : null;
    if (left === right) {
      hunks.push({ type: 'context', line: i + 1, text: left ?? '' });
    } else {
      if (left !== null) {
        removed++;
        hunks.push({ type: 'remove', line: i + 1, text: left });
      }
      if (right !== null) {
        added++;
        hunks.push({ type: 'add', line: i + 1, text: right });
      }
    }
  }
  return { added, removed, hunks };
}

function computePermissionDiff(prevTools = [], nextTools = []) {
  const prevSet = new Set(Array.isArray(prevTools) ? prevTools : []);
  const nextSet = new Set(Array.isArray(nextTools) ? nextTools : []);
  const added = [...nextSet].filter(t => !prevSet.has(t)).sort();
  const removed = [...prevSet].filter(t => !nextSet.has(t)).sort();
  return {
    added,
    removed,
    privilegeExpanded: added.length > 0
  };
}

function renderSkillMarkdown(skill, body) {
  const lines = [
    '---',
    `slug: ${skill.slug}`,
    `title: ${JSON.stringify(skill.title)}`,
    `description: ${JSON.stringify(skill.description || '')}`,
    `folderId: ${JSON.stringify(skill.folderId || null)}`,
    `version: ${skill.currentVersion}`,
    `tags: ${JSON.stringify(skill.tags || [])}`,
    `triggers: ${JSON.stringify(skill.triggers || [])}`,
    `updatedAt: ${skill.updatedAt}`,
    '---',
    ''
  ];
  return lines.join('\n') + String(body || '').trim() + '\n';
}

function renderSubagentMarkdown(agent, instructions) {
  const lines = [
    '---',
    `slug: ${agent.slug}`,
    `name: ${JSON.stringify(agent.name)}`,
    `description: ${JSON.stringify(agent.description || '')}`,
    `folderId: ${JSON.stringify(agent.folderId || null)}`,
    `model: ${JSON.stringify(agent.model || 'auto')}`,
    `allowedTools: ${JSON.stringify(agent.allowedTools || [])}`,
    `linkedSkillSlugs: ${JSON.stringify(agent.linkedSkillSlugs || [])}`,
    `version: ${agent.currentVersion}`,
    `updatedAt: ${agent.updatedAt}`,
    '---',
    ''
  ];
  return lines.join('\n') + String(instructions || '').trim() + '\n';
}

function createEmptyState() {
  return {
    schema: CATALOG_SCHEMA,
    storeVersion: 0,
    updatedAt: null,
    folders: [],
    skills: [],
    subagents: []
  };
}

function createSkillfulCatalogStore({
  coordinationDir = null,
  rootDir = null,
  lockTimeoutMs = 2000,
  staleLockMs = 10000
} = {}) {
  const baseDir = rootDir || (coordinationDir ? path.join(coordinationDir, 'skillful-catalog') : defaultCatalogRoot());
  const indexPath = path.join(baseDir, 'catalog.json');
  const blobsDir = path.join(baseDir, 'blobs');
  const lockPath = path.join(baseDir, 'catalog.lock');
  const recoverLockPath = path.join(baseDir, 'catalog.recover.lock');

  function ensureDirs() {
    fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(blobsDir, { recursive: true, mode: 0o700 });
  }

  function withCatalogLock(fn) {
    ensureDirs();
    return withFileLock({
      lockPath,
      recoverLockPath,
      rank: LOCK_RANK.CATALOG_STORE,
      lockTimeoutMs,
      staleLockMs,
      timeoutError: 'catalog_store_lock_timeout'
    }, fn);
  }

  function readStateRaw() {
    if (!fs.existsSync(indexPath)) return createEmptyState();
    const st = fs.lstatSync(indexPath);
    if (!st.isFile() || st.isSymbolicLink() || st.size > 16 * 1024 * 1024) {
      throw new Error('invalid_catalog_store');
    }
    const parsed = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    if (!isPlainObject(parsed) || parsed.schema !== CATALOG_SCHEMA) {
      throw new Error('malformed_catalog_store');
    }
    return {
      schema: CATALOG_SCHEMA,
      storeVersion: Number.isInteger(parsed.storeVersion) ? parsed.storeVersion : 0,
      updatedAt: parsed.updatedAt || null,
      folders: Array.isArray(parsed.folders) ? parsed.folders : [],
      skills: Array.isArray(parsed.skills) ? parsed.skills : [],
      subagents: Array.isArray(parsed.subagents) ? parsed.subagents : []
    };
  }

  function writeStateLocked(state) {
    const next = {
      schema: CATALOG_SCHEMA,
      storeVersion: (Number.isInteger(state.storeVersion) ? state.storeVersion : 0) + 1,
      updatedAt: new Date().toISOString(),
      folders: state.folders,
      skills: state.skills,
      subagents: state.subagents
    };
    writeAtomicProtectedFile(indexPath, JSON.stringify(next, null, 2));
    return next;
  }

  function writeBlob(content) {
    const text = String(content ?? '');
    const buf = Buffer.from(text, 'utf8');
    if (buf.length > MAX_FILE_BYTES) {
      throw new Error('supporting_file_too_large');
    }
    const hash = sha256Hex(buf);
    const blobPath = path.join(blobsDir, hash);
    if (!fs.existsSync(blobPath)) {
      writeAtomicProtectedFile(blobPath, text);
    }
    return { sha256: hash, size: buf.length };
  }

  function readBlob(hash) {
    if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) return '';
    const resolved = path.resolve(blobsDir, hash);
    if (!resolved.startsWith(path.resolve(blobsDir) + path.sep)) return '';
    if (!fs.existsSync(resolved)) return '';
    return fs.readFileSync(resolved, 'utf8');
  }

  function storeSupportingFiles(filesObj) {
    if (!filesObj || typeof filesObj !== 'object') return {};
    const entries = Object.entries(filesObj);
    if (entries.length > MAX_SUPPORTING_FILES) {
      throw new Error('too_many_supporting_files');
    }
    const stored = {};
    for (const [rawRel, rawVal] of entries) {
      const rel = validateRelativeFilePath(rawRel);
      const content = typeof rawVal === 'string'
        ? rawVal
        : (rawVal && typeof rawVal.content === 'string' ? rawVal.content : '');
      const meta = writeBlob(content);
      stored[rel] = {
        sha256: meta.sha256,
        size: meta.size,
        mime: rel.endsWith('.json') ? 'application/json' : (rel.endsWith('.md') ? 'text/markdown' : 'text/plain')
      };
    }
    return stored;
  }

  function hydrateFiles(filesMap) {
    const out = {};
    if (!filesMap || typeof filesMap !== 'object') return out;
    for (const [rel, meta] of Object.entries(filesMap)) {
      out[rel] = {
        ...meta,
        content: readBlob(meta.sha256)
      };
    }
    return out;
  }

  // --- Folders ---
  function listFolders() {
    ensureDirs();
    const state = readStateRaw();
    return state.folders.map(f => ({ ...f }));
  }

  function upsertFolder({ id = null, slug = null, name, parentId = null, description = '' } = {}) {
    if (typeof name !== 'string' || !name.trim()) throw new Error('folder_name_required');
    const cleanName = scrubSecrets(name.trim()).slice(0, 80);
    const cleanDesc = scrubSecrets(String(description || '').trim()).slice(0, 300);
    const now = new Date().toISOString();

    return withCatalogLock(() => {
      const state = readStateRaw();
      if (parentId !== null && parentId !== undefined && parentId !== '') {
        const parent = state.folders.find(f => f.id === parentId || f.slug === parentId);
        if (!parent) throw new Error('parent_folder_not_found');
        parentId = parent.id;
      } else {
        parentId = null;
      }

      const existingIdx = id
        ? state.folders.findIndex(f => f.id === id)
        : (slug ? state.folders.findIndex(f => f.slug === slugify(slug, 'folder')) : -1);

      if (existingIdx >= 0) {
        const existing = state.folders[existingIdx];
        if (parentId && parentId === existing.id) throw new Error('folder_cycle_not_allowed');
        // Cycle detection walking upward
        let cursor = parentId;
        while (cursor) {
          if (cursor === existing.id) throw new Error('folder_cycle_not_allowed');
          const p = state.folders.find(f => f.id === cursor);
          cursor = p ? p.parentId : null;
        }
        const updated = {
          ...existing,
          name: cleanName,
          slug: slug ? slugify(slug, 'folder') : existing.slug,
          parentId,
          description: cleanDesc,
          updatedAt: now
        };
        state.folders[existingIdx] = updated;
        writeStateLocked(state);
        return { ...updated };
      }

      const folderSlug = slugify(slug || cleanName, 'folder');
      if (state.folders.some(f => f.slug === folderSlug)) {
        throw new Error('folder_slug_already_exists');
      }
      const created = {
        id: `fld_${crypto.randomBytes(6).toString('hex')}`,
        slug: folderSlug,
        name: cleanName,
        parentId,
        description: cleanDesc,
        createdAt: now,
        updatedAt: now
      };
      state.folders.push(created);
      writeStateLocked(state);
      return { ...created };
    });
  }

  function deleteFolder(idOrSlug) {
    return withCatalogLock(() => {
      const state = readStateRaw();
      const idx = state.folders.findIndex(f => f.id === idOrSlug || f.slug === idOrSlug);
      if (idx < 0) return { deleted: false };
      const removed = state.folders[idx];
      state.folders.splice(idx, 1);
      // Reparent child folders and unlink items cleanly
      for (const f of state.folders) {
        if (f.parentId === removed.id) f.parentId = removed.parentId || null;
      }
      for (const s of state.skills) {
        if (s.folderId === removed.id) s.folderId = null;
      }
      for (const a of state.subagents) {
        if (a.folderId === removed.id) a.folderId = null;
      }
      writeStateLocked(state);
      return { deleted: true, id: removed.id, slug: removed.slug };
    });
  }

  // --- Skills ---
  function listSkills({ folderId = null, includeArchived = false } = {}) {
    ensureDirs();
    const state = readStateRaw();
    return state.skills
      .filter(s => (includeArchived ? true : !s.archived))
      .filter(s => (folderId ? s.folderId === folderId : true))
      .map(s => {
        const latest = s.versions[s.versions.length - 1];
        return {
          id: s.id,
          slug: s.slug,
          title: s.title,
          description: s.description,
          folderId: s.folderId,
          tags: s.tags,
          triggers: s.triggers,
          archived: Boolean(s.archived),
          currentVersion: s.currentVersion,
          versionCount: s.versions.length,
          supportingFileCount: latest ? Object.keys(latest.files || {}).length : 0,
          createdAt: s.createdAt,
          updatedAt: s.updatedAt
        };
      });
  }

  function getSkill(slugOrId, { version = null, includeFiles = true } = {}) {
    ensureDirs();
    const state = readStateRaw();
    const item = state.skills.find(s => s.slug === slugOrId || s.id === slugOrId);
    if (!item) return null;
    const ver = Number.isInteger(version)
      ? item.versions.find(v => v.version === version)
      : item.versions[item.versions.length - 1];
    if (!ver) return null;
    const body = readBlob(ver.bodySha256);
    const skillMd = readBlob(ver.markdownSha256);
    return {
      id: item.id,
      slug: item.slug,
      title: item.title,
      description: item.description,
      folderId: item.folderId,
      tags: item.tags,
      triggers: item.triggers,
      archived: Boolean(item.archived),
      currentVersion: item.currentVersion,
      version: ver.version,
      body,
      skillMd,
      files: includeFiles ? hydrateFiles(ver.files) : ver.files,
      changeNote: ver.changeNote || '',
      versions: item.versions.map(v => ({
        version: v.version,
        createdAt: v.createdAt,
        changeNote: v.changeNote || '',
        fileCount: Object.keys(v.files || {}).length
      })),
      createdAt: item.createdAt,
      updatedAt: item.updatedAt
    };
  }

  function upsertSkill({
    slug = null,
    title,
    description = '',
    folderId = null,
    tags = [],
    triggers = [],
    body = '',
    files = null,
    changeNote = ''
  } = {}) {
    if (typeof title !== 'string' || !title.trim()) throw new Error('skill_title_required');
    if (typeof body !== 'string' || !body.trim()) throw new Error('skill_body_required');
    const cleanSlug = slug ? slugify(slug, 'skill') : slugify(title, 'skill');
    const cleanTitle = scrubSecrets(title.trim()).slice(0, 140);
    const cleanDesc = scrubSecrets(String(description || '').trim()).slice(0, 400);
    const cleanTags = normalizeStringList(tags, 24, 48);
    const cleanTriggers = normalizeStringList(triggers, 20, 120);
    const cleanNote = scrubSecrets(String(changeNote || '').trim()).slice(0, 200);
    const now = new Date().toISOString();

    return withCatalogLock(() => {
      const state = readStateRaw();
      let resolvedFolderId = null;
      if (folderId) {
        const foundFolder = state.folders.find(f => f.id === folderId || f.slug === folderId);
        if (!foundFolder) throw new Error('folder_not_found');
        resolvedFolderId = foundFolder.id;
      }

      const idx = state.skills.findIndex(s => s.slug === cleanSlug);
      const existing = idx >= 0 ? state.skills[idx] : null;
      const nextVersion = existing ? existing.currentVersion + 1 : 1;
      const prevLatest = existing ? existing.versions[existing.versions.length - 1] : null;
      const nextFiles = files !== null ? storeSupportingFiles(files) : (prevLatest ? { ...prevLatest.files } : {});

      const recordMeta = {
        id: existing ? existing.id : `skl_${crypto.randomBytes(6).toString('hex')}`,
        slug: cleanSlug,
        title: cleanTitle,
        description: cleanDesc,
        folderId: resolvedFolderId,
        tags: cleanTags,
        triggers: cleanTriggers,
        archived: existing ? Boolean(existing.archived) : false,
        currentVersion: nextVersion,
        createdAt: existing ? existing.createdAt : now,
        updatedAt: now
      };

      const bodyBlob = writeBlob(body.trim());
      const mdText = renderSkillMarkdown(recordMeta, body.trim());
      const mdBlob = writeBlob(mdText);

      const versionEntry = {
        version: nextVersion,
        createdAt: now,
        changeNote: cleanNote || (existing ? `Updated to v${nextVersion}` : 'Initial version'),
        bodySha256: bodyBlob.sha256,
        markdownSha256: mdBlob.sha256,
        files: nextFiles
      };

      const versions = existing
        ? [...existing.versions, versionEntry].slice(-MAX_VERSIONS_PER_ITEM)
        : [versionEntry];

      const fullRecord = { ...recordMeta, versions };
      if (idx >= 0) {
        state.skills[idx] = fullRecord;
      } else {
        state.skills.push(fullRecord);
      }
      writeStateLocked(state);
      return getSkill(cleanSlug);
    });
  }

  function diffSkillVersions(slug, fromVersion, toVersion) {
    const a = getSkill(slug, { version: Number(fromVersion), includeFiles: false });
    const b = getSkill(slug, { version: Number(toVersion), includeFiles: false });
    if (!a || !b) throw new Error('skill_version_not_found');
    return {
      slug: a.slug,
      fromVersion: a.version,
      toVersion: b.version,
      diff: computeLineDiff(a.body, b.body),
      filesAdded: Object.keys(b.files || {}).filter(k => !Object.hasOwn(a.files || {}, k)),
      filesRemoved: Object.keys(a.files || {}).filter(k => !Object.hasOwn(b.files || {}, k))
    };
  }

  function rollbackSkill(slug, targetVersion) {
    const target = getSkill(slug, { version: Number(targetVersion), includeFiles: true });
    if (!target) throw new Error('skill_version_not_found');
    const filesObj = {};
    for (const [k, v] of Object.entries(target.files || {})) {
      filesObj[k] = v.content;
    }
    return upsertSkill({
      slug: target.slug,
      title: target.title,
      description: target.description,
      folderId: target.folderId,
      tags: target.tags,
      triggers: target.triggers,
      body: target.body,
      files: filesObj,
      changeNote: `Rollback to v${target.version}`
    });
  }

  function archiveSkill(slug, archived = true) {
    return withCatalogLock(() => {
      const state = readStateRaw();
      const item = state.skills.find(s => s.slug === slug || s.id === slug);
      if (!item) throw new Error('skill_not_found');
      item.archived = Boolean(archived);
      item.updatedAt = new Date().toISOString();
      writeStateLocked(state);
      return { slug: item.slug, archived: item.archived };
    });
  }

  function deleteSkill(slug) {
    return withCatalogLock(() => {
      const state = readStateRaw();
      const idx = state.skills.findIndex(s => s.slug === slug || s.id === slug);
      if (idx < 0) return { deleted: false };
      const [removed] = state.skills.splice(idx, 1);
      writeStateLocked(state);
      return { deleted: true, slug: removed.slug };
    });
  }

  // --- Subagents ---
  function listSubagents({ folderId = null, includeArchived = false } = {}) {
    ensureDirs();
    const state = readStateRaw();
    return state.subagents
      .filter(a => (includeArchived ? true : !a.archived))
      .filter(a => (folderId ? a.folderId === folderId : true))
      .map(a => ({
        id: a.id,
        slug: a.slug,
        name: a.name,
        description: a.description,
        folderId: a.folderId,
        model: a.model,
        allowedTools: a.allowedTools,
        linkedSkillSlugs: a.linkedSkillSlugs,
        archived: Boolean(a.archived),
        currentVersion: a.currentVersion,
        versionCount: a.versions.length,
        createdAt: a.createdAt,
        updatedAt: a.updatedAt
      }));
  }

  function getSubagent(slugOrId, { version = null } = {}) {
    ensureDirs();
    const state = readStateRaw();
    const item = state.subagents.find(a => a.slug === slugOrId || a.id === slugOrId);
    if (!item) return null;
    const ver = Number.isInteger(version)
      ? item.versions.find(v => v.version === version)
      : item.versions[item.versions.length - 1];
    if (!ver) return null;
    return {
      id: item.id,
      slug: item.slug,
      name: item.name,
      description: item.description,
      folderId: item.folderId,
      model: ver.model || item.model,
      allowedTools: ver.allowedTools || item.allowedTools,
      linkedSkillSlugs: ver.linkedSkillSlugs || item.linkedSkillSlugs,
      archived: Boolean(item.archived),
      currentVersion: item.currentVersion,
      version: ver.version,
      instructions: readBlob(ver.instructionsSha256),
      subagentMd: readBlob(ver.markdownSha256),
      permissionDiff: ver.permissionDiff || { added: [], removed: [], privilegeExpanded: false },
      changeNote: ver.changeNote || '',
      versions: item.versions.map(v => ({
        version: v.version,
        createdAt: v.createdAt,
        changeNote: v.changeNote || '',
        permissionDiff: v.permissionDiff || { added: [], removed: [], privilegeExpanded: false }
      })),
      createdAt: item.createdAt,
      updatedAt: item.updatedAt
    };
  }

  function upsertSubagent({
    slug = null,
    name,
    description = '',
    folderId = null,
    model = 'auto',
    allowedTools = [],
    linkedSkillSlugs = [],
    instructions = '',
    changeNote = ''
  } = {}) {
    if (typeof name !== 'string' || !name.trim()) throw new Error('subagent_name_required');
    if (typeof instructions !== 'string' || !instructions.trim()) throw new Error('subagent_instructions_required');
    const cleanSlug = slug ? slugify(slug, 'agent') : slugify(name, 'agent');
    const cleanName = scrubSecrets(name.trim()).slice(0, 120);
    const cleanDesc = scrubSecrets(String(description || '').trim()).slice(0, 400);
    const cleanModel = scrubSecrets(String(model || 'auto').trim()).slice(0, 80) || 'auto';
    const cleanTools = normalizeStringList(allowedTools, 60, 100);
    const cleanSkills = normalizeStringList(linkedSkillSlugs, 30, 80);
    const cleanNote = scrubSecrets(String(changeNote || '').trim()).slice(0, 200);
    const now = new Date().toISOString();

    return withCatalogLock(() => {
      const state = readStateRaw();
      let resolvedFolderId = null;
      if (folderId) {
        const foundFolder = state.folders.find(f => f.id === folderId || f.slug === folderId);
        if (!foundFolder) throw new Error('folder_not_found');
        resolvedFolderId = foundFolder.id;
      }

      const idx = state.subagents.findIndex(a => a.slug === cleanSlug);
      const existing = idx >= 0 ? state.subagents[idx] : null;
      const nextVersion = existing ? existing.currentVersion + 1 : 1;
      const prevTools = existing ? existing.allowedTools : [];
      const permDiff = computePermissionDiff(prevTools, cleanTools);

      const recordMeta = {
        id: existing ? existing.id : `sub_${crypto.randomBytes(6).toString('hex')}`,
        slug: cleanSlug,
        name: cleanName,
        description: cleanDesc,
        folderId: resolvedFolderId,
        model: cleanModel,
        allowedTools: cleanTools,
        linkedSkillSlugs: cleanSkills,
        archived: existing ? Boolean(existing.archived) : false,
        currentVersion: nextVersion,
        createdAt: existing ? existing.createdAt : now,
        updatedAt: now
      };

      const instBlob = writeBlob(instructions.trim());
      const mdBlob = writeBlob(renderSubagentMarkdown(recordMeta, instructions.trim()));

      const versionEntry = {
        version: nextVersion,
        createdAt: now,
        changeNote: cleanNote || (existing ? `Updated to v${nextVersion}` : 'Initial version'),
        model: cleanModel,
        allowedTools: cleanTools,
        linkedSkillSlugs: cleanSkills,
        permissionDiff: permDiff,
        instructionsSha256: instBlob.sha256,
        markdownSha256: mdBlob.sha256
      };

      const versions = existing
        ? [...existing.versions, versionEntry].slice(-MAX_VERSIONS_PER_ITEM)
        : [versionEntry];

      const fullRecord = { ...recordMeta, versions };
      if (idx >= 0) {
        state.subagents[idx] = fullRecord;
      } else {
        state.subagents.push(fullRecord);
      }
      writeStateLocked(state);
      return getSubagent(cleanSlug);
    });
  }

  function deleteSubagent(slug) {
    return withCatalogLock(() => {
      const state = readStateRaw();
      const idx = state.subagents.findIndex(a => a.slug === slug || a.id === slug);
      if (idx < 0) return { deleted: false };
      const [removed] = state.subagents.splice(idx, 1);
      writeStateLocked(state);
      return { deleted: true, slug: removed.slug };
    });
  }

  // --- Backup Export / Import ---
  function exportBackup() {
    ensureDirs();
    const state = readStateRaw();
    return {
      schema: 'maple.skillful-backup/1',
      exportedAt: new Date().toISOString(),
      folders: state.folders.map(f => ({ ...f })),
      skills: state.skills.map(s => {
        const full = getSkill(s.slug, { includeFiles: true });
        const files = {};
        for (const [k, v] of Object.entries(full?.files || {})) {
          files[k] = v.content;
        }
        return {
          slug: s.slug,
          title: s.title,
          description: s.description,
          folderSlug: state.folders.find(f => f.id === s.folderId)?.slug || null,
          tags: s.tags,
          triggers: s.triggers,
          archived: Boolean(s.archived),
          body: full?.body || '',
          files
        };
      }),
      subagents: state.subagents.map(a => {
        const full = getSubagent(a.slug);
        return {
          slug: a.slug,
          name: a.name,
          description: a.description,
          folderSlug: state.folders.find(f => f.id === a.folderId)?.slug || null,
          model: a.model,
          allowedTools: a.allowedTools,
          linkedSkillSlugs: a.linkedSkillSlugs,
          archived: Boolean(a.archived),
          instructions: full?.instructions || ''
        };
      })
    };
  }

  function importBackup(bundle) {
    if (!isPlainObject(bundle)) throw new Error('invalid_backup_bundle');
    const summary = { foldersImported: 0, skillsImported: 0, subagentsImported: 0, errors: [] };
    const folderIdBySlug = new Map();

    for (const f of Array.isArray(bundle.folders) ? bundle.folders : []) {
      try {
        const parentId = f.parentSlug ? folderIdBySlug.get(f.parentSlug) || null : null;
        const created = upsertFolder({
          slug: f.slug,
          name: f.name || f.slug,
          parentId,
          description: f.description || ''
        });
        folderIdBySlug.set(created.slug, created.id);
        summary.foldersImported++;
      } catch (err) {
        const existing = listFolders().find(x => x.slug === f.slug);
        if (existing) folderIdBySlug.set(existing.slug, existing.id);
        else summary.errors.push(`folder:${f.slug}:${err.message}`);
      }
    }

    for (const s of Array.isArray(bundle.skills) ? bundle.skills : []) {
      try {
        upsertSkill({
          slug: s.slug,
          title: s.title || s.slug,
          description: s.description || '',
          folderId: s.folderSlug ? folderIdBySlug.get(s.folderSlug) || null : null,
          tags: s.tags || [],
          triggers: s.triggers || [],
          body: s.body || '# Imported Skill',
          files: s.files || {},
          changeNote: 'Imported from backup'
        });
        summary.skillsImported++;
      } catch (err) {
        summary.errors.push(`skill:${s.slug}:${err.message}`);
      }
    }

    for (const a of Array.isArray(bundle.subagents) ? bundle.subagents : []) {
      try {
        upsertSubagent({
          slug: a.slug,
          name: a.name || a.slug,
          description: a.description || '',
          folderId: a.folderSlug ? folderIdBySlug.get(a.folderSlug) || null : null,
          model: a.model || 'auto',
          allowedTools: a.allowedTools || [],
          linkedSkillSlugs: a.linkedSkillSlugs || [],
          instructions: a.instructions || '# Imported Subagent',
          changeNote: 'Imported from backup'
        });
        summary.subagentsImported++;
      } catch (err) {
        summary.errors.push(`subagent:${a.slug}:${err.message}`);
      }
    }

    return summary;
  }

  return Object.freeze({
    baseDir,
    listFolders,
    upsertFolder,
    deleteFolder,
    listSkills,
    getSkill,
    upsertSkill,
    diffSkillVersions,
    rollbackSkill,
    archiveSkill,
    deleteSkill,
    listSubagents,
    getSubagent,
    upsertSubagent,
    deleteSubagent,
    exportBackup,
    importBackup
  });
}

module.exports = {
  CATALOG_SCHEMA,
  computeLineDiff,
  computePermissionDiff,
  createSkillfulCatalogStore
};
