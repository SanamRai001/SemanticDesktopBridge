# Maple Gateway (`maple-gateway`)

Self-contained, provider-independent Windows MCP Hub (`v0.3.1`), Control API, Remote OAuth proxy, and Unified Local Supervisor for Maple.

---

## Prerequisites

- **Windows 10/11** with **Node.js >= 22** (`v24.19.0` verified)
- Optional: Playwright `1.64.1` (`MAPLE_BROWSER_MODULES`) for isolated `maple_browser` / owned fixture execution
- Optional: Microsoft WinApp CLI for `maple_desktop` live Windows UIA inspection/actions
- Optional: `tunnel-client.exe` + DPAPI-stored `CONTROL_PLANE_API_KEY` for remote ChatGPT/Gemini OAuth access

## Quick Start (Recommended — Unified Local Supervisor)

```powershell
# Starts Hub (47821), Remote OAuth (47822), Control API (47823), Lifecycle (47824),
# Control Center UI (5173), and MCP SuperAssistant Proxy (3006 -> live Hub).
node scripts/unified-local-supervisor.cjs --no-tunnel --enable-http-dev-writes
```

## Quick Verification

```powershell
cd packages/maple-gateway
node --test --test-concurrency=1 test/mcp-audit-blockers.test.cjs test/owned-fixtures.test.cjs test/tunnel-credential-store.test.cjs test/authz-phase2.test.cjs test/authorization-contract.test.cjs
```

## Configuration (Environment Variables)

| Variable | Default | Purpose |
|---|---|---|
| `MAPLE_HUB_URL` | `http://127.0.0.1:47821/mcp` | Loopback-only Hub URL for `stdio-http-proxy.cjs` |
| `MAPLE_HUB_TOKEN_FILE` | *(passed by supervisor)* | Owner-only ACL-protected token file for `stdio-http-proxy.cjs` |
| `MAPLE_REPOS_CONFIG` | Auto-discovered (`%LOCALAPPDATA%\Maple\repos.json`, `config/repos.local.json`, or detected Git root) | Path to repository registry JSON |
| `MAPLE_DEFAULT_REPO` | Detected Git root / `cwd` | Default repository path when no `repos.json` is present |
| `MAPLE_LONG_TASKS` | `'0'` (`'1'` recommended) | Enable finite background jobs |
| `MAPLE_DURABLE_JOBS` | `'0'` (`'1'` recommended) | Enable detached durable job workers & waiting queue |
| `MAPLE_OWNER_TRANSPORT_GRANT` | `'0'` | Set `'1'` only for isolated single-client stdio instances |
| `MAPLE_FEEDBACK_ENABLED` | `'0'` | Enable `maple_feedback` write tool |
| `MAPLE_FEEDBACK_READ_ENABLED` | `'0'` | Enable `maple_feedback` read actions |
| `MAPLE_BROWSER_MODULES` | `../../../../tools/browser/node_modules` | Path to pinned Playwright `node_modules` |
| `PLAYWRIGHT_BROWSERS_PATH` | `%LOCALAPPDATA%\ms-playwright` | Playwright browser cache directory |

## Connecting AI Clients

### MCP SuperAssistant (DeepSeek / Web Chats)
When the Unified Local Supervisor is running, point the MCP SuperAssistant extension to:

```text
http://127.0.0.1:3006/mcp
```

`scripts/mcp-superassistant.config.json` uses `src/stdio-http-proxy.cjs` to bridge directly into the live Hub (`47821`) with a dedicated `mcp-superassistant` token file passed via environment variables (**71 tools**, zero secrets in config).

To run the proxy standalone after the Hub is already running:

```powershell
.\scripts\start-mcp-superassistant-proxy.ps1
```

### ChatGPT / Gemini Web (Cloudflare Tunnel + Remote OAuth)
Configure your `CONTROL_PLANE_API_KEY` once in **Control Center → Connect → ChatGPT Tunnel** (saved with Windows DPAPI CurrentUser) and click **Start Tunnel**. The tunnel runs `src/stdio-http-proxy.cjs` against the same live Hub.

### Local Stdio Clients (Claude Code, Claude Desktop, Gemini CLI, Codex)
For a dedicated standalone stdio instance per client:

```json
{
  "mcpServers": {
    "maple": {
      "command": "node",
      "args": ["E:/Projects/SemanticDesktopBridge-main/packages/maple-gateway/src/server.cjs"],
      "env": {
        "MAPLE_LONG_TASKS": "1",
        "MAPLE_DURABLE_JOBS": "1",
        "MAPLE_OWNER_TRANSPORT_GRANT": "1"
      }
    }
  }
}
```

## Security Notes

- All local listeners bind strictly to `127.0.0.1`.
- Client identities (`chatgpt-tunnel`, `mcp-superassistant`, browser extensions, CLI agents) are isolated and never share Rank 2/3 grants.
- DPAPI credential store verifies NTFS ACLs before reading secret files.
- `stdio-http-proxy.cjs` strictly refuses non-loopback Hub URLs and never logs Bearer tokens.
