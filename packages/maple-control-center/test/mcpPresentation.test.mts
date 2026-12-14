import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  clientAccessState,
  gatewayAvailability,
  inboundPresetState,
  mcpEndpointUrl,
  outboundServerTarget,
  transportLabel
} from '../src/features/mcp/mcpPresentation.ts';

test('client access is active only when no revocation timestamp exists', () => {
  assert.deepEqual(clientAccessState(null), { active: true, label: 'Active', tone: 'allow' });
  assert.deepEqual(clientAccessState(undefined), { active: true, label: 'Active', tone: 'allow' });
  assert.deepEqual(clientAccessState('2026-12-14T00:00:00.000Z'), {
    active: false,
    label: 'Revoked',
    tone: 'deny'
  });
});

test('MCP endpoint derives only from a valid loopback hub port', () => {
  assert.equal(mcpEndpointUrl({ hubPort: 47821 }), 'http://127.0.0.1:47821/mcp');
  assert.equal(mcpEndpointUrl({ hubPort: 0 }), null);
  assert.equal(mcpEndpointUrl({ hubPort: 70000 }), null);
  assert.equal(mcpEndpointUrl({ hubPort: 1.5 }), null);
  assert.equal(mcpEndpointUrl(null), null);
});

test('gateway availability never reports an unknown or stopped gateway as available', () => {
  assert.equal(gatewayAvailability('RUNNING'), 'available');
  assert.equal(gatewayAvailability('STARTING'), 'starting');
  assert.equal(gatewayAvailability('RECOVERING'), 'starting');
  assert.equal(gatewayAvailability('STOPPED'), 'unavailable');
  assert.equal(gatewayAvailability('DEGRADED'), 'unavailable');
  assert.equal(gatewayAvailability('FAILED'), 'unavailable');
  assert.equal(gatewayAvailability(null), 'unknown');
  assert.equal(gatewayAvailability('something_else'), 'unknown');
});

test('inbound preset state reflects the stored flag without implying runtime application', () => {
  assert.deepEqual(inboundPresetState({ enabled: true }), { label: 'Enabled in config', tone: 'allow' });
  assert.deepEqual(inboundPresetState({ enabled: false }), { label: 'Disabled in config', tone: 'neutral' });
});

test('outbound targets render an endpoint or a bounded command line', () => {
  assert.equal(
    outboundServerTarget({ transport: 'http', command: null, args: [], endpointUrl: 'https://example.test/mcp' }),
    'https://example.test/mcp'
  );
  assert.equal(
    outboundServerTarget({ transport: 'http', command: null, args: [], endpointUrl: null }),
    'Endpoint not set'
  );
  assert.equal(
    outboundServerTarget({ transport: 'stdio', command: 'node', args: ['server.js', '--stdio'], endpointUrl: null }),
    'node server.js --stdio'
  );
  assert.equal(
    outboundServerTarget({ transport: 'stdio', command: null, args: [], endpointUrl: null }),
    'Command not set'
  );
});

test('transport labels cover every transport supported by the config schema', () => {
  assert.equal(transportLabel('remote-oauth'), 'Remote OAuth');
  assert.equal(transportLabel('stdio-http-proxy'), 'stdio → HTTP proxy');
  assert.equal(transportLabel('stdio'), 'stdio');
  assert.equal(transportLabel('http'), 'HTTP');
  assert.equal(transportLabel(null), 'Unknown');
});
