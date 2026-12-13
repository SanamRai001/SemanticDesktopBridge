'use strict';
// Owner-facing authorization profiles — presets over the existing capability catalog.
//
// Profiles are NOT a second permission system: they only select from
// OWNER_GRANTABLE_CAPABILITIES (source.edit, tests.run, git.stage) and metadata
// derived from authz-catalog.cjs. The Control Center UI and the CLI both consume
// this single definition set (via the Control API), so both surfaces stay in sync.

const { OWNER_GRANTABLE_CAPABILITIES } = require('./authz-catalog.cjs');

const CAPABILITY_METADATA = Object.freeze({
  'source.edit': Object.freeze({
    label: 'Edit & create repository files',
    description: 'Modify or create eligible files inside the selected repository; no per-file grant selection is required.',
    excludedDescription: 'No file modifications are granted.'
  }),
  'tests.run': Object.freeze({
    label: 'Run bounded approved tests',
    description: 'Run automatically discovered *.test.* files and allowlisted package test scripts (test, test:unit, test:ci), pinned to exact recipes. Commands run with the user account and are not sandboxed.',
    excludedDescription: 'No test execution is granted.'
  }),
  'git.stage': Object.freeze({
    label: 'Stage Git changes',
    description: 'Stage already-modified files in the selected repository. Included in the Development profile.',
    excludedDescription: 'No staging is granted.'
  })
});

const PROFILE_DEFINITIONS = Object.freeze({
  'read-only': Object.freeze({
    id: 'read-only',
    name: 'Read only',
    description: 'Inspect approved repository files, search, and read Git state. No edits, test execution, or staging.',
    grantCapabilities: Object.freeze([]),
    custom: false
  }),
  development: Object.freeze({
    id: 'development',
    name: 'Development',
    description: 'Inspect and edit eligible files, run bounded tests/builds/lint/typechecks, and stage Git changes in this repository with one reusable workspace grant. Commits and pushes remain separately approved. Test and package scripts execute with your Windows account privileges and are not sandboxed.',
    grantCapabilities: Object.freeze(['source.edit', 'tests.run', 'git.stage']),
    custom: false
  }),
  custom: Object.freeze({
    id: 'custom',
    name: 'Custom',
    description: 'Explicitly select individual supported capabilities.',
    grantCapabilities: Object.freeze([...OWNER_GRANTABLE_CAPABILITIES]),
    custom: true
  })
});

/**
 * Resolve a profile id (optionally with an explicit capability list for custom).
 * @returns {{ok:true, profile:object, capabilities:string[]} | {ok:false, reason:string}}
 */
function resolveProfileCapabilities(profileId, requestedCapabilities = []) {
  const profile = PROFILE_DEFINITIONS[profileId];
  if (!profile) {
    return { ok: false, reason: 'unknown_profile' };
  }
  if (!profile.custom) {
    return { ok: true, profile, capabilities: [...profile.grantCapabilities] };
  }
  if (!Array.isArray(requestedCapabilities) || requestedCapabilities.length === 0) {
    return { ok: false, reason: 'custom_profile_requires_capabilities' };
  }
  const resolved = [];
  for (const cap of requestedCapabilities) {
    if (typeof cap !== 'string' || !OWNER_GRANTABLE_CAPABILITIES.includes(cap)) {
      return { ok: false, reason: 'unsupported_grant_capability' };
    }
    if (!resolved.includes(cap)) resolved.push(cap);
  }
  return { ok: true, profile, capabilities: resolved };
}

module.exports = {
  CAPABILITY_METADATA,
  PROFILE_DEFINITIONS,
  OWNER_GRANTABLE_CAPABILITIES,
  resolveProfileCapabilities
};
