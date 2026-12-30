# Maple Bridges, Adapters & Complete Tool Catalog

> **Scope:** Authoritative AI-agent technical reference for `E:\Projects\SemanticDesktopBridge-main` (`main` at `48cc2b0`).  
> **Primary Entry:** [`AGENTS.md`](../AGENTS.md) · **Feature Matrix:** [`MAPLE_FEATURE_MAP.md`](./MAPLE_FEATURE_MAP.md) · **Permissions:** [`PERMISSION_MODEL.md`](./PERMISSION_MODEL.md) · **Protocol:** [`PROTOCOL.md`](./PROTOCOL.md)

---

## 1. Subsystem Overview

Maple exposes local capabilities to AI clients (MCP Streamable HTTP `/mcp`, Remote OAuth `/mcp`, Control Center Coding Agent, MV3 Browser Extension, and stdio) through four distinct bridge families inside `packages/maple-gateway/src/`:

1. **Desktop Automation (4 layers):** NOCA Desktop (`:18000`) → Freefall (`:8765`) → Legacy WinApp (`maple_desktop`) → `desktop-agent.cjs`
2. **Browser Automation (4 layers + MV3 Extension):** NOCA Browser (`:8001`) → Isolated Playwright (`maple_browser`) → Existing Browser (`existing_*`) → `browser-agent.cjs` & `extension-bridge.cjs`
3. **Desktop Commander & Process Execution:** Legacy `dc-native-bridge.cjs` vs Native DC Parity Modules (`smart-edit.cjs`, `document-reader.cjs`, `search-sessions.cjs`, `terminal-agent.cjs`) vs `maple_host_job` / `maple_managed_process` / optional `maple_terminal`
4. **Media & Creative Adapters:** `windows-media-keys.cjs`, `ffmpeg-adapter.cjs`, `capcut-draft-reader.cjs`, and legacy `src/media/*`

---

## 2. Desktop Automation Bridges (4 Layers)

| Layer | Gateway Bridge / Module | Backend / Transport | Exposed Tools | Rank / Grant Mechanism | Status & Key Caveats |
|---|---|---|---|---|---|
| **1. Primary (NOCA Desktop)** | `src/adapters/noca-desktop-bridge.cjs` (`createNocaDesktopController`) | `packages/maple-noca-desktop` Python FastAPI over loopback HTTPS (`127.0.0.1:18000`) with self-signed CA + Bearer token | `maple_noca_status` (0), `maple_noca_windows` (1), `maple_noca_screenshot` (1), `maple_noca_snapshot` (1), `maple_noca_act` (3) | Shares Rank 3 `controlGrant` via `freefallController.checkControlGrant` wired in `src/hub-server.cjs` | **Primary.** SendInput + UIA, supports real modifier hotkeys (`["ctrl","t"]`), `stateId` binding, `idempotency_key`, `deadline_ms`, `expect`, `verifyAfter`, `staleObservation` & `cleanupUnknown`. Auto-starts on first call. |
| **2. App-Launch & Fallback (Freefall)** | `src/adapters/freefall-bridge.cjs` (`createFreefallBridge`, `createFreefallController`) | External `freefall-windows.exe` over loopback WS (`ws://127.0.0.1:8765/v1/session`, probe `/v1/freefall-probe`); PowerShell `App Paths`/`Get-Command` for `openApp` | `maple_freefall_status` (0), `maple_freefall_inspect` (1), `maple_freefall_act` (3), `maple_freefall_open_app` (3) | **Owns** the in-memory Rank 3 `controlGrant` (`grantControl`, `checkControlGrant`, `checkMediaControlGrant`, max TTL 30 min) | **Fallback + App Launcher.** `freefall-windows.exe` does **not** support `ctrl+`/`alt+` modifier hotkeys on Windows. `controls_only` default omits element `.value`. Shares `BLOCKED_PASSWORD_APPS` & `BLOCKED_INTERACTIVE_APPS` denylists with NOCA. |
| **3. Legacy WinApp / UIA Session** | `src/winapp-desktop-backend.cjs` + `src/desktop-session.cjs` + `src/desktop-rank-approval.cjs` | SHA-256-pinned `winapp.exe` v0.8.0 + runtime-compiled C# `MapleWindowInventory.exe` (`csc.exe`) + PowerShell `SendKeys` / `PrintWindow` | `maple_desktop` (actions: `list`, `list_windows`, `select`, `select_operate`, `inspect`, `act`, `verify`, `release`, `close`, `invoke`, `click_control`, `set_text`, `focus`, `press_key`, `screenshot`, `plan`) | `createDesktopRankApproval` (`desktop.toggle_checkbox` checkbox-group broker) + `requestExactApproval` | **Legacy.** `list`/`list_windows`/`plan` exposed on HTTP; mutating actions require `gatewayRankMode` (`MAPLE_OWNER_TRANSPORT_GRANT=1`) or exact local dialog. |
| **4. Specialist Agent Facade** | `src/modules/agents/desktop-agent.cjs` (`createDesktopAgent`) | Calls `gatewayRuntime.dispatchAgentTool('maple_desktop_observe', ...)` | `maple_desktop_status` (0), `maple_desktop_inspect` (1), `maple_desktop_act` (3), `maple_agent_desktop` (2) | `agentOrchestrator.dispatch` | **Broken dispatch:** `desktop-agent.cjs` dispatches `maple_desktop_observe`, which is **not registered** in `gateway-runtime.cjs` (the tool is `maple_desktop`), and `guarded_action` always returns `BLOCKED`. |

### Shared Rank 3 Denylists (`src/adapters/freefall-bridge.cjs`)
Both `noca-desktop-bridge.cjs` and `freefall-bridge.cjs` import and enforce:
- `BLOCKED_PASSWORD_APPS`: `1password`, `1password7`, `1password8`, `bitwarden`, `keepass`, `keepassxc`, `dashlane`, `lastpass`, `enpass`, `nordpass`, `protonpass`, `proton pass`, `authy`, `roboform`, `keeper`, `keychain`, `credentialuibroker`
- `BLOCKED_INTERACTIVE_APPS`: `windowsterminal`, `wt`, `cmd`, `powershell`, `pwsh`, `conhost`, `regedit`, `mmc`, `taskmgr`, `secpol`, `gpedit`
- `redactSensitiveText`: Redacts `.token`, `.env`, `.dpapi`, `.pem`, `.key`, `.pfx`, `.p12`, `id_rsa`, `id_ed25519`, `bootstrap`, `credentials`, `secrets`, `passwords`, `api_key`, and `bearer <token>` in window titles and UIA element fields.

---

## 3. Browser Automation Bridges (4 Layers + MV3 Extension)

| Layer | Gateway Bridge / Module | Backend / Transport | Exposed Tools | Rank / Grant Mechanism | Status & Key Caveats |
|---|---|---|---|---|---|
| **1. Primary (NOCA Browser)** | `src/adapters/noca-browser-bridge.cjs` (`createNocaBrowserController`) | `packages/maple-noca-browser` Python FastAPI over loopback HTTPS (`127.0.0.1:8001`), Chromium/Edge via `browser-use` + CDP | `maple_noca_browser_status` (0), `maple_noca_browser_tabs` (1), `maple_noca_browser_navigate` (3), `maple_noca_browser_act` (3) | Wired in `src/hub-server.cjs` to `freefallController.checkControlGrant`, checking candidates `[app, 'browser', 'chromium', 'chrome', 'msedge']` | **Primary.** Enforces `http:`/`https:`/`about:blank` URL allowlist (`validateBrowserUrl`; blocks `file:`, `javascript:`, `data:`). Actions: `get_state`, `get_content`, `click`, `type`, `scroll`, `scroll_to_text`, `back`, `refresh`, `get_dropdown_options`, `select_dropdown`, `new_tab`, `switch_tab`, `close_tab`, `cleanup`. |
| **2. Isolated Playwright QA / Public Read** | `src/scripts/maple-browser-tool.cjs` + `maple-local-browser-session.cjs` + `public-browser-rank.cjs` | Dedicated child Node process running Playwright (`1.64.1` optional in `-main`) with ephemeral nonpersistent context | `maple_browser` (`open`, `step`, `status`, `close`) + child `maple_browser_fixture` (0) + child `maple_browser_public_read` (2) | `createPublicBrowserRank` (`browser.public_open`, 15 min TTL) + `requestExactApproval` | **Optional/QA.** Fails closed if Playwright is absent. `maple_browser` requires monotonic `requestId` and `sessionId`/`pageId` binding. |
| **3. Existing Signed-In Browser Pairing** | `src/existing-browser-boundary.cjs` + `existing-browser-channel.cjs` + `existing-browser-pairing-ui.cjs` | Paired browser extension channel over loopback Control API | `maple_browser` (`existing_begin`, `existing_status`, `existing_step`, `existing_revoke`) | `createRankWideBroker` (`browser.existing_session`, Rank 3, 30 min TTL) + local pairing UI | **Active.** Scoped to exact `https://` `existingOrigins` (`<= 9`). `existingStep.op` supports `tabs`, `tab_open`, `tab_select`, `tab_close`, `dom_observe`, `dom_verify`, `dom_fill`, `dom_click`, `dom_submit` (DOM writes are Rank 3). Mutually exclusive with `maple_browser open`. |
| **4. Specialist Agent Facade** | `src/modules/agents/browser-agent.cjs` (`createBrowserAgent`) | Calls `gatewayRuntime.dispatchAgentTool('maple_browser', ...)` | `maple_browser_status` (0), `maple_browser_extract` (1), `maple_browser_act` (2), `maple_agent_browser` (2) | `agentOrchestrator.dispatch` | **Schema mismatch:** `browser-agent.cjs` sends `{ action: 'navigate' | 'verify_dom' | 'read' }` to `maple_browser`, whose schema only accepts `action: 'open' | 'step' | 'status' | 'close'`. |
| **MV3 Web AI Extension Bridge** | `src/modules/extension-bridge/extension-bridge.cjs` + `packages/maple-browser-extension` | Chrome/Edge MV3 Side Panel communicating over `/api/v1/extension-bridge/*` (`chrome-extension://` origin + `mext_` Bearer) | Bridges `UnifiedToolHub`, `SkillfulToolDispatcher`, and `AgentOrchestrator` via `maple-tool` / `maple-result` fenced blocks | Rank 0–1 auto-run (opt-in); Rank 2+ **always** requires explicit Side Panel approval (`ownerApproved === true`) | **Active.** Supports `deepseek`, `gemini-web`, `google-ai-studio`, `chatgpt-web`, `claude-web`, `generic`. Auto-pairs from `127.0.0.1:5173`. |

---

## 4. DC Native Bridge vs. Native DC Parity & Execution Modules

### 4.1 Legacy Sidecar vs. Native Parity Modules

| Module | File | Tools / Surface | Capabilities & Security Bounds |
|---|---|---|---|
| **Legacy DC Native Bridge** | `src/dc-native-bridge.cjs` | `maple_dc_status`, `maple_dc_submit`, `maple_dc_poll` | Read-only (`list`, `info`, `read`) facade over SHA-256-pinned `%LOCALAPPDATA%\Maple\third-party\local-desktop-commander\persistent-v1` (`dc-client.cjs`, `dc-service.cjs`, `dc-session.cjs`) confined to `local-dc-home`. No shell, writes, or general filesystem access. |
| **Smart Edit** | `src/modules/ai-agent/smart-edit.cjs` | Used by `maple_code_edit_file` | Preserves CRLF/LF EOL, enforces exact `expectedReplacements` (1..1000), never performs silent fuzzy writes; on miss, `findClosestBlock` runs Bloom-prefilter + trigram Jaccard + bounded Levenshtein (`MAX_SCAN_LINES=5000`, `MAX_NEEDLE_LINES=60`) to emit a scrubbed `diffHint`. |
| **Document Reader** | `src/modules/ai-agent/document-reader.cjs` | Used by `maple_code_read_file` | Pure-Node bounded extractor for `.docx`, `.xlsx`, `.pdf` (`MAX_DOCUMENT_FILE_BYTES=16 MiB`, `MAX_ZIP_ENTRIES=512`, `MAX_ENTRY_UNCOMPRESSED_BYTES=8 MiB`, `MAX_TOTAL_UNCOMPRESSED_BYTES=24 MiB`, `MAX_COMPRESSION_RATIO=100` zip-bomb defense, `isSensitivePath`, `scrubSecrets`). |
| **Search Sessions** | `src/modules/ai-agent/search-sessions.cjs` | Used by `maple_code_search` | Uses `rg --json` with pure-Node recursive fallback; ReDoS regex guard (`assertSafeRegex`); `SKIP_DIRS` + `isSensitivePath` filtering; paginated in-memory sessions (`TTL=5m`, `MAX_SESSIONS=20`, `MAX_SESSION_RESULTS=500`). |
| **Terminal Specialist Agent** | `src/modules/agents/terminal-agent.cjs` | `maple_terminal_sessions`, `maple_terminal_run`, `maple_terminal_bg_start`, `maple_terminal_bg_input`, `maple_terminal_bg_output`, `maple_terminal_bg_stop`, `maple_agent_terminal` | Workspace-confined sessions (`MAX_SESSIONS=12`) & background processes (`MAX_BG_PROCESSES=8`, `shell: false`, `BASELINE_ENV_KEYS` stripped env, bounded `2000`-line / `128 KiB` ring buffer, interactive `interactProcess` with `100..10000ms` wait & `60ms` coalesce). |

### 4.2 Overlapping Command & Process Execution Paths
Maple currently has **three** distinct process/command execution subsystems:
1. **`TerminalAgent` (`maple_terminal_*` in `UnifiedToolHub`):** Used by the built-in Coding Agent and Extension; excluded from HTTP `/mcp` writes (`HTTP_GRANTABLE_UNIFIED_WRITE_TOOLS` explicitly omits `maple_terminal_bg_*` and `maple_terminal_run`).
2. **Durable Jobs & Managed Processes (`maple_host_job` + `maple_managed_process`):** Backed by `durable-job-command.cjs`, `parallel-job-scheduler.cjs`, `durable-dev-check.cjs`, and `managed-processes.cjs` under `%LOCALAPPDATA%\Maple\owned-jobs-v1` / `managed-processes-v1`. Supports `requestKey` idempotency, detached worker supervision, byte-paged UTF-8/Base64 logs, cooperative scheduling, and recipe-pinned Rank 2 `start_dev` / `start_dev_batch`.
3. **Optional ConPTY Terminal (`maple_terminal` in `src/scripts/maple-terminal-gateway.cjs`):** Opt-in 51st catalog tool enabled only when `MAPLE_TERMINAL_ENABLED=1` and `MAPLE_TERMINAL_DEPENDENCIES` are supplied; coordinates mutual exclusion with `maple_browser` and `maple_managed_process`.

---

## 5. Media & Creative Adapters

| Adapter | File | Tools / Rank | Behavior & Known Gaps |
|---|---|---|---|
| **Windows Media Keys** | `src/adapters/windows-media-keys.cjs` | `maple_media_control` (Rank 2) | Dispatches fixed Win32 virtual media keys (`play_pause`, `next`, `previous`, `stop`, `mute`, `volume_down`, `volume_up`) via `powershell.exe` (`shell: false`, zero string interpolation). Over HTTP, gated by `freefallController.checkMediaControlGrant`. |
| **FFmpeg / FFprobe** | `src/adapters/ffmpeg-adapter.cjs` | `maple_media_probe` (Rank 0), `maple_media_ffmpeg` (Rank 2) | Typed operations (`trim`, `concat`, `extract_audio`, `thumbnail`, `transcode`) with `shell: false`, symlink/control-char rejection, `allowedRoots` containment (`activeRoot`, `~/Videos/Maple`, discovered repos), overwrite protection (`-n`), 120s–300s timeout. **HTTP gap:** `maple_media_ffmpeg` is in `STATIC_TOOLS` (`requiresApproval: true`) but omitted from `HTTP_GRANTABLE_UNIFIED_WRITE_TOOLS`, so it is **unreachable over HTTP `/mcp`** (works in Control Center / Coding Agent). |
| **CapCut Draft Reader** | `src/adapters/capcut-draft-reader.cjs` | `maple_capcut_drafts` (Rank 0) | Read-only scanner for `%LOCALAPPDATA%\CapCut\User Data\Projects\com.lveditor.draft` (`MAPLE_CAPCUT_DRAFTS_DIR` override); returns sanitized metadata (`folder`, `name`, `updatedAt`, `durationMs`, `trackCount`, `clipCount`) capped at 100 drafts. |
| **Legacy Media & Audio Review** | `src/media/mcp-media-bridge.cjs`, `src/media/mcp-audio-context.cjs`, `src/media/media-review.cjs` | `maple_media_review_catalog` (Rank 1), `maple_media_review_frames` (Rank 2), `maple_media_audio_context` (Rank 2) | Pre-authorized `MAPLE_MEDIA_REVIEW_ROOT` review packs (`review-<uuid>` / `audio-<uuid>`) with SHA-256 frame pinning and local Yes/No disclosure approval. Unavailable on HTTP (`httpAvailability: 'unavailable'`). |
| **Adapter Registry Staleness** | `src/adapter-registry.cjs` | `/api/v1/adapters` | `adapter-registry.cjs` still reports `media-playback` and `creative-apps` as `deferred` ("no runtime playback hooks enabled") despite `windows-media-keys.cjs`, `ffmpeg-adapter.cjs`, and `capcut-draft-reader.cjs` being shipped. |

---

## 6. Complete Tool Catalog & Verified Counts

### 6.1 Summary Counts (Verified at `48cc2b0`)

| Surface | Count | Composition |
|---|---|---|
| **Stdio Child (`src/child/server.cjs`)** | **18** (`9` in `MAPLE_W0_LEGACY_TOOLS=1` fallback) | Core diagnostics, fixtures, `maple_host_command`, `maple_host_output`, `maple_host_read_file`, `maple_task_read_grant`, `maple_command_permissions` |
| **Gateway Catalog (`src/authz-catalog.cjs`)** | **50** default (`+1` optional `maple_terminal`, `+1` `maple_agent_task` in Hub) | `18` child + `11` `maple_dev_*` + `9` `maple_project_*` aliases + `maple_rank_session` + `3` media/audio + `3` DC + `maple_feedback` + `maple_browser` + `maple_desktop` + `maple_host_job` + `maple_managed_process` |
| **Gateway Base HTTP Filtered (`filterHttpToolCatalog`)** | **20** (`httpDevWritesEnabled=false`) / **30** (`httpDevWritesEnabled=true`) | `maple_dev_*` + `maple_project_*` Tier B writes (`replace_text`, `create_file`, `git_stage`, `git_commit`, `git_push_review`, and `check` `node_test`/`npm_script`) require `httpDevWritesEnabled=true` |
| **`UnifiedToolHub` `STATIC_TOOLS`** | **53** (`30` read-only [23 R0 + 7 R1] + `23` write/control [16 R2 + 7 R3]) | Coding/Git (9), Terminal (6), Browser & NOCA Browser (7), Desktop & NOCA/Freefall (10), Media & CapCut (4), Personal Workspace (7), Skills/Plugins (4), Automation/Devices/Receipts (4), plus 2 legacy desktop/browser hooks |
| **`AgentOrchestrator.listTools()`** | **5** (`1` R0 + `4` R2) | `maple_agent_list` (0), `maple_agent_terminal` (2), `maple_agent_browser` (2), `maple_agent_desktop` (2), `maple_agent_delegate` (2) |
| **HTTP `/mcp` `tools/list` (Hub with `UnifiedToolHub` + `AgentMcpBridge`)** | **52** (`httpDevWritesEnabled=false`) / **72** (`httpDevWritesEnabled=true`) | `httpDevWritesEnabled=false`: `20` base + `1` `maple_agent_task` + `30` unified read-only + `1` `maple_agent_list` = **52**.<br>`httpDevWritesEnabled=true`: `30` base + `1` `maple_agent_task` + `30` unified read-only + `1` `maple_agent_list` + `10` `HTTP_GRANTABLE_UNIFIED_WRITE_TOOLS` = **72**. *(Federated `plugin_*` tools have `riskRank=2` and are omitted from HTTP `tools/list`.)* |

---

### 6.2 Gateway Child + Catalog Tools (`DEFAULT_REGISTERED_TOOL_NAMES` = 50 + 2 Optional/Hub)

| Tool Name | Source | Rank (`authz-catalog`) | HTTP Exposure (`false` / `true`) | Notes |
|---|---|---|---|---|
| `maple_status` | `child/server.cjs` | 1 (Low) | Always | Gateway & authenticated client grant status |
| `maple_repo_status` | `child/server.cjs` | 1 (Low) | Always | Sanitized Git status of Maple checkout |
| `maple_windows_diagnostic` | `child/server.cjs` | 1 (Low) | Always | Fixed Node/PS/Git/Docker/winget/TCP port check |
| `maple_media_status` | `child/server.cjs` | 1 (Low) | Always | Read-only Windows GSMTC Firefox media session state |
| `maple_playwright_preflight` | `child/server.cjs` | 1 (Low) | Always | Registered checkout Playwright config inspection |
| `maple_read_project_file` | `child/server.cjs` | 1 (Low) | Unavailable | `README.md` only in child (note: `authz-catalog` checks `args.path` while child requires `args.file`) |
| `maple_visual_fixture` | `child/server.cjs` | 1 (Low) | Always | Synthetic localhost visual fixture capture |
| `maple_browser_fixture` | `child/server.cjs` | 1 (Low) | Always | Synthetic localhost form fixture |
| `maple_browser_public_read` | `child/server.cjs` | 2 (Controlled) | Unavailable | Scoped public HTTPS root read via Playwright |
| `maple_foreground_app_status` | `child/server.cjs` | 1 (Low) | Unavailable | Foreground Windows app identity via UIA |
| `maple_window_inspect` | `child/server.cjs` | 1 (Low) | Unavailable | Bounded UIA structural roles for selected app |
| `maple_host_command` | `child/server.cjs` | 1 (`preview`) / 3 (`run`) | Unavailable | Caller-selected Windows exe with local Yes/No consent |
| `maple_host_output` | `child/server.cjs` | 2 (Controlled) | Unavailable | Paged stdout/stderr for `maple_host_command` |
| `maple_command_permissions` | `child/server.cjs` | 1 (Low) | Always (`status`, `revoke_all`) | HTTP `revoke_all` scopes to authenticated client only |
| `maple_host_read_file` | `child/server.cjs` | 2 (Controlled) | Unavailable | External file read with exact consent or `grantId` |
| `maple_task_read_grant` | `child/server.cjs` | 1 (`preview`/`status`/`revoke`) / 2 (`start*`) | Unavailable | Exact 4-read or directory read grants |
| `maple_owned_process` | `child/server.cjs` | 1 (`status`) / 2 (`start`/`stop`) | Unavailable | Disposable localhost preview fixture |
| `maple_demo_workflow` | `child/server.cjs` | 2 (`after=none`) / 3 (`shutdown_pc`) | Unavailable | Preview health workflow (never powers off PC) |
| `maple_dev_repos` | `gateway-runtime.cjs` | 1 (Low) | Always (`default`, `find`, `lookup`, `select`) | Repo discovery & per-client overlay selection |
| `maple_dev_git` (+ `maple_project_git`) | `gateway-runtime.cjs` | 1 (Low) | Always (`status`, `head`, `branches`, `worktrees`, `log`, `diff`, `staged_diff`) | Read-only Git inspection |
| `maple_dev_search` (+ `maple_project_search`) | `gateway-runtime.cjs` | 1 (Low) | Always (`files`, `text`) | Bounded repo search |
| `maple_dev_read_file` (+ `maple_project_read_file`) | `gateway-runtime.cjs` | 1 (Low) | Always | Line/byte-range UTF-8 read (`<= 8 MiB` files) |
| `maple_dev_replace_text` (+ `maple_project_replace_text`) | `gateway-runtime.cjs` | 2 (Controlled) | Tier B (`true` only) | SHA-256 CAS unique-substring edit |
| `maple_dev_create_file` (+ `maple_project_create_file`) | `gateway-runtime.cjs` | 2 (Controlled) | Tier B (`true` only) | Create-only file write |
| `maple_dev_check` (+ `maple_project_check`) | `gateway-runtime.cjs` | 1 (`git_diff_check`, `node_syntax`) / 2 (`node_test`, allowlisted `npm_script`) / 3 (other `npm_script`) | Always (`git_diff_check`, `node_syntax`) + Tier B (`node_test`, allowlisted `npm_script`) | Bounded repo syntax/test checks |
| `maple_dev_git_stage` (+ `maple_project_git_stage`) | `gateway-runtime.cjs` | 2 (Controlled) | Tier B (`true` only) | Stage 1–10 explicit paths with branch/HEAD check |
| `maple_dev_git_commit` (+ `maple_project_git_commit`) | `gateway-runtime.cjs` | 2 (Controlled, opt-in) | Tier B (`true` only) | Local commit on non-protected branch |
| `maple_dev_git_push_review` (+ `maple_project_git_push_review`) | `gateway-runtime.cjs` | 2 (Controlled, opt-in) | Tier B (`true` only) | Non-force push to `review/*` branch only |
| `maple_dev_edit_test_once` | `gateway-runtime.cjs` | 2 (Controlled) | Unavailable | One-shot edit + `node_test` approval |
| `maple_rank_session` | `gateway-runtime.cjs` | 1 (`status`, `preflight`, `revoke_all`) / 2 (`renew`) | Always (`status`, `preflight`, `revoke_all`) | HTTP `revoke_all` clears client grants/overlay only |
| `maple_host_job` | `gateway-runtime.cjs` | 1 (`list`) / 2 (`status`, `output`, `cancel`, `start_dev`, `start_dev_batch`) / 3 (`start`, `recover`) | Always (`list`) | Finite durable background jobs & batch checks |
| `maple_managed_process` | `gateway-runtime.cjs` | 1 (`list`, `list_reviewed`) / 2 (`status`, `output`, `stop`, `start_reviewed`, `start_project`) / 3 (`start`, `recover`) | Always (`list`, `list_reviewed`) | Persistent dev servers/watchers |
| `maple_browser` | `gateway-runtime.cjs` | 1 (`status`, `existing_status`, `revoke`, `existing_revoke`) / 2 (`open`, `step`, `existing_begin`, observe `existing_step`) / 3 (`dom_fill`, `dom_click`, `dom_submit`) | Always (`status`, `existing_status`) | Isolated Playwright + Paired Existing Browser |
| `maple_desktop` | `gateway-runtime.cjs` | 1 (`list`, `list_windows`, `inspect`, `verify`, `release`, `close`, `plan`) / 2 (`select`, `select_operate`, `focus`, `act`, `set_text`, `press_key`, `click_control`, `screenshot`) / 3 (`invoke`) | Always (`list`, `list_windows`, `plan`) | Legacy WinApp/UIA selected-window session |
| `maple_feedback` | `gateway-runtime.cjs` | 1 (`report`) / 2 (`list`, `get`, `summary`, `note`, `update`, `review`) | Always (`report`) | Sanitized append-only feedback tool |
| `maple_media_review_catalog` | `media/mcp-media-bridge.cjs` | 1 (Low) | Unavailable | Local review pack metadata share |
| `maple_media_review_frames` | `media/mcp-media-bridge.cjs` | 2 (Controlled) | Unavailable | SHA-256-pinned JPEG preview frame batch share |
| `maple_media_audio_context` | `media/mcp-audio-context.cjs` | 2 (Controlled) | Unavailable | Pre-generated audio transcript/metrics share |
| `maple_dc_status` | `dc-native-bridge.cjs` | 1 (Low) | Always | Pinned local DC sidecar status |
| `maple_dc_submit` | `dc-native-bridge.cjs` | 2 (Controlled) | Unavailable | Read-only DC home submit (`list`, `info`, `read`) |
| `maple_dc_poll` | `dc-native-bridge.cjs` | 2 (Controlled) | Unavailable | Poll DC sidecar task |
| `maple_terminal` *(optional 51st)* | `src/scripts/maple-terminal-gateway.cjs` | 1 (`status`, `read`) / 2 (`resize`, `close`) / 3 (`open`, `write`, `interrupt`) | Unavailable | Opt-in ConPTY interactive PowerShell (`MAPLE_TERMINAL_ENABLED=1`) |
| `maple_agent_task` *(Hub only)* | `agent-mcp-bridge.cjs` | N/A (`submit`, `status` via `maple_status` only) | Always (when `agentMcpBridge` attached) | Delegates single-step `maple_status` task to local/free provider |

---

### 6.3 `UnifiedToolHub` `STATIC_TOOLS` (53) + `AgentOrchestrator` (5)

| Tool Name | Domain | Risk Rank | HTTP Exposed? | Notes |
|---|---|---|---|---|
| `maple_code_repos` | `coding` | 0 | Yes (`false` & `true`) | List workspace root & discovered repos |
| `maple_code_list_files` | `coding` | 0 | Yes (`false` & `true`) | Recursive workspace directory listing |
| `maple_code_read_file` | `coding` | 0 | Yes (`false` & `true`) | Text + `.docx`/`.xlsx`/`.pdf` bounded read |
| `maple_code_search` | `coding` | 0 | Yes (`false` & `true`) | `rg` + pure-Node paginated search sessions |
| `maple_code_git_status` | `coding` | 0 | Yes (`false` & `true`) | `status`, `diff`, `staged`, `log` |
| `maple_code_edit_file` | `coding` | 2 | **No** (Coding Agent / Extension only) | Smart Edit (`applySmartEdit`) with diff preview |
| `maple_code_create_file` | `coding` | 2 | **No** (Coding Agent / Extension only) | Workspace-confined create/overwrite |
| `maple_code_git_stage` | `coding` | 2 | **No** (Coding Agent / Extension only) | Explicit path staging (`1..20` paths) |
| `maple_code_git_commit` | `coding` | 3 | **No** (Coding Agent / Extension only) | Local commit of staged changes |
| `maple_terminal_sessions` | `terminal` | 0 | Yes (`false` & `true`) | List TerminalAgent sessions & bg processes |
| `maple_terminal_bg_output` | `terminal` | 0 | Yes (`false` & `true`) | Paginated bg process stdout/stderr |
| `maple_terminal_run` | `terminal` | 2 | **No** (explicitly excluded) | Workspace-confined `shell: false` command |
| `maple_terminal_bg_start` | `terminal` | 2 | **No** (explicitly excluded) | Start managed bg process |
| `maple_terminal_bg_input` | `terminal` | 2 | **No** (explicitly excluded) | Write stdin to bg process & wait for output |
| `maple_terminal_bg_stop` | `terminal` | 2 | **No** (explicitly excluded) | Stop bg process |
| `maple_browser_status` | `browser` | 0 | Yes (`false` & `true`) | `BrowserAgent` status & sessions |
| `maple_browser_extract` | `browser` | 1 | Yes (`false` & `true`) | Calls `BrowserAgent.observe_dom` (note mismatch) |
| `maple_browser_act` | `browser` | 2 | **No** | Delegates to `BrowserAgent` |
| `maple_noca_browser_status` | `browser` | 0 | Yes (`false` & `true`) | NOCA Browser (`:8001`) readiness & exe path |
| `maple_noca_browser_tabs` | `browser` | 1 | Yes (`false` & `true`) | List NOCA Chromium tabs & active URL/title |
| `maple_noca_browser_navigate` | `browser` | 3 | **Yes** (`true`, grantable) | `http(s)`-only navigation; requires Rank 3 `controlGrant` |
| `maple_noca_browser_act` | `browser` | 3 | **Yes** (`true`, grantable) | NOCA Browser DOM/tab actions; requires Rank 3 `controlGrant` |
| `maple_desktop_status` | `desktop` | 0 | Yes (`false` & `true`) | `DesktopAgent` platform status |
| `maple_desktop_inspect` | `desktop` | 1 | Yes (`false` & `true`) | Calls `DesktopAgent` (`maple_desktop_observe` bug) |
| `maple_desktop_act` | `desktop` | 3 | **No** | Calls `DesktopAgent` |
| `maple_freefall_status` | `desktop` | 0 | Yes (`false` & `true`) | Freefall WS status & active Rank 3 `controlGrant` |
| `maple_freefall_inspect` | `desktop` | 1 | Yes (`false` & `true`) | Freefall UIA query (`windowsOnly` / `app`) |
| `maple_freefall_act` | `desktop` | 3 | **Yes** (`true`, grantable) | Freefall command batch (`1..20`); requires Rank 3 `controlGrant` |
| `maple_freefall_open_app` | `desktop` | 3 | **Yes** (`true`, grantable) | Launch Windows app by name; requires Rank 3 `controlGrant` |
| `maple_noca_status` | `desktop` | 0 | Yes (`false` & `true`) | NOCA Desktop (`:18000`) health & components |
| `maple_noca_windows` | `desktop` | 1 | Yes (`false` & `true`) | List NOCA window roots with capability tags |
| `maple_noca_screenshot` | `desktop` | 1 | Yes (`false` & `true`) | Capture screenshot & fresh `stateId` |
| `maple_noca_snapshot` | `desktop` | 1 | Yes (`false` & `true`) | Capture UIA tree (`@e1..`) & fresh `stateId` |
| `maple_noca_act` | `desktop` | 3 | **Yes** (`true`, grantable) | State-bound `click|move|drag|scroll|type|key|hotkey`; requires Rank 3 `controlGrant` |
| `maple_media_probe` | `media` | 0 | Yes (`false` & `true`) | Read-only FFprobe/FFmpeg media inspection |
| `maple_capcut_drafts` | `media` | 0 | Yes (`false` & `true`) | Read-only CapCut drafts summary |
| `maple_media_control` | `media` | 2 | **Yes** (`true`, grantable) | Windows virtual media keys; gated by `checkMediaControlGrant` |
| `maple_media_ffmpeg` | `media` | 2 | **No** (omitted from HTTP grantable set) | Typed FFmpeg ops; Coding Agent / Control Center only |
| `maple_personal_get_today` | `personal` | 0 | Yes (`false` & `true`) | Read Today intention, objectives, tasks, habits |
| `maple_personal_daily_summary` | `personal` | 0 | Yes (`false` & `true`) | Grounded My Maple daily briefing |
| `maple_personal_search` | `personal` | 0 | Yes (`false` & `true`) | Search My Maple items |
| `maple_personal_set_today` | `personal` | 2 | **Yes** (`true`, grantable) | Update Today intention & objectives (`<= 6`) |
| `maple_personal_upsert_task` | `personal` | 2 | **Yes** (`true`, grantable) | Create/update personal task |
| `maple_personal_checkin_habit` | `personal` | 2 | **Yes** (`true`, grantable) | Toggle/create daily habit |
| `maple_personal_upsert_note` | `personal` | 2 | **Yes** (`true`, grantable) | Create/update Markdown note |
| `maple_skillful_search` | `skills` | 0 | Yes (`false` & `true`) | Search Skillful skills/subagents/folders |
| `maple_skillful_get` | `skills` | 0 | Yes (`false` & `true`) | Read skill/subagent by slug |
| `maple_plugins_list` | `skills` | 0 | Yes (`false` & `true`) | List Skillful plugins & outbound MCP tools |
| `maple_plugins_call` | `skills` | 2 | **No** | Call `plugin_*` or `mcp.<server>.<tool>` |
| `maple_workflows_list` | `automation` | 0 | Yes (`false` & `true`) | List scheduled workflows |
| `maple_workflows_run` | `automation` | 2 | **No** | Trigger scheduled workflow by ID |
| `maple_devices_status` | `automation` | 0 | Yes (`false` & `true`) | Paired mobile devices, packages & queued actions |
| `maple_receipts_recent` | `automation` | 0 | Yes (`false` & `true`) | Recent Action Receipts (`1..30`) |
| `maple_agent_list` | `automation` *(orch)* | 0 | Yes (`false` & `true`) | List Terminal, Browser, Desktop specialist agents |
| `maple_agent_terminal` | `terminal` *(orch)* | 2 | **No** | Dispatch to `TerminalAgent` |
| `maple_agent_browser` | `browser` *(orch)* | 2 | **No** | Dispatch to `BrowserAgent` |
| `maple_agent_desktop` | `desktop` *(orch)* | 2 | **No** | Dispatch to `DesktopAgent` |
| `maple_agent_delegate` | `automation` *(orch)* | 2 | **No** | Multi-step plan (`<= 16` steps) across specialists |
