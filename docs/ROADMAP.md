# Maple — Active Roadmap

**Last updated:** 2026-12-27
**Baseline:** `fix/maple-main-security-and-wiring-20261217` (`9dbfdfb`)
**Historical roadmap:** Preserved in [`docs/archive/ROADMAP.md`](./archive/ROADMAP.md)

This document is the single active roadmap for Maple. Completed foundations are listed briefly; implementation details live in [`docs/CURRENT_STATUS.md`](./CURRENT_STATUS.md).

---

## 1. Completed & Verified Foundations (`9dbfdfb`)

- **Unified Local Supervisor & Gateway (`v0.3.1`):** Single-command startup (`unified-local-supervisor.cjs`) managing loopback-only Hub (`47821`), Remote OAuth Gateway (`47822`), Control API (`47823`), Lifecycle Control (`47824`), Control Center (`5173`), and MCP SuperAssistant Proxy (`3006`).
- **Streamlined Control Center:** Single-page **My Maple** default home + **4-tab Control Center** (`Agent`, `Permissions`, `Connect`, `System`), hash routing, Light/Dark theme, DPAPI-backed `ChatGptTunnelPanel` (save/replace/clear key + Start/Stop Tunnel), and simplified `Connect`/`System`/`Providers` views.
- **Authorization & Audit Hardening:**
  - `maple_status` distinguishes effective Rank 2 broker grants (`ENFORCED_RANK2_BROKER`) from visibility-only records (`AUDIT_VISIBILITY_ONLY`), preserving `activeGrants` compatibility.
  - Read-only `maple_visual_fixture`, `maple_browser_fixture`, and `maple_dc_status` available over HTTP (`httpAvailability: 'always'`).
  - `UNKNOWN` / `UNAVAILABLE` diagnostics return `isError: false`; `BLOCKED` / `TARGET_STALE` remain errors.
  - Fixture handlers resolve repo-root `scripts/` reliably and fail closed when pinned Playwright is missing.
- **Security Hardening:** Extension Bridge enforces `sites[i].enabled` and supports `revoke-self`; extension defaults auto-run/send off, blocks cross-tab leaks, and restricts auto-pairing to port `5173`; DPAPI credential store checks ACL before reading; Remote OAuth proxy handles upstream errors/timeouts and prunes expired buckets; Control API handles malformed JSON cleanly and releases binding on revoke.
- **MCP SuperAssistant Bridged to Live Hub:** `mcp-superassistant.config.json` now routes through `stdio-http-proxy.cjs` to `http://127.0.0.1:47821/mcp` using a dedicated `mcp-superassistant` owner-only ACL-protected token file (zero secrets in config/Git). **71 tools** verified live over `http://127.0.0.1:3006/mcp`.

---

## 2. Immediate Next Steps (Live Owner Verification & Stabilization)

These require the owner's live AI clients, browser, or external accounts:

| Priority | Item | Goal / Acceptance Criteria |
|---|---|---|
| **P0** | **DeepSeek via MCP SuperAssistant** | Connect the MCP SuperAssistant browser extension to `http://127.0.0.1:3006/mcp` (Streamable HTTP) and run a read-only check (`maple.maple_status`, `maple.maple_code_repos`) from DeepSeek Web. |
| **P0** | **ChatGPT / Gemini via Cloudflare Tunnel + Remote OAuth** | Start the tunnel from **Connect → ChatGPT Tunnel**, verify `https://maple-mcp.sanam-rai.com.np/mcp` reaches the Hub with OAuth linking, verify unauthenticated requests are rejected, and confirm Rank 2/3 actions remain gated. |
| **P1** | **Prune local AI provider entries** | Clean up unused entries in `%LOCALAPPDATA%\Maple\ai-providers.json` (currently 22 entries) via **Connect → AI Providers**. |
| **P1** | **Optional: Merge & consolidate branch** | Review `fix/maple-main-security-and-wiring-20261217` against `main` and decide when to merge (leaving `SemanticDesktopBridge-consolidation-20261204` untouched until separately reviewed). |
| **P2** | **Optional: Local Playwright `1.64.1` in main** | Currently installed only in the consolidation worktree (`tools/browser`). Install in `-main` only if live `maple_visual_fixture` / `maple_browser_fixture` execution is needed here. |
| **P2** | **Live Windows UIA check** | Run an explicit owner-approved read-only `maple_desktop_inspect` against a non-sensitive foreground window on Windows 11. |

---

## 3. Near-Term Product Priorities

1. **Effortless Web AI Connectivity:** Keep one-click/zero-friction pairing and diagnostics across ChatGPT, Gemini, DeepSeek, and local stdio MCP clients (Claude Code, Gemini CLI, Codex).
2. **Control Center Polish & Recovery UX:** Keep error, empty, loading, and recovery states clear across `Connect`, `Permissions`, `Agent`, and `System`; avoid adding redundant views or raw internal vocabulary.
3. **Outbound MCP & Integrations:** Strengthen lifecycle health, tool-scoping, and per-integration permission clarity without introducing a complex plugin framework.
4. **Bounded Execution Reliability:** Improve task/job status clarity, cancellation, and `UNKNOWN` state reconciliation after disconnects or timeouts.
5. **Optional `freefall-windows` Desktop Adapter Spike (MIT):** Evaluate [walidboulanouar/freefall](https://github.com/walidboulanouar/freefall)'s Rust `freefall-windows` binary as an optional loopback adapter behind Maple Hub (`freefall-protocol.v1.json` — no Python brain). First test standalone in `--mode dry-run --private notepad`; if reliable, gate behind Rank 3 / explicit owner approval, password-manager blackout rules, and the double-`Esc` kill switch.

---

## 4. Deferred / On Hold

These are **not** active development priorities unless the owner explicitly re-opens them:

- **Android Companion (`packages/maple-android`):** Kept in repo, **on hold** per owner direction while desktop web AI connectivity (ChatGPT, Gemini, DeepSeek) is the primary focus.
- **Consolidation-only C1/C2/T1 modules:** Not ported to `-main` unless separately audited and approved.
- **Local media player / music control adapter.**
- **Creative app integrations** (Photoshop, CapCut, Premiere).
- **Always-on wake-word voice listener.**
- **Unrestricted shell / unattended autonomous execution** (conflicts with Maple's least-privilege security model).

---

## 5. Non-Negotiable Constraints

- Loopback-only local listeners (`127.0.0.1`); external access only through authenticated HTTPS tunnel + OAuth.
- Zero secrets in Git, configs, logs, SSE streams, or web-chat responses.
- Separate client identities and explicit owner approval for Rank 2–4 effects.
- Never claim a capability works live solely because unit tests pass.
