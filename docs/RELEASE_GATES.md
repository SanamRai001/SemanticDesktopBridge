# Maple release gates v4 — Windows-first ChatGPT tool extension

**ACTIVE, 2026-10-31:** [DELIVERY_PLAN](DELIVERY_PLAN.md) describes staged evidence. The v3 Android-first and earlier SDB M0–M8 records remain below **historical**, not competing gates. [PROJECT_STATE](PROJECT_STATE.md) is the only progress report.

| Gate | Exit standard | Current |
|---|---|---|
| P0A planning | Inspect actual Git/code/evidence; reconcile docs to Web/Desktop Commander/CLI; zero broken links/diff errors; no production code changes | **COMPLETED, uncommitted docs** |
| P0B read-only comparison | Microsoft-signed WinApp CLI installed by approval; five successful controlled WPF/WinForms reads per adapter, plus search ambiguity, latency/bytes and password-value checks. Unequal output scope and SDB WinForms limitation are explicit | **MEASURED / LIMITED; SDB M1-B cross-framework PARTIAL** ([evidence](evidence/P0B_WINAPP_COMPARISON_20261031.md)) |
| P1 read-only facade + policy simulation | `inspect/find/plan`, exact foreground identity, safe JSON, ambiguity/staleness guards, review-only typed action/outcome; `act` denied always. Actual trusted local grants, live takeover/stop and real actions require later tests | **P1B PLANNING-ONLY PASS:** policy 28/28, WPF 27/27, WinForms focused 14/14, SDB M1-A 8/8. No live authorization or input. [Evidence](evidence/P1B_PLAN_POLICY_20261031.md) |
| P1C local review | Owner-visible prompt on exact scoped plan; expiry/cancellation, no action; deny same-account dialog click as proof of trusted grants | **REVIEW-ONLY PASS:** invalid 7/7, WPF 30/30, WinForms 17/17, synthetic modal timeout 18/18; real person click and authenticated grant NOT VERIFIED. [Evidence](evidence/P1C_LOCAL_REVIEW_20261031.md) |
| P1D offline broker model | Exact plan identity/action binding, short expiry, one-use reservation, deny replay, stopped/uncertain outcome semantics; **zero OS input** | **TEST MODEL PASS 50/50 × 3 runs**, including 4 in-process concurrent reservations; **NOT** a persistent or trusted broker. [Evidence](evidence/P1D_BROKER_BOUNDARY_20261031.md) |
| P2 native action | Owner approves one reversible fixture operation; 20 trials with zero wrong-target inputs; verifier checks actual changed state; uncertainty stops further effects | **FIXTURE GATE PASS**: 20/20 trials, 40/40 observed On/Off states; first foreground mismatches BLOCKED with 0 input. **Not approval for other apps.** [Evidence](evidence/P2A_WPF_TOGGLE_20261031.md) |
| P3 browser | Playwright-managed isolated profile; origin-restricted DOM test workflow; stale/ambiguous rejection; no implicit attachment to personal Firefox | **LOCAL FIXTURE PASS:** 20/20 separate form submissions, 400/400 checks; external-origin and stale/duplicate controls rejected; no personal browser touched. General browser permissions NOT IMPLEMENTED. [Evidence](evidence/P3_ISOLATED_BROWSER_20261031.md) |
| Phase 2 owned browser journey (P6 preparation only) | Existing pinned Playwright and read-only Maple session identity; multi-step localhost form, typed server error and independent postcondition; compare direct vs Maple; no arbitrary user site/actions | **OWNED FIXTURE VERIFIED:** corrected multi-step scenario **127/127 ×3** plus final **133/133**, missing/extra permission flag BLOCKED. After post-commit interrupted response, browser sent two HTTP POSTs from one JS submission; server idempotency blocked duplicate effect and UI now reports UNKNOWN. **Not general-browser or P6 workflow release**. One separately observed intermittent P4 fixture failure remains under monitoring; R2/P4 `act` HOLD. [Evidence](evidence/MAPLE_PHASE2_OWNED_BROWSER_WORKFLOW_20261101.md) |
| Playwright CLI selected/adoption candidate (B0/B1) | Existing local CLI availability, exact reviewed commands and project design, no packages installed, no browser session launched | **LOCAL CLI HELP VERIFIED ONLY** for Playwright 1.64.1. [B0–B7 decision](BROWSER_ADAPTER_DECISION_AND_PLAN_20261102.md). Does NOT prove managed CLI session, target binding, dashboard, audio or general action permission. |
| B2.1 repeatability + tab-index reuse (test-only) | Ten fresh serial owned-CLI sessions; exact pre-action tab+unique button, injected ambiguity/staleness and tab close causing index reuse; one independent effect each; scoped teardown and no arbitrary eval | **PASSED FOR OWNED FIXTURE:** two 5-run batches, **280/280 checks**, 10 distinct fixture POST effects, 0 observed session/artifact leaks; nearest-rank p50 43.701s, p95 52.126s. **NOT** immutable CDP tab binding, protected host, outside-network egress proof, restart/orphan recovery or real site action. [B2.1 evidence](evidence/MAPLE_B21_SERIAL_SESSION_RELIABILITY_20261102.md). |
| B2/B3 agent-browser owned loopback proof and SDK comparison | Isolated named temporary sessions, nonpersistent profile, origin/target restrictions, ambiguous/stale tab and external request negatives, at least 10 controlled runs each; p50/p95, zero wrong-target actions and cleanup | **B2 FIRST ISOLATED CLI SESSION PASSED 19/19**, with exact accessible target ref, one independently observed localhost POST, duplicate-label and off-page refusal, no arbitrary eval invocation, and scoped session/artifact cleanup. [Evidence](evidence/MAPLE_B2_PLAYWRIGHT_CLI_OWNED_TRIAL_20261102.md). **FULL B2 NOT RELEASED:** ≥10 independent-session repeats, tab-reorder/close/restart identity, independently enforced egress, process-tree cleanup and B3 SDK comparison **NOT RUN**. Existing P3/FMS SDK tests do not substitute for these gates. |
| B4 independent task-outcome contract | Separate lifecycle/action/result/effect/retry fields, authoritative postcondition, lost ACK, no duplicate effect and fail-closed receipts | **PROPOSED, NOT IMPLEMENTED.** URL opened and CLI exit zero do not imply completed task; last exercise-music request was **NOT VERIFIED**. [ADR-056](DECISIONS.md). |
| Phase 2 real development frontend browser trial (mock API) | Reuse target project's Playwright tests and installed dependencies, unique loopback dev port, exact branch/HEAD/worktree, no real API/database, no disturbance of existing local services | **FRONTEND CHROMIUM PASS 3/3:** real FMS React/Vite screens and checked-in `figma-owner-actions.spec.ts`, synthetic actor-scoped `/v1` intercepts only; 25.0s, exit 0. Second existing owner-workspace suite **NOT RUN** after two additional tracked FMS source edits were observed; no retry on changing worktree. No real backend/database, personal-browser or Maple managed-browser action verification. General `act` remains HOLD. [Evidence](evidence/MAPLE_REAL_DEV_APP_BROWSER_TRIAL_20261101.md) |
| **R2/P4 host/consent boundary design** | Threat model, exact tool/owner/OS trust boundaries, proposed single-use grants, replay/UNKNOWN state machine and no host bypass | **DESIGN COMPLETE; IMPLEMENTATION HOLD:** [R2/P4 boundary design](R2_P4_TRUST_BOUNDARY_DESIGN.md) documents 16 negative cases and five gates. **G1 design-only; G2 current host FAILED independent isolation on vendor policy + actual method inventory (alternative configuration UNKNOWN); G3 grant principal, G4 journal/executor and G5 real-app proof UNRUN.** 29 currently exposed Desktop Commander tools include independent broad file/process methods; Maple cannot sandbox them. Do not enable general `act`. |
| **R2-G2 tool-scope feasibility** | Read-only actual connected method inventory, device configuration schema and per-app ChatGPT approval evaluation; require independent host-deny test for release | **AUDIT COMPLETE / GATE FAIL CURRENT HOST:** [R2-G2 evidence](evidence/R2_G2_REMOTE_TOOL_SCOPE_FEASIBILITY_20261101.md). 29 exposed Remote Desktop Commander methods include terminal/file mutation; config has no visible per-method scope; plugin override is **Allow all actions**. Alternative restricted context not verified. No settings altered, no new code or host negative test. **General `act` HOLD.** |
| P4 reliability | Locked desktop/UAC, ambiguous elements, live focus takeover, provider/transport failures, DPI/snapshot staleness and safe recovery; independent authorization | **PARTIAL / REAL-APP RELEASE HOLD:** browser 30/30 ×3, native target 29/29 ×2, worker/restart 33/33 ×3, owned WPF provider stall 13/13 ×2 at bounded fixture scope. No trusted authorization, real secure desktop, live takeover/DPI, arbitrary provider crashes, remote transport loss or production ledger proof. **Research-only P5 permitted; general `act` and P5 application edits forbidden.** [Disposition](evidence/P4_RELEASE_DISPOSITION_20261101.md) |
| Auto-routing safe-entry | Exact allowlisted scoped operations, no arbitrary command/path/grant, bounded input/process, task-authorized fixed regression suites and target inspection; real-app actions still denied | **CURRENT DEV-ONLY PASS 60/60:** includes bounded Git status, fixed mock/synthetic tests, FMS exact-worktree **reviewed-source digest**, stale/malformed fingerprint, fake approval/command/path denials and stdin timeout. **Not host isolation or full project/app verification**; cannot override P4 HOLD. [Content-drift acceptance](evidence/MAPLE_REVIEWED_SOURCE_FINGERPRINT_20261102.md) · [Phase 1 historical baseline](evidence/MAPLE_PHASE1_INTEGRATION_CANDIDATE_20261101.md) |
| A–D permission demo | Typed request denial, persistent test journal, owned WPF internal fixture dispatch, duplicate-only creative state, independent postconditions and cleanup | **DEMO PASS 44/44 ×3:** fixture-only simulated approval. Earlier direct UIA TogglePattern caused unintended fixture foreground activation and was replaced; **trusted authorization and general execution still NOT IMPLEMENTED**. [Demo evidence](evidence/MAPLE_FOUR_PHASE_DEMO_20261101.md) |
| P5 creative feasibility | Read-only official integration assessment; later, separately authorized reversible Photoshop UXP on duplicate with state/export proof; CapCut supported provider-only path, no undocumented project mutation | **READ-ONLY RESEARCH COMPLETE:** CapCut Windows 9.6.0.4097 detected; local Photoshop version not verified; Adobe UXP/official CapCut × ChatGPT compared. **REAL APP PROOFS NOT RUN / HOLD.** [Evidence](evidence/P5_CREATIVE_FEASIBILITY_20261101.md) |
| P6 workflow | Two finite approved workflows; comparable or better reliability than direct tools, bounded time/steps/context/payload and safe stop | NOT RUN |

**All gates require** exact branch/commit, OS, app/fixture version, operation, observation scope/coverage, privacy/approval, actual postcondition, reproducible command, failures and p50/p95 bytes/time. A success-shaped JSON value without target-state proof never counts. No user-environment GUI mutation while merely performing a read-only benchmark.

---

# Historical proposal: Maple release gates v3 — dual-device acceptance (superseded)



**Updated:** 2026-10-31 | **Status:** proposed future gates, NOT executed. Historical SDB gate results preserved below. Canonical plan: [DELIVERY_PLAN](DELIVERY_PLAN.md); only state file: [PROJECT_STATE](PROJECT_STATE.md).

## Active Maple gates (all NOT RUN unless explicitly evidenced)

| Gate | What must actually pass |
|---|---|
| P0 evidence | Inspected branch/worktree; SDB scripts/ADR reconciled; no invented Android implementation; hosted MCP standalone OAuth/terms status explicitly UNKNOWN until tested |
| P1 Android native | Launch chosen installed app and prepare ACTION_DIAL handoff on real phone; missing app/contact permission and denial safely handled |
| P1 Android -> Windows | Target verifies registration, grant, expiry, replay/idempotency; reads narrow RAM measurement with actual units/source and verified receipt on same Wi-Fi |
| P2 Windows -> Android | Foreground/notification constraints handled; permitted local action or honest HANDOFF/BLOCKED; tampered requests denied |
| P2 cross-network | Phone on cellular mobile data and laptop on distinct network; actual authenticated command + receipt, revoke, connection loss, rejoin |
| P3 operational | One UI per platform, text/push-to-talk, stop, confirmation, minimal audit, no ChatGPT window; restart/uninstall/rollback |
| P4 automation | Fresh unique target, authorized UIA/Accessibility supported action and postcondition; bad/stale/ambiguous targets and prompt injections denied |

**Every gate needs:** exact OS/device/build, branch/commit, operation and authority scope, reproducible command/action trace, postcondition evidence, negative test result and sanitized elapsed time. Differentiate NOT_RUN, PASS, FAIL, BLOCKED and SKIPPED. API 200/intent dispatch/LLM claim is not sufficient task verification.

**Zero-release conditions:** no arbitrary shell from model, no surprise incoming Android activity on restricted OS state, no unapproved call/message/purchase, no blind uncertain retry, no model override of device grants, no assumed hosted MCP third-party access, and no false VERIFIED state.

---

## Historical SDB M0–M8 gates (audit record; superseded for future Maple planning)

**Original status:** criteria drafted on 2026-10-30 for ChatGPT-Web-first Windows-only SDB. Preserve recorded M0/M0.5/M1-A/M1-B evidence; subsequent M2–M8 remain unimplemented under that historical plan.

## Evidence standard

Each gate needs: commit SHA, app/version/session fixture, actual input/scopes, commands, outcome, negative cases, bounded elapsed time, payload/tool calls when available, and sanitized reproduction evidence. Differentiate `NOT_RUN`, `PASS`, `FAIL`, `SKIPPED` and `BLOCKED`. No implementation may self-certify with only a typecheck or unverified narrative.

## M0 — Existing probe [PASSED, LIMITED]

- Private SDB repo exists; local E: checkout; read-only PowerShell inspector.
- Real desktop smoke response: 40 UIA nodes, ~5.1 KB; no screenshot or textbox values.
- **Not covered:** all app classes, UIA hangs, input, authorization, or end-to-end task completion.

## M0.5 — Reuse and transport proof [PASS WITH LIMITATIONS]

**Actual evidence:** [baseline](evidence/M05_BASELINE.md), [upstream comparison](evidence/M05_UPSTREAM_COMPARISON.md), and [gate decision](evidence/M05_DECISION.md). The comparison was **not equal scope**; cross-app and any action-enabled testing remain pending.

- Three canonical disposable task definitions, including unexpected-state case.
- Read-only side-by-side SDB/Windows-MCP or justified unavailable baseline: installed dependencies, source/version/license, control accessibility and observed response size/time.
- Verified ChatGPT Web -> Desktop Commander -> local SDB *read* integration (existing basic probe demonstrated; record fresh baseline).
- Explicit `WRAP_UPSTREAM`, `NATIVE_GAP`, `HYBRID`, or `STOP` decision with tradeoffs.
- No real GUI input during this phase.

## M1 — Observer and capability representation [IN PROGRESS; M1-A PASSED]

**M1-A evidence:** [Eight passing worker and fault cases](evidence/M1A_RESULTS.md) cover bounded process execution, error envelope, node/privacy rejection and cleanup. **M1-B is partial:** [four rejection checks passed](evidence/M1B_PROGRESS.md), but exact-scope positive retry and live duplicate/password fixture did not pass. M1-C app coverage and explicit observation permission tiers remain NOT RUN.

- JSON schema validated, bounded outputs and correct parent structure. `partial`/truncation distinguished from complete.
- Hard process timeout verified against a simulated unresponsive provider; cleanup tested.
- App/window identity and capability/affordance metadata; no assumption role guarantees supported action.
- Privacy tiers default to no content/values/screens; deliberate consent for more sensitive observation.
- Three app classes measured; UI provider failures return structured, non-sensitive errors.
- No actual UI action execution present.

## M2 — Authorization and dry-run targeting

- Allowlisted app/window/session/task scope and expiring authorization.
- Stale snapshot, focus change, multiple matches, wrong process, unsupported pattern and malicious UI text all safely denied.
- Dry-run cannot send mouse/key events or mutate apps.
- Trusted approval is tied to exact task/action, not "approve latest" or text inside UI.
- Explicit stop/takeover state; negative tests pass before enabling M3.

## M3 — First real guarded action [EARLY PROOF]

- One harmless action executed from **regular ChatGPT Web** through Desktop Commander and SDB in a disposable test app.
- Fresh app/target revalidation, approved request, expected postcondition and a verified result.
- Wrong-target/stale-target test performs **zero incorrect inputs**; unexpected dialog pauses safely.
- Human takeover and cancellation demonstrated. No UAC/elevation/real-account operations.
- Distinguishes `attempted` vs `verified` vs `unknown`; uncertain external/irreversible actions never blindly retried.
- If the bridge cannot work end-to-end, do **not** proceed to more adapters.

## M4 — MVP local workflow

- Two multi-step workflows from normal ChatGPT Web, with local conditional waits and bounded execution.
- Each step has scope, precondition, deadline, postcondition and safe stop.
- Fewer ChatGPT/tool round trips than click-by-click on identical tasks **without reducing success**.
- No unexpected inputs after human takeover, disconnection or failed verification.
- Report task outcome accurately; unsupported operation is not treated as success.

## M5 — Browser and allowed native operations

- Isolated browser DOM fixture is runnable through a restricted origin/browser profile.
- Safe native app launch and authorized-file metadata/search on a scoped root.
- Reject out-of-root symlink/reparse traversal, unsafe shell string and unrelated website origin.
- A browser logged-in session does not automatically confer authority to change accounts or send messages.

## M6 — Targeted visual fallback [CONDITIONAL]

- A real semantic accessibility gap and user task justify image fallback.
- Cropped/captured region uses explicit consent, scope and expiration; no silent whole-screen fallback.
- Verify visual-to-action targeting under DPI/monitor/focus changes and detect stale image.
- If unsupported, record clear unsupported outcome and defer rather than force unsafe automation.

## M7 — Reliability, permissions and packaging

- Tests cover provider hang, locked/elevated window, focus-steal, user takeover, transport disconnect, rollback and restart.
- Process cancellation/kill switch; action logs sanitize secrets and have deletion/retention controls.
- No unintended network listener, autostart, admin elevation, or persistent injected hooks.
- Clean install, update and uninstall in a disposable Windows test environment.

## M8 — V1

- Supported task matrix includes native Windows UI and at least one isolated browser workflow.
- Reproducible task comparisons: screenshot-per-step vs chosen upstream baseline vs SDB.
- Metrics: success, wrong-target count, p50/p95 wall time, bytes, tool rounds, interventions, stale-target/errors/unsupported responses.
- Current architecture/PROTOCOL/SECURITY/README/user guide, known limitations and dependency/license provenance.
- Release decision `SHIP_V1` / `RESTRICT_SCOPE` / `WRAP_UPSTREAM` / `STOP`, supported by actual evidence.

## Release-wide red lines

An action-enabled release is blocked by known critical security flaw, ambiguous/wrong targeting, false-success results, unbounded UIA worker, unsafe retry after uncertain side effect, or absent user interruption.

**Safety goal:** zero wrong-target inputs in controlled acceptance tests (not a guarantee of zero production risk).
**Efficiency goal:** fewer remote model/tool decisions at comparable or better task success. No arbitrary % claimed before measurements.

See [Canonical plan](DELIVERY_PLAN.md) and [Security](SECURITY.md).
