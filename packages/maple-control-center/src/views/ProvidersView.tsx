import React, { useCallback, useEffect, useState } from 'react';
import {
  api,
  ApiError,
  type DiscoveredModel,
  type ProviderCostPolicy,
  type ProviderFallbackPreview,
  type ProviderKind,
  type ProviderRecord,
  type SelectionStrategy
} from '../api';

export interface ProviderConfirmRequest {
  title: string;
  description: string;
  confirmLabel: string;
  onConfirm: () => Promise<void>;
}

const DEFAULT_ENDPOINTS: Record<ProviderKind, string> = {
  ollama: 'http://127.0.0.1:11434',
  lmstudio: 'http://127.0.0.1:1234/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  openai: 'https://api.openai.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
  anthropic: 'https://api.anthropic.com/v1',
  openai_compatible: ''
};

function statusBadge(p: ProviderRecord): { cls: string; text: string } {
  if (!p.enabled) return { cls: 'badge badge-neutral', text: 'disabled' };
  const s = p.lastTest?.status;
  if (s === 'connected') return { cls: 'badge badge-allow', text: 'connected' };
  if (s === 'connected_no_models') return { cls: 'badge badge-ask', text: 'no models' };
  if (s === 'unavailable') return { cls: 'badge badge-deny', text: 'unavailable' };
  if (s === 'error') return { cls: 'badge badge-deny', text: 'error' };
  return { cls: 'badge badge-neutral', text: 'configured' };
}

export function ProvidersView({
  onError,
  onInfo,
  requestConfirm
}: {
  onError: (err: unknown) => void;
  onInfo: (msg: string) => void;
  requestConfirm: (req: ProviderConfirmRequest) => void;
}) {
  const [providers, setProviders] = useState<ProviderRecord[]>([]);
  const [costPolicy, setCostPolicy] = useState<ProviderCostPolicy | null>(null);
  const [fallbackPreview, setFallbackPreview] = useState<ProviderFallbackPreview | null>(null);
  const [loading, setLoading] = useState(true);

  // Add provider form state
  const [kind, setKind] = useState<ProviderKind>('ollama');
  const [name, setName] = useState('Local Ollama');
  const [baseUrl, setBaseUrl] = useState(DEFAULT_ENDPOINTS.ollama);
  const [priority, setPriority] = useState('10');
  const [strategy, setStrategy] = useState<SelectionStrategy>('failover');
  const [adding, setAdding] = useState(false);

  // Per-provider discovered models & busy flags
  const [modelsByProv, setModelsByProv] = useState<Record<string, DiscoveredModel[]>>({});
  const [busyProv, setBusyProv] = useState<string | null>(null);

  // Per-provider add-credential inputs (kept strictly in component memory, cleared on submit)
  const [keyDrafts, setKeyDrafts] = useState<Record<string, { apiKey: string; label: string }>>({});

  // Cost policy form inputs
  const [budgetInput, setBudgetInput] = useState('0');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [res, preview] = await Promise.all([
        api.listProviders(),
        api.getProviderFallbackPreview().catch(() => null)
      ]);
      setProviders(res.providers);
      setCostPolicy(res.costPolicy);
      setBudgetInput(String(res.costPolicy.monetaryBudgetUsd));
      setFallbackPreview(preview);
    } catch (err) {
      onError(err);
    } finally {
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => { load(); }, [load]);

  function handleKindChange(nextKind: ProviderKind) {
    setKind(nextKind);
    setBaseUrl(DEFAULT_ENDPOINTS[nextKind] || '');
    if (nextKind === 'ollama') setName('Local Ollama');
    else if (nextKind === 'lmstudio') setName('Local LM Studio');
    else if (nextKind === 'openrouter') setName('OpenRouter (Cloud)');
    else setName(nextKind);
  }

  async function handleAddProvider(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setAdding(true);
    try {
      const parsedPriority = Math.max(1, Math.min(100, Number.parseInt(priority, 10) || 10));
      await api.addProvider({
        kind,
        name: name.trim(),
        baseUrl: baseUrl.trim() || null,
        priority: parsedPriority,
        selectionStrategy: strategy,
        enabled: true
      });
      onInfo(`Added ${kind} provider "${name.trim()}".`);
      await load();
    } catch (err) {
      onError(err);
    } finally {
      setAdding(false);
    }
  }

  async function handleTest(prov: ProviderRecord) {
    setBusyProv(prov.providerId);
    try {
      const res = await api.testProvider(prov.providerId);
      if (res.ok) {
        onInfo(res.test.safeMessage || `Connected to ${prov.name}.`);
      } else {
        onError(new Error(res.test.safeMessage || res.test.errorCode || 'Connection test failed.'));
      }
      await load();
    } catch (err) {
      onError(err);
    } finally {
      setBusyProv(null);
    }
  }

  async function handleDiscoverModels(prov: ProviderRecord) {
    setBusyProv(prov.providerId);
    try {
      const res = await api.discoverProviderModels(prov.providerId);
      if (!res.ok) {
        onError(new Error(res.safeMessage || res.errorCode || 'Model discovery failed.'));
      } else {
        setModelsByProv((prev) => ({ ...prev, [prov.providerId]: res.models }));
        onInfo(`Discovered ${res.models.length} model(s) from ${prov.name}.`);
      }
    } catch (err) {
      onError(err);
    } finally {
      setBusyProv(null);
    }
  }

  async function handleSelectModel(prov: ProviderRecord, modelId: string) {
    try {
      await api.updateProvider(prov.providerId, { defaultModel: modelId || null });
      onInfo(`Updated default model for ${prov.name}.`);
      await load();
    } catch (err) {
      onError(err);
    }
  }

  async function handleAddCredential(prov: ProviderRecord) {
    const draft = keyDrafts[prov.providerId] || { apiKey: '', label: 'Primary Key' };
    if (!draft.apiKey.trim()) return;
    setBusyProv(prov.providerId);
    try {
      await api.addProviderCredential(prov.providerId, {
        apiKey: draft.apiKey.trim(),
        label: draft.label.trim() || 'API Key',
        priority: prov.credentialCount + 1,
        enabled: true
      });
      setKeyDrafts((prev) => ({ ...prev, [prov.providerId]: { apiKey: '', label: '' } }));
      onInfo(`Encrypted and stored credential for ${prov.name}.`);
      await load();
    } catch (err) {
      onError(err);
    } finally {
      setBusyProv(null);
    }
  }

  async function applyCostPolicy(patch: Parameters<typeof api.updateCostPolicy>[0], confirmTitle: string, confirmDesc: string) {
    try {
      await api.updateCostPolicy(patch);
      onInfo('Updated AI provider cost policy.');
      await load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.code === 'confirmation_required' && !patch.confirmRelaxation) {
        requestConfirm({
          title: confirmTitle,
          description: confirmDesc,
          confirmLabel: 'Confirm & Enable',
          onConfirm: async () => {
            await api.updateCostPolicy({ ...patch, confirmRelaxation: true });
            onInfo('Updated AI provider cost policy.');
            await load();
          }
        });
      } else {
        onError(err);
      }
    }
  }

  return (
    <section className="section-stack">
      <div className="page-header">
        <div>
          <h2>AI Providers</h2>
          <p>Local models first (Ollama, LM Studio). Paid cloud providers are off ($0) unless enabled.</p>
        </div>
        {costPolicy && (
          <span className={costPolicy.paidUsageEnabled ? 'badge badge-ask' : 'badge badge-allow'}>
            {costPolicy.paidUsageEnabled ? `Paid Cap: $${costPolicy.monetaryBudgetUsd.toFixed(2)}` : 'Free / $0 Default'}
          </span>
        )}
      </div>

      {/* Configured Providers FIRST */}
      <div className="card">
        <div className="row-between" style={{ marginBottom: 8 }}>
          <h3 style={{ margin: 0 }}>Configured Providers</h3>
          <button type="button" className="btn btn-sm" onClick={() => void load()}>Refresh</button>
        </div>
        {loading ? (
          <div className="empty">Loading configured providers…</div>
        ) : providers.length === 0 ? (
          <div className="empty">
            No AI providers configured yet. Add Ollama or LM Studio below to run locally for free.
          </div>
        ) : (
          providers.map((prov) => {
            const st = statusBadge(prov);
            const discovered = modelsByProv[prov.providerId] || [];
            const draft = keyDrafts[prov.providerId] || { apiKey: '', label: '' };
            const blockedByCost = !prov.isLocal && costPolicy && (!costPolicy.paidUsageEnabled || costPolicy.monetaryBudgetUsd <= 0 || costPolicy.spentUsd >= costPolicy.monetaryBudgetUsd);

            return (
              <div key={prov.providerId} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 12, marginBottom: 10 }}>
                <div className="row-between" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                    <strong>{prov.name}</strong>
                    <span className={st.cls}>{st.text}</span>
                    {prov.defaultModel && <span className="muted mono" style={{ fontSize: 12 }}>{prov.defaultModel}</span>}
                    <span className="muted" style={{ fontSize: 12 }}>
                      {prov.isLocal ? 'Local' : 'Cloud'} · P{prov.priority}
                    </span>
                  </div>
                  <div className="row" style={{ gap: 6 }}>
                    <button type="button" className="btn btn-sm" disabled={busyProv === prov.providerId} onClick={() => handleTest(prov)}>
                      {busyProv === prov.providerId ? 'Testing…' : 'Test'}
                    </button>
                    <button type="button" className="btn btn-sm" disabled={busyProv === prov.providerId} onClick={() => handleDiscoverModels(prov)}>
                      Models
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={async () => {
                        try {
                          await api.updateProvider(prov.providerId, { enabled: !prov.enabled });
                          await load();
                        } catch (err) { onError(err); }
                      }}
                    >
                      {prov.enabled ? 'Disable' : 'Enable'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      onClick={() => {
                        requestConfirm({
                          title: `Remove "${prov.name}"?`,
                          description: 'This removes the provider configuration and its stored credentials from Maple.',
                          confirmLabel: 'Remove Provider',
                          onConfirm: async () => {
                            await api.removeProvider(prov.providerId);
                            onInfo(`Removed provider "${prov.name}".`);
                            await load();
                          }
                        });
                      }}
                    >
                      Remove
                    </button>
                  </div>
                </div>

                {prov.lastTest && !prov.lastTest.ok && (
                  <div style={{ fontSize: 12, marginTop: 6, color: 'var(--deny-fg)' }}>
                    {prov.lastTest.safeMessage || prov.lastTest.status}
                  </div>
                )}

                {blockedByCost && (
                  <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
                    {costPolicy?.paidUsageEnabled
                      ? 'Cloud spending paused: budget reached or reserved — expand Cost Policy below to adjust.'
                      : 'Cloud spending disabled ($0 default) — expand Cost Policy below to opt in.'}
                  </div>
                )}

                <details style={{ marginTop: 8 }}>
                  <summary style={{ cursor: 'pointer', fontSize: 12.5, color: 'var(--text-muted)', fontWeight: 600 }}>
                    Settings{prov.requiresApiKey ? ` & Keys (${prov.credentialCount})` : ''}
                  </summary>
                  <div style={{ marginTop: 10 }}>
                    <div className="mono muted" style={{ fontSize: 12, marginBottom: 8 }}>{prov.baseUrl}</div>
                    <div className="grid-2" style={{ marginBottom: 10 }}>
                      <label className="field">
                        Selected Model
                        {discovered.length > 0 ? (
                          <select value={prov.defaultModel || ''} onChange={(e) => handleSelectModel(prov, e.target.value)}>
                            <option value="">— Select discovered model —</option>
                            {discovered.map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.displayName}{m.isFree ? ' (Free)' : ''}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <input
                            type="text"
                            defaultValue={prov.defaultModel || ''}
                            placeholder="Click Models or type model ID"
                            onBlur={(e) => {
                              if (e.target.value.trim() !== (prov.defaultModel || '')) {
                                handleSelectModel(prov, e.target.value.trim());
                              }
                            }}
                          />
                        )}
                      </label>
                      <label className="field">
                        Priority
                        <input
                          type="text"
                          defaultValue={String(prov.priority)}
                          onBlur={async (e) => {
                            const pNum = Number.parseInt(e.target.value, 10);
                            if (Number.isInteger(pNum) && pNum >= 1 && pNum <= 100 && pNum !== prov.priority) {
                              try { await api.updateProvider(prov.providerId, { priority: pNum }); await load(); } catch (err) { onError(err); }
                            }
                          }}
                        />
                      </label>
                    </div>

                    {prov.requiresApiKey && (
                      <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10 }}>
                        {prov.credentials.length > 0 && (
                          <div style={{ overflowX: 'auto', marginBottom: 8 }}>
                            <table className="table">
                              <thead>
                                <tr>
                                  <th>Label</th>
                                  <th>Key</th>
                                  <th>Status</th>
                                  <th>Action</th>
                                </tr>
                              </thead>
                              <tbody>
                                {prov.credentials.map((c) => (
                                  <tr key={c.credentialId}>
                                    <td style={{ whiteSpace: 'nowrap' }}>{c.label}</td>
                                    <td className="mono" style={{ whiteSpace: 'nowrap' }}>{c.maskedPreview} (v{c.keyVersion})</td>
                                    <td>
                                      <span className={c.enabled && c.status === 'active' ? 'badge badge-allow' : 'badge badge-neutral'}>
                                        {c.status}
                                      </span>
                                    </td>
                                    <td>
                                      <div className="row" style={{ flexWrap: 'nowrap' }}>
                                        <button
                                          type="button"
                                          className="btn btn-sm"
                                          onClick={async () => {
                                            try {
                                              await api.updateProviderCredential(prov.providerId, c.credentialId, { enabled: !c.enabled });
                                              await load();
                                            } catch (err) { onError(err); }
                                          }}
                                        >
                                          {c.enabled ? 'Disable' : 'Enable'}
                                        </button>
                                        <button
                                          type="button"
                                          className="btn btn-sm btn-danger"
                                          onClick={() => {
                                            requestConfirm({
                                              title: `Remove API key "${c.label}"?`,
                                              description: `This permanently deletes this stored credential from ${prov.name}.`,
                                              confirmLabel: 'Remove Key',
                                              onConfirm: async () => {
                                                await api.removeProviderCredential(prov.providerId, c.credentialId);
                                                onInfo(`Removed API key "${c.label}".`);
                                                await load();
                                              }
                                            });
                                          }}
                                        >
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
                        <div className="grid-3">
                          <label className="field">
                            Key Label
                            <input
                              type="text"
                              value={draft.label}
                              onChange={(e) => setKeyDrafts((prev) => ({ ...prev, [prov.providerId]: { ...draft, label: e.target.value } }))}
                              placeholder="Primary Key"
                            />
                          </label>
                          <label className="field">
                            API Key
                            <input
                              type="password"
                              value={draft.apiKey}
                              onChange={(e) => setKeyDrafts((prev) => ({ ...prev, [prov.providerId]: { ...draft, apiKey: e.target.value } }))}
                              placeholder="Paste API key"
                              autoComplete="off"
                            />
                          </label>
                          <div style={{ display: 'flex', alignItems: 'flex-end' }}>
                            <button
                              type="button"
                              className="btn btn-primary"
                              disabled={!draft.apiKey.trim() || busyProv === prov.providerId}
                              onClick={() => handleAddCredential(prov)}
                            >
                              Save Key
                            </button>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </details>
              </div>
            );
          })
        )}
      </div>

      {/* Collapsible Add Provider */}
      <details className="card" open={providers.length === 0}>
        <summary style={{ cursor: 'pointer', fontWeight: 600, fontSize: 14 }}>Add AI Provider</summary>
        <form onSubmit={handleAddProvider} style={{ marginTop: 12 }}>
          <div className="grid-3" style={{ marginBottom: 12 }}>
            <label className="field">
              Provider Type
              <select value={kind} onChange={(e) => handleKindChange(e.target.value as ProviderKind)}>
                <option value="ollama">Ollama (Local / Free)</option>
                <option value="lmstudio">LM Studio (Local / Free)</option>
                <option value="openrouter">OpenRouter (Cloud / Optional)</option>
              </select>
            </label>
            <label className="field">
              Display Name
              <input type="text" value={name} onChange={(e) => setName(e.target.value)} required />
            </label>
            <label className="field">
              Endpoint URL
              <input type="text" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="http://127.0.0.1:11434" required />
            </label>
          </div>
          <details style={{ marginBottom: 12 }}>
            <summary style={{ cursor: 'pointer', fontSize: 12.5, color: 'var(--text-muted)', fontWeight: 600 }}>
              Advanced Routing
            </summary>
            <div className="grid-2" style={{ marginTop: 10 }}>
              <label className="field">
                Priority (1 = highest)
                <input type="text" value={priority} onChange={(e) => setPriority(e.target.value)} />
              </label>
              <label className="field">
                Credential Strategy
                <select value={strategy} onChange={(e) => setStrategy(e.target.value as SelectionStrategy)}>
                  <option value="failover">failover</option>
                  <option value="priority">priority</option>
                  <option value="round_robin">round_robin</option>
                </select>
              </label>
            </div>
          </details>
          <button type="submit" className="btn btn-primary" disabled={adding || !name.trim()}>
            {adding ? 'Adding…' : 'Add Provider'}
          </button>
        </form>
      </details>

      {/* Collapsible Cost Policy & Spending Guardrails */}
      {costPolicy && (
        <details className="card">
          <summary style={{ cursor: 'pointer', fontWeight: 600, fontSize: 14 }}>
            Cost Policy — ${costPolicy.spentUsd.toFixed(4)} / ${costPolicy.monetaryBudgetUsd.toFixed(2)} ({costPolicy.paidUsageEnabled ? 'Paid On' : 'Paid Off'})
          </summary>
          <div style={{ marginTop: 12 }}>
            <div className="grid-3" style={{ marginBottom: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' }}>
              <div>
                <div className="muted" style={{ fontSize: 12 }}>Tracked Spend / Budget</div>
                <div className="mono">${costPolicy.spentUsd.toFixed(4)} / ${costPolicy.monetaryBudgetUsd.toFixed(2)}</div>
              </div>
              <div>
                <div className="muted" style={{ fontSize: 12 }}>Reserved / Available</div>
                <div className="mono">
                  ${typeof costPolicy.reservedUsd === 'number' ? costPolicy.reservedUsd.toFixed(4) : '—'} / ${typeof costPolicy.remainingBudgetUsd === 'number' ? costPolicy.remainingBudgetUsd.toFixed(4) : '—'}
                </div>
              </div>
              <label className="field">
                Budget (USD)
                <input
                  type="text"
                  value={budgetInput}
                  onChange={(e) => setBudgetInput(e.target.value)}
                  placeholder="0.00"
                />
              </label>
            </div>
            <div className="row">
              <button
                type="button"
                className="btn"
                onClick={() => {
                  const parsed = Number(budgetInput);
                  if (!Number.isFinite(parsed) || parsed < 0) {
                    onError(new Error('Enter a valid non-negative USD budget.'));
                    return;
                  }
                  applyCostPolicy({ monetaryBudgetUsd: parsed }, 'Update Budget', 'Save monetary spending cap?');
                }}
              >
                Save Budget
              </button>
              <button
                type="button"
                className={`btn ${costPolicy.paidUsageEnabled ? '' : 'btn-danger'}`}
                onClick={() =>
                  applyCostPolicy(
                    { paidUsageEnabled: !costPolicy.paidUsageEnabled },
                    'Enable Paid Cloud Provider Usage?',
                    'Enabling paid provider usage allows configured cloud providers to incur API charges up to your configured USD budget. Provider credentials never grant local OS permissions.'
                  )
                }
              >
                {costPolicy.paidUsageEnabled ? 'Disable Paid Usage' : 'Enable Paid Usage'}
              </button>
              <button
                type="button"
                className="btn"
                disabled={!costPolicy.paidUsageEnabled}
                onClick={() =>
                  applyCostPolicy(
                    { allowPaidFallback: !costPolicy.allowPaidFallback },
                    'Allow Paid Fallback After Local Failure?',
                    'When enabled, if a local/free provider fails, Maple may fall back to an enabled cloud provider within your USD budget.'
                  )
                }
              >
                Paid Fallback: {costPolicy.allowPaidFallback ? 'On' : 'Off'}
              </button>
            </div>
          </div>
        </details>
      )}

      {/* Collapsible Routing Order */}
      {fallbackPreview && (
        <details className="card">
          <summary style={{ cursor: 'pointer', fontWeight: 600, fontSize: 14 }}>
            Routing &amp; Fallback Order ({fallbackPreview.candidates.length} active)
          </summary>
          <div style={{ marginTop: 10 }}>
            {fallbackPreview.candidates.length === 0 ? (
              <p className="muted" style={{ fontSize: 13, margin: 0 }}>
                No active routing candidates. Enable a local provider or opt into paid usage.
              </p>
            ) : (
              <div className="section-stack">
                {fallbackPreview.candidates.map(c => (
                  <div key={`${c.providerId}-${c.order}`} className="row-between" style={{ borderTop: '1px solid var(--border)', paddingTop: 6, fontSize: 13 }}>
                    <div>
                      <strong className="mono">#{c.order}</strong> {c.name}{' '}
                      <span className="muted mono">({c.kind}{c.model ? ` · ${c.model}` : ''})</span>
                    </div>
                    <span className={c.isLocal ? 'status-text status-allow' : 'status-text status-ask'}>
                      {c.isLocal ? 'Local / Free' : 'Paid Cloud'}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {fallbackPreview.blockedReasons.length > 0 && (
              <div className="muted mono" style={{ fontSize: 12, marginTop: 8 }}>
                Blocked: {fallbackPreview.blockedReasons.join(' · ')}
              </div>
            )}
          </div>
        </details>
      )}
    </section>
  );
}
