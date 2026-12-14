import type { McpInboundLink, McpOutboundServer, ConfigRuntime } from '../../configContracts.ts';

export interface ClientAccessState {
  active: boolean;
  label: 'Active' | 'Revoked';
  tone: 'allow' | 'deny';
}

export function clientAccessState(revokedAt: string | null | undefined): ClientAccessState {
  const active = !revokedAt;
  return {
    active,
    label: active ? 'Active' : 'Revoked',
    tone: active ? 'allow' : 'deny'
  };
}

export function mcpEndpointUrl(runtime: Pick<ConfigRuntime, 'hubPort'> | null | undefined): string | null {
  if (!runtime || !Number.isSafeInteger(runtime.hubPort) || runtime.hubPort < 1 || runtime.hubPort > 65535) {
    return null;
  }
  return `http://127.0.0.1:${runtime.hubPort}/mcp`;
}

export type GatewayAvailability = 'available' | 'starting' | 'unavailable' | 'unknown';

export function gatewayAvailability(state: string | null | undefined): GatewayAvailability {
  if (state === 'RUNNING') return 'available';
  if (state === 'STARTING' || state === 'RECOVERING') return 'starting';
  if (state === 'STOPPED' || state === 'FAILED' || state === 'DEGRADED') return 'unavailable';
  return 'unknown';
}

export function inboundPresetState(link: Pick<McpInboundLink, 'enabled'>): { label: string; tone: 'allow' | 'neutral' } {
  return link.enabled
    ? { label: 'Enabled in config', tone: 'allow' }
    : { label: 'Disabled in config', tone: 'neutral' };
}

export function outboundServerTarget(server: Pick<McpOutboundServer, 'transport' | 'command' | 'args' | 'endpointUrl'>): string {
  if (server.transport === 'http') return server.endpointUrl || 'Endpoint not set';
  const command = server.command || 'Command not set';
  const args = Array.isArray(server.args) && server.args.length > 0 ? ` ${server.args.join(' ')}` : '';
  return `${command}${args}`;
}

export function transportLabel(transport: string | null | undefined): string {
  switch (transport) {
    case 'remote-oauth': return 'Remote OAuth';
    case 'stdio-http-proxy': return 'stdio → HTTP proxy';
    case 'stdio': return 'stdio';
    case 'http': return 'HTTP';
    default: return transport || 'Unknown';
  }
}
