# Maple Packages & Repository Map

> **Authoritative Inventory · Branch `main` (`48cc2b0`) · 2026-12-30**
> This document maps every package under `packages/` plus supporting top-level directories (`scripts/`, `tests/`, `tools/`), verified directly against source files in `E:\Projects\SemanticDesktopBridge-main`.

---

## 1. Repository & Workspace Overview

- **Root Manifest:** `package.json` (`maple` v`0.3.1`, `"engines": { "node": ">=22" }`, `workspaces: ["packages/*"]`, root dependency `@google/genai: ^3.10.0`).
- **One-Click Windows Launcher:** `Maple.cmd` -> `node packages/maple-gateway/scripts/start-maple.cjs`.
- **UI Design Tokens:** `DESIGN.md` (shared palette, typography, spacing across Control Center and Landing).
- **CI Workflows:** `.github/workflows/verify.yml` (repo verification), `.github/workflows/deploy-landing.yml` (builds `packages/maple-landing` and deploys to GitHub Pages).
- **Lockfiles Note:** Root contains `bun.lock`, while `packages/maple-control-center`, `packages/maple-landing`, and `tools/browser` use `package-lock.json`.

| Package / Directory | Stack & Role | Dependencies | Primary Entry Points | Status |
|---|---|---|---|---|
| `packages/maple-gateway` | Node >= 22 CommonJS MCP Hub, Control API, OAuth Proxy, Supervisor, CLI, Agents, Adapters | **0 `dependencies`, 0 `devDependencies`** (uses root `@google/genai` dynamically in `maple-coding-agent.cjs`) | `src/server.cjs`, `src/hub-server.cjs`, `src/gateway-runtime.cjs`, `src/control-api.cjs`, `scripts/unified-local-supervisor.cjs` | Active |
| `packages/maple-control-center` | React 19 + TypeScript + Vite 6 Control Center & My Maple UI (`127.0.0.1:5173`) | `react`, `react-dom`, `motion`; dev: `typescript`, `vite`, `@vitejs/plugin-react` | `src/main.tsx`, `src/App.tsx`, `src/navigation.ts`, `src/api.ts`, `src/supervisorApi.ts` | Active |
| `packages/maple-noca-desktop` | Python FastAPI HTTPS loopback Windows Desktop controller (`127.0.0.1:18000`) | `fastapi`, `starlette`, `pydantic`, `uvicorn`, `pyautogui`, `Pillow`, `comtypes`, `rfc8785`, `google-re2` | `computer_controller/run_server.py`, `computer_controller/main.py`, `service_transport.py` | Active |
| `packages/maple-noca-browser` | Python FastAPI HTTPS loopback Chromium/CDP browser controller (`127.0.0.1:8001`) | `fastapi`, `starlette`, `pydantic`, `uvicorn`, `httpx`, `browser-use`, `playwright`, `Pillow`, `beautifulsoup4`, `lxml`, `websockets` | `run_server.py`, `browser_controller/main.py`, `service_transport.py`, `http_auth/` | Active |
| `packages/maple-browser-extension` | Chrome/Edge MV3 Side Panel extension (`Maple Web AI Bridge` v1.1.0) | None (vanilla JS) | `manifest.json`, `src/background.js`, `src/sidepanel.js`, `src/content-script.js`, `src/site-adapters.js`, `src/control-center-pair.js` | Active |
| `packages/maple-landing` | React 19 + Vite 6 + Three.js + Remotion marketing site | `react`, `react-dom`, `motion`, `lenis`, `three`, `remotion`, `@remotion/player` | `src/main.tsx`, `src/App.tsx`, `src/webgl/MapleScene.ts`, `src/remotion/MapleProductFilm.tsx` | Active |
| `packages/maple-android` | React Native + Expo SDK 52 + TypeScript mobile companion | `expo`, `react-native`, `expo-secure-store`, `@react-native-async-storage/async-storage` | `App.tsx`, `src/screens/{Today,Ask,Activity,Devices}Screen.tsx`, `src/services/{mapleMobileApi,offlineCache}.ts` | **ON HOLD** |
| `scripts/` | 55 `.cjs`/`.ps1` legacy SDB/Maple diagnostic, fixture, and test scripts | None | `maple-safe-entry.cjs`, `maple-cli.ps1`, `observe-ui.ps1`, `inspect-ui.ps1` | Maintenance / Legacy |
| `tests/` | PowerShell broker model & inert UI/worker fixtures | None | `broker-state-model.ps1`, `tests/fixtures/*` | Test Fixtures |
| `tools/maple-mcp/` | Early v0.1 read-only MCP stdio prototype | None | `server.cjs`, `client.cjs`, `lib/*.cjs`, `test/*.test.cjs` | Legacy Prototype |
| `tools/browser/` | Isolated Playwright dev installation | `playwright: 1.64.1` (devDependency) | `package.json`, `package-lock.json` | Test Tooling |

---

## 2. `packages/maple-gateway`

> **Non-Negotiable Invariant:** `packages/maple-gateway/package.json` MUST remain at **0 `dependencies` and 0 `devDependencies`** (`"engines": { "node": ">=22" }`). Only Node.js built-in modules (`node:http`, `node:https`, `node:crypto`, `node:fs`, `node:child_process`, `node:zlib`, `node:async_hooks`, etc.) are permitted inside gateway modules, with one dynamic exception: `modules/ai-agent/maple-coding-agent.cjs` dynamically requires `@google/genai` from the workspace root when `GEMINI_API_KEY` is configured.

### 2.1 Binaries & NPM Scripts (`packages/maple-gateway/package.json`)

- **Bins:** `maple` (`scripts/maple-cli.cjs`), `maple-gateway` (`src/server.cjs`), `maple-auth` (`scripts/auth-cli.cjs`).
- **Scripts:**
  - `npm --prefix packages/maple-gateway start` -> `node ./src/server.cjs` (standalone stdio entrypoint)
  - `npm --prefix packages/maple-gateway run test` -> `node --test --test-concurrency=2 ./test/*.test.cjs`
  - `npm --prefix packages/maple-gateway run test:serial` -> `node --test --test-concurrency=1 ./test/*.test.cjs` (69 test files + `src/durable-job-command.test.cjs`)
  - `npm --prefix packages/maple-gateway run doctor:local` -> `node ./scripts/doctor-local.cjs` (read-only preflight)
  - `npm --prefix packages/maple-gateway run setup:noca` -> `node ./scripts/setup-noca.cjs` (creates NOCA Python `.venv`s)
  - `npm --prefix packages/maple-gateway run qualify` -> `node ./scripts/qualify-release.cjs`
  - `npm --prefix packages/maple-gateway run stage` -> `node ./scripts/stage-release.cjs`

### 2.2 Core Runtime, Transport & Security (`src/`)

| File | Responsibility & Key Symbols |
|---|---|
| `src/server.cjs` | Standalone stdio MCP entrypoint; delegates to `createGatewayRuntime()`. |
| `src/hub-server.cjs` | Main Hub process & owner CLI (`--provision`, `--reactivate`, `--revoke`, `--list-clients`, `--list-grants`, `--revoke-grant`, `--revoke-all-global`); composes Hub HTTP (`:47821`), Remote OAuth (`:47822`), Control API (`:47823`), NOCA/Freefall controllers, `UnifiedToolHub`, `AgentOrchestrator`, `TaskEngine`, `AgentLoop`, and `MapleCodingAgent`. |
| `src/gateway-runtime.cjs` | `createGatewayRuntime()`, `classifyHttpTier()`, `checkHttpPhase1Policy()`; owns `child/server.cjs` subprocess, `AsyncLocalStorage` (`requestIdentityStore`), 50+1 base/project/runtime tools, HTTP filtering (`filterHttpToolCatalog`), and `UnifiedToolHub` MCP integration (`HTTP_GRANTABLE_UNIFIED_WRITE_TOOLS`). |
| `src/hub-http.cjs` | `createHubHttpServer()`, `isValidLoopbackHost()`, `isValidLoopbackOrigin()`, `negotiateProtocolVersion()`; Streamable HTTP `/mcp` and `/health` (`2024-11-05`..`2026-07-28`), Bearer auth, session eviction on client revocation. |
| `src/stdio-http-proxy.cjs` | `createStdioHttpProxy()`, `validateLoopbackUrl()`, `loadToken()`; stdio-to-Hub HTTP bridge for stdio-only clients (Claude Desktop, MCP SuperAssistant `:3006`). |
| `src/remote-oauth-gateway.cjs` | `createRemoteOAuthGateway()`, `requestOAuthLinkApproval()`; OAuth 2.1 + PKCE S256 + RFC 8707 + DCR `/register` + `/oauth/authorize` + `/oauth/token` + `/mcp` reverse proxy (`:47822`). |
| `src/oauth-discovery.cjs`, `src/oauth-validation.cjs`, `src/oauth-store.cjs`, `src/oauth-session-manager.cjs`, `src/oauth-maple-credentials.cjs` | OAuth PRM/ASM discovery metadata, strict redirect-host & PKCE validation, lock-protected OAuth client/token store (`oauth-store.json`), session tracking, and per-identity Maple Bearer token resolution. |
| `src/control-api.cjs` | `createControlApiServer()`; loopback Control Center API (`:47823`), bootstrap token + `HttpOnly; SameSite=Strict` cookie + `X-Maple-Csrf`, grants/clients/policy/runtime endpoints, and static `dist/` serving. |
| `src/dev-embedded-gateway.cjs` | `ensureEmbeddedDevGateway()`; boots an in-process Control API on `:47823` using `%TEMP%\maple-dev-gateway-state` when Vite dev runs without an external Supervisor/Hub. |
| `src/supervisor-control-server.cjs`, `src/lifecycle-proxy.cjs`, `src/runtime-registry.cjs` | Supervisor lifecycle HTTP server (`:47824`), Vite `/supervisor/lifecycle/*` proxy middleware (injects `supervisor-control.token` server-side), and `runtime-registry.json` PID/role tracking. |
| `src/authz-catalog.cjs` | `RISK_RANK`, `DEFAULT_REGISTERED_TOOL_NAMES` (50), `OPTIONAL_TOOL_NAMES` (`maple_terminal`), `OWNER_GRANTABLE_CAPABILITIES`, `normalizeToolCall()`, `getHttpToolExposure()`, `computeTestRecipeHash()`. |
| `src/authz-engine.cjs`, `src/authz-profiles.cjs`, `src/authorization-contract.cjs` | `createAuthzEngine()` (`authorize`, `authorizeCanonical`, `admitCanonicalAndExecute`, `evaluateCentralPolicy`), named capability profiles, canonical decision envelopes. |
| `src/policy-store.cjs`, `src/policy-evaluator.cjs` | `createPolicyStore()` (`maple.policy/1`: features, folder rules, blocked resources, autonomy profiles) and `evaluatePolicy()`. |
| `src/grant-store.cjs`, `src/hub-tokens.cjs`, `src/file-lock.cjs`, `src/volume-policy.cjs` | Epoch-bound locked grant store (`grants.json`), SHA-256 per-client Bearer tokens (`hub-clients.json`) + `icacls.exe` ACL helpers (`applyOwnerOnlyAcl`, `verifyOwnerOnlyAcl`), ranked file lock hierarchy (`LOCK_RANK`), symlink/UNC/protected-path guards. |
| `src/audit-log.cjs`, `src/receipt-store.cjs`, `src/memory-store.cjs` | Fail-closed authz/OAuth/revocation audit logger, Action Receipts (`receipt-store.cjs`), and preferences/skills store (`memory-store.cjs`). |
| `src/provider-credential-store.cjs`, `src/ai-provider-adapters.cjs`, `src/ai-provider-contract.cjs`, `src/provider-router.cjs`, `src/tunnel-credential-store.cjs` | DPAPI + AES-256-GCM provider credential vault (`ai-providers.json` + `provider-master.dpapi`), `scrubSecrets()`, live OpenAI/Gemini/Anthropic/Ollama/LM Studio adapters & failover router, DPAPI tunnel key store (`control-plane-tunnel.dpapi`). |
| `src/task-store.cjs`, `src/task-engine.cjs`, `src/agent-loop.cjs`, `src/agent-mcp-bridge.cjs`, `src/agent-protocol.cjs` | Durable `tsk_*` TaskEngine + AgentLoop + `maple_agent_task` MCP bridge. |
| `src/local-rank-approval.cjs`, `src/ranked-exact-approval.cjs`, `src/local-owner-approval.cjs`, `src/extended-owner-approval.cjs`, `src/full-preview-approval.cjs`, `src/one-use-task-approval.cjs` | TopMost Windows Forms owner consent dialogs (`powershell.exe -Sta -EncodedCommand`) and approval wrappers. |
| `src/operations.cjs`, `src/discovery.cjs`, `src/project-selection.cjs`, `src/project-routing.cjs`, `src/dev-rank-dispatcher.cjs`, `src/dev-range-read.cjs`, `src/git-stage-scope.cjs`, `src/bounded-edit-test.cjs`, `src/native-folder-picker.cjs`, `src/test-target-discovery.cjs` | Scoped repository discovery, selection, `maple_dev_*` / `maple_project_*` operations, byte/line-ranged reads, CAS text edits, and Rank 2 broker dispatch. |
| `src/durable-job-*.cjs`, `src/parallel-job-scheduler.cjs`, `src/deferred-job-queue.cjs`, `src/managed-processes.cjs`, `src/reviewed-service-*.cjs`, `src/rank3-project-service.cjs` | Durable `maple_host_job` scheduler, cooperative scheduling, and `maple_managed_process` background service manager. |
| `src/desktop-session.cjs`, `src/desktop-rank-approval.cjs`, `src/winapp-desktop-backend.cjs` | Legacy WinApp/UIA selected-window session (`maple_desktop`), checkbox group Rank 3 broker, pinned `winapp.exe` + C# helper. |
| `src/existing-browser-boundary.cjs`, `src/existing-browser-channel.cjs`, `src/existing-browser-pairing-ui.cjs`, `src/public-browser-rank.cjs` | Legacy Playwright (`maple_browser`) and signed-in existing-browser pairing channel. |
| `src/dc-native-bridge.cjs` | `createMapleDcBridge()` (`maple_dc_status`, `maple_dc_submit`, `maple_dc_poll`); SHA-256-pinned read-only sidecar under `%LOCALAPPDATA%\Maple\third-party\local-desktop-commander`. |
| `src/adapter-registry.cjs`, `src/qualification-runner.cjs` | Execution adapter health manifest & qualification gate runner (note: `media-playback` and `creative-apps` remain marked `deferred` here despite implemented media/FFmpeg/CapCut adapters). |

### 2.3 Control Routes, Child Server, Adapters, Media & Modules

- **`src/control-routes/` (9 route modules mounted by `control-api.cjs`):**
  - `adapters-and-clients-routes.cjs` (`/api/v1/adapters`, `/api/v1/clients/*`)
  - `ai-agent-routes.cjs` (`/api/v1/tools/catalog`, `/api/v1/tools/execute`, `/api/v1/agent/*`)
  - `config-routes.cjs` (`/api/v1/config/*`, tunnel credential status/set/clear)
  - `connectivity-routes.cjs` (`/api/v1/connectivity/settings`, `/api/v1/devices/*`, `/api/v1/approvals/*`, `/api/v1/mobile/*`)
  - `ecosystem-routes.cjs` (`/api/v1/ecosystem/*` — Skillful catalog, plugins, specialist agents, extension bridge pairing/execute)
  - `mcp-outbound-routes.cjs` (`/api/v1/mcp/servers/*` — outbound MCP server management)
  - `phase6-routes.cjs` (`/api/v1/packages/*`, `/api/v1/evolution/*` — F8 capability packages & guarded voice/visual contracts)
  - `roadmap-routes.cjs` (`/api/v1/freefall/*`, `/api/v1/noca/*`, `/api/v1/noca-browser/*`, `/api/v1/receipts`, `/api/v1/memory/*`, `/api/v1/tasks/*`)
  - `workspace-routes.cjs` (`/api/v1/workspace/*`, `/api/v1/workflows/*` — My Maple & scheduled workflows)
- **`src/adapters/` (6 execution adapters):**
  - `noca-desktop-bridge.cjs` (`createNocaDesktopController` -> `:18000`)
  - `noca-browser-bridge.cjs` (`createNocaBrowserController`, `validateBrowserUrl`, `findBrowserExecutable` -> `:8001`)
  - `freefall-bridge.cjs` (`createFreefallBridge`, `createFreefallController`, shared Rank 3 `controlGrant`, `BLOCKED_PASSWORD_APPS`, `BLOCKED_INTERACTIVE_APPS` -> `ws://127.0.0.1:8765`)
  - `windows-media-keys.cjs` (`sendWindowsMediaKey`, `MEDIA_ACTIONS`)
  - `ffmpeg-adapter.cjs` (`probeMedia`, `runFfmpegOperation`)
  - `capcut-draft-reader.cjs` (`listCapCutDrafts`)
- **`src/child/` & `src/child/lib/`:**
  - `child/server.cjs` registers **18** base tools (`maple_status`, `maple_repo_status`, `maple_browser_fixture`, `maple_browser_public_read`, `maple_windows_diagnostic`, `maple_owned_process`, `maple_demo_workflow`, `maple_host_command`, `maple_host_output`, `maple_command_permissions`, `maple_host_read_file`, `maple_task_read_grant`, `maple_media_status`, `maple_playwright_preflight`, `maple_visual_fixture`, `maple_read_project_file`, `maple_foreground_app_status`, `maple_window_inspect`).
  - `child/lib/` contains 17 helper modules; **7** (`browser-fixture.cjs`, `media-status.cjs`, `operations.cjs`, `project-preflight.cjs`, `visual-fixture.cjs`, `windows-foreground.cjs`, `windows-inspect.cjs`) are duplicates of `tools/maple-mcp/lib/`.
- **`src/media/`:** `mcp-media-bridge.cjs` (`maple_media_review_catalog`, `maple_media_review_frames`), `mcp-audio-context.cjs` (`maple_media_audio_context`), `media-review.cjs`.
- **`src/modules/`:**
  - `ai-agent/`: `unified-tool-hub.cjs` (`createUnifiedToolHub` — 53 `STATIC_TOOLS`), `maple-coding-agent.cjs` (`createMapleCodingAgent` — `GEMINI_MODEL = 'gemini-4-hydrogen'` + local Ollama/LM Studio fallback), `smart-edit.cjs` (`applySmartEdit`, `findClosestBlock`), `document-reader.cjs` (`isSupportedDocumentPath`, `readDocumentFile` for `.docx`/`.xlsx`/`.pdf`), `search-sessions.cjs` (`createSearchSessionManager` via `rg` + Node fallback).
  - `agents/`: `agent-orchestrator.cjs` (`createAgentOrchestrator` — 5 tools), `terminal-agent.cjs` (`createTerminalAgent` — workspace-confined commands & `interactProcess` REPL), `browser-agent.cjs` (`createBrowserAgent`), `desktop-agent.cjs` (`createDesktopAgent`).
  - `extension-bridge/`: `extension-bridge.cjs` (`createExtensionBridge` — `MPL-...` pairing, `mext_...` sessions, `extractToolBlocks`, `formatResultBlock`).
  - `skillful/`: `catalog-store.cjs`, `hybrid-search.cjs`, `plugins-hub.cjs`, `skillful-mcp-tools.cjs`.
  - `workspace/`: `personal-workspace.cjs`, `workflow-scheduler.cjs`.
  - `connectivity/`: `device-registry.cjs` (pairing codes, `mdev_...` hashed tokens, approval queue).
  - `f8/`: `capability-packages.cjs`, `evolution-capabilities.cjs`.
- **`src/scripts/`:** 25 runtime helper scripts (22 unique + 3 duplicated from root `scripts/`: `maple-browser-operations.cjs`, `maple-git-status.cjs`, `maple-owned-browser-fixture.cjs`).
- **`packages/maple-gateway/scripts/`:** `unified-local-supervisor.cjs`, `start-maple.cjs`, `maple-cli.cjs`, `auth-cli.cjs`, `tunnel-credential-cli.cjs`, `doctor-local.cjs`, `setup-noca.cjs`, `setup-client.cjs`, `qualify-release.cjs`, `stage-release.cjs`, `freefall-bridge-cli.cjs`, `start-maple-local.ps1`, `start-mcp-superassistant-proxy.ps1`, `switch-gateway.ps1`, `select-repository-folder.ps1`, `mcp-superassistant.config.json`, `lib/maple-cli-client.cjs`.

---

## 3. `packages/maple-control-center`

- **Stack:** React 19 + TypeScript 5.7 + Vite 6 + `motion` (`127.0.0.1:5173`).
- **Surfaces & Navigation (`src/App.tsx`, `src/navigation.ts`):**
  - Dual-surface architecture: **`my-maple`** (default personal productivity workspace, `MyMapleWorkspace.tsx` + `localWorkspaceStore.ts` offline fallback) and **`control-center`** (authenticated owner settings & cockpit).
  - **5-Tab Control Center IA (`PRIMARY_NAV_ITEMS`):**
    1. `home` (`HomeView.tsx`) — Tunnel status, `FreefallBridgePanel` / `NocaDesktopPanel` / `DesktopControlGrantPanel`, active access, recent receipts.
    2. `connect` (`ConnectView.tsx`) — `McpView.tsx`, `ChatGptTunnelPanel.tsx`, `BrowserExtensionPanel.tsx`, `PluginsHubPanel.tsx`, `DevicesConnectivityPanel.tsx`, AI providers (`ProvidersView.tsx` reused or integrated).
    3. `permissions` (`PermissionsView.tsx`) — Active Rank 2/3 grants, policy rules, `ActivityView.tsx` / audit ledger.
    4. `agent` (`AgentView.tsx`) — Coding & Personal AI workbench + `GitDiffPanel.tsx`.
    5. `system` (`SystemView.tsx`) — `LifecycleControls.tsx` (supervisor `:47824` via `/supervisor` proxy), `ScheduledWorkflowsPanel.tsx`, `SkillfulCatalogPanel.tsx`, `F8CapabilitiesPanel.tsx`.
- **API Clients & Dev Bridge:**
  - `src/api.ts`: Cookie + `X-Maple-Csrf` client for `/api/v1/*`.
  - `src/supervisorApi.ts`: Client for `/supervisor/lifecycle/*` (`X-Maple-Lifecycle: 1`, `{"confirm":true}`).
  - `vite.config.ts`: Strict loopback server, CSP headers, `/api/v1` proxy -> `:47823`, plus Vite `configureServer` plugins mounting `lifecycle-proxy.cjs` and `dev-embedded-gateway.cjs`.
- **Build & Tests:**
  - `npm --prefix packages/maple-control-center test` (4 `.test.mts` files via `node --test`: `grantPresentation`, `lifecycleNotices`, `mcpPresentation`, `navigation`)
  - `npm --prefix packages/maple-control-center run lint` (`tsc --noEmit`)
  - `npm --prefix packages/maple-control-center run build` (`tsc --noEmit && vite build` -> `dist/`)

---

## 4. `packages/maple-noca-desktop`

- **Stack:** Python (>= 3.12) + FastAPI + Uvicorn + Pydantic + `pyautogui` + `Pillow` + `comtypes` + `rfc8785` + `google-re2`.
- **Runtime:** Loopback HTTPS only (`127.0.0.1:18000`), spawned on demand by `packages/maple-gateway/src/adapters/noca-desktop-bridge.cjs`.
- **Module Map:**
  - Entrypoints: `computer_controller/run_server.py`, `computer_controller/main.py`, `computer_controller/launcher.py`.
  - Transport & Env Guards: `service_transport.py` (`uvicorn_tls_kwargs` enforcing `NOCA_SERVICE_TLS_CERT_FILE` & `NOCA_SERVICE_TLS_KEY_FILE`), `service_child_env.py`.
  - API Layer (`computer_controller/api/`): `auth.py` (`bearer_admission` reading `NOCA_SERVICE_AUTH_TOKEN_FILE`, `NOCA_SERVICE_AUTH_PUBLIC_DOCS=false`), `health_routes.py` (`/health/live`, `/health/ready`), `read_routes.py` (`/accessibility/windows`, `/accessibility/roots`, `/accessibility/snapshot`, `/accessibility/search|expand|inspect|read-text`, `/screenshot/`, `/artifacts/{id}`), `action_routes.py` (`/actions`, `/accessibility/action`, `/mouse/{click,moveTo,drag,scroll}`, `/keyboard/{type,keyPress,hotkey,keyDownUp}`), `diagnostic_routes.py`.
  - Core & Services: `contracts/` (strict Pydantic schemas, error codes, outcomes), `core/` (lifespan, physical input, identity authority, idempotency), `platforms/` (Windows UIA & visual backends), `services/` (coordinator, semantic worker, visual capture/preflight, successor state tracking).
- **Local State:** `%LOCALAPPDATA%\Maple\noca\` (`cert.pem`, `key.pem`, `token.txt`).

---

## 5. `packages/maple-noca-browser`

- **Stack:** Python (>= 3.12) + FastAPI + Uvicorn + `browser-use` (`0.9.1` on Windows/macOS) + `playwright==1.64.1` + `Pillow` + `beautifulsoup4` + `lxml` + `websockets`.
- **Runtime:** Loopback HTTPS only (`127.0.0.1:8001`), spawned on demand by `packages/maple-gateway/src/adapters/noca-browser-bridge.cjs`.
- **Module Map:**
  - Entrypoints: `run_server.py`, `browser_controller/main.py` (sets `WindowsProactorEventLoopPolicy`).
  - Transport & Auth: `service_transport.py`, `service_child_env.py`, `http_auth/` (`middleware.py` `require_service_auth` reading `NOCA_SERVICE_AUTH_TOKEN_FILE`, `openapi.py`).
  - API Routes (`browser_controller/api/`):
    - `session_routes.py`: `POST /session/initiate`, `POST /session/cleanup`, `GET /session/list`, `GET /session/count`
    - `navigation_routes.py`: `POST /navigation/go_to_url`, `go_back`, `refresh`, `scroll_to_text`, `create_new_tab`, `switch_tab`, `close_tab`
    - `interaction_routes.py`: `POST /interaction/click_element`, `input_text`, `scroll`, `get_dropdown_options`, `select_dropdown_option`, `copy_element_text`, `paste_text`, `GET/DELETE /interaction/clipboard/{session_id}`
    - `state_routes.py`: `POST /state/get_current_state`, `get_page_content`, etc.
    - `download_routes.py`: download tracking routes
  - Core & Services: `browser_controller/core/` (`config.py`, `lifespan.py`), `browser_controller/services/browser_controller.py` (`BrowserUseUtil`), `browser_controller/models/schemas.py`.
- **Local State:** `%LOCALAPPDATA%\Maple\noca-browser\` (`cert.pem`, `key.pem`, `token.txt`, `profile/`, `downloads/`).

---

## 6. `packages/maple-browser-extension`

- **Stack:** Chrome/Edge Manifest V3 vanilla JS extension (`Maple Web AI Bridge` v1.1.0, 0 dependencies).
- **Files:**
  - `manifest.json`: Permissions `sidePanel`, `storage`, `activeTab`, `tabs`; host permissions restricted to `http://127.0.0.1/*`, `http://localhost/*`, and 6 web AI domains (`chat.deepseek.com`, `gemini.google.com`, `aistudio.google.com`, `chatgpt.com`, `chat.openai.com`, `claude.ai`).
  - `src/background.js`: Side panel click behavior + `MAPLE_TOOL_BLOCKS_DETECTED` message relay.
  - `src/control-center-pair.js`: Content script on `127.0.0.1:5173` / `localhost:5173` enabling one-click Control Center pairing.
  - `src/site-adapters.js`: DOM selectors for DeepSeek, Gemini Web, Google AI Studio, ChatGPT Web, Claude Web, and generic fallback (strictly `textContent` / native input values, never `innerHTML`).
  - `src/content-script.js`: Watches assistant output for fenced ```` ```maple-tool ```` blocks and inserts approved ```` ```maple-result ```` responses.
  - `src/sidepanel.js`, `sidepanel.html`, `sidepanel.css`: Pairing UI (`MPL-...` code exchange), Skill/Subagent context prompt injector, tool approval queue (`ownerApproved` required for Rank >= 2).

---

## 7. `packages/maple-landing`

- **Stack:** React 19 + TypeScript 5.7 + Vite 6 + `motion` + `lenis` + `three` + `remotion` + `@remotion/player`.
- **Entry Points:** `src/main.tsx`, `src/App.tsx`, `src/webgl/MapleScene.ts`, `src/remotion/MapleProductFilm.tsx`, `src/components/{InteractiveHeroStage,HorizontalShowcase,ShieldLab,SceneBeats,MagneticCursor,SmoothScroll,WebGLCanvas,HeroInteractiveDemo,CursorLitHeadline}.tsx`, `src/lib/tactileSound.ts`.
- **Build & Deploy:** `npm --prefix packages/maple-landing run build` -> `dist/`. Deployed via `.github/workflows/deploy-landing.yml` on changes to `packages/maple-landing/**` on `main`.

---

## 8. `packages/maple-android` (**ON HOLD**)

> **Project Boundary Notice:** `packages/maple-android` is currently **ON HOLD**. Do not expand scope into Android builds, native Gradle/EAS setup, or new mobile features unless explicitly directed by the owner.

- **Stack:** React Native `0.76.5` + Expo `~52.0.0` + TypeScript `^5.7.2`.
- **Screens (`src/screens/`):**
  1. `TodayScreen.tsx` — Offline-capable personal tasks/habits/daily summary synced via `/api/v1/mobile/today` & `/api/v1/mobile/today/sync`.
  2. `AskScreen.tsx` — Dispatches specialist agent actions (`/api/v1/mobile/ask`) or interactive coding/personal agent chat (`/api/v1/mobile/agent/*`), queuing mutations as pending approvals.
  3. `ActivityScreen.tsx` — Displays pending approval cards (`Approve` / `Deny` via `/api/v1/mobile/approvals/:id/resolve`) and recent Action Receipts (`/api/v1/mobile/activity`).
  4. `DevicesScreen.tsx` — Pairs with the Windows Control API via 5-minute single-use code (`/api/v1/mobile/pair`) and checks device/connectivity status (`/api/v1/mobile/device`).
- **Services & Security Model (`src/services/`):**
  - `mapleMobileApi.ts`: REST client normalizing `http(s)` host URLs and attaching `Authorization: Bearer mdev_...`.
  - `offlineCache.ts`: Stores `StoredPairingConfig` and `MobileWorkspaceSnapshot` in `AsyncStorage`, and stores the raw `mdev_...` device token in Android Keystore via `expo-secure-store`.
  - **Windows Host Boundary (`packages/maple-gateway/src/control-routes/connectivity-routes.cjs` & `modules/connectivity/device-registry.cjs`):** Device tokens are stored as SHA-256 hashes, remote mobile connectivity is disabled by default until explicitly enabled, and revoking a device in Control Center returns `401` immediately.
- **Current Gaps / Hold Status:** `node_modules` are not installed in the monorepo checkout by default; live Expo Android runs were historical owner-hardware checks and mobile UI/API evolution is paused.

---

## 9. Supporting Directories (`scripts/`, `tests/`, `tools/`)

- **`scripts/` (55 files):** Historical Nov–Dec 2026 SDB/Maple PowerShell and Node CLI/diagnostic/test scripts (`maple-safe-entry.cjs`, `maple-cli.ps1`, `observe-ui.ps1`, `inspect-ui.ps1`, `use-maple-tools.ps1`, `test-maple-*.cjs|ps1`). Three scripts (`maple-browser-operations.cjs`, `maple-git-status.cjs`, `maple-owned-browser-fixture.cjs`) are duplicated inside `packages/maple-gateway/src/scripts/`.
- **`tests/`:** `broker-state-model.ps1` plus `tests/fixtures/` (`maple-boundary-demo-checkbox.ps1`, `observation-worker.ps1`, `p4-inert-wpf-window.ps1`, `p4-owned-restart-worker.cjs`, `p4-slow-wpf-provider.ps1`, `semantic-window.ps1`, `semantic-wpf-window.ps1`).
- **`tools/maple-mcp/`:** Early v0.1 read-only MCP prototype (`server.cjs`, `client.cjs`, 7 `lib/*.cjs` modules — all 7 duplicated in `packages/maple-gateway/src/child/lib/` — and 10 `test/*.test.cjs` files).
- **`tools/browser/`:** Isolated Playwright `1.64.1` devDependency package used by browser fixture tests.

---

## 10. Local Runtime & State Directory (`%LOCALAPPDATA%\Maple\`)

All runtime secrets, tokens, certificates, grants, and persistent stores reside outside the Git repository under `%LOCALAPPDATA%\Maple\` (overrideable in tests via env vars or CLI flags):

| Path under `%LOCALAPPDATA%\Maple\` | Owner Module | Contents |
|---|---|---|
| `hub-clients.json` | `hub-tokens.cjs` | Provisioned MCP client IDs, generations, and SHA-256 Bearer token hashes |
| `grants.json` | `grant-store.cjs` | Epoch-bound Rank 2 per-client repository/test grants |
| `policy-store.json` | `policy-store.cjs` | Central feature toggles, folder rules, blocked resources (`maple.policy/1`) |
| `oauth-store.json` | `oauth-store.cjs` | Registered OAuth 2.1 clients, token families, Maple client bindings |
| `ai-providers.json` + `provider-master.dpapi` | `provider-credential-store.cjs` | AES-256-GCM encrypted AI provider keys + DPAPI-protected 256-bit master key |
| `control-plane-tunnel.dpapi` | `tunnel-credential-store.cjs` | DPAPI-protected optional remote tunnel secret |
| `maple-control-bootstrap.token` | `hub-server.cjs` / `control-api.cjs` | Per-run owner bootstrap token (`mctl_...`, unlinked on clean shutdown) |
| `bridge/handover-unified/` | `unified-local-supervisor.cjs` | `runtime-registry.json`, `supervisor-control.token`, `supervisor.lock`, lifecycle audit logs |
| `noca/` & `noca-browser/` | `noca-desktop-bridge.cjs` / `noca-browser-bridge.cjs` | Auto-generated loopback `cert.pem`, `key.pem`, `token.txt`, browser profile/downloads |
| `agent-sessions/`, `extension-bridge/`, `owned-jobs-v1/`, `managed-processes-v1/` | Modules & job schedulers | Coding agent sessions, paired MV3 extension sessions, durable job/service state |
