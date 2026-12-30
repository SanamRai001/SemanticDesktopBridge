# Maple Codebase Audit Report

> **Target Repository:** `E:\Projects\SemanticDesktopBridge-main` · **Branch:** `main` · **Baseline Commit:** `48cc2b0` (S1–S5 remediation applied 2026-12-30 — see note below)  
> **Audit Date:** 2026-12-30 · **Mode:** Audit baseline followed by S1–S5 stabilization pass  
> **Authoritative Companion Docs:** [`AGENTS.md`](../AGENTS.md) · [`ARCHITECTURE.md`](./ARCHITECTURE.md) · [`PACKAGES.md`](./PACKAGES.md) · [`BRIDGES_AND_TOOLS.md`](./BRIDGES_AND_TOOLS.md) · [`MAPLE_FEATURE_MAP.md`](./MAPLE_FEATURE_MAP.md)

> [!IMPORTANT]
> **Post-Audit Remediation (S1–S5, 2026-12-30):** Resolved S1 (`rank3-control-grant.cjs`, `desktop-agent.cjs`, `browser-agent.cjs`), S2 (isolated loopback test ports across 8 gateway test files + fixed all 7 intrinsic gateway/script failures, `durable-job-command.test.cjs` **6/6 PASS**, and `navigation.test.mts` **26/26 PASS**), S3 (`adapter-registry.cjs`, `qualification-runner.cjs` `"5-tab"` + fail-closed `coreTestResults`, `qualify-release.cjs`), S4 (`sidepanel.js`, `authz-catalog.cjs` `maple_read_project_file`, `README.md` & `maple-landing` `52`/`72` HTTP tools, `maple-coding-agent.cjs` `MAPLE_GEMINI_MODEL`, removed `/test` & `/test-browser` from `maple-noca-browser`), and S5 (deleted 3 verbatim-duplicated root `scripts/*.cjs` files and relocated `maple-noca-desktop` logs to `%LOCALAPPDATA%\Maple\noca\logs\`). Targeted post-fix checks: `0` gateway deps/devDeps, `durable-job-command.test.cjs` `6/6`, Control Center `26/26` + build (`518` modules), Landing build (`452` modules), gateway batch `61/61`, port-isolated/OAuth/startup batch `129/130` (`noca-verify-after.test.cjs:551` requires interactive foreground focus for Edge kiosk). The original `48cc2b0` baseline audit findings remain below for historical traceability.

---

## 1. Executive Summary & Audit Scope

### 1.1 Scope & Non-Modification Guarantees
This audit evaluates the full Maple monorepo at `E:\Projects\SemanticDesktopBridge-main` (`main` at `48cc2b0`) across all **7** workspace packages (`packages/maple-gateway`, `packages/maple-control-center`, `packages/maple-noca-desktop`, `packages/maple-noca-browser`, `packages/maple-browser-extension`, `packages/maple-landing`, and `packages/maple-android`), root `scripts/`, `tests/`, `tools/maple-mcp/`, and `tools/browser/`.

- **Read-only code audit:** Zero source files, manifests, lockfiles, tests, or scripts were modified. `packages/maple-gateway/package.json` remains strictly at **0 `dependencies` and 0 `devDependencies`**.
- **Exclusion zones honored:** `E:\Projects\SemanticDesktopBridge-consolidation-20261204`, `E:\Projects\SemanticDesktopBridge`, `docs/archive/`, and `docs/evidence/` were left untouched; zero secrets, `.env` values, `.pem` keys, bootstrap tokens, or `.venv/` contents were read or recorded.
- **Offline verification scope:** All test, typecheck, build, CLI, and syntax checks were executed offline without probing live tunnels, Windows UIA targets, or physical Android hardware.

### 1.2 Overall Health Verdict
Maple is a **feature-rich, security-conscious local AI execution platform** with strong defensive primitives:
- Loopback-only bindings (`127.0.0.1`), strict Host/Origin validation, SHA-256 per-client Bearer tokens (`hub-tokens.cjs`), epoch-bound Rank 2 grants (`grant-store.cjs`), deadlock-free ranked file locking (`file-lock.cjs`), Windows DPAPI + AES-256-GCM credential protection (`provider-credential-store.cjs`, `tunnel-credential-store.cjs`), and fail-closed Action Receipts (`receipt-store.cjs`).
- High-momentum additions in recent commits: NVIDIA NOCA Desktop (`packages/maple-noca-desktop`, `:18000`) & NOCA Browser (`packages/maple-noca-browser`, `:8001`), native Desktop Commander parity modules (`smart-edit.cjs`, `document-reader.cjs`, `search-sessions.cjs`, `terminal-agent.cjs`), media/creative adapters (`windows-media-keys.cjs`, `ffmpeg-adapter.cjs`, `capcut-draft-reader.cjs`), and the 5-tab Control Center + My Maple workspace.

However, platform reliability and maintainability are currently held back by **four structural issues**:
1. **Multi-generation bridge & tool layering:** Four overlapping desktop control layers, four browser automation layers (plus the MV3 extension), three process/terminal execution paths, and three coding-tool namespaces (`maple_dev_*`, `maple_project_*`, `maple_code_*`) coexist with inconsistent contracts.
2. **Test-suite drift & non-isolated loopback ports:** Running `npm --prefix packages/maple-gateway run test:serial` produced **55 failures out of 439 tests** (`48` caused by host loopback port collisions on `47822`, `47824`, `18000`, `8001`, `5173`, and `7` intrinsic assertion/contract drift failures), alongside failures in `src/durable-job-command.test.cjs` (`2/6`), `maple-control-center` `navigation.test.mts` (`1/26`), and `tools/maple-mcp` (`4/61`).
3. **Stale registries, qualification gates & copy drift:** `adapter-registry.cjs` and `qualification-runner.cjs` still mark `media-playback` and `creative-apps` as `deferred` despite shipped adapters, `qualify-release.cjs` exits `0` (`PASS 6/6`) while unit tests fail, and published tool/tab counts diverge across `README.md` (`59`), `maple-landing` (`63`), `setup-client.cjs` (`50`), `navigation.ts` (`5` tabs), `navigation.test.mts` (`4` tabs), `qualification-runner.cjs` (`6-tab`), and `gateway-runtime.cjs` (`52` / `72` HTTP tools).
4. **Specialist agent & HTTP grant wiring bugs:** `desktop-agent.cjs` dispatches an unregistered tool name (`maple_desktop_observe`), `browser-agent.cjs` sends unsupported `action` values to `maple_browser`, `maple_media_ffmpeg` is omitted from `HTTP_GRANTABLE_UNIFIED_WRITE_TOOLS`, and NOCA controllers borrow Freefall's in-memory Rank 3 `controlGrant`.

---

## 2. Complete Feature Inventory & Status Matrix

Implementation Status and Verification Status are tracked separately so offline unit/build passes are never conflated with live Windows, tunnel, or mobile hardware verification.

| Package / Area | Subsystem / Feature | Implementation Status | Verification Status | Evidence & Notes |
|---|---|---|---|---|
| **`packages/maple-gateway`** | Zero-dep Manifest & Core Hub (`hub-server.cjs`, `hub-http.cjs` `:47821`, `gateway-runtime.cjs`) | `IMPLEMENTED` | `TEST VERIFIED` (with failures) | `0` deps / `0` devDeps confirmed; `node --check` passes (`276` files); `test:serial` fails `55/439` (`48` port-conflict + `7` drift). |
| `packages/maple-gateway` | Remote OAuth 2.1 + PKCE + Tunnel Gateway (`remote-oauth-gateway.cjs` `:47822`, `tunnel-credential-store.cjs`) | `IMPLEMENTED` | `TEST VERIFIED` (local); live tunnel pending | `remote-oauth.test.cjs` has `1` intrinsic failure at `:981` (`BLOCKED` vs `TRANSPORT_UNAVAILABLE`). |
| `packages/maple-gateway` | Control API & Supervisor Lifecycle (`control-api.cjs` `:47823`, `supervisor-control-server.cjs` `:47824`, `lifecycle-proxy.cjs`) | `IMPLEMENTED` | `TEST VERIFIED` (with drift) | `control-api-phase2.test.cjs:448` & `lifecycle-proxy.test.cjs:126` fail due to UI/route updates; `runtime-self-recovery.test.cjs` & `supervisor-lifecycle.test.cjs` hit `:47822` conflicts. |
| `packages/maple-gateway` | Policy, Grants & Authz Engine (`authz-catalog.cjs`, `authz-engine.cjs`, `policy-store.cjs`, `grant-store.cjs`, `rank-wide-broker.cjs`) | `IMPLEMENTED` | `TEST VERIFIED` | Rank 0–4 enforcement, epoch-bound grants, Quick Space grants, protected-branch blocks. |
| `packages/maple-gateway` | Scoped Dev/Git, Smart Edit, Document Reader & Search (`operations.cjs`, `smart-edit.cjs`, `document-reader.cjs`, `search-sessions.cjs`) | `IMPLEMENTED` | `TEST VERIFIED` | Pure-Node `.docx`/`.xlsx`/`.pdf`, `rg` + Node search fallback, EOL-preserving exact edits. |
| `packages/maple-gateway` | Durable Jobs, Managed Processes & ConPTY (`durable-job-command.cjs`, `parallel-job-scheduler.cjs`, `managed-processes.cjs`, `maple-terminal-gateway.cjs`) | `IMPLEMENTED` | `PARTIALLY VERIFIED` | `src/durable-job-command.test.cjs` fails `2/6` assertions (`:37`, `:47`). |
| `packages/maple-gateway` | Built-in Coding & Personal Agent (`maple-coding-agent.cjs`, `UnifiedToolHub`, `ProviderRouter`, `personal-workspace.cjs`, `workflow-scheduler.cjs`) | `IMPLEMENTED` | `TEST VERIFIED` (offline) | Hardcodes `GEMINI_MODEL = 'gemini-4-hydrogen'` + `User-Agent: 'aistudio-build'`. |
| `packages/maple-gateway` | Specialist Agents (`terminal-agent.cjs`, `browser-agent.cjs`, `desktop-agent.cjs`, `agent-orchestrator.cjs`) | `PARTIAL` (`terminal-agent` full; `browser`/`desktop` broken dispatch) | `TEST VERIFIED` (contracts only) | `desktop-agent.cjs` calls non-existent `maple_desktop_observe`; `browser-agent.cjs` mismatches `maple_browser` action enum. |
| `packages/maple-gateway` | NOCA Bridges (`noca-desktop-bridge.cjs`, `noca-browser-bridge.cjs`) & Freefall (`freefall-bridge.cjs` `:8765`) | `IMPLEMENTED` | `PARTIALLY VERIFIED` (`WinError 10048` on live port tests) | NOCA controllers borrow `freefallController.checkControlGrant`. Live Windows UIA/CDP tests require free `:18000`/`:8001` ports. |
| `packages/maple-gateway` | Media & Creative Adapters (`windows-media-keys.cjs`, `ffmpeg-adapter.cjs`, `capcut-draft-reader.cjs`, `src/media/*`) | `IMPLEMENTED` (registry stale) | `TEST VERIFIED` (unit); live FFmpeg/CapCut pending | `maple_media_ffmpeg` omitted from HTTP grantable set; `adapter-registry.cjs` still labels domains `deferred`. |
| `packages/maple-gateway` | Legacy Bridges (`winapp-desktop-backend.cjs`, `maple-browser-tool.cjs`, `existing-browser-boundary.cjs`, `dc-native-bridge.cjs`) | `IMPLEMENTED` (legacy/optional) | `TEST VERIFIED` (offline) | Playwright optional (`tools/browser`); DC bridge pinned to `persistent-v1` read-only home. |
| `packages/maple-gateway` | Ecosystem (`skillful/*`, `extension-bridge.cjs`, `device-registry.cjs`, `outbound-mcp-manager.cjs`, `f8/*`) | `IMPLEMENTED` | `TEST VERIFIED` | Federated `plugin_*` tools omitted from HTTP `tools/list`; `maple-android` pairing backend active. |
| **`packages/maple-control-center`** | My Maple Workspace + 5-Tab Control Center (`Home`, `Connect`, `Permissions`, `Agent`, `System`) on `:5173` | `IMPLEMENTED` | `BUILD VERIFIED`; unit test `FAIL` (`25/26`) | `tsc --noEmit` & `vite build` (`518` modules) pass; `test/navigation.test.mts:6` fails (expects 4 tabs, code has 5). |
| **`packages/maple-noca-desktop`** | Python FastAPI Loopback HTTPS Desktop UIA/SendInput Service (`127.0.0.1:18000`) | `IMPLEMENTED` | `SYNTAX VERIFIED` (`107` `.py` files); no Python test suite | `ast.parse` 0 errors. Node integration tests blocked by live `:18000` listener in baseline. |
| **`packages/maple-noca-browser`** | Python FastAPI Loopback HTTPS Chromium/CDP `browser-use` Service (`127.0.0.1:8001`) | `IMPLEMENTED` | `SYNTAX VERIFIED` (`24` `.py` files); no Python test suite | `ast.parse` 0 errors. Exposes `/test` & `/test-browser` debug routes (behind Bearer auth). |
| **`packages/maple-browser-extension`** | Chrome/Edge MV3 Side Panel (`Maple Web AI Bridge` v1.1.0, 6 web AI sites + `:5173` auto-pair) | `IMPLEMENTED` | `SYNTAX VERIFIED` (`5` JS files + `manifest.json`); no unit tests | `sidepanel.js` `SAFE_AUTO_READ_TOOLS` references stale `maple_desktop_list` name. |
| **`packages/maple-landing`** | React 19 + Vite 6 + Three.js + Remotion Landing Site | `IMPLEMENTED` | `BUILD VERIFIED` (`452` modules); no unit tests | `tsc --noEmit` & `vite build` pass. `src/App.tsx` displays stale `"63 clean HTTP tools"` copy. |
| **`packages/maple-android`** | Expo SDK 52 + React Native Companion (`Today`, `Ask`, `Activity`, `Devices`) | **`ON_HOLD`** | `BLOCKED` (`node_modules` not installed; `8` `TS2307`) | Preserved intact; **on hold** per owner direction — no Android scope expansion. |
| **Root `scripts/` & `tests/`** | 55 SDB/Maple `.cjs`/`.ps1` utility/diagnostic scripts & PowerShell/WPF fixtures | `IMPLEMENTED` (mixed active + legacy) | `SYNTAX VERIFIED` (`38` JS/CJS + `29` `.ps1`) | 3 files duplicated verbatim inside `packages/maple-gateway/src/scripts/`. |
| **`tools/maple-mcp/` & `tools/browser/`** | Early v0.1 stdio MCP prototype (`10` test files) & Playwright `1.64.1` tooling | `LEGACY` (`tools/maple-mcp`); `TOOLING` (`tools/browser`) | `FAIL` (`tools/maple-mcp`: `57/61` tests; `check` pass) | All 7 `lib/*.cjs` files duplicated and **diverged** from `packages/maple-gateway/src/child/lib/`. |

---

## 3. Code Quality, Drift & Completeness Gaps

All findings below are verified directly against source files in `E:\Projects\SemanticDesktopBridge-main` and the offline check results in `BASELINE_TESTS.md`.

### 3.1 Stale Adapter Registry & Misleading Release Qualification Gate
- **Files & Symbols:**
  - `packages/maple-gateway/src/adapter-registry.cjs` (`createAdapterRegistry`)
  - `packages/maple-gateway/src/qualification-runner.cjs` (`runGateAdapterHonesty`, `runMasterAcceptanceGates`, `runQualificationChecks`)
  - `packages/maple-gateway/scripts/qualify-release.cjs`
  - Shipped media adapters: `packages/maple-gateway/src/adapters/windows-media-keys.cjs` (`sendWindowsMediaKey`), `packages/maple-gateway/src/adapters/ffmpeg-adapter.cjs` (`probeMedia`, `runFfmpegOperation`), `packages/maple-gateway/src/adapters/capcut-draft-reader.cjs` (`listCapCutDrafts`)
- **Defect:** `adapter-registry.cjs` still hardcodes `media-playback` (`"Deferred by roadmap scope — no runtime playback hooks enabled"`) and `creative-apps` (`"read-only adapter placeholder"`) as `status: 'deferred'`, and `runGateAdapterHonesty()` in `qualification-runner.cjs` explicitly asserts that `['media-playback', 'creative-apps', 'android-voice']` all remain `deferred`. This directly contradicts the shipped `maple_media_control`, `maple_media_probe`, `maple_media_ffmpeg`, and `maple_capcut_drafts` tools in `UnifiedToolHub`.
- **Gate Blind Spot:** `qualify-release.cjs` reported **`PASS` (`6 passed, 0 warned, 0 failed`)** in `BASELINE_TESTS.md` even while `test:serial` (`55/439` fail), `durable-job-command.test.cjs` (`2/6` fail), and `navigation.test.mts` (`1/26` fail) all failed, because `qualification-runner.cjs` only evaluates synthetic in-memory contract checks and never executes or aggregates the actual unit test suites.

### 3.2 `maple_media_ffmpeg` Omitted from HTTP Grantable Write Set
- **Files & Symbols:**
  - `packages/maple-gateway/src/modules/ai-agent/unified-tool-hub.cjs` (`STATIC_TOOLS` entry `maple_media_ffmpeg`, `riskRank: 2`)
  - `packages/maple-gateway/src/gateway-runtime.cjs` (`HTTP_GRANTABLE_UNIFIED_WRITE_TOOLS`, `tools/list` filter around lines `1781–1797`)
- **Defect:** `maple_media_ffmpeg` (`riskRank: 2`, `requiresApproval: true`) is implemented and registered in `STATIC_TOOLS` alongside `maple_media_probe` (`riskRank: 0`), `maple_capcut_drafts` (`riskRank: 0`), and `maple_media_control` (`riskRank: 2`). However, `HTTP_GRANTABLE_UNIFIED_WRITE_TOOLS` includes `maple_media_control` but omits `maple_media_ffmpeg`, making FFmpeg transcoding/trimming/extraction unreachable over HTTP `/mcp` (usable only in Control Center / Coding Agent / Extension).

### 3.3 Specialist Agent Runtime Dispatch & Schema Mismatches
- **Files & Symbols:**
  - `packages/maple-gateway/src/modules/agents/desktop-agent.cjs` (`createDesktopAgent`, `executeAction`)
  - `packages/maple-gateway/src/modules/agents/browser-agent.cjs` (`createBrowserAgent`, `executeAction`)
  - `packages/maple-gateway/src/gateway-runtime.cjs` (`browserDescriptor`, `dispatchAgentTool`)
- **Defects:**
  1. **`desktop-agent.cjs`:** For `list_windows` and `observe_window`, `executeAction` calls `dispatchDesktopTool('maple_desktop_observe', ...)`. No tool named `maple_desktop_observe` is registered in `gateway-runtime.cjs` (the gateway tool is `maple_desktop`), causing live dispatch to fail; additionally, `action === 'guarded_action'` unconditionally returns `{ status: 'BLOCKED', reason: 'fresh_owner_approval_required_for_desktop_mutation' }`.
  2. **`browser-agent.cjs`:** For `open_session`/`navigate`, `executeAction` passes `action: 'navigate'` to `maple_browser`, and for `observe_dom`/`verify_dom` it passes `action: 'verify_dom' | 'read'`. In `gateway-runtime.cjs`, `browserDescriptor.inputSchema.properties.action.enum` only permits `'open' | 'step' | 'status' | 'close'` (plus `'existing_*'`), rejecting `'navigate'`, `'read'`, and `'verify_dom'`.

### 3.4 Control Center Navigation Tab Drift & Title Assertion Drift
- **Files & Symbols:**
  - `packages/maple-control-center/src/navigation.ts` (`TabId`, `PRIMARY_NAV_ITEMS`, `normalizeTabId`)
  - `packages/maple-control-center/src/App.tsx` (dual `surface`: `'my-maple' | 'control-center'`)
  - `packages/maple-control-center/index.html` (`<title>Maple — Control Center</title>`)
  - `packages/maple-control-center/test/navigation.test.mts`
  - `packages/maple-gateway/src/qualification-runner.cjs` (`runMasterAcceptanceGates` code `'A'`)
  - `packages/maple-gateway/test/control-api-phase2.test.cjs` (line `448`)
- **Defects:**
  - `navigation.ts` implements **5** primary tabs (`home`, `connect`, `permissions`, `agent`, `system`), whereas `test/navigation.test.mts:5–22` still asserts **4** tabs (`['agent', 'permissions', 'connect', 'system']`) and fails (`1/26` test failure), while `qualification-runner.cjs:345` claims `"6-tab Control Center shell"`.
  - `control-api-phase2.test.cjs:448` asserts that the served UI HTML contains `'Maple'` and `'Security Center'`, whereas `packages/maple-control-center/index.html` was renamed to `Maple — Control Center` (causing an intrinsic test failure).

### 3.5 Tool-Count Drift Across Docs, Landing Site, CLI & Runtime
- **Files & Symbols:**
  - `packages/maple-gateway/src/gateway-runtime.cjs` (`filterHttpToolCatalog`, lines `939–943`, `1781–1797`)
  - `packages/maple-gateway/src/authz-catalog.cjs` (`DEFAULT_REGISTERED_TOOL_NAMES`, `getHttpToolExposure`)
  - `packages/maple-gateway/src/modules/ai-agent/unified-tool-hub.cjs` (`STATIC_TOOLS`)
  - `packages/maple-gateway/scripts/setup-client.cjs` (`runSmoke`)
  - `README.md` (line `72`), `packages/maple-landing/src/App.tsx` (line `139`)
- **Drift:**
  - `gateway-runtime.cjs` + `authz-catalog.cjs` define **50** default tools (`+1` optional `maple_terminal`, `+1` `maple_agent_task` in Hub), and `UnifiedToolHub` adds **53** `STATIC_TOOLS` (`30` read-only + `23` write/control) + **5** `AgentOrchestrator` tools + dynamic plugins.
  - Over HTTP `/mcp`, `tools/list` actually exposes **52** tools when `httpDevWritesEnabled=false` (`20` base + `1` `maple_agent_task` + `30` unified read-only + `1` `maple_agent_list`) and **72** tools when `httpDevWritesEnabled=true` (`30` base + `1` + `30` + `1` + `10` `HTTP_GRANTABLE_UNIFIED_WRITE_TOOLS`, plus active plugins).
  - External references are out of sync: `README.md` claims `59 working tools`, `packages/maple-landing/src/App.tsx:139` claims `63 clean HTTP tools`, `setup-client.cjs:91` tests `toolCount === 50` (stdio child+runtime only), and `test/unified-local-startup.test.cjs:116` still asserts `21` tools on the HTTP proxy (`52 !== 21` failure).

### 3.6 Hardcoded Preview Gemini Model & Custom `User-Agent`
- **Files & Symbols:** `packages/maple-gateway/src/modules/ai-agent/maple-coding-agent.cjs` (`GEMINI_MODEL = 'gemini-4-hydrogen'`, `getGeminiClient`, `runGeminiLoop`)
- **Finding:** `maple-coding-agent.cjs:26` hardcodes `const GEMINI_MODEL = 'gemini-4-hydrogen'` (unconfigurable via env/config) and constructs `GoogleGenAI` (`@google/genai ^3.10.0`) with `httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }` (`line 331`), calling the experimental `ai.interactions.create(...)` API. Any deprecation or model rename upstream requires a source edit unless local Ollama/LM Studio fallback is used.

### 3.7 Shared Rank 3 Grant Coupling Between NOCA & Freefall
- **Files & Symbols:**
  - `packages/maple-gateway/src/hub-server.cjs` (lines `320–345`)
  - `packages/maple-gateway/src/adapters/freefall-bridge.cjs` (`createFreefallController`: `grantControl`, `checkControlGrant`, `checkMediaControlGrant`)
  - `packages/maple-gateway/src/adapters/noca-desktop-bridge.cjs` (`createNocaDesktopController`, `checkControlGrant`)
  - `packages/maple-gateway/src/adapters/noca-browser-bridge.cjs` (`createNocaBrowserController`, `checkControlGrant`)
- **Finding:** Neither NOCA Desktop nor NOCA Browser owns an independent Rank 3 grant store. Instead, `hub-server.cjs` injects `freefallController.checkControlGrant` into both `nocaController` and `nocaBrowserController`, and `nocaBrowserController` probes `freefallController.checkControlGrant` against candidate stems `[appStem, 'browser', 'chromium', 'chrome', 'msedge', exeStem]`. This tightly couples NOCA Desktop, NOCA Browser, and Windows Media Key permissions to `freefall-bridge.cjs`'s in-memory `controlGrant` state and naming (`freefall_rank3_grant_required`).

### 3.8 Intrinsic Test Failures & Port-Isolation Failures (`BASELINE_TESTS.md`)
- **`packages/maple-gateway` (`test:serial`):** `48` of `55` failures stemmed from non-ephemeral loopback ports colliding with active Maple services (`47822`, `47824`, `18000`, `8001`, `5173`) across `launcher-startup.test.cjs`, `noca-browser-bridge.test.cjs`, `noca-desktop-hardening.test.cjs`, `noca-verify-after.test.cjs`, `runtime-self-recovery.test.cjs`, `supervisor-args.test.cjs`, `supervisor-lifecycle.test.cjs`, and `tunnel-credential-store.test.cjs`. The remaining **`7` intrinsic failures** reflect genuine code/test drift:
  1. `test/control-api-phase2.test.cjs:448` — UI `<title>` changed from `Maple Security Center` to `Maple — Control Center`.
  2. `test/lifecycle-proxy.test.cjs:126` — `ALLOWED_ROUTES` in `src/lifecycle-proxy.cjs` grew from 6 to 8 routes (`tunnel-start`, `tunnel-stop`).
  3. `test/remote-oauth.test.cjs:981` — Hidden HTTP tool calls (`maple_foreground_app_status`, `maple_host_command`, `maple_host_read_file`) returned `decisionOutcome: 'BLOCKED'` instead of expected `'TRANSPORT_UNAVAILABLE'`.
  4. `test/switch-gateway.test.cjs:34` — `scripts/stage-release.cjs` emits `schema: 'maple.gateway-release/2'`, whereas `scripts/switch-gateway.ps1:57` rejects any schema other than `'maple.gateway-release/1'`.
  5. `test/unified-local-startup.test.cjs:116` — Proxy `tools/list` returns `52` tools (base 20 + `maple_agent_task` + 31 UnifiedToolHub read/list tools), failing the old `21` assertion.
  6. `test/unified-local-startup.test.cjs:1228` — `evalViteConfig` runs transpiled `packages/maple-control-center/vite.config.ts` inside `vm.runInNewContext`, which throws `SyntaxError: Cannot use 'import.meta' outside a module` because `vite.config.ts:62` now uses `import.meta.url`.
  7. `test/unified-local-startup.test.cjs:1404` — Test expects `POST /api/v1/security/grants` with `capability: 'git.commit'` to return `400 unsupported_grant_capability`, but `OWNER_GRANTABLE_CAPABILITIES` in `authz-catalog.cjs` was later expanded to include `git.commit`, returning `201`.
- **`packages/maple-gateway/src/durable-job-command.test.cjs` (`2/6` failures):**
  - Line `37`: Cancelled detached worker state does not report `cleanup === 'TREE_STOP_REQUESTED'`.
  - Line `47`: Out-of-bounds stdout offset (`65537`) returns `reason: 'offset_out_of_bounds'` instead of expected `'invalid_job_request'`.
- **`tools/maple-mcp` (`4/61` failures):** `browser-fixture.test.cjs:129`, `stdio.test.cjs:25`, and `visual-fixture.test.cjs:44,79` fail against current Node/environment/fixture behavior.

### 3.9 Additional Cross-Package Hygiene & Completeness Findings
- **Missing unit tests in 4 packages:** `packages/maple-noca-desktop`, `packages/maple-noca-browser`, `packages/maple-browser-extension`, and `packages/maple-landing` have zero dedicated unit test suites inside their package directories.
- **Extension auto-read allowlist mismatch (`packages/maple-browser-extension/src/sidepanel.js:27`):** `SAFE_AUTO_READ_TOOLS` lists `'maple_desktop_list'`, which does not exist in `UnifiedToolHub` (`maple_desktop_status`, `maple_desktop_inspect`, `maple_noca_windows`, `maple_freefall_status`).
- **Gateway child arg-name mismatch (`packages/maple-gateway/src/authz-catalog.cjs` vs `src/child/server.cjs`):** For `maple_read_project_file`, `authz-catalog.cjs` inspects `args.path` while `child/server.cjs` requires `args.file`.
- **NOCA Browser debug endpoints (`packages/maple-noca-browser/browser_controller/main.py:69–91`):** Exposes `/test` and `/test-browser` routes on the FastAPI app (mitigated by `require_service_auth` Bearer middleware, but unnecessary in production).
- **NOCA Desktop in-repo log directory:** `packages/maple-noca-desktop/logs/` exists inside the package tree rather than exclusively under `%LOCALAPPDATA%\Maple\`.
- **Lockfile split:** Repo root uses `bun.lock`, while `packages/maple-control-center`, `packages/maple-landing`, and `tools/browser` use `package-lock.json`.

---

## 4. Redundant & Overlapping Subsystems / Bridges

| Domain | Overlapping Implementations | Verified Files & Symbols | Assessment |
|---|---|---|---|
| **Desktop Automation (4 layers)** | 1. NOCA Desktop (`:18000`)<br>2. Freefall WS (`:8765`)<br>3. Legacy WinApp/UIA (`maple_desktop`)<br>4. `DesktopAgent` facade | `src/adapters/noca-desktop-bridge.cjs`<br>`src/adapters/freefall-bridge.cjs`<br>`src/winapp-desktop-backend.cjs` + `src/desktop-session.cjs`<br>`src/modules/agents/desktop-agent.cjs` | NOCA Desktop is primary (real hotkeys + state-bound UIA). Freefall is kept for `openApp` and fallback, and owns the Rank 3 `controlGrant` used by NOCA. WinApp `maple_desktop` is legacy (`winapp.exe` + `csc.exe`). `desktop-agent.cjs` is broken (`maple_desktop_observe`). |
| **Browser Automation (4 layers + Extension)** | 1. NOCA Browser (`:8001`)<br>2. Isolated Playwright (`maple_browser`)<br>3. Existing Browser (`existing_*`)<br>4. `BrowserAgent` facade + MV3 Extension | `src/adapters/noca-browser-bridge.cjs`<br>`src/scripts/maple-browser-tool.cjs` + `src/scripts/maple-local-browser-session.cjs`<br>`src/existing-browser-boundary.cjs`<br>`src/modules/agents/browser-agent.cjs`<br>`src/modules/extension-bridge/extension-bridge.cjs` + `packages/maple-browser-extension` | NOCA Browser (`browser-use`/CDP) supersedes Playwright `maple_browser` for general browsing; `maple_browser` remains for QA fixtures and `existing_*` tab pairing; `browser-agent.cjs` mismatches `maple_browser`'s action schema. |
| **MCP Child Libs (`7` duplicates)** | `tools/maple-mcp/lib/*.cjs` vs `packages/maple-gateway/src/child/lib/*.cjs` | `browser-fixture.cjs`, `media-status.cjs`, `operations.cjs`, `project-preflight.cjs`, `visual-fixture.cjs`, `windows-foreground.cjs`, `windows-inspect.cjs` | **All 7** filenames exist in both locations and **all 7 have diverged in SHA-256 hash** (`same=False`), creating maintenance ambiguity. |
| **Helper Scripts (`3` exact duplicates + 55 root scripts)** | Root `scripts/` (`55` files) vs `packages/maple-gateway/src/scripts/` (`25` files) | `maple-browser-operations.cjs`, `maple-git-status.cjs`, `maple-owned-browser-fixture.cjs` | All 3 duplicated scripts are byte-for-byte identical (`same=True`). Many of the remaining 52 root scripts are historical Nov–Dec 2026 SDB-era harnesses. |
| **Desktop Commander Parity vs Sidecar** | Legacy `dc-native-bridge.cjs` vs Native DC Parity Modules | `src/dc-native-bridge.cjs` (`maple_dc_*`) vs `src/modules/ai-agent/{smart-edit,document-reader,search-sessions}.cjs` & `src/modules/agents/terminal-agent.cjs` | Native DC parity modules in `src/modules/` supersede the SHA-256-pinned read-only sidecar (`local-desktop-commander/persistent-v1`). |
| **Process & Terminal Execution (3 paths)** | 1. `TerminalAgent`<br>2. Durable Jobs & Managed Processes<br>3. Optional ConPTY Terminal | `src/modules/agents/terminal-agent.cjs` (`maple_terminal_*`)<br>`src/durable-job-command.cjs` / `src/managed-processes.cjs` (`maple_host_job`, `maple_managed_process`)<br>`src/scripts/maple-terminal-gateway.cjs` (`maple_terminal`) | Three distinct process lifecycle managers with separate state stores and approval brokers. `TerminalAgent` serves Coding Agent; `maple_host_job`/`maple_managed_process` serve MCP/Control API; `maple_terminal` is opt-in (`MAPLE_TERMINAL_ENABLED=1`). |
| **Coding & Git Tool Namespaces (3 sets)** | `maple_dev_*` vs `maple_project_*` vs `maple_code_*` | `src/authz-catalog.cjs` (`PROJECT_ALIASES` maps `9` `maple_project_*` aliases to `maple_dev_*`) vs `src/modules/ai-agent/unified-tool-hub.cjs` (`9` `maple_code_*` tools) | HTTP MCP exposes `maple_dev_*` + `maple_project_*` aliases alongside read-only `maple_code_*` tools, inflating catalog size and presenting overlapping tools to LLMs. |
| **Media Bridges** | New adapters vs Legacy review packs | `src/adapters/{windows-media-keys,ffmpeg-adapter,capcut-draft-reader}.cjs` vs `src/media/{mcp-media-bridge,mcp-audio-context,media-review}.cjs` | `src/media/*` is a legacy pre-authorized review-pack bridge (`unavailable` on HTTP); `src/adapters/*` provides the active Windows media/FFmpeg/CapCut tools. |

---

## 5. `packages/maple-android` Boundary Assessment

> **Hold Status:** `packages/maple-android` is explicitly **ON HOLD**. No Android feature work, Expo/Gradle builds, or dependency installation should be performed unless explicitly requested by the owner.

- **Current Implementation (`packages/maple-android/`):**
  - **Stack:** Expo `~52.0.0`, React Native `0.76.5`, TypeScript `^5.7.2`.
  - **4 Screens (`App.tsx`, `src/screens/`):**
    - `TodayScreen.tsx`: Local-first tasks/habits/daily summary synced with `/api/v1/mobile/today` & `/api/v1/mobile/today/sync`.
    - `AskScreen.tsx`: Dispatches Coding/Personal agent prompts (`/api/v1/mobile/agent/*`) or specialist actions (`/api/v1/mobile/ask`), queuing Rank >= 2 mutations as approvals.
    - `ActivityScreen.tsx`: Lists pending approval cards (`Approve`/`Deny` -> `/api/v1/mobile/approvals/:id/resolve`) and recent Action Receipts (`/api/v1/mobile/activity`).
    - `DevicesScreen.tsx`: Pairs via 5-minute single-use code or QR JSON (`maple.device-pair/1`) to `/api/v1/mobile/pair` and inspects `/api/v1/mobile/device`.
  - **Client Services (`src/services/`):** `mapleMobileApi.ts` (`normalizeHostUrl` restricting `http(s)` + Bearer `mdev_...`) and `offlineCache.ts` (`AsyncStorage` for `StoredPairingConfig` & `MobileWorkspaceSnapshot`; `expo-secure-store` for the raw device token).
  - **Windows Host Boundary (`packages/maple-gateway/src/control-routes/connectivity-routes.cjs` & `src/modules/connectivity/device-registry.cjs`):** Device tokens are SHA-256 hashed, remote connectivity defaults to `remoteAccessEnabled: false`, and device revocation immediately returns `401`.
- **Gaps Observed:**
  - `packages/maple-android/node_modules` is not installed in the monorepo checkout; running `tsc --noEmit` fails with `8` `TS2307` missing-module errors.
  - No live Android device/emulator verification was executed in this baseline.
  - Keep `packages/maple-android` cleanly isolated and documented as **ON HOLD**.

---

## 6. Cleanup Opportunities

1. **Consolidate or Archive Duplicate Child/Script Files:**
   - Remove or archive the **3** identical script copies (`maple-browser-operations.cjs`, `maple-git-status.cjs`, `maple-owned-browser-fixture.cjs`) duplicated between `scripts/` and `packages/maple-gateway/src/scripts/`, keeping a single canonical location inside `packages/maple-gateway/src/scripts/`.
   - Formally mark `tools/maple-mcp/` as an archived v0.1 prototype (or retire its **7** diverged `lib/*.cjs` copies) so `packages/maple-gateway/src/child/lib/` is the sole maintained copy.
2. **Archive Legacy Bridges & SDB-Era Scripts:**
   - Evaluate archiving `scripts/` SDB-era diagnostic scripts (retaining only scripts referenced by `packages/maple-gateway`, e.g., `observe-ui.ps1`, `inspect-ui.ps1`, `maple-safe-entry.cjs`) and historical `tests/fixtures/` once `winapp-desktop-backend.cjs`, `dc-native-bridge.cjs`, and `src/media/*` are deprecated.
3. **Relocate Runtime Artifacts & Align Lockfiles:**
   - Ensure `packages/maple-noca-desktop/logs/` is stored under `%LOCALAPPDATA%\Maple\noca\logs\` rather than inside the source package.
   - Standardize package-manager lockfiles (either remove stale root `bun.lock` if npm workspaces is canonical, or document `bun` vs `npm` explicitly).
4. **Retire `maple_project_*` Aliases & Debug Routes:**
   - Deprecate the 9 `maple_project_*` alias names (`authz-catalog.cjs` `PROJECT_ALIASES`) in favor of canonical `maple_dev_*` (or unified `maple_code_*`) to reduce MCP tool bloat.
   - Remove `/test` and `/test-browser` routes from `packages/maple-noca-browser/browser_controller/main.py`.

---

## 7. Prioritized Stabilization & Improvement Recommendations

### P0 — Critical / Broken Behavior & Failing Tests
1. **Fix Specialist Agent Tool Dispatch & Schemas:**
   - `packages/maple-gateway/src/modules/agents/desktop-agent.cjs` (`createDesktopAgent`): route `list_windows`/`observe_window` to `maple_noca_windows`/`maple_noca_snapshot` (or `maple_desktop` with `list`/`inspect`) instead of unregistered `maple_desktop_observe`.
   - `packages/maple-gateway/src/modules/agents/browser-agent.cjs` (`createBrowserAgent`): map `open_session`/`navigate`/`observe_dom`/`verify_dom` to valid `maple_browser` (`open`/`step`/`status`/`close`) or `nocaBrowserController` operations.
2. **Isolate Loopback Test Ports (`48` `EADDRINUSE` Failures):**
   - `packages/maple-gateway/test/` (`launcher-startup`, `noca-browser-bridge`, `noca-desktop-hardening`, `noca-verify-after`, `runtime-self-recovery`, `supervisor-args`, `supervisor-lifecycle`, `tunnel-credential-store`): bind ephemeral port `0` (or test-scoped port overrides `MAPLE_HUB_PORT`, `MAPLE_OAUTH_PORT`, `MAPLE_NOCA_PORT`, `MAPLE_NOCA_BROWSER_PORT`, `MAPLE_LIFECYCLE_PORT`) so tests do not collide with a running Maple instance.
3. **Resolve Intrinsic Test & Script Contract Failures:**
   - `packages/maple-control-center/test/navigation.test.mts`: update expectations from 4 tabs to the 5-tab `PRIMARY_NAV_ITEMS` (`home`, `connect`, `permissions`, `agent`, `system`) in `src/navigation.ts`.
   - `packages/maple-gateway/scripts/switch-gateway.ps1` (`Verify-ReleaseManifest`): support `maple.gateway-release/2` emitted by `scripts/stage-release.cjs`.
   - `packages/maple-gateway/src/durable-job-command.cjs` / `src/durable-job-command.test.cjs`: align `cleanup` status (`TREE_STOP_REQUESTED`) and out-of-bounds offset error code (`offset_out_of_bounds` vs `invalid_job_request`).
   - `packages/maple-gateway/test/`: update `control-api-phase2.test.cjs:448` (`Maple — Control Center` title), `lifecycle-proxy.test.cjs:126` (8 lifecycle routes incl. `tunnel-start`/`tunnel-stop`), `remote-oauth.test.cjs:981` (`BLOCKED` vs `TRANSPORT_UNAVAILABLE`), `unified-local-startup.test.cjs:116` (`52` proxy tools), `unified-local-startup.test.cjs:1228` (`import.meta` handling when evaluating `vite.config.ts`), and `unified-local-startup.test.cjs:1404` (`git.commit` grantability).

### P1 — High-Value Alignment, Gate Integrity & Security Hygiene
1. **Update `adapter-registry.cjs` & `qualification-runner.cjs`:**
   - `packages/maple-gateway/src/adapter-registry.cjs` (`createAdapterRegistry`): reflect shipped `windows-media-keys.cjs`, `ffmpeg-adapter.cjs`, and `capcut-draft-reader.cjs` adapters instead of labeling `media-playback` and `creative-apps` `deferred`.
   - `packages/maple-gateway/src/qualification-runner.cjs`: fix `"6-tab"` to `"5-tab"`, update `runGateAdapterHonesty()`, and wire `qualify-release.cjs` to run/require unit test suites rather than passing 6/6 while tests fail.
2. **Decide HTTP Exposure for `maple_media_ffmpeg` & Fix Minor Catalog Mismatches:**
   - Either add `maple_media_ffmpeg` to `HTTP_GRANTABLE_UNIFIED_WRITE_TOOLS` in `packages/maple-gateway/src/gateway-runtime.cjs` (with path/root policy enforcement) or explicitly document/mark it as Control-Center-only.
   - Fix `SAFE_AUTO_READ_TOOLS` in `packages/maple-browser-extension/src/sidepanel.js` (`maple_desktop_list` -> `maple_desktop_status` / `maple_noca_windows`) and `maple_read_project_file` arg naming (`args.path` vs `args.file`) between `authz-catalog.cjs` and `child/server.cjs`.
3. **Sync Published Tool Counts & Externalize Coding Agent Model Config:**
   - Reconcile `README.md` (`59`) and `packages/maple-landing/src/App.tsx` (`63`) with the verified `52` / `72` HTTP tool counts.
   - Externalize `GEMINI_MODEL` in `packages/maple-gateway/src/modules/ai-agent/maple-coding-agent.cjs` via `MAPLE_GEMINI_MODEL` / `config-store.cjs` instead of hardcoding `'gemini-4-hydrogen'`.
4. **Add Python & Extension Smoke Tests + Clean `tools/maple-mcp`:**
   - Add `pytest` unit/contract suites under `packages/maple-noca-desktop/tests/` and `packages/maple-noca-browser/tests/` (and remove `/test`/`/test-browser` debug endpoints from `browser_controller/main.py`).
   - Either repair or formally retire `tools/maple-mcp` (fixing the 4 failing tests if retained).

### P2 — Architectural Consolidation
1. **Decouple Rank 3 `controlGrant` from `freefall-bridge.cjs`:**
   - Extract `grantControl` / `checkControlGrant` / `checkMediaControlGrant` out of `packages/maple-gateway/src/adapters/freefall-bridge.cjs` into a neutral `src/rank3-control-grant.cjs` module shared cleanly by `noca-desktop-bridge.cjs`, `noca-browser-bridge.cjs`, `freefall-bridge.cjs`, and `windows-media-keys.cjs`.
2. **Consolidate Desktop, Browser & Process Subsystems:**
   - Retire legacy `winapp-desktop-backend.cjs` / `dc-native-bridge.cjs` / `src/media/*` once live Windows NOCA + FFmpeg + DC parity checks pass.
   - Unify `maple_dev_*` / `maple_project_*` / `maple_code_*` and converge overlapping process managers (`TerminalAgent` vs `maple_host_job` / `maple_managed_process` / `maple_terminal`).

---

## 8. Verified Offline Test & Syntax Check Results

All results below were observed directly from `E:\Projects\SemanticDesktopBridge-main` and recorded in `BASELINE_TESTS.md` (host: Windows `win32`, Node.js `v24.19.0`, Python `3.13.7`). Note that pre-existing local Maple services occupied loopback ports `5173`, `47821`, `47822`, `47823`, `47824`, `18000`, and `8001`, causing the 48 `EADDRINUSE` / `port_conflict` failures noted below.

### 8.1 Summary Table

| Area | Check / Command | Exit Code | Duration | Result (Pass / Fail / Skip) |
| :--- | :--- | :---: | :---: | :--- |
| `maple-gateway` manifest | Dependency count check (`dependencies` / `devDependencies`) | `0` | — | **PASS** (`0` dependencies, `0` devDependencies) |
| `maple-gateway` (`./test/*.test.cjs`, 69 files) | `npm --prefix packages\maple-gateway run test:serial` | `1` | `1185.6s` (`19m46s`) | **FAIL** (`384` pass / `55` fail / `0` skip of `439` tests; `48` host `EADDRINUSE` / `port_conflict`, `7` intrinsic assertion/contract failures) |
| `maple-gateway` (`src/durable-job-command.test.cjs`) | `node --test packages\maple-gateway\src\durable-job-command.test.cjs` | `1` | `6.8s` | **FAIL** (`4` pass / `2` fail / `0` skip of `6` tests) |
| `maple-gateway` offline CLIs | `doctor-local.cjs`, `qualify-release.cjs`, `setup-client.cjs --smoke` | `0`, `0`, `0` | `12.8s` combined | **PASS** (`doctor:local` READY; `qualify` 6/6 gates PASS; `smoke` 50 tools `ready: true`) |
| `maple-gateway` JS/CJS syntax | `node --check` on `src/`, `scripts/`, `test/` | `0` | `32.3s` (with root) | **PASS** (`276` files, `0` failures) |
| `maple-control-center` unit tests | `npm --prefix packages\maple-control-center test` | `1` | `1.0s` | **FAIL** (`25` pass / `1` fail / `0` skip of `26` tests; `navigation.test.mts` expects 4 tabs, app has 5) |
| `maple-control-center` typecheck & build | `npm --prefix packages\maple-control-center run lint` & `run build` | `0`, `0` | `96.4s` (incl. test) | **PASS** (`tsc --noEmit` 0 errors; `vite build` 518 modules -> `dist/` gitignored) |
| `maple-landing` typecheck & build | `tsc -p packages\maple-landing\tsconfig.json --noEmit` & `npm --prefix packages\maple-landing run build` | `0`, `0` | `76.0s` | **PASS** (`tsc --noEmit` 0 errors; `vite build` 452 modules -> `dist/` gitignored) |
| `maple-android` typecheck | `packages\maple-control-center\node_modules\.bin\tsc.cmd -p packages\maple-android\tsconfig.json --noEmit` | `2` | `15s` | **BLOCKED / FAIL** (`packages/maple-android/node_modules` not installed; 8 `TS2307` missing module errors) |
| `maple-browser-extension` syntax & manifest | `node --check` on `src/*.js` & JSON parse of `manifest.json` | `0` | `<7s` | **PASS** (`5` JS files checked, `0` failures; `manifest.json` valid) |
| `maple-noca-desktop` Python syntax | `python -c "import ast..."` (zero-write AST parse, excl. `.venv`/`__pycache__`) | `0` | `2.2s` (combined) | **PASS** (`107` `.py` files, `0` syntax errors) |
| `maple-noca-browser` Python syntax | `python -c "import ast..."` (zero-write AST parse, excl. `.venv`/`__pycache__`) | `0` | `2.2s` (combined) | **PASS** (`24` `.py` files, `0` syntax errors) |
| `tools/maple-mcp` syntax & tests | `npm --prefix tools\maple-mcp run check` & `test` (`10` test files) | `0`, `1` | `39.3s` | **FAIL** (`check` PASS; `test`: `57` pass / `4` fail / `0` skip of `61` tests) |
| Root `scripts/` & `tests/` syntax | `node --check` on `.cjs`/`.js` & PS AST `Parser::ParseFile` on `.ps1` | `0` | `36s` | **PASS** (`38` `.cjs`/`.js` files `0` fail; `29` `.ps1` files `0` parse errors) |

### 8.2 Detailed Failure Breakdown

1. **`packages/maple-gateway` `test:serial` — 48 Host Port-Conflict Failures (8 files):**
   - `test\launcher-startup.test.cjs` (`3`): received `'port_conflict'` instead of `'started'` / `'error'`.
   - `test\noca-browser-bridge.test.cjs` (`1`): `M2 Live` failed binding `127.0.0.1:8001` (`WinError 10048`).
   - `test\noca-desktop-hardening.test.cjs` (`1`): `M1 Live` failed binding `127.0.0.1:18000` (`[Errno 10048]`).
   - `test\noca-verify-after.test.cjs` (`1`): `M3 Live` failed binding `127.0.0.1:18000` (`[Errno 10048]`).
   - `test\runtime-self-recovery.test.cjs` (`14`): `port_in_use:Remote OAuth:127.0.0.1:47822 (EADDRINUSE)`.
   - `test\supervisor-args.test.cjs` (`3`): `1` on `:47822` (`EADDRINUSE`), `2` on `:47824` (`lifecycle_port_in_use`).
   - `test\supervisor-lifecycle.test.cjs` (`24`): `port_in_use:Remote OAuth:127.0.0.1:47822 (EADDRINUSE)`.
   - `test\tunnel-credential-store.test.cjs` (`1`): `port_in_use:Remote OAuth:127.0.0.1:47822 (EADDRINUSE)`.
2. **`packages/maple-gateway` `test:serial` — 7 Intrinsic Assertion/Contract Failures (5 files):**
   - `test\control-api-phase2.test.cjs:448` (`1`): `Control Center page title should identify Maple Security Center` (`false !== true`).
   - `test\lifecycle-proxy.test.cjs:126` (`1`): expected `6` lifecycle routes, actual `8` (includes `tunnel-start` & `tunnel-stop`).
   - `test\remote-oauth.test.cjs:981` (`1`): expected `'TRANSPORT_UNAVAILABLE'`, actual `'BLOCKED'`.
   - `test\switch-gateway.test.cjs:34` (`1`): `Preview failed: unsupported_manifest_schema:maple.gateway-release/2`.
   - `test\unified-local-startup.test.cjs:116` (`1`): stdio-to-HTTP proxy tool count `52 !== 21`.
   - `test\unified-local-startup.test.cjs:1228` (`1`): `evalViteConfig` threw `SyntaxError: Cannot use 'import.meta' outside a module`.
   - `test\unified-local-startup.test.cjs:1404` (`1`): Developer Access UX expected status `400`, actual `201`.
3. **`packages/maple-gateway/src/durable-job-command.test.cjs` — 2/6 Failures:**
   - `:37`: `assert.ok(state.cleanup==='TREE_STOP_REQUESTED')` falsy.
   - `:47`: expected `'invalid_job_request'`, actual `'offset_out_of_bounds'`.
4. **`packages/maple-control-center` (`test/navigation.test.mts:6`) — 1/26 Failure:**
   - Expected `['agent', 'permissions', 'connect', 'system']`, actual `['home', 'connect', 'permissions', 'agent', 'system']`.
5. **`tools/maple-mcp` — 4/61 Failures:**
   - `test\browser-fixture.test.cjs:129`: `standalone native MCP client invokes fixture without Desktop Commander` (`true !== false`).
   - `test\stdio.test.cjs:25`: `MCP stdio initialize/list/status/refusal and no unsolicited stdout` (`timeout awaiting 1`).
   - `test\visual-fixture.test.cjs:44`: `standalone screenshot returns bounded MCP image of owned fixture` (`2 !== 0`).
   - `test\visual-fixture.test.cjs:79`: `standard MCP stdio client receives actual image content without Desktop Commander` (`true !== false`).
