# Maple Project State

> **Canonical status:** [`docs/CURRENT_STATUS.md`](./CURRENT_STATUS.md)
> **Active roadmap:** [`docs/ROADMAP.md`](./ROADMAP.md)
> The full chronological milestone history (Phases 0–6 session logs) is preserved in [`docs/archive/PROJECT_STATE_HISTORY.md`](./archive/PROJECT_STATE_HISTORY.md).

## At a Glance (2026-12-27 · `9dbfdfb`)

- **Current Architecture:** Single-page **My Maple** default home + streamlined **4-tab Control Center** (`Agent`, `Permissions`, `Connect`, `System`) + **Unified Local Supervisor** (`v0.3.1`: Hub `47821`, OAuth `47822`, Control API `47823`, Lifecycle `47824`, UI `5173`, bridged MCP SuperAssistant Proxy `3006` serving **71 tools**).
- **Verified Automatically & Locally:** Gateway security/audit suites **68/68 PASS**, live Supervisor API E2E **23/23 PASS**, Control Center build **PASS**, live UI browser check **PASS**, extension contract tests **PASS**, and live MCP SuperAssistant → Hub proxy **PASS** (`71` tools).
- **Next Owner-Device Checks:** Live DeepSeek via MCP SuperAssistant (`127.0.0.1:3006/mcp`), live Cloudflare Tunnel + OAuth with ChatGPT/Gemini Web, and optional Windows UIA live inspection. Android companion is **on hold**.
