// Typed read contracts for the existing /api/v1/config/* domains.
// These mirror the gateway's config schema; they do not add backend behavior.
// Secret plaintext and secret resolution are never part of these contracts.

export interface ConfigRuntime {
  hubPort: number;
  oauthPort: number;
  controlPort: number;
  uiPort: number;
  lifecyclePort: number;
  oauthPublicUrl: string | null;
  enableUi: boolean;
  openBrowser: boolean;
  enableHttpDevWrites: boolean;
  enableFeedback: boolean;
  enableFeedbackRead: boolean;
}

export interface AiDefaults {
  defaultProviderId: string | null;
  allowPaidFallback: boolean;
}

export type TunnelKind = 'cloudflare' | 'legacy';

export interface CloudflareTunnelConfig {
  enabled: boolean;
  tunnelName: string | null;
  publicUrl: string | null;
  binaryPath: string | null;
  secretRef: string | null;
}

export interface LegacyTunnelConfig {
  enabled: boolean;
  profileName: string;
  binaryPath: string | null;
  chatgptClientId: string;
  secretRef: string | null;
}

export interface TunnelConfig {
  primary: TunnelKind;
  cloudflare: CloudflareTunnelConfig;
  legacy: LegacyTunnelConfig;
}

export interface WorkspaceServices {
  hub: boolean;
  ui: boolean;
  oauth: boolean;
  tunnel: boolean;
  devWrites: boolean;
}

export interface WorkspaceProfile {
  workspaceId: string;
  name: string;
  repoPath: string;
  description: string | null;
  services: WorkspaceServices;
  defaultProviderId: string | null;
  createdAt: number;
  updatedAt: number;
}

export type McpClientType = 'chatgpt' | 'claude-desktop' | 'claude-code' | 'gemini-cli' | 'custom';
export type McpInboundTransport = 'remote-oauth' | 'stdio-http-proxy' | 'stdio';
export type McpOutboundTransport = 'stdio' | 'http';

export interface McpInboundLink {
  linkId: string;
  label: string;
  clientType: McpClientType;
  transport: McpInboundTransport;
  endpointUrl: string | null;
  clientId: string | null;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface McpOutboundServer {
  serverId: string;
  name: string;
  transport: McpOutboundTransport;
  command: string | null;
  args: string[];
  endpointUrl: string | null;
  envVarNames: string[];
  // Returned by the config API but intentionally never rendered in the Control Center.
  secretRef: string | null;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface SecretMetadata {
  secretRef: string;
  namespace: string;
  secretId: string;
  label: string | null;
  maskedPreview: string;
  createdAt: number;
  updatedAt: number;
}

export interface MapleConfig {
  schema: string;
  configVersion: number;
  storeVersion: number;
  updatedAt: number;
  runtime: ConfigRuntime;
  tunnels: TunnelConfig;
  mcp: {
    inbound: { links: McpInboundLink[] };
    outbound: { servers: McpOutboundServer[] };
  };
  workspaces: WorkspaceProfile[];
  activeWorkspaceId: string | null;
  ai: AiDefaults;
}

export interface ConfigRuntimeResponse { ok: boolean; runtime: ConfigRuntime; }
export interface ConfigAiResponse { ok: boolean; ai: AiDefaults; }
export interface ConfigTunnelsResponse { ok: boolean; tunnels: TunnelConfig; }
export interface ConfigWorkspacesResponse { ok: boolean; workspaces: WorkspaceProfile[]; activeWorkspaceId: string | null; }
export interface ConfigMcpInboundResponse { ok: boolean; links: McpInboundLink[]; }
export interface ConfigMcpOutboundResponse { ok: boolean; servers: McpOutboundServer[]; }
export interface ConfigSecretsResponse { ok: boolean; secrets: SecretMetadata[]; }
export interface ConfigEnvelopeResponse { ok: boolean; config: MapleConfig; }
