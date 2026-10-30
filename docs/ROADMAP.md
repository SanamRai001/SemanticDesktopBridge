# SDB roadmap v2 — official phase sequence

**Updated:** 2026-10-30
**Authoritative detail:** [Delivery plan](DELIVERY_PLAN.md) | [Feature scope](FEATURE_CATALOG.md) | [Release gates](RELEASE_GATES.md)

This roadmap **replaces** the earlier M0–M8 ordering from `7037f11`. It incorporates the [Architecture & plan critique](ARCHITECTURE_PLAN_CRITIQUE_2026-10-30.md). Checkmarks mean *verified implementation*, not intention.

| Phase | Objective | Status | Required result |
|---|---|---|---|
| **M0** | Initial repo and read-only UIA inspector | **COMPLETE** | Private repo; smoke-test pass |
| **M0.5** | **Early Windows-MCP comparison and feasibility gate** | **COMPLETE (limited)** | Chosen NATIVE_GAP for scoped observation; evidence in [M0.5 decision](evidence/M05_DECISION.md) |
| **M1** | Reliable, actionable semantic observation | **NEXT** | Hard deadline, identity, action affordances, scoped disclosure |
| **M2** | Policy engine + re-resolved target dry-run | Planned | Negative tests prove no wrong/unauthorized target actions |
| **M3** | **First verified real desktop action from ChatGPT Web** | Planned | Harmless action with postcondition, safe-stop demo |
| **M4** | Bounded local multi-step workflow | **MVP target** | 2 supported workflows, fewer remote cycles at equal success |
| **M5** | Browser DOM + approved native/file adapters | Planned | Isolated browser test, safe allowlisted OS operations |
| **M6** | Consent-scoped custom UI/vision fallback | Optional | Tested narrow fallback or explicit unsupported/defer |
| **M7** | Reliability, safety, takeover and packaging | Planned | Security/stop/recovery and clean install/uninstall |
| **M8** | Comparative benchmark and V1 certification | **V1 target** | Evidence, supported app matrix, release decision |

## Immediate work: M1-A (M0.5 measured and completed)

1. Build a process-isolated UIA observation worker with a hard wall-clock timeout and worker cleanup.
2. Add explicit success/error JSON envelopes, schema/parent checks and reproducible provider-hang fixtures.
3. Keep observation scoped to the authorized test window and reduce cross-process property calls using measured caching, where appropriate.
4. Verify the existing smoke test plus negative timeout/privacy cases without any mouse/keyboard input.
5. Then proceed to M1-B (capability metadata and target hints) and M1-C (multiple app classes). See [M0.5 handoff](evidence/M05_DECISION.md).

## Safety dependency rule

No click/type before M2 authorization and target revalidation. Local action batching follows verified M3 atomic actions. A browser or visual adapter may not bypass task permissions. No privilege escalation, public endpoint or unapproved persistent process.

## Scope and exit

**MVP:** demonstrates local verified tasks from ordinary ChatGPT Web using minimal semantic observations.

**V1:** tested native Windows and browser workflows, documented narrowly allowed file/native operations, recovery/permissions and benchmarking. Custom canvas fallback is opt-in and may be deferred after explicit evidence.

SDB does *not* promise every Windows app, unlimited unattended autonomy, or use of ChatGPT Plus as a local API. If existing tools already solve the problem, SDB becomes a slim integration/safety layer rather than an independent automation stack.
