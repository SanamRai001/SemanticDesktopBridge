import { useState } from 'react';
import type { ConfirmRequest } from '../components/ConfirmDialog';
import { F8CapabilitiesPanel } from '../features/tasks/F8CapabilitiesPanel';
import { ScheduledWorkflowsPanel } from '../features/tasks/ScheduledWorkflowsPanel';
import { SkillfulCatalogPanel } from '../features/tasks/SkillfulCatalogPanel';
import type { TabId } from '../navigation';
import { OverviewView } from './OverviewView';

type SystemSubTab = 'skills' | 'workflows' | 'packages' | 'runtime';

export function SystemView({
  onNavigate,
  onError,
  onInfo,
  requestConfirm,
  onSessionInvalidated
}: {
  onNavigate: (tab: TabId) => void;
  onError: (err: unknown) => void;
  onInfo: (msg: string) => void;
  requestConfirm: (req: ConfirmRequest) => void;
  onSessionInvalidated: (msg: string) => void;
}) {
  const [subTab, setSubTab] = useState<SystemSubTab>('skills');

  return (
    <div className="section-stack">
      <div className="page-header">
        <div>
          <h2>System</h2>
          <p>
            Reusable skills, scheduled workflows, capability packages, and runtime health.
          </p>
        </div>
      </div>

      <div className="subtabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'skills'}
          className={`subtab ${subTab === 'skills' ? 'active' : ''}`}
          onClick={() => setSubTab('skills')}
        >
          Skills &amp; Subagents
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'workflows'}
          className={`subtab ${subTab === 'workflows' ? 'active' : ''}`}
          onClick={() => setSubTab('workflows')}
        >
          Workflows
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'packages'}
          className={`subtab ${subTab === 'packages' ? 'active' : ''}`}
          onClick={() => setSubTab('packages')}
        >
          Packages
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'runtime'}
          className={`subtab ${subTab === 'runtime' ? 'active' : ''}`}
          onClick={() => setSubTab('runtime')}
        >
          Runtime &amp; Health
        </button>
      </div>

      {subTab === 'skills' && (
        <SkillfulCatalogPanel onError={onError} onInfo={onInfo} requestConfirm={requestConfirm} />
      )}
      {subTab === 'workflows' && (
        <ScheduledWorkflowsPanel onError={onError} onInfo={onInfo} requestConfirm={requestConfirm} />
      )}
      {subTab === 'packages' && (
        <F8CapabilitiesPanel onError={onError} onInfo={onInfo} requestConfirm={requestConfirm} />
      )}
      {subTab === 'runtime' && (
        <OverviewView
          onNavigate={onNavigate}
          onError={onError}
          onInfo={onInfo}
          requestConfirm={requestConfirm}
          onSessionInvalidated={onSessionInvalidated}
        />
      )}
    </div>
  );
}
