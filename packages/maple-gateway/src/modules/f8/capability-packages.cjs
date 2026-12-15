'use strict';
// Phase 6 (F8) — Reusable Capability Packages.
// Exports and imports portable, strictly secret-scrubbed maple.capability-package/1 bundles
// combining Skillful Skills/Folders/Subagents, Plugins Hub specs (zero secrets), and
// Scheduled Workflows, with dry-run permission-diff previews and Action Receipt auditing.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { LOCK_RANK, withFileLock } = require('../../file-lock.cjs');
const { writeAtomicProtectedFile } = require('../../hub-tokens.cjs');
const { scrubSecrets } = require('../../provider-credential-store.cjs');

const PACKAGE_SCHEMA = 'maple.capability-package/1';
const REGISTRY_SCHEMA = 'maple.capability-packages-registry/1';
const SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
}

function defaultPackagesRoot(env = process.env) {
  const base = env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'Maple', 'packages');
}

function deepScrubValue(val) {
  if (typeof val === 'string') return scrubSecrets(val);
  if (Array.isArray(val)) return val.map(deepScrubValue);
  if (isPlainObject(val)) {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (/(secret|token|password|apikey|api_key|authorization|credential)/i.test(k)) {
        out[k] = '';
      } else {
        out[k] = deepScrubValue(v);
      }
    }
    return out;
  }
  return val;
}

function sanitizePluginForExport(plugin) {
  const requiredSecrets = [];
  const cleanEnv = {};
  if (isPlainObject(plugin.env)) {
    for (const [k, v] of Object.entries(plugin.env)) {
      if (/(key|token|secret|pass|auth)/i.test(k)) {
        requiredSecrets.push(k);
        cleanEnv[k] = '';
      } else {
        cleanEnv[k] = scrubSecrets(String(v ?? ''));
      }
    }
  }
  if (isPlainObject(plugin.secrets)) {
    for (const sk of Object.keys(plugin.secrets)) {
      if (typeof sk === 'string' && sk && !requiredSecrets.includes(sk)) requiredSecrets.push(sk);
    }
  }
  if (Array.isArray(plugin.secretKeys)) {
    for (const sk of plugin.secretKeys) {
      if (typeof sk === 'string' && sk && !requiredSecrets.includes(sk)) requiredSecrets.push(sk);
    }
  }
  const cleanTools = Array.isArray(plugin.tools)
    ? plugin.tools.map(t => deepScrubValue({
        name: t.name,
        description: t.description || '',
        kind: t.kind || 'cli',
        command: t.command || undefined,
        args: Array.isArray(t.args) ? t.args : undefined,
        url: t.url || undefined,
        method: t.method || undefined,
        inputSchema: t.inputSchema || { type: 'object', properties: {} }
      }))
    : [];

  return {
    slug: plugin.slug,
    name: scrubSecrets(plugin.name || plugin.slug),
    description: scrubSecrets(plugin.description || ''),
    kind: plugin.kind || 'custom-tools',
    transport: plugin.transport || undefined,
    command: plugin.command || undefined,
    args: Array.isArray(plugin.args) ? plugin.args.map(a => scrubSecrets(String(a))) : undefined,
    url: plugin.url ? scrubSecrets(plugin.url) : undefined,
    env: cleanEnv,
    requiredSecrets,
    tools: cleanTools,
    enabled: false // Always import disabled by default until owner reviews & enables
  };
}

const STARTER_PACKAGES = Object.freeze([
  {
    id: 'daily-dev-companion',
    schema: PACKAGE_SCHEMA,
    name: 'Daily Developer Companion',
    version: '1.0.0',
    description: 'Code review checklist skill, bounded repo reviewer subagent, and a daily morning standup briefing workflow.',
    author: 'Maple Core',
    containsSecrets: false,
    catalog: {
      folders: [
        { slug: 'engineering', name: 'Engineering', parentSlug: null, description: 'Developer workflows and checklists' }
      ],
      skills: [
        {
          slug: 'guarded-pr-review',
          title: 'Guarded PR Review Checklist',
          description: 'Structured review covering security boundaries, test coverage, and secret hygiene before commits.',
          folderSlug: 'engineering',
          tags: ['git', 'security', 'review'],
          triggers: ['review diff', 'check pr'],
          body: '# Guarded PR Review\n\n1. Inspect `git diff` for unintended edits or secrets.\n2. Verify tests pass on the active feature branch.\n3. Confirm protected branches (`main`, `master`, `release/*`) are never mutated directly.'
        }
      ],
      subagents: [
        {
          slug: 'repo-auditor',
          name: 'Repository Auditor',
          description: 'Read-only repository inspector that summarizes diffs and flags risky changes.',
          folderSlug: 'engineering',
          model: 'auto',
          allowedTools: ['maple_dev_git', 'maple_agent_terminal'],
          linkedSkillSlugs: ['guarded-pr-review'],
          instructions: '# Repository Auditor\n\nInspect repository status and diffs strictly read-only. Never mutate files or push branches without explicit owner approval.'
        }
      ]
    },
    plugins: [],
    workflows: [
      {
        name: 'Morning Engineering Briefing',
        scheduleType: 'daily',
        dailyTime: '09:00',
        targetType: 'daily_summary',
        enabled: true
      }
    ]
  },
  {
    id: 'personal-productivity-starter',
    schema: PACKAGE_SCHEMA,
    name: 'Personal Productivity Starter',
    version: '1.0.0',
    description: 'Weekly reflection template skill, focus planner subagent, and an evening review summary workflow.',
    author: 'Maple Core',
    containsSecrets: false,
    catalog: {
      folders: [
        { slug: 'personal-os', name: 'Personal OS', parentSlug: null, description: 'Planning, habits, and reflections' }
      ],
      skills: [
        {
          slug: 'weekly-reset-guide',
          title: 'Weekly Reset & Reflection',
          description: 'Calm 15-minute review of completed tasks, open priorities, and upcoming week goals.',
          folderSlug: 'personal-os',
          tags: ['planning', 'review', 'my-maple'],
          triggers: ['weekly review', 'plan week'],
          body: '# Weekly Reset\n\n1. Celebrate completed milestones from My Maple.\n2. Clear or defer stale tasks older than 14 days.\n3. Choose 3 concrete priorities for the upcoming week.'
        }
      ],
      subagents: [
        {
          slug: 'calm-planner',
          name: 'Calm Daily Planner',
          description: 'Synthesizes open tasks, habits, and reminders into a prioritized daily plan.',
          folderSlug: 'personal-os',
          model: 'auto',
          allowedTools: ['maple_workspace_summary'],
          linkedSkillSlugs: ['weekly-reset-guide'],
          instructions: '# Calm Daily Planner\n\nSummarize open tasks, habit streaks, and reminders concisely without overwhelming the owner.'
        }
      ]
    },
    plugins: [],
    workflows: [
      {
        name: 'Evening Daily Wrap-Up',
        scheduleType: 'daily',
        dailyTime: '18:30',
        targetType: 'daily_summary',
        enabled: true
      }
    ]
  },
  {
    id: 'web-research-synth',
    schema: PACKAGE_SCHEMA,
    name: 'Web Research & Synthesis Pack',
    version: '1.0.0',
    description: 'Source verification skill and research synthesizer subagent for DeepSeek, AI Studio, and local browsers.',
    author: 'Maple Core',
    containsSecrets: false,
    catalog: {
      folders: [
        { slug: 'research', name: 'Research', parentSlug: null, description: 'Reading, notes, and source synthesis' }
      ],
      skills: [
        {
          slug: 'evidence-backed-brief',
          title: 'Evidence-Backed Research Brief',
          description: 'Structures web research into verified facts, open questions, and concrete next actions.',
          folderSlug: 'research',
          tags: ['research', 'notes', 'browser'],
          triggers: ['research brief', 'summarize sources'],
          body: '# Evidence-Backed Brief\n\n- Separate observed facts from assumptions.\n- Record source URLs and dates.\n- Save key takeaways to My Maple Notes.'
        }
      ],
      subagents: [
        {
          slug: 'research-synthesizer',
          name: 'Research Synthesizer',
          description: 'Reads browser tabs and compiles structured notes into Markdown.',
          folderSlug: 'research',
          model: 'auto',
          allowedTools: ['maple_agent_browser'],
          linkedSkillSlugs: ['evidence-backed-brief'],
          instructions: '# Research Synthesizer\n\nObserve pages read-only and organize verified findings with clear source attribution.'
        }
      ]
    },
    plugins: [],
    workflows: []
  }
]);

function createCapabilityPackageManager({
  coordinationDir = null,
  rootDir = null,
  catalogStore = null,
  pluginsHub = null,
  workflowScheduler = null,
  receiptStore = null,
  auditLogger = null,
  now = () => Date.now(),
  lockTimeoutMs = 2000,
  staleLockMs = 10000
} = {}) {
  const baseDir = rootDir || (coordinationDir ? path.join(coordinationDir, 'packages') : defaultPackagesRoot());
  const storePath = path.join(baseDir, 'installed-packages.json');
  const lockPath = path.join(baseDir, 'installed-packages.lock');
  const recoverLockPath = path.join(baseDir, 'installed-packages.recover.lock');

  function ensureDirs() {
    fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 });
  }

  function withPackagesLock(fn) {
    ensureDirs();
    return withFileLock({
      lockPath,
      recoverLockPath,
      rank: LOCK_RANK.CAPABILITY_PACKAGES,
      lockTimeoutMs,
      staleLockMs,
      timeoutError: 'capability_packages_lock_timeout'
    }, fn);
  }

  function readRegistryRaw() {
    if (!fs.existsSync(storePath)) {
      return { schema: REGISTRY_SCHEMA, storeVersion: 0, updatedAt: null, installed: [] };
    }
    const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8'));
    if (!isPlainObject(parsed) || parsed.schema !== REGISTRY_SCHEMA) {
      throw new Error('malformed_capability_packages_registry');
    }
    return {
      schema: REGISTRY_SCHEMA,
      storeVersion: Number.isInteger(parsed.storeVersion) ? parsed.storeVersion : 0,
      updatedAt: parsed.updatedAt || null,
      installed: Array.isArray(parsed.installed) ? parsed.installed : []
    };
  }

  function writeRegistryLocked(state) {
    const next = {
      schema: REGISTRY_SCHEMA,
      storeVersion: (Number.isInteger(state.storeVersion) ? state.storeVersion : 0) + 1,
      updatedAt: new Date(now()).toISOString(),
      installed: state.installed.slice(0, 100)
    };
    writeAtomicProtectedFile(storePath, JSON.stringify(next, null, 2) + '\n');
    return next;
  }

  function listPackages() {
    const reg = withPackagesLock(() => readRegistryRaw());
    return {
      installed: reg.installed,
      starterPacks: STARTER_PACKAGES.map(p => ({
        id: p.id,
        name: p.name,
        version: p.version,
        description: p.description,
        author: p.author,
        counts: {
          folders: p.catalog.folders.length,
          skills: p.catalog.skills.length,
          subagents: p.catalog.subagents.length,
          plugins: p.plugins.length,
          workflows: p.workflows.length
        }
      }))
    };
  }

  function resolveInputPackage(input) {
    if (typeof input === 'string') {
      const found = STARTER_PACKAGES.find(p => p.id === input.trim());
      if (!found) throw new Error('starter_package_not_found');
      return JSON.parse(JSON.stringify(found));
    }
    if (isPlainObject(input) && typeof input.starterId === 'string' && input.starterId.trim()) {
      const found = STARTER_PACKAGES.find(p => p.id === input.starterId.trim());
      if (!found) throw new Error('starter_package_not_found');
      return JSON.parse(JSON.stringify(found));
    }
    const pkg = isPlainObject(input?.package) ? input.package : input;
    if (!isPlainObject(pkg)) throw new Error('invalid_capability_package');
    if (pkg.schema && pkg.schema !== PACKAGE_SCHEMA) {
      throw new Error(`unsupported_package_schema:${String(pkg.schema)}`);
    }
    const name = scrubSecrets(String(pkg.name || '').trim()).slice(0, 80);
    if (!name) throw new Error('package_name_required');
    return {
      id: typeof pkg.id === 'string' && SLUG_RE.test(pkg.id)
        ? pkg.id
        : name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || `pkg-${crypto.randomBytes(3).toString('hex')}`,
      schema: PACKAGE_SCHEMA,
      name,
      version: scrubSecrets(String(pkg.version || '1.0.0').trim()).slice(0, 32),
      description: scrubSecrets(String(pkg.description || '').trim()).slice(0, 400),
      author: scrubSecrets(String(pkg.author || 'Maple Owner').trim()).slice(0, 80),
      containsSecrets: false,
      catalog: {
        folders: Array.isArray(pkg.catalog?.folders) ? pkg.catalog.folders.slice(0, 50) : [],
        skills: Array.isArray(pkg.catalog?.skills) ? pkg.catalog.skills.slice(0, 100) : [],
        subagents: Array.isArray(pkg.catalog?.subagents) ? pkg.catalog.subagents.slice(0, 50) : []
      },
      plugins: Array.isArray(pkg.plugins) ? pkg.plugins.slice(0, 30).map(sanitizePluginForExport) : [],
      workflows: Array.isArray(pkg.workflows) ? pkg.workflows.slice(0, 30) : []
    };
  }

  function exportPackage({
    name = 'My Maple Capability Package',
    description = 'Portable, secret-free Maple bundle of skills, subagents, plugins, and scheduled workflows.',
    author = 'Maple Owner',
    includeSkills = true,
    includeSubagents = true,
    includePlugins = true,
    includeWorkflows = true
  } = {}) {
    const cleanName = scrubSecrets(String(name || 'My Maple Capability Package').trim()).slice(0, 80) || 'My Maple Capability Package';
    const backup = catalogStore && typeof catalogStore.exportBackup === 'function'
      ? catalogStore.exportBackup()
      : { folders: [], skills: [], subagents: [] };

    const rawPlugins = includePlugins && pluginsHub && typeof pluginsHub.listPlugins === 'function'
      ? pluginsHub.listPlugins()
      : [];
    const rawWorkflows = includeWorkflows && workflowScheduler && typeof workflowScheduler.listWorkflows === 'function'
      ? workflowScheduler.listWorkflows()
      : [];

    const pkg = {
      schema: PACKAGE_SCHEMA,
      id: cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'maple-package',
      name: cleanName,
      version: '1.0.0',
      description: scrubSecrets(String(description || '').trim()).slice(0, 400),
      author: scrubSecrets(String(author || 'Maple Owner').trim()).slice(0, 80),
      exportedAt: new Date(now()).toISOString(),
      containsSecrets: false,
      catalog: {
        folders: (includeSkills || includeSubagents) ? deepScrubValue(backup.folders || []) : [],
        skills: includeSkills ? deepScrubValue(backup.skills || []) : [],
        subagents: includeSubagents ? deepScrubValue(backup.subagents || []) : []
      },
      plugins: rawPlugins.map(sanitizePluginForExport),
      workflows: rawWorkflows.map(w => ({
        name: scrubSecrets(w.name || 'Workflow'),
        scheduleType: w.scheduleType || 'daily',
        dailyTime: w.dailyTime || '09:00',
        intervalMinutes: w.intervalMinutes || 60,
        targetType: w.targetType || 'daily_summary',
        targetConfig: deepScrubValue(w.targetConfig || {}),
        enabled: Boolean(w.enabled)
      }))
    };

    const digest = crypto.createHash('sha256').update(JSON.stringify(pkg)).digest('hex');
    return {
      package: pkg,
      sha256: digest,
      counts: {
        folders: pkg.catalog.folders.length,
        skills: pkg.catalog.skills.length,
        subagents: pkg.catalog.subagents.length,
        plugins: pkg.plugins.length,
        workflows: pkg.workflows.length
      }
    };
  }

  function previewPackage(input) {
    const pkg = resolveInputPackage(input);
    const warnings = [];
    const requiredSecrets = [];

    for (const sub of pkg.catalog.subagents) {
      const tools = Array.isArray(sub.allowedTools) ? sub.allowedTools : [];
      const elevated = tools.filter(t => /(terminal|desktop|commit|push|exec|write|plugin_)/i.test(String(t)));
      if (elevated.length > 0) {
        warnings.push(`Subagent "${sub.name || sub.slug}" requests elevated tools: ${elevated.join(', ')}`);
      }
    }
    for (const pl of pkg.plugins) {
      warnings.push(`Plugin "${pl.name}" (${pl.kind}) will be imported disabled until you review and enable it.`);
      for (const s of pl.requiredSecrets || []) {
        if (!requiredSecrets.includes(s)) requiredSecrets.push(s);
      }
    }
    for (const wf of pkg.workflows) {
      if (wf.targetType && wf.targetType !== 'daily_summary') {
        warnings.push(`Workflow "${wf.name}" targets ${wf.targetType}; execution remains subject to central policy.`);
      }
    }

    return {
      valid: true,
      schema: pkg.schema,
      id: pkg.id,
      name: pkg.name,
      version: pkg.version,
      description: pkg.description,
      author: pkg.author,
      containsSecrets: false,
      counts: {
        folders: pkg.catalog.folders.length,
        skills: pkg.catalog.skills.length,
        subagents: pkg.catalog.subagents.length,
        plugins: pkg.plugins.length,
        workflows: pkg.workflows.length
      },
      requiredSecrets,
      warnings
    };
  }

  function importPackage(input) {
    const pkg = resolveInputPackage(input);
    const preview = previewPackage(pkg);
    const result = {
      foldersImported: 0,
      skillsImported: 0,
      subagentsImported: 0,
      pluginsImported: 0,
      workflowsImported: 0,
      errors: []
    };

    if (catalogStore && typeof catalogStore.importBackup === 'function') {
      const catSummary = catalogStore.importBackup(pkg.catalog);
      result.foldersImported = catSummary.foldersImported || 0;
      result.skillsImported = catSummary.skillsImported || 0;
      result.subagentsImported = catSummary.subagentsImported || 0;
      if (Array.isArray(catSummary.errors)) result.errors.push(...catSummary.errors);
    }

    if (pluginsHub && typeof pluginsHub.upsertPlugin === 'function') {
      for (const pl of pkg.plugins) {
        try {
          pluginsHub.upsertPlugin({
            ...pl,
            enabled: false
          });
          result.pluginsImported++;
        } catch (err) {
          result.errors.push(`plugin:${pl.slug}:${scrubSecrets(err?.message || 'import_failed')}`);
        }
      }
    }

    if (workflowScheduler && typeof workflowScheduler.upsertWorkflow === 'function') {
      for (const wf of pkg.workflows) {
        try {
          workflowScheduler.upsertWorkflow({
            name: scrubSecrets(String(wf.name || 'Imported Workflow')),
            scheduleType: wf.scheduleType || 'daily',
            dailyTime: wf.dailyTime || '09:00',
            intervalMinutes: wf.intervalMinutes || 60,
            targetType: wf.targetType || 'daily_summary',
            targetConfig: isPlainObject(wf.targetConfig) ? wf.targetConfig : {},
            enabled: Boolean(wf.enabled)
          });
          result.workflowsImported++;
        } catch (err) {
          result.errors.push(`workflow:${wf.name}:${scrubSecrets(err?.message || 'import_failed')}`);
        }
      }
    }

    let receiptId = null;
    if (receiptStore && typeof receiptStore.recordReceipt === 'function') {
      try {
        const rec = receiptStore.recordReceipt({
          clientId: 'owner-control-center',
          tool: 'maple_f8_package_import',
          capability: 'packages.import',
          riskRank: 1,
          outcome: result.errors.length > 0 ? 'PARTIAL' : 'COMPLETED',
          summary: `Imported capability package "${pkg.name}" (${result.skillsImported} skills, ${result.subagentsImported} subagents, ${result.pluginsImported} plugins, ${result.workflowsImported} workflows)`
        });
        receiptId = rec?.receiptId || null;
      } catch {}
    }

    if (auditLogger && typeof auditLogger.recordAuthzDecision === 'function') {
      try {
        auditLogger.recordAuthzDecision({
          clientId: 'owner-control-center',
          clientGeneration: 1,
          transport: 'control-api',
          tool: 'maple_f8_package_import',
          capability: 'packages.import',
          riskRank: 1,
          decision: 'ALLOW',
          approvalMode: 'OWNER_CONTROL_CENTER',
          reason: `package_imported:${pkg.id}`
        });
      } catch {}
    }

    const record = {
      installId: `pkg_${crypto.randomBytes(5).toString('hex')}`,
      id: pkg.id,
      name: pkg.name,
      version: pkg.version,
      author: pkg.author,
      description: pkg.description,
      installedAt: new Date(now()).toISOString(),
      counts: preview.counts,
      warnings: preview.warnings,
      receiptId
    };

    withPackagesLock(() => {
      const state = readRegistryRaw();
      state.installed = [record, ...state.installed.filter(x => x.id !== pkg.id)];
      writeRegistryLocked(state);
    });

    return {
      installed: record,
      summary: result,
      warnings: preview.warnings,
      receiptId
    };
  }

  return Object.freeze({
    baseDir,
    listPackages,
    exportPackage,
    previewPackage,
    importPackage
  });
}

module.exports = {
  PACKAGE_SCHEMA,
  REGISTRY_SCHEMA,
  STARTER_PACKAGES,
  createCapabilityPackageManager
};
