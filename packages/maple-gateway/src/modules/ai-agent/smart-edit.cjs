'use strict';

// Smart Edit diagnostic and exact/EOL-normalized replacement helper for maple_code_edit_file.
// Never writes to disk; fuzzy matching is strictly diagnostic on exact-match failure.

const { scrubSecrets } = require('../../provider-credential-store.cjs');

const MAX_SCAN_LINES = 5000;
const MAX_NEEDLE_LINES = 60;
const MAX_CHAR_EDIT_LEN = 2000;
const MAX_DIFF_HINT_CHARS = 2000;
const MAX_DIFF_CHARS = 4000;
const MAX_EXPECTED_REPLACEMENTS = 1000;
const MAX_LINE_SCAN_CHARS = 500;
const PREFILTER_TOP_K = 16;
const EDIT_CANDIDATES_K = 5;
const BLOOM_SIZE = 4096;
const BLOOM_MASK = BLOOM_SIZE - 1;

function detectEol(text) {
  const str = String(text ?? '');
  let crlfCount = 0;
  let lfOnlyCount = 0;
  for (let i = 0; i < str.length; i++) {
    if (str.charCodeAt(i) === 10) {
      if (i > 0 && str.charCodeAt(i - 1) === 13) {
        crlfCount += 1;
      } else {
        lfOnlyCount += 1;
      }
    }
  }
  return crlfCount > 0 && crlfCount >= lfOnlyCount ? '\r\n' : '\n';
}

function normalizeEol(text, targetEol = '\n') {
  const norm = String(text ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  return targetEol === '\r\n' ? norm.replace(/\n/g, '\r\n') : norm;
}

function trigramHash(str, idx) {
  const c0 = str.charCodeAt(idx);
  const c1 = str.charCodeAt(idx + 1);
  const c2 = str.charCodeAt(idx + 2);
  return (((c0 * 65599 + c1) * 65599 + c2) >>> 0);
}

function collectTrigramSet(str) {
  const set = new Set();
  const limit = Math.min(str.length, MAX_CHAR_EDIT_LEN);
  for (let i = 0; i <= limit - 3; i++) {
    set.add(trigramHash(str, i));
  }
  return set;
}

function trigramJaccard(needleSet, candidateText) {
  if (needleSet.size === 0) return 0;
  const candSet = collectTrigramSet(candidateText);
  if (candSet.size === 0) return 0;
  let intersection = 0;
  for (const h of candSet) {
    if (needleSet.has(h)) intersection += 1;
  }
  const union = needleSet.size + candSet.size - intersection;
  return union > 0 ? intersection / union : 0;
}

function boundedLevenshtein(a, b, maxDist) {
  let lenA = a.length;
  let lenB = b.length;
  if (a === b) return 0;
  if (Math.abs(lenA - lenB) > maxDist) return maxDist + 1;

  // Trim common prefix and suffix to shrink DP matrix
  let prefix = 0;
  const minLen = Math.min(lenA, lenB);
  while (prefix < minLen && a.charCodeAt(prefix) === b.charCodeAt(prefix)) {
    prefix += 1;
  }
  while (lenA > prefix && lenB > prefix && a.charCodeAt(lenA - 1) === b.charCodeAt(lenB - 1)) {
    lenA -= 1;
    lenB -= 1;
  }

  const subA = a.slice(prefix, lenA);
  const subB = b.slice(prefix, lenB);
  let m = subA.length;
  let n = subB.length;
  if (m === 0) return n;
  if (n === 0) return m;

  // Ensure n <= m to minimize row buffer size
  let s1 = subA;
  let s2 = subB;
  if (n > m) {
    s1 = subB;
    s2 = subA;
    const tmp = m;
    m = n;
    n = tmp;
  }

  let prev = new Int32Array(n + 1);
  let curr = new Int32Array(n + 1);
  const INF = maxDist + 1;
  prev.fill(INF);
  curr.fill(INF);
  const initLimit = Math.min(n, maxDist);
  for (let j = 0; j <= initLimit; j++) prev[j] = j;

  for (let i = 1; i <= m; i++) {
    const jStart = Math.max(1, i - maxDist);
    const jEnd = Math.min(n, i + maxDist);
    if (jStart === 1) {
      curr[0] = i;
    } else {
      curr[jStart - 1] = INF;
    }
    if (jEnd === i + maxDist && jEnd <= n) {
      prev[jEnd] = INF;
    }

    let rowMin = INF;
    const ch1 = s1.charCodeAt(i - 1);
    for (let j = jStart; j <= jEnd; j++) {
      const cost = ch1 === s2.charCodeAt(j - 1) ? 0 : 1;
      const del = prev[j] + 1;
      const ins = curr[j - 1] + 1;
      const sub = prev[j - 1] + cost;
      const val = del < ins ? (del < sub ? del : sub) : (ins < sub ? ins : sub);
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) {
      return INF;
    }
    const swap = prev;
    prev = curr;
    curr = swap;
  }

  return prev[n];
}

function buildDiffHint(relPath, needleLines, matchedLines, startLine) {
  const lines = [`@@ -1,${needleLines.length} +${startLine},${matchedLines.length} (${relPath}) @@`];
  const maxLines = 25;
  for (const l of needleLines.slice(0, maxLines)) {
    lines.push(`- ${l}`);
  }
  if (needleLines.length > maxLines) {
    lines.push(`- ... (${needleLines.length - maxLines} more expected lines)`);
  }
  for (const l of matchedLines.slice(0, maxLines)) {
    lines.push(`+ ${l}`);
  }
  if (matchedLines.length > maxLines) {
    lines.push(`+ ... (${matchedLines.length - maxLines} more actual lines)`);
  }
  return scrubSecrets(lines.join('\n')).slice(0, MAX_DIFF_HINT_CHARS);
}

function findClosestBlock(normalizedFileText, normalizedNeedle, options = {}) {
  const normFile = normalizeEol(normalizedFileText, '\n');
  const normNeedle = normalizeEol(normalizedNeedle, '\n');
  if (!normFile || !normNeedle) return null;

  const relPath = String(options?.relPath || 'file');
  let fileLines = normFile.split('\n');
  if (fileLines.length > MAX_SCAN_LINES) {
    fileLines = fileLines.slice(0, MAX_SCAN_LINES);
  }
  if (fileLines.length === 0) return null;

  let needleLines = normNeedle.split('\n');
  if (needleLines.length > MAX_NEEDLE_LINES) {
    needleLines = needleLines.slice(0, MAX_NEEDLE_LINES);
  }
  if (needleLines.length === 0) return null;

  const effectiveNeedle = needleLines.join('\n');
  const fullNeedleLen = effectiveNeedle.length;
  const boundedNeedle = effectiveNeedle.slice(0, MAX_CHAR_EDIT_LEN);
  const needleTrigrams = collectTrigramSet(boundedNeedle);
  const bloom = new Uint8Array(BLOOM_SIZE);
  for (const h of needleTrigrams) {
    bloom[h & BLOOM_MASK] = 1;
  }

  const effMinWin = Math.min(fileLines.length, Math.max(1, needleLines.length - 1));
  const maxWin = Math.min(MAX_NEEDLE_LINES, fileLines.length, needleLines.length + 1);

  const numLines = fileLines.length;
  const prefHits = new Int32Array(numLines + 1);
  const prefTri = new Int32Array(numLines + 1);
  const prefChars = new Int32Array(numLines + 1);
  const hasTrigrams = needleTrigrams.size > 0;

  for (let i = 0; i < numLines; i++) {
    const line = fileLines[i];
    const scanLen = Math.min(line.length, MAX_LINE_SCAN_CHARS);
    let hits = 0;
    let triCount = 0;
    if (hasTrigrams && scanLen >= 3) {
      const step = scanLen > 48 ? 2 : 1;
      const limit = scanLen - 2;
      for (let j = 0; j < limit; j += step) {
        hits += bloom[trigramHash(line, j) & BLOOM_MASK];
        triCount += 1;
      }
    } else if (fullNeedleLen > 0 && fullNeedleLen < 3 && line.includes(boundedNeedle)) {
      hits = 1;
    }
    prefHits[i + 1] = prefHits[i] + hits;
    prefTri[i + 1] = prefTri[i] + triCount;
    prefChars[i + 1] = prefChars[i] + line.length + 1;
  }

  // Prefilter top candidate windows in O(numLines * 3)
  const topCandidates = [];
  let minTopApprox = -1;

  for (let k = effMinWin; k <= maxWin; k++) {
    const maxStart = numLines - k;
    for (let start = 0; start <= maxStart; start++) {
      const wHits = prefHits[start + k] - prefHits[start];
      const wTri = prefTri[start + k] - prefTri[start];
      const wChars = Math.max(0, prefChars[start + k] - prefChars[start] - 1);
      const lenPenalty = Math.abs(wChars - fullNeedleLen) * 0.25;
      const approx = (wHits + 1) / (wTri + needleTrigrams.size + lenPenalty + 1);

      if (topCandidates.length < PREFILTER_TOP_K || approx > minTopApprox) {
        topCandidates.push({ start, k, approx });
        if (topCandidates.length > PREFILTER_TOP_K * 2) {
          topCandidates.sort((x, y) => y.approx - x.approx);
          topCandidates.length = PREFILTER_TOP_K;
          minTopApprox = topCandidates[topCandidates.length - 1].approx;
        }
      }
    }
  }

  if (topCandidates.length === 0) return null;

  topCandidates.sort((x, y) => y.approx - x.approx);
  if (topCandidates.length > PREFILTER_TOP_K) {
    topCandidates.length = PREFILTER_TOP_K;
  }

  // Re-rank top candidates with exact deduplicated trigram Jaccard
  const scoredCandidates = topCandidates.map(c => {
    const slice = fileLines.slice(c.start, c.start + c.k);
    const text = slice.join('\n');
    const boundedText = text.slice(0, MAX_CHAR_EDIT_LEN);
    const jaccard = hasTrigrams ? trigramJaccard(needleTrigrams, boundedText) : c.approx;
    return { ...c, slice, text, boundedText, jaccard };
  });

  scoredCandidates.sort((x, y) => {
    if (y.jaccard !== x.jaccard) return y.jaccard - x.jaccard;
    return y.approx - x.approx;
  });

  const evalPool = scoredCandidates.slice(0, EDIT_CANDIDATES_K);
  let best = null;
  let bestScore = -1;

  for (const cand of evalPool) {
    const maxLen = Math.max(boundedNeedle.length, cand.boundedText.length);
    let score = 0;
    if (maxLen === 0) {
      score = 1;
    } else if (hasTrigrams && maxLen > 500 && cand.jaccard < 0.15) {
      continue;
    } else {
      const currentLimit = bestScore > 0 ? Math.floor((1 - bestScore) * maxLen) : maxLen;
      const bandCap = maxLen > 500 ? Math.min(currentLimit, Math.floor(maxLen * 0.4), 250) : currentLimit;
      const dist = boundedLevenshtein(boundedNeedle, cand.boundedText, bandCap);
      if (dist > bandCap) continue;
      score = Math.max(0, 1 - dist / maxLen);
    }

    const lineDiff = Math.abs(cand.k - needleLines.length);
    const bestLineDiff = best ? Math.abs(best.k - needleLines.length) : Infinity;
    if (
      best === null ||
      score > bestScore ||
      (score === bestScore && lineDiff < bestLineDiff) ||
      (score === bestScore && lineDiff === bestLineDiff && cand.start < best.start)
    ) {
      best = cand;
      bestScore = score;
    }
  }

  // Fallback when all large candidates exceeded the fast edit band (low-similarity file)
  if (!best && evalPool.length > 0) {
    for (const cand of evalPool.slice(0, 2)) {
      const sampleA = boundedNeedle.slice(0, 400);
      const sampleB = cand.boundedText.slice(0, 400);
      const sampleMax = Math.max(sampleA.length, sampleB.length);
      const sampleDist = sampleMax > 0 ? boundedLevenshtein(sampleA, sampleB, sampleMax) : 0;
      const sampleCharSim = sampleMax > 0 ? Math.max(0, 1 - sampleDist / sampleMax) : 1;
      const score = Math.max(cand.jaccard, sampleCharSim * 0.7 + cand.jaccard * 0.3);
      if (best === null || score > bestScore) {
        best = cand;
        bestScore = score;
      }
    }
  }

  if (!best) return null;

  const startLine = best.start + 1;
  const endLine = best.start + best.k;
  const roundedScore = Math.round(Math.max(0, Math.min(1, bestScore)) * 1000) / 1000;

  return {
    startLine,
    endLine,
    score: roundedScore,
    matchedText: scrubSecrets(best.text).slice(0, MAX_DIFF_CHARS),
    diffHint: buildDiffHint(relPath, needleLines, best.slice, startLine)
  };
}

function buildUnifiedDiff(relPath, normOld, normNew, matchLines) {
  const oldLines = normOld.split('\n').slice(0, 40);
  const newLines = normNew.split('\n').slice(0, 40);
  const firstLine = matchLines.length > 0 ? matchLines[0] : 1;
  const lines = [
    `--- a/${relPath}`,
    `+++ b/${relPath}`,
    `@@ -${firstLine},${oldLines.length} +${firstLine},${newLines.length} @@`
  ];
  if (matchLines.length > 1) {
    lines.push(`# ${matchLines.length} replacements at lines: ${matchLines.slice(0, 20).join(', ')}`);
  }
  for (const l of oldLines) lines.push(`- ${l}`);
  for (const l of newLines) lines.push(`+ ${l}`);
  return scrubSecrets(lines.join('\n')).slice(0, MAX_DIFF_CHARS);
}

function applySmartEdit({
  fileText = '',
  oldText = '',
  newText = '',
  expectedReplacements = 1,
  relPath = 'file'
} = {}) {
  const rawFile = String(fileText ?? '');
  const rawOld = String(oldText ?? '');
  const rawNew = String(newText ?? '');
  const originalEol = detectEol(rawFile);
  const eolLabel = originalEol === '\r\n' ? 'CRLF' : 'LF';

  if (!rawOld) {
    return {
      ok: false,
      errorCode: 'oldText_required',
      expectedReplacements,
      actualReplacements: 0,
      matchLines: [],
      eol: eolLabel,
      closestMatch: null
    };
  }

  if (
    !Number.isInteger(expectedReplacements) ||
    expectedReplacements < 1 ||
    expectedReplacements > MAX_EXPECTED_REPLACEMENTS
  ) {
    return {
      ok: false,
      errorCode: 'invalid_expected_replacements',
      expectedReplacements,
      actualReplacements: 0,
      matchLines: [],
      eol: eolLabel,
      closestMatch: null
    };
  }

  const normFile = normalizeEol(rawFile, '\n');
  const normOld = normalizeEol(rawOld, '\n');
  const normNew = normalizeEol(rawNew, '\n');

  const matches = [];
  let searchFrom = 0;
  let currentLine = 1;
  let lineScanPos = 0;

  while (searchFrom <= normFile.length - normOld.length) {
    const idx = normFile.indexOf(normOld, searchFrom);
    if (idx === -1) break;
    while (lineScanPos < idx) {
      if (normFile.charCodeAt(lineScanPos) === 10) {
        currentLine += 1;
      }
      lineScanPos += 1;
    }
    matches.push({ index: idx, line: currentLine });
    searchFrom = idx + normOld.length;
  }

  if (matches.length === 0) {
    return {
      ok: false,
      errorCode: 'oldText_not_found_in_file',
      expectedReplacements,
      actualReplacements: 0,
      matchLines: [],
      eol: eolLabel,
      closestMatch: findClosestBlock(normFile, normOld, { relPath })
    };
  }

  if (matches.length !== expectedReplacements) {
    const errorCode = expectedReplacements === 1 && matches.length > 1
      ? 'oldText_matches_multiple_locations'
      : 'unexpected_replacement_count';
    return {
      ok: false,
      errorCode,
      expectedReplacements,
      actualReplacements: matches.length,
      matchLines: matches.map(m => m.line).slice(0, 50),
      eol: eolLabel,
      closestMatch: null
    };
  }

  const parts = [];
  let cursor = 0;
  for (const m of matches) {
    parts.push(normFile.slice(cursor, m.index), normNew);
    cursor = m.index + normOld.length;
  }
  parts.push(normFile.slice(cursor));
  const normAfter = parts.join('');
  const afterText = normalizeEol(normAfter, originalEol);
  const matchLines = matches.map(m => m.line);
  const diff = buildUnifiedDiff(relPath, normOld, normNew, matchLines);

  return {
    ok: true,
    afterText,
    replacements: matches.length,
    matchLines,
    eol: eolLabel,
    diff
  };
}

module.exports = {
  MAX_SCAN_LINES,
  MAX_NEEDLE_LINES,
  MAX_CHAR_EDIT_LEN,
  detectEol,
  normalizeEol,
  findClosestBlock,
  applySmartEdit
};
