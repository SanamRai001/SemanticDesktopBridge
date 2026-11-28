# Maple Gateway (`maple-gateway`)

Self-contained, provider-independent Windows MCP stdio gateway for Maple.

This package consolidates the live 50-tool Maple gateway and its child MCP server into one portable, Git-tracked source tree with zero hardcoded worktree paths (`SemanticDesktopBridge-w1`), zero string-patch release chains, and zero dependency on Desktop Commander as a default execution path.

## Prerequisites

- **Windows 10/11** with **Node.js >= 22** (`v24.19.0` verified)
- Optional: Playwright browser modules (`MAPLE_BROWSER_MODULES`) for isolated `maple_browser` sessions
- Optional: Microsoft WinApp CLI (`%LOCALAPPDATA%\Maple\tools\winappcli\v0.8.0\winapp.exe`) for `maple_desktop`

## Quick Verification

```powershell
cd packages/maple-gateway
npm test
```

## Configuration (Environment Variables)

| Variable | Default | Purpose |
|---|---|---|
| `MAPLE_REPOS_CONFIG` | Auto-discovered (`%LOCALAPPDATA%\Maple\repos.json`, `config/repos.local.json`, or detected Git root) | Path to repository registry JSON (see `config/repos.example.json`) |
| `MAPLE_DEFAULT_REPO` | Detected Git root / `cwd` | Default repository path when no `repos.json` is present |
| `MAPLE_LONG_TASKS` | `'0'` (`'1'` recommended) | Enable finite background jobs |
| `MAPLE_DURABLE_JOBS` | `'0'` (`'1'` recommended) | Enable detached durable job workers & waiting queue |
| `MAPLE_OWNER_TRANSPORT_GRANT` | `'0'` | Set `'1'` to enable process-scoped Rank 2/3 grant reuse (note: shared across all sessions on the same stdio transport) |
| `MAPLE_FEEDBACK_ENABLED` | `'0'` | Enable `maple_feedback` write tool |
| `MAPLE_FEEDBACK_READ_ENABLED` | `'0'` | Enable `maple_feedback` read actions |
| `MAPLE_BROWSER_MODULES` | `../../../../tools/browser/node_modules` | Path to pinned Playwright `node_modules` |
| `PLAYWRIGHT_BROWSERS_PATH` | `%LOCALAPPDATA%\ms-playwright` | Playwright browser cache directory |

## Connecting AI Clients (Provider-Independent MCP)

Because `maple-gateway` speaks standard MCP over `stdio`, any local MCP-compatible AI client can spawn it directly—no tunnel required for local clients.

### Claude Code

```powershell
claude mcp add --transport stdio maple `
  --env MAPLE_LONG_TASKS=1 `
  --env MAPLE_DURABLE_JOBS=1 `
  --env MAPLE_OWNER_TRANSPORT_GRANT=1 `
  -- node "E:/Projects/SemanticDesktopBridge/packages/maple-gateway/src/server.cjs"
```

### Claude Desktop / Generic `mcpServers` JSON

```json
{
  "mcpServers": {
    "maple": {
      "command": "node",
      "args": ["E:/Projects/SemanticDesktopBridge/packages/maple-gateway/src/server.cjs"],
      "env": {
        "MAPLE_LONG_TASKS": "1",
        "MAPLE_DURABLE_JOBS": "1",
        "MAPLE_OWNER_TRANSPORT_GRANT": "1"
      }
    }
  }
}
```

### Gemini CLI (`~/.gemini/settings.json`)

```json
{
  "mcpServers": {
    "maple": {
      "command": "node",
      "args": ["E:/Projects/SemanticDesktopBridge/packages/maple-gateway/src/server.cjs"],
      "env": {
        "MAPLE_LONG_TASKS": "1",
        "MAPLE_DURABLE_JOBS": "1",
        "MAPLE_OWNER_TRANSPORT_GRANT": "1"
      }
    }
  }
}
```

### ChatGPT Web (via `tunnel-client.exe`)

ChatGPT Web connects to remote MCP endpoints via a local stdio tunnel such as `tunnel-client.exe`. Stage a self-contained release first:

```powershell
node packages/maple-gateway/scripts/stage-release.cjs --out "$env:LOCALAPPDATA\Maple\release-candidates\maple-gateway-v0.2.0"
```

Then point your `tunnel-client` profile's `--mcp.command` to:

```text
node C:/Users/<YOU>/AppData/Local/Maple/release-candidates/maple-gateway-v0.2.0/server.cjs
```

## Security Notes

- `MAPLE_OWNER_TRANSPORT_GRANT=1` binds Rank 2/3 grants to the gateway process transport, **not** individual chat sessions. If you want isolated grants per AI client, run separate stdio instances per client (which Claude Code, Gemini CLI, and Claude Desktop do automatically).
- All mutating or sensitive operations still trigger local Windows owner consent dialogs unless explicitly covered by an active, bounded rank grant.
