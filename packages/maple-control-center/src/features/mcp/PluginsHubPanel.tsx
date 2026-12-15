import React, { useCallback, useEffect, useState } from 'react';
import { api, type PluginRecord, type PluginTemplateRecord } from '../../api';
import type { ConfirmRequest } from '../../components/ConfirmDialog';

type KindFilter = 'all' | 'mcp-server' | 'custom-tools' | 'bundle';

export function PluginsHubPanel({
  onError,
  onInfo,
  requestConfirm
}: {
  onError: (err: unknown) => void;
  onInfo: (msg: string) => void;
  requestConfirm: (req: ConfirmRequest) => void;
}) {
  const [plugins, setPlugins] = useState<PluginRecord[]>([]);
  const [templates, setTemplates] = useState<PluginTemplateRecord[]>([]);
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [loading, setLoading] = useState(true);
  const [manifestText, setManifestText] = useState('');
  const [importing, setImporting] = useState(false);

  // Live tool tester state
  const [testTarget, setTestTarget] = useState<{ slug: string; toolName: string } | null>(null);
  const [testArgsJson, setTestArgsJson] = useState('{}');
  const [testOutput, setTestOutput] = useState<string | null>(null);
  const [runningTest, setRunningTest] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [plg, tpl] = await Promise.all([
        api.listPlugins().catch(() => ({ ok: true, plugins: [] })),
        api.listPluginTemplates().catch(() => ({ ok: true, templates: [] }))
      ]);
      setPlugins(plg.plugins || []);
      setTemplates(tpl.templates || []);
    } catch (err) {
      onError(err);
    } finally {
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleInstallTemplate(templateId: string, name: string) {
    try {
      await api.installPluginTemplate(templateId);
      onInfo(`Installed starter plugin "${name}".`);
      await load();
    } catch (err) {
      onError(err);
    }
  }

  async function handleImportManifest(e: React.FormEvent) {
    e.preventDefault();
    if (!manifestText.trim()) return;
    setImporting(true);
    try {
      const res = await api.importPluginManifest(manifestText.trim(), 'auto');
      onInfo(`Imported ${res.count} plugin(s) from ${res.format} manifest.`);
      setManifestText('');
      await load();
    } catch (err) {
      onError(err);
    } finally {
      setImporting(false);
    }
  }

  async function handleToggle(plugin: PluginRecord) {
    try {
      await api.togglePlugin(plugin.slug, !plugin.enabled);
      onInfo(`${plugin.enabled ? 'Disabled' : 'Enabled'} plugin "${plugin.name}".`);
      await load();
    } catch (err) {
      onError(err);
    }
  }

  async function handleSync(plugin: PluginRecord) {
    try {
      await api.syncPlugin(plugin.slug);
      onInfo(`Synced tools for "${plugin.name}".`);
      await load();
    } catch (err) {
      onError(err);
    }
  }

  function handleDelete(plugin: PluginRecord) {
    requestConfirm({
      title: `Remove plugin "${plugin.name}"?`,
      description: 'Removes the plugin registration, federated tool exposure, and any stored plugin secrets.',
      confirmLabel: 'Remove Plugin',
      danger: true,
      onConfirm: async () => {
        await api.deletePlugin(plugin.slug);
        onInfo(`Removed plugin "${plugin.name}".`);
        await load();
      }
    });
  }

  async function handleRunToolTest(e: React.FormEvent) {
    e.preventDefault();
    if (!testTarget) return;
    setRunningTest(true);
    setTestOutput(null);
    try {
      const parsedArgs = testArgsJson.trim() ? JSON.parse(testArgsJson) : {};
      const res = await api.callPluginTool(testTarget.slug, testTarget.toolName, parsedArgs);
      setTestOutput(JSON.stringify(res.result, null, 2));
      onInfo(`Executed ${testTarget.slug} -> ${testTarget.toolName}.`);
    } catch (err) {
      onError(err);
    } finally {
      setRunningTest(false);
    }
  }

  const visiblePlugins = kindFilter === 'all' ? plugins : plugins.filter(p => p.kind === kindFilter);

  return (
    <div className="section-stack">
      <div className="panel section-stack">
        <div className="panel-header" style={{ marginBottom: 0 }}>
          <div>
            <h3>Unified Skillful Plugins Hub</h3>
            <p className="panel-subtitle">
              Manage external MCP servers, workspace-confined custom CLI &amp; SSRF-safe HTTP tools, and workflow bundles. Enabled plugin tools federate live as <code className="mono">plugin_&lt;slug&gt;__&lt;tool&gt;</code>.
            </p>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => void load()} disabled={loading}>
            Refresh
          </button>
        </div>

        <div className="subtabs" role="tablist">
          {(['all', 'mcp-server', 'custom-tools', 'bundle'] as KindFilter[]).map(k => (
            <button
              key={k}
              type="button"
              className={`subtab ${kindFilter === k ? 'active' : ''}`}
              onClick={() => setKindFilter(k)}
            >
              {k === 'all' ? `All Plugins (${plugins.length})` : k}
            </button>
          ))}
        </div>

        {loading ? (
          <div className="muted">Loading plugins...</div>
        ) : visiblePlugins.length === 0 ? (
          <div className="empty-state">
            No plugins installed in this view yet. Install a starter template below or import a <code className="mono">.mcp.json</code> / <code className="mono">plugin.json</code> manifest.
          </div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Plugin</th>
                  <th>Kind &amp; Source</th>
                  <th>Status</th>
                  <th>Federated Tools</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {visiblePlugins.map(p => (
                  <tr key={p.id}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{p.name}</div>
                      <div className="muted mono" style={{ fontSize: 11.5 }}>{p.slug}</div>
                      {p.description && <div className="muted" style={{ fontSize: 12 }}>{p.description}</div>}
                    </td>
                    <td>
                      <div className="mono" style={{ fontSize: 12 }}>{p.kind}</div>
                      <div className="muted" style={{ fontSize: 11.5 }}>{p.source}</div>
                    </td>
                    <td>
                      <span className={`status-text ${p.enabled ? 'status-allow' : 'status-neutral'}`}>
                        {p.enabled ? `Enabled · ${p.healthStatus}` : 'Disabled'}
                      </span>
                    </td>
                    <td>
                      {p.syncedTools.length === 0 ? (
                        <span className="muted">0 tools</span>
                      ) : (
                        <div className="section-stack" style={{ gap: 4 }}>
                          {p.syncedTools.map(t => (
                            <div key={t.federatedName} className="row" style={{ gap: 8, alignItems: 'center' }}>
                              <code className="mono" style={{ fontSize: 11.5 }}>{t.federatedName}</code>
                              <button
                                type="button"
                                className="btn btn-sm"
                                onClick={() => {
                                  setTestTarget({ slug: p.slug, toolName: t.toolName });
                                  setTestArgsJson('{}');
                                  setTestOutput(null);
                                }}
                              >
                                Test
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </td>
                    <td>
                      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                        <button type="button" className="btn btn-sm" onClick={() => void handleToggle(p)}>
                          {p.enabled ? 'Disable' : 'Enable'}
                        </button>
                        <button type="button" className="btn btn-sm" onClick={() => void handleSync(p)}>
                          Sync
                        </button>
                        <button type="button" className="btn btn-sm btn-danger" onClick={() => handleDelete(p)}>
                          Remove
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {testTarget && (
        <form className="panel section-stack" onSubmit={handleRunToolTest}>
          <div className="panel-header" style={{ marginBottom: 0 }}>
            <div>
              <h3>Live Plugin Tool Tester</h3>
              <p className="panel-subtitle mono">
                {testTarget.slug} / {testTarget.toolName}
              </p>
            </div>
            <button type="button" className="btn btn-sm" onClick={() => setTestTarget(null)}>Close</button>
          </div>
          <label className="field">
            Arguments JSON
            <textarea
              className="mono"
              rows={3}
              value={testArgsJson}
              onChange={e => setTestArgsJson(e.target.value)}
            />
          </label>
          <div className="row">
            <button type="submit" className="btn btn-primary" disabled={runningTest}>
              {runningTest ? 'Running...' : 'Run Tool'}
            </button>
          </div>
          {testOutput && (
            <pre className="code-block mono" style={{ maxHeight: 240, overflow: 'auto' }}>{testOutput}</pre>
          )}
        </form>
      )}

      <div className="grid-2">
        <div className="panel section-stack">
          <div className="panel-header" style={{ marginBottom: 0 }}>
            <div>
              <h3>Starter Templates</h3>
              <p className="panel-subtitle">Install vetted local-first plugin blueprints in one click.</p>
            </div>
          </div>
          <div className="section-stack" style={{ gap: 10 }}>
            {templates.map(tpl => (
              <div key={tpl.templateId} className="row-between" style={{ paddingBottom: 10, borderBottom: '1px solid var(--border)' }}>
                <div>
                  <div style={{ fontWeight: 600 }}>{tpl.name}</div>
                  <div className="muted" style={{ fontSize: 12 }}>
                    {tpl.kind} · {tpl.description}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => void handleInstallTemplate(tpl.templateId, tpl.name)}
                >
                  Install
                </button>
              </div>
            ))}
          </div>
        </div>

        <form className="panel section-stack" onSubmit={handleImportManifest}>
          <div className="panel-header" style={{ marginBottom: 0 }}>
            <div>
              <h3>Import Manifest (.mcp.json / plugin.json)</h3>
              <p className="panel-subtitle">
                Paste a standard <code className="mono">.mcp.json</code> or Skillful <code className="mono">plugin.json</code> manifest. Secrets are stored masked server-side.
              </p>
            </div>
          </div>
          <textarea
            className="mono"
            rows={7}
            value={manifestText}
            onChange={e => setManifestText(e.target.value)}
            placeholder={'{\n  "mcpServers": {\n    "filesystem": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "."] }\n  }\n}'}
          />
          <div>
            <button type="submit" className="btn btn-primary" disabled={importing || !manifestText.trim()}>
              {importing ? 'Importing...' : 'Import Manifest'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
