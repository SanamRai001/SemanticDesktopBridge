# Maple Launch & Discoverability Kit (`v0.3.1`)

> **Reconciled:** 2026-12-30 (`main` · `48cc2b0`)
> Ready-to-use copy and checklist to publish Maple and help developers discover it. Keep all personal tunnel domains (`<your-tunnel-domain>`), tokens, and local secrets scrubbed before publishing.

---

## 1. GitHub Repository Settings (**About** gear icon)

- **Description:**
  `Safe, owner-gated Windows desktop, browser, media & coding control for ChatGPT, Claude, Gemini, and DeepSeek via one loopback-only MCP Hub.`
- **Topics (tags):**
  `mcp`, `model-context-protocol`, `chatgpt`, `claude`, `windows-automation`, `ai-agent`, `computer-use`, `noca`, `freefall`, `local-first`, `ui-automation`, `ffmpeg`, `nodejs`, `typescript`
- **Optional rename:** `SemanticDesktopBridge` → `maple-mcp` or `maple` (GitHub automatically redirects the old URL).

---

## 2. Pre-Public Privacy Checklist

Before switching the repository to public:
- [ ] Scan docs, examples, and scripts for personal tunnel domains, usernames, or local paths (`Select-String` across `docs/`, `packages/`, `scripts/`).
- [ ] Confirm no `.token`, `.env`, `.dpapi`, `.pem`, `.venv/`, `hub-clients.json`, or API keys exist in tracked files or Git history.
- [ ] Confirm `packages/maple-gateway/package.json` still has `0` dependencies and `0` devDependencies.
- [ ] Record a 20-second demo GIF with sensitive tabs/editors closed (never leave `.token` or `.env` files visible in window titles).

---

## 3. 20-Second Demo GIF Shot List

1. Open Maple Control Center (`http://127.0.0.1:5173`) → **Home** / **Connect** desktop control.
2. Select **All Safe Apps (`*`)** or a target app → **Enable App Control (Rank 3)** (`5 min`).
3. In ChatGPT Web or Coding Agent, trigger a `stateId`-bound NOCA Desktop / Browser or Freefall action on a benign app (e.g., Firefox opening `https://example.com`).
4. Show the action completing live and inspect the **Action Receipt**.
5. Click **Revoke Control** in Maple to show instant kill-switch revocation.
6. Embed the GIF right below the tagline in `README.md`.

---

## 4. `v0.3.1` GitHub Release Notes (Copy-Paste Ready)

```markdown
## Maple v0.3.1 — Owner-Gated Windows Desktop, Browser & Coding Control via One Loopback MCP Hub

Maple brings ChatGPT, Claude, Gemini, DeepSeek, and local AI models (Ollama/LM Studio) to your Windows PC through one zero-dependency, loopback-only MCP Hub with explicit permission grants, Action Receipts, My Maple workspace, and a 5-tab Control Center.

### Highlights
- **NOCA Desktop & Browser + Freefall Fallback:** Loopback CA-verified HTTPS desktop (`:18000`, `stateId`-bound SendInput + UIA, modifier hotkeys, `idempotency_key`, `verifyAfter`, `controls_only` privacy default) and browser (`:8001`, `browser-use`/CDP with `http(s)`-only URL rules), alongside Freefall (`:8765`) for fast app launching and UIA fallback.
- **Rank 3 In-Memory Grants & Permanent Denylist:** Enable **All Safe Apps (`*`)** or specific apps for 1–30 minutes from the Control Center UI. Password managers and shells/admin tools (`cmd`, `powershell`, `WindowsTerminal`, `regedit`, `taskmgr`, etc.) are always blocked. Instant **Revoke / Disconnect** kill-switch.
- **Native Desktop Commander Parity & Media Tools:** EOL-preserving Smart Edit with closest-block diagnostics, bounded `.docx`/`.xlsx`/`.pdf` document reading, `rg`-backed search sessions, workspace-confined terminal sessions, Win32 media keys (`maple_media_control`), bounded FFmpeg/FFprobe (`maple_media_probe`, `maple_media_ffmpeg`), and read-only CapCut draft inspection (`maple_capcut_drafts`).
- **Multi-Repo Quick Space Grants & My Maple:** Grant Rank 2 permissions across a folder of local Git repos, and manage daily tasks, habits, and notes in the My Maple workspace.
- **Clear HTTP Tool Exposure:** Loopback Hub `/mcp` filters tools cleanly by risk tier — **52** read/status/agent tools by default, or **72** tools with `--enable-http-dev-writes` (plus **53** unified static tools inside the built-in Coding Agent and MV3 Browser Extension).
- **Proxy Resilience & Encrypted Vaults:** Auto-recovers expired Hub sessions on 404 in `stdio-http-proxy.cjs`, stores provider & tunnel secrets via Windows DPAPI + AES-256-GCM, and scrubs sensitive paths/titles from receipts.

### Known Scope & Limitations
- Windows-first (`Node >= 22`, `Python >= 3.12` for NOCA). `packages/maple-android` is currently **on hold**.
- `maple_media_ffmpeg` is currently available in the built-in Coding Agent / Control Center (not yet exposed in HTTP `HTTP_GRANTABLE_UNIFIED_WRITE_TOOLS`).
- Target windows must be open and not minimized for screen capture.

### Quick Start (Windows, Node.js >= 22)
```powershell
node .\packages\maple-gateway\scripts\unified-local-supervisor.cjs --no-tunnel --enable-http-dev-writes
```

Released under the MIT License.
```

---

## 5. Launch Post Drafts

### Hacker News — Show HN
**Title:** `Show HN: Maple – Owner-gated Windows desktop, browser & coding control for ChatGPT/Claude via MCP`

> I wanted ChatGPT Web and local AI tools to inspect and interact with my real Windows apps, browser tabs, and Git repos without handing over unrestricted shell access.
>
> Maple is a local-first MCP Hub (`127.0.0.1`, zero npm dependencies in the gateway) with a React Control Center that bridges ChatGPT (Cloudflare Tunnel + OAuth 2.1 + DPAPI key storage), DeepSeek/Gemini/Claude Web (MV3 Extension or MCP SuperAssistant proxy), CLI agents (stdio), and local models (Ollama/LM Studio).
>
> Key security design:
> - **In-memory Rank 3 grants (1–30 min):** toggle `All Safe Apps (*)` or specific apps; clears on Revoke, Disconnect, or restart.
> - **Permanent denylist:** password managers and shells/admin tools (`cmd`, `powershell`, `WindowsTerminal`, `regedit`, `taskmgr`) are always blocked even under `*`.
> - **NOCA Desktop & Browser over CA-verified HTTPS:** `stateId`-bound UIA/SendInput actions with `idempotency_key` and `http(s)`-only browser navigation.
> - **Privacy-first inspection:** `controls_only` default omits input values and redacts sensitive window titles/paths.
>
> MIT licensed, Node.js >= 22 + Python >= 3.12 (for optional NOCA). Feedback welcome!

### Reddit (`r/mcp`, `r/ChatGPT`, `r/ClaudeAI`, `r/LocalLLaMA`)
**Title:** `I built Maple (MIT) — safe, time-limited Windows desktop, browser & Git control for ChatGPT/Claude/DeepSeek via one MCP Hub`

> Most MCP setups are either read-only or give an AI unrestricted terminal access. I built **Maple** to sit in between on Windows:
> - **Desktop & Browser control (NOCA + Freefall):** inspect UI controls (`controls_only` privacy default), click/type/hotkey with `stateId` freshness checks, launch apps, automate Chromium/Edge (`http(s)`-only), and trigger media keys (`play_pause`, `next`, volume).
> - **Time-limited Rank 3 grants (in-memory only, 1–30 min):** enable `All Safe Apps (*)` or specific apps with one click in the Control Center, with a permanent denylist blocking password managers and shells (`cmd`, `powershell`, `WindowsTerminal`, etc.).
> - **Coding, document & media tools:** Quick Space grants across Git repos, Smart Edit, `.docx`/`.xlsx`/`.pdf` reading, bounded FFmpeg/FFprobe, and read-only CapCut draft inspection.
> - **Clean MCP HTTP surface:** exposes **52** read/status tools by default or **72** tools with `--enable-http-dev-writes` (and **53** static tools inside the built-in Coding Agent / MV3 extension).
>
> Repo (MIT): `<your-github-repo-url>`

---

## 6. MCP Directory Submission Checklist

- [ ] **Official MCP Registry** / `punkpeye/awesome-mcp-servers` (GitHub PR)
- [ ] `mcp.so`
- [ ] `glama.ai/mcp/servers`
- [ ] `smithery.ai`
- [ ] `pulsemcp.com`
