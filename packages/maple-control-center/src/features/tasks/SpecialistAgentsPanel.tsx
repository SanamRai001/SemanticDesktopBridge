import React, { useCallback, useEffect, useState } from 'react';
import { api, type SpecialistAgentRecord } from '../../api';

type AgentDomain = 'terminal' | 'browser' | 'desktop';

export function SpecialistAgentsPanel({
  onError,
  onInfo
}: {
  onError: (err: unknown) => void;
  onInfo: (msg: string) => void;
}) {
  const [agents, setAgents] = useState<SpecialistAgentRecord[]>([]);
  const [activeAgent, setActiveAgent] = useState<AgentDomain>('terminal');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [outputJson, setOutputJson] = useState<string>('');

  // Terminal Agent controls
  const [termExe, setTermExe] = useState('node');
  const [termArgs, setTermArgs] = useState('-v');

  // Browser Agent controls
  const [browserUrl, setBrowserUrl] = useState('https://example.com');
  const [browserSelector, setBrowserSelector] = useState('h1');

  // Desktop Agent controls
  const [windowTitle, setWindowTitle] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listSpecialistAgents();
      setAgents(res.agents || []);
    } catch (err) {
      onError(err);
    } finally {
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => {
    void load();
  }, [load]);

  async function runAction(agentId: AgentDomain, action: string, args: Record<string, unknown> = {}) {
    setBusy(true);
    try {
      const res = await api.runSpecialistAgentAction(agentId, action, args);
      setOutputJson(JSON.stringify(res.result, null, 2));
      onInfo(`Specialist ${agentId}.${action} -> ${String(res.result?.status || 'DONE')}.`);
      await load();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  }

  async function handleRunTerminal(e: React.FormEvent) {
    e.preventDefault();
    const args = termArgs.trim() ? termArgs.trim().split(/\s+/) : [];
    await runAction('terminal', 'run_command', { executable: termExe.trim(), args });
  }

  const current = agents.find(a => a.id === activeAgent) || null;

  return (
    <div className="section-stack">
      <div className="panel section-stack">
        <div className="panel-header" style={{ marginBottom: 0 }}>
          <div>
            <h3>Modular Specialist Agents (Terminal · Browser · Desktop)</h3>
            <p className="panel-subtitle">
              Balanced specialist sub-agents accessible both through Maple&apos;s Agent Orchestrator and directly via MCP, Browser Extension, and Control Center with unified Action Receipts.
            </p>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => void load()} disabled={loading}>
            Refresh
          </button>
        </div>

        <div className="subtabs" role="tablist">
          {(['terminal', 'browser', 'desktop'] as AgentDomain[]).map(id => {
            const info = agents.find(a => a.id === id);
            return (
              <button
                key={id}
                type="button"
                className={`subtab ${activeAgent === id ? 'active' : ''}`}
                onClick={() => setActiveAgent(id)}
              >
                {info?.name || `${id[0].toUpperCase()}${id.slice(1)} Agent`}
              </button>
            );
          })}
        </div>

        {current && (
          <div className="muted" style={{ fontSize: 12.5 }}>
            Domain: <span className="mono">{current.domain}</span> · Capabilities:{' '}
            <span className="mono">{current.capabilities.join(', ')}</span>
          </div>
        )}
      </div>

      {activeAgent === 'terminal' && (
        <form className="panel section-stack" onSubmit={handleRunTerminal}>
          <div className="panel-header" style={{ marginBottom: 0 }}>
            <div>
              <h3>Terminal Specialist Agent</h3>
              <p className="panel-subtitle">
                Workspace-confined command execution (<code className="mono">shell: false</code>) and managed background processes.
              </p>
            </div>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              onClick={() => void runAction('terminal', 'create_session', { label: 'Control Center Shell' })}
            >
              New Session
            </button>
          </div>
          <div className="grid-2">
            <label className="field">
              Executable
              <input type="text" className="mono" value={termExe} onChange={e => setTermExe(e.target.value)} required />
            </label>
            <label className="field">
              Arguments (space-separated)
              <input type="text" className="mono" value={termArgs} onChange={e => setTermArgs(e.target.value)} />
            </label>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? 'Running...' : 'Run Bounded Command'}
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => void runAction('terminal', 'status')}>
              Inspect Sessions &amp; Processes
            </button>
          </div>
        </form>
      )}

      {activeAgent === 'browser' && (
        <div className="panel section-stack">
          <div className="panel-header" style={{ marginBottom: 0 }}>
            <div>
              <h3>Browser Specialist Agent</h3>
              <p className="panel-subtitle">
                Isolated Playwright sessions and paired existing-browser DOM verification under strict URL validation.
              </p>
            </div>
          </div>
          <div className="grid-2">
            <label className="field">
              Target HTTPS URL
              <input type="url" className="mono" value={browserUrl} onChange={e => setBrowserUrl(e.target.value)} />
            </label>
            <label className="field">
              DOM Selector
              <input type="text" className="mono" value={browserSelector} onChange={e => setBrowserSelector(e.target.value)} />
            </label>
          </div>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void runAction('browser', 'open_session', { url: browserUrl })}>
              Open Isolated Session
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => void runAction('browser', 'observe_dom', { selector: browserSelector })}>
              Observe DOM
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => void runAction('browser', 'status')}>
              Browser Status
            </button>
          </div>
        </div>
      )}

      {activeAgent === 'desktop' && (
        <div className="panel section-stack">
          <div className="panel-header" style={{ marginBottom: 0 }}>
            <div>
              <h3>Desktop Specialist Agent</h3>
              <p className="panel-subtitle">
                Scoped Windows UI Automation window inspection and guarded owner-consented actions (honest cross-platform reporting on non-Windows hosts).
              </p>
            </div>
          </div>
          <label className="field">
            Window Title Filter (optional)
            <input type="text" value={windowTitle} onChange={e => setWindowTitle(e.target.value)} placeholder="e.g. Visual Studio Code" />
          </label>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void runAction('desktop', 'status')}>
              Inspect Platform &amp; UIA Status
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => void runAction('desktop', 'list_windows', windowTitle ? { windowTitle } : {})}>
              List Windows
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => void runAction('desktop', 'release')}>
              Release Scope
            </button>
          </div>
        </div>
      )}

      {outputJson && (
        <div className="panel section-stack">
          <div className="panel-header" style={{ marginBottom: 0 }}>
            <h3>Latest Specialist Agent Evidence &amp; Receipt</h3>
            <button type="button" className="btn btn-sm" onClick={() => setOutputJson('')}>Clear</button>
          </div>
          <pre className="code-block mono" style={{ maxHeight: 280, overflow: 'auto' }}>{outputJson}</pre>
        </div>
      )}
    </div>
  );
}
