import { useState } from 'react';
import type { ConfirmRequest } from '../components/ConfirmDialog';
import { BrowserExtensionPanel } from '../features/mcp/BrowserExtensionPanel';
import { DevicesConnectivityPanel } from '../features/mcp/DevicesConnectivityPanel';
import { McpView } from '../features/mcp/McpView';
import { PluginsHubPanel } from '../features/mcp/PluginsHubPanel';
import { ProvidersView } from './ProvidersView';

type ConnectSubTab = 'extension' | 'providers' | 'mcp' | 'plugins' | 'mobile';

export function ConnectView({
  onError,
  onInfo,
  requestConfirm
}: {
  onError: (err: unknown) => void;
  onInfo: (msg: string) => void;
  requestConfirm: (req: ConfirmRequest) => void;
}) {
  const [subTab, setSubTab] = useState<ConnectSubTab>('extension');

  return (
    <div className="section-stack">
      <div className="page-header">
        <div>
          <h2>Connect</h2>
          <p>Connect ChatGPT, Gemini, DeepSeek, local AI models, and MCP tools to your PC.</p>
        </div>
      </div>

      <div className="subtabs" role="tablist">
        <button
          type="button"
          className={`subtab ${subTab === 'extension' ? 'active' : ''}`}
          onClick={() => setSubTab('extension')}
        >
          Web AI Bridge
        </button>
        <button
          type="button"
          className={`subtab ${subTab === 'providers' ? 'active' : ''}`}
          onClick={() => setSubTab('providers')}
        >
          AI Providers
        </button>
        <button
          type="button"
          className={`subtab ${subTab === 'mcp' ? 'active' : ''}`}
          onClick={() => setSubTab('mcp')}
        >
          MCP Servers
        </button>
        <button
          type="button"
          className={`subtab ${subTab === 'plugins' ? 'active' : ''}`}
          onClick={() => setSubTab('plugins')}
        >
          Plugins
        </button>
        <button
          type="button"
          className={`subtab ${subTab === 'mobile' ? 'active' : ''}`}
          onClick={() => setSubTab('mobile')}
        >
          Mobile
        </button>
      </div>

      {subTab === 'providers' && (
        <ProvidersView onError={onError} onInfo={onInfo} requestConfirm={requestConfirm} />
      )}
      {subTab === 'mcp' && (
        <McpView embedded onError={onError} onInfo={onInfo} requestConfirm={requestConfirm} />
      )}
      {subTab === 'extension' && (
        <BrowserExtensionPanel onError={onError} onInfo={onInfo} requestConfirm={requestConfirm} />
      )}
      {subTab === 'plugins' && (
        <PluginsHubPanel onError={onError} onInfo={onInfo} requestConfirm={requestConfirm} />
      )}
      {subTab === 'mobile' && (
        <DevicesConnectivityPanel onError={onError} onInfo={onInfo} requestConfirm={requestConfirm} />
      )}
    </div>
  );
}
