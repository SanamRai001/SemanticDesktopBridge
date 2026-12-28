import { useState } from 'react';
import type { ConfirmRequest } from '../components/ConfirmDialog';
import { BrowserExtensionPanel } from '../features/mcp/BrowserExtensionPanel';
import { ChatGptTunnelPanel } from '../features/mcp/ChatGptTunnelPanel';
import { DevicesConnectivityPanel } from '../features/mcp/DevicesConnectivityPanel';
import { McpView } from '../features/mcp/McpView';
import { PluginsHubPanel } from '../features/mcp/PluginsHubPanel';
import { FreefallBridgePanel } from '../features/desktop/FreefallBridgePanel';
import { ProvidersView } from './ProvidersView';

type ConnectSubTab = 'tunnel' | 'extension' | 'providers' | 'mcp' | 'plugins' | 'mobile' | 'freefall';

export function ConnectView({
  onError,
  onInfo,
  requestConfirm
}: {
  onError: (err: unknown) => void;
  onInfo: (msg: string) => void;
  requestConfirm: (req: ConfirmRequest) => void;
}) {
  const [subTab, setSubTab] = useState<ConnectSubTab>('tunnel');

  return (
    <div className="section-stack">
      <div className="page-header">
        <div>
          <h2>Connect</h2>
          <p>Choose one way to connect an AI to your PC.</p>
        </div>
      </div>

      <div className="grid-3" style={{ gap: 10 }}>
        <button
          type="button"
          className={`card ${subTab === 'tunnel' ? 'nav-item active' : ''}`}
          style={{ textAlign: 'left', cursor: 'pointer', padding: 12 }}
          onClick={() => setSubTab('tunnel')}
        >
          <strong>ChatGPT Tunnel</strong> <span className="badge badge-allow">Active Path</span>
          <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
            Start/stop the live ChatGPT tunnel using your saved DPAPI key.
          </div>
        </button>
        <button
          type="button"
          className={`card ${subTab === 'mcp' ? 'nav-item active' : ''}`}
          style={{ textAlign: 'left', cursor: 'pointer', padding: 12 }}
          onClick={() => setSubTab('mcp')}
        >
          <strong>MCP + OAuth</strong>
          <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
            Standard HTTPS connection for ChatGPT, Gemini, and Claude.
          </div>
        </button>
        <button
          type="button"
          className={`card ${subTab === 'extension' ? 'nav-item active' : ''}`}
          style={{ textAlign: 'left', cursor: 'pointer', padding: 12 }}
          onClick={() => setSubTab('extension')}
        >
          <strong>Browser Extension</strong>
          <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
            Side panel for web chats without MCP (DeepSeek, Gemini, AI Studio).
          </div>
        </button>
      </div>

      <div className="subtabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'tunnel'}
          className={`subtab ${subTab === 'tunnel' ? 'active' : ''}`}
          onClick={() => setSubTab('tunnel')}
        >
          ChatGPT Tunnel
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'mcp'}
          className={`subtab ${subTab === 'mcp' ? 'active' : ''}`}
          onClick={() => setSubTab('mcp')}
        >
          MCP Servers
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'extension'}
          className={`subtab ${subTab === 'extension' ? 'active' : ''}`}
          onClick={() => setSubTab('extension')}
        >
          Browser Extension
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'providers'}
          className={`subtab ${subTab === 'providers' ? 'active' : ''}`}
          onClick={() => setSubTab('providers')}
        >
          Local / Cloud Models
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'plugins'}
          className={`subtab ${subTab === 'plugins' ? 'active' : ''}`}
          onClick={() => setSubTab('plugins')}
        >
          Plugins
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'freefall'}
          className={`subtab ${subTab === 'freefall' ? 'active' : ''}`}
          onClick={() => setSubTab('freefall')}
        >
          Desktop (Freefall)
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'mobile'}
          className={`subtab ${subTab === 'mobile' ? 'active' : ''}`}
          onClick={() => setSubTab('mobile')}
        >
          Mobile
        </button>
      </div>

      {subTab === 'tunnel' && (
        <ChatGptTunnelPanel onError={onError} onInfo={onInfo} requestConfirm={requestConfirm} />
      )}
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
      {subTab === 'freefall' && (
        <FreefallBridgePanel onError={onError} onInfo={onInfo} requestConfirm={requestConfirm} />
      )}
      {subTab === 'mobile' && (
        <DevicesConnectivityPanel onError={onError} onInfo={onInfo} requestConfirm={requestConfirm} />
      )}
    </div>
  );
}
