// Typed client for Maple's loopback-only Phase 2 Permission Management API.
// Never stores bootstrap tokens in localStorage; uses HttpOnly SameSite=Strict cookie + X-Maple-Csrf.
import type {
  ConfigAiResponse,
  ConfigEnvelopeResponse,
  ConfigMcpInboundResponse,
  ConfigMcpOutboundResponse,
  ConfigRuntimeResponse,
  ConfigSecretsResponse,
  ConfigTunnelsResponse,
  ConfigWorkspacesResponse
} from './configContracts';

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
  scope: string | null;
  lifetime: 'temporary' | 'persistent';
  target: Record<string, unknown> | null;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  status?: 'ACTIVE' | 'EXPIRED' | 'REVOKED' | 'STALE_EPOCH' | 'CLIENT_REVOKED' | 'STALE_CLIENT' | 'INVALID_EXPIRY';
}

export interface WorkspaceGrantRecord {
  principal: string;
  principalHash: string;
  clientId: string | null;
  repository: string | null;
  rank: number;
  actions: string[];
  expiresInMs: number;
  createdAtMs: number;
  createdAt?: string;
  status: 'ACTIVE' | 'EXPIRED';
}

export interface WorkspaceGrantState {
  active: boolean;
  grantCount: number;
  rank: number | null;
  expiresInMs: number;
  eligibleActions: number;
  lastGrantChange: string | null;
  persistence: 'PROCESS_ONLY';
  authorizationScope: string | null;
}

export interface ClientRecord {
  clientId: string;
  name: string;
  generation: number;
  revokedAt: string | null;
  createdAt: string | null;
}

export interface RuntimeComponentStatus { role: string; pid: number; port: number | null; lifecycle: string; alive: boolean | null; isCurrentHub: boolean; }
export interface RuntimeStatusResponse { ok: boolean; checkedAtMs: number; registry: { status: 'current' | 'stale' | 'degraded' | 'unknown' | 'missing'; reasonCodes: string[]; runId: string | null; generation: number | null; startedAtMs: number | null; updatedAtMs: number | null; }; supervisor: { pid: number | null; alive: boolean | null; }; hub: { pid: number; startedAtMs: number; uptimeMs: number; matchesRegistry: boolean; }; components: RuntimeComponentStatus[]; agentDispatcherAvailable: boolean; codeFreshness: { status: 'current' | 'stale' | 'unknown'; latestSourceMtimeMs: number | null; staleFiles: string[]; }; }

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
  reservedUsd?: number;
  remainingBudgetUsd?: number;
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

export interface RepoSearchMatch {
  id: string;
  name: string;
  path: string;
}

export interface RepoBrowseEntry {
  name: string;
  path: string;
  isGitRepository: boolean;
  isRoot: boolean;
}

export interface RepoBrowseResult {
  ok: boolean;
  currentPath: string | null;
  parentPath: string | null;
  roots: string[];
  entries: RepoBrowseEntry[];
  truncated: boolean;
  executionAuthorized: false;
}

export interface RepoSearchResult {
  ok: boolean;
  query: string;
  matches: RepoSearchMatch[];
  truncated: boolean;
  cancelled: boolean;
  visitedDirectories: number;
  elapsedMs: number | null;
  executionAuthorized: false;
}

export interface RepoSelectionResult {
  ok: boolean;
  repo: {
    id: string;
    name: string;
    path: string;
    branch: string | null;
    head: string;
    remote: string | null;
    clean: boolean | null;
    registered: boolean;
    readAccess: string;
    editAuthorization: string;
    testAuthorization: string;
  };
  executionAuthorized: false;
  persistence?: string;
}

export interface RepoDetailRecord extends DiscoveredRepoRecord {
  branch: string | null;
  head: string | null;
  protectedBranch: boolean;
  availableScripts: string[];
  packageScripts: PackageScripts[];
  nodeTests: DiscoveredNodeTest[];
  discoveryComplete?: boolean;
}

export interface PackageScripts {
  cwd: string;
  availableScripts: string[];
}

export interface DiscoveredNodeTest {
  relPath: string;
}

export interface CapabilityMeta {
  label: string;
  description: string;
  excludedDescription: string;
}

export interface ProfileDefinition {
  id: 'read-only' | 'development' | 'custom';
  name: string;
  description: string;
  custom: boolean;
  grantCapabilities: string[];
  optionalCapabilities?: string[];
}

export interface ProfilesResponse {
  ok: boolean;
  profiles: ProfileDefinition[];
  capabilities: Record<string, CapabilityMeta>;
}

export interface GrantPreviewDraft {
  capability: string;
  constraints: {
    allowedTestOps?: string[] | null;
    allowedNpmScripts?: string[] | null;
    cwd?: string | null;
    testPath?: string | null;
    recipePinned?: boolean;
    recipeCount?: number | null;
  } | null;
  policy?: {
    decision: 'ALLOW' | 'ASK' | 'DENY' | 'FALLBACK_EXISTING';
    allowed: boolean;
    requiresApproval: boolean;
    reason: string | null;
    policyVersion: number | null;
  };
}

export interface GrantPreviewResult {
  ok: boolean;
  clientId: string;
  repoId: string;
  canonicalPath: string;
  branch: string | null;
  profile: { id: string; name: string } | null;
  head: string;
  ready: boolean;
  blockers: GrantBlocker[];
  grantStore: { status: string; storeVersion: number | null; globalEpoch: number | null; grantCount: number | null };
  previewFingerprint: string;
  capabilities: string[];
  lifetime: 'temporary' | 'persistent';
  ttlMs: number | null;
  drafts: GrantPreviewDraft[];
  warnings: string[];
}

export interface GrantBatchResult {
  ok: boolean;
  grants: GrantRecord[];
  refreshed: boolean;
  approvals?: { localOwnerConsent: boolean; mode: string };
  warnings?: string[];
}

export type TaskStatus =
  | 'CREATED' | 'PLANNING' | 'RUNNING' | 'EXECUTING_STEP'
  | 'WAITING_INPUT' | 'WAITING_APPROVAL' | 'VERIFYING' | 'RECOVERING'
  | 'PAUSED' | 'CANCEL_REQUESTED' | 'COMPLETED' | 'PARTIAL'
  | 'BLOCKED' | 'FAILED' | 'CANCELLED' | 'UNKNOWN';

export interface TaskRecord {
  taskId: string;
  goal: string;
  status: TaskStatus;
  source: string;
  activeStepId: string | null;
  plan: Array<Record<string, unknown>>;
  checkpoint: Record<string, unknown> | null;
  pendingQuestion: unknown;
  pendingApprovalId: string | null;
  budgets: {
    maxSteps: number;
    usedSteps: number;
    maxStepDurationMs: number;
    maxTotalDurationMs: number;
    activeExecutionMs: number;
  };
  verification: { status: string; evidence: unknown } | null;
  lastReason: string | null;
  createdAt: number;
  updatedAt: number;
  lastEventSeq: number;
}

export interface TaskEvent {
  taskId: string;
  seq: number;
  type: string;
  ts?: number;
  payload: Record<string, unknown>;
}

export interface GrantBlocker {
  code: string;
  capability?: string;
  reason?: string;
}

export class ApiError extends Error {
  status: number;
  code: string;
  reason?: string;
  blockers: GrantBlocker[];
  guidance?: string;
  constructor(status: number, code: string, reason?: string, blockers: GrantBlocker[] = [], guidance?: string) {
    super(reason || code);
    this.status = status;
    this.code = code;
    this.reason = reason;
    this.blockers = blockers;
    this.guidance = guidance;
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
      const blockers = Array.isArray(data.blockers)
        ? (data.blockers as GrantBlocker[]).filter(b => b && typeof b === 'object' && typeof b.code === 'string')
        : [];
      throw new ApiError(
        res.status,
        String(data.error || `http_${res.status}`),
        typeof data.reason === 'string' ? data.reason : undefined,
        blockers,
        typeof data.guidance === 'string' ? data.guidance : undefined
      );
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

  getRuntimeStatus() { return this.request<RuntimeStatusResponse>('GET', '/api/v1/runtime'); }

  // Existing configuration domains. Read-only contracts for now; mutations stay with the
  // feature that can apply them safely (for example client revocation on the MCP page).
  getConfig() {
    return this.request<ConfigEnvelopeResponse>('GET', '/api/v1/config');
  }

  getConfigRuntime() {
    return this.request<ConfigRuntimeResponse>('GET', '/api/v1/config/runtime');
  }

  getAiConfig() {
    return this.request<ConfigAiResponse>('GET', '/api/v1/config/ai');
  }

  getTunnelConfig() {
    return this.request<ConfigTunnelsResponse>('GET', '/api/v1/config/tunnels');
  }

  listWorkspaces() {
    return this.request<ConfigWorkspacesResponse>('GET', '/api/v1/config/workspaces');
  }

  listMcpInboundLinks() {
    return this.request<ConfigMcpInboundResponse>('GET', '/api/v1/config/mcp/inbound');
  }

  listMcpOutboundServers() {
    return this.request<ConfigMcpOutboundResponse>('GET', '/api/v1/config/mcp/outbound');
  }

  listSecrets(namespace?: string) {
    const query = namespace ? `?namespace=${encodeURIComponent(namespace)}` : '';
    return this.request<ConfigSecretsResponse>('GET', `/api/v1/config/secrets${query}`);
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

  findRepos(query: string) {
    return this.request<RepoSearchResult>(
      'GET', `/api/v1/security/repos?search=${encodeURIComponent(query)}`
    );
  }

  browseRepoFolders(path?: string) {
    const query = path ? `?path=${encodeURIComponent(path)}` : '';
    return this.request<RepoBrowseResult>('GET', `/api/v1/security/repo-folders${query}`);
  }

  pickRepoFolder() {
    return this.request<{ ok: boolean; cancelled: boolean; repo?: DiscoveredRepoRecord; executionAuthorized: false; persistence?: string }>(
      'POST', '/api/v1/security/repo-folder-picker', {}
    );
  }

  selectRepo(path: string) {
    return this.request<RepoSelectionResult>('POST', '/api/v1/security/repos', { path });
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
    capability: 'source.edit' | 'tests.run' | 'git.stage' | 'git.commit' | 'git.push_review';
    lifetime?: 'temporary' | 'persistent';
    ttlMs?: number | null;
    testOp?: 'npm_script' | 'node_test';
    script?: string;
    cwd?: string;
    testPath?: string;
  }) {
    return this.request<{ ok: boolean; grant: GrantRecord; storeVersion: number; globalEpoch: number }>('POST', '/api/v1/security/grants', payload);
  }

  // Profile-based grant creation (same endpoint as createGrant; returns every issued grant).
  createGrantBatch(payload: {
    clientId: string;
    repoId: string;
    profile?: string;
    capabilities?: string[];
    lifetime?: 'temporary' | 'persistent';
    ttlMs?: number | null;
    testOp?: 'npm_script' | 'node_test';
    script?: string;
    cwd?: string;
    testPath?: string;
    expectedBranch?: string | null;
    expectedHead?: string;
    expectedCanonicalPath?: string;
    expectedPreviewFingerprint?: string;
  }) {
    return this.request<GrantBatchResult>('POST', '/api/v1/security/grants', payload);
  }

  // Broker-confirmed reusable workspace grants (the actual runtime authorization).
  listWorkspaceGrants() {
    return this.request<{ ok: boolean; grants: WorkspaceGrantRecord[]; state: WorkspaceGrantState }>('GET', '/api/v1/security/workspace-grants');
  }

  mintWorkspaceGrant(payload: { clientId: string; repoId: string }) {
    return this.request<{ ok: boolean; status: string; reason?: string | null; disclosure: string }>(
      'POST',
      '/api/v1/security/workspace-grants',
      payload
    );
  }

  revokeWorkspaceGrant(payload: { clientId: string; repoId: string }) {
    return this.request<{ ok: boolean; status: string; hadGrant?: boolean }>(
      'DELETE',
      '/api/v1/security/workspace-grants',
      payload
    );
  }

  // Read-only authorization profiles (shared by UI and CLI).
  listProfiles() {
    return this.request<ProfilesResponse>('GET', '/api/v1/security/profiles');
  }

  // Preview the exact grants that would be issued, without writing anything.
  previewGrants(payload: {
    clientId: string;
    repoId: string;
    profile?: string;
    capabilities?: string[];
    lifetime?: 'temporary' | 'persistent';
    ttlMs?: number | null;
    testOp?: 'npm_script' | 'node_test';
    script?: string;
    cwd?: string;
    testPath?: string;
    expectedBranch?: string | null;
    expectedHead?: string;
  }) {
    return this.request<GrantPreviewResult>('POST', '/api/v1/security/grants/preview', payload);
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

  listTasks(limit = 50) {
    return this.request<{ ok: boolean; tasks: TaskRecord[]; total: number; corruptedCount: number }>(
      'GET', `/api/v1/tasks?limit=${encodeURIComponent(String(limit))}`
    );
  }

  getTask(taskId: string) {
    return this.request<{ ok: boolean; task: TaskRecord }>('GET', `/api/v1/tasks/${encodeURIComponent(taskId)}`);
  }

  getTaskEvents(taskId: string, afterSeq = 0) {
    return this.request<{ ok: boolean; taskId: string; events: TaskEvent[]; lastSeq: number; hasMore: boolean }>(
      'GET', `/api/v1/tasks/${encodeURIComponent(taskId)}/events?afterSeq=${encodeURIComponent(String(afterSeq))}`
    );
  }

  createTask(goal: string, requestKey: string) {
    return this.request<{ ok: boolean; created: boolean; task: TaskRecord }>(
      'POST', '/api/v1/tasks', { goal, requestKey }
    );
  }

  submitTaskInput(taskId: string, input: string) {
    return this.request<{ ok: boolean; task: TaskRecord }>(
      'POST', `/api/v1/tasks/${encodeURIComponent(taskId)}/input`, { input }
    );
  }

  cancelTask(taskId: string) {
    return this.request<{ ok: boolean; task: TaskRecord }>(
      'POST', `/api/v1/tasks/${encodeURIComponent(taskId)}/cancel`, { reason: 'owner_cancelled_from_control_center' }
    );
  }

  resumeTask(taskId: string) {
    return this.request<{ ok: boolean; task: TaskRecord }>(
      'POST', `/api/v1/tasks/${encodeURIComponent(taskId)}/resume`, {}
    );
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

  rotateBootstrapToken(revokeSessions = false) {
    return this.request<{ ok: boolean; rotatedAt: number; sessionsRevoked: number }>(
      'POST', '/api/v1/auth/rotate-bootstrap', { revokeSessions }
    );
  }

  getAdapters() {
    return this.request<{
      ok: boolean;
      total: number;
      ready: number;
      degraded: number;
      disabled: number;
      unavailable: number;
      deferred?: number;
      adapters: AdapterStatusRecord[];
    }>('GET', '/api/v1/adapters');
  }

  provisionClient(payload: { clientId: string; name?: string; replace?: boolean }) {
    return this.request<{
      ok: boolean;
      client: { clientId: string; name: string; generation: number; createdAt: string };
      oneTimeToken: string;
    }>('POST', '/api/v1/clients', payload);
  }

  reconcileTask(taskId: string, payload: { resolution: 'completed' | 'failed' | 'cancelled' | 'paused'; note?: string }) {
    return this.request<{ ok: boolean; task: TaskRecord }>(
      'POST', `/api/v1/tasks/${encodeURIComponent(taskId)}/reconcile`, payload
    );
  }

  upsertMcpInboundLink(payload: {
    linkId?: string;
    label: string;
    clientType: 'chatgpt' | 'claude-desktop' | 'claude-code' | 'gemini-cli' | 'custom';
    transport: 'remote-oauth' | 'stdio-http-proxy' | 'stdio';
    endpointUrl?: string | null;
    clientId?: string | null;
    enabled?: boolean;
  }) {
    return this.request<ConfigMcpInboundResponse & { link: unknown }>('POST', '/api/v1/config/mcp/inbound', payload);
  }

  removeMcpInboundLink(linkId: string) {
    return this.request<ConfigMcpInboundResponse>('DELETE', `/api/v1/config/mcp/inbound/${encodeURIComponent(linkId)}`);
  }

  upsertMcpOutboundServer(payload: {
    serverId?: string;
    name: string;
    transport: 'stdio' | 'http';
    command?: string | null;
    args?: string[];
    endpointUrl?: string | null;
    envVarNames?: string[];
    enabled?: boolean;
  }) {
    return this.request<ConfigMcpOutboundResponse & { server: unknown }>('POST', '/api/v1/config/mcp/outbound', payload);
  }

  updateMcpOutboundServer(serverId: string, patch: Record<string, unknown>) {
    return this.request<ConfigMcpOutboundResponse & { server: unknown }>(
      'PATCH', `/api/v1/config/mcp/outbound/${encodeURIComponent(serverId)}`, patch
    );
  }

  removeMcpOutboundServer(serverId: string) {
    return this.request<ConfigMcpOutboundResponse>('DELETE', `/api/v1/config/mcp/outbound/${encodeURIComponent(serverId)}`);
  }

  listOutboundMcpStatus() {
    return this.request<{ ok: boolean; servers: OutboundMcpRuntimeStatus[] }>('GET', '/api/v1/mcp/outbound/status');
  }

  connectOutboundMcp(serverId: string) {
    return this.request<{ ok: boolean; server: OutboundMcpRuntimeStatus }>('POST', `/api/v1/mcp/outbound/${encodeURIComponent(serverId)}/connect`, {});
  }

  disconnectOutboundMcp(serverId: string) {
    return this.request<{ ok: boolean; server: OutboundMcpRuntimeStatus }>('POST', `/api/v1/mcp/outbound/${encodeURIComponent(serverId)}/disconnect`, {});
  }

  testOutboundMcp(serverId: string) {
    return this.request<{ ok: boolean; latencyMs: number; toolCount?: number; status?: OutboundMcpRuntimeStatus }>(
      'POST', `/api/v1/mcp/outbound/${encodeURIComponent(serverId)}/test`, {}
    );
  }

  updateTunnelConfig(patch: Record<string, unknown>) {
    return this.request<ConfigTunnelsResponse>('PATCH', '/api/v1/config/tunnels', patch);
  }

  // --- Client Config Generators (Zero Secrets) ---
  listClientConfigFormats() {
    return this.request<{ ok: boolean; formats: ClientConfigFormatInfo[] }>('GET', '/api/v1/clients/config-formats');
  }

  generateClientConfig(clientId: string, format: string, hubUrl?: string) {
    const qs = new URLSearchParams({ format });
    if (hubUrl) qs.set('hubUrl', hubUrl);
    return this.request<{ ok: boolean; config: GeneratedClientConfig }>(
      'GET', `/api/v1/clients/${encodeURIComponent(clientId)}/config?${qs.toString()}`
    );
  }

  // --- Release Qualification Scorecard ---
  getQualificationStatus() {
    return this.request<{ ok: boolean; qualification: QualificationReport }>('GET', '/api/v1/qualification/status');
  }

  runQualification() {
    return this.request<{ ok: boolean; qualification: QualificationReport }>('POST', '/api/v1/qualification/run', {});
  }

  // --- Action Receipts & Owner Reconciliation ---
  listReceipts(params: { limit?: number; clientId?: string; taskId?: string; outcome?: string; needsReconciliation?: boolean } = {}) {
    const qs = new URLSearchParams();
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.clientId) qs.set('clientId', params.clientId);
    if (params.taskId) qs.set('taskId', params.taskId);
    if (params.outcome) qs.set('outcome', params.outcome);
    if (params.needsReconciliation) qs.set('needsReconciliation', 'true');
    const query = qs.toString();
    return this.request<{ ok: boolean; receipts: ActionReceipt[]; summary: ReceiptSummary }>(
      'GET', `/api/v1/receipts${query ? `?${query}` : ''}`
    );
  }

  reconcileReceipt(
    receiptId: string,
    payload: { resolution: 'CONFIRMED_APPLIED' | 'CONFIRMED_NOT_APPLIED' | 'ROLLED_BACK' | 'DISMISSED'; note?: string }
  ) {
    return this.request<{ ok: boolean; receipt: ActionReceipt }>(
      'POST', `/api/v1/receipts/${encodeURIComponent(receiptId)}/reconcile`, payload
    );
  }

  // --- Owner Preferences & Versioned Markdown Skills ---
  listPreferences(params: { includeSuperseded?: boolean; scope?: string } = {}) {
    const qs = new URLSearchParams();
    if (params.includeSuperseded) qs.set('includeSuperseded', 'true');
    if (params.scope) qs.set('scope', params.scope);
    const query = qs.toString();
    return this.request<{ ok: boolean; preferences: OwnerPreference[] }>(
      'GET', `/api/v1/memory/preferences${query ? `?${query}` : ''}`
    );
  }

  setPreference(payload: { key: string; value: string; scope?: 'global' | 'repo'; repoPath?: string | null; note?: string }) {
    return this.request<{ ok: boolean; preference: OwnerPreference }>('POST', '/api/v1/memory/preferences', payload);
  }

  forgetPreference(idOrKey: string) {
    return this.request<{ ok: boolean; removed: boolean }>('DELETE', `/api/v1/memory/preferences/${encodeURIComponent(idOrKey)}`);
  }

  listSkills() {
    return this.request<{ ok: boolean; skills: SavedSkill[] }>('GET', '/api/v1/memory/skills');
  }

  saveSkill(payload: { slug: string; title: string; description?: string; tags?: string[]; body: string }) {
    return this.request<{ ok: boolean; skill: SavedSkill }>('POST', '/api/v1/memory/skills', payload);
  }

  draftSkillFromTask(payload: { taskId: string; slug?: string; title?: string; save?: boolean }) {
    return this.request<{ ok: boolean; saved: boolean; skill: SavedSkill }>('POST', '/api/v1/memory/skills/from-task', payload);
  }

  getSkillHistory(slug: string) {
    return this.request<{ ok: boolean; history: SkillHistory }>('GET', `/api/v1/memory/skills/${encodeURIComponent(slug)}/history`);
  }

  deleteSkill(slug: string) {
    return this.request<{ ok: boolean; removed: boolean }>('DELETE', `/api/v1/memory/skills/${encodeURIComponent(slug)}`);
  }

  // --- Guarded Git Diff Review, Stage, Commit & Review/* Push ---
  gitStatus(repo: string) {
    return this.request<{ ok: boolean; protectedBranch: boolean | null; result: Record<string, unknown> }>(
      'GET', `/api/v1/git/status?repo=${encodeURIComponent(repo)}`
    );
  }

  gitDiff(repo: string, staged = false) {
    return this.request<{ ok: boolean; protectedBranch: boolean | null; result: Record<string, unknown> }>(
      'GET', `/api/v1/git/diff?repo=${encodeURIComponent(repo)}&staged=${staged ? 'true' : 'false'}`
    );
  }

  gitStage(payload: { repo: string; paths: string[]; expectedBranch?: string; expectedHead?: string }) {
    return this.request<{ ok: boolean; result: Record<string, unknown>; receipt?: ActionReceipt | null }>(
      'POST', '/api/v1/git/stage', payload
    );
  }

  gitCommit(payload: { repo: string; message: string; paths?: string[]; expectedBranch: string; expectedHead: string }) {
    return this.request<{ ok: boolean; result: Record<string, unknown>; receipt?: ActionReceipt | null }>(
      'POST', '/api/v1/git/commit', payload
    );
  }

  gitPushReview(payload: { repo: string; remote?: string; reviewBranch: string; expectedBranch: string; expectedHead: string }) {
    return this.request<{ ok: boolean; result: Record<string, unknown>; receipt?: ActionReceipt | null }>(
      'POST', '/api/v1/git/push-review', payload
    );
  }

  // --- Durable Jobs & Managed Services ---
  listJobs(limit = 25) {
    return this.request<{ ok: boolean; available: boolean; jobs: Array<Record<string, unknown>>; reason?: string }>(
      'GET', `/api/v1/jobs?limit=${encodeURIComponent(String(limit))}`
    );
  }

  getJobStatus(jobId: string) {
    return this.request<{ ok: boolean; result: Record<string, unknown> }>(
      'GET', `/api/v1/jobs/${encodeURIComponent(jobId)}/status`
    );
  }

  getJobOutput(jobId: string, offset = 0, maxBytes = 16384) {
    return this.request<{ ok: boolean; result: Record<string, unknown> }>(
      'GET', `/api/v1/jobs/${encodeURIComponent(jobId)}/output?offset=${offset}&maxBytes=${maxBytes}`
    );
  }

  cancelJob(jobId: string) {
    return this.request<{ ok: boolean; result: Record<string, unknown> }>(
      'POST', `/api/v1/jobs/${encodeURIComponent(jobId)}/cancel`, {}
    );
  }

  listServices() {
    return this.request<{ ok: boolean; available: boolean; services: Array<Record<string, unknown>>; reason?: string }>(
      'GET', '/api/v1/services'
    );
  }

  getServiceOutput(processId: string, offset = 0, maxBytes = 16384) {
    return this.request<{ ok: boolean; result: Record<string, unknown> }>(
      'GET', `/api/v1/services/output?processId=${encodeURIComponent(processId)}&offset=${offset}&maxBytes=${maxBytes}`
    );
  }

  stopService(processId: string) {
    return this.request<{ ok: boolean; result: Record<string, unknown> }>(
      'POST', '/api/v1/services/stop', { processId }
    );
  }

  // --- Desktop UIA & Managed/Signed-In Browser ---
  getDesktopStatus() {
    return this.request<{ ok: boolean; platform: string; windowsSupported: boolean; status: Record<string, unknown> }>(
      'GET', '/api/v1/desktop/status'
    );
  }

  desktopAction(payload: Record<string, unknown>) {
    return this.request<{ ok: boolean; result: Record<string, unknown> }>('POST', '/api/v1/desktop/action', payload);
  }

  getBrowserStatus() {
    return this.request<{ ok: boolean; managed: Record<string, unknown> | null; existing: Record<string, unknown> }>(
      'GET', '/api/v1/browser/status'
    );
  }

  browserAction(payload: Record<string, unknown>) {
    return this.request<{ ok: boolean; result: Record<string, unknown> }>('POST', '/api/v1/browser/action', payload);
  }
}

export interface AdapterStatusRecord {
  id: string;
  name: string;
  domain: string;
  description: string;
  capabilities: string[];
  status: 'ready' | 'degraded' | 'disabled' | 'unavailable' | 'deferred';
  detail: string;
  metrics: Record<string, unknown>;
}

export interface ClientConfigFormatInfo {
  id: string;
  name: string;
  transport: string;
  filename: string;
  description: string;
}

export interface GeneratedClientConfig {
  format: string;
  clientId: string;
  clientName: string;
  filename: string;
  transport: string;
  containsSecret: false;
  configObject: Record<string, unknown>;
  configText: string;
  cliCommand: string | null;
  instructions: string[];
}

export interface QualificationGate {
  id: string;
  name: string;
  domain: string;
  status: 'PASS' | 'WARN' | 'FAIL';
  detail: string;
  checks: Array<{ name: string; pass: boolean; detail: string }>;
}

export interface QualificationReport {
  schema: string;
  generatedAt: string;
  platform: string;
  nodeVersion: string;
  overall: 'PASS' | 'WARN' | 'FAIL';
  summary: { total: number; passed: number; warned: number; failed: number };
  gates: QualificationGate[];
}

export interface ActionReceipt {
  schema: string;
  receiptId: string;
  ts: string;
  taskId: string | null;
  stepId: string | null;
  clientId: string;
  tool: string;
  capability: string | null;
  riskRank: number;
  outcome: string;
  reason: string | null;
  summary: string;
  argsSummary: unknown;
  evidence: unknown;
  retryPolicy: 'SAFE_TO_RETRY' | 'RECONCILE_FIRST' | 'DO_NOT_RETRY';
  needsReconciliation: boolean;
  reconciliation: {
    resolvedAt: string;
    resolution: string;
    note: string | null;
  } | null;
}

export interface ReceiptSummary {
  total: number;
  needsReconciliation: number;
  byOutcome: Record<string, number>;
}

export interface OwnerPreference {
  id: string;
  key: string;
  value: string;
  scope: 'global' | 'repo';
  repoPath: string | null;
  note: string | null;
  createdAt: string;
  updatedAt: string;
  supersededAt: string | null;
}

export interface SavedSkill {
  slug: string;
  title: string;
  description: string;
  tags: string[];
  version: number;
  updatedAt: string;
  body: string;
}

export interface SkillHistory {
  slug: string;
  currentVersion: number;
  revisions: Array<{ version: number; file: string; raw: string }>;
}

export interface OutboundMcpToolRecord {
  namespacedName: string;
  originalName: string;
  serverId: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface OutboundMcpRuntimeStatus {
  serverId: string;
  name: string;
  transport: 'stdio' | 'http';
  enabled: boolean;
  status: 'disconnected' | 'connecting' | 'connected' | 'error';
  serverInfo: { name: string; version: string | null } | null;
  toolCount: number;
  tools: OutboundMcpToolRecord[];
  lastError: string | null;
  connectedAt: number | null;
  lastCheckedAt: number | null;
}

export const api = new ControlApiClient();
