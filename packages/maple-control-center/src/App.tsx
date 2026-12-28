import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from './api';
import { AuthGate } from './components/AuthGate';
import { ConfirmDialog, type ConfirmRequest } from './components/ConfirmDialog';
import { ToastStack, type ToastItem } from './components/ToastStack';
import { MyMapleWorkspace } from './features/workspace/MyMapleWorkspace';
import { normalizeTabId, PRIMARY_NAV_ITEMS, type TabId } from './navigation';
import { AgentView } from './views/AgentView';
import { ConnectView } from './views/ConnectView';
import { HomeView } from './views/HomeView';
import { PermissionsView } from './views/PermissionsView';
import { SystemView } from './views/SystemView';

function formatError(err: unknown): string {
  if (err instanceof ApiError) {
    return err.guidance || err.reason || err.code;
  }
  if (err instanceof Error) return err.message;
  return 'An unexpected error occurred.';
}

function getInitialTheme(): 'light' | 'dark' {
  try {
    const saved = window.localStorage.getItem('maple_theme');
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {}
  return 'light';
}

export default function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>(getInitialTheme);
  const [surface, setSurface] = useState<'control-center' | 'my-maple'>(() => {
    try {
      const saved = window.sessionStorage.getItem('maple_surface');
      if (saved === 'control-center' || saved === 'my-maple') return saved;
    } catch {}
    return 'my-maple';
  });
  const [authenticated, setAuthenticated] = useState(false);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<TabId>(() => {
    try {
      const h = window.location.hash.replace(/^#/, '');
      if (h) return normalizeTabId(h);
    } catch {}
    return 'home';
  });
  const [handoffAgentSessionId, setHandoffAgentSessionId] = useState<string | null>(null);

  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [confirmReq, setConfirmReq] = useState<ConfirmRequest | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [pendingOAuth, setPendingOAuth] = useState<Array<{
    id: string;
    clientName: string;
    oauthClientId: string;
    preferredMapleClientId: string;
    mapleClients: Array<{ clientId: string; name: string; shared: boolean }>;
    resource: string;
  }>>([]);
  const [oauthChoice, setOauthChoice] = useState<Record<string, string>>({});
  const [oauthBusy, setOauthBusy] = useState(false);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      window.localStorage.setItem('maple_theme', theme);
    } catch {}
  }, [theme]);

  useEffect(() => {
    document.title = surface === 'my-maple' ? 'Maple' : 'Maple — Settings';
    try {
      window.sessionStorage.setItem('maple_surface', surface);
    } catch {}
  }, [surface]);

  useEffect(() => {
    api.setUnauthorizedHandler(() => {
      setAuthenticated(false);
      setAuthNotice('Your owner session expired or the Gateway restarted. Sign in again to continue.');
    });
  }, []);

  useEffect(() => {
    if (!authenticated) {
      setPendingOAuth([]);
      return;
    }
    let active = true;
    const poll = async () => {
      try {
        const res = await api.listPendingOAuth();
        if (active) setPendingOAuth(Array.isArray(res.pending) ? res.pending : []);
      } catch {}
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 2000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [authenticated]);

  // Quietly establish a local dev preview session in the background if available
  // so My Maple syncs seamlessly without blocking the default dashboard.
  useEffect(() => {
    let active = true;
    try {
      if (window.sessionStorage.getItem('maple_signed_out') === '1') return;
    } catch {}
    void api.getPreviewStatus().then(async res => {
      if (!active || !res.devPreviewAvailable) return;
      try {
        await api.loginPreview();
        if (active) setAuthenticated(true);
      } catch {
        // Stay gracefully in local mode
      }
    }).catch(() => {});
    return () => { active = false; };
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme(prev => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  const pushToast = useCallback((tone: 'info' | 'error', message: string) => {
    const id = `t_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    setToasts(prev => [...prev.slice(-3), { id, tone, message }]);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts(prev => prev.filter(t => t.id !== id));
  }, []);

  const handleError = useCallback((err: unknown) => {
    if (err instanceof ApiError && err.status === 401) return;
    pushToast('error', formatError(err));
  }, [pushToast]);

  const handleInfo = useCallback((msg: string) => {
    pushToast('info', msg);
  }, [pushToast]);

  const handleSessionInvalidated = useCallback((msg: string) => {
    api.setCsrfToken(null);
    setAuthenticated(false);
    setAuthNotice(msg);
  }, []);

  const handleLogout = useCallback(async () => {
    try { window.sessionStorage.setItem('maple_signed_out', '1'); } catch {}
    await api.logout();
    setAuthenticated(false);
    setAuthNotice('Signed out cleanly.');
    setToasts([]);
  }, []);

  const executeConfirm = useCallback(async () => {
    if (!confirmReq) return;
    setConfirmBusy(true);
    try {
      await confirmReq.onConfirm();
      setConfirmReq(null);
    } catch (err) {
      handleError(err);
      setConfirmReq(null);
    } finally {
      setConfirmBusy(false);
    }
  }, [confirmReq, handleError]);

  const handleOpenAgent = useCallback((sessionId?: string | null) => {
    setHandoffAgentSessionId(sessionId || null);
    setActiveTab('agent');
    setSurface('control-center');
  }, []);

  if (surface === 'my-maple') {
    return (
      <MyMapleWorkspace
        gatewayConnected={authenticated}
        theme={theme}
        onToggleTheme={toggleTheme}
        onSwitchToControlCenter={() => setSurface('control-center')}
        onOpenAgent={handleOpenAgent}
        onError={handleError}
        onInfo={handleInfo}
      />
    );
  }

  if (!authenticated) {
    return (
      <AuthGate
        notice={authNotice}
        theme={theme}
        onToggleTheme={toggleTheme}
        onAuthenticated={() => {
          try { window.sessionStorage.removeItem('maple_signed_out'); } catch {}
          setAuthenticated(true);
          setAuthNotice(null);
          setToasts([]);
        }}
        onOpenMyMaple={() => setSurface('my-maple')}
        onError={handleError}
      />
    );
  }

  const currentNav = PRIMARY_NAV_ITEMS.find(n => n.id === activeTab) || PRIMARY_NAV_ITEMS[0];

  return (
    <div className="app-shell">
      <aside className="sidebar" aria-label="Maple navigation">
        <div className="brand-row">
          <img
            src="/assets/aistudio/maple-app-light-512_358f78c3.png"
            alt="Maple"
            className="brand-logo"
            referrerPolicy="no-referrer"
          />
          <div>
            <div className="brand-title">Maple</div>
            <div className="brand-sub">Control Center</div>
          </div>
        </div>

        <nav className="nav-list">
          {PRIMARY_NAV_ITEMS.map(item => (
            <button
              key={item.id}
              type="button"
              aria-current={activeTab === item.id ? 'page' : undefined}
              className={`nav-item ${activeTab === item.id ? 'active' : ''}`}
              onClick={() => {
                setActiveTab(item.id);
                try { window.location.hash = item.id; } catch {}
              }}
            >
              <svg className="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                {item.id === 'home' && <><path d="M3 10.5 12 3l9 7.5" /><path d="M5 10v10h14V10" /></>}
                {item.id === 'connect' && <><path d="M10 13a5 5 0 0 0 7.07 0l2.12-2.12a5 5 0 0 0-7.07-7.07L11 4.93" /><path d="M14 11a5 5 0 0 0-7.07 0l-2.12 2.12a5 5 0 0 0 7.07 7.07L13 19.07" /></>}
                {item.id === 'permissions' && <><path d="M12 3 4.5 6.5v5.5c0 4.5 3.1 8.5 7.5 9.5 4.4-1 7.5-5 7.5-9.5V6.5L12 3Z" /><path d="m9.5 12 1.8 1.8 3.4-3.6" /></>}
                {item.id === 'agent' && <><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z" /></>}
                {item.id === 'system' && <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.77 1.02 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" /></>}
              </svg>
              <span>{item.label}</span>
            </button>
          ))}
        </nav>

        <div className="sidebar-footer">
          <button type="button" className="btn btn-primary btn-sm" onClick={() => setSurface('my-maple')}>
            My Maple
          </button>
          <button type="button" className="btn btn-sm" onClick={toggleTheme}>
            {theme === 'dark' ? 'Light Theme' : 'Dark Theme'}
          </button>
          <button type="button" className="btn btn-sm" onClick={() => void handleLogout()}>
            Sign Out
          </button>
        </div>
      </aside>

      <div className="main-column">
        <header className="topbar">
          <div className="topbar-left">
            <span className="topbar-crumb">Maple</span>
            <span className="meta-sep">/</span>
            <span className="topbar-title">{currentNav.label}</span>
          </div>
        </header>

        <main className="main-content">
          {pendingOAuth.map(req => {
            const selectedId = oauthChoice[req.id] || req.preferredMapleClientId || req.mapleClients[0]?.clientId || '';
            return (
              <div key={req.id} className="banner banner-info" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }} role="alert">
                <div>
                  <strong>Remote AI Account Linking Request:</strong>{' '}
                  <span>{req.clientName || req.oauthClientId}</span> wants to link to your local Maple MCP Hub (<code className="mono">{req.resource}</code>).
                </div>
                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <select
                    value={selectedId}
                    onChange={e => setOauthChoice(prev => ({ ...prev, [req.id]: e.target.value }))}
                    style={{ maxWidth: 280 }}
                  >
                    {req.mapleClients.map(c => (
                      <option key={c.clientId} value={c.clientId}>
                        {c.name} ({c.clientId}){c.shared ? ' [SHARED]' : ''}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={oauthBusy || !selectedId}
                    onClick={async () => {
                      setOauthBusy(true);
                      try {
                        await api.decidePendingOAuth(req.id, 'approve', selectedId);
                        setPendingOAuth(prev => prev.filter(x => x.id !== req.id));
                        handleInfo(`Approved Remote OAuth link for ${req.clientName || req.oauthClientId} -> ${selectedId}.`);
                      } catch (err) {
                        handleError(err);
                      } finally {
                        setOauthBusy(false);
                      }
                    }}
                  >
                    Approve Account Link
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    disabled={oauthBusy}
                    onClick={async () => {
                      setOauthBusy(true);
                      try {
                        await api.decidePendingOAuth(req.id, 'deny');
                        setPendingOAuth(prev => prev.filter(x => x.id !== req.id));
                        handleInfo(`Denied Remote OAuth link for ${req.clientName || req.oauthClientId}.`);
                      } catch (err) {
                        handleError(err);
                      } finally {
                        setOauthBusy(false);
                      }
                    }}
                  >
                    Deny
                  </button>
                </div>
              </div>
            );
          })}

          {activeTab === 'home' && (
            <HomeView
              onNavigate={tab => {
                setActiveTab(tab);
                try { window.location.hash = tab; } catch {}
              }}
              onError={handleError}
              onInfo={handleInfo}
              requestConfirm={setConfirmReq}
            />
          )}

          {activeTab === 'agent' && (
            <AgentView
              initialSessionId={handoffAgentSessionId}
              onClearInitialSession={() => setHandoffAgentSessionId(null)}
              onError={handleError}
              onInfo={handleInfo}
              requestConfirm={setConfirmReq}
            />
          )}

          {activeTab === 'permissions' && (
            <PermissionsView
              onError={handleError}
              onInfo={handleInfo}
              requestConfirm={setConfirmReq}
            />
          )}

          {activeTab === 'connect' && (
            <ConnectView
              onError={handleError}
              onInfo={handleInfo}
              requestConfirm={setConfirmReq}
            />
          )}

          {activeTab === 'system' && (
            <SystemView
              onNavigate={setActiveTab}
              onError={handleError}
              onInfo={handleInfo}
              requestConfirm={setConfirmReq}
              onSessionInvalidated={handleSessionInvalidated}
            />
          )}
        </main>
      </div>

      <ConfirmDialog
        request={confirmReq}
        busy={confirmBusy}
        onCancel={() => setConfirmReq(null)}
        onAccept={() => void executeConfirm()}
      />

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
