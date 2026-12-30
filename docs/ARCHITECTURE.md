# Maple System Architecture

> **Authoritative Architecture · Branch `main` (`48cc2b0`) · 2026-12-30**
> Maple is a local-first AI execution shell, authorization broker, and personal workspace for Windows. External chat assistants, CLI coding agents, the MV3 browser extension, and Maple's built-in Coding/Personal Agent supply reasoning; Maple owns local tools, Rank 0–4 policy & grant enforcement, process/session lifecycles, and verifiable Action Receipts.
>
> **Related Docs:** [Packages Map](PACKAGES.md) · [Bridges & Tools](BRIDGES_AND_TOOLS.md) · [Protocol Spec](PROTOCOL.md) · [Permission Model](PERMISSION_MODEL.md) · [Security](SECURITY.md) · [Decisions (ADRs)](DECISIONS.md)

---

## 1. High-Level Topology & Runtime Ports

All Maple listeners bind exclusively to loopback (`127.0.0.1`). Remote access (when explicitly enabled by the owner) terminates at a user-managed Cloudflare Tunnel forwarding into the local Remote OAuth 2.1 front-door (`127.0.0.1:47822`).

```text
+---------------------------------------------------------------------------------------------------+
|                                         CLIENTS & SURFACES                                        |
|  Web AI (ChatGPT/Gemini) ---> [Cloudflare Tunnel] ---> Remote OAuth Gateway (127.0.0.1:47822)     |
|  Local MCP / Claude Desktop -> stdio-http-proxy.cjs (or :3006) ---> Hub MCP (127.0.0.1:47821/mcp) |
|  Owner Browser UI -----------> Control Center (127.0.0.1:5173) ---> Control API (127.0.0.1:47823) |
|                                  └─ /supervisor/* proxy ----------> Lifecycle (127.0.0.1:47824)   |
|  Chrome/Edge MV3 Side Panel -> maple-tool / maple-result ---------> Extension Bridge (:47823)     |
|  Maple Android (ON HOLD) ----> [Opt-in LAN/Tunnel] ---------------> /api/v1/mobile/* (:47823)     |
+---------------------------------------------------------------------------------------------------+
                                                 |
                                                 v
+---------------------------------------------------------------------------------------------------+
|                       UNIFIED LOCAL SUPERVISOR (unified-local-supervisor.cjs)                     |
|   Owns process lifecycle, runtime-registry.json, supervisor-control.token (:47824), Tunnel proc  |
+---------------------------------------------------------------------------------------------------+
                                                 |
                                                 v
+---------------------------------------------------------------------------------------------------+
|                       MAPLE HUB PROCESS (hub-server.cjs + gateway-runtime.cjs)                    |
|  - Hub HTTP Server (:47821/mcp, :47821/health)       - Control API (:47823, /api/v1/* + dist/)    |
|  - Remote OAuth Gateway (:47822, PKCE + RFC 8707)    - TaskEngine, AgentLoop, MapleCodingAgent    |
|  - AuthzEngine + PolicyStore + GrantStore + HubTokenStore + AuditLogger + ReceiptStore            |
+---------------------------------------------------------------------------------------------------+
         |                              |                                |
         v                              v                                v
+--------------------+    +-----------------------------+    +--------------------------------------+
| child/server.cjs   |    | UnifiedToolHub (53 static   |    | Specialist & Execution Bridges       |
| (18 base stdio     |    | + orchestrator + plugins)  |    | - NOCA Desktop HTTPS (:18000)        |
| tools; subprocess) |    | Coding/Git, Terminal, Media,|    | - NOCA Browser HTTPS (:8001)         |
+--------------------+    | Personal Workspace, Skills, |    | - Freefall WS (:8765, fallback+grant)|
                          | Workflows, Devices, F8      |    | - Legacy WinApp / Playwright / DC    |
                          +-----------------------------+    +--------------------------------------+
```

### Verified Port & Listener Inventory

| Port | Component | Module | Protocol & Auth | Binding |
|---|---|---|---|---|
| `47821` | Single Maple Hub MCP | `src/hub-server.cjs` + `src/hub-http.cjs` | HTTP Streamable MCP (`/mcp`, `/health`), per-client `Bearer maple_hub_*` | `127.0.0.1` |
| `47822` | Remote OAuth 2.1 Gateway | `src/remote-oauth-gateway.cjs` | HTTP OAuth 2.1 + PKCE S256 + RFC 8707 + `/mcp` reverse proxy | `127.0.0.1` |
| `47823` | Owner Control API | `src/control-api.cjs` + `src/control-routes/*.cjs` | HTTP REST + SSE (`/api/v1/*`), bootstrap `mctl_*` -> `HttpOnly` cookie + `X-Maple-Csrf` | `127.0.0.1` |
| `47824` | Supervisor Lifecycle Server | `src/supervisor-control-server.cjs` | HTTP (`/lifecycle/*`), 256-bit `supervisor-control.token` + `X-Maple-Lifecycle: 1` | `127.0.0.1` |
| `5173` | Control Center & My Maple UI | `packages/maple-control-center` (Vite) | HTTP SPA + `/api/v1` proxy (`:47823`) + `/supervisor` proxy (`:47824`) | `127.0.0.1` |
| `3006` | Optional MCP Proxy | `packages/maple-gateway/scripts/start-mcp-superassistant-proxy.ps1` + `src/stdio-http-proxy.cjs` | Local stdio-to-Hub proxy endpoint for MCP SuperAssistant | `127.0.0.1` |
| `18000` | NOCA Desktop Controller | `src/adapters/noca-desktop-bridge.cjs` -> `packages/maple-noca-desktop` | Loopback HTTPS (CA-verified `cert.pem`), `Bearer <token.txt>` | `127.0.0.1` |
| `8001` | NOCA Browser Controller | `src/adapters/noca-browser-bridge.cjs` -> `packages/maple-noca-browser` | Loopback HTTPS (CA-verified `cert.pem`), `Bearer <token.txt>` | `127.0.0.1` |
| `8765` | Freefall Desktop Bridge | `src/adapters/freefall-bridge.cjs` | Loopback WebSocket (`/v1/session`, `/v1/freefall-probe` close `1008`) | `127.0.0.1` |

---

## 2. Core Data Flows Across Transports

### 2.1 Standalone Stdio (`src/server.cjs`)
- Local stdio MCP clients communicate via newline-delimited JSON-RPC over stdin/stdout with `src/server.cjs` -> `createGatewayRuntime()`.
- `gateway-runtime.cjs` spawns `src/child/server.cjs` (18 base tools) over private stdio pipes (65,536-byte line cap, 15s default timeout) and merges runtime tools (`maple_dev_*`, `maple_project_*`, `maple_host_job`, `maple_managed_process`, `maple_browser`, `maple_desktop`, `maple_dc_*`, `maple_media_*`, optional `maple_terminal`).
- Every `tools/call` first evaluates `authzEngine.evaluateCentralPolicy()` before dispatch.

### 2.2 Streamable HTTP Hub (`hub-http.cjs` on `:47821`)
1. **Transport & DNS-Rebinding Guard:** Validates `Host` and `Origin` against strict loopback rules (`isValidLoopbackHost`, `isValidLoopbackOrigin`).
2. **Per-Client Authentication:** `tokenStore.authenticateHeader()` verifies `Bearer maple_hub_*` via SHA-256 + `crypto.timingSafeEqual` and resolves `clientId` + `generation` from `hub-clients.json`.
3. **Session Binding:** `initialize` negotiates MCP protocol version (`2024-11-05` through `2026-07-28`), creates a client-bound `Mcp-Session-Id` (max 64 sessions, 30m idle TTL), and evicts sessions automatically if the client is revoked.
4. **Request Context Isolation:** `gateway-runtime.cjs` binds the verified principal (`derivePrincipal`) into `AsyncLocalStorage` (`requestIdentityStore`) for the duration of `handleMessage()`. Client-supplied identity claims are ignored.
5. **Catalog Filtering & Authorization:** `tools/list` filters the 50+1 catalog via `getHttpToolExposure({ httpDevWritesEnabled })` (`20` read-only tools by default, `30` with `--enable-http-dev-writes`), appends `maple_agent_task` (if bridged), and merges `UnifiedToolHub` tools (`30` static read-only + `maple_agent_list` + `10` `HTTP_GRANTABLE_UNIFIED_WRITE_TOOLS` when `httpDevWritesEnabled=true` + federated plugins), yielding **52** HTTP tools by default and **72** with `httpDevWritesEnabled=true` (plus plugins).
6. **Execution & Audit:** `handleHttpToolCall()` runs `authzEngine.authorizeCanonical()` -> `admitCanonicalAndExecute()`, enforcing `policy-store.json`, `grants.json`, or Windows local consent dialogs (`local-rank-approval.cjs` / `ranked-exact-approval.cjs`), and logs fail-closed pre-execution audit records.

### 2.3 Remote OAuth 2.1 + Cloudflare Tunnel (`remote-oauth-gateway.cjs` on `:47822`)
1. Serves RFC 9728 Protected Resource Metadata (`/.well-known/oauth-protected-resource`) and RFC 8414 Authorization Server Metadata (`/.well-known/oauth-authorization-server`).
2. Registers remote AI clients via RFC 7591 DCR (`/register`) restricted to `ALLOWED_REMOTE_REDIRECT_HOSTS`.
3. Enforces PKCE `S256` and RFC 8707 `resource` indicators on `/oauth/authorize`, requiring explicit owner consent (via Windows TopMost dialog `requestOAuthLinkApproval()` or Control Center pending-OAuth banner) to bind the remote OAuth app to a specific local Maple `clientId`.
4. Exchanges codes at `/oauth/token` and proxies `/mcp` requests upstream to `127.0.0.1:47821/mcp` using the bound Maple client's internal Bearer credential resolved by `oauth-maple-credentials.cjs`.
5. `syncRevocationState()` polls for client revocation or generation changes and revokes OAuth token families + active sessions automatically.

### 2.4 Control API & Built-in Coding/Personal Agent (`control-api.cjs` on `:47823`)
1. **Owner Auth:** On startup, `hub-server.cjs` writes a single-run `mctl_*` bootstrap token to `%LOCALAPPDATA%\Maple\maple-control-bootstrap.token` (atomic, owner-only NTFS ACL). The UI exchanges it at `/api/v1/auth/session` for an `HttpOnly; SameSite=Strict` session cookie (`maple_ctl_sid`) and an in-memory `X-Maple-Csrf` header token.
2. **Route Modularization:** `control-api.cjs` handles auth/SSE/grants/clients/policy/runtime and delegates domain routes to 9 handlers under `src/control-routes/`: `adapters-and-clients-routes`, `ai-agent-routes`, `config-routes`, `connectivity-routes`, `ecosystem-routes`, `mcp-outbound-routes`, `phase6-routes`, `roadmap-routes`, and `workspace-routes`.
3. **Agent & UnifiedToolHub Path:** `/api/v1/agent/*` drives `MapleCodingAgent` (`gemini-4-hydrogen` via `@google/genai` or local Ollama/LM Studio via `ProviderRouter`). Rank 0–1 reads execute immediately through `UnifiedToolHub`; Rank 2+ mutations pause with an inline `pendingApproval` card until resolved by the owner, recording an Action Receipt in `receipt-store.cjs`.
4. **Embedded Dev Mode:** When `vite dev` runs standalone without the Hub, `vite.config.ts` loads `dev-embedded-gateway.cjs` on `:47823` using `%TEMP%\maple-dev-gateway-state`.

### 2.5 MV3 Browser Extension Bridge (`packages/maple-browser-extension` + `extension-bridge.cjs`)
1. Owner generates a 5-minute single-use pairing code (`MPL-XXXXXX-XXXXXX`) in Control Center (`control-center-pair.js` or manual entry).
2. Side Panel exchanges the code with `extension-bridge.cjs` (pinned to `chrome-extension://...` origin) for a `mext_...` session token stored as SHA-256 in `extension-bridge/bridge.json`.
3. `content-script.js` + `site-adapters.js` extract ```` ```maple-tool ```` fenced JSON blocks from supported web AI chats (DeepSeek, Gemini Web, Google AI Studio, ChatGPT Web, Claude Web).
4. Rank 0–1 reads run only if explicitly approved or `autoRunReadOnly` is enabled (defaults to `false`); Rank 2+ calls always require owner click-approval in the Side Panel, returning a sanitized ```` ```maple-result ```` block.

### 2.6 Supervisor Lifecycle Control Plane (`unified-local-supervisor.cjs` + `:47824`)
- The supervisor outlives the Hub so the owner can stop, start, restart, or full-restart the Gateway (`:47821–47823`) even while the Control API is stopped.
- `supervisor-control-server.cjs` binds `127.0.0.1:47824` with a per-run 256-bit `supervisor-control.token`.
- The Control Center UI calls `/supervisor/lifecycle/*` on `:5173`; Vite's `lifecycle-proxy.cjs` middleware injects the Bearer token server-side so browser JS never handles it. Mutating lifecycle calls require `X-Maple-Lifecycle: 1` and `{"confirm":true}` (except `start`).

### 2.7 Desktop & Browser Execution Bridges
- **NOCA Desktop (`noca-desktop-bridge.cjs` -> `:18000`):** Auto-spawns `packages/maple-noca-desktop` over loopback HTTPS (`cert.pem`/`key.pem` + `token.txt`). Captures `stateId`-bound screenshots/UIA trees (`maple_noca_windows`, `maple_noca_screenshot`, `maple_noca_snapshot`) and executes state-bound SendInput/UIA actions (`maple_noca_act`: `click`, `move`, `drag`, `scroll`, `type`, `key`, `hotkey`) with `idempotency_key`, `expect`, `deadline_ms`, and `verifyAfter`.
- **NOCA Browser (`noca-browser-bridge.cjs` -> `:8001`):** Auto-spawns `packages/maple-noca-browser` (`browser-use` + Playwright Chromium/Chrome/Edge) over loopback HTTPS. Enforces `http(s)` / `about:blank` URL validation (`validateBrowserUrl`) and session/tab management (`maple_noca_browser_*`).
- **Freefall WS (`freefall-bridge.cjs` -> `ws://127.0.0.1:8765`):** Connects to `freefall-windows.exe` over RFC 6455 loopback WebSocket; used for `maple_freefall_open_app` and fallback UIA inspection/control. Also owns the in-memory Rank 3 `controlGrant` that `hub-server.cjs` wires into both `nocaController` and `nocaBrowserController`.
- **Legacy Desktop/Browser/DC:** `winapp-desktop-backend.cjs` + `desktop-session.cjs` (`maple_desktop`), `maple-browser-tool.cjs` + `existing-browser-boundary.cjs` (`maple_browser`), and `dc-native-bridge.cjs` (`maple_dc_*`). See [Bridges & Tools](BRIDGES_AND_TOOLS.md) for the complete comparison and known redundancies.

---

## 3. Permission Ranks, Grant Isolation & Lock Hierarchy

1. **Rank 0 / Rank 1 (Observe / Low Risk):** Read-only discovery, status, workspace/repo reads, and bounded checks (`git_diff_check`, `node_syntax`). Auto-allowed after client authentication, path/origin validation, and `policy-store.json` evaluation.
2. **Rank 2 (Controlled / Develop):** Scoped edits (`maple_dev_replace_text`, `maple_dev_create_file`), recipe-pinned tests (`maple_dev_check`, `maple_host_job`), `git.stage`, `git.commit`, `git.push_review` (`review/*` only), and workspace/media mutations. Over HTTP MCP, requires `--enable-http-dev-writes` plus an active per-client grant in `grants.json` (or per-action owner approval).
3. **Rank 3 (Critical / Desktop & Arbitrary Execution):** `maple_noca_act`, `maple_noca_browser_navigate`, `maple_noca_browser_act`, `maple_freefall_act`, `maple_freefall_open_app`, `maple_host_command run`, `maple_terminal`, and signed-in browser DOM writes. **Never** stored as persistent grants in `grants.json`; gated by explicit per-call consent or the short-lived (1–30 min) in-memory Rank 3 `controlGrant` + permanent password-manager/shell denylists.
4. **Deadlock-Free File Lock Ordering (`src/file-lock.cjs`):** Cross-process locks strictly follow `LOCK_RANK`: `SUPERVISOR (0) -> ADMISSION (1) -> GRANT_STORE (2) -> OAUTH_STORE (3) -> POLICY_STORE (4) -> PROVIDER_STORE (5) -> TASK_STORE (6) -> RUNTIME_REGISTRY (7) -> CONFIG_STORE (8) -> MEMORY_STORE (9) -> RECEIPT_STORE (10) -> CATALOG_STORE (11) -> PLUGINS_STORE (12) -> EXTENSION_BRIDGE (13) -> WORKSPACE_STORE (14) -> WORKFLOW_STORE (15) -> DEVICE_REGISTRY (16) -> CAPABILITY_PACKAGES (17) -> AGENT_SESSIONS (18)`. `authz-engine.cjs` revalidates client generation, global epoch, policy version, and canonical target digest inside `ADMISSION` before persisting any grant.

---

## 4. Historical Baseline (November–December 2026)

The initial SemanticDesktopBridge (SDB) prototype architecture from November–December 2026 (prior to the Unified Supervisor, Hub HTTP, Remote OAuth, NOCA bridges, and UnifiedToolHub) is preserved below for traceability. For all current development, use Sections 1–3 above.

<details>
<summary>Historical SDB & 4 December 2026 architecture baseline (archived reference)</summary>

- **4 December 2026 Framing:** Established Maple as a local-first execution shell separating reasoning clients from shared local execution domains (Workspace, Terminal/process, Managed browser, Existing browser, Desktop/Windows WinApp/UIA, Task engine), with `maple-task-budget.cjs` (60s info / 90s browser / 120s Windows) and SQLite/JSON durable task & memory contracts.
- **5 November 2026 Prototype:** Desktop Commander Remote -> local Maple scripts (`tools/maple-mcp/server.cjs` 8 bounded stdio tools, `scripts/observe-ui.ps1`, `scripts/inspect-ui.ps1`) and planned Playwright + Firefox WebExtension browser worker (`MAPLE_INTERACTION_MEMORY_CACHE_FEASIBILITY_20261106.md`). Superseded in `packages/maple-gateway` by the self-contained Hub, Control API, NOCA, and UnifiedToolHub architecture.

</details>
