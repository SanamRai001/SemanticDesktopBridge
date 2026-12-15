'use strict';
// Strict, versioned structured-output protocol for Maple Phase 4.2B Agent Loop.
//
// Security invariants:
// - All model output is untrusted data, never executable code or authorization authority.
// - Hard response size bound (32 KiB) and strict JSON extraction (raw object or single fenced block).
// - Rejects prototype-pollution keys, unknown top-level/step keys, unregistered tools,
//   malformed tool arguments (via authz-catalog.cjs:normalizeToolCall), and spoofed identity fields.
const crypto = require('node:crypto');
const { DEFAULT_REGISTERED_TOOL_NAMES, normalizeToolCall, isOutboundMcpTool } = require('./authz-catalog.cjs');
const { sanitizeValue } = require('./task-store.cjs');

const PLAN_SCHEMA = 'maple.agent.plan/1';
const DECISION_SCHEMA = 'maple.agent.decision/1';
const VERIFY_SCHEMA = 'maple.agent.verify/1';

const MAX_RESPONSE_CHARS = 32 * 1024;
const MAX_JSON_DEPTH = 8;
const STEP_ID_RE = /^[a-zA-Z0-9._-]{1,48}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const DEFAULT_TOOL_SET = new Set(DEFAULT_REGISTERED_TOOL_NAMES);

const PLAN_ALLOWED_KEYS = new Set(['schema', 'intentSummary', 'needsInput', 'question', 'steps', 'completionCriteria']);
const STEP_ALLOWED_KEYS = new Set(['stepId', 'title', 'tool', 'args', 'expectedOutcome', 'verificationHint']);
const DECISION_ALLOWED_KEYS = new Set(['schema', 'action', 'reason', 'question', 'revisedSteps', 'summary']);
const VERIFY_ALLOWED_KEYS = new Set(['schema', 'verdict', 'summary', 'evidence', 'missingEvidence']);

const VALID_DECISION_ACTIONS = new Set(['continue', 'replan', 'verify', 'ask_input', 'stop_partial', 'stop_blocked', 'fail']);
const VALID_VERIFY_VERDICTS = new Set(['verified', 'partial', 'unverified', 'failed']);

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
}

function hasForbiddenKeyOrDepth(value, depth = 0) {
  if (depth > MAX_JSON_DEPTH) return 'json_depth_exceeded';
  if (value === null || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const err = hasForbiddenKeyOrDepth(item, depth + 1);
      if (err) return err;
    }
    return null;
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) return `forbidden_key:${key}`;
    const err = hasForbiddenKeyOrDepth(value[key], depth + 1);
    if (err) return err;
  }
  return null;
}

function assertAllowedKeys(obj, allowedSet) {
  for (const k of Object.keys(obj)) {
    if (!allowedSet.has(k)) return k;
  }
  return null;
}

/**
 * Extracts a single JSON object from raw provider text.
 * Accepts either a pure JSON object or a single fenced ```json ... ``` / ``` ... ``` block.
 * Rejects prose-wrapped ambiguous output, multiple fenced blocks, and oversized payloads.
 */
function extractStrictJson(rawText) {
  if (typeof rawText !== 'string') {
    return { ok: false, error: 'response_not_string', value: null };
  }
  if (rawText.length > MAX_RESPONSE_CHARS) {
    return { ok: false, error: 'response_size_exceeded', value: null };
  }
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, error: 'empty_response', value: null };
  }

  let jsonCandidate = trimmed;
  if (trimmed.startsWith('```')) {
    const fenceMatches = [...trimmed.matchAll(/```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```/gi)];
    if (fenceMatches.length !== 1) {
      return { ok: false, error: 'ambiguous_or_malformed_json_fence', value: null };
    }
    const fullMatch = fenceMatches[0][0].trim();
    if (fullMatch !== trimmed) {
      return { ok: false, error: 'unexpected_text_outside_json_fence', value: null };
    }
    jsonCandidate = fenceMatches[0][1].trim();
  }

  if (!jsonCandidate.startsWith('{') || !jsonCandidate.endsWith('}')) {
    return { ok: false, error: 'json_object_required', value: null };
  }

  // Reject raw __proto__ / constructor / prototype keys before JSON.parse strips __proto__.
  if (/"(?:__proto__|constructor|prototype)"\s*:/.test(jsonCandidate)) {
    return { ok: false, error: 'forbidden_prototype_key', value: null };
  }

  let parsed;
  try {
    parsed = JSON.parse(jsonCandidate);
  } catch {
    return { ok: false, error: 'malformed_json', value: null };
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, error: 'json_object_required', value: null };
  }
  const depthErr = hasForbiddenKeyOrDepth(parsed);
  if (depthErr) {
    return { ok: false, error: depthErr, value: null };
  }
  return { ok: true, error: null, value: parsed };
}

function validateStepList(steps, { maxSteps, allowedTools = DEFAULT_TOOL_SET }) {
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > maxSteps) {
    return { ok: false, error: `invalid_step_count:expected_1_to_${maxSteps}`, steps: null };
  }
  const seenIds = new Set();
  const normalized = [];
  for (let i = 0; i < steps.length; i += 1) {
    const s = steps[i];
    if (!isPlainObject(s)) {
      return { ok: false, error: `step_${i}_must_be_object`, steps: null };
    }
    const extra = assertAllowedKeys(s, STEP_ALLOWED_KEYS);
    if (extra) {
      return { ok: false, error: `step_${i}_unexpected_field:${extra}`, steps: null };
    }
    if (typeof s.stepId !== 'string' || !STEP_ID_RE.test(s.stepId)) {
      return { ok: false, error: `step_${i}_invalid_step_id`, steps: null };
    }
    if (seenIds.has(s.stepId)) {
      return { ok: false, error: `duplicate_step_id:${s.stepId}`, steps: null };
    }
    seenIds.add(s.stepId);
    if (typeof s.title !== 'string' || !s.title.trim() || s.title.trim().length > 200) {
      return { ok: false, error: `step_${i}_invalid_title`, steps: null };
    }
    if (typeof s.tool !== 'string' || (!allowedTools.has(s.tool) && !(isOutboundMcpTool(s.tool) && allowedTools.has(s.tool)))) {
      return { ok: false, error: `step_${i}_unregistered_tool:${String(s.tool || '')}`, steps: null };
    }
    const args = s.args === undefined ? {} : s.args;
    if (!isPlainObject(args)) {
      return { ok: false, error: `step_${i}_args_must_be_object`, steps: null };
    }
    const classified = normalizeToolCall(s.tool, args);
    if (!classified.ok) {
      return { ok: false, error: `step_${i}_invalid_tool_call:${classified.reason}`, steps: null };
    }
    if (typeof s.expectedOutcome !== 'string' || !s.expectedOutcome.trim() || s.expectedOutcome.trim().length > 300) {
      return { ok: false, error: `step_${i}_invalid_expected_outcome`, steps: null };
    }
    const verificationHint = typeof s.verificationHint === 'string' && s.verificationHint.trim()
      ? s.verificationHint.trim().slice(0, 240)
      : null;

    normalized.push(Object.freeze({
      stepId: s.stepId,
      title: sanitizeValue(s.title.trim()),
      tool: s.tool,
      canonicalTool: classified.canonicalTool,
      riskRank: classified.riskRank,
      capability: classified.capability,
      args: sanitizeValue(args),
      expectedOutcome: sanitizeValue(s.expectedOutcome.trim()),
      verificationHint: verificationHint ? sanitizeValue(verificationHint) : null
    }));
  }
  return { ok: true, error: null, steps: Object.freeze(normalized) };
}

function validatePlanResponse(rawText, { maxSteps = 10, allowedTools = DEFAULT_TOOL_SET } = {}) {
  const extracted = extractStrictJson(rawText);
  if (!extracted.ok) return { ok: false, error: extracted.error, plan: null };
  const obj = extracted.value;
  const extra = assertAllowedKeys(obj, PLAN_ALLOWED_KEYS);
  if (extra) return { ok: false, error: `unexpected_field:${extra}`, plan: null };
  if (obj.schema !== PLAN_SCHEMA) {
    return { ok: false, error: `invalid_plan_schema:${String(obj.schema || '')}`, plan: null };
  }
  if (typeof obj.intentSummary !== 'string' || !obj.intentSummary.trim() || obj.intentSummary.trim().length > 400) {
    return { ok: false, error: 'invalid_intent_summary', plan: null };
  }
  const needsInput = obj.needsInput === true;
  if (obj.needsInput !== undefined && typeof obj.needsInput !== 'boolean') {
    return { ok: false, error: 'invalid_needs_input', plan: null };
  }
  if (needsInput) {
    if (typeof obj.question !== 'string' || !obj.question.trim() || obj.question.trim().length > 500) {
      return { ok: false, error: 'missing_clarification_question', plan: null };
    }
    if (obj.steps !== undefined && (!Array.isArray(obj.steps) || obj.steps.length > 0)) {
      return { ok: false, error: 'needs_input_must_not_include_steps', plan: null };
    }
    return {
      ok: true,
      error: null,
      plan: Object.freeze({
        schema: PLAN_SCHEMA,
        intentSummary: sanitizeValue(obj.intentSummary.trim()),
        needsInput: true,
        question: sanitizeValue(obj.question.trim()),
        steps: Object.freeze([]),
        completionCriteria: Object.freeze([])
      })
    };
  }

  const stepsRes = validateStepList(obj.steps, { maxSteps, allowedTools });
  if (!stepsRes.ok) return { ok: false, error: stepsRes.error, plan: null };

  if (!Array.isArray(obj.completionCriteria) || obj.completionCriteria.length < 1 || obj.completionCriteria.length > 10) {
    return { ok: false, error: 'invalid_completion_criteria', plan: null };
  }
  const criteria = [];
  for (const item of obj.completionCriteria) {
    if (typeof item !== 'string' || !item.trim() || item.trim().length > 240) {
      return { ok: false, error: 'invalid_completion_criterion_entry', plan: null };
    }
    criteria.push(sanitizeValue(item.trim()));
  }

  return {
    ok: true,
    error: null,
    plan: Object.freeze({
      schema: PLAN_SCHEMA,
      intentSummary: sanitizeValue(obj.intentSummary.trim()),
      needsInput: false,
      question: null,
      steps: stepsRes.steps,
      completionCriteria: Object.freeze(criteria)
    })
  };
}

function validateDecisionResponse(rawText, { remainingSteps = 10, allowedTools = DEFAULT_TOOL_SET } = {}) {
  const extracted = extractStrictJson(rawText);
  if (!extracted.ok) return { ok: false, error: extracted.error, decision: null };
  const obj = extracted.value;
  const extra = assertAllowedKeys(obj, DECISION_ALLOWED_KEYS);
  if (extra) return { ok: false, error: `unexpected_field:${extra}`, decision: null };
  if (obj.schema !== DECISION_SCHEMA) {
    return { ok: false, error: `invalid_decision_schema:${String(obj.schema || '')}`, decision: null };
  }
  if (typeof obj.action !== 'string' || !VALID_DECISION_ACTIONS.has(obj.action)) {
    return { ok: false, error: `invalid_decision_action:${String(obj.action || '')}`, decision: null };
  }
  if (typeof obj.reason !== 'string' || !obj.reason.trim() || obj.reason.trim().length > 300) {
    return { ok: false, error: 'invalid_decision_reason', decision: null };
  }

  let revisedSteps = null;
  if (obj.action === 'replan') {
    if (remainingSteps < 1) {
      return { ok: false, error: 'replan_impossible_no_remaining_steps', decision: null };
    }
    const stepsRes = validateStepList(obj.revisedSteps, { maxSteps: remainingSteps, allowedTools });
    if (!stepsRes.ok) return { ok: false, error: stepsRes.error, decision: null };
    revisedSteps = stepsRes.steps;
  }

  let question = null;
  if (obj.action === 'ask_input') {
    if (typeof obj.question !== 'string' || !obj.question.trim() || obj.question.trim().length > 500) {
      return { ok: false, error: 'missing_decision_question', decision: null };
    }
    question = sanitizeValue(obj.question.trim());
  }

  const summary = typeof obj.summary === 'string' && obj.summary.trim()
    ? sanitizeValue(obj.summary.trim().slice(0, 400))
    : null;

  return {
    ok: true,
    error: null,
    decision: Object.freeze({
      schema: DECISION_SCHEMA,
      action: obj.action,
      reason: sanitizeValue(obj.reason.trim()),
      question,
      revisedSteps,
      summary
    })
  };
}

function validateVerifyResponse(rawText) {
  const extracted = extractStrictJson(rawText);
  if (!extracted.ok) return { ok: false, error: extracted.error, verification: null };
  const obj = extracted.value;
  const extra = assertAllowedKeys(obj, VERIFY_ALLOWED_KEYS);
  if (extra) return { ok: false, error: `unexpected_field:${extra}`, verification: null };
  if (obj.schema !== VERIFY_SCHEMA) {
    return { ok: false, error: `invalid_verify_schema:${String(obj.schema || '')}`, verification: null };
  }
  if (typeof obj.verdict !== 'string' || !VALID_VERIFY_VERDICTS.has(obj.verdict)) {
    return { ok: false, error: `invalid_verify_verdict:${String(obj.verdict || '')}`, verification: null };
  }
  if (typeof obj.summary !== 'string' || !obj.summary.trim() || obj.summary.trim().length > 500) {
    return { ok: false, error: 'invalid_verify_summary', verification: null };
  }
  const evidence = Array.isArray(obj.evidence)
    ? obj.evidence.filter(e => typeof e === 'string' && e.trim()).slice(0, 20).map(e => sanitizeValue(e.trim().slice(0, 300)))
    : [];
  const missingEvidence = Array.isArray(obj.missingEvidence)
    ? obj.missingEvidence.filter(e => typeof e === 'string' && e.trim()).slice(0, 10).map(e => sanitizeValue(e.trim().slice(0, 300)))
    : [];

  return {
    ok: true,
    error: null,
    verification: Object.freeze({
      schema: VERIFY_SCHEMA,
      verdict: obj.verdict,
      summary: sanitizeValue(obj.summary.trim()),
      evidence: Object.freeze(evidence),
      missingEvidence: Object.freeze(missingEvidence)
    })
  };
}

function deriveStepJobRequestKey({ taskId, stepId, attempt }) {
  return crypto.createHash('sha256')
    .update(`maple.task-step-job/1\0${String(taskId)}\0${String(stepId)}\0${String(attempt)}`, 'utf8')
    .digest('hex');
}

function hashJobRequestKey(requestKey) {
  return crypto.createHash('sha256').update(String(requestKey), 'utf8').digest('hex');
}

function summarizeToolCatalog(tools = []) {
  return (Array.isArray(tools) ? tools : [])
    .filter(t => t && typeof t.name === 'string' && (DEFAULT_TOOL_SET.has(t.name) || isOutboundMcpTool(t.name)))
    .slice(0, 80)
    .map(t => ({
      name: t.name,
      description: typeof t.description === 'string' ? t.description.slice(0, 160) : '',
      args: t.inputSchema?.properties ? Object.keys(t.inputSchema.properties).slice(0, 12) : []
    }));
}

function buildPlannerMessages({ goal, maxSteps, toolSummary, ownerInputs = [], memoryContext = null }) {
  const sys = [
    'You are Maple Planner. Return ONLY a single valid JSON object matching schema "maple.agent.plan/1".',
    'Never output JavaScript, shell scripts, or prose outside the JSON object.',
    'Required keys: schema, intentSummary, needsInput (boolean), steps (array of 1..maxSteps), completionCriteria (array of strings).',
    'Each step must have keys: stepId, title, tool, args (object), expectedOutcome, optional verificationHint.',
    'Only select tools from the provided tool catalog.'
  ].join(' ');
  const userPayload = {
    goal,
    maxSteps,
    ownerInputs: ownerInputs.slice(-5),
    tools: toolSummary
  };
  if (memoryContext && typeof memoryContext === 'object' &&
      ((Array.isArray(memoryContext.preferences) && memoryContext.preferences.length > 0) ||
       (Array.isArray(memoryContext.skills) && memoryContext.skills.length > 0))) {
    userPayload.memoryContext = memoryContext;
  }
  const user = JSON.stringify(sanitizeValue(userPayload));
  return [
    { role: 'system', content: sys },
    { role: 'user', content: user }
  ];
}

function buildDecisionMessages({ goal, remainingSteps, completedSteps, lastStep, lastObservation, toolSummary }) {
  const sys = [
    'You are Maple Decision Controller. Return ONLY a single valid JSON object matching schema "maple.agent.decision/1".',
    'Allowed action values: "continue", "replan", "verify", "ask_input", "stop_partial", "stop_blocked", "fail".',
    'Required keys: schema, action, reason. Include revisedSteps ONLY when action="replan"; include question ONLY when action="ask_input".',
    'Never retry a denied or uncertain side-effecting step.'
  ].join(' ');
  const user = JSON.stringify(sanitizeValue({
    goal,
    remainingSteps,
    completedSteps: completedSteps.slice(-10),
    lastStep,
    lastObservation,
    tools: toolSummary
  }));
  return [
    { role: 'system', content: sys },
    { role: 'user', content: user }
  ];
}

function buildVerifierMessages({ goal, completionCriteria, observations }) {
  const sys = [
    'You are Maple Verifier. Return ONLY a single valid JSON object matching schema "maple.agent.verify/1".',
    'Required keys: schema, verdict ("verified"|"partial"|"unverified"|"failed"), summary, evidence (string[]), missingEvidence (string[]).',
    'Return verdict="verified" ONLY when observed tool evidence actually confirms the goal completion criteria.'
  ].join(' ');
  const user = JSON.stringify(sanitizeValue({
    goal,
    completionCriteria,
    observations: observations.slice(-12)
  }));
  return [
    { role: 'system', content: sys },
    { role: 'user', content: user }
  ];
}

function buildRepairMessages(previousMessages, validationError, expectedSchema) {
  return [
    ...previousMessages,
    {
      role: 'user',
      content: `Your previous response failed strict validation (${validationError}). Reply ONLY with a single valid JSON object matching schema "${expectedSchema}" and no extra text.`
    }
  ];
}

module.exports = {
  PLAN_SCHEMA,
  DECISION_SCHEMA,
  VERIFY_SCHEMA,
  MAX_RESPONSE_CHARS,
  extractStrictJson,
  validatePlanResponse,
  validateDecisionResponse,
  validateVerifyResponse,
  deriveStepJobRequestKey,
  hashJobRequestKey,
  summarizeToolCatalog,
  buildPlannerMessages,
  buildDecisionMessages,
  buildVerifierMessages,
  buildRepairMessages
};
