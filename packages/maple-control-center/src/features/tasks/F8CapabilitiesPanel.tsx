import React, { useCallback, useEffect, useState } from 'react';
import {
  api,
  type CapabilityPackagePreview,
  type EvolutionStatusResponse,
  type InstalledPackageRecord,
  type ParsedVoiceIntent,
  type StarterPackageSummary
} from '../../api';
import type { ConfirmRequest } from '../../components/ConfirmDialog';

type SpeechRecognitionCtor = new () => {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((ev: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

function getSpeechCtor(): SpeechRecognitionCtor | null {
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}

export function F8CapabilitiesPanel({
  onError,
  onInfo,
  requestConfirm
}: {
  onError: (err: unknown) => void;
  onInfo: (msg: string) => void;
  requestConfirm: (req: ConfirmRequest) => void;
}) {
  const [loading, setLoading] = useState(true);
  const [installed, setInstalled] = useState<InstalledPackageRecord[]>([]);
  const [starterPacks, setStarterPacks] = useState<StarterPackageSummary[]>([]);
  const [evolution, setEvolution] = useState<EvolutionStatusResponse | null>(null);

  // Export & Import Package state
  const [exportName, setExportName] = useState('My Maple Capability Pack');
  const [exportedJson, setExportedJson] = useState('');
  const [exportedDigest, setExportedDigest] = useState('');
  const [importDraft, setImportDraft] = useState('');
  const [preview, setPreview] = useState<CapabilityPackagePreview | null>(null);
  const [previewSource, setPreviewSource] = useState<{ starterId?: string; package?: Record<string, unknown> } | null>(null);
  const [busyPkg, setBusyPkg] = useState(false);

  // Guarded Voice Dispatch state
  const [transcript, setTranscript] = useState('');
  const [listening, setListening] = useState(false);
  const [parsedIntent, setParsedIntent] = useState<ParsedVoiceIntent | null>(null);
  const [voiceParserMeta, setVoiceParserMeta] = useState<{ mode: string; providerId: string | null } | null>(null);
  const [voiceOutput, setVoiceOutput] = useState('');
  const [voiceBusy, setVoiceBusy] = useState(false);

  const speechSupported = typeof window !== 'undefined' && getSpeechCtor() !== null;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [pkgRes, evoRes] = await Promise.all([
        api.listCapabilityPackages(),
        api.getF8EvolutionStatus()
      ]);
      setInstalled(pkgRes.installed || []);
      setStarterPacks(pkgRes.starterPacks || []);
      setEvolution(evoRes.evolution || null);
    } catch (err) {
      onError(err);
    } finally {
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleExport(e: React.FormEvent) {
    e.preventDefault();
    setBusyPkg(true);
    try {
      const res = await api.exportCapabilityPackage({
        name: exportName.trim() || 'My Maple Capability Pack',
        includeSkills: true,
        includeSubagents: true,
        includePlugins: true,
        includeWorkflows: true
      });
      setExportedJson(JSON.stringify(res.package, null, 2));
      setExportedDigest(res.sha256);
      onInfo(
        `Exported secret-free package (${res.counts.skills} skills, ${res.counts.subagents} subagents, ${res.counts.plugins} plugins, ${res.counts.workflows} workflows).`
      );
    } catch (err) {
      onError(err);
    } finally {
      setBusyPkg(false);
    }
  }

  async function handlePreviewStarter(starterId: string) {
    setBusyPkg(true);
    try {
      const res = await api.previewCapabilityPackage({ starterId });
      setPreview(res.preview);
      setPreviewSource({ starterId });
    } catch (err) {
      onError(err);
    } finally {
      setBusyPkg(false);
    }
  }

  async function handlePreviewJson() {
    if (!importDraft.trim()) return;
    setBusyPkg(true);
    try {
      const parsed = JSON.parse(importDraft) as Record<string, unknown>;
      const res = await api.previewCapabilityPackage({ package: parsed });
      setPreview(res.preview);
      setPreviewSource({ package: parsed });
    } catch (err) {
      onError(err);
    } finally {
      setBusyPkg(false);
    }
  }

  function handleConfirmImport() {
    if (!preview || !previewSource) return;
    requestConfirm({
      title: `Import "${preview.name}"?`,
      description: `Imports ${preview.counts.skills} skill(s), ${preview.counts.subagents} subagent(s), ${preview.counts.plugins} plugin(s) (disabled by default), and ${preview.counts.workflows} workflow(s), and records an Action Receipt.`,
      confirmLabel: 'Import Package',
      onConfirm: async () => {
        setBusyPkg(true);
        try {
          const res = await api.importCapabilityPackage(previewSource);
          setPreview(null);
          setPreviewSource(null);
          setImportDraft('');
          onInfo(
            `Imported "${res.installed.name}" (Receipt: ${res.receiptId || 'recorded'}).`
          );
          await load();
        } finally {
          setBusyPkg(false);
        }
      }
    });
  }

  function handleStartDictation() {
    const Ctor = getSpeechCtor();
    if (!Ctor) return;
    try {
      const rec = new Ctor();
      rec.lang = 'en-US';
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      setListening(true);
      rec.onresult = ev => {
        const text = ev.results?.[0]?.[0]?.transcript || '';
        if (text) setTranscript(text);
      };
      rec.onerror = ev => {
        setListening(false);
        onError(new Error(`Voice recognition error: ${ev.error}`));
      };
      rec.onend = () => setListening(false);
      rec.start();
    } catch (err) {
      setListening(false);
      onError(err);
    }
  }

  async function handleParseVoice(e: React.FormEvent) {
    e.preventDefault();
    if (!transcript.trim()) return;
    setVoiceBusy(true);
    setVoiceOutput('');
    try {
      const res = await api.parseVoiceCommand(transcript.trim());
      setParsedIntent(res.intent);
      setVoiceParserMeta({
        mode: res.parserMode || 'local-rules',
        providerId: res.providerId || null
      });
    } catch (err) {
      onError(err);
    } finally {
      setVoiceBusy(false);
    }
  }

  async function handleExecuteVoice() {
    if (!parsedIntent) return;
    setVoiceBusy(true);
    try {
      const res = await api.executeVoiceIntent(parsedIntent, true);
      setVoiceOutput(JSON.stringify(res, null, 2));
      setParsedIntent(null);
      setVoiceParserMeta(null);
      setTranscript('');
      onInfo(
        res.status === 'WAITING_APPROVAL'
          ? 'Queued Risk Rank 2+ voice action as a guarded approval card.'
          : `Executed voice command (${res.status}).`
      );
    } catch (err) {
      onError(err);
    } finally {
      setVoiceBusy(false);
    }
  }

  return (
    <div className="section-stack">
      {/* 1. Reusable Capability Packages */}
      <div className="panel section-stack">
        <div className="panel-header" style={{ marginBottom: 0 }}>
          <div>
            <h3>Reusable Capability Packages</h3>
            <p className="panel-subtitle">
              Bundle and share Skills, Subagents, Plugins (strictly secret-free and disabled until reviewed), and Scheduled Workflows with dry-run permission inspection.
            </p>
          </div>
          <span className="muted mono">{installed.length} installed · {starterPacks.length} starter packs</span>
        </div>

        {loading ? (
          <div className="empty">Loading capability packages…</div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Starter Pack</th>
                  <th>Contents</th>
                  <th>Version</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {starterPacks.map(pack => (
                  <tr key={pack.id}>
                    <td>
                      <strong>{pack.name}</strong>
                      <div className="muted" style={{ fontSize: 12 }}>{pack.description}</div>
                    </td>
                    <td className="mono muted" style={{ fontSize: 12 }}>
                      {pack.counts.skills} skills · {pack.counts.subagents} subagents · {pack.counts.workflows} workflows
                    </td>
                    <td className="mono muted">{pack.version}</td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={busyPkg}
                        onClick={() => void handlePreviewStarter(pack.id)}
                      >
                        Preview &amp; Install
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {preview && (
          <div className="panel" style={{ background: 'var(--bg-subtle)' }}>
            <div className="panel-header" style={{ marginBottom: 8 }}>
              <div>
                <h4>Dry-Run Import Preview: {preview.name}</h4>
                <p className="panel-subtitle">
                  {preview.counts.folders} folders · {preview.counts.skills} skills · {preview.counts.subagents} subagents · {preview.counts.plugins} plugins · {preview.counts.workflows} workflows · containsSecrets: false
                </p>
              </div>
              <div className="row">
                <button type="button" className="btn btn-sm" onClick={() => { setPreview(null); setPreviewSource(null); }}>
                  Cancel
                </button>
                <button type="button" className="btn btn-primary btn-sm" disabled={busyPkg} onClick={handleConfirmImport}>
                  Confirm Import
                </button>
              </div>
            </div>
            {preview.warnings.length > 0 && (
              <div className="banner banner-warn">
                <strong>Permission &amp; Review Notes:</strong>
                <ul style={{ margin: '6px 0 0 18px' }}>
                  {preview.warnings.map((w, idx) => <li key={idx}>{w}</li>)}
                </ul>
              </div>
            )}
          </div>
        )}

        <div className="grid-2" style={{ alignItems: 'start' }}>
          <form className="section-stack" onSubmit={handleExport}>
            <h4>Export Secret-Free Package</h4>
            <div className="row">
              <input
                type="text"
                value={exportName}
                onChange={e => setExportName(e.target.value)}
                placeholder="Package name"
                style={{ flex: 1 }}
              />
              <button type="submit" className="btn btn-primary btn-sm" disabled={busyPkg}>
                Export JSON
              </button>
            </div>
            {exportedJson && (
              <div className="section-stack">
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <span className="mono muted" style={{ fontSize: 11 }}>SHA-256: {exportedDigest.slice(0, 20)}…</span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      void navigator.clipboard?.writeText(exportedJson);
                      onInfo('Copied secret-free capability package JSON to clipboard.');
                    }}
                  >
                    Copy JSON
                  </button>
                </div>
                <pre className="code-block" style={{ maxHeight: 200, overflow: 'auto' }}>{exportedJson}</pre>
              </div>
            )}
          </form>

          <div className="section-stack">
            <h4>Import Package JSON (Dry-Run First)</h4>
            <textarea
              rows={5}
              value={importDraft}
              onChange={e => setImportDraft(e.target.value)}
              placeholder='Paste a maple.capability-package/1 JSON bundle to preview before importing…'
              style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: 12 }}
            />
            <div>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busyPkg || !importDraft.trim()}
                onClick={() => void handlePreviewJson()}
              >
                Validate &amp; Preview Import
              </button>
            </div>
          </div>
        </div>

        {installed.length > 0 && (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Installed Package</th>
                  <th>Installed At</th>
                  <th>Receipt</th>
                </tr>
              </thead>
              <tbody>
                {installed.map(item => (
                  <tr key={item.installId}>
                    <td>
                      <strong>{item.name}</strong> <span className="mono muted">v{item.version}</span>
                    </td>
                    <td className="mono muted" style={{ fontSize: 12 }}>{new Date(item.installedAt).toLocaleString()}</td>
                    <td className="mono muted" style={{ fontSize: 12 }}>{item.receiptId || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 2. Guarded Voice Dispatch */}
      <div className="panel section-stack">
        <div className="panel-header" style={{ marginBottom: 0 }}>
          <div>
            <h3>Guarded Voice Dispatch</h3>
            <p className="panel-subtitle">
              Dictate with your browser microphone or type a spoken command. Maple always previews the parsed intent and Risk Rank before executing anything.
            </p>
          </div>
          <span className="status-text status-allow">
            {speechSupported ? 'Browser Mic + Text Ready' : 'Text Dictation Ready'}
          </span>
        </div>

        <form className="row" onSubmit={handleParseVoice}>
          <input
            type="text"
            value={transcript}
            onChange={e => setTranscript(e.target.value)}
            placeholder='Try "Add task review Windows acceptance checklist" or "Check terminal status"…'
            style={{ flex: 1, minWidth: 260 }}
          />
          {speechSupported && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={handleStartDictation}
              disabled={listening || voiceBusy}
            >
              {listening ? 'Listening…' : 'Dictate (Mic)'}
            </button>
          )}
          <button type="submit" className="btn btn-primary btn-sm" disabled={voiceBusy || !transcript.trim()}>
            Preview Intent
          </button>
        </form>

        {parsedIntent && (
          <div className="panel" style={{ background: 'var(--bg-subtle)' }}>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <strong>{parsedIntent.label}</strong>
                <div className="muted mono" style={{ fontSize: 12 }}>
                  Intent: {parsedIntent.kind} · Risk Rank {parsedIntent.riskRank}
                  {voiceParserMeta
                    ? ` · Parser: ${voiceParserMeta.mode === 'provider' ? `AI Provider (${voiceParserMeta.providerId || 'routed'})` : 'Local Rules'}`
                    : ''}
                  {parsedIntent.requiresApprovalCard ? ' · Queues Approval Card (No Silent Execution)' : ' · Safe Read / Personal Workspace'}
                </div>
              </div>
              <div className="row">
                <button type="button" className="btn btn-sm" onClick={() => { setParsedIntent(null); setVoiceParserMeta(null); }}>Cancel</button>
                <button type="button" className="btn btn-primary btn-sm" disabled={voiceBusy} onClick={() => void handleExecuteVoice()}>
                  Confirm &amp; Execute
                </button>
              </div>
            </div>
          </div>
        )}

        {voiceOutput && <pre className="code-block">{voiceOutput}</pre>}
      </div>

      {/* 3. Visual Desktop Fallback & Desktop App Profiles */}
      {evolution && (
        <div className="panel section-stack">
          <div className="panel-header" style={{ marginBottom: 0 }}>
            <div>
              <h3>Desktop App Profiles &amp; Visual Fallback</h3>
              <p className="panel-subtitle">
                {evolution.visualFallback.detail}
              </p>
            </div>
            <span className={evolution.visualFallback.status === 'ready' ? 'status-text status-allow' : 'status-text status-ask'}>
              Visual Fallback: {evolution.visualFallback.status} (Rank {evolution.visualFallback.riskRank})
            </span>
          </div>

          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Application Profile</th>
                  <th>Dispatch Mode</th>
                  <th>Risk Rank</th>
                  <th>Visual Fallback</th>
                  <th>Guidance</th>
                </tr>
              </thead>
              <tbody>
                {evolution.desktopProfiles.map(prof => (
                  <tr key={prof.id}>
                    <td>
                      <strong>{prof.name}</strong>
                      <div className="mono muted" style={{ fontSize: 11 }}>{prof.processNames.join(', ')}</div>
                    </td>
                    <td className="mono muted" style={{ fontSize: 12 }}>{prof.mode}</td>
                    <td className="mono">Rank {prof.riskRank}</td>
                    <td className="muted">{prof.visualFallbackAllowed ? 'Opt-in (Rank 3)' : 'Disabled (Use Specialist)'}</td>
                    <td style={{ fontSize: 12.5 }}>{prof.supportedActions.join(' · ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
