'use strict';
// Pure-Node bounded multi-format document reader (.docx, .xlsx, .pdf).
// Security invariants:
// - Zero npm dependencies (Node >= 22 built-ins only)
// - Defense-in-depth sensitive path blocking (isSensitivePath)
// - Pre-read file size check (MAX_DOCUMENT_FILE_BYTES = 16 MiB)
// - Pure-Node ZIP Central Directory parser with strict entry count, per-entry,
//   total decompressed size, and compression ratio (zip-bomb) caps
// - Selective XML-only decompression so embedded binary media does not trip caps
// - Secret scrubbing on all extracted text and fallback messages

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { scrubSecrets } = require('../../provider-credential-store.cjs');

const SUPPORTED_DOC_EXTENSIONS = Object.freeze(new Set(['.docx', '.xlsx', '.pdf']));

const MAX_DOCUMENT_FILE_BYTES = 16 * 1024 * 1024; // 16 MiB
const MAX_ZIP_ENTRIES = 512;
const MAX_ENTRY_UNCOMPRESSED_BYTES = 8 * 1024 * 1024; // 8 MiB
const MAX_TOTAL_UNCOMPRESSED_BYTES = 24 * 1024 * 1024; // 24 MiB
const MAX_COMPRESSION_RATIO = 100;
const RATIO_CHECK_MIN_BYTES = 64 * 1024; // 64 KiB
const DEFAULT_MAX_READ_BYTES = 64 * 1024; // 64 KiB

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;

const SENSITIVE_FILE_RE = /(^|[\\/])(\.env(\..+)?|id_rsa|id_ed25519|.*\.pem|.*\.key|.*\.p12|.*\.pfx|.*\.dpapi|maple-control-bootstrap\.token|supervisor-control\.token|credentials\.json|secrets\.json|plugin-secrets\.json|hub-clients\.json|oauth-store\.json|ai-providers\.json|secret-vault\.json|\.npmrc|\.netrc)$/i;

function isSensitivePath(relOrAbsPath) {
  return SENSITIVE_FILE_RE.test(String(relOrAbsPath || ''));
}

function isSupportedDocumentPath(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) return false;
  const ext = path.extname(filePath.trim()).toLowerCase();
  return SUPPORTED_DOC_EXTENSIONS.has(ext);
}

function decodeXmlEntities(str) {
  if (!str || typeof str !== 'string') return '';
  return str.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (full, entity) => {
    switch (entity) {
      case 'amp': return '&';
      case 'lt': return '<';
      case 'gt': return '>';
      case 'quot': return '"';
      case 'apos': return "'";
      default: {
        let cp = -1;
        if (entity.startsWith('#x') || entity.startsWith('#X')) {
          cp = Number.parseInt(entity.slice(2), 16);
        } else if (entity.startsWith('#')) {
          cp = Number.parseInt(entity.slice(1), 10);
        }
        if (Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff) {
          try {
            return String.fromCodePoint(cp);
          } catch {
            return full;
          }
        }
        return full;
      }
    }
  });
}

function findZipEocdOffset(buf) {
  const minOffset = Math.max(0, buf.length - 65557);
  let fallback = -1;
  for (let pos = buf.length - 22; pos >= minOffset; pos -= 1) {
    if (buf.readUInt32LE(pos) === EOCD_SIG) {
      const commentLen = buf.readUInt16LE(pos + 20);
      if (pos + 22 + commentLen === buf.length) {
        return pos;
      }
      if (fallback === -1 && pos + 22 + commentLen <= buf.length) {
        fallback = pos;
      }
    }
  }
  return fallback;
}

function isSafeZipEntryName(name) {
  if (!name || name.includes('\0')) return false;
  if (name.startsWith('/') || name.startsWith('\\')) return false;
  if (/^[a-zA-Z]:/.test(name)) return false;
  const parts = name.split(/[\\/]/);
  for (const part of parts) {
    if (part === '..') return false;
  }
  return true;
}

function parseZipCentralDirectory(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) {
    throw new Error('invalid_zip_archive');
  }
  const eocdPos = findZipEocdOffset(buf);
  if (eocdPos < 0) {
    throw new Error('invalid_zip_archive');
  }
  const diskNum = buf.readUInt16LE(eocdPos + 4);
  const cdDisk = buf.readUInt16LE(eocdPos + 6);
  const totalEntries = buf.readUInt16LE(eocdPos + 10);
  const cdSize = buf.readUInt32LE(eocdPos + 12);
  const cdOffset = buf.readUInt32LE(eocdPos + 16);

  if (diskNum !== 0 || cdDisk !== 0) {
    throw new Error('invalid_zip_archive');
  }
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error('unsupported_zip64_archive');
  }
  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new Error('zip_too_many_entries');
  }
  if (cdOffset + cdSize > eocdPos) {
    throw new Error('invalid_zip_archive');
  }

  const entries = [];
  let cursor = cdOffset;
  const cdEnd = cdOffset + cdSize;
  while (cursor < cdEnd) {
    if (cursor + 46 > cdEnd || buf.readUInt32LE(cursor) !== CD_SIG) {
      throw new Error('invalid_zip_archive');
    }
    const flags = buf.readUInt16LE(cursor + 8);
    const method = buf.readUInt16LE(cursor + 10);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);

    const recordEnd = cursor + 46 + nameLen + extraLen + commentLen;
    if (recordEnd > cdEnd) {
      throw new Error('invalid_zip_archive');
    }
    if ((flags & 0x01) !== 0) {
      throw new Error('encrypted_archive_unsupported');
    }

    const name = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    if (!isSafeZipEntryName(name)) {
      throw new Error('invalid_zip_entry_path');
    }

    entries.push({
      name: name.replace(/\\/g, '/'),
      flags,
      method,
      compressedSize,
      uncompressedSize,
      localHeaderOffset
    });
    if (entries.length > MAX_ZIP_ENTRIES) {
      throw new Error('zip_too_many_entries');
    }
    cursor = recordEnd;
  }

  return entries;
}

function extractSelectedZipEntries(buf, shouldExtract) {
  const entries = parseZipCentralDirectory(buf);
  const result = new Map();
  let totalUncompressed = 0;

  for (const entry of entries) {
    if (entry.name.endsWith('/')) continue;
    if (!shouldExtract(entry.name)) continue;

    if (entry.method !== 0 && entry.method !== 8) {
      throw new Error('unsupported_zip_compression');
    }
    if (entry.uncompressedSize > MAX_ENTRY_UNCOMPRESSED_BYTES) {
      if (entry.compressedSize > 0 && (entry.uncompressedSize / entry.compressedSize) > MAX_COMPRESSION_RATIO) {
        throw new Error('zip_bomb_detected');
      }
      throw new Error('zip_entry_exceeds_size_limit');
    }
    if (
      entry.compressedSize > 0 &&
      entry.uncompressedSize > RATIO_CHECK_MIN_BYTES &&
      (entry.uncompressedSize / entry.compressedSize) > MAX_COMPRESSION_RATIO
    ) {
      throw new Error('zip_bomb_detected');
    }

    const lfhOff = entry.localHeaderOffset;
    if (lfhOff + 30 > buf.length || buf.readUInt32LE(lfhOff) !== LFH_SIG) {
      throw new Error('invalid_zip_archive');
    }
    const lfhNameLen = buf.readUInt16LE(lfhOff + 26);
    const lfhExtraLen = buf.readUInt16LE(lfhOff + 28);
    const dataStart = lfhOff + 30 + lfhNameLen + lfhExtraLen;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataStart > buf.length || dataEnd > buf.length || dataEnd < dataStart) {
      throw new Error('invalid_zip_archive');
    }

    const compressedSlice = buf.subarray(dataStart, dataEnd);
    let outBuf;
    if (entry.method === 0) {
      outBuf = compressedSlice;
    } else {
      try {
        outBuf = zlib.inflateRawSync(compressedSlice, { maxOutputLength: MAX_ENTRY_UNCOMPRESSED_BYTES });
      } catch (err) {
        if (err && (err.code === 'ERR_BUFFER_TOO_LARGE' || /maxOutputLength|output length/i.test(String(err.message || '')))) {
          if (compressedSlice.length > 0 && (MAX_ENTRY_UNCOMPRESSED_BYTES / compressedSlice.length) > MAX_COMPRESSION_RATIO) {
            throw new Error('zip_bomb_detected');
          }
          throw new Error('zip_entry_exceeds_size_limit');
        }
        throw new Error('invalid_zip_entry');
      }
    }

    if (outBuf.length > MAX_ENTRY_UNCOMPRESSED_BYTES) {
      throw new Error('zip_entry_exceeds_size_limit');
    }
    if (
      entry.compressedSize > 0 &&
      outBuf.length > RATIO_CHECK_MIN_BYTES &&
      (outBuf.length / entry.compressedSize) > MAX_COMPRESSION_RATIO
    ) {
      throw new Error('zip_bomb_detected');
    }

    totalUncompressed += outBuf.length;
    if (totalUncompressed > MAX_TOTAL_UNCOMPRESSED_BYTES) {
      throw new Error('zip_total_exceeds_size_limit');
    }

    result.set(entry.name, outBuf);
  }

  return result;
}

function extractWordXmlText(xml) {
  if (!xml || typeof xml !== 'string') return '';
  const out = [];
  let i = 0;
  let ignoreDepth = 0;
  let inTextDepth = 0;
  const ignoreTags = new Set(['w:instrText', 'w:delText', 'w:fldData', 'w:docPart', 'w:pPr', 'w:rPr', 'w:sectPr', 'w:tblPr', 'w:tcPr', 'w:trPr']);

  function appendText(piece) {
    if (!piece) return;
    out.push(piece);
  }

  while (i < xml.length) {
    const lt = xml.indexOf('<', i);
    if (lt === -1) {
      if (ignoreDepth === 0) {
        const raw = xml.slice(i);
        if (inTextDepth > 0 || raw.trim().length > 0) {
          appendText(decodeXmlEntities(raw));
        }
      }
      break;
    }
    if (lt > i && ignoreDepth === 0) {
      const raw = xml.slice(i, lt);
      if (inTextDepth > 0 || raw.trim().length > 0) {
        appendText(decodeXmlEntities(raw));
      }
    }
    const gt = xml.indexOf('>', lt + 1);
    if (gt === -1) break;
    const rawTag = xml.slice(lt + 1, gt).trim();
    i = gt + 1;

    if (!rawTag || rawTag.startsWith('?') || rawTag.startsWith('!')) continue;
    const isClosing = rawTag.startsWith('/');
    const isSelfClosing = rawTag.endsWith('/');
    const tagBody = rawTag.replace(/^\/|\/$/g, '').trim();
    const spaceIdx = tagBody.search(/[\s\r\n\t]/);
    const tagName = spaceIdx === -1 ? tagBody : tagBody.slice(0, spaceIdx);

    if (ignoreTags.has(tagName)) {
      if (isClosing) {
        ignoreDepth = Math.max(0, ignoreDepth - 1);
      } else if (!isSelfClosing) {
        ignoreDepth += 1;
      }
      continue;
    }
    if (ignoreDepth > 0) continue;

    if (tagName === 'w:t') {
      if (isClosing) {
        inTextDepth = Math.max(0, inTextDepth - 1);
      } else if (!isSelfClosing) {
        inTextDepth += 1;
      }
    } else if (tagName === 'w:tab' && !isClosing) {
      appendText('\t');
    } else if ((tagName === 'w:br' || tagName === 'w:cr') && !isClosing) {
      appendText('\n');
    } else if (tagName === 'w:p' && isClosing) {
      appendText('\n');
    } else if (tagName === 'w:tc' && isClosing) {
      if (out.length > 0 && out[out.length - 1] === '\n') {
        out[out.length - 1] = '\t';
      } else {
        appendText('\t');
      }
    } else if (tagName === 'w:tr' && isClosing) {
      if (out.length > 0 && out[out.length - 1] === '\t') {
        out[out.length - 1] = '\n';
      } else {
        appendText('\n');
      }
    }
  }

  return out
    .join('')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function naturalEntryNumber(name) {
  const m = /(\d+)\.xml$/i.exec(name);
  return m ? Number.parseInt(m[1], 10) : Number.MAX_SAFE_INTEGER;
}

function readDocxBuffer(buf) {
  const files = extractSelectedZipEntries(buf, name => {
    const lower = name.toLowerCase();
    return (
      lower === 'word/document.xml' ||
      /^word\/header\d*\.xml$/.test(lower) ||
      /^word\/footer\d*\.xml$/.test(lower)
    );
  });

  const docBuf = files.get('word/document.xml');
  if (!docBuf) {
    throw new Error('invalid_docx_archive');
  }

  const headerKeys = [...files.keys()]
    .filter(k => /^word\/header\d*\.xml$/i.test(k))
    .sort((a, b) => naturalEntryNumber(a) - naturalEntryNumber(b) || a.localeCompare(b));
  const footerKeys = [...files.keys()]
    .filter(k => /^word\/footer\d*\.xml$/i.test(k))
    .sort((a, b) => naturalEntryNumber(a) - naturalEntryNumber(b) || a.localeCompare(b));

  const sections = [];
  for (const hk of headerKeys) {
    const ht = extractWordXmlText(files.get(hk).toString('utf8'));
    if (ht) sections.push(ht);
  }
  const bodyText = extractWordXmlText(docBuf.toString('utf8'));
  if (bodyText) sections.push(bodyText);
  for (const fk of footerKeys) {
    const ft = extractWordXmlText(files.get(fk).toString('utf8'));
    if (ft) sections.push(ft);
  }

  const text = scrubSecrets(sections.join('\n\n').trim());
  return { ok: true, format: 'docx', text };
}

function parseXmlAttributes(attrText) {
  const attrs = Object.create(null);
  if (!attrText) return attrs;
  const re = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(attrText)) !== null) {
    attrs[m[1]] = decodeXmlEntities(m[2] !== undefined ? m[2] : m[3]);
  }
  return attrs;
}

function parseSharedStringsXml(xml) {
  if (!xml) return [];
  const strings = [];
  const siRe = /<(?:\w+:)?si(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?si>/g;
  let m;
  while ((m = siRe.exec(xml)) !== null) {
    // Strip phonetic ruby annotations (<rPh>...</rPh>) before collecting <t> runs
    const cleanedSi = m[1].replace(/<(?:\w+:)?rPh(?:\s[^>]*)?>[\s\S]*?<\/(?:\w+:)?rPh>/g, '');
    const tRe = /<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g;
    let parts = '';
    let tm;
    while ((tm = tRe.exec(cleanedSi)) !== null) {
      parts += decodeXmlEntities(tm[1]);
    }
    strings.push(parts);
  }
  return strings;
}

function parseWorkbookSheetNames(workbookXml, relsXml) {
  const relTargets = new Map();
  if (relsXml) {
    const relRe = /<Relationship\b([^>]*?)\/?>/g;
    let rm;
    while ((rm = relRe.exec(relsXml)) !== null) {
      const attrs = parseXmlAttributes(rm[1]);
      if (attrs.Id && attrs.Target) {
        let target = attrs.Target.replace(/\\/g, '/').replace(/^\/+/, '');
        if (!target.startsWith('xl/')) {
          target = `xl/${target}`;
        }
        relTargets.set(attrs.Id, target);
      }
    }
  }

  const byPath = new Map();
  const orderedNames = [];
  if (workbookXml) {
    const sheetRe = /<(?:\w+:)?sheet\b([^>]*?)\/?>/g;
    let sm;
    while ((sm = sheetRe.exec(workbookXml)) !== null) {
      const attrs = parseXmlAttributes(sm[1]);
      const name = attrs.name || `Sheet ${orderedNames.length + 1}`;
      orderedNames.push(name);
      const rid = attrs['r:id'] || attrs.id;
      if (rid && relTargets.has(rid)) {
        byPath.set(relTargets.get(rid), name);
      }
    }
  }
  return { byPath, orderedNames };
}

const MAX_XLSX_COL_INDEX = 16383; // Excel max column XFD (0-indexed)

function colRefToIndex(ref) {
  if (!ref || typeof ref !== 'string') return -1;
  const m = /^([A-Za-z]+)\d+$/.exec(ref.trim());
  if (!m || m[1].length > 3) return -1;
  const letters = m[1].toUpperCase();
  let col = 0;
  for (let i = 0; i < letters.length; i += 1) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  const idx = col - 1;
  return idx >= 0 && idx <= MAX_XLSX_COL_INDEX ? idx : -1;
}

function parseWorksheetRows(xml, sharedStrings) {
  const rows = [];
  const rowRe = /<(?:\w+:)?row(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?row>/g;
  let rm;
  while ((rm = rowRe.exec(xml)) !== null) {
    const rowContent = rm[1];
    const cells = [];
    const cellRe = /<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g;
    let cm;
    let seqCol = 0;
    while ((cm = cellRe.exec(rowContent)) !== null) {
      const attrs = parseXmlAttributes(cm[1]);
      const inner = cm[2] || '';
      const cellType = attrs.t || 'n';
      const hasRef = typeof attrs.r === 'string' && attrs.r.trim().length > 0;
      const parsedIdx = hasRef ? colRefToIndex(attrs.r) : -1;
      if (hasRef && parsedIdx < 0) continue;
      const colIdx = hasRef ? parsedIdx : seqCol;
      if (colIdx < 0 || colIdx > MAX_XLSX_COL_INDEX) continue;
      seqCol = colIdx + 1;

      let value = '';
      if (cellType === 'inlineStr') {
        const tRe = /<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g;
        let tm;
        while ((tm = tRe.exec(inner)) !== null) {
          value += decodeXmlEntities(tm[1]);
        }
      } else {
        const vm = /<(?:\w+:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?v>/.exec(inner);
        const rawV = vm ? decodeXmlEntities(vm[1]) : '';
        if (cellType === 's') {
          const sIdx = Number.parseInt(rawV, 10);
          value = Number.isInteger(sIdx) && sIdx >= 0 && sIdx < sharedStrings.length ? sharedStrings[sIdx] : '';
        } else if (cellType === 'b') {
          value = (rawV === '1' || rawV.toLowerCase() === 'true') ? 'TRUE' : 'FALSE';
        } else {
          value = rawV;
        }
      }

      while (cells.length <= colIdx) {
        cells.push('');
      }
      cells[colIdx] = String(value).replace(/\r?\n/g, ' ');
    }

    while (cells.length > 0 && cells[cells.length - 1] === '') {
      cells.pop();
    }
    if (cells.length > 0) {
      rows.push(cells.join('\t'));
    }
  }
  return rows;
}

function readXlsxBuffer(buf) {
  const files = extractSelectedZipEntries(buf, name => {
    const lower = name.toLowerCase();
    return (
      lower === 'xl/sharedstrings.xml' ||
      lower === 'xl/workbook.xml' ||
      lower === 'xl/_rels/workbook.xml.rels' ||
      /^xl\/worksheets\/[^/]+\.xml$/.test(lower)
    );
  });

  const sheetPaths = [...files.keys()]
    .filter(k => /^xl\/worksheets\/[^/]+\.xml$/i.test(k))
    .sort((a, b) => naturalEntryNumber(a) - naturalEntryNumber(b) || a.localeCompare(b));

  if (sheetPaths.length === 0) {
    throw new Error('invalid_xlsx_archive');
  }

  let sharedStringsXml = null;
  let workbookXml = null;
  let relsXml = null;
  for (const [k, v] of files.entries()) {
    const lk = k.toLowerCase();
    if (lk === 'xl/sharedstrings.xml') sharedStringsXml = v.toString('utf8');
    else if (lk === 'xl/workbook.xml') workbookXml = v.toString('utf8');
    else if (lk === 'xl/_rels/workbook.xml.rels') relsXml = v.toString('utf8');
  }

  const sharedStrings = parseSharedStringsXml(sharedStringsXml);
  const { byPath, orderedNames } = parseWorkbookSheetNames(workbookXml, relsXml);

  const outSections = [];
  for (let idx = 0; idx < sheetPaths.length; idx += 1) {
    const sheetPath = sheetPaths[idx];
    const sheetName = byPath.get(sheetPath) || orderedNames[idx] || `Sheet ${idx + 1}`;
    const rows = parseWorksheetRows(files.get(sheetPath).toString('utf8'), sharedStrings);
    const body = rows.length > 0 ? rows.join('\n') : '(empty)';
    outSections.push(`--- Sheet: ${sheetName} ---\n${body}`);
  }

  const text = scrubSecrets(outSections.join('\n\n'));
  return { ok: true, format: 'xlsx', text };
}

function findPdfStreamsAndNonStreamRanges(buf) {
  const streams = [];
  const nonStreamSlices = [];
  let cursor = 0;

  while (cursor < buf.length) {
    const idx = buf.indexOf('stream', cursor);
    if (idx === -1) break;

    const prevByte = idx > 0 ? buf[idx - 1] : 0x20;
    const isKeywordBoundary = (
      prevByte === 0x0a || prevByte === 0x0d || prevByte === 0x20 ||
      prevByte === 0x09 || prevByte === 0x3e || prevByte === 0x5d || idx === 0
    );
    if (!isKeywordBoundary) {
      cursor = idx + 6;
      continue;
    }

    let dataStart = -1;
    if (buf[idx + 6] === 0x0d && buf[idx + 7] === 0x0a) {
      dataStart = idx + 8;
    } else if (buf[idx + 6] === 0x0a) {
      dataStart = idx + 7;
    } else if (buf[idx + 6] === 0x0d) {
      dataStart = idx + 7;
    }
    if (dataStart === -1) {
      cursor = idx + 6;
      continue;
    }

    const endIdx = buf.indexOf('endstream', dataStart);
    if (endIdx === -1) {
      cursor = dataStart;
      continue;
    }

    nonStreamSlices.push(buf.subarray(cursor, idx));
    const dictStart = Math.max(0, idx - 2048);
    const dictText = buf.subarray(dictStart, idx).toString('latin1');
    let dataEnd = endIdx;
    if (dataEnd > dataStart && buf[dataEnd - 1] === 0x0a) dataEnd -= 1;
    if (dataEnd > dataStart && buf[dataEnd - 1] === 0x0d) dataEnd -= 1;

    streams.push({ dictText, data: buf.subarray(dataStart, dataEnd) });
    cursor = endIdx + 9;
  }

  if (cursor < buf.length) {
    nonStreamSlices.push(buf.subarray(cursor));
  }

  return { streams, nonStreamSlices };
}

function decodePdfLiteralString(raw) {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    if (i + 1 >= raw.length) break;
    const next = raw[i + 1];
    if (next === 'n') { out += '\n'; i += 1; }
    else if (next === 'r') { out += '\r'; i += 1; }
    else if (next === 't') { out += '\t'; i += 1; }
    else if (next === 'b') { out += '\b'; i += 1; }
    else if (next === 'f') { out += '\f'; i += 1; }
    else if (next === '(' || next === ')' || next === '\\') { out += next; i += 1; }
    else if (next === '\r') {
      i += raw[i + 2] === '\n' ? 2 : 1;
    } else if (next === '\n') {
      i += 1;
    } else if (next >= '0' && next <= '7') {
      let oct = next;
      if (i + 2 < raw.length && raw[i + 2] >= '0' && raw[i + 2] <= '7') {
        oct += raw[i + 2];
        if (i + 3 < raw.length && raw[i + 3] >= '0' && raw[i + 3] <= '7') {
          oct += raw[i + 3];
          i += 3;
        } else {
          i += 2;
        }
      } else {
        i += 1;
      }
      out += String.fromCharCode(Number.parseInt(oct, 8) & 0xff);
    } else {
      out += next;
      i += 1;
    }
  }
  if (out.length >= 2 && out.charCodeAt(0) === 0xfe && out.charCodeAt(1) === 0xff) {
    return decodeUtf16BeBytes(Buffer.from(out, 'latin1').subarray(2));
  }
  return out;
}

function decodeUtf16BeBytes(byteBuf) {
  let text = '';
  for (let i = 0; i + 1 < byteBuf.length; i += 2) {
    const code = (byteBuf[i] << 8) | byteBuf[i + 1];
    text += String.fromCharCode(code);
  }
  return text;
}

function decodePdfHexString(hexRaw) {
  const clean = hexRaw.replace(/\s+/g, '');
  if (!clean) return '';
  const padded = clean.length % 2 === 1 ? `${clean}0` : clean;
  if (!/^[0-9a-fA-F]+$/.test(padded)) return '';
  const bytes = Buffer.from(padded, 'hex');
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return decodeUtf16BeBytes(bytes.subarray(2));
  }
  return bytes.toString('latin1');
}

function extractTextFromPdfContentStream(contentStr) {
  const chunks = [];
  let inTextObj = false;
  let stack = [];
  let lastTmY = null;
  let i = 0;
  const len = contentStr.length;

  function appendOutput(s) {
    if (!s) return;
    chunks.push(s);
  }

  function ensureNewline() {
    if (chunks.length === 0) return;
    const last = chunks[chunks.length - 1];
    if (!last.endsWith('\n')) chunks.push('\n');
  }

  function ensureSpace() {
    if (chunks.length === 0) return;
    const last = chunks[chunks.length - 1];
    if (!last.endsWith(' ') && !last.endsWith('\n') && !last.endsWith('\t')) {
      chunks.push(' ');
    }
  }

  function readNextToken() {
    while (i < len) {
      const code = contentStr.charCodeAt(i);
      if (code === 0x25) { // % comment
        const nl = contentStr.indexOf('\n', i);
        i = nl === -1 ? len : nl + 1;
        continue;
      }
      if (code <= 0x20) {
        i += 1;
        continue;
      }
      break;
    }
    if (i >= len) return null;

    const ch = contentStr[i];
    if (ch === '(') {
      i += 1;
      let depth = 1;
      const start = i;
      while (i < len && depth > 0) {
        const c = contentStr[i];
        if (c === '\\') {
          i += 2;
          continue;
        }
        if (c === '(') depth += 1;
        else if (c === ')') depth -= 1;
        i += 1;
      }
      const end = depth === 0 ? i - 1 : i;
      return { type: 'string', value: decodePdfLiteralString(contentStr.slice(start, end)) };
    }

    if (ch === '<') {
      if (contentStr[i + 1] === '<') {
        i += 2;
        return { type: 'op', value: '<<' };
      }
      i += 1;
      const close = contentStr.indexOf('>', i);
      const end = close === -1 ? len : close;
      const hex = contentStr.slice(i, end);
      i = close === -1 ? len : close + 1;
      return { type: 'string', value: decodePdfHexString(hex) };
    }

    if (ch === '>') {
      if (contentStr[i + 1] === '>') {
        i += 2;
        return { type: 'op', value: '>>' };
      }
      i += 1;
      return { type: 'op', value: '>' };
    }

    if (ch === '[') {
      i += 1;
      const arr = [];
      while (i < len) {
        const sub = readNextToken();
        if (!sub || (sub.type === 'op' && sub.value === ']')) break;
        arr.push(sub);
      }
      return { type: 'array', value: arr };
    }

    if (ch === ']') {
      i += 1;
      return { type: 'op', value: ']' };
    }

    if (ch === '/') {
      i += 1;
      const start = i;
      while (i < len) {
        const c = contentStr.charCodeAt(i);
        if (c <= 0x20 || '()<>[]{}/%'.includes(contentStr[i])) break;
        i += 1;
      }
      return { type: 'name', value: contentStr.slice(start, i) };
    }

    const start = i;
    while (i < len) {
      const c = contentStr.charCodeAt(i);
      if (c <= 0x20 || '()<>[]{}/%'.includes(contentStr[i])) break;
      i += 1;
    }
    const word = contentStr.slice(start, i);
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) {
      return { type: 'number', value: Number.parseFloat(word) };
    }
    return { type: 'op', value: word };
  }

  let tok;
  while ((tok = readNextToken()) !== null) {
    if (tok.type !== 'op') {
      if (inTextObj) {
        stack.push(tok);
        if (stack.length > 64) stack.shift();
      }
      continue;
    }

    const op = tok.value;
    if (op === 'BT') {
      inTextObj = true;
      stack = [];
      lastTmY = null;
      continue;
    }
    if (op === 'ET') {
      if (inTextObj) ensureNewline();
      inTextObj = false;
      stack = [];
      lastTmY = null;
      continue;
    }
    if (!inTextObj) continue;

    if (op === 'Tj') {
      const arg = stack.pop();
      if (arg && arg.type === 'string') appendOutput(arg.value);
      stack = [];
    } else if (op === "'") {
      ensureNewline();
      const arg = stack.pop();
      if (arg && arg.type === 'string') appendOutput(arg.value);
      stack = [];
    } else if (op === '"') {
      ensureNewline();
      const arg = stack.pop();
      if (arg && arg.type === 'string') appendOutput(arg.value);
      stack = [];
    } else if (op === 'TJ') {
      const arg = stack.pop();
      if (arg && arg.type === 'array') {
        for (const item of arg.value) {
          if (item.type === 'string') {
            appendOutput(item.value);
          } else if (item.type === 'number' && item.value <= -150) {
            ensureSpace();
          }
        }
      }
      stack = [];
    } else if (op === 'T*') {
      ensureNewline();
      stack = [];
    } else if (op === 'Td' || op === 'TD') {
      const ty = stack.length >= 1 ? stack[stack.length - 1] : null;
      const tx = stack.length >= 2 ? stack[stack.length - 2] : null;
      if (ty && ty.type === 'number' && Math.abs(ty.value) > 0.5) {
        ensureNewline();
      } else if (tx && tx.type === 'number' && tx.value > 5) {
        ensureSpace();
      }
      stack = [];
    } else if (op === 'Tm') {
      const f = stack.length >= 1 ? stack[stack.length - 1] : null;
      if (f && f.type === 'number') {
        if (lastTmY !== null && Math.abs(f.value - lastTmY) > 0.5) {
          ensureNewline();
        }
        lastTmY = f.value;
      }
      stack = [];
    } else {
      stack = [];
    }
  }

  return chunks.join('');
}

function isSupportedPdfStreamFilter(dictText) {
  const filterMatch = /\/Filter\s*(\[[^\]]*\]|\/[A-Za-z0-9]+)/.exec(dictText);
  if (!filterMatch) return { hasFilter: false, flate: false, supported: true };
  const filterVal = filterMatch[1];
  const names = filterVal.match(/\/[A-Za-z0-9]+/g) || [];
  if (names.length === 0) return { hasFilter: true, flate: false, supported: false };
  const onlyFlate = names.every(n => n === '/FlateDecode');
  return { hasFilter: true, flate: onlyFlate, supported: onlyFlate };
}

function stripPdfCommentsAndLiteralStrings(text) {
  let out = '';
  let i = 0;
  const len = text.length;
  while (i < len) {
    const ch = text[i];
    if (ch === '(') {
      let depth = 1;
      i += 1;
      while (i < len && depth > 0) {
        const c = text[i];
        if (c === '\\') {
          i += 2;
          continue;
        }
        if (c === '(') depth += 1;
        else if (c === ')') depth -= 1;
        i += 1;
      }
      out += ' ';
      continue;
    }
    if (ch === '%') {
      while (i < len && text[i] !== '\n' && text[i] !== '\r') {
        i += 1;
      }
      out += ' ';
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function readPdfBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8) {
    throw new Error('invalid_pdf_file');
  }
  const head = buf.subarray(0, Math.min(buf.length, 1024)).toString('latin1');
  if (!head.includes('%PDF-')) {
    throw new Error('invalid_pdf_file');
  }

  const { streams, nonStreamSlices } = findPdfStreamsAndNonStreamRanges(buf);
  for (const slice of nonStreamSlices) {
    const syntaxText = stripPdfCommentsAndLiteralStrings(slice.toString('latin1'));
    if (/\/Encrypt(?:\s|\[|<<|\/|$)/.test(syntaxText)) {
      return {
        ok: false,
        format: 'pdf',
        errorCode: 'pdf_extractor_unavailable',
        reason: 'pdf_encrypted',
        message: 'PDF is encrypted; text extraction is unavailable without decryption.'
      };
    }
  }

  let totalDecodedBytes = 0;
  const extractedBlocks = [];

  for (const st of streams) {
    const filterInfo = isSupportedPdfStreamFilter(st.dictText);
    if (!filterInfo.supported) continue;

    let contentBuf = null;
    if (filterInfo.flate) {
      try {
        contentBuf = zlib.inflateSync(st.data, { maxOutputLength: MAX_ENTRY_UNCOMPRESSED_BYTES });
      } catch {
        try {
          contentBuf = zlib.inflateRawSync(st.data, { maxOutputLength: MAX_ENTRY_UNCOMPRESSED_BYTES });
        } catch {
          contentBuf = null;
        }
      }
    } else {
      if (st.data.length <= MAX_ENTRY_UNCOMPRESSED_BYTES) {
        contentBuf = st.data;
      }
    }

    if (!contentBuf || contentBuf.length === 0) continue;
    totalDecodedBytes += contentBuf.length;
    if (totalDecodedBytes > MAX_TOTAL_UNCOMPRESSED_BYTES) {
      break;
    }

    const streamStr = contentBuf.toString('latin1');
    if (!/(?:^|[\s\r\n])BT(?:[\s\r\n]|$)/.test(streamStr)) continue;
    const extracted = extractTextFromPdfContentStream(streamStr);
    if (extracted && extracted.trim()) {
      extractedBlocks.push(extracted.trim());
    }
  }

  const text = extractedBlocks
    .join('\n')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const meaningful = text.replace(/[\s\x00-\x1f\x7f-\x9f]/g, '');
  if (!meaningful || (!/[\p{L}\p{N}]/u.test(meaningful) && meaningful.length < 3)) {
    return {
      ok: false,
      format: 'pdf',
      errorCode: 'pdf_extractor_unavailable',
      reason: 'pdf_no_extractable_text',
      message: 'PDF contains no extractable text (possibly scanned, image-only, or uses unsupported font encoding).'
    };
  }

  return { ok: true, format: 'pdf', text: scrubSecrets(text) };
}

function truncateUtf8ToMaxBytes(text, maxBytes) {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) {
    return { text, truncated: false };
  }
  let end = Math.min(text.length, maxBytes);
  let sliced = text.slice(0, end);
  while (end > 0 && Buffer.byteLength(sliced, 'utf8') > maxBytes) {
    const excess = Buffer.byteLength(sliced, 'utf8') - maxBytes;
    end = Math.max(0, end - Math.max(1, Math.ceil(excess / 3)));
    sliced = text.slice(0, end);
  }
  return { text: sliced, truncated: true };
}

function readDocumentFile(absPath, { startLine, endLine, maxBytes = DEFAULT_MAX_READ_BYTES } = {}) {
  if (typeof absPath !== 'string' || !absPath.trim() || absPath.includes('\0')) {
    throw new Error('invalid_document_path');
  }
  if (isSensitivePath(absPath)) {
    throw new Error('sensitive_file_access_blocked');
  }
  if (!isSupportedDocumentPath(absPath)) {
    throw new Error('unsupported_document_format');
  }

  const hasExplicitEnd = endLine !== undefined && endLine !== null;
  if (hasExplicitEnd) {
    const parsedEnd = Number(endLine);
    if (!Number.isInteger(parsedEnd) || parsedEnd < 1) {
      throw new Error('invalid_end_line');
    }
  }

  if (!fs.existsSync(absPath)) {
    throw new Error(`file_not_found:${path.basename(absPath)}`);
  }
  const stat = fs.statSync(absPath);
  if (!stat.isFile()) {
    throw new Error(`file_not_found:${path.basename(absPath)}`);
  }
  if (stat.size > MAX_DOCUMENT_FILE_BYTES) {
    throw new Error('document_exceeds_size_limit');
  }

  const rawBuf = fs.readFileSync(absPath);
  const ext = path.extname(absPath).toLowerCase();

  let parsed;
  if (ext === '.docx') {
    parsed = readDocxBuffer(rawBuf);
  } else if (ext === '.xlsx') {
    parsed = readXlsxBuffer(rawBuf);
  } else {
    parsed = readPdfBuffer(rawBuf);
  }

  if (!parsed || parsed.ok !== true) {
    return {
      ok: false,
      format: parsed?.format || ext.slice(1),
      errorCode: parsed?.errorCode || 'document_extractor_unavailable',
      reason: parsed?.reason || 'document_unreadable',
      message: scrubSecrets(parsed?.message || 'Document text extraction unavailable.')
    };
  }

  const fullText = String(parsed.text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const allLines = fullText.length === 0 ? [''] : fullText.split('\n');
  const rawStart = (startLine !== undefined && startLine !== null) ? Number(startLine) : 1;

  let start;
  let end;
  if (Number.isInteger(rawStart) && rawStart < 0) {
    start = Math.max(1, allLines.length + rawStart + 1);
    end = hasExplicitEnd
      ? Math.min(allLines.length, Math.max(start, Number(endLine)))
      : Math.min(allLines.length, start + 249);
  } else {
    start = Math.max(1, Number.isFinite(rawStart) ? Math.trunc(rawStart) : 1);
    end = hasExplicitEnd
      ? Math.min(allLines.length, Number(endLine))
      : Math.min(allLines.length, start + 249);
  }

  const slice = end >= start ? allLines.slice(start - 1, end) : [];
  const numbered = slice.map((l, idx) => `${start + idx}: ${l}`).join('\n');
  const scrubbed = scrubSecrets(numbered);
  const effectiveMaxBytes = Math.max(1024, Math.min(256 * 1024, Number(maxBytes) || DEFAULT_MAX_READ_BYTES));
  const capped = truncateUtf8ToMaxBytes(scrubbed, effectiveMaxBytes);

  return {
    ok: true,
    format: parsed.format,
    totalLines: allLines.length,
    startLine: start,
    endLine: end,
    truncated: capped.truncated,
    sha256: crypto.createHash('sha256').update(fullText, 'utf8').digest('hex').slice(0, 16),
    content: capped.text
  };
}

module.exports = {
  SUPPORTED_DOC_EXTENSIONS,
  MAX_DOCUMENT_FILE_BYTES,
  MAX_ZIP_ENTRIES,
  MAX_ENTRY_UNCOMPRESSED_BYTES,
  MAX_TOTAL_UNCOMPRESSED_BYTES,
  MAX_COMPRESSION_RATIO,
  isSupportedDocumentPath,
  readDocumentFile,
  readDocxBuffer,
  readXlsxBuffer,
  readPdfBuffer
};
