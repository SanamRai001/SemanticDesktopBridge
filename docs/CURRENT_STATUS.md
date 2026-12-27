# Maple — Current Status (Single Source of Truth)

**Last reconciled:** 2026-12-27
**Branch / HEAD:** `fix/maple-main-security-and-wiring-20261217` (`9dbfdfb`, synced with `origin`)
**Roadmap:** [`docs/ROADMAP.md`](./ROADMAP.md)
Historical milestone logs, dated proposals, and superseded catalogs are archived in [`docs/archive/`](./archive/).

---

## 1. Active Runtime & Ports

Launched via `node packages/maple-gateway/scripts/unified-local-supervisor.cjs` (optional flags: `--no-tunnel`, `--no-browser`, `--enable-http-dev-writes`):

| Service | Default Address | Purpose |
|---|---|---|
| **Maple Hub (MCP)** | `http://127.0.0.1:47821/mcp` | Loopback-only Streamable HTTP MCP Hub (`v0.3.1`), serving unified tools & Rank 2/3 enforcement |
| **Remote OAuth Gateway** | `http://127.0.0.1:47822` | OAuth proxy for remote HTTPS connector (`https://maple-mcp.sanam-rai.com.np`) |
| **Control API** | `http://127.0.0.1:47823` | Loopback REST API for Control Center, `maple-cli`, and Browser Extension Bridge |
| **Lifecycle Control** | `http://127.0.0.1:47824` | Token-protected supervisor lifecycle endpoints (tunnel start/stop, status, restart) |
| **Control Center UI** | `http://127.0.0.1:5173` | Vite React UI (`My Maple` home + 4-tab Control Center) |
| **MCP SuperAssistant Proxy** | `http://127.0.0.1:3006/mcp` | Streamable HTTP proxy bridged to the live Hub via `stdio-http-proxy.cjs` (71 tools verified) |

---

## 2. Product Surface Map

- **My Maple (Default Home):** Single-page daily workspace (focus objectives, quick tasks, habits/streaks, embedded **Ask Maple** quick bar).
- **Control Center (4 Primary Tabs, hash-routed):**
  1. **Agent:** Multi-turn Coding & Personal AI Agent with safe read auto-run, inline `Approve & Run` / `Deny` cards for Rank 2–4 writes, and right rail (`Sessions`, `Git Diff & Guarded Commit`, `Tools`).
  2. **Permissions:** Guided Grant Wizard, Active Grants, Folder Guard, Resource Blocklist, and Audit & Receipts ledger (Policy Simulator / Autonomy Matrix behind **Advanced Policy**).
  3. **Connect:** Simplified 3-card chooser & tabs for **ChatGPT Tunnel** (DPAPI key save/replace/clear + Start/Stop Tunnel), **Web AI Bridge** (extension pairing), **AI Providers**, **MCP Servers**, **Plugins**, and **Mobile** (on hold).
  4. **System:** Skills & Subagents, Workflows, Packages, and Runtime & Health (Hub PID, lifecycle controls, diagnostics). `TasksView.tsx` was removed to reduce duplication.
- **Terminal CLI (`maple-cli`):** Loopback parity across Gateway domains.
- **Browser Extension (MV3):** Side Panel bridge for web AI chats — fail-closed defaults (auto-run/send off), cross-tab leak guard, port-`5173` auto-pair scope, `sites[i].enabled` enforcement, and `revoke-self` on disconnect.
- **Android Companion (`packages/maple-android`):** Present in repo, **on hold** per owner direction.

---

## 3. Verification Status (Observed on 2026-12-27)

### A. Verified Automatically & Live Locally

| Check | Result |
|---|---|
| Gateway test suite (`mcp-audit-blockers`, `owned-fixtures`, `tunnel-credential-store`, `authz-phase2`, `authorization-contract`) | **68 / 68 PASS** (`0` fail, `0` skipped) |
| Control Center production build (`npm --prefix packages/maple-control-center run build`) | **PASS** (`dist/assets/index-BYLfMc5B.js`, `4.64s`) |
| Extension unit/contract tests (host detection, extraction, filtering, DOM IDs, fail-closed defaults, manifest scope) | **PASS** |
| Live Supervisor API E2E (`47821`/`47822`/`47823`/`5173`, incl. Git status/diff, malformed JSON `400`, DPAPI key `configured:true`, extension pair → disable `403` → `revoke-self` → `401`) | **23 / 23 PASS** |
| Live Control Center browser UI (`http://127.0.0.1:5173`) | **PASS** (AuthGate, Light/Dark toggle, My Maple, zero console errors) |
| Live MCP SuperAssistant Proxy (`http://127.0.0.1:3006/mcp` → `stdio-http-proxy.cjs` → Hub `47821`) | **PASS** (`HEALTHY: true`, `INIT: 200`, **71 tools**, `maple.maple_status` authenticated as `mcp-superassistant`, `maple.maple_code_repos` live) |
| Syntax checks (`node --check` on changed Gateway/Supervisor scripts) | **PASS** |

### B. Recent Commits (`94c011a..9dbfdfb`)

- **`ade1b5f`** — `fix(gateway): harden authz reporting, OAuth proxy, tunnel lifecycle, and API wiring` (Phase 1 consolidation ports + Wave 1 backend/security fixes + tests)
- **`058c64c`** — `fix(extension): default auto-run/send off, block cross-tab leaks, and revoke on disconnect`
- **`b3e0bab`** — `feat(control-center): add ChatGPT tunnel panel, simplify Connect/System/Providers, and polish UI`
- **`9dbfdfb`** — `feat(proxy): bridge MCP SuperAssistant to live Maple Hub via stdio-http-proxy`

### C. Remaining Live Owner-Device Checks

1. **DeepSeek Web via MCP SuperAssistant** (`http://127.0.0.1:3006/mcp` in the browser extension).
2. **Cloudflare Tunnel + Remote OAuth** (`https://maple-mcp.sanam-rai.com.np/mcp`) end-to-end with ChatGPT / Gemini Web.
3. **Windows UIA live desktop check** against a non-sensitive foreground window.
4. **Optional Playwright `1.64.1` install in `-main`** (currently installed only in `SemanticDesktopBridge-consolidation-20261204/tools/browser`).
5. **Android companion device run** (deferred / on hold).

---

## 4. Quick Verification Commands

```powershell
# Syntax check supervisor
node --check packages/maple-gateway/scripts/unified-local-supervisor.cjs

# Focused Gateway security & audit tests
Push-Location packages/maple-gateway
node --test --test-concurrency=1 test/mcp-audit-blockers.test.cjs test/owned-fixtures.test.cjs test/tunnel-credential-store.test.cjs test/authz-phase2.test.cjs test/authorization-contract.test.cjs
Pop-Location

# Control Center production build
npm --prefix packages/maple-control-center run build
```
