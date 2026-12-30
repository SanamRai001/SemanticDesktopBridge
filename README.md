# Maple — Local-First AI Desktop & Coding Bridge (MCP)

> Give **ChatGPT, Claude, Gemini, DeepSeek, and local AI models** safe, owner-gated control of your Windows desktop, local repositories, and media — through one loopback-only MCP Hub.

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Node.js >= 22](https://img.shields.io/badge/Node.js-%E2%89%A522-339933.svg)](package.json)
[![Version](https://img.shields.io/badge/Maple-v0.3.1-blue.svg)](docs/CURRENT_STATUS.md)

[Website](https://sanamrai001.github.io/SemanticDesktopBridge/) · [Quick Start](#quick-start-windows) · [Features](#complete-feature-overview) · [Engineering Solutions](#engineering-solutions--bugs-solved) · [Architecture](#architecture-overview) · [Security](#security-model--honest-limitations) · [Docs](#documentation-index)

---

## Why Maple?

Most MCP servers give an AI either read-only toy tools or risky, unrestricted shell access. **Maple** sits between AI clients and your Windows PC with **explicit, time-limited, in-memory permission grants**, a **hard-coded denylist**, **Action Receipts**, and a clean **Control Center UI** — so you can let ChatGPT inspect and interact with real Windows apps, repositories, and media without handing over the keys to your machine.

---

## Complete Feature Overview

### 1. Windows Desktop & Browser Control (NVIDIA NOCA + Freefall Fallback)

- **Primary Windows Desktop Controller (`maple_noca_*` on `127.0.0.1:18000`)** — Powered by Maple's loopback NVIDIA NOCA Windows controller (`SendInput` + UI Automation, supporting real modifier hotkeys like `["ctrl", "t"]`):
  - `maple_noca_status` — Reports controller readiness, visual/UIA workers, and `cleanupUnknown` state.
  - `maple_noca_windows` — Lists visible windows with capability tags and `redactSensitiveText` title scrubbing.
  - `maple_noca_screenshot` & `maple_noca_snapshot` — Capture screen geometry (`stateId`) and `controls_only` UIA element refs (`@e1`, `@e2`, …) required for state-bound actions.
  - `maple_noca_act` — Executes state-bound visual/UIA actions with optional `idempotency_key`, `expect`, `deadline_ms`, and `verifyAfter` (`true` runs a lightweight post-action title/UIA/screenshot diff and returns `VERIFICATION_FAILED` if nothing changed). Surfaces `successorStateId`, `cleanupUnknown`, and `stale_observation` (pre-dispatch UI shift) without blind retries.
- **Dedicated Chromium/CDP Browser Controller (`maple_noca_browser_*` on `127.0.0.1:8001`)**:
  - `maple_noca_browser_status` & `maple_noca_browser_tabs` — Inspect controller readiness, active sessions, and open browser tabs/URLs.
  - `maple_noca_browser_navigate` & `maple_noca_browser_act` — Rank 3–gated navigation and DOM/tab interaction (`click`, `type`, `scroll`, `scroll_to_text`, `back`, `refresh`, dropdowns, tab lifecycle) restricted to `http:`, `https:`, and `about:blank` URLs.
- **Freefall Fallback (`maple_freefall_*` on `127.0.0.1:8765`)** — Kept as fallback (notably `maple_freefall_open_app` for guarded app launching via `App Paths` / `Get-Command`, plus `maple_freefall_status`, `maple_freefall_inspect`, `maple_freefall_act`).
- **Rank 3 Time-Limited Grants & Permanent Denylist** — Grant **All Safe Apps (`*`)** or specific apps for **5–30 minutes** in RAM only (cleared on **Revoke**, **Disconnect**, **Esc × 2**, or restart). Password managers (`1Password`, `Bitwarden`, `KeePassXC`, `Dashlane`, `LastPass`, `NordPass`, `ProtonPass`, `Enpass`, `Keeper`, `RoboForm`, `CredentialUIBroker`) and shells/admin tools (`cmd`, `powershell`, `pwsh`, `WindowsTerminal`, `wt`, `conhost`, `regedit`, `mmc`, `taskmgr`, `secpol`, `gpedit`) are **permanently blocked**, even under `*`.

### 2. Media Playback & Local Creative Tools
- **Windows Media Keys (`maple_media_control`)** — Enum-only Win32 virtual media keys (`play_pause`, `next`, `previous`, `stop`, `mute`, `volume_up`, `volume_down`, optional `steps` `1..5` for volume) gated by the same Desktop Control grant.
- **Bounded FFmpeg / FFprobe (`maple_media_probe`, `maple_media_ffmpeg`)** — Read-only media probing and safe typed operations (`trim`, `concat`, `extract_audio`, `thumbnail`, `transcode`) with `shell: false`, `realpathSync` root confinement, overwrite protection, and sensitive-path blocking.
- **CapCut Draft Reader & Editor (`maple_capcut_drafts`, `maple_capcut_edit`)** — Read-only listing of local CapCut desktop drafts (name, updated time, duration, track count, clip count) plus backup-first deterministic JSON edits (`inspect_tracks`, `trim_segment`, `remove_segment`, `update_text`) writing `draft_content.json.maple.bak` before any change.

### 3. Multi-Repo Coding, Git & Quick Space Grants
- **Repository Discovery (`maple_dev_repos`, `maple_code_repos`)** — Automatically scans local Git repositories with scan-error reporting.
- **Quick Space Grants** — Apply Rank 1–3 permissions across an entire workspace folder of repos in one click from the Control Center UI (instead of granting repos one by one), with clamped TTLs and instant **Revoke All**.
- **Scoped Files & Multi-Format Reading (`maple_code_read_file`, `maple_code_create_file`)** — Read/create files confined to authorized roots with negative `startLine` tail reads (e.g., `-50`) and bounded pure-Node `.docx`/`.xlsx`/`.pdf` text extraction (`zlib` zip-bomb/size caps, `scrubSecrets` redaction, and `pdf_extractor_unavailable` fallback on encrypted/scanned PDFs; arbitrary binaries and `isSensitivePath` targets remain blocked).
- **Smart Exact Edits (`maple_code_edit_file`)** — Preserves original EOL (`\r\n` vs `\n`), enforces exact `expectedReplacements` counts, and returns a diagnostic closest-block line range, similarity score, and compact diff hint on exact-match failure without ever applying silent fuzzy edits.
- **Paginated Code & File Search (`maple_code_search`)** — Uses `rg` (`ripgrep`) when on `PATH` with a pure-Node recursive fallback across `content` and `files` modes (`regex`, `ignoreCase`, `fileGlob`, `contextLines`), TTL/capacity-bounded pagination (`sessionId`, `offset`, `limit`; 5-min TTL, max 20 sessions), and strict `isSensitivePath` + `scrubSecrets` enforcement.
- **Interactive Background Terminal (`maple_terminal_bg_start`, `maple_terminal_bg_input`, `maple_terminal_bg_output`, `maple_terminal_bg_stop`)** — Send `stdin` (`input`, `appendNewline`, bounded `waitMs`) to live managed background processes via `maple_terminal_bg_input` and read buffered logs via `maple_terminal_bg_output` with line-based `offset` and `length` pagination. Remote HTTP execution requires explicitly enabling the **OFF-by-default** `Allow remote background terminal (high risk, max 15 min)` toggle in Control Center's Rank 3 grant panel.
- **Guarded Git (`maple_code_git_*`, `maple_dev_*`)** — Inspect status/diffs/logs, stage explicit paths, and perform guarded commits/review pushes with protected-branch blocking, `expectedHead` staleness checks, and non-force enforcement.

### 4. Multi-Client AI Connectivity
- **ChatGPT / Gemini Web (Tunnel + Remote OAuth)** — Save your `CONTROL_PLANE_API_KEY` once with **Windows DPAPI** in the Control Center and start/stop the tunnel with one button.
- **DeepSeek / Web Chats (MCP SuperAssistant Proxy)** — Local Streamable HTTP proxy on `http://127.0.0.1:3006/mcp` bridged to the live Hub (`47821`) with a dedicated `mcp-superassistant` owner-only token file (zero secrets in client config).
- **Maple Browser Extension (MV3)** — Side panel paired via **Connect → Web AI Bridge**. Fail-closed defaults (auto-run and auto-send off), cross-tab guard, and port-`5173` auto-pair restriction.
- **Local Stdio MCP Clients** — Works with Claude Code, Gemini CLI, Codex, and Claude Desktop (see [`packages/maple-gateway/README.md`](packages/maple-gateway/README.md)).
- **Self-Describing MCP Hub** — Sends concise `initialize` `instructions` with verified tool examples and filters HTTP `tools/list` down to **52 working tools (77 with `--enable-http-dev-writes`)** (with remote background terminal tools additionally gated behind the OFF-by-default `allowRemoteTerminal` Rank 3 toggle, max 15 min) so AI clients pick the right tool on the first try.

### 5. Control Center UI, Personal Workspace & Ecosystem
- **5-Tab Control Center (`http://127.0.0.1:5173`)** — `Home` (**My Maple** workspace: `Today`, tasks, goals, habits & streaks, notes, reminders), `Connect`, `Permissions`, `Agent`, and `System` (Light/Dark theme, AuthGate, `maple-cli`).
- **Built-in Coding & Personal Agent** — Multi-provider router supporting **Gemini**, **Ollama**, and **LM Studio**.
- **Ecosystem & Automation** — Outbound MCP Server Manager, Plugins Hub, Skillful Catalog & Subagents, Scheduled Workflows, Owned Visual & Browser Fixtures (`maple_visual_fixture`, `maple_browser_fixture`), and grounded **Action Receipts** (`maple_receipts_recent`).
- **Android Companion (`packages/maple-android`)** — Present in repo; currently **on hold** while Windows desktop & web AI workflows are prioritized.

---

## Engineering Solutions & Bugs Solved

Real production issues uncovered during live ChatGPT Web ↔ Windows testing and how Maple solves them:

| Problem Encountered | Root Cause | Solution Implemented |
|---|---|---|
| `bad computer.commands data: invalid type: string "firefox", expected struct Target` | Freefall's Rust `WireCommand.target` expects `{ x, y, display? }` coordinates, not an app name string. | Never serialize string targets onto `wire.target` (keep denylist checks on them); serialize `target` only as `{ x, y, display? }`, add `element: { table, n }`, and move app selection to top-level `app`. |
| `no_frame_mapping` on every `maple_freefall_act` call | Freefall checks `c.frame_seq.or(c.seq)` on **each individual `WireCommand`** inside `cmds[]`, not only the outer envelope. | Attach `frame_seq` onto every `WireCommand` inside `cmds[]` (both batch and sequential paths) and wait for the first `frameMeta.seq` before dispatching. |
| `bad_command: shortcuts with modifiers need drive mode on Windows` | Freefall Windows `background` mode uses Win32 `PostMessage`, which cannot hold modifier keys (`Ctrl`, `Alt`, `Win`). | Documented & baked into MCP `initialize` `instructions` + tool description: use `click X Y` (from `maple_freefall_inspect`), `type`, `scroll`, and plain keys (`enter`, `tab`, `backspace`, `escape`). |
| AI clients calling dead-end tools (`maple_agent_desktop`, `maple_desktop_act`) | Unified Hub write tools that cannot be granted over HTTP were still advertised in HTTP `tools/list`. | Filtered HTTP `tools/list` (`79 → 52` tools, `72` with `--enable-http-dev-writes`) to expose only grantable Unified Hub write tools (`maple_freefall_act`, `maple_freefall_open_app`, `maple_media_control`) and added `initialize` `instructions`. |
| File Explorer UI inspection leaked filenames, sizes, OneDrive metadata & `value` fields | Full UIA dumps returned `row`, `cell`, `text`, and `document` nodes by default. | Defaulted `maple_freefall_inspect` and `/api/v1/freefall/ax-query` to `detail: 'controls_only'` (stripping `value`, omitting content rows), with explicit `detail: 'full'` opt-in. |
| Sensitive window titles (e.g. `maple-control-bootstrap.token - Notepad`) appeared in inspection output | Window titles and AX labels were returned unredacted. | Added `redactSensitiveText()` / `sanitizeAxWindows()` / `sanitizeAxElements()` plus frame clearing when a password manager is foregrounded. |
| Read-only specialist calls (e.g. `list_sessions`) logged as `UNKNOWN` / `RECONCILE_FIRST` | `agent-orchestrator.cjs` omitted `outcome`, `riskRank`, and `sideEffectCommitted` when writing receipts. | Mapped `COMPLETED`/`VERIFIED` → `OBSERVED_EXPECTED`, inferred `riskRank: 0` + `sideEffectCommitted: 'NO'` for read-only actions. |
| `404 session_not_found` after Hub restarts on MCP SuperAssistant Proxy | Proxy held stale `mcp-session-id` across restarts. | Added transparent single re-`initialize` + retry recovery (with 60s timeout) in `stdio-http-proxy.cjs`. |
| Freefall launched its own Python brain on `8766` or exited after ~2 minutes | Missing RFC 6455 close code `1008` on `/v1/freefall-probe` and omitted `--seconds` flag. | Implemented `/v1/freefall-probe` closing with `1008` (`CloseCode::Policy`) and passed explicit `--seconds 86400`. |
| Confusing grant counts across `maple_status` tools | Audit/visibility records were shown alongside effective Rank 2 broker grants. | Separated `activeRank2Grants` (`ENFORCED_RANK2_BROKER`) from `capabilityStoreRecords` (`AUDIT_VISIBILITY_ONLY`). |

---

## Architecture Overview

```mermaid
flowchart LR
  Clients["ChatGPT Web / Claude / Gemini / DeepSeek"] --> Entry["Tunnel / OAuth (47822) or MCP Proxy (3006)"]
  Entry --> Hub["Maple Hub (47821/mcp)"]
  Hub --> Policy["Policy Engine & In-Memory Rank 1–3 Grants"]
  Policy --> Noca["NOCA Desktop (18000) & Browser (8001) — Primary"]
  Policy --> Freefall["Freefall Bridge (8765) — App Launch & Fallback"]
  Policy --> Repos["Local Git Repositories & Checks"]
  Policy --> Media["Media Keys & FFmpeg / CapCut Reader"]
  Policy --> Workspace["My Maple Workspace, Plugins & Workflows"]
  UI["Control Center UI (5173)"] --> API["Control API (47823)"]
  API --> Policy
```

---

## Quick Start (Windows)

### Prerequisites
- **Windows 10/11** with **Node.js ≥ 22**
- *Optional:* **Python ≥ 3.12** (or `uv`) for NVIDIA NOCA Desktop & Browser controllers (`maple_noca_*`, `maple_noca_browser_*`)
- *Optional:* **`freefall-windows.exe`** (auto-detected at `C:\Program Files\Freefall\bin\freefall-windows.exe` or via `MAPLE_FREEFALL_BIN`) for Desktop Control fallback
- *Optional:* **FFmpeg / FFprobe** on `PATH` (or under `%LOCALAPPDATA%\Programs\FFmpeg`) for `maple_media_probe` and `maple_media_ffmpeg`

### Set Up NOCA & Run Local Preflight

```powershell
Set-Location .\packages\maple-gateway
npm run setup:noca
npm run doctor:local
```

- `npm run setup:noca` creates the isolated `.venv/` environments for `packages/maple-noca-desktop` and `packages/maple-noca-browser` (using `uv` when available or `python -m venv` + `pip`) and runs preflight checks.
- `npm run doctor:local` verifies Node.js, Python, NOCA virtual environments, OpenSSL, `rg`, `cloudflared`, and local loopback ports without touching or printing secrets.

### Start Everything in One Command

```powershell
node .\packages\maple-gateway\scripts\unified-local-supervisor.cjs --no-tunnel --enable-http-dev-writes
```

| Service | Address | Role |
|---|---|---|
| **Control Center UI** | `http://127.0.0.1:5173` | **My Maple** home + Control Center (`Agent`, `Permissions`, `Connect`, `System`) |
| **Maple Hub (MCP)** | `http://127.0.0.1:47821/mcp` | Loopback-only Streamable HTTP MCP Hub (`v0.3.1`, **52 tools over HTTP** (72 with `--enable-http-dev-writes`)) |
| **Remote OAuth Gateway** | `http://127.0.0.1:47822` | OAuth proxy for HTTPS tunnel (`https://<your-tunnel-domain>`) |
| **Control API** | `http://127.0.0.1:47823` | REST API for Control Center, `maple-cli`, and Browser Extension Bridge |
| **Lifecycle Control** | `http://127.0.0.1:47824` | Token-protected supervisor controls (tunnel start/stop, status, restart) |
| **MCP SuperAssistant Proxy** | `http://127.0.0.1:3006/mcp` | Local Streamable HTTP bridge to the live Hub (zero secrets in config) |

---

## Connecting Clients & First 60-Second Test

1. **Open Control Center:** `http://127.0.0.1:5173` → **Connect → ChatGPT Tunnel**, save your `CONTROL_PLANE_API_KEY` (Windows DPAPI), and click **Start Tunnel**.
2. **Enable Desktop Control:** Go to **Connect → Desktop (Freefall)** → click **Connect Desktop** → under **App Control (Rank 3)** select **All Safe Apps (`*`)** (or specific apps), pick `5–30 min`, and click **Enable App Control (Rank 3)**.
3. **Test in ChatGPT** *(with Firefox open and not minimized)*:

> Check `maple_freefall_status`, inspect `firefox` with `maple_freefall_inspect({ "app": "firefox" })` to find the New Tab button and address bar centers, then use `maple_freefall_act` with `app: "firefox"` (`click X Y`, `type https://example.com`, `key enter` — no `ctrl+` shortcuts) to open `https://example.com`.

*(After updating or restarting Maple, click **Refresh** on the Maple connector in ChatGPT Settings and start a new chat so it reloads the updated tool list and `instructions`.)*

---

## Security Model & Honest Limitations

### Security Guarantees & NOCA Safety Invariants
- **Loopback-only (`127.0.0.1`) + CA-verified HTTPS + Bearer Auth:** External access is opt-in through HTTPS tunnel + OAuth. Each local NOCA controller binds strictly to `127.0.0.1` with CA-verified TLS and per-controller random bearer tokens stored in `%LOCALAPPDATA%\Maple\` (`noca/` and `noca-browser/`), never committed to Git or printed to logs.
- **Authoritative Maple safety gates:** Rank 3 owner grants (`All Safe Apps (*)` or explicit allowlist) and the permanent password-manager/shell denylist gate both `maple_noca_*` and `maple_noca_browser_*`. Desktop inspection defaults to `controls_only` with `redactSensitiveText` and scrubbed receipts (typed text is omitted); browser navigation allows only `http:`, `https:`, and `about:blank`.
- **Isolated client identities:** `chatgpt-tunnel`, `mcp-superassistant`, browser extensions, and CLI agents never share or inherit grants.
- **DPAPI-protected keys & zero model self-approval:** Stored credentials use Windows DPAPI CurrentUser; host-verified grants can only be minted through the owner-authenticated Control API — never via MCP tool arguments.
- **No unverified "done" claims:** `cleanupUnknown` or uncertain dispatch outcomes record `UNKNOWN` receipts with `retryPolicy: RECONCILE_FIRST` (never blind-retried), `verifyAfter: true` fails explicitly with `VERIFICATION_FAILED` when no observable change occurred, and `stale_observation` rejects shifted UI states cleanly before dispatch.

### Known Limitations
- **Modifier shortcuts on Windows:** `freefall-windows.exe` CLI supports `guide` and `background` modes (not `drive`). Windows `background` mode supports `click X Y`, `type`, `scroll`, and plain keys (`enter`, `tab`, `backspace`, `escape`); modifier shortcuts (`ctrl+t`, `alt+f4`) require Freefall `drive` mode.
- **Window capture (`0x80070057`):** Windows Graphics Capture requires the target window to be open and **not minimized**.

---

## Verification

```powershell
# Focused Freefall, Rank 3 gate, receipts, batch grants & parity tests
Push-Location packages/maple-gateway
node --test --test-concurrency=1 `
  test/freefall-bridge.test.cjs `
  test/freefall-rank3-http-gate.test.cjs `
  test/agent-orchestrator-receipts.test.cjs `
  test/workspace-grants-batch.test.cjs `
  test/gateway-parity.test.cjs
Pop-Location

# Control Center production build (TypeScript + Vite)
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
  - [`docs/LAUNCH_KIT.md`](docs/LAUNCH_KIT.md) — GitHub metadata, `v0.3.1` release notes, demo script, and launch posts
  - [`packages/maple-gateway/README.md`](packages/maple-gateway/README.md) — Gateway & client configuration
- **Historical Archive:**
  - [`docs/archive/`](docs/archive/) — Superseded SDB plans, early delivery plans, and milestone logs
  - [`docs/evidence/`](docs/evidence/) — Dated fixture and acceptance evidence logs

---

## License

Released under the [MIT License](LICENSE).
