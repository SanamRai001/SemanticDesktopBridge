# Maple — Authoritative Feature Inventory & Verification Map

> **Document Role:** Authoritative capability inventory for Maple (`Option B+` — Personal Windows AI Agent evolving toward an AI operating layer). Execution order and stabilization gates are maintained in [docs/STABILIZATION_ROADMAP.md](./STABILIZATION_ROADMAP.md).
> **Governance:** Every capability tracks **Implementation Status** (`IMPLEMENTED`, `PARTIAL`, `PLANNED`, `UNKNOWN`, `HISTORICAL`) separately from **Verification Status** (`SOURCE INSPECTED`, `TEST VERIFIED`, `LIVE VERIFIED`, `END-TO-END ACCEPTED`, `NOT VERIFIED`). Source existence is never reported as live runtime proof. Historical phase completion does not imply current release qualification.
>
> **Reconciliation note (2026-12-17):** This inventory contains historical surface and phase descriptions that must be reconciled with [CURRENT_STATUS.md](./CURRENT_STATUS.md), which describes the current four-tab Control Center. The latest main CI run is failing; see [STABILIZATION_ROADMAP.md](./STABILIZATION_ROADMAP.md). Do not use the historical phase table alone as a release-readiness signal.

---

## 1. The Three Foundations (All Preserved)

1. **Foundation A — Original SDB Windows Automation:** Terminal/process execution, scoped filesystem & Git operations, isolated Playwright & consented existing-browser control, and Windows UI Automation / desktop controls.
2. **Foundation B — Two-Device Personal Assistant:** Windows as primary execution host; Android (`React Native + Expo + TypeScript`) as mobile companion (`Today`, `Ask`, `Activity`, `Devices`) across same-Wi-Fi and explicit opt-in remote connectivity.
3. **Foundation C — AI Agent & Execution Platform:** Provider-independent model routing, inbound & outbound MCP federation, native Skillful Registry (Skills, Folders, Subagents, Search, Plugins Hub), modular Specialist Agents, durable tasks, centralized authorization, and audit receipts.

---

## 2. Master Feature Inventory (F1–F8 + Modular Extensions)

| Track | Capability Area | Implementation Status | Verification Status | Notes & Next Concrete Milestone |
| :--- | :--- | :--- | :--- | :--- |
| **F1** | Maple Control Center (6-tab mission-control shell, dual Light/Dark theme, AuthGate, unified CLI & Control API) | `IMPLEMENTED` | `TEST VERIFIED` | 6 primary tabs live; adding segmented sub-tabs for Plugins Hub, Browser Extension, Specialist Agents, and Skillful Catalog. |
| **F1** | Guided Permissions, Rank 1–4 Policies, Scoped Grants & Simulator | `IMPLEMENTED` | `TEST VERIFIED` | Centralized `authz-engine`, `policy-store`, `grant-store`, and local owner approval boundary active. |
| **F2** | Inbound MCP Hub (`/mcp`, OAuth/Bearer, Zero-Secret Client Config Generator) | `IMPLEMENTED` | `TEST VERIFIED` | Supports Claude Desktop, Claude Code, ChatGPT, Gemini CLI, Cursor, and generic MCP clients. |
| **F2** | Outbound MCP Lifecycle & Agent MCP Bridge | `IMPLEMENTED` | `TEST VERIFIED` | Connects external stdio (`shell: false`) & Streamable HTTP MCP servers with secret scrubbing. |
| **F2** | **Native Skillful Plugins Hub & Live Federation** (`mcp-server`, `custom-tools` CLI/HTTP, `bundle`, templates, `.mcp.json`/`plugin.json`/GitHub import, Live Tool Tester) | `IMPLEMENTED` *(Phase 1)* | `TEST VERIFIED` *(after Phase 1 suite)* | Unified local-file module exposing `plugin_<slug>__<tool>` + management tools through Maple's centralized authz boundary. |
| **F2** | **Non-MCP Web AI Browser Extension (MV3)** (DeepSeek, Google AI Studio, ChatGPT Web, Claude Web, Generic) | `IMPLEMENTED` *(Phase 3)* | `TEST VERIFIED` *(after Phase 3 suite)* | Side Panel + auto-detect `maple-tool` blocks + paired loopback bridge (`127.0.0.1`, one-time pairing codes, origin allowlist, scrubbed results). |
| **F3** | Durable Tasks, Agent Loop, Jobs, Services, Diff Review & Guarded Commit | `IMPLEMENTED` | `TEST VERIFIED` | Crash-safe task engine, receipts, and bounded durable execution. |
| **F3** | **Modular Specialist Agents** (`TerminalAgent`, `BrowserAgent`, `DesktopAgent` + `AgentOrchestrator`) | `IMPLEMENTED` *(Phase 2)* | `TEST VERIFIED` *(after Phase 2 suite)* | Shared specialist contract usable both via orchestrator delegation and direct MCP/Extension/UI control; live Windows UIA E2E remains pending on a Windows host. |
| **F4** | **My Maple — Personal Workspace** (`Today`, Tasks, Goals, Projects, Notes, Learning, Habits, Calendar/Reminders, Reviews, Personal Memory) | `IMPLEMENTED` *(Phase 4)* | `TEST VERIFIED` | Offline-capable local browser mirror + lock-ordered atomic JSON/Markdown Gateway sync; works even when Gateway is stopped. |
| **F5** | **Maple Android Companion** (`Today`, `Ask`, `Activity`, `Devices`) | `IMPLEMENTED` *(Phase 5)* | `TEST VERIFIED` *(gateway API & offline cache; live Android device run pending)* | React Native + Expo + TypeScript companion (`packages/maple-android`) with secure Keystore token storage, offline workspace cache, and shared Windows approval cards. |
| **F6** | Local Wi-Fi & Opt-In Remote Connectivity (Device Registry, Mobile API, Pairing/Revocation, Task Sync) | `IMPLEMENTED` *(Phase 5)* | `TEST VERIFIED` | Lock-ordered atomic Device Registry (`device-registry.cjs`), single-use 5-minute pairing codes, SHA-256 hashed revocable `mdev_` tokens, explicit opt-in remote access (disabled by default), and Control Center *Devices & Mobile* sub-tab. |
| **F7** | **Native Skillful Catalog, Subagents & Hybrid Search** (Folders, multi-file `SKILL.md` + SHA-256 blobs + diff/rollback/backup, `SUBAGENT.md` + permission diffs) | `IMPLEMENTED` *(Phase 1)* | `TEST VERIFIED` | Backward-compatible with Maple's lock-ordered local JSON & Markdown storage. |
| **F7** | Provider Routing, Cost Policy, Scheduled Workflows, Daily Summaries & Transparent Fallback Controls | `IMPLEMENTED` *(Phase 4)* | `TEST VERIFIED` | Local-first Provider Router fallback chain preview, cost caps, daily summary synthesis, and scheduled workflows routing through centralized authz/receipts. |
| **F8** | **Advanced Capabilities & Release Qualification** (Reusable Capability Packages, Guarded Voice Dispatch, Visual Fallback Contract, Desktop App Profiles, Acceptance Gates A–H) | `IMPLEMENTED` *(Phase 6)* | `TEST VERIFIED` *(live Windows UIA/DPAPI & physical Android run remain on owner hardware)* | Secret-free `maple.capability-package/1` export/preview/import + 3 starter packs, confirmation-gated voice dispatch, Desktop App Profiles, and Gates A–H qualification runner; deferred Media/Creative/Always-On Wake Word adapters remain honestly labeled `deferred`. |

---

## 3. Single Master Phased Delivery Sequence

- **Phase 0 — Authoritative Documentation & Governance Baseline:** `DONE` — Single authoritative Feature Map with separate Implementation vs. Verification governance.
- **Phase 1 — Native Skillful Foundation (F2 + F7 Core + F1 Sub-Tabs):** `DONE (TEST VERIFIED)` — Local-file Catalog (Folders, multi-file versioned Skills, Subagents, SHA-256 blobs, diff/rollback/backup), Hybrid Stemmed Search, Unified Plugins Hub (MCP/CLI/HTTP/Bundles, templates, importers, secret masking, federated `plugin_<slug>__<tool>`), and Control Center sub-tabs.
- **Phase 2 — Balanced Specialist Agents & Orchestrator (F3 Core + F1 Workbench):** `DONE (TEST VERIFIED)` — Modular `TerminalAgent`, `BrowserAgent`, and `DesktopAgent` behind a shared contract and `AgentOrchestrator`, exposed via MCP, CLI, Extension, and Control Center with centralized authz and verified Action Receipts.
- **Phase 3 — Non-MCP Web AI Browser Extension (F2 Extension + F1 Pairing):** `DONE (TEST VERIFIED)` — Chrome/Edge Manifest V3 extension with Side Panel, auto-detected `maple-tool` blocks, adapters for DeepSeek, Google AI Studio, ChatGPT Web, Claude Web, and Generic web chats, paired loopback bridge API, and Control Center pairing manager.
- **Phase 4 — My Maple Personal Workspace & Intelligence Automation (F4 + F7):** `DONE (TEST VERIFIED)` — Offline-ready personal productivity surface (`Today`, tasks, goals, projects, notes, learning, habits, calendar, reviews) plus scheduled workflows, daily summaries, and transparent fallback preview.
- **Phase 5 — Connectivity & Maple Android Companion (F5 + F6):** `DONE (TEST VERIFIED)` — Device identity registry, single-use pairing codes, hashed revocable tokens, Wi-Fi + opt-in remote Mobile API, task/approval sync, and React Native + Expo Android app (`Today`, `Ask`, `Activity`, `Devices`).
- **Phase 6 — Windows E2E Qualification & F8 Evolution:** `DONE (TEST VERIFIED; live Windows/Android hardware run on owner devices pending)` — Master Brief Acceptance Gates A–H runner, Live Hardware Verification Checklist, Reusable Capability Packages, Guarded Voice Dispatch, Desktop App Profiles, and honest Visual Fallback / deferred adapters.

---

## 4. Non-Negotiable Security & Architecture Invariants

1. **Centralized Authorization Only:** Every action—from MCP clients, non-MCP web AIs, plugins, or specialist agents—routes through Maple's `authz-engine`, policy rules, risk-rank approvals, and Action Receipt store.
2. **Loopback & Origin Isolation:** Control API and Browser Extension Bridge bind exclusively to `127.0.0.1` with strict origin validation and revocable pairing/session tokens (never wildcard CORS).
3. **Secret Hygiene:** Credentials remain server-side (Windows DPAPI CurrentUser on Windows hosts) and are scrubbed from HTTP responses, tool outputs, logs, SSE streams, and web-chat insertions.
4. **Safe Confinement:** Terminal and custom CLI tools enforce workspace `path.resolve` confinement and `shell: false` argv execution; custom HTTP tools enforce URL validation and block loopback/private metadata endpoints.
5. **Honest Outcome Semantics:** Tasks and specialist agent actions distinguish `COMPLETED`, `FAILED`, `CANCELLED`, and `UNKNOWN` backed by observed evidence.
