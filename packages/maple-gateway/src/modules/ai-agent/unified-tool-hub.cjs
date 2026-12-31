'use strict';
// Unified Maple Tool Hub — single source of truth exposing ALL Maple capabilities
// (Code/Files/Git, Terminal, Browser, Desktop, My Maple Personal Workspace, Skillful
// Catalog & Plugins, Scheduled Workflows, Devices, Receipts) uniformly across:
//   1. Maple's built-in Coding & Personal Agent (Gemini + Ollama/LM Studio)
//   2. Inbound MCP Hub (/mcp)
//   3. Non-MCP Web AI Browser Extension (maple-tool / maple-result blocks)
//   4. Unified Programmatic REST API (/api/v1/tools/*)
//
// Security invariants:
// - Workspace-confined file/search/Git operations via path.resolve (zero traversal outside root)
// - Secret-file denylist (.env, private keys, credentials) on read/write/stage
// - Zero shell interpolation (shell: false) on all git/terminal executions
// - Secret scrubbing on every result envelope via scrubSecrets()
// - Centralized Action Receipt + audit logging on every tool invocation

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { probeMedia, runFfmpegOperation } = require('../../adapters/ffmpeg-adapter.cjs');
const { listCapCutDrafts } = require('../../adapters/capcut-draft-reader.cjs');
const { editCapCutDraft } = require('../../adapters/capcut-draft-editor.cjs');
const { sendWindowsMediaKey, MEDIA_ACTIONS } = require('../../adapters/windows-media-keys.cjs');
const { openWindowsApp } = require('../../adapters/windows-app-launcher.cjs');
const { spawn } = require('node:child_process');
const { scrubSecrets } = require('../../provider-credential-store.cjs');
const { applySmartEdit } = require('./smart-edit.cjs');
const { isSupportedDocumentPath, readDocumentFile } = require('./document-reader.cjs');
const { createSearchSessionManager } = require('./search-sessions.cjs');

const MAX_READ_BYTES = 64 * 1024;
const MAX_EDIT_BYTES = 256 * 1024;
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.turbo', 'coverage', '.cache']);
const SENSITIVE_FILE_RE = /(^|[\\/])(\.env(\..+)?|id_rsa|id_ed25519|.*\.pem|.*\.key|.*\.p12|.*\.pfx|.*\.dpapi|maple-control-bootstrap\.token|supervisor-control\.token|credentials\.json|secrets\.json|plugin-secrets\.json|hub-clients\.json|oauth-store\.json|ai-providers\.json|secret-vault\.json|\.npmrc|\.netrc)$/i;

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function cleanStr(v, maxLen = 4000) {
  return scrubSecrets(String(v ?? '')).slice(0, maxLen);
}

function sha256Hex(content) {
  return crypto.createHash('sha256').update(String(content), 'utf8').digest('hex');
}

function isSensitivePath(relOrAbsPath) {
  return SENSITIVE_FILE_RE.test(String(relOrAbsPath || ''));
}

function runProcess(exe, args, { cwd, timeoutMs = 15000 } = {}) {
  return new Promise(resolve => {
    const startedAt = Date.now();
    const child = spawn(exe, args, {
      cwd,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        GIT_OPTIONAL_LOCKS: '0'
      }
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill('SIGKILL'); } catch {}
      resolve({
        ok: false,
        timedOut: true,
        exitCode: null,
        stdout: scrubSecrets(stdout).slice(0, 24000),
        stderr: scrubSecrets(stderr).slice(0, 8000),
        durationMs: Date.now() - startedAt
      });
    }, Math.max(1000, Math.min(60000, Number(timeoutMs) || 15000)));
    timer.unref?.();

    child.stdout.on('data', chunk => {
      if (stdout.length < 48000) stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', chunk => {
      if (stderr.length < 16000) stderr += chunk.toString('utf8');
    });
    child.on('error', err => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        ok: false,
        timedOut: false,
        exitCode: null,
        stdout: '',
        stderr: scrubSecrets(err?.message || 'spawn_failed'),
        durationMs: Date.now() - startedAt
      });
    });
    child.on('close', code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        ok: code === 0,
        timedOut: false,
        exitCode: code,
        stdout: scrubSecrets(stdout).slice(0, 24000),
        stderr: scrubSecrets(stderr).slice(0, 8000),
        durationMs: Date.now() - startedAt
      });
    });
  });
}

function createUnifiedToolHub({
  workspaceRoot = process.cwd(),
  agentOrchestrator = null,
  personalWorkspaceStore = null,
  catalogStore = null,
  hybridSearch = null,
  pluginsHub = null,
  skillfulTools = null,
  workflowScheduler = null,
  deviceRegistry = null,
  capabilityPackageManager = null,
  outboundMcpManager = null,
  listDiscoveredRepos = null,
  rank3ControlGrant = null,
  freefallController = null,
  nocaController = null,
  nocaBrowserController = null,
  receiptStore = null,
  auditLogger = null
} = {}) {
  const defaultRoot = path.resolve(workspaceRoot);
  const searchSessionManager = createSearchSessionManager();

  function resolveWorkspaceRoot(overrideRoot) {
    if (!overrideRoot || typeof overrideRoot !== 'string' || !overrideRoot.trim()) {
      return defaultRoot;
    }
    const candidate = path.resolve(defaultRoot, overrideRoot.trim());
    // Allow either within defaultRoot or any discovered repo root
    if (candidate === defaultRoot || candidate.startsWith(defaultRoot + path.sep)) {
      return candidate;
    }
    if (typeof listDiscoveredRepos === 'function') {
      try {
        const repos = listDiscoveredRepos() || [];
        for (const r of repos) {
          if (r?.path) {
            const rp = path.resolve(r.path);
            if (candidate === rp || candidate.startsWith(rp + path.sep)) return rp;
          }
        }
      } catch {}
    }
    throw new Error('workspace_root_outside_allowed_boundary');
  }

  function resolveRealBoundaryPath(targetPath) {
    if (fs.existsSync(targetPath)) {
      return fs.realpathSync(targetPath);
    }
    const missingSegments = [];
    let current = targetPath;
    while (current && !fs.existsSync(current)) {
      missingSegments.unshift(path.basename(current));
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
    const realBase = fs.existsSync(current) ? fs.realpathSync(current) : current;
    return missingSegments.length > 0 ? path.join(realBase, ...missingSegments) : realBase;
  }

  function resolveSafePath(relPath, baseRoot = defaultRoot) {
    const root = resolveWorkspaceRoot(baseRoot);
    const cleaned = String(relPath || '.').trim();
    if (!cleaned || cleaned.includes('\0')) throw new Error('invalid_path');
    const resolved = path.resolve(root, cleaned);
    if (resolved !== root && !resolved.startsWith(root + path.sep)) {
      throw new Error('path_outside_workspace_boundary');
    }
    const realRoot = fs.existsSync(root) ? fs.realpathSync(root) : root;
    const realResolved = resolveRealBoundaryPath(resolved);
    if (realResolved !== realRoot && !realResolved.startsWith(realRoot + path.sep)) {
      throw new Error('symlink_outside_workspace_boundary');
    }
    if (SENSITIVE_FILE_RE.test(realResolved)) {
      throw new Error('sensitive_file_blocked');
    }
    return {
      root: realRoot,
      absPath: realResolved,
      relPath: path.relative(realRoot, realResolved) || '.'
    };
  }

  function listFilesRecursive(dir, root, { maxDepth = 3, maxEntries = 120, filter = '' } = {}) {
    const entries = [];
    const filterLower = String(filter || '').trim().toLowerCase();

    function walk(current, depth) {
      if (entries.length >= maxEntries || depth > maxDepth) return;
      let items;
      try {
        items = fs.readdirSync(current, { withFileTypes: true });
      } catch {
        return;
      }
      items.sort((a, b) => a.name.localeCompare(b.name));
      for (const item of items) {
        if (entries.length >= maxEntries) break;
        if (SKIP_DIRS.has(item.name)) continue;
        const abs = path.join(current, item.name);
        const rel = path.relative(root, abs).replace(/\\/g, '/');
        if (isSensitivePath(rel)) continue;
        if (!filterLower || rel.toLowerCase().includes(filterLower)) {
          entries.push({
            path: rel,
            type: item.isDirectory() ? 'dir' : 'file'
          });
        }
        if (item.isDirectory() && depth < maxDepth) {
          walk(abs, depth + 1);
        }
      }
    }

    walk(dir, 0);
    return entries;
  }

  // Core unified tool definitions
  const STATIC_TOOLS = [
    // --- CODING & GIT ---
    {
      name: 'maple_code_repos',
      domain: 'coding',
      riskRank: 0,
      description: 'List Maple workspace root and discovered local Git repositories.',
      inputSchema: { type: 'object', properties: {} }
    },
    {
      name: 'maple_code_list_files',
      domain: 'coding',
      riskRank: 0,
      description: 'List files and directories inside the active Maple workspace or repository.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative directory path inside workspace (default ".").' },
          filter: { type: 'string', description: 'Optional case-insensitive substring filter on file paths.' },
          maxDepth: { type: 'integer', description: 'Max recursion depth (1-6, default 3).' }
        }
      }
    },
    {
      name: 'maple_code_read_file',
      domain: 'coding',
      riskRank: 0,
      description: 'Read a text/source file or bounded document (.docx, .xlsx, .pdf) inside the workspace with optional startLine (1-indexed or negative tail offset) and endLine.',
      inputSchema: {
        type: 'object',
        required: ['path'],
        properties: {
          path: { type: 'string', description: 'Relative file path within workspace.' },
          startLine: { type: 'integer', description: 'Optional 1-indexed start line, or negative tail offset from end of file (e.g. -50 for last 50 lines).' },
          endLine: { type: 'integer', description: 'Optional 1-indexed end line.' }
        }
      }
    },
    {
      name: 'maple_code_search',
      domain: 'coding',
      riskRank: 0,
      description: 'Search text or file paths across workspace files using ripgrep (with pure-Node fallback) and paginated sessions.',
      inputSchema: {
        type: 'object',
        required: [],
        properties: {
          query: { type: 'string', description: 'Text or regex query to search for (required unless resuming via sessionId).' },
          path: { type: 'string', description: 'Optional subdirectory or file path to restrict search (default ".").' },
          searchType: { type: 'string', enum: ['content', 'files'], description: 'Search mode: "content" (default) or "files".' },
          regex: { type: 'boolean', description: 'Treat query as a regular expression (default false).' },
          ignoreCase: { type: 'boolean', description: 'Case-insensitive search (default true).' },
          fileGlob: { type: 'string', description: 'Optional glob filter (e.g. "*.cjs" or "src/**/*.js").' },
          contextLines: { type: 'integer', minimum: 0, maximum: 5, description: 'Number of context lines before/after each match in content mode (0-5, default 0).' },
          sessionId: { type: 'string', description: 'Existing search session ID to paginate cached results.' },
          offset: { type: 'integer', minimum: 0, description: '0-indexed pagination offset (default 0).' },
          limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Max matches per page (1-200, default 50).' }
        }
      }
    },
    {
      name: 'maple_code_edit_file',
      domain: 'coding',
      riskRank: 2,
      description: 'Apply an exact text replacement (preserving CRLF/LF line endings) in a workspace file and return a unified diff preview. Requires owner approval.',
      inputSchema: {
        type: 'object',
        required: ['path', 'oldText', 'newText'],
        properties: {
          path: { type: 'string', description: 'Relative path to the file to edit.' },
          oldText: { type: 'string', description: 'Exact existing text to replace.' },
          newText: { type: 'string', description: 'Replacement text.' },
          expectedReplacements: { type: 'integer', minimum: 1, maximum: 1000, description: 'Expected number of exact replacements to apply (default 1).' }
        }
      }
    },
    {
      name: 'maple_code_create_file',
      domain: 'coding',
      riskRank: 2,
      description: 'Create or update a file inside the workspace boundary. Requires owner approval.',
      inputSchema: {
        type: 'object',
        required: ['path', 'content'],
        properties: {
          path: { type: 'string', description: 'Relative path for the file.' },
          content: { type: 'string', description: 'Full UTF-8 file content.' },
          overwrite: { type: 'boolean', description: 'Allow overwriting an existing file (default false).' }
        }
      }
    },
    {
      name: 'maple_code_git_status',
      domain: 'coding',
      riskRank: 0,
      description: 'Inspect Git branch, HEAD, working tree status, diff, staged diff, or recent commits.',
      inputSchema: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['status', 'diff', 'staged', 'log'], description: 'Git inspection mode (default "status").' }
        }
      }
    },
    {
      name: 'maple_code_git_stage',
      domain: 'coding',
      riskRank: 2,
      description: 'Stage explicit file paths in Git (no wildcards or sensitive files). Requires owner approval.',
      inputSchema: {
        type: 'object',
        required: ['paths'],
        properties: {
          paths: { type: 'array', items: { type: 'string' }, description: 'Explicit relative file paths to stage.' }
        }
      }
    },
    {
      name: 'maple_code_git_commit',
      domain: 'coding',
      riskRank: 3,
      description: 'Create a local Git commit for currently staged changes (never pushes). Requires owner approval.',
      inputSchema: {
        type: 'object',
        required: ['message'],
        properties: {
          message: { type: 'string', description: 'Commit message.' }
        }
      }
    },

    // --- TERMINAL SPECIALIST ---
    {
      name: 'maple_terminal_sessions',
      domain: 'terminal',
      riskRank: 0,
      description: 'List active Terminal Specialist sessions and managed background processes.',
      inputSchema: { type: 'object', properties: {} }
    },
    {
      name: 'maple_terminal_run',
      domain: 'terminal',
      riskRank: 2,
      description: 'Run a bounded command (executable + args array, shell: false) inside the workspace and return stdout/stderr/exitCode. Requires owner approval.',
      inputSchema: {
        type: 'object',
        required: ['executable'],
        properties: {
          executable: { type: 'string', description: 'Program to execute (e.g., "node", "npm", "git", "pytest").' },
          args: { type: 'array', items: { type: 'string' }, description: 'Argument list passed without shell interpolation.' },
          cwd: { type: 'string', description: 'Optional relative working directory within workspace.' },
          timeoutMs: { type: 'integer', description: 'Timeout in milliseconds (default 20000).' }
        }
      }
    },
    {
      name: 'maple_terminal_bg_start',
      domain: 'terminal',
      riskRank: 2,
      description: 'Start a managed background process (e.g., dev server or watcher) inside the workspace. Requires owner approval.',
      inputSchema: {
        type: 'object',
        required: ['executable'],
        properties: {
          label: { type: 'string', description: 'Friendly process label.' },
          executable: { type: 'string', description: 'Executable name.' },
          args: { type: 'array', items: { type: 'string' }, description: 'Arguments array.' },
          cwd: { type: 'string', description: 'Optional relative working directory.' }
        }
      }
    },
    {
      name: 'maple_terminal_bg_input',
      domain: 'terminal',
      riskRank: 2,
      description: 'Send stdin input to a running managed background process and await bounded output/exit. Requires owner approval.',
      inputSchema: {
        type: 'object',
        required: ['processId', 'input'],
        properties: {
          processId: { type: 'string', description: 'Background process ID.' },
          input: { type: 'string', description: 'Text to send to process stdin.' },
          appendNewline: { type: 'boolean', description: 'Append trailing newline (default true).' },
          waitMs: { type: 'integer', minimum: 100, maximum: 10000, description: 'Bounded wait duration in ms for new output or exit (100-10000, default 1500).' }
        }
      }
    },
    {
      name: 'maple_terminal_bg_output',
      domain: 'terminal',
      riskRank: 0,
      description: 'Read buffered stdout/stderr output from a managed background process with line-based pagination.',
      inputSchema: {
        type: 'object',
        required: ['processId'],
        properties: {
          processId: { type: 'string', description: 'Background process ID.' },
          offset: { type: 'integer', description: '0-indexed line offset, or negative tail offset (default 0).' },
          length: { type: 'integer', minimum: 1, maximum: 2000, description: 'Max lines to return (1-2000, default 200).' }
        }
      }
    },
    {
      name: 'maple_terminal_bg_stop',
      domain: 'terminal',
      riskRank: 2,
      description: 'Stop a managed background process cleanly. Requires owner approval.',
      inputSchema: {
        type: 'object',
        required: ['processId'],
        properties: {
          processId: { type: 'string', description: 'Background process ID.' }
        }
      }
    },

    // --- BROWSER SPECIALIST ---
    {
      name: 'maple_browser_status',
      domain: 'browser',
      riskRank: 0,
      description: 'Inspect Maple Browser Specialist status and active isolated sessions.',
      inputSchema: { type: 'object', properties: {} }
    },
    {
      name: 'maple_browser_extract',
      domain: 'browser',
      riskRank: 1,
      description: 'Read and extract structured text/links from a webpage via Maple Browser Specialist.',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Public http(s) URL to read.' },
          sessionId: { type: 'string', description: 'Optional existing isolated browser session ID.' }
        }
      }
    },
    {
      name: 'maple_browser_act',
      domain: 'browser',
      riskRank: 2,
      description: 'Perform a Browser Specialist action (navigate, click, fill, screenshot, open_session, close_session). Requires owner approval.',
      inputSchema: {
        type: 'object',
        required: ['action'],
        properties: {
          action: { type: 'string', description: 'BrowserAgent action name.' },
          args: { type: 'object', description: 'Action arguments.' }
        }
      }
    },
    {
      name: 'maple_noca_browser_status',
      domain: 'browser',
      riskRank: 0,
      description: 'Check NVIDIA NOCA Chromium/CDP browser controller health, readiness, active sessions, and executable path.',
      inputSchema: { type: 'object', properties: {} }
    },
    {
      name: 'maple_noca_browser_tabs',
      domain: 'browser',
      riskRank: 1,
      description: 'List active NOCA Chromium browser tabs and current URL/title (read-only).',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Optional NOCA browser session ID.' }
        }
      }
    },
    {
      name: 'maple_noca_browser_navigate',
      domain: 'browser',
      riskRank: 3,
      description: 'Navigate the NOCA Chromium/CDP browser to an http(s) URL (blocks file:/javascript:/data: schemes). Requires an active Rank 3 grant.',
      inputSchema: {
        type: 'object',
        required: ['url'],
        properties: {
          url: { type: 'string', description: 'Target http(s) URL (or about:blank).' },
          sessionId: { type: 'string', description: 'Optional existing session ID.' },
          includeState: { type: 'boolean', description: 'Fetch updated DOM/tab state after navigation (default true).' }
        }
      }
    },
    {
      name: 'maple_noca_browser_act',
      domain: 'browser',
      riskRank: 3,
      description: 'Perform a NOCA Chromium/CDP browser action (get_state, get_content, read_input_value, click, type, press_key, scroll, scroll_to_text, back, refresh, get_dropdown_options, select_dropdown, new_tab, switch_tab, close_tab, cleanup). For type, pass pressEnter: true to submit forms (e.g. TodoMVC, search bars). Requires an active Rank 3 grant.',
      inputSchema: {
        type: 'object',
        required: ['action'],
        properties: {
          action: {
            type: 'string',
            enum: [
              'get_state',
              'get_content',
              'read_input_value',
              'click',
              'type',
              'press_key',
              'scroll',
              'scroll_to_text',
              'back',
              'refresh',
              'get_dropdown_options',
              'select_dropdown',
              'new_tab',
              'switch_tab',
              'close_tab',
              'cleanup'
            ],
            description: 'NOCA browser action name.'
          },
          sessionId: { type: 'string' },
          index: { type: 'integer', description: 'Interactive element index from get_state.' },
          text: { type: 'string', description: 'Text to type or scroll to.' },
          key: { type: 'string', description: 'Allowlisted key for press_key (Enter, Tab, Escape, Backspace, Delete, Space, ArrowUp, ArrowDown, ArrowLeft, ArrowRight, Home, End).' },
          pressEnter: { type: 'boolean', description: 'When action is "type", press Enter immediately after typing to submit.' },
          x: { type: 'number' },
          y: { type: 'number' },
          optionIndex: { type: ['integer', 'string'], description: 'Dropdown option index.' },
          targetId: { type: 'string', description: 'Tab target_id for switch_tab / close_tab.' },
          url: { type: 'string', description: 'Optional http(s) URL for new_tab.' },
          dialogAction: { type: 'string', enum: ['dismiss', 'accept'], description: 'How to handle JS alert/confirm/prompt dialogs opened by this action (default dismiss).' },
          dialogPromptText: { type: 'string', maxLength: 512, description: 'Optional prompt text when dialogAction is "accept" on a JS prompt().' },
          settleMs: { type: 'integer', minimum: 0, maximum: 5000, description: 'Optional bounded UI settle wait in ms after mutating actions (default 400 for click, 0 otherwise; max 5000).' },
          includeScreenshot: { type: 'boolean', description: 'Include screenshot base64 when available (default false).' },
          expectUrlContains: { type: ['string', 'array'], items: { type: 'string' }, description: 'Case-insensitive URL substring (or array) required on the active tab before mutating actions or after navigation/tab actions.' },
          expectUrlNotContains: { type: ['string', 'array'], items: { type: 'string' }, description: 'Case-insensitive URL substring (or array) forbidden on the active tab before mutating actions or after navigation/tab actions.' },
          expectTitleContains: { type: ['string', 'array'], items: { type: 'string' }, description: 'Case-insensitive title substring (or array) required on the active tab before mutating actions or after navigation/tab actions.' },
          tabChanged: { type: 'boolean', description: 'Require active tab target_id (or tab state) to change after the action; fails with VERIFICATION_FAILED if unchanged.' }
        }
      }
    },

    // --- DESKTOP SPECIALIST ---
    {
      name: 'maple_desktop_status',
      domain: 'desktop',
      riskRank: 0,
      description: 'Check Maple Desktop Specialist status, host platform, and supported Windows app profiles.',
      inputSchema: { type: 'object', properties: {} }
    },
    {
      name: 'maple_desktop_inspect',
      domain: 'desktop',
      riskRank: 1,
      description: 'Inspect the active foreground desktop window or UI tree (Legacy Desktop Specialist — prefer maple_freefall_inspect on Windows).',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'Inspection action (default "list_windows").' },
          args: { type: 'object', description: 'Optional inspection filters.' }
        }
      }
    },
    {
      name: 'maple_freefall_status',
      domain: 'desktop',
      riskRank: 0,
      description: 'Check Freefall Windows Desktop Bridge status, session mode, bound app, frame count, and active controlGrant (apps: ["*"] or specific apps, allowMediaControl). Read-only.',
      inputSchema: { type: 'object', properties: {} }
    },
    {
      name: 'maple_noca_status',
      domain: 'desktop',
      riskRank: 0,
      description: 'Check NVIDIA NOCA Windows desktop controller health (visual SendInput, UIA semantic worker, modifier hotkeys, state-bound actions).',
      inputSchema: { type: 'object', properties: {} }
    },
    {
      name: 'maple_noca_windows',
      domain: 'desktop',
      riskRank: 1,
      description: 'List visible Windows desktop roots via NOCA (with redacted titles and capability tags: visual_observe, visual_action, semantic_observe, semantic_action).',
      inputSchema: {
        type: 'object',
        properties: {
          app: { type: 'string', description: 'Optional executable stem filter (e.g. "firefox", "notepad").' }
        }
      }
    },
    {
      name: 'maple_noca_screenshot',
      domain: 'desktop',
      riskRank: 1,
      description: 'Capture a screenshot observation via NOCA and return a fresh stateId required for state-bound visual actions.',
      inputSchema: {
        type: 'object',
        properties: {
          rootId: { type: 'string', description: 'Optional root_id from maple_noca_windows.' },
          app: { type: 'string', description: 'Optional app name (e.g. "firefox").' },
          includeBase64: { type: 'boolean', description: 'Include image base64 payload (default false).' }
        }
      }
    },
    {
      name: 'maple_noca_snapshot',
      domain: 'desktop',
      riskRank: 1,
      description: 'Capture a Windows UI Automation semantic snapshot via NOCA and return element refs (@e1, @e2, ...) plus a fresh stateId.',
      inputSchema: {
        type: 'object',
        properties: {
          rootId: { type: 'string', description: 'Optional root_id from maple_noca_windows.' },
          app: { type: 'string', description: 'Optional target app name (e.g. "notepad", "calculator"). Fails closed with target_not_found if not running.' },
          detail: { type: 'string', enum: ['controls_only', 'full'], description: 'Default controls_only.' },
          maxNodes: { type: 'integer', minimum: 10, maximum: 400, description: 'Max nodes to return (default 150).' }
        }
      }
    },
    {
      name: 'maple_noca_act',
      domain: 'desktop',
      riskRank: 3,
      description: 'State-bound Windows desktop actions via NOCA SendInput & UIA. Supports click, move, drag, scroll, type, key, and real modifier hotkeys (e.g. {"type":"hotkey","keys":["ctrl","t"]}). Requires an active Rank 3 grant.',
      inputSchema: {
        type: 'object',
        required: ['actions'],
        properties: {
          app: { type: 'string', description: 'Target Windows app name for Rank 3 grant check.' },
          stateId: { type: 'string', description: 'Optional stateId from maple_noca_screenshot or maple_noca_snapshot (auto-captured if omitted).' },
          rootId: { type: 'string', description: 'Optional root_id if auto-capturing stateId.' },
          stopOnError: { type: 'boolean', description: 'Stop on first failed action (default true).' },
          idempotency_key: { type: 'string', minLength: 1, maxLength: 128, description: 'Optional idempotency key for safe deduplication/replay.' },
          deadline_ms: { type: 'integer', minimum: 100, maximum: 120000, description: 'Optional transaction deadline in milliseconds (100..120000).' },
          expect: { type: 'object', description: 'Optional NOCA Expectation object ({ all|any, timeout_ms?, poll_interval_ms?, allow_preexisting? }).' },
          verifyAfter: { type: 'boolean', description: 'Optional post-action verification flag.' },
          requireForegroundApp: { type: 'boolean', description: 'Require the focused foreground window to match "app" before dispatching (default true when "app" is set; pass false only for intentional global shortcuts). Fails closed with TARGET_MISMATCH.' },
          preTitleContains: { type: ['string', 'array'], items: { type: 'string' }, description: 'Case-insensitive substring (or array) required on the focused window title before acting; fails with TARGET_MISMATCH if missing.' },
          preTitleNotContains: { type: ['string', 'array'], items: { type: 'string' }, description: 'Case-insensitive substring (or array) forbidden on the focused window title before acting (e.g. ["ChatGPT"]); fails with TARGET_MISMATCH.' },
          expectedRootId: { type: 'string', description: 'Optional focused window root_id required before acting; fails with TARGET_MISMATCH if focus shifted.' },
          verifyExpect: {
            type: 'object',
            description: 'Post-action target assertions evaluated with verifyAfter: true ({ titleChanged?, titleContains?, titleNotContains?, appEquals? }). Fails with VERIFICATION_FAILED / post_action_target_mismatch even if pixels changed.',
            properties: {
              titleChanged: { type: 'boolean' },
              titleContains: { type: ['string', 'array'], items: { type: 'string' } },
              titleNotContains: { type: ['string', 'array'], items: { type: 'string' } },
              appEquals: { type: 'string' }
            }
          },
          actions: {
            type: 'array',
            minItems: 1,
            maxItems: 20,
            items: {
              type: 'object',
              required: ['type'],
              properties: {
                type: { type: 'string', enum: ['click', 'move', 'drag', 'scroll', 'type', 'key', 'hotkey'] },
                space: { type: 'string', enum: ['desktop_px', 'capture_px', 'model_px', 'display_px'] },
                x: { type: 'number' },
                y: { type: 'number' },
                fromX: { type: 'number' },
                fromY: { type: 'number' },
                toX: { type: 'number' },
                toY: { type: 'number' },
                ref: { type: 'string', description: 'Semantic element ref like "@e1".' },
                button: { type: 'string', enum: ['left', 'right', 'middle'] },
                count: { type: 'integer', minimum: 1, maximum: 3 },
                direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
                amount: { type: 'integer', minimum: 1, maximum: 20 },
                text: { type: 'string' },
                replace: { type: 'boolean' },
                key: { type: 'string' },
                presses: { type: 'integer', minimum: 1, maximum: 10 },
                keys: { type: 'array', items: { type: 'string' }, description: 'Modifier combo like ["ctrl","t"].' },
                duration_ms: { type: 'integer' },
                steps: { type: 'integer' },
                expect: { type: 'object' }
              }
            }
          }
        }
      }
    },
    {
      name: 'maple_freefall_inspect',
      domain: 'desktop',
      riskRank: 1,
      description: 'PREFERRED Windows UI inspector. Read-only window list ({ "windowsOnly": true }) or app controls ({ "app": "firefox" }). Password managers are blocked automatically.',
      inputSchema: {
        type: 'object',
        properties: {
          app: { type: 'string', description: 'Optional target executable stem (e.g. "notepad").' },
          windowsOnly: { type: 'boolean', description: 'Set true to return visible windows only.' },
          detail: { type: 'string', enum: ['controls_only', 'full'], description: 'Inspection detail level: controls_only (default, interactive controls only without content rows/values) or full.' },
          includeFrame: { type: 'boolean', description: 'Set true to also include the latest screenshot metadata/JPEG (default false for fast UIA inspection).' }
        }
      }
    },
    {
      name: 'maple_freefall_act',
      domain: 'desktop',
      riskRank: 3,
      description: 'PREFERRED Windows desktop action tool (up to 20 commands: click X Y, type, scroll, plain keys like enter/tab — NO ctrl+/alt+ modifier shortcuts on Windows). Put app name in top-level "app" (NEVER commands[].target). Example: {"app":"firefox","commands":[{"line":"click 1480 28"},{"line":"type https://example.com","delay_ms":250},{"line":"key enter"}]}. Requires Rank 3 grant.',
      inputSchema: {
        type: 'object',
        required: ['commands'],
        properties: {
          app: { type: 'string', description: 'Target Windows app name (e.g. notepad, capcut, spotify). Must match an active owner Rank 3 grant.' },
          commands: {
            type: 'array',
            minItems: 1,
            maxItems: 20,
            description: 'Ordered Freefall command lines (e.g. { "line": "key ctrl+b", "delay_ms": 150 }).',
            items: {
              type: 'object',
              required: ['line'],
              properties: {
                line: { type: 'string', description: 'Freefall command line (click, type, scroll, key).' },
                target: {
                  type: 'object',
                  description: 'Optional coordinate target { x, y, display? }. Do NOT pass app name here; use top-level "app".',
                  required: ['x', 'y'],
                  properties: {
                    x: { type: 'number' },
                    y: { type: 'number' },
                    display: { type: 'integer' }
                  }
                },
                element: {
                  type: 'object',
                  description: 'Optional UI element reference { table, n } from maple_freefall_inspect.',
                  required: ['table', 'n'],
                  properties: {
                    table: { type: 'string' },
                    n: { type: 'integer', minimum: 1 }
                  }
                },
                ax_only: { type: 'boolean', description: 'Restrict matching to UIA accessibility elements only.' },
                delay_ms: { type: 'number', description: 'Optional delay before this step (0..2000 ms).' }
              }
            }
          },
          stopOnError: { type: 'boolean', description: 'Stop immediately on first failed step (default true).' },
          includeFrame: { type: 'boolean', description: 'Return the latest frame summary after the batch completes (default false).' }
        }
      }
    },
    {
      name: 'maple_noca_open_app',
      domain: 'desktop',
      riskRank: 3,
      description: 'Open/launch a Windows app by name (e.g. {"app":"notepad"} or {"app":"firefox"}) without Freefall. Shells and password managers are permanently blocked. Requires an active Rank 3 grant.',
      inputSchema: {
        type: 'object',
        required: ['app'],
        properties: {
          app: { type: 'string', description: 'Windows app executable stem (e.g. notepad, firefox, capcut, spotify).' }
        }
      }
    },
    {
      name: 'maple_freefall_open_app',
      domain: 'desktop',
      riskRank: 3,
      description: 'Open/launch a Windows app by name, e.g. {"app":"firefox"}. Shells and password managers are permanently blocked. Requires an active Rank 3 grant.',
      inputSchema: {
        type: 'object',
        required: ['app'],
        properties: {
          app: { type: 'string', description: 'Windows app name to open (e.g. firefox, notepad, spotify).' }
        }
      }
    },
    {
      name: 'maple_media_control',
      domain: 'media',
      riskRank: 2,
      description: 'PREFERRED Windows media playback/volume control (play_pause, next, previous, stop, mute, volume_up, volume_down). Requires active owner Desktop Control grant.',
      inputSchema: {
        type: 'object',
        required: ['action'],
        properties: {
          action: { type: 'string', enum: Object.keys(MEDIA_ACTIONS), description: 'Media key action.' },
          steps: { type: 'integer', minimum: 1, maximum: 5, description: 'Repeat count for volume_up/volume_down (default 1).' }
        }
      }
    },
    {
      name: 'maple_media_probe',
      domain: 'media',
      riskRank: 0,
      description: 'Read-only probe of a local media file (duration, resolution, fps, codecs, size) via installed FFmpeg/FFprobe.',
      inputSchema: {
        type: 'object',
        required: ['input'],
        properties: {
          input: { type: 'string', description: 'Absolute path to local media file.' }
        }
      }
    },
    {
      name: 'maple_media_ffmpeg',
      domain: 'media',
      riskRank: 2,
      description: 'Run a safe, typed FFmpeg operation (trim, concat, extract_audio, thumbnail, transcode) with shell: false and overwrite protection.',
      inputSchema: {
        type: 'object',
        required: ['operation', 'output'],
        properties: {
          operation: { type: 'string', enum: ['trim', 'concat', 'extract_audio', 'thumbnail', 'transcode'] },
          input: { type: 'string', description: 'Input file path (trim, extract_audio, thumbnail, transcode).' },
          inputs: { type: 'array', items: { type: 'string' }, description: 'Input file paths (concat: 2..50 files).' },
          output: { type: 'string', description: 'Output file path.' },
          startSec: { type: 'number' },
          endSec: { type: 'number' },
          atSec: { type: 'number' },
          audioCodec: { type: 'string', enum: ['mp3', 'aac', 'wav'] },
          preset: { type: 'string', enum: ['ultrafast', 'fast', 'medium'] },
          maxWidth: { type: 'number' },
          reencode: { type: 'boolean' },
          overwrite: { type: 'boolean' }
        }
      }
    },
    {
      name: 'maple_capcut_drafts',
      domain: 'media',
      riskRank: 0,
      description: 'Read-only listing of local CapCut desktop drafts (name, updated time, duration, track count, clip count).',
      inputSchema: { type: 'object', properties: {} }
    },
    {
      name: 'maple_capcut_edit',
      domain: 'media',
      riskRank: 2,
      description: 'Backup-first CapCut desktop draft editor (inspect_tracks, trim_segment, remove_segment, update_text). Writes draft_content.json.maple.bak before any change.',
      inputSchema: {
        type: 'object',
        required: ['folder', 'operation'],
        properties: {
          folder: { type: 'string', description: 'CapCut draft folder name (no .. or path separators).' },
          operation: { type: 'string', enum: ['inspect_tracks', 'trim_segment', 'remove_segment', 'update_text'] },
          segmentId: { type: 'string', description: 'Target segment ID (trim_segment, remove_segment, or optional for update_text).' },
          materialId: { type: 'string', description: 'Target text material ID (update_text).' },
          durationMs: { type: 'number', description: 'New segment duration in milliseconds (trim_segment).' },
          startMs: { type: 'number', description: 'Optional new segment start in milliseconds (trim_segment).' },
          text: { type: 'string', description: 'Replacement text content (update_text).' }
        }
      }
    },
    {
      name: 'maple_desktop_act',
      domain: 'desktop',
      riskRank: 3,
      description: 'Execute a guarded Desktop Specialist action (focus_window, click_control, type_text). Requires owner approval.',
      inputSchema: {
        type: 'object',
        required: ['action'],
        properties: {
          action: { type: 'string', description: 'DesktopAgent action name.' },
          args: { type: 'object', description: 'Action arguments.' }
        }
      }
    },

    // --- MY MAPLE PERSONAL WORKSPACE ---
    {
      name: 'maple_personal_get_today',
      domain: 'personal',
      riskRank: 0,
      description: 'Read the owner\'s My Maple personal workspace: Today\'s intention, top objectives, tasks, daily habits & streaks, and reminders.',
      inputSchema: { type: 'object', properties: {} }
    },
    {
      name: 'maple_personal_daily_summary',
      domain: 'personal',
      riskRank: 0,
      description: 'Generate a grounded daily briefing summarizing Today\'s focus, open tasks, habit streaks, and upcoming reminders from My Maple.',
      inputSchema: { type: 'object', properties: {} }
    },
    {
      name: 'maple_personal_search',
      domain: 'personal',
      riskRank: 0,
      description: 'Search across My Maple tasks, notes, projects, goals, habits, and reminders.',
      inputSchema: {
        type: 'object',
        required: ['query'],
        properties: {
          query: { type: 'string', description: 'Search keywords.' }
        }
      }
    },
    {
      name: 'maple_personal_set_today',
      domain: 'personal',
      riskRank: 2,
      description: 'Update Today\'s daily focus intention and/or top objectives list in My Maple (up to 6 items). Available directly over authenticated MCP.',
      inputSchema: {
        type: 'object',
        properties: {
          intention: { type: 'string', description: 'Today\'s main focus intention.' },
          priorities: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                text: { type: 'string' },
                done: { type: 'boolean' }
              }
            },
            description: 'Updated top daily objectives (up to 6).'
          }
        }
      }
    },
    {
      name: 'maple_personal_upsert_task',
      domain: 'personal',
      riskRank: 2,
      description: 'Create or update a personal task in My Maple (toggle todo/in_progress/done, set priority p1/p2/p3). Available directly over authenticated MCP.',
      inputSchema: {
        type: 'object',
        required: ['title'],
        properties: {
          id: { type: 'string', description: 'Existing task ID to update (omit to create new).' },
          title: { type: 'string', description: 'Task title.' },
          status: { type: 'string', enum: ['todo', 'in_progress', 'done'], description: 'Task status.' },
          priority: { type: 'string', enum: ['p1', 'p2', 'p3'], description: 'Priority (p1 high, p2 normal, p3 low).' },
          dueDate: { type: 'string', description: 'Optional YYYY-MM-DD due date.' },
          notes: { type: 'string', description: 'Optional task notes.' }
        }
      }
    },
    {
      name: 'maple_personal_checkin_habit',
      domain: 'personal',
      riskRank: 2,
      description: 'Check in (or toggle) a daily habit in My Maple by habit ID or title, or create a new habit. Available directly over authenticated MCP.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Existing habit ID to check in.' },
          title: { type: 'string', description: 'Habit title (matches existing habit or creates a new one if createIfMissing is true).' },
          createIfMissing: { type: 'boolean', description: 'Create habit if not found (default false).' }
        }
      }
    },
    {
      name: 'maple_personal_upsert_note',
      domain: 'personal',
      riskRank: 2,
      description: 'Create or update a Markdown note in My Maple. Available directly over authenticated MCP.',
      inputSchema: {
        type: 'object',
        required: ['title', 'body'],
        properties: {
          id: { type: 'string', description: 'Optional existing note ID.' },
          title: { type: 'string', description: 'Note title.' },
          body: { type: 'string', description: 'Markdown body content.' },
          folder: { type: 'string', description: 'Optional folder name.' }
        }
      }
    },

    // --- SKILLS, PLUGINS, WORKFLOWS, DEVICES & RECEIPTS ---
    {
      name: 'maple_skillful_search',
      domain: 'skills',
      riskRank: 0,
      description: 'Search Maple\'s Skillful catalog of reusable Skills, Subagents, and Folders.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Optional search query (omit to list all skills and subagents).' }
        }
      }
    },
    {
      name: 'maple_skillful_get',
      domain: 'skills',
      riskRank: 0,
      description: 'Read full instructions for a Maple Skill or Subagent by slug.',
      inputSchema: {
        type: 'object',
        required: ['slug'],
        properties: {
          kind: { type: 'string', enum: ['skill', 'subagent'], description: 'Item kind (default "skill").' },
          slug: { type: 'string', description: 'Skill or subagent slug.' }
        }
      }
    },
    {
      name: 'maple_plugins_list',
      domain: 'skills',
      riskRank: 0,
      description: 'List installed Skillful plugins and connected external outbound MCP server tools.',
      inputSchema: { type: 'object', properties: {} }
    },
    {
      name: 'maple_plugins_call',
      domain: 'skills',
      riskRank: 2,
      description: 'Call a federated Skillful plugin tool or external outbound MCP tool. Requires owner approval.',
      inputSchema: {
        type: 'object',
        required: ['toolName'],
        properties: {
          toolName: { type: 'string', description: 'Full federated tool name (e.g., plugin_<slug>__<tool> or mcp.<server>.<tool>).' },
          args: { type: 'object', description: 'Arguments object for the target tool.' }
        }
      }
    },
    {
      name: 'maple_workflows_list',
      domain: 'automation',
      riskRank: 0,
      description: 'List Maple scheduled workflows, schedules, and last execution status.',
      inputSchema: { type: 'object', properties: {} }
    },
    {
      name: 'maple_workflows_run',
      domain: 'automation',
      riskRank: 2,
      description: 'Trigger a Maple scheduled workflow by ID and return its execution result. Requires owner approval.',
      inputSchema: {
        type: 'object',
        required: ['workflowId'],
        properties: {
          workflowId: { type: 'string', description: 'Workflow ID to execute.' }
        }
      }
    },
    {
      name: 'maple_devices_status',
      domain: 'automation',
      riskRank: 0,
      description: 'Inspect paired mobile devices (Maple Android Companion), capability packages, and queued device actions.',
      inputSchema: { type: 'object', properties: {} }
    },
    {
      name: 'maple_receipts_recent',
      domain: 'automation',
      riskRank: 0,
      description: 'Inspect Maple\'s recent verified Action Receipts for grounded auditability.',
      inputSchema: {
        type: 'object',
        properties: {
          limit: { type: 'integer', description: 'Max receipts to return (1-30, default 10).' }
        }
      }
    }
  ];

  const staticByName = new Map(STATIC_TOOLS.map(t => [t.name, t]));

  function listTools({ scope = 'all', includeDynamic = true } = {}) {
    let tools = STATIC_TOOLS.map(t => ({
      ...t,
      requiresApproval: t.riskRank >= 2,
      source: 'maple-unified'
    }));

    if (includeDynamic) {
      const seen = new Set(tools.map(t => t.name));
      // Add Skillful federated plugin tools directly if enabled
      if (pluginsHub && typeof pluginsHub.listFederatedTools === 'function') {
        try {
          for (const ft of pluginsHub.listFederatedTools()) {
            const ftName = ft?.federatedName || ft?.name;
            if (!ftName || seen.has(ftName)) continue;
            seen.add(ftName);
            tools.push({
              name: ftName,
              domain: 'skills',
              riskRank: 2,
              requiresApproval: true,
              description: cleanStr(ft.description || `Federated plugin tool ${ftName}`, 240),
              inputSchema: isPlainObject(ft.inputSchema) ? ft.inputSchema : { type: 'object', properties: {} },
              source: 'skillful-plugin'
            });
          }
        } catch {}
      }
      // Add Specialist orchestrator direct tools if available
      if (agentOrchestrator && typeof agentOrchestrator.listTools === 'function') {
        try {
          for (const at of agentOrchestrator.listTools()) {
            if (!at?.name || seen.has(at.name)) continue;
            seen.add(at.name);
            const rank = Number.isInteger(at.riskRank) ? at.riskRank : 2;
            tools.push({
              name: at.name,
              domain: at.name.includes('terminal') ? 'terminal' : (at.name.includes('browser') ? 'browser' : (at.name.includes('desktop') ? 'desktop' : 'automation')),
              riskRank: rank,
              requiresApproval: rank >= 2,
              description: cleanStr(at.description || at.name, 240),
              inputSchema: isPlainObject(at.inputSchema) ? at.inputSchema : { type: 'object', properties: {} },
              source: 'specialist-agent'
            });
          }
        } catch {}
      }
    }

    if (scope === 'coding') {
      tools = tools.filter(t => ['coding', 'terminal', 'browser', 'skills'].includes(t.domain));
    } else if (scope === 'personal') {
      tools = tools.filter(t => ['personal', 'automation', 'skills', 'browser'].includes(t.domain));
    }
    return tools;
  }

  function getToolDescriptor(name) {
    if (!name || typeof name !== 'string') return null;
    const exact = staticByName.get(name);
    if (exact) return { ...exact, requiresApproval: exact.riskRank >= 2, source: 'maple-unified' };
    return listTools({ scope: 'all', includeDynamic: true }).find(t => t.name === name) || null;
  }

  function recordUnifiedReceipt({
    tool,
    domain,
    riskRank,
    requester,
    status,
    durationMs,
    summary,
    error = null,
    outcomeOverride = null,
    sideEffectCommitted = null,
    retrySafe = null,
    postcondition = null,
    evidence = null
  }) {
    let receipt = null;
    if (receiptStore && typeof receiptStore.recordReceipt === 'function') {
      try {
        const resolvedOutcome = outcomeOverride
          || (status === 'VERIFIED' || status === 'COMPLETED' ? 'OBSERVED_EXPECTED' : status);
        receipt = receiptStore.recordReceipt({
          tool,
          capability: `unified.${domain}`,
          clientId: String(requester || 'maple-agent'),
          riskRank,
          outcome: resolvedOutcome,
          sideEffectCommitted,
          retrySafe,
          postcondition,
          evidence,
          status: status === 'COMPLETED' ? 'VERIFIED' : status,
          durationMs,
          summary: cleanStr(summary || `${tool} -> ${status}`, 240),
          reason: error ? cleanStr(error, 160) : null
        });
      } catch {}
    }
    if (auditLogger && typeof auditLogger.record === 'function') {
      try {
        auditLogger.record({
          event: 'unified_tool_call',
          tool,
          domain,
          riskRank,
          requester: String(requester || 'maple-agent'),
          status,
          durationMs
        });
      } catch {}
    }
    return receipt;
  }

  async function executeTool({
    name,
    args = {},
    requester = 'maple-agent',
    workspaceRoot: overrideRoot = null,
    authorize = null,
    ownerApproved = false
  } = {}) {
    const startedAt = Date.now();
    const descriptor = getToolDescriptor(name);
    if (!descriptor) {
      return {
        ok: false,
        status: 'FAILED',
        tool: String(name || ''),
        domain: 'unknown',
        riskRank: 4,
        durationMs: Date.now() - startedAt,
        receiptId: null,
        error: `unknown_maple_tool:${name}`,
        data: null
      };
    }

    const safeArgs = isPlainObject(args) ? args : {};
    let receiptSummary = null;
    let receiptOutcome = null;
    let receiptSideEffect = null;
    let receiptRetrySafe = null;
    let receiptPostcondition = null;
    let receiptEvidence = null;
    if (typeof authorize === 'function') {
      const decision = await authorize({
        tool: descriptor.name,
        domain: descriptor.domain,
        riskRank: descriptor.riskRank,
        requiresApproval: descriptor.requiresApproval,
        requester,
        args: safeArgs
      });
      if (!decision || decision.allowed !== true) {
        const status = decision?.status === 'DENIED' ? 'DENIED' : 'BLOCKED';
        const reason = decision?.reason || 'tool_authorization_denied';
        const durationMs = Date.now() - startedAt;
        const receipt = recordUnifiedReceipt({
          tool: descriptor.name,
          domain: descriptor.domain,
          riskRank: descriptor.riskRank,
          requester,
          status,
          durationMs,
          summary: `${descriptor.name} ${status.toLowerCase()}: ${reason}`,
          error: reason
        });
        return {
          ok: false,
          status,
          tool: descriptor.name,
          domain: descriptor.domain,
          riskRank: descriptor.riskRank,
          durationMs,
          receiptId: receipt?.receiptId || null,
          error: reason,
          data: null
        };
      }
    }

    let status = 'VERIFIED';
    let data = null;
    let error = null;

    try {
      const activeRoot = resolveWorkspaceRoot(overrideRoot);

      // --- CODING & GIT HANDLERS ---
      if (name === 'maple_code_repos') {
        const discovered = typeof listDiscoveredRepos === 'function' ? (listDiscoveredRepos() || []) : [];
        data = {
          activeWorkspaceRoot: activeRoot,
          repos: discovered.slice(0, 40).map(r => ({
            id: r.id || path.basename(r.path || ''),
            path: r.path,
            branch: r.branch || null
          }))
        };
      } else if (name === 'maple_code_list_files') {
        const { absPath, root, relPath } = resolveSafePath(safeArgs.path || '.', activeRoot);
        if (!fs.existsSync(absPath)) throw new Error(`path_not_found:${relPath}`);
        const maxDepth = Math.max(1, Math.min(6, Number(safeArgs.maxDepth) || 3));
        const entries = listFilesRecursive(absPath, root, { maxDepth, filter: safeArgs.filter || '' });
        data = { root: relPath, count: entries.length, entries };
      } else if (name === 'maple_code_read_file') {
        const { absPath, relPath } = resolveSafePath(safeArgs.path, activeRoot);
        const normalizedRelPath = relPath.replace(/\\/g, '/');
        if (isSensitivePath(relPath)) throw new Error('sensitive_file_access_blocked');
        if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) throw new Error(`file_not_found:${relPath}`);
        const hasExplicitStart = safeArgs.startLine !== undefined && safeArgs.startLine !== null;
        if (hasExplicitStart && !Number.isInteger(safeArgs.startLine)) {
          throw new Error('invalid_start_line');
        }
        const hasExplicitEnd = safeArgs.endLine !== undefined && safeArgs.endLine !== null;
        if (hasExplicitEnd && (!Number.isInteger(safeArgs.endLine) || safeArgs.endLine < 1)) {
          throw new Error('invalid_end_line');
        }
        if (isSupportedDocumentPath(absPath)) {
          const docRes = readDocumentFile(absPath, {
            startLine: safeArgs.startLine,
            endLine: safeArgs.endLine,
            maxBytes: MAX_READ_BYTES
          });
          if (!docRes.ok) {
            status = 'UNAVAILABLE';
            error = cleanStr(docRes.errorCode || 'document_extractor_unavailable', 160);
            data = {
              path: normalizedRelPath,
              format: docRes.format,
              fallback: docRes.errorCode,
              reason: docRes.reason,
              message: cleanStr(docRes.message || '', 400)
            };
          } else {
            data = {
              path: normalizedRelPath,
              format: docRes.format,
              totalLines: docRes.totalLines,
              startLine: docRes.startLine,
              endLine: docRes.endLine,
              truncated: docRes.truncated,
              sha256: docRes.sha256,
              content: scrubSecrets(docRes.content).slice(0, MAX_READ_BYTES)
            };
          }
        } else {
          const rawBuf = fs.readFileSync(absPath);
          if (rawBuf.includes(0)) throw new Error('binary_file_not_readable_as_text');
          const fullText = rawBuf.toString('utf8');
          const allLines = fullText.split('\n');
          const rawStart = hasExplicitStart ? safeArgs.startLine : 1;
          let start;
          let end;
          if (rawStart < 0) {
            start = Math.max(1, allLines.length + rawStart + 1);
            end = hasExplicitEnd
              ? Math.min(allLines.length, Math.max(start, safeArgs.endLine))
              : Math.min(allLines.length, start + 249);
          } else {
            start = Math.max(1, rawStart);
            end = hasExplicitEnd
              ? Math.min(allLines.length, safeArgs.endLine)
              : Math.min(allLines.length, start + 249);
          }
          const slice = end >= start ? allLines.slice(start - 1, end) : [];
          const numbered = slice.map((l, idx) => `${start + idx}: ${l}`).join('\n');
          data = {
            path: normalizedRelPath,
            totalLines: allLines.length,
            startLine: start,
            endLine: end,
            truncated: numbered.length > MAX_READ_BYTES,
            sha256: sha256Hex(fullText).slice(0, 16),
            content: scrubSecrets(numbered).slice(0, MAX_READ_BYTES)
          };
        }
      } else if (name === 'maple_code_search') {
        if (safeArgs.contextLines !== undefined && safeArgs.contextLines !== null && (!Number.isInteger(safeArgs.contextLines) || safeArgs.contextLines < 0)) {
          throw new Error('invalid_search_context_lines');
        }
        if (safeArgs.offset !== undefined && safeArgs.offset !== null && (!Number.isInteger(safeArgs.offset) || safeArgs.offset < 0)) {
          throw new Error('invalid_search_offset');
        }
        if (safeArgs.limit !== undefined && safeArgs.limit !== null && (!Number.isInteger(safeArgs.limit) || safeArgs.limit < 1)) {
          throw new Error('invalid_search_limit');
        }
        const { absPath: startDir, root } = resolveSafePath(safeArgs.path || '.', activeRoot);
        data = searchSessionManager.search({
          rootDir: root,
          startDir,
          subPath: safeArgs.path || '.',
          query: safeArgs.query,
          searchType: safeArgs.searchType,
          regex: safeArgs.regex === true,
          ignoreCase: safeArgs.ignoreCase !== false,
          fileGlob: safeArgs.fileGlob,
          contextLines: safeArgs.contextLines,
          sessionId: safeArgs.sessionId,
          offset: safeArgs.offset,
          limit: safeArgs.limit
        });
      } else if (name === 'maple_code_edit_file') {
        const { absPath, relPath } = resolveSafePath(safeArgs.path, activeRoot);
        if (isSensitivePath(relPath)) throw new Error('sensitive_file_edit_blocked');
        if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) throw new Error(`file_not_found:${relPath}`);
        const oldText = String(safeArgs.oldText ?? '');
        const newText = String(safeArgs.newText ?? '');
        if (!oldText) throw new Error('oldText_required');
        const before = fs.readFileSync(absPath, 'utf8');
        if (Buffer.byteLength(before, 'utf8') > MAX_EDIT_BYTES) throw new Error('file_exceeds_edit_size_limit');
        const normalizedRelPath = relPath.replace(/\\/g, '/');
        const expectedReplacements = (safeArgs.expectedReplacements !== undefined && safeArgs.expectedReplacements !== null)
          ? safeArgs.expectedReplacements
          : 1;
        const res = applySmartEdit({
          fileText: before,
          oldText,
          newText,
          expectedReplacements,
          relPath: normalizedRelPath
        });
        if (!res.ok) {
          status = 'FAILED';
          const closestDesc = res.closestMatch
            ? ` closestMatch=L${res.closestMatch.startLine}-${res.closestMatch.endLine}(score=${res.closestMatch.score})`
            : '';
          const linesDesc = Array.isArray(res.matchLines) && res.matchLines.length > 0
            ? ` matchLines=[${res.matchLines.join(',')}]`
            : '';
          error = cleanStr(
            `${res.errorCode} (expectedReplacements=${res.expectedReplacements}, actualReplacements=${res.actualReplacements}${linesDesc}${closestDesc})`,
            400
          );
          const scrubbedClosest = res.closestMatch
            ? {
                ...res.closestMatch,
                ...(typeof res.closestMatch.matchedText === 'string'
                  ? { matchedText: scrubSecrets(res.closestMatch.matchedText) }
                  : {}),
                ...(typeof res.closestMatch.diffHint === 'string'
                  ? { diffHint: scrubSecrets(res.closestMatch.diffHint) }
                  : {})
              }
            : null;
          data = {
            path: normalizedRelPath,
            errorCode: res.errorCode,
            expectedReplacements: res.expectedReplacements,
            actualReplacements: res.actualReplacements,
            matchLines: res.matchLines,
            eol: res.eol,
            closestMatch: scrubbedClosest
          };
        } else {
          fs.writeFileSync(absPath, res.afterText, 'utf8');
          data = {
            path: normalizedRelPath,
            sha256Before: sha256Hex(before).slice(0, 16),
            sha256After: sha256Hex(res.afterText).slice(0, 16),
            replacements: res.replacements,
            matchLines: res.matchLines,
            eol: res.eol,
            diff: scrubSecrets(res.diff)
          };
        }
      } else if (name === 'maple_code_create_file') {
        const { absPath, relPath } = resolveSafePath(safeArgs.path, activeRoot);
        if (isSensitivePath(relPath)) throw new Error('sensitive_file_write_blocked');
        const content = String(safeArgs.content ?? '');
        if (content.length > MAX_EDIT_BYTES) throw new Error('content_exceeds_write_size_limit');
        const existed = fs.existsSync(absPath);
        if (existed && safeArgs.overwrite !== true) {
          throw new Error('file_already_exists_set_overwrite_true');
        }
        fs.mkdirSync(path.dirname(absPath), { recursive: true });
        fs.writeFileSync(absPath, content, 'utf8');
        data = {
          path: relPath.replace(/\\/g, '/'),
          created: !existed,
          bytes: Buffer.byteLength(content, 'utf8'),
          sha256: sha256Hex(content).slice(0, 16)
        };
      } else if (name === 'maple_code_git_status') {
        const mode = String(safeArgs.mode || 'status');
        if (mode === 'diff') {
          const r = await runProcess('git', ['diff', '--stat', '--patch', '--no-color'], { cwd: activeRoot });
          if (!r.ok) throw new Error(r.stderr || 'git_diff_failed');
          data = { mode, diff: r.stdout || '(no unstaged changes)' };
        } else if (mode === 'staged') {
          const r = await runProcess('git', ['diff', '--cached', '--stat', '--patch', '--no-color'], { cwd: activeRoot });
          if (!r.ok) throw new Error(r.stderr || 'git_staged_diff_failed');
          data = { mode, diff: r.stdout || '(no staged changes)' };
        } else if (mode === 'log') {
          const r = await runProcess('git', ['log', '-n', '10', '--oneline'], { cwd: activeRoot });
          if (!r.ok) throw new Error(r.stderr || 'git_log_failed');
          data = { mode, commits: r.stdout.split('\n').filter(Boolean) };
        } else {
          const [branchRes, statusRes] = await Promise.all([
            runProcess('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: activeRoot }),
            runProcess('git', ['status', '--short'], { cwd: activeRoot })
          ]);
          if (!statusRes.ok) throw new Error(statusRes.stderr || 'git_status_failed');
          data = {
            mode: 'status',
            branch: branchRes.ok ? branchRes.stdout.trim() : null,
            changes: statusRes.stdout.split('\n').filter(Boolean)
          };
        }
      } else if (name === 'maple_code_git_stage') {
        const paths = Array.isArray(safeArgs.paths) ? safeArgs.paths.map(p => String(p).trim()).filter(Boolean) : [];
        if (paths.length === 0 || paths.length > 20) throw new Error('explicit_paths_required_1_to_20');
        const verifiedPaths = [];
        for (const p of paths) {
          if (/[*?]/.test(p) || p === '.' || p === '-A' || p.startsWith('-')) throw new Error(`invalid_stage_path:${p}`);
          const { relPath } = resolveSafePath(p, activeRoot);
          if (isSensitivePath(relPath)) throw new Error(`sensitive_path_blocked:${relPath}`);
          verifiedPaths.push(relPath);
        }
        const r = await runProcess('git', ['add', '--', ...verifiedPaths], { cwd: activeRoot });
        if (!r.ok) throw new Error(r.stderr || 'git_stage_failed');
        data = { staged: verifiedPaths };
      } else if (name === 'maple_code_git_commit') {
        const msg = cleanStr(safeArgs.message || '', 300).trim();
        if (!msg) throw new Error('commit_message_required');
        const r = await runProcess('git', ['commit', '-m', msg], { cwd: activeRoot });
        if (!r.ok) throw new Error(r.stderr || r.stdout || 'git_commit_failed');
        data = { output: r.stdout.trim() };

      // --- TERMINAL SPECIALIST ---
      } else if (name === 'maple_terminal_sessions') {
        if (!agentOrchestrator) throw new Error('terminal_agent_unavailable');
        const res = await agentOrchestrator.dispatch({ agentId: 'terminal', action: 'list_sessions', args: {}, requester });
        const bg = await agentOrchestrator.dispatch({ agentId: 'terminal', action: 'list_processes', args: {}, requester });
        data = { sessions: res.sessions || [], processes: bg.processes || [] };
      } else if (name === 'maple_terminal_run') {
        if (!agentOrchestrator) throw new Error('terminal_agent_unavailable');
        const res = await agentOrchestrator.dispatch({
          agentId: 'terminal',
          action: 'run_command',
          args: {
            executable: safeArgs.executable,
            args: Array.isArray(safeArgs.args) ? safeArgs.args : [],
            cwd: safeArgs.cwd || null,
            timeoutMs: safeArgs.timeoutMs || 20000
          },
          requester
        });
        if (res.status === 'FAILED' || res.status === 'BLOCKED') {
          status = res.status;
          error = res.reason || 'terminal_run_failed';
        }
        data = res;
      } else if (name === 'maple_terminal_bg_start') {
        if (!agentOrchestrator) throw new Error('terminal_agent_unavailable');
        const res = await agentOrchestrator.dispatch({
          agentId: 'terminal',
          action: 'start_process',
          args: {
            label: safeArgs.label || safeArgs.executable,
            executable: safeArgs.executable,
            args: Array.isArray(safeArgs.args) ? safeArgs.args : [],
            cwd: safeArgs.cwd || null
          },
          requester
        });
        if (res.status === 'FAILED') { status = 'FAILED'; error = res.reason; }
        data = res;
      } else if (name === 'maple_terminal_bg_input') {
        if (!agentOrchestrator) throw new Error('terminal_agent_unavailable');
        if (safeArgs.waitMs !== undefined && safeArgs.waitMs !== null && !Number.isInteger(safeArgs.waitMs)) {
          throw new Error('invalid_wait_ms');
        }
        const res = await agentOrchestrator.dispatch({
          agentId: 'terminal',
          action: 'interact_process',
          args: {
            processId: safeArgs.processId,
            input: safeArgs.input,
            appendNewline: safeArgs.appendNewline,
            waitMs: safeArgs.waitMs
          },
          requester
        });
        if (res.status === 'FAILED' || res.status === 'BLOCKED') {
          status = res.status;
          error = res.reason || 'terminal_bg_input_failed';
        }
        data = res;
      } else if (name === 'maple_terminal_bg_output') {
        if (!agentOrchestrator) throw new Error('terminal_agent_unavailable');
        if (safeArgs.offset !== undefined && safeArgs.offset !== null && !Number.isInteger(safeArgs.offset)) {
          throw new Error('invalid_log_offset');
        }
        if (safeArgs.length !== undefined && safeArgs.length !== null && (!Number.isInteger(safeArgs.length) || safeArgs.length < 1)) {
          throw new Error('invalid_log_length');
        }
        const res = await agentOrchestrator.dispatch({
          agentId: 'terminal',
          action: 'process_logs',
          args: {
            processId: safeArgs.processId,
            offset: safeArgs.offset,
            length: safeArgs.length
          },
          requester
        });
        if (res.status === 'FAILED' || res.status === 'BLOCKED') {
          status = res.status;
          error = res.reason || 'terminal_bg_output_failed';
        }
        data = res;
      } else if (name === 'maple_terminal_bg_stop') {
        if (!agentOrchestrator) throw new Error('terminal_agent_unavailable');
        data = await agentOrchestrator.dispatch({
          agentId: 'terminal',
          action: 'stop_process',
          args: { processId: safeArgs.processId },
          requester
        });

      // --- BROWSER SPECIALIST ---
      } else if (name === 'maple_browser_status') {
        if (!agentOrchestrator) throw new Error('browser_agent_unavailable');
        const agent = agentOrchestrator.getAgent('browser');
        const sessions = await agentOrchestrator.dispatch({ agentId: 'browser', action: 'list_sessions', args: {}, requester });
        data = { status: agent?.getStatus?.() || null, sessions: sessions.sessions || [] };
      } else if (name === 'maple_browser_extract') {
        if (!agentOrchestrator) throw new Error('browser_agent_unavailable');
        const res = await agentOrchestrator.dispatch({
          agentId: 'browser',
          action: 'observe_dom',
          args: safeArgs,
          requester
        });
        if (res.status === 'FAILED' || res.status === 'BLOCKED') { status = res.status; error = res.reason; }
        data = res;
      } else if (name === 'maple_browser_act') {
        if (!agentOrchestrator) throw new Error('browser_agent_unavailable');
        const res = await agentOrchestrator.dispatch({
          agentId: 'browser',
          action: String(safeArgs.action || ''),
          args: isPlainObject(safeArgs.args) ? safeArgs.args : {},
          requester
        });
        if (res.status === 'FAILED' || res.status === 'BLOCKED') { status = res.status; error = res.reason; }
        data = res;
      } else if (name === 'maple_noca_browser_status') {
        if (!nocaBrowserController) {
          status = 'UNAVAILABLE';
          error = 'noca_browser_controller_unavailable';
          data = { status: 'UNAVAILABLE', reason: 'noca_browser_controller_unavailable' };
        } else {
          data = await nocaBrowserController.getStatus();
        }
      } else if (name === 'maple_noca_browser_tabs') {
        if (!nocaBrowserController) {
          status = 'UNAVAILABLE';
          error = 'noca_browser_controller_unavailable';
          data = { status: 'UNAVAILABLE', reason: 'noca_browser_controller_unavailable' };
        } else {
          data = await nocaBrowserController.listTabs({
            sessionId: typeof safeArgs.sessionId === 'string' && safeArgs.sessionId.trim() ? safeArgs.sessionId.trim() : null
          });
        }
      } else if (name === 'maple_noca_browser_navigate') {
        if (!nocaBrowserController) {
          status = 'UNAVAILABLE';
          error = 'noca_browser_controller_unavailable';
          data = { status: 'UNAVAILABLE', reason: 'noca_browser_controller_unavailable' };
        } else {
          const clientId = typeof requester === 'string' && requester.startsWith('mcp-http:')
            ? requester.slice('mcp-http:'.length)
            : null;
          const res = await nocaBrowserController.navigate({
            url: safeArgs.url,
            sessionId: typeof safeArgs.sessionId === 'string' && safeArgs.sessionId.trim() ? safeArgs.sessionId.trim() : null,
            includeState: safeArgs.includeState !== false,
            clientId,
            ownerApproved: ownerApproved === true,
          });
          if (!res.ok) {
            const isBlockedScheme = res.reason === 'blocked_browser_url_scheme';
            status = res.status === 'DENIED' ? (isBlockedScheme ? 'BLOCKED' : 'DENIED') : 'FAILED';
            error = res.reason || res.errorCode || 'noca_browser_navigate_failed';
            receiptOutcome = isBlockedScheme ? 'BLOCKED' : (res.status === 'DENIED' ? 'DENIED' : 'FAILED');
            receiptSideEffect = 'NO';
            receiptRetrySafe = res.status !== 'DENIED';
          } else {
            const observed = Boolean(res.url || res.title);
            status = observed ? 'VERIFIED' : 'COMPLETED';
            receiptOutcome = observed ? 'OBSERVED_EXPECTED' : 'OK';
            receiptSideEffect = 'YES';
            receiptRetrySafe = false;
            receiptPostcondition = {
              verified: observed,
              summary: observed ? 'navigated_and_observed_state' : 'navigated_without_state',
            };
          }
          receiptEvidence = {
            backend: 'noca-browser',
            sessionId: res.sessionId || null,
            url: res.url || null,
            title: res.title || null,
            tabCount: res.tabCount ?? null,
          };
          receiptSummary = `maple_noca_browser_navigate -> ${status}`;
          data = res;
        }
      } else if (name === 'maple_noca_browser_act') {
        if (!nocaBrowserController) {
          status = 'UNAVAILABLE';
          error = 'noca_browser_controller_unavailable';
          data = { status: 'UNAVAILABLE', reason: 'noca_browser_controller_unavailable' };
        } else {
          const clientId = typeof requester === 'string' && requester.startsWith('mcp-http:')
            ? requester.slice('mcp-http:'.length)
            : null;
          const actName = String(safeArgs.action || '').trim().toLowerCase();
          const isReadOnlyAct = (
            actName === 'get_state'
            || actName === 'get_content'
            || actName === 'get_dropdown_options'
            || actName === 'read_input_value'
          );
          const res = await nocaBrowserController.act({
            action: safeArgs.action,
            sessionId: typeof safeArgs.sessionId === 'string' && safeArgs.sessionId.trim() ? safeArgs.sessionId.trim() : null,
            index: safeArgs.index ?? null,
            text: safeArgs.text ?? null,
            key: safeArgs.key ?? null,
            pressEnter: safeArgs.pressEnter === true,
            x: safeArgs.x ?? null,
            y: safeArgs.y ?? null,
            optionIndex: safeArgs.optionIndex ?? null,
            targetId: safeArgs.targetId ?? null,
            url: safeArgs.url ?? null,
            dialogAction: safeArgs.dialogAction ?? null,
            dialogPromptText: safeArgs.dialogPromptText ?? null,
            settleMs: safeArgs.settleMs ?? null,
            includeScreenshot: safeArgs.includeScreenshot === true,
            expectUrlContains: safeArgs.expectUrlContains ?? null,
            expectUrlNotContains: safeArgs.expectUrlNotContains ?? null,
            expectTitleContains: safeArgs.expectTitleContains ?? null,
            tabChanged: safeArgs.tabChanged === true,
            clientId,
            ownerApproved: ownerApproved === true,
          });
          if (!res.ok) {
            if (res.status === 'TARGET_MISMATCH') {
              status = 'TARGET_MISMATCH';
              error = res.errorCode || res.reason || 'browser_target_mismatch';
              receiptOutcome = 'BLOCKED';
              receiptSideEffect = 'NO';
              receiptRetrySafe = false;
              receiptPostcondition = { verified: false, summary: error };
            } else if (res.status === 'VERIFICATION_FAILED') {
              status = 'VERIFICATION_FAILED';
              error = res.errorCode || res.reason || 'post_action_target_mismatch';
              receiptOutcome = 'OBSERVED_DIFFERENT';
              receiptSideEffect = 'YES';
              receiptRetrySafe = false;
              receiptPostcondition = { verified: false, summary: error };
            } else {
              const isBlockedScheme = res.reason === 'blocked_browser_url_scheme';
              status = res.status === 'DENIED' ? (isBlockedScheme ? 'BLOCKED' : 'DENIED') : 'FAILED';
              error = res.reason || res.errorCode || 'noca_browser_act_failed';
              receiptOutcome = isBlockedScheme ? 'BLOCKED' : (res.status === 'DENIED' ? 'DENIED' : 'FAILED');
              receiptSideEffect = 'NO';
              receiptRetrySafe = res.status !== 'DENIED';
            }
          } else {
            const hasState = Boolean(res.state || isReadOnlyAct);
            status = hasState ? 'VERIFIED' : 'COMPLETED';
            receiptOutcome = hasState ? 'OBSERVED_EXPECTED' : 'OK';
            receiptSideEffect = isReadOnlyAct ? 'NO' : 'YES';
            receiptRetrySafe = isReadOnlyAct;
            receiptPostcondition = {
              verified: hasState,
              summary: isReadOnlyAct ? 'observed_browser_state' : (res.state ? 'action_with_state_observation' : 'dispatched_without_state'),
            };
          }
          receiptEvidence = {
            backend: 'noca-browser',
            action: res.action || actName || null,
            sessionId: res.sessionId || null,
            url: res.state?.url || res.after?.url || res.actualUrl || null,
            tabCount: res.state?.tabCount ?? res.after?.tabCount ?? null,
            ...(typeof res.stateSettled === 'boolean' ? { stateSettled: res.stateSettled } : {}),
            ...(Array.isArray(res.dialogs) && res.dialogs.length > 0 ? { dialogsHandledCount: res.dialogs.length } : {}),
          };
          receiptSummary = `maple_noca_browser_act action=${res.action || actName || 'unknown'} -> ${status}`;
          data = res;
        }

      // --- DESKTOP SPECIALIST ---
      } else if (name === 'maple_desktop_status') {
        if (!agentOrchestrator) throw new Error('desktop_agent_unavailable');
        const agent = agentOrchestrator.getAgent('desktop');
        data = agent?.getStatus?.() || { platform: process.platform, available: false };
      } else if (name === 'maple_desktop_inspect') {
        if (!agentOrchestrator) throw new Error('desktop_agent_unavailable');
        const res = await agentOrchestrator.dispatch({
          agentId: 'desktop',
          action: String(safeArgs.action || 'list_windows'),
          args: isPlainObject(safeArgs.args) ? safeArgs.args : {},
          requester
        });
        if (res.status === 'FAILED' || res.status === 'BLOCKED') { status = res.status; error = res.reason; }
        data = res;
      } else if (name === 'maple_freefall_status') {
        data = freefallController
          ? freefallController.getStatus()
          : { listening: false, connected: false, url: null, reason: 'freefall_controller_unavailable' };
      } else if (name === 'maple_noca_status') {
        if (!nocaController) {
          status = 'UNAVAILABLE';
          error = 'noca_controller_unavailable';
          data = { status: 'UNAVAILABLE', reason: 'noca_controller_unavailable' };
        } else {
          data = await nocaController.getStatus();
        }
      } else if (name === 'maple_noca_windows') {
        if (!nocaController) {
          status = 'UNAVAILABLE';
          error = 'noca_controller_unavailable';
          data = { status: 'UNAVAILABLE', reason: 'noca_controller_unavailable' };
        } else {
          data = await nocaController.listWindows({
            app: typeof safeArgs.app === 'string' && safeArgs.app.trim() ? safeArgs.app.trim() : null
          });
        }
      } else if (name === 'maple_noca_screenshot') {
        if (!nocaController) {
          status = 'UNAVAILABLE';
          error = 'noca_controller_unavailable';
          data = { status: 'UNAVAILABLE', reason: 'noca_controller_unavailable' };
        } else {
          data = await nocaController.screenshot({
            rootId: typeof safeArgs.rootId === 'string' ? safeArgs.rootId : null,
            app: typeof safeArgs.app === 'string' && safeArgs.app.trim() ? safeArgs.app.trim() : null,
            includeBase64: safeArgs.includeBase64 === true
          });
        }
      } else if (name === 'maple_noca_snapshot') {
        if (!nocaController) {
          status = 'UNAVAILABLE';
          error = 'noca_controller_unavailable';
          data = { status: 'UNAVAILABLE', reason: 'noca_controller_unavailable' };
        } else {
          data = await nocaController.snapshot({
            rootId: typeof safeArgs.rootId === 'string' ? safeArgs.rootId : null,
            app: typeof safeArgs.app === 'string' && safeArgs.app.trim() ? safeArgs.app.trim() : null,
            detail: safeArgs.detail === 'full' ? 'full' : 'controls_only',
            maxNodes: safeArgs.maxNodes
          });
        }
      } else if (name === 'maple_noca_act') {
        if (!nocaController) {
          status = 'UNAVAILABLE';
          error = 'noca_controller_unavailable';
          data = { status: 'UNAVAILABLE', reason: 'noca_controller_unavailable' };
        } else {
          const clientId = typeof requester === 'string' && requester.startsWith('mcp-http:')
            ? requester.slice('mcp-http:'.length)
            : null;
          const resolvedApp = resolveNocaActApp(safeArgs);
          const res = await nocaController.act({
            app: resolvedApp,
            clientId,
            ownerApproved: ownerApproved === true,
            stateId: typeof safeArgs.stateId === 'string' && safeArgs.stateId.trim() ? safeArgs.stateId.trim() : null,
            rootId: typeof safeArgs.rootId === 'string' ? safeArgs.rootId : null,
            actions: Array.isArray(safeArgs.actions) ? safeArgs.actions : [],
            stopOnError: safeArgs.stopOnError !== false,
            idempotency_key: safeArgs.idempotency_key ?? safeArgs.idempotencyKey ?? undefined,
            deadline_ms: safeArgs.deadline_ms ?? safeArgs.deadlineMs ?? undefined,
            expect: isPlainObject(safeArgs.expect) ? safeArgs.expect : undefined,
            verifyAfter: typeof safeArgs.verifyAfter === 'boolean' ? safeArgs.verifyAfter : undefined,
            requireForegroundApp: typeof safeArgs.requireForegroundApp === 'boolean' ? safeArgs.requireForegroundApp : undefined,
            preTitleContains: safeArgs.preTitleContains ?? null,
            preTitleNotContains: safeArgs.preTitleNotContains ?? null,
            expectedRootId: typeof safeArgs.expectedRootId === 'string' && safeArgs.expectedRootId.trim() ? safeArgs.expectedRootId.trim() : null,
            verifyExpect: isPlainObject(safeArgs.verifyExpect) ? safeArgs.verifyExpect : null,
          });

          const stepSummaries = Array.isArray(res.results)
            ? res.results.slice(0, 20).map((r) => ({
                index: r.index ?? null,
                type: r.type || null,
                ok: Boolean(r.ok),
                executionStatus: r.executionStatus || null,
                verificationStatus: r.verificationStatus || null,
                cleanupStatus: r.cleanupStatus || null,
                cleanupUnknown: Boolean(r.cleanupUnknown),
                successorStateId: r.successorStateId || null,
                staleObservation: Boolean(r.staleObservation),
                error: r.error || null,
              }))
            : [];
          receiptEvidence = {
            backend: 'noca',
            completed: res.completed || 0,
            total: res.total || 0,
            successorStateId: res.successorStateId || null,
            replayedResult: Boolean(res.replayedResult),
            cleanupStatus: res.cleanupStatus || null,
            cleanupUnknown: Boolean(res.cleanupUnknown),
            staleObservation: Boolean(res.staleObservation),
            ...(res.verification ? {
              verification: {
                requested: Boolean(res.verification.requested),
                verified: Boolean(res.verification.verified),
                changed: Boolean(res.verification.changed),
                titleChanged: Boolean(res.verification.titleChanged),
                screenshotChanged: Boolean(res.verification.screenshotChanged),
                semanticChanged: Boolean(res.verification.semanticChanged),
                afterStateId: res.verification.afterStateId || null,
                summary: res.verification.summary || null,
              }
            } : {}),
            steps: stepSummaries,
          };

          const hasUnknownStep = Array.isArray(res.results) && res.results.some(
            (r) => r?.executionStatus === 'unknown' || r?.cleanupUnknown === true,
          );

          if (res.status === 'DENIED') {
            status = 'DENIED';
            error = res.reason || res.errorCode || 'noca_denied';
            receiptOutcome = res.reason === 'blocked_interactive_app' ? 'BLOCKED' : 'DENIED';
            receiptSideEffect = 'NO';
            receiptRetrySafe = false;
          } else if (res.status === 'TARGET_MISMATCH') {
            status = 'TARGET_MISMATCH';
            error = res.errorCode || res.reason || 'foreground_app_mismatch';
            receiptOutcome = 'BLOCKED';
            receiptSideEffect = 'NO';
            receiptRetrySafe = false;
            receiptPostcondition = { verified: false, summary: error };
          } else if (res.cleanupUnknown === true || res.status === 'UNKNOWN' || hasUnknownStep) {
            status = 'UNKNOWN';
            error = res.errorCode || 'cleanup_or_execution_unknown';
            receiptOutcome = 'UNKNOWN';
            receiptSideEffect = 'UNKNOWN';
            receiptRetrySafe = false;
          } else if (res.status === 'PARTIAL_FAILURE') {
            status = 'PARTIAL';
            error = res.errorCode || (res.staleObservation ? 'stale_observation' : 'noca_partial_failure');
            receiptOutcome = 'PARTIAL';
            receiptSideEffect = 'UNKNOWN';
            receiptRetrySafe = false;
          } else if (res.staleObservation === true || res.status === 'STALE_OBSERVATION') {
            if ((res.completed || 0) > 0) {
              status = 'PARTIAL';
              error = 'stale_observation';
              receiptOutcome = 'PARTIAL';
              receiptSideEffect = 'UNKNOWN';
              receiptRetrySafe = false;
            } else {
              status = 'STALE_OBSERVATION';
              error = 'stale_observation';
              receiptOutcome = 'FAILED';
              receiptSideEffect = 'NO';
              receiptRetrySafe = true;
              receiptPostcondition = { verified: false, summary: 'rejected_stale_observation' };
            }
          } else if (res.status === 'VERIFICATION_FAILED') {
            status = 'VERIFICATION_FAILED';
            error = res.errorCode || 'post_action_verification_failed';
            receiptOutcome = 'OBSERVED_DIFFERENT';
            receiptSideEffect = 'YES';
            receiptRetrySafe = false;
            receiptPostcondition = {
              verified: false,
              summary: res.verification?.summary || 'no_observable_change_detected',
            };
          } else if (!res.ok || res.status === 'FAILED') {
            status = 'FAILED';
            error = res.errorCode || 'noca_act_failed';
            receiptOutcome = 'FAILED';
            receiptSideEffect = 'NO';
            receiptRetrySafe = false;
          } else {
            const hasVerifiedStep = Array.isArray(res.results) && res.results.some(
              (r) => r?.verificationStatus === 'verified_expectation' || r?.verificationStatus === 'verified_execution',
            );
            const isVerified = Boolean(res.verification?.verified || hasVerifiedStep);
            if (isVerified) {
              status = 'VERIFIED';
              receiptOutcome = 'OBSERVED_EXPECTED';
              receiptSideEffect = 'YES';
              receiptRetrySafe = false;
              receiptPostcondition = {
                verified: true,
                summary: res.verification?.summary || 'verified_by_noca',
              };
            } else {
              status = 'COMPLETED';
              receiptOutcome = 'OK';
              receiptSideEffect = 'YES';
              receiptRetrySafe = false;
              receiptPostcondition = {
                verified: false,
                summary: 'dispatched_without_post_verification',
              };
            }
          }
          receiptSummary = `maple_noca_act app=${resolvedApp || 'active'} (${res.completed || 0}/${res.total || 0}) -> ${status}`;
          data = res;
        }
      } else if (name === 'maple_freefall_inspect') {
        if (!freefallController) {
          status = 'UNAVAILABLE';
          error = 'freefall_controller_unavailable';
          data = { status: 'UNAVAILABLE', reason: 'freefall_controller_unavailable' };
        } else {
          const res = await freefallController.queryAx({
            app: typeof safeArgs.app === 'string' && safeArgs.app.trim() ? safeArgs.app.trim() : null,
            windowsOnly: Boolean(safeArgs.windowsOnly),
            detail: safeArgs.detail === 'full' ? 'full' : 'controls_only'
          });
          if (safeArgs.includeFrame === true) {
            const metaOnly = freefallController.getLatestFrame({ includeBase64: false });
            const frame = metaOnly && metaOnly.sizeBytes <= 512 * 1024
              ? freefallController.getLatestFrame({ includeBase64: true })
              : metaOnly ? { ...metaOnly, omittedReason: 'frame_too_large_for_tool_json' } : null;
            data = { ...res, latestFrame: frame };
          } else {
            data = res;
          }
        }
      } else if (name === 'maple_freefall_act') {
        if (!freefallController) {
          status = 'UNAVAILABLE';
          error = 'freefall_controller_unavailable';
          data = { status: 'UNAVAILABLE', reason: 'freefall_controller_unavailable' };
        } else {
          const targetApp = resolveFreefallActApp(safeArgs);
          const isConnected = Boolean(freefallController.getStatus?.().connected);
          if (!isConnected && !(ownerApproved === true && targetApp)) {
            status = 'UNAVAILABLE';
            error = 'freefall_client_not_connected';
            data = { status: 'UNAVAILABLE', reason: 'freefall_client_not_connected' };
          } else {
            const rawCmds = Array.isArray(safeArgs.commands) ? safeArgs.commands : [];
            if (rawCmds.length === 0) {
              status = 'FAILED';
              error = 'freefall_empty_commands';
              data = { status: 'FAILED', reason: 'freefall_empty_commands' };
            } else if (rawCmds.length > 20) {
              status = 'FAILED';
              error = 'freefall_too_many_commands';
              data = { status: 'FAILED', reason: 'freefall_too_many_commands', maxCommands: 20 };
            } else {
              const stopOnError = safeArgs.stopOnError !== false;
              // Never accept model-supplied approved flags; only the host's owner-approval bit counts.
              const results = await freefallController.sendCommands(rawCmds, {
                app: targetApp,
                ownerApproved: ownerApproved === true,
                stopOnError
              });
              const allOk = Array.isArray(results) && results.length === rawCmds.length && results.every(r => r && r.ok);
              if (!allOk) status = 'FAILED';
              receiptSummary = `maple_freefall_act app=${targetApp || 'bound'} (${results.length}/${rawCmds.length})`;
              data = {
                status: allOk ? 'COMPLETED' : 'FAILED',
                app: targetApp || freefallController.getStatus?.().session?.target_app || null,
                mode: freefallController.getStatus?.().session?.mode || 'unknown',
                requestedCount: rawCmds.length,
                completedCount: results.length,
                results,
                ...(safeArgs.includeFrame === true
                  ? { latestFrame: freefallController.getLatestFrame({ includeBase64: false }) }
                  : {})
              };
            }
          }
        }
      } else if (name === 'maple_noca_open_app') {
        if (ownerApproved !== true) {
          status = 'BLOCKED';
          error = 'noca_open_app_owner_approval_required';
          data = { status: 'BLOCKED', reason: error };
        } else {
          const openRes = await openWindowsApp({ app: safeArgs.app });
          if (!openRes.ok) {
            status = openRes.status === 'UNAVAILABLE' ? 'UNAVAILABLE' : 'FAILED';
            error = openRes.reason || 'app_launch_failed';
          }
          receiptSummary = `maple_noca_open_app app=${String(safeArgs.app || '')} -> ${status}`;
          data = openRes;
        }
      } else if (name === 'maple_freefall_open_app') {
        if (!freefallController || typeof freefallController.openApp !== 'function') {
          status = 'UNAVAILABLE';
          error = 'freefall_controller_unavailable';
          data = { status: 'UNAVAILABLE', reason: 'freefall_controller_unavailable' };
        } else if (ownerApproved !== true) {
          status = 'BLOCKED';
          error = 'freefall_owner_approval_required';
          data = { status: 'BLOCKED', reason: error };
        } else {
          const openRes = await freefallController.openApp({ app: safeArgs.app });
          if (!openRes.ok) {
            status = openRes.status === 'UNAVAILABLE' ? 'UNAVAILABLE' : 'FAILED';
            error = openRes.reason || 'app_launch_failed';
          }
          receiptSummary = `maple_freefall_open_app app=${String(safeArgs.app || '')} -> ${status}`;
          data = openRes;
        }
      } else if (name === 'maple_media_control') {
        if (ownerApproved !== true) {
          status = 'BLOCKED';
          error = 'media_control_owner_approval_required';
          data = { status: 'BLOCKED', reason: error };
        } else {
          const mediaRes = await sendWindowsMediaKey({
            action: safeArgs.action,
            steps: safeArgs.steps
          });
          if (!mediaRes.ok) {
            status = mediaRes.status === 'UNAVAILABLE' ? 'UNAVAILABLE' : 'FAILED';
            error = mediaRes.reason || 'media_control_failed';
          }
          receiptSummary = `maple_media_control action=${safeArgs.action || 'unknown'} -> ${status}`;
          data = mediaRes;
        }
      } else if (name === 'maple_media_probe' || name === 'maple_media_ffmpeg') {
        const discovered = typeof listDiscoveredRepos === 'function' ? listDiscoveredRepos() : [];
        const allowedRoots = [
          activeRoot,
          path.join(os.homedir(), 'Videos', 'Maple'),
          ...(Array.isArray(discovered) ? discovered.map(r => r?.path).filter(p => typeof p === 'string' && p.trim()) : [])
        ];
        const checkSensitive = p => {
          if (typeof p === 'string' && isSensitivePath(p)) {
            throw new Error(`sensitive_path_blocked:${path.basename(p)}`);
          }
        };
        if (name === 'maple_media_probe') {
          checkSensitive(safeArgs.input);
          data = await probeMedia(safeArgs.input, { allowedRoots });
        } else {
          checkSensitive(safeArgs.input);
          checkSensitive(safeArgs.output);
          if (Array.isArray(safeArgs.inputs)) safeArgs.inputs.forEach(checkSensitive);
          data = await runFfmpegOperation({
            operation: safeArgs.operation,
            input: safeArgs.input,
            inputs: safeArgs.inputs,
            output: safeArgs.output,
            allowedRoots,
            startSec: safeArgs.startSec ?? null,
            endSec: safeArgs.endSec ?? null,
            atSec: safeArgs.atSec ?? 0,
            audioCodec: safeArgs.audioCodec ?? 'mp3',
            preset: safeArgs.preset ?? 'fast',
            maxWidth: safeArgs.maxWidth ?? null,
            reencode: safeArgs.reencode === true,
            overwrite: safeArgs.overwrite === true
          });
        }
      } else if (name === 'maple_capcut_drafts') {
        data = listCapCutDrafts();
      } else if (name === 'maple_capcut_edit') {
        const editRes = editCapCutDraft({
          folder: safeArgs.folder,
          operation: safeArgs.operation,
          segmentId: safeArgs.segmentId ?? null,
          materialId: safeArgs.materialId ?? null,
          durationMs: safeArgs.durationMs ?? null,
          startMs: safeArgs.startMs ?? null,
          text: safeArgs.text ?? null
        });
        if (!editRes.ok) {
          status = 'FAILED';
          error = editRes.error || 'capcut_edit_failed';
        }
        receiptSummary = `maple_capcut_edit op=${safeArgs.operation || 'unknown'} folder=${safeArgs.folder || 'unknown'} -> ${status}`;
        data = editRes;
      } else if (name === 'maple_desktop_act') {
        if (!agentOrchestrator) throw new Error('desktop_agent_unavailable');
        const res = await agentOrchestrator.dispatch({
          agentId: 'desktop',
          action: String(safeArgs.action || ''),
          args: isPlainObject(safeArgs.args) ? safeArgs.args : {},
          requester
        });
        if (res.status === 'FAILED' || res.status === 'BLOCKED') { status = res.status; error = res.reason; }
        data = res;

      // --- MY MAPLE PERSONAL WORKSPACE ---
      } else if (name === 'maple_personal_get_today') {
        if (!personalWorkspaceStore) throw new Error('personal_workspace_unavailable');
        const snap = personalWorkspaceStore.getSnapshot();
        data = {
          today: snap.today,
          tasks: snap.tasks,
          habits: snap.habits,
          reminders: snap.reminders,
          goalsCount: snap.goals.length,
          projectsCount: snap.projects.length,
          notesCount: snap.notes.length,
          updatedAt: snap.updatedAt
        };
      } else if (name === 'maple_personal_daily_summary') {
        if (!personalWorkspaceStore) throw new Error('personal_workspace_unavailable');
        data = personalWorkspaceStore.generateDailySummary();
      } else if (name === 'maple_personal_search') {
        if (!personalWorkspaceStore) throw new Error('personal_workspace_unavailable');
        data = personalWorkspaceStore.searchWorkspace(String(safeArgs.query || ''), { limit: 25 });
      } else if (name === 'maple_personal_set_today') {
        if (!personalWorkspaceStore) throw new Error('personal_workspace_unavailable');
        data = personalWorkspaceStore.updateToday({
          ...(safeArgs.intention !== undefined ? { intention: safeArgs.intention } : {}),
          ...(Array.isArray(safeArgs.priorities) ? { priorities: safeArgs.priorities } : {})
        });
      } else if (name === 'maple_personal_upsert_task') {
        if (!personalWorkspaceStore) throw new Error('personal_workspace_unavailable');
        data = personalWorkspaceStore.upsertTask(safeArgs);
      } else if (name === 'maple_personal_checkin_habit') {
        if (!personalWorkspaceStore) throw new Error('personal_workspace_unavailable');
        const snap = personalWorkspaceStore.getSnapshot();
        let target = null;
        if (safeArgs.id) {
          target = snap.habits.find(h => h.id === safeArgs.id) || null;
        } else if (safeArgs.title) {
          const needle = String(safeArgs.title).trim().toLowerCase();
          target = snap.habits.find(h => h.title.toLowerCase() === needle || h.title.toLowerCase().includes(needle)) || null;
        }
        if (!target && safeArgs.createIfMissing && safeArgs.title) {
          const created = personalWorkspaceStore.upsertHabit({ title: safeArgs.title, cadence: 'daily' });
          target = created.habit || created;
        }
        if (!target) throw new Error('habit_not_found');
        data = personalWorkspaceStore.toggleHabitCheckin(target.id);
      } else if (name === 'maple_personal_upsert_note') {
        if (!personalWorkspaceStore) throw new Error('personal_workspace_unavailable');
        data = personalWorkspaceStore.upsertNote(safeArgs);

      // --- SKILLS, PLUGINS, WORKFLOWS, DEVICES, RECEIPTS ---
      } else if (name === 'maple_skillful_search') {
        if (!catalogStore) throw new Error('skillful_catalog_unavailable');
        if (safeArgs.query && hybridSearch) {
          data = hybridSearch.search({ query: safeArgs.query });
        } else {
          data = {
            folders: catalogStore.listFolders(),
            skills: catalogStore.listSkills(),
            subagents: catalogStore.listSubagents()
          };
        }
      } else if (name === 'maple_skillful_get') {
        if (!catalogStore) throw new Error('skillful_catalog_unavailable');
        const kind = safeArgs.kind === 'subagent' ? 'subagent' : 'skill';
        data = kind === 'subagent'
          ? catalogStore.getSubagent(safeArgs.slug)
          : catalogStore.getSkill(safeArgs.slug);
        if (!data) throw new Error(`${kind}_not_found:${safeArgs.slug}`);
      } else if (name === 'maple_plugins_list') {
        const plugins = pluginsHub ? pluginsHub.listPlugins() : [];
        const federatedTools = pluginsHub ? pluginsHub.listFederatedTools() : [];
        const outbound = outboundMcpManager && typeof outboundMcpManager.listTools === 'function'
          ? outboundMcpManager.listTools()
          : [];
        data = { plugins, federatedTools, outboundMcpTools: outbound };
      } else if (name === 'maple_plugins_call') {
        const targetTool = String(safeArgs.toolName || '');
        const targetArgs = isPlainObject(safeArgs.args) ? safeArgs.args : {};
        if (targetTool.startsWith('plugin_') && pluginsHub) {
          const match = /^plugin_([a-z0-9][a-z0-9-]*)__(.+)$/.exec(targetTool);
          if (match && typeof pluginsHub.callPluginTool === 'function') {
            data = await pluginsHub.callPluginTool({
              slug: match[1],
              toolName: match[2],
              args: targetArgs
            });
          } else if (typeof pluginsHub.invokeFederatedTool === 'function') {
            data = await pluginsHub.invokeFederatedTool(targetTool, targetArgs);
          } else {
            throw new Error(`unsupported_plugin_tool:${targetTool}`);
          }
        } else if (targetTool.startsWith('mcp.') && outboundMcpManager && typeof outboundMcpManager.callTool === 'function') {
          const [, serverId, ...rest] = targetTool.split('.');
          data = await outboundMcpManager.callTool(serverId, rest.join('.'), targetArgs);
        } else {
          throw new Error(`unsupported_plugin_tool:${targetTool}`);
        }
      } else if (name === 'maple_workflows_list') {
        if (!workflowScheduler) throw new Error('workflows_unavailable');
        data = { workflows: workflowScheduler.listWorkflows() };
      } else if (name === 'maple_workflows_run') {
        if (!workflowScheduler) throw new Error('workflows_unavailable');
        data = await workflowScheduler.runWorkflow(safeArgs.workflowId, { trigger: requester });
      } else if (name === 'maple_devices_status') {
        data = {
          devices: deviceRegistry ? deviceRegistry.listDevices() : [],
          queuedActions: deviceRegistry && typeof deviceRegistry.listApprovals === 'function'
            ? deviceRegistry.listApprovals()
            : [],
          capabilityPackages: capabilityPackageManager ? capabilityPackageManager.listPackages() : []
        };
      } else if (name === 'maple_receipts_recent') {
        if (!receiptStore) throw new Error('receipt_store_unavailable');
        const limit = Math.max(1, Math.min(30, Number(safeArgs.limit) || 10));
        data = { receipts: receiptStore.listReceipts({ limit }) };

      // --- DYNAMIC FEDERATED / SPECIALIST PASS-THROUGH ---
      } else if (name.startsWith('plugin_') && pluginsHub) {
        const match = /^plugin_([a-z0-9][a-z0-9-]*)__(.+)$/.exec(name);
        if (match && typeof pluginsHub.callPluginTool === 'function') {
          data = await pluginsHub.callPluginTool(match[1], match[2], safeArgs);
        } else if (typeof pluginsHub.invokeFederatedTool === 'function') {
          data = await pluginsHub.invokeFederatedTool(name, safeArgs);
        } else {
          throw new Error(`unsupported_plugin_tool:${name}`);
        }
      } else if (name.startsWith('skillful_') && skillfulTools) {
        data = typeof skillfulTools.dispatch === 'function'
          ? await skillfulTools.dispatch(name, safeArgs)
          : await skillfulTools.dispatchTool(name, safeArgs);
      } else if (name.startsWith('maple_agent_') && agentOrchestrator) {
        data = await agentOrchestrator.dispatchTool(name, safeArgs, { requester });
      } else {
        throw new Error(`unhandled_maple_tool:${name}`);
      }
    } catch (err) {
      error = cleanStr(err?.message || 'tool_execution_failed', 280);
      status = /(?:^blocked_|_blocked|outside_workspace_boundary|outside_allowed_boundary|outside_allowed_roots|sensitive_path_blocked)/i.test(error) ? 'BLOCKED' : 'FAILED';
    }

    const durationMs = Date.now() - startedAt;
    const receipt = recordUnifiedReceipt({
      tool: descriptor.name,
      domain: descriptor.domain,
      riskRank: descriptor.riskRank,
      requester,
      status,
      durationMs,
      summary: receiptSummary || (error ? `${descriptor.name}: ${error}` : `${descriptor.name} (${descriptor.domain}) -> ${status}`),
      error,
      outcomeOverride: receiptOutcome,
      sideEffectCommitted: receiptSideEffect,
      retrySafe: receiptRetrySafe,
      postcondition: receiptPostcondition,
      evidence: receiptEvidence
    });

    return {
      ok: status === 'VERIFIED' || status === 'COMPLETED',
      status,
      tool: descriptor.name,
      domain: descriptor.domain,
      riskRank: descriptor.riskRank,
      durationMs,
      receiptId: receipt?.receiptId || null,
      data,
      error
    };
  }

  function resolveFreefallActApp(args = {}) {
    const explicit = typeof args?.app === 'string' && args.app.trim() ? args.app.trim() : null;
    if (explicit) return explicit;
    const sessionTarget = freefallController?.getStatus?.()?.session?.target_app;
    if (typeof sessionTarget === 'string' && sessionTarget.trim()) return sessionTarget.trim();
    const grant = (typeof freefallController?.getControlGrant === 'function' ? freefallController.getControlGrant() : null)
      || (typeof rank3ControlGrant?.getControlGrant === 'function' ? rank3ControlGrant.getControlGrant() : null);
    if (grant && Array.isArray(grant.apps) && grant.apps.length === 1 && grant.apps[0] !== '*') return grant.apps[0];
    return null;
  }

  function resolveNocaActApp(args = {}) {
    const explicit = typeof args?.app === 'string' && args.app.trim() ? args.app.trim() : null;
    if (explicit) return explicit;
    const grant = (typeof nocaController?.getControlGrant === 'function' ? nocaController.getControlGrant() : null)
      || (typeof rank3ControlGrant?.getControlGrant === 'function' ? rank3ControlGrant.getControlGrant() : null)
      || (typeof freefallController?.getControlGrant === 'function' ? freefallController.getControlGrant() : null);
    if (grant && Array.isArray(grant.apps) && grant.apps.length === 1 && grant.apps[0] !== '*') return grant.apps[0];
    return null;
  }

  function checkHttpUnifiedApproval({ toolName, clientId, args = {} } = {}) {
    if (toolName === 'maple_noca_browser_navigate' || toolName === 'maple_noca_browser_act') {
      if (!nocaBrowserController || typeof nocaBrowserController.checkControlGrant !== 'function') {
        return { allowed: false, reason: 'noca_browser_controller_unavailable' };
      }
      const grant = nocaBrowserController.checkControlGrant({ clientId });
      if (!grant || grant.allowed !== true) {
        return grant || { allowed: false, reason: 'browser_control_grant_required' };
      }
      if (args?.url !== undefined && args?.url !== null && String(args.url).trim() !== '') {
        if (typeof nocaBrowserController.assertBrowserActionAllowed === 'function') {
          const urlCheck = nocaBrowserController.assertBrowserActionAllowed({
            clientId,
            ownerApproved: true,
            action: toolName === 'maple_noca_browser_navigate' ? 'navigate' : args?.action,
            url: args.url,
          });
          if (!urlCheck || urlCheck.allowed !== true) return urlCheck;
        }
      }
      return grant;
    }
    if (toolName === 'maple_noca_act') {
      const targetApp = resolveNocaActApp(isPlainObject(args) ? args : {});
      if (nocaController && typeof nocaController.checkControlGrant === 'function') {
        return nocaController.checkControlGrant({ clientId, app: targetApp });
      }
      if (rank3ControlGrant && typeof rank3ControlGrant.checkControlGrant === 'function') {
        return rank3ControlGrant.checkControlGrant({ clientId, app: targetApp });
      }
      if (freefallController && typeof freefallController.checkControlGrant === 'function') {
        return freefallController.checkControlGrant({ clientId, app: targetApp });
      }
      return { allowed: false, reason: 'noca_controller_unavailable' };
    }
    if (toolName === 'maple_noca_open_app') {
      if (rank3ControlGrant && typeof rank3ControlGrant.checkControlGrant === 'function') {
        return rank3ControlGrant.checkControlGrant({ clientId, app: args?.app });
      }
      if (freefallController && typeof freefallController.checkControlGrant === 'function') {
        return freefallController.checkControlGrant({ clientId, app: args?.app });
      }
      return { allowed: false, reason: 'rank3_control_grant_unavailable' };
    }
    if (toolName === 'maple_freefall_act') {
      if (!freefallController || typeof freefallController.checkControlGrant !== 'function') {
        return { allowed: false, reason: 'freefall_controller_unavailable' };
      }
      const targetApp = resolveFreefallActApp(isPlainObject(args) ? args : {});
      return freefallController.checkControlGrant({ clientId, app: targetApp });
    }
    if (toolName === 'maple_freefall_open_app') {
      if (!freefallController || typeof freefallController.checkControlGrant !== 'function') {
        return { allowed: false, reason: 'freefall_controller_unavailable' };
      }
      return freefallController.checkControlGrant({ clientId, app: args?.app });
    }
    if (toolName === 'maple_media_control') {
      if (rank3ControlGrant && typeof rank3ControlGrant.checkMediaControlGrant === 'function') {
        return rank3ControlGrant.checkMediaControlGrant({ clientId });
      }
      if (freefallController && typeof freefallController.checkMediaControlGrant === 'function') {
        return freefallController.checkMediaControlGrant({ clientId });
      }
      return { allowed: false, reason: 'rank3_control_grant_unavailable' };
    }
    if (
      toolName === 'maple_terminal_bg_start' ||
      toolName === 'maple_terminal_bg_input' ||
      toolName === 'maple_terminal_bg_stop'
    ) {
      if (rank3ControlGrant && typeof rank3ControlGrant.checkRemoteTerminalGrant === 'function') {
        return rank3ControlGrant.checkRemoteTerminalGrant({ clientId });
      }
      if (freefallController && typeof freefallController.checkRemoteTerminalGrant === 'function') {
        return freefallController.checkRemoteTerminalGrant({ clientId });
      }
      return { allowed: false, reason: 'remote_terminal_not_enabled_in_grant' };
    }
    if (toolName === 'maple_media_ffmpeg') {
      return { allowed: true, reason: 'media_ffmpeg_http_enabled' };
    }
    if (toolName === 'maple_capcut_edit') {
      return { allowed: true, reason: 'capcut_edit_http_enabled' };
    }
    if (
      toolName === 'maple_personal_set_today' ||
      toolName === 'maple_personal_upsert_task' ||
      toolName === 'maple_personal_checkin_habit' ||
      toolName === 'maple_personal_upsert_note'
    ) {
      if (!personalWorkspaceStore) {
        return { allowed: false, reason: 'personal_workspace_unavailable' };
      }
      return { allowed: true, reason: 'personal_workspace_http_enabled' };
    }
    return { allowed: false, reason: 'http_unified_write_requires_canonical_grant_tool' };
  }

  return Object.freeze({
    listTools,
    getToolDescriptor,
    executeTool,
    checkHttpUnifiedApproval
  });
}

module.exports = {
  createUnifiedToolHub
};
