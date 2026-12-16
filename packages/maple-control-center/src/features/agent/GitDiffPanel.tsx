import React, { useCallback, useEffect, useState } from 'react';
import { api, type DiscoveredRepoRecord } from '../../api';
import type { ConfirmRequest } from '../../components/ConfirmDialog';

export function GitDiffPanel({
  repos,
  activeRepoPath,
  wide,
  onToggleWide,
  onError,
  onInfo,
  requestConfirm
}: {
  repos: DiscoveredRepoRecord[];
  activeRepoPath: string;
  wide: boolean;
  onToggleWide: () => void;
  onError: (err: unknown) => void;
  onInfo: (msg: string) => void;
  requestConfirm: (req: ConfirmRequest) => void;
}) {
  const [gitRepo, setGitRepo] = useState('');
  const [gitStatusData, setGitStatusData] = useState<{
    protectedBranch: boolean | null;
    result: Record<string, unknown>;
  } | null>(null);
  const [gitDiffMode, setGitDiffMode] = useState<'working' | 'staged'>('working');
  const [gitDiffText, setGitDiffText] = useState('');
  const [gitLoading, setGitLoading] = useState(false);
  const [stagePaths, setStagePaths] = useState('');
  const [commitMessage, setCommitMessage] = useState('');
  const [reviewBranch, setReviewBranch] = useState('review/maple-changes');
  const [pushRemote, setPushRemote] = useState('origin');
  const [showReviewPush, setShowReviewPush] = useState(false);
  const [gitBusy, setGitBusy] = useState(false);

  // Sync repo selection with Agent's active workspace repo when available
  useEffect(() => {
    if (activeRepoPath) {
      const matched = repos.find(r => r.path === activeRepoPath);
      if (matched && matched.id !== gitRepo) {
        setGitRepo(matched.id);
        return;
      }
    }
    if (!gitRepo && repos.length > 0) {
      setGitRepo(repos[0].id);
    }
  }, [activeRepoPath, repos, gitRepo]);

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
    if (gitRepo) {
      void loadGitReview(gitRepo, gitDiffMode);
    }
  }, [gitRepo, gitDiffMode, loadGitReview]);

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
      setGitDiffMode('staged');
      await loadGitReview(gitRepo, 'staged');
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

  if (repos.length === 0) {
    return (
      <div className="agent-rail-body">
        <p className="muted" style={{ fontSize: 12.5, padding: '8px 4px' }}>
          No repositories discovered yet. Add a folder rule in Permissions to inspect Git diffs and create guarded commits here.
        </p>
      </div>
    );
  }

  return (
    <div className="agent-rail-body">
      <div className="agent-git-controls">
        <select
          aria-label="Git Repository"
          value={gitRepo}
          onChange={e => setGitRepo(e.target.value)}
        >
          {repos.map(r => (
            <option key={r.id} value={r.id}>{r.id}</option>
          ))}
        </select>

        <div className="row-between" style={{ gap: 6 }}>
          <div className="row" style={{ gap: 4 }}>
            <button
              type="button"
              className={`btn btn-sm ${gitDiffMode === 'working' ? 'btn-primary' : ''}`}
              onClick={() => setGitDiffMode('working')}
            >
              Working
            </button>
            <button
              type="button"
              className={`btn btn-sm ${gitDiffMode === 'staged' ? 'btn-primary' : ''}`}
              onClick={() => setGitDiffMode('staged')}
            >
              Staged
            </button>
          </div>
          <div className="row" style={{ gap: 4 }}>
            <button
              type="button"
              className="btn btn-sm"
              onClick={onToggleWide}
              title={wide ? 'Narrow rail' : 'Expand diff width'}
            >
              {wide ? 'Compact' : 'Expand'}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={!gitRepo || gitLoading}
              onClick={() => void loadGitReview(gitRepo, gitDiffMode)}
            >
              {gitLoading ? '…' : 'Reload'}
            </button>
          </div>
        </div>
      </div>

      {gitStatusData && (
        <div className="agent-git-meta">
          <span className="mono">
            <strong>{String(gitStatusData.result?.branch || 'detached')}</strong>
            {' · '}
            {String(gitStatusData.result?.head || '—').slice(0, 8)}
          </span>
          <span className={gitStatusData.protectedBranch ? 'status-text status-deny' : 'status-text status-allow'}>
            {gitStatusData.protectedBranch ? 'Protected' : 'Commit OK'}
          </span>
        </div>
      )}

      {gitStatusData?.protectedBranch && (
        <div className="muted" style={{ fontSize: 11.5, lineHeight: 1.4 }}>
          Protected branch (<code className="mono">main</code>/<code className="mono">master</code>/<code className="mono">release/*</code>) — switch to a feature or <code className="mono">review/*</code> branch to commit.
        </div>
      )}

      <pre className="code-block diff-pre agent-git-diff">
        {gitLoading ? 'Loading git diff…' : (gitDiffText || 'No diff lines.')}
      </pre>

      <form className="agent-git-form" onSubmit={handleGitStage}>
        <label className="agent-section-label" htmlFor="agent-git-stage-input">Stage Explicit Paths</label>
        <div className="row" style={{ gap: 6 }}>
          <input
            id="agent-git-stage-input"
            type="text"
            value={stagePaths}
            onChange={e => setStagePaths(e.target.value)}
            placeholder="src/App.tsx, README.md"
            style={{ flex: 1, minWidth: 0 }}
          />
          <button type="submit" className="btn btn-sm" disabled={gitBusy || !gitRepo || !stagePaths.trim()}>
            Stage
          </button>
        </div>
      </form>

      <form className="agent-git-form" onSubmit={handleGitCommit}>
        <label className="agent-section-label" htmlFor="agent-git-commit-input">Guarded Commit (Rank 2)</label>
        <div className="row" style={{ gap: 6 }}>
          <input
            id="agent-git-commit-input"
            type="text"
            value={commitMessage}
            onChange={e => setCommitMessage(e.target.value)}
            placeholder="feat: describe verified change"
            style={{ flex: 1, minWidth: 0 }}
          />
          <button
            type="submit"
            className="btn btn-primary btn-sm"
            disabled={gitBusy || !gitRepo || !commitMessage.trim() || Boolean(gitStatusData?.protectedBranch)}
          >
            Commit
          </button>
        </div>
      </form>

      <div className="agent-git-form">
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          style={{ alignSelf: 'flex-start', padding: 0 }}
          onClick={() => setShowReviewPush(v => !v)}
        >
          {showReviewPush ? 'Hide Review Push' : 'Push to review/* branch…'}
        </button>
        {showReviewPush && (
          <form className="section-stack" style={{ gap: 6, marginTop: 6 }} onSubmit={handleGitPushReview}>
            <div className="row" style={{ gap: 6 }}>
              <input
                type="text"
                value={pushRemote}
                onChange={e => setPushRemote(e.target.value)}
                placeholder="origin"
                style={{ width: 78 }}
                aria-label="Git remote"
              />
              <input
                type="text"
                value={reviewBranch}
                onChange={e => setReviewBranch(e.target.value)}
                placeholder="review/maple-changes"
                style={{ flex: 1, minWidth: 0 }}
                aria-label="Target review branch"
              />
            </div>
            <button
              type="submit"
              className="btn btn-sm"
              disabled={gitBusy || !gitRepo || !reviewBranch.trim().startsWith('review/') || Boolean(gitStatusData?.protectedBranch)}
            >
              Non-Force Push to review/*
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
