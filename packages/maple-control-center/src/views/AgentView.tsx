import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  type AgentEngineStatus,
  type AgentMessageItem,
  type AgentSessionDetail,
  type AgentSessionSummary,
  type DiscoveredRepoRecord,
  type UnifiedToolDescriptor,
  type UnifiedToolExecutionResult
} from '../api';
import type { ConfirmRequest } from '../components/ConfirmDialog';
import { GitDiffPanel } from '../features/agent/GitDiffPanel';

const STARTER_PROMPTS: Array<{ label: string; scope: 'all' | 'coding' | 'personal'; prompt: string }> = [
  {
    label: 'Inspect workspace & git status',
    scope: 'coding',
    prompt: 'Check the current workspace files and git status, then summarize what is currently modified or active.'
  },
  {
    label: 'Review today in My Maple',
    scope: 'personal',
    prompt: 'Inspect my Today focus, open tasks, and habit streaks in My Maple and suggest the clearest next 3 steps.'
  },
  {
    label: 'Audit skills, workflows & services',
    scope: 'all',
    prompt: 'List my saved Maple skills, scheduled workflows, and active services, and report anything worth attention.'
  },
  {
    label: 'Search codebase for TODOs',
    scope: 'coding',
    prompt: 'Search the active repository for TODO or FIXME items and list the top 5 with exact file paths and line numbers.'
  }
];

function formatTime(iso: string): string {
  try {
    return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
  } catch {
    return '';
  }
}

function formatJsonPreview(value: unknown, maxChars = 4200): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.slice(0, maxChars);
  try {
    const str = JSON.stringify(value, null, 2);
    return str.length > maxChars ? `${str.slice(0, maxChars)}\n… (truncated)` : str;
  } catch {
    return String(value).slice(0, maxChars);
  }
}

function ToolCard({ msg }: { msg: AgentMessageItem }) {
  const [expanded, setExpanded] = useState(false);
  const ok = ['OK', 'VERIFIED', 'COMPLETED'].includes(msg.status || '');
  const statusClass = ok ? 'status-allow' : (msg.status === 'BLOCKED' || msg.status === 'DENIED' ? 'status-ask' : 'status-deny');

  const dataObj = msg.data && typeof msg.data === 'object' && !Array.isArray(msg.data)
    ? (msg.data as Record<string, unknown>)
    : null;
  const stdoutText = typeof dataObj?.stdout === 'string' ? dataObj.stdout : '';
  const stderrText = typeof dataObj?.stderr === 'string' ? dataObj.stderr : '';
  const diffText = typeof dataObj?.diff === 'string' ? dataObj.diff : '';

  return (
    <div className="agent-tool-card">
      <button
        type="button"
        className="agent-tool-header"
        onClick={() => setExpanded(v => !v)}
        aria-expanded={expanded}
      >
        <div className="agent-tool-meta">
          <span className={`status-text ${statusClass}`}>{msg.status || 'DONE'}</span>
          <span className="mono agent-tool-name">{msg.tool}</span>
          {msg.domain && <span className="muted" style={{ fontSize: 11.5 }}>{msg.domain}</span>}
        </div>
        <div className="agent-tool-right">
          {typeof msg.durationMs === 'number' && (
            <span className="muted mono" style={{ fontSize: 11.5 }}>{msg.durationMs}ms</span>
          )}
          {msg.receiptId && (
            <span className="muted mono" style={{ fontSize: 11 }} title={msg.receiptId}>
              {msg.receiptId.slice(0, 12)}
            </span>
          )}
          <span className="muted" style={{ fontSize: 12 }}>{expanded ? 'Hide' : 'Inspect'}</span>
        </div>
      </button>

      {expanded && (
        <div className="agent-tool-body">
          {msg.args && Object.keys(msg.args).length > 0 && (
            <div className="agent-tool-section">
              <div className="agent-section-label">Arguments</div>
              <pre className="code-block agent-pre">{formatJsonPreview(msg.args, 1500)}</pre>
            </div>
          )}

          {msg.error && (
            <div className="agent-tool-section">
              <div className="agent-section-label">Error / Policy Note</div>
              <div className="status-text status-deny" style={{ fontSize: 12.5 }}>{msg.error}</div>
            </div>
          )}

          {diffText && (
            <div className="agent-tool-section">
              <div className="agent-section-label">Diff</div>
              <pre className="code-block diff-pre agent-pre">{diffText.slice(0, 6000)}</pre>
            </div>
          )}

          {(stdoutText || stderrText) && (
            <div className="agent-tool-section">
              <div className="agent-section-label">Terminal Output</div>
              <pre className="code-block log-pre agent-pre">
                {[stdoutText, stderrText ? `[stderr]\n${stderrText}` : ''].filter(Boolean).join('\n').slice(0, 6000)}
              </pre>
            </div>
          )}

          {!diffText && !stdoutText && !stderrText && msg.data !== undefined && msg.data !== null && (
            <div className="agent-tool-section">
              <div className="agent-section-label">Grounded Result</div>
              <pre className="code-block agent-pre">{formatJsonPreview(msg.data, 4500)}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function AgentView({
  initialSessionId = null,
  onClearInitialSession,
  onError,
  onInfo,
  requestConfirm
}: {
  initialSessionId?: string | null;
  onClearInitialSession?: () => void;
  onError: (err: unknown) => void;
  onInfo: (msg: string) => void;
  requestConfirm: (req: ConfirmRequest) => void;
}) {
  const [engineStatus, setEngineStatus] = useState<AgentEngineStatus | null>(null);
  const [sessions, setSessions] = useState<AgentSessionSummary[]>([]);
  const [activeSession, setActiveSession] = useState<AgentSessionDetail | null>(null);
  const [tools, setTools] = useState<UnifiedToolDescriptor[]>([]);
  const [repos, setRepos] = useState<DiscoveredRepoRecord[]>([]);

  const [engineMode, setEngineMode] = useState<'auto' | 'gemini' | 'local'>('auto');
  const [scope, setScope] = useState<'all' | 'coding' | 'personal'>('all');
  const [activeRepoPath, setActiveRepoPath] = useState<string>('');

  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [resolvingApprovalId, setResolvingApprovalId] = useState<string | null>(null);

  const [railOpen, setRailOpen] = useState(true);
  const [railWide, setRailWide] = useState(false);
  const [railTab, setRailTab] = useState<'sessions' | 'git' | 'tools'>('sessions');
  const [toolDomainFilter, setToolDomainFilter] = useState<string>('all');
  const [toolSearch, setToolSearch] = useState('');
  const [directToolResult, setDirectToolResult] = useState<UnifiedToolExecutionResult | null>(null);
  const [runningToolName, setRunningToolName] = useState<string | null>(null);

  const streamEndRef = useRef<HTMLDivElement | null>(null);

  const loadBootstrap = useCallback(async () => {
    try {
      const [statusRes, sessRes, catalogRes, reposRes] = await Promise.all([
        api.getAgentStatus(),
        api.listAgentSessions(),
        api.listUnifiedTools({ scope: 'all' }),
        api.listRepos().catch(() => ({ ok: false, repos: [] as DiscoveredRepoRecord[] }))
      ]);
      setEngineStatus(statusRes);
      setSessions(sessRes.sessions || []);
      setTools(catalogRes.tools || []);
      const repoList = Array.isArray(reposRes.repos) ? reposRes.repos : [];
      setRepos(repoList);

      const targetId = initialSessionId || sessRes.sessions?.[0]?.sessionId || null;
      if (targetId) {
        try {
          const detail = await api.getAgentSession(targetId);
          setActiveSession(detail.session);
          setEngineMode(detail.session.engineMode);
          setScope(detail.session.scope);
          setActiveRepoPath(detail.session.activeRepoPath || '');
          if (initialSessionId && onClearInitialSession) onClearInitialSession();
        } catch {
          // Session may have been deleted
        }
      } else if (repoList.length > 0 && !activeRepoPath) {
        setActiveRepoPath(repoList[0].path);
      }
    } catch (err) {
      onError(err);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSessionId, onClearInitialSession, onError]);

  useEffect(() => {
    void loadBootstrap();
  }, [loadBootstrap]);

  useEffect(() => {
    streamEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [activeSession?.messages?.length, activeSession?.pendingApproval?.approvalId]);

  const refreshSessionsList = useCallback(async () => {
    try {
      const res = await api.listAgentSessions();
      setSessions(res.sessions || []);
    } catch {}
  }, []);

  async function handleSelectSession(sessionId: string) {
    try {
      const res = await api.getAgentSession(sessionId);
      setActiveSession(res.session);
      setEngineMode(res.session.engineMode);
      setScope(res.session.scope);
      setActiveRepoPath(res.session.activeRepoPath || '');
    } catch (err) {
      onError(err);
    }
  }

  async function handleCreateSession() {
    try {
      const res = await api.createAgentSession({
        title: 'New Maple Session',
        engineMode,
        scope,
        activeRepoPath: activeRepoPath || null
      });
      setActiveSession(res.session);
      await refreshSessionsList();
    } catch (err) {
      onError(err);
    }
  }

  async function handleDeleteSession(sessionId: string) {
    try {
      await api.deleteAgentSession(sessionId);
      if (activeSession?.sessionId === sessionId) {
        setActiveSession(null);
      }
      await refreshSessionsList();
    } catch (err) {
      onError(err);
    }
  }

  async function handleSendPrompt(customPrompt?: string, customScope?: 'all' | 'coding' | 'personal') {
    const text = (customPrompt ?? draft).trim();
    if (!text || sending) return;
    setSending(true);
    if (!customPrompt) setDraft('');
    const effectiveScope = customScope || scope;
    try {
      const res = activeSession
        ? await api.sendAgentMessage(activeSession.sessionId, {
            text,
            engineMode,
            scope: effectiveScope,
            activeRepoPath: activeRepoPath || null
          })
        : await api.askMapleAgent({
            text,
            engineMode,
            scope: effectiveScope,
            activeRepoPath: activeRepoPath || null
          });
      setActiveSession(res.session);
      if (customScope) setScope(customScope);
      await refreshSessionsList();
    } catch (err) {
      onError(err);
    } finally {
      setSending(false);
    }
  }

  async function handleApprovalDecision(approvalId: string, decision: 'approve' | 'deny') {
    if (!activeSession || resolvingApprovalId) return;
    setResolvingApprovalId(approvalId);
    try {
      const res = await api.resolveAgentApproval(activeSession.sessionId, approvalId, decision);
      setActiveSession(res.session);
      await refreshSessionsList();
      if (decision === 'approve') {
        onInfo('Action approved and executed.');
      } else {
        onInfo('Action denied. Agent notified.');
      }
    } catch (err) {
      onError(err);
    } finally {
      setResolvingApprovalId(null);
    }
  }

  async function handleQuickReadTool(tool: UnifiedToolDescriptor) {
    if (tool.requiresApproval || runningToolName) return;
    setRunningToolName(tool.name);
    try {
      const res = await api.executeUnifiedTool({
        tool: tool.name,
        args: {},
        workspaceRoot: activeRepoPath || null
      });
      setDirectToolResult(res.result);
    } catch (err) {
      onError(err);
    } finally {
      setRunningToolName(null);
    }
  }

  const domains = useMemo(() => {
    const set = new Set<string>();
    for (const t of tools) set.add(t.domain);
    return ['all', ...Array.from(set).sort()];
  }, [tools]);

  const filteredTools = useMemo(() => {
    const q = toolSearch.trim().toLowerCase();
    return tools.filter(t => {
      if (toolDomainFilter !== 'all' && t.domain !== toolDomainFilter) return false;
      if (!q) return true;
      return (
        t.name.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        t.domain.toLowerCase().includes(q)
      );
    });
  }, [tools, toolDomainFilter, toolSearch]);

  const pendingApproval = activeSession?.pendingApproval || null;

  return (
    <div className="agent-page">
      {/* Compact Workbench Toolbar */}
      <div className="agent-toolbar">
        <div className="agent-toolbar-left">
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => void handleCreateSession()}
            disabled={sending}
          >
            + New Session
          </button>

          <select
            aria-label="AI Engine"
            value={engineMode}
            onChange={e => setEngineMode(e.target.value as 'auto' | 'gemini' | 'local')}
            style={{ width: 170 }}
          >
            <option value="auto">Auto (Gemini + Local)</option>
            <option value="gemini">Gemini ({engineStatus?.geminiModel || 'gemini-4-hydrogen'})</option>
            <option value="local">Local (Ollama / LM Studio)</option>
          </select>

          <select
            aria-label="Tool Scope"
            value={scope}
            onChange={e => setScope(e.target.value as 'all' | 'coding' | 'personal')}
            style={{ width: 132 }}
          >
            <option value="all">All Maple Tools</option>
            <option value="coding">Coding & Host</option>
            <option value="personal">Personal Only</option>
          </select>

          {repos.length > 0 && (
            <select
              aria-label="Active Workspace"
              value={activeRepoPath}
              onChange={e => setActiveRepoPath(e.target.value)}
              style={{ maxWidth: 230 }}
            >
              <option value="">Default workspace</option>
              {repos.map(r => (
                <option key={r.id} value={r.path}>
                  {r.id}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="agent-toolbar-right">
          {engineStatus && (
            <span className="muted" style={{ fontSize: 12 }}>
              {engineStatus.geminiConfigured ? 'Gemini ready' : 'Local fallback'}
              {' · '}
              <span className="mono">{engineStatus.toolCount}</span> tools
            </span>
          )}
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setRailOpen(v => !v)}
          >
            {railOpen ? 'Hide Panel' : 'Sessions, Git & Tools'}
          </button>
        </div>
      </div>

      {/* Main 2-Column Agent Workbench */}
      <div className={`agent-workbench ${railOpen ? (railWide && railTab === 'git' ? 'rail-wide' : '') : 'rail-closed'}`}>
        {/* Primary Stream + Composer */}
        <section className="agent-main-pane" aria-label="Maple coding and personal agent">
          <div className="agent-stream">
            {(!activeSession || activeSession.messages.length === 0) ? (
              <div className="agent-empty-state">
                <h2 className="agent-empty-title">Maple Coding &amp; Personal Agent</h2>
                <p className="muted" style={{ margin: '0 0 18px', maxWidth: 560, fontSize: 13.5, lineHeight: 1.55 }}>
                  Grounded in your real Maple workspace. Safe reads run automatically; edits, terminal commands, Git commits, and My Maple updates pause for your one-click inline approval.
                </p>
                <div className="agent-starter-grid">
                  {STARTER_PROMPTS.map(item => (
                    <button
                      key={item.label}
                      type="button"
                      className="agent-starter-card"
                      onClick={() => void handleSendPrompt(item.prompt, item.scope)}
                      disabled={sending}
                    >
                      <div className="agent-starter-title">{item.label}</div>
                      <div className="muted" style={{ fontSize: 12.5, lineHeight: 1.45 }}>
                        {item.prompt}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="agent-messages">
                {activeSession.messages.map(msg => {
                  if (msg.role === 'user') {
                    return (
                      <div key={msg.id} className="agent-msg agent-msg-user">
                        <div className="agent-msg-header">
                          <span className="agent-role-label">You</span>
                          <span className="muted mono" style={{ fontSize: 11 }}>{formatTime(msg.createdAt)}</span>
                        </div>
                        <div className="agent-msg-text">{msg.text}</div>
                      </div>
                    );
                  }

                  if (msg.role === 'tool') {
                    return <ToolCard key={msg.id} msg={msg} />;
                  }

                  if (msg.role === 'approval_request') {
                    const isLivePending = pendingApproval?.approvalId === msg.approvalId;
                    const busyThis = resolvingApprovalId === msg.approvalId;
                    return (
                      <div key={msg.id} className={`agent-approval-card ${isLivePending ? 'pending' : 'resolved'}`}>
                        <div className="agent-approval-head">
                          <div>
                            <div className="agent-approval-title">
                              {isLivePending ? 'Approval Required' : `Action ${msg.status || 'Resolved'}`}
                            </div>
                            <div className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>
                              {msg.summary || msg.tool}
                            </div>
                          </div>
                          <div className="muted mono" style={{ fontSize: 11.5 }}>
                            {msg.domain || 'maple'} · Rank {msg.riskRank ?? 2}
                          </div>
                        </div>

                        <div className="agent-approval-tool mono">{msg.tool}</div>

                        {msg.args && Object.keys(msg.args).length > 0 && (
                          <pre className="code-block agent-pre" style={{ margin: '8px 0 0' }}>
                            {formatJsonPreview(msg.args, 1800)}
                          </pre>
                        )}

                        {isLivePending ? (
                          <div className="agent-approval-actions">
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              disabled={Boolean(resolvingApprovalId)}
                              onClick={() => void handleApprovalDecision(msg.approvalId!, 'approve')}
                            >
                              {busyThis ? 'Running…' : 'Approve & Run'}
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled={Boolean(resolvingApprovalId)}
                              onClick={() => void handleApprovalDecision(msg.approvalId!, 'deny')}
                            >
                              Deny
                            </button>
                          </div>
                        ) : (
                          <div className="muted" style={{ fontSize: 12, marginTop: 8 }}>
                            Decision recorded: <strong>{msg.status}</strong>
                          </div>
                        )}
                      </div>
                    );
                  }

                  return (
                    <div key={msg.id} className="agent-msg agent-msg-assistant">
                      <div className="agent-msg-header">
                        <span className="agent-role-label">Maple</span>
                        <div className="row" style={{ gap: 8 }}>
                          {msg.engine && <span className="muted mono" style={{ fontSize: 11 }}>{msg.engine}</span>}
                          <span className="muted mono" style={{ fontSize: 11 }}>{formatTime(msg.createdAt)}</span>
                        </div>
                      </div>
                      {msg.thought && (
                        <details className="agent-thought-details">
                          <summary className="muted" style={{ fontSize: 12, cursor: 'pointer' }}>
                            Reasoning summary
                          </summary>
                          <div className="agent-thought-body">{msg.thought}</div>
                        </details>
                      )}
                      <div className="agent-msg-text">{msg.text}</div>
                    </div>
                  );
                })}

                {sending && (
                  <div className="agent-thinking">
                    <span className="muted" style={{ fontSize: 13 }}>Maple is inspecting tools and reasoning…</span>
                  </div>
                )}

                {activeSession.lastError && !sending && (
                  <div className="banner banner-error" role="alert" style={{ margin: '4px 0' }}>
                    <span>{activeSession.lastError}</span>
                  </div>
                )}

                <div ref={streamEndRef} />
              </div>
            )}
          </div>

          {/* Composer */}
          <form
            className="agent-composer"
            onSubmit={e => {
              e.preventDefault();
              void handleSendPrompt();
            }}
          >
            {pendingApproval && (
              <div className="agent-composer-notice">
                Approve or deny the pending <strong>{pendingApproval.tool}</strong> action above before sending a new message.
              </div>
            )}
            <div className="agent-composer-row">
              <textarea
                rows={2}
                value={draft}
                onChange={e => setDraft(e.target.value)}
                disabled={sending || Boolean(pendingApproval)}
                placeholder={
                  pendingApproval
                    ? 'Resolve the pending approval card above to continue…'
                    : 'Ask Maple to inspect code, edit files, run commands, check git, or manage My Maple…'
                }
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void handleSendPrompt();
                  }
                }}
              />
              <button
                type="submit"
                className="btn btn-primary"
                disabled={sending || Boolean(pendingApproval) || !draft.trim()}
                style={{ alignSelf: 'flex-end', minWidth: 84 }}
              >
                {sending ? 'Working…' : 'Send'}
              </button>
            </div>
          </form>
        </section>

        {/* Collapsible Right Rail: Sessions, Git Diff & Unified Tool Catalog */}
        {railOpen && (
          <aside className="agent-rail" aria-label="Agent sessions, git diff, and tools">
            <div className="agent-rail-head">
              <div className="segmented-control" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={railTab === 'sessions'}
                  className={`segmented-btn ${railTab === 'sessions' ? 'active' : ''}`}
                  onClick={() => setRailTab('sessions')}
                >
                  Sessions ({sessions.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={railTab === 'git'}
                  className={`segmented-btn ${railTab === 'git' ? 'active' : ''}`}
                  onClick={() => setRailTab('git')}
                >
                  Git
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={railTab === 'tools'}
                  className={`segmented-btn ${railTab === 'tools' ? 'active' : ''}`}
                  onClick={() => setRailTab('tools')}
                >
                  Tools ({tools.length})
                </button>
              </div>
            </div>

            {railTab === 'git' ? (
              <GitDiffPanel
                repos={repos}
                activeRepoPath={activeRepoPath}
                wide={railWide}
                onToggleWide={() => setRailWide(v => !v)}
                onError={onError}
                onInfo={onInfo}
                requestConfirm={requestConfirm}
              />
            ) : railTab === 'sessions' ? (
              <div className="agent-rail-body">
                {sessions.length === 0 ? (
                  <p className="muted" style={{ fontSize: 12.5, padding: '8px 4px' }}>
                    No sessions yet. Send a prompt or click + New Session.
                  </p>
                ) : (
                  <div className="agent-session-list">
                    {sessions.map(s => {
                      const isCurrent = activeSession?.sessionId === s.sessionId;
                      return (
                        <div key={s.sessionId} className={`agent-session-item ${isCurrent ? 'active' : ''}`}>
                          <button
                            type="button"
                            className="agent-session-select"
                            onClick={() => void handleSelectSession(s.sessionId)}
                          >
                            <div className="agent-session-title">{s.title}</div>
                            <div className="muted mono" style={{ fontSize: 11 }}>
                              {s.messageCount} msgs · {s.scope}
                              {s.hasPendingApproval ? ' · Approval needed' : ''}
                            </div>
                          </button>
                          <button
                            type="button"
                            className="icon-remove-btn"
                            aria-label={`Delete session ${s.title}`}
                            onClick={() => void handleDeleteSession(s.sessionId)}
                          >
                            ×
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : (
              <div className="agent-rail-body">
                <div className="agent-tool-filters">
                  <input
                    type="text"
                    value={toolSearch}
                    onChange={e => setToolSearch(e.target.value)}
                    placeholder="Filter tools…"
                    aria-label="Filter unified tools"
                  />
                  <select
                    value={toolDomainFilter}
                    onChange={e => setToolDomainFilter(e.target.value)}
                    aria-label="Filter by domain"
                  >
                    {domains.map(d => (
                      <option key={d} value={d}>
                        {d === 'all' ? 'All domains' : d}
                      </option>
                    ))}
                  </select>
                </div>

                {directToolResult && (
                  <div className="agent-direct-result">
                    <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                      <span className="mono" style={{ fontSize: 11.5, fontWeight: 600 }}>{directToolResult.tool}</span>
                      <button
                        type="button"
                        className="icon-remove-btn"
                        aria-label="Close tool output"
                        onClick={() => setDirectToolResult(null)}
                      >
                        ×
                      </button>
                    </div>
                    <pre className="code-block agent-pre" style={{ maxHeight: 190 }}>
                      {formatJsonPreview(directToolResult.ok ? directToolResult.data : directToolResult.error, 2000)}
                    </pre>
                  </div>
                )}

                <div className="agent-catalog-list">
                  {filteredTools.map(tool => (
                    <div key={tool.name} className="agent-catalog-item">
                      <div className="agent-catalog-top">
                        <span className="mono agent-catalog-name">{tool.name}</span>
                        <span className={`status-text ${tool.requiresApproval ? 'status-ask' : 'status-allow'}`} style={{ fontSize: 11 }}>
                          {tool.requiresApproval ? `Approval (R${tool.riskRank})` : 'Auto Read'}
                        </span>
                      </div>
                      <div className="muted" style={{ fontSize: 12, lineHeight: 1.4 }}>{tool.description}</div>
                      <div className="agent-catalog-foot">
                        <span className="muted" style={{ fontSize: 11 }}>{tool.domain}</span>
                        {!tool.requiresApproval && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            style={{ padding: '2px 8px', fontSize: 11.5 }}
                            disabled={runningToolName === tool.name}
                            onClick={() => void handleQuickReadTool(tool)}
                          >
                            {runningToolName === tool.name ? 'Running…' : 'Test Read'}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
