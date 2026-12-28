# Maple Launch & Discoverability Kit (`v0.3.1`)

Ready-to-use copy and checklist to publish Maple and help developers discover it.

---

## 1. GitHub Repository Settings (**About** gear icon)

- **Description:**
  `Safe, owner-gated Windows desktop & coding control for ChatGPT, Claude, Gemini, and DeepSeek via one loopback-only MCP Hub.`
- **Topics (tags):**
  `mcp`, `model-context-protocol`, `chatgpt`, `claude`, `windows-automation`, `ai-agent`, `computer-use`, `freefall`, `local-first`, `ui-automation`, `ffmpeg`, `nodejs`, `typescript`
- **Optional rename:** `SemanticDesktopBridge` → `maple-mcp` or `maple` (GitHub automatically redirects the old URL).

---

## 2. Pre-Public Privacy Checklist

Before switching the repository to public:
- [ ] Scan docs, examples, and scripts for personal tunnel domains, usernames, or local paths (`Select-String` across `docs/`, `packages/`, `scripts/`).
- [ ] Confirm no `.token`, `.env`, `.dpapi`, `hub-clients.json`, or API keys exist in tracked files or Git history.
- [ ] Record a 20-second demo GIF with sensitive tabs/editors closed (never leave `.token` or `.env` files visible in window titles).

---

## 3. 20-Second Demo GIF Shot List

1. Open Maple Control Center (`http://127.0.0.1:5173`) → **Connect → Desktop (Freefall)**.
2. Click **Connect Desktop** → select **All Safe Apps (`*`)** → **Enable App Control (Rank 3)** (`5 min`).
3. In ChatGPT Web, send the Firefox prompt to inspect `firefox` and open `https://example.com`.
4. Show Firefox opening a new tab and loading **Example Domain** live.
5. Click **Revoke Control** in Maple to show instant kill-switch revocation.
6. Embed the GIF right below the tagline in `README.md`.

---

## 4. `v0.3.1` GitHub Release Notes (Copy-Paste Ready)

```markdown
## Maple v0.3.1 — Owner-Gated Windows Desktop Control & Self-Describing MCP Hub

Maple brings ChatGPT, Claude, Gemini, DeepSeek, and local AI models to your Windows PC through one loopback-only MCP Hub with explicit permission grants, Action Receipts, and a streamlined Control Center.

### Highlights
- **Windows Desktop Control via Freefall Bridge:** Inspect open windows and UI controls (`maple_freefall_inspect` with `controls_only` privacy default), run batched actions (`maple_freefall_act`: `click X Y`, `type`, `scroll`, plain keys), and launch apps safely (`maple_freefall_open_app`).
- **Rank 3 In-Memory Grants & Permanent Denylist:** Enable **All Safe Apps (`*`)** or specific apps for 5–30 minutes from the Control Center UI. Password managers and shells/admin tools (`cmd`, `powershell`, `WindowsTerminal`, `regedit`, `taskmgr`, etc.) are always blocked. Instant **Revoke / Disconnect / Esc × 2** kill-switch.
- **Media Playback & Local Media Tools:** Enum-only Win32 media keys (`maple_media_control`), bounded FFmpeg/FFprobe (`maple_media_probe`, `maple_media_ffmpeg`), and read-only CapCut draft inspection (`maple_capcut_drafts`).
- **Multi-Repo Quick Space Grants:** Grant Rank 1–3 permissions across an entire folder of local Git repos in one click.
- **Self-Describing MCP Hub:** Sends concise `initialize` `instructions` with verified Windows examples and filters HTTP `tools/list` to 59 working tools (hiding dead-end write tools).
- **Proxy Resilience & Accurate Receipts:** Auto-recovers expired Hub sessions on 404 in `stdio-http-proxy.cjs`, redacts sensitive window titles, and records `OBSERVED_EXPECTED` (`sideEffectCommitted: 'NO'`) for read-only specialist actions.

### Known Limitations
- Windows `background` mode supports `click X Y`, `type`, `scroll`, and plain keys (`enter`, `tab`, `backspace`, `escape`); modifier shortcuts (`ctrl+t`, `alt+f4`) require Freefall `drive` mode.
- Target windows must be open and not minimized to avoid Windows Graphics Capture `0x80070057`.

### Quick Start (Windows, Node.js >= 22)
```powershell
node .\packages\maple-gateway\scripts\unified-local-supervisor.cjs --no-tunnel --enable-http-dev-writes
```

Released under the MIT License.
```

---

## 5. Launch Post Drafts

### Hacker News — Show HN
**Title:** `Show HN: Maple – Owner-gated Windows desktop & coding control for ChatGPT/Claude via MCP`

> I wanted ChatGPT Web and local AI tools to inspect and interact with my real Windows apps and Git repos without handing over unrestricted shell access.
>
> Maple is a local-first MCP Hub (`127.0.0.1`) with a Control Center UI that bridges ChatGPT (Tunnel + OAuth + DPAPI key storage), DeepSeek (via MCP SuperAssistant proxy), Claude/Gemini/Codex (stdio), and local models (Ollama/LM Studio).
>
> Key security design:
> - **In-memory Rank 3 grants (5–30 min):** toggle `All Safe Apps (*)` or specific apps; clears on Revoke, Disconnect, Esc × 2, or restart.
> - **Permanent denylist:** password managers and shells/admin tools (`cmd`, `powershell`, `WindowsTerminal`, `regedit`, `taskmgr`) are always blocked even under `*`.
> - **Privacy-first UI inspection:** `controls_only` default omits file rows/filenames and redacts sensitive window titles.
> - **Honest limitations:** Windows `background` mode uses `PostMessage`, so `click X Y`, `type`, `scroll`, and plain keys work — modifier shortcuts like `ctrl+t` need Freefall `drive` mode.
>
> MIT licensed, Node.js >= 22. Feedback welcome!

### Reddit (`r/mcp`, `r/ChatGPT`, `r/ClaudeAI`, `r/LocalLLaMA`)
**Title:** `I built Maple (MIT) — safe, time-limited Windows desktop & Git control for ChatGPT/Claude/DeepSeek via one MCP Hub`

> Most MCP setups are either read-only or give an AI unrestricted terminal access. I built **Maple** to sit in between on Windows:
> - **Desktop control (Freefall bridge):** inspect UI controls (`controls_only` privacy default), click buttons, type text, scroll, open apps, and trigger media keys (`play_pause`, `next`, volume).
> - **Time-limited Rank 3 grants (in-memory only, 5–30 min):** enable `All Safe Apps (*)` or specific apps with one click in the Control Center, with a permanent denylist blocking password managers and shells (`cmd`, `powershell`, `WindowsTerminal`, etc.).
> - **Multi-repo coding + media tools:** Quick Space grants across folders of Git repos, plus bounded FFmpeg/FFprobe and read-only CapCut draft inspection.
> - **Self-describing MCP Hub:** sends exact `initialize` instructions and trims HTTP `tools/list` to 59 working tools so AI clients stop guessing wrong tools.
>
> Repo (MIT): `<your-github-repo-url>`

---

## 6. MCP Directory Submission Checklist

- [ ] **Official MCP Registry** / `punkpeye/awesome-mcp-servers` (GitHub PR)
- [ ] `mcp.so`
- [ ] `glama.ai/mcp/servers`
- [ ] `smithery.ai`
- [ ] `pulsemcp.com`
