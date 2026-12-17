# Maple Stabilization Roadmap

**Status:** Proposed execution baseline  
**Created:** 2026-12-17  
**Baseline branch:** `main`  
**Baseline commit:** `536e29649c5c0e3846509ad5620bcf3bd824b015`  
**Latest observed CI:** [Maple Verify #49771688210](https://github.com/SanamRai001/SemanticDesktopBridge/actions/runs/49771688210) — failed on 2026-12-16  
**Scope:** Stabilize the existing Maple product. This roadmap does not authorize feature expansion, architecture rewrites, deployment, or changes to production data.

> **Operating rule:** Preserve the three approved product foundations: (A) original SDB Windows automation, (B) Windows + Android two-device assistant with local and opt-in remote connectivity, and (C) the AI-agent/execution platform. Stabilize their shared contracts and end-to-end behavior before adding features.

---

## 1. Why this roadmap is being revised

The previous sequence had the right broad intent, but needed stronger dependency ordering and release evidence.

1. **A green test count is not the same as product stability.** First classify failures by root cause. One infrastructure defect can cascade into many failed tests; do not treat every failed assertion as an independent bug.
2. **Hardware cannot be postponed until the end.** Run small owner-device smoke checks early to expose platform blockers. Keep the full device acceptance matrix as a later release gate.
3. **Provider independence must be explicit.** The current status describes Gemini as the built-in Agent primary engine, while the product feature map promises provider-independent routing. This gap needs an explicit acceptance track.
4. **Module tests do not prove cross-surface behavior.** Validate the same authorized task through Control Center, CLI, MCP, browser extension and Android where each surface claims support.
5. **Security needs one end-to-end gate.** Validate identity, authorization, secret handling, process ownership, target revalidation, audit evidence and uncertain outcomes together.
6. **Documentation is currently inconsistent.** The feature map still describes a six-tab Control Center while Current Status describes four tabs. Architecture links to a top-level `docs/ROADMAP.md` that is not present. Older security/architecture notes also need reconciliation against current implementation evidence.
7. **“Stable” needs measurable exit criteria.** A release decision must be based on repeatable CI, critical workflow acceptance, owner-device checks and an explicit known-limitations list.

## 2. Evidence-backed baseline

### Repository baseline

| Item | Observed value |
|---|---|
| Repository | `SanamRai001/SemanticDesktopBridge` |
| Default branch | `main` |
| Baseline commit | `536e29649c5c0e3846509ad5620bcf3bd824b015` |
| Latest commit observed | 2026-12-16 — Android/Gateway agent changes |
| CI workflow | `.github/workflows/verify.yml` |
| CI runner | `windows-latest`, Node 24 |
| Verification command | `npm run verify` |
| Verification order | Gateway serial tests → release qualification → Control Center build |

### Latest CI result

The latest observed run is **not green**:

- 336 tests passed and 40 failed in the gateway test run (376 total).
- The workflow stopped in the gateway test step; later qualification/build steps were not reached.
- A recurring failure is `unsafe_job_directory` from `packages/maple-gateway/src/durable-job-common.cjs`.
- Other visible failures include an MCP catalog expectation mismatch (42 vs 21), a Vite test evaluating `import.meta` outside an ES module, a Developer Access expectation mismatch (201 vs 400), and authorization/Git/OAuth/workspace assertions.

**Important:** The 40 failing tests are not yet proven to represent 40 independent defects. The repeated Windows path failure may be a common cause of multiple downstream failures. Root-cause classification is the first engineering task.

### Evidence labels

Every roadmap item must distinguish:

- **SOURCE PRESENT** — relevant implementation exists in the repository.
- **TEST VERIFIED** — a named automated test passed against the recorded commit.
- **LIVE VERIFIED** — exercised against the real local runtime or real external dependency.
- **DEVICE VERIFIED** — exercised on the owner's physical Windows PC or Android device.
- **END-TO-END ACCEPTED** — complete user workflow passed across all required boundaries.
- **UNKNOWN / NOT VERIFIED** — evidence is absent, stale or inconclusive.

Never promote a status because a feature appears in a menu, a file exists, a mock passes, or a historical phase was marked complete.

---

## 3. Stabilization phases

The phases are ordered by dependency. Small hardware smoke checks and documentation reconciliation begin early; full hardware acceptance remains a later gate.

### S0 — Establish the truth and freeze scope

**Goal:** Create one reliable view of what exists, what works, what is uncertain and what is deferred.

Work:
- Record the exact repository, branch, commit and current CI evidence before each implementation phase.
- Reconcile `MAPLE_FEATURE_MAP.md`, `CURRENT_STATUS.md`, `PROJECT_STATE.md`, `ARCHITECTURE.md`, `SECURITY.md` and the product vision.
- Assign each capability an implementation state and a separate verification state.
- Resolve the six-tab vs four-tab Control Center discrepancy.
- Resolve stale/missing documentation links and distinguish historical design notes from active policy.
- Audit contradictory claims about inbound/outbound MCP, tunnel runtime, mobile remote connectivity, provider routing and desktop actuation against current source and tests.
- Keep creative-app integrations, media control and always-on wake-word listening deferred unless separately approved.
- Run a short owner-device preflight early: Windows version/runtime, Android build/install availability, local Wi-Fi reachability and remote tunnel configuration state. Do not treat preflight as full acceptance.

Exit criteria:
- One agreed feature inventory with implementation and verification statuses separated.
- No active document claims a capability is verified without named evidence.
- Current product surfaces and architecture links agree.
- Baseline commit and CI run are recorded.
- No scope expansion is introduced.

### S1 — Restore deterministic CI and test reliability

**Goal:** Make failures reproducible, understandable and actionable before broad code changes.

Work:
- Reproduce the exact `npm run verify` baseline on the same Node major and Windows environment where possible.
- Group failures by root cause and dependency; identify cascades.
- Investigate Windows canonical-path/reparse-point behavior behind `unsafe_job_directory`. Preserve symlink/junction/reparse-point protections; do not weaken validation merely to make CI pass.
- Separate genuine implementation regressions from stale test expectations and test-harness defects.
- Reconcile MCP tool-catalog expectations with the canonical catalog and each transport's intended exposure.
- Fix the Vite `import.meta` test harness without changing production module semantics just to satisfy the test.
- Review Developer Access, Git authorization, OAuth and workspace failures independently after common startup/path failures are removed.
- Ensure CI explicitly covers each package's supported checks: gateway tests, Control Center tests/build/typecheck, Android typecheck/tests where configured, and browser-extension validation where configured. First inspect existing scripts; do not invent redundant pipelines.
- Run the full required suite repeatedly after fixes to detect flakes.

Exit criteria:
- Required CI jobs pass on the target Windows runner.
- No skipped verification step is misreported as passed.
- No unexplained flaky or quarantined critical test remains.
- Every excluded test has a documented reason and owner.

### S2 — Stabilize the shared runtime and trust boundary

**Goal:** Make Maple's core execution behavior predictable under normal operation and failure.

Work:
- Startup, readiness, shutdown, restart and supervisor/process ownership.
- Durable jobs: reservation, idempotency, bounded output, cancellation, crash recovery and reconciliation.
- Ensure uncertain side effects become `UNKNOWN`; never blindly replay a possibly completed action.
- Validate owner identity, client isolation, grant scope, expiry, revocation and revalidation immediately before effects.
- Verify loopback-only defaults and explicit opt-in for external exposure.
- Verify DPAPI/secret-vault behavior on Windows; ensure credentials never appear in logs, HTTP responses, SSE, receipts or agent output.
- Validate path confinement, reparse-point handling, `shell: false` execution and owned process-tree cleanup.
- Verify audit receipts are complete enough for diagnosis without retaining unnecessary sensitive content.

Exit criteria:
- Critical lifecycle and authorization tests pass.
- Failure/restart/cancel paths have observable, tested outcomes.
- No known P0/P1 trust-boundary defect remains open.
- Live Windows secret-store and process-lifecycle checks have evidence or are explicitly gated for S4.

### S3 — Stabilize the AI Agent and provider-independent model routing

**Goal:** Make model choice replaceable without changing Maple's authorization or execution authority.

Work:
- Trace the built-in Agent from request → provider selection → tool proposal → authorization → execution → receipt → resume.
- Remove unintended Gemini-only assumptions from the product contract; Gemini may remain an optional adapter, not a mandatory primary dependency.
- Verify the OpenAI-compatible provider contract, custom base URL validation, model selection and provider-specific request/response handling.
- Verify DeepSeek and TokenRouter compatibility through the OpenAI-compatible path; do not hardcode vendor-specific assumptions where the standard contract is sufficient.
- Keep provider credentials in the existing secret boundary. Never expose them to the browser, mobile client, MCP client or logs.
- Make fallback explicit and predictable: disabled unless configured, no silent paid fallback, and cost/usage limits visible before execution.
- Test provider timeout, rate limit, invalid credentials, malformed tool calls, context limits and provider outage.
- Ensure provider output is untrusted proposal data and cannot grant itself permissions.

Exit criteria:
- At least two independently configured provider implementations pass the same agent contract tests, including one OpenAI-compatible endpoint.
- Provider switching does not change authorization decisions or tool semantics.
- Cost/fallback policy is explicit and tested.
- Agent sessions and approval/resume behavior survive provider errors without duplicate effects.

### S4 — Verify integrated product surfaces and real connectivity

**Goal:** Prove that Maple behaves as one product across its supported interfaces.

Work:
- Control Center: dashboard, Agent, Permissions, Connect, System, loading/error/empty states and narrow layouts.
- CLI: parity for supported operations, clear errors and no hidden authority escalation.
- MCP: inbound client interoperability, tool catalog consistency, authentication, session lifecycle and revocation.
- Outbound MCP: verify actual server lifecycle and tool invocation, not merely saved configuration.
- Browser extension: pairing, origin restrictions, request/response integrity, revocation and supported web-chat adapters.
- Android: install/build, pairing, secure token storage, offline workspace behavior, live Ask/approval/receipt flows and reconnect.
- Local network: pairing and operation over the same Wi-Fi with the intended host/network binding.
- Remote access: explicit opt-in, TLS/tunnel routing, OAuth, remote approval and revocation. Default remains disabled.
- Run complete user workflows through the supported surfaces, checking that all paths converge on the same authorization and receipt services.

Exit criteria:
- Each supported surface passes its named acceptance scenarios.
- No interface bypasses the canonical authorization boundary.
- Local and remote connectivity behave as documented.
- Android and Windows physical-device evidence is recorded.
- Unsupported or deferred paths are clearly labeled rather than presented as working.

### S5 — Release qualification and stabilization decision

**Goal:** Make a defensible release/no-release decision.

Work:
- Run the full CI suite on the release candidate commit.
- Run security, lifecycle, recovery, provider and cross-surface regression suites.
- Complete the owner-device acceptance matrix.
- Review dependency and package versions, lockfiles, build artifacts and startup instructions.
- Verify clean install/start, upgrade/restart behavior and recovery from interrupted tasks.
- Review known limitations, deferred features, privacy boundaries and rollback/recovery instructions.
- Produce a concise release evidence report with commit SHA, CI links, test counts, device evidence and unresolved risks.

Exit criteria:
- All required CI checks pass on the exact release candidate SHA.
- All critical end-to-end and owner-device acceptance scenarios pass.
- No unresolved P0/P1 issue remains.
- Remaining limitations are documented and accepted.
- Release decision is explicitly **GO** or **NO-GO**; a green test suite alone cannot produce GO.

---

## 4. Cross-cutting invariants

These apply in every phase:

1. **Local-first:** Maple remains local-only by default. Remote access is explicit opt-in.
2. **One authorization boundary:** UI, CLI, MCP, extension, plugins, specialists and Android cannot create parallel permission systems or bypass the canonical policy engine.
3. **Least authority:** Provider keys authorize model API usage only; they never grant local computer access.
4. **Secret hygiene:** No provider or device credentials in client bundles, logs, receipts, SSE or model-visible tool output.
5. **Safe execution:** Validate paths and targets; use argument arrays rather than shell interpolation; own and clean up child processes.
6. **Fresh evidence:** Revalidate target identity and state immediately before side effects; verify postconditions independently.
7. **Honest outcomes:** Preserve distinct completed, failed, blocked, cancelled, timed-out and unknown outcomes. Do not claim success from dispatch alone.
8. **No blind retries:** Reconcile uncertain side effects before retrying.
9. **Modular architecture:** Prefer small, cohesive modules with explicit contracts and acyclic dependencies. Do not split modules or introduce services without a concrete need.
10. **Compatibility:** Preserve existing public API, MCP tool and CLI contracts unless a reviewed change explicitly requires otherwise.
11. **No silent scope growth:** Deferred features stay deferred. No rewrite, schema migration, public exposure or paid service is introduced merely as a stabilization shortcut.

---

## 5. Release gates

| Gate | Required evidence | Blocks release when |
|---|---|---|
| G0 — Baseline | Commit, branch, environment and CI run recorded | Baseline is ambiguous |
| G1 — CI | Required checks pass on exact candidate SHA | Required check fails or was skipped |
| G2 — Runtime | Startup, shutdown, recovery, cancellation and ownership tests | Lifecycle or recovery is unreliable |
| G3 — Security | Identity, authorization, secret, path and audit tests | Any critical boundary is bypassable or unverified |
| G4 — Agent/providers | Provider switching, tool calls, approvals, fallback and cost policy | Provider failure can bypass policy or cause duplicate effects |
| G5 — Product E2E | Control Center, CLI, MCP, extension and Android acceptance | A claimed supported surface fails |
| G6 — Owner devices | Windows + Android + local/remote connectivity evidence | Required hardware path is unverified |
| G7 — Release decision | Known limitations, rollback and signed-off evidence report | Any P0/P1 risk remains or evidence is incomplete |

---

## 6. Execution rules and change control

- Work from a dedicated branch and submit focused pull requests; do not work directly on `main`.
- Before implementation, inspect the actual local worktree, branch, HEAD, untracked files, stashes, relevant code and tests. GitHub's remote view does not prove the state of the owner's local checkout.
- For each defect: capture failing baseline → identify root cause → make the smallest safe change → add/adjust regression test → run focused checks → run relevant full suite.
- Do not update a test to match changed behavior until the intended contract is confirmed.
- Do not weaken security checks to satisfy tests.
- Do not commit, merge, deploy, delete branches, alter production data or expose a remote listener without explicit approval.
- Keep each PR scoped to one coherent stabilization outcome and include evidence, risk and rollback notes.
- Update `CURRENT_STATUS.md` and this roadmap only when evidence changes at a meaningful milestone.

## 7. Immediate queue

- [x] Record main baseline commit and latest failing CI run.
- [x] Inspect the latest CI log and identify primary failure clusters.
- [ ] S0: Reconcile conflicting active documentation and feature/verification claims.
- [ ] S0: Inspect local repository state before implementation.
- [ ] S1: Reproduce the latest Windows CI baseline locally or in an equivalent isolated run.
- [ ] S1: Trace `unsafe_job_directory` without weakening path/reparse-point security.
- [ ] S1: Separate remaining independent contract/test failures after the common startup failures are understood.
- [ ] S1: Restore required CI checks and verify repeatability.
- [ ] S2–S5: Proceed only when their dependencies and acceptance criteria are met.

**Current phase:** S0 — baseline established; documentation reconciliation in progress.  
**Current release posture:** NO-GO / not yet qualified.  
**Next engineering action:** inspect the owner's local Maple worktree and reproduce/trace the Windows path failure before changing runtime code.
