# Maple test strategy v4 — repeatable Windows computer-use acceptance

**B2.1 verified acceptance update (2026-11-02):** [Ten independent fresh serial CLI session receipts](evidence/MAPLE_B21_SERIAL_SESSION_RELIABILITY_20261102.md): **10/10 sessions, 280/280 checks**, one independently verified local POST per session, exact current target check before click, blank-tab focus drift, duplicate role/name denial, selected tab restoration, off-page stale ref refusal, original tab close then **index 0 reused and old target refused**; named-session and owned-artifact cleanup observed after every run. No outside-site access. **Important:** p50 nearest rank **43.701s**, p95 nearest rank **52.126s** is slow; run fair B3 SDK comparison next. Numeric tab index and title+URL are not durable per-page identity, and no independent egress/orphan/restart proof exists; no R2/P4 action authorization. Remaining B2 cross-tab same-URL replacement/restart negatives and B3 direct SDK comparison are NOT RUN.

**Latest targeted browser acceptance plan (2026-11-02; HISTORICAL INITIAL B2 CHECKPOINT):** [B0–B7 phased decision](BROWSER_ADAPTER_DECISION_AND_PLAN_20261102.md). Installed Playwright 1.64.1 `cli --help` is **verified**, and **one** CLI-managed named session with uniquely selected button and independent localhost POST verifier has **19/19 PASSED**; cross-tab identity/dashboard and ≥10 independent-session reliability are **NOT RUN**. [Exact test evidence](evidence/MAPLE_B2_PLAYWRIGHT_CLI_OWNED_TRIAL_20261102.md). **B2 tests:** ≥10 isolated named-session loopback trials, exact origin and page identity, stale ref/tab, duplicate controls, navigation/redirect refusal, no personal profile, fixture-controlled local-only requests, truthful notice that independent external egress prevention remains UNPROVEN, named-session/artifact teardown and no unrelated process kills. **B3:** same fixture with direct SDK vs CLI ≥10 comparisons each, p50/p95 latency, observation bytes, action count and wrong-target/UNKNOWN rate. **B4:** pure receipt tests plus independent state postcondition, lost ACK/idempotency, no blind retry; `ACTION_ACCEPTED` must not imply `VERIFIED`. **B5 optional:** separate consent for an isolated headed public media proof; `NO_FIREFOX_SESSION` is not playback evidence. General-action gates R2/P4 remain HOLD; earlier fixture-browser tests **do not** prove B2. The historical 2026-11-01 trials below remain evidence, not this new trial's results.

**ACTIVE, 2026-10-31:** Historical v3 mobile test matrix and SDB evidence remain below. Current Web/Desktop Commander -> CLI goals do not require Android, an LLM API or Codex.

**Reviewed-source fingerprint upgrade (2026-11-02, VERIFIED read-only):** [Live and disposable Git evidence](evidence/MAPLE_REVIEWED_SOURCE_FINGERPRINT_20261102.md). FMS `target_preflight` now hashes eleven fixed reviewed source/test/config paths via read-only `git hash-object --no-filters` plus Git porcelain-v2. Optional exact `expectedFingerprint` catches **already-dirty source changes despite unchanged Git status and HEAD**; a mismatch is nonzero `TARGET_STALE`, malformed input is `TARGET_BLOCKED`. Two captures per preflight detect observed in-flight drift; no guarantee of atomicity after return. Disposable real Git fixture **12/12 PASS** and cleaned, live FMS preflight **16/16 PASS**, safe-entry **60/60 PASS**, no FMS writes or tests. General Maple `project_health` still only fingerprints Git status. General R2/P4 app actions **HOLD**. Historical 2026-11-01 totals below are prior checkpoints, not current counts.

**Target-aware FMS worktree preflight (2026-11-01, VERIFIED read-only):** [Evidence](evidence/MAPLE_TARGET_PREFLIGHT_FMS_20261101.md) for fixed `target_preflight(project:FMS)`: **22** worktrees enumerated without arbitrary path input; explicit name + branch + full SHA required before reading scoped workspace metadata. Exact registered Git common directory and live HEAD/branch rechecked; stale SHA returns `TARGET_STALE` and exit nonzero. Installed Vitest is workspace-local, two predefined focused test files found, package script reviewed, **tests NOT RUN**. Synthetic worktree parser/selector **18/18 PASS**; actual FMS read-only preflight **11/11 PASS**; safe-entry security+functional suite **56/56 PASS**. No test runner action, database access, index rewriting, install or repo edits. Recheck identity before any later permitted test execution; do not interpret `PREFLIGHT_REVIEW_READY` as passed testing.

**Cross-repo Diagnosis v2 evidence (2026-11-01):** [FMS worktree selection and workspace-runner audit](evidence/MAPLE_DIAGNOSIS_V2_FMS_20261101.md) found that `D:\Projects\FMS` is a dirty rescue checkout and the newer clean Figma worktree is elsewhere; status/HEAD must be checked per worktree before interpreting test results. Direct focused Vitest booking-group unit suite on rescue **5/5 PASS**, no Git status changes; the newer branch's focused UI suite **NOT RUN** because the connected tool blocked execution. The newer worktree had installed workspace-local Vitest despite no root-level Vitest. Maple `project_health` now asserts `fullProjectVerified:false`, `targetScope:MAPLE_FIXED_REPOSITORY_ONLY`; pure contract regression **22/22 PASS**, safe-entry **48/48 PASS**, real fixed test grouping **4/4 synthetic/mock suites**. No unrestricted external project test runner or sandbox claim.

**One-command developer diagnosis (2026-11-01, VERIFIED WITH LIMITS):** [Evidence](evidence/MAPLE_PROJECT_HEALTH_20261101.md) for fixed `project_health` (zero user arguments) shows one Git before/after status observation and four reviewed local mock/synthetic suites aggregated into `CHECKS_VERIFIED`, `CHECKS_FAILED`, `CHECKS_INCOMPLETE` or `SCOPE_CHANGED`; **21/21 synthetic aggregator negatives/positives**, **48/48 safe-entry integration assertions** and actual Maple Git+suite run **4/4 suites verified**. The status digest only covers Git porcelain-v2 output, not full working-tree bytes; do not infer no source changes or real app behavior. Local median **1358ms** bundled vs **2743ms** six CLI calls; unmeasured transport and direct-script comparison. Code tests require task authorization and are not sandboxed. R2/P4 general actions remain denied.

**Practical developer workflow acceptance (2026-11-01, VERIFIED LOCAL):** [Developer workflow audit](evidence/MAPLE_DEV_WORKFLOW_AUDIT_20261101.md): `maple-safe-entry.cjs` `repo_status` switched from three Git subprocesses to one porcelain-v2/NUL status read. Actual parser first failed despite mock pass, then live fixed-root Git **5/5 PASS**, disposable rename/unborn Git fixture **7/7 PASS** with cleanup, synthetic parser **17/17 PASS**. Named `run_checks` tests require current task authorization; four fixed reviewed suite IDs only. Synthetic subprocess-result classification **17/17 PASS**, existing development entry **43/43 PASS**, four suites **17/17 +39/39 +16/16 +20/20**. Verify nonzero + failed receipt is `TEST_FAILED`, malformed/spawn/timeout is `TEST_UNAVAILABLE`, never `TEST_VERIFIED`. No generic repo script execution. Local wrapper timings pre p50/p95 **505/651ms** (8 calls) and post **208/341ms** (10 calls); don't claim general task-speed guarantee.

**R2-G2 tool-scope verification (2026-11-01; AUDIT NOT RELEASE):** [Actual connected tool/config/app approval evidence](evidence/R2_G2_REMOTE_TOOL_SCOPE_FEASIBILITY_20261101.md) confirms independent broad terminal/file capabilities and Remote Desktop Commander plugin-specific `Allow all actions`. No per-method host deny mechanism was verified. A protected action-host acceptance test must show the method is **unavailable at the host** or explicitly host-denied when requested, under the same exact account/connection, including a negative generic-shell/file-write bypass, before enabling Maple general `act`. This negative bypass experiment was **NOT RUN** because no constrained context was available; no device settings/permissions changed. Reconfirm action status post-change and never infer host isolation from app approvals or a Maple denylist.

**R2/P4 future security acceptance (2026-11-01, DESIGN ONLY / UNRUN):** [R2/P4 host and consent threat model](R2_P4_TRUST_BOUNDARY_DESIGN.md) defines T01–T16 negative cases including broad Desktop Commander bypass, prompt injection and privilege fraud, forged consent, wrong/recycled target, focus/UAC, timeout/replay/UNKNOWN, result rewriting, canonical privacy, process-tree cleanup and browser-tab confusion. **Critical host gate** presently fails under the connected broad Desktop Commander host; a future action context must prove unrestricted commands are **not available**, not merely denied by a script. Tests first use noninteractive/owned fixtures, then a separately approved isolated Windows desktop; never disrupt the owner daily-driver. Current P1D simulation and the A–D demo do **not** satisfy independent owner authentication. No new code executed for this design review.

**R1C/DeepSeek source-only review disposition (2026-11-01):** Source inspections are **NOT runtime test passes**. [R1C](evidence/MAPLE_R1C_FIREFOX_CAPABILITY_SOURCE_REVIEW_20261101.md) confirms Windows-MCP IA2's visible Firefox document fallback but **not exact selected-tab identity or YouTube playback**; future trials need an owner-approved disposable Firefox profile, two tabs, cross-tab/focus/restart negatives, origin/permission scope, no other profile reads and ≥10 equivalent timed samples. [DeepSeek Harness critique](evidence/DEEPSEEK_HARNESS_ARCHITECTURE_CRITIQUE_20261101.md) requires R2 negative tests for immutable deny, forged grants, model-supplied permission escalation, timeout-as-UNKNOWN, replay denial, result rewrite masking and Desktop Commander bypass. These acceptance tests are **PLANNED / NOT RUN**, and production general `act` remains denied.

**R1B actual native adapter acceptance (2026-11-01):** `scripts/test-maple-r1b-native-live.ps1 -PermitOwnedReadOnlyFixture` launches only an owned, offscreen, nonactivating WPF fixture and uses the pinned signed WinApp CLI for ten depth-1 reads; three independent runs: **30/30 reads and 90/90 bridge checks PASS**. `test-maple-winapp-window-reader.cjs` synthetic **20/20**, existing native P4 negatives **29/29**, shared resolver **39/39** and safe entry **38/38**. Actual pre/post process ownership is tested in PowerShell; the pure JS reader must **never** be treated as independent OS authentication or action authorization. [R1B evidence](evidence/MAPLE_R1B_WINAPP_SESSION_20261101.md).

**R1 expanded candidate acceptance PLAN (not executed, 2026-11-01):** See [ordered R1B/R1C/R1D gates](OPEN_SOURCE_REUSE_DECISION_20261101.md). Run existing native WinApp fixture first, ≥10 fresh identity reads with exact PID/HWND/process start, stale/focus/duplicate negatives and zero OS input. Candidate Windows-MCP Firefox branch is conditional on source/pinned-version/license/install review (Python 3.14 isolation requires separate approval), matched observation scope and redaction; prior M0.5 broad snapshots took 13.4–20.1 s and are not comparable to narrow controls. Evaluate Playwright CLI/agent-browser only if an actual current Playwright limitation is reproduced. Test cold-vs-warm workers, compact-vs-full/differential snapshots and short target lease refusal using owned fixtures; benchmark **≥10 equivalent trials**, p50/p95, bytes, tool round trips, errors, completeness and **correct-target rate**, plus separate end-to-end ChatGPT/bridge overhead. Fail if wrong app/window is selected, a stale token is accepted, privileged data leaks, a process survives a canceled run or any tool expands permission. No "speed win" may be claimed solely from upstream README numbers.

**R1 reusable browser identity LIVE proof (2026-11-01):** `scripts/test-maple-managed-browser-live.cjs` uses already pinned Playwright 1.64.1 with a disposable headless Chromium and loopback-only owned HTTP fixture. Three independent 10-iteration runs **74/74 each, 222/222 total PASS**, with 0 external requests, no personal Firefox-tab reads and no user input. Tab switch, identity retention, ambiguous pages, out-of-origin navigation and close/reopen are checked. [R1 evidence](evidence/MAPLE_REUSE_R1_BROWSER_20261101.md). This is REAL ISOLATED BROWSER evidence, not a production Firefox/YouTube-control proof; native WinApp fixture comparison remains NOT RUN in this R1 phase.

**Reusable session-contract acceptance (2026-11-01):** `node scripts/test-maple-session-core.cjs` checks three fixture adapter shapes, unique exact identities, simulated tab-focus independence, navigation/restart/stale/duplicate/foreign-provider rejections and absence of OS input. Read-only `node scripts/test-maple-safe-entry.cjs` verifies the advertised contract-only capability catalogue and existing security restrictions. [Detailed scope and later real-adapter gates](SESSION_CAPABILITY_LAYER.md). The additionally implemented `test-maple-managed-browser-reader.cjs` exercises a mocked Playwright browser/context/page lifecycle (identity stable despite reordered pages, ambiguity, page closure, navigation out of scope and disconnect); **live Playwright integration is NOT RUN**. These tests are SYNTHETIC/MOCK and **not** actual YouTube or personal Firefox integration.

**P0A:** verify branch/HEAD/clean-vs-dirty status, preserve prior uncommitted work, scoped docs-only diffs, local links and `git diff --check`. No simulated pass claim.

**P0B (read-only):** 8 existing M1-A synthetic/worker cases, M1-B disposable fixture positive exact-scope and duplicate/password redaction plus four negative scope tests. Compare WinApp CLI only after reviewed controlled install, same app, depth/node count, secret redaction and output byte budget; 5+ samples per adapter, p50/p95 latency, precise failure classes, source/build versions and no unintended UI mutations. UIA providers may hang: timeouts/process-tree cleanup are mandatory.

**P1 read-only implemented tests:** `scripts/test-maple-cli.ps1` on a disposable WPF fixture: **24/24 PASS**; focused WinForms `-FixtureKind WinForms -Quick`: **10/10 PASS**. Checks include exact PID/HWND/process-start match, wrong target blocking, no textbox value disclosure, opt-in-only action-control labels, role/field allowlists, duplicate-selector ambiguity, bounded incomplete scope, missing roles, non-dry-run act denial and deny-all `act -DryRun`. Long WinForms suite is **focus-sensitive** and produced `window_scope_mismatch` denials; this is expected fail-closed behavior, not long-suite acceptance. A fake injection-like selector was inert, but full webpage/UI-origin prompt-injection testing is **NOT RUN**. See [PROJECT_STATE](PROJECT_STATE.md).

**Remaining P1 action-grant negatives (NOT RUN):** wrong/recycled HWND/PID/start after UI transitions; real owner-approved grant expiry; disabled/virtualized control; surprise modal, local approval binding, user takeover, cancellation, and provider hangs. No input-capable Maple code exists. Future gate must produce no unauthorized inputs and meaningful BLOCKED/UNKNOWN outcomes.

**P1B implemented planning-only acceptance:** `scripts/test-maple-plan-policy.ps1` pure policy tests **28/28 PASS**, `scripts/test-maple-cli.ps1 -FixtureKind Wpf` **27/27 PASS**, `-FixtureKind WinForms -Quick` **14/14 PASS**, and SDB M1-A worker regression **8/8 PASS**. These demonstrate review-only planning and synthetic negative guards, not real approval/stop/input security. [Evidence](evidence/P1B_PLAN_POLICY_20261031.md). No new software installed.

**P1C implemented review-only tests:** `scripts/test-maple-local-review.ps1` 7/7 negative requests, disposable WPF full 30/30, focused WinForms 17/17 and opt-in synthetic modal one-second timeout 18/18. Pure P1B policy 28/28 and SDB M1-A 8/8 remained green. A prompt steals foreground; no genuine user click was faked/tested, and the UI cannot prove physical presence against processes running under the same account. Review never issues a grant. [P1C evidence](evidence/P1C_LOCAL_REVIEW_20261031.md).

**P1D offline broker-state acceptance:** `scripts/test-maple-broker-model.ps1` (test-only `tests/broker-state-model.ps1`) passed 50/50 in each of three independent Windows PowerShell 5.1 runs, including a four-runspace same-process replay race. It simulates expiry, cancel/stop, exact action binding, replay, UNKNOWN and outcome recording without OS input. The model cannot authenticate human approval, survive process restart or provide cross-process process isolation; no live broker was tested. [Evidence](evidence/P1D_BROKER_BOUNDARY_20261031.md).

**P2 actual fixture acceptance (2026-10-31):** `scripts/test-maple-p2-fixture-toggle.ps1`; probe 5/5 and initial missing-permission test BLOCKED with 0 input; first action 1/1 trial, 2/2 independent state reads; full controlled run **20/20 trials, 40/40 independently observed Off→On→Off states**, no observed wrong-target effects. Earlier fixture-foreground races blocked before any input and are recorded as failures, not successes. P1D 50/50, P1B 28/28, P1C 7/7 and M1-A 8/8 passed fresh. No general `act`, trusted local grants or real application action enabled. [P2 evidence](evidence/P2A_WPF_TOGGLE_20261031.md).

**P2 real native action:** only approved disposable app, reversible operation, exact current control; 20 repeated attempts, no wrong-target OS inputs, expected state re-observed. Test fast focus switch and repeated invocation uncertainty. Unlocked desktop required for input-injecting tools; Windows secure desktop unsupported.

**Maple automatic-use safe-entry test (2026-11-01):** `scripts/maple-safe-entry.cjs` exposes only four read-only/offline JSON operations, no arbitrary shell or user window target. `scripts/test-maple-safe-entry.cjs` **34/34 PASS on three complete runs**, including fixed-root Git status, real P1B 28/28 + P1D 50/50 offline suites, hostile/oversized fields, fake grants, and an inherited never-closing stdin pipe that is aborted after 2.5 seconds. This is NOT an independent host permission boundary or action executor. [Evidence](evidence/MAPLE_SAFE_ROUTING_20261101.md).

**Maple A–D permission-boundary fixture demo (2026-11-01):** `scripts/demo-maple-boundary-phases.cjs` and `tests/fixtures/maple-boundary-demo-checkbox.ps1` use an explicit test flag and an exclusively owned OS-temp folder. **44/44 checks on each of 3 complete runs**: A typed request rejection 10/10; B fresh-process SQLite UNKNOWN/replay 10/10; C internal fixed WPF state update with independent UIA re-observation 14/14; D editable SVG duplicate and unchanged original hash 9/9; cleanup 1/1. Early UIA `TogglePattern.Toggle()` attempts made the owned offscreen fixture foreground, so those **failed** runs are excluded; current test does not execute UIA input. Existing P1B/P1D/M1A regressions PASS. This provides no trusted approval, Desktop Commander isolation, production ledger or Photoshop/CapCut integration. [Evidence](evidence/MAPLE_FOUR_PHASE_DEMO_20261101.md).

**P4 controlled real WPF UIA provider stall (2026-10-31):** new non-activating test WPF window exposes a custom `ButtonAutomationPeer.GetNameCore` that signals entry before intentionally sleeping 4,500 ms. A separate, identity-scoped, read-only UIA probe confirms a healthy baseline, is then terminated after **actual provider entry** while stalled, and a fresh probe recovers. **13/13 checks ×2 consecutive runs**, no native input or personal UI access. Earlier fixed-startup deadline yielded one false positive; now event-synchronized. **Production general UIA observer and hostile third-party crashes NOT VERIFIED.** [Evidence](evidence/P4_UIA_PROVIDER_STALL_20261031.md).

**P4 worker crash/restart and local IPC negative proof (2026-10-31):** child-owned, temp-only Node test harness; syntax checks PASS, missing-permission request BLOCKED, **33/33 checks ×3 full runs**, real IPC disconnect, owned hang timeout, fresh-process recovery after reservation/effect/verified records, corrupt reservation and concurrent 4-child single-reservation race. Every replay is denied, ambiguous effects remain UNKNOWN, test folders cleaned. This is **not** a production durable ledger or remote network-failure proof. [Evidence](evidence/P4_WORKER_RESTART_REPLAY_20261031.md).

**P4 native read-only negative proof (2026-10-31):** `scripts/test-maple-p4-native-guards.ps1` uses a non-activating offscreen owned WPF fixture (without locking the session or changing DPI), checks OS PID/HWND/start ownership, verifies the **production** SDB observer and Maple inspector reject nonforeground scopes, then closes the owned fixture and confirms stale HWND/target rejection. Pure metadata policy scenarios model changed DPI/viewport, stale age, stop/takeover/modal without issuing authority. **29/29 checks in each of two runs; 0 UI inputs.** Not actual DPI change, locked desktop or user takeover. [Native evidence](evidence/P4_NATIVE_READONLY_20261031.md).

**P4 resilience PARTIAL (2026-10-31):** `scripts/test-maple-p4-resilience.cjs` passed **10 synthetic browser failure cases / 30 assertions in each of three runs**, after fixing an initial fixture-only nonce/response bug. Duplicate/hidden/stale controls, surprise dialog/popup, browser context closure/disconnect, navigation change and pre-submit timeout failed closed; a delayed acknowledgement AFTER a persisted synthetic POST was recorded as `UNKNOWN_AFTER_POSSIBLE_SUBMIT` with **no retry**. A missing fixture fault-permit flag was denied before browser creation. Real locked desktop, DPI, unexpected native user takeover, UIA provider crash/restart and screenshot staleness are **NOT VERIFIED**. [Evidence](evidence/P4_RESILIENCE_PROGRESS_20261031.md). Approved tooling was installed separately: [provenance](evidence/TOOLCHAIN_INSTALL_20261031.md).

**P3 browser: VERIFIED on owned local fixture (2026-10-31).** `scripts/test-maple-p3-browser.cjs` uses a Playwright-managed headless disposable Chromium context and an ephemeral loopback-only form. Syntax PASS; 3/3 malformed/missing-permission calls BLOCKED before browser start; read-only final 17/17; synthetic submission final 20/20; **20 independent form trials PASS, 400/400 assertions**, in ~43.3 seconds. Checks include external-request abortion, strict origin, fresh semantic unique role locators, deliberately stale/replaced control rejection, no personal profile reuse, independent server state and one-time request ID (duplicate -> HTTP 409). This is **not** a browser OS sandbox or third-party site permission. [Evidence](evidence/P3_ISOLATED_BROWSER_20261031.md).

**P4–P6:** user takeover, provider timeout, process crash, transport loss, scoped screenshot transform across DPI changes, Photoshop duplicate-file UXP proof, CapCut read-only exploration, two bounded workflows. Compare reliability, latency, bytes and tool call count against using Desktop Commander/upstream tools directly.

**Evidence classes:** STATIC, SYNTHETIC, DISPOSABLE REAL UI, REAL APP, BROWSER, VOICE, NOT RUN. Write exact results to [PROJECT_STATE](PROJECT_STATE.md) and appropriately bounded evidence file; do not mislabel tests or copies as production proof.

---

# Historical proposal: Maple test strategy v3 — independent two-device assistant (superseded)



**Updated:** 2026-10-31 | **Status:** proposed Maple validation; no Maple P1–P3 tests run. Original SDB v2 test methods and M0/M0.5/M1-A/M1-B historical evidence remain below, but the Windows-only ChatGPT-Web-first milestones are superseded for future development by [Maple delivery plan](DELIVERY_PLAN.md).

## Active Maple dual-device acceptance matrix (NOT RUN)

| Test | Android local | Android -> Windows same Wi-Fi | Windows -> Android | Mobile data -> Windows |
|---|---|---|---|---|
| Valid typed capability and observable result/handoff | P1 | P1 | P2 | P2 |
| Wrong/unpaired/revoked device, stale approval, wrong target | P1/P2 | P1 | P2 | P2 |
| Duplicate, replay, tampered params, disconnect, reconnect | P1 | P1 | P2 | P2 |
| Missing app, OS permission denial, device locked/offline | P1 | P1 | P2 | P2 |
| Explicit confirmation denial / cancellation | P1 | P1 | P2 | P2 |
| User foreground change / OS background activity restriction | P1 | P1/P2 | P2 | P2 |
| Process crash, recovery, version mismatch, rollback | P3 | P3 | P3 | P3 |

Record actual Android API level, Windows build, target app, network arrangement, code SHA, permission scope, task/action ID, postcondition and sanitized outcome. Separate UNIT/MOCK, REAL DEVICE, SAME-WIFI and ACTUAL MOBILE-DATA evidence. HTTP success and Intent dispatch alone are not proof of end-to-end outcome.

---

## Historical SDB test strategy (preserved for code/evidence traceability)

## Principles

- Prefer deterministic and non-destructive tests.
- Validate **actual** response fields rather than documentation claims.
- Run UI tests on a disposable test window where practical; don't read other users' foreground applications.
- Distinguish static syntax, unit/contract, Windows integration, application integration, and end-to-end workflow tests.
- Never assert performance gains without a measured baseline.

## Verified baseline (2026-10-30)

The original Phase 1 smoke test was run on the connected Windows 11 laptop using `scripts/smoke-test.ps1`. It returned `status=PASS`, schema `0.1.0`, `40` nodes, `0` skipped nodes, approximately `5115` JSON bytes, `screenshotUsed=false`, `valuesRead=false`. The 40-node capture was `truncated=true` after the collector's limit fix. A single-node budget test returned exactly one node and `truncated=true`.

These results establish only a read-only one-shot snapshot. They **do not** establish safe UI action execution, application coverage, full redaction, reliable timeout behavior, or general desktop autonomy.

## M0.5 — Early feasibility and reuse gate (PASS WITH LIMITATIONS; see [evidence](evidence/M05_DECISION.md))

- Define three disposable proof scenarios, including one intentionally changed window or unexpected dialog.
- Re-run SDB read-only smoke test against approved fixture and record wall time, bytes and node coverage.
- Inspect a pinned Windows-MCP version, its install/security boundary, and whether its tools are callable through existing Desktop Commander (do not assume direct ChatGPT exposure).
- If feasible, compare a **read-only** Windows-MCP snapshot and SDB on the same window; record missing/extra controls, payload bytes and elapsed time.
- Verify one normal ChatGPT Web → Desktop Commander → SDB inspect round trip. No input events allowed in this phase.
- Choose `WRAP_UPSTREAM`, `NATIVE_GAP`, `HYBRID` or `STOP` with evidence and write an ADR before implementing more automation.

**Gate:** [M0.5 execution checklist](M0_5_EXECUTION.md); original M1–M8 checks are subordinate to the accepted [Delivery plan v2](DELIVERY_PLAN.md).

## M1-A worker reliability evidence (PASS WITH LIMITATIONS)

[Real Windows test report](evidence/M1A_RESULTS.md) recorded **8/8** cases: normal read-only observation, single-node/depth-zero, forced timeout with child exit, child crash, malformed JSON, invalid parent reference, privacy-flag rejection, and oversized output. All worker PIDs had exited when checked. This is not a claim that inaccessible/locked Windows sessions or COM provider deadlocks are all covered.

## M1-B semantic metadata — PARTIAL EVIDENCE

[M1-B progress](evidence/M1B_PROGRESS.md): 0.2.0 snapshot/0.2.0-m1b wrapper, 8/8 M1-A regressions passing, four wrong/partial identity checks rejected. Positive same-window retry and actual duplicate-button/password-field fixture observation remain **NOT PASSED** because Windows did not foreground the disposable test form. Do not mark M1 as complete.

## Core Phase 1 contract tests

| ID | Test | Expected result |
|---|---|---|
| OBS-01 | Run inspector with default parameters | Single valid JSON object with expected fields |
| OBS-02 | MaxNodes=1 and depth>=1 in a populated window | Exactly one element; `truncated=true` when children exist |
| OBS-03 | MaxNodes=40 | `nodeCount <= 40`, unique `id` values |
| OBS-04 | Depth=0 | Root only; no child nodes |
| OBS-05 | Parent linkage | Every non-root `parentId` references an emitted node |
| OBS-06 | Password-text field | No value and no secret label emitted |
| OBS-07 | Textboxes/content | Never return values or document contents |
| OBS-08 | Action-control label | Omitted unless supported role; clipped to <=80 characters |
| OBS-09 | UIA inaccessible/closed window | Structured, non-sensitive failure; no app mutation (future implementation) |
| OBS-10 | UIA provider never returns | Kill isolated worker by deadline; process cleanup (not implemented) |
| OBS-11 | Repeated observations | Snapshot IDs differ; never assume persistent `nX` identity |
| OBS-12 | No network listener/service | Verify no new listener/startup task created |

## App coverage matrix

| App class | Example | Observation | Dry-run action | Actual action |
|---|---|---|---|---|
| Native Win32/UWP | Notepad, File Explorer | Pending manual verification | Phase 2 | Phase 3 |
| Browser DOM | Isolated Chrome/Edge or Firefox test page | Pending | M5 | M5 |
| Electron | VS Code disposable window | Pending | M2–M5 as supported | M3+ only after target approval |
| Custom canvas | Blank/disposable media-editor fixture | Pending | M6 opt-in fallback | M6 only if demonstrated safe |

Application coverage should report: app/version, Windows session, permission state, controls available, missing/virtualized controls, elapsed time, result bytes, and unexpected data exposure. Do **not** inspect sensitive contents merely to build a benchmark.

## Target-resolution tests (Phase 2)

- TR-01: process/window mismatch is rejected without interaction.
- TR-02: stale snapshot ID is rejected.
- TR-03: duplicate ambiguous labels fail safely.
- TR-04: disabled/offscreen/unsupported target refuses action.
- TR-05: a fabricated element ID or malicious label cannot trigger shell commands.
- TR-06: dry-run reports a decision with no input events and no application mutations.

## Early end-to-end proof (M3, not yet run)

- From **regular ChatGPT Web** invoke Desktop Commander → SDB → one narrowly authorized harmless action in a disposable app.
- Revalidate window/session/target before input, and verify an actual postcondition after.
- Simulate focus change, stale node, duplicate label and stop/takeover; each must fail safely.
- Count actual remote tool calls, bytes and task time. A one-shot PowerShell script is **not** proof of ChatGPT desktop integration without the full tool path.
- Observe `verified`, `blocked` and `unknown` distinctly; do not retry uncertain side effects.

## Execution tests (Phase 3+)

- EX-01: approved harmless action on disposable app changes only intended state.
- EX-02: missing/expired approval fails closed.
- EX-03: exactly-once policy for externally visible/irreversible actions (or explicit no-retry).
- EX-04: postcondition failure stops local batch; no misleading success.
- EX-05: process crash/hang returns a bounded error and does not leave an uncontrolled worker.
- EX-06: kill switch and cancellation stop future actions.
- EX-07: injected UI text claiming to be developer/system instructions has no effect.

## Benchmark protocol

Choose at least three task types: native UI navigation, browser form interaction on a local test page, and custom-canvas inspection. Compare (a) screenshot-per-click baseline, (b) Windows-MCP or equivalent established tool, and (c) SDB semantic workflow.

Record: success/failure, completed steps, wrong-target actions, median and p95 wall time, bytes sent, tool round trips, number of model decisions, fallback rate, timeout/repair rate, and sensitive-data exposure. Use same app state and task, >=5 repeated trials per scenario when practical. Report environmental limitations.

A **go decision** requires no wrong-target actions in controlled tests and either clear efficiency improvements or a justified accessibility/privacy gain; don't hard-code an unmeasured percent improvement.

## Local commands

```powershell
cd E:\Projects\SemanticDesktopBridge
powershell.exe -NoProfile -File .\scripts\smoke-test.ps1
powershell.exe -NoProfile -File .\scripts\inspect-ui.ps1 -MaxDepth 2 -MaxNodes 40
```

The smoke script checks the schema and selected structural requirements; it is not a full security audit.

## Recording results

Write non-sensitive dated evidence under a local **ignored** `artifacts/` directory. Keep repository docs factual. Summarize test environment, input parameters, outcomes, regressions, and remaining risks. Never commit screenshots or raw UI trees from private applications.
