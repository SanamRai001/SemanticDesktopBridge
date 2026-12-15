'use strict';
// Local Stemmed Hybrid Search for Maple's native Skillful Catalog.
// Provides fast stemming, stop-word filtering, prefix matching, and bounded edit-distance
// typo tolerance across Skills and Subagents with folder & kind filtering.

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from',
  'has', 'he', 'in', 'is', 'it', 'its', 'of', 'on', 'or', 'that',
  'the', 'to', 'was', 'were', 'will', 'with', 'this', 'use', 'using'
]);

function stemToken(word) {
  let w = String(word || '').toLowerCase().trim();
  if (w.length <= 3) return w;
  if (w.endsWith('ies') && w.length > 4) return w.slice(0, -3) + 'y';
  if (w.endsWith('ing') && w.length > 5) return w.slice(0, -3);
  if (w.endsWith('ed') && w.length > 4) return w.slice(0, -2);
  if (w.endsWith('es') && w.length > 4) return w.slice(0, -2);
  if (w.endsWith('s') && !w.endsWith('ss') && w.length > 3) return w.slice(0, -1);
  return w;
}

function tokenize(text) {
  const raw = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const out = [];
  for (const tok of raw) {
    if (tok.length < 2 || STOP_WORDS.has(tok)) continue;
    out.push(stemToken(tok));
    if (tok.includes('-') || tok.includes('_')) {
      for (const part of tok.split(/[-_]+/)) {
        if (part.length >= 2 && !STOP_WORDS.has(part)) {
          out.push(stemToken(part));
        }
      }
    }
  }
  return out;
}

function editDistanceAtMostOne(a, b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a.length < 4 || b.length < 4) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else {
      edits++;
      if (edits > 1) return false;
      if (a.length > b.length) i++;
      else if (b.length > a.length) j++;
      else { i++; j++; }
    }
  }
  if (i < a.length || j < b.length) edits++;
  return edits <= 1;
}

function scoreField(queryTerms, fieldTokens, weight, matchedSet) {
  if (!fieldTokens.length) return 0;
  let score = 0;
  const tokenSet = new Set(fieldTokens);
  for (const q of queryTerms) {
    if (tokenSet.has(q)) {
      score += weight * 3;
      matchedSet.add(q);
      continue;
    }
    let prefixHit = false;
    let fuzzyHit = false;
    for (const ft of tokenSet) {
      if (ft.startsWith(q) || q.startsWith(ft)) {
        prefixHit = true;
        break;
      }
      if (!fuzzyHit && editDistanceAtMostOne(q, ft)) {
        fuzzyHit = true;
      }
    }
    if (prefixHit) {
      score += weight * 2;
      matchedSet.add(q);
    } else if (fuzzyHit) {
      score += weight * 1;
      matchedSet.add(q);
    }
  }
  return score;
}

function buildSnippet(text, queryTerms) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (!queryTerms.length) return clean.slice(0, 160);
  const lower = clean.toLowerCase();
  for (const term of queryTerms) {
    const idx = lower.indexOf(term);
    if (idx >= 0) {
      const start = Math.max(0, idx - 48);
      const end = Math.min(clean.length, idx + 112);
      return (start > 0 ? '...' : '') + clean.slice(start, end) + (end < clean.length ? '...' : '');
    }
  }
  return clean.slice(0, 160);
}

function createHybridSearch({ catalogStore } = {}) {
  if (!catalogStore) throw new Error('catalog_store_required');

  function search({
    query = '',
    kind = 'all',
    folders = [],
    includeArchived = false,
    limit = 20
  } = {}) {
    const cleanLimit = Math.max(1, Math.min(100, Number(limit) || 20));
    const queryTerms = tokenize(query);
    const folderList = catalogStore.listFolders();
    const folderFilterSet = new Set();
    if (Array.isArray(folders) && folders.length > 0) {
      for (const f of folders) {
        const found = folderList.find(x => x.id === f || x.slug === f);
        if (found) folderFilterSet.add(found.id);
      }
    }

    const candidates = [];

    if (kind === 'all' || kind === 'skill') {
      const skills = catalogStore.listSkills({ includeArchived });
      for (const meta of skills) {
        if (folderFilterSet.size > 0 && !folderFilterSet.has(meta.folderId)) continue;
        const full = catalogStore.getSkill(meta.slug, { includeFiles: false });
        const matched = new Set();
        let score = 0;
        if (queryTerms.length === 0) {
          score = 1;
        } else {
          score += scoreField(queryTerms, tokenize(`${meta.slug} ${meta.title}`), 4, matched);
          score += scoreField(queryTerms, tokenize([...(meta.tags || []), ...(meta.triggers || [])].join(' ')), 3, matched);
          score += scoreField(queryTerms, tokenize(meta.description || ''), 2, matched);
          score += scoreField(queryTerms, tokenize(full?.body || ''), 1, matched);
        }
        if (score > 0) {
          candidates.push({
            kind: 'skill',
            id: meta.id,
            slug: meta.slug,
            title: meta.title,
            description: meta.description,
            folderId: meta.folderId,
            tags: meta.tags,
            currentVersion: meta.currentVersion,
            score,
            matchedTerms: [...matched],
            snippet: buildSnippet(full?.body || meta.description, queryTerms),
            updatedAt: meta.updatedAt
          });
        }
      }
    }

    if (kind === 'all' || kind === 'subagent') {
      const subagents = catalogStore.listSubagents({ includeArchived });
      for (const meta of subagents) {
        if (folderFilterSet.size > 0 && !folderFilterSet.has(meta.folderId)) continue;
        const full = catalogStore.getSubagent(meta.slug);
        const matched = new Set();
        let score = 0;
        if (queryTerms.length === 0) {
          score = 1;
        } else {
          score += scoreField(queryTerms, tokenize(`${meta.slug} ${meta.name}`), 4, matched);
          score += scoreField(queryTerms, tokenize([...(meta.allowedTools || []), ...(meta.linkedSkillSlugs || [])].join(' ')), 3, matched);
          score += scoreField(queryTerms, tokenize(meta.description || ''), 2, matched);
          score += scoreField(queryTerms, tokenize(full?.instructions || ''), 1, matched);
        }
        if (score > 0) {
          candidates.push({
            kind: 'subagent',
            id: meta.id,
            slug: meta.slug,
            title: meta.name,
            description: meta.description,
            folderId: meta.folderId,
            model: meta.model,
            allowedTools: meta.allowedTools,
            linkedSkillSlugs: meta.linkedSkillSlugs,
            currentVersion: meta.currentVersion,
            score,
            matchedTerms: [...matched],
            snippet: buildSnippet(full?.instructions || meta.description, queryTerms),
            updatedAt: meta.updatedAt
          });
        }
      }
    }

    candidates.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
    });

    return {
      query: String(query || '').trim(),
      kind,
      total: candidates.length,
      results: candidates.slice(0, cleanLimit)
    };
  }

  return Object.freeze({
    search,
    tokenize,
    stemToken
  });
}

module.exports = {
  createHybridSearch,
  tokenize,
  stemToken
};
