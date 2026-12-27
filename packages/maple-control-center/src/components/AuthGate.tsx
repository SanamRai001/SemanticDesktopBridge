import React, { useEffect, useState } from 'react';
import { api } from '../api';
import { LifecycleControls } from '../LifecycleControls';

export function AuthGate({
  notice,
  theme,
  onToggleTheme,
  onAuthenticated,
  onOpenMyMaple,
  onError
}: {
  notice: string | null;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onAuthenticated: () => void;
  onOpenMyMaple: () => void;
  onError: (err: unknown) => void;
}) {
  const [token, setToken] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [previewAvailable, setPreviewAvailable] = useState(false);
  const [connectingPreview, setConnectingPreview] = useState(false);

  useEffect(() => {
    let active = true;
    void api.getPreviewStatus().then(res => {
      if (active && res.devPreviewAvailable) {
        setPreviewAvailable(true);
      }
    });
    return () => { active = false; };
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!token.trim()) return;
    setSubmitting(true);
    setLocalError(null);
    try {
      await api.login(token.trim());
      setToken('');
      onAuthenticated();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sign-in failed.';
      setLocalError(msg);
      onError(err);
    } finally {
      setSubmitting(false);
    }
  }

  async function handlePreviewConnect() {
    setConnectingPreview(true);
    setLocalError(null);
    try {
      await api.loginPreview();
      onAuthenticated();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not connect to local preview Gateway.';
      setLocalError(msg);
      onError(err);
    } finally {
      setConnectingPreview(false);
    }
  }

  return (
    <div className="auth-page">
      <div className="auth-shell">
        <div className="row-between">
          <div className="row">
            <img
              src="/assets/aistudio/maple-app-light-512_358f78c3.png"
              alt="Maple"
              className="brand-logo-lg"
              referrerPolicy="no-referrer"
            />
            <div>
              <div className="brand-title">Maple Control Center</div>
              <div className="brand-sub">Loopback-only owner console</div>
            </div>
          </div>
          <div className="row">
            <button type="button" className="btn btn-sm" onClick={onOpenMyMaple}>
              My Maple
            </button>
            <button type="button" className="btn btn-sm" onClick={onToggleTheme}>
              {theme === 'dark' ? 'Light' : 'Dark'}
            </button>
          </div>
        </div>

        {previewAvailable && (
          <div className="panel section-stack">
            <div className="row-between">
              <div>
                <h3>Local Dev Gateway Ready</h3>
                <p className="panel-subtitle">
                  An embedded loopback Maple Gateway is running on <code className="mono">127.0.0.1</code> for this dev session.
                </p>
              </div>
              <button
                type="button"
                className="btn btn-primary"
                disabled={connectingPreview}
                onClick={() => void handlePreviewConnect()}
              >
                {connectingPreview ? 'Connecting…' : 'Enter Control Center'}
              </button>
            </div>
          </div>
        )}

        <form className="panel section-stack" onSubmit={handleSubmit}>
          <div>
            <h2>Owner Sign-In</h2>
            <p className="panel-subtitle">
              Paste the local access token saved in{' '}
              <code className="mono" style={{ overflowWrap: 'anywhere', whiteSpace: 'normal', display: 'inline-block' }}>%LOCALAPPDATA%\Maple\maple-control-bootstrap.token</code>.
              Your session stays on this PC only.
            </p>
          </div>

          {notice && <div className="banner banner-info" style={{ marginBottom: 0 }}>{notice}</div>}
          {localError && <div className="banner banner-error" style={{ marginBottom: 0 }}>{localError}</div>}

          <label className="field">
            Bootstrap Token
            <input
              type="password"
              value={token}
              onChange={e => setToken(e.target.value)}
              placeholder="Paste mctl_… token from maple-control-bootstrap.token"
              autoComplete="off"
              autoFocus={!previewAvailable}
            />
          </label>

          <div className="row-between">
            <span className="muted" style={{ fontSize: 12 }}>
              CLI parity: <code className="mono">maple status</code>
            </span>
            <button type="submit" className="btn btn-primary" disabled={submitting || !token.trim()}>
              {submitting ? 'Signing in…' : 'Sign In'}
            </button>
          </div>
        </form>

        <LifecycleControls compact />
      </div>
    </div>
  );
}
