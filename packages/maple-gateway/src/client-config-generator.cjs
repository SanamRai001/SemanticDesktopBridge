'use strict';
// Zero-secret MCP Client Configuration Generator for Claude Desktop, Claude Code,
// ChatGPT (Remote OAuth / Streamable HTTP), and Gemini CLI.
//
// Security invariant: NEVER embeds raw bearer tokens, client secrets, or session cookies.
// Always uses safe placeholders (<PASTE_CLIENT_TOKEN_ONCE>) or local stdio command paths.
const path = require('node:path');

const SUPPORTED_FORMATS = Object.freeze([
  {
    id: 'claude-desktop',
    name: 'Claude Desktop',
    transport: 'stdio',
    filename: 'claude_desktop_config.json',
    description: 'Local stdio MCP entry for claude_desktop_config.json.'
  },
  {
    id: 'claude-code',
    name: 'Claude Code',
    transport: 'http',
    filename: 'claude-code-mcp.json',
    description: 'Streamable HTTP MCP config & CLI add command for Claude Code.'
  },
  {
    id: 'chatgpt',
    name: 'ChatGPT Connector',
    transport: 'oauth-http',
    filename: 'chatgpt-maple-connector.json',
    description: 'Remote OAuth / Streamable HTTP connector guide for ChatGPT.'
  },
  {
    id: 'gemini-cli',
    name: 'Gemini CLI',
    transport: 'http',
    filename: 'gemini-settings.json',
    description: 'MCP server block for ~/.gemini/settings.json.'
  },
  {
    id: 'generic-http',
    name: 'Generic HTTP MCP',
    transport: 'http',
    filename: 'maple-mcp-http.json',
    description: 'Standard Streamable HTTP MCP client config for any compatible host.'
  },
  {
    id: 'generic-stdio',
    name: 'Generic Stdio MCP',
    transport: 'stdio',
    filename: 'maple-mcp-stdio.json',
    description: 'Standard local stdio MCP client config for any compatible host.'
  }
]);

const FORMAT_SET = new Set(SUPPORTED_FORMATS.map(f => f.id));

function sanitizeClientId(raw) {
  if (typeof raw !== 'string') return 'maple-client';
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 64);
  return cleaned || 'maple-client';
}

function generateClientConfig({
  format,
  clientId = 'maple-client',
  clientName = null,
  hubUrl = 'http://127.0.0.1:47821/mcp',
  publicOAuthUrl = null,
  gatewayServerPath = null
} = {}) {
  if (!FORMAT_SET.has(format)) {
    throw new Error(`unsupported_client_config_format:${String(format || '')}`);
  }
  const safeId = sanitizeClientId(clientId);
  const displayName = (typeof clientName === 'string' && clientName.trim()) ? clientName.trim().slice(0, 80) : safeId;
  const normalizedHubUrl = typeof hubUrl === 'string' && /^https?:\/\//i.test(hubUrl.trim())
    ? hubUrl.trim()
    : 'http://127.0.0.1:47821/mcp';
  const serverScript = gatewayServerPath || path.resolve(__dirname, 'server.cjs');
  const tokenPlaceholder = `<PASTE_${safeId.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_BEARER_TOKEN_ONCE>`;

  if (format === 'claude-desktop') {
    const configObject = {
      mcpServers: {
        maple: {
          command: 'node',
          args: [serverScript],
          env: {
            MAPLE_CLIENT_ID: safeId
          }
        }
      }
    };
    return Object.freeze({
      format,
      clientId: safeId,
      clientName: displayName,
      filename: 'claude_desktop_config.json',
      transport: 'stdio',
      containsSecret: false,
      configObject,
      configText: JSON.stringify(configObject, null, 2),
      cliCommand: null,
      instructions: [
        'Open Claude Desktop -> Settings -> Developer -> Edit Config.',
        'Merge the "maple" entry into "mcpServers" inside claude_desktop_config.json.',
        'Restart Claude Desktop. No raw bearer token is required for local stdio.'
      ]
    });
  }

  if (format === 'claude-code') {
    const configObject = {
      mcpServers: {
        maple: {
          type: 'http',
          url: normalizedHubUrl,
          headers: {
            Authorization: `Bearer ${tokenPlaceholder}`
          }
        }
      }
    };
    const cliCommand = `claude mcp add --transport http maple ${normalizedHubUrl} --header "Authorization: Bearer ${tokenPlaceholder}"`;
    return Object.freeze({
      format,
      clientId: safeId,
      clientName: displayName,
      filename: 'claude-code-mcp.json',
      transport: 'http',
      containsSecret: false,
      configObject,
      configText: JSON.stringify(configObject, null, 2),
      cliCommand,
      instructions: [
        `Provision or reactivate client "${safeId}" in Maple Control Center -> MCP & Clients to obtain a one-time bearer token.`,
        `Replace ${tokenPlaceholder} with your one-time token (never commit tokens to Git).`,
        'Run the Claude Code CLI command or merge into your project .mcp.json.'
      ]
    });
  }

  if (format === 'chatgpt') {
    const connectorUrl = (typeof publicOAuthUrl === 'string' && /^https:\/\//i.test(publicOAuthUrl.trim()))
      ? publicOAuthUrl.trim()
      : 'https://<your-https-tunnel-domain>/mcp';
    const configObject = {
      connectorName: `Maple (${displayName})`,
      clientId: safeId,
      mcpEndpoint: connectorUrl,
      authMode: 'oauth2_pkce_dynamic_registration',
      localHubLoopback: normalizedHubUrl,
      securityNote: 'ChatGPT remote connectors require an HTTPS tunnel pointing to Maple Remote OAuth Gateway (127.0.0.1:47822). Never expose raw bearer tokens publicly.'
    };
    return Object.freeze({
      format,
      clientId: safeId,
      clientName: displayName,
      filename: 'chatgpt-maple-connector.json',
      transport: 'oauth-http',
      containsSecret: false,
      configObject,
      configText: JSON.stringify(configObject, null, 2),
      cliCommand: `maple start --enable-remote-oauth --public-url ${connectorUrl.replace(/\/mcp$/, '')}`,
      instructions: [
        'Start Maple with Remote OAuth enabled and an HTTPS tunnel (Cloudflare Tunnel or ngrok) targeting 127.0.0.1:47822.',
        'In ChatGPT -> Settings -> Connectors -> Create, paste your HTTPS /mcp endpoint URL.',
        'Select OAuth authentication and approve the scoped client binding in Maple Control Center.'
      ]
    });
  }

  if (format === 'gemini-cli') {
    const configObject = {
      mcpServers: {
        maple: {
          httpUrl: normalizedHubUrl,
          headers: {
            Authorization: `Bearer ${tokenPlaceholder}`
          },
          trust: false
        }
      }
    };
    return Object.freeze({
      format: 'gemini-cli',
      clientId: safeId,
      clientName: displayName,
      filename: 'gemini-settings.json',
      transport: 'http',
      containsSecret: false,
      configObject,
      configText: JSON.stringify(configObject, null, 2),
      cliCommand: `gemini mcp add --transport http maple ${normalizedHubUrl}`,
      instructions: [
        'Open ~/.gemini/settings.json (or workspace .gemini/settings.json).',
        `Merge the "maple" entry into "mcpServers" and replace ${tokenPlaceholder} with your one-time Maple client token.`,
        'Run "gemini mcp list" to verify Maple tools are discovered.'
      ]
    });
  }

  if (format === 'generic-http') {
    const configObject = {
      mcpServers: {
        maple: {
          transport: 'streamable-http',
          url: normalizedHubUrl,
          headers: {
            Authorization: `Bearer ${tokenPlaceholder}`
          }
        }
      }
    };
    return Object.freeze({
      format: 'generic-http',
      clientId: safeId,
      clientName: displayName,
      filename: 'maple-mcp-http.json',
      transport: 'http',
      containsSecret: false,
      configObject,
      configText: JSON.stringify(configObject, null, 2),
      cliCommand: null,
      instructions: [
        'Import this Streamable HTTP MCP definition into your MCP-compatible client.',
        `Replace ${tokenPlaceholder} with your one-time Maple client bearer token.`
      ]
    });
  }

  // generic-stdio
  const configObject = {
    mcpServers: {
      maple: {
        transport: 'stdio',
        command: 'node',
        args: [serverScript],
        env: {
          MAPLE_CLIENT_ID: safeId
        }
      }
    }
  };
  return Object.freeze({
    format: 'generic-stdio',
    clientId: safeId,
    clientName: displayName,
    filename: 'maple-mcp-stdio.json',
    transport: 'stdio',
    containsSecret: false,
    configObject,
    configText: JSON.stringify(configObject, null, 2),
    cliCommand: `node "${serverScript}"`,
    instructions: [
      'Configure your MCP host to spawn Maple over stdio using the command and args above.',
      'No bearer secret is embedded in this configuration.'
    ]
  });
}

module.exports = {
  SUPPORTED_FORMATS,
  generateClientConfig
};
