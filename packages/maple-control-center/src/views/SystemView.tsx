import { useState } from 'react';
import type { ConfirmRequest } from '../components/ConfirmDialog';
import { F8CapabilitiesPanel } from '../features/tasks/F8CapabilitiesPanel';
import { ScheduledWorkflowsPanel } from '../features/tasks/ScheduledWorkflowsPanel';
import { SkillfulCatalogPanel } from '../features/tasks/SkillfulCatalogPanel';
import type { TabId } from '../navigation';
import { OverviewView } from './OverviewView';
import { TasksView } from './TasksView';

type SystemSubTab = 'skills' | 'workflows' | 'packages' | 'runtime' | 'legacy';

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
  const [showAdvancedLegacy, setShowAdvancedLegacy] = useState(false);

  return (
    <div className="section-stack">
      <div className="page-header">
        <div>
          <h2>System &amp; Automations</h2>
          <p>
            Reusable skills, subagents, scheduled workflows, capability packages, and host runtime controls.
          </p>
        </div>
        <div className="row">
          <button
            type="button"
            className={`btn ${showAdvancedLegacy ? 'btn-primary' : ''}`}
            aria-pressed={showAdvancedLegacy}
            onClick={() => {
              setShowAdvancedLegacy(prev => {
                const next = !prev;
                if (!next && subTab === 'legacy') setSubTab('skills');
                return next;
              });
            }}
          >
            {showAdvancedLegacy ? 'Hide Advanced & Legacy' : 'Advanced & Legacy'}
          </button>
        </div>
      </div>

      <div className="subtabs" role="tablist">
        <button
          type="button"
          className={`subtab ${subTab === 'skills' ? 'active' : ''}`}
          onClick={() => setSubTab('skills')}
        >
          Skills &amp; Subagents
        </button>
        <button
          type="button"
          className={`subtab ${subTab === 'workflows' ? 'active' : ''}`}
          onClick={() => setSubTab('workflows')}
        >
          Workflows
        </button>
        <button
          type="button"
          className={`subtab ${subTab === 'packages' ? 'active' : ''}`}
          onClick={() => setSubTab('packages')}
        >
          Packages
        </button>
        <button
          type="button"
          className={`subtab ${subTab === 'runtime' ? 'active' : ''}`}
          onClick={() => setSubTab('runtime')}
        >
          Runtime &amp; Health
        </button>
        {showAdvancedLegacy && (
          <button
            type="button"
            className={`subtab ${subTab === 'legacy' ? 'active' : ''}`}
            onClick={() => setSubTab('legacy')}
          >
            Legacy Tasks &amp; Specialists
          </button>
        )}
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
      {subTab === 'legacy' && showAdvancedLegacy && (
        <TasksView onError={onError} onInfo={onInfo} requestConfirm={requestConfirm} />
      )}
    </div>
  );
}
