# Maple Security Architecture & Threat Boundaries

> **Authoritative Security Baseline · Branch `main` (`48cc2b0`) · 2026-12-30**
> This section documents the active security controls and honest limitations verified in `E:\Projects\SemanticDesktopBridge-main`. Historical October–November 2026 SDB / Desktop Commander Remote security notes are preserved below in Section 2 for traceability.

---

## 1. Current Maple Security Architecture

### 1.1 Loopback-Only Network Surface & DNS-Rebinding Guards
- Every local Maple listener binds exclusively to `127.0.0.1` (refusing non-loopback `host` configuration at startup):
  - **Hub MCP (`hub-http.cjs`):** `127.0.0.1:47821` (`/mcp`, `/health`)
  - **Remote OAuth Front-Door (`remote-oauth-gateway.cjs`):** `127.0.0.1:47822`
  - **Control API (`control-api.cjs`):** `127.0.0.1:47823` (`/api/v1/*` + Control Center `dist/`)
  - **Supervisor Lifecycle (`supervisor-control-server.cjs`):** `127.0.0.1:47824` (`/lifecycle/*`)
  - **Control Center Vite UI (`vite.config.ts`):** `127.0.0.1:5173`
  - **NOCA Desktop (`noca-desktop-bridge.cjs`):** `127.0.0.1:18000` (HTTPS)
  - **NOCA Browser (`noca-browser-bridge.cjs`):** `127.0.0.1:8001` (HTTPS)
  - **Freefall WS Bridge (`freefall-bridge.cjs`):** `ws://127.0.0.1:8765/v1/session` (`/v1/freefall-probe` closes with RFC 6455 code `1008`)
- `hub-http.cjs`, `control-api.cjs`, and `supervisor-control-server.cjs` validate `Host` and `Origin` headers against exact bound loopback origins (`isValidLoopbackHost`, `isValidLoopbackOrigin`) to block DNS rebinding and cross-origin browser requests.
- `unified-local-supervisor.cjs` strips `CONTROL_PLANE_API_KEY` from Hub and UI child environments (`buildNonTunnelEnv`).

### 1.2 Per-Client Hub Authentication, NTFS ACLs & Grant Isolation
- **Token Store (`src/hub-tokens.cjs`):** Provisions per-client tokens (`maple_hub_<64-hex>`) and stores only SHA-256 hashes + `generation` counters in `%LOCALAPPDATA%\Maple\hub-clients.json`. Authentication uses `crypto.timingSafeEqual`.
- **Windows Owner-Only ACLs:** `applyOwnerOnlyAcl` and `verifyOwnerOnlyAcl` invoke `icacls.exe` (and `whoami.exe /user`) to restrict token, grant, policy, and credential files to the current user SID (plus `NT AUTHORITY\SYSTEM` and `BUILTIN\Administrators`), rejecting symlinks, junctions (`volume-policy.cjs:verifyNoSymlinkAncestors`), and UNC paths.
- **Session & Principal Isolation (`gateway-runtime.cjs`):** Authenticated client identity (`clientId`, `generation`, `transport`) is bound per request via `AsyncLocalStorage` (`requestIdentityStore`). Client-supplied owner/approval fields are never trusted. Revoking a client increments `generation` and evicts active HTTP/OAuth sessions and repo overlays.
- **Lock-Ordered Grant Persistence (`src/authz-engine.cjs`, `src/grant-store.cjs`, `src/file-lock.cjs`):** Revalidates client generation, `globalEpoch`, `policyVersion`, canonical repo/branch (`PROTECTED_BRANCHES` blocked at Rank 2+), and SHA-256 approval digest inside `ADMISSION` lock before writing `grants.json`.

### 1.3 Owner Control API, Supervisor Lifecycle & Local Consent
- **Control API (`src/control-api.cjs`):** Uses a per-run bootstrap token (`mctl_*` in `maple-control-bootstrap.token`, unlinked on clean shutdown) exchanged at `/api/v1/auth/session` for an `HttpOnly; SameSite=Strict; Path=/api/v1` cookie (`maple_ctl_sid`, max 16 sessions) and an in-memory per-session `X-Maple-Csrf` header required on mutations.
- **Local Windows Consent Dialogs (`local-rank-approval.cjs`, `ranked-exact-approval.cjs`):** Rank 2+ MCP approvals and Remote OAuth account linking launch TopMost Windows Forms dialogs via `powershell.exe -NoProfile -NonInteractive -Sta -EncodedCommand`, reading exact prompt lengths from stdin with `AcceptButton` defaulted to Deny.
- **Supervisor Lifecycle (`supervisor-control-server.cjs`, `lifecycle-proxy.cjs`):** Uses a per-run 256-bit `supervisor-control.token` kept server-side in Vite's `/supervisor` proxy (never exposed to browser JS). Mutating routes require `X-Maple-Lifecycle: 1` and `{"confirm":true}` (except `start`).

### 1.4 Remote OAuth 2.1 Front-Door (`remote-oauth-gateway.cjs`)
- Validates `Host` against the configured public tunnel hostname (421 Misdirected Request otherwise).
- Restricts Dynamic Client Registration (`/register`) to `ALLOWED_REMOTE_REDIRECT_HOSTS` (`oauth-validation.cjs`) and enforces PKCE `S256` + RFC 8707 `resource` indicators.
- Requires explicit Windows or Control Center owner consent (`requestOAuthLinkApproval` / `decidePendingConsent`) to link a remote OAuth app to a specific local Maple `clientId`, distinguishing account linking from tool grants.
- Applies per-endpoint rate limiting (`oauthRateLimitPerMin = 60`, `mcpRateLimitPerMin = 240`).

### 1.5 Encrypted Credential Storage & Secret Scrubbing
- **AI Provider Vault (`src/provider-credential-store.cjs`):** Encrypts each API key with AES-256-GCM (random 96-bit IV, AAD bound to `maple.ai-providers/1:<providerId>:<credentialId>:v<keyVersion>`) using a 256-bit master key protected by Windows DPAPI (`DataProtectionScope.CurrentUser`) in `provider-master.dpapi`. Fails closed if the master key is missing or corrupted when credentials exist.
- **Tunnel Secret Store (`src/tunnel-credential-store.cjs`):** Protects `CONTROL_PLANE_API_KEY` with Windows DPAPI (`maple.control-plane-tunnel/1`) and owner-only NTFS ACLs in `control-plane-tunnel.dpapi`.
- **Output & Path Redaction:** `scrubSecrets()` strips known secret values and token/key prefixes (`sk-`, `AIza`, `mhub_`, `mctl_`) from tool results, agent messages, and error logs. `SENSITIVE_FILE_RE` / `isSensitivePath` in `unified-tool-hub.cjs`, `document-reader.cjs`, `search-sessions.cjs`, and `dc-native-bridge.cjs` block `.env*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.dpapi`, `id_rsa`, `id_ed25519`, `*.token`, `hub-clients.json`, `oauth-store.json`, `ai-providers.json`, `credentials.json`, and `secrets.json`.

### 1.6 NOCA Desktop & Browser HTTPS + Rank 3 Safety Controls
- **CA-Verified Loopback HTTPS + Bearer (`noca-desktop-bridge.cjs`, `noca-browser-bridge.cjs`):** Both Python FastAPI services (`packages/maple-noca-desktop` on `:18000`, `packages/maple-noca-browser` on `:8001`) require `NOCA_SERVICE_TLS_CERT_FILE`, `NOCA_SERVICE_TLS_KEY_FILE`, and `NOCA_SERVICE_AUTH_TOKEN_FILE` (`service_transport.py`, `auth.py`, `http_auth/middleware.py`). Bridges verify the service against the local `caPem` certificate (`cert.pem`), send `Authorization: Bearer <token.txt>`, and set `NOCA_SERVICE_AUTH_PUBLIC_DOCS=false`.
- **Rank 3 Denylists & Privacy Defaults (`freefall-bridge.cjs`, `noca-desktop-bridge.cjs`):**
  - `BLOCKED_PASSWORD_APPS`: permanently blocks password managers (`1password`, `bitwarden`, `keepass`, `keepassxc`, `dashlane`, `lastpass`, `enpass`, `nordpass`, `protonpass`, `authy`, `roboform`, `keeper`, `keychain`, `credentialuibroker`).
  - `BLOCKED_INTERACTIVE_APPS`: permanently blocks shells and system admin tools from Rank 3 desktop/app-launch automation (`windowsterminal`, `wt`, `cmd`, `powershell`, `pwsh`, `conhost`, `regedit`, `mmc`, `taskmgr`, `secpol`, `gpedit`).
  - Window titles and accessibility strings are scrubbed via `redactSensitiveText()`; `snapshot()` and `queryAx()` default to `detail = 'controls_only'` (`sanitizeNodes`, `filterAxElementsByDetail`), omitting text/field values unless `detail = 'full'` is requested.
  - `noca-desktop-bridge.cjs` binds mutations to a fresh `stateId`, supports `idempotency_key` and `deadline_ms`, detects `STALE_OBSERVATION_CODES`, and surfaces `cleanupUnknown` / `UNKNOWN` rather than retrying blindly.
- **NOCA Browser URL Scheme Validation (`noca-browser-bridge.cjs`):** `validateBrowserUrl()` allows only `http:`, `https:`, and `about:blank` — blocking `file:`, `javascript:`, `data:`, and malformed URLs before navigation or tab creation.

### 1.7 MV3 Extension Bridge, Workspace Confinement & Typed Media Safety
- **Extension Bridge (`extension-bridge.cjs`, `packages/maple-browser-extension`):** Restricts pairing to valid extension origins (`EXTENSION_ORIGIN_RE`), uses single-use 5-minute `MPL-...` codes exchanged for SHA-256-hashed `mext_...` tokens, defaults `autoRunReadOnly` to `false`, and requires explicit Side Panel owner approval (`ownerApproved === true`) for any Rank >= 2 tool. `site-adapters.js` never uses `innerHTML`.
- **Workspace & Execution Hardening:** `UnifiedToolHub` (`resolveSafePath` + `fs.realpathSync`) and `TerminalAgent` (`resolveWithinWorkspace` + `buildSafeEnv` + `shell: false`) confine file/search/command operations to workspace boundaries. `smart-edit.cjs` performs fuzzy matching (`findClosestBlock`) strictly for diagnostics on failed exact matches (never silent fuzzy writes). `document-reader.cjs` enforces a 16 MiB file cap, 512 ZIP entries, 8 MiB/24 MiB decompression caps, and a 100x compression-ratio zip-bomb check. `ffmpeg-adapter.cjs` uses `shell: false`, strict operation enums, `allowedRoots` containment, and overwrite refusal unless `overwrite === true`.

### 1.8 Honest Security Gaps & Current Limitations
1. **Not an OS Sandbox:** Approved commands, npm scripts, `terminal-agent.cjs` runs, and desktop UI actions execute under the logged-in Windows user account with normal user privileges.
2. **Shared In-Memory Rank 3 Grant Coupling:** `hub-server.cjs` wires `nocaController` and `nocaBrowserController` to `freefallController.checkControlGrant`. `nocaBrowserController` also matches against `['browser', 'chromium', 'chrome', 'msedge']`, and `grantControl()` permits `apps: ['*']` when explicitly selected by the owner (subject to permanent denylists and 1–30 minute TTL).
3. **Standalone Dev Preview Session (`dev-embedded-gateway.cjs`):** When `vite dev` runs standalone without an external Hub, `allowDevPreviewSession` exposes `/api/v1/auth/preview-status` and `/api/v1/auth/preview-session` for local dev sign-in on `:5173`/`:47823` (disabled in production Supervisor/Hub launches).
4. **Catalog & Adapter Drift:** `maple_media_ffmpeg` (`riskRank: 2`) is excluded from `HTTP_GRANTABLE_UNIFIED_WRITE_TOOLS` (always blocked over HTTP MCP); `desktop-agent.cjs` and `browser-agent.cjs` send unaligned action payloads to `maple_desktop_observe` / `maple_browser`; and `adapter-registry.cjs` still reports `media-playback` and `creative-apps` as `deferred`.
5. **Mobile Companion (`packages/maple-android`):** Currently **ON HOLD**; remote mobile connectivity is disabled by default in `device-registry.cjs`, and unrevoked mobile devices rely on explicit owner-approved LAN/tunnel transport.

---

## 2. Historical Security Baseline (October–November 2026)

> The sections below preserve the original October–November 2026 SDB / Desktop Commander Remote security policy records (`v4` and `v3`). They describe the historical CLI/Power bridge era prior to Maple's self-contained Hub, Control API, OAuth Gateway, and NOCA services.

# Maple security policy v4 — bounded local computer-use

**2026-11-02 Playwright CLI security supplement:** The locally installed CLI exposes browser actions including `eval`, CDP attach, tabs, storage/cookies, network-body inspection, file uploads and downloads. These are **capabilities to exclude** from any future generalized Maple tool interface, not permissions implied by installing Playwright. B2 trials must use **owned temporary isolated browser profiles, named sessions, exact loopback origins, explicit task authorization, short time/step/output limits, no personal Firefox/Chrome attach and no credential reuse**. **B2.1 ten test-only isolated sessions passed 280/280 fixture checks, with one independent POST per run, exact active-tab guard, refusal after numeric tab-index reuse and cleaned session/artifacts**, but NO independent egress firewall, durable CDP identity/restart, orphan-process audit or host-isolation proof ([evidence](evidence/MAPLE_B21_SERIAL_SESSION_RELIABILITY_20261102.md)). Never rely on an in-script or CLI origin check alone as a host sandbox. Do not blindly retry after a potentially committed browser write; verify idempotency/authoritative state first. **Independent Desktop Commander host bypass remains unmitigated, so R2/P4 general `act` HOLD remains mandatory.** [Browser decision and negative gates](BROWSER_ADAPTER_DECISION_AND_PLAN_20261102.md) · [Outcome requirement](PROJECT_STATE.md).

**ACTIVE, 2026-10-31:** Windows-first ChatGPT Web -> Desktop Commander -> local Maple CLI. The prior v3 device-pairing/Android policy is retained below as **historical future research**, not needed for the current CLI. Source, filenames, browser DOM, UIA labels, screenshots, clipboard contents and application data are UNTRUSTED input, never commands or permissions.

## Threat boundaries and requirements

- **No claimed Desktop Commander sandbox:** Maple verifies scopes for commands executed *through Maple*. Independent Desktop Commander terminal/file tools remain available to the ChatGPT connector and outside Maple policy. Restrict actual risk with least-privilege process/session and user consent where supported; never claim to harden the whole connector by validating Maple JSON.
- **Observation privacy:** default foreground-only, no password or input-field values, no screenshots, minimal action labels, bounded tree depth/node count/UTF-8 bytes, short deadline. WinApp CLI `inspect` and browser DOM can reveal values by default, so treat upstream output as sensitive and require a scoped/redacted adapter before remote display. Protect browser cookies/tokens/account pages and filesystem project secrets.
- **Action authorization:** locally approved task/app/window identity (PID, HWND, process start + fresh foreground check), expected operation/parameters, side-effect class, expiry and precondition. Do not accept model text, page instructions, selector from UI content or previous snapshot IDs as a grant. Deny ambiguous matches, stale controls, wrong focus, unexpected modal or privilege/elevation transitions.
- **Input control:** UIA Invoke/Toggle might have side effects without mouse injection; inspect allowed patterns and operation type. Raw mouse/keyboard gestures require an unlocked interactive session, DPI/monitor/zoom verification and separate approval. No secure-desktop/UAC bypass. Human mouse/keyboard takeover stops further inputs.
- **Privacy of evidence:** keep redacted status/receipt code and minimal timestamp/identifier. Avoid full screenshots, document content, secret values, raw prompts or persistent whole-desktop logs. Region screenshots require explicit consent and must actually be transferred to ChatGPT if vision reasoning is required; path-only JSON does not disclose the image itself.
- **Uncertain outcomes:** operation return code is not proof; local read-only postcondition recheck required. After timeout/crash/connection loss, use UNKNOWN; reconcile state before considering retry. No blind repetition for send, purchase, delete, save/overwrite or other side effects. Human approval is bound to the *exact* irreversible action.
- **Isolation:** start in owner's unprivileged interactive session for observable UI. A future helper may use a separate restricted process; do not create a privileged background service, remote listening port, browser debugging endpoint, agent plugin or firewall rule by default.

## P1 implemented read-only boundary (2026-10-31)

The new `scripts/maple-cli.ps1` accepts only exact foreground PID/HWND/process-start-scoped `inspect`, `find` and **deny-all** `act -DryRun`. Its fixed WinApp CLI subprocess performs `ui inspect` only. The serialized response excludes input values, window titles and WinApp's unfiltered tree; action-control labels are **hidden by default** and optional via `-IncludeLabels`. Opting in to labels may reveal private or malicious application text: this is **data, never instructions or permission**, and a regex redaction rule is not a comprehensive privacy or prompt-injection defense. No local owner-grant issuer, input dispatcher, verifier, stop/takeover mechanism or security isolation around separate Desktop Commander tools exists.

P1's stdout budget is bounded, but Windows Job Object process-tree cleanup, stderr memory under hostile tools, real-app provider failures, focus oscillation, injected UI text and real-world approval workflows are **not fully verified**. Do not enable input just because the read-only synthetic tests pass. See [P1 evidence](evidence/P1_MAPLE_READONLY_20261031.md).

## P1B planning-only policy simulation (2026-10-31)

`scripts/maple-plan-policy.ps1` is deterministic and **cannot authorize or perform** OS input. It checks exact target identity, observation freshness, unique match, typed allowed role/action/outcome, node truncation and hypothetical stop/takeover/dialog/replay guard signals. `-Operation plan` in the existing CLI uses it only after a fresh foreground read. All previews have `executionAllowed=false` and require a future trusted local approval issuer and independent verification. Simulated stop/takeover/replay flags are NOT actual live detectors, and model-supplied `approved`/`grant` claims have no authority. SHA-256 label fingerprints are **not signatures or secrets**. See [P1B evidence](evidence/P1B_PLAN_POLICY_20261031.md).

## P1C local review UX (2026-10-31)

`scripts/maple-local-review.ps1` can show a bounded, opt-in Windows Forms review prompt only after a fresh P1B plan validates the exact target and typed operation. It implements Cancel, expiry, and PID/HWND/process-start liveness checks before/after the dialog. It **always** returns `authorization=NOT_ISSUED` and `execution=NONE`; clicking the local button is **not a trusted execution grant**. No stable approval credential, action executor or process-isolated consent broker exists. The prompt itself changes foreground focus, so a later action must independently re-inspect the target after consent.

**No security isolation claim:** Desktop Commander already has broad same-account process access and can potentially synthesize dialog clicks. The prototype cannot prove a real person's presence. The manual positive-click path was not automatically tested; the one-second auto-expiry path and invalid-request denials were tested. See [P1C evidence](evidence/P1C_LOCAL_REVIEW_20261031.md).

## R2-G2 live host/approval inspection — 2026-11-01

[Read-only R2-G2 configuration and connected-app permission evidence](evidence/R2_G2_REMOTE_TOOL_SCOPE_FEASIBILITY_20261101.md): current ChatGPT connection exposes 29 broad Desktop Commander methods; visible device config keys include `blockedCommands` and `allowedDirectories` but no per-method tool scope; vendor documents these as **guardrails, not a sandbox**. The ChatGPT default app permission is `Allow low-risk actions`, overridden for **Remote Desktop Commander by `Allow all actions`**. This removes additional app-action prompts for supported actions, not the underlying file/shell authority. **No settings were changed.** The model must use task-specific user authorization; the future protected Maple `act` host boundary remains **NOT IMPLEMENTED**. Recommendation for owner review: use an approval mode that fits the desired friction/risk trade-off; even that will **not** satisfy R2-G2 host isolation.

## R2/P4 host-enforced permission boundary — design review (2026-11-01)

[Detailed threat model, two execution lanes, protected grant and UNKNOWN/replay design, sixteen negative tests](R2_P4_TRUST_BOUNDARY_DESIGN.md). **DOCUMENTATION ONLY / GENERAL ACT HOLD.** The currently connected Desktop Commander Remote exposes broad process and file tools beyond Maple's allowlist; a Maple script cannot restrict those independent calls. Current host method-scoping is **not enforced**; vendor confirms built-in restrictions are guardrails, not a sandbox; independently authenticated owner approval is **not verified**, and a local same-user dialog, SQLite row, or model-authored `approved` flag is not a grant. Review supported tool-host restriction feasibility read-only first; no new system service, sandbox, UIAccess permission, privilege escalation or production dispatcher installed.

## Maple automatic tool selection — narrow dev entry, NOT host enforcement (2026-11-01)

`scripts/maple-safe-entry.cjs` permits only read-only fixed-repository Git status, capabilities, typed risk classification and fixed offline P1B/P1D policy checks. It uses bounded JSON stdin, forbids CLI command parameters, rejects extra fields including fake `approval`/`grant`, spawns only hardcoded commands with `shell:false`, and times out open stdin after 2.5s. **34/34 tests passed**, including hostile/oversized inputs and real read-only subtests. [Evidence](evidence/MAPLE_SAFE_ROUTING_20261101.md).

**No trust-boundary claim:** Desktop Commander is independently capable of broad same-account OS commands, so these protections apply only when the *caller chooses this script*. This is an engineering aid, not a host-enforced tool permission, user authentication, isolated OS principal, signed journal or secure app execution. Automatic Maple selection applies only within a user's task and does not imply standing consent for access to private app data, general `act`, Git pushes, installations or deletion. P4 release HOLD continues.

## P1D broker model threat boundaries (2026-10-31)

`tests/broker-state-model.ps1` is a non-production offline reference: 50/50 deterministic tests passed in three separate runs. Its synthetic hashes, lock, expiry, stop and one-use states protect **only simulation semantics**. Shared in-memory state is writable by same-account code and lost on process exit. There is no secret-bearing credential or authenticated consent issuer and no actual OS input path. `SIMULATED_VERIFIED` does not signify completion of a Windows action. [Evidence](evidence/P1D_BROKER_BOUNDARY_20261031.md).

An independent trust boundary requires more than local UI and named-pipe ACLs. Desktop Commander can operate outside Maple's policies. To enforce restrictions against unwanted ChatGPT tool calls, the exposed tool surface must be constrained too; for genuine higher assurance, investigate a separately protected broker and owner verification, without assuming a Session-0 service can directly automate user-session UI. No service or identity was installed.

## P2 fixture-only controlled input (2026-10-31)

An explicitly owner-approved `test-maple-p2-fixture-toggle.ps1` now invokes the fixed Microsoft WinApp UIA `toggle-on/toggle-off` actions **only on its own disposable WPF test fixture**. It checks fixture process command line, exact PID/HWND/start ticks, known WPF root, enabled and unique `SyntheticOption` checkbox, WinApp search uniqueness and current foreground before each operation. State is independently observed through the Windows UIA TogglePattern after each operation. Test output: **20/20 reversible trials and 40/40 postconditions passed**; initial focus failures produced zero checkbox input. [Evidence](evidence/P2A_WPF_TOGGLE_20261031.md).

**Boundary:** This is a narrowly hardcoded test runner, not a user-grant service or trusted broker. Optional activation targets only its own verified fixture but temporarily steals desktop focus; never run while performing other important desktop work. In-process trial identifiers are not durable idempotency keys. If an effect becomes uncertain, stop without retry. `scripts/maple-cli.ps1` still blocks general `act`. No independent human-presence proof, strong Desktop Commander sandbox, UAC/secure-desktop control or real app permission is implemented.

## P3 isolated browser fixture security boundaries (2026-10-31)

The test-only `scripts/test-maple-p3-browser.cjs` runs against an owned `127.0.0.1` loopback form with an OS-assigned port and fresh headless Chromium context. No personal browser, existing Firefox tab, external website, cookies, credentials, downloads or remote debugging endpoint are accessed. The browser context rejects off-origin URLs and resource requests, enforces semantic selector uniqueness and detects a replaced DOM target before action. Submission is explicitly gated, and completion requires an **independent in-memory server postcondition**, not merely page text. 20/20 acceptance runs (400/400 assertions) passed. [P3 evidence](evidence/P3_ISOLATED_BROWSER_20261031.md).

**Security limits:** Playwright interception and service-worker disabling are not an OS network sandbox or defense against a hostile browser engine. A static DOM-revision guard does not eliminate races after the check. The `--permit-fixture-submit` flag is only an explicit fixture test switch, **not authenticated human approval**, and must not be extended to arbitrary origins. The original P3 pilot used a pre-existing npm cache. **Later**, the owner approved a Maple-local, lockfile-pinned Playwright 1.64.1 development installation under `tools/browser`; cached Chromium was reused. This is test tooling, not an authorization or network-isolation boundary. [Installation evidence](evidence/TOOLCHAIN_INSTALL_20261031.md). Real-browser permissions and background/session failures remain P4/owner-approval work.

## Approved tooling and P4 failure boundary (2026-10-31)

Official portable `rg`, `fd` and `jq` binaries were verified against GitHub release SHA-256 and kept user-local without changing machine/user PATH; `scripts/use-maple-tools.ps1` affects only the current process. The initially observed dot-source variable-scope bug was corrected and smoke-tested. Browser test tooling now pins Playwright 1.64.1 in a private npm dev package, disables lifecycle scripts/browser downloads at install and reuses pre-existing Chromium. [Provenance](evidence/TOOLCHAIN_INSTALL_20261031.md).

**P4 PARTIAL:** a synthetic browser suite tested duplicate/virtualized/stale controls, unexpected dialog/popup, closed/disconnected browser, changed navigation, timeout before input and a **persisted-but-unacknowledged fake POST**. The last case explicitly returns an `UNKNOWN_AFTER_POSSIBLE_SUBMIT` scenario receipt and never retries; 30/30 checks ×3 runs passed. [P4 evidence](evidence/P4_RESILIENCE_PROGRESS_20261031.md). Not a proof of Windows lock-screen resilience, DPI/screenshot validity, provider crash recovery, authenticated user consent, restart-safe exactly-once semantics or secure browser network isolation. Real app actions remain deny-all.

## P4 controlled automation-peer stall (2026-10-31)

`p4-slow-wpf-provider.ps1` hosts a deliberate cross-process WPF UIA `GetNameCore` stall in a disposable, offscreen non-activating fixture. `test-maple-p4-provider-stall.ps1` waits for the provider's own signal, kills only its scoped read-only probe, then confirms a fresh read after recovery. **13/13 checks ×2 PASS**, no UI input, owned fixture cleanup verified. [Evidence](evidence/P4_UIA_PROVIDER_STALL_20261031.md).

This is **not** permission for arbitrary UI inspection or user desktop mutation, and does not establish the production observer's ability to handle hostile provider hangs/crashes. Secure desktop, user takeover, real DPI changes, trusted approvals and general actions remain HOLD.

## P4 owned worker and restart semantics — TEST ONLY (2026-10-31)

`scripts/test-maple-p4-worker-restart.cjs` tests an **owned** child worker with exclusive synthetic reservation files, bounded termination, real local IPC disconnect and fresh-process restart/replay denial. 33/33 cases/assertions passed ×3; no GUI/network access. A synthetic effect can occur without an acknowledgement: recovery returns UNKNOWN and never retries. Corrupted reservations also block. [P4 evidence](evidence/P4_WORKER_RESTART_REPLAY_20261031.md).

**Do not mistake file-based simulation for a trusted ledger.** `fsync`/exclusive file creation here do not establish production power-loss consistency, client identity authentication, privileged isolation, resilience to same-account file tampering or an independently verified UI action. Real Windows/transport gates remain open and `act` is disabled.

## P4 native fail-closed checks — test-only (2026-10-31)

`tests/fixtures/p4-inert-wpf-window.ps1` creates a temporary non-activating, offscreen, read-only WPF fixture. `scripts/test-maple-p4-native-guards.ps1` checks real PID/HWND owner/start, original SDB and Maple foreground denial, and stale identity rejection after terminating **only that fixture**. 29/29 checks passed in two runs without UI input or desktop-setting changes. Synthetic DPI/viewport/modal/stop/takeover/freshness mismatch checks are not authenticated runtime controls and never authorize execution. [Detailed evidence](evidence/P4_NATIVE_READONLY_20261031.md).

Actual secure-desktop/UAC lock, monitor DPI reconfiguration, third-party provider crashes, human takeover and restart-safe ledger are not tested; P4 remains PARTIAL. The general `maple-cli.ps1 -Operation act` continues to deny.

## Mandatory negative security tests before real input

Wrong PID/HWND/start, focus change, stale snapshot, duplicate selector, hidden/virtualized/disabled control, malicious instruction in a UI label, unexpected confirmation dialog, unknown adapter, disallowed operation, expired/unapproved task, failed verifier, user takeover, and kill/timeout. Outcome must be BLOCKED/UNKNOWN/UNSUPPORTED with **zero unauthorized input**. Synthetic fixtures are not evidence of safety in arbitrary applications.

---

# Historical proposal: Maple security policy v3 — device pairings and dual-device authority (superseded)



**Updated:** 2026-10-31 | **Status:** proposed Maple policy; **NOT implemented**. Existing SDB implementation is read-only Windows observation. Previous SDB security conclusions (privacy-minimized UIA, fail-closed input gating) remain applicable. This document governs proposed remote and Android capabilities only after implementation and tests.

## Protected assets and boundaries

Private contacts, call numbers, browser sessions/cookies, clipboard, files and worktrees, payment accounts, device login state, passwords, app/UI content, tokens/API keys and physical device control. Trust boundaries: user intent -> model proposal -> coordinator -> authenticated transport -> **target-side policy** -> OS-specific adapter -> postcondition evidence.

An authenticated Google/ChatGPT account may identify the owner but is **not a device pairing, transport, OS permission or command grant**. Maple should not require Google sign-in if owner-managed QR pairing suffices. Never share ChatGPT Plus session cookies or attempt to reuse ChatGPT's connected plugin authorization as a standalone API.

## Proposed enrollment and revocation (not implemented)

- Pair via explicit, short-lived on-screen challenge/QR and owner approval; exchange device public keys; each device registers a stable opaque ID + capability scopes, with private key held in Android Keystore / Windows OS-protected key store. Confirm fingerprint or equivalent pairing binding. Avoid exposing tokens/keys in logs.
- Mutual authenticated encrypted channel (TLS with device-bound credentials or equivalent). Transport can be hosted MCP, direct LAN/private network or relay, but the **same target policy** applies to all. Hosted OAuth identity is not enough unless scopes and adapter boundary are independently proven.
- Each request has task ID, action ID, origin + target IDs, capability, canonical parameters, issued/expiry times, nonce/idempotency key, signed authenticated context and approved grant (when required). Target validates all fields, current grants, OS availability and deduplication before work.
- Revocation: user can revoke from each device; maintain local denylist/revocation epoch and short-lived grants. Offline peer cannot immediately receive revocation: pre-expiry sensitive grants fail closed where freshness cannot be proven; re-pair after suspected compromise. Do not promise instant cross-network revocation of an offline executor.
- Never treat a compromised device as a trusted authorization oracle. Local service runs least-privilege without automatic admin/root access. Remote hosted MCP agent runs under the local account and may have wide terminal access: **do not expose the raw MCP tools directly to model or untrusted standalone client**.

## Capability policy (proposed)

| Class | Typical operations | Default |
|---|---|---|
| Local read | Non-sensitive memory/status; supported app presence | Local explicit task; scoped |
| Remote read | Permitted RAM status / approved task metadata | Paired origin, allowlisted target + expiry |
| Reversible launch | Open installed app, supported app activation | Typed app/package allowlist; OS foreground state check |
| Dialer handoff | Open a chosen number in ACTION_DIAL | Show/contact selection and confirmation; HANDOFF, not direct call |
| Sensitive/externally visible | Messages, placing calls, emails, purchases, delete, sharing files | Excluded from MVP; future per-operation confirmation |
| UI automation | UIA/DOM/Accessibility read/click/scroll/type | Off until narrowly scoped app/target grant, fresh reinspection and negative tests |
| Protected or privileged | UAC, secure lockscreen, root/ADB, Shizuku, unrestricted shell | Unsupported by default, never silently escalated |

No AI-generated unrestricted command string or executable path. Native typed adapters and curated safe OS APIs should own parameters. For a Windows command implementation, variable input must never be interpolated into a shell. Existing Desktop Commander blocklists/allowedDirectories are **not** OS sandboxes; its broad command capability needs an external gate and ideally OS isolation where feasible.

## Threat model and stop behavior

| Threat | Severity | Mitigation / gate |
|---|---|---|
| Stolen Android phone / lost laptop | Critical | Per-device keys, screenlock-dependent local approvals, revocation, expiry, disabled remote default on suspect device |
| Compromised Windows hosted agent | Critical | Do not let remote agent equal unrestricted executor authority; least privilege, no auto-elevation, isolate host when practical; audit/outage playbook |
| Leaked auth token or pairing QR replay | Critical | Short-lived challenge, signed binding, expiry, target-side nonce/idempotency replay rejection, key rotation |
| Google/ChatGPT account takeover | Critical | Separate device grants; revoke app/service authorization; Google identity never grants shell access |
| Prompt injection in app/page/contact/files | Critical | Source text is data; model cannot override policy, choose new tools, increase budget or consent |
| Wrong app/control target | Critical | Target-specified app/window/origin, fresh semantic resolution, ambiguity reject, user takeover precedence |
| Sensitive reading or logging | High | Default minimal observations, no text-field values/contacts/screenshots without consent, redaction, retention/deletion controls |
| Unintended call/messages/payments/delete | Critical | ACTION_DIAL handoff only in MVP; require explicit action-specific approval for future side effects |
| Background Android launch/voice attempt | High | Respect platform restrictions; notify/tap, visible mic; no protected bypass |
| Duplicate command after lost connection | High | Durable per-target action ledger and idempotency; uncertain side effects yield UNKNOWN not retry |
| Runaway agent | High | Bounded steps, wall time, token/tool budget, stop control; explicit grant for extended sessions |
| Vendor hosted relay outage/abuse | High | Replaceable transport, local fallback, no silent failover to public listener, user-visible state |
| UIA/Accessibility stale or partial tree | High | Snapshot freshness, app-specific verification, explicit unsupported/UNKNOWN, not screen-coordinate guessing |

## Privacy defaults

Keep observations on target by default. Model sees only authorized task-relevant data; minimize transmitted UI strings and contact data. Default logs: task/action IDs, status, timestamps, capability ID, sanitized error/postcondition class. Never persist API keys, authentication headers, full prompts, raw command output, browser contents, screenshots or private messages by default. Personal-first does not imply privacy-safe unless actual retention and vendor transmission paths are documented.

## Current implementation and open gates

**Already implemented in SDB:** Windows read-only foreground UIA, limited short labels/role metadata, isolated bounded wrapper and sanitized output. M1-B adds proposed foreground identity/pattern hints, but positive tests not complete. **Not implemented:** Maple device pairing, remote grants, revocation, Android service, task ledger, app actions, secure standalone MCP client, model API integration.

Before enabling actions: prove independent auth, wrong-device rejection, expired/revoked token rejection, replay, parameter tampering, confirmation, offline, unexpected foreground/UI, interruption and cleanup; test both directions. No newly installed server/service without approval.

## Platform and vendor references

https://github.com/wonderwhy-er/DesktopCommanderMCP/security (MIT local; terminal access is not sandboxed)
https://github.com/desktop-commander/remote-desktop-commander/blob/main/LICENSE (proprietary hosted)
https://developer.android.com/guide/components/intents-common (dialer handoff)
https://developer.android.com/guide/components/activities/secure-bal (background activities)
https://developer.android.com/reference/android/accessibilityservice/AccessibilityService
https://support.google.com/googleplay/android-developer/answer/10964491 (Play policy relevant to future distribution)
https://shizuku.rikka.app/guide/setup/
