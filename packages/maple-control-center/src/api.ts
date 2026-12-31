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
import type {
  CapabilityPackageCounts,
  CapabilityPackagePreview,
  ConnectivitySettings,
  DevicePairingCodeRecord,
  EvolutionStatusResponse,
  InstalledPackageRecord,
  LanEndpointRecord,
  MobileApprovalRecord,
  PairedDeviceRecord,
  ParsedVoiceIntent,
  PersonalWorkspaceSnapshot,
  ProviderFallbackPreview,
  ScheduledWorkflowRecord,
  StarterPackageSummary,
  WorkflowRunEntry,
  WorkflowTickerStatus,
  WorkspaceDailySummary,
  WorkspaceGoal,
  WorkspaceHabit,
  WorkspaceLearningPlan,
  WorkspaceNote,
  WorkspaceProject,
  WorkspaceReminder,
  WorkspaceReview,
  WorkspaceSearchHit,
  WorkspaceTask,
  WorkspaceTodayPlan
} from './types/ecosystemTypes';
export * from './types/ecosystemTypes';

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
  private sessionToken: string | null = null;
  private onUnauthorized: (() => void) | null = null;

  setUnauthorizedHandler(fn: () => void) {
    this.onUnauthorized = fn;
  }

  setCsrfToken(token: string | null) {
    this.csrfToken = token;
    if (token === null) this.sessionToken = null;
  }

  getCsrfToken(): string | null {
    return this.csrfToken;
  }

  private async request<T>(method: string, path: string, body?: Record<string, unknown>): Promise<T> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (this.sessionToken) {
      headers['Authorization'] = `Bearer ${this.sessionToken}`;
    }
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && this.csrfToken) {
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
      this.sessionToken = null;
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

  async getPreviewStatus(): Promise<{ ok: boolean; devPreviewAvailable: boolean }> {
    try {
      return await this.request<{ ok: boolean; devPreviewAvailable: boolean }>('GET', '/api/v1/auth/preview-status');
    } catch {
      return { ok: false, devPreviewAvailable: false };
    }
  }

  async loginPreview(): Promise<{ authenticated: boolean; csrfToken: string; sessionToken?: string; expiresAt: number }> {
    const res = await this.request<{ authenticated: boolean; csrfToken: string; sessionToken?: string; expiresAt: number }>(
      'POST', '/api/v1/auth/preview-session', {}
    );
    this.csrfToken = res.csrfToken;
    this.sessionToken = typeof res.sessionToken === 'string' ? res.sessionToken : null;
    return res;
  }

  async login(bootstrapToken: string): Promise<{ authenticated: boolean; csrfToken: string; expiresAt: number }> {
    const res = await this.request<{ authenticated: boolean; csrfToken: string; expiresAt: number }>(
      'POST', '/api/v1/auth/session', { bootstrapToken }
    );
    this.csrfToken = res.csrfToken;
    this.sessionToken = null;
    return res;
  }

  async logout(): Promise<void> {
    try {
      await this.request('POST', '/api/v1/auth/logout');
    } finally {
      this.csrfToken = null;
      this.sessionToken = null;
    }
  }

  getRuntimeStatus() { return this.request<RuntimeStatusResponse>('GET', '/api/v1/runtime'); }

  listPendingOAuth() {
    return this.request<{
      ok: boolean;
      pending: Array<{
        id: string;
        clientName: string;
        oauthClientId: string;
        preferredMapleClientId: string;
        mapleClients: Array<{ clientId: string; name: string; shared: boolean }>;
        resource: string;
        scope: string;
        redirectUri: string;
        createdAt: string;
      }>;
    }>('GET', '/api/v1/oauth/pending');
  }

  decidePendingOAuth(id: string, decision: 'approve' | 'deny', mapleClientId?: string) {
    return this.request<{ ok: boolean; status: string; mapleClientId?: string }>(
      'POST',
      `/api/v1/oauth/pending/${encodeURIComponent(id)}/decide`,
      { decision, ...(mapleClientId ? { mapleClientId } : {}) }
    );
  }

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

  getLegacyTunnelCredentialStatus() {
    return this.request<{ ok: boolean; configured: boolean; updatedAt: number | null; reason: string | null }>(
      'GET', '/api/v1/config/tunnels/legacy-credential'
    );
  }

  saveLegacyTunnelCredential(apiKey: string) {
    return this.request<{ ok: boolean; configured: boolean; updatedAt: number }>(
      'POST', '/api/v1/config/tunnels/legacy-credential', { apiKey }
    );
  }

  clearLegacyTunnelCredential() {
    return this.request<{ ok: boolean; configured: boolean; cleared: boolean; reason: string | null }>(
      'DELETE', '/api/v1/config/tunnels/legacy-credential'
    );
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

  mintWorkspaceGrant(payload: {
    clientId: string;
    repoId?: string;
    repoIds?: string[];
    folderPrefix?: string;
    rank?: 1 | 2 | 3;
  }) {
    return this.request<{
      ok: boolean;
      status: string;
      reason?: string | null;
      rank?: number;
      expiresInMs?: number;
      granted?: Array<{ repoId: string; rank: number; expiresInMs: number }>;
      failed?: Array<{ repoId: string; reason: string }>;
      disclosure: string;
    }>(
      'POST',
      '/api/v1/security/workspace-grants',
      payload
    );
  }

  revokeWorkspaceGrant(payload: {
    clientId: string;
    repoId?: string;
    repoIds?: string[];
    revokeAll?: boolean;
  }) {
    return this.request<{ ok: boolean; status: string; hadGrant?: boolean; removedCount?: number }>(
      'DELETE',
      '/api/v1/security/workspace-grants',
      payload
    );
  }

  // Freefall loopback Windows desktop bridge (supports status, inspection, and Rank 3 owner-gated actions).
  freefallStatus() {
    return this.request<{
      ok: boolean;
      listening: boolean;
      url: string | null;
      connected: boolean;
      sessionId: string | null;
      session: {
        mode: string;
        modes: string[];
        target_app: string | null;
        platform: string | null;
        capabilities: string[];
        connectedAtMs: number;
      } | null;
      state: {
        held: boolean;
        frontmost_app: string | null;
        pointer: [number, number] | null;
        drive_consent: boolean;
        ax_focus: boolean;
        frames_held: boolean;
      } | null;
      frameMeta: { seq: number; width: number; height: number; scale: number; captured: boolean } | null;
      hasFrame: boolean;
      frameBytes: number;
      clientProc?: {
        running: boolean;
        pid: number | null;
        app: string | null;
        mode: string | null;
        lastLine: string | null;
        exitCode?: number | null;
        failed?: boolean;
      };
      controlGrant?: {
        active: boolean;
        grantId: string;
        clientId: string;
        apps: string[];
        allowMediaControl: boolean;
        allowRemoteTerminal?: boolean;
        grantedAt: string;
        expiresAt: number;
        remainingMs: number;
      } | null;
    }>('GET', '/api/v1/freefall/status');
  }

  freefallStart(payload: { port?: number } = {}) {
    return this.request<{ ok: boolean; listening: boolean; url: string | null; connected: boolean; alreadyRunning?: boolean }>(
      'POST',
      '/api/v1/freefall/start',
      payload
    );
  }

  freefallStop() {
    return this.request<{ ok: boolean; listening: boolean; connected: boolean; url: string | null }>(
      'POST',
      '/api/v1/freefall/stop',
      {}
    );
  }

  freefallLaunchClient(payload: { app?: string; mode?: 'dry-run' | 'background' | 'guide'; seconds?: number; port?: number } = {}) {
    return this.request<{ ok: boolean; listening: boolean; url: string | null; connected: boolean; clientProc?: { running: boolean; pid: number | null; app: string | null; mode: string | null; lastLine: string | null } }>(
      'POST',
      '/api/v1/freefall/launch-client',
      payload
    );
  }

  freefallStopClient() {
    return this.request<{ ok: boolean; listening: boolean; connected: boolean; clientProc?: { running: boolean; pid: number | null; app: string | null; mode: string | null; lastLine: string | null } }>(
      'POST',
      '/api/v1/freefall/stop-client',
      {}
    );
  }

  freefallQueryAx(payload: { app?: string; windowsOnly?: boolean }) {
    return this.request<{ ok: boolean; result: Record<string, unknown> }>(
      'POST',
      '/api/v1/freefall/ax-query',
      payload
    );
  }

  freefallGrantControl(payload: {
    clientId?: string;
    apps: string[];
    ttlMinutes?: number;
    allowMediaControl?: boolean;
    allowRemoteTerminal?: boolean;
  }) {
    return this.request<{
      ok: boolean;
      controlGrant: {
        active: boolean;
        grantId: string;
        clientId: string;
        apps: string[];
        allowMediaControl: boolean;
        allowRemoteTerminal?: boolean;
        grantedAt: string;
        expiresAt: number;
        remainingMs: number;
      };
    }>('POST', '/api/v1/freefall/control-grant', payload);
  }

  freefallRevokeControl() {
    return this.request<{ ok: boolean; controlGrant: null }>(
      'DELETE',
      '/api/v1/freefall/control-grant'
    );
  }

  // NVIDIA NOCA Windows desktop controller (loopback HTTPS, SendInput + UIA, state-bound actions).
  nocaStatus() {
    return this.request<{
      ok: boolean;
      backend: 'noca';
      platform: string;
      host: string;
      port: number;
      running: boolean;
      pid: number | null;
      ready: boolean;
      startedAt: string | null;
      serviceInstanceId: string | null;
      cleanupUnknown?: boolean;
      components: Array<{ name: string; status: string; code?: string; message?: string }>;
      lastError: string | null;
      capabilities: string[];
    }>('GET', '/api/v1/noca/status');
  }

  nocaStart(payload: { port?: number } = {}) {
    return this.request<Awaited<ReturnType<typeof this.nocaStatus>>>(
      'POST',
      '/api/v1/noca/start',
      payload
    );
  }

  nocaStop() {
    return this.request<{ ok: boolean; stopped: boolean; wasRunning: boolean }>(
      'POST',
      '/api/v1/noca/stop',
      {}
    );
  }

  nocaWindows(payload: { app?: string } = {}) {
    return this.request<{
      ok: boolean;
      backend: 'noca';
      count: number;
      roots: Array<{
        root_id: string | null;
        app: string | null;
        title: string;
        focused: boolean;
        capabilities: string[];
        blocked: boolean;
      }>;
    }>('POST', '/api/v1/noca/windows', payload);
  }

  // NVIDIA NOCA Browser controller (loopback HTTPS :8001, Chromium/CDP).
  nocaBrowserStatus() {
    return this.request<NocaBrowserStatus>('GET', '/api/v1/noca-browser/status');
  }

  nocaBrowserStart(payload: { port?: number; headless?: boolean } = {}) {
    return this.request<NocaBrowserStatus>(
      'POST',
      '/api/v1/noca-browser/start',
      payload
    );
  }

  nocaBrowserStop() {
    return this.request<{ ok: boolean; stopped: boolean; wasRunning: boolean }>(
      'POST',
      '/api/v1/noca-browser/stop',
      {}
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

  getOutboundMcpSecretMetadata(serverId: string) {
    return this.request<{ ok: boolean; serverId: string; hasSecrets: boolean; keyNames: string[] }>(
      'GET', `/api/v1/mcp/outbound/${encodeURIComponent(serverId)}/secrets`
    );
  }

  setOutboundMcpSecrets(serverId: string, secrets: Record<string, string | null>) {
    return this.request<{ ok: boolean; serverId: string; hasSecrets: boolean; keyNames: string[] }>(
      'PUT', `/api/v1/mcp/outbound/${encodeURIComponent(serverId)}/secrets`, { secrets }
    );
  }

  clearOutboundMcpSecrets(serverId: string) {
    return this.request<{ ok: boolean; serverId: string; hasSecrets: boolean; keyNames: string[] }>(
      'DELETE', `/api/v1/mcp/outbound/${encodeURIComponent(serverId)}/secrets`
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

  gitDiff(repo: string, staged = false, filePath?: string) {
    const pathQuery = filePath ? `&path=${encodeURIComponent(filePath)}` : '';
    return this.request<{ ok: boolean; protectedBranch: boolean | null; result: Record<string, unknown> }>(
      'GET', `/api/v1/git/diff?repo=${encodeURIComponent(repo)}&staged=${staged ? 'true' : 'false'}${pathQuery}`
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

  // --- Skillful Catalog, Folders, Subagents & Hybrid Search ---
  listSkillfulFolders() {
    return this.request<{ ok: boolean; folders: SkillfulFolder[] }>('GET', '/api/v1/skillful/folders');
  }

  upsertSkillfulFolder(payload: { id?: string; slug?: string; name: string; parentId?: string | null; description?: string }) {
    return this.request<{ ok: boolean; folder: SkillfulFolder }>('POST', '/api/v1/skillful/folders', payload);
  }

  deleteSkillfulFolder(idOrSlug: string) {
    return this.request<{ ok: boolean; deleted: boolean }>('DELETE', `/api/v1/skillful/folders/${encodeURIComponent(idOrSlug)}`);
  }

  searchSkillful(params: { q?: string; kind?: 'all' | 'skill' | 'subagent'; folders?: string[]; limit?: number } = {}) {
    const qs = new URLSearchParams();
    if (params.q) qs.set('q', params.q);
    if (params.kind) qs.set('kind', params.kind);
    if (params.folders?.length) qs.set('folders', params.folders.join(','));
    if (params.limit) qs.set('limit', String(params.limit));
    return this.request<{ ok: boolean; query: string; total: number; results: SkillfulSearchResult[] }>(
      'GET', `/api/v1/skillful/search?${qs.toString()}`
    );
  }

  listSkillfulSkills(folderId?: string | null) {
    const qs = folderId ? `?folderId=${encodeURIComponent(folderId)}` : '';
    return this.request<{ ok: boolean; skills: SkillfulSkillSummary[] }>('GET', `/api/v1/skillful/skills${qs}`);
  }

  getSkillfulSkill(slug: string, version?: number) {
    const qs = version ? `?version=${encodeURIComponent(String(version))}` : '';
    return this.request<{ ok: boolean; skill: SkillfulSkillDetail }>('GET', `/api/v1/skillful/skills/${encodeURIComponent(slug)}${qs}`);
  }

  upsertSkillfulSkill(payload: {
    slug?: string;
    title: string;
    description?: string;
    folderId?: string | null;
    tags?: string[];
    triggers?: string[];
    body: string;
    files?: Record<string, string>;
    changeNote?: string;
  }) {
    return this.request<{ ok: boolean; skill: SkillfulSkillDetail }>('POST', '/api/v1/skillful/skills', payload);
  }

  diffSkillfulSkill(slug: string, fromVersion: number, toVersion: number) {
    return this.request<{ ok: boolean; slug: string; fromVersion: number; toVersion: number; diff: { added: number; removed: number; hunks: Array<{ type: string; line: number; text: string }> } }>(
      'GET', `/api/v1/skillful/skills/${encodeURIComponent(slug)}/diff?from=${fromVersion}&to=${toVersion}`
    );
  }

  rollbackSkillfulSkill(slug: string, version: number) {
    return this.request<{ ok: boolean; skill: SkillfulSkillDetail }>(
      'POST', `/api/v1/skillful/skills/${encodeURIComponent(slug)}/rollback`, { version }
    );
  }

  deleteSkillfulSkill(slug: string) {
    return this.request<{ ok: boolean; deleted: boolean }>('DELETE', `/api/v1/skillful/skills/${encodeURIComponent(slug)}`);
  }

  listSkillfulSubagents(folderId?: string | null) {
    const qs = folderId ? `?folderId=${encodeURIComponent(folderId)}` : '';
    return this.request<{ ok: boolean; subagents: SkillfulSubagentSummary[] }>('GET', `/api/v1/skillful/subagents${qs}`);
  }

  getSkillfulSubagent(slug: string) {
    return this.request<{ ok: boolean; subagent: SkillfulSubagentDetail }>('GET', `/api/v1/skillful/subagents/${encodeURIComponent(slug)}`);
  }

  upsertSkillfulSubagent(payload: {
    slug?: string;
    name: string;
    description?: string;
    folderId?: string | null;
    model?: string;
    allowedTools?: string[];
    linkedSkillSlugs?: string[];
    instructions: string;
    changeNote?: string;
  }) {
    return this.request<{ ok: boolean; subagent: SkillfulSubagentDetail }>('POST', '/api/v1/skillful/subagents', payload);
  }

  deleteSkillfulSubagent(slug: string) {
    return this.request<{ ok: boolean; deleted: boolean }>('DELETE', `/api/v1/skillful/subagents/${encodeURIComponent(slug)}`);
  }

  exportSkillfulBackup() {
    return this.request<{ ok: boolean; backup: Record<string, unknown> }>('GET', '/api/v1/skillful/backup');
  }

  importSkillfulBackup(backup: Record<string, unknown>) {
    return this.request<{ ok: boolean; summary: { foldersImported: number; skillsImported: number; subagentsImported: number; errors: string[] } }>(
      'POST', '/api/v1/skillful/backup', { backup }
    );
  }

  // --- Unified Plugins Hub ---
  listPluginTemplates() {
    return this.request<{ ok: boolean; templates: PluginTemplateRecord[] }>('GET', '/api/v1/plugins/templates');
  }

  listPlugins(kind?: string) {
    const qs = kind ? `?kind=${encodeURIComponent(kind)}` : '';
    return this.request<{ ok: boolean; plugins: PluginRecord[] }>('GET', `/api/v1/plugins${qs}`);
  }

  installPluginTemplate(templateId: string, secrets?: Record<string, string>) {
    return this.request<{ ok: boolean; plugin: PluginRecord }>('POST', '/api/v1/plugins/install-template', { templateId, secrets });
  }

  importPluginManifest(payload: string | Record<string, unknown>, format: 'auto' | 'mcp-json' | 'plugin-json' = 'auto') {
    return this.request<{ ok: boolean; format: string; count: number; plugins: PluginRecord[] }>(
      'POST', '/api/v1/plugins/import', { format, payload }
    );
  }

  togglePlugin(slug: string, enabled: boolean) {
    return this.request<{ ok: boolean; plugin: PluginRecord }>('POST', `/api/v1/plugins/${encodeURIComponent(slug)}/toggle`, { enabled });
  }

  syncPlugin(slug: string) {
    return this.request<{ ok: boolean; plugin: PluginRecord }>('POST', `/api/v1/plugins/${encodeURIComponent(slug)}/sync`, {});
  }

  callPluginTool(slug: string, toolName: string, args: Record<string, unknown> = {}) {
    return this.request<{ ok: boolean; result: Record<string, unknown> }>(
      'POST', `/api/v1/plugins/${encodeURIComponent(slug)}/call`, { toolName, args }
    );
  }

  deletePlugin(slug: string) {
    return this.request<{ ok: boolean; deleted: boolean }>('DELETE', `/api/v1/plugins/${encodeURIComponent(slug)}`);
  }

  // --- Modular Specialist Agents (Terminal, Browser, Desktop) ---
  listSpecialistAgents() {
    return this.request<{ ok: boolean; agents: SpecialistAgentRecord[] }>('GET', '/api/v1/agents');
  }

  runSpecialistAgentAction(agentId: 'terminal' | 'browser' | 'desktop', action: string, args: Record<string, unknown> = {}) {
    return this.request<{ ok: boolean; result: Record<string, unknown> }>(
      'POST', `/api/v1/agents/${agentId}/action`, { action, args }
    );
  }

  delegateSpecialistPlan(goal: string, steps: Array<{ agentId: 'terminal' | 'browser' | 'desktop'; action: string; args?: Record<string, unknown> }>) {
    return this.request<{ ok: boolean; result: Record<string, unknown> }>(
      'POST', '/api/v1/agents/delegate', { goal, steps }
    );
  }

  // --- Non-MCP Web AI Browser Extension ---
  listExtensionSessions() {
    return this.request<{ ok: boolean; sites: ExtensionSiteAdapter[]; sessions: ExtensionSessionRecord[] }>('GET', '/api/v1/extension/sessions');
  }

  issueExtensionPairingCode(label?: string) {
    return this.request<{ ok: boolean; codeId: string; pairingCode: string; label: string; expiresAt: string; ttlSeconds: number }>(
      'POST', '/api/v1/extension/pairing-code', { label: label || 'Chrome / Edge Side Panel' }
    );
  }

  revokeExtensionSession(sessionId: string) {
    return this.request<{ ok: boolean; revoked: boolean }>('DELETE', `/api/v1/extension/sessions/${encodeURIComponent(sessionId)}`);
  }

  toggleExtensionSite(siteId: string, enabled: boolean) {
    return this.request<{ ok: boolean; sites: ExtensionSiteAdapter[] }>(
      'POST', `/api/v1/extension/sites/${encodeURIComponent(siteId)}`, { enabled }
    );
  }

  previewExtensionContext(payload: { skillSlugs?: string[]; subagentSlug?: string | null; includeAgents?: string[]; includePlugins?: boolean } = {}) {
    return this.request<{ ok: boolean; prompt: string; toolCount: number; generatedAt: string }>(
      'POST', '/api/v1/extension/context-preview', payload
    );
  }

  // --- Phase 4: My Maple Personal Workspace (F4) ---
  getWorkspaceSnapshot() {
    return this.request<{
      ok: boolean;
      workspace: PersonalWorkspaceSnapshot;
      projections?: import('./types/ecosystemTypes').WorkspaceProjections;
      upcomingWorkflows?: import('./types/ecosystemTypes').UpcomingWorkflowSummary[];
    }>('GET', '/api/v1/workspace/snapshot');
  }

  syncWorkspaceSnapshot(snapshot: PersonalWorkspaceSnapshot) {
    return this.request<{ ok: boolean; synced: boolean; storeVersion: number; snapshot: PersonalWorkspaceSnapshot }>(
      'POST', '/api/v1/workspace/sync', { snapshot }
    );
  }

  getWorkspaceSummary() {
    return this.request<{ ok: boolean; summary: WorkspaceDailySummary }>('GET', '/api/v1/workspace/summary');
  }

  searchWorkspace(q: string, limit = 25) {
    return this.request<{ ok: boolean; query: string; results: WorkspaceSearchHit[] }>(
      'GET', `/api/v1/workspace/search?q=${encodeURIComponent(q)}&limit=${limit}`
    );
  }

  updateWorkspaceToday(payload: { intention?: string; focusNote?: string; priorities?: Array<{ id?: string; text: string; done?: boolean }> }) {
    return this.request<{ ok: boolean; today: WorkspaceTodayPlan; storeVersion: number }>('POST', '/api/v1/workspace/today', payload);
  }

  upsertWorkspaceTask(payload: Partial<WorkspaceTask> & { title: string }) {
    return this.request<{ ok: boolean; task: WorkspaceTask; storeVersion: number }>('POST', '/api/v1/workspace/tasks', payload);
  }

  deleteWorkspaceTask(id: string) {
    return this.request<{ ok: boolean; deleted: boolean }>('DELETE', `/api/v1/workspace/tasks/${encodeURIComponent(id)}`);
  }

  upsertWorkspaceGoal(payload: Partial<WorkspaceGoal> & { title: string }) {
    return this.request<{ ok: boolean; goal: WorkspaceGoal; storeVersion: number }>('POST', '/api/v1/workspace/goals', payload);
  }

  deleteWorkspaceGoal(id: string) {
    return this.request<{ ok: boolean; deleted: boolean }>('DELETE', `/api/v1/workspace/goals/${encodeURIComponent(id)}`);
  }

  upsertWorkspaceProject(payload: Partial<WorkspaceProject> & { name: string }) {
    return this.request<{ ok: boolean; project: WorkspaceProject; storeVersion: number }>('POST', '/api/v1/workspace/projects', payload);
  }

  deleteWorkspaceProject(id: string) {
    return this.request<{ ok: boolean; deleted: boolean }>('DELETE', `/api/v1/workspace/projects/${encodeURIComponent(id)}`);
  }

  upsertWorkspaceNote(payload: Partial<WorkspaceNote> & { title: string }) {
    return this.request<{ ok: boolean; note: WorkspaceNote; storeVersion: number }>('POST', '/api/v1/workspace/notes', payload);
  }

  deleteWorkspaceNote(idOrSlug: string) {
    return this.request<{ ok: boolean; deleted: boolean }>('DELETE', `/api/v1/workspace/notes/${encodeURIComponent(idOrSlug)}`);
  }

  upsertWorkspaceLearning(payload: Partial<WorkspaceLearningPlan> & { topic: string }) {
    return this.request<{ ok: boolean; learningPlan: WorkspaceLearningPlan; storeVersion: number }>('POST', '/api/v1/workspace/learning', payload);
  }

  deleteWorkspaceLearning(id: string) {
    return this.request<{ ok: boolean; deleted: boolean }>('DELETE', `/api/v1/workspace/learning/${encodeURIComponent(id)}`);
  }

  upsertWorkspaceHabit(payload: Partial<WorkspaceHabit> & { name: string }) {
    return this.request<{ ok: boolean; habit: WorkspaceHabit; storeVersion: number }>('POST', '/api/v1/workspace/habits', payload);
  }

  toggleWorkspaceHabitCheckin(id: string, dateKey?: string) {
    return this.request<{ ok: boolean; habit: WorkspaceHabit; checkedIn: boolean; dateKey: string }>(
      'POST', `/api/v1/workspace/habits/${encodeURIComponent(id)}/checkin`, { dateKey }
    );
  }

  deleteWorkspaceHabit(id: string) {
    return this.request<{ ok: boolean; deleted: boolean }>('DELETE', `/api/v1/workspace/habits/${encodeURIComponent(id)}`);
  }

  upsertWorkspaceReminder(payload: Partial<WorkspaceReminder> & { title: string }) {
    return this.request<{ ok: boolean; reminder: WorkspaceReminder; storeVersion: number }>('POST', '/api/v1/workspace/reminders', payload);
  }

  deleteWorkspaceReminder(id: string) {
    return this.request<{ ok: boolean; deleted: boolean }>('DELETE', `/api/v1/workspace/reminders/${encodeURIComponent(id)}`);
  }

  saveWorkspaceReview(payload: { id?: string; period?: 'daily' | 'weekly'; dateKey?: string; wins?: string; blockers?: string; nextFocus?: string }) {
    return this.request<{ ok: boolean; review: WorkspaceReview; storeVersion: number }>('POST', '/api/v1/workspace/reviews', payload);
  }

  // --- Phase 4: Scheduled Workflows & Transparent Provider Fallback (F7) ---
  listWorkflows() {
    return this.request<{ ok: boolean; workflows: ScheduledWorkflowRecord[]; ticker?: WorkflowTickerStatus | null }>('GET', '/api/v1/workflows');
  }

  upsertWorkflow(payload: {
    id?: string;
    name: string;
    description?: string;
    enabled?: boolean;
    scheduleType?: 'manual' | 'interval' | 'daily' | 'cron';
    intervalMinutes?: number;
    dailyTime?: string;
    cronExpr?: string;
    timezone?: string;
    missedRunPolicy?: 'skip' | 'run_once';
    targetType?: 'daily_summary' | 'skill' | 'specialist_agent' | 'plugin_tool' | 'outbound_mcp_tool';
    payload?: Record<string, unknown>;
  }) {
    return this.request<{ ok: boolean; workflow: ScheduledWorkflowRecord; storeVersion: number }>('POST', '/api/v1/workflows', payload);
  }

  deleteWorkflow(id: string) {
    return this.request<{ ok: boolean; deleted: boolean }>('DELETE', `/api/v1/workflows/${encodeURIComponent(id)}`);
  }

  runWorkflowNow(id: string) {
    return this.request<{ ok: boolean; status: string; run: WorkflowRunEntry; output: unknown; workflow: ScheduledWorkflowRecord }>(
      'POST', `/api/v1/workflows/${encodeURIComponent(id)}/run`, {}
    );
  }

  tickWorkflows() {
    return this.request<{ ok: boolean; checkedAt: string; executed: number; results: Array<{ workflowId: string; name: string; status: string; runId: string }> }>(
      'POST', '/api/v1/workflows/tick', {}
    );
  }

  getProviderFallbackPreview(params: { providerId?: string; allowFallback?: boolean } = {}) {
    const qs = new URLSearchParams();
    if (params.providerId) qs.set('providerId', params.providerId);
    if (params.allowFallback !== undefined) qs.set('allowFallback', String(params.allowFallback));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.request<ProviderFallbackPreview>('GET', `/api/v1/providers/fallback-preview${suffix}`);
  }

  // --- Phase 5: Unified Device Registry, Connectivity & Mobile Approvals (F5 + F6) ---
  getConnectivitySettings() {
    return this.request<{ ok: boolean; settings: ConnectivitySettings }>('GET', '/api/v1/connectivity/settings');
  }

  updateConnectivitySettings(payload: Partial<ConnectivitySettings>) {
    return this.request<{ ok: boolean; settings: ConnectivitySettings; storeVersion: number }>(
      'PATCH', '/api/v1/connectivity/settings', payload as Record<string, unknown>
    );
  }

  listDevices() {
    return this.request<{ ok: boolean; settings: ConnectivitySettings; devices: PairedDeviceRecord[]; lanEndpoints?: LanEndpointRecord[] }>('GET', '/api/v1/devices');
  }

  createDevicePairCode(payload: { label?: string; platform?: 'android' | 'ios' | 'desktop'; transport?: 'local-wifi' | 'remote-tunnel'; scopes?: string[] } = {}) {
    return this.request<{ ok: boolean; pairing: DevicePairingCodeRecord }>('POST', '/api/v1/devices/pair-code', payload);
  }

  revokeDevice(deviceId: string) {
    return this.request<{ ok: boolean; revoked: boolean; device: PairedDeviceRecord }>('DELETE', `/api/v1/devices/${encodeURIComponent(deviceId)}`);
  }

  listApprovals(status?: 'pending' | 'approved' | 'denied') {
    const qs = status ? `?status=${encodeURIComponent(status)}` : '';
    return this.request<{ ok: boolean; approvals: MobileApprovalRecord[] }>('GET', `/api/v1/approvals${qs}`);
  }

  createApprovalRequest(payload: { title: string; summary?: string; tool?: string; riskRank?: number; target?: string }) {
    return this.request<{ ok: boolean; approval: MobileApprovalRecord }>('POST', '/api/v1/approvals', payload);
  }

  resolveApproval(approvalId: string, decision: 'approved' | 'denied', note = '') {
    return this.request<{ ok: boolean; approval: MobileApprovalRecord; receiptId: string | null; executionResult?: Record<string, unknown> | null }>(
      'POST', `/api/v1/approvals/${encodeURIComponent(approvalId)}/resolve`, { decision, note }
    );
  }

  // --- Phase 6 (F8): Capability Packages, Guarded Voice Dispatch & Evolution ---

  listCapabilityPackages() {
    return this.request<{ ok: boolean; installed: InstalledPackageRecord[]; starterPacks: StarterPackageSummary[] }>('GET', '/api/v1/f8/packages');
  }

  exportCapabilityPackage(payload: {
    name?: string;
    description?: string;
    includeSkills?: boolean;
    includeSubagents?: boolean;
    includePlugins?: boolean;
    includeWorkflows?: boolean;
  } = {}) {
    return this.request<{
      ok: boolean;
      package: Record<string, unknown>;
      sha256: string;
      counts: CapabilityPackageCounts;
    }>('POST', '/api/v1/f8/packages/export', payload);
  }

  previewCapabilityPackage(payload: { starterId?: string; package?: Record<string, unknown> }) {
    return this.request<{ ok: boolean; preview: CapabilityPackagePreview }>('POST', '/api/v1/f8/packages/preview', payload);
  }

  importCapabilityPackage(payload: { starterId?: string; package?: Record<string, unknown> }) {
    return this.request<{
      ok: boolean;
      installed: InstalledPackageRecord;
      summary: {
        foldersImported: number;
        skillsImported: number;
        subagentsImported: number;
        pluginsImported: number;
        workflowsImported: number;
        errors: string[];
      };
      warnings: string[];
      receiptId: string | null;
    }>('POST', '/api/v1/f8/packages/import', payload);
  }

  getF8EvolutionStatus() {
    return this.request<{ ok: boolean; evolution: EvolutionStatusResponse }>('GET', '/api/v1/f8/evolution');
  }

  parseVoiceCommand(transcript: string, useProvider = true) {
    return this.request<{
      ok: boolean;
      transcript: string;
      intent: ParsedVoiceIntent;
      parserMode?: 'provider' | 'local-rules';
      providerId?: string | null;
    }>('POST', '/api/v1/f8/voice/parse', { transcript, useProvider });
  }

  executeVoiceIntent(intent: ParsedVoiceIntent, confirmed: boolean) {
    return this.request<{
      ok: boolean;
      status: string;
      message?: string;
      receiptId?: string | null;
      approval?: MobileApprovalRecord;
      summary?: unknown;
      task?: unknown;
      result?: unknown;
    }>('POST', '/api/v1/f8/voice/execute', { intent, confirmed });
  }

  // --- Unified Maple Tool Hub & Interactive Coding/Personal Agent ---

  listUnifiedTools(params: { scope?: 'all' | 'coding' | 'personal'; domain?: string } = {}) {
    const qs = new URLSearchParams();
    if (params.scope) qs.set('scope', params.scope);
    if (params.domain) qs.set('domain', params.domain);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.request<{ ok: boolean; count: number; tools: UnifiedToolDescriptor[] }>(
      'GET', `/api/v1/tools/catalog${suffix}`
    );
  }

  executeUnifiedTool(payload: {
    tool: string;
    args?: Record<string, unknown>;
    approved?: boolean;
    workspaceRoot?: string | null;
  }) {
    return this.request<{ ok: boolean; result: UnifiedToolExecutionResult }>(
      'POST', '/api/v1/tools/execute', payload
    );
  }

  getAgentStatus() {
    return this.request<{ ok: boolean } & AgentEngineStatus>('GET', '/api/v1/agent/status');
  }

  listAgentSessions() {
    return this.request<{ ok: boolean; sessions: AgentSessionSummary[] }>('GET', '/api/v1/agent/sessions');
  }

  createAgentSession(payload: {
    title?: string;
    engineMode?: 'auto' | 'gemini' | 'local';
    scope?: 'all' | 'coding' | 'personal';
    activeRepoPath?: string | null;
  } = {}) {
    return this.request<{ ok: boolean; session: AgentSessionDetail }>('POST', '/api/v1/agent/sessions', payload);
  }

  getAgentSession(sessionId: string) {
    return this.request<{ ok: boolean; session: AgentSessionDetail }>(
      'GET', `/api/v1/agent/sessions/${encodeURIComponent(sessionId)}`
    );
  }

  deleteAgentSession(sessionId: string) {
    return this.request<{ ok: boolean; deleted: boolean }>(
      'DELETE', `/api/v1/agent/sessions/${encodeURIComponent(sessionId)}`
    );
  }

  sendAgentMessage(
    sessionId: string,
    payload: {
      text: string;
      engineMode?: 'auto' | 'gemini' | 'local';
      scope?: 'all' | 'coding' | 'personal';
      activeRepoPath?: string | null;
    }
  ) {
    return this.request<{ ok: boolean; session: AgentSessionDetail }>(
      'POST', `/api/v1/agent/sessions/${encodeURIComponent(sessionId)}/messages`, payload
    );
  }

  askMapleAgent(payload: {
    sessionId?: string | null;
    text: string;
    engineMode?: 'auto' | 'gemini' | 'local';
    scope?: 'all' | 'coding' | 'personal';
    activeRepoPath?: string | null;
  }) {
    return this.request<{ ok: boolean; session: AgentSessionDetail }>('POST', '/api/v1/agent/ask', payload);
  }

  resolveAgentApproval(sessionId: string, approvalId: string, decision: 'approve' | 'deny') {
    return this.request<{ ok: boolean; session: AgentSessionDetail }>(
      'POST',
      `/api/v1/agent/sessions/${encodeURIComponent(sessionId)}/approvals/${encodeURIComponent(approvalId)}`,
      { decision }
    );
  }
}

export interface SkillfulFolder {
  id: string;
  slug: string;
  name: string;
  parentId: string | null;
  description: string;
  createdAt: string;
  updatedAt: string;
}

export interface SkillfulSkillSummary {
  id: string;
  slug: string;
  title: string;
  description: string;
  folderId: string | null;
  tags: string[];
  triggers: string[];
  archived: boolean;
  currentVersion: number;
  versionCount: number;
  supportingFileCount: number;
  updatedAt: string;
}

export interface SkillfulSkillDetail extends SkillfulSkillSummary {
  version: number;
  body: string;
  skillMd: string;
  files: Record<string, { sha256: string; size: number; mime: string; content: string }>;
  changeNote: string;
  versions: Array<{ version: number; createdAt: string; changeNote: string; fileCount: number }>;
}

export interface SkillfulSubagentSummary {
  id: string;
  slug: string;
  name: string;
  description: string;
  folderId: string | null;
  model: string;
  allowedTools: string[];
  linkedSkillSlugs: string[];
  archived: boolean;
  currentVersion: number;
  versionCount: number;
  updatedAt: string;
}

export interface SkillfulSubagentDetail extends SkillfulSubagentSummary {
  version: number;
  instructions: string;
  subagentMd: string;
  permissionDiff: { added: string[]; removed: string[]; privilegeExpanded: boolean };
  versions: Array<{ version: number; createdAt: string; changeNote: string; permissionDiff: { added: string[]; removed: string[]; privilegeExpanded: boolean } }>;
}

export interface SkillfulSearchResult {
  kind: 'skill' | 'subagent';
  id: string;
  slug: string;
  title: string;
  description: string;
  folderId: string | null;
  score: number;
  matchedTerms: string[];
  snippet: string;
  currentVersion: number;
}

export interface PluginTemplateRecord {
  templateId: string;
  name: string;
  slug: string;
  kind: 'mcp-server' | 'custom-tools' | 'bundle';
  description: string;
  requiredSecrets: string[];
}

export interface PluginSyncedTool {
  toolName: string;
  federatedName: string;
  description: string;
  runner: string;
  riskRank: number;
  inputSchema: Record<string, unknown>;
}

export interface PluginRecord {
  id: string;
  slug: string;
  name: string;
  kind: 'mcp-server' | 'custom-tools' | 'bundle';
  description: string;
  enabled: boolean;
  source: string;
  healthStatus: string;
  lastSyncedAt: string;
  syncedTools: PluginSyncedTool[];
  secrets: Record<string, { configured: boolean; masked: string }>;
}

export interface SpecialistAgentRecord {
  id: 'terminal' | 'browser' | 'desktop';
  name: string;
  domain: string;
  capabilities: string[];
  riskRanks: Record<string, number>;
  status: Record<string, unknown>;
}

export interface ExtensionSiteAdapter {
  id: string;
  label: string;
  hostPattern: string;
  enabled: boolean;
}

export interface ExtensionSessionRecord {
  sessionId: string;
  label: string;
  browserName: string;
  extensionOrigin: string;
  autoRunReadOnly: boolean;
  createdAt: string;
  lastSeenAt: string;
  revokedAt: string | null;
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

export interface AcceptanceGateRecord {
  code: string;
  name: string;
  status: 'PASS' | 'WARN' | 'FAIL';
  verificationLevel: string;
  detail: string;
}

export interface LiveVerificationItem {
  id: string;
  title: string;
  status: string;
  steps: string;
}

export interface QualificationReport {
  schema: string;
  generatedAt: string;
  platform: string;
  nodeVersion: string;
  overall: 'PASS' | 'WARN' | 'FAIL';
  summary: { total: number; passed: number; warned: number; failed: number };
  gates: QualificationGate[];
  acceptanceSummary?: { total: number; passed: number; warned: number; failed: number };
  acceptanceGates?: AcceptanceGateRecord[];
  liveVerificationChecklist?: LiveVerificationItem[];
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
  hasSecrets?: boolean;
  secretKeyNames?: string[];
}

export interface UnifiedToolDescriptor {
  name: string;
  domain: string;
  riskRank: number;
  requiresApproval: boolean;
  readOnly: boolean;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface UnifiedToolExecutionResult {
  ok: boolean;
  status: string;
  tool: string;
  domain: string;
  riskRank: number;
  durationMs: number;
  receiptId: string | null;
  data: unknown;
  error: string | null;
}

export interface AgentEngineStatus {
  geminiConfigured: boolean;
  geminiModel: string;
  localFallbackAvailable: boolean;
  defaultMode: 'auto' | 'local';
  toolCount: number;
}

export interface AgentSessionSummary {
  sessionId: string;
  title: string;
  engineMode: 'auto' | 'gemini' | 'local';
  activeEngine: string | null;
  scope: 'all' | 'coding' | 'personal';
  activeRepoPath: string;
  status: string;
  messageCount: number;
  hasPendingApproval: boolean;
  updatedAt: string;
}

export interface AgentPendingApproval {
  approvalId: string;
  callId: string;
  tool: string;
  domain: string;
  riskRank: number;
  args: Record<string, unknown>;
  summary: string;
  createdAt: string;
}

export interface AgentMessageItem {
  id: string;
  role: 'user' | 'assistant' | 'tool' | 'approval_request';
  text?: string;
  thought?: string | null;
  engine?: string | null;
  tool?: string;
  domain?: string;
  riskRank?: number;
  args?: Record<string, unknown>;
  status?: string;
  durationMs?: number;
  receiptId?: string | null;
  data?: unknown;
  error?: string | null;
  approvalId?: string;
  summary?: string;
  createdAt: string;
}

export interface AgentSessionDetail {
  sessionId: string;
  title: string;
  engineMode: 'auto' | 'gemini' | 'local';
  activeEngine: string | null;
  scope: 'all' | 'coding' | 'personal';
  activeRepoPath: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  messages: AgentMessageItem[];
  pendingApproval: AgentPendingApproval | null;
  lastError: string | null;
}

export interface NocaBrowserStatus {
  ok?: boolean;
  backend: 'noca-browser';
  platform: string;
  host: string;
  port: number;
  running: boolean;
  pid: number | null;
  ready: boolean;
  startedAt: string | null;
  activeSessions: number | null;
  maxSessions: number;
  executablePath: string | null;
  lastError: string | null;
}

export const api = new ControlApiClient();
