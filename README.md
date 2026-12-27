# Maple — Local-First AI Execution Shell & Workspace

> **Start here:** [`docs/CURRENT_STATUS.md`](docs/CURRENT_STATUS.md) (live verified state) · [`docs/ROADMAP.md`](docs/ROADMAP.md) (active roadmap) · [`docs/PRODUCT_VISION.md`](docs/PRODUCT_VISION.md) (product identity)

Maple brings ChatGPT, Gemini, DeepSeek, local AI models, and coding CLIs to your Windows PC through a single loopback-only Hub with explicit permissions, scoped grants, audit receipts, and a streamlined Control Center.

---

## Quick Start (Unified Local Supervisor)

From the repository root on Windows (Node.js >= 22):

```powershell
# Start Maple Hub, OAuth proxy, Control API, Lifecycle server, Control Center UI, and MCP SuperAssistant Proxy
node .\packages\maple-gateway\scripts\unified-local-supervisor.cjs --no-tunnel --enable-http-dev-writes
```

| Service | Address | Role |
|---|---|---|
| **Control Center UI** | `http://127.0.0.1:5173` | **My Maple** home + 4-tab Control Center (`Agent`, `Permissions`, `Connect`, `System`) |
| **Maple Hub (MCP)** | `http://127.0.0.1:47821/mcp` | Loopback-only Streamable HTTP MCP Hub (`v0.3.1`, **71 tools**) |
| **Remote OAuth Gateway** | `http://127.0.0.1:47822` | OAuth proxy for Cloudflare Tunnel (`https://maple-mcp.sanam-rai.com.np`) |
| **Control API** | `http://127.0.0.1:47823` | REST API for Control Center, `maple-cli`, and Browser Extension Bridge |
| **Lifecycle Control** | `http://127.0.0.1:47824` | Token-protected supervisor controls (tunnel start/stop, status, restart) |
| **MCP SuperAssistant Proxy** | `http://127.0.0.1:3006/mcp` | Local Streamable HTTP bridge to the live Hub (zero secrets in config) |

---

## Connecting AI Clients

1. **ChatGPT / Gemini Web (Cloudflare Tunnel + OAuth):**
   Open **Control Center → Connect → ChatGPT Tunnel**, save your `CONTROL_PLANE_API_KEY` (stored with Windows DPAPI), and click **Start Tunnel**.
2. **DeepSeek / Web Chats (MCP SuperAssistant):**
   Point the MCP SuperAssistant browser extension to `http://127.0.0.1:3006/mcp` (Streamable HTTP). It automatically authenticates to the live Hub (`47821`) using the dedicated `mcp-superassistant` owner-only token file.
3. **Maple Browser Extension (MV3):**
   Pair from **Control Center → Connect → Web AI Bridge**. Defaults are fail-closed (auto-run and auto-send off) and auto-pairing is restricted to port `5173`.
4. **Local Stdio MCP Clients (Claude Code, Gemini CLI, Codex, Claude Desktop):**
   See [`packages/maple-gateway/README.md`](packages/maple-gateway/README.md) for stdio and `stdio-http-proxy.cjs` examples.

---

## Security Principles

- **Loopback-only local listeners (`127.0.0.1`):** External access is opt-in through HTTPS tunnel + OAuth.
- **One policy engine & isolated clients:** Client identities (`chatgpt-tunnel`, `mcp-superassistant`, browser extensions, CLI agents) never share or inherit grants.
- **Explicit owner approval:** Rank 2–4 writes, terminal commands, Git commits/pushes, and desktop effects require scoped owner approval.
- **Zero secrets in Git or chat output:** Keys are DPAPI-protected on Windows and scrubbed from API responses, logs, and tool output.
- **Honest outcomes:** `UNKNOWN` and `UNAVAILABLE` diagnostics are distinct from execution errors (`isError: false`); uncertain side effects are never blindly retried.

---

## Verification

```powershell
# Focused Gateway tests (68/68 verified on 2026-12-27)
Push-Location packages/maple-gateway
node --test --test-concurrency=1 test/mcp-audit-blockers.test.cjs test/owned-fixtures.test.cjs test/tunnel-credential-store.test.cjs test/authz-phase2.test.cjs test/authorization-contract.test.cjs
Pop-Location

# Control Center production build
npm --prefix packages/maple-control-center run build
```

---

## Documentation Index

- **Active Docs:**
  - [`docs/CURRENT_STATUS.md`](docs/CURRENT_STATUS.md) — Current verified state, ports, tests, and recent commits
  - [`docs/ROADMAP.md`](docs/ROADMAP.md) — Active roadmap and next steps
  - [`docs/PROJECT_STATE.md`](docs/PROJECT_STATE.md) — Quick summary pointer
  - [`docs/PRODUCT_VISION.md`](docs/PRODUCT_VISION.md) — Product identity and principles
  - [`docs/MAPLE_FEATURE_MAP.md`](docs/MAPLE_FEATURE_MAP.md) — Feature inventory & verification status
  - [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — System boundaries and contracts
  - [`docs/SECURITY.md`](docs/SECURITY.md) — Security model & threat boundaries
  - [`docs/PERMISSION_MODEL.md`](docs/PERMISSION_MODEL.md) — Risk ranks and grant scoping
  - [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) — Developer workflow & troubleshooting
  - [`docs/DECISIONS.md`](docs/DECISIONS.md) — Architecture decision records (ADRs)
  - [`packages/maple-gateway/README.md`](packages/maple-gateway/README.md) — Gateway & client configuration
- **Historical Archive:**
  - [`docs/archive/`](docs/archive/) — Superseded SDB plans, early delivery plans, and milestone logs
  - [`docs/evidence/`](docs/evidence/) — Dated fixture and acceptance evidence logs

---

## License

Private prototype. A public open-source license will be selected before publication or outside contributions.
