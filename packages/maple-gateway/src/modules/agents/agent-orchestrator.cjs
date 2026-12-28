'use strict';
// Balanced Specialist Agent Orchestrator for Maple.
// Coordinates TerminalAgent, BrowserAgent, and DesktopAgent behind one shared contract so
// Maple's main Task Agent, MCP clients, non-MCP web AIs (via Extension), and Control Center
// can either delegate multi-step domain plans or invoke individual specialist actions directly,
// with every sensitive action gated by Maple's authorization boundary and Action Receipts.
const crypto = require('node:crypto');
const { scrubSecrets } = require('../../provider-credential-store.cjs');

function createAgentOrchestrator({
  terminalAgent,
  browserAgent,
  desktopAgent,
  receiptStore = null,
  auditLogger = null
} = {}) {
  const agents = new Map();
  for (const agent of [terminalAgent, browserAgent, desktopAgent]) {
    if (agent && agent.id) agents.set(agent.id, agent);
  }

  function listAgents() {
    return [...agents.values()].map(a => ({
      id: a.id,
      name: a.name,
      domain: a.domain,
      capabilities: a.capabilities,
      riskRanks: a.riskRanks,
      status: a.getStatus()
    }));
  }

  function getAgent(agentId) {
    return agents.get(agentId) || null;
  }

  async function dispatch({
    agentId,
    action,
    args = {},
    requester = 'owner',
    authorize = null
  } = {}) {
    const agent = agents.get(agentId);
    if (!agent) {
      return { status: 'FAILED', reason: `unknown_specialist_agent:${agentId}` };
    }
    if (!agent.capabilities.includes(action)) {
      return { status: 'FAILED', reason: `unsupported_agent_action:${agentId}.${action}` };
    }

    const riskRank = agent.riskRanks?.[action] ?? 2;
    const startedAt = Date.now();

    if (typeof authorize === 'function') {
      const decision = await authorize({
        agentId: agent.id,
        action,
        riskRank,
        requester,
        args
      });
      if (!decision || decision.allowed !== true) {
        const blocked = {
          status: 'BLOCKED',
          agentId: agent.id,
          action,
          riskRank,
          reason: decision?.reason || 'specialist_agent_authorization_denied'
        };
        recordOutcome(agent.id, action, requester, blocked, Date.now() - startedAt);
        return blocked;
      }
    }

    let result;
    try {
      result = await agent.executeAction(action, args);
    } catch (err) {
      result = {
        status: 'FAILED',
        reason: scrubSecrets(err?.message || 'specialist_agent_execution_error')
      };
    }

    const durationMs = Date.now() - startedAt;
    const receipt = recordOutcome(agent.id, action, requester, result, durationMs);
    return {
      ...result,
      agentId: agent.id,
      action,
      riskRank,
      durationMs,
      receiptId: receipt?.receiptId || null
    };
  }

  function recordOutcome(agentId, action, requester, result, durationMs) {
    let receipt = null;
    if (receiptStore && typeof receiptStore.recordReceipt === 'function') {
      try {
        const rawStatus = String(result?.status || 'UNKNOWN');
        const outcome = (rawStatus === 'COMPLETED' || rawStatus === 'VERIFIED')
          ? 'OBSERVED_EXPECTED'
          : (rawStatus === 'DENIED' || rawStatus === 'BLOCKED' || rawStatus === 'FAILED')
            ? rawStatus
            : 'UNKNOWN';
        const isReadOnly = /^(list|get|status|inspect|read|probe|discover|check|search|info)(?:_|$)/i.test(String(action || ''));
        receipt = receiptStore.recordReceipt({
          tool: `maple_agent_${agentId}`,
          action,
          clientId: String(requester || 'owner'),
          riskRank: isReadOnly ? 0 : 2,
          outcome,
          sideEffectCommitted: isReadOnly ? 'NO' : null,
          status: rawStatus === 'COMPLETED' ? 'VERIFIED' : rawStatus,
          durationMs,
          summary: `Specialist ${agentId}.${action} -> ${rawStatus}`,
          target: agentId
        });
      } catch {}
    }
    if (auditLogger && typeof auditLogger.record === 'function') {
      try {
        auditLogger.record({
          event: 'specialist_agent_action',
          agentId,
          action,
          requester: String(requester || 'owner'),
          status: result?.status || 'UNKNOWN',
          durationMs
        });
      } catch {}
    }
    return receipt;
  }

  async function delegatePlan({
    goal = '',
    steps = [],
    requester = 'task-agent',
    authorize = null,
    signal = null
  } = {}) {
    if (!Array.isArray(steps) || steps.length === 0) {
      return { status: 'FAILED', reason: 'delegation_steps_required', stepResults: [] };
    }
    if (steps.length > 16) {
      return { status: 'FAILED', reason: 'too_many_delegation_steps', stepResults: [] };
    }

    const runId = `orch_${crypto.randomBytes(6).toString('hex')}`;
    const stepResults = [];
    let overallStatus = 'COMPLETED';

    for (let i = 0; i < steps.length; i++) {
      if (signal?.aborted) {
        overallStatus = 'CANCELLED';
        break;
      }
      const step = steps[i];
      const stepOut = await dispatch({
        agentId: step.agentId,
        action: step.action,
        args: step.args || {},
        requester,
        authorize
      });
      stepResults.push({ stepIndex: i, ...stepOut });
      if (stepOut.status === 'BLOCKED' || stepOut.status === 'FAILED' || stepOut.status === 'UNKNOWN') {
        overallStatus = stepOut.status;
        break;
      }
    }

    return {
      runId,
      goal: scrubSecrets(String(goal || '')).slice(0, 240),
      status: overallStatus,
      completedSteps: stepResults.filter(s => s.status === 'COMPLETED').length,
      totalSteps: steps.length,
      stepResults
    };
  }

  function listTools() {
    return [
      {
        name: 'maple_agent_list',
        description: 'List Maple specialist agents (Terminal, Browser, Desktop) and their live capabilities.',
        riskRank: 0,
        inputSchema: { type: 'object', properties: {} }
      },
      {
        name: 'maple_agent_terminal',
        description: 'Invoke the Terminal Specialist Agent for workspace-confined commands and background services.',
        riskRank: 2,
        inputSchema: {
          type: 'object',
          required: ['action'],
          properties: {
            action: { type: 'string', enum: terminalAgent?.capabilities || [] },
            args: { type: 'object' }
          }
        }
      },
      {
        name: 'maple_agent_browser',
        description: 'Invoke the Browser Specialist Agent for isolated browser navigation and DOM verification.',
        riskRank: 2,
        inputSchema: {
          type: 'object',
          required: ['action'],
          properties: {
            action: { type: 'string', enum: browserAgent?.capabilities || [] },
            args: { type: 'object' }
          }
        }
      },
      {
        name: 'maple_agent_desktop',
        description: 'Invoke the Desktop Specialist Agent for scoped Windows window inspection and guarded actions.',
        riskRank: 2,
        inputSchema: {
          type: 'object',
          required: ['action'],
          properties: {
            action: { type: 'string', enum: desktopAgent?.capabilities || [] },
            args: { type: 'object' }
          }
        }
      },
      {
        name: 'maple_agent_delegate',
        description: 'Delegate a bounded multi-step sequence across Terminal, Browser, and Desktop specialist agents.',
        riskRank: 2,
        inputSchema: {
          type: 'object',
          required: ['steps'],
          properties: {
            goal: { type: 'string' },
            steps: { type: 'array', items: { type: 'object' } }
          }
        }
      }
    ];
  }

  async function dispatchTool(toolName, args = {}, ctx = {}) {
    if (toolName === 'maple_agent_list') {
      return { status: 'COMPLETED', agents: listAgents() };
    }
    if (toolName === 'maple_agent_terminal') {
      return dispatch({ agentId: 'terminal', action: args.action, args: args.args || args, requester: ctx.requester, authorize: ctx.authorize });
    }
    if (toolName === 'maple_agent_browser') {
      return dispatch({ agentId: 'browser', action: args.action, args: args.args || args, requester: ctx.requester, authorize: ctx.authorize });
    }
    if (toolName === 'maple_agent_desktop') {
      return dispatch({ agentId: 'desktop', action: args.action, args: args.args || args, requester: ctx.requester, authorize: ctx.authorize });
    }
    if (toolName === 'maple_agent_delegate') {
      return delegatePlan({ goal: args.goal, steps: args.steps, requester: ctx.requester, authorize: ctx.authorize, signal: ctx.signal });
    }
    return null;
  }

  function shutdown() {
    for (const agent of agents.values()) {
      try { agent.cancelAll(); } catch {}
    }
  }

  return Object.freeze({
    listAgents,
    getAgent,
    dispatch,
    delegatePlan,
    listTools,
    dispatchTool,
    shutdown
  });
}

module.exports = {
  createAgentOrchestrator
};
