import type { OwnerPreference, ProviderCostPolicy } from '../api';

export interface WorkspacePriority {
  id: string;
  text: string;
  done: boolean;
}

export interface WorkspaceTodayPlan {
  dateKey: string;
  intention: string;
  priorities: WorkspacePriority[];
  focusNote: string;
}

export interface WorkspaceTask {
  id: string;
  title: string;
  status: 'todo' | 'in_progress' | 'done';
  priority: 'p1' | 'p2' | 'p3';
  dueDate: string | null;
  projectId: string | null;
  goalId: string | null;
  tags: string[];
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceGoal {
  id: string;
  title: string;
  targetDate: string | null;
  progressPct: number;
  status: 'active' | 'completed' | 'paused';
  milestones: Array<{ id: string; text: string; done: boolean }>;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceProject {
  id: string;
  name: string;
  summary: string;
  status: 'active' | 'on_hold' | 'completed';
  folderPath: string | null;
  linkedSkillSlugs: string[];
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceNote {
  id: string;
  slug: string;
  title: string;
  folder: string;
  projectId: string | null;
  tags: string[];
  body: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceLearningPlan {
  id: string;
  topic: string;
  level: string;
  progressPct: number;
  nextMilestone: string;
  resources: string[];
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceHabit {
  id: string;
  name: string;
  cadence: 'daily' | 'weekdays' | 'weekly';
  completedDates: string[];
  streak: number;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceReminder {
  id: string;
  title: string;
  dueAt: string;
  recurring: string | null;
  completed: boolean;
  category: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceReview {
  id: string;
  period: 'daily' | 'weekly';
  dateKey: string;
  wins: string;
  blockers: string;
  nextFocus: string;
  generatedSummary: string;
  createdAt: string;
  updatedAt: string;
}

export interface PersonalWorkspaceSnapshot {
  schema: string;
  storeVersion: number;
  updatedAt: string;
  today: WorkspaceTodayPlan;
  tasks: WorkspaceTask[];
  goals: WorkspaceGoal[];
  projects: WorkspaceProject[];
  notes: WorkspaceNote[];
  learningPlans: WorkspaceLearningPlan[];
  habits: WorkspaceHabit[];
  reminders: WorkspaceReminder[];
  reviews: WorkspaceReview[];
  personalMemory?: OwnerPreference[];
}

export interface WorkspaceDailySummary {
  dateKey: string;
  generatedAt: string;
  headline: string;
  counts: {
    openTasks: number;
    p1Tasks: number;
    doneTasks: number;
    activeProjects: number;
    activeGoals: number;
    notes: number;
    habitsCheckedToday: number;
    totalHabits: number;
    pendingReminders: number;
  };
  bullets: string[];
}

export interface WorkspaceSearchHit {
  kind: string;
  id: string;
  title: string;
  subtitle: string;
  score: number;
}

export interface WorkflowRunEntry {
  runId: string;
  trigger: string;
  status: string;
  startedAt: string;
  finishedAt: string;
  receiptId: string | null;
  error: string | null;
  preview: string;
}

export interface WorkflowTickerStatus {
  running: boolean;
  intervalMs: number;
  lastTickAt: string | null;
  lastTickExecuted: number;
}

export interface ScheduledWorkflowRecord {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  scheduleType: 'manual' | 'interval' | 'daily' | 'cron';
  intervalMinutes: number | null;
  dailyTime: string | null;
  cronExpr?: string | null;
  timezone?: string | null;
  missedRunPolicy?: 'skip' | 'run_once';
  targetType: 'daily_summary' | 'skill' | 'specialist_agent' | 'plugin_tool' | 'outbound_mcp_tool';
  payload: Record<string, unknown>;
  inFlightRunId?: string | null;
  inFlightStartedAt?: string | null;
  lastRunAt: string | null;
  lastStatus: string | null;
  lastOutputPreview: string | null;
  lastReceiptId: string | null;
  nextRunAt: string | null;
  runHistory: WorkflowRunEntry[];
  createdAt: string;
  updatedAt: string;
}

export interface CalendarEventProjection {
  id: string;
  title: string;
  startAt: string | null;
  endAt: string | null;
  location: string | null;
  sourceServer: string;
  syncedAt: string;
}

export interface EmailHighlightProjection {
  id: string;
  subject: string;
  from: string;
  receivedAt: string | null;
  snippet: string;
  sourceServer: string;
  syncedAt: string;
}

export interface WorkspaceProjections {
  schema: string;
  calendarEvents: CalendarEventProjection[];
  emailHighlights: EmailHighlightProjection[];
  lastSyncAt: string | null;
  syncStatus: string;
  lastError: string | null;
}

export interface UpcomingWorkflowSummary {
  id: string;
  name: string;
  scheduleType: 'manual' | 'interval' | 'daily' | 'cron';
  cronExpr: string | null;
  timezone: string | null;
  dailyTime: string | null;
  intervalMinutes: number | null;
  targetType: string;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastStatus: string | null;
  lastOutputPreview: string | null;
}

export interface ProviderFallbackPreview {
  ok: boolean;
  available: boolean;
  allowFallback?: boolean;
  candidates: Array<{
    order: number;
    providerId: string;
    name: string;
    kind: string;
    model: string | null;
    pricingTier: string;
    isLocal: boolean;
    credentialLabel: string | null;
  }>;
  blockedReasons: string[];
  costPolicy: ProviderCostPolicy | null;
}

export interface LanEndpointRecord {
  interface: string;
  address: string;
  url: string;
  privateLan: boolean;
}

export interface ConnectivitySettings {
  localWifiEnabled: boolean;
  remoteAccessEnabled: boolean;
  remoteRelayUrl: string | null;
  requireApprovalForRemoteMutations: boolean;
}

export interface PairedDeviceRecord {
  deviceId: string;
  label: string;
  platform: 'android' | 'ios' | 'desktop' | 'web';
  transport: 'local-wifi' | 'remote-tunnel';
  scopes: string[];
  createdAt: string;
  lastSeenAt: string;
  revokedAt: string | null;
  active: boolean;
}

export interface DevicePairingCodeRecord {
  codeId: string;
  code: string;
  label: string;
  platform: string;
  transport: string;
  scopes: string[];
  expiresAt: string;
  endpoint?: string;
  qrPayload: string;
}

export interface MobileApprovalRecord {
  approvalId: string;
  title: string;
  summary: string;
  tool: string;
  riskRank: number;
  target: string | null;
  requestedBy: string;
  status: 'pending' | 'approved' | 'denied';
  decisionNote: string | null;
  resolvedBy: string | null;
  resolvedAt: string | null;
  receiptId: string | null;
  executionStatus?: string | null;
  executionReceiptId?: string | null;
  executionSummary?: string | null;
  createdAt: string;
}

export interface CapabilityPackageCounts {
  folders: number;
  skills: number;
  subagents: number;
  plugins: number;
  workflows: number;
}

export interface StarterPackageSummary {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  counts: CapabilityPackageCounts;
}

export interface InstalledPackageRecord {
  installId: string;
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  installedAt: string;
  counts: CapabilityPackageCounts;
  warnings: string[];
  receiptId: string | null;
}

export interface CapabilityPackagePreview {
  valid: boolean;
  schema: string;
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  containsSecrets: false;
  counts: CapabilityPackageCounts;
  requiredSecrets: string[];
  warnings: string[];
}

export interface DesktopAppProfileRecord {
  id: string;
  name: string;
  processNames: string[];
  mode: string;
  riskRank: number;
  safeCapabilities: string[];
  supportedActions: string[];
  visualFallbackAllowed: boolean;
}

export interface EvolutionStatusResponse {
  voiceDispatch: {
    status: string;
    mode: string;
    providerAssisted?: boolean;
    requiresConfirmation: boolean;
    detail: string;
  };
  visualFallback: {
    status: string;
    platform: string;
    riskRank: number;
    requiresScreenshotConfirmation: boolean;
    detail: string;
  };
  desktopProfiles: DesktopAppProfileRecord[];
}

export interface ParsedVoiceIntent {
  kind: string;
  label: string;
  riskRank: number;
  requiresApprovalCard: boolean;
  params: Record<string, unknown>;
}
