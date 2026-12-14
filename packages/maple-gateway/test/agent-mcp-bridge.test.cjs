'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAgentMcpBridge, TOOL_NAME, ALLOWED_TOOLS } = require('../src/agent-mcp-bridge.cjs');

function makeHarness(providers = []) {
  const tasks = new Map();
  const calls = [];
  const taskEngine = {
    createTask(input, context) {
      const task = {
        taskId: 'tsk_0123456789abcdef0123',
        ownerClientId: context.ownerClientId,
        requesterClientId: context.requesterClientId,
        requesterGeneration: context.requesterGeneration,
        providerId: context.providerId,
        allowFallback: context.allowFallback,
        allowedTools: context.allowedTools,
        goal: input.goal,
        status: 'CREATED'
      };
      tasks.set(task.taskId, task);
      calls.push({ input, context });
      return { created: true, task };
    },
    getTask(taskId, context) {
      const task = tasks.get(taskId);
      if (!task) throw new Error('task_not_found');
      if (task.ownerClientId !== context.ownerClientId) throw new Error('task_access_denied');
      return task;
    }
  };
  const agentLoop = { enqueue: async (...args) => { calls.push({ enqueue: args }); } };
  const providerStore = { listProviders: () => ({ providers: providers.map(p => ({ kind: 'ollama', ...p })) }) };
  return { bridge: createAgentMcpBridge({ taskEngine, agentLoop, providerStore }), calls, tasks };
}

const ctx = Object.freeze({
  transport: 'http',
  authenticated: true,
  clientId: 'chatgpt-tunnel',
  clientGeneration: 7
});

test('MCP bridge exposes one bounded task tool and pins local provider without fallback', async () => {
  const h = makeHarness([{ providerId: 'ollama-local', enabled: true, isLocal: true, pricingTier: 'local_free' }]);
  assert.equal(h.bridge.descriptor.name, TOOL_NAME);
  assert.deepEqual(ALLOWED_TOOLS, ['maple_status']);

  const result = h.bridge.execute({
    action: 'submit',
    goal: 'Read Maple status and report the result',
    providerId: 'ollama-local',
    requestKey: 'mcp-smoke-001'
  }, ctx);

  assert.equal(result.status, 'CREATED');
  assert.equal(result.task.ownerClientId, 'mcp:chatgpt-tunnel:7');
  assert.equal(result.task.requesterClientId, 'chatgpt-tunnel');
  assert.equal(result.task.requesterGeneration, 7);
  assert.equal(result.task.providerId, 'ollama-local');
  assert.equal(result.task.allowFallback, false);
  assert.deepEqual(result.task.allowedTools, ['maple_status']);
  assert.equal(h.calls[1].enqueue[0], result.task.taskId);
  assert.equal(h.calls[1].enqueue[1].requesterClientId, 'chatgpt-tunnel');
});

test('MCP bridge rejects missing identity and paid providers before task creation', () => {
  const h = makeHarness([
    { providerId: 'ollama-local', enabled: true, isLocal: true, pricingTier: 'local_free' },
    { providerId: 'cloud-paid', enabled: true, isLocal: false, pricingTier: 'paid' }
  ]);
  assert.equal(h.bridge.execute({
    action: 'submit', goal: 'Do work', providerId: 'ollama-local'
  }, null).reason, 'authenticated_mcp_client_required');
  assert.equal(h.bridge.execute({
    action: 'submit', goal: 'Do work', providerId: 'cloud-paid'
  }, ctx).reason, 'mcp_agent_requires_local_free_provider');
  assert.equal(h.calls.length, 0);
});

test('MCP bridge status is scoped to authenticated client generation', () => {
  const h = makeHarness([{ providerId: 'ollama-local', enabled: true, isLocal: true, pricingTier: 'local_free' }]);
  const created = h.bridge.execute({
    action: 'submit', goal: 'Read status', providerId: 'ollama-local'
  }, ctx);
  const own = h.bridge.execute({ action: 'status', taskId: created.task.taskId }, ctx);
  assert.equal(own.status, 'OK');

  const other = h.bridge.execute({
    action: 'status', taskId: created.task.taskId
  }, { ...ctx, clientGeneration: 8 });
  assert.equal(other.status, 'NOT_FOUND');
});
