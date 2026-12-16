import { useState } from 'react';
import type { ConfirmRequest } from '../components/ConfirmDialog';
import { BrowserExtensionPanel } from '../features/mcp/BrowserExtensionPanel';
import { DevicesConnectivityPanel } from '../features/mcp/DevicesConnectivityPanel';
import { McpView } from '../features/mcp/McpView';
import { PluginsHubPanel } from '../features/mcp/PluginsHubPanel';
import { ProvidersView } from './ProvidersView';

type ConnectSubTab = 'providers' | 'mcp' | 'extension' | 'plugins' | 'mobile';

export function ConnectView({
  onError,
  onInfo,
  requestConfirm
}: {
  onError: (err: unknown) => void;
  onInfo: (msg: string) => void;
  requestConfirm: (req: ConfirmRequest) => void;
}) {
  const [subTab, setSubTab] = useState<ConnectSubTab>('providers');

  return (
    <div className="section-stack">
      <div className="page-header">
        <div>
          <h2>Connect</h2>
          <p>
            AI model providers, MCP servers and clients, browser extension pairing, plugins, and paired mobile devices.
          </p>
        </div>
      </div>

      <div className="subtabs" role="tablist">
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
          MCP Servers &amp; Clients
        </button>
        <button
          type="button"
          className={`subtab ${subTab === 'extension' ? 'active' : ''}`}
          onClick={() => setSubTab('extension')}
        >
          Browser Extension
        </button>
        <button
          type="button"
          className={`subtab ${subTab === 'plugins' ? 'active' : ''}`}
          onClick={() => setSubTab('plugins')}
        >
          Plugins Hub
        </button>
        <button
          type="button"
          className={`subtab ${subTab === 'mobile' ? 'active' : ''}`}
          onClick={() => setSubTab('mobile')}
        >
          Mobile Devices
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
