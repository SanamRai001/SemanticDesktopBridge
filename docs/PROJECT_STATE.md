# Maple Project State

> **Canonical runtime and release status:** [`docs/CURRENT_STATUS.md`](./CURRENT_STATUS.md).  
> **Stabilization execution plan:** [`docs/STABILIZATION_ROADMAP.md`](./STABILIZATION_ROADMAP.md).  
> The full chronological milestone history (Phases 0–6 session logs) is preserved in [`docs/archive/PROJECT_STATE_HISTORY.md`](./archive/PROJECT_STATE_HISTORY.md).

## At a Glance

- **Current Architecture**: Single-page **My Maple** default home + streamlined **4-tab Control Center** (`Agent`, `Permissions`, `Connect`, `System`) + Unified Coding & Personal Agent across Desktop Web, `maple-cli`, MCP, Browser Extension, and Android Companion. Feature inventory and verification labels are maintained separately.
- **Automated Verification**: **NOT GREEN on current main.** Latest observed run #49771688210 at commit `536e29649c5c0e3846509ad5620bcf3bd824b015`: 336 gateway tests passed, 40 failed (376 total). Qualification and Control Center build were not reached in that run. See [Current Status](./CURRENT_STATUS.md).
- **Release Posture**: **NO-GO / not yet qualified** pending S1 CI recovery, runtime/security gates, cross-surface acceptance and owner-device verification.
- **Remaining Owner-Device Checks**: Physical Windows UIA, Windows DPAPI key encryption, live Cloudflare tunnel test, and physical Android run (see [Current Status](./CURRENT_STATUS.md)).
