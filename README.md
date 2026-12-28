# Maple — Local-First AI Desktop & Coding Bridge (MCP)

> Give **ChatGPT, Claude, Gemini, DeepSeek, and local AI models** safe, owner-gated control of your Windows desktop, local repositories, and media — through one loopback-only MCP Hub.

[![Status](docs/CURRENT_STATUS.md)](docs/CURRENT_STATUS.md) · [**Roadmap**](docs/ROADMAP.md) · [**Security Model**](docs/SECURITY.md) · [**Architecture**](docs/ARCHITECTURE.md)

---

## Why Maple?

Most MCP servers give an AI either read-only toy tools or risky, unrestricted shell access. **Maple** sits between AI clients and your Windows PC with **explicit, time-limited, in-memory permission grants**, a **hard-coded denylist**, **Action Receipts**, and a clean **Control Center UI** — so you can let ChatGPT inspect and interact with real Windows apps without handing over the keys to your machine.

### Key Highlights

- **Windows Desktop Control (Freefall Bridge)** — Speaks the [Freefall](https://github.com/walidboulanouar/freefall) loopback WebSocket protocol (`freefall-windows.exe`):
  - **UI Inspection (`maple_freefall_inspect`)** — Defaults to `controls_only` (interactive buttons, tabs, fields, menus) while stripping `value` fields and omitting content rows/filenames for privacy.
  - **App Control (`maple_freefall_act`)** — Batches up to 20 guarded desktop commands (`click X Y`, `type <text>`, `scroll`, plain keys like `enter`/`tab`/`escape`) in Windows `background` mode.
  - **App Launching (`maple_freefall_open_app`)** — Opens Windows applications by name via `App Paths` registry / `Get-Command` (`shell: false`, zero string interpolation).
- **Rank 3 Time-Limited Grants (In-Memory Only)** — Grant **All Safe Apps (`*`)** or specific apps for **5–30 minutes** from the Control Center UI. Grants live strictly in RAM (never written to disk) and clear instantly on **Revoke**, **Disconnect**, **Esc × 2**, or restart.
- **Permanent Hard-Coded Denylist** — Password managers (`1Password`, `Bitwarden`, `KeePassXC`, `Dashlane`, `LastPass`, `NordPass`, `ProtonPass`, etc.) and shells/admin tools (`cmd`, `powershell`, `pwsh`, `WindowsTerminal`, `wt`, `regedit`, `mmc`, `taskmgr`, `secpol`, `gpedit`) are **always blocked**, even under `*`.
- **Media Playback & Local Media Tools** — Enum-only Win32 media keys (`maple_media_control`: `play_pause`, `next`, `previous`, `stop`, `mute`, `volume_up`, `volume_down`), bounded FFmpeg/FFprobe (`maple_media_probe`, `maple_media_ffmpeg`), and read-only CapCut draft inspection (`maple_capcut_drafts`).
- **Multi-Repo Coding & Quick Space Grants** — Discover local Git repos (`maple_dev_repos`), apply Rank 1–3 permissions across an entire workspace folder in one click, and run scoped edits, diffs, and checks with isolated client identities.
- **Self-Describing MCP Hub** — Returns concise `initialize` `instructions` with verified tool examples and filters HTTP `tools/list` down to **59 working tools** (hiding dead-end write tools that cannot be granted over HTTP) so AI clients succeed on the first try.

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
  UI["Control Center UI (5173)"] --> API["Control API (47823)"]
  API --> Policy
```

---

## Quick Start (Windows)

### Prerequisites
- **Windows 10/11** with **Node.js ≥ 22**
- *Optional:* **`freefall-windows.exe`** (auto-detected at `C:\Program Files\Freefall\bin\freefall-windows.exe` or via `MAPLE_FREEFALL_BIN`) for Desktop Control
- *Optional:* **FFmpeg / FFprobe** on `PATH` (or installed under `%LOCALAPPDATA%\Programs\FFmpeg`) for `maple_media_probe` and `maple_media_ffmpeg`

### Start Everything in One Command

From the repository root:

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

### 1. ChatGPT / Gemini Web (Tunnel + OAuth)
1. Open **`http://127.0.0.1:5173`** → **Connect → ChatGPT Tunnel**.
2. Save your `CONTROL_PLANE_API_KEY` (encrypted with **Windows DPAPI**) and click **Start Tunnel**.
3. Open **Connect → Desktop (Freefall)**, click **Connect Desktop**, and under **App Control (Rank 3)** select **All Safe Apps (`*`)** (or specific apps), pick a duration (`5–30 min`), and click **Enable App Control (Rank 3)**.
4. Try this prompt in ChatGPT (with Firefox open and not minimized):

> Check `maple_freefall_status`, inspect `firefox` with `maple_freefall_inspect({ "app": "firefox" })` to find the New Tab button and address bar centers, then use `maple_freefall_act` with `app: "firefox"` (`click X Y`, `type https://example.com`, `key enter` — no `ctrl+` shortcuts) to open `https://example.com`.

*(Whenever you update Maple or restart the server, click **Refresh** on the Maple connector in ChatGPT Settings and start a new chat so it picks up the latest tool list and `instructions`.)*

### 2. DeepSeek / Web Chats (MCP SuperAssistant)
Point the MCP SuperAssistant browser extension to `http://127.0.0.1:3006/mcp` (Streamable HTTP). It authenticates to the live Hub (`47821`) using a dedicated `mcp-superassistant` owner-only token file.

### 3. Maple Browser Extension (MV3)
Pair from **Control Center → Connect → Web AI Bridge**. Defaults are fail-closed (auto-run and auto-send off) and auto-pairing is restricted to port `5173`.

### 4. Local Stdio MCP Clients (Claude Code, Gemini CLI, Codex, Claude Desktop)
See [`packages/maple-gateway/README.md`](packages/maple-gateway/README.md) for stdio and `stdio-http-proxy.cjs` configuration examples.

---

## Security Model & Honest Limitations

### Security Guarantees
- **Loopback-only listeners (`127.0.0.1`):** External access is opt-in through an HTTPS tunnel + OAuth.
- **Isolated client identities:** `chatgpt-tunnel`, `mcp-superassistant`, browser extensions, and CLI agents never share or inherit grants.
- **DPAPI-protected keys & secret scrubbing:** Stored credentials use Windows DPAPI; Action Receipts omit typed keystroke text; sensitive window titles (e.g. `.env`, `.token`, `credentials`) are redacted from inspection output.
- **Zero model self-approval:** Host-verified grants can only be minted through the owner-authenticated Control API — never via MCP tool arguments.
- **Honest outcome reporting:** `UNKNOWN` and `UNAVAILABLE` diagnostics are distinct from execution errors (`isError: false`); read-only specialist actions record `OBSERVED_EXPECTED` (`sideEffectCommitted: 'NO'`).

### Known Limitations
- **Modifier shortcuts on Windows:** `freefall-windows.exe` CLI supports `guide` and `background` modes (not `drive`). Windows `background` mode uses `PostMessage`, so `click X Y`, `type`, `scroll`, and plain keys (`enter`, `tab`, `backspace`, `escape`) work, while modifier shortcuts like `ctrl+t` or `alt+f4` are rejected by Freefall with `bad_command: shortcuts with modifiers need drive mode on Windows`.
- **Window capture errors (`0x80070057`):** Windows Graphics Capture requires the target window to be open and **not minimized**.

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
  - [`packages/maple-gateway/README.md`](packages/maple-gateway/README.md) — Gateway & client configuration
- **Historical Archive:**
  - [`docs/archive/`](docs/archive/) — Superseded SDB plans, early delivery plans, and milestone logs
  - [`docs/evidence/`](docs/evidence/) — Dated fixture and acceptance evidence logs

---

## License

Private prototype. A public open-source license will be selected before publication or outside contributions.
