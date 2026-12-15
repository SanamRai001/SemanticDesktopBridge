import React, { useCallback, useEffect, useState } from 'react';
import {
  api,
  ApiError,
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
  type GrantPreviewResult,
  type GrantRecord,
  type ProfileDefinition,
  type RepoDetailRecord,
  type WorkspaceGrantRecord
} from '../api';
import type { ConfirmRequest } from '../components/ConfirmDialog';
import { groupGrants, lifetimeLabel, workspaceGrantRemainingLabel } from '../grantPresentation';

type PermTab = 'wizard' | 'git' | 'folders' | 'blocks' | 'features' | 'autonomy' | 'simulator';

const FOLDER_CAPS: FolderCapability[] = ['read', 'list', 'write', 'create', 'delete', 'execute'];

function decisionTone(d: string): string {
  const up = d.toUpperCase();
  if (up === 'ALLOW' || up === 'ENABLED' || up === 'ACTIVE') return 'status-text status-allow';
  if (up === 'ASK' || up === 'ASK_ONLY' || up === 'EXPIRED' || up === 'FALLBACK_EXISTING') return 'status-text status-ask';
  return 'status-text status-deny';
}

export function PermissionsView({
  onError,
  onInfo,
  requestConfirm
}: {
  onError: (err: unknown) => void;
  onInfo: (msg: string) => void;
  requestConfirm: (req: ConfirmRequest) => void;
}) {
  const [tab, setTab] = useState<PermTab>('wizard');
  const [loading, setLoading] = useState(true);

  // Shared loaded state
  const [clients, setClients] = useState<ClientRecord[]>([]);
  const [repos, setRepos] = useState<DiscoveredRepoRecord[]>([]);
  const [profiles, setProfiles] = useState<ProfileDefinition[]>([]);
  const [grants, setGrants] = useState<GrantRecord[]>([]);
  const [workspaceGrants, setWorkspaceGrants] = useState<WorkspaceGrantRecord[]>([]);
  const [folders, setFolders] = useState<FolderRule[]>([]);
  const [blocks, setBlocks] = useState<BlockedResource[]>([]);
  const [features, setFeatures] = useState<Record<string, FeatureState>>({});
  const [autonomy, setAutonomy] = useState<AutonomyProfile>('strict');
  const [strictDefaultDeny, setStrictDefaultDeny] = useState(true);

  // Guided 3-step Permission Wizard state
  const [wizardStep, setWizardStep] = useState<1 | 2 | 3>(1);
  const [selClient, setSelClient] = useState('');
  const [selRepo, setSelRepo] = useState('');
  const [repoDetail, setRepoDetail] = useState<RepoDetailRecord | null>(null);
  const [selProfile, setSelProfile] = useState<'read-only' | 'development' | 'custom'>('development');
  const [lifetime, setLifetime] = useState<'temporary' | 'persistent'>('temporary');
  const [ttlHours, setTtlHours] = useState('4');
  const [preview, setPreview] = useState<GrantPreviewResult | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [issuing, setIssuing] = useState(false);
  const [optInCommit, setOptInCommit] = useState(false);
  const [optInPushReview, setOptInPushReview] = useState(false);

  // Diff Review & Guarded Git state
  const [gitRepo, setGitRepo] = useState('');
  const [gitStatusData, setGitStatusData] = useState<{ protectedBranch: boolean | null; result: Record<string, unknown> } | null>(null);
  const [gitDiffMode, setGitDiffMode] = useState<'working' | 'staged'>('working');
  const [gitDiffText, setGitDiffText] = useState('');
  const [gitLoading, setGitLoading] = useState(false);
  const [stagePaths, setStagePaths] = useState('');
  const [commitMessage, setCommitMessage] = useState('');
  const [reviewBranch, setReviewBranch] = useState('review/maple-changes');
  const [pushRemote, setPushRemote] = useState('origin');
  const [gitBusy, setGitBusy] = useState(false);

  // Folder rule form
  const [newFolderPath, setNewFolderPath] = useState('');
  const [newFolderNote, setNewFolderNote] = useState('');
  const [newFolderCaps, setNewFolderCaps] = useState<Record<FolderCapability, CapabilityDecision>>({
    read: 'allow', list: 'allow', write: 'ask', create: 'ask', delete: 'deny', execute: 'deny'
  });

  // Block rule form
  const [blockKind, setBlockKind] = useState<BlockKind>('path');
  const [blockPattern, setBlockPattern] = useState('');
  const [blockReason, setBlockReason] = useState('');

  // Simulator state
  const [simTool, setSimTool] = useState('dev.write');
  const [simPath, setSimPath] = useState('');
  const [simDomain, setSimDomain] = useState('');
  const [simResult, setSimResult] = useState<EffectiveResult | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [cl, rp, pr, gr, wg, fl, bl, ft, au] = await Promise.all([
        api.listClients(),
        api.listRepos().catch(() => ({ repos: [] })),
        api.listProfiles().catch(() => ({ profiles: [] })),
        api.listGrants(),
        api.listWorkspaceGrants().catch(() => ({ grants: [] })),
        api.listFolders(),
        api.listBlocks(),
        api.listFeatures(),
        api.getAutonomy()
      ]);
      const activeClients = (cl.clients || []).filter(c => !c.revokedAt);
      setClients(cl.clients || []);
      setRepos(rp.repos || []);
      setProfiles(pr.profiles || []);
      setGrants(gr.grants || []);
      setWorkspaceGrants(wg.grants || []);
      setFolders(fl.folders || []);
      setBlocks(bl.blocks || []);
      setFeatures(ft.features || {});
      setAutonomy(au.autonomy.globalDefault);
      setStrictDefaultDeny(au.strictFolderDefaultDeny);
      if (!selClient && activeClients.length > 0) setSelClient(activeClients[0].clientId);
      if (!selRepo && (rp.repos || []).length > 0) setSelRepo(rp.repos[0].id);
      if (!gitRepo && (rp.repos || []).length > 0) setGitRepo(rp.repos[0].id);
    } catch (err) {
      onError(err);
    } finally {
      setLoading(false);
    }
  }, [onError, selClient, selRepo, gitRepo]);

  useEffect(() => { void loadAll(); }, [loadAll]);

  useEffect(() => {
    if (!selRepo) { setRepoDetail(null); return; }
    void api.inspectRepo(selRepo).then(r => setRepoDetail(r.repo)).catch(() => setRepoDetail(null));
  }, [selRepo]);

  const loadGitReview = useCallback(async (repoId: string, mode: 'working' | 'staged' = gitDiffMode) => {
    if (!repoId) return;
    setGitLoading(true);
    try {
      const [st, df] = await Promise.all([
        api.gitStatus(repoId),
        api.gitDiff(repoId, mode === 'staged')
      ]);
      setGitStatusData({ protectedBranch: st.protectedBranch, result: st.result });
      const rawDiff = df.result?.diff ?? df.result?.stdout ?? df.result?.output ?? '';
      setGitDiffText(typeof rawDiff === 'string' && rawDiff.trim() ? rawDiff : '(No diff lines)');
    } catch (err) {
      onError(err);
    } finally {
      setGitLoading(false);
    }
  }, [gitDiffMode, onError]);

  useEffect(() => {
    if (tab === 'git' && gitRepo) {
      void loadGitReview(gitRepo, gitDiffMode);
    }
  }, [tab, gitRepo, gitDiffMode, loadGitReview]);

  function optInCapabilities(): string[] {
    if (selProfile !== 'development') return [];
    const caps: string[] = [];
    if (optInCommit) caps.push('git.commit');
    if (optInPushReview) caps.push('git.push_review');
    return caps;
  }

  async function runPreview() {
    if (!selClient || !selRepo) return;
    setPreviewLoading(true);
    try {
      const ttlMs = lifetime === 'temporary' ? Math.max(1, Number(ttlHours) || 4) * 3600 * 1000 : null;
      const extraCaps = optInCapabilities();
      const res = await api.previewGrants({
        clientId: selClient,
        repoId: selRepo,
        profile: selProfile,
        ...(extraCaps.length > 0 ? { capabilities: extraCaps } : {}),
        lifetime,
        ...(lifetime === 'temporary' ? { ttlMs } : {})
      });
      setPreview(res);
      setWizardStep(3);
    } catch (err) {
      onError(err);
    } finally {
      setPreviewLoading(false);
    }
  }

  async function handleIssueGrant() {
    if (!preview) return;
    setIssuing(true);
    try {
      const ttlMs = lifetime === 'temporary' ? Math.max(1, Number(ttlHours) || 4) * 3600 * 1000 : null;
      const extraCaps = optInCapabilities();
      await api.createGrantBatch({
        clientId: selClient,
        repoId: selRepo,
        profile: selProfile,
        ...(extraCaps.length > 0 ? { capabilities: extraCaps } : {}),
        lifetime,
        ...(lifetime === 'temporary' ? { ttlMs } : {}),
        expectedBranch: preview.branch,
        expectedHead: preview.head,
        expectedCanonicalPath: preview.canonicalPath,
        expectedPreviewFingerprint: preview.previewFingerprint
      });
      onInfo(`Issued ${selProfile} grant(s) for ${selClient} on ${selRepo}.`);
      setPreview(null);
      setWizardStep(1);
      await loadAll();
    } catch (err) {
      onError(err);
    } finally {
      setIssuing(false);
    }
  }

  async function handleGitStage(e: React.FormEvent) {
    e.preventDefault();
    if (!gitRepo || !stagePaths.trim()) return;
    const paths = stagePaths.split(/[,\n]/).map(s => s.trim()).filter(Boolean);
    if (paths.length === 0) return;
    setGitBusy(true);
    try {
      const branch = typeof gitStatusData?.result?.branch === 'string' ? gitStatusData.result.branch : undefined;
      const head = typeof gitStatusData?.result?.head === 'string' ? gitStatusData.result.head : undefined;
      await api.gitStage({ repo: gitRepo, paths, expectedBranch: branch, expectedHead: head });
      setStagePaths('');
      onInfo(`Staged ${paths.length} path(s) in ${gitRepo}.`);
      await loadGitReview(gitRepo, 'staged');
      setGitDiffMode('staged');
    } catch (err) {
      onError(err);
    } finally {
      setGitBusy(false);
    }
  }

  function handleGitCommit(e: React.FormEvent) {
    e.preventDefault();
    if (!gitRepo || !commitMessage.trim()) return;
    const branch = typeof gitStatusData?.result?.branch === 'string' ? gitStatusData.result.branch : '';
    const head = typeof gitStatusData?.result?.head === 'string' ? gitStatusData.result.head : '';
    requestConfirm({
      title: `Commit staged changes on "${branch || 'current branch'}"?`,
      description: `Creates a local Rank 2 guarded Git commit in ${gitRepo} anchored to HEAD ${head.slice(0, 8) || 'unknown'}. Protected branches remain unconditionally blocked.`,
      confirmLabel: 'Create Guarded Commit',
      onConfirm: async () => {
        setGitBusy(true);
        try {
          const res = await api.gitCommit({
            repo: gitRepo,
            message: commitMessage.trim(),
            expectedBranch: branch,
            expectedHead: head
          });
          setCommitMessage('');
          const newHead = String(res.result?.afterHead || res.result?.head || '').slice(0, 8);
          onInfo(`Committed cleanly on ${branch}${newHead ? ` (${newHead})` : ''}. Action receipt recorded.`);
          await loadGitReview(gitRepo, gitDiffMode);
        } finally {
          setGitBusy(false);
        }
      }
    });
  }

  function handleGitPushReview(e: React.FormEvent) {
    e.preventDefault();
    if (!gitRepo || !reviewBranch.trim()) return;
    const branch = typeof gitStatusData?.result?.branch === 'string' ? gitStatusData.result.branch : '';
    const head = typeof gitStatusData?.result?.head === 'string' ? gitStatusData.result.head : '';
    requestConfirm({
      title: `Push non-force review branch "${reviewBranch.trim()}"?`,
      description: `Pushes current HEAD (${head.slice(0, 8)}) to ${pushRemote || 'origin'} ${reviewBranch.trim()} without --force. Only review/* destinations are permitted.`,
      confirmLabel: 'Push Review Branch',
      onConfirm: async () => {
        setGitBusy(true);
        try {
          await api.gitPushReview({
            repo: gitRepo,
            remote: pushRemote.trim() || 'origin',
            reviewBranch: reviewBranch.trim(),
            expectedBranch: branch,
            expectedHead: head
          });
          onInfo(`Pushed non-force review branch ${reviewBranch.trim()}. Action receipt recorded.`);
          await loadGitReview(gitRepo, gitDiffMode);
        } finally {
          setGitBusy(false);
        }
      }
    });
  }

  async function handleAddFolder(e: React.FormEvent) {
    e.preventDefault();
    if (!newFolderPath.trim()) return;
    const payload = {
      path: newFolderPath.trim(),
      capabilities: newFolderCaps,
      inherit: true,
      note: newFolderNote.trim() || null
    };
    try {
      await api.addFolder(payload);
      setNewFolderPath('');
      setNewFolderNote('');
      onInfo('Saved folder permission rule.');
      await loadAll();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.code === 'confirmation_required') {
        requestConfirm({
          title: 'Confirm Sensitive Folder Permission?',
          description: `This rule allows write, create, delete, or execute access inside "${payload.path}". Confirm to apply.`,
          confirmLabel: 'Confirm & Save Rule',
          onConfirm: async () => {
            await api.addFolder({ ...payload, confirmRelaxation: true });
            setNewFolderPath('');
            setNewFolderNote('');
            onInfo('Saved folder permission rule.');
            await loadAll();
          }
        });
      } else {
        onError(err);
      }
    }
  }

  async function handleAddBlock(e: React.FormEvent) {
    e.preventDefault();
    if (!blockPattern.trim()) return;
    try {
      await api.addBlock({ kind: blockKind, pattern: blockPattern.trim(), reason: blockReason.trim() || null });
      setBlockPattern('');
      setBlockReason('');
      onInfo(`Added ${blockKind} block rule.`);
      await loadAll();
    } catch (err) {
      onError(err);
    }
  }

  async function handleAutonomyUpdate(patch: Parameters<typeof api.updateAutonomy>[0], label: string) {
    try {
      await api.updateAutonomy(patch);
      onInfo(`Updated ${label}.`);
      await loadAll();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.code === 'confirmation_required') {
        requestConfirm({
          title: 'Confirm Security Relaxation?',
          description: `Applying ${label} relaxes Maple's default security posture. Confirm that you want to proceed.`,
          confirmLabel: 'Confirm Relaxation',
          onConfirm: async () => {
            await api.updateAutonomy({ ...patch, confirmRelaxation: true });
            onInfo(`Updated ${label}.`);
            await loadAll();
          }
        });
      } else {
        onError(err);
      }
    }
  }

  async function handleSimulate(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await api.evaluateEffective({
        tool: simTool.trim() || undefined,
        path: simPath.trim() || undefined,
        domain: simDomain.trim() || undefined
      });
      setSimResult(res.effective);
    } catch (err) {
      onError(err);
    }
  }

  const { active: activeGrants, expired: expiredGrants } = groupGrants(grants);
  const activeClients = clients.filter(c => !c.revokedAt);
  const extraCapFlags = optInCapabilities().map(c => ` --capability ${c}`).join('');
  const cliCommand = `maple auth grant --client ${selClient || '<client>'} --repo ${selRepo || '<repo>'} --profile ${selProfile}${extraCapFlags} --lifetime ${lifetime}${lifetime === 'temporary' ? ` --ttl ${(Number(ttlHours) || 4) * 60}` : ''} --confirm`;

  return (
    <div className="section-stack">
      <div className="page-header">
        <div>
          <h2>Permissions &amp; Grants</h2>
          <p>
            Single source of truth for guided grant issuance, active workspace authorizations, folder rules, blocks, features, and live policy simulation.
          </p>
        </div>
        <div className="row">
          <button
            type="button"
            className="btn btn-danger"
            disabled={activeGrants.length === 0}
            onClick={() => requestConfirm({
              title: 'Emergency Revoke All Grants?',
              description: 'Immediately increments the global authorization epoch and invalidates EVERY active grant across all clients.',
              confirmLabel: 'Revoke All Grants',
              danger: true,
              onConfirm: async () => {
                await api.revokeAllGrants();
                onInfo('Emergency global revocation completed.');
                await loadAll();
              }
            })}
          >
            Emergency Revoke All ({activeGrants.length})
          </button>
          <button type="button" className="btn" onClick={() => void loadAll()} disabled={loading}>
            Refresh
          </button>
        </div>
      </div>

      <div className="subtabs" role="tablist">
        <button type="button" className={`subtab ${tab === 'wizard' ? 'active' : ''}`} onClick={() => setTab('wizard')}>
          Guided Grant Wizard &amp; Ledger ({activeGrants.length})
        </button>
        <button type="button" className={`subtab ${tab === 'git' ? 'active' : ''}`} onClick={() => setTab('git')}>
          Diff Review &amp; Git
        </button>
        <button type="button" className={`subtab ${tab === 'folders' ? 'active' : ''}`} onClick={() => setTab('folders')}>
          Folders ({folders.length})
        </button>
        <button type="button" className={`subtab ${tab === 'blocks' ? 'active' : ''}`} onClick={() => setTab('blocks')}>
          Blocks ({blocks.length})
        </button>
        <button type="button" className={`subtab ${tab === 'features' ? 'active' : ''}`} onClick={() => setTab('features')}>
          Features
        </button>
        <button type="button" className={`subtab ${tab === 'autonomy' ? 'active' : ''}`} onClick={() => setTab('autonomy')}>
          Autonomy ({autonomy})
        </button>
        <button type="button" className={`subtab ${tab === 'simulator' ? 'active' : ''}`} onClick={() => setTab('simulator')}>
          Policy Simulator
        </button>
      </div>

      {/* SUBTAB 1: Guided 3-Step Wizard + Unified Grant Ledger */}
      {tab === 'wizard' && (
        <div className="section-stack">
          <div className="panel">
            <div className="stepper">
              <button type="button" className={`step-item ${wizardStep === 1 ? 'active' : ''}`} onClick={() => setWizardStep(1)}>
                <span className="step-num">01</span> Select Client &amp; Target
              </button>
              <button type="button" className={`step-item ${wizardStep === 2 ? 'active' : ''}`} onClick={() => setWizardStep(2)}>
                <span className="step-num">02</span> Choose Profile &amp; Lifetime
              </button>
              <button type="button" className={`step-item ${wizardStep === 3 ? 'active' : ''}`} onClick={() => preview && setWizardStep(3)}>
                <span className="step-num">03</span> Preview &amp; Approve
              </button>
            </div>

            {wizardStep === 1 && (
              <div className="section-stack">
                <div className="grid-2">
                  <label className="field">
                    Active MCP Client
                    <select value={selClient} onChange={e => setSelClient(e.target.value)}>
                      <option value="">— Select active client —</option>
                      {activeClients.map(c => (
                        <option key={c.clientId} value={c.clientId}>{c.name || c.clientId} ({c.clientId})</option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    Discovered Repository
                    <select value={selRepo} onChange={e => setSelRepo(e.target.value)}>
                      <option value="">— Select repository —</option>
                      {repos.map(r => (
                        <option key={r.id} value={r.id}>{r.id} — {r.path}</option>
                      ))}
                    </select>
                  </label>
                </div>
                {repoDetail && (
                  <div className="code-well" style={{ justifyContent: 'flex-start', gap: 16 }}>
                    <span>Branch: <strong>{repoDetail.branch || 'detached'}</strong></span>
                    <span>HEAD: {repoDetail.head?.slice(0, 8) || '—'}</span>
                    <span>Scripts: {repoDetail.availableScripts.join(', ') || 'none'}</span>
                    {repoDetail.protectedBranch && (
                      <span className="status-text status-ask">Protected branch</span>
                    )}
                  </div>
                )}
                <div className="row-between">
                  <span className="muted" style={{ fontSize: 12 }}>
                    {activeClients.length === 0 ? 'Provision a client on the MCP tab first.' : 'Read-only access never requires an elevated grant.'}
                  </span>
                  <button type="button" className="btn btn-primary" disabled={!selClient || !selRepo} onClick={() => setWizardStep(2)}>
                    Continue to Profile →
                  </button>
                </div>
              </div>
            )}

            {wizardStep === 2 && (
              <div className="section-stack">
                <div className="grid-3">
                  <label className="field">
                    Authorization Profile
                    <select value={selProfile} onChange={e => setSelProfile(e.target.value as typeof selProfile)}>
                      {profiles.length > 0 ? profiles.map(p => (
                        <option key={p.id} value={p.id}>{p.name} ({p.id})</option>
                      )) : (
                        <>
                          <option value="development">Development (edit + tests + stage)</option>
                          <option value="read-only">Read-only</option>
                        </>
                      )}
                    </select>
                  </label>
                  <label className="field">
                    Grant Lifetime
                    <select value={lifetime} onChange={e => setLifetime(e.target.value as typeof lifetime)}>
                      <option value="temporary">Temporary (auto-expires)</option>
                      <option value="persistent">Persistent (until revoked)</option>
                    </select>
                  </label>
                  {lifetime === 'temporary' && (
                    <label className="field">
                      Duration (hours, max 8)
                      <input type="number" min={1} max={8} value={ttlHours} onChange={e => setTtlHours(e.target.value)} />
                    </label>
                  )}
                </div>
                {selProfile === 'development' && (
                  <div className="section-stack" style={{ gap: 8, paddingTop: 4 }}>
                    <div className="muted" style={{ fontSize: 12 }}>
                      Optional Rank 2 Git capabilities (opt-in; non-protected branches only — <code className="mono">main</code>, <code className="mono">master</code>, <code className="mono">production</code>, <code className="mono">release/*</code> remain unconditionally blocked):
                    </div>
                    <div className="row" style={{ gap: 18 }}>
                      <label className="checkbox-label">
                        <input
                          type="checkbox"
                          checked={optInCommit}
                          onChange={e => setOptInCommit(e.target.checked)}
                        />
                        Include <code className="mono">git.commit</code> (local commit on feature/review branch)
                      </label>
                      <label className="checkbox-label">
                        <input
                          type="checkbox"
                          checked={optInPushReview}
                          onChange={e => setOptInPushReview(e.target.checked)}
                        />
                        Include <code className="mono">git.push_review</code> (non-force push to <code className="mono">review/*</code>)
                      </label>
                    </div>
                  </div>
                )}
                <div className="code-well">
                  <code>{cliCommand}</code>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => { void navigator.clipboard?.writeText(cliCommand); onInfo('Copied CLI command.'); }}
                  >
                    Copy CLI
                  </button>
                </div>
                <div className="row-between">
                  <button type="button" className="btn" onClick={() => setWizardStep(1)}>← Back</button>
                  <button type="button" className="btn btn-primary" disabled={previewLoading || !selClient || !selRepo} onClick={() => void runPreview()}>
                    {previewLoading ? 'Validating Preview…' : 'Generate Live Preview →'}
                  </button>
                </div>
              </div>
            )}

            {wizardStep === 3 && preview && (
              <div className="section-stack">
                <div className="row-between">
                  <div>
                    <strong>Preview for {preview.clientId}</strong> on <code className="mono">{preview.canonicalPath}</code>
                    <div className="muted" style={{ fontSize: 12 }}>
                      Branch: {preview.branch || 'detached'} · HEAD: {preview.head.slice(0, 8)} · Capabilities: {preview.capabilities.join(', ') || 'none'}
                    </div>
                  </div>
                  <span className={preview.ready ? 'status-text status-allow' : 'status-text status-deny'}>
                    {preview.ready ? 'Ready to Issue' : 'Blocked'}
                  </span>
                </div>
                {preview.blockers.length > 0 && (
                  <div className="banner banner-error" style={{ marginBottom: 0 }}>
                    Blockers: {preview.blockers.map(b => `${b.code}${b.reason ? ` (${b.reason})` : ''}`).join(' · ')}
                  </div>
                )}
                {preview.warnings.length > 0 && (
                  <div className="banner banner-warn" style={{ marginBottom: 0 }}>
                    {preview.warnings.join(' · ')}
                  </div>
                )}
                <div className="row-between">
                  <button type="button" className="btn" onClick={() => setWizardStep(2)}>← Edit Options</button>
                  <button type="button" className="btn btn-primary" disabled={!preview.ready || issuing} onClick={() => void handleIssueGrant()}>
                    {issuing ? 'Awaiting Approval…' : 'Approve & Issue Grant'}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Unified Active Grants Table */}
          <div className="panel">
            <div className="panel-header">
              <h3>Active Capability Grants</h3>
              <span className="muted mono">{activeGrants.length} active · {expiredGrants.length} expired</span>
            </div>
            {activeGrants.length === 0 ? (
              <div className="empty">No active capability grants. Use the guided wizard above or <code className="mono">maple auth grant</code>.</div>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Client</th>
                      <th>Capability</th>
                      <th>Target</th>
                      <th>Lifetime</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeGrants.map(g => (
                      <tr key={g.grantId}>
                        <td className="mono">{g.clientId}</td>
                        <td className="mono">{g.capability}</td>
                        <td className="mono muted" style={{ fontSize: 11.5 }}>{String(g.target?.path || '—')}</td>
                        <td className="muted" style={{ fontSize: 12 }}>
                          {lifetimeLabel(g.expiresAt, v => new Date(String(v)).toLocaleString())}
                        </td>
                        <td>
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            onClick={async () => {
                              try {
                                await api.revokeGrant(g.grantId);
                                onInfo(`Revoked grant ${g.grantId}.`);
                                await loadAll();
                              } catch (err) { onError(err); }
                            }}
                          >
                            Revoke
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Broker Workspace Grants */}
          <div className="panel">
            <div className="panel-header">
              <h3>Session Workspace Grants (Process-Scoped)</h3>
              <span className="muted mono">{workspaceGrants.length} active</span>
            </div>
            {workspaceGrants.length === 0 ? (
              <div className="empty">No in-memory session workspace grants currently active.</div>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Client</th>
                      <th>Repository</th>
                      <th className="num-col">Rank</th>
                      <th>Remaining</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {workspaceGrants.map(wg => (
                      <tr key={`${wg.principalHash}-${wg.repository}`}>
                        <td className="mono">{wg.clientId || wg.principalHash.slice(0, 8)}</td>
                        <td className="mono muted">{wg.repository || '—'}</td>
                        <td className="num-col mono">{wg.rank}</td>
                        <td className="muted">{workspaceGrantRemainingLabel(wg.expiresInMs)}</td>
                        <td>
                          {wg.clientId && wg.repository && (
                            <button
                              type="button"
                              className="btn btn-danger btn-sm"
                              onClick={async () => {
                                try {
                                  await api.revokeWorkspaceGrant({ clientId: wg.clientId!, repoId: wg.repository! });
                                  await loadAll();
                                } catch (err) { onError(err); }
                              }}
                            >
                              Revoke
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* SUBTAB 2: Diff Review & Guarded Git Commit / Review Push */}
      {tab === 'git' && (
        <div className="section-stack">
          <div className="panel section-stack">
            <div className="panel-header" style={{ marginBottom: 0 }}>
              <div>
                <h3>Diff Review &amp; Guarded Git Operations</h3>
                <p className="panel-subtitle">
                  Inspect working or staged diffs, stage explicit paths, create Rank 2 guarded commits, and push non-force <code className="mono">review/*</code> branches with automatic Action Receipts.
                </p>
              </div>
              <span className="muted mono" style={{ fontSize: 11.5 }}>CLI: maple git status / diff / commit / push-review</span>
            </div>

            <div className="grid-2" style={{ alignItems: 'end' }}>
              <label className="field">
                Repository
                <select value={gitRepo} onChange={e => setGitRepo(e.target.value)}>
                  <option value="">— Select repository —</option>
                  {repos.map(r => (
                    <option key={r.id} value={r.id}>{r.id} — {r.path}</option>
                  ))}
                </select>
              </label>
              <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className={`btn btn-sm ${gitDiffMode === 'working' ? 'btn-primary' : ''}`}
                  onClick={() => setGitDiffMode('working')}
                >
                  Working Diff
                </button>
                <button
                  type="button"
                  className={`btn btn-sm ${gitDiffMode === 'staged' ? 'btn-primary' : ''}`}
                  onClick={() => setGitDiffMode('staged')}
                >
                  Staged Diff
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={!gitRepo || gitLoading}
                  onClick={() => void loadGitReview(gitRepo, gitDiffMode)}
                >
                  {gitLoading ? 'Loading…' : 'Reload'}
                </button>
              </div>
            </div>

            {gitStatusData && (
              <div className="code-well" style={{ justifyContent: 'flex-start', gap: 16, flexWrap: 'wrap' }}>
                <span>Branch: <strong>{String(gitStatusData.result?.branch || 'detached')}</strong></span>
                <span>HEAD: <code className="mono">{String(gitStatusData.result?.head || '—').slice(0, 12)}</code></span>
                <span>
                  Status:{' '}
                  <span className={gitStatusData.protectedBranch ? 'status-text status-deny' : 'status-text status-allow'}>
                    {gitStatusData.protectedBranch ? 'Protected branch (commit/push blocked)' : 'Non-protected branch (Rank 2 eligible)'}
                  </span>
                </span>
              </div>
            )}

            {gitStatusData?.protectedBranch && (
              <div className="banner banner-warn" style={{ marginBottom: 0 }}>
                Protected branches (<code className="mono">main</code>, <code className="mono">master</code>, <code className="mono">production</code>, <code className="mono">release/*</code>) are unconditionally blocked for commit and push. Switch to a feature or <code className="mono">review/*</code> branch first.
              </div>
            )}

            <pre className="diff-pre">{gitLoading ? 'Loading git diff…' : (gitDiffText || 'Select a repository to inspect its diff.')}</pre>
          </div>

          <div className="grid-2" style={{ alignItems: 'start' }}>
            <form className="panel section-stack" onSubmit={handleGitStage}>
              <div>
                <h3>Stage Explicit Paths</h3>
                <p className="panel-subtitle">Comma- or newline-separated repo-relative file paths.</p>
              </div>
              <label className="field">
                Paths to Stage
                <textarea
                  value={stagePaths}
                  onChange={e => setStagePaths(e.target.value)}
                  placeholder="src/index.ts, README.md"
                />
              </label>
              <div>
                <button type="submit" className="btn" disabled={gitBusy || !gitRepo || !stagePaths.trim()}>
                  Stage Paths
                </button>
              </div>
            </form>

            <form className="panel section-stack" onSubmit={handleGitCommit}>
              <div>
                <h3>Guarded Commit (Rank 2)</h3>
                <p className="panel-subtitle">HEAD-anchored local commit on non-protected branches only.</p>
              </div>
              <label className="field">
                Commit Message
                <input
                  type="text"
                  value={commitMessage}
                  onChange={e => setCommitMessage(e.target.value)}
                  placeholder="feat: describe verified change"
                />
              </label>
              <div>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={gitBusy || !gitRepo || !commitMessage.trim() || Boolean(gitStatusData?.protectedBranch)}
                >
                  Review &amp; Commit
                </button>
              </div>
            </form>
          </div>

          <form className="panel section-stack" onSubmit={handleGitPushReview}>
            <div>
              <h3>Non-Force Review Push (<code className="mono">review/*</code>)</h3>
              <p className="panel-subtitle">
                Pushes verified HEAD to a remote <code className="mono">review/*</code> branch without <code className="mono">--force</code>.
              </p>
            </div>
            <div className="grid-3" style={{ alignItems: 'end' }}>
              <label className="field">
                Remote
                <input type="text" value={pushRemote} onChange={e => setPushRemote(e.target.value)} placeholder="origin" />
              </label>
              <label className="field">
                Target Review Branch
                <input
                  type="text"
                  value={reviewBranch}
                  onChange={e => setReviewBranch(e.target.value)}
                  placeholder="review/feature-summary"
                />
              </label>
              <div>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={gitBusy || !gitRepo || !reviewBranch.trim().startsWith('review/') || Boolean(gitStatusData?.protectedBranch)}
                >
                  Push to review/*
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* SUBTAB 3: Folder Rules */}
      {tab === 'folders' && (
        <div className="section-stack">
          <form className="panel section-stack" onSubmit={handleAddFolder}>
            <h3>Add Folder Permission Rule</h3>
            <div className="grid-2">
              <label className="field">
                Folder Path
                <input type="text" value={newFolderPath} onChange={e => setNewFolderPath(e.target.value)} placeholder="C:\Projects\my-app or /workspace/repo" required />
              </label>
              <label className="field">
                Note (optional)
                <input type="text" value={newFolderNote} onChange={e => setNewFolderNote(e.target.value)} placeholder="Workspace read/write scope" />
              </label>
            </div>
            <div className="grid-3">
              {FOLDER_CAPS.map(cap => (
                <label key={cap} className="field">
                  {cap}
                  <select
                    value={newFolderCaps[cap]}
                    onChange={e => setNewFolderCaps(prev => ({ ...prev, [cap]: e.target.value as CapabilityDecision }))}
                  >
                    <option value="allow">allow</option>
                    <option value="ask">ask</option>
                    <option value="deny">deny</option>
                  </select>
                </label>
              ))}
            </div>
            <div>
              <button type="submit" className="btn btn-primary" disabled={!newFolderPath.trim()}>Save Folder Rule</button>
            </div>
          </form>

          <div className="panel">
            <div className="panel-header"><h3>Configured Folder Rules</h3></div>
            {folders.length === 0 ? (
              <div className="empty">No explicit folder rules configured.</div>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Path</th>
                      <th>Read</th>
                      <th>Write</th>
                      <th>Delete</th>
                      <th>Exec</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {folders.map(f => (
                      <tr key={f.id}>
                        <td className="mono">{f.path}</td>
                        <td><span className={decisionTone(f.capabilities.read)}>{f.capabilities.read}</span></td>
                        <td><span className={decisionTone(f.capabilities.write)}>{f.capabilities.write}</span></td>
                        <td><span className={decisionTone(f.capabilities.delete)}>{f.capabilities.delete}</span></td>
                        <td><span className={decisionTone(f.capabilities.execute)}>{f.capabilities.execute}</span></td>
                        <td>
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            onClick={async () => {
                              try { await api.revokeFolder(f.id); await loadAll(); } catch (err) { onError(err); }
                            }}
                          >
                            Remove
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* SUBTAB 3: Blocks */}
      {tab === 'blocks' && (
        <div className="section-stack">
          <form className="panel section-stack" onSubmit={handleAddBlock}>
            <h3>Add Blocked Resource</h3>
            <div className="grid-3">
              <label className="field">
                Kind
                <select value={blockKind} onChange={e => setBlockKind(e.target.value as BlockKind)}>
                  <option value="path">path</option>
                  <option value="app">app</option>
                  <option value="command">command</option>
                  <option value="domain">domain</option>
                  <option value="tool">tool</option>
                </select>
              </label>
              <label className="field">
                Pattern
                <input type="text" value={blockPattern} onChange={e => setBlockPattern(e.target.value)} placeholder="e.g. *.env or rm -rf" required />
              </label>
              <label className="field">
                Reason
                <input type="text" value={blockReason} onChange={e => setBlockReason(e.target.value)} placeholder="Sensitive file protection" />
              </label>
            </div>
            <div>
              <button type="submit" className="btn btn-primary" disabled={!blockPattern.trim()}>Add Block</button>
            </div>
          </form>

          <div className="panel">
            <div className="panel-header"><h3>Active Blocks</h3></div>
            {blocks.length === 0 ? (
              <div className="empty">No explicit block rules configured.</div>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Kind</th>
                      <th>Pattern</th>
                      <th>Reason</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {blocks.map(b => (
                      <tr key={b.id}>
                        <td className="mono">{b.kind}</td>
                        <td className="mono">{b.pattern}</td>
                        <td className="muted">{b.reason || '—'}</td>
                        <td>
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            onClick={() => requestConfirm({
                              title: `Remove Block "${b.pattern}"?`,
                              description: 'Removing a block rule relaxes Maple security enforcement for this resource.',
                              confirmLabel: 'Remove Block',
                              danger: true,
                              onConfirm: async () => {
                                await api.removeBlock(b.id, true);
                                onInfo(`Removed block '${b.pattern}'.`);
                                await loadAll();
                              }
                            })}
                          >
                            Remove
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* SUBTAB 4: Features */}
      {tab === 'features' && (
        <div className="panel">
          <div className="panel-header">
            <h3>Feature Policy Controls</h3>
            <span className="muted">Per-subsystem gate across desktop, browser, terminal, and developer capabilities.</span>
          </div>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Feature</th>
                  <th>Current State</th>
                  <th>Change State</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(features).map(([name, state]) => (
                  <tr key={name}>
                    <td className="mono">{name}</td>
                    <td><span className={decisionTone(state)}>{state}</span></td>
                    <td>
                      <select
                        value={state}
                        style={{ maxWidth: 180 }}
                        onChange={async e => {
                          const next = e.target.value as FeatureState;
                          try {
                            await api.updateFeature(name, next);
                            onInfo(`Feature '${name}' set to '${next}'.`);
                            await loadAll();
                          } catch (err) { onError(err); }
                        }}
                      >
                        <option value="disabled">disabled</option>
                        <option value="ask_only">ask_only</option>
                        <option value="enabled">enabled</option>
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SUBTAB 5: Autonomy */}
      {tab === 'autonomy' && (
        <div className="panel section-stack">
          <div>
            <h3>Autonomy Profile &amp; Default-Deny Guard</h3>
            <p className="panel-subtitle">
              Controls how aggressively Maple requests confirmation when no narrower folder or grant rule matches.
            </p>
          </div>
          <div className="grid-2">
            <label className="field">
              Global Autonomy Profile
              <select
                value={autonomy}
                onChange={e => void handleAutonomyUpdate({ globalDefault: e.target.value as AutonomyProfile }, `autonomy profile (${e.target.value})`)}
              >
                <option value="strict">strict (recommended default)</option>
                <option value="balanced">balanced</option>
                <option value="maximum">maximum</option>
              </select>
            </label>
            <div style={{ display: 'flex', alignItems: 'flex-end' }}>
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={strictDefaultDeny}
                  onChange={e => void handleAutonomyUpdate({ strictFolderDefaultDeny: e.target.checked }, 'strict folder default-deny')}
                />
                Enforce strict default-deny outside explicitly granted folders
              </label>
            </div>
          </div>
        </div>
      )}

      {/* SUBTAB 6: Policy Simulator */}
      {tab === 'simulator' && (
        <form className="panel section-stack" onSubmit={handleSimulate}>
          <div>
            <h3>Effective Permission Simulator</h3>
            <p className="panel-subtitle">
              Dry-run Maple&apos;s central policy evaluator without executing any tool or modifying state.
            </p>
          </div>
          <div className="grid-3">
            <label className="field">
              Tool Name
              <input type="text" value={simTool} onChange={e => setSimTool(e.target.value)} placeholder="dev.write or mcp.github.create_issue" />
            </label>
            <label className="field">
              Target Path (optional)
              <input type="text" value={simPath} onChange={e => setSimPath(e.target.value)} placeholder="/workspace/src/index.ts" />
            </label>
            <label className="field">
              Domain (optional)
              <input type="text" value={simDomain} onChange={e => setSimDomain(e.target.value)} placeholder="api.github.com" />
            </label>
          </div>
          <div>
            <button type="submit" className="btn btn-primary">Evaluate Effective Decision</button>
          </div>
          {simResult && (
            <div className="section-stack" style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
              <div className="row">
                <strong>Decision:</strong>
                <span className={decisionTone(simResult.decision)}>{simResult.decision}</span>
                <span className="meta-sep">·</span>
                <span className="muted">Reason: {simResult.reason || '—'}</span>
              </div>
              {simResult.trace.length > 0 && (
                <div className="code-well" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 4 }}>
                  {simResult.trace.map((line, idx) => <div key={idx}>{line}</div>)}
                </div>
              )}
            </div>
          )}
        </form>
      )}
    </div>
  );
}
