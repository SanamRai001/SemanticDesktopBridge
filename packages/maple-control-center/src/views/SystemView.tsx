import { useState } from 'react';
import type { ConfirmRequest } from '../components/ConfirmDialog';
import { F8CapabilitiesPanel } from '../features/tasks/F8CapabilitiesPanel';
import { ScheduledWorkflowsPanel } from '../features/tasks/ScheduledWorkflowsPanel';
import { SkillfulCatalogPanel } from '../features/tasks/SkillfulCatalogPanel';
import type { TabId } from '../navigation';
import { OverviewView } from './OverviewView';

type SystemSubTab = 'runtime' | 'automation' | 'more';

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
  const [subTab, setSubTab] = useState<SystemSubTab>('runtime');

  return (
    <div className="section-stack">
      <div className="page-header">
        <div>
          <h2>System</h2>
          <p>Runtime health, lifecycle controls, workflows, and reusable skills.</p>
        </div>
      </div>

      <div className="subtabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'runtime'}
          className={`subtab ${subTab === 'runtime' ? 'active' : ''}`}
          onClick={() => setSubTab('runtime')}
        >
          Runtime &amp; Health
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'automation'}
          className={`subtab ${subTab === 'automation' ? 'active' : ''}`}
          onClick={() => setSubTab('automation')}
        >
          Skills &amp; Workflows
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'more'}
          className={`subtab ${subTab === 'more' ? 'active' : ''}`}
          onClick={() => setSubTab('more')}
        >
          Packages
        </button>
      </div>

      {subTab === 'runtime' && (
        <OverviewView
          onNavigate={onNavigate}
          onError={onError}
          onInfo={onInfo}
          requestConfirm={requestConfirm}
          onSessionInvalidated={onSessionInvalidated}
        />
      )}

      {subTab === 'automation' && (
        <div className="section-stack">
          <ScheduledWorkflowsPanel onError={onError} onInfo={onInfo} requestConfirm={requestConfirm} />
          <SkillfulCatalogPanel onError={onError} onInfo={onInfo} requestConfirm={requestConfirm} />
        </div>
      )}

      {subTab === 'more' && (
        <F8CapabilitiesPanel onError={onError} onInfo={onInfo} requestConfirm={requestConfirm} />
      )}
    </div>
  );
}
