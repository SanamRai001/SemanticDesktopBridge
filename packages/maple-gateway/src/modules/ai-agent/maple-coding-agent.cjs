'use strict';
// Maple Interactive Coding & Personal Agent Engine.
// Supports:
//   - Primary engine: Server-side Gemini API (`gemini-4-hydrogen` via @google/genai
//     Interactions API `ai.interactions.create` with native multi-turn function calling
//     and User-Agent: 'aistudio-build').
//   - Fallback engine: Maple's existing local-first Provider Router (Ollama / LM Studio)
//     using deterministic structured JSON tool-calling when GEMINI_API_KEY is absent
//     or Local-Only mode is selected.
//   - Safety boundary: Rank 0-1 read tools auto-run; Rank 2-4 write/terminal/browser/
//     desktop/Git/personal mutations pause atomically with an Inline Approval Request
//     (`Approve & Run` / `Deny`) and resume seamlessly with grounded tool results.
//   - Truthfulness: Every tool execution routes exclusively through UnifiedToolHub
//     with secret scrubbing and verified Action Receipts.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { LOCK_RANK, withFileLock } = require('../../file-lock.cjs');
const { writeAtomicProtectedFile } = require('../../hub-tokens.cjs');
const { scrubSecrets } = require('../../provider-credential-store.cjs');

const SESSIONS_SCHEMA = 'maple.coding-agent-sessions/1';
const DEFAULT_GEMINI_MODEL = 'gemini-4-hydrogen';
const MAX_SESSIONS = 40;
const MAX_MESSAGES_PER_SESSION = 160;
const MAX_TOOL_TURNS_PER_MESSAGE = 25;

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function defaultSessionsRoot(env = process.env) {
  const base = env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'Maple', 'agent-sessions');
}

function cleanStr(v, maxLen = 8000) {
  return scrubSecrets(String(v ?? '')).slice(0, maxLen);
}

function summarizeArgs(tool, args) {
  if (!isPlainObject(args)) return tool;
  if (tool === 'maple_code_edit_file' || tool === 'maple_code_create_file') {
    return `${tool} on ${args.path || '(file)'}`;
  }
  if (tool === 'maple_terminal_run' || tool === 'maple_terminal_bg_start') {
    const argv = Array.isArray(args.args) ? args.args.join(' ') : '';
    return `Run: ${args.executable || ''} ${argv}`.trim().slice(0, 160);
  }
  if (tool === 'maple_code_git_stage') {
    return `Stage files: ${(Array.isArray(args.paths) ? args.paths.join(', ') : '')}`.slice(0, 160);
  }
  if (tool === 'maple_code_git_commit') {
    return `Git commit: "${cleanStr(args.message || '', 120)}"`;
  }
  if (tool === 'maple_personal_upsert_task') {
    return `Personal task: "${cleanStr(args.title || '', 100)}" (${args.status || 'todo'})`;
  }
  if (tool === 'maple_personal_set_today') {
    return `Update Today's focus & objectives in My Maple`;
  }
  if (tool === 'maple_personal_checkin_habit') {
    return `Check in habit: ${cleanStr(args.title || args.id || 'habit', 80)}`;
  }
  if (tool === 'maple_noca_browser_navigate') {
    return `NOCA Browser navigate: ${cleanStr(args.url || '', 120)}`;
  }
  if (tool === 'maple_noca_browser_act') {
    const extra = args.action === 'type' && args.pressEnter ? ' (pressEnter)' : args.key ? ` (${args.key})` : '';
    return `NOCA Browser: ${args.action || ''}${extra}`;
  }
  if (tool === 'maple_noca_act') {
    const count = Array.isArray(args.actions) ? args.actions.length : 0;
    return `NOCA Desktop (${args.app || 'active'}): ${count} action${count === 1 ? '' : 's'}${args.verifyAfter ? ' + verify' : ''}`;
  }
  if (tool === 'maple_browser_act' || tool === 'maple_desktop_act') {
    return `${tool}: ${args.action || ''}`;
  }
  return `${tool}(${cleanStr(JSON.stringify(args), 140)})`;
}

function buildSystemInstruction({ scope, activeRepoPath, toolCount }) {
  return [
    'You are Maple, a grounded local-first Coding and Personal Assistant operating inside the owner\'s workspace.',
    `Active workspace root: ${activeRepoPath || process.cwd()}. Available Maple tools: ${toolCount}. Scope: ${scope}.`,
    '',
    'CORE OPERATING RULES (STRICT):',
    '1. ALWAYS inspect real state using Maple tools BEFORE answering questions about files, code, Git status, terminal outputs, browser pages, skills, workflows, or My Maple daily objectives/tasks/habits.',
    '2. NEVER invent, guess, or hallucinate file contents, line numbers, command outputs, test passes, or personal tasks. Base every claim strictly on observed tool results.',
    '3. When a write/edit/terminal/Git/personal-mutation tool is needed, call it directly with clean, minimal arguments—Maple will automatically present an inline approval card to the owner.',
    '4. If a tool returns BLOCKED, DENIED, FAILED, or UNKNOWN, report that status honestly and suggest the concrete next step—never pretend it succeeded.',
    '5. Keep answers concise, actionable, and clearly grounded with exact paths, outputs, or My Maple items observed.',
    '6. For coding tasks: inspect files/search first, make surgical edits, and offer to run tests/checks via maple_terminal_run or check git status.',
    '7. For autonomous browser/desktop missions: ALWAYS use maple_noca_browser_* (navigate, get_state, click, type with pressEnter: true, press_key, scroll) with expectUrlContains, expectUrlNotContains, expectTitleContains, and tabChanged: true for isolated web tasks so you never touch personal Firefox/ChatGPT tabs. For maple_noca_act desktop tasks, rely on requireForegroundApp: true (default with app), preTitleNotContains (e.g. ["ChatGPT"]), expectedRootId, verifyAfter: true, and verifyExpect (titleChanged, titleContains, titleNotContains); NEVER assume Ctrl+T or any hotkey succeeded from pixel diff alone, split tab creation from typing, and STOP on TARGET_MISMATCH instead of retrying blindly. Finish with a concise evidence-backed report listing what was verified.'
  ].join('\n');
}

function toGeminiFunctionTools(descriptors) {
  return descriptors.map(d => ({
    type: 'function',
    name: d.name,
    description: cleanStr(d.description || d.name, 400),
    parameters: isPlainObject(d.inputSchema) && d.inputSchema.type === 'object'
      ? d.inputSchema
      : { type: 'object', properties: {} }
  }));
}

function extractGeminiThoughtSummary(steps) {
  if (!Array.isArray(steps)) return '';
  const parts = [];
  for (const s of steps) {
    if (s && s.type === 'thought' && Array.isArray(s.summary)) {
      const text = s.summary
        .filter(c => c && c.type === 'text' && typeof c.text === 'string')
        .map(c => c.text)
        .join('');
      if (text.trim()) parts.push(text.trim());
    }
  }
  return parts.join('\n').slice(0, 1200);
}

function parseLocalModelTurn(rawText) {
  const txt = String(rawText || '').trim();
  const fenced = txt.match(/```(?:json)?\s*\r?\n([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : txt;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      const parsed = JSON.parse(candidate.slice(start, end + 1));
      if (isPlainObject(parsed)) {
        if (parsed.action === 'tool_call' && typeof parsed.tool === 'string' && parsed.tool.trim()) {
          return {
            action: 'tool_call',
            tool: parsed.tool.trim(),
            args: isPlainObject(parsed.args) ? parsed.args : {},
            thought: typeof parsed.thought === 'string' ? parsed.thought : ''
          };
        }
        if (parsed.action === 'final' && typeof parsed.answer === 'string') {
          return { action: 'final', answer: parsed.answer };
        }
      }
    } catch {}
  }
  return { action: 'final', answer: txt || 'No response generated.' };
}

function cleanOptionalModel(val) {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed || trimmed.length > 128 || trimmed.includes('\0') || /[\r\n]/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function createMapleCodingAgent({
  coordinationDir = null,
  rootDir = null,
  unifiedToolHub,
  providerRouter = null,
  configStore = null,
  geminiModel = null,
  workspaceRoot = process.cwd(),
  geminiClientFactory = null,
  now = () => Date.now(),
  lockTimeoutMs = 2000,
  staleLockMs = 10000
} = {}) {
  if (!unifiedToolHub || typeof unifiedToolHub.executeTool !== 'function') {
    throw new TypeError('unified_tool_hub_required');
  }

  function resolveGeminiModel() {
    const explicit = cleanOptionalModel(geminiModel);
    if (explicit) return explicit;
    const fromEnv = cleanOptionalModel(process.env.MAPLE_GEMINI_MODEL);
    if (fromEnv) return fromEnv;
    if (configStore && typeof configStore.getAi === 'function') {
      try {
        const fromConfig = cleanOptionalModel(configStore.getAi()?.geminiModel);
        if (fromConfig) return fromConfig;
      } catch {}
    }
    return DEFAULT_GEMINI_MODEL;
  }

  const baseDir = rootDir || (coordinationDir ? path.join(coordinationDir, 'agent-sessions') : defaultSessionsRoot());
  const storePath = path.join(baseDir, 'sessions.json');
  const lockPath = path.join(baseDir, 'sessions.lock');
  const recoverLockPath = path.join(baseDir, 'sessions.recover.lock');

  let cachedGeminiClient = null;
  let cachedGeminiKey = null;

  function ensureDirs() {
    fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 });
  }

  function withSessionLock(fn) {
    ensureDirs();
    return withFileLock({
      lockPath,
      recoverLockPath,
      rank: LOCK_RANK.AGENT_SESSIONS,
      lockTimeoutMs,
      staleLockMs,
      timeoutError: 'agent_sessions_lock_timeout'
    }, fn);
  }

  function readStoreRaw() {
    if (!fs.existsSync(storePath)) {
      return { schema: SESSIONS_SCHEMA, storeVersion: 0, updatedAt: null, sessions: [] };
    }
    const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8'));
    if (!isPlainObject(parsed) || parsed.schema !== SESSIONS_SCHEMA || !Array.isArray(parsed.sessions)) {
      throw new Error('malformed_agent_sessions_store');
    }
    return parsed;
  }

  function writeStoreLocked(state) {
    const next = {
      schema: SESSIONS_SCHEMA,
      storeVersion: (Number.isInteger(state.storeVersion) ? state.storeVersion : 0) + 1,
      updatedAt: new Date(now()).toISOString(),
      sessions: state.sessions.slice(0, MAX_SESSIONS)
    };
    writeAtomicProtectedFile(storePath, JSON.stringify(next, null, 2) + '\n');
    return next;
  }

  function publicSession(s) {
    if (!s) return null;
    return {
      sessionId: s.sessionId,
      title: s.title,
      engineMode: s.engineMode,
      activeEngine: s.activeEngine || null,
      scope: s.scope,
      activeRepoPath: s.activeRepoPath,
      status: s.status,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      messages: Array.isArray(s.messages) ? s.messages : [],
      pendingApproval: s.pendingApproval
        ? {
            approvalId: s.pendingApproval.approvalId,
            callId: s.pendingApproval.callId,
            tool: s.pendingApproval.tool,
            domain: s.pendingApproval.domain,
            riskRank: s.pendingApproval.riskRank,
            args: s.pendingApproval.args,
            summary: s.pendingApproval.summary,
            createdAt: s.pendingApproval.createdAt
          }
        : null,
      lastError: s.lastError || null
    };
  }

  function listSessions() {
    ensureDirs();
    const state = readStoreRaw();
    return state.sessions.map(s => ({
      sessionId: s.sessionId,
      title: s.title,
      engineMode: s.engineMode,
      activeEngine: s.activeEngine || null,
      scope: s.scope,
      activeRepoPath: s.activeRepoPath,
      status: s.status,
      messageCount: Array.isArray(s.messages) ? s.messages.length : 0,
      hasPendingApproval: Boolean(s.pendingApproval),
      updatedAt: s.updatedAt
    }));
  }

  function getSession(sessionId) {
    ensureDirs();
    const state = readStoreRaw();
    const found = state.sessions.find(s => s.sessionId === sessionId);
    return found ? publicSession(found) : null;
  }

  function createSession({ title = 'New Maple Session', engineMode = 'auto', scope = 'all', activeRepoPath = null } = {}) {
    const cleanEngine = ['auto', 'gemini', 'local'].includes(engineMode) ? engineMode : 'auto';
    const cleanScope = ['all', 'coding', 'personal'].includes(scope) ? scope : 'all';
    const iso = new Date(now()).toISOString();
    const session = {
      sessionId: `ag_${crypto.randomBytes(6).toString('hex')}`,
      title: cleanStr(title || 'New Maple Session', 100).trim() || 'New Maple Session',
      engineMode: cleanEngine,
      activeEngine: null,
      scope: cleanScope,
      activeRepoPath: activeRepoPath ? String(activeRepoPath).trim() : path.resolve(workspaceRoot),
      status: 'idle',
      createdAt: iso,
      updatedAt: iso,
      messages: [],
      pendingApproval: null,
      // Internal stateless replay buffer for Gemini multi-turn continuations (never contains API keys)
      geminiHistory: [],
      lastError: null
    };
    return withSessionLock(() => {
      const state = readStoreRaw();
      state.sessions.unshift(session);
      writeStoreLocked(state);
      return publicSession(session);
    });
  }

  function deleteSession(sessionId) {
    return withSessionLock(() => {
      const state = readStoreRaw();
      const before = state.sessions.length;
      state.sessions = state.sessions.filter(s => s.sessionId !== sessionId);
      if (state.sessions.length === before) return { deleted: false };
      writeStoreLocked(state);
      return { deleted: true };
    });
  }

  function updateSessionLocked(sessionId, mutator) {
    return withSessionLock(() => {
      const state = readStoreRaw();
      const idx = state.sessions.findIndex(s => s.sessionId === sessionId);
      if (idx === -1) throw new Error('agent_session_not_found');
      const current = state.sessions[idx];
      mutator(current);
      current.updatedAt = new Date(now()).toISOString();
      if (Array.isArray(current.messages) && current.messages.length > MAX_MESSAGES_PER_SESSION) {
        current.messages = current.messages.slice(-MAX_MESSAGES_PER_SESSION);
      }
      // Keep most recently updated session first
      state.sessions.splice(idx, 1);
      state.sessions.unshift(current);
      writeStoreLocked(state);
      return current;
    });
  }

  async function getGeminiClient() {
    if (typeof geminiClientFactory === 'function') {
      return geminiClientFactory();
    }
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey || !String(apiKey).trim()) return null;
    if (cachedGeminiClient && cachedGeminiKey === apiKey) return cachedGeminiClient;
    const mod = await import('@google/genai');
    const GoogleGenAI = mod.GoogleGenAI;
    if (typeof GoogleGenAI !== 'function') {
      throw new Error('google_genai_sdk_unavailable');
    }
    cachedGeminiClient = new GoogleGenAI({
      apiKey: String(apiKey).trim(),
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
    });
    cachedGeminiKey = apiKey;
    return cachedGeminiClient;
  }

  function getEngineStatus() {
    const geminiConfigured = Boolean(typeof geminiClientFactory === 'function' || (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim()));
    const localConfigured = Boolean(providerRouter && typeof providerRouter.executeCompletion === 'function');
    return {
      geminiConfigured,
      geminiModel: resolveGeminiModel(),
      localFallbackAvailable: localConfigured,
      defaultMode: geminiConfigured ? 'auto' : 'local',
      toolCount: unifiedToolHub.listTools({ scope: 'all' }).length
    };
  }

  async function runGeminiLoop(sessionId, initialInputSteps) {
    const activeModel = resolveGeminiModel();
    let ai = null;
    try {
      ai = await getGeminiClient();
    } catch (err) {
      return {
        ok: false,
        fallbackEligible: true,
        errorCode: err?.code === 'ERR_MODULE_NOT_FOUND' ? 'gemini_sdk_not_installed' : 'gemini_client_init_failed'
      };
    }
    if (!ai) {
      return { ok: false, fallbackEligible: true, errorCode: 'gemini_key_not_configured' };
    }

    let snapshot = withSessionLock(() => {
      const state = readStoreRaw();
      const s = state.sessions.find(x => x.sessionId === sessionId);
      if (!s) throw new Error('agent_session_not_found');
      return JSON.parse(JSON.stringify(s));
    });

    const descriptors = unifiedToolHub.listTools({ scope: snapshot.scope });
    const geminiTools = toGeminiFunctionTools(descriptors);
    const systemInstruction = buildSystemInstruction({
      scope: snapshot.scope,
      activeRepoPath: snapshot.activeRepoPath,
      toolCount: descriptors.length
    });

    let historySteps = Array.isArray(snapshot.geminiHistory) ? [...snapshot.geminiHistory] : [];
    if (Array.isArray(initialInputSteps) && initialInputSteps.length > 0) {
      historySteps = [...historySteps, ...initialInputSteps];
    }

    for (let turn = 0; turn < MAX_TOOL_TURNS_PER_MESSAGE; turn++) {
      let interaction;
      try {
        interaction = await ai.interactions.create({
          model: activeModel,
          input: historySteps,
          system_instruction: systemInstruction,
          tools: geminiTools,
          store: false
        });
      } catch (err) {
        const msg = cleanStr(err?.message || 'gemini_interaction_failed', 260);
        const fallbackEligible = /401|403|429|ENOTFOUND|ECONNREFUSED|fetch failed|API_KEY/i.test(msg);
        return { ok: false, fallbackEligible, errorCode: msg };
      }

      const steps = Array.isArray(interaction?.steps) ? interaction.steps : [];
      historySteps = [...historySteps, ...steps];

      const thoughtSummary = extractGeminiThoughtSummary(steps);
      const functionCalls = steps.filter(s => s && s.type === 'function_call');

      if (functionCalls.length === 0) {
        const finalText = cleanStr(interaction?.output_text || '', 24000).trim() ||
          'Completed inspection. See tool execution results above for observed Maple data.';
        updateSessionLocked(sessionId, s => {
          s.activeEngine = `gemini:${activeModel}`;
          s.status = 'completed';
          s.pendingApproval = null;
          s.lastError = null;
          s.geminiHistory = historySteps.slice(-60);
          s.messages.push({
            id: `msg_${crypto.randomBytes(5).toString('hex')}`,
            role: 'assistant',
            text: finalText,
            thought: thoughtSummary || null,
            engine: `gemini:${activeModel}`,
            createdAt: new Date(now()).toISOString()
          });
        });
        return { ok: true, paused: false };
      }

      // Process function calls: auto-run Rank 0-1 reads; pause on first Rank 2-4 write
      const resultSteps = [];
      for (let i = 0; i < functionCalls.length; i++) {
        const call = functionCalls[i];
        const callName = String(call.name || '');
        const callArgs = isPlainObject(call.arguments) ? call.arguments : {};
        const descriptor = unifiedToolHub.getToolDescriptor(callName);

        if (descriptor && descriptor.requiresApproval) {
          const approvalId = `apr_${crypto.randomBytes(6).toString('hex')}`;
          const remainingBatchCalls = functionCalls.slice(i + 1).map(c => ({
            id: c.id,
            name: c.name,
            arguments: isPlainObject(c.arguments) ? c.arguments : {}
          }));
          updateSessionLocked(sessionId, s => {
            s.activeEngine = `gemini:${activeModel}`;
            s.status = 'awaiting_approval';
            s.lastError = null;
            s.geminiHistory = [...historySteps, ...resultSteps].slice(-60);
            s.pendingApproval = {
              approvalId,
              callId: call.id,
              engine: 'gemini',
              tool: callName,
              domain: descriptor.domain,
              riskRank: descriptor.riskRank,
              args: callArgs,
              summary: summarizeArgs(callName, callArgs),
              remainingBatchCalls,
              createdAt: new Date(now()).toISOString()
            };
            s.messages.push({
              id: `msg_${crypto.randomBytes(5).toString('hex')}`,
              role: 'approval_request',
              approvalId,
              tool: callName,
              domain: descriptor.domain,
              riskRank: descriptor.riskRank,
              args: callArgs,
              summary: summarizeArgs(callName, callArgs),
              status: 'pending',
              createdAt: new Date(now()).toISOString()
            });
          });
          return { ok: true, paused: true };
        }

        // Auto-run safe read-only tool
        const execResult = await unifiedToolHub.executeTool({
          name: callName,
          args: callArgs,
          requester: `maple-agent:${sessionId}`,
          workspaceRoot: snapshot.activeRepoPath
        });

        updateSessionLocked(sessionId, s => {
          s.activeEngine = `gemini:${activeModel}`;
          s.messages.push({
            id: `msg_${crypto.randomBytes(5).toString('hex')}`,
            role: 'tool',
            tool: callName,
            domain: execResult.domain,
            riskRank: execResult.riskRank,
            args: callArgs,
            status: execResult.status,
            durationMs: execResult.durationMs,
            receiptId: execResult.receiptId,
            data: execResult.data,
            error: execResult.error,
            createdAt: new Date(now()).toISOString()
          });
        });

        resultSteps.push({
          type: 'function_result',
          call_id: call.id,
          name: callName,
          result: cleanStr(JSON.stringify(execResult), 18000)
        });
      }

      historySteps = [...historySteps, ...resultSteps];
    }

    updateSessionLocked(sessionId, s => {
      s.status = 'completed';
      s.geminiHistory = historySteps.slice(-60);
      s.messages.push({
        id: `msg_${crypto.randomBytes(5).toString('hex')}`,
        role: 'assistant',
        text: 'Reached the bounded tool-step limit for this turn. Review the executed tool cards above or send a follow-up prompt to continue.',
        engine: `gemini:${activeModel}`,
        createdAt: new Date(now()).toISOString()
      });
    });
    return { ok: true, paused: false };
  }

  async function runLocalFallbackLoop(sessionId) {
    if (!providerRouter || typeof providerRouter.executeCompletion !== 'function') {
      return { ok: false, errorCode: 'no_ai_backend_available' };
    }

    const snapshot = withSessionLock(() => {
      const state = readStoreRaw();
      const s = state.sessions.find(x => x.sessionId === sessionId);
      if (!s) throw new Error('agent_session_not_found');
      return JSON.parse(JSON.stringify(s));
    });

    const descriptors = unifiedToolHub.listTools({ scope: snapshot.scope });
    const toolGuide = descriptors
      .map(t => `- ${t.name} [${t.domain}, rank ${t.riskRank}]: ${t.description}`)
      .join('\n');

    const sysPrompt = [
      buildSystemInstruction({
        scope: snapshot.scope,
        activeRepoPath: snapshot.activeRepoPath,
        toolCount: descriptors.length
      }),
      '',
      'RESPONSE FORMAT (strict JSON only):',
      'To call a tool: {"action":"tool_call","tool":"<exact_tool_name>","args":{...},"thought":"brief reason"}',
      'To give final answer: {"action":"final","answer":"<concise grounded response>"}',
      '',
      'AVAILABLE TOOLS:',
      toolGuide
    ].join('\n');

    for (let turn = 0; turn < MAX_TOOL_TURNS_PER_MESSAGE; turn++) {
      const fresh = withSessionLock(() => {
        const state = readStoreRaw();
        return JSON.parse(JSON.stringify(state.sessions.find(x => x.sessionId === sessionId)));
      });
      const chatMessages = [{ role: 'system', content: sysPrompt }];
      for (const m of fresh.messages.slice(-24)) {
        if (m.role === 'user') chatMessages.push({ role: 'user', content: m.text });
        else if (m.role === 'assistant') chatMessages.push({ role: 'assistant', content: m.text });
        else if (m.role === 'tool') {
          chatMessages.push({
            role: 'user',
            content: `[Tool Result ${m.tool} status=${m.status} receipt=${m.receiptId || 'none'}]\n${cleanStr(JSON.stringify(m.data ?? m.error), 4000)}`
          });
        }
      }

      const completion = await providerRouter.executeCompletion({
        messages: chatMessages,
        maxTokens: 1200,
        timeoutMs: 30_000,
        allowFallback: true
      });
      if (!completion || !completion.ok) {
        return {
          ok: false,
          errorCode: completion?.safeMessage || completion?.errorCode || 'local_provider_unavailable'
        };
      }

      const engineTag = `local:${completion.providerKind || 'provider'}/${completion.model || 'default'}`;
      const parsed = parseLocalModelTurn(completion.assistantText);
      if (parsed.action === 'final') {
        updateSessionLocked(sessionId, s => {
          s.activeEngine = engineTag;
          s.status = 'completed';
          s.pendingApproval = null;
          s.lastError = null;
          s.messages.push({
            id: `msg_${crypto.randomBytes(5).toString('hex')}`,
            role: 'assistant',
            text: cleanStr(parsed.answer, 24000),
            engine: engineTag,
            createdAt: new Date(now()).toISOString()
          });
        });
        return { ok: true, paused: false };
      }

      const descriptor = unifiedToolHub.getToolDescriptor(parsed.tool);
      if (descriptor && descriptor.requiresApproval) {
        const approvalId = `apr_${crypto.randomBytes(6).toString('hex')}`;
        updateSessionLocked(sessionId, s => {
          s.activeEngine = engineTag;
          s.status = 'awaiting_approval';
          s.lastError = null;
          s.pendingApproval = {
            approvalId,
            callId: `local_${approvalId}`,
            engine: 'local',
            tool: parsed.tool,
            domain: descriptor.domain,
            riskRank: descriptor.riskRank,
            args: parsed.args,
            summary: summarizeArgs(parsed.tool, parsed.args),
            remainingBatchCalls: [],
            createdAt: new Date(now()).toISOString()
          };
          s.messages.push({
            id: `msg_${crypto.randomBytes(5).toString('hex')}`,
            role: 'approval_request',
            approvalId,
            tool: parsed.tool,
            domain: descriptor.domain,
            riskRank: descriptor.riskRank,
            args: parsed.args,
            summary: summarizeArgs(parsed.tool, parsed.args),
            status: 'pending',
            createdAt: new Date(now()).toISOString()
          });
        });
        return { ok: true, paused: true };
      }

      const execResult = await unifiedToolHub.executeTool({
        name: parsed.tool,
        args: parsed.args,
        requester: `maple-agent:${sessionId}`,
        workspaceRoot: fresh.activeRepoPath
      });
      updateSessionLocked(sessionId, s => {
        s.activeEngine = engineTag;
        s.messages.push({
          id: `msg_${crypto.randomBytes(5).toString('hex')}`,
          role: 'tool',
          tool: parsed.tool,
          domain: execResult.domain,
          riskRank: execResult.riskRank,
          args: parsed.args,
          status: execResult.status,
          durationMs: execResult.durationMs,
          receiptId: execResult.receiptId,
          data: execResult.data,
          error: execResult.error,
          createdAt: new Date(now()).toISOString()
        });
      });
    }

    updateSessionLocked(sessionId, s => {
      s.status = 'completed';
      s.messages.push({
        id: `msg_${crypto.randomBytes(5).toString('hex')}`,
        role: 'assistant',
        text: 'Reached the bounded tool-step limit for this local turn.',
        createdAt: new Date(now()).toISOString()
      });
    });
    return { ok: true, paused: false };
  }

  async function sendMessage({
    sessionId = null,
    text,
    engineMode = null,
    scope = null,
    activeRepoPath = null
  } = {}) {
    const promptText = cleanStr(text || '', 8000).trim();
    if (!promptText) throw new Error('message_text_required');

    let targetSessionId = sessionId;
    if (!targetSessionId) {
      const created = createSession({
        title: promptText.slice(0, 64),
        engineMode: engineMode || 'auto',
        scope: scope || 'all',
        activeRepoPath
      });
      targetSessionId = created.sessionId;
    }

    const updated = updateSessionLocked(targetSessionId, s => {
      if (s.pendingApproval) {
        throw new Error('pending_approval_must_be_resolved_first');
      }
      if (engineMode && ['auto', 'gemini', 'local'].includes(engineMode)) s.engineMode = engineMode;
      if (scope && ['all', 'coding', 'personal'].includes(scope)) s.scope = scope;
      if (activeRepoPath) s.activeRepoPath = String(activeRepoPath).trim();
      if (s.messages.length === 0 && s.title === 'New Maple Session') {
        s.title = promptText.slice(0, 64);
      }
      s.status = 'running';
      s.lastError = null;
      s.messages.push({
        id: `msg_${crypto.randomBytes(5).toString('hex')}`,
        role: 'user',
        text: promptText,
        createdAt: new Date(now()).toISOString()
      });
    });

    const userInputStep = [{
      type: 'user_input',
      content: [{ type: 'text', text: promptText }]
    }];

    let runRes;
    if (updated.engineMode === 'local') {
      runRes = await runLocalFallbackLoop(targetSessionId);
    } else if (updated.engineMode === 'gemini') {
      runRes = await runGeminiLoop(targetSessionId, userInputStep);
    } else {
      // Auto: Gemini primary, local Ollama/LM Studio fallback
      runRes = await runGeminiLoop(targetSessionId, userInputStep);
      if (!runRes.ok && runRes.fallbackEligible) {
        const localRes = await runLocalFallbackLoop(targetSessionId);
        if (localRes.ok) {
          runRes = localRes;
        } else {
          runRes = {
            ok: false,
            errorCode: `Gemini (${runRes.errorCode}) and local provider (${localRes.errorCode}) are unavailable. Configure GEMINI_API_KEY in Settings > Secrets or start Ollama/LM Studio in AI Providers.`
          };
        }
      }
    }

    if (!runRes.ok) {
      updateSessionLocked(targetSessionId, s => {
        s.status = 'error';
        s.lastError = cleanStr(runRes.errorCode || 'agent_turn_failed', 360);
      });
    }

    return getSession(targetSessionId);
  }

  async function resolveApproval({ sessionId, approvalId, decision } = {}) {
    if (!sessionId || !approvalId) throw new Error('session_and_approval_id_required');
    if (decision !== 'approve' && decision !== 'deny') throw new Error('decision_must_be_approve_or_deny');

    const pending = withSessionLock(() => {
      const state = readStoreRaw();
      const s = state.sessions.find(x => x.sessionId === sessionId);
      if (!s) throw new Error('agent_session_not_found');
      if (!s.pendingApproval || s.pendingApproval.approvalId !== approvalId) {
        throw new Error('pending_approval_not_found');
      }
      const copy = JSON.parse(JSON.stringify(s.pendingApproval));
      const repoPath = s.activeRepoPath;
      s.pendingApproval = null;
      s.status = 'running';
      for (const m of s.messages) {
        if (m.role === 'approval_request' && m.approvalId === approvalId) {
          m.status = decision === 'approve' ? 'approved' : 'denied';
          m.resolvedAt = new Date(now()).toISOString();
        }
      }
      writeStoreLocked(state);
      return { copy, repoPath };
    });

    const { copy, repoPath } = pending;
    let execResult;
    if (decision === 'approve') {
      execResult = await unifiedToolHub.executeTool({
        name: copy.tool,
        args: copy.args,
        requester: `maple-agent:${sessionId}:approved`,
        workspaceRoot: repoPath,
        ownerApproved: true
      });
    } else {
      execResult = await unifiedToolHub.executeTool({
        name: copy.tool,
        args: copy.args,
        requester: `maple-agent:${sessionId}:denied`,
        workspaceRoot: repoPath,
        authorize: () => ({ allowed: false, status: 'DENIED', reason: 'owner_declined_inline_approval' })
      });
    }

    const resultSteps = [{
      type: 'function_result',
      call_id: copy.callId,
      name: copy.tool,
      result: cleanStr(JSON.stringify(execResult), 18000)
    }];

    updateSessionLocked(sessionId, s => {
      s.messages.push({
        id: `msg_${crypto.randomBytes(5).toString('hex')}`,
        role: 'tool',
        tool: copy.tool,
        domain: execResult.domain,
        riskRank: execResult.riskRank,
        args: copy.args,
        status: execResult.status,
        durationMs: execResult.durationMs,
        receiptId: execResult.receiptId,
        data: execResult.data,
        error: execResult.error,
        approvedByOwner: decision === 'approve',
        createdAt: new Date(now()).toISOString()
      });
    });

    // Resume any remaining calls in the same Gemini batch if needed
    if (copy.engine === 'gemini' && Array.isArray(copy.remainingBatchCalls) && copy.remainingBatchCalls.length > 0) {
      for (let i = 0; i < copy.remainingBatchCalls.length; i++) {
        const nextCall = copy.remainingBatchCalls[i];
        const desc = unifiedToolHub.getToolDescriptor(nextCall.name);
        if (desc && desc.requiresApproval) {
          const nextAprId = `apr_${crypto.randomBytes(6).toString('hex')}`;
          updateSessionLocked(sessionId, s => {
            s.status = 'awaiting_approval';
            s.geminiHistory = [...(s.geminiHistory || []), ...resultSteps].slice(-60);
            s.pendingApproval = {
              approvalId: nextAprId,
              callId: nextCall.id,
              engine: 'gemini',
              tool: nextCall.name,
              domain: desc.domain,
              riskRank: desc.riskRank,
              args: nextCall.arguments,
              summary: summarizeArgs(nextCall.name, nextCall.arguments),
              remainingBatchCalls: copy.remainingBatchCalls.slice(i + 1),
              createdAt: new Date(now()).toISOString()
            };
            s.messages.push({
              id: `msg_${crypto.randomBytes(5).toString('hex')}`,
              role: 'approval_request',
              approvalId: nextAprId,
              tool: nextCall.name,
              domain: desc.domain,
              riskRank: desc.riskRank,
              args: nextCall.arguments,
              summary: summarizeArgs(nextCall.name, nextCall.arguments),
              status: 'pending',
              createdAt: new Date(now()).toISOString()
            });
          });
          return getSession(sessionId);
        }

        const r = await unifiedToolHub.executeTool({
          name: nextCall.name,
          args: nextCall.arguments,
          requester: `maple-agent:${sessionId}`,
          workspaceRoot: repoPath
        });
        updateSessionLocked(sessionId, s => {
          s.messages.push({
            id: `msg_${crypto.randomBytes(5).toString('hex')}`,
            role: 'tool',
            tool: nextCall.name,
            domain: r.domain,
            riskRank: r.riskRank,
            args: nextCall.arguments,
            status: r.status,
            durationMs: r.durationMs,
            receiptId: r.receiptId,
            data: r.data,
            error: r.error,
            createdAt: new Date(now()).toISOString()
          });
        });
        resultSteps.push({
          type: 'function_result',
          call_id: nextCall.id,
          name: nextCall.name,
          result: cleanStr(JSON.stringify(r), 18000)
        });
      }
    }

    const runRes = copy.engine === 'local'
      ? await runLocalFallbackLoop(sessionId)
      : await runGeminiLoop(sessionId, resultSteps);

    if (!runRes.ok) {
      updateSessionLocked(sessionId, s => {
        s.status = 'error';
        s.lastError = cleanStr(runRes.errorCode || 'agent_resume_failed', 360);
      });
    }

    return getSession(sessionId);
  }

  return Object.freeze({
    getEngineStatus,
    listSessions,
    getSession,
    createSession,
    deleteSession,
    sendMessage,
    resolveApproval
  });
}

module.exports = {
  GEMINI_MODEL: DEFAULT_GEMINI_MODEL,
  DEFAULT_GEMINI_MODEL,
  createMapleCodingAgent
};
