'use strict';
// Phase 6 (F8) — Guarded Evolution Capabilities:
// 1. Voice Dispatch (reviewable spoken/dictated transcript -> structured intent -> explicit owner confirmation)
// 2. Visual Desktop Fallback contract (Risk Rank 3 + screenshot confirmation; honest win32 gating)
// 3. Broader Desktop App Profiles (VS Code, Explorer, Terminal, Chrome/Edge, Notepad/Docs)
const { scrubSecrets } = require('../../provider-credential-store.cjs');

const DESKTOP_APP_PROFILES = Object.freeze([
  {
    id: 'vscode',
    name: 'Visual Studio Code',
    processNames: ['Code.exe'],
    mode: 'uia-primary',
    riskRank: 2,
    safeCapabilities: ['desktop.observe', 'desktop.inspect', 'desktop.safe_keys'],
    supportedActions: ['Focus editor', 'Save active file (Ctrl+S)', 'Open command palette', 'Inspect open tabs'],
    visualFallbackAllowed: true
  },
  {
    id: 'windows-terminal',
    name: 'Windows Terminal',
    processNames: ['WindowsTerminal.exe', 'pwsh.exe'],
    mode: 'specialist-terminal-preferred',
    riskRank: 2,
    safeCapabilities: ['terminal.status', 'terminal.run_confined'],
    supportedActions: ['Prefer TerminalAgent workspace-confined execution over raw keystrokes'],
    visualFallbackAllowed: false
  },
  {
    id: 'file-explorer',
    name: 'Windows File Explorer',
    processNames: ['explorer.exe'],
    mode: 'uia-primary',
    riskRank: 2,
    safeCapabilities: ['desktop.observe', 'desktop.inspect'],
    supportedActions: ['Inspect active folder path', 'Read visible file list'],
    visualFallbackAllowed: true
  },
  {
    id: 'chromium-browser',
    name: 'Chrome & Edge (Web & AI Chats)',
    processNames: ['chrome.exe', 'msedge.exe'],
    mode: 'browser-agent-preferred',
    riskRank: 2,
    safeCapabilities: ['browser.inspect', 'browser.existing_session', 'extension.bridge'],
    supportedActions: ['Prefer BrowserAgent or Maple MV3 Extension for DeepSeek / AI Studio / web apps'],
    visualFallbackAllowed: true
  },
  {
    id: 'notepad-docs',
    name: 'Notepad & Local Document Editors',
    processNames: ['Notepad.exe', 'WINWORD.EXE'],
    mode: 'uia-primary',
    riskRank: 3,
    safeCapabilities: ['desktop.observe', 'desktop.inspect', 'desktop.act'],
    supportedActions: ['Inspect document window', 'Guarded save/navigation with owner approval'],
    visualFallbackAllowed: true
  }
]);

function createEvolutionCapabilities({
  personalWorkspaceStore = null,
  agentOrchestrator = null,
  deviceRegistry = null,
  providerRouter = null,
  receiptStore = null,
  auditLogger = null
} = {}) {
  function getEvolutionStatus() {
    const isWin = process.platform === 'win32';
    let providerAvailable = false;
    try {
      const sel = providerRouter?.selectCandidates?.({});
      providerAvailable = Array.isArray(sel?.candidates) && sel.candidates.length > 0;
    } catch {}
    return {
      voiceDispatch: {
        status: 'ready',
        mode: providerAvailable ? 'provider-assisted-with-local-fallback' : 'local-guarded-parser',
        providerAssisted: providerAvailable,
        requiresConfirmation: true,
        detail: providerAvailable
          ? 'Configured AI provider assists natural-language intent parsing with local fallback; explicit owner confirmation is always required.'
          : 'Browser speech dictation + deterministic local intent parser active; explicit owner confirmation is always required.'
      },
      visualFallback: {
        status: isWin ? 'ready' : 'unavailable',
        platform: process.platform,
        riskRank: 3,
        requiresScreenshotConfirmation: true,
        detail: isWin
          ? 'Windows host detected: visual coordinate fallback available only after UIA miss + Risk Rank 3 owner confirmation.'
          : `Non-Windows host (${process.platform}): visual fallback contract registered; live capture & pointer dispatch require Windows host.`
      },
      desktopProfiles: DESKTOP_APP_PROFILES
    };
  }

  function parseVoiceCommand({ transcript }) {
    const clean = scrubSecrets(String(transcript || '').trim()).slice(0, 500);
    if (!clean) throw new Error('voice_transcript_required');
    const lower = clean.toLowerCase();

    // 1. Add task to My Maple
    const addTaskMatch = clean.match(/^(?:add|create|remind me to|new)\s+(?:a\s+)?(?:task|todo|reminder)?\s*(?:to\s+)?(.+)$/i);
    if (addTaskMatch && !lower.includes('terminal') && !lower.includes('browser') && !lower.includes('desktop')) {
      const title = addTaskMatch[1].trim().replace(/[.!?]+$/, '');
      if (title.length >= 2) {
        return {
          transcript: clean,
          intent: {
            kind: 'workspace.add_task',
            label: `Add task to My Maple: "${title}"`,
            riskRank: 1,
            requiresApprovalCard: false,
            params: { title, priority: lower.includes('urgent') || lower.includes('high') ? 'p1' : 'p2' }
          }
        };
      }
    }

    // 2. Daily summary
    if (/\b(daily summary|briefing|what['’]?s on today|my today|summarize today)\b/i.test(lower)) {
      return {
        transcript: clean,
        intent: {
          kind: 'workspace.daily_summary',
          label: 'Generate My Maple Daily Summary',
          riskRank: 1,
          requiresApprovalCard: false,
          params: {}
        }
      };
    }

    // 3. Safe read-only specialist checks
    if (/\b(terminal|shell)\b/i.test(lower) && /\b(status|check|list|health)\b/i.test(lower)) {
      return {
        transcript: clean,
        intent: {
          kind: 'specialist.read',
          label: 'Check Terminal Agent status (read-only)',
          riskRank: 1,
          requiresApprovalCard: false,
          params: { agentId: 'terminal', action: 'status' }
        }
      };
    }
    if (/\b(browser|tabs?)\b/i.test(lower) && /\b(status|list|check|open)\b/i.test(lower)) {
      return {
        transcript: clean,
        intent: {
          kind: 'specialist.read',
          label: 'List active Browser Agent sessions (read-only)',
          riskRank: 1,
          requiresApprovalCard: false,
          params: { agentId: 'browser', action: 'list_sessions' }
        }
      };
    }
    if (/\b(desktop|windows?)\b/i.test(lower) && /\b(list|inspect|check|status)\b/i.test(lower)) {
      return {
        transcript: clean,
        intent: {
          kind: 'specialist.read',
          label: 'Inspect Desktop Agent windows (read-only)',
          riskRank: 1,
          requiresApprovalCard: false,
          params: { agentId: 'desktop', action: 'list_windows' }
        }
      };
    }

    // 4. Anything else defaults fail-closed to a Risk Rank 2 approval request (never silent execution)
    const targetAgent = /\b(browser|url|site|web)\b/i.test(lower)
      ? 'browser'
      : /\b(desktop|window|app|click)\b/i.test(lower)
      ? 'desktop'
      : 'terminal';

    return {
      transcript: clean,
      parserMode: 'local-rules',
      providerId: null,
      intent: {
        kind: 'specialist.approval_required',
        label: `Queue guarded ${targetAgent} approval: "${clean.slice(0, 72)}"`,
        riskRank: 2,
        requiresApprovalCard: true,
        params: {
          agentId: targetAgent,
          action: targetAgent === 'terminal' ? 'status' : targetAgent === 'browser' ? 'list_sessions' : 'list_windows',
          prompt: clean
        }
      }
    };
  }

  async function parseVoiceCommandSmart({ transcript, useProvider = true } = {}) {
    const fallback = parseVoiceCommand({ transcript });
    if (!useProvider || !providerRouter || typeof providerRouter.selectCandidates !== 'function' || typeof providerRouter.executeCompletion !== 'function') {
      return { ...fallback, parserMode: 'local-rules', providerId: null };
    }
    try {
      const sel = providerRouter.selectCandidates({});
      if (!Array.isArray(sel?.candidates) || sel.candidates.length === 0) {
        return { ...fallback, parserMode: 'local-rules', providerId: null };
      }
      const res = await providerRouter.executeCompletion({
        messages: [
          {
            role: 'system',
            content:
              'Classify the user voice transcript into strictly ONE JSON object with keys: kind ("workspace.add_task"|"workspace.daily_summary"|"specialist.read"|"specialist.approval_required"), title (string optional), priority ("p1"|"p2" optional), agentId ("terminal"|"browser"|"desktop" optional), action ("status"|"list_sessions"|"list_windows" optional). Return JSON only.'
          },
          { role: 'user', content: fallback.transcript }
        ],
        maxTokens: 160,
        temperature: 0
      });
      const rawText = String(res?.assistantText || res?.outputText || res?.content || res?.text || '').trim();
      const jsonMatch = rawText.match(/\{[\s\S]*\}/);
      if (!res?.ok || !jsonMatch) {
        return { ...fallback, parserMode: 'local-rules', providerId: null };
      }
      const parsed = JSON.parse(jsonMatch[0]);
      const kind = parsed?.kind;
      if (kind === 'workspace.add_task' && typeof parsed.title === 'string' && parsed.title.trim().length >= 2) {
        const title = scrubSecrets(parsed.title.trim()).slice(0, 180);
        return {
          transcript: fallback.transcript,
          parserMode: 'provider',
          providerId: res.providerId || null,
          intent: {
            kind: 'workspace.add_task',
            label: `Add task to My Maple: "${title}"`,
            riskRank: 1,
            requiresApprovalCard: false,
            params: { title, priority: parsed.priority === 'p1' ? 'p1' : 'p2' }
          }
        };
      }
      if (kind === 'workspace.daily_summary') {
        return {
          transcript: fallback.transcript,
          parserMode: 'provider',
          providerId: res.providerId || null,
          intent: {
            kind: 'workspace.daily_summary',
            label: 'Generate My Maple Daily Summary',
            riskRank: 1,
            requiresApprovalCard: false,
            params: {}
          }
        };
      }
      if (kind === 'specialist.read' && ['terminal', 'browser', 'desktop'].includes(parsed.agentId)) {
        const allowedAction = parsed.agentId === 'terminal'
          ? 'status'
          : parsed.agentId === 'browser'
          ? 'list_sessions'
          : 'list_windows';
        return {
          transcript: fallback.transcript,
          parserMode: 'provider',
          providerId: res.providerId || null,
          intent: {
            kind: 'specialist.read',
            label: `Inspect ${parsed.agentId} agent (${allowedAction}, read-only)`,
            riskRank: 1,
            requiresApprovalCard: false,
            params: { agentId: parsed.agentId, action: allowedAction }
          }
        };
      }
      if (kind === 'specialist.approval_required') {
        const targetAgent = ['terminal', 'browser', 'desktop'].includes(parsed.agentId)
          ? parsed.agentId
          : (fallback.intent?.params?.agentId || 'terminal');
        return {
          transcript: fallback.transcript,
          parserMode: 'provider',
          providerId: res.providerId || null,
          intent: {
            kind: 'specialist.approval_required',
            label: `Queue guarded ${targetAgent} approval: "${fallback.transcript.slice(0, 72)}"`,
            riskRank: 2,
            requiresApprovalCard: true,
            params: {
              agentId: targetAgent,
              action: targetAgent === 'terminal' ? 'status' : targetAgent === 'browser' ? 'list_sessions' : 'list_windows',
              prompt: fallback.transcript
            }
          }
        };
      }
      return { ...fallback, parserMode: 'local-rules', providerId: null };
    } catch {
      return { ...fallback, parserMode: 'local-rules', providerId: null };
    }
  }

  async function executeVoiceIntent({ intent, confirmed = false }) {
    if (confirmed !== true) {
      throw new Error('explicit_owner_confirmation_required');
    }
    if (!intent || typeof intent !== 'object' || typeof intent.kind !== 'string') {
      throw new Error('invalid_voice_intent');
    }

    const recordReceipt = (outcome, summary, riskRank = 1) => {
      if (!receiptStore || typeof receiptStore.recordReceipt !== 'function') return null;
      try {
        return receiptStore.recordReceipt({
          clientId: 'owner-voice-dispatch',
          tool: `maple_voice_${intent.kind.replace(/\./g, '_')}`,
          capability: `voice.${intent.kind}`,
          riskRank,
          outcome,
          summary: scrubSecrets(summary)
        });
      } catch {
        return null;
      }
    };

    if (intent.kind === 'workspace.add_task') {
      if (!personalWorkspaceStore) throw new Error('personal_workspace_unavailable');
      const title = scrubSecrets(String(intent.params?.title || '').trim()).slice(0, 200);
      if (!title) throw new Error('task_title_required');
      const created = personalWorkspaceStore.upsertTask({
        title,
        priority: intent.params?.priority === 'p1' ? 'p1' : 'p2'
      });
      const rec = recordReceipt('COMPLETED', `Voice added task "${title}"`, 1);
      return { status: 'COMPLETED', task: created.task, receiptId: rec?.receiptId || null };
    }

    if (intent.kind === 'workspace.daily_summary') {
      if (!personalWorkspaceStore) throw new Error('personal_workspace_unavailable');
      const summary = personalWorkspaceStore.generateDailySummary();
      const rec = recordReceipt('COMPLETED', 'Voice generated My Maple daily summary', 1);
      return { status: 'COMPLETED', summary, receiptId: rec?.receiptId || null };
    }

    if (intent.kind === 'specialist.read') {
      const agentId = ['terminal', 'browser', 'desktop'].includes(intent.params?.agentId)
        ? intent.params.agentId
        : 'terminal';
      const action = ['status', 'list_sessions', 'list_windows'].includes(intent.params?.action)
        ? intent.params.action
        : 'status';
      if (!agentOrchestrator) throw new Error('agent_orchestrator_unavailable');
      const res = await agentOrchestrator.dispatch({
        agentId,
        action,
        args: {},
        clientId: 'owner-voice-dispatch'
      });
      return { status: res.status, result: res, receiptId: res.receiptId || null };
    }

    if (intent.kind === 'specialist.approval_required') {
      if (!deviceRegistry) throw new Error('approval_queue_unavailable');
      const agentId = ['terminal', 'browser', 'desktop'].includes(intent.params?.agentId)
        ? intent.params.agentId
        : 'terminal';
      const defaultAction = agentId === 'terminal' ? 'status' : agentId === 'browser' ? 'list_sessions' : 'list_windows';
      const action = typeof intent.params?.action === 'string' && /^[a-z0-9_.-]{1,64}$/i.test(intent.params.action)
        ? intent.params.action
        : defaultAction;
      const prompt = scrubSecrets(String(intent.params?.prompt || intent.label || 'Voice action')).slice(0, 200);
      const created = deviceRegistry.createApprovalRequest({
        title: `Voice request: ${prompt.slice(0, 80)}`,
        summary: `Owner voice dispatch queued ${agentId}.${action} for explicit review.`,
        tool: `maple_agent_${agentId}`,
        riskRank: 2,
        target: `${agentId}.${action}`,
        requestedBy: 'owner-voice-dispatch',
        executionPlan: {
          kind: 'specialist',
          agentId,
          action,
          args: {}
        }
      });
      if (auditLogger && typeof auditLogger.recordAuthzDecision === 'function') {
        try {
          auditLogger.recordAuthzDecision({
            clientId: 'owner-voice-dispatch',
            clientGeneration: 1,
            transport: 'control-api',
            tool: `maple_agent_${agentId}`,
            capability: `voice.${agentId}.queued`,
            riskRank: 2,
            decision: 'ASK',
            approvalMode: 'OWNER_CONFIRMATION_QUEUE',
            reason: 'voice_mutation_requires_approval_card'
          });
        } catch {}
      }
      const rec = recordReceipt('WAITING_APPROVAL', `Voice queued approval ${created.approval.approvalId}`, 2);
      return {
        status: 'WAITING_APPROVAL',
        approval: created.approval,
        receiptId: rec?.receiptId || null,
        message: 'Queued as a guarded approval card in Devices & Mobile / Activity.'
      };
    }

    throw new Error(`unsupported_voice_intent:${intent.kind}`);
  }

  return Object.freeze({
    getEvolutionStatus,
    parseVoiceCommand,
    parseVoiceCommandSmart,
    executeVoiceIntent
  });
}

module.exports = {
  DESKTOP_APP_PROFILES,
  createEvolutionCapabilities
};
