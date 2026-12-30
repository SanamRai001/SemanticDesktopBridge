# Maple Project State

> **Canonical status & verified test baseline:** [`docs/CURRENT_STATUS.md`](./CURRENT_STATUS.md)
> **Active roadmap:** [`docs/ROADMAP.md`](./ROADMAP.md)
> **Full audit report:** [`docs/CODEBASE_AUDIT_REPORT.md`](./CODEBASE_AUDIT_REPORT.md)
> The full chronological milestone history (Phases 0–6 session logs) is preserved in [`docs/archive/PROJECT_STATE_HISTORY.md`](./archive/PROJECT_STATE_HISTORY.md).

## At a Glance (2026-12-30 · `main` at `48cc2b0`)

- **Architecture:** **My Maple** default personal workspace + **5-tab Control Center** (`home`, `connect`, `permissions`, `agent`, `system`) + **Unified Local Supervisor** (`v0.3.1`: Hub `47821`, OAuth `47822`, Control API `47823`, Lifecycle `47824`, Vite UI `5173`, optional SuperAssistant Proxy `3006`), plus on-demand **NOCA Desktop** (`18000`), **NOCA Browser** (`8001`), and **Freefall WS** (`8765`).
- **Tool Surface:** `18` child tools, `50` (+1 optional) catalog tools, `53` `UnifiedToolHub` `STATIC_TOOLS`, and **52** (`httpDevWritesEnabled=false`) / **72** (`httpDevWritesEnabled=true`) HTTP `/mcp` tools.
- **Offline Baseline (`48cc2b0`):**
  - **Passing:** `maple-gateway` 0-dependency manifest, `doctor:local` / `qualify` (6/6) / `smoke` (50 tools), `276` gateway `.cjs` syntax checks, `maple-control-center` lint + Vite build, `maple-landing` lint + Vite build, `maple-browser-extension` 5 JS + manifest, NOCA Desktop (`107` `.py`) & Browser (`24` `.py`) AST syntax, root `scripts/`/`tests/` (`38` JS + `29` PS1).
  - **Failing / Blocked:** `maple-gateway` `test:serial` (`384` pass / `55` fail: `48` host port conflicts from active local Maple services + `7` intrinsic contract/assertion mismatches), `durable-job-command.test.cjs` (`4` pass / `2` fail), `maple-control-center` `navigation.test.mts` (`4` vs `5` tabs), `tools/maple-mcp` (`57` pass / `4` fail), and `maple-android` typecheck (`node_modules` absent; **ON HOLD**).
- **Focus:** Stabilization & test/contract alignment (P0/P1 items in [`ROADMAP.md`](./ROADMAP.md)), followed by live owner-device verification (`<your-tunnel-domain>`, DeepSeek, live NOCA Desktop/Browser, FFmpeg/CapCut). `packages/maple-android` remains **on hold**.
