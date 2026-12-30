# Maple — Current Status (Single Source of Truth)

> **Last reconciled:** 2026-12-30 (post-stabilization S1–S5)
> **Target Checkout / Branch:** `E:\Projects\SemanticDesktopBridge-main` · `main`
> **Roadmap:** [`docs/ROADMAP.md`](./ROADMAP.md) · **Audit Report:** [`docs/CODEBASE_AUDIT_REPORT.md`](./CODEBASE_AUDIT_REPORT.md)
> Historical milestone logs, dated proposals, and superseded catalogs are preserved in [`docs/archive/`](./archive/).

> [!NOTE]
> **Stabilization S1–S5 Verified (2026-12-30):** Decoupled Rank 3 grants into `src/rank3-control-grant.cjs`; fixed `desktop-agent.cjs` & `browser-agent.cjs` dispatch; isolated loopback ports across 8 gateway test files; fixed all 7 intrinsic gateway test/script failures, `durable-job-command.test.cjs` (**6/6 PASS**), and Control Center `navigation.test.mts` (**26/26 PASS**); updated `adapter-registry.cjs`, `qualification-runner.cjs` (`"5-tab"`, honest media/creative adapters, fail-closed `coreTestResults`), `sidepanel.js`, `maple-coding-agent.cjs` (`MAPLE_GEMINI_MODEL`), `README.md` (`52` / `72` HTTP tools), `maple-landing` (`52` / `72` HTTP tools), removed `/test` & `/test-browser` from `maple-noca-browser`, relocated `maple-noca-desktop` logs to `%LOCALAPPDATA%\Maple\noca\logs\`, and removed the 3 duplicate root `scripts/*.cjs` files. Targeted verification passed **61/61** (`task-8798`), **129/130** (`task-8807`; `noca-verify-after.test.cjs:551` requires interactive unlocked foreground focus for the Edge kiosk window), **26/26** Control Center tests, **6/6** `durable-job-command.test.cjs`, and both Vite builds (`maple-control-center` `518` modules, `maple-landing` `452` modules).

---

## 1. Active Runtime & Ports

Orchestrated by `node packages/maple-gateway/scripts/unified-local-supervisor.cjs` (or `Maple.cmd` / `start-maple.cjs`). Every local listener binds exclusively to `127.0.0.1`:

| Service | Default Address | Purpose & Auth |
|---|---|---|
| **Maple Hub (MCP)** | `http://127.0.0.1:47821/mcp` (`/health`) | Loopback-only Streamable HTTP MCP Hub (`v0.3.1`), per-client `Bearer maple_hub_*`, Rank 0–4 policy & `AsyncLocalStorage` principal isolation |
| **Remote OAuth 2.1 Gateway** | `http://127.0.0.1:47822` | OAuth 2.1 + PKCE S256 + RFC 8707 proxy behind user-managed HTTPS tunnel (`https://<your-tunnel-domain>`) |
| **Owner Control API** | `http://127.0.0.1:47823/api/v1/*` | Loopback REST + SSE API (`mctl_*` bootstrap -> `HttpOnly` cookie + `X-Maple-Csrf`) |
| **Supervisor Lifecycle API** | `http://127.0.0.1:47824/lifecycle/*` | Token-protected supervisor lifecycle endpoints (`supervisor-control.token` + `X-Maple-Lifecycle: 1`) |
| **Control Center & My Maple UI** | `http://127.0.0.1:5173` | React 19 + Vite SPA (`My Maple` default workspace + **5-tab Control Center**) |
| **MCP SuperAssistant Proxy** | `http://127.0.0.1:3006/mcp` | Optional Streamable HTTP proxy bridged to live Hub via `stdio-http-proxy.cjs` |
| **NOCA Desktop Controller** | `https://127.0.0.1:18000` | Python FastAPI Windows desktop automation (`packages/maple-noca-desktop`, CA `cert.pem` + Bearer `token.txt`, spawned on demand) |
| **NOCA Browser Controller** | `https://127.0.0.1:8001` | Python FastAPI Chromium/CDP automation (`packages/maple-noca-browser`, `browser-use` + Playwright, CA `cert.pem` + Bearer `token.txt`) |
| **Freefall Desktop Bridge** | `ws://127.0.0.1:8765/v1/session` | Optional Rust `freefall-windows.exe` WS fallback + app-launch + shared in-memory Rank 3 `controlGrant` |

---

## 2. Product Surface & Capabilities at `48cc2b0`

- **Dual-Surface UI (`packages/maple-control-center`):**
  - **My Maple (Default Home):** Single-page personal productivity workspace (`MyMapleWorkspace.tsx`, offline fallback in `localWorkspaceStore.ts`, `7` `maple_personal_*` tools).
  - **Control Center (5 Primary Tabs in `src/navigation.ts`):**
    1. **Home (`home`):** Tunnel status, Freefall/NOCA desktop panels, active Rank 3 grant controls, and recent Action Receipts.
    2. **Connect (`connect`):** ChatGPT Tunnel (DPAPI key + Start/Stop), Web AI Bridge (MV3 extension pairing), Outbound MCP Servers, Plugins Hub, AI Providers (`provider-credential-store.cjs`), and Mobile Devices (on hold).
    3. **Permissions (`permissions`):** Guided Grant Wizard, Quick Space batch grants, Folder Guard, Resource Blocklist, and Audit & Receipts ledger.
    4. **Agent (`agent`):** Multi-turn Coding & Personal AI Agent (`maple-coding-agent.cjs` + `UnifiedToolHub`), inline Rank 2–4 `Approve & Run` / `Deny` cards, and `GitDiffPanel`.
    5. **System (`system`):** Supervisor Lifecycle controls (`:47824`), Scheduled Workflows, Skillful Catalog, F8 Capability Packages, and Diagnostics.
- **Verified Tool Counts (`48cc2b0`):**
  - **Gateway Child (`src/child/server.cjs`):** **18** base tools.
  - **Gateway Catalog (`src/authz-catalog.cjs`):** **50** default tools (+ optional `maple_terminal` + Hub `maple_agent_task`). HTTP filtering exposes **20** base tools (`httpDevWritesEnabled=false`) or **30** (`httpDevWritesEnabled=true`).
  - **`UnifiedToolHub` (`STATIC_TOOLS`):** **54** static tools (**30** read-only [23 Rank 0 + 7 Rank 1] + **24** write/control [17 Rank 2 + 7 Rank 3]), plus **5** `AgentOrchestrator` tools (`maple_agent_list` + 4 specialist tools) and dynamic Skillful/MCP plugin tools.
  - **HTTP `/mcp` `tools/list`:** **52** tools when `httpDevWritesEnabled=false` (`20` base + `1` `maple_agent_task` + `30` unified read-only + `1` `maple_agent_list`), and **77** tools when `httpDevWritesEnabled=true` (`+10` base Tier B + `+15` `HTTP_GRANTABLE_UNIFIED_WRITE_TOOLS`, including `maple_media_ffmpeg`, `maple_capcut_edit`, and opt-in `maple_terminal_bg_start/input/stop` gated behind OFF-by-default `allowRemoteTerminal` max 15 min, plus any active federated plugins).
- **Shipped Subsystems:**
  - **NOCA Desktop & Browser (`packages/maple-noca-desktop`, `packages/maple-noca-browser`):** Primary loopback-HTTPS desktop (SendInput + UIA + modifier hotkeys + `stateId`) and browser (`browser-use` + `http(s)` URL guard) controllers.
  - **Native Desktop Commander Parity (`src/modules/`):** `smart-edit.cjs` (EOL-preserving CAS + Bloom/trigram/Levenshtein hint), `document-reader.cjs` (`.docx`/`.xlsx`/`.pdf` with zip-bomb caps), `search-sessions.cjs` (`rg` + Node fallback), and `terminal-agent.cjs` (workspace-confined sessions + `interactProcess`) alongside legacy read-only `dc-native-bridge.cjs`.
  - **Media & Creative Adapters (`src/adapters/`):** `windows-media-keys.cjs` (`maple_media_control`), `ffmpeg-adapter.cjs` (`maple_media_probe`, `maple_media_ffmpeg`), `capcut-draft-reader.cjs` (`maple_capcut_drafts`), and `capcut-draft-editor.cjs` (`maple_capcut_edit`).
  - **MV3 Browser Extension (`packages/maple-browser-extension` v1.1.0):** Fail-closed defaults, cross-tab leak guard, port-`5173` auto-pair, `revoke-self`, and Side Panel Rank 2+ owner approval.
  - **Android Companion (`packages/maple-android`):** Present in repo (`Today`, `Ask`, `Activity`, `Devices` screens + `/api/v1/mobile/*`), currently **ON HOLD**.

---

## 3. Verified Offline Baseline Results (`2026-12-30` · `main` at `48cc2b0`)

Host environment: Windows (`win32`), Node.js `v24.19.0`, Python `3.13.7`. **Offline checks only** (no live external tunnel, Web AI chat, or interactive Windows UIA test was run; note pre-existing local Maple services occupied loopback ports `5173`, `47821`, `47822`, `47823`, `47824`, `18000`, `8001` during the baseline run).

| Area | Check / Command | Exit Code | Duration | Verified Result |
|---|---|---|---|---|
| `maple-gateway` manifest | Dependency count check (`packages/maple-gateway/package.json`) | `0` | — | **PASS** (`0` dependencies, `0` devDependencies) |
| `maple-gateway` (`./test/*.test.cjs`, 69 files) | `npm --prefix packages\maple-gateway run test:serial` | `1` | `1185.6s` | **FAIL** (`384` pass / `55` fail / `0` skip of `439` tests: `48` host `EADDRINUSE` / `port_conflict` across 8 files + `7` intrinsic assertion/contract failures across 5 files) |
| `maple-gateway` (`src/durable-job-command.test.cjs`) | `node --test packages\maple-gateway\src\durable-job-command.test.cjs` | `1` | `6.8s` | **FAIL** (`4` pass / `2` fail / `0` skip of `6` tests) |
| `maple-gateway` offline CLIs | `doctor-local.cjs`, `qualify-release.cjs`, `setup-client.cjs --smoke` | `0`, `0`, `0` | `12.8s` | **PASS** (`doctor:local` READY; `qualify` 6/6 gates PASS; `smoke` 50 tools `ready: true`) |
| `maple-gateway` JS/CJS syntax | `node --check` on `src/`, `scripts/`, `test/` | `0` | `32.3s` | **PASS** (`276` files, `0` failures) |
| `maple-control-center` unit tests | `npm --prefix packages\maple-control-center test` | `1` | `1.0s` | **FAIL** (`25` pass / `1` fail / `0` skip of `26` tests: `navigation.test.mts` still asserts 4 tabs vs actual 5 tabs) |
| `maple-control-center` typecheck & build | `npm --prefix packages\maple-control-center run lint` & `run build` | `0`, `0` | `96.4s` | **PASS** (`tsc --noEmit` 0 errors; `vite build` 518 modules) |
| `maple-landing` typecheck & build | `tsc -p packages\maple-landing\tsconfig.json --noEmit` & `npm --prefix packages\maple-landing run build` | `0`, `0` | `76.0s` | **PASS** (`tsc --noEmit` 0 errors; `vite build` 452 modules) |
| `maple-android` typecheck | `tsc.cmd -p packages\maple-android\tsconfig.json --noEmit` | `2` | `15s` | **BLOCKED / FAIL** (`packages/maple-android/node_modules` not installed; 8 `TS2307` missing module errors) |
| `maple-browser-extension` syntax & manifest | `node --check` on `src/*.js` & JSON parse of `manifest.json` | `0` | `<7s` | **PASS** (`5` JS files `0` failures; `manifest.json` valid) |
| `maple-noca-desktop` Python syntax | Read-only `ast.parse` across `.py` files (excl. `.venv`/`__pycache__`) | `0` | `2.2s` | **PASS** (`107` `.py` files, `0` syntax errors) |
| `maple-noca-browser` Python syntax | Read-only `ast.parse` across `.py` files (excl. `.venv`/`__pycache__`) | `0` | `2.2s` | **PASS** (`24` `.py` files, `0` syntax errors) |
| `tools/maple-mcp` syntax & tests | `npm --prefix tools\maple-mcp run check` & `test` (`10` files) | `0`, `1` | `39.3s` | **FAIL** (`check` PASS; `test` `57` pass / `4` fail / `0` skip of `61` tests) |
| Root `scripts/` & `tests/` syntax | `node --check` (`.cjs`/`.js`) & PS AST `Parser::ParseFile` (`.ps1`) | `0` | `36s` | **PASS** (`38` JS files `0` failures; `29` PS1 files `0` parse errors) |

### Intrinsic Non-Port Test Failures Identified
1. **`packages/maple-gateway/test/` (`7` failures):** `control-api-phase2.test.cjs:448` (page title check), `lifecycle-proxy.test.cjs:126` (6 expected vs 8 actual lifecycle routes), `remote-oauth.test.cjs:981` (`BLOCKED` vs `TRANSPORT_UNAVAILABLE`), `switch-gateway.test.cjs:34` (`unsupported_manifest_schema:maple.gateway-release/2`), `unified-local-startup.test.cjs:116` (`52 !== 21` HTTP tools), `:1228` (`evalViteConfig` `import.meta`), `:1404` (`201` vs `400`).
2. **`packages/maple-gateway/src/durable-job-command.test.cjs` (`2` failures):** line `37` (`TREE_STOP_REQUESTED` falsy), line `47` (`offset_out_of_bounds` vs `invalid_job_request`).
3. **`packages/maple-control-center/test/navigation.test.mts` (`1` failure):** expects `['agent', 'permissions', 'connect', 'system']`; app defines `['home', 'connect', 'permissions', 'agent', 'system']`.
4. **`tools/maple-mcp/test/` (`4` failures):** `browser-fixture.test.cjs:129`, `stdio.test.cjs:25`, `visual-fixture.test.cjs:44,79`.

---

## 4. Remaining Live Owner-Device Checks

1. **DeepSeek Web via MCP SuperAssistant** (`http://127.0.0.1:3006/mcp`) or **MV3 Browser Extension**.
2. **Cloudflare Tunnel + Remote OAuth** (`https://<your-tunnel-domain>/mcp`) end-to-end with ChatGPT / Gemini Web.
3. **Live NOCA Desktop (`:18000`) & NOCA Browser (`:8001`)** end-to-end actions against non-sensitive foreground windows / URLs.
4. **Live FFmpeg / CapCut inspection** (`maple_media_probe`, `maple_media_ffmpeg`, `maple_capcut_drafts`) on local test media.
5. **Android Companion (`packages/maple-android`)** — **on hold** per owner direction.
