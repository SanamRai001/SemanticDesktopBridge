# SDB roadmap v2 — official phase sequence

**Updated:** 2026-10-30
**Authoritative detail:** [Delivery plan](DELIVERY_PLAN.md) | [Feature scope](FEATURE_CATALOG.md) | [Release gates](RELEASE_GATES.md)

This roadmap **replaces** the earlier M0–M8 ordering from `7037f11`. It incorporates the [Architecture & plan critique](ARCHITECTURE_PLAN_CRITIQUE_2026-10-30.md). Checkmarks mean *verified implementation*, not intention.

| Phase | Objective | Status | Required result |
|---|---|---|---|
| **M0** | Initial repo and read-only UIA inspector | **COMPLETE** | Private repo; smoke-test pass |
| **M0.5** | **Early Windows-MCP comparison and feasibility gate** | **NEXT** | Choose WRAP_UPSTREAM, NATIVE_GAP, HYBRID or STOP from evidence |
| **M1** | Reliable, actionable semantic observation | Planned | Hard deadline, identity, action affordances, scoped disclosure |
| **M2** | Policy engine + re-resolved target dry-run | Planned | Negative tests prove no wrong/unauthorized target actions |
| **M3** | **First verified real desktop action from ChatGPT Web** | Planned | Harmless action with postcondition, safe-stop demo |
| **M4** | Bounded local multi-step workflow | **MVP target** | 2 supported workflows, fewer remote cycles at equal success |
| **M5** | Browser DOM + approved native/file adapters | Planned | Isolated browser test, safe allowlisted OS operations |
| **M6** | Consent-scoped custom UI/vision fallback | Optional | Tested narrow fallback or explicit unsupported/defer |
| **M7** | Reliability, safety, takeover and packaging | Planned | Security/stop/recovery and clean install/uninstall |
| **M8** | Comparative benchmark and V1 certification | **V1 target** | Evidence, supported app matrix, release decision |

## Immediate work: M0.5

1. Define disposable native app, test page and safe proof task.
2. Inspect Windows-MCP current tools and installation/security needs; confirm how it can be invoked through *our existing Desktop Commander transport*.
3. Run a bounded read-only comparison against SDB's current UIA inspector; measure wall time, payload, available controls and errors.
4. Document reuse/wrap vs native-worker vs hybrid decision with a small evidence report.
5. Draft the guarded proof-task contract for M3. **No UI input in M0.5**.

## Safety dependency rule

No click/type before M2 authorization and target revalidation. Local action batching follows verified M3 atomic actions. A browser or visual adapter may not bypass task permissions. No privilege escalation, public endpoint or unapproved persistent process.

## Scope and exit

**MVP:** demonstrates local verified tasks from ordinary ChatGPT Web using minimal semantic observations.

**V1:** tested native Windows and browser workflows, documented narrowly allowed file/native operations, recovery/permissions and benchmarking. Custom canvas fallback is opt-in and may be deferred after explicit evidence.

SDB does *not* promise every Windows app, unlimited unattended autonomy, or use of ChatGPT Plus as a local API. If existing tools already solve the problem, SDB becomes a slim integration/safety layer rather than an independent automation stack.
