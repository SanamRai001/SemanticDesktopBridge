'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { scrubSecrets } = require('../../provider-credential-store.cjs');

const DEFAULT_TTL_MS = 5 * 60 * 1000;
const DEFAULT_MAX_SESSIONS = 20;
const MAX_QUERY_CHARS = 500;
const MAX_GLOB_CHARS = 200;
const MAX_CONTEXT_LINES = 5;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const MAX_SESSION_RESULTS = 500;
const MAX_SCAN_FILES = 2000;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_SNIPPET_CHARS = 400;
const RG_TIMEOUT_MS = 10000;
const RG_MAX_BUFFER = 8 * 1024 * 1024;

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '.turbo',
  'coverage',
  '.cache'
]);

const SENSITIVE_FILE_RE = /(^|[\\/])(\.env(\..+)?|id_rsa|id_ed25519|.*\.pem|.*\.key|.*\.p12|.*\.pfx|.*\.dpapi|maple-control-bootstrap\.token|supervisor-control\.token|credentials\.json|secrets\.json|plugin-secrets\.json|hub-clients\.json|oauth-store\.json|ai-providers\.json|secret-vault\.json|\.npmrc|\.netrc)$/i;

function isSensitivePath(relOrAbsPath) {
  return SENSITIVE_FILE_RE.test(String(relOrAbsPath || ''));
}

function normalizeRelPath(p) {
  return String(p || '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '');
}

function hasSkippedDirSegment(relPath) {
  const parts = normalizeRelPath(relPath).split('/');
  // Check directory segments (and also if the path itself is a skipped dir name)
  for (let i = 0; i < parts.length - 1; i++) {
    if (SKIP_DIRS.has(parts[i])) return true;
  }
  return false;
}

function isContainedRelPath(relPath) {
  if (!relPath || relPath.includes('\0')) return false;
  const norm = normalizeRelPath(relPath);
  if (!norm || norm === '..' || norm.startsWith('../') || path.isAbsolute(relPath) || path.posix.isAbsolute(norm) || path.win32.isAbsolute(relPath)) {
    return false;
  }
  return true;
}

function canonicalizeRoot(rootDir) {
  const resolved = path.resolve(String(rootDir || '.'));
  try {
    if (fs.existsSync(resolved)) {
      return fs.realpathSync(resolved);
    }
  } catch {}
  return resolved;
}

function isSameRoot(a, b) {
  if (process.platform === 'win32') {
    return String(a).toLowerCase() === String(b).toLowerCase();
  }
  return a === b;
}

function resolveStartTarget(canonicalRoot, startDir, subPath) {
  let candidate;
  if (typeof startDir === 'string' && startDir.trim()) {
    candidate = path.resolve(canonicalRoot, startDir.trim());
  } else {
    const cleanedSub = String(subPath || '.').trim();
    if (!cleanedSub || cleanedSub.includes('\0')) {
      throw new Error('invalid_path');
    }
    candidate = path.resolve(canonicalRoot, cleanedSub);
  }

  if (candidate !== canonicalRoot && !candidate.startsWith(canonicalRoot + path.sep)) {
    throw new Error('path_outside_workspace_boundary');
  }

  let realTarget = candidate;
  try {
    if (fs.existsSync(candidate)) {
      realTarget = fs.realpathSync(candidate);
    }
  } catch {}

  if (realTarget !== canonicalRoot && !realTarget.startsWith(canonicalRoot + path.sep)) {
    throw new Error('symlink_outside_workspace_boundary');
  }

  if (isSensitivePath(realTarget)) {
    throw new Error('sensitive_file_blocked');
  }

  const rawRel = path.relative(canonicalRoot, realTarget).replace(/\\/g, '/');
  const startRelPath = !rawRel ? '.' : rawRel;
  return { absStartDir: realTarget, startRelPath };
}

function formatSnippet(line) {
  const clean = String(line ?? '').replace(/\r?\n?$/, '');
  return scrubSecrets(clean).slice(0, MAX_SNIPPET_CHARS);
}

function expandGlobBraces(pattern) {
  const openIdx = pattern.indexOf('{');
  if (openIdx === -1) return [pattern];
  const closeIdx = pattern.indexOf('}', openIdx + 1);
  if (closeIdx === -1) return [pattern];
  const inner = pattern.slice(openIdx + 1, closeIdx);
  if (!inner || inner.includes('{') || !inner.includes(',')) {
    return [pattern];
  }
  const prefix = pattern.slice(0, openIdx);
  const suffix = pattern.slice(closeIdx + 1);
  const parts = inner.split(',');
  if (parts.length > 16) {
    throw new Error('invalid_file_glob');
  }
  const expanded = [];
  for (const part of parts) {
    const rest = expandGlobBraces(suffix);
    for (const r of rest) {
      expanded.push(`${prefix}${part}${r}`);
      if (expanded.length > 16) {
        throw new Error('invalid_file_glob');
      }
    }
  }
  return expanded;
}

function matchWildcardSegment(pat, str) {
  let pi = 0;
  let si = 0;
  let starIdx = -1;
  let matchIdx = 0;
  while (si < str.length) {
    if (pi < pat.length && (pat[pi] === '?' || pat[pi] === str[si])) {
      pi += 1;
      si += 1;
    } else if (pi < pat.length && pat[pi] === '*') {
      while (pi < pat.length && pat[pi] === '*') {
        pi += 1;
      }
      starIdx = pi - 1;
      matchIdx = si;
    } else if (starIdx !== -1) {
      pi = starIdx + 1;
      matchIdx += 1;
      si = matchIdx;
    } else {
      return false;
    }
  }
  while (pi < pat.length && pat[pi] === '*') {
    pi += 1;
  }
  return pi === pat.length;
}

function matchPathSegments(patSegs, pathSegs) {
  let pi = 0;
  let si = 0;
  let starIdx = -1;
  let matchIdx = 0;
  while (si < pathSegs.length) {
    if (pi < patSegs.length && patSegs[pi] === '**') {
      while (pi < patSegs.length && patSegs[pi] === '**') {
        pi += 1;
      }
      starIdx = pi - 1;
      matchIdx = si;
    } else if (pi < patSegs.length && matchWildcardSegment(patSegs[pi], pathSegs[si])) {
      pi += 1;
      si += 1;
    } else if (starIdx !== -1) {
      pi = starIdx + 1;
      matchIdx += 1;
      si = matchIdx;
    } else {
      return false;
    }
  }
  while (pi < patSegs.length && patSegs[pi] === '**') {
    pi += 1;
  }
  return pi === patSegs.length;
}

function compileFileGlob(rawGlob) {
  if (rawGlob === undefined || rawGlob === null || rawGlob === '') {
    return null;
  }
  if (typeof rawGlob !== 'string') {
    throw new Error('invalid_file_glob');
  }
  const trimmed = rawGlob.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.length > MAX_GLOB_CHARS || trimmed.includes('\0') || trimmed.startsWith('!') || trimmed.startsWith('-')) {
    throw new Error('invalid_file_glob');
  }

  const normalized = trimmed.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!normalized || normalized.startsWith('!') || normalized.startsWith('-')) {
    throw new Error('invalid_file_glob');
  }

  const variants = expandGlobBraces(normalized).map(pattern => {
    const hasSlash = pattern.includes('/');
    return {
      hasSlash,
      pattern,
      patSegs: hasSlash ? pattern.split('/') : null
    };
  });

  return {
    glob: normalized,
    matches(relPath) {
      const cleanRel = normalizeRelPath(relPath);
      const basename = path.posix.basename(cleanRel);
      const pathSegs = cleanRel.split('/');
      for (const v of variants) {
        if (v.hasSlash) {
          if (matchPathSegments(v.patSegs, pathSegs)) return true;
        } else {
          if (matchWildcardSegment(v.pattern, basename)) return true;
        }
      }
      return false;
    }
  };
}

function readRegexQuantifier(pattern, pos) {
  if (pos >= pattern.length) return null;
  const ch = pattern[pos];
  let q = null;
  let end = pos;
  if (ch === '+') {
    q = { min: 1, max: Infinity, isRepeating: true };
    end = pos + 1;
  } else if (ch === '*') {
    q = { min: 0, max: Infinity, isRepeating: true };
    end = pos + 1;
  } else if (ch === '?') {
    q = { min: 0, max: 1, isRepeating: false };
    end = pos + 1;
  } else if (ch === '{') {
    const m = /^\{\s*(\d+)(?:\s*,\s*(\d*))?\s*\}/.exec(pattern.slice(pos));
    if (m) {
      const min = Number(m[1]);
      const max = m[2] === undefined ? min : (m[2] === '' ? Infinity : Number(m[2]));
      q = { min, max, isRepeating: max === Infinity || max >= 2 };
      end = pos + m[0].length;
    }
  }
  if (!q) return null;
  if (end < pattern.length && pattern[end] === '?') {
    end += 1;
  }
  return { ...q, nextPos: end };
}

function buildCharBitmap(atom, ignoreCase) {
  const ascii = new Uint8Array(128);
  let nonAscii = false;

  if (atom.kind === 'any') {
    ascii.fill(1);
    nonAscii = true;
    return { ascii, nonAscii };
  }
  if (atom.kind === 'literal') {
    const code = atom.char.charCodeAt(0);
    if (code < 128) {
      ascii[code] = 1;
      if (ignoreCase) {
        const lo = atom.char.toLowerCase().charCodeAt(0);
        const up = atom.char.toUpperCase().charCodeAt(0);
        if (lo < 128) ascii[lo] = 1;
        if (up < 128) ascii[up] = 1;
      }
    } else {
      nonAscii = true;
    }
    return { ascii, nonAscii };
  }
  if (atom.kind === 'shorthand') {
    const code = atom.code;
    if (code === 'd' || code === 'D') {
      for (let c = 0; c < 128; c++) {
        const isDigit = c >= 48 && c <= 57;
        if ((code === 'd') === isDigit) ascii[c] = 1;
      }
      if (code === 'D') nonAscii = true;
      return { ascii, nonAscii };
    }
    if (code === 'w' || code === 'W') {
      for (let c = 0; c < 128; c++) {
        const isWord = (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
        if ((code === 'w') === isWord) ascii[c] = 1;
      }
      if (code === 'W') nonAscii = true;
      return { ascii, nonAscii };
    }
    if (code === 's' || code === 'S') {
      const ws = new Set([9, 10, 11, 12, 13, 32]);
      for (let c = 0; c < 128; c++) {
        const isSpace = ws.has(c);
        if ((code === 's') === isSpace) ascii[c] = 1;
      }
      nonAscii = true;
      return { ascii, nonAscii };
    }
    ascii.fill(1);
    nonAscii = true;
    return { ascii, nonAscii };
  }
  if (atom.kind === 'class') {
    try {
      const re = new RegExp(atom.raw, ignoreCase ? 'i' : '');
      for (let c = 0; c < 128; c++) {
        if (re.test(String.fromCharCode(c))) ascii[c] = 1;
      }
      nonAscii = atom.negated || re.test('\u00e9');
    } catch {
      ascii.fill(1);
      nonAscii = true;
    }
    return { ascii, nonAscii };
  }
  if (atom.kind === 'group' && Array.isArray(atom.alternatives)) {
    for (const alt of atom.alternatives) {
      const first = alt.atoms.find(a => !a.isZeroWidth);
      if (!first) {
        ascii.fill(1);
        nonAscii = true;
        break;
      }
      const sub = buildCharBitmap(first, ignoreCase);
      for (let c = 0; c < 128; c++) {
        if (sub.ascii[c]) ascii[c] = 1;
      }
      if (sub.nonAscii) nonAscii = true;
    }
    return { ascii, nonAscii };
  }
  ascii.fill(1);
  nonAscii = true;
  return { ascii, nonAscii };
}

function bitmapsOverlap(a, b) {
  if (a.nonAscii && b.nonAscii) return true;
  for (let c = 0; c < 128; c++) {
    if (a.ascii[c] && b.ascii[c]) return true;
  }
  return false;
}

function alternativesOverlap(alternatives, ignoreCase) {
  if (alternatives.length < 2) return false;
  const descriptors = alternatives.map(alt => {
    const consuming = alt.atoms.filter(a => !a.isZeroWidth);
    if (consuming.length === 0) {
      return { empty: true };
    }
    const allLiterals = consuming.every(a => a.kind === 'literal');
    if (allLiterals) {
      let text = consuming.map(a => a.char).join('');
      if (ignoreCase) text = text.toLowerCase();
      return { empty: false, literalText: text, firstBitmap: null };
    }
    return {
      empty: false,
      literalText: null,
      firstBitmap: buildCharBitmap(consuming[0], ignoreCase)
    };
  });

  for (let i = 0; i < descriptors.length; i++) {
    const di = descriptors[i];
    if (di.empty) return true;
    for (let j = i + 1; j < descriptors.length; j++) {
      const dj = descriptors[j];
      if (dj.empty) return true;
      if (di.literalText !== null && dj.literalText !== null) {
        if (di.literalText.startsWith(dj.literalText) || dj.literalText.startsWith(di.literalText)) {
          return true;
        }
      } else {
        const bi = di.firstBitmap || buildCharBitmap({ kind: 'literal', char: di.literalText[0] }, ignoreCase);
        const bj = dj.firstBitmap || buildCharBitmap({ kind: 'literal', char: dj.literalText[0] }, ignoreCase);
        if (bitmapsOverlap(bi, bj)) {
          return true;
        }
      }
    }
  }
  return false;
}

function assertSafeRegex(pattern, { ignoreCase = true } = {}) {
  const str = String(pattern ?? '');
  let pos = 0;

  function parseGroup(isRoot) {
    const alternatives = [{ atoms: [], hasQuantifier: false, canMatchEmpty: false }];
    let curAlt = alternatives[0];
    let hasInnerQuantifier = false;

    while (pos < str.length) {
      const ch = str[pos];
      if (!isRoot && ch === ')') {
        pos += 1;
        break;
      }
      if (ch === '|') {
        curAlt = { atoms: [], hasQuantifier: false, canMatchEmpty: false };
        alternatives.push(curAlt);
        pos += 1;
        continue;
      }

      let atom = null;
      if (ch === '\\') {
        pos += 1;
        if (pos >= str.length) break;
        const esc = str[pos];
        pos += 1;
        if (esc === 'b' || esc === 'B') {
          atom = { kind: 'assertion', isZeroWidth: true };
        } else if (esc === 'd' || esc === 'D' || esc === 'w' || esc === 'W' || esc === 's' || esc === 'S') {
          atom = { kind: 'shorthand', code: esc, isZeroWidth: false };
        } else if (esc === 'p' || esc === 'P') {
          if (str[pos] === '{') {
            const closeBrace = str.indexOf('}', pos + 1);
            if (closeBrace !== -1) pos = closeBrace + 1;
          }
          atom = { kind: 'any', isZeroWidth: false };
        } else if (esc === 'u' && str[pos] === '{') {
          const closeBrace = str.indexOf('}', pos + 1);
          if (closeBrace !== -1) pos = closeBrace + 1;
          atom = { kind: 'any', isZeroWidth: false };
        } else if (esc === 'k' && str[pos] === '<') {
          const closeAngle = str.indexOf('>', pos + 1);
          if (closeAngle !== -1) pos = closeAngle + 1;
          atom = { kind: 'any', isZeroWidth: false };
        } else if (esc >= '1' && esc <= '9') {
          atom = { kind: 'any', isZeroWidth: false };
        } else if (esc === 'x') {
          const hex = str.slice(pos, pos + 2);
          if (/^[0-9a-fA-F]{2}$/.test(hex)) {
            pos += 2;
            atom = { kind: 'literal', char: String.fromCharCode(parseInt(hex, 16)), isZeroWidth: false };
          } else {
            atom = { kind: 'literal', char: esc, isZeroWidth: false };
          }
        } else if (esc === 'u') {
          const hex = str.slice(pos, pos + 4);
          if (/^[0-9a-fA-F]{4}$/.test(hex)) {
            pos += 4;
            atom = { kind: 'literal', char: String.fromCharCode(parseInt(hex, 16)), isZeroWidth: false };
          } else {
            atom = { kind: 'literal', char: esc, isZeroWidth: false };
          }
        } else if (esc === 'n') {
          atom = { kind: 'literal', char: '\n', isZeroWidth: false };
        } else if (esc === 'r') {
          atom = { kind: 'literal', char: '\r', isZeroWidth: false };
        } else if (esc === 't') {
          atom = { kind: 'literal', char: '\t', isZeroWidth: false };
        } else {
          atom = { kind: 'literal', char: esc, isZeroWidth: false };
        }
      } else if (ch === '[') {
        const start = pos;
        pos += 1;
        const negated = str[pos] === '^';
        if (negated) pos += 1;
        if (str[pos] === ']') pos += 1;
        while (pos < str.length) {
          if (str[pos] === '\\') {
            pos += 2;
            continue;
          }
          if (str[pos] === ']') {
            pos += 1;
            break;
          }
          pos += 1;
        }
        atom = { kind: 'class', raw: str.slice(start, pos), negated, isZeroWidth: false };
      } else if (ch === '(') {
        pos += 1;
        let isAssertion = false;
        if (str[pos] === '?') {
          if (str[pos + 1] === ':' || str[pos + 1] === '=' || str[pos + 1] === '!') {
            isAssertion = str[pos + 1] === '=' || str[pos + 1] === '!';
            pos += 2;
          } else if (str[pos + 1] === '<' && (str[pos + 2] === '=' || str[pos + 2] === '!')) {
            isAssertion = true;
            pos += 3;
          } else if (str[pos + 1] === '<') {
            const closeName = str.indexOf('>', pos + 2);
            if (closeName !== -1) pos = closeName + 1;
          }
        }
        const child = parseGroup(false);
        if (child.hasInnerQuantifier) {
          hasInnerQuantifier = true;
        }
        atom = {
          kind: 'group',
          alternatives: child.alternatives,
          hasInnerQuantifier: child.hasInnerQuantifier,
          canMatchEmpty: child.canMatchEmpty,
          isZeroWidth: isAssertion
        };
      } else if (ch === '^' || ch === '$') {
        pos += 1;
        atom = { kind: 'anchor', isZeroWidth: true };
      } else if (ch === '.') {
        pos += 1;
        atom = { kind: 'any', isZeroWidth: false };
      } else {
        pos += 1;
        atom = { kind: 'literal', char: ch, isZeroWidth: false };
      }

      const q = readRegexQuantifier(str, pos);
      if (q) {
        pos = q.nextPos;
        hasInnerQuantifier = true;
        curAlt.hasQuantifier = true;
        if (atom && atom.kind === 'group' && (q.max === Infinity || q.max >= 5)) {
          if (atom.hasInnerQuantifier || atom.canMatchEmpty) {
            throw new Error('unsafe_search_regex');
          }
          if (alternativesOverlap(atom.alternatives, ignoreCase)) {
            throw new Error('unsafe_search_regex');
          }
        }
        if (atom) atom.quantifier = q;
      }

      if (atom) {
        curAlt.atoms.push(atom);
      }
    }

    function unwrapSingleQuantifiedAtom(atom) {
      let cur = atom;
      while (cur && cur.kind === 'group' && !cur.quantifier && cur.alternatives.length === 1) {
        const consuming = cur.alternatives[0].atoms.filter(a => !a.isZeroWidth);
        if (consuming.length !== 1) break;
        cur = consuming[0];
      }
      return cur;
    }

    function checkAlternativeQuantifierChains(alt) {
      // Detect chains of >= 3 overlapping large/unbounded quantified atoms (or >= 2 adjacent wildcards .*.*)
      // separated only by zero-width or empty-matchable atoms. Mandatory non-empty delimiters reset reachability.
      let openHeads = [];
      for (const rawAtom of alt.atoms) {
        const atom = unwrapSingleQuantifiedAtom(rawAtom);
        if (!atom || atom.isZeroWidth) continue;

        const q = atom.quantifier;
        if (q && (q.max === Infinity || q.max >= 5)) {
          const bmp = buildCharBitmap(atom, ignoreCase);
          const isWildcard = atom.kind === 'any';
          let maxMatchedCount = 1;
          const nextHeads = [];

          for (const head of openHeads) {
            const overlaps = bitmapsOverlap(head.bitmap, bmp);
            if (overlaps) {
              const nextCount = head.count + 1;
              if (nextCount >= 3 || (nextCount >= 2 && head.isWildcard && isWildcard)) {
                throw new Error('unsafe_search_regex');
              }
              if (nextCount > maxMatchedCount) {
                maxMatchedCount = nextCount;
              }
              nextHeads.push({ bitmap: head.bitmap, isWildcard: head.isWildcard, count: nextCount });
            } else if (q.min === 0) {
              // min === 0 atom can match empty, so non-overlapping prior heads remain reachable
              nextHeads.push(head);
            }
          }

          nextHeads.push({ bitmap: bmp, isWildcard, count: maxMatchedCount });
          openHeads = nextHeads.slice(-16);
          continue;
        }

        const isEmptyMatchable = (q && q.min === 0) || (atom.kind === 'group' && atom.canMatchEmpty);
        if (isEmptyMatchable) {
          continue;
        }

        // Mandatory non-empty unquantified/small-quantified atom acts as a delimiter and resets the chain
        openHeads = [];
      }
    }

    let groupCanMatchEmpty = false;
    for (const alt of alternatives) {
      checkAlternativeQuantifierChains(alt);
      const consuming = alt.atoms.filter(a => !a.isZeroWidth);
      if (consuming.length === 0 || consuming.every(a => a.quantifier && a.quantifier.min === 0) || consuming.some(a => a.kind === 'group' && a.canMatchEmpty && consuming.length === 1)) {
        alt.canMatchEmpty = true;
        groupCanMatchEmpty = true;
      }
    }

    return { alternatives, hasInnerQuantifier, canMatchEmpty: groupCanMatchEmpty };
  }

  parseGroup(true);
}

function extractRgLineText(linesObj) {
  if (typeof linesObj?.text === 'string') return linesObj.text;
  if (typeof linesObj?.bytes === 'string') {
    return Buffer.from(linesObj.bytes, 'base64').toString('utf8');
  }
  return '';
}

function parseRgJsonOutput(stdout, { contextLines, maxResults }) {
  const results = [];
  const fileStates = new Map();
  let filesScanned = 0;
  const seenFiles = new Set();

  function flushFile(fileKey) {
    const state = fileStates.get(fileKey);
    if (!state) return;
    fileStates.delete(fileKey);
    if (state.blocked || state.binary) return;
    for (const ln of state.matchLines) {
      if (results.length >= maxResults) break;
      const entry = {
        path: state.rel,
        line: ln,
        text: state.lineMap.get(ln) ?? ''
      };
      if (contextLines > 0) {
        const before = [];
        for (let k = Math.max(1, ln - contextLines); k < ln; k++) {
          if (state.lineMap.has(k)) before.push(state.lineMap.get(k));
        }
        const after = [];
        for (let k = ln + 1; k <= ln + contextLines; k++) {
          if (state.lineMap.has(k)) after.push(state.lineMap.get(k));
        }
        entry.contextBefore = before;
        entry.contextAfter = after;
      }
      results.push(entry);
    }
  }

  const lines = String(stdout || '').split(/\r?\n/);
  for (const rawJsonLine of lines) {
    if (!rawJsonLine) continue;
    let evt;
    try {
      evt = JSON.parse(rawJsonLine);
    } catch {
      continue;
    }

    if (evt.type === 'summary') {
      const searches = Number(evt.data?.stats?.searches);
      if (Number.isFinite(searches) && searches >= 0) {
        filesScanned = searches;
      }
      continue;
    }

    const rawPath = evt.data?.path?.text;
    if (typeof rawPath !== 'string') continue;
    const rel = normalizeRelPath(rawPath);

    if (evt.type === 'begin') {
      const blocked = !isContainedRelPath(rel) || hasSkippedDirSegment(rel) || isSensitivePath(rel);
      if (!blocked) seenFiles.add(rel);
      fileStates.set(rel, {
        rel,
        blocked,
        binary: false,
        lineMap: new Map(),
        matchLines: []
      });
      continue;
    }

    if (evt.type === 'end') {
      flushFile(rel);
      continue;
    }

    if (evt.type !== 'match' && evt.type !== 'context') continue;
    let state = fileStates.get(rel);
    if (!state) {
      const blocked = !isContainedRelPath(rel) || hasSkippedDirSegment(rel) || isSensitivePath(rel);
      if (!blocked) seenFiles.add(rel);
      state = {
        rel,
        blocked,
        binary: false,
        lineMap: new Map(),
        matchLines: []
      };
      fileStates.set(rel, state);
    }
    if (state.blocked || state.binary) continue;

    const rawText = extractRgLineText(evt.data?.lines);
    if (rawText.includes('\0')) {
      state.binary = true;
      continue;
    }
    const lineNum = Number(evt.data?.line_number);
    if (!Number.isInteger(lineNum) || lineNum < 1) continue;

    state.lineMap.set(lineNum, formatSnippet(rawText));
    if (evt.type === 'match') {
      state.matchLines.push(lineNum);
    }
  }

  for (const key of Array.from(fileStates.keys())) {
    flushFile(key);
  }

  if (filesScanned === 0 && seenFiles.size > 0) {
    filesScanned = seenFiles.size;
  }

  return { results, filesScanned };
}

function createSearchSessionManager({
  ttlMs = DEFAULT_TTL_MS,
  maxSessions = DEFAULT_MAX_SESSIONS,
  now = () => Date.now(),
  rgPath = 'rg',
  forceNodeFallback = false
} = {}) {
  const effectiveTtlMs = (typeof ttlMs === 'number' && Number.isFinite(ttlMs) && ttlMs > 0)
    ? ttlMs
    : DEFAULT_TTL_MS;
  const effectiveMaxSessions = Math.max(1, Number.isInteger(Number(maxSessions)) ? Number(maxSessions) : DEFAULT_MAX_SESSIONS);

  const sessions = new Map();
  let rgAvailableCache = forceNodeFallback ? false : null;

  function sweepExpired(ts) {
    for (const [id, sess] of sessions.entries()) {
      if (ts >= sess.expiresAt) {
        sessions.delete(id);
      }
    }
  }

  function evictOldestIfFull() {
    while (sessions.size >= effectiveMaxSessions) {
      let oldestId = null;
      let oldestAccessed = Infinity;
      for (const [id, sess] of sessions.entries()) {
        if (sess.lastAccessedAt < oldestAccessed) {
          oldestAccessed = sess.lastAccessedAt;
          oldestId = id;
        }
      }
      if (oldestId !== null) {
        sessions.delete(oldestId);
      } else {
        break;
      }
    }
  }

  function isRgAvailable() {
    if (forceNodeFallback) return false;
    if (rgAvailableCache !== null) return rgAvailableCache;
    try {
      const probe = spawnSync(rgPath, ['--version'], {
        shell: false,
        windowsHide: true,
        encoding: 'utf8',
        timeout: 3000,
        maxBuffer: 64 * 1024
      });
      rgAvailableCache = !probe.error && probe.status === 0;
    } catch {
      rgAvailableCache = false;
    }
    return rgAvailableCache;
  }

  function runWithRg({
    canonicalRoot,
    startRelPath,
    query,
    searchType,
    regex,
    compiledRegex,
    ignoreCase,
    globInfo,
    contextLines
  }) {
    const args = [
      '--no-follow',
      '--max-filesize', '256K',
      '--hidden',
      '--no-ignore'
    ];

    if (globInfo) {
      args.push('-g', globInfo.glob);
    }
    for (const skip of SKIP_DIRS) {
      args.push('-g', `!**/${skip}/**`);
    }

    if (searchType === 'files') {
      args.push('--files', '--', startRelPath);
      const res = spawnSync(rgPath, args, {
        cwd: canonicalRoot,
        shell: false,
        windowsHide: true,
        encoding: 'utf8',
        timeout: RG_TIMEOUT_MS,
        maxBuffer: RG_MAX_BUFFER
      });
      if (res.error || res.status === null || (res.status !== 0 && res.status !== 1)) {
        return null;
      }
      const queryLower = query.toLowerCase();
      const lines = String(res.stdout || '').split(/\r?\n/);
      const results = [];
      let filesScanned = 0;
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const rel = normalizeRelPath(trimmed);
        if (!isContainedRelPath(rel) || hasSkippedDirSegment(rel) || isSensitivePath(rel)) continue;
        if (globInfo && !globInfo.matches(rel)) continue;
        filesScanned += 1;
        const matched = regex
          ? compiledRegex.test(rel)
          : (ignoreCase ? rel.toLowerCase().includes(queryLower) : rel.includes(query));
        if (matched && results.length < MAX_SESSION_RESULTS) {
          results.push({ path: rel });
        }
      }
      return { engine: 'rg', filesScanned, results };
    }

    args.push(ignoreCase ? '-i' : '-s');
    if (!regex) {
      args.push('-F');
    }
    if (contextLines > 0) {
      args.push('-C', String(contextLines));
    }
    args.push('--json', '--', query, startRelPath);

    const res = spawnSync(rgPath, args, {
      cwd: canonicalRoot,
      shell: false,
      windowsHide: true,
      encoding: 'utf8',
      timeout: RG_TIMEOUT_MS,
      maxBuffer: RG_MAX_BUFFER
    });
    if (res.error || res.status === null || (res.status !== 0 && res.status !== 1)) {
      return null;
    }

    const parsed = parseRgJsonOutput(res.stdout, {
      contextLines,
      maxResults: MAX_SESSION_RESULTS
    });
    return {
      engine: 'rg',
      filesScanned: parsed.filesScanned,
      results: parsed.results
    };
  }

  function runWithNodeFallback({
    canonicalRoot,
    absStartDir,
    query,
    searchType,
    regex,
    compiledRegex,
    ignoreCase,
    globInfo,
    contextLines
  }) {
    if (regex) {
      assertSafeRegex(query, { ignoreCase });
    }
    const results = [];
    let filesScanned = 0;
    const queryLower = query.toLowerCase();

    function matchLine(line) {
      if (regex) return compiledRegex.test(line);
      return ignoreCase ? line.toLowerCase().includes(queryLower) : line.includes(query);
    }

    function scanFile(absFile) {
      if (filesScanned >= MAX_SCAN_FILES || results.length >= MAX_SESSION_RESULTS) return;
      const rel = path.relative(canonicalRoot, absFile).replace(/\\/g, '/');
      if (!isContainedRelPath(rel) || hasSkippedDirSegment(rel) || isSensitivePath(rel)) return;
      if (globInfo && !globInfo.matches(rel)) return;

      let stat;
      try {
        stat = fs.lstatSync(absFile);
      } catch {
        return;
      }
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_FILE_BYTES) return;

      filesScanned += 1;

      if (searchType === 'files') {
        if (matchLine(rel)) {
          results.push({ path: rel });
        }
        return;
      }

      let raw;
      try {
        raw = fs.readFileSync(absFile);
      } catch {
        return;
      }
      if (raw.includes(0)) return;

      const text = raw.toString('utf8');
      if (!regex) {
        const hasAny = ignoreCase ? text.toLowerCase().includes(queryLower) : text.includes(query);
        if (!hasAny) return;
      }

      const normalizedText = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      const lines = normalizedText.length === 0 ? [] : normalizedText.split('\n');
      if (normalizedText.endsWith('\n') && lines.length > 0 && lines[lines.length - 1] === '') {
        lines.pop();
      }

      for (let i = 0; i < lines.length && results.length < MAX_SESSION_RESULTS; i++) {
        if (!matchLine(lines[i])) continue;
        const entry = {
          path: rel,
          line: i + 1,
          text: formatSnippet(lines[i])
        };
        if (contextLines > 0) {
          const beforeStart = Math.max(0, i - contextLines);
          const afterEnd = Math.min(lines.length, i + 1 + contextLines);
          entry.contextBefore = lines.slice(beforeStart, i).map(formatSnippet);
          entry.contextAfter = lines.slice(i + 1, afterEnd).map(formatSnippet);
        }
        results.push(entry);
      }
    }

    function walk(dir) {
      if (filesScanned >= MAX_SCAN_FILES || results.length >= MAX_SESSION_RESULTS) return;
      let items;
      try {
        items = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      items.sort((a, b) => a.name.localeCompare(b.name));
      for (const item of items) {
        if (filesScanned >= MAX_SCAN_FILES || results.length >= MAX_SESSION_RESULTS) break;
        if (item.isSymbolicLink()) continue;
        if (SKIP_DIRS.has(item.name)) continue;
        const abs = path.join(dir, item.name);
        const rel = path.relative(canonicalRoot, abs).replace(/\\/g, '/');
        if (isSensitivePath(rel)) continue;
        if (item.isDirectory()) {
          walk(abs);
        } else if (item.isFile()) {
          scanFile(abs);
        }
      }
    }

    let startStat;
    try {
      startStat = fs.lstatSync(absStartDir);
    } catch {
      return { engine: 'node', filesScanned: 0, results: [] };
    }
    if (startStat.isSymbolicLink()) {
      return { engine: 'node', filesScanned: 0, results: [] };
    }
    if (startStat.isFile()) {
      scanFile(absStartDir);
    } else if (startStat.isDirectory()) {
      walk(absStartDir);
    }

    return { engine: 'node', filesScanned, results };
  }

  function formatPaginatedResponse(session, offset, limit) {
    const page = session.results.slice(offset, offset + limit);
    const totalMatches = session.results.length;
    const hasMore = offset + page.length < totalMatches;
    const nextOffset = hasMore ? offset + page.length : null;
    return {
      query: session.query,
      searchType: session.searchType,
      engine: session.engine,
      sessionId: session.sessionId,
      expiresAt: new Date(session.expiresAt).toISOString(),
      offset,
      limit,
      totalMatches,
      hasMore,
      nextOffset,
      filesScanned: session.filesScanned,
      matchCount: page.length,
      matches: page
    };
  }

  function search(params = {}) {
    const ts = now();
    sweepExpired(ts);

    const canonicalRoot = canonicalizeRoot(params.rootDir);

    const rawOffset = params.offset === undefined || params.offset === null ? 0 : Number(params.offset);
    if (params.offset !== undefined && params.offset !== null && (!Number.isFinite(rawOffset) || !Number.isInteger(rawOffset) || rawOffset < 0)) {
      throw new Error('invalid_search_offset');
    }
    const offset = Math.max(0, Math.trunc(rawOffset));

    const rawLimit = params.limit === undefined || params.limit === null ? DEFAULT_LIMIT : Number(params.limit);
    const limit = Math.max(1, Math.min(MAX_LIMIT, Number.isFinite(rawLimit) ? Math.trunc(rawLimit) : DEFAULT_LIMIT));

    if (typeof params.sessionId === 'string' && params.sessionId.trim()) {
      const sid = params.sessionId.trim();
      const existing = sessions.get(sid);
      if (!existing) {
        throw new Error('search_session_not_found_or_expired');
      }
      if (!isSameRoot(existing.rootDir, canonicalRoot)) {
        throw new Error('search_session_workspace_mismatch');
      }
      existing.lastAccessedAt = ts;
      return formatPaginatedResponse(existing, offset, limit);
    }

    const searchType = params.searchType === undefined || params.searchType === null
      ? 'content'
      : String(params.searchType);
    if (searchType !== 'content' && searchType !== 'files') {
      throw new Error('invalid_search_type');
    }

    if (typeof params.query !== 'string' || !params.query.trim()) {
      throw new Error('search_query_required');
    }
    if (params.query.length > MAX_QUERY_CHARS) {
      throw new Error('search_query_too_long');
    }
    const query = params.query;
    const regex = params.regex === true;
    const ignoreCase = params.ignoreCase !== false;

    let compiledRegex = null;
    if (regex) {
      try {
        compiledRegex = new RegExp(query, ignoreCase ? 'i' : '');
      } catch {
        throw new Error('invalid_search_regex');
      }
      assertSafeRegex(query, { ignoreCase });
    }

    const rawCtx = params.contextLines === undefined || params.contextLines === null ? 0 : Number(params.contextLines);
    const contextLines = searchType === 'content'
      ? Math.max(0, Math.min(MAX_CONTEXT_LINES, Number.isFinite(rawCtx) ? Math.trunc(rawCtx) : 0))
      : 0;

    const globInfo = compileFileGlob(params.fileGlob);
    const { absStartDir, startRelPath } = resolveStartTarget(canonicalRoot, params.startDir, params.subPath);
    if (!fs.existsSync(absStartDir)) {
      throw new Error(`path_not_found:${startRelPath}`);
    }

    let outcome = null;
    if (isRgAvailable()) {
      outcome = runWithRg({
        canonicalRoot,
        startRelPath,
        query,
        searchType,
        regex,
        compiledRegex,
        ignoreCase,
        globInfo,
        contextLines
      });
    }
    if (!outcome) {
      outcome = runWithNodeFallback({
        canonicalRoot,
        absStartDir,
        query,
        searchType,
        regex,
        compiledRegex,
        ignoreCase,
        globInfo,
        contextLines
      });
    }

    evictOldestIfFull();

    const sessionId = `srch_${crypto.randomBytes(10).toString('hex')}`;
    const session = {
      sessionId,
      rootDir: canonicalRoot,
      createdAt: ts,
      lastAccessedAt: ts,
      expiresAt: ts + effectiveTtlMs,
      query,
      searchType,
      engine: outcome.engine,
      filesScanned: outcome.filesScanned,
      results: outcome.results
    };
    sessions.set(sessionId, session);

    return formatPaginatedResponse(session, offset, limit);
  }

  return {
    search,
    getSessionCount() {
      sweepExpired(now());
      return sessions.size;
    },
    hasSession(sessionId) {
      sweepExpired(now());
      return sessions.has(String(sessionId || '').trim());
    },
    clear() {
      sessions.clear();
    }
  };
}

module.exports = {
  SKIP_DIRS,
  SENSITIVE_FILE_RE,
  MAX_SESSION_RESULTS,
  MAX_SCAN_FILES,
  MAX_FILE_BYTES,
  isSensitivePath,
  compileFileGlob,
  assertSafeRegex,
  createSearchSessionManager
};
