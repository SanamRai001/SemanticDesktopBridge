'use strict';

// Transport-neutral authorization vocabulary and compatibility mapping.
// This module describes decisions; it does not authenticate principals, resolve targets,
// grant permissions, or execute operations. Those remain trusted adapter/engine duties.

const DECISION_SCHEMA = 'maple.authorization-decision/1';
const DECISION_OUTCOMES = Object.freeze([
  'ALLOW',
  'DENY',
  'NEEDS_APPROVAL',
  'BLOCKED',
  'TRANSPORT_UNAVAILABLE',
  'STALE_TARGET',
  'UNKNOWN'
]);
const OUTCOME_SET = new Set(DECISION_OUTCOMES);

function isRecord(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function immutableCopy(value, seen = new WeakMap()) {
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return seen.get(value);

  if (Array.isArray(value)) {
    const copy = [];
    seen.set(value, copy);
    for (const item of value) copy.push(immutableCopy(item, seen));
    return Object.freeze(copy);
  }
  if (!isRecord(value)) return null;

  const copy = {};
  seen.set(value, copy);
  for (const key of Object.keys(value)) {
    copy[key] = immutableCopy(value[key], seen);
  }
  return Object.freeze(copy);
}

function copyRecord(value) {
  return isRecord(value) ? immutableCopy(value) : null;
}

function canonicalActionFromClassification(classification) {
  if (!isRecord(classification) || classification.ok !== true ||
      typeof classification.actionId !== 'string' ||
      typeof classification.canonicalTool !== 'string' ||
      typeof classification.capability !== 'string' ||
      !['low', 'controlled', 'critical'].includes(classification.risk)) {
    throw new TypeError('valid_catalog_classification_required');
  }

  return Object.freeze({
    actionId: classification.actionId,
    tool: classification.canonicalTool,
    capability: classification.capability,
    risk: classification.risk,
    riskRank: classification.riskRank,
    targetPolicy: copyRecord(classification.targetPolicy),
    grantPolicy: copyRecord(classification.grantPolicy),
    consentPolicy: copyRecord(classification.consentPolicy),
    callerOwnershipRequired: classification.callerOwnershipRequired === true
  });
}

function createAuthorizationDecision({
  outcome,
  action = null,
  actionId = null,
  capability = null,
  principal = null,
  resource = null,
  authorization = null,
  audit = null,
  transport = null,
  reason = null
} = {}) {
  if (!OUTCOME_SET.has(outcome)) {
    throw new TypeError('invalid_authorization_outcome');
  }

  const resolvedActionId = action?.actionId || actionId;
  const resolvedCapability = action?.capability || capability;
  if (resolvedActionId !== null && typeof resolvedActionId !== 'string') {
    throw new TypeError('invalid_action_id');
  }
  if (resolvedCapability !== null && typeof resolvedCapability !== 'string') {
    throw new TypeError('invalid_capability');
  }
  if (transport !== null && typeof transport !== 'string') {
    throw new TypeError('invalid_transport');
  }
  if (reason !== null && typeof reason !== 'string') {
    throw new TypeError('invalid_decision_reason');
  }

  return Object.freeze({
    schema: DECISION_SCHEMA,
    outcome,
    actionId: resolvedActionId || null,
    capability: resolvedCapability || null,
    principal: copyRecord(principal),
    resource: copyRecord(resource),
    authorization: copyRecord(authorization),
    audit: copyRecord(audit),
    transport,
    reason
  });
}

function fromLegacyAuthorizationResult(result, { action = null, transport = null } = {}) {
  if (!isRecord(result)) {
    return createAuthorizationDecision({
      outcome: 'BLOCKED',
      action,
      transport,
      reason: 'invalid_legacy_authorization_result'
    });
  }

  let outcome;
  switch (result.status) {
    case 'ALLOW':
      outcome = result.allowed === true ? 'ALLOW' : 'BLOCKED';
      break;
    case 'DENIED':
    case 'DENY':
      outcome = 'DENY';
      break;
    case 'NEEDS_APPROVAL':
      outcome = 'NEEDS_APPROVAL';
      break;
    case 'STALE_TARGET':
      outcome = 'STALE_TARGET';
      break;
    case 'UNKNOWN':
      outcome = 'UNKNOWN';
      break;
    case 'BLOCKED':
      // Preserve the stable distinction between an ordinary policy/authorization
      // block and a target that became stale while approval or admission was pending.
      outcome = [
        'target_changed_after_approval',
        'repository_branch_mismatch',
        'repository_root_mismatch',
        'target_path_mismatch',
        'head_mismatch'
      ].includes(result.reason) ? 'STALE_TARGET' : 'BLOCKED';
      break;
    default:
      outcome = 'BLOCKED';
      break;
  }

  const principal = result.clientId
    ? {
        clientId: result.clientId,
        ...(Number.isInteger(result.clientGeneration)
          ? { generation: result.clientGeneration }
          : {})
      }
    : null;
  const authorization = {
    ...(typeof result.approvalMode === 'string' ? { mode: result.approvalMode } : {}),
    ...(typeof result.grantId === 'string' ? { grantId: result.grantId } : {}),
    ...(Number.isInteger(result.globalEpoch) ? { globalEpoch: result.globalEpoch } : {}),
    ...(Number.isInteger(result.policyVersion) ? { policyVersion: result.policyVersion } : {})
  };
  const resource = isRecord(result.targetSummary) ? result.targetSummary : null;

  return createAuthorizationDecision({
    outcome,
    action,
    principal,
    resource,
    authorization: Object.keys(authorization).length ? authorization : null,
    transport,
    reason: typeof result.reason === 'string' ? result.reason : null
  });
}

module.exports = {
  DECISION_SCHEMA,
  DECISION_OUTCOMES,
  canonicalActionFromClassification,
  createAuthorizationDecision,
  fromLegacyAuthorizationResult
};
