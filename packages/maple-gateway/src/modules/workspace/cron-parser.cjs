'use strict';
// Zero-dependency 5-field cron parser and next-run calculator using Node built-in Intl.DateTimeFormat.
// Fields: minute (0-59) hour (0-23) dayOfMonth (1-31) month (1-12) dayOfWeek (0-7, 0 & 7 = Sunday).

const WEEKDAY_MAP = Object.freeze({
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6
});

const FIELD_SPECS = Object.freeze([
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'dayOfMonth', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12 },
  { name: 'dayOfWeek', min: 0, max: 7, normalize: v => (v === 7 ? 0 : v) }
]);

const dtfCache = new Map();

function getLocalTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function validateTimezone(timezone) {
  const tz = typeof timezone === 'string' && timezone.trim() ? timezone.trim() : getLocalTimezone();
  if (!dtfCache.has(tz)) {
    try {
      const dtf = new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        weekday: 'short',
        hour: 'numeric',
        minute: 'numeric'
      });
      dtfCache.set(tz, dtf);
    } catch {
      throw new Error(`invalid_timezone:${tz}`);
    }
  }
  return tz;
}

function getZonedParts(ms, timezone) {
  const tz = validateTimezone(timezone);
  const dtf = dtfCache.get(tz);
  const parts = dtf.formatToParts(new Date(ms));
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let dayOfWeek = 0;
  for (const p of parts) {
    if (p.type === 'year') year = Number(p.value);
    else if (p.type === 'month') month = Number(p.value);
    else if (p.type === 'day') day = Number(p.value);
    else if (p.type === 'hour') hour = Number(p.value) % 24;
    else if (p.type === 'minute') minute = Number(p.value);
    else if (p.type === 'weekday') dayOfWeek = WEEKDAY_MAP[p.value] ?? 0;
  }
  return { year, month, day, hour, minute, dayOfWeek };
}

function parseIntStrict(token, spec) {
  if (!/^\d+$/.test(token)) {
    throw new Error(`invalid_cron_field:${spec.name}:${token}`);
  }
  const num = Number.parseInt(token, 10);
  if (num < spec.min || num > spec.max) {
    throw new Error(`cron_field_out_of_range:${spec.name}:${num}`);
  }
  return num;
}

function parseCronField(raw, spec) {
  const text = String(raw || '').trim();
  if (!text) throw new Error(`invalid_cron_field:${spec.name}:empty`);
  const values = new Set();
  const isWildcard = text === '*';

  for (const segment of text.split(',')) {
    const part = segment.trim();
    if (!part) throw new Error(`invalid_cron_field:${spec.name}:${text}`);

    const slashParts = part.split('/');
    if (slashParts.length > 2) {
      throw new Error(`invalid_cron_field:${spec.name}:${part}`);
    }
    const rangePart = slashParts[0];
    const step = slashParts.length === 2 ? Number.parseInt(slashParts[1], 10) : 1;
    if (slashParts.length === 2 && (!/^\d+$/.test(slashParts[1]) || !Number.isInteger(step) || step <= 0 || step > spec.max + 1)) {
      throw new Error(`invalid_cron_step:${spec.name}:${slashParts[1]}`);
    }

    let start;
    let end;
    if (rangePart === '*') {
      start = spec.min;
      end = spec.max;
    } else if (rangePart.includes('-')) {
      const bounds = rangePart.split('-');
      if (bounds.length !== 2) throw new Error(`invalid_cron_range:${spec.name}:${rangePart}`);
      start = parseIntStrict(bounds[0], spec);
      end = parseIntStrict(bounds[1], spec);
      if (end < start) throw new Error(`invalid_cron_range:${spec.name}:${rangePart}`);
    } else {
      start = parseIntStrict(rangePart, spec);
      end = slashParts.length === 2 ? spec.max : start;
    }

    for (let v = start; v <= end; v += step) {
      values.add(spec.normalize ? spec.normalize(v) : v);
    }
  }

  if (values.size === 0) {
    throw new Error(`invalid_cron_field:${spec.name}:empty`);
  }
  return { values, isWildcard };
}

function parseCronExpression(expr) {
  const cleaned = String(expr || '').trim().replace(/\s+/g, ' ');
  if (!cleaned) throw new Error('invalid_cron_expression:empty');
  const fields = cleaned.split(' ');
  if (fields.length !== 5) {
    throw new Error('invalid_cron_expression:expected_5_fields');
  }
  const minute = parseCronField(fields[0], FIELD_SPECS[0]);
  const hour = parseCronField(fields[1], FIELD_SPECS[1]);
  const dayOfMonth = parseCronField(fields[2], FIELD_SPECS[2]);
  const month = parseCronField(fields[3], FIELD_SPECS[3]);
  const dayOfWeek = parseCronField(fields[4], FIELD_SPECS[4]);

  return {
    expression: cleaned,
    minute,
    hour,
    dayOfMonth,
    month,
    dayOfWeek
  };
}

function dayMatches(parsed, parts) {
  const domMatch = parsed.dayOfMonth.values.has(parts.day);
  const dowMatch = parsed.dayOfWeek.values.has(parts.dayOfWeek);
  // Standard Vixie cron semantics: if both DOM and DOW are restricted, match either (OR).
  if (!parsed.dayOfMonth.isWildcard && !parsed.dayOfWeek.isWildcard) {
    return domMatch || dowMatch;
  }
  return domMatch && dowMatch;
}

function matchesCronParts(parsed, parts) {
  return (
    parsed.month.values.has(parts.month) &&
    dayMatches(parsed, parts) &&
    parsed.hour.values.has(parts.hour) &&
    parsed.minute.values.has(parts.minute)
  );
}

function matchesCronAt(exprOrParsed, ms, timezone) {
  const parsed = typeof exprOrParsed === 'string' ? parseCronExpression(exprOrParsed) : exprOrParsed;
  const parts = getZonedParts(ms, timezone);
  return matchesCronParts(parsed, parts);
}

function nextCronRunAt(expr, { fromMs = Date.now(), timezone = null, maxYears = 4 } = {}) {
  const parsed = parseCronExpression(expr);
  const tz = validateTimezone(timezone);
  const baseMs = Number.isFinite(fromMs) ? fromMs : Date.now();
  // Start at the next whole minute strictly after baseMs.
  let cursorMs = Math.floor(baseMs / 60_000) * 60_000 + 60_000;
  const limitMs = cursorMs + Math.max(1, maxYears) * 366 * 24 * 60 * 60_000;

  while (cursorMs <= limitMs) {
    const parts = getZonedParts(cursorMs, tz);
    if (!parsed.month.values.has(parts.month)) {
      // Subtract 120 minutes when far from midnight so a DST spring-forward (23h day) never overshoots 00:00.
      const remainingMinutesInDay = (23 - parts.hour) * 60 + (60 - parts.minute);
      cursorMs += (remainingMinutesInDay > 180 ? remainingMinutesInDay - 120 : 60) * 60_000;
      continue;
    }
    if (!dayMatches(parsed, parts)) {
      const remainingMinutesInDay = (23 - parts.hour) * 60 + (60 - parts.minute);
      cursorMs += (remainingMinutesInDay > 180 ? remainingMinutesInDay - 120 : 60) * 60_000;
      continue;
    }
    if (!parsed.hour.values.has(parts.hour)) {
      const remainingMinutesInHour = 60 - parts.minute;
      cursorMs += Math.max(1, remainingMinutesInHour) * 60_000;
      continue;
    }
    if (parsed.minute.values.has(parts.minute)) {
      return new Date(cursorMs).toISOString();
    }
    cursorMs += 60_000;
  }

  throw new Error(`cron_next_run_not_found:${parsed.expression}`);
}

module.exports = {
  getLocalTimezone,
  validateTimezone,
  getZonedParts,
  parseCronExpression,
  matchesCronAt,
  nextCronRunAt
};
