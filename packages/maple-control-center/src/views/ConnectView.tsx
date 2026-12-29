import { useState } from 'react';
import type { ConfirmRequest } from '../components/ConfirmDialog';
import { DesktopControlGrantPanel } from '../features/desktop/DesktopControlGrantPanel';
import { FreefallBridgePanel } from '../features/desktop/FreefallBridgePanel';
import { NocaDesktopPanel } from '../features/desktop/NocaDesktopPanel';
import { BrowserExtensionPanel } from '../features/mcp/BrowserExtensionPanel';
import { ChatGptTunnelPanel } from '../features/mcp/ChatGptTunnelPanel';
import { DevicesConnectivityPanel } from '../features/mcp/DevicesConnectivityPanel';
import { McpView } from '../features/mcp/McpView';
import { PluginsHubPanel } from '../features/mcp/PluginsHubPanel';
import { ProvidersView } from './ProvidersView';

type ConnectSubTab = 'connections' | 'freefall' | 'models' | 'more';

export function ConnectView({
  onError,
  onInfo,
  requestConfirm
}: {
  onError: (err: unknown) => void;
  onInfo: (msg: string) => void;
  requestConfirm: (req: ConfirmRequest) => void;
}) {
  const [subTab, setSubTab] = useState<ConnectSubTab>('connections');
  const [showMcp, setShowMcp] = useState(false);
  const [showExtension, setShowExtension] = useState(false);

  return (
    <div className="section-stack">
      <div className="page-header">
        <div>
          <h2>Connect</h2>
          <p>Connect ChatGPT, web chats, your desktop bridge, and local AI models.</p>
        </div>
      </div>

      <div className="subtabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'connections'}
          className={`subtab ${subTab === 'connections' ? 'active' : ''}`}
          onClick={() => setSubTab('connections')}
        >
          Connections
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'freefall'}
          className={`subtab ${subTab === 'freefall' ? 'active' : ''}`}
          onClick={() => setSubTab('freefall')}
        >
          Desktop (NOCA)
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'models'}
          className={`subtab ${subTab === 'models' ? 'active' : ''}`}
          onClick={() => setSubTab('models')}
        >
          Models
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'more'}
          className={`subtab ${subTab === 'more' ? 'active' : ''}`}
          onClick={() => setSubTab('more')}
        >
          More
        </button>
      </div>

      {subTab === 'connections' && (
        <div className="section-stack">
          <ChatGptTunnelPanel onError={onError} onInfo={onInfo} requestConfirm={requestConfirm} />

          <section className="panel">
            <div className="panel-header">
              <div>
                <h3>MCP Servers &amp; OAuth Clients</h3>
                <p className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>
                  Standard Streamable HTTP endpoint (`127.0.0.1:47821/mcp`), proxy (`127.0.0.1:3006/mcp`), and paired clients.
                </p>
              </div>
              <button type="button" className="btn btn-sm" onClick={() => setShowMcp(v => !v)}>
                {showMcp ? 'Hide' : 'Manage MCP'}
              </button>
            </div>
            {showMcp && (
              <div style={{ marginTop: 14 }}>
                <McpView embedded onError={onError} onInfo={onInfo} requestConfirm={requestConfirm} />
              </div>
            )}
          </section>

          <section className="panel">
            <div className="panel-header">
              <div>
                <h3>Browser Extension (MV3)</h3>
                <p className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>
                  Side panel for web chats without native MCP (DeepSeek, Gemini, AI Studio).
                </p>
              </div>
              <button type="button" className="btn btn-sm" onClick={() => setShowExtension(v => !v)}>
                {showExtension ? 'Hide' : 'Configure'}
              </button>
            </div>
            {showExtension && (
              <div style={{ marginTop: 14 }}>
                <BrowserExtensionPanel onError={onError} onInfo={onInfo} requestConfirm={requestConfirm} />
              </div>
            )}
          </section>
        </div>
      )}

      {subTab === 'freefall' && (
        <div className="section-stack">
          <DesktopControlGrantPanel onError={onError} onInfo={onInfo} requestConfirm={requestConfirm} />
          <NocaDesktopPanel onError={onError} onInfo={onInfo} />
          <details className="panel">
            <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Legacy Fallback (Freefall Bridge)</summary>
            <div style={{ marginTop: 12 }}>
              <FreefallBridgePanel onError={onError} onInfo={onInfo} requestConfirm={requestConfirm} />
            </div>
          </details>
        </div>
      )}

      {subTab === 'models' && (
        <ProvidersView onError={onError} onInfo={onInfo} requestConfirm={requestConfirm} />
      )}

      {subTab === 'more' && (
        <div className="section-stack">
          <PluginsHubPanel onError={onError} onInfo={onInfo} requestConfirm={requestConfirm} />
          <div className="section-stack" style={{ gap: 8 }}>
            <div className="row" style={{ gap: 8, alignItems: 'center' }}>
              <h3 style={{ fontSize: 13.5 }}>Mobile Companion (Android)</h3>
              <span className="badge badge-neutral">On Hold</span>
            </div>
            <DevicesConnectivityPanel onError={onError} onInfo={onInfo} requestConfirm={requestConfirm} />
          </div>
        </div>
      )}
    </div>
  );
}
