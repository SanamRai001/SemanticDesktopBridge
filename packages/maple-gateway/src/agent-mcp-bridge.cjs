'use strict';

// Narrow authenticated MCP entry point for the existing Agent Loop.
// MCP-delegated tasks are intentionally limited to maple_status until broader
// tool exposure receives a separate security review.
const TOOL_NAME = 'maple_agent_task';
const ALLOWED_TOOLS = Object.freeze(['maple_status']);
const TASK_ID_RE = /^tsk_[a-f0-9]{16,32}$/;
const PROVIDER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;

const descriptor = Object.freeze({
  name: TOOL_NAME,
  description: 'Submit a bounded Maple Agent task or inspect one of your own tasks. MCP-delegated tasks currently allow only the read-only maple_status operation. Requires an explicit enabled local/free provider ID; paid fallback is disabled.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      action: { type: 'string', enum: ['submit', 'status'] },
      goal: { type: 'string', minLength: 1, maxLength: 2000 },
      taskId: { type: 'string', pattern: '^tsk_[a-f0-9]{16,32}$' },
      requestKey: { type: 'string', minLength: 1, maxLength: 128 },
      providerId: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$' }
    },
    required: ['action']
  }
});

function createAgentMcpBridge({ taskEngine, agentLoop, providerStore } = {}) {
  if (!taskEngine || typeof taskEngine.createTask !== 'function' || typeof taskEngine.getTask !== 'function') {
    throw new TypeError('task_engine_required');
  }
  if (!agentLoop || typeof agentLoop.enqueue !== 'function') {
    throw new TypeError('agent_loop_required');
  }
  if (!providerStore || typeof providerStore.listProviders !== 'function') {
    throw new TypeError('provider_store_required');
  }

  function ownerContext(ctx, providerId = null) {
    if (ctx?.transport !== 'http' || ctx.authenticated !== true ||
        typeof ctx.clientId !== 'string' || !ctx.clientId ||
        !Number.isSafeInteger(ctx.clientGeneration) || ctx.clientGeneration < 1) {
      throw new Error('authenticated_mcp_client_required');
    }
    return {
      ownerClientId: `mcp:${ctx.clientId}:${ctx.clientGeneration}`,
      requesterClientId: ctx.clientId,
      requesterGeneration: ctx.clientGeneration,
      source: 'mcp_delegation',
      providerId,
      allowFallback: false,
      allowedTools: ALLOWED_TOOLS
    };
  }

  function execute(args = {}, ctx) {
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      return { status: 'BLOCKED', reason: 'invalid_agent_task_arguments' };
    }
    try {
      if (args.action === 'submit') {
        if (Object.keys(args).some(k => !['action', 'goal', 'requestKey', 'providerId'].includes(k)) ||
            typeof args.goal !== 'string' || !args.goal.trim() ||
            typeof args.providerId !== 'string' || !PROVIDER_ID_RE.test(args.providerId)) {
          return { status: 'BLOCKED', reason: 'invalid_agent_task_submission' };
        }
        const listed = providerStore.listProviders();
        const provider = listed.providers.find(p => p.providerId === args.providerId && p.enabled);
        if (!provider) return { status: 'BLOCKED', reason: 'requested_provider_not_found_or_disabled' };
        const isLocalFree = ['ollama', 'lmstudio'].includes(provider.kind) &&
          (provider.pricingTier === 'local_free' || provider.isLocal === true);
        if (!isLocalFree) return { status: 'BLOCKED', reason: 'mcp_agent_requires_local_free_provider' };
        if (typeof agentLoop.isAccepting === 'function' && !agentLoop.isAccepting()) {
          return { status: 'BLOCKED', reason: 'agent_loop_unavailable' };
        }
        const context = ownerContext(ctx, args.providerId);
        const created = taskEngine.createTask({
          goal: args.goal,
          ...(args.requestKey ? { requestKey: args.requestKey } : {}),
          budgets: { maxSteps: 1, maxStepDurationMs: 30_000, maxTotalDurationMs: 60_000 },
          providerId: args.providerId,
          allowFallback: false,
          allowedTools: [...ALLOWED_TOOLS]
        }, context);
        if (created.task.status === 'CREATED' && !(typeof agentLoop.isRunning === 'function' && agentLoop.isRunning(created.task.taskId))) {
          try {
            void agentLoop.enqueue(created.task.taskId, context);
          } catch {
            return { status: 'BLOCKED', reason: 'agent_loop_unavailable', task: created.task };
          }
        }
        return { status: created.created ? 'CREATED' : 'EXISTS', task: created.task };
      }
      if (args.action === 'status') {
        if (Object.keys(args).some(k => !['action', 'taskId'].includes(k)) ||
            typeof args.taskId !== 'string' || !TASK_ID_RE.test(args.taskId)) {
          return { status: 'BLOCKED', reason: 'invalid_agent_task_status_request' };
        }
        return { status: 'OK', task: taskEngine.getTask(args.taskId, ownerContext(ctx)) };
      }
      return { status: 'BLOCKED', reason: 'unsupported_agent_task_action' };
    } catch (err) {
      const reason = String(err?.message || 'agent_task_failed').slice(0, 120);
      return { status: reason === 'task_access_denied' || reason === 'task_not_found' ? 'NOT_FOUND' : 'BLOCKED', reason };
    }
  }

  return Object.freeze({ descriptor, execute });
}

module.exports = { TOOL_NAME, ALLOWED_TOOLS, descriptor, createAgentMcpBridge };
