'use strict';
// Persistent user preference loader/saver for Maple autonomy mode.
// Autonomy mode is a user preference ("balanced" | "maximum"), NOT a permission grant.
// Selecting "maximum" never automatically grants permissions, elevates ranks,
// expands repository access, or weakens Phase 1/2 security boundaries.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCHEMA = 'maple.settings/1';
const VALID_AUTONOMY_MODES = Object.freeze(['balanced', 'maximum']);
const DEFAULT_AUTONOMY_MODE = 'balanced';
const MAX_SETTINGS_BYTES = 64 * 1024;

function defaultSettingsPath(env = process.env) {
  if (env.MAPLE_SETTINGS_FILE) return env.MAPLE_SETTINGS_FILE;
  if (env.MAPLE_HOME) return path.join(env.MAPLE_HOME, 'settings.json');
  const base = env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'Maple', 'settings.json');
}

function validateAutonomyMode(raw) {
  if (raw === undefined) {
    return { mode: DEFAULT_AUTONOMY_MODE, valid: true, warning: null };
  }
  if (typeof raw === 'string' && VALID_AUTONOMY_MODES.includes(raw)) {
    return { mode: raw, valid: true, warning: null };
  }
  return {
    mode: DEFAULT_AUTONOMY_MODE,
    valid: false,
    warning: `Invalid autonomyMode (${typeof raw === 'string' ? JSON.stringify(raw.slice(0, 40)) : typeof raw}); falling back to "${DEFAULT_AUTONOMY_MODE}".`
  };
}

function loadAutonomyConfig({ filePath = null, env = process.env, onWarning = null } = {}) {
  const target = filePath || defaultSettingsPath(env);
  if (!fs.existsSync(target)) {
    return Object.freeze({
      autonomyMode: DEFAULT_AUTONOMY_MODE,
      status: 'DEFAULT',
      warning: null
    });
  }
  try {
    const st = fs.lstatSync(target);
    if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_SETTINGS_BYTES) {
      const warning = `Unusable Maple settings.json; falling back to autonomyMode="${DEFAULT_AUTONOMY_MODE}".`;
      if (typeof onWarning === 'function') onWarning(warning);
      return Object.freeze({ autonomyMode: DEFAULT_AUTONOMY_MODE, status: 'INVALID_FALLBACK', warning });
    }
    const parsed = JSON.parse(fs.readFileSync(target, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      const warning = `Malformed Maple settings.json (must be a JSON object); falling back to autonomyMode="${DEFAULT_AUTONOMY_MODE}".`;
      if (typeof onWarning === 'function') onWarning(warning);
      return Object.freeze({ autonomyMode: DEFAULT_AUTONOMY_MODE, status: 'INVALID_FALLBACK', warning });
    }
    if (!Object.hasOwn(parsed, 'autonomyMode')) {
      return Object.freeze({ autonomyMode: DEFAULT_AUTONOMY_MODE, status: 'DEFAULT', warning: null });
    }
    const checked = validateAutonomyMode(parsed.autonomyMode);
    if (!checked.valid) {
      if (typeof onWarning === 'function') onWarning(checked.warning);
      return Object.freeze({ autonomyMode: DEFAULT_AUTONOMY_MODE, status: 'INVALID_FALLBACK', warning: checked.warning });
    }
    return Object.freeze({ autonomyMode: checked.mode, status: 'LOADED', warning: null });
  } catch (err) {
    const detail = err?.message ? String(err.message).slice(0, 120) : 'read_failed';
    const warning = `Malformed Maple settings.json (${detail}); falling back to autonomyMode="${DEFAULT_AUTONOMY_MODE}".`;
    if (typeof onWarning === 'function') onWarning(warning);
    return Object.freeze({ autonomyMode: DEFAULT_AUTONOMY_MODE, status: 'INVALID_FALLBACK', warning });
  }
}

function saveAutonomyMode(mode, { filePath = null, env = process.env } = {}) {
  if (typeof mode !== 'string' || !VALID_AUTONOMY_MODES.includes(mode)) {
    throw new Error('invalid_autonomy_mode');
  }
  const target = filePath || defaultSettingsPath(env);
  let existing = {};
  if (fs.existsSync(target)) {
    const st = fs.lstatSync(target);
    if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_SETTINGS_BYTES) {
      throw new Error('invalid_settings_file');
    }
    const parsed = JSON.parse(fs.readFileSync(target, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('malformed_settings_file');
    }
    existing = parsed;
  }
  const next = {
    schema: typeof existing.schema === 'string' && existing.schema ? existing.schema : SCHEMA,
    ...existing,
    autonomyMode: mode
  };
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${target}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, target);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch {}
    throw err;
  }
  return Object.freeze({ autonomyMode: mode, status: 'SAVED' });
}

module.exports = {
  SCHEMA,
  VALID_AUTONOMY_MODES,
  DEFAULT_AUTONOMY_MODE,
  defaultSettingsPath,
  validateAutonomyMode,
  loadAutonomyConfig,
  saveAutonomyMode
};
