import React, { useCallback, useEffect, useState } from 'react';
import {
  api,
  ApiError,
  type AuditEvent,
  type AutonomyProfile,
  type BlockedResource,
  type BlockKind,
  type CapabilityDecision,
  type ClientRecord,
  type DiscoveredRepoRecord,
  type EffectiveResult,
  type FeatureState,
  type FolderCapability,
  type FolderRule,
  type GrantRecord,
  type RepoDetailRecord
} from './api';
import { ProvidersView } from './views/ProvidersView';

type TabId =
  | 'effective'
  | 'folders'
  | 'blocks'
  | 'features'
  | 'autonomy'
  | 'grants'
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

const NAV_ITEMS: Array<{ id: TabId; label: string }> = [
  { id: 'effective', label: 'Effective Inspector' },
  { id: 'folders', label: 'Folder Permissions' },
  { id: 'blocks', label: 'Blocked Resources' },
  { id: 'features', label: 'Feature Permissions' },
  { id: 'autonomy', label: 'Autonomy Profiles' },
  { id: 'grants', label: 'Grants & Clients' },
  { id: 'providers', label: 'AI Providers' },
  { id: 'activity', label: 'Activity History' }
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

  const [tab, setTab] = useState<TabId>('effective');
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
            <h1>Maple Security Center</h1>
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
      </div>
    );
  }

  return (
    <div className="shell">
      <aside className="sidebar" aria-label="Security navigation">
        <div className="brand">
          <h1>Maple</h1>
          <span>Security Center (Local)</span>
        </div>
        {NAV_ITEMS.map((item) => (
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

        {tab === 'effective' && <EffectiveView onError={showError} />}
        {tab === 'folders' && <FoldersView onError={showError} onInfo={showInfo} requestConfirm={setConfirmDialog} />}
        {tab === 'blocks' && <BlocksView onError={showError} onInfo={showInfo} requestConfirm={setConfirmDialog} />}
        {tab === 'features' && <FeaturesView onError={showError} onInfo={showInfo} />}
        {tab === 'autonomy' && <AutonomyView onError={showError} onInfo={showInfo} requestConfirm={setConfirmDialog} />}
        {tab === 'grants' && <GrantsClientsView onError={showError} onInfo={showInfo} requestConfirm={setConfirmDialog} />}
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
/* 1. Effective Permission Inspector                                          */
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
  const [clients, setClients] = useState<ClientRecord[]>([]);
  const [repos, setRepos] = useState<DiscoveredRepoRecord[]>([]);
  const [httpDevWritesEnabled, setHttpDevWritesEnabled] = useState<boolean>(false);
  const [globalEpoch, setGlobalEpoch] = useState<number>(0);
  const [loading, setLoading] = useState(true);

  const [selectedClientId, setSelectedClientId] = useState('');
  const [selectedRepoId, setSelectedRepoId] = useState('');
  const [repoDetail, setRepoDetail] = useState<RepoDetailRecord | null>(null);
  const [capSourceEdit, setCapSourceEdit] = useState(true);
  const [capTestsRun, setCapTestsRun] = useState(true);
  const [capGitStage, setCapGitStage] = useState(false); // Explicitly optional and OFF by default
  const [testOp, setTestOp] = useState<'npm_script' | 'node_test'>('npm_script');
  const [testScript, setTestScript] = useState('test');
  const [testCwd, setTestCwd] = useState('.');
  const [testPath, setTestPath] = useState('');
  const [ttlHours, setTtlHours] = useState(4);
  const [grantBusy, setGrantBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [gRes, cRes, rRes] = await Promise.all([api.listGrants(), api.listClients(), api.listRepos()]);
      setGrants(gRes.grants);
      setGlobalEpoch(gRes.globalEpoch);
      setHttpDevWritesEnabled(Boolean(gRes.httpDevWritesEnabled ?? rRes.httpDevWritesEnabled));
      setClients(cRes.clients);
      setRepos(rRes.repos);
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

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    let cancelled = false;
    if (!selectedRepoId) {
      setRepoDetail(null);
      return;
    }
    api.inspectRepo(selectedRepoId).then(res => {
      if (cancelled) return;
      setRepoDetail(res.repo);
      if (res.repo.availableScripts.length > 0 && !res.repo.availableScripts.includes(testScript)) {
        setTestScript(res.repo.availableScripts[0]);
      }
    }).catch(() => {
      if (!cancelled) setRepoDetail(null);
    });
    return () => { cancelled = true; };
  }, [selectedRepoId]);

  async function handleAuthorizeDevAccess(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedClientId || !selectedRepoId) return;
    const caps: Array<'source.edit' | 'tests.run' | 'git.stage'> = [];
    if (capSourceEdit) caps.push('source.edit');
    if (capTestsRun) caps.push('tests.run');
    if (capGitStage) caps.push('git.stage');
    if (caps.length === 0) {
      onError(new Error('Select at least one capability to authorize.'));
      return;
    }
    setGrantBusy(true);
    try {
      const ttlMs = ttlHours * 60 * 60 * 1000;
      const created: string[] = [];
      for (const cap of caps) {
        const payload = cap === 'tests.run'
          ? (testOp === 'npm_script'
            ? { clientId: selectedClientId, repoId: selectedRepoId, capability: cap, ttlMs, testOp, script: testScript, cwd: testCwd.trim() || '.' }
            : { clientId: selectedClientId, repoId: selectedRepoId, capability: cap, ttlMs, testOp, testPath: testPath.trim() })
          : { clientId: selectedClientId, repoId: selectedRepoId, capability: cap, ttlMs };
        await api.createGrant(payload);
        created.push(cap);
      }
      onInfo(`Authorized ${selectedClientId} on ${selectedRepoId} for ${created.join(', ')} (${ttlHours}h).`);
      await load();
    } catch (err) {
      onError(err);
    } finally {
      setGrantBusy(false);
    }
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
          <h3 style={{ margin: 0 }}>Authorize Client Development Access (Rank 2)</h3>
          <span className={httpDevWritesEnabled ? 'badge badge-allow' : 'badge badge-ask'}>
            {httpDevWritesEnabled ? 'Tier B Dev Writes: ENABLED' : 'Tier B Dev Writes: READ-ONLY'}
          </span>
        </div>
        {!httpDevWritesEnabled && (
          <div className="banner banner-info" style={{ marginBottom: 12 }}>
            Hub is running in read-only HTTP mode. To let ChatGPT use Rank 2 edits/tests, restart Maple with{' '}
            <span className="mono">-EnableHttpDevWrites</span>.
          </div>
        )}
        <form onSubmit={handleAuthorizeDevAccess}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12, marginBottom: 12 }}>
            <label className="field">
              Active Client
              <select value={selectedClientId} onChange={(e) => setSelectedClientId(e.target.value)} disabled={grantBusy}>
                {clients.filter(c => !c.revokedAt).map((c) => (
                  <option key={c.clientId} value={c.clientId}>
                    {c.clientId} ({c.name})
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Discovered Repository
              <select value={selectedRepoId} onChange={(e) => setSelectedRepoId(e.target.value)} disabled={grantBusy}>
                {repos.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.id} — {r.path}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Duration
              <select value={ttlHours} onChange={(e) => setTtlHours(Number(e.target.value))} disabled={grantBusy}>
                <option value={1}>1 hour</option>
                <option value={4}>4 hours (recommended)</option>
                <option value={8}>8 hours</option>
              </select>
            </label>
          </div>

          {repoDetail && (
            <div style={{ fontSize: 13, marginBottom: 12 }}>
              Branch: <span className="mono">{repoDetail.branch || '(detached/unknown)'}</span>
              {repoDetail.protectedBranch && (
                <span className="badge badge-deny" style={{ marginLeft: 8 }}>
                  Protected/detached branch — switch to a feature/fix branch before granting
                </span>
              )}
            </div>
          )}

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, marginBottom: 12 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <input type="checkbox" checked={capSourceEdit} onChange={(e) => setCapSourceEdit(e.target.checked)} disabled={grantBusy} />
              <span className="mono">source.edit</span> (edit/create files)
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <input type="checkbox" checked={capTestsRun} onChange={(e) => setCapTestsRun(e.target.checked)} disabled={grantBusy} />
              <span className="mono">tests.run</span> (pinned bounded tests)
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <input type="checkbox" checked={capGitStage} onChange={(e) => setCapGitStage(e.target.checked)} disabled={grantBusy} />
              <span className="mono">git.stage</span> (optional — off by default)
            </label>
          </div>

          {capTestsRun && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12, marginBottom: 12 }}>
              <label className="field">
                Test Operation
                <select value={testOp} onChange={(e) => setTestOp(e.target.value as 'npm_script' | 'node_test')} disabled={grantBusy}>
                  <option value="npm_script">npm_script (bounded allowlist)</option>
                  <option value="node_test">node_test (pinned test file)</option>
                </select>
              </label>
              {testOp === 'npm_script' ? (
                <>
                  <label className="field">
                    Script
                    <select value={testScript} onChange={(e) => setTestScript(e.target.value)} disabled={grantBusy}>
                      {(['test', 'lint', 'typecheck', 'build', 'test:unit', 'test:ci']).map(s => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    Package Subdir (relative)
                    <input type="text" value={testCwd} onChange={(e) => setTestCwd(e.target.value)} placeholder=". or packages/maple-gateway" disabled={grantBusy} />
                  </label>
                </>
              ) : (
                <label className="field">
                  Test File Path (relative)
                  <input type="text" value={testPath} onChange={(e) => setTestPath(e.target.value)} placeholder="packages/maple-gateway/test/hub-phase1.test.cjs" disabled={grantBusy} />
                </label>
              )}
            </div>
          )}

          <button
            type="submit"
            className="btn btn-primary"
            disabled={grantBusy || loading || !selectedClientId || !selectedRepoId || Boolean(repoDetail?.protectedBranch)}
          >
            {grantBusy ? 'Authorizing…' : 'Authorize Selected Capabilities'}
          </button>
        </form>
      </div>

      <div className="card">
        <h3>Active Grants</h3>
        {loading ? (
          <div className="empty">Loading grants…</div>
        ) : grants.length === 0 ? (
          <div className="empty">No active grants.</div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Capability</th>
                <th>Client</th>
                <th>Scope</th>
                <th>Expires</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {grants.map((g) => (
                <tr key={g.grantId}>
                  <td className="mono">{g.capability}</td>
                  <td className="mono">{g.clientId}</td>
                  <td><span className="badge badge-neutral">{g.scope}</span></td>
                  <td className="mono">{formatTime(g.expiresAt)}</td>
                  <td>
                    <button
                      type="button"
                      className="btn btn-danger"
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
