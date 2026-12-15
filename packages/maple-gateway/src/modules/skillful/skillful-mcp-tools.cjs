'use strict';
// MCP & Extension Tool Surface for Maple's native Skillful Hub.
// Exposes Catalog (Folders, Skills, Subagents, Search) and Plugins Hub management + federated
// tools cleanly so connected MCP clients, Maple's Agent Loop, and non-MCP web AIs via the
// browser extension can all discover and invoke them identically.

function buildSkillfulToolDescriptors({ pluginsHub = null } = {}) {
  const core = [
    {
      name: 'maple_skillful_search',
      description: 'Hybrid stemmed search across Maple Skills and Subagents with optional kind and folder filters.',
      riskRank: 0,
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          kind: { type: 'string', enum: ['all', 'skill', 'subagent'] },
          folders: { type: 'array', items: { type: 'string' } },
          limit: { type: 'integer' }
        }
      }
    },
    {
      name: 'maple_skillful_get_skill',
      description: 'Read a versioned Skill (SKILL.md and supporting files) by slug.',
      riskRank: 0,
      inputSchema: {
        type: 'object',
        required: ['slug'],
        properties: {
          slug: { type: 'string' },
          version: { type: 'integer' }
        }
      }
    },
    {
      name: 'maple_skillful_list_folders',
      description: 'List hierarchical folders organizing Skills and Subagents.',
      riskRank: 0,
      inputSchema: { type: 'object', properties: {} }
    },
    {
      name: 'maple_skillful_get_subagent',
      description: 'Read a versioned Subagent blueprint (SUBAGENT.md, allowed tools, linked skills) by slug.',
      riskRank: 0,
      inputSchema: {
        type: 'object',
        required: ['slug'],
        properties: {
          slug: { type: 'string' },
          version: { type: 'integer' }
        }
      }
    },
    {
      name: 'maple_plugins_list',
      description: 'List installed Maple Plugins (MCP servers, custom CLI/HTTP tools, and bundles).',
      riskRank: 0,
      inputSchema: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['mcp-server', 'custom-tools', 'bundle'] },
          enabledOnly: { type: 'boolean' }
        }
      }
    },
    {
      name: 'maple_plugins_call',
      description: 'Invoke a tool exposed by an enabled Maple Plugin through Maple authorization and secret redaction.',
      riskRank: 2,
      inputSchema: {
        type: 'object',
        required: ['slug', 'toolName'],
        properties: {
          slug: { type: 'string' },
          toolName: { type: 'string' },
          args: { type: 'object' }
        }
      }
    }
  ];

  const federated = pluginsHub
    ? pluginsHub.listFederatedTools().map(t => ({
        name: t.federatedName,
        description: `[Plugin: ${t.pluginName}] ${t.description || t.toolName}`,
        riskRank: t.riskRank ?? 2,
        inputSchema: t.inputSchema || { type: 'object', properties: {} },
        _pluginSlug: t.pluginSlug,
        _toolName: t.toolName
      }))
    : [];

  return [...core, ...federated];
}

function createSkillfulToolDispatcher({ catalogStore, hybridSearch, pluginsHub } = {}) {
  async function dispatch(toolName, args = {}, ctx = {}) {
    if (toolName === 'maple_skillful_search') {
      const res = hybridSearch.search({
        query: args?.query || '',
        kind: args?.kind || 'all',
        folders: args?.folders || [],
        limit: args?.limit || 20
      });
      return { status: 'OK', ...res };
    }
    if (toolName === 'maple_skillful_get_skill') {
      const skill = catalogStore.getSkill(args?.slug, { version: args?.version ?? null, includeFiles: true });
      if (!skill) return { status: 'FAILED', reason: 'skill_not_found' };
      return { status: 'OK', skill };
    }
    if (toolName === 'maple_skillful_list_folders') {
      return { status: 'OK', folders: catalogStore.listFolders() };
    }
    if (toolName === 'maple_skillful_get_subagent') {
      const subagent = catalogStore.getSubagent(args?.slug, { version: args?.version ?? null });
      if (!subagent) return { status: 'FAILED', reason: 'subagent_not_found' };
      return { status: 'OK', subagent };
    }
    if (toolName === 'maple_plugins_list') {
      return {
        status: 'OK',
        plugins: pluginsHub.listPlugins({
          kind: args?.kind || null,
          enabledOnly: Boolean(args?.enabledOnly)
        })
      };
    }
    if (toolName === 'maple_plugins_call') {
      return pluginsHub.callPluginTool({
        slug: args?.slug,
        toolName: args?.toolName,
        args: args?.args || {},
        workspaceRoot: ctx.workspaceRoot,
        requester: ctx.requester || 'mcp-client',
        authorize: ctx.authorize || null
      });
    }

    // Federated plugin_<slug>__<tool> invocation
    const fedMatch = String(toolName || '').match(/^plugin_([a-z0-9_]+)__([a-zA-Z0-9_-]+)$/);
    if (fedMatch && pluginsHub) {
      const allFed = pluginsHub.listFederatedTools();
      const target = allFed.find(t => t.federatedName === toolName);
      if (!target) return { status: 'FAILED', reason: 'federated_plugin_tool_not_found' };
      return pluginsHub.callPluginTool({
        slug: target.pluginSlug,
        toolName: target.toolName,
        args: args || {},
        workspaceRoot: ctx.workspaceRoot,
        requester: ctx.requester || 'mcp-client',
        authorize: ctx.authorize || null
      });
    }

    return null;
  }

  return Object.freeze({
    listTools: () => buildSkillfulToolDescriptors({ pluginsHub }),
    dispatch
  });
}

module.exports = {
  buildSkillfulToolDescriptors,
  createSkillfulToolDispatcher
};
