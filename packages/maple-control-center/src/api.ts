// Typed client for Maple's loopback-only Phase 2 Permission Management API.
// Never stores bootstrap tokens in localStorage; uses HttpOnly SameSite=Strict cookie + X-Maple-Csrf.

export type CapabilityDecision = 'allow' | 'ask' | 'deny';
export type FolderCapability = 'read' | 'write' | 'create' | 'delete' | 'execute' | 'list';
export type FeatureState = 'enabled' | 'ask_only' | 'disabled';
export type BlockKind = 'path' | 'app' | 'command' | 'domain' | 'tool';
export type AutonomyProfile = 'strict' | 'balanced' | 'maximum';

export interface FolderRule {
  id: string;
  path: string;
  capabilities: Record<FolderCapability, CapabilityDecision>;
  inherit: boolean;
  createdAt: number;
  updatedAt: number;
  expiresAt: number | null;
  revokedAt: number | null;
  note: string | null;
}

export interface BlockedResource {
  id: string;
  kind: BlockKind;
  pattern: string;
  reason: string | null;
  createdAt: number;
  expiresAt: number | null;
  revokedAt: number | null;
}

export interface EffectiveResult {
  decision: 'ALLOW' | 'ASK' | 'DENY' | 'FALLBACK_EXISTING';
  allowed: boolean;
  requiresApproval: boolean;
  reason: string | null;
  matchedRule: Record<string, unknown> | null;
  policyVersion: number | null;
  feature: string | null;
  folderCapability: string | null;
  trace: string[];
}

export interface GrantRecord {
  grantId: string;
  clientId: string;
  clientGeneration: number;
  globalEpoch: number;
  capability: string;
  riskRank: number;
  scope: string;
  target: Record<string, unknown> | null;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
}

export interface ClientRecord {
  clientId: string;
  name: string;
  generation: number;
  revokedAt: string | null;
  createdAt: string | null;
}

export interface AuditEvent {
  ts: string;
  eventType?: string;
  tool?: string | null;
  clientId?: string | null;
  mapleClientId?: string | null;
  transport?: string | null;
  decision?: string | null;
  status?: string | null;
  reason?: string | null;
  elapsedMs?: number;
}

export type ProviderKind = 'openai' | 'gemini' | 'anthropic' | 'openrouter' | 'ollama' | 'lmstudio' | 'openai_compatible';
export type SelectionStrategy = 'priority' | 'round_robin' | 'failover';

export interface ProviderCostPolicy {
  paidUsageEnabled: boolean;
  monetaryBudgetUsd: number;
  spentUsd: number;
  allowPaidFallback: boolean;
  updatedAt: number;
}

export interface ProviderCredentialMeta {
  credentialId: string;
  label: string;
  priority: number;
  enabled: boolean;
  status: string;
  maskedPreview: string;
  keyVersion: number;
  createdAt: number;
  updatedAt: number;
  lastUsedAt: number | null;
  lastErrorCode: string | null;
  cooldownUntil: number | null;
  stats: { requests: number; successes: number; failures: number; rateLimits: number };
}

export interface ProviderTestSummary {
  ok: boolean;
  status: string;
  testedAt?: number;
  latencyMs: number | null;
  modelCount: number | null;
  errorCode: string | null;
  safeMessage: string | null;
}

export interface ProviderRecord {
  providerId: string;
  kind: ProviderKind;
  name: string;
  deployment: 'local' | 'cloud' | 'custom';
  isLocal: boolean;
  requiresApiKey: boolean;
  pricingTier: 'local_free' | 'cloud_paid';
  priority: number;
  baseUrl: string;
  defaultModel: string | null;
  enabled: boolean;
  selectionStrategy: SelectionStrategy;
  lastTest: ProviderTestSummary | null;
  createdAt: number;
  updatedAt: number;
  credentialCount: number;
  activeCredentialCount: number;
  credentials: ProviderCredentialMeta[];
}

export interface DiscoveredModel {
  id: string;
  displayName: string;
  isFree: boolean;
  pricing: { promptPerTokenUsd: number; completionPerTokenUsd: number } | null;
}

export interface DiscoveredRepoRecord {
  id: string;
  path: string;
  status: string;
}

export interface RepoDetailRecord extends DiscoveredRepoRecord {
  branch: string | null;
  head: string | null;
  protectedBranch: boolean;
  availableScripts: string[];
}

export class ApiError extends Error {
  status: number;
  code: string;
  reason?: string;
  constructor(status: number, code: string, reason?: string) {
    super(reason || code);
    this.status = status;
    this.code = code;
    this.reason = reason;
  }
}

export class ControlApiClient {
  private csrfToken: string | null = null;
  private onUnauthorized: (() => void) | null = null;

  setUnauthorizedHandler(fn: () => void) {
    this.onUnauthorized = fn;
  }

  setCsrfToken(token: string | null) {
    this.csrfToken = token;
  }

  getCsrfToken(): string | null {
    return this.csrfToken;
  }

  private async request<T>(method: string, path: string, body?: Record<string, unknown>): Promise<T> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (['POST', 'PATCH', 'DELETE'].includes(method) && this.csrfToken) {
      headers['X-Maple-Csrf'] = this.csrfToken;
    }
    const res = await fetch(path, {
      method,
      credentials: 'include',
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const text = await res.text();
    let data: Record<string, unknown> = {};
    try { data = text ? JSON.parse(text) : {}; } catch {}

    if (res.status === 401) {
      this.csrfToken = null;
      if (this.onUnauthorized && path !== '/api/v1/auth/session') {
        this.onUnauthorized();
      }
      throw new ApiError(401, String(data.error || 'unauthorized'), typeof data.reason === 'string' ? data.reason : undefined);
    }
    if (!res.ok) {
      throw new ApiError(res.status, String(data.error || `http_${res.status}`), typeof data.reason === 'string' ? data.reason : undefined);
    }
    return data as T;
  }

  async login(bootstrapToken: string): Promise<{ authenticated: boolean; csrfToken: string; expiresAt: number }> {
    const res = await this.request<{ authenticated: boolean; csrfToken: string; expiresAt: number }>(
      'POST', '/api/v1/auth/session', { bootstrapToken }
    );
    this.csrfToken = res.csrfToken;
    return res;
  }

  async logout(): Promise<void> {
    try {
      await this.request('POST', '/api/v1/auth/logout');
    } finally {
      this.csrfToken = null;
    }
  }

  listFolders() {
    return this.request<{
      ok: boolean;
      policyVersion: number;
      strictFolderDefaultDeny: boolean;
      capabilities: FolderCapability[];
      folders: FolderRule[];
    }>('GET', '/api/v1/security/folders');
  }

  addFolder(payload: {
    path: string;
    capabilities: Record<FolderCapability, CapabilityDecision>;
    inherit: boolean;
    note?: string | null;
    confirmRelaxation?: boolean;
  }) {
    return this.request<{ ok: boolean; policyVersion: number; rule: FolderRule }>('POST', '/api/v1/security/folders', payload);
  }

  revokeFolder(id: string) {
    return this.request<{ ok: boolean; policyVersion: number; ruleId: string }>('DELETE', `/api/v1/security/folders/${encodeURIComponent(id)}`);
  }

  listBlocks() {
    return this.request<{ ok: boolean; policyVersion: number; kinds: BlockKind[]; blocks: BlockedResource[] }>('GET', '/api/v1/security/blocks');
  }

  addBlock(payload: { kind: BlockKind; pattern: string; reason?: string | null }) {
    return this.request<{ ok: boolean; policyVersion: number; block: BlockedResource }>('POST', '/api/v1/security/blocks', payload);
  }

  removeBlock(id: string, confirmRelaxation: boolean) {
    return this.request<{ ok: boolean; policyVersion: number; blockId: string }>(
      'DELETE', `/api/v1/security/blocks/${encodeURIComponent(id)}`, { confirmRelaxation }
    );
  }

  listFeatures() {
    return this.request<{ ok: boolean; policyVersion: number; validStates: FeatureState[]; features: Record<string, FeatureState> }>('GET', '/api/v1/security/features');
  }

  updateFeature(feature: string, state: FeatureState) {
    return this.request<{ ok: boolean; policyVersion: number; feature: string; state: FeatureState }>(
      'PATCH', `/api/v1/security/features/${encodeURIComponent(feature)}`, { state }
    );
  }

  getAutonomy() {
    return this.request<{
      ok: boolean;
      policyVersion: number;
      validProfiles: AutonomyProfile[];
      autonomy: { globalDefault: AutonomyProfile; projectOverrides: Record<string, { path: string; profile: AutonomyProfile }> };
      strictFolderDefaultDeny: boolean;
    }>('GET', '/api/v1/security/autonomy');
  }

  updateAutonomy(payload: {
    globalDefault?: AutonomyProfile;
    projectPath?: string;
    projectProfile?: AutonomyProfile | null;
    strictFolderDefaultDeny?: boolean;
    confirmRelaxation?: boolean;
  }) {
    return this.request<{ ok: boolean; policyVersion: number }>('PATCH', '/api/v1/security/autonomy', payload);
  }

  evaluateEffective(payload: {
    tool?: string;
    path?: string;
    capability?: FolderCapability;
    command?: string;
    app?: string;
    domain?: string;
  }) {
    return this.request<{ ok: boolean; effective: EffectiveResult }>('POST', '/api/v1/security/effective', payload);
  }

  listRepos() {
    return this.request<{ ok: boolean; httpDevWritesEnabled: boolean; repos: DiscoveredRepoRecord[] }>('GET', '/api/v1/security/repos');
  }

  inspectRepo(repoId: string) {
    return this.request<{ ok: boolean; httpDevWritesEnabled: boolean; repo: RepoDetailRecord }>(
      'GET', `/api/v1/security/repos?repoId=${encodeURIComponent(repoId)}`
    );
  }

  listGrants() {
    return this.request<{ ok: boolean; httpDevWritesEnabled?: boolean; storeVersion: number; globalEpoch: number; grants: GrantRecord[] }>('GET', '/api/v1/security/grants');
  }

  createGrant(payload: {
    clientId: string;
    repoId: string;
    capability: 'source.edit' | 'tests.run' | 'git.stage';
    ttlMs?: number;
    testOp?: 'npm_script' | 'node_test';
    script?: string;
    cwd?: string;
    testPath?: string;
  }) {
    return this.request<{ ok: boolean; grant: GrantRecord; storeVersion: number; globalEpoch: number }>('POST', '/api/v1/security/grants', payload);
  }

  revokeGrant(grantId: string) {
    return this.request<{ status: string }>('DELETE', `/api/v1/security/grants/${encodeURIComponent(grantId)}`);
  }

  revokeAllGrants() {
    return this.request<{ ok: boolean; status: string }>('POST', '/api/v1/security/grants/revoke-all');
  }

  listClients() {
    return this.request<{ ok: boolean; clients: ClientRecord[] }>('GET', '/api/v1/clients');
  }

  revokeClient(clientId: string) {
    return this.request<{ ok: boolean; clientId: string; generation: number; revokedGrants: number }>(
      'POST', `/api/v1/clients/${encodeURIComponent(clientId)}/revoke`
    );
  }

  listActivity(params: { limit?: number; offset?: number; clientId?: string; tool?: string; decision?: string } = {}) {
    const qs = new URLSearchParams();
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.offset !== undefined) qs.set('offset', String(params.offset));
    if (params.clientId) qs.set('clientId', params.clientId);
    if (params.tool) qs.set('tool', params.tool);
    if (params.decision) qs.set('decision', params.decision);
    return this.request<{
      ok: boolean;
      events: AuditEvent[];
      total: number;
      offset: number;
      limit: number;
      nextOffset: number;
      complete: boolean;
    }>('GET', `/api/v1/security/activity?${qs.toString()}`);
  }

  listProviders() {
    return this.request<{
      ok: boolean;
      storeVersion: number;
      costPolicy: ProviderCostPolicy;
      supportedKinds: Array<{ kind: ProviderKind; displayName: string; deployment: string; defaultBaseUrl: string; requiresApiKey: boolean }>;
      providers: ProviderRecord[];
    }>('GET', '/api/v1/providers');
  }

  addProvider(payload: {
    kind: ProviderKind;
    name: string;
    baseUrl?: string | null;
    defaultModel?: string | null;
    priority?: number;
    selectionStrategy?: SelectionStrategy;
    enabled?: boolean;
  }) {
    return this.request<{ ok: boolean; storeVersion: number; provider: ProviderRecord }>('POST', '/api/v1/providers', payload);
  }

  updateProvider(providerId: string, payload: {
    name?: string;
    baseUrl?: string;
    defaultModel?: string | null;
    priority?: number;
    selectionStrategy?: SelectionStrategy;
    enabled?: boolean;
  }) {
    return this.request<{ ok: boolean; storeVersion: number; provider: ProviderRecord }>('PATCH', `/api/v1/providers/${encodeURIComponent(providerId)}`, payload);
  }

  removeProvider(providerId: string) {
    return this.request<{ ok: boolean; storeVersion: number; providerId: string }>('DELETE', `/api/v1/providers/${encodeURIComponent(providerId)}`);
  }

  testProvider(providerId: string, credentialId?: string) {
    return this.request<{ ok: boolean; test: ProviderTestSummary; provider: ProviderRecord }>(
      'POST', `/api/v1/providers/${encodeURIComponent(providerId)}/test`, credentialId ? { credentialId } : {}
    );
  }

  discoverProviderModels(providerId: string) {
    return this.request<{ ok: boolean; providerId: string; models: DiscoveredModel[]; latencyMs: number | null; errorCode: string | null; safeMessage: string | null }>(
      'GET', `/api/v1/providers/${encodeURIComponent(providerId)}/models`
    );
  }

  addProviderCredential(providerId: string, payload: { apiKey: string; label?: string; priority?: number; enabled?: boolean }) {
    return this.request<{ ok: boolean; storeVersion: number; credential: ProviderCredentialMeta }>(
      'POST', `/api/v1/providers/${encodeURIComponent(providerId)}/credentials`, payload
    );
  }

  updateProviderCredential(providerId: string, credentialId: string, payload: { apiKey?: string; label?: string; priority?: number; enabled?: boolean }) {
    return this.request<{ ok: boolean; storeVersion: number; credential: ProviderCredentialMeta }>(
      'PATCH', `/api/v1/providers/${encodeURIComponent(providerId)}/credentials/${encodeURIComponent(credentialId)}`, payload
    );
  }

  removeProviderCredential(providerId: string, credentialId: string) {
    return this.request<{ ok: boolean; storeVersion: number; providerId: string; credentialId: string }>(
      'DELETE', `/api/v1/providers/${encodeURIComponent(providerId)}/credentials/${encodeURIComponent(credentialId)}`
    );
  }

  updateCostPolicy(payload: {
    paidUsageEnabled?: boolean;
    monetaryBudgetUsd?: number;
    allowPaidFallback?: boolean;
    resetSpent?: boolean;
    confirmRelaxation?: boolean;
  }) {
    return this.request<{ ok: boolean; storeVersion: number; costPolicy: ProviderCostPolicy }>('PATCH', '/api/v1/providers/cost-policy', payload);
  }
}

export const api = new ControlApiClient();
