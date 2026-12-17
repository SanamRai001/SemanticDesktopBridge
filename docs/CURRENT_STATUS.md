# Maple — Current Status (Single Source of Truth)

**Last repo audit:** 2026-12-17  
**Stabilization roadmap:** [docs/STABILIZATION_ROADMAP.md](./STABILIZATION_ROADMAP.md)  
**Current release posture:** **NO-GO / not yet qualified** until required CI, runtime, security, cross-surface and owner-device gates pass.

> **Latest CI warning:** Current `main` commit `536e29649c5c0e3846509ad5620bcf3bd824b015` has a failing [Maple Verify run #49771688210](https://github.com/SanamRai001/SemanticDesktopBridge/actions/runs/49771688210). The gateway test summary was **336 passed / 40 failed (376 total)**. The workflow stopped during gateway tests, so release qualification and the Control Center build were not reached in that run. Do not describe current automated verification as green.

Historical milestone logs, dated proposals, and superseded catalogs are archived in `docs/archive/` for provenance without cluttering active docs.

---

## 1. Product Surface Map (Simplified Architecture)

Maple opens directly into your single-page daily dashboard with 1-click access to the streamlined 4-tab Control Center:

- **My Maple (Default Home)** — Single-page daily workspace: Today Focus & top objectives, quick check-off personal tasks, daily habits & streaks, and an embedded **Ask Maple** quick bar (with handoff to full Agent sessions).
- **Control Center (4 Primary Tabs)**:
  1. **Agent** *(Default Control Center tab)* — Interactive Coding & Personal AI Agent backed by 40 live Maple tools (Gemini API primary + automatic local Ollama/LM Studio fallback), auto-run safe reads (Rank 0–1), inline `Approve & Run` / `Deny` cards for writes (Rank 2–4), plus a 3-mode right rail: **Sessions**, **Git Diff & Guarded Commit** (with wide-diff toggle), and **Tools (40)**.
  2. **Permissions** — Strictly owner trust and safety: Guided Grant Wizard, Active Capability & Workspace Grants, Folder Guard rules, Resource Blocklist, and **Audit & Receipts** ledger. Policy Simulator, Autonomy Matrix, and Feature Toggles sit behind an explicit **Advanced Policy** toggle.
  3. **Connect** — All external connections in one place: **AI Providers** (Gemini, Ollama, LM Studio & cost policy), **MCP Servers & Clients** (Inbound/Outbound MCP + Tunnels under Advanced), **Browser Extension** pairing, **Plugins Hub**, and **Mobile Devices**.
  4. **System** — Reusable automations and host health: **Skills & Subagents**, **Workflows**, **Packages**, and **Runtime & Health** (Hub PID, Supervisor Start/Stop/Restart, collapsible QA/adapter diagnostics). Legacy Specialist Consoles, Durable Tasks/Jobs/Services, and Markdown Preferences sit behind an explicit **Advanced & Legacy** toggle.
- **Terminal CLI (`maple-cli`)** — Full loopback parity across all Gateway domains, including first-class `maple agent <status|sessions|show|ask|approve|deny|delete>` and `maple tools <list|run>`.
- **Android Companion (`packages/maple-android`)** — Offline-first `Today`, conversational Unified Agent `Ask` screen with inline `Approve & Run` / `Deny` cards (plus collapsible Direct Host Checks), `Activity` approvals/receipts, and `Devices` pairing via revocable `mdev_` Bearer tokens.

---

## 2. Status Matrix

### A. Implemented & Historical Automated-Test Evidence

| Capability Area | Implementation & Verification |
|---|---|
| **Security Core & Policy Engine** | Loopback-only Control API (`127.0.0.1`), owner session + CSRF, Rank 0–4 policy engine, Folder Guard, Resource Blocklist, Guided Grant Wizard, Emergency Revoke All, Action Receipts & Audit Ledger. |
| **Unified Maple Tool Hub (40 Tools)** | Single tool catalog spanning `coding`, `terminal`, `browser`, `desktop`, `personal`, `skills`, and `automation` — exposed identically to the Built-in Agent, MCP `/mcp`, Browser Extension Bridge, REST `/api/v1/tools/*`, and `maple tools`. |
| **Built-In Coding & Personal Agent** | Interactive multi-turn agent (`gemini-4-hydrogen` primary + automatic Ollama/LM Studio fallback), safe read auto-execution, Rank 2–4 inline approval pause/resume, persistent sessions across desktop, CLI, and Android. Provider-independent behavior remains an explicit stabilization acceptance requirement. |
| **Git Diff & Guarded Commits** | Merged directly into Agent's right rail (`Git` tab): working/staged unified diffs, explicit path staging, HEAD-anchored Rank 2 commits, non-force `review/*` push, protected-branch enforcement (`main`, `master`, `production`, `release/*`). |
| **Personal Workspace (`My Maple`)** | Single-page daily objectives, tasks, habits/streaks, offline-friendly sync with Gateway and Android companion, and Ask Maple quick bar. |
| **Ecosystem & Automation** | Outbound/Inbound MCP Hub, Manifest V3 Browser Extension Bridge, Plugins Hub, Skillful Catalog & Subagents, Scheduled Workflows, Capability Packages, Provider Routing & Cost Policy. |
| **CLI & Android Companion Parity** | `maple agent` + `maple tools` CLI domains; Bearer-authenticated `/api/v1/mobile/agent/*` endpoints + upgraded Android `Ask` screen with inline approvals. |

### B. Hardware-Only Owner Verification Remaining

These items are implemented in code and covered by automated unit/integration mocks, but require live verification on the owner's physical Windows PC + Android phone:

1. **Windows Native Desktop Adapter (UIA)** — Live PowerShell / UI Automation window inspection and guarded desktop input on Windows 11.
2. **Windows DPAPI Secret Store** — Live `CryptProtectData` / `CryptUnprotectData` provider key round-trip on Windows (non-Windows dev environments use the memory/dev fallback).
3. **Live Cloudflare Remote Tunnel & Web Chat** — End-to-end TLS tunnel routing from external AI web clients (`claude.ai` / ChatGPT) with OAuth + remote approval cards.
4. **Physical Android Device Run** — Running `packages/maple-android` via Expo Go / EAS build against the Windows LAN host to verify pairing QR/code, offline Today sync, and live mobile Agent approvals.

### C. Intentionally Deferred (Out of Current Scope)

- Local media player / music control adapter
- Creative app integrations (Photoshop, CapCut, Premiere)
- Always-on wake-word voice listener

---

## 3. Quick Verification Commands

```bash
# Gateway unified AI agent, mobile agent & CLI tests
node --test packages/maple-gateway/test/unified-ai-agent.test.cjs

# Gateway full smoke check (MCP + Control API + Tool Hub)
npm --prefix packages/maple-gateway run smoke

# Control Center unit tests & production build
npm --prefix packages/maple-control-center test
npm run build
```
