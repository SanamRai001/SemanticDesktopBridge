'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createReceiptStore } = require('../src/receipt-store.cjs');
const { createAgentOrchestrator } = require('../src/modules/agents/agent-orchestrator.cjs');

test('specialist read-only actions record OBSERVED_EXPECTED with sideEffectCommitted=NO and no RECONCILE_FIRST', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-orch-rcp-'));
  try {
    const receiptStore = createReceiptStore({ coordinationDir: dir });
    const mockTerminalAgent = {
      id: 'terminal',
      name: 'Mock Terminal',
      domain: 'terminal',
      capabilities: ['list_sessions'],
      riskRanks: { list_sessions: 0 },
      getStatus: () => ({ available: true }),
      executeAction: async action => ({ status: 'COMPLETED', sessions: [], action })
    };
    const orchestrator = createAgentOrchestrator({
      terminalAgent: mockTerminalAgent,
      receiptStore
    });

    const res = await orchestrator.dispatch({
      agentId: 'terminal',
      action: 'list_sessions',
      args: {},
      requester: 'mcp-http:chatgpt-tunnel'
    });
    assert.equal(res.status, 'COMPLETED');
    assert.ok(res.receiptId);

    const listed = receiptStore.listReceipts({ limit: 5 });
    const rec = listed.find(r => r.receiptId === res.receiptId);
    assert.ok(rec);
    assert.equal(rec.outcome, 'OBSERVED_EXPECTED');
    assert.equal(rec.sideEffectCommitted, 'NO');
    assert.notEqual(rec.retryPolicy, 'RECONCILE_FIRST');
    assert.equal(rec.needsReconciliation, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
