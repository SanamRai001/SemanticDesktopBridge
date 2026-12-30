# AGENTS.md — Maple AI Coding Agent Entry Point

> **Repo:** `E:\Projects\SemanticDesktopBridge-main` (`maple` v`0.3.1` · branch `main`)
> **What Maple Is:** A local-first Windows AI execution shell, authorization broker, and personal workspace (`My Maple` + `Control Center`) connecting external AIs (ChatGPT, Claude, Gemini, DeepSeek, local Ollama/LM Studio) to scoped repo/Git, terminal, browser, desktop, media, and personal tools under Rank 0–4 policy enforcement and Action Receipts.

---

## 1. Non-Negotiable Constraints

1. **Zero-Dependency Gateway:** `packages/maple-gateway/package.json` MUST keep **0 `dependencies` and 0 `devDependencies`**. Use Node `>=22` built-in modules (`node:*`) only (only `src/modules/ai-agent/maple-coding-agent.cjs` dynamically loads root `@google/genai` when configured).
2. **Loopback-Only Listeners:** Every local server MUST bind to `127.0.0.1` only (`hub-http.cjs`, `remote-oauth-gateway.cjs`, `control-api.cjs`, `supervisor-control-server.cjs`, Vite UI, NOCA services, Freefall WS) with strict `Host`/`Origin` validation and zero wildcard CORS.
3. **Secret & Domain Hygiene:** NEVER read, print, log, or commit `.env`, `*.token`, `*.pem`, `*.key`, `*.dpapi`, `.venv/`, `hub-clients.json`, `oauth-store.json`, `ai-providers.json`, or personal tunnel domains (always use `<your-tunnel-domain>` in docs/examples). Use `scrubSecrets()` on logs and responses.
4. **Windows PowerShell 5.1 Shell Syntax:** Use `;` (not `&&` or `||`) and PowerShell cmdlets when running commands. Keep `E:\Projects\SemanticDesktopBridge-main` distinct from any other checkout (never touch `E:\Projects\SemanticDesktopBridge-consolidation-20261204`).
5. **Scope Boundaries:** `packages/maple-android` is **ON HOLD**—document boundaries only; do not expand scope into Android dev or run `npm install` there. Offline test/build passes never prove live Windows UIA, Cloudflare Tunnel, or hardware behavior.

---

## 2. Repository & Package Layout

| Path | Stack & Role | Key Entry Points |
|---|---|---|
| `packages/maple-gateway` | Node `>=22` CommonJS MCP Hub, Control API, OAuth 2.1, Supervisor, CLI, Agents, Adapters (**0 deps**) | `src/server.cjs`, `src/hub-server.cjs`, `src/gateway-runtime.cjs`, `src/control-api.cjs`, `scripts/unified-local-supervisor.cjs`, `scripts/start-maple.cjs`, `scripts/maple-cli.cjs` |
| `packages/maple-control-center` | React 19 + TypeScript + Vite 6 **My Maple** + **5-tab Control Center** | `src/main.tsx`, `src/App.tsx`, `src/navigation.ts`, `src/api.ts`, `src/supervisorApi.ts` |
| `packages/maple-noca-desktop` | Python `>=3.12` FastAPI HTTPS loopback Windows Desktop controller | `computer_controller/run_server.py`, `computer_controller/main.py`, `service_transport.py` |
| `packages/maple-noca-browser` | Python `>=3.12` FastAPI HTTPS loopback Chromium/CDP (`browser-use`) controller | `run_server.py`, `browser_controller/main.py`, `service_transport.py`, `http_auth/` |
| `packages/maple-browser-extension` | Chrome/Edge MV3 Side Panel (`Maple Web AI Bridge` v1.1.0, 0 deps) | `manifest.json`, `src/background.js`, `src/sidepanel.js`, `src/content-script.js`, `src/site-adapters.js` |
| `packages/maple-landing` | React 19 + Vite 6 + Three.js + Remotion marketing site (GH Pages) | `src/main.tsx`, `src/App.tsx`, `src/webgl/MapleScene.ts`, `src/remotion/MapleProductFilm.tsx` |
| `packages/maple-android` | React Native + Expo SDK 52 mobile companion (**ON HOLD**, no local `node_modules`) | `App.tsx`, `src/screens/{Today,Ask,Activity,Devices}Screen.tsx`, `src/services/{mapleMobileApi,offlineCache}.ts` |
| `scripts/`, `tests/`, `tools/` | 55 legacy/diagnostic/fixture scripts (`scripts/`), PS fixtures (`tests/`), v0.1 prototype (`tools/maple-mcp/`), Playwright (`tools/browser/`) | `Maple.cmd`, `scripts/maple-safe-entry.cjs`, `tools/maple-mcp/server.cjs` |

Runtime secrets, certificates, tokens, grants, and logs live outside the repo under `%LOCALAPPDATA%\Maple\` (e.g., `hub-clients.json`, `grants.json`, `policy-store.json`, `oauth-store.json`, `ai-providers.json` + `provider-master.dpapi`, `control-plane-tunnel.dpapi`, `maple-control-bootstrap.token`, `noca/`, `noca-browser/`, `bridge/handover-unified/`).

---

## 3. Runtime Ports (`unified-local-supervisor.cjs`)

| Port | Service | Protocol & Auth | Source |
|---|---|---|---|
| `47821` | **Maple Hub MCP** | Streamable HTTP (`/mcp`, `/health`), per-client `Bearer maple_hub_*` | `src/hub-server.cjs`, `src/hub-http.cjs` |
| `47822` | **Remote OAuth 2.1 Gateway** | HTTP OAuth 2.1 + PKCE S256 + RFC 8707 + `/mcp` proxy | `src/remote-oauth-gateway.cjs` |
| `47823` | **Owner Control API** | HTTP REST + SSE (`/api/v1/*`), bootstrap `mctl_*` -> `POST /api/v1/auth/session` -> `HttpOnly` cookie + `X-Maple-Csrf` | `src/control-api.cjs`, `src/control-routes/*.cjs` |
| `47824` | **Supervisor Lifecycle API** | HTTP (`/lifecycle/*`), `supervisor-control.token` + `X-Maple-Lifecycle: 1` | `src/supervisor-control-server.cjs` |
| `5173` | **Control Center & My Maple UI** | Vite SPA + `/api/v1` proxy (`:47823`) + `/supervisor` proxy (`:47824`) | `packages/maple-control-center/vite.config.ts` |
| `3006` | **Optional MCP Proxy** | Stdio-to-Hub HTTP proxy (`stdio-http-proxy.cjs`) for MCP SuperAssistant | `packages/maple-gateway/scripts/start-mcp-superassistant-proxy.ps1` |
| `18000` | **NOCA Desktop Controller** | Loopback HTTPS (CA `cert.pem` + `Bearer <token.txt>`) | `src/adapters/noca-desktop-bridge.cjs` |
| `8001` | **NOCA Browser Controller** | Loopback HTTPS (CA `cert.pem` + `Bearer <token.txt>`) | `src/adapters/noca-browser-bridge.cjs` |
| `8765` | **Freefall Desktop Bridge** | Loopback WebSocket (`/v1/session`; `/v1/freefall-probe` closes `1008`) | `src/adapters/freefall-bridge.cjs` |

---

## 4. Auth, Policy Ranks & Execution Flows

- **Ranks 0–4:** Rank `0`/`1` reads auto-run after auth & `PolicyStore` (`policy-store.cjs`) checks; Rank `2` scoped writes/tests use client/repo/recipe grants (`grant-store.cjs`, `rank-wide-broker.cjs`) + `--enable-http-dev-writes` over HTTP; Rank `3` desktop/browser/arbitrary execution NEVER persists in `grants.json` (uses exact local consent or 1–30 min in-memory `controlGrant` with permanent `BLOCKED_PASSWORD_APPS` & `BLOCKED_INTERACTIVE_APPS` denylists); Rank `4` / unknown fails closed.
- **Identity & Lock Ordering:** HTTP requests bind verified `clientId` + `generation` via `AsyncLocalStorage` (`requestIdentityStore` in `gateway-runtime.cjs`). Cross-process file locks (`src/file-lock.cjs`) strictly follow `ADMISSION (1) -> GRANT_STORE (2) -> OAUTH_STORE (3) -> POLICY_STORE (4) -> PROVIDER_STORE (5)`.
- **9 Control API Route Modules (`src/control-routes/`):** `adapters-and-clients-routes`, `ai-agent-routes`, `config-routes`, `connectivity-routes`, `ecosystem-routes`, `mcp-outbound-routes`, `phase6-routes`, `roadmap-routes`, `workspace-routes`.
- **Standalone Vite Dev:** `npm run dev` mounts `dev-embedded-gateway.cjs` on `:47823` using `%TEMP%\maple-dev-gateway-state` and `lifecycle-proxy.cjs` on `/supervisor`.

---

## 5. Key Tool Counts & Codebase Gotchas

- **Verified Tool Counts (do not repeat stale numbers from old copy):**
  - `src/child/server.cjs`: **18** base tools.
  - `src/authz-catalog.cjs`: **50** `DEFAULT_REGISTERED_TOOL_NAMES` (+ optional `maple_terminal` + Hub `maple_agent_task`). HTTP filtering exposes **20** base tools (`httpDevWritesEnabled=false`) or **30** (`httpDevWritesEnabled=true`).
  - `src/modules/ai-agent/unified-tool-hub.cjs`: **53** `STATIC_TOOLS` (**30** read-only `riskRank < 2` [23 R0 + 7 R1] + **23** write/control [16 R2 + 7 R3]), plus **5** `AgentOrchestrator` tools + dynamic Skillful/MCP plugin tools.
  - **HTTP `/mcp` `tools/list`** (`gateway-runtime.cjs`): **52** tools when `httpDevWritesEnabled=false` (`20` base + `1` `maple_agent_task` + `30` unified read-only + `1` `maple_agent_list`), or **72** tools when `httpDevWritesEnabled=true` (`+10` base + `+10` `HTTP_GRANTABLE_UNIFIED_WRITE_TOOLS`). *(Landing `App.tsx` still displays stale `63`; `README.md` says `59`.)*
- **Control Center IA (`navigation.ts`):** **5** tabs (`home`, `connect`, `permissions`, `agent`, `system`) + default `my-maple` workspace (`test/navigation.test.mts` updated and passing `26/26`; `qualification-runner.cjs` synced to `"5-tab"`).
- **Desktop & Browser Bridge Overlaps:**
  - Desktop layers: **NOCA Desktop** (`:18000`, primary SendInput+UIA+hotkeys+`stateId`) -> **Freefall** (`:8765`, `maple_freefall_open_app` + fallback, no modifier hotkeys) -> **Legacy WinApp** (`maple_desktop`) -> **`desktop-agent.cjs`** (fixed: routes cleanly to `maple_noca_*` / strict `maple_desktop` schema without unregistered `maple_desktop_observe`).
  - Browser layers: **NOCA Browser** (`:8001`, primary `browser-use`/CDP, `http(s)`-only) -> **Isolated Playwright** (`maple_browser`) -> **Paired Existing Browser** (`existing_*`) -> **`browser-agent.cjs`** (fixed: routes cleanly to NOCA Browser, strict `maple_browser` schema, and contract-tracked mode) + **MV3 Extension** (`extension-bridge.cjs`).
  - **Neutral Rank 3 Grant Module:** `src/rank3-control-grant.cjs` owns `createRank3ControlGrant` (`grantControl` / `checkControlGrant` / `checkMediaControlGrant`), shared by NOCA Desktop, NOCA Browser, Media Control, and Freefall.
- **Resolved Stabilization Items (S1–S5):**
  - `src/adapter-registry.cjs` and `src/qualification-runner.cjs` now honestly report shipped `media-playback` and `creative-apps` adapters (not `deferred`), `"5-tab"` Control Center, and fail-closed `coreTestResults` checks in `qualify-release.cjs`.
  - `maple-coding-agent.cjs` resolves Gemini model via explicit override -> `MAPLE_GEMINI_MODEL` -> `config-store.cjs` -> default.
  - `packages/maple-noca-browser/browser_controller/main.py` removed `/test` and `/test-browser` debug routes; `packages/maple-noca-desktop/computer_controller/core/runtime.py` defaults logs to `%LOCALAPPDATA%\Maple\noca\logs\`.
  - Removed the 3 verbatim-duplicated root `scripts/` files (`maple-browser-operations.cjs`, `maple-git-status.cjs`, `maple-owned-browser-fixture.cjs`) and updated callers to `packages/maple-gateway/src/scripts/`.
  - `packages/maple-browser-extension/src/sidepanel.js` replaced stale `maple_desktop_list` with `maple_desktop_status`, `maple_desktop_inspect`, `maple_noca_status`, `maple_noca_windows`, and `maple_freefall_status`.
  - **Remaining Known Items:** `src/adapters/ffmpeg-adapter.cjs` (`maple_media_ffmpeg`, Rank 2) is omitted from `HTTP_GRANTABLE_UNIFIED_WRITE_TOOLS` (Control Center / Coding Agent only); native DC parity modules (`smart-edit.cjs`, `document-reader.cjs`, `search-sessions.cjs`, `terminal-agent.cjs`) coexist with legacy read-only `src/dc-native-bridge.cjs`; all 7 `tools/maple-mcp/lib/*.cjs` files remain diverged from `src/child/lib/`.

---

## 6. Essential Commands (Windows PowerShell 5.1)

```powershell
Set-Location E:\Projects\SemanticDesktopBridge-main

# Run local stack (loopback-only, HTTP dev writes enabled)
node .\packages\maple-gateway\scripts\unified-local-supervisor.cjs --no-tunnel --enable-http-dev-writes

# Read-only preflight, smoke test, and qualification scorecard
npm --prefix packages\maple-gateway run doctor:local; npm --prefix packages\maple-gateway run smoke; npm --prefix packages\maple-gateway run qualify

# Gateway tests (NOTE: stop running Maple services first or 8 test files hit EADDRINUSE on :47822/:47824/:18000/:8001)
npm --prefix packages\maple-gateway run test:serial; node --test .\packages\maple-gateway\src\durable-job-command.test.cjs

# Control Center & Landing checks
npm --prefix packages\maple-control-center test; npm --prefix packages\maple-control-center run lint; npm --prefix packages\maple-control-center run build; npm --prefix packages\maple-landing run build

# Browser extension & non-mutating Python AST syntax checks (never create __pycache__ inside packages/)
Get-ChildItem .\packages\maple-browser-extension\src\*.js | ForEach-Object { node --check $_.FullName }
python -B -c "import ast, pathlib; [ast.parse(p.read_text('utf-8')) for d in ('packages/maple-noca-desktop','packages/maple-noca-browser') for p in pathlib.Path(d).rglob('*.py') if '.venv' not in p.parts]"
```

---

## 7. Documentation Index (`docs/`)

| Document | Purpose |
|---|---|
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | System topology, port matrix, transport data flows, Rank 0–4 boundaries, lock hierarchy |
| [`docs/PACKAGES.md`](docs/PACKAGES.md) | File-by-file map of all 7 packages (`maple-android` noted ON HOLD), `scripts/`, `tests/`, `tools/` |
| [`docs/BRIDGES_AND_TOOLS.md`](docs/BRIDGES_AND_TOOLS.md) | Desktop/browser/media/DC bridges, known overlaps, and complete 18/50/53/52-72 tool catalog |
| [`docs/PROTOCOL.md`](docs/PROTOCOL.md) | MCP Streamable HTTP (`2024-11-05`..`2026-07-28`), Control API, OAuth 2.1, Lifecycle, NOCA, Freefall WS, Extension |
| [`docs/PERMISSION_MODEL.md`](docs/PERMISSION_MODEL.md) | Rank 0–4 policy evaluation, dual Rank 2 grant stores, HTTP filtering, Rank 3 grants, lock ordering |
| [`docs/SECURITY.md`](docs/SECURITY.md) | Loopback/DNS-rebinding guards, NTFS ACLs, DPAPI stores, `scrubSecrets()`, denylists, honest gaps |
| [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) | Complete dev setup, NOCA venvs, supervisor flags, full offline test/lint/build/syntax command runbook |
| [`docs/CURRENT_STATUS.md`](docs/CURRENT_STATUS.md) | Reconciled status (`48cc2b0`), verified baseline test/check results, and remaining live checks |
| [`docs/PROJECT_STATE.md`](docs/PROJECT_STATE.md) | At-a-glance snapshot pointing to `CURRENT_STATUS.md` and `ROADMAP.md` |
| [`docs/MAPLE_FEATURE_MAP.md`](docs/MAPLE_FEATURE_MAP.md) | Feature matrix separating implementation status vs verification status |
| [`docs/CODEBASE_AUDIT_REPORT.md`](docs/CODEBASE_AUDIT_REPORT.md) | Full audit report: defects, redundancies, `maple-android` boundary, cleanup, P0–P2 plan, test baseline |
| [`docs/ROADMAP.md`](docs/ROADMAP.md) | Shipped foundations, prioritized stabilization/repair plan, deferred/on-hold boundaries |
| [`docs/DECISIONS.md`](docs/DECISIONS.md) | Architecture Decision Records (`ADR-069`–`ADR-075` current + historical `ADR-001`–`ADR-068`) |
| [`docs/PRODUCT_VISION.md`](docs/PRODUCT_VISION.md) | Core product identity, boundaries, and security principles |
| [`docs/LAUNCH_KIT.md`](docs/LAUNCH_KIT.md) | Public release checklist, release notes, and launch copy |
