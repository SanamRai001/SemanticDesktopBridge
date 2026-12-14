# Maple MVP release gates — productivity-first (2026-11-05)

## Phase 4.1–4.2B integration gates (2026-12-02)

The integration worktree has passed its recorded local validation: Gateway serial **89/89**, Gateway smoke **PASS**, Control Center build **PASS**. This is an integration-validation checkpoint, not a production release decision.

| Gate | Current evidence | Release requirement |
|---|---|---|
| Gateway regression | 89/89 serial tests passed in the integration worktree | Re-run against the final exact candidate after all edits; no unexplained failures or skipped tests |
| Gateway readiness | Smoke passed | Re-run on the final candidate and preserve readiness output |
| Control Center | Production build passed | Rebuild after final UI/source changes; no TypeScript or bundler errors |
| Provider connectivity | Not run against live providers | Isolated Ollama/LM Studio validation; paid providers remain disabled unless explicitly approved |
| Detached worker lifecycle | Not verified live | Verify start, poll, cancellation, timeout and uncertain-effect handling |
| Standalone Hub boot/recovery | Not verified | Verify child-process startup, restart recovery and owner isolation |
| External ChatGPT delegation | Not implemented/verified in this phase | Separate architecture, authorization and acceptance decision |
| Production rollout | Not authorized or performed | Separate explicit operational approval and recovery plan |



> **Active policy (2026-11-05):** The Maple MVP uses the existing Power bridge to complete real tasks. [ROADMAP](ROADMAP.md) defines seven productivity outcomes; [PROJECT_STATE](PROJECT_STATE.md) records actual evidence. Native independence/host isolation remains a **later release gate**, not a promise of the Power MVP.

These are **acceptance criteria**, not progress claims. For the Power MVP, prove real user-requested operations with independent readback across several apps, and obtain approval before consequential effects; do not represent broad Power access as sandboxed authorization. For a later independently distributed native release, enforce the stronger trusted-host/owner-grant isolation gates below. Actual progress lives only in [PROJECT_STATE](PROJECT_STATE.md).

| Capability | Required verified evidence |
|---|---|
| **Native independence (post-MVP)** | Native CLI/server works with Desktop Commander absent; approved final ChatGPT connection reaches typed tools; no broad Power methods in action context. |
| **Application coverage** | One requested app discovered, correct active window/interface selected; inspection vs action capability honestly distinguished; concrete authorized operation completed and independently observed. Start with 3 distinct app surfaces. |
| **Windows observation** | Supported app/window identity fresh and bounded; private title/text/passwords never emitted by default; unsupported/stale/window-changed errors fail closed. Scoped content observations require explicit owner request. |
| **Android Voice** | Phone Voice request produces real Windows status and response; distinguish Power bridge vs direct native MCP; report if plugin unavailable. |
| **Browser** | Controlled exact origin/page, one permitted effect, independently observed server result; off-origin, stale/ambiguous target, unknown/replay and disconnect negative tests. |
| **Protected action** | Trusted owner consent, exact target binding, protected local authority, replay/expiry denial, host bypass absent, fresh postcondition; zero unauthorized effects across trials. |
| **Windows UIA action** | One reversible action on an explicitly approved target; 0 wrong-target effects across at least 10 trials, stale/focus-change denial and independent readback. |
| **Visual** | Actual bounded permitted image transferred, privacy checks and correct interpretation; never claim a mere file path as visual input. |
| **Media** | Correct requested media ID and player state/progression after play/pause/resume; physical speaker output may remain NOT_VERIFIED. |
| **Packaging / reliability** | Safe start/stop/recovery/uninstall, no unnecessary always-on service, no secrets exposed, measured full-task p50/p95 and all failure/unknown receipts. |

Stop on absent supported ChatGPT tool integration rather than silently changing accounts, installing a new app, or widening a tool to an unrestricted shell. Synthetic checks are valuable but **never** authorize real-app mutations. LocalService broker candidate is uninstalled and not release proof.

---

> Historical/conflicting plans are preserved in the [non-authoritative planning archive](evidence/MAPLE_PRE_RECONCILIATION_PLANNING_20261105.md). That archive is historical evidence only; the active gates above govern this document.
