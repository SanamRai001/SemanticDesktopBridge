# Maple — Local-First AI Desktop & Coding Bridge (MCP)

> Give **ChatGPT, Claude, Gemini, DeepSeek, and local AI models** safe, owner-gated control of your Windows desktop, local repositories, and media — through one loopback-only MCP Hub.

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Node.js >= 22](https://img.shields.io/badge/Node.js-%E2%89%A522-339933.svg)](package.json)
[![Version](https://img.shields.io/badge/Maple-v0.3.1-blue.svg)](docs/CURRENT_STATUS.md)

[Quick Start](#quick-start-windows) · [Features](#complete-feature-overview) · [Engineering Solutions](#engineering-solutions--bugs-solved) · [Architecture](#architecture-overview) · [Security](#security-model--honest-limitations) · [Docs](#documentation-index)

---

## Why Maple?

Most MCP servers give an AI either read-only toy tools or risky, unrestricted shell access. **Maple** sits between AI clients and your Windows PC with **explicit, time-limited, in-memory permission grants**, a **hard-coded denylist**, **Action Receipts**, and a clean **Control Center UI** — so you can let ChatGPT inspect and interact with real Windows apps, repositories, and media without handing over the keys to your machine.

---

## Complete Feature Overview

### 1. Windows Desktop Control (Freefall Bridge)
Speaks the [Freefall](https://github.com/walidboulanouar/freefall) loopback WebSocket protocol (`freefall-windows.exe` v0.3.2):
- **Status (`maple_freefall_status`)** — Reports listening/connection state, session mode, bound app, frame metadata, and active `controlGrant`.
- **Privacy-First UI Inspection (`maple_freefall_inspect`)** — Discovers open windows (`windowsOnly: true`) and inspects UI Automation trees (`app: "firefox"`). Defaults to `controls_only` (interactive buttons, tabs, fields, menus) while stripping `value` fields and omitting content rows/filenames; `detail: "full"` is explicit opt-in.
- **Batched Desktop Actions (`maple_freefall_act`)** — Executes up to **20 guarded commands** per batch (`click X Y`, `type <text>`, `scroll`, plain keys like `enter`/`tab`/`backspace`/`escape`) with per-step `delay_ms` and stop-on-first-failure. Auto-rebinds `freefall-windows.exe` into `--mode background --private <app>`.
- **Guarded App Launching (`maple_freefall_open_app`)** — Opens Windows applications by name via `App Paths` registry / `Get-Command` (`shell: false`, zero string interpolation).
- **Rank 3 Time-Limited Grants (In-Memory Only)** — Grant **All Safe Apps (`*`)** or specific apps for **5–30 minutes** from the Control Center UI. Grants live strictly in RAM (never persisted to disk) and clear instantly on **Revoke**, **Disconnect**, **Esc × 2**, or restart.
- **Permanent Hard-Coded Denylist** — Password managers (`1Password`, `Bitwarden`, `KeePassXC`, `Dashlane`, `LastPass`, `NordPass`, `ProtonPass`, `Enpass`, `Keeper`, `RoboForm`, `CredentialUIBroker`) and shells/admin tools (`cmd`, `powershell`, `pwsh`, `WindowsTerminal`, `wt`, `conhost`, `regedit`, `mmc`, `taskmgr`, `secpol`, `gpedit`) are **always blocked**, even under `*`.

### 2. Media Playback & Local Creative Tools
- **Windows Media Keys (`maple_media_control`)** — Enum-only Win32 virtual media keys (`play_pause`, `next`, `previous`, `stop`, `mute`, `volume_up`, `volume_down`, optional `steps` `1..5` for volume) gated by the same Desktop Control grant.
- **Bounded FFmpeg / FFprobe (`maple_media_probe`, `maple_media_ffmpeg`)** — Read-only media probing and safe typed operations (`trim`, `concat`, `extract_audio`, `thumbnail`, `transcode`) with `shell: false`, `realpathSync` root confinement, overwrite protection, and sensitive-path blocking.
- **CapCut Draft Reader (`maple_capcut_drafts`)** — Read-only listing of local CapCut desktop drafts (name, updated time, duration, track count, clip count) with username redaction and file-size caps.

### 3. Multi-Repo Coding, Git & Quick Space Grants
- **Repository Discovery (`maple_dev_repos`, `maple_code_repos`)** — Automatically scans local Git repositories with scan-error reporting.
- **Quick Space Grants** — Apply Rank 1–3 permissions across an entire workspace folder of repos in one click from the Control Center UI (instead of granting repos one by one), with clamped TTLs and instant **Revoke All**.
- **Scoped Files, Search & Git (`maple_code_*`, `maple_dev_*`)** — Read/search/edit/create files confined to authorized roots, check diffs/logs, stage explicit paths, and perform guarded commits/review pushes with protected-branch blocking, `expectedHead` staleness checks, and non-force enforcement.

### 4. Multi-Client AI Connectivity
- **ChatGPT / Gemini Web (Tunnel + Remote OAuth)** — Save your `CONTROL_PLANE_API_KEY` once with **Windows DPAPI** in the Control Center and start/stop the tunnel with one button.
- **DeepSeek / Web Chats (MCP SuperAssistant Proxy)** — Local Streamable HTTP proxy on `http://127.0.0.1:3006/mcp` bridged to the live Hub (`47821`) with a dedicated `mcp-superassistant` owner-only token file (zero secrets in client config).
- **Maple Browser Extension (MV3)** — Side panel paired via **Connect → Web AI Bridge**. Fail-closed defaults (auto-run and auto-send off), cross-tab guard, and port-`5173` auto-pair restriction.
- **Local Stdio MCP Clients** — Works with Claude Code, Gemini CLI, Codex, and Claude Desktop (see [`packages/maple-gateway/README.md`](packages/maple-gateway/README.md)).
- **Self-Describing MCP Hub** — Sends concise `initialize` `instructions` with verified tool examples and filters HTTP `tools/list` down to **59 working tools** (hiding dead-end write tools that cannot be granted over HTTP) so AI clients pick the right tool on the first try.

### 5. Control Center UI, Personal Workspace & Ecosystem
- **My Maple Home & 4-Tab Control Center (`http://127.0.0.1:5173`)** — Single-page **My Maple** workspace (`Today`, tasks, goals, habits & streaks, notes, reminders) plus streamlined tabs: `Agent`, `Permissions`, `Connect`, `System` (Light/Dark theme, AuthGate, `maple-cli`).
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
| AI clients calling dead-end tools (`maple_agent_desktop`, `maple_desktop_act`) | Unified Hub write tools that cannot be granted over HTTP were still advertised in HTTP `tools/list`. | Filtered HTTP `tools/list` (`79 → 59` tools) to expose only grantable Unified Hub write tools (`maple_freefall_act`, `maple_freefall_open_app`, `maple_media_control`) and added `initialize` `instructions`. |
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
  Policy --> Freefall["Freefall Bridge (8765) — Windows UI & Input"]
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
- *Optional:* **`freefall-windows.exe`** (auto-detected at `C:\Program Files\Freefall\bin\freefall-windows.exe` or via `MAPLE_FREEFALL_BIN`) for Desktop Control
- *Optional:* **FFmpeg / FFprobe** on `PATH` (or under `%LOCALAPPDATA%\Programs\FFmpeg`) for `maple_media_probe` and `maple_media_ffmpeg`

### Start Everything in One Command

```powershell
node .\packages\maple-gateway\scripts\unified-local-supervisor.cjs --no-tunnel --enable-http-dev-writes
```

| Service | Address | Role |
|---|---|---|
| **Control Center UI** | `http://127.0.0.1:5173` | **My Maple** home + Control Center (`Agent`, `Permissions`, `Connect`, `System`) |
| **Maple Hub (MCP)** | `http://127.0.0.1:47821/mcp` | Loopback-only Streamable HTTP MCP Hub (`v0.3.1`, **59 tools over HTTP**) |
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

### Security Guarantees
- **Loopback-only listeners (`127.0.0.1`):** External access is opt-in through HTTPS tunnel + OAuth.
- **Isolated client identities:** `chatgpt-tunnel`, `mcp-superassistant`, browser extensions, and CLI agents never share or inherit grants.
- **DPAPI-protected keys & secret scrubbing:** Stored credentials use Windows DPAPI CurrentUser; Action Receipts omit typed keystroke text; sensitive window titles are redacted automatically.
- **Zero model self-approval:** Host-verified grants can only be minted through the owner-authenticated Control API — never via MCP tool arguments.
- **Honest outcome reporting:** `UNKNOWN` and `UNAVAILABLE` diagnostics return `isError: false`, distinct from policy denials and execution errors.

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
