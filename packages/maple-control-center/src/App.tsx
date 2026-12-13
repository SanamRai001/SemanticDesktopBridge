import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  api,
  ApiError,
  type AuditEvent,
  type AutonomyProfile,
  type BlockedResource,
  type BlockKind,
  type CapabilityDecision,
  type CapabilityMeta,
  type ClientRecord,
  type DiscoveredRepoRecord,
  type EffectiveResult,
  type FeatureState,
  type FolderCapability,
  type FolderRule,
  type GrantPreviewResult,
  type GrantRecord,
  type ProfileDefinition,
  type RepoDetailRecord,
  type RepoBrowseEntry,
  type RepoSearchMatch,
  type TaskRecord,
  type TaskEvent,
  type WorkspaceGrantRecord
} from './api';
import { ProvidersView } from './views/ProvidersView';
import { RuntimeStatusView } from './views/RuntimeStatusView';
import { LifecycleControls } from './LifecycleControls';
import { groupGrants, lifetimeLabel, workspaceGrantRemainingLabel, workspaceGrantViewState } from './grantPresentation.ts';

type TabId =
  | 'runtime'
  | 'effective'
  | 'folders'
  | 'blocks'
  | 'features'
  | 'autonomy'
  | 'grants'
  | 'tasks'
  | 'providers'
  | 'activity';

interface ConfirmDialogState {
  title: string;
  description: string;
  confirmLabel: string;
  onConfirm: () => Promise<void>;
}

const CAPABILITIES: FolderCapability[] = ['read', 'write', 'create', 'delete', 'execute', 'list'];
const BLOCK_KINDS: BlockKind[] = ['path', 'app', 'command', 'domain', 'tool'];
const FEATURE_STATES: FeatureState[] = ['enabled', 'ask_only', 'disabled'];
const AUTONOMY_PROFILES: AutonomyProfile[] = ['strict', 'balanced', 'maximum'];

const PRIMARY_NAV_ITEMS: Array<{ id: TabId; label: string }> = [
  { id: 'runtime', label: 'Overview' },
  { id: 'tasks', label: 'Tasks' },
  { id: 'providers', label: 'AI Providers' },
  { id: 'activity', label: 'Activity' }
];

const ADVANCED_NAV_ITEMS: Array<{ id: TabId; label: string }> = [
  { id: 'effective', label: 'Effective Inspector' },
  { id: 'folders', label: 'Folder Permissions' },
  { id: 'blocks', label: 'Blocked Resources' },
  { id: 'features', label: 'Feature Permissions' },
  { id: 'autonomy', label: 'Autonomy Profiles' },
  { id: 'grants', label: 'Grants & Clients' }
];

function decisionBadgeClass(value: string | null | undefined): string {
  const v = String(value || '').toLowerCase();
  if (v === 'allow' || v === 'enabled' || v === 'allowed' || v === 'ok') return 'badge badge-allow';
  if (v === 'ask' || v === 'ask_only' || v === 'fallback_existing') return 'badge badge-ask';
  if (v === 'deny' || v === 'denied' || v === 'disabled' || v === 'revoked' || v === 'error') return 'badge badge-deny';
  return 'badge badge-neutral';
}

function formatTime(val: number | string | null | undefined): string {
  if (!val) return '—';
  const d = typeof val === 'number' ? new Date(val) : new Date(val);
  return Number.isNaN(d.getTime()) ? String(val) : d.toLocaleString();
}

export function App() {
  const [authenticated, setAuthenticated] = useState(false);
  const [sessionExpiresAt, setSessionExpiresAt] = useState<number | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [bootstrapToken, setBootstrapToken] = useState('');
  const [authBusy, setAuthBusy] = useState(false);

  const [tab, setTab] = useState<TabId>('runtime');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  useEffect(() => {
    api.setUnauthorizedHandler(() => {
      setAuthenticated(false);
      setSessionExpiresAt(null);
      setAuthNotice('Your local owner session expired or was revoked. Sign in again with your bootstrap token.');
    });
  }, []);

  const showError = useCallback((err: unknown) => {
    if (err instanceof ApiError) {
      setBanner({ kind: 'error', text: `${err.code}${err.reason ? `: ${err.reason}` : ''}` });
    } else if (err instanceof Error) {
      setBanner({ kind: 'error', text: err.message });
    } else {
      setBanner({ kind: 'error', text: String(err) });
    }
  }, []);

  const showInfo = useCallback((text: string) => {
    setBanner({ kind: 'info', text });
  }, []);

  const handleSessionInvalidated = useCallback((message: string) => {
    setAuthenticated(false);
    setSessionExpiresAt(null);
    setAuthNotice(message);
  }, []);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    if (!bootstrapToken.trim()) return;
    setAuthBusy(true);
    setAuthNotice(null);
    try {
      const res = await api.login(bootstrapToken.trim());
      setBootstrapToken('');
      setSessionExpiresAt(res.expiresAt);
      setAuthenticated(true);
      setBanner(null);
    } catch (err) {
      let msg = 'Sign-in failed.';
      if (err instanceof ApiError) {
        if (err.code === 'invalid_credentials') {
          msg = 'Invalid bootstrap token. If Maple was restarted, copy the fresh token from %LOCALAPPDATA%\\Maple\\maple-control-bootstrap.token (never paste it in chat).';
        } else if (err.code === 'invalid_host_header' || err.code === 'invalid_origin_header') {
          msg = `Blocked by loopback security (${err.code}). Open the Dashboard at http://127.0.0.1:5173 started via start-maple-local.ps1.`;
        } else {
          msg = `${err.code}${err.reason ? `: ${err.reason}` : ''}`;
        }
      }
      setAuthNotice(msg);
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleLogout() {
    await api.logout();
    setAuthenticated(false);
    setSessionExpiresAt(null);
    setAuthNotice('Signed out of local owner session.');
  }

  async function runConfirmed() {
    if (!confirmDialog) return;
    setConfirmBusy(true);
    try {
      await confirmDialog.onConfirm();
      setConfirmDialog(null);
    } catch (err) {
      showError(err);
      setConfirmDialog(null);
    } finally {
      setConfirmBusy(false);
    }
  }

  if (!authenticated) {
    return (
      <div className="auth-gate">
        <form className="auth-card" onSubmit={handleLogin}>
          <div className="brand" style={{ paddingLeft: 0, paddingTop: 0 }}>
            <h1>Maple Control Center</h1>
            <span>Loopback-only local owner authentication</span>
          </div>
          {authNotice && (
            <div className="banner banner-error" role="alert">
              {authNotice}
            </div>
          )}
          <label className="field" style={{ marginBottom: 14 }}>
            Owner Bootstrap Token
            <input
              type="password"
              value={bootstrapToken}
              onChange={(e) => setBootstrapToken(e.target.value)}
              placeholder="Paste token from maple-control-bootstrap.token"
              autoComplete="off"
              autoFocus
              required
            />
          </label>
          <button className="btn btn-primary" style={{ width: '100%' }} type="submit" disabled={authBusy || !bootstrapToken.trim()}>
            {authBusy ? 'Signing in…' : 'Sign In Locally'}
          </button>
          <p style={{ marginTop: 14, marginBottom: 0, fontSize: 12, color: 'var(--text-muted)' }}>
            Session uses an HttpOnly SameSite=Strict cookie plus an in-memory CSRF token. Tokens are never saved to browser storage.
          </p>
        </form>
        <div className="auth-lifecycle">
          <LifecycleControls
            compact
            onError={showError}
            onInfo={showInfo}
            onSessionInvalidated={handleSessionInvalidated}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="shell">
      <aside className="sidebar" aria-label="Main navigation">
        <div className="brand">
          <h1>Maple</h1>
          <span>Local workspace</span>
        </div>
        {PRIMARY_NAV_ITEMS.map((item) => (
          <button
            key={item.id}
            type="button"
            className="nav-btn"
            aria-current={tab === item.id ? 'page' : undefined}
            onClick={() => {
              setBanner(null);
              setTab(item.id);
            }}
          >
            {item.label}
          </button>
        ))}
        <button
          type="button"
          className="nav-btn nav-group-toggle"
          aria-expanded={advancedOpen}
          aria-controls="advanced-nav-items"
          onClick={() => setAdvancedOpen(open => !open)}
        >
          <span>Advanced controls</span>
          <span aria-hidden="true">{advancedOpen ? '−' : '+'}</span>
        </button>
        <div id="advanced-nav-items" className="advanced-nav-items" hidden={!advancedOpen}>
          {ADVANCED_NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              className="nav-btn"
              aria-current={tab === item.id ? 'page' : undefined}
              onClick={() => {
                setBanner(null);
                setTab(item.id);
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="sidebar-footer">
          <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
            Session expires:<br />
            <span className="mono">{formatTime(sessionExpiresAt)}</span>
          </div>
          <button type="button" className="btn" onClick={handleLogout}>
            Sign Out
          </button>
        </div>
      </aside>

      <main className="main">
        {banner && (
          <div
            className={`banner ${banner.kind === 'error' ? 'banner-error' : 'banner-info'}`}
            role={banner.kind === 'error' ? 'alert' : 'status'}
          >
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span>{banner.text}</span>
              <button type="button" className="btn" style={{ padding: '2px 8px', fontSize: 12 }} onClick={() => setBanner(null)}>
                Dismiss
              </button>
            </div>
          </div>
        )}

        {tab === 'runtime' && (
          <RuntimeStatusView
            onError={showError}
            onInfo={showInfo}
            requestConfirm={setConfirmDialog}
            onSessionInvalidated={handleSessionInvalidated}
          />
        )}
        {tab === 'effective' && <EffectiveView onError={showError} />}
        {tab === 'folders' && <FoldersView onError={showError} onInfo={showInfo} requestConfirm={setConfirmDialog} />}
        {tab === 'blocks' && <BlocksView onError={showError} onInfo={showInfo} requestConfirm={setConfirmDialog} />}
        {tab === 'features' && <FeaturesView onError={showError} onInfo={showInfo} />}
        {tab === 'autonomy' && <AutonomyView onError={showError} onInfo={showInfo} requestConfirm={setConfirmDialog} />}
        {tab === 'grants' && <GrantsClientsView onError={showError} onInfo={showInfo} requestConfirm={setConfirmDialog} />}
        {tab === 'tasks' && <TasksView onError={showError} onInfo={showInfo} requestConfirm={setConfirmDialog} />}
        {tab === 'providers' && <ProvidersView onError={showError} onInfo={showInfo} requestConfirm={setConfirmDialog} />}
        {tab === 'activity' && <ActivityView onError={showError} />}
      </main>

      {confirmDialog && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="confirm-modal-title">
          <div className="modal">
            <h3 id="confirm-modal-title">{confirmDialog.title}</h3>
            <p>{confirmDialog.description}</p>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn" disabled={confirmBusy} onClick={() => setConfirmDialog(null)}>
                Cancel
              </button>
              <button type="button" className="btn btn-danger" disabled={confirmBusy} onClick={runConfirmed}>
                {confirmBusy ? 'Applying…' : confirmDialog.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Tasks workspace                                                            */
/* -------------------------------------------------------------------------- */
function TasksView({
  onError,
  onInfo,
  requestConfirm
}: {
  onError: (err: unknown) => void;
  onInfo: (msg: string) => void;
  requestConfirm: (d: ConfirmDialogState) => void;
}) {
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [events, setEvents] = useState<TaskEvent[]>([]);
  const [goal, setGoal] = useState('');
  const [requestKey, setRequestKey] = useState(() => `cc-${crypto.randomUUID()}`);
  const [ownerInput, setOwnerInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [live, setLive] = useState(false);

  const selectedTask = tasks.find((task) => task.taskId === selectedTaskId) || null;

  const load = useCallback(async () => {
    try {
      const result = await api.listTasks(50);
      setTasks(result.tasks);
      setSelectedTaskId((current) => {
        if (current && result.tasks.some((task) => task.taskId === current)) return current;
        return result.tasks[0]?.taskId || null;
      });
      if (selectedTaskId && result.tasks.some((task) => task.taskId === selectedTaskId)) {
        const history = await api.getTaskEvents(selectedTaskId);
        setEvents(history.events);
      } else if (result.tasks.length > 0) {
        const history = await api.getTaskEvents(result.tasks[0].taskId);
        setEvents(history.events);
      } else {
        setEvents([]);
      }
    } catch (err) {
      onError(err);
    } finally {
      setLoading(false);
    }
  }, [onError, selectedTaskId]);

  const loadRef = useRef(load);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  useEffect(() => {
    const stream = new EventSource('/api/v1/events');
    const eventTypes = ['created', 'status', 'message', 'plan', 'checkpoint', 'job_linked', 'recovery', 'cancel_requested', 'cancelled'];
    stream.onopen = () => setLive(true);
    stream.onerror = () => setLive(false);
    for (const eventType of eventTypes) {
      stream.addEventListener(eventType, () => { void loadRef.current(); });
    }
    return () => stream.close();
  }, []);

  async function createTask(event: React.FormEvent) {
    event.preventDefault();
    const cleanGoal = goal.trim();
    if (!cleanGoal || creating) return;
    setCreating(true);
    try {
      const result = await api.createTask(cleanGoal, requestKey);
      setGoal('');
      setRequestKey(`cc-${crypto.randomUUID()}`);
      setSelectedTaskId(result.task.taskId);
      onInfo(result.created ? 'Task submitted to Maple.' : 'Existing task returned for this request.');
      await load();
    } catch (err) {
      onError(err);
    } finally {
      setCreating(false);
    }
  }

  async function submitInput(event: React.FormEvent) {
    event.preventDefault();
    if (!selectedTask || !ownerInput.trim() || actionBusy) return;
    setActionBusy(true);
    try {
      await api.submitTaskInput(selectedTask.taskId, ownerInput.trim());
      setOwnerInput('');
      await load();
    } catch (err) {
      onError(err);
    } finally {
      setActionBusy(false);
    }
  }

  function cancelSelected() {
    if (!selectedTask) return;
    requestConfirm({
      title: 'Cancel this task?',
      description: 'Maple will request cancellation and only report CANCELLED when termination is verified. If it cannot verify the stop, the task remains UNKNOWN.',
      confirmLabel: 'Cancel Task',
      onConfirm: async () => {
        setActionBusy(true);
        try {
          await api.cancelTask(selectedTask.taskId);
          await load();
          onInfo('Cancellation request processed. Check the task status for the verified outcome.');
        } finally {
          setActionBusy(false);
        }
      }
    });
  }

  async function resumeSelected() {
    if (!selectedTask || actionBusy) return;
    setActionBusy(true);
    try {
      await api.resumeTask(selectedTask.taskId);
      await load();
      onInfo('Task resumed.');
    } catch (err) {
      onError(err);
    } finally {
      setActionBusy(false);
    }
  }

  function statusClass(status: string) {
    if (status === 'COMPLETED') return 'badge badge-allow';
    if (status === 'FAILED' || status === 'UNKNOWN' || status === 'CANCELLED') return 'badge badge-deny';
    if (status === 'WAITING_INPUT' || status === 'WAITING_APPROVAL' || status === 'BLOCKED' || status === 'PARTIAL') return 'badge badge-ask';
    return 'badge badge-neutral';
  }

  const activeStatuses = new Set(['CREATED', 'PLANNING', 'RUNNING', 'EXECUTING_STEP', 'WAITING_INPUT', 'WAITING_APPROVAL', 'VERIFYING', 'RECOVERING', 'CANCEL_REQUESTED']);
  const canCancel = Boolean(selectedTask && activeStatuses.has(selectedTask.status));
  const canResume = selectedTask?.status === 'PAUSED';
  const waitingForInput = selectedTask?.status === 'WAITING_INPUT';

  return (
    <section className="tasks-view">
      <div className="page-header">
        <div>
          <h2>Tasks</h2>
          <p>Give Maple a goal, follow its progress, and respond when it needs your input.</p>
        </div>
        <div className="row">
          <span className={live ? 'badge badge-allow' : 'badge badge-neutral'}>{live ? 'Live updates connected' : 'Reconnecting…'}</span>
          <button type="button" className="btn" onClick={() => void load()} disabled={loading}>Refresh</button>
        </div>
      </div>

      <form className="card task-create" onSubmit={createTask}>
        <label className="field" htmlFor="task-goal">What should Maple work on?</label>
        <textarea
          id="task-goal"
          value={goal}
          onChange={(event) => setGoal(event.target.value)}
          placeholder="Describe the outcome you want. Maple will plan and execute within its existing permissions."
          rows={3}
          maxLength={2000}
          required
        />
        <div className="row task-create-footer">
          <span className="muted">{goal.length}/2000 · Existing permissions and approval rules still apply.</span>
          <button type="submit" className="btn btn-primary" disabled={creating || !goal.trim()}>
            {creating ? 'Submitting…' : 'Create task'}
          </button>
        </div>
      </form>

      <div className="tasks-layout">
        <div className="card task-list-card">
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
            <h3 style={{ margin: 0 }}>Recent tasks</h3>
            <span className="muted">{tasks.length}</span>
          </div>
          {loading && tasks.length === 0 ? (
            <div className="empty">Loading tasks…</div>
          ) : tasks.length === 0 ? (
            <div className="empty">No tasks yet. Start with a goal above.</div>
          ) : (
            <div className="task-list">
              {tasks.map((task) => (
                <button
                  type="button"
                  key={task.taskId}
                  className="task-list-item"
                  aria-pressed={selectedTaskId === task.taskId}
                  onClick={() => setSelectedTaskId(task.taskId)}
                >
                  <span className="task-list-title">{task.goal}</span>
                  <span className="row task-list-meta">
                    <span className={statusClass(task.status)}>{task.status.replaceAll('_', ' ')}</span>
                    <span className="muted">{formatTime(task.updatedAt)}</span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="card task-detail-card" aria-live="polite">
          {!selectedTask ? (
            <div className="empty">Select a task to inspect its progress.</div>
          ) : (
            <>
              <div className="task-detail-heading">
                <div>
                  <div className="muted task-eyebrow">TASK · {selectedTask.taskId}</div>
                  <h3>{selectedTask.goal}</h3>
                </div>
                <span className={statusClass(selectedTask.status)}>{selectedTask.status.replaceAll('_', ' ')}</span>
              </div>

              <div className="grid-3 task-metrics">
                <div><span className="muted">Steps used</span><strong>{selectedTask.budgets?.usedSteps ?? 0} / {selectedTask.budgets?.maxSteps ?? '—'}</strong></div>
                <div><span className="muted">Current step</span><strong>{selectedTask.activeStepId || '—'}</strong></div>
                <div><span className="muted">Updated</span><strong>{formatTime(selectedTask.updatedAt)}</strong></div>
              </div>

              {selectedTask.plan?.length > 0 && (
                <div className="task-plan">
                  <h4>Execution plan</h4>
                  <ol>
                    {selectedTask.plan.map((step, index) => (
                      <li key={String(step.id || index)}>
                        {String(step.title || step.label || step.description || step.name || `Step ${index + 1}`)}
                      </li>
                    ))}
                  </ol>
                </div>
              )}

              {selectedTask.pendingQuestion && (
                <div className="task-prompt">
                  <strong>Maple needs your input</strong>
                  <p>{typeof selectedTask.pendingQuestion === 'string'
                    ? selectedTask.pendingQuestion
                    : String((selectedTask.pendingQuestion as Record<string, unknown>)?.question || 'Please provide the requested information.')}</p>
                </div>
              )}

              {waitingForInput && (
                <form className="task-input-form" onSubmit={submitInput}>
                  <label className="field" htmlFor="task-owner-input">Your response</label>
                  <textarea id="task-owner-input" rows={2} maxLength={4000} value={ownerInput} onChange={(event) => setOwnerInput(event.target.value)} placeholder="Reply to Maple…" required />
                  <div className="row" style={{ justifyContent: 'flex-end' }}>
                    <button type="submit" className="btn btn-primary" disabled={actionBusy || !ownerInput.trim()}>Send response</button>
                  </div>
                </form>
              )}

              {selectedTask.status === 'WAITING_APPROVAL' && (
                <div className="task-prompt">
                  <strong>Approval required</strong>
                  <p>This task is waiting for an authorization decision. No approval action is exposed here; review the relevant request through the existing owner approval flow. Do not retry or broaden permissions just to clear this state.</p>
                </div>
              )}

              {selectedTask.status === 'UNKNOWN' && (
                <div className="task-prompt task-prompt-warning">
                  <strong>Outcome unknown — no automatic retry</strong>
                  <p>{selectedTask.lastReason || 'Maple could not verify the previous operation. Inspect its state before taking further action.'}</p>
                </div>
              )}

              <div className="row task-actions">
                {canCancel && <button type="button" className="btn btn-danger" disabled={actionBusy} onClick={cancelSelected}>Cancel task</button>}
                {canResume && <button type="button" className="btn btn-primary" disabled={actionBusy} onClick={() => void resumeSelected()}>Resume task</button>}
                <span className="muted">{selectedTask.lastReason || 'No additional status details.'}</span>
              </div>

              <div className="task-history">
                <h4>Task history</h4>
                {events.length === 0 ? (
                  <div className="empty">No events recorded.</div>
                ) : (
                  <ol className="task-event-list">
                    {events.map((item) => (
                      <li key={item.seq}>
                        <div className="row" style={{ justifyContent: 'space-between' }}>
                          <strong>{item.type.replaceAll('_', ' ')}</strong>
                          <span className="muted">#{item.seq}</span>
                        </div>
                        <div className="task-event-payload">{JSON.stringify(item.payload || {})}</div>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* 1. Effective Permission Inspector                                          */
/* -------------------------------------------------------------------------- */
/* -------------------------------------------------------------------------- */
function EffectiveView({ onError }: { onError: (err: unknown) => void }) {
  const [tool, setTool] = useState('read_file');
  const [path, setPath] = useState('');
  const [capability, setCapability] = useState<'' | FolderCapability>('');
  const [command, setCommand] = useState('');
  const [app, setApp] = useState('');
  const [domain, setDomain] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<EffectiveResult | null>(null);

  async function evaluate(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const payload: Record<string, unknown> = {};
      if (tool.trim()) payload.tool = tool.trim();
      if (path.trim()) payload.path = path.trim();
      if (capability) payload.capability = capability;
      if (command.trim()) payload.command = command.trim();
      if (app.trim()) payload.app = app.trim();
      if (domain.trim()) payload.domain = domain.trim();
      const res = await api.evaluateEffective(payload as Parameters<typeof api.evaluateEffective>[0]);
      setResult(res.effective);
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <div className="page-header">
        <div>
          <h2>Effective Permission Inspector</h2>
          <p>Test any tool, path, command, app, or domain against Maple&apos;s live centralized policy hierarchy.</p>
        </div>
      </div>

      <form className="card" onSubmit={evaluate}>
        <h3>Inspect Action</h3>
        <div className="grid-2" style={{ marginBottom: 14 }}>
          <label className="field">
            Tool Name
            <input type="text" value={tool} onChange={(e) => setTool(e.target.value)} placeholder="e.g. read_file, run_terminal, edit_file" />
          </label>
          <label className="field">
            Target Path (optional)
            <input type="text" value={path} onChange={(e) => setPath(e.target.value)} placeholder="e.g. E:\Projects\MyApp\README.md" />
          </label>
          <label className="field">
            Folder Capability (optional)
            <select value={capability} onChange={(e) => setCapability(e.target.value as '' | FolderCapability)}>
              <option value="">Auto-inferred from tool</option>
              {CAPABILITIES.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </label>
          <label className="field">
            Command (optional)
            <input type="text" value={command} onChange={(e) => setCommand(e.target.value)} placeholder="e.g. git status" />
          </label>
          <label className="field">
            Application (optional)
            <input type="text" value={app} onChange={(e) => setApp(e.target.value)} placeholder="e.g. powershell.exe" />
          </label>
          <label className="field">
            Domain (optional)
            <input type="text" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="e.g. example.com" />
          </label>
        </div>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? 'Evaluating…' : 'Evaluate Effective Permission'}
        </button>
      </form>

      {result && (
        <div className="card">
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
            <h3 style={{ margin: 0 }}>Result</h3>
            <span className={decisionBadgeClass(result.decision)}>{result.decision}</span>
          </div>
          <div className="grid-3" style={{ marginBottom: 14 }}>
            <div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Reason</div>
              <div className="mono">{result.reason || '—'}</div>
            </div>
            <div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Feature / Capability</div>
              <div className="mono">{result.feature || '—'} / {result.folderCapability || '—'}</div>
            </div>
            <div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Policy Version</div>
              <div className="mono">{result.policyVersion ?? '—'}</div>
            </div>
          </div>

          {result.matchedRule && (
            <div style={{ marginBottom: 14 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-muted)', marginBottom: 4 }}>Matched Rule</div>
              <pre className="mono" style={{ margin: 0, padding: 10, background: 'var(--surface-subtle)', borderRadius: 7, overflowX: 'auto' }}>
                {JSON.stringify(result.matchedRule, null, 2)}
              </pre>
            </div>
          )}

          <div>
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-muted)', marginBottom: 4 }}>Evaluation Trace</div>
            {result.trace.length === 0 ? (
              <div className="empty">No trace steps recorded.</div>
            ) : (
              <ol style={{ margin: 0, paddingLeft: 20, fontSize: 13 }}>
                {result.trace.map((step, i) => (
                  <li key={i} className="mono" style={{ marginBottom: 3 }}>{step}</li>
                ))}
              </ol>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* 2. Folder Permissions                                                      */
/* -------------------------------------------------------------------------- */
function FoldersView({
  onError,
  onInfo,
  requestConfirm
}: {
  onError: (err: unknown) => void;
  onInfo: (msg: string) => void;
  requestConfirm: (d: ConfirmDialogState) => void;
}) {
  const [folders, setFolders] = useState<FolderRule[]>([]);
  const [strictDefaultDeny, setStrictDefaultDeny] = useState(false);
  const [loading, setLoading] = useState(true);

  const [path, setPath] = useState('');
  const [inherit, setInherit] = useState(true);
  const [note, setNote] = useState('');
  const [caps, setCaps] = useState<Record<FolderCapability, CapabilityDecision>>({
    read: 'allow',
    list: 'allow',
    write: 'ask',
    create: 'ask',
    delete: 'deny',
    execute: 'deny'
  });
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listFolders();
      setFolders(res.folders);
      setStrictDefaultDeny(res.strictFolderDefaultDeny);
    } catch (err) {
      onError(err);
    } finally {
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => { load(); }, [load]);

  async function submitFolder(confirmRelaxation: boolean) {
    setSaving(true);
    try {
      await api.addFolder({
        path: path.trim(),
        capabilities: caps,
        inherit,
        note: note.trim() || null,
        confirmRelaxation
      });
      setPath('');
      setNote('');
      onInfo('Folder permission rule saved.');
      await load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.code === 'confirmation_required' && !confirmRelaxation) {
        requestConfirm({
          title: 'Confirm Sensitive Folder Permission',
          description: `This rule grants automatic "allow" for one or more sensitive capabilities (write, create, delete, or execute) on "${path.trim()}". Confirm to apply.`,
          confirmLabel: 'Confirm & Save Rule',
          onConfirm: () => submitFolder(true)
        });
      } else {
        onError(err);
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleRevoke(rule: FolderRule) {
    try {
      await api.revokeFolder(rule.id);
      onInfo(`Revoked folder rule for ${rule.path}.`);
      await load();
    } catch (err) {
      onError(err);
    }
  }

  return (
    <section>
      <div className="page-header">
        <div>
          <h2>Folder Permissions</h2>
          <p>Grant or restrict independent read, write, create, delete, execute, and list permissions per folder.</p>
        </div>
        <span className={strictDefaultDeny ? 'badge badge-allow' : 'badge badge-ask'}>
          Default Deny: {strictDefaultDeny ? 'Strict' : 'Fallback'}
        </span>
      </div>

      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault();
          if (path.trim()) submitFolder(false);
        }}
      >
        <h3>Add Folder Rule</h3>
        <div className="grid-2" style={{ marginBottom: 12 }}>
          <label className="field">
            Folder Path
            <input type="text" value={path} onChange={(e) => setPath(e.target.value)} placeholder="e.g. E:\Projects\Workspace" required />
          </label>
          <label className="field">
            Note (optional)
            <input type="text" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why this folder is permitted" />
          </label>
        </div>
        <div className="grid-3" style={{ marginBottom: 12 }}>
          {CAPABILITIES.map((cap) => (
            <label className="field" key={cap}>
              {cap}
              <select
                value={caps[cap]}
                onChange={(e) => setCaps((prev) => ({ ...prev, [cap]: e.target.value as CapabilityDecision }))}
              >
                <option value="allow">allow</option>
                <option value="ask">ask</option>
                <option value="deny">deny</option>
              </select>
            </label>
          ))}
        </div>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <label className="row" style={{ fontSize: 13, cursor: 'pointer' }}>
            <input type="checkbox" checked={inherit} onChange={(e) => setInherit(e.target.checked)} />
            Apply to subfolders (inherit)
          </label>
          <button type="submit" className="btn btn-primary" disabled={saving || !path.trim()}>
            {saving ? 'Saving…' : 'Save Folder Rule'}
          </button>
        </div>
      </form>

      <div className="card">
        <h3>Active Folder Rules</h3>
        {loading ? (
          <div className="empty">Loading folder rules…</div>
        ) : folders.length === 0 ? (
          <div className="empty">No folder rules configured yet.</div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Path</th>
                <th>Capabilities</th>
                <th>Inherit</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {folders.map((rule) => (
                <tr key={rule.id}>
                  <td>
                    <div className="mono">{rule.path}</div>
                    {rule.note && <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{rule.note}</div>}
                  </td>
                  <td>
                    <div className="row" style={{ gap: 5 }}>
                      {CAPABILITIES.map((c) => (
                        <span key={c} className={decisionBadgeClass(rule.capabilities[c])}>
                          {c}: {rule.capabilities[c]}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td>{rule.inherit ? 'Yes' : 'No'}</td>
                  <td>
                    <button type="button" className="btn btn-danger" onClick={() => handleRevoke(rule)}>
                      Revoke
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* 3. Blocked Resources                                                       */
/* -------------------------------------------------------------------------- */
function BlocksView({
  onError,
  onInfo,
  requestConfirm
}: {
  onError: (err: unknown) => void;
  onInfo: (msg: string) => void;
  requestConfirm: (d: ConfirmDialogState) => void;
}) {
  const [blocks, setBlocks] = useState<BlockedResource[]>([]);
  const [loading, setLoading] = useState(true);
  const [kind, setKind] = useState<BlockKind>('path');
  const [pattern, setPattern] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listBlocks();
      setBlocks(res.blocks);
    } catch (err) {
      onError(err);
    } finally {
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => { load(); }, [load]);

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!pattern.trim()) return;
    setSaving(true);
    try {
      await api.addBlock({ kind, pattern: pattern.trim(), reason: reason.trim() || null });
      setPattern('');
      setReason('');
      onInfo('Explicit block added. It overrides all allow rules and grants.');
      await load();
    } catch (err) {
      onError(err);
    } finally {
      setSaving(false);
    }
  }

  function promptRemove(b: BlockedResource) {
    requestConfirm({
      title: 'Confirm Block Removal',
      description: `Removing the ${b.kind} block on "${b.pattern}" relaxes your security policy and may allow clients to access this resource if permitted by other rules.`,
      confirmLabel: 'Remove Block',
      onConfirm: async () => {
        await api.removeBlock(b.id, true);
        onInfo(`Removed ${b.kind} block on ${b.pattern}.`);
        await load();
      }
    });
  }

  return (
    <section>
      <div className="page-header">
        <div>
          <h2>Blocked Resources</h2>
          <p>Explicit blocks always win over folder rules, autonomy profiles, and active grants across all clients.</p>
        </div>
      </div>

      <form className="card" onSubmit={handleAdd}>
        <h3>Add Block</h3>
        <div className="grid-3" style={{ marginBottom: 12 }}>
          <label className="field">
            Resource Kind
            <select value={kind} onChange={(e) => setKind(e.target.value as BlockKind)}>
              {BLOCK_KINDS.map((k) => (
                <option key={k} value={k}>{k}</option>
              ))}
            </select>
          </label>
          <label className="field">
            Pattern
            <input type="text" value={pattern} onChange={(e) => setPattern(e.target.value)} placeholder="e.g. C:\Users\DELL\.ssh or rm -rf" required />
          </label>
          <label className="field">
            Reason (optional)
            <input type="text" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Sensitive credentials" />
          </label>
        </div>
        <button type="submit" className="btn btn-primary" disabled={saving || !pattern.trim()}>
          {saving ? 'Adding…' : 'Add Explicit Block'}
        </button>
      </form>

      <div className="card">
        <h3>Active Blocks</h3>
        {loading ? (
          <div className="empty">Loading blocked resources…</div>
        ) : blocks.length === 0 ? (
          <div className="empty">No custom blocks configured (built-in protected OS/secret locations remain enforced).</div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Kind</th>
                <th>Pattern</th>
                <th>Reason</th>
                <th>Created</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {blocks.map((b) => (
                <tr key={b.id}>
                  <td><span className="badge badge-deny">{b.kind}</span></td>
                  <td className="mono">{b.pattern}</td>
                  <td>{b.reason || '—'}</td>
                  <td className="mono">{formatTime(b.createdAt)}</td>
                  <td>
                    <button type="button" className="btn btn-danger" onClick={() => promptRemove(b)}>
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* 4. Feature Permissions                                                     */
/* -------------------------------------------------------------------------- */
function FeaturesView({
  onError,
  onInfo
}: {
  onError: (err: unknown) => void;
  onInfo: (msg: string) => void;
}) {
  const [features, setFeatures] = useState<Record<string, FeatureState>>({});
  const [loading, setLoading] = useState(true);
  const [busyFeature, setBusyFeature] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listFeatures();
      setFeatures(res.features);
    } catch (err) {
      onError(err);
    } finally {
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => { load(); }, [load]);

  async function handleChange(feature: string, state: FeatureState) {
    setBusyFeature(feature);
    try {
      await api.updateFeature(feature, state);
      setFeatures((prev) => ({ ...prev, [feature]: state }));
      onInfo(`Feature "${feature}" set to ${state}.`);
    } catch (err) {
      onError(err);
    } finally {
      setBusyFeature(null);
    }
  }

  return (
    <section>
      <div className="page-header">
        <div>
          <h2>Feature Permissions</h2>
          <p>Enable, require approval (ask_only), or disable major capability groups across every connected client.</p>
        </div>
      </div>

      <div className="card">
        {loading ? (
          <div className="empty">Loading feature permissions…</div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Feature</th>
                <th>Current State</th>
                <th>Update</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(features).map(([name, state]) => (
                <tr key={name}>
                  <td style={{ fontWeight: 600 }}>{name}</td>
                  <td><span className={decisionBadgeClass(state)}>{state}</span></td>
                  <td>
                    <select
                      aria-label={`State for ${name}`}
                      value={state}
                      disabled={busyFeature === name}
                      onChange={(e) => handleChange(name, e.target.value as FeatureState)}
                    >
                      {FEATURE_STATES.map((s) => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* 5. Autonomy Profiles                                                       */
/* -------------------------------------------------------------------------- */
function AutonomyView({
  onError,
  onInfo,
  requestConfirm
}: {
  onError: (err: unknown) => void;
  onInfo: (msg: string) => void;
  requestConfirm: (d: ConfirmDialogState) => void;
}) {
  const [globalDefault, setGlobalDefault] = useState<AutonomyProfile>('balanced');
  const [overrides, setOverrides] = useState<Record<string, { path: string; profile: AutonomyProfile }>>({});
  const [strictDefaultDeny, setStrictDefaultDeny] = useState(false);
  const [loading, setLoading] = useState(true);

  const [projectPath, setProjectPath] = useState('');
  const [projectProfile, setProjectProfile] = useState<AutonomyProfile>('balanced');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getAutonomy();
      setGlobalDefault(res.autonomy.globalDefault);
      setOverrides(res.autonomy.projectOverrides || {});
      setStrictDefaultDeny(res.strictFolderDefaultDeny);
    } catch (err) {
      onError(err);
    } finally {
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => { load(); }, [load]);

  async function applyAutonomyPatch(
    patch: Parameters<typeof api.updateAutonomy>[0],
    confirmTitle: string,
    confirmDescription: string,
    successMsg: string
  ) {
    try {
      await api.updateAutonomy(patch);
      onInfo(successMsg);
      await load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.code === 'confirmation_required' && !patch.confirmRelaxation) {
        requestConfirm({
          title: confirmTitle,
          description: confirmDescription,
          confirmLabel: 'Confirm Relaxation',
          onConfirm: async () => {
            await api.updateAutonomy({ ...patch, confirmRelaxation: true });
            onInfo(successMsg);
            await load();
          }
        });
      } else {
        onError(err);
      }
    }
  }

  return (
    <section>
      <div className="page-header">
        <div>
          <h2>Autonomy Profiles</h2>
          <p>Control default approval strictness globally and per project. Explicit blocks and disabled features still always apply.</p>
        </div>
      </div>

      {loading ? (
        <div className="card"><div className="empty">Loading autonomy settings…</div></div>
      ) : (
        <>
          <div className="card">
            <h3>Global Autonomy Profile</h3>
            <div className="row" style={{ gap: 12, marginBottom: 12 }}>
              {AUTONOMY_PROFILES.map((p) => (
                <button
                  key={p}
                  type="button"
                  className={`btn ${globalDefault === p ? 'btn-primary' : ''}`}
                  onClick={() =>
                    applyAutonomyPatch(
                      { globalDefault: p },
                      'Confirm Maximum Autonomy',
                      'Switching global autonomy to "maximum" reduces approval prompts for permitted capabilities. Explicit blocks and protected system paths remain enforced.',
                      `Global autonomy profile set to "${p}".`
                    )
                  }
                >
                  {p}
                </button>
              ))}
            </div>
            <p style={{ margin: 0, fontSize: 13, color: 'var(--text-muted)' }}>
              <strong>strict:</strong> prompts for writes/terminal/network even inside allowed folders.{' '}
              <strong>balanced:</strong> respects folder rules and approval prompts.{' '}
              <strong>maximum:</strong> minimal prompting within allowed folders (never overrides blocks).
            </p>
          </div>

          <div className="card">
            <h3>Strict Folder Default-Deny</h3>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span style={{ fontSize: 13.5, color: 'var(--text-muted)' }}>
                When enabled, any path outside an explicit folder rule is denied by default instead of falling back to legacy roots.
              </span>
              <button
                type="button"
                className={`btn ${strictDefaultDeny ? 'btn-danger' : 'btn-primary'}`}
                onClick={() =>
                  applyAutonomyPatch(
                    { strictFolderDefaultDeny: !strictDefaultDeny },
                    'Disable Strict Default-Deny?',
                    'Disabling strict folder default-deny falls back to legacy volume/project authorization for unmatched folders.',
                    `Strict folder default-deny ${!strictDefaultDeny ? 'enabled' : 'disabled'}.`
                  )
                }
              >
                {strictDefaultDeny ? 'Disable Strict Default-Deny' : 'Enable Strict Default-Deny'}
              </button>
            </div>
          </div>

          <form
            className="card"
            onSubmit={(e) => {
              e.preventDefault();
              if (!projectPath.trim()) return;
              applyAutonomyPatch(
                { projectPath: projectPath.trim(), projectProfile },
                'Confirm Project Maximum Autonomy',
                `Setting project "${projectPath.trim()}" to "maximum" autonomy reduces approval prompts inside that project.`,
                `Saved autonomy override for ${projectPath.trim()}.`
              ).then(() => setProjectPath(''));
            }}
          >
            <h3>Per-Project Overrides</h3>
            <div className="grid-2" style={{ marginBottom: 12 }}>
              <label className="field">
                Project Folder Path
                <input type="text" value={projectPath} onChange={(e) => setProjectPath(e.target.value)} placeholder="e.g. E:\Projects\SemanticDesktopBridge" required />
              </label>
              <label className="field">
                Autonomy Profile
                <select value={projectProfile} onChange={(e) => setProjectProfile(e.target.value as AutonomyProfile)}>
                  {AUTONOMY_PROFILES.map((p) => (
                    <option key={p} value={p}>{p}</option>
                  ))}
                </select>
              </label>
            </div>
            <button type="submit" className="btn btn-primary" style={{ marginBottom: 14 }} disabled={!projectPath.trim()}>
              Save Project Override
            </button>

            {Object.keys(overrides).length === 0 ? (
              <div className="empty">No per-project overrides configured.</div>
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th>Project Path</th>
                    <th>Profile</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(overrides).map(([key, item]) => (
                    <tr key={key}>
                      <td className="mono">{item.path}</td>
                      <td><span className="badge badge-neutral">{item.profile}</span></td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-danger"
                          onClick={() =>
                            applyAutonomyPatch(
                              { projectPath: item.path, projectProfile: null },
                              'Remove Project Override',
                              `Remove override for ${item.path}?`,
                              `Removed autonomy override for ${item.path}.`
                            )
                          }
                        >
                          Remove
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </form>
        </>
      )}
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* 6. Active Grants & Connected Clients                                       */
/* -------------------------------------------------------------------------- */
function GrantsClientsView({
  onError,
  onInfo,
  requestConfirm
}: {
  onError: (err: unknown) => void;
  onInfo: (msg: string) => void;
  requestConfirm: (d: ConfirmDialogState) => void;
}) {
  const [grants, setGrants] = useState<GrantRecord[]>([]);
  const [wsGrants, setWsGrants] = useState<WorkspaceGrantRecord[]>([]);
  const [wsLoadState, setWsLoadState] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const wsRequestInFlight = useRef(false);
  const [wsBusy, setWsBusy] = useState(false);
  const [clients, setClients] = useState<ClientRecord[]>([]);
  const [repos, setRepos] = useState<DiscoveredRepoRecord[]>([]);
  const [repoSearchQuery, setRepoSearchQuery] = useState('');
  const [repoPathInput, setRepoPathInput] = useState('');
  const [repoSearchMatches, setRepoSearchMatches] = useState<RepoSearchMatch[]>([]);
  const [repoSearchBusy, setRepoSearchBusy] = useState(false);
  const [repoSearchTruncated, setRepoSearchTruncated] = useState(false);
  const [repoSearchPerformed, setRepoSearchPerformed] = useState(false);
  const [repoSearchCancelled, setRepoSearchCancelled] = useState(false);
  const [repoBrowserOpen, setRepoBrowserOpen] = useState(false);
  const [repoBrowsePath, setRepoBrowsePath] = useState<string | null>(null);
  const [repoBrowseParentPath, setRepoBrowseParentPath] = useState<string | null>(null);
  const [repoBrowseEntries, setRepoBrowseEntries] = useState<RepoBrowseEntry[]>([]);
  const [repoBrowseBusy, setRepoBrowseBusy] = useState(false);
  const [repoBrowseTruncated, setRepoBrowseTruncated] = useState(false);
  const [repoBrowseError, setRepoBrowseError] = useState<string | null>(null);
  const [repoSelectBusyPath, setRepoSelectBusyPath] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<ProfileDefinition[]>([]);
  const [capMeta, setCapMeta] = useState<Record<string, CapabilityMeta>>({});
  const [httpDevWritesEnabled, setHttpDevWritesEnabled] = useState<boolean>(false);
  const [globalEpoch, setGlobalEpoch] = useState<number>(0);
  const [loading, setLoading] = useState(true);

  const [selectedClientId, setSelectedClientId] = useState('');
  const [selectedRepoId, setSelectedRepoId] = useState('');
  const [repoDetail, setRepoDetail] = useState<RepoDetailRecord | null>(null);
  const [selectedProfile, setSelectedProfile] = useState<'read-only' | 'development' | 'custom'>('development');
  const [customCaps, setCustomCaps] = useState<Set<string>>(new Set());
  const [grantLifetime, setGrantLifetime] = useState<'temporary' | 'persistent'>('persistent');
  const [ttlHours, setTtlHours] = useState(4);
  const [preview, setPreview] = useState<GrantPreviewResult | null>(null);
  const [previewPayload, setPreviewPayload] = useState<Record<string, unknown> | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [approvalPhase, setApprovalPhase] = useState<'idle' | 'consent' | 'issuing'>('idle');
  const [approvalMessage, setApprovalMessage] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);
  const approveBusy = approvalPhase !== 'idle';
  const [formHint, setFormHint] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [gRes, cRes, rRes, pRes] = await Promise.all([
        api.listGrants(),
        api.listClients(),
        api.listRepos(),
        api.listProfiles()
      ]);
      setGrants(gRes.grants);
      setGlobalEpoch(gRes.globalEpoch);
      setHttpDevWritesEnabled(Boolean(gRes.httpDevWritesEnabled ?? rRes.httpDevWritesEnabled));
      setClients(cRes.clients);
      setRepos(rRes.repos);
      setProfiles(pRes.profiles);
      setCapMeta(pRes.capabilities);
      const activeClients = cRes.clients.filter(c => !c.revokedAt);
      setSelectedClientId(prev => {
        if (prev && activeClients.some(c => c.clientId === prev)) return prev;
        const gpt = activeClients.find(c => c.clientId === 'chatgpt-tunnel');
        return gpt ? gpt.clientId : (activeClients[0]?.clientId || '');
      });
      setSelectedRepoId(prev => (prev && rRes.repos.some(r => r.id === prev) ? prev : (rRes.repos[0]?.id || '')));
    } catch (err) {
      onError(err);
    } finally {
      setLoading(false);
    }
  }, [onError]);

  const loadWsGrants = useCallback(async () => {
    if (wsRequestInFlight.current) return;
    wsRequestInFlight.current = true;
    try {
      const r = await api.listWorkspaceGrants();
      setWsGrants(r.grants);
      setWsLoadState('ready');
    } catch {
      setWsLoadState('unavailable');
    } finally {
      wsRequestInFlight.current = false;
    }
  }, []);

  useEffect(() => {
    void load();
    void loadWsGrants();
  }, [load, loadWsGrants]);

  useEffect(() => {
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') void loadWsGrants();
    };
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') void loadWsGrants();
    }, 15_000);
    window.addEventListener('focus', refreshWhenVisible);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', refreshWhenVisible);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [loadWsGrants]);

  const grantGroups = groupGrants(grants);

  const grantTable = (rows: GrantRecord[], showAction: boolean) => (
    <table className="table">
      <thead>
        <tr>
          <th>Capability</th>
          <th>Status</th>
          <th>Client</th>
          <th>Scope</th>
          <th>Lifetime</th>
          {showAction ? <th>Action</th> : null}
        </tr>
      </thead>
      <tbody>
        {rows.map((g) => (
          <tr key={g.grantId}>
            <td className="mono">{g.capability}</td>
            <td>
              <span className={g.status === 'ACTIVE' ? 'badge badge-allow' : g.status === 'EXPIRED' ? 'badge badge-ask' : 'badge badge-neutral'}>
                {g.status === 'REVOKED' ? 'Revoked' : (g.status || 'UNKNOWN').replaceAll('_', ' ')}
              </span>
            </td>
            <td className="mono">{g.clientId}</td>
            <td><span className="badge badge-neutral">{g.scope ?? '—'}</span></td>
            <td className="mono">{lifetimeLabel(g.expiresAt, formatTime)}</td>
            {showAction ? (
              <td>
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={g.status === 'REVOKED'}
                  onClick={async () => {
                    try {
                      await api.revokeGrant(g.grantId);
                      onInfo(`Revoked grant ${g.grantId}.`);
                      await load();
                    } catch (err) {
                      onError(err);
                    }
                  }}
                >
                  Revoke
                </button>
              </td>
            ) : null}
          </tr>
        ))}
      </tbody>
    </table>
  );

  async function searchRepositories(event: React.FormEvent) {
    event.preventDefault();
    const query = repoSearchQuery.trim();
    if (query.length < 2) {
      onInfo('Enter at least 2 characters to search local folders.');
      return;
    }
    setRepoSearchBusy(true);
    setRepoSearchMatches([]);
    setRepoSearchTruncated(false);
    setRepoSearchPerformed(true);
    setRepoSearchCancelled(false);
    try {
      const result = await api.findRepos(query);
      setRepoSearchMatches(result.matches);
      setRepoSearchTruncated(result.truncated);
      setRepoSearchCancelled(result.cancelled);
    } catch (err) {
      setRepoSearchPerformed(false);
      onError(err);
    } finally {
      setRepoSearchBusy(false);
    }
  }

  async function selectRepositoryPath(repoPath: string) {
    if (repoSelectBusyPath) return;
    setRepoSelectBusyPath(repoPath);
    try {
      const result = await api.selectRepo(repoPath);
      await load();
      setSelectedRepoId(result.repo.id);
      setRepoSearchMatches([]);
      setRepoSearchTruncated(false);
      setRepoSearchPerformed(false);
      setRepoSearchCancelled(false);
      setRepoSearchQuery('');
      setRepoPathInput('');
      setRepoBrowserOpen(false);
      invalidatePreview();
      const persistenceNote = result.persistence === 'GATEWAY_PROCESS_ONLY' ? 'for this Maple session' : 'from the configured repository list';
      onInfo(`Verified ${result.repo.name} and added it ${persistenceNote}. No permissions were granted.`);
    } catch (err) {
      onError(err);
    } finally {
      setRepoSelectBusyPath(null);
    }
  }

  async function selectRepository(match: RepoSearchMatch) {
    await selectRepositoryPath(match.path);
  }

  async function pickRepositoryFolder() {
    if (repoSelectBusyPath) return;
    setRepoBrowseBusy(true);
    setRepoBrowseError(null);
    try {
      const result = await api.pickRepoFolder();
      if (result.cancelled || !result.repo) return;
      await load();
      setSelectedRepoId(result.repo.id);
      setRepoSearchMatches([]);
      setRepoSearchTruncated(false);
      setRepoSearchPerformed(false);
      setRepoSearchCancelled(false);
      setRepoSearchQuery('');
      setRepoPathInput('');
      setRepoBrowserOpen(false);
      invalidatePreview();
      const persistenceNote = result.persistence === 'GATEWAY_PROCESS_ONLY' ? 'for this Maple session' : 'from the configured repository list';
      const repoName = result.repo.path.split(/[\\/]/).filter(Boolean).pop() || 'repository';
      onInfo(`Verified ${repoName} and added it ${persistenceNote}. No permissions were granted.`);
    } catch (err) {
      onError(err);
    } finally {
      setRepoBrowseBusy(false);
    }
  }

  async function browseRepositoryFolders(folderPath?: string) {
    setRepoBrowseBusy(true);
    setRepoBrowseError(null);
    try {
      const result = await api.browseRepoFolders(folderPath);
      setRepoBrowsePath(result.currentPath);
      setRepoBrowseParentPath(result.parentPath);
      setRepoBrowseEntries(result.entries);
      setRepoBrowseTruncated(result.truncated);
      setRepoBrowserOpen(true);
    } catch (err) {
      setRepoBrowseError(err instanceof Error ? err.message : 'Unable to browse this folder.');
      setRepoBrowseEntries([]);
    } finally {
      setRepoBrowseBusy(false);
    }
  }

  async function verifyRepositoryPath(event: React.FormEvent) {
    event.preventDefault();
    const repoPath = repoPathInput.trim();
    if (!repoPath || repoPath.length > 500) {
      onInfo('Paste a valid repository folder path (maximum 500 characters).');
      return;
    }
    await selectRepositoryPath(repoPath);
  }

  useEffect(() => {
    let cancelled = false;
    setPreview(null);
    setPreviewPayload(null);
    setFormHint(null);
    setRepoDetail(null);
    if (!selectedRepoId) {
      setRepoDetail(null);
      return;
    }
    api.inspectRepo(selectedRepoId).then(res => {
      if (cancelled) return;
      setRepoDetail(res.repo);
    }).catch(() => {
      if (!cancelled) setRepoDetail(null);
    });
    return () => { cancelled = true; };
  }, [selectedRepoId]);

  function invalidatePreview() {
    setPreview(null);
    setPreviewPayload(null);
    setFormHint(null);
    setApprovalMessage(null);
  }

  function effectiveCapabilities(): string[] {
    const profile = profiles.find(p => p.id === selectedProfile);
    if (!profile) return [];
    if (profile.custom) return [...customCaps];
    return [...profile.grantCapabilities];
  }

  function buildPreviewPayload(): Record<string, unknown> | null {
    if (!selectedClientId || !selectedRepoId) {
      setFormHint('Select a client and a repository first.');
      return null;
    }
    const caps = effectiveCapabilities();
    if (!repoDetail?.head) {
      setFormHint('The repository revision is unavailable. Refresh repository details before previewing a grant.');
      return null;
    }
    if (caps.length > 0 && repoDetail?.protectedBranch) {
      setFormHint('This repository is on a protected/detached branch. Switch to a feature/fix branch before granting.');
      return null;
    }
    const payload: Record<string, unknown> = {
      clientId: selectedClientId,
      repoId: selectedRepoId,
      profile: selectedProfile,
      lifetime: grantLifetime,
      ttlMs: grantLifetime === 'temporary' ? ttlHours * 60 * 60 * 1000 : null,
      expectedBranch: repoDetail.branch,
      expectedHead: repoDetail.head
    };
    if (selectedProfile === 'custom') {
      if (customCaps.size === 0) {
        setFormHint('Select at least one capability for the Custom profile.');
        return null;
      }
      payload.capabilities = [...customCaps];
    }

    return payload;
  }

  async function handlePreview() {
    const payload = buildPreviewPayload();
    if (!payload) return;
    invalidatePreview();
    setPreviewBusy(true);
    setFormHint(null);
    try {
      const res = await api.previewGrants(payload as Parameters<typeof api.previewGrants>[0]);
      setPreview(res);
      setPreviewPayload({ ...payload, expectedBranch: res.branch, expectedCanonicalPath: res.canonicalPath, expectedPreviewFingerprint: res.previewFingerprint });
    } catch (err) {
      if (err instanceof ApiError && err.reason) {
        setFormHint(`${err.reason}`);
      }
      setApprovalMessage({
        kind: 'error',
        text: err instanceof ApiError && err.guidance
          ? `${err.code}: ${err.guidance}`
          : err instanceof ApiError
            ? `${err.code}${err.reason ? ` (${err.reason})` : ''}`
            : 'Preview failed.'
      });
      onError(err);
    } finally {
      setPreviewBusy(false);
    }
  }

  // Central-policy DENY and an unavailable grant store are hard blockers: owner consent
  // can never clear them, so the UI must not offer an approval action for them.
  const HARD_BLOCKERS = new Set(['central_policy_denied', 'grant_store_unavailable']);

  function hardBlockersOf(p: GrantPreviewResult | null): Array<{ code: string; capability?: string; reason?: string }> {
    if (!p) return [];
    const fromPreview = (p.blockers || []).filter(b => HARD_BLOCKERS.has(b.code));
    const fromPolicy = (p.drafts || [])
      .filter(d => d.policy?.decision === 'DENY')
      .map(d => ({ code: 'central_policy_denied', capability: d.capability, reason: d.policy?.reason || undefined }));
    return [...fromPreview, ...fromPolicy];
  }

  function describeApprovalFailure(err: unknown): string {
    if (!(err instanceof ApiError)) {
      return 'The gateway did not confirm this approval. Refresh the status before retrying.';
    }
    switch (err.code) {
      case 'owner_declined':
        return 'You declined the local Maple approval dialog. No grant was issued.';
      case 'owner_dialog_unavailable':
        return 'The local Maple approval dialog could not be displayed. No grant was issued — retry from an interactive Windows session.';
      case 'owner_approval_timeout':
        return 'The local Maple approval dialog timed out. No grant was issued.';
      case 'owner_approval_unavailable':
        return 'The local owner-approval mechanism was unavailable. No grant was issued.';
      case 'reusable_consent_refused':
        return 'Only one-time local consent is accepted for grant issuance. No grant was issued.';
      case 'grant_approval_in_progress':
        return 'Another approval for this exact preview is already in progress. Wait for it to finish, then refresh.';
      case 'grant_preview_stale':
        return 'The repository, branch, policy or grant-store state changed during approval. Create a fresh preview, then approve again.';
      case 'grant_preview_not_ready':
        return err.blockers?.length
          ? `A hard policy blocker prevents issuance: ${err.blockers.map(b => `${b.capability ? `${b.capability}: ` : ''}${b.code.replaceAll('_', ' ')}`).join(', ')}.`
          : 'A hard policy blocker prevents issuance.';
      default:
        return err.reason || err.code || 'The approval request failed.';
    }
  }

  function promptApprove() {
    if (!preview || !previewPayload || approveBusy) return;
    const hard = hardBlockersOf(preview);
    if (hard.length > 0) {
      setApprovalMessage({
        kind: 'error',
        text: `Approval cannot clear these blockers: ${hard.map(b => `${b.capability ? `${b.capability}: ` : ''}${b.code.replaceAll('_', ' ')}`).join(', ')}. Resolve them in policy, then create a fresh preview.`
      });
      return;
    }
    if (preview.drafts.length === 0) {
      setApprovalMessage({
        kind: 'info',
        text: preview.warnings?.[0] || 'No development grant is required for this selection. Read-only access is already available.'
      });
      return;
    }
    const needsConsent = preview.drafts.some(d => d.policy?.requiresApproval === true);
    const capsText = preview.drafts.map(d => d.capability).join(', ');
    requestConfirm({
      title: needsConsent ? 'Approve Development Grant (Local Consent)' : 'Approve Development Grant',
      description: `Authorize ${preview.clientId} on ${preview.canonicalPath} (${preview.branch}) for ${capsText}. ` +
        `${preview.lifetime === 'persistent' ? 'This grant remains active until you revoke it.' : `Expires in ${Math.round((preview.ttlMs || 0) / 3600000)}h.`} ` +
        `It remains limited to the selected client, repository, branch and capabilities. Git staging remains disabled unless separately selected.` +
        (needsConsent
          ? ' Current policy requires per-action approval, so Maple will also show a local Windows confirmation dialog. You must approve it there; this window alone does not authorize the grant.'
          : ''),
      confirmLabel: 'Approve Grant',
      onConfirm: async () => {
        setApprovalMessage(null);
        setApprovalPhase(needsConsent ? 'consent' : 'issuing');
        try {
          const res = await api.createGrantBatch(previewPayload as Parameters<typeof api.createGrantBatch>[0]);
          if (!res.grants.length) {
            setApprovalMessage({ kind: 'info', text: 'The gateway reported that no grant was required for this selection.' });
            setPreview(null);
            setPreviewPayload(null);
            await load();
            return;
          }
          setApprovalMessage({
            kind: 'info',
            text: `Authorized ${preview.clientId} on ${preview.repoId} for ${res.grants.map(g => g.capability).join(', ')} ` +
              `(${preview.lifetime === 'persistent' ? 'until revoked' : `${Math.round((preview.ttlMs || 0) / 3600000)}h`})` +
              `${res.refreshed ? ' — existing identical grant was refreshed' : ''}` +
              `${res.approvals?.localOwnerConsent ? ' · granted after local owner consent' : ''}.`
          });
          setPreview(null);
          setPreviewPayload(null);
          await load();
        } catch (err) {
          // Never show grants the gateway did not confirm: drop the preview so the
          // operator must re-preview before retrying.
          setPreview(null);
          setPreviewPayload(null);
          setApprovalMessage({ kind: 'error', text: describeApprovalFailure(err) });
          if (err instanceof ApiError && err.code === 'grant_preview_not_ready' && err.blockers.length) {
            setFormHint(describeApprovalFailure(err));
          }
        } finally {
          setApprovalPhase('idle');
        }
      }
    });
  }

  function toggleCustomCap(cap: string) {
    invalidatePreview();
    setCustomCaps(prev => {
      const next = new Set(prev);
      if (next.has(cap)) next.delete(cap); else next.add(cap);
      return next;
    });
  }

  function promptRevokeAll() {
    requestConfirm({
      title: 'Revoke All Active Grants?',
      description: 'This increments the global grant epoch and immediately invalidates every active grant across all connected clients.',
      confirmLabel: 'Revoke All Grants',
      onConfirm: async () => {
        await api.revokeAllGrants();
        onInfo('All active grants revoked.');
        await load();
      }
    });
  }

  function promptRevokeClient(client: ClientRecord) {
    requestConfirm({
      title: `Revoke Client "${client.clientId}"?`,
      description: `Revoking "${client.clientId}" increments its client generation and invalidates its active OAuth tokens and grants.`,
      confirmLabel: 'Revoke Client',
      onConfirm: async () => {
        const res = await api.revokeClient(client.clientId);
        onInfo(`Revoked client ${res.clientId} (generation ${res.generation}, ${res.revokedGrants} grants invalidated).`);
        await load();
      }
    });
  }

  const caps = effectiveCapabilities();
  const needsTests = caps.includes('tests.run');
  const profileName = profiles.find(p => p.id === selectedProfile)?.name || selectedProfile;

  return (
    <section>
      <div className="page-header">
        <div>
          <h2>Active Grants &amp; Connected Clients</h2>
          <p>Inspect and revoke live capability grants and client credentials. Global epoch: <span className="mono">{globalEpoch}</span></p>
        </div>
        <button type="button" className="btn btn-danger" onClick={promptRevokeAll} disabled={loading}>
          Revoke All Grants
        </button>
      </div>

      <div className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
          <h3 style={{ margin: 0 }}>Repository development access</h3>
          <span className={httpDevWritesEnabled ? 'badge badge-allow' : 'badge badge-ask'}>
            {httpDevWritesEnabled ? 'HTTP dev writes: ENABLED' : 'HTTP dev writes: READ-ONLY'}
          </span>
        </div>
        {!httpDevWritesEnabled && (
          <div className="banner banner-info" style={{ marginBottom: 12 }}>
            HTTP development writes are disabled. Restart Maple with{' '}
            <span className="mono">-EnableHttpDevWrites</span>.
          </div>
        )}
        {formHint && (
          <div className="banner banner-error" role="alert" style={{ marginBottom: 12 }}>
            {formHint}
          </div>
        )}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12, marginBottom: 12 }}>
          <label className="field">
            Active Client
            <select value={selectedClientId} onChange={(e) => { setSelectedClientId(e.target.value); invalidatePreview(); }} disabled={previewBusy}>
              {clients.filter(c => !c.revokedAt).map((c) => (
                <option key={c.clientId} value={c.clientId}>
                  {c.clientId} ({c.name})
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Repository
            <select value={selectedRepoId} onChange={(e) => { setSelectedRepoId(e.target.value); invalidatePreview(); }} disabled={previewBusy}>
              {repos.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.id} — {r.path}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Grant lifetime
            <select value={grantLifetime} onChange={(e) => { setGrantLifetime(e.target.value as 'temporary' | 'persistent'); invalidatePreview(); }} disabled={previewBusy}>
              <option value="temporary">Temporary</option>
              <option value="persistent">Until revoked</option>
            </select>
          </label>
          {grantLifetime === 'temporary' && (
            <label className="field">
              Duration
              <select value={ttlHours} onChange={(e) => { setTtlHours(Number(e.target.value)); invalidatePreview(); }} disabled={previewBusy}>
                <option value={1}>1 hour</option>
                <option value={4}>4 hours (recommended)</option>
                <option value={8}>8 hours</option>
              </select>
            </label>
          )}
        </div>
        <p className="muted" style={{ fontSize: 12.5, margin: '-4px 0 12px' }}>
          “Until revoked” applies only to this client, repository, branch and approved capabilities. It does not grant access to other projects.
        </p>
        <form onSubmit={searchRepositories} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: 10, alignItems: 'end', marginBottom: 12 }}>
          <label className="field">
            Search local repositories
            <input
              type="text"
              value={repoSearchQuery}
              maxLength={80}
              placeholder="Search by project or folder name"
              onChange={(event) => { setRepoSearchQuery(event.target.value); setRepoSearchMatches([]); setRepoSearchTruncated(false); setRepoSearchPerformed(false); setRepoSearchCancelled(false); }}
              disabled={repoSearchBusy || repoSelectBusyPath !== null}
            />
            <span className="muted" style={{ fontSize: 11.5 }}>Searches Maple’s configured scan roots and safety exclusions.</span>
          </label>
          <button type="submit" className="btn" disabled={repoSearchBusy || repoSelectBusyPath !== null || repoSearchQuery.trim().length < 2}>
            {repoSearchBusy ? 'Searching…' : 'Search'}
          </button>
        </form>
        <div style={{ marginBottom: 12 }}>
          <button
            type="button"
            className="btn"
            disabled={repoBrowseBusy || repoSearchBusy || repoSelectBusyPath !== null}
            onClick={() => void pickRepositoryFolder()}
          >
            {repoBrowseBusy ? 'Opening folder picker…' : 'Choose folder…'}
          </button>
          <p className="muted" style={{ fontSize: 11.5, margin: '6px 0 0' }}>
            Opens the Windows folder picker. Maple verifies the selected Git repository; this does not grant permissions.
          </p>
          {repoBrowserOpen && (
            <div className="card" style={{ marginTop: 10, padding: 14 }}>
              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                <strong style={{ fontSize: 13 }}>Choose a repository folder</strong>
                <div className="row" style={{ gap: 6 }}>
                  {repoBrowseParentPath && (
                    <button type="button" className="btn" disabled={repoBrowseBusy} onClick={() => void browseRepositoryFolders(repoBrowseParentPath)}>
                      Up one level
                    </button>
                  )}
                  {repoBrowsePath && (
                    <button type="button" className="btn" disabled={repoBrowseBusy} onClick={() => void browseRepositoryFolders()}>
                      Scan roots
                    </button>
                  )}
                </div>
              </div>
              {repoBrowsePath && <div className="mono muted" style={{ fontSize: 11.5, overflowWrap: 'anywhere', marginBottom: 8 }}>{repoBrowsePath}</div>}
              <p className="muted" style={{ fontSize: 11.5, margin: '0 0 8px' }}>
                Only configured scan roots and safe subfolders are shown. Selecting a Git repository verifies its identity; it does not grant permissions.
              </p>
              {repoBrowseError && <div className="banner banner-error" role="alert">{repoBrowseError}</div>}
              {repoBrowseBusy ? (
                <div className="muted" role="status" style={{ padding: 12 }}>Loading folders…</div>
              ) : repoBrowseEntries.length === 0 ? (
                <div className="muted" role="status" style={{ padding: 12 }}>No accessible folders at this location.</div>
              ) : (
                <div>
                  {repoBrowseEntries.map(entry => (
                    <div key={entry.path} className="row" style={{ justifyContent: 'space-between', gap: 10, padding: '8px 0', borderTop: '1px solid var(--border)' }}>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <strong style={{ fontSize: 12.5 }}>{entry.name}</strong>
                        <div className="mono muted" style={{ fontSize: 11, overflowWrap: 'anywhere' }}>{entry.path}</div>
                        {entry.isGitRepository && <span className="badge badge-allow">Git repository</span>}
                      </div>
                      <div className="row" style={{ gap: 6, flexShrink: 0 }}>
                        <button type="button" className="btn" disabled={repoBrowseBusy || repoSelectBusyPath !== null} onClick={() => void browseRepositoryFolders(entry.path)}>
                          Open
                        </button>
                        {entry.isGitRepository && (
                          <button type="button" className="btn" disabled={repoSelectBusyPath !== null} onClick={() => void selectRepositoryPath(entry.path)}>
                            {repoSelectBusyPath === entry.path ? 'Verifying…' : 'Verify & select'}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {repoBrowseTruncated && <div className="banner banner-info" role="status" style={{ marginTop: 8 }}>This folder has more than 100 eligible subfolders. Open a narrower folder to continue.</div>}
            </div>
          )}
        </div>
        {repoSearchMatches.length > 0 && (
          <div className="card" style={{ marginBottom: 12, padding: 14 }}>
            <h4 style={{ margin: '0 0 10px', fontSize: 13 }}>Matching repositories</h4>
            {repoSearchMatches.map((match) => (
              <div key={match.id} className="row" style={{ justifyContent: 'space-between', gap: 12, padding: '8px 0', borderTop: '1px solid var(--border)' }}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <strong style={{ fontSize: 13 }}>{match.name}</strong>
                  <div className="mono muted">{match.path}</div>
                </div>
                <button
                  type="button"
                  className="btn"
                  disabled={repoSelectBusyPath !== null}
                  onClick={() => void selectRepository(match)}
                >
                  {repoSelectBusyPath === match.path ? 'Verifying…' : 'Verify & select'}
                </button>
              </div>
            ))}
          </div>
        )}
        {repoSearchPerformed && !repoSearchBusy && repoSearchMatches.length === 0 && !repoSearchTruncated && !repoSearchCancelled && (
          <div className="banner banner-info" role="status" style={{ marginBottom: 12 }}>
            No repositories matched “{repoSearchQuery.trim()}”. Try a shorter name or verify the exact folder path below.
          </div>
        )}
        {repoSearchCancelled && (
          <div className="banner banner-info" role="status" style={{ marginBottom: 12 }}>
            Search was interrupted before completion. Refine the query and try again.
          </div>
        )}
        {repoSearchTruncated && (
          <div className="banner banner-info" role="status" style={{ marginBottom: 12 }}>
            Search reached its safety limit{repoSearchMatches.length ? ` after finding ${repoSearchMatches.length} matches` : ''}. Refine the query to continue; finding a repository never grants permissions.
          </div>
        )}

        <form onSubmit={verifyRepositoryPath} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: 10, alignItems: 'end', marginBottom: 12 }}>
          <label className="field">
            Or verify an exact folder path
            <input
              type="text"
              value={repoPathInput}
              maxLength={500}
              placeholder="E:\\Projects\\MyRepository"
              onChange={(event) => setRepoPathInput(event.target.value)}
              disabled={repoSelectBusyPath !== null}
            />
            <span className="muted" style={{ fontSize: 11.5 }}>Use this if search does not find the folder. Maple verifies the Git root and path policy; this does not grant permissions.</span>
          </label>
          <button type="submit" className="btn" disabled={repoSelectBusyPath !== null || repoPathInput.trim().length === 0}>
            Verify path
          </button>
        </form>

        {repoDetail && (
          <div style={{ fontSize: 13, marginBottom: 12 }}>
            Verified path: <span className="mono">{repoDetail.path}</span><br />
            Branch: <span className="mono">{repoDetail.branch || '(detached/unknown)'}</span>{' '}
            {repoDetail.protectedBranch ? (
              <span className="badge badge-deny">Protected/detached branch — switch to a feature/fix branch before granting</span>
            ) : (
              <span className="badge badge-allow">Eligible for development grant</span>
            )}
            {repoDetail.discoveryComplete === false && (
              <div className="banner banner-info" role="status" style={{ marginTop: 8 }}>
                Repository scan was incomplete. Package and test counts below are a lower bound,
                not a complete list — grant preview may refuse to authorize test targets.
              </div>
            )}
            {repoDetail.packageScripts && repoDetail.packageScripts.length > 0 && (
              <div className="mono" style={{ marginTop: 4 }}>
                Discovered packages: {repoDetail.packageScripts.map(p => p.cwd).join(', ')}
              </div>
            )}
            {repoDetail.nodeTests && repoDetail.nodeTests.length > 0 && (
              <div className="mono" style={{ marginTop: 2 }}>
                Discovered test files: {repoDetail.nodeTests.length}
              </div>
            )}
            {repoDetail.discoveryComplete !== false &&
              (!repoDetail.packageScripts || repoDetail.packageScripts.length === 0) &&
              (!repoDetail.nodeTests || repoDetail.nodeTests.length === 0) && (
                <div className="mono" style={{ marginTop: 4, color: 'var(--text-muted)' }}>
                  No test targets or package scripts were found in this repository.
                </div>
              )}
          </div>
        )}

        <div style={{ marginBottom: 12 }}>
          <div style={{ fontWeight: 600, marginBottom: 6 }}>Authorization profile</div>
          {profiles.map((p) => (
            <label key={p.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, marginBottom: 6, cursor: 'pointer' }}>
              <input
                type="radio"
                name="grant-profile"
                checked={selectedProfile === p.id}
                disabled={previewBusy}
                onChange={() => { setSelectedProfile(p.id as 'read-only' | 'development' | 'custom'); invalidatePreview(); }}
                style={{ marginTop: 3 }}
              />
              <span>
                <span style={{ fontWeight: 600 }}>{p.name}</span>
                <span style={{ display: 'block', fontSize: 12.5, color: 'var(--text-muted)' }}>{p.description}</span>
              </span>
            </label>
          ))}
          {selectedProfile === 'custom' && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, marginTop: 6 }}>
              {profiles.find(p => p.id === 'custom')?.grantCapabilities.map((cap) => (
                <label key={cap} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <input type="checkbox" checked={customCaps.has(cap)} disabled={previewBusy} onChange={() => toggleCustomCap(cap)} />
                  <span className="mono">{capMeta[cap]?.label || cap}</span>
                </label>
              ))}
            </div>
          )}
        </div>

        {needsTests && selectedProfile !== 'read-only' && (
          <div style={{ borderTop: '1px solid var(--border, #ddd)', paddingTop: 12, marginBottom: 12 }}>
            <div style={{ fontWeight: 600, marginBottom: 6 }}>Automatic repository test coverage</div>
            <p className="muted" style={{ fontSize: 12, margin: 0 }}>
              No file or package selection needed. Maple automatically discovers supported <span className="mono">*.test.cjs</span>, <span className="mono">*.test.mjs</span> and <span className="mono">*.test.js</span> files and allowlisted package test scripts (<span className="mono">test</span>, <span className="mono">test:unit</span>, <span className="mono">test:ci</span>) across this repository, then pins their exact execution recipes in one repository grant. Test commands run with your Windows account privileges; this is not an OS or dependency sandbox.
            </p>
            {repoDetail && (
              <div className="muted" style={{ fontSize: 12, marginTop: 7 }}>
                Discovered: {repoDetail.nodeTests.length} test files · {repoDetail.packageScripts.reduce((total, pkg) => total + pkg.availableScripts.filter(script => ['test', 'test:unit', 'test:ci'].includes(script)).length, 0)} package test scripts
              </div>
            )}
          </div>
        )}

        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <button type="button" className="btn" onClick={handlePreview} disabled={previewBusy || loading || !selectedClientId || !selectedRepoId || (effectiveCapabilities().length > 0 && Boolean(repoDetail?.protectedBranch))}>
            {previewBusy ? 'Preparing preview…' : 'Preview exact permissions'}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={promptApprove}
            disabled={!preview || approveBusy || preview.drafts.length === 0 || hardBlockersOf(preview).length > 0}
          >
            {approvalPhase === 'consent'
              ? 'Waiting for local approval…'
              : approvalPhase === 'issuing'
                ? 'Issuing grant…'
                : 'Approve Grant'}
          </button>
          {preview && preview.drafts.some(d => d.policy?.requiresApproval === true) && hardBlockersOf(preview).length === 0 && (
            <span className="muted" style={{ fontSize: 12 }}>
              Central policy requires per-action approval — a local Windows consent dialog will open.
            </span>
          )}
        </div>
        {preview && hardBlockersOf(preview).length > 0 && (
          <div className="banner banner-error" role="status" style={{ marginTop: 10, marginBottom: 0 }}>
            Approval is unavailable because of hard policy blockers:{' '}
            {hardBlockersOf(preview).map(b => `${b.capability ? `${b.capability}: ` : ''}${b.code.replaceAll('_', ' ')}${b.reason ? ` (${b.reason})` : ''}`).join('; ')}.
            Owner consent cannot override these. Resolve the policy or store condition, then create a fresh preview.
          </div>
        )}
        {preview?.ready && preview.drafts.length === 0 && (
          <div className="banner banner-info" role="status" style={{ marginTop: 10, marginBottom: 0 }}>
            No grant is needed for this selection. Read-only repository access is already available.
          </div>
        )}
        {approvalMessage && (
          <div
            className={approvalMessage.kind === 'error' ? 'banner banner-error' : 'banner banner-info'}
            role="status"
            style={{ marginTop: 10, marginBottom: 0 }}
          >
            {approvalMessage.text}
          </div>
        )}

        {preview && (
          <div className="card" style={{ marginTop: 14, marginBottom: 0 }}>
            <h3 style={{ marginTop: 0 }}>Grant preview — {profileName}</h3>
            <div style={{ fontSize: 13, marginBottom: 8 }}>
              Client: <span className="mono">{preview.clientId}</span> · Repo: <span className="mono">{preview.canonicalPath}</span> · Branch: <span className="mono">{preview.branch}</span> · HEAD: <span className="mono">{preview.head.slice(0, 12)}</span> · Lifetime: {preview.lifetime === 'persistent' ? 'Until revoked' : `${Math.round((preview.ttlMs || 0) / 3600000)}h`}
            </div>
            {preview.warnings.map((w, i) => (
              <div key={i} className="banner banner-info" style={{ marginBottom: 8 }}>{w}</div>
            ))}
            {preview.blockers.map((b, i) => (
              <div key={`${b.code}-${i}`} className="banner banner-danger" style={{ marginBottom: 8 }}>
                {b.capability ? `${b.capability}: ` : ''}{b.code.replaceAll('_', ' ')}{b.reason ? ` (${b.reason})` : ''}
              </div>
            ))}
            <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
              Grant store: {preview.grantStore.status} · Policy decisions are checked again when actions execute.
            </div>
            {preview.drafts.length === 0 ? (
              <div className="empty">No development grant required for this profile.</div>
            ) : (
              <table className="table">
                <thead>
                  <tr><th>Capability</th><th>Details</th></tr>
                </thead>
                <tbody>
                  {preview.drafts.map((d) => (
                    <tr key={d.capability}>
                      <td><span className="mono">{capMeta[d.capability]?.label || d.capability}</span></td>
                      <td style={{ fontSize: 12.5 }}>
                        {d.constraints ? (
                          <>
                            {d.constraints.allowedTestOps?.join(', ')} ·{' '}
                            {d.constraints.allowedNpmScripts?.length ? `scripts ${d.constraints.allowedNpmScripts.join(', ')}` : ''}
                            {d.constraints.recipeCount ? ` · ${d.constraints.recipeCount} exact test targets` : ''}
                            {d.constraints.recipePinned ? ' · all recipes pinned (SHA-256)' : ''}
                          </>
                        ) : (
                          'Repository-scoped; no test constraints'
                        )}
                        {d.policy && (
                          <div style={{ marginTop: 5, color: 'var(--text-muted)' }}>
                            Central policy: {d.policy.decision.replaceAll('_', ' ')}{d.policy.requiresApproval ? ' · per-action approval required' : ''}
                            {d.policy.reason ? ` · ${d.policy.reason}` : ''}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </div>

      <div className="card">
        <h3>Grant history &amp; access</h3>
        {loading ? (
          <div className="empty">Loading grants…</div>
        ) : grants.length === 0 ? (
          <div className="empty">No grants have been recorded for this workspace.</div>
        ) : (
          <>
            {grantGroups.active.length > 0 && (
              <section aria-label="Active permissions">
                <div className="grant-group-heading">Active permissions ({grantGroups.active.length})</div>
                {grantTable(grantGroups.active, true)}
              </section>
            )}
            {grantGroups.expired.length > 0 && (
              <section aria-label="Expired permissions">
                <div className="grant-group-heading">Expired permissions ({grantGroups.expired.length})</div>
                {grantTable(grantGroups.expired, false)}
              </section>
            )}
            {grantGroups.history.length > 0 && (
              <section aria-label="Revoked and historical grants">
                <div className="grant-group-heading">History — revoked or superseded ({grantGroups.history.length})</div>
                {grantTable(grantGroups.history, false)}
              </section>
            )}
          </>
        )}
      </div>

      <div className="card">
        <h3>Workspace grants (runtime-authorized)</h3>
        <p style={{ fontSize: 12.5, color: 'var(--text-muted)', marginTop: 4 }}>
          These are the live reusable Rank 2 grants enforced by the gateway. Tests, package scripts
          and dependency lifecycle scripts execute with your Windows account privileges — they are not
          an OS sandbox. Commits, pushes, deployment, public exposure and credential rotation are never
          covered. These process-local grants are separate from the persistent capability records above,
          are capped at 8 hours, and are cleared when the gateway restarts or the owner session ends.
        </p>
        <div style={{ display: 'flex', gap: 8, margin: '10px 0', flexWrap: 'wrap' }}>
          <button type="button" className="btn" onClick={() => void loadWsGrants()} disabled={wsLoadState === 'loading'}>
            {wsLoadState === 'loading' ? 'Refreshing…' : 'Refresh'}
          </button>
          <button
            type="button"
            className="btn"
            disabled={wsBusy || !selectedClientId || !selectedRepoId}
            onClick={async () => {
              if (!selectedClientId || !selectedRepoId) return;
              setWsBusy(true);
              try {
                const r = await api.mintWorkspaceGrant({ clientId: selectedClientId, repoId: selectedRepoId });
                if (!r.ok) {
                  onInfo(`Workspace grant was not created: ${r.reason || r.status}`);
                } else {
                  onInfo(`Authorized Development for ${selectedRepoId} (${selectedClientId}). ${r.disclosure}`);
                }
                await loadWsGrants();
              } catch (err) {
                onError(err);
              } finally {
                setWsBusy(false);
              }
            }}
          >
            {wsBusy ? 'Authorizing…' : 'Authorize Development for selected repository'}
          </button>
        </div>
        {workspaceGrantViewState({
          loading: wsLoadState === 'loading',
          unavailable: wsLoadState === 'unavailable',
          count: wsGrants.length
        }) === 'loading' ? (
          <p className="empty">Loading live workspace grants…</p>
        ) : wsLoadState === 'unavailable' ? (
          <p className="empty" role="status">
            Workspace grant status is unavailable. The gateway did not return a trustworthy result; this does not mean there are no active grants.
          </p>
        ) : wsGrants.length === 0 ? (
          <p style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
            No active workspace grants. Authorize a repository to enable reusable source editing, test
            runs, builds, lint, typechecks and staging without repeated approval.
          </p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Requester</th>
                <th>Client</th>
                <th>Repository</th>
                <th>Rank</th>
                <th>Capabilities</th>
                <th>Remaining</th>
                <th>Status</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {wsGrants.map((g, i) => (
                <tr key={`${g.principalHash}-${g.repository}-${i}`}>
                  <td className="mono">{g.principal}</td>
                  <td className="mono">{g.clientId ?? '—'}</td>
                  <td className="mono">{g.repository ?? '—'}</td>
                  <td className="mono">Rank {g.rank}</td>
                  <td className="mono">{g.actions.join(', ')}</td>
                  <td className="mono">{workspaceGrantRemainingLabel(g.expiresInMs)}</td>
                  <td>
                    <span className="badge badge-allow">{g.status}</span>
                  </td>
                  <td>
                    <button
                      type="button"
                      className="btn btn-danger"
                      onClick={async () => {
                        if (!g.clientId || !g.repository) return;
                        try {
                          await api.revokeWorkspaceGrant({ clientId: g.clientId, repoId: g.repository });
                          onInfo(`Revoked workspace grant for ${g.repository}.`);
                          await loadWsGrants();
                        } catch (err) {
                          onError(err);
                        }
                      }}
                    >
                      Revoke
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="card">
        <h3>Connected Clients</h3>
        {loading ? (
          <div className="empty">Loading clients…</div>
        ) : clients.length === 0 ? (
          <div className="empty">No registered clients found.</div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Client ID</th>
                <th>Name</th>
                <th>Generation</th>
                <th>Status</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {clients.map((c) => (
                <tr key={c.clientId}>
                  <td className="mono">{c.clientId}</td>
                  <td>{c.name}</td>
                  <td className="mono">{c.generation}</td>
                  <td>
                    <span className={c.revokedAt ? 'badge badge-deny' : 'badge badge-allow'}>
                      {c.revokedAt ? 'revoked' : 'active'}
                    </span>
                  </td>
                  <td>
                    <button type="button" className="btn btn-danger" onClick={() => promptRevokeClient(c)}>
                      Revoke
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* 7. Activity / Permission History                                           */
/* -------------------------------------------------------------------------- */
function ActivityView({ onError }: { onError: (err: unknown) => void }) {
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [complete, setComplete] = useState(true);
  const [loading, setLoading] = useState(true);

  const [clientId, setClientId] = useState('');
  const [tool, setTool] = useState('');
  const [decision, setDecision] = useState('');
  const limit = 25;

  const load = useCallback(async (nextOffset: number) => {
    setLoading(true);
    try {
      const res = await api.listActivity({
        limit,
        offset: nextOffset,
        clientId: clientId.trim() || undefined,
        tool: tool.trim() || undefined,
        decision: decision.trim() || undefined
      });
      setEvents(res.events);
      setTotal(res.total);
      setOffset(res.offset);
      setComplete(res.complete);
    } catch (err) {
      onError(err);
    } finally {
      setLoading(false);
    }
  }, [clientId, tool, decision, onError]);

  useEffect(() => { load(0); }, [load]);

  return (
    <section>
      <div className="page-header">
        <div>
          <h2>Activity &amp; Permission History</h2>
          <p>Recent authorization evaluations and management policy mutations ({total} matching events).</p>
        </div>
        <button type="button" className="btn" onClick={() => load(offset)} disabled={loading}>
          Refresh
        </button>
      </div>

      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault();
          load(0);
        }}
      >
        <div className="grid-3" style={{ marginBottom: 12 }}>
          <label className="field">
            Client ID
            <input type="text" value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="e.g. gemini-web, local-owner" />
          </label>
          <label className="field">
            Tool / Event
            <input type="text" value={tool} onChange={(e) => setTool(e.target.value)} placeholder="e.g. read_file" />
          </label>
          <label className="field">
            Decision
            <select value={decision} onChange={(e) => setDecision(e.target.value)}>
              <option value="">Any</option>
              <option value="ALLOW">ALLOW</option>
              <option value="ASK">ASK</option>
              <option value="DENY">DENY</option>
            </select>
          </label>
        </div>
        <button type="submit" className="btn btn-primary" disabled={loading}>
          Apply Filters
        </button>
      </form>

      <div className="card">
        {loading ? (
          <div className="empty">Loading activity log…</div>
        ) : events.length === 0 ? (
          <div className="empty">No matching audit events found.</div>
        ) : (
          <>
            <table className="table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Decision</th>
                  <th>Tool / Event</th>
                  <th>Client</th>
                  <th>Reason</th>
                </tr>
              </thead>
              <tbody>
                {events.map((ev, idx) => (
                  <tr key={`${ev.ts}-${idx}`}>
                    <td className="mono">{formatTime(ev.ts)}</td>
                    <td>
                      <span className={decisionBadgeClass(ev.decision || ev.status)}>
                        {ev.decision || ev.status || 'event'}
                      </span>
                    </td>
                    <td className="mono">{ev.tool || ev.eventType || '—'}</td>
                    <td className="mono">{ev.mapleClientId || ev.clientId || '—'}</td>
                    <td className="mono">{ev.reason || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="row" style={{ justifyContent: 'space-between', marginTop: 14 }}>
              <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                Showing {offset + 1}–{Math.min(offset + events.length, total)} of {total}
              </span>
              <div className="row">
                <button type="button" className="btn" disabled={offset === 0} onClick={() => load(Math.max(0, offset - limit))}>
                  Previous
                </button>
                <button type="button" className="btn" disabled={complete} onClick={() => load(offset + limit)}>
                  Next
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </section>
  );
}

export default App;
