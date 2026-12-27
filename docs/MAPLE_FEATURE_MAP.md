# Maple — Authoritative Feature Map

> **Last reconciled:** 2026-12-27 (`fix/maple-main-security-and-wiring-20261217` · `9dbfdfb`)
> **Active Roadmap:** [`docs/ROADMAP.md`](./ROADMAP.md) · **Live Status:** [`docs/CURRENT_STATUS.md`](./CURRENT_STATUS.md)
> **Governance:** Every capability tracks **Implementation Status** (`IMPLEMENTED`, `PARTIAL`, `ON_HOLD`, `DEFERRED`) separately from **Verification Status** (`TEST VERIFIED`, `LIVE VERIFIED`, `OWNER CHECK PENDING`, `NOT VERIFIED`).

---

## 1. Core Foundations

1. **Windows Local Execution Shell:** Loopback-only Hub (`v0.3.1`), scoped filesystem & Git operations, bounded terminal/jobs, isolated Playwright (optional in `-main`), and Windows UI Automation.
2. **Multi-Client AI Connectivity:** ChatGPT / Gemini Web via Cloudflare Tunnel + Remote OAuth, DeepSeek / web chats via MCP SuperAssistant Proxy (`127.0.0.1:3006/mcp` → live Hub `47821`), Maple MV3 Browser Extension, and local stdio MCP clients.
3. **Streamlined Control Center & Personal Workspace:** Single-page **My Maple** home + **4-tab Control Center** (`Agent`, `Permissions`, `Connect`, `System`) + `maple-cli`.

---

## 2. Feature Inventory

| Area | Capability | Implementation | Verification | Notes |
| :--- | :--- | :--- | :--- | :--- |
| **F1 — UI & CLI** | My Maple default home + 4-tab Control Center (`Agent`, `Permissions`, `Connect`, `System`), hash routing, Light/Dark theme, AuthGate | `IMPLEMENTED` | `LIVE VERIFIED` (UI & build) | `TasksView.tsx` removed; `Connect`/`System`/`Providers` simplified; zero console errors verified on `127.0.0.1:5173`. |
| **F1 — Security** | Loopback-only Control API, Rank 0–4 policy engine, Folder Guard, Resource Blocklist, Guided Grant Wizard, Emergency Revoke All | `IMPLEMENTED` | `TEST VERIFIED` + `LIVE VERIFIED` | `maple_status` separates `activeRank2Grants` (`ENFORCED_RANK2_BROKER`) from `capabilityStoreRecords` (`AUDIT_VISIBILITY_ONLY`). |
| **F2 — Remote MCP** | Inbound MCP Hub (`47821/mcp`), Remote OAuth Gateway (`47822`), DPAPI-backed `ChatGptTunnelPanel` (save/replace/clear key + Start/Stop Tunnel) | `IMPLEMENTED` | `TEST VERIFIED` + local API verified; **external tunnel check pending** | DPAPI store checks ACL before reading; Remote OAuth handles upstream errors/timeouts and prunes expired buckets. |
| **F2 — SuperAssistant** | MCP SuperAssistant local Streamable HTTP proxy (`3006/mcp`) bridged to live Hub via `stdio-http-proxy.cjs` | `IMPLEMENTED` | `LIVE VERIFIED` (local proxy); **DeepSeek Web check pending** | Dedicated `mcp-superassistant` owner-only token file passed via env; zero secrets in config; **71 tools** verified live. |
| **F2 — Extension** | Maple Browser Extension (MV3) Side Panel + Control Center pairing (`Web AI Bridge`) | `IMPLEMENTED` | `TEST VERIFIED` + API E2E verified | Fail-closed defaults (auto-run/send off), cross-tab guard, port-`5173` auto-pair scope, `sites[i].enabled`, `revoke-self`. |
| **F2 — Ecosystem** | Outbound MCP Lifecycle, Plugins Hub, Skillful Catalog & Subagents, Workflows, Packages | `IMPLEMENTED` | `TEST VERIFIED` | Federated through centralized authz boundary and secret scrubbing. |
| **F3 — Agent & Dev** | Built-in Coding & Personal Agent, Git Diff & Guarded Commit, Durable Jobs | `IMPLEMENTED` | `TEST VERIFIED` + API E2E verified | Protected branches blocked; `expectedHead` staleness enforced; non-force review pushes; `UNKNOWN`/`UNAVAILABLE` diagnostics return `isError: false`. |
| **F4 — Workspace** | My Maple Personal Workspace (`Today`, tasks, goals, habits, notes, quick Ask Maple) | `IMPLEMENTED` | `LIVE VERIFIED` (UI) | Offline-capable local mirror synced with Gateway. |
| **F5 — Android** | Maple Android Companion (`packages/maple-android`) | `ON_HOLD` | `NOT VERIFIED` on device | Preserved in repo; deferred per owner direction while desktop web AI connectivity is the focus. |
| **F6 — Fixtures** | `maple_visual_fixture` & `maple_browser_fixture` (repo-root path resolution, HTTP read-only) | `IMPLEMENTED` | `TEST VERIFIED` (fails closed without Playwright) | Pinned Playwright `1.64.1` + Chromium installed in separate consolidation worktree, optional in `-main`. |
| **F7 — Desktop** | Windows UI Automation (`maple_desktop_inspect`, guarded actions) | `IMPLEMENTED` | **Live Windows UIA check pending** | Requires explicit owner approval on Windows 11. |
| **F8 — Deferred** | Local media control, creative apps (Photoshop/CapCut/Premiere), always-on wake-word voice | `DEFERRED` | — | Explicitly out of current scope. |

---

## 3. Non-Negotiable Invariants

1. **Centralized Authorization Only:** Every action routes through the same policy engine, risk-rank checks, and Action Receipt store.
2. **Loopback & Origin Isolation:** Local services bind to `127.0.0.1` with strict origin validation and revocable tokens (never wildcard CORS).
3. **Secret Hygiene:** Credentials use Windows DPAPI CurrentUser and are scrubbed from responses, logs, SSE streams, and web-chat outputs.
4. **Honest Outcome Semantics:** Distinguish `COMPLETED`, `FAILED`, `CANCELLED`, `BLOCKED`, `UNAVAILABLE`, and `UNKNOWN` backed by observed evidence.
