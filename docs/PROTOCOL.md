# Maple Protocol Specification

> **Last reconciled:** 2026-12-30 (`main` · `48cc2b0` · Gateway `v0.3.1`)
> **Supersedes:** The historical Nov 2026 SDB `0.2.0-m1b` / `maple-safe-entry` / `maple.task/0.1-draft` drafts preserved in [Section 9](#9-historical-sdb-baseline-2026-10--2026-11--superseded).

---

## 1. Loopback Endpoint Matrix

All Maple local listeners bind **exclusively to `127.0.0.1`** and validate `Host` (and `Origin` where applicable) to block DNS rebinding.

| Service | Address & Port | Transport / TLS | Auth Mechanism | Source |
|---|---|---|---|---|
| **MCP Streamable HTTP Hub** | `http://127.0.0.1:47821/mcp` (`/health`) | HTTP | Per-client `Authorization: Bearer <token>` (`hub-tokens.cjs`) | `src/hub-http.cjs`, `src/hub-server.cjs` |
| **Remote OAuth 2.1 Gateway** | `http://127.0.0.1:47822` (behind user HTTPS tunnel) | HTTP (loopback behind TLS tunnel) | OAuth 2.1 + PKCE S256 + RFC 8707 + interactive owner consent | `src/remote-oauth-gateway.cjs` |
| **Control API & UI Static** | `http://127.0.0.1:47823/api/v1/*` | HTTP | Bootstrap token → `HttpOnly; SameSite=Strict` cookie `maple_ctl_sid` + `X-Maple-Csrf` | `src/control-api.cjs` |
| **Supervisor Lifecycle API** | `http://127.0.0.1:47824/lifecycle/*` | HTTP | 256-bit `supervisor-control.token` + exact `Host`/`Origin` + `X-Maple-Lifecycle: 1` | `src/supervisor-control-server.cjs` |
| **Control Center Vite UI** | `http://127.0.0.1:5173` | HTTP | Proxies/targets `:47823` Control API | `packages/maple-control-center/` |
| **MCP SuperAssistant Proxy** | `http://127.0.0.1:3006/mcp` (optional) | HTTP → stdio | Bridges to `:47821/mcp` via `stdio-http-proxy.cjs` | `packages/maple-gateway/scripts/start-mcp-superassistant-proxy.ps1` |
| **NOCA Desktop Service** | `https://127.0.0.1:18000` | HTTPS (self-signed CA in `%LOCALAPPDATA%\Maple\noca\`) | `Authorization: Bearer <token>` (`token.txt`) | `src/adapters/noca-desktop-bridge.cjs`, `packages/maple-noca-desktop/` |
| **NOCA Browser Service** | `https://127.0.0.1:8001` | HTTPS (self-signed CA in `%LOCALAPPDATA%\Maple\noca-browser\`) | `Authorization: Bearer <token>` (`token.txt`) | `src/adapters/noca-browser-bridge.cjs`, `packages/maple-noca-browser/` |
| **Freefall Desktop Bridge** | `ws://127.0.0.1:8765/v1/session` | RFC 6455 WebSocket | Loopback `Origin` check; `/v1/freefall-probe` closes with `1008` | `src/adapters/freefall-bridge.cjs` |

---

## 2. MCP Streamable HTTP & Stdio Protocols (`:47821`)

### 2.1 Transport & Versioning (`src/hub-http.cjs`, `src/child/server.cjs`)
- **Supported `MCP-Protocol-Version` values:** `2026-07-28`, `2025-11-25` (default), `2025-06-18`, `2025-03-26`, `2024-11-05`.
- **Body limit:** `1 MiB` (`DEFAULT_MAX_BODY_BYTES = 1048576`); oversized bodies fail immediately with HTTP `413`.
- **Health probe:** `GET /health` returns `{ status: "ok", transport: "streamable-http", version, autonomyMode, activeSessions }`.
- **JSON-RPC Allowlist on HTTP (`gateway-runtime.cjs`):** `initialize`, `notifications/initialized` (only notification forwarded), `ping`, `tools/list`, `tools/call` (plus `server/discover` on `2026-07-28`).
- **Session lifecycle (`2024-11-05` .. `2025-11-25`):**
  - `POST /mcp` with `initialize` (and `id`) creates a client-bound UUID session (`Mcp-Session-Id`), max `64` sessions, `30 min` idle TTL, immediately evicted if client token is revoked.
  - `GET /mcp` with `Accept: text/event-stream` and `Mcp-Session-Id` opens a client-verified SSE stream.
  - `DELETE /mcp` with `Mcp-Session-Id` terminates the session (`204 No Content`).
- **Modern revision (`2026-07-28`):**
  - `POST`-only (`GET`/`DELETE` return `405`).
  - Requires `MCP-Protocol-Version: 2026-07-28`, `Accept` supporting both `application/json` and `text/event-stream`, `Mcp-Method` matching JSON-RPC `method`, `params._meta["io.modelcontextprotocol/protocolVersion"] === "2026-07-28"`, `clientCapabilities` object, and `Mcp-Name` matching `params.name` / `params.uri` (supports ASCII or `=?base64?...?=` UTF-8 encoding).
  - Decorates replies with `resultType: "complete"`, `ttlMs: 0`, `cacheScope: "private"` on discovery/list/read methods.
- **Stdio Bridge (`src/stdio-http-proxy.cjs`):** Accepts newline-delimited JSON-RPC over stdin/stdout, forwards via `POST /mcp` using `Bearer` token from `--token-file` / `MAPLE_HUB_TOKEN_FILE`, transparently re-initializes once on `404` session expiry, and sends `DELETE /mcp` on shutdown.

### 2.2 Tool Execution Envelope
Every tool call returns JSON-RPC `result: { content: [{ type: "text", text: JSON.stringify(receipt) }, ...], isError: boolean }` (plus optional `{ type: "image", mimeType, data }` for visual fixtures/screenshots/frames). Honest outcome statuses distinguish `VERIFIED`, `COMPLETED`, `PARTIAL`, `FAILED`, `CANCELLED`, `BLOCKED`, `DENIED`, `UNAVAILABLE`, `STALE_OBSERVATION`, and `UNKNOWN`.

---

## 3. Control Center API (`:47823/api/v1/*`)

Implemented in `src/control-api.cjs` and `src/control-routes/*.cjs`:
- **Session establishment:** `POST /api/v1/auth/session` exchanges the per-run `maple-control-bootstrap.token` for an `HttpOnly; SameSite=Strict; Path=/api/v1` cookie (`maple_ctl_sid`, 30 min TTL) + `csrfToken`. All state-changing `/api/v1/*` requests (`POST`, `PUT`, `PATCH`, `DELETE`) require `X-Maple-Csrf`.
- **Route families:**
  - Auth & Runtime: `/api/v1/auth/{session,logout,rotate-bootstrap,preview-status,preview-session}`, `/api/v1/runtime`, `/api/v1/oauth/pending*`
  - Security & Permissions: `/api/v1/security/{effective,folders,blocks,features,autonomy,repos,repo-folders,repo-folder-picker,profiles,grants,grants/preview,grants/revoke-all,workspace-grants,activity}`
  - Clients & Config: `/api/v1/clients*`, `/api/v1/config*`, `/api/v1/outbound-mcp*`, `/api/v1/adapters*`
  - Providers & Agents: `/api/v1/providers*`, `/api/v1/tasks*`, `/api/v1/events` (SSE), `/api/v1/tools/{catalog,execute}`, `/api/v1/agent/*`
  - Desktop & Browser Bridges: `/api/v1/noca/*`, `/api/v1/noca-browser/*`, `/api/v1/freefall/*`, `/api/v1/desktop/*`, `/api/v1/browser/*`
  - Ecosystem, Workspace, Receipts & F8: `/api/v1/skillful/*`, `/api/v1/plugins/*`, `/api/v1/agents/*`, `/api/v1/workspace/*`, `/api/v1/workflows/*`, `/api/v1/receipts*`, `/api/v1/memory/*`, `/api/v1/git/*`, `/api/v1/jobs*`, `/api/v1/services*`, `/api/v1/f8/*`, `/api/v1/qualification/*`
  - Paired Channels (separate auth boundaries): `/api/v1/extension-bridge/*` (MV3 Extension) and `/api/v1/mobile/*` (`maple-android` `mdev_` Bearer, **on hold**).

---

## 4. Remote OAuth 2.1 Gateway (`:47822`)

Implemented in `src/remote-oauth-gateway.cjs`, `src/oauth-store.cjs`, `src/oauth-discovery.cjs`, `src/oauth-validation.cjs`, and `src/oauth-session-manager.cjs`:
- **Discovery:** `GET /.well-known/oauth-protected-resource` (RFC 9728), `GET /.well-known/oauth-protected-resource/mcp`, `GET /.well-known/oauth-authorization-server` (RFC 8414).
- **Registration:** `POST /register` (RFC 7591 DCR; validates allowed remote redirect hosts).
- **Authorization:** `GET /oauth/authorize` enforces PKCE `S256` + RFC 8707 `resource` indicator + explicit local owner approval (Windows Forms `TopMost` dialog or Control Center `/api/v1/oauth/pending/:id/decide`) to bind the remote client to an owner-provisioned Maple client ID.
- **Tokens:** `POST /oauth/token` (`authorization_code` and rotating `refresh_token` with reuse detection revoking the token family).
- **Reverse Proxy:** `HEAD | POST | GET | DELETE /mcp` validates the OAuth access token, checks live `tokenStore` client status & generation on **every** request, resolves the bound Maple Bearer credential, and proxies solely to `127.0.0.1:47821/mcp`. Never exposes `/health` or Control API routes.

---

## 5. Supervisor Lifecycle Control (`:47824/lifecycle/*`)

Implemented in `src/supervisor-control-server.cjs` and `scripts/unified-local-supervisor.cjs`:
- **Auth & Headers:** `Authorization: Bearer <64-hex token>` from `<state>\supervisor-control.token`, exact `Host: 127.0.0.1:47824` & `Origin: http://127.0.0.1:5173`.
- **Routes:**
  - `GET /lifecycle/status`
  - `POST /lifecycle/start`
  - `POST /lifecycle/stop` | `restart` | `full-restart` | `shutdown` | `tunnel-start` | `tunnel-stop` (require `Content-Type: application/json`, `X-Maple-Lifecycle: 1`, `<= 4 KiB` body, and `{"confirm": true}`).

---

## 6. NOCA Desktop & NOCA Browser HTTPS Protocols

### 6.1 NOCA Desktop (`https://127.0.0.1:18000`, `packages/maple-noca-desktop`)
- Self-signed RSA-2048 cert + bearer `token.txt` in `%LOCALAPPDATA%\Maple\noca\`. Public `/docs` disabled (`NOCA_SERVICE_AUTH_PUBLIC_DOCS=false`).
- **Health & Diagnostics:** `GET /health/live`, `GET /health/ready` (6 components: `desktop_identity`, `input_backend`, `physical_input`, `root_registry`, `semantic_worker`, `visual_adapter`).
- **Observation:** `GET /accessibility/windows`, `GET /accessibility/roots`, `POST /accessibility/snapshot` (`stateId` + `@e1` refs), `POST /accessibility/{search,expand,inspect,read-text}`, `GET /screenshot/`, `GET /screenshot/screen`, `GET /artifacts/{artifact_id}`.
- **State-Bound Actions:** `POST /actions`, `POST /accessibility/action`, `POST /mouse/{click,moveTo,drag,scroll}`, `POST /keyboard/{type,keyPress,hotkey,keyDownUp}` accepting `state_id`, `idempotency_key`, `deadline_ms`, and `expect` (`SuccessEnvelope` / `ErrorEnvelope` with `X-Request-Id`).

### 6.2 NOCA Browser (`https://127.0.0.1:8001`, `packages/maple-noca-browser`)
- Self-signed cert + bearer `token.txt` in `%LOCALAPPDATA%\Maple\noca-browser\`.
- **Endpoints:** `GET /health`, `GET /health/ready`, `POST /session/initiate`, `POST /session/cleanup`, `GET /session/{list,count}`, `POST /navigation/{go_to_url,go_back,refresh,scroll_to_text,create_new_tab,switch_tab,close_tab}`, `POST /interaction/{click_element,input_text,scroll,get_dropdown_options,select_dropdown_option}`, `POST /state/{get_current_state,get_page_content}`.

---

## 7. Freefall WebSocket Protocol (`ws://127.0.0.1:8765/v1/session`)

Implemented in `src/adapters/freefall-bridge.cjs` (`freefall-protocol.v1`):
- **Probe:** `/v1/freefall-probe` upgrades and closes with RFC 6455 status `1008` (`WS_CLOSE_POLICY`).
- **JSON Text Frames (`opcode 0x1`):** `{ type, id, session, ts, data }`
  - Client → Maple: `session.create`, `client.state`, `media.frame.meta`, `ax.result`, `computer.command.results`.
  - Maple → Client: `session.created`, `ax.query`, `computer.commands`.
- **Binary Media Frames (`opcode 0x2`, `<= 4 MiB`):** 13-byte big-endian header `>BdI` (`uint8 kind`, `float64 ts`, `uint32 seq`; `kind = 1` for JPEG screen frames).

---

## 8. MV3 Browser Extension Bridge Protocol

Implemented in `src/modules/extension-bridge/extension-bridge.cjs` and `packages/maple-browser-extension`:
- **Transport:** `http://127.0.0.1:47823/api/v1/extension-bridge/*` with strict `chrome-extension://` / `moz-extension://` `Origin` validation (no wildcard CORS) and `mext_` revocable Bearer token.
- **Endpoints:** `POST /pair` (single-use `MPL-XXXXXX-XXXXXX` code, 5 min TTL), `GET /catalog`, `POST /context-prompt`, `POST /execute`, `POST /revoke-self`.
- **Web AI Markdown Protocol:** Web AI chats emit fenced ```` ```maple-tool ```` JSON blocks (`{"tool", "args", "note"}`), Side Panel enforces Rank 2+ owner click approval (`ownerApproved === true`), and returns ```` ```maple-result ```` JSON blocks with `scrubSecrets()` applied.

---

## 9. Historical SDB Baseline (2026-10 / 2026-11 — Superseded)

> **Historical Notice:** Everything below this line documents the October–November 2026 SemanticDesktopBridge (`0.2.0-m1b` / `maple-safe-entry` / `maple.cli/0.1` / `maple.task/0.1-draft`) prototype stage before Maple's HTTP Hub, Control API, OAuth Gateway, and NOCA/Freefall bridges were implemented. It is preserved strictly as historical reference.

# SDB observation protocol

**Active development version:** snapshot `0.2.0`, bounded wrapper `0.2.0-m1b` (M1-B partial)
**Previous contract:** snapshot `0.1.0`, wrapper `0.2.0-m1a`. The new snapshot version is breaking; consumers must check versions.
**No general Maple UI input capability exists.** Fixture-only Playwright/WinApp acceptance does not change that.

**Current 2026-11-02 protocol reconciliation:** The actual `maple-safe-entry/0.1` development gateway supports only `capabilities`, `route`, `repo_status`, `verify_policy`, `run_checks`, `project_health`, `target_preflight` (fixed FMS worktree, optionally `expectedFingerprint`), and `media_status`. Each has a strict request shape; none permits arbitrary browser actions or general host control. A proposed **`maple.task-result/0.1-proposal`** with separate `lifecycle`, `actionState`, `outcome`, `sideEffect`, `retryDisposition`, `reasonCode` and `postcondition/evidence` is in the [browser plan](BROWSER_ADAPTER_DECISION_AND_PLAN_20261102.md); **it has not been implemented or substituted for existing receipt schemas**. HTTP response codes must not be overloaded as task success. Playwright CLI 1.64.1 local help is verified; **ten dedicated owned-loopback CLI test-only sessions passed 280/280**, including index-reuse refusal and independent fixture postconditions, but **no general browser-action API** exists and immutable page identity, restart and host gates remain NOT RUN. [B2.1 proof](evidence/MAPLE_B21_SERIAL_SESSION_RELIABILITY_20261102.md). [Canonical state](PROJECT_STATE.md).


## Maple safe-entry development protocol — non-executing / read-only (2026-11-01)

The separate `scripts/maple-safe-entry.cjs` helper accepts a single bounded JSON object **only from stdin**, version 1. No arbitrary command, file path, user-app target or model-provided approval field is accepted. Its `capabilities` response also lists **contract-only** browser/window/media session shapes (`contractOnly:true`, `liveDiscovery:false`, `actions:false`). These are synthetic data contracts, not actual device/browser attachment and not permission to act. [Session contract](SESSION_CAPABILITY_LAYER.md).

```json
{"version":1,"operation":"repo_status"}
```

Implemented `operation` values: `capabilities`, `route` (known task classifications only), `repo_status`, `verify_policy` (only `P1B`/`P1D`), `run_checks` (four reviewed Maple synthetic/mock suites), `project_health` (same four suites + Git-status-only before/after digest), `target_preflight` (registered **FMS only**, requires exact checkout/branch/HEAD for selection; optional reviewed-files `expectedFingerprint`; no tests executed), and `media_status` (fixed read-only Windows GSMTC Firefox session count/state; no title, URL, tab, media control or playback proof). These commands require exact request keys, bounded input/output and timeouts; `maple.safe-entry/0.1` responses always carry `trustedGrant:false` and `generalActEnabled:false`. The Git-status-only project-health digest does **not** inherit FMS's reviewed-source fingerprint coverage. The route operation classifies risk but cannot grant it. No arbitrary paths, shell command, browser input, cookie access, authorization or broad host action is accepted.

This helper does **not** provide a host-enforced connector boundary or protect against other Desktop Commander functions available to the same ChatGPT session. See [P4/P5 research and auto-routing evidence](evidence/MAPLE_SAFE_ROUTING_20261101.md). Production Maple `act` remains denied.

## Transport and safety

A normal ChatGPT Web conversation invokes a local PowerShell CLI through Desktop Commander. The supported `scripts/observe-ui.ps1` wrapper starts a separate read-only UIA process, checks its schema, limits its runtime, and returns a sanitized JSON result. There is no web listener, unattended background agent or LLM API.

```powershell
cd E:\Projects\SemanticDesktopBridge
.\scripts\observe-ui.ps1 -MaxDepth 2 -MaxNodes 40 -TimeoutMs 8000
```

The raw `scripts/inspect-ui.ps1` is for internal use only; it has no hard wall-clock deadline.

## Response envelope

```json
{
  "contractVersion": "0.2.0-m1b",
  "ok": true,
  "status": "ok",
  "elapsedMs": 2590,
  "worker": { "pid": 1234, "exited": true },
  "observation": {
    "schemaVersion": "0.2.0",
    "snapshotId": "new-opaque-id-per-observation",
    "source": "windows-uia-control-view",
    "window": {
      "processName": "example",
      "processId": 100,
      "handle": 200,
      "processStartUtcTicks": 638000000000000000,
      "scopeApplied": false,
      "scopeMatched": null
    },
    "privacy": {
      "screenshotsCaptured": false,
      "fieldValuesRead": false,
      "controlNames": "action-controls-only",
      "passwordFieldsRedacted": true,
      "automationIdsRead": false
    },
    "limits": { "maxDepth": 2, "maxNodes": 40 },
    "stats": {
      "nodeCount": 1,
      "skippedNodes": 0,
      "truncated": false,
      "depthLimited": true
    },
    "elements": [
      {
        "id": "n0", "parentId": null, "depth": 0,
        "siblingIndex": 0, "role": "Window", "label": null,
        "enabled": true, "focused": false, "offscreen": false,
        "password": false, "patterns": [],
        "sameParentRoleLabelCount": 1, "ambiguous": false
      }
    ]
  },
  "error": null
}
```

This JSON is illustrative, not a captured Windows state. The actual response also includes `observedAtUtc`. A `scopeApplied=false` observation is **not evidence of an authorization grant**.

## Explicit foreground scope

Observations default to the **foreground window only**, with no arbitrary background-window collection. To require the same window identity on a later read, send **all three** parameters observed previously:

```powershell
.\scripts\observe-ui.ps1 -ExpectedProcessId 100 -ExpectedWindowHandle 200 -ExpectedStartUtcTicks 638000000000000000
```

These sample values are placeholders, not functional IDs. A missing scope field or mismatched process, HWND or process start time produces `status=blocked`, `error.code=window_scope_mismatch`. A foreground switch during sampling yields `window_changed`. No process or window handle is a permanent identifier, and checking identity still does **not** authorize an input action.

A later exact-match read is not guaranteed to succeed: normal Windows focus changes are allowed to invalidate the scope. Caller should stop and re-evaluate, not fall back to a different foreground target.

## Semantic metadata

Each node has a snapshot-scoped `nX` ID, parent ID, depth, sibling index, type/role, enabled/focused/offscreen states, and a limited label for Button/MenuItem/TabItem/CheckBox/RadioButton only (up to 80 chars). Textbox values, document content, list item names, screenshots, and automation IDs are not read.

`patterns` lists discovered UIA **capability hints** for supported roles (Invoke, Toggle, ExpandCollapse, SelectionItem, Value); it is not an executable command list. Availability may vary across UI providers, and no pattern value is fetched.

`sameParentRoleLabelCount` and `ambiguous` flag repeated labeled controls of the same role under the same captured parent. This is only a **local, partial-tree ambiguity signal**. `ambiguous=false` is NOT proof of a safe, unique target.

`truncated` covers the node budget; `depthLimited` indicates the requested depth limit may omit descendants. Some providers virtualize/hide elements. `skippedNodes` counts provider/metadata exceptions. No field can guarantee complete UI coverage.

## Failure semantics

The wrapper returns `status=ok` and `observation` on success, `status=blocked` for window identity mismatch/change, or `status=error` for an inaccessible window and worker errors. Errors include `window_scope_mismatch`, `window_changed`, `window_unavailable`, `worker_timeout`, `worker_stream_timeout`, `worker_failed`, `worker_no_output`, `output_limit_exceeded`, `invalid_json`, `invalid_observation`, `worker_start_failed`, `worker_cleanup_failed`. Child stderr is not sent to ChatGPT.

The parent enforces a time limit and rejects more than 98,304 UTF-8 bytes, though stdout is temporarily buffered in memory. Windows Job Object process-tree cleanup and forced parent termination are not fully tested.

## Future action protocol — NOT IMPLEMENTED

A future M2/M3 action must require a task-specific approval, app/window grant, fresh re-resolution, operation allowlist, timeout, and testable postcondition. A snapshot node ID, matching HWND or advertised UIA pattern alone **never** authorizes an action. No click/type/SetValue APIs exist yet.

## Evidence and status

[M1-A tests](evidence/M1A_RESULTS.md) are 8/8 passing after the schema upgrade. [M1-B partial evidence](evidence/M1B_PROGRESS.md) documents four negative-scope passes and unverified foreground-retry/duplicate-field integration.

---

# Maple local CLI contract v4 — P1 READ-ONLY IMPLEMENTED

**Implementation:** `scripts/maple-cli.ps1` uses the already installed Microsoft WinApp CLI v0.7.1 through a bounded subprocess; `maple.cli/0.1` is the output schema. The path is ordinary ChatGPT Web -> existing Desktop Commander Remote -> this local PowerShell process. No OpenAI API, Codex, MCP service or new chatbot. The existing SDB `0.2.0-m1b` observer above is unchanged. **No approval-grant backend or action executor is implemented.**

```json
{
  "schemaVersion": "maple.cli/0.1-draft",
  "taskId": "example-task",
  "operation": "inspect",
  "target": {"expectedProcessId": 123, "expectedWindowHandle": 456, "expectedStartUtcTicks": 638000000000000000},
  "scope": {"maxNodes": 40, "maxDepth": 2, "timeoutMs": 8000},
  "grant": null
}
```

**The JSON request above is a conceptual contract, not the CLI input format.** The implemented P1 entry point accepts PowerShell parameters: `-Operation inspect|find|act`, required `-ExpectedProcessId`, `-ExpectedWindowHandle`, `-ExpectedStartUtcTicks`, `-Role` and `-Label` for find/dry-run, optional `-IncludeLabels`, and `-MaxDepth 1..3`, `-MaxNodes 1..60`, `-TimeoutMs 500..15000`. Defaults: depth 3, nodes 40, deadline 8000 ms. Foreground exact identity is rechecked before, after and following parsed observation. P1 `act` without `-DryRun` is BLOCKED before any WinApp invocation; `act -DryRun` only searches and returns `DRY_RUN_BLOCKED` with no granted authority and no effect. `verify` and `stop` do not exist yet. User-supplied UI text or a cached snapshot ID never authorizes input.

**P1B advisory plan (implemented 2026-10-31):** `-Operation plan -TaskId <UUID> -ActionKind Toggle|Select|Invoke -ExpectedOutcome <typed-outcome> -Role <role> -Label <exact-label>` plus full target scope. The read-only WinApp snapshot is checked for one candidate, age at most 5000ms, matching target identity, no node truncation and a compatible role/action/expected-outcome pair. Pure evaluator: `scripts/maple-plan-policy.ps1`. Valid preview returns `status=REVIEW_REQUIRED`, `authorization=NOT_AVAILABLE`, `execution=NONE` and a 10-second **advisory** `planId`. A plan ID, target fingerprint or task ID is NEVER an approval. Incomplete and ambiguous results are blocked. The simulated stop/takeover/dialog/replay flags in the offline policy tests are **not connected to live OS signals**. No grant issuer, postcondition verifier or action execution exists. See [P1B evidence](evidence/P1B_PLAN_POLICY_20261031.md).

**Implemented P1 output:** `schemaVersion, operation, status, errorCode, snapshotId, observedAtUtc, source, target, coverage, elements, matchCount, ambiguous, authorization, execution, elapsedMs`. Only action-control roles are serialized (Button/MenuItem/TabItem/CheckBox/RadioButton), with per-node `id, role, label, depth, parentId`; labels are **null by default** and `-IncludeLabels` must be explicitly requested. There is no textbox value, window title, screenshot, browser content, arbitrary WinApp field, raw stderr or document text in P1 output. Allowed statuses: `OBSERVED`, `CANDIDATE_ONLY`, `AMBIGUOUS`, `NOT_FOUND_IN_SCOPE`, `INCOMPLETE`, `DRY_RUN_BLOCKED`, `BLOCKED`. `contentsComplete=false` always, even if the bounded tree was not truncated; `CANDIDATE_ONLY` never proves global uniqueness or consent. Snapshot IDs and `nX` references are ephemeral and untrusted for future actions. Raw WinApp stdout is size-capped at 192 KiB; sanitized result at 16 KiB, and output/operation deadlines are bounded. No action terminal status `VERIFIED` is possible in P1.

Browser scope is per managed profile/origin. Playwright-managed Firefox is possible; attachment to a random existing personal Firefox tab is not guaranteed. Version mismatches, privacy violations, wrong focus, stale snapshots, duplicate controls and unexpected modal dialogs fail closed. No universal shell or arbitrary canvas coordinate action is part of this draft.

## P3 browser test receipt — isolated loopback only

`scripts/test-maple-p3-browser.cjs` implements only a disposable **fixture-only** managed Chromium proof. Options: `--mode probe|submit` (defaults to probe), and `--permit-fixture-submit` (required for the fixed synthetic submit operation). The browser is launched with an empty nonpersistent profile and permissionless context. A loopback-only ephemeral server provides `/form` and `/api/drafts`; requests outside its exact dynamic origin/path are aborted before reaching any website. This is **not** an OS network sandbox.

Both modes return short JSON: `suite, mode, status, errorCode, attemptedSubmission, postconditionVerified, fixtureSavedCount, originScope, blockedExternalRequests, usedPersonalBrowserProfile, checksPassed, checksFailed`. `FIXTURE_VERIFIED` is returned only after verifying the *fixture server state* independently of DOM status, with no blind retry. On uncertain post-submit failure, the status is `UNKNOWN_AFTER_POSSIBLE_SUBMIT` and the caller must not assume the action did not occur. No raw DOM, screenshots, sessions or credentials are emitted.

**Verified gate:** 20/20 independent synthetic form trials, 400/400 checks; duplicate/stale target rejection, external-request abort and idempotency 409. P3 neither modifies the existing disabled Maple `act` command nor supports personal Firefox-tab attachment, real websites or generic URL navigation. [P3 evidence](evidence/P3_ISOLATED_BROWSER_20261031.md).

## P2 fixture-only TogglePattern test receipt

The **only** executable Windows action in P2 lives in `scripts/test-maple-p2-fixture-toggle.ps1`, a non-production test runner that launches and verifies its own fixed WPF fixture. It accepts `-Mode Probe|Toggle`, `-Trials 1..20`, `-PermitFixtureToggle` and an optional `-PermitOwnedFixtureActivation`. It takes **no user-supplied HWND, PID, application path or control selector**. The general `maple.cli/0.1 act` operation is still disabled.

The test response includes `status=PROBE_VERIFIED|FIXTURE_VERIFIED|BLOCKED|UNKNOWN_AFTER_POSSIBLE_INPUT`, `requestedTrials`, `completedTrials`, `postconditionsVerified`, attempted fixture UIA operations and owned-fixture focus attempts. Never interpret `FIXTURE_VERIFIED` as authorization for arbitrary Windows applications. Unknown effects are not retried. [P2 evidence](evidence/P2A_WPF_TOGGLE_20261031.md).

## P1D test-only broker state contract

`tests/broker-state-model.ps1` and `scripts/test-maple-broker-model.ps1` define an **offline** `maple.broker-test/0.1` simulation. It is deliberately not callable through `maple-cli.ps1`, Desktop Commander as a live approval issuer, or a listening service. Synthetic intents carry `taskId, planId, PID, HWND, processStartUtcTicks, selector.role, labelFingerprint, proposedAction, expectedOutcome, snapshotId, previewExpiresAtUtc`. In-memory registration binds these fields; simulated review and reservation can happen only once. Simulated terminal states distinguish outcome match, mismatch and UNKNOWN, but none reflect actual OS input.

Every result states `authorization=SIMULATED_ONLY`, `execution=NONE` and `capabilityIssued=false`. This is **not** a token, credential or durable ledger. Four concurrent in-process test claims are serialized; cross-process/restart guarantees are NOT established. See [P1D results](evidence/P1D_BROKER_BOUNDARY_20261031.md).

## P1C local review receipt — no approval authority

`scripts/maple-local-review.ps1` accepts `-Mode Validate|Prompt` and requires the P1B plan parameters (task UUID, exact target PID/HWND/process start, role, label, action, expected outcome). It internally runs the existing scoped `plan` before returning or showing its own local review window. The response schema `maple.review/0.1` exposes `status`, `errorCode`, `mode`, `taskId`/`planId` if validated, `expiresAtUtc`, `elapsedMs` and these immutable denial-of-authority fields:

```json
{"authorization":"NOT_ISSUED","execution":"NONE","reviewIsExecutionGrant":false}
```

The only positive statuses are `PREVIEW_VALIDATED` (no dialog) and `REVIEW_NOTED` (local review button activated, **not authenticated human consent**). `EXPIRED`, `CANCELLED` and `BLOCKED` do not create grants. No action path consumes this receipt. This is not sufficient for P2: future post-dialog target revalidation, trusted issuer, cancellation and verification are still missing. [P1C evidence](evidence/P1C_LOCAL_REVIEW_20261031.md).

---

# Historical v3 cross-device task protocol (NOT IMPLEMENTED)



**Draft:** `maple.task/0.1-draft` as of 2026-10-31. This is a distinct **logical task contract** from SDB's implemented Windows-only UIA snapshot `0.2.0` / wrapper `0.2.0-m1b` above. No Maple HTTP server, MCP client, agent, device keys or action endpoint exists.

## Logical request (illustrative, not a callable endpoint)

```json
{
  "protocolVersion": "maple.task/0.1-draft",
  "taskId": "task-demo-001",
  "actionId": "action-demo-001",
  "idempotencyKey": "demo-idempotency-key",
  "originDeviceId": "paired-android-id",
  "targetDeviceId": "paired-windows-id",
  "capability": "windows.system.memory.read",
  "capabilityVersion": 1,
  "arguments": {},
  "issuedAtUtc": "2026-10-31T06:00:00Z",
  "expiresAtUtc": "2026-10-31T06:01:00Z",
  "grantRef": "target-verified-grant-reference"
}
```

These strings are **placeholders** and neither secret nor credentials. Actual transport-layer authenticated device identity/signature, canonical parameter binding, deduplication ledger and capability authorization must be specified and tested before action implementation. Do not trust a self-declared `grantRef`; the target verifies its own grants. Action IDs are not proof of permission or execution.

## Minimum typed capability catalog (proposed)

| Capability | Typed data | Executor and verification |
|---|---|---|
| `android.app.launch` | approved package/intent identifier, not arbitrary executable | Android native intent; report verified package foreground only if observable, otherwise HANDOFF |
| `android.phone.dial.prepare` | explicit selected number/contact reference, not bulk contacts | Android ACTION_DIAL; result HANDOFF to dialer, NEVER connected-call claim |
| `android.status.read` | enumerated non-sensitive status keys | Device OS API result with source/units/time or UNSUPPORTED |
| `windows.system.memory.read` | allowed metric enum only | Windows native API or constrained adapter; validated source/units/timestamp |
| `windows.app.launch` | approved app identity and fixed arguments | Safe native launch, postcondition or HANDOFF/UNKNOWN |
| `windows.media.play` | restricted playback target/mode | OS/browser media adapter; verify session playing if available |
| `ui.inspect` | target app/session and bounded scope | Platform-specific UIA/Accessibility; no raw secret values by default |
| `ui.action` | adapter-specific verified target + allowlisted action | **NOT MVP**, requires fresh scoped resolution and UI safety gates |

Never expose `shell.execute`, raw PowerShell, generic file access, `adb shell`, unrestricted MCP command or browser DevTools CDP as a default AI-proposed capability.

## Result and lifecycle semantics (proposed)

- Task transitions: `RECEIVED -> AUTHORIZED/NEEDS_APPROVAL -> DISPATCHED -> RUNNING -> VERIFYING -> terminal`.
- Terminal: `VERIFIED | HANDOFF | BLOCKED | UNSUPPORTED | FAILED | UNKNOWN | CANCELED | EXPIRED`. No `VERIFIED` merely on HTTP 200, process exit 0 or return from startActivity.
- Target returns task/action IDs, terminal/transition status, bounded duration, matched capability/version, verifier kind, sanitized evidence/limitations, and typed error code. Retain short redacted receipt locally; never persist full app UI/clipboard by default.
- All decisions that affect device state happen after target-side check of pairing, grant, target ID, expiry, nonce and idempotency before execution. Authorization is not supplied by the model.
- A durable target task ledger reconciles reconnects; `UNKNOWN` after possible side effect must not lead to blind retry. Idempotent status reads may retry with a bounded backoff.
- User confirmation for sensitive actions binds the precise action, device, parameters and short expiry; user cancellation prevents new steps and attempts safe interruption but cannot reverse finished external actions.
- Device offline: local native capabilities still work. Remote commands expire or require explicit resubmit; no deferred surprise call/app launch. Android background-launch restrictions may require notification tap.
- UI adapter observations include scope, target package/process, freshness and provenance. SDB `nX` snapshot IDs are ephemeral; always re-resolve and verify intended target before later input. No stable UI reference guaranteed across app redraws.

## Compatibility and test requirements

Version negotiation rejects unknown mandatory capability and incompatible schema; additive optional fields are allowed only with explicit compatibility tests. The same logical request can use local invocation, a LAN private channel, a supported hosted MCP route or later outbound relay, but the target enforces identical policy across all.

First real tests: Android installed-app native launch/dialer HANDOFF and authenticated Android->Windows RAM read; later Windows->Android and independently mobile-data cross-network. Negative tests for replay, revoked device, expired approval, wrong target, lost transport, unexpected foreground and user stop are mandatory. See [ROADMAP](ROADMAP.md) and [RELEASE_GATES](RELEASE_GATES.md).
