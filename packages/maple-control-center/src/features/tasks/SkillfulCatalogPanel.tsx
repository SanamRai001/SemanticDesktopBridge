import React, { useCallback, useEffect, useState } from 'react';
import {
  api,
  type SkillfulFolder,
  type SkillfulSearchResult,
  type SkillfulSkillDetail,
  type SkillfulSkillSummary,
  type SkillfulSubagentDetail,
  type SkillfulSubagentSummary
} from '../../api';
import type { ConfirmRequest } from '../../components/ConfirmDialog';

type CatalogMode = 'skills' | 'subagents';

export function SkillfulCatalogPanel({
  onError,
  onInfo,
  requestConfirm
}: {
  onError: (err: unknown) => void;
  onInfo: (msg: string) => void;
  requestConfirm: (req: ConfirmRequest) => void;
}) {
  const [mode, setMode] = useState<CatalogMode>('skills');
  const [folders, setFolders] = useState<SkillfulFolder[]>([]);
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [skills, setSkills] = useState<SkillfulSkillSummary[]>([]);
  const [subagents, setSubagents] = useState<SkillfulSubagentSummary[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SkillfulSearchResult[] | null>(null);
  const [loading, setLoading] = useState(true);

  // Folder form
  const [newFolderName, setNewFolderName] = useState('');

  // Skill editor state
  const [skillSlug, setSkillSlug] = useState('');
  const [skillTitle, setSkillTitle] = useState('');
  const [skillDesc, setSkillDesc] = useState('');
  const [skillTags, setSkillTags] = useState('');
  const [skillBody, setSkillBody] = useState('');
  const [skillChangeNote, setSkillChangeNote] = useState('');
  const [selectedSkill, setSelectedSkill] = useState<SkillfulSkillDetail | null>(null);
  const [diffOutput, setDiffOutput] = useState<Array<{ type: string; line: number; text: string }> | null>(null);

  // Subagent editor state
  const [subSlug, setSubSlug] = useState('');
  const [subName, setSubName] = useState('');
  const [subDesc, setSubDesc] = useState('');
  const [subModel, setSubModel] = useState('auto');
  const [subTools, setSubTools] = useState('maple_agent_terminal, maple_skillful_search');
  const [subSkills, setSubSkills] = useState('');
  const [subInstructions, setSubInstructions] = useState('');
  const [selectedSubagent, setSelectedSubagent] = useState<SkillfulSubagentDetail | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [fld, skl, sub] = await Promise.all([
        api.listSkillfulFolders().catch(() => ({ ok: true, folders: [] })),
        api.listSkillfulSkills(selectedFolderId).catch(() => ({ ok: true, skills: [] })),
        api.listSkillfulSubagents(selectedFolderId).catch(() => ({ ok: true, subagents: [] }))
      ]);
      setFolders(fld.folders || []);
      setSkills(skl.skills || []);
      setSubagents(sub.subagents || []);
    } catch (err) {
      onError(err);
    } finally {
      setLoading(false);
    }
  }, [onError, selectedFolderId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    if (!searchQuery.trim()) {
      setSearchResults(null);
      return;
    }
    try {
      const res = await api.searchSkillful({
        q: searchQuery.trim(),
        kind: 'all',
        folders: selectedFolderId ? [selectedFolderId] : []
      });
      setSearchResults(res.results || []);
    } catch (err) {
      onError(err);
    }
  }

  async function handleCreateFolder(e: React.FormEvent) {
    e.preventDefault();
    if (!newFolderName.trim()) return;
    try {
      await api.upsertSkillfulFolder({ name: newFolderName.trim() });
      setNewFolderName('');
      onInfo('Created catalog folder.');
      await load();
    } catch (err) {
      onError(err);
    }
  }

  async function handleSelectSkill(slug: string) {
    try {
      const res = await api.getSkillfulSkill(slug);
      const sk = res.skill;
      setSelectedSkill(sk);
      setSkillSlug(sk.slug);
      setSkillTitle(sk.title);
      setSkillDesc(sk.description);
      setSkillTags(sk.tags.join(', '));
      setSkillBody(sk.body);
      setSkillChangeNote('');
      setDiffOutput(null);
    } catch (err) {
      onError(err);
    }
  }

  async function handleSaveSkill(e: React.FormEvent) {
    e.preventDefault();
    if (!skillTitle.trim() || !skillBody.trim()) return;
    try {
      const res = await api.upsertSkillfulSkill({
        slug: skillSlug.trim() || undefined,
        title: skillTitle.trim(),
        description: skillDesc.trim(),
        folderId: selectedFolderId,
        tags: skillTags.split(',').map(s => s.trim()).filter(Boolean),
        body: skillBody,
        changeNote: skillChangeNote.trim() || undefined
      });
      setSelectedSkill(res.skill);
      setSkillSlug(res.skill.slug);
      onInfo(`Saved skill "${res.skill.slug}" (v${res.skill.currentVersion}).`);
      await load();
    } catch (err) {
      onError(err);
    }
  }

  async function handleComparePrevious() {
    if (!selectedSkill || selectedSkill.currentVersion < 2) return;
    try {
      const res = await api.diffSkillfulSkill(
        selectedSkill.slug,
        selectedSkill.currentVersion - 1,
        selectedSkill.currentVersion
      );
      setDiffOutput(res.diff.hunks);
    } catch (err) {
      onError(err);
    }
  }

  function handleRollbackSkill(version: number) {
    if (!selectedSkill) return;
    requestConfirm({
      title: `Rollback "${selectedSkill.slug}" to v${version}?`,
      description: `Creates a new version restoring the exact SKILL.md body and supporting files from v${version}.`,
      confirmLabel: `Rollback to v${version}`,
      onConfirm: async () => {
        const res = await api.rollbackSkillfulSkill(selectedSkill.slug, version);
        setSelectedSkill(res.skill);
        setSkillBody(res.skill.body);
        onInfo(`Rolled back "${res.skill.slug}" to v${version} (now v${res.skill.currentVersion}).`);
        await load();
      }
    });
  }

  async function handleSelectSubagent(slug: string) {
    try {
      const res = await api.getSkillfulSubagent(slug);
      const a = res.subagent;
      setSelectedSubagent(a);
      setSubSlug(a.slug);
      setSubName(a.name);
      setSubDesc(a.description);
      setSubModel(a.model);
      setSubTools(a.allowedTools.join(', '));
      setSubSkills(a.linkedSkillSlugs.join(', '));
      setSubInstructions(a.instructions);
    } catch (err) {
      onError(err);
    }
  }

  async function handleSaveSubagent(e: React.FormEvent) {
    e.preventDefault();
    if (!subName.trim() || !subInstructions.trim()) return;
    try {
      const res = await api.upsertSkillfulSubagent({
        slug: subSlug.trim() || undefined,
        name: subName.trim(),
        description: subDesc.trim(),
        folderId: selectedFolderId,
        model: subModel.trim() || 'auto',
        allowedTools: subTools.split(',').map(s => s.trim()).filter(Boolean),
        linkedSkillSlugs: subSkills.split(',').map(s => s.trim()).filter(Boolean),
        instructions: subInstructions
      });
      setSelectedSubagent(res.subagent);
      setSubSlug(res.subagent.slug);
      onInfo(`Saved subagent "${res.subagent.slug}" (v${res.subagent.currentVersion}).`);
      await load();
    } catch (err) {
      onError(err);
    }
  }

  async function handleExportBackup() {
    try {
      const res = await api.exportSkillfulBackup();
      const blob = new Blob([JSON.stringify(res.backup, null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `maple-skillful-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      onInfo('Exported Skillful catalog backup.');
    } catch (err) {
      onError(err);
    }
  }

  return (
    <div className="section-stack">
      <div className="panel section-stack">
        <div className="panel-header" style={{ marginBottom: 0 }}>
          <div>
            <h3>Native Skillful Catalog (Folders, Skills, Subagents &amp; Hybrid Search)</h3>
            <p className="panel-subtitle">
              Versioned multi-file <code className="mono">SKILL.md</code> and role-scoped <code className="mono">SUBAGENT.md</code> registries shared across MCP clients, Maple&apos;s Task Agent, and the Browser Extension.
            </p>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button type="button" className="btn btn-sm" onClick={() => void handleExportBackup()}>
              Export Backup
            </button>
            <button type="button" className="btn btn-sm" onClick={() => void load()} disabled={loading}>
              Refresh
            </button>
          </div>
        </div>

        <form className="row" style={{ gap: 8 }} onSubmit={handleSearch}>
          <input
            type="text"
            style={{ flex: 1 }}
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            placeholder="Hybrid stemmed search across Skills & Subagents (typo tolerant)..."
          />
          <button type="submit" className="btn btn-primary">Search</button>
          {searchResults && (
            <button type="button" className="btn" onClick={() => { setSearchQuery(''); setSearchResults(null); }}>
              Clear
            </button>
          )}
        </form>

        {searchResults && (
          <div className="section-stack" style={{ gap: 6 }}>
            <div className="muted" style={{ fontSize: 12 }}>
              {searchResults.length} match(es) for &ldquo;{searchQuery}&rdquo;
            </div>
            {searchResults.map(r => (
              <div key={`${r.kind}:${r.slug}`} className="row-between" style={{ padding: '8px 10px', border: '1px solid var(--border)', borderRadius: 6 }}>
                <div>
                  <span style={{ fontWeight: 600 }}>{r.title}</span>{' '}
                  <span className="muted mono" style={{ fontSize: 11.5 }}>· {r.kind} · {r.slug} · v{r.currentVersion}</span>
                  <div className="muted" style={{ fontSize: 12 }}>{r.snippet}</div>
                </div>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    setMode(r.kind === 'subagent' ? 'subagents' : 'skills');
                    if (r.kind === 'subagent') void handleSelectSubagent(r.slug);
                    else void handleSelectSkill(r.slug);
                  }}
                >
                  Open
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <button
            type="button"
            className={`btn btn-sm ${selectedFolderId === null ? 'btn-primary' : ''}`}
            onClick={() => setSelectedFolderId(null)}
          >
            All Folders
          </button>
          {folders.map(f => (
            <button
              key={f.id}
              type="button"
              className={`btn btn-sm ${selectedFolderId === f.id ? 'btn-primary' : ''}`}
              onClick={() => setSelectedFolderId(f.id)}
            >
              {f.name}
            </button>
          ))}
          <form className="row" style={{ gap: 6, marginLeft: 'auto' }} onSubmit={handleCreateFolder}>
            <input
              type="text"
              value={newFolderName}
              onChange={e => setNewFolderName(e.target.value)}
              placeholder="New folder name"
              style={{ width: 160 }}
            />
            <button type="submit" className="btn btn-sm">Add Folder</button>
          </form>
        </div>

        <div className="subtabs" role="tablist">
          <button type="button" className={`subtab ${mode === 'skills' ? 'active' : ''}`} onClick={() => setMode('skills')}>
            Skills ({skills.length})
          </button>
          <button type="button" className={`subtab ${mode === 'subagents' ? 'active' : ''}`} onClick={() => setMode('subagents')}>
            Subagents ({subagents.length})
          </button>
        </div>
      </div>

      {mode === 'skills' ? (
        <div className="grid-2">
          <div className="panel section-stack">
            <div className="panel-header" style={{ marginBottom: 0 }}>
              <h3>Saved Skills</h3>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setSelectedSkill(null);
                  setSkillSlug('');
                  setSkillTitle('');
                  setSkillDesc('');
                  setSkillTags('');
                  setSkillBody('');
                  setDiffOutput(null);
                }}
              >
                New Skill
              </button>
            </div>
            {skills.length === 0 ? (
              <div className="empty-state">No skills in this folder yet. Author one on the right.</div>
            ) : (
              <div className="section-stack" style={{ gap: 8 }}>
                {skills.map(s => (
                  <div
                    key={s.id}
                    className="row-between"
                    style={{
                      padding: '10px 12px',
                      border: '1px solid var(--border)',
                      borderRadius: 6,
                      background: selectedSkill?.slug === s.slug ? 'var(--accent-soft)' : 'transparent'
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 600 }}>{s.title}</div>
                      <div className="muted mono" style={{ fontSize: 11.5 }}>
                        {s.slug} · v{s.currentVersion} · {s.supportingFileCount} file(s)
                      </div>
                    </div>
                    <button type="button" className="btn btn-sm" onClick={() => void handleSelectSkill(s.slug)}>
                      Edit
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <form className="panel section-stack" onSubmit={handleSaveSkill}>
            <div className="panel-header" style={{ marginBottom: 0 }}>
              <h3>{selectedSkill ? `Edit Skill: ${selectedSkill.slug} (v${selectedSkill.currentVersion})` : 'Create Versioned Skill'}</h3>
              {selectedSkill && selectedSkill.currentVersion >= 2 && (
                <button type="button" className="btn btn-sm" onClick={() => void handleComparePrevious()}>
                  Diff v{selectedSkill.currentVersion - 1} → v{selectedSkill.currentVersion}
                </button>
              )}
            </div>
            <div className="grid-2">
              <label className="field">
                Title
                <input type="text" value={skillTitle} onChange={e => setSkillTitle(e.target.value)} required placeholder="e.g. Safe Git Review" />
              </label>
              <label className="field">
                Slug (optional)
                <input type="text" className="mono" value={skillSlug} onChange={e => setSkillSlug(e.target.value)} placeholder="safe-git-review" />
              </label>
            </div>
            <label className="field">
              Description
              <input type="text" value={skillDesc} onChange={e => setSkillDesc(e.target.value)} placeholder="Short summary for AI discovery" />
            </label>
            <div className="grid-2">
              <label className="field">
                Tags (comma-separated)
                <input type="text" value={skillTags} onChange={e => setSkillTags(e.target.value)} placeholder="git, review, safety" />
              </label>
              <label className="field">
                Version Note
                <input type="text" value={skillChangeNote} onChange={e => setSkillChangeNote(e.target.value)} placeholder="What changed?" />
              </label>
            </div>
            <label className="field">
              SKILL.md Body
              <textarea className="mono" rows={7} value={skillBody} onChange={e => setSkillBody(e.target.value)} required placeholder="Write clear step-by-step instructions for Maple and connected AIs..." />
            </label>
            <div className="row" style={{ gap: 8 }}>
              <button type="submit" className="btn btn-primary">Save Version</button>
              {selectedSkill && selectedSkill.versions.length > 1 && (
                <button type="button" className="btn" onClick={() => handleRollbackSkill(selectedSkill.currentVersion - 1)}>
                  Rollback to v{selectedSkill.currentVersion - 1}
                </button>
              )}
            </div>
            {diffOutput && (
              <pre className="code-block mono" style={{ maxHeight: 180, overflow: 'auto' }}>
                {diffOutput.map(h => `${h.type === 'add' ? '+' : h.type === 'remove' ? '-' : ' '} ${h.text}`).join('\n')}
              </pre>
            )}
          </form>
        </div>
      ) : (
        <div className="grid-2">
          <div className="panel section-stack">
            <div className="panel-header" style={{ marginBottom: 0 }}>
              <h3>Registered Subagents</h3>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setSelectedSubagent(null);
                  setSubSlug('');
                  setSubName('');
                  setSubDesc('');
                  setSubModel('auto');
                  setSubTools('maple_agent_terminal, maple_skillful_search');
                  setSubSkills('');
                  setSubInstructions('');
                }}
              >
                New Subagent
              </button>
            </div>
            {subagents.length === 0 ? (
              <div className="empty-state">No subagents defined yet. Create a role blueprint with explicit tool whitelists.</div>
            ) : (
              <div className="section-stack" style={{ gap: 8 }}>
                {subagents.map(a => (
                  <div key={a.id} className="row-between" style={{ padding: '10px 12px', border: '1px solid var(--border)', borderRadius: 6 }}>
                    <div>
                      <div style={{ fontWeight: 600 }}>{a.name}</div>
                      <div className="muted mono" style={{ fontSize: 11.5 }}>
                        {a.slug} · v{a.currentVersion} · {a.allowedTools.length} tool(s) · model: {a.model}
                      </div>
                    </div>
                    <button type="button" className="btn btn-sm" onClick={() => void handleSelectSubagent(a.slug)}>
                      Edit
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <form className="panel section-stack" onSubmit={handleSaveSubagent}>
            <div className="panel-header" style={{ marginBottom: 0 }}>
              <h3>{selectedSubagent ? `Edit Subagent: ${selectedSubagent.slug}` : 'Create Subagent Blueprint'}</h3>
              {selectedSubagent?.permissionDiff?.privilegeExpanded && (
                <span className="status-text status-ask">
                  Tools expanded: +{selectedSubagent.permissionDiff.added.join(', ')}
                </span>
              )}
            </div>
            <div className="grid-2">
              <label className="field">
                Name
                <input type="text" value={subName} onChange={e => setSubName(e.target.value)} required placeholder="e.g. QA Verifier" />
              </label>
              <label className="field">
                Preferred Model
                <input type="text" className="mono" value={subModel} onChange={e => setSubModel(e.target.value)} />
              </label>
            </div>
            <label className="field">
              Allowed Tools (comma-separated whitelist)
              <input type="text" className="mono" value={subTools} onChange={e => setSubTools(e.target.value)} />
            </label>
            <label className="field">
              Linked Skill Slugs (comma-separated)
              <input type="text" className="mono" value={subSkills} onChange={e => setSubSkills(e.target.value)} placeholder="safe-git-review" />
            </label>
            <label className="field">
              SUBAGENT.md Role Instructions
              <textarea className="mono" rows={6} value={subInstructions} onChange={e => setSubInstructions(e.target.value)} required placeholder="Define responsibilities, verification rules, and boundaries..." />
            </label>
            <div>
              <button type="submit" className="btn btn-primary">Save Subagent</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
