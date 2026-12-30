# Maple Permission & Authorization Model

> **Last reconciled:** 2026-12-30 (`main` · `48cc2b0`)
> **Key Modules:** `src/authz-catalog.cjs`, `src/authz-engine.cjs`, `src/policy-store.cjs`, `src/policy-evaluator.cjs`, `src/grant-store.cjs`, `src/rank-wide-broker.cjs`, `src/adapters/freefall-bridge.cjs`, `src/desktop-rank-approval.cjs`, `src/public-browser-rank.cjs`, `src/existing-browser-boundary.cjs`, `src/modules/ai-agent/unified-tool-hub.cjs`
> **Historical Baseline:** The November 2026 W1 49-tool route audit is preserved in [Section 7](#7-historical-w1-route-audit-baseline-2026-11-26).

---

## 1. Rank 0–4 Enforcement Model

Maple enforces a 5-tier capability model across `UnifiedToolHub` (`riskRank` 0–3), `authz-catalog.cjs` (`RISK_RANK` 1–3), and fail-closed `4` for unknown/unclassified tools:

| Rank | Meaning | Enforcement & Consent Rules | Representative Tools / Operations |
|---|---|---|---|
| **Rank 0 (Read / Discovery)** | Zero-mutation workspace, status, or catalog reads (`UnifiedToolHub`) | Auto-allowed after client auth & central policy check | `maple_code_repos`, `maple_code_list_files`, `maple_code_read_file`, `maple_code_search`, `maple_media_probe`, `maple_capcut_drafts`, `maple_personal_get_today`, `maple_agent_list` (23 `STATIC_TOOLS` + `maple_agent_list`) |
| **Rank 1 (Low / Bounded Observe)** | Bounded local/browser/desktop observation (`RISK_RANK.LOW`) | Auto-allowed (`AUTO_RANK1`) after identity, ownership, and central policy (`policy-evaluator.cjs`), unless policy sets `ASK` or `DENY` | `maple_noca_windows`, `maple_noca_screenshot`, `maple_noca_snapshot`, `maple_noca_browser_tabs`, `maple_freefall_inspect`, `maple_browser_extract`, `maple_desktop_inspect`, `maple_dev_git`, `maple_dev_read_file` (7 `STATIC_TOOLS` + Rank 1 catalog tools) |
| **Rank 2 (Controlled / Develop)** | Reversible scoped edits, allowlisted tests, media transport keys, workspace writes, specialist tools (`RISK_RANK.CONTROLLED`) | Reusable grants allowed per client/repo/recipe (`grant-store.cjs` & `rank-wide-broker.cjs`), **except** `tests.run` reusable grants require `autonomyMode === 'maximum'` + recipe hash, and MV3 Extension Rank 2+ always requires Side Panel click | `maple_dev_replace_text`, `maple_dev_create_file`, `maple_dev_check` (`node_test`/`npm_script`), `maple_dev_git_stage`, opt-in `git_commit`/`git_push_review`, `maple_code_edit_file`, `maple_terminal_run`, `maple_media_control`, `maple_media_ffmpeg`, `maple_personal_*` writes |
| **Rank 3 (Critical / Operate)** | Desktop UI input, app launching, NOCA Browser DOM/nav, signed-in DOM writes (`dom_fill|click|submit`), local git commit, arbitrary host commands, interactive terminal open/write (`RISK_RANK.CRITICAL`) | **Durable `grant-store.cjs` grants are NEVER allowed** (`rank3_never_reusable`). Uses either exact one-run Windows consent (`authz-engine.cjs`) or **in-memory** session-scoped Rank 3 grants (`freefall-bridge.cjs` `controlGrant` <= 30 min; `existing-browser-boundary.cjs` <= 30 min) | `maple_noca_act`, `maple_noca_browser_navigate`, `maple_noca_browser_act`, `maple_freefall_act`, `maple_freefall_open_app`, `maple_desktop_act`, `maple_host_command` (`run`), `maple_terminal` (`open`/`write`/`interrupt`), `maple_code_git_commit` |
| **Rank 4 (Unclassified / Blocked)** | Unknown tool names, malformed schemas, protected OS paths, shells/password managers | Always fails closed (`BLOCKED` / `DENIED`) | Unknown tools, `BLOCKED_PASSWORD_APPS`, `BLOCKED_INTERACTIVE_APPS`, UNC paths, symlinks/junctions |

---

## 2. Central Policy Evaluation (`policy-store.cjs` & `policy-evaluator.cjs`)

Every HTTP, stdio, and Control Center agent call passes through `authzEngine.evaluateCentralPolicy()` (`maple.policy/1`) in strict precedence order:
1. **Immutable Protected Path Guard (`volume-policy.cjs`):** Rejects UNC paths (`\\...`), symlinks/junctions, non-fixed volumes, and excluded OS/credential segments.
2. **Explicit Blocked Resources (`blockedResources`):** `path`, `app`, `command`, `domain`, `tool` blocks always return `DENY` and override any `ALLOW` rule.
3. **Global Feature Toggles (`features`):** `filesystem`, `terminal`, `browser`, `apps`, `screen`, `processes`, `network`, `jobs`, `automation` (`enabled | ask_only | disabled`).
4. **Independent Folder Rules (`folderRules`):** Independent `read`, `write`, `create`, `delete`, `execute`, `list` decisions (`allow | ask | deny`, omitted capabilities default to `deny`), with `inherit` support and `deny` override precedence. When `strictFolderDefaultDeny === false` (default), unconfigured paths return `FALLBACK_EXISTING` to defer to Rank 1–3 authorization.
5. **Autonomy Profiles (`autonomy`):** `strict`, `balanced` (default), `maximum` (with optional per-project overrides).

---

## 3. Rank 2 Dual Grant Layer & Quick Space Batch Grants

Maple currently maintains **two** Rank 2 grant stores that must be understood separately:

| Store / Broker | Backing & Persistence | Scope & Enforcement | Inspection & Issuance |
|---|---|---|---|
| **Capability Grant Store** (`src/grant-store.cjs`, `maple.grants/1`) | Durable JSON (`grants.json`), NTFS owner-only ACL, `ADMISSION` + `GRANT_STORE` locks, `globalEpoch`-bound | Validates client generation, `globalEpoch`, canonical repo/branch (blocks `main`, `master`, `production`, `release*`), and SHA-256 test recipe hashes (`verifyGrantForExecution`). `OWNER_GRANTABLE_CAPABILITIES`: `source.edit`, `tests.run`, `git.stage`, `git.commit`, `git.push_review`. | `POST /api/v1/security/grants/preview` & `POST /api/v1/security/grants` (`addGrants` atomic batch). In `maple_status`, reported as `capabilityStoreRecords` (`AUDIT_VISIBILITY_ONLY`) for HTTP repo tools. |
| **Rank-Wide Broker** (`src/rank-wide-broker.cjs`, `src/dev-rank-dispatcher.cjs`) | **In-memory process-only** (`maple.rank-wide-broker/0.3`), max 64 grants / 8 per principal, TTL 8h (Rank 2) / 30m (Rank 3) | Enforced at runtime (`ENFORCED_RANK2_BROKER` in `maple_status`) by `dev-rank-dispatcher.cjs` and `gateway-runtime.cjs` when `MAPLE_OWNER_TRANSPORT_GRANT=1`. | Control Center **Quick Space** (`PermissionsView.tsx`) & `POST /api/v1/security/workspace-grants` (`mintWorkspaceGrant` for single `repoId`, `repoIds[]`, or `folderPrefix` up to 50 discovered repos). |

---

## 4. HTTP `/mcp` Exposure & `HTTP_GRANTABLE_UNIFIED_WRITE_TOOLS`

- **Base Catalog Filtering (`authz-catalog.cjs` `getHttpToolExposure` + `gateway-runtime.cjs` `filterHttpToolCatalog`):**
  - `httpDevWritesEnabled = false` (default): Exposes **20** base tools (Tier A read-only / status / discovery).
  - `httpDevWritesEnabled = true` (`--enable-http-dev-writes` / `MAPLE_PHASE2_HTTP_DEV_WRITES=1`): Exposes **30** base tools (adds Tier B `maple_dev_*` / `maple_project_*` writes & bounded checks).
- **Unified Tool Hub Filtering (`gateway-runtime.cjs`):**
  - All **30** static read-only tools (`riskRank < 2`) + `maple_agent_list` (Rank 0) + `maple_agent_task` (`AgentMcpBridge`) are exposed on HTTP regardless of `httpDevWritesEnabled`.
  - Only the **10** tools in `HTTP_GRANTABLE_UNIFIED_WRITE_TOOLS` are exposed when `httpDevWritesEnabled = true`:
    1. `maple_freefall_act` *(Rank 3, requires `freefallController.checkControlGrant`)*
    2. `maple_freefall_open_app` *(Rank 3, requires `freefallController.checkControlGrant`)*
    3. `maple_noca_act` *(Rank 3, requires `nocaController.checkControlGrant` → delegates to `freefallController`)*
    4. `maple_noca_browser_navigate` *(Rank 3, requires `nocaBrowserController.checkControlGrant` + `http(s)` check)*
    5. `maple_noca_browser_act` *(Rank 3, requires `nocaBrowserController.checkControlGrant` + `http(s)` check)*
    6. `maple_media_control` *(Rank 2, requires `freefallController.checkMediaControlGrant`)*
    7. `maple_personal_set_today` *(Rank 2, requires `personalWorkspaceStore`)*
    8. `maple_personal_upsert_task` *(Rank 2, requires `personalWorkspaceStore`)*
    9. `maple_personal_checkin_habit` *(Rank 2, requires `personalWorkspaceStore`)*
    10. `maple_personal_upsert_note` *(Rank 2, requires `personalWorkspaceStore`)*
  - **Explicit exclusions from HTTP:** `maple_terminal_run`, `maple_terminal_bg_start`, `maple_terminal_bg_input`, `maple_terminal_bg_stop`, `maple_media_ffmpeg` (gap: omitted from `HTTP_GRANTABLE_UNIFIED_WRITE_TOOLS`), `maple_code_*` writes, `maple_plugins_call`, `maple_workflows_run`, and `maple_agent_{terminal,browser,desktop,delegate}` remain Control Center / Coding Agent / Extension-only.
  - **Resulting HTTP `tools/list` totals:** **52** tools (`httpDevWritesEnabled=false`) or **72** tools (`httpDevWritesEnabled=true`).

---

## 5. Rank 3 Runtime Grants & Specialized Brokers

1. **Shared In-Memory Rank 3 Control Grant (`src/adapters/freefall-bridge.cjs`):**
   - Managed via Control Center (`DesktopControlGrantPanel.tsx` → `GET|POST|DELETE /api/v1/freefall/control-grant`), TTL `1..30 min` (`MIN_CONTROL_TTL_MS = 60_000`, `MAX_CONTROL_TTL_MS = 1_800_000`), scoped to `clientId` + `apps` (`['*']` or specific app stems) + `allowMediaControl`.
   - Permanently blocks `BLOCKED_PASSWORD_APPS` (17 password managers) and `BLOCKED_INTERACTIVE_APPS` (11 shells/admin consoles: `windowsterminal`, `wt`, `cmd`, `powershell`, `pwsh`, `conhost`, `regedit`, `mmc`, `taskmgr`, `secpol`, `gpedit`).
   - Wired in `src/hub-server.cjs` as the shared Rank 3 grant provider for `nocaController` (`maple_noca_act`), `nocaBrowserController` (`maple_noca_browser_*` checking `[app, 'browser', 'chromium', 'chrome', 'msedge']`), `freefallController` (`maple_freefall_act`, `maple_freefall_open_app`), and `maple_media_control` (`checkMediaControlGrant`).
2. **Legacy Selected-Window Checkbox Broker (`src/desktop-rank-approval.cjs`):** Rank 3 `RankWideBroker` (`desktop.toggle_checkbox`, 3 min TTL) for exact reviewed WinApp checkbox groups.
3. **Public Isolated Browser Broker (`src/public-browser-rank.cjs`):** `RankWideBroker` (`browser.public_open`, 15 min TTL) for read-only public Playwright plans without personal profiles or credentials.
4. **Paired Existing-Browser Boundary (`src/existing-browser-boundary.cjs`):** Rank 3 `RankWideBroker` (`browser.existing_session`, 30 min TTL) scoped to `<= 9` explicit `https://` origins and one locally paired window.

---

## 6. Concurrency, Lock Ordering & Fail-Closed Invariants

- **Strict Lock Ordering (`src/file-lock.cjs`):** `ADMISSION (1) → GRANT_STORE (2) → OAUTH_STORE (3) → POLICY_STORE (4) → EXTENSION_BRIDGE`. Never inverted, preventing deadlocks across Hub and Control API processes.
- **Pre-Execution Audit (`src/authz-engine.cjs`):** Rank 2/3 decisions must write to `audit-log.cjs` before returning `ALLOW`; an unavailable audit log fails closed (`audit_log_unavailable`).
- **Interactive Windows OAuth Account-Linking Consent (`src/remote-oauth-gateway.cjs`):** When `--enable-remote-oauth` is active, `/oauth/authorize` requires explicit local owner approval via Maple's Windows Forms `TopMost` dialog (`Maple - Remote Account Linking Approval`) or Control Center pending-consent endpoint (`/api/v1/oauth/pending/:id/decide`) before minting an authorization code. Non-interactive sessions fail closed (`access_denied`).

---

## 7. Historical W1 Route Audit Baseline (2026-11-26)

> **Historical Notice:** The section below records the November 26, 2026 W1 49-tool route audit prior to UnifiedToolHub, NOCA Desktop/Browser, Freefall, Media/FFmpeg/CapCut, DC parity modules, and Control Center Rank 3 grants.

# Maple permission model — route audit and target contract

Decision date: 2026-11-26. This is an architecture contract, not a second status file or a grant registry. Runtime evidence and delivery checkpoints belong in PROJECT_STATE.md / ROADMAP.md. No policy change is implied by this document.

## Problem and evidence

Live predecessor: w1-multi-chat-fair-20261126, manifest SHA-256 0ea0b96967fa46096c3abedb71604a34cdd70bb96c755e284400f329b36237aa. 49 exposed tools. Static pinned-release route inspection (live-permission-route-audit.test.cjs) and connector descriptors were compared to maple_rank_session and maple_command_permissions status. Rank 2 was active, eligible actions exactly source.edit and tests.run (dev-rank-dispatcher.cjs:16,120,135-144). Legacy child command policy is independent: W1 command-policy.cjs (pin dc67beddca4327721c5d1ff3a17f6d405b3df566d90ed3d8be9757aa5a9d668b) auto-approves only fixed Node/Git version commands, allows exact source-pinned tests in two old roots to be remembered (20 minutes/8 uses), otherwise requests exact approval. Generic durable job starts have a separate exact-launch gate (durable-job-command.cjs:130), generic cooperative jobs have exact one-use consent. Reviewed services are not configured on the live host. General file-read grant is explicit content-pinned exact windows, not directory-wide Rank 1 (child/task-read-grants.cjs:94-135). Browser, desktop and media use separate scope/consent paths. Rank 2 status alone does not prove operational authority.

## Rank contract

- R1 OBSERVE: bounded non-sensitive reads, discovery, status, verification; automatic inside owner-enabled approved scopes; new private content disclosure requires explicit scoped consent. Never treat read-only as non-sensitive.
- R2 DEVELOP: scoped reversible local development writes, validated test/build execution, local asset creation, reviewed tool invocations, proposed scoped staging. One reusable locally approved development grant. Not permission for arbitrary interpreters, unreviewed installs, system changes, publishing, protected branches or production.
- R3 OPERATE: selected-window focus, reviewed app launch, approved input workflows, owned process lifecycle, bounded browser sessions. One reusable owner-approved operational scope, not every application, website or external consequence.
- R4 CRITICAL / UNCLASSIFIED: exact explicit decision only for destructive/irreversible, external publication/payment, security/elevation/credentials, production, unknown scripts and arbitrary effects. Unsupported operations remain blocked. Separate explicit user authorization for git commit/push/merge; local approval does not override conversation-level authorization.

Ranks identify capability classes; resource/target/scope are separate constraints. A lower numerical rank does not automatically grant all private data reads. Reuse existing broker, trusted target validation and scoped continuation; no caller-controlled approved flag, no keyword-only shell classification, no inferred requester identity. Existing transport is gateway-wide, not per chat/user attested. Grants are process-local, revoke/expiry and change of approved scope block future dispatch. Existing jobs are not silently stopped. Distinguish Maple approval, connector confirmation and Windows/application prompts; connector UI observations cannot be inferred from local logs.

## Live inventory (all 49 tool names; grouped aliases)

Names below omit the maple_ prefix. This is a classification inventory, not a proof that each route has been invoked or its full sub-action implementation verified. "Target" is the proposed authorization class, not current behavior. Where runtime route details have not been tested, preserve existing restrictions and verify before changing them.

| Tools | Current authorization path | Target |
|---|---|---|
| status, repo_status, windows_diagnostic, media_status, foreground_app_status, window_inspect, playwright_preflight, read_project_file | Fixed limited observation; foreground/app and registered-path limitations remain | R1 |
| dev_repos, dev_git, dev_search, dev_read_file; project_git, project_search, project_read_file | Validated checkout identity, scoped safe reads | R1 |
| dev_replace_text, dev_create_file; project_replace_text, project_create_file | Rank dispatcher source.edit, CAS/create-only and path preflight | R2 |
| dev_check, project_check | Rank dispatcher tests.run; typed validated check | R2 |
| dev_git_stage, project_git_stage | Legacy write grant, exact path/branch/HEAD; not in live R2 dispatcher | R2 explicit stage intent, review actual legacy route before integration |
| dev_git_commit, project_git_commit | Separate exact COMMIT consent | Exact publication-sensitive boundary; preserve explicit authorization |
| dev_git_push_review, project_git_push_review | Separate exact PUSH consent, review/* non-force | R4 exact external publication |
| dev_edit_test_once | Legacy exact edit-and-test task | Prefer existing R2 edit then typed check; preserve one-shot contract |
| rank_session, command_permissions | status / revoke_all; never creates authority | R1 status, owner-controlled revocation |
| host_command | preview no execution; run fixed auto diagnostic, exact source-pinned reuse, or fresh approval | R1 preview/fixed reads, R2 reviewed dev execution, R3 reviewed operations, R4 opaque |
| host_output | read bounded owned run; discard exact output handle | R1 scoped read, explicitly requested owned-output cleanup; no arbitrary file deletion |
| host_read_file | exact read or task grant | R1 bounded approved non-sensitive read scope; private exact disclosure |
| task_read_grant | preview/status/revoke; start exact 4-read plan with content pins | R1 scope lifecycle; reuse only approved target/content |
| host_job | start_dev / start_dev_batch R2; generic start exact/repeat recipe, cooperative exact one-use; list/status/output/cancel/recover see below | R2 typed checks, R3 reviewed finite operation, R4 unclassified; owned control handles |
| managed_process | start exact/repeat; start_reviewed configured recipe + R3 broker; list/list_reviewed/status/output/stop/recover see below | R3 scoped owned lifecycle, R1 observation, R4 unknown launch |
| owned_process | Fixed disposable preview start/status/stop | R3 scoped fixture lifecycle; R1 status |
| demo_workflow | Fixed disposable workflow; shutdown preview only | R3 fixture lifecycle, no shutdown authority |
| browser_fixture, browser_public_read, visual_fixture | Fixed synthetic or approved public read workflows; no personal profiles | R1 reviewed read/synthetic image, R3 fixture execution |
| browser | Isolated open explicit plan (public plan has scoped rank broker); existing_begin separate rank + pairing; steps within session | R3 scoped operation; R1 bounded observation/disclosure under approved session |
| desktop | select exact R1, inspect/verify selected scope; act reviewed checkbox group or exact; set_text exact R3; invoke exact R4; release | R1 observe, R3 reviewed operation, R4 uncertain critical action |
| media_review_catalog, media_review_frames, media_audio_context | Fresh exact local share approval; frames content pinned, audio transcript disclosure | R1 content-scoped disclosure; no standing blanket media access |
| dc_status, dc_submit, dc_poll | Isolated read-only sidecar status/list/info/read/poll; exact approval behavior of submit to verify | R1 approved isolated read scope |

### Sub-action boundaries

- Host jobs: list/status/output observe existing owned records; cancel only exact owned handle (including waiting ticket); recover separate local authorization to regain handle; start_dev_batch two independent admissions, no atomicity; generic start and repeat_exact remain exact with actual recipe preflight. Resource concurrency is not authorization.
- Managed processes: list/list_reviewed/status/output R1 within owned records; stop exact owned job only; recover exact owner consent, start_reviewed uses locally configured recipe group; unknown start remains exact; never global PID kill. Reviewed-service group currently unavailable.
- Browser: open public or disposable local plan; existing_begin local pairing, selected window and allowed origins. status/existing_status read; close/existing_revoke scoped cleanup. step inspect/observe/layout/expect_visible/expect_text/expect_json/discover/tabs/screenshot = scoped observation; navigate/viewport/fill/click/click_ref/fill_ref/press_ref/scroll_ref/scroll/fill_test_password/tab_open/tab_select/tab_close = scoped operation, actual plan preflight still required. Synthetic password only, method-specific local test API rules, public read-only network restrictions, no real credentials or production. Existing_step only tabs/tab_open/tab_select/tab_close within existing-session scope; cannot close pre-existing tabs.
- Desktop live: list opaque refs, select exact, inspect and verify selected scope, act reviewed checkbox transition, set_text exact expected nonsecret text, invoke exact uncertain effect, release clears scope. Staged candidate adds focus (scoped R3), press_key/click_control (exact R4), screenshot (exact R1); source-only select_operate combines selection and optional reusable focus. These additions are not live. Selected-window title changes invalidate scope; actual input and capture acceptance pending.
- Task read grant: exact bytes, path, range, expiry and use count; no arbitrary read permission. User can revoke without expanding grant.
- DC submit: list/info/read only; poll own task, status sidecar; no shell or arbitrary file access.
- Git read status/head/branches/worktrees/log/diff/staged_diff; dev_repos list/lookup/select identity only; check node_syntax/node_test/git_diff_check/npm_script, actual accepted finite typed subset node_test/npm_script. All paths and repo resolution still verified. No silent commit/push.

## Implementation priority

B2 first: route guidance and equivalence review for generic commands that duplicate existing typed checks. Prefer typed start_dev/dev_check, not repeated generic exact launches. Only normalize when executable, argv, cwd, deadline, resource and replay semantics are equivalent; do not silently change an explicitly requested exact approval into a rank grant. Existing generic path remains available. Add policy regression cases for equivalent operations, malformed/opaque commands and grant revocation. Do not build a second execution engine.

B3: expand reviewed local development command and read scopes using existing validated project/root and source preflights; inventory stage and one-shot legacy paths. Do not grant arbitrary shell based on executable name. Preserve source/CAS and explicit Git publication restrictions.

B4: combine scoped operational session entry and routine actions; prefer select_operate and existing reviewed service/public/browser scope, improve no-repeat behavior for approved recipes. Unknown shortcuts/clicks are app-specific and cannot be made universally harmless by a key or label allowlist. Private image/audio disclosure remains separate until a content-scoped review policy is validated.

B5: test real gateway decisions, expiry/revoke, pending decisions, rank reuse across chats, refusal on scope drift, critical exact decisions and connector-vs-host prompt attribution. Then one combined handover, live acceptance after the owner explicitly allows desktop disturbance. No restart, approval popup or actual desktop effects during quiet work.

## Acceptance

A representative multi-chat development workflow should edit/create, run typed checks, build, observe output and repeat within one valid approved scope without new Maple dialogs. A reviewed operational workflow should start, use and stop an owned scope without repeated approval inside that scope. New authority, critical action and private disclosure must still be explicit. Verify live grant, actual route, receipt and effect; mock tests alone are not acceptance. Record observed prompt type, route, reason and whether reuse failed. Connector and Windows prompts may still appear independently; do not claim to eliminate them.

## Interactive Windows OAuth Account-Linking Consent

When `--enable-remote-oauth` is active, remote OAuth 2.1 account linking (`/oauth/authorize`) requires explicit local owner approval via Maple's Windows Forms `TopMost` dialog (`Maple — Remote Account Linking Approval`) before any authorization code is issued.

- **Why interactive desktop access is required:** The approval dialog is a local OS-level trust boundary rendered directly on the signed-in owner's Windows desktop (`WinSta0\Default`) outside the browser and outside the remote AI client's control.
- **Why background processes cannot display the dialog:** A process launched in a non-interactive Windows session (such as a detached background runner, headless SSH session, scheduled task without interactive logon, or Windows Session 0 service) has no access to the interactive desktop station. Even when `powershell.exe` starts, the Windows Forms window cannot appear to the owner.
- **Fail-closed behavior when the owner is unavailable:** Consent requests enforce a bounded timeout (30 seconds) with `Deny` as the default action. If the dialog cannot be shown or the owner does not explicitly click Approve, the gateway fails closed (`oauth_authorize_denied` with `owner_consent_timed_out` or `owner_declined`), redirects back with `access_denied`, and never mints an authorization code or token.
- **Never bypass human consent:** Remote OAuth account linking binds an external cloud client to a local Maple client identity (`gemini-web`). Automatic approval, headless bypass flags, or accepting consent from untrusted HTTP parameters would allow silent remote account takeover and are strictly prohibited.
- **Requirement for future Windows service / tray architecture:** If Maple is later run as a background Windows service (Session 0), the service must NOT attempt to spawn UI dialogs directly or weaken consent. Instead, it must pair with a dedicated interactive user-session tray/UI broker running in the signed-in owner's desktop session that receives consent prompts over authenticated local IPC and fails closed whenever no interactive broker is connected.
