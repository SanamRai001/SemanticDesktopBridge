# Archived pre-reconciliation active planning — 2026-11-05

Preserved by owner-requested native-first plan reconciliation. This file is **historical evidence, NOT an active roadmap, status file, or implementation instruction**. The single current execution order is [../ROADMAP.md](../ROADMAP.md), with current state in [../PROJECT_STATE.md](../PROJECT_STATE.md).

---

## ROADMAP.md — replaced active prefix

# Maple roadmap v4 — ChatGPT-Web-first Windows capability layer

## MVP v1 delivery sequence — owner-approved scope, speed-first (2026-11-04)

This section is the **current MVP delivery order**, not a separate roadmap.

**Current M1 independence checkpoint (2026-11-04):** Desktop Commander stays an authorized *development bridge*, but Maple's native capabilities must execute without it. A seventh native MCP tool, `maple_playwright_preflight`, now inspects only the three registered MIHDineOS checkouts and refuses arbitrary commands/tests, with full-Git-HEAD selection and no test/server execution. All **32/32** native MCP tests pass. This is supporting developer tooling, **not** a seventh MVP user feature. Real execution remains blocked pending explicit disposable target/server/DB review and M1 host-enforced owner permission; local MCP compatibility does not establish a ChatGPT-host tool restriction. The separate restricted tunnel was brought up and later stopped deliberately because the custom plugin was rate-limited; stop spending MVP time on that registration. [Current state](PROJECT_STATE.md); [exact evidence](evidence/MAPLE_NATIVE_PLAYWRIGHT_PREFLIGHT_20261104.md).

**M1 parallel restricted-connection staging (2026-11-04; LOCAL PASS / REMOTE ACCOUNT BLOCKED):** Decision: keep `maple-power` Desktop Commander connected for daily use until native Maple provides accepted parity, safety and speed. Existing Power/Safe local profiles share one tunnel ID and cannot safely be treated as independent connections. A second `maple-restricted` remote tunnel must be created in the correct ChatGPT workspace by a Platform operator with Tunnels Read+Manage. The session has a runtime key, not established admin CRUD access; no second remote tunnel was registered. Prepared `scripts/maple-restricted-bootstrap.ps1` with distinct-ID and explicit-switch guards; **8/8 local negative/status checks PASS**, Power process unchanged. The real Connect path and ChatGPT plugin connection require the new tunnel and user action and remain **UNRUN**. [Canonical state](PROJECT_STATE.md), [setup steps](MAPLE_EVERYDAY.md), [G2 evidence](evidence/R2_G2_REMOTE_TOOL_SCOPE_FEASIBILITY_20261101.md). After connection: verify host tool separation, then matched speed/reliability trials; never retire Power on a fixture-only benchmark.

**M2 standalone browser MCP fixture (2026-11-04):** The native Maple stdio connector now has a no-argument synthetic browser workflow tool. Independent MCP test client returned VERIFIED for one effect, and refused bogus approval/shell commands; the native MCP suite now passes **20/20** after a non-blocking single-flight executor update. This is not real-site access or a live plugin cutover. Host-deny, genuine owner grants, durable UNKNOWN/no-replay and verified child-tree cancellation remain prerequisites for the general MVP browser feature. The fixture-only async handler now answers status during execution and refuses a second fixture request. See the canonical project state and evidence MAPLE_NATIVE_MCP_BROWSER_FIXTURE_20261104.md.
**M2 fixture image and portability checkpoint (2026-11-04):** Live synthetic screenshot capture -> actual 480x300 PNG image visible in this ChatGPT turn; locally tested provider-neutral MCP ImageContent through the native Maple stdio server, 14/14 combined tests PASS. This does NOT prove personal-window capture, real ChatGPT plugin cutover or host-enforced action authority. Desktop Commander independence is a post-M1 host-deny + real-capability-parity + reliability acceptance cutover, not an arbitrary date; model/provider independence is a separate later runtime and UI concern. Evidence: [M2 fixture visual](evidence/MAPLE_M2_VISUAL_MCP_PROOF_20261104.md); [status](PROJECT_STATE.md).
 The six [product jobs](PRODUCT_REQUIREMENTS.md) remain the MVP goal. Earlier P/B/R gate evidence is preserved, but fixture passes never authorize arbitrary real-app actions.

| Slice | Deliverable | Acceptance / stop rule |
|---|---|---|
| **M0 — Measure and resolve feasibility** | Same-fixture **SDK vs CLI** cold/warm browser performance pilot; check actual ChatGPT Android Voice→Maple tool availability; review host action-enforcement options | At least 5 matched pilot trials per engine when feasible; exact postcondition, p50/p95, failure rate and cleanup. If mobile/tool capture cannot be proven, mark BLOCKED/UNKNOWN, not implied support. Do not install a second browser. |
| **M1 — Restricted action foundation** | Single narrow capability surface, exact app/window/page scope, owner approval for mutations, independent receipts and no-blind-retry handling | G2 host-deny test passes against equivalent unrestricted tool routes, otherwise ONLY owned test fixtures allowed and general actions HOLD. |
| **M2 — Browser + targeted screenshot** | Reuse selected Playwright engine and independent verification, then narrow image transfer/interpretation with privacy bounds | Supported navigation/click/fill verified in owned fixture; stale tab/ambiguous control/off-origin deny, verified actual image transfer, no wrong-target effects. |
| **M3 — Windows UIA control** | WinApp exact-window inspect/unique-target click/fill/toggle, read-only fallback | Approved reversible fixture, postcondition observed, focus/process changes abort; no UAC/elevated bypass. |
| **M4 — Music** | Browser/media integration for correct requested media, play/pause/resume with progress evidence | Correct identity and playback progression verified where exposed; physical audio remains NOT_VERIFIED if no direct evidence. |
| **M5 — Android voice** | Existing ChatGPT mobile Voice as entry point IF confirmed tool-compatible; otherwise explicit separate product decision | Authorized request from Android reaches Windows Maple and returns receipt; no new app/API service by default. |

**M1 host boundary checkpoint (2026-11-04, G2 FAIL/HOLD):** Inspected real tool availability and plugin permissions: the current chat still exposes broad Maple/Remote Windows shell and editing methods, both app overrides are **Allow all actions**. Existing three-tool read-only `tools/maple-mcp` adapter was strengthened with explicit **hostEnforcement=NOT_ATTESTED**, forged approval rejection, and offline deny tests (**9/9 PASS**). This protects only the adapter, **not** the full ChatGPT tool surface. No live tunnel switch or plugin permission change. **Next consequential decision:** choose a restricted action context and controlled cutover, verify broad methods actually absent there, then design owner-consent and typed executor. Until then M1 general action HOLD; continue owned fixtures/read-only MVP research without extra infrastructure. [Evidence](evidence/R2_G2_REMOTE_TOOL_SCOPE_FEASIBILITY_20261101.md).

**M0/M2 bounded SDK milestone (2026-11-04, VERIFIED WITHIN FIXTURE):** A single ChatGPT→Maple tool call executed one ephemeral-loopback SDK browser workflow with named fields, exact page identity, unique buttons, one POST, and independent HTTP server-state verification; observed **1.46s local task** and **9.70s remote tool wall**. Focused regression **23/23 PASS** including stale/ambiguous targets with zero effects and duplicate POST refusal. [Evidence](evidence/MAPLE_M0_SINGLE_CALL_SDK_FIXTURE_20261104.md). This satisfies the first **owned fixture vertical slice only**, not M2 screenshot transfer, trusted host enforcement or general browser action. **Next:** advance M1 host-deny feasibility without broadening real-site control; optionally research read-only scoped image transfer. Maintain six-capability MVP and measure tool wall separately from local SDK.

**M0 cache/diagnostic checkpoint (2026-11-04):** A 1,000-iteration local test found normal warmed file read **0.0461ms**, metadata-validated in-memory copy **0.0173ms**: a ~**0.0288ms** saving, irrelevant to multi-second MCP round trips. **No persistent source cache**; retain freshness and avoid stale code. Added a **one-call, read-only, redacted** lifecycle probe `scripts/maple-mcp-lifecycle-snapshot.cjs --snapshot` (**14/14 isolated tests PASS**, live status PASS). It reports cumulative 409/initialize counters and child fingerprint, not payloads or a proved cause. The current native client may be experiencing a caller-side handshake order issue; docs and a related upstream issue are recorded in [evidence](evidence/MAPLE_M0_TOOL_LATENCY_20261104.md). **M0 correlation captured (2026-11-04):** one 45-second read-only timeline observed a tool-call 409 during a same-child `not_observed`/initialize transition (**20/20 focused watcher/snapshot tests PASS**). This supports an initialization ordering race but does not identify a caller/control-plane request ID or ownership. **Stop further protocol experiments until provider-side per-request correlation is available; resume one finite, SDK-backed browser fixture workflow with an independently verified receipt.** Do not add a cache daemon, change timeout/notification shim blindly, or move to broad actions.

**M0 transport fast-path workstream (2026-11-04, active MVP priority):** Before expanding M2/M3, reduce redundant ChatGPT ↔ Windows tool round trips. The earlier **4/4** single-source Maple reads took ~**5.97s median at the tool layer**, while warm local 40-line reads took **~1.8ms median**; native dispatcher metrics indicate additional seconds in the remote call path but do not identify a single upstream delay. [Measured baseline, cumulative metric caveats, phased optimization](evidence/MAPLE_M0_TOOL_LATENCY_20261104.md). Work order: **S0** correlate intermittent MCP 409/initialization failures in redacted per-request evidence before repeating a matched five-pair separate-versus-batch benchmark (equal successful outputs) → **S1** use existing `read_multiple_files` and fixed read-only scripts to collapse logical steps, return compact bounded receipts → **S2** use task-owned warm Playwright SDK for authorized fixture workflows (already faster locally), preserving per-effect verification → **S3** investigate supported native tunnel/session options *only with per-request evidence and a reversible isolated trial*. Never shorten long-poll timeout as a presumed per-task latency fix; its metrics include idle waiting. **Exit:** fewer remote calls and a measured user-task improvement at unchanged success/safety, or document service floor. Aspirational warm simple tool p50 <2s is not currently achieved. Speed is a cross-cutting MVP acceptance condition, not a seventh feature.

**Fast path:** Prefer a warm task-owned browser/page, direct SDK locators when same-process calls minimize round trips, WinApp UIA for native apps, and short bounded observations. Independent verification is non-negotiable. Avoid a second process daemon, new agent framework, continuous screenshots or overengineered skill routing. The previous B2.1 CLI full-session p50 43.7s is not a single-action benchmark; don't compare incompatible scopes. Research/fixture tests may proceed, but G2 still blocks general autonomous actions.

**M0 checkpoint (2026-11-04):** Initial scoped benchmark completed **3 successful matched pairs**: SDK cold/warm median **550ms/82ms**, CLI **13,642ms/10,651ms** with independent server effects. This supports a **provisional SDK-first bounded workflow**, not a release or full user-perceived performance guarantee. [Exact trial evidence](evidence/MAPLE_M0_BROWSER_SPEED_PILOT_20261104.md). Official current Live Voice supports connected plugins in principle, but this Maple plugin is **not yet tested on the user's Android device**. Strong host isolation and actual visual image transfer remain UNKNOWN. Next: one small SDK-backed task interface within the owned fixture and one complete ChatGPT-to-Windows receipt measurement; do not advance to arbitrary apps.

**2026-11-04 operational priority (not a parallel roadmap):** The existing ChatGPT → Secure MCP Tunnel → self-hosted Desktop Commander bridge has **LIVE VERIFIED** manual-to-managed migration and requested managed restart, followed by real ChatGPT directory tool calls. [Maple Everyday](MAPLE_EVERYDAY.md) and [canonical state](PROJECT_STATE.md) record verified evidence and limitations. Focused checks: **11/11** launcher, **12/12** handover, and **12/12** mocked recovery-branch assertions. **MCP initialization errors reproduced:** 1/9 serial read-only calls returned `MCP server is not initialized`, while the shared child later reported initialized. The root cause is still unknown; do not add protocol shims without an evidenced missing notification. **Next narrow gates:** capture redacted protocol/order evidence; test a bounded notification change only if justified, then consider unattended cold-start. The foreground-launcher Status exit-code issue is **FIXED / 14-of-14 focused tests PASS** (local-ready exit 0, failure exit 2). Actual failed-handover rollback is unverified. A real MIHDineOS read-only acceptance found four distinct checkouts and live Vite/API processes in different trees; do not select or merge a checkout automatically. R2/P4 consent/isolation and no-blind-retry HOLD remain. B3 SDK-vs-CLI is the next separate browser research milestone.

**B2.1 verified milestone (2026-11-02):** [Ten fresh serial CLI browser trials](evidence/MAPLE_B21_SERIAL_SESSION_RELIABILITY_20261102.md) passed **280/280 checks**, with correct pre-action tab identity, stale-tab-index refusal, single localhost server effect each and scoped cleanup; nearest-rank p50 **43.7s**, p95 **52.1s**. This is **fixture repeatability**, not immutable browser tab identity or production release. **Next active milestone B3:** same-fixture direct Playwright SDK-versus-CLI comparison, including reliability and end-to-end overhead; then B4 outcome/UNKNOWN contract. Keep R2/P4 general-action HOLD.

**Latest planning decision — 2026-11-02:** [Playwright CLI selected for a measured, isolated agent-browser trial](BROWSER_ADAPTER_DECISION_AND_PLAN_20261102.md) because the pinned Playwright **1.64.1** CLI is already present on Windows. **Availability/help AND one bounded owned CLI runtime trial are verified (19/19 PASS); full B2 repeatability and tab identity are NOT YET VERIFIED.** [Runtime evidence](evidence/MAPLE_B2_PLAYWRIGHT_CLI_OWNED_TRIAL_20261102.md). Preserve SDK as deterministic verifier. Deliver B0 docs / B1 fixed CLI capability baseline → B2 isolated loopback named-session and stale/ambiguous-target tests → B3 comparative measurements + B4 independent task-result receipts → B5 optional owner-approved music proof. **B6 = existing R2/P4 restricted host/consent HOLD; B7 real workflows wait for it.** Do not fork a browser, install agent-browser or start another MCP by default. The 2026-11-01 descriptions below are historical checkpoints even when they use the words “next milestone.” [Current implementation state](PROJECT_STATE.md).

**ACTIVE; reviewed 2026-11-01.** P4 real-app release remains HOLD, P5 read-only research is permitted. Supersedes the v3 dual-device/standalone-assistant roadmap below. One source of status is [PROJECT_STATE](PROJECT_STATE.md). No OpenAI API, Codex, extra chatbot, always-on agent, independent ChatGPT message injection, or Android build requirement for the initial Windows milestones.

**REUSE-FIRST OWNER DECISION (2026-11-01):** The topology is **fixed** as ChatGPT Web → Desktop Commander Remote → Maple/native tools. Never replace ChatGPT with Goose, Open Interpreter, Codex or Work. [Audited adoption matrix and R0–R3 stop gates](OPEN_SOURCE_REUSE_DECISION_20261101.md): existing Microsoft WinApp CLI and pinned Playwright are primary engines, UFO² is design reference, and per-app controller development is rejected unless evidence proves a gap. R0 research/doc audit complete; R1 real read-only fixture validation next; restricted-host P4 release HOLD continues.

**REUSE CANDIDATE EXTENSION (2026-11-01, CRITICALLY REVISED PLAN):** Do not start another roadmap. Under existing R1, order the work as **R1A completed** (30 managed-browser iterations, 222/222 PASS) → **R1B VERIFIED** (30/30 read-only owned WinApp observations, 90/90 shared resolver checks; [R1B evidence](evidence/MAPLE_R1B_WINAPP_SESSION_20261101.md)) → **R1C SOURCE REVIEW COMPLETE (no tool adopted; optional runtime trial requires approval)** (matched-scope Windows-MCP Firefox/IAccessible2 evaluation first, browser CLI challenger only for a measured gap) → **speed/accuracy checks within R1** (cold-vs-warm process, compact/differential observations and target-lease performance; not a separate release phase). Borrow only safe techniques from desktop-touch-mcp and desk-mcp; keep WinApp/Playwright as defaults. No Python 3.14 installation, MCP server, browser extension, new process daemon or untrusted binary without later owner approval. [Candidate/adoption matrix, M0.5 historical evidence and exact gates](OPEN_SOURCE_REUSE_DECISION_20261101.md). **R2=P4 security HOLD remains mandatory before R3 real-app actions.**

**SOURCE REVIEW COMPLETED (2026-11-01):** R1C Firefox/Windows-MCP research concluded **REFERENCE / NO ADOPTION**: an IA2 active-document walk does not provide verified exact tab identity or autoplay; [source-backed findings and optional Mozilla WebExtensions path](evidence/MAPLE_R1C_FIREFOX_CAPABILITY_SOURCE_REVIEW_20261101.md). The [DeepSeek Harness critique](evidence/DEEPSEEK_HARNESS_ARCHITECTURE_CRITIQUE_20261101.md) contributes **only R2/P4 design ideas** (typed scoped tools, immutable denies, cancellation, minimal durable UNKNOWN outcomes), not Cordis/agent-loop adoption. **Next actual milestone: R2/P4 read-only host/consent boundary design.** R1C runtime install is optional and not approved; existing WinApp/Playwright remain defaults. General Maple `act` remains disabled.

**R2/P4 SECURITY DESIGN COMPLETED (2026-11-01):** [Host trust boundary, two-lane model, 16 threat tests and release gates](R2_P4_TRUST_BOUNDARY_DESIGN.md). This is a **documentation/design milestone**, not authorization: the current ChatGPT session still exposes broad Desktop Commander process/file methods, so Maple cannot enforce its policy against that independent path. **R2-G2 preliminary source check: CURRENT HOST FAILS hard isolation** (vendor explicitly says its filters are not a sandbox; 29 broad Desktop Commander methods remain exposed); **next verify any supported restricted-host alternative read-only**, without touching current connector settings, then evaluate protected grants only after G2. General Maple `act` remains **DENY ALL**; no new agent, service, extension, OS isolation or runtime installed. Existing P0–P6 is still the only roadmap; R2 is the P4 security work package.

**R2-G2 HOST FEASIBILITY RESULT (2026-11-01):** [Live tool and app-permission audit](evidence/R2_G2_REMOTE_TOOL_SCOPE_FEASIBILITY_20261101.md) shows **29 broad Desktop Commander methods** in the current chat, a device-config schema without per-method scope controls, and an elevated-risk **Remote Desktop Commander app override `Allow all actions`** over the default `Allow low-risk actions`. **No configuration was changed.** The present host cannot be claimed as a restricted Maple action context; a separate supported host-restriction option remains unverified. General `act` and R2-G3–G5 remain HOLD. **Practical next step:** continue **explicitly authorized Lane A** safe/read-only real development workflows, while reviewing any future vendor-supported constrained host mechanism separately—not a new agent or parallel roadmap.

**PRACTICAL DEVELOPER WORKFLOW MILESTONE (2026-11-01, VERIFIED):** [Bug/latency findings, real Git rename fixture, fixed allowlisted test capability](evidence/MAPLE_DEV_WORKFLOW_AUDIT_20261101.md). Maple `repo_status` now uses one Git porcelain-v2 read (observed local p50 **505→208ms**, small unpaired sample); `run_checks` accepts only four reviewed synthetic/mock Maple suites with exact exit/result checks. Real safe-entry regression **43/43 PASS**, disposable actual Git rename test **7/7 PASS**, no generic project script execution. **Next:** end-to-end direct-vs-Maple workflow overhead and scoped verification. R2/P4 broad action-security HOLD unchanged.

**OWNER PERFORMANCE/USABILITY DECISION (2026-11-01):** **Direct-tool-first when it is materially faster and equally accurate/safe.** Maple does not need to intermediate every Git, PowerShell, Node, browser or native API operation. Reuse direct tools where already sufficient; add a Maple adapter only for measured correctness, privacy, targeting, recovery or workflow benefits. Measure **end-to-end task latency and side effects**, not merely subprocess timing; optimize first if worthwhile, otherwise select the traditional/direct execution path. No extra service or new agent to force Maple usage. The [Git process audit](evidence/MAPLE_DEV_WORKFLOW_AUDIT_20261101.md) illustrates the rule.

**MULTI-STEP DIAGNOSTIC (2026-11-01, VERIFIED):** [One-command project health](evidence/MAPLE_PROJECT_HEALTH_20261101.md) now bundles two Git status reads, four reviewed synthetic/mock suites and a concise verified/failed/incomplete/changed receipt; live 4/4 suite pass and 21/21 aggregator + 48/48 safe-entry regression. In five local comparisons, p50 **1358ms** bundled vs **2743ms** for six separate Maple CLI invocations. **This does not show that Maple beats a single direct shell script**, and is not a host/network benchmark. Continue using direct tools for simple tasks. Next practical acceptance: inspect and diagnose one user-approved real repository with reviewed tests, without adding arbitrary shell execution or widening `act`.

**DIAGNOSIS V2 CROSS-REPO FINDING (2026-11-01):** [FMS worktree/runner audit and one scoped unit test](evidence/MAPLE_DIAGNOSIS_V2_FMS_20261101.md) demonstrated the highest practical hazard: a shortcut folder can be a dirty *rescue* worktree while a newer clean Figma-fidelity worktree exists separately, and Vitest can be installed **workspace-local**. A focused unit suite passed **5/5 on rescue only**; an attempted newer-worktree suite was **tool-safety blocked / NOT RUN**. Maple `project_health` now states it verifies only four fixed Maple synthetic/mock suites, **never the full target project**. Prioritize exact target identity, package-aware runner discovery, and truthful BLOCKED/UNKNOWN receipts over generic agent frameworks. Next: scoped user-approved checkout diagnosis, no automatic cross-worktree edits.

**TARGET-AWARE DIAGNOSIS PILOT VERIFIED (2026-11-01):** [Exact FMS Git worktree identity + workspace-aware test preflight](evidence/MAPLE_TARGET_PREFLIGHT_FMS_20261101.md) now lives in the existing Maple safe entry. Scans only one fixed, registered FMS repository; identifies 22 registered checkout candidates; demands exact checkout, branch and full HEAD; verifies the selected Git common dir and workspace-local test runner. Wrong/stale target and extra command/path/approval are denied. **18/18 pure selection, 11/11 actual FMS preflight, 56/56 safe-entry PASS.** This never runs FMS tests or releases `act`; newer Figma tests remain **NOT RUN** due prior tool safety block. **Next:** authorized focused test on the exact selected worktree when the tool permits it; do not build a broad generic agent/runner.

**NEXT CROSS-CUTTING MILESTONE — reusable session/capability layer:** The earlier music-only plan is superseded by [Session and Capability Layer](SESSION_CAPABILITY_LAYER.md). Phase A creates a pure typed resolver shared by browser, Windows-window and media fixture snapshots, with zero actions; Phase B verifies real **read-only** adapter identities; Phase C is the existing P4 restricted-host/trusted-grant security gate; Phase D tests three separate user workflows only after that gate. Music is an acceptance scenario, not an app-specific Maple subsystem. This does **not** waive P4 release HOLD or authorize personal Firefox-tab control.

| Stage | Scope | Measurable exit | Status |
|---|---|---|---|
| **P0A — Reconcile** | Inspect repo/branch/Git/evidence; choose CLI boundary, write active architecture, security, contracts and gates | Old SDB tests preserved; docs consistent; `git diff --check` and links pass | **Completed, docs uncommitted** |
| **P0B — Read-only benchmark** | Compare SDB vs Microsoft WinApp CLI on isolated WPF/WinForms windows with bounded read-only commands | Record five samples, bytes, timing, coverage, role/duplicate behavior, secrets and exact version; recognize unequal output scopes | **Comparison COMPLETED with limits; cross-framework SDB M1-B still PARTIAL** |
| **P1 — Read-only facade and later authorization** | Bounded `inspect/find` CLI, fixed WinApp adapter, exact target identity and deny-all `act -DryRun`; future local approval/stop/verify | WPF P1 24/24, WinForms focused 10/10; non-dry-run `act` BLOCKED. **Grant backend, takeover and real action still NOT IMPLEMENTED** | **Read-only slice VERIFIED, authorization gate OPEN** |
| **P2 — One real native action** | One harmless UIA-pattern action via a proven adapter on disposable Windows fixture | User-approved; 20 trials with **zero wrong-target input** in controlled tests, fresh target recheck and observed postcondition, safe stop/unknown on faults | **Fixture pilot VERIFIED: 20/20 reversible trials, 40/40 independently observed postconditions. General action CLI still DISABLED.** [Evidence](evidence/P2A_WPF_TOGGLE_20261031.md) |
| **P3 — Browser** | Playwright-managed isolated browser, one bounded form workflow | DOM/accessibility locators, origin allowlist, retries only when idempotent, expected postcondition; existing Firefox tab NOT assumed | **LOCAL FIXTURE VERIFIED: 20/20 independent form trials, 400/400 checks; external origin/ambiguous/stale controls rejected. General browser adapter NOT BUILT.** [Evidence](evidence/P3_ISOLATED_BROWSER_20261031.md) |
| **P4 — Resilience** | Focus changes, dialogs, locked desktop, ambiguous elements, crash/timeouts, takeover and recovery | No unapproved mutation, trusted grants and verified real-app negative gates before release | **PARTIAL / REAL-APP RELEASE HOLD:** scoped fixture tests verified; locked/UAC, live takeover/DPI, third-party provider and remote transport still unverified. Read-only P5 feasibility is explicitly permitted; real P5 actions are not. [P4 disposition](evidence/P4_RELEASE_DISPOSITION_20261101.md) |
| **P5 — Conditional creative app studies** | Read-only official Photoshop UXP and CapCut integration feasibility first; only later one separately approved reversible Photoshop proof on duplicate | Research: official API/terms/version evidence; actions: exact host/version, trusted grant, duplicate and independent postcondition; no canvas coordinate automation or CapCut draft-file mutation | **READ-ONLY RESEARCH COMPLETE; ACTUAL APP PROOFS NOT RUN**. [Feasibility](evidence/P5_CREATIVE_FEASIBILITY_20261101.md) |
| **P6 — Bounded workflows + packaging** | Two measured workflows, task receipts, local CLI install/update/stop | 2 representative successful bounded workflows with no less reliability than baseline; measured tool calls/time; safe uninstall | Deferred |
| **Future — Android** | Reuse the protocol concepts to build a phone executor | Separate owner scope/transport/OS gate; does not delay Windows MVP | Deferred |

**P2 native fixture-action proof (2026-10-31):** only an owned disposable WPF checkbox (`SyntheticOption`) was toggled via signed WinApp CLI. [Measured evidence](evidence/P2A_WPF_TOGGLE_20261031.md): **20/20 reversible trials, 40/40 independent UIA postconditions**, 0 observed wrong-target actions; wrong-focus tests blocked before input. Production Maple `act` stays disabled. P3's isolated synthetic browser proof has also passed; **next active stage is P4 resilience**. Trusted grant/side-channel limitations remain open.

**P3 isolated browser proof (2026-10-31):** owned loopback-only form, Playwright 1.64.1 (subsequently pinned in `tools/browser`) + cached Chromium, isolated context, role-based locators, external-request blocking, ambiguous/stale control rejection and independent server state. [P3 evidence](evidence/P3_ISOLATED_BROWSER_20261031.md): **20/20 independent form trials, 400/400 checks**, no real website or personal Firefox session. This does not authorize arbitrary websites; P4 remains the active partial-release gate.

**P4 worker/restart safety extension (2026-10-31):** disposable local Node subprocesses, actual IPC disconnect, exclusive synthetic reservation, fresh-process recovery and replay rejection. **33/33 checks ×3**, all fixture directories cleaned. [P4 worker evidence](evidence/P4_WORKER_RESTART_REPLAY_20261031.md). This is not a trusted production broker or actual Windows side-effect recovery; P4 remains PARTIAL.

**P4 controlled real WPF provider stall (2026-10-31):** a synthetic cross-process AutomationPeer.Name request intentionally blocked, separate read-only probe terminated, fixture survived, fresh probe recovered. **13/13 checks ×2** after removing a startup-timing false positive. This does not verify third-party UIA crashes or production Maple observer behavior. [Provider evidence](evidence/P4_UIA_PROVIDER_STALL_20261031.md). P4 remains PARTIAL.

**P0B evidence:** Owner-approved official WinApp CLI v0.7.1 x64 portable ZIP installed under `%LOCALAPPDATA%\Maple\tools\winappcli\v0.7.1` without PATH/system change; signed Microsoft executable and release SHA-256 verified. [Five-trial read-only comparison](evidence/P0B_WINAPP_COMPARISON_20261031.md): WinApp recognizes two synthetic duplicate WinForms buttons that SDB misses and returns more verbose output. M1-B WPF fixture 10/10 in three runs, WinForms 8/10; both retained. **P1D offline broker model implemented (NO execution):** exact intent-binding, expiry, cancellation, stop, replay/one-use reservation and unknown-outcome state transitions. [P1D evidence](evidence/P1D_BROKER_BOUNDARY_20261031.md): 50/50 in each of three runs, including same-process four-runspace race. The model is test-only and never loaded by the CLI. For strong safety, unrestricted Desktop Commander operations cannot remain a parallel bypass. No installed broker/service or general-purpose UI input; the later P2 proof was approved and executed **only against its disposable fixture**. General app actions remain gated.

**P1C local review UX implemented, without authority:** optional Windows Forms `Prompt` displays exact plan information, Cancel, expiry and post-dialog target liveness; `Validate` remains read-only. [P1C evidence](evidence/P1C_LOCAL_REVIEW_20261031.md): rejection 7/7, WPF 30/30, focused WinForms 17/17, modal auto-expiry 18/18; all receipts `authorization=NOT_ISSUED` and `execution=NONE`. This is **not** a trusted grant issuer or human-presence proof. The separately approved **P2 synthetic checkbox** has since passed its fixture gate; the trusted-grant security boundary and actions on real applications remain **HOLD**.

**P1B planning slice (implemented, no authority):** pure local policy evaluator and `-Operation plan` on fresh, uniquely matched targets. [P1B evidence](evidence/P1B_PLAN_POLICY_20261031.md): 28/28 offline policy tests, WPF 27/27, focused WinForms 14/14, SDB regression 8/8. No model-supplied approval accepted. Owner approval issuer, stop/takeover observation, repeat-safe action dispatcher and postcondition verifier remain **HOLD**.

**P1 read-only result:** `scripts/maple-cli.ps1` implements strictly scoped, privacy-filtered `inspect/find` and a deny-all action dry-run. [P1 fixture evidence](evidence/P1_MAPLE_READONLY_20261031.md): WPF 24/24 PASS, focused WinForms 10/10 PASS. Full WinForms tests encountered foreground changes and did not pass; those were blocked rather than exposing other apps. **Next:** owner approval/grant model, stop/verification design and negative dry-run cases (no input yet). WinApp remains untested on real user apps.

**No false success:** Never mark screenshot, HTTP 200, CLI exit 0, pattern Invoke, or a stale cached target as verified task success. Require the actual postcondition. Tool-based work depends on an active supported ChatGPT conversation and connected Desktop Commander; future voice/Work sessions are not inferred from text success.

---

---

## DELIVERY_PLAN.md — replaced active prefix

# Maple delivery plan v4 — Windows computer-use through existing ChatGPT connection

**Current priority (2026-11-02):** Carry out [browser adapter B0–B7](BROWSER_ADAPTER_DECISION_AND_PLAN_20261102.md) *inside existing* P3/P4/P6; **do not create another overall roadmap**. B0 documentation and B1 read-only installed CLI/help inspection are complete; **B2.1 ten serial isolated CLI sessions passed 280/280** ([evidence](evidence/MAPLE_B21_SERIAL_SESSION_RELIABILITY_20261102.md)), including numeric tab-index reuse without a wrong-target action; but **immutable page/CDP identity**, browser restart, process orphan and external egress isolation remain **NOT VERIFIED**; B3 compares direct Playwright SDK to CLI, B4 independently tests task receipts and UNKNOWN/retry, optional B5 tests audio only with fresh scoped consent. B6 is the **existing mandatory R2/P4 independent host restriction and protected consent gate**, not a shortcut through a Playwright CLI allowlist. B7 real/sensitive workflows stay HOLD. A direct SDK workflow remains the fallback if CLI identity/correctness is weaker. **Only Git/code/tests actually verified may be reported as complete**; project status stays in [PROJECT_STATE](PROJECT_STATE.md).

**CURRENT PLAN (2026-10-31):** This replaces v3's stand-alone mobile/UI/LLM road map as the active execution sequence; the old v3 draft is preserved below as history. Canonical state: [PROJECT_STATE](PROJECT_STATE.md). The current Windows observer is read-only. **Do not install, run screen input, commit, or push without matching approval/safety checks.**

**Reuse-first review (2026-11-01):** preserve ChatGPT Web → Desktop Commander → Maple and use [existing open-source/native engines rather than another agent](OPEN_SOURCE_REUSE_DECISION_20261101.md). Retain installed WinApp CLI + pinned Playwright, run R1 read-only owned fixture proof before any further wrapper; do not add another model or general-purpose execution engine. R0 audit complete, P4 action HOLD unchanged.

**Integrated open-source evaluation sequence (2026-11-01):** Preserve the original P0–P6 order and overlay the existing reuse stages only: **R1A** verified real headless Playwright session identity (222/222) → **R1B** existing WinApp read-only WPF/WinForms fixture with ≥10 accurate scoped observations → **R1C** conditional Windows-MCP *narrow Firefox* read-only experiment (not broad snapshot; previous M0.5 broad snapshots took 13.4–20.1 s), then evaluate agent-browser/Playwright CLI if Playwright's current managed session/output fails measured needs → **R1D** conditional cold-vs-warm worker, compact/differential receipts and lease ideas from desk-mcp / desktop-touch-mcp, with fair baseline and stop rule. Follow with **R2/P4 security separation**, and only then **R3** real-app demonstrations. [Exact candidate matrix, installation risks and quantitative gates](OPEN_SOURCE_REUSE_DECISION_20261101.md); [historic Windows-MCP scope and timing limits](evidence/M05_DECISION.md). Each third-party dependency requires pinned-source/license/permission review; **do not install or activate background servers, open ports, browser plugins, credential helpers or UI input during research**.

**R1B native integration milestone (VERIFIED, 2026-11-01):** Reused installed signed WinApp 0.7.1 and the existing offscreen WPF fixture for **3×10 scoped reads / 90/90 shared resolver checks**. Only fixture-owned PID/HWND/process-start fields reached the read-only JS adapter; raw WinApp elements were not emitted. Existing production Maple foreground scope and `act` DENY ALL are unchanged. [Actual R1B evidence, limitations and reproduction](evidence/MAPLE_R1B_WINAPP_SESSION_20261101.md). Next R1C is **source-only Firefox/IAccessible2 gap research**, not a package install or real-app action. Cold/warm and differential-snapshot ideas are conditional measurements, not a new implementation phase.

**Source research milestone and R2 handoff (2026-11-01):** [R1C Firefox source review](evidence/MAPLE_R1C_FIREFOX_CAPABILITY_SOURCE_REVIEW_20261101.md) is complete, **no Windows-MCP adoption** for exact-tab identity without proof; Mozilla WebExtensions API is only a later permissioned possibility. [DeepSeek Harness critique and scoped improvements](evidence/DEEPSEEK_HARNESS_ARCHITECTURE_CRITIQUE_20261101.md) belong under existing **R2/P4** design: immutable deny, typed fixed tool surface, canonical sanitization, guarded grant per exact operation, replay/UNKNOWN and postcondition. **Do not copy Cordis/plugin/agent loop or claim its Windows sandbox secures Desktop Commander**. Continue with **R2/P4 security design read-only**, without enabling `act` or installing anything.

**R2-G2 actual host audit (2026-11-01):** [Connected tool-scope and ChatGPT permission evidence](evidence/R2_G2_REMOTE_TOOL_SCOPE_FEASIBILITY_20261101.md) verified **29 broad Desktop Commander Remote methods** in this chat, device config keys with command/directory guardrails but no method-level allowlist, and a ChatGPT app-specific **Remote Desktop Commander `Allow all actions`** permission overriding the default `Allow low-risk actions`. No settings changed. The current connection **fails host-enforced Maple general-action isolation**; an alternative supported restricted host remains unverified, not proven impossible. Do **not** replace the ChatGPT Web → Desktop Commander → Maple topology or invent a sandbox. Keep P4 `act` HOLD, pursue existing read-only/owned workflows and user-authorized Lane A direct operations with honest receipts; any permission change requires owner choice. The previously listed R1A–R1D sequence is historical proposal: R1A/R1B verified, R1C source-only complete, performance checks merged into R1.

**Approved adjustment (2026-11-01):** build [a reusable session and capability slice](SESSION_CAPABILITY_LAYER.md), not a dedicated music framework. This is an **additive read-only milestone**, sequenced as pure contract → real owned-fixture adapter read → restricted action-host P4 security decision → cross-app acceptance. No action permission is widened and the P4 release gate remains HOLD. Preserve the original P0–P6 plan and prior evidence.

## Outcome and invariants

The owner speaks/types in **ordinary ChatGPT Web or supported Voice**. ChatGPT selects actions using existing **Desktop Commander Remote** to invoke a **local Maple CLI**. Maple can inspect, find, dry-run, act, verify and stop with a small typed protocol, bounded output, exact window/session scope and local confirmation. No OpenAI API, Codex usage, in-app chatbot, independent ChatGPT message injection, hosted Maple relay or always-on brain. The user controls desktop activity and approvals.

The trust boundary belongs to the local Maple executor. Desktop Commander remains independently powerful: Maple does not sandbox Desktop Commander's terminal and other direct tools.

## Implementation slices and hard gates

**P0A Documentation reconciliation (now):** inspect actual code/Git state; retain M0/M0.5/M1-A evidence and incomplete M1-B status. Mark v3 archived rather than presenting two active priorities. Update architecture, requirements, security, protocol, gates, catalog and sole project state. No code changes and no install. Validate doc links and `git diff --check`.

**P0B Read-only parity proof:** first inspect `tests/fixtures/semantic-window.ps1` and test harness to avoid exposing the live user's private window. Test `observe-ui.ps1` against its disposable fixture (M1-B positive exact-scope, duplicate-name, redaction, unscoped-negative rejection). Record exact source commit, OS, HWND/PID/start, flags, fixture, output bytes, p50/p95 latency and pass/fail. **P0B runtime proof complete under explicit owner approval:** official Microsoft WinApp CLI v0.7.1 portable executable was verified by GitHub release SHA-256 and Microsoft Authenticode. Both tools performed five read-only inspections per WPF/WinForms fixture, with exact HWND and depth 3. WinApp recognized two WinForms synthetic buttons SDB missed and returned larger JSON; the two output scopes are **not privacy/coverage-equivalent**. Broad WPF text search returned 4 results (2 Text, 2 Button), so typed selectors and ambiguity blocking remain mandatory. See [P0B results](evidence/P0B_WINAPP_COMPARISON_20261031.md). No real UIA Invoke, synthetic click, screenshot, text entry or application edits were performed. Next develop a bounded sanitizer/dry-run layer before permitting actions; never forward raw upstream UI trees by default.

**P1 Authorization + non-input facade:** implement `inspect`, `find`, `act --dry-run`, `verify`, `stop` as a versioned bounded CLI. Each proposed action requires a scoped target window identity (HWND + PID + process start), fresh observation and unique descriptive selector, exact operation allowlist, timed owner grant, parameters and expected postcondition. Reject missing/expired grants, multiple matches, foreground changes, missing controls and UI-supplied instructions. `stop` prevents further actions; unknown in-flight effects remain UNKNOWN. **Dry-run cannot invoke native pattern actions or send mouse/keys.**

**P1 progress (2026-10-31):** the `inspect/find` WinApp v0.7.1 read-only facade, fixed target identity, safe role/field subset, bounded output and deny-all action dry-run are implemented. [Evidence](evidence/P1_MAPLE_READONLY_20261031.md): WPF 24/24 PASS and short WinForms 10/10 PASS; extended WinForms tests were interrupted by safe foreground mismatches. **P1 is NOT a completed action-authority gate:** exact owner approval/grant lifetime, disallowed real actions, explicit stop/takeover, process-tree timeout and postcondition verification still require design and acceptance tests. No UI mutation is allowed.

**P1B planning-only progress (2026-10-31):** the read-only CLI also implements `-Operation plan` with a UUID, typed action and expected outcome, age/identity/ambiguity checks and a short-lived proposal. The local evaluator never returns execution authority, rejects false model approvals and only simulates user takeover/stop/replay flags in offline tests. [P1B evidence](evidence/P1B_PLAN_POLICY_20261031.md): policy 28/28, WPF 27/27, focused WinForms 14/14. Still **NOT** a real authorization grant or human-confirmation mechanism.

**P1C review-only prototype (2026-10-31):** `scripts/maple-local-review.ps1` validates fresh exact-window plans and optionally displays a local review dialog with Cancel, expiry and window-liveness checks. This stage explicitly does **not** issue approval tokens or authorize actions; the dialog is vulnerable to same-account input automation because Desktop Commander has broad local capabilities. [Measured P1C evidence](evidence/P1C_LOCAL_REVIEW_20261031.md). Before P2 choose a trustworthy broker/user-presence boundary and test fresh post-consent target reinspection. Any new software/tool installation requires advance explanation and the owner's explicit permission.

**P1D offline broker boundary (2026-10-31):** test-only in-memory state machine and 50/50 × 3 successful runs, modeling binding to task/window/selector/action, one-time reservation, replay denial, cancellation/stop, and UNKNOWN after potential side effects. [P1D details](evidence/P1D_BROKER_BOUNDARY_20261031.md). No live grant issuer, IPC server, service, WinApp input command or process-level isolation implemented. Next decision: choose explicit threat model and constrain any broad parallel Desktop Commander action route before claiming enforcement. P2 real GUI input remains separately permissioned.

**P2 controlled fixture proof (2026-10-31):** Owner approved only a reversible synthetic WPF checkbox action. `scripts/test-maple-p2-fixture-toggle.ps1` performed 20/20 complete trials using WinApp UIA `toggle-on/toggle-off` on its own verified PID/HWND/start/checkbox; 40/40 states were independently observed via managed UIA. Focus mismatches were blocked before input, one-owned-window activation supported when explicitly requested, and no wrong-target action was observed. [P2 evidence](evidence/P2A_WPF_TOGGLE_20261031.md). Production `maple-cli.ps1` still denies `act`; no trusted human grant issuer, real-app action path or durable ledger was created. **Next main-roadmap stage is P3 managed-browser proof, not an expansion of P2.**

**P2 One permitted native UI action:** on a disposable fixture only, re-resolve the selector immediately before a single reversible UIA `Invoke` or `Toggle`. Prefer the tested upstream WinApp CLI action over reimplementing UIA, if it meets requirements. Verify the actual fixture state, not CLI success. Require 20 controlled trials, zero wrong-target input, and explicit stop on unexpected modal/focus. Check permissions and interactive desktop for mouse simulation; no UAC/secure desktop bypass.

**P3 browser proof COMPLETED on owned local fixture (2026-10-31):** `scripts/test-maple-p3-browser.cjs` uses Playwright 1.64.1 and existing cached Chromium to serve one private 127.0.0.1 loopback form, find a unique accessible textbox/button, fill one fixed synthetic draft, submit with a one-use request ID, and verify actual local server state. Origin/path, stale/ambiguous targets, untrusted page text and external resource requests are blocked/tested. **20 independent submissions, 400/400 checks passed**; no real websites or profiles. [P3 evidence](evidence/P3_ISOLATED_BROWSER_20261031.md). This is a disposable test runner, **not** a generalized browser adapter or an OS network sandbox. **Next main-roadmap phase is P4 resilience.** Existing personal Firefox tabs remain out of scope and must never be assumed attachable. No package installed in P3.

**P4 owned-worker and restart negative extension (2026-10-31):** test-owned Node child processes, actual parent-child IPC loss, exit/hang termination, exclusive reservation records, fresh-process replay rejection and UNKNOWN after a possibly completed synthetic effect. **33/33 checks ×3**, zero GUI/network actions, all test directories cleaned. This tests a future broker invariant only and is not a secure production ledger. [Evidence](evidence/P4_WORKER_RESTART_REPLAY_20261031.md). Real secure-desktop/UIA provider/DPI/live takeover and remote transport gates remain HOLD.

**P4 native negative extension (2026-10-31):** a non-activating disposable WPF fixture showed production SDB/Maple read-only observers reject a nonforeground target and stale closed PID/HWND, with 29/29 checks ×2 and zero Windows input. Simulated DPI/viewport/takeover/modal changes were checked as data, **not actually applied to Windows**. [Native evidence](evidence/P4_NATIVE_READONLY_20261031.md). Full P4 remains HOLD for disruptive secure-desktop, native focus takeover, provider crash and restart recovery.

**P4 Reliability (IN PROGRESS / PARTIAL):** [P4 synthetic negative evidence](evidence/P4_RESILIENCE_PROGRESS_20261031.md) shows 10 local-browser failure scenarios passing 30/30 checks ×3 runs, including explicit UNKNOWN after a persisted but unacknowledged POST with no retry. Native focus takeover, locked desktop/UAC, UIA-provider crash/restart, DPI/screenshot staleness, and durable recovery are **not complete**, and general actions remain DISABLED. The verified portability upgrade uses pinned Playwright 1.64.1 and three official portable utilities [with provenance](evidence/TOOLCHAIN_INSTALL_20261031.md). No general browser permissions were added.

**P5 Conditional applications:** prioritize Photoshop UXP script for one reversible operation on duplicated files, then inspect CapCut's accessible surface read-only; defer undocumented project editing, full creative agent, blind timeline clicks and screenshot-driven editing until separate measurable evidence and approval.

**P6 Workflow value:** prove two finite approved workflows with max steps/time and checkpoints, compare against direct Desktop Commander and upstream tools on reliability, payload bytes and tool round trips. Stop/pivot if Maple adds overhead without capability or safety benefit. A Windows CLI release should have explicit stop/uninstall and limited retained receipts.

## Output contract (proposal, not an API yet)

```json
{
  "schema": "maple.cli/0.1-draft",
  "command": "inspect",
  "taskId": "opaque-task-id",
  "status": "OK",
  "snapshotId": "ephemeral-snapshot-id",
  "target": { "pid": 0, "hwnd": 0, "processStartUtcTicks": 0 },
  "scope": { "source": "windows-uia", "truncated": false, "observedAtUtc": "ISO-8601" },
  "evidence": { "nodeCount": 0, "redacted": true },
  "error": null
}
```

All values above are placeholders; this contract is not implemented. Use semantic target descriptors and fresh window revalidation; `snapshotId`/SDB `nX` IDs are not action authority. Fail closed when uncertain. Action receipts use VERIFIED/HANDOFF/BLOCKED/UNSUPPORTED/FAILED/UNKNOWN/CANCELED; only a postcondition check may assert VERIFIED.

## Measurement and baseline

Track `exact commit, adapter version, app/fixture version, Windows build, node/depth/output byte budget, n trials, p50/p95 elapsedMs, zero unintended input, completeness, error distribution, explicit owner approvals`. Avoid comparing different tree scopes as if latency measurements were fair. No full-state database, live deltas, app-specific project parsers or screenshot-per-step capture in P0–P4.

---

---

## ARCHITECTURE.md — replaced active prefix

# Maple architecture v4 — ChatGPT Web computer-use capability layer

**2026-11-04 M0 speed evidence (provisional, not release):** On three matched, independently verified owned-localhost workflow pairs, direct in-process Playwright SDK cold/warm median was **550/82 ms** versus named Playwright CLI **13,642/10,651 ms**. The CLI adds separate process/tool round trips but retains a cross-call named session option. Prefer **SDK for bounded workflows** pending the five-run pilot and real ChatGPT/MCP latency; keep CLI as fallback and preserve all exact-tab and host-deny gates. Existing browser actions remain fixture-only. [Evidence](evidence/MAPLE_M0_BROWSER_SPEED_PILOT_20261104.md).

**2026-11-02 browser-controller decision (design, not release):** Prefer **already available Playwright CLI** for bounded cross-call agent-browser observations, retaining the **Playwright SDK** for deterministic owned-browser tests, exact page-object binding and independent postconditions. Both remain behind Maple's exact-session/target checks; the current `maple-managed-browser-reader.cjs` is read-only and no general CLI action adapter has been released. **Ten explicit owned-loopback CLI sessions passed 280/280 fixture checks**, with one independently observed server effect each, tab focus/index-reuse refusal and scoped cleanup; this is not a protected action host, immutable CDP binding or browser-restart proof. [B2.1 evidence](evidence/MAPLE_B21_SERIAL_SESSION_RELIABILITY_20261102.md). **Do not install a second browser, agent-browser, new MCP server or Chromium fork** without an evidence-based gap. Separate *task lifecycle*, *action acceptance*, *outcome evidence* and *side-effect certainty*; browser navigation alone does not mean playback or task completion. R2/P4 independent host/tool isolation **still fails on this Desktop Commander connection**, and general `act` remains DENY ALL. [Current browser adapter decision and phased gates](BROWSER_ADAPTER_DECISION_AND_PLAN_20261102.md) · [Canonical state](PROJECT_STATE.md).

**Active direction (2026-10-31):** User-approved Windows-first Maple. This section supersedes the historical v3 dual-device/API plan below. SDB's Windows read-only observer is preserved; Maple has a read-only scoped CLI and fixture-only Windows UIA and managed-browser test harnesses. **General desktop/browser action adapters, trusted grant issuer, app scripting and visual fallback are NOT IMPLEMENTED.** [PROJECT_STATE](PROJECT_STATE.md) is the only status source.

## Product boundary and deployment

ChatGPT **ordinary Web or supported Voice** owns conversation, interpretation, and the choice to call tools. Desktop Commander Remote is the *already-working* bridge from this chat to the Windows machine. Maple is a local, bounded computer-use CLI called by Desktop Commander's terminal/process tools. Maple is **not** a new chatbot, model host, OpenAI API client, Codex agent, web-browser session injection hack, persistent remote listener, or cloud service. ChatGPT is not guaranteed to autonomously run while no active supported conversation exists.

```text
User -> ChatGPT Web/Voice -> existing Desktop Commander Remote
     -> Maple local CLI (inspect/find/act/verify/stop)
     -> local policy (app/window/task/operation scope, approval, deadline)
     -> chosen adapter -> Windows app or managed browser
     -> adapter-specific postcondition check -> concise redacted JSON receipt
```

Desktop Commander already offers broad file/terminal/process access outside Maple. **Maple policies constrain Maple operations only**; do not present them as a security sandbox around the independent Desktop Commander tool. **R2/P4 design review (2026-11-01):** [explicit two-lane architecture, host restriction gates, operation state machine, and high-risk negative tests](R2_P4_TRUST_BOUNDARY_DESIGN.md). The current ChatGPT connection exposes 29 broad Desktop Commander methods; its official security documentation calls directory/command restrictions *guardrails, not an isolation sandbox*. Therefore current host isolation **fails**, and any narrower configuration is unverified. General `act` remains DENY ALL; a protected owner broker and separately constrained host would have to be demonstrated before claiming stronger action permissions. Keep low-risk, explicitly requested direct Desktop Commander operations separate and honestly labeled.

## Minimal local components

| Component | Responsibility | Initial implementation |
|---|---|---|
| CLI facade | Versioned command/JSON envelope; bounded read-only output and deadline | **P1 `scripts/maple-cli.ps1` `inspect/find` IMPLEMENTED on pinned WinApp v0.7.1**; no input or grant backend |
| SDB UIA observer | Scoped, privacy-minimized foreground UIA snapshot | **Existing** `scripts/observe-ui.ps1` (M1-B partial; no input) |
| Native Windows adapter | Exact-window find, typed Invoke/Toggle/Value actions | **WinApp CLI v0.7.1 portable installation verified; P0B read-only WPF/WinForms comparison complete.** No Maple action adapter yet; see [P0B results](evidence/P0B_WINAPP_COMPARISON_20261031.md). |
| Browser adapter | Managed isolated Playwright browser, locators, accessibility/DOM | **P3 synthetic local form proof VERIFIED (20/20; 400/400 checks)**; still NO generalized browser adapter or existing Firefox-tab access. [Evidence](evidence/P3_ISOLATED_BROWSER_20261031.md) |
| App-specific adapter | Document/layer APIs (e.g., Photoshop UXP) where available | Research only, future; CapCut desktop scripting NOT established |
| Visual fallback | Consented region image, scale/transform checks, cautious action | Future only after demonstrated structured-API gap |
| Local policy/receipt | Scope, approval, precondition, revalidation, stop, evidence | Design gate before first input; bounded minimal task journal later |

The adapter selection order is **native/app-supported API > trusted browser DOM > UIA pattern > explicitly authorized coordinates/vision**. Do not silently downgrade to a riskier adapter if the first choice fails. No generic unrestricted shell action enters Maple's proposed capability schema.

## Five external operations (logical design, not implemented)

1. `inspect`: target named foreground window/app, apply node/time/depth/byte/privacy limits, return `snapshotId`, observedAt, identity, source, coverage/truncation and bounded nodes. Existing SDB provides an early *read-only* subset.
2. `find`: search a **fresh snapshot** for a role/label/parent-context selector, return ambiguity and stable *descriptive* selectors when possible. A matched `nX` is snapshot-local, NOT a durable target or permission.
3. `act`: only after exact task/window grant, unique fresh target, precondition, side-effect classification, approval where required and single-adapter selection. Never authorize via page/UI text.
4. `verify`: observe the actual expected state using an appropriate source, distinguish `VERIFIED` from `HANDOFF`/`UNKNOWN`. Process exit 0, UIA invoke success, HTTP 200 and screenshots alone do not prove user goal completion.
5. `stop`: stop new steps, release any local input ownership and report in-flight uncertainty. No guarantee an already-completed external effect can be undone.

CLI shape and exact schema remain design proposals; implement one command at a time. Output avoids secrets, whole trees and arbitrary screenshots by default. A screenshot path in JSON is not a viewable image for ChatGPT unless the bridge separately transfers that actual image.

## Reusable session contract (additive read-only prototype, 2026-11-01)

The [cross-application session milestone](SESSION_CAPABILITY_LAYER.md) replaces a one-off music controller. `scripts/maple-session-core.cjs` is a **pure, contract-only** session resolver for synthetic Playwright-managed browser tabs, Windows UIA process/window identities and Windows GSMTC media identities. Exact provider/schema, fresh observation (at most 5 seconds), optional browser-origin binding and unique match are required. Ambiguous/stale/malformed/missing sessions fail closed. It never launches apps, uses a tab title/foreground HWND as a browser ID, grants actions or persists sessions. The existing `maple-safe-entry.cjs` advertises these as `contractOnly:true`, `liveDiscovery:false`, `actions:false`. The first `maple-managed-browser-reader.cjs` adapter reads only a caller-owned Playwright Browser and has passed mocked browser-object tests; it has **not** been integrated into an actual Chromium runtime. Other real adapters and protected host separation remain future work; the existing `media_status` count cannot supply a stable GSMTC identity.

## Identity and state model

Maintain (a) small persistent adapter capability/version notes; (b) ephemeral per-snapshot `snapshotId`, target process ID + HWND + process start time, foreground, timestamp, adapter, scope and truncation; (c) minimal task grant, cancellation and redacted receipt record. **Never cache UI targets as action authority.** Always re-identify before mutation. No cross-application live state database, automatic UI event streaming or complex delta reconciliation in P0–P3.

Browsers: isolated Playwright-managed Firefox/Chromium profiles are practical; standard Playwright does not attach directly to an arbitrary existing Firefox tab. Chrome/Edge may use documented extension attach with explicit permissions; Firefox existing-tab DOM may require a separate opted-in WebExtension. Native UIA can inspect Firefox chrome/exposed controls, not guarantee DOM semantics.

Windows: UIA supports incomplete/virtualized providers; UI controls may be ambiguous, stale, inaccessible or moving. Pixel coordinates additionally depend on DPI, zoom, scroll, monitor transform, focus and overlays. Protected/elevated desktops cannot be bypassed. ChatGPT's Voice/plugin availability and user approvals must be separately tested, not inferred from text-mode tool success.

## P3 pinned browser tooling and P4 negative tests (2026-10-31)

Approved official portable `rg/fd/jq` binaries live in versioned user-local directories; the per-session helper does not alter global PATH. Maple's P3 browser test now uses a locked private Playwright `1.64.1` dev dependency under `tools/browser`, preserving its isolated test-only origin. [Install provenance](evidence/TOOLCHAIN_INSTALL_20261031.md). The P4 fixture exercises 10 browser failure conditions and uncertain post-submit outcomes, but **does not yet complete the native Windows/transport resilience gates**. [P4 partial evidence](evidence/P4_RESILIENCE_PROGRESS_20261031.md).

## P1D broker boundary (reference model only, 2026-10-31)

The only implementation here is a **test-only state model** in `tests/broker-state-model.ps1` and its test runner. It is **not imported into the production Maple CLI**; the current `act` command still denies all execution. The model covers exact action binding, single-use reservation, expiry, stop/cancel and UNKNOWN-on-uncertain-effect with an in-process mutex. There is no durable ledger, local grant issuer, Windows service, IPC endpoint, real verifier or input dispatcher. [P1D findings](evidence/P1D_BROKER_BOUNDARY_20261031.md).

**Recommended migration path:** (1) prove one reversible fixture action with independently revalidated foreground UI under separate permission; (2) make ChatGPT's action-facing tool surface capability-limited rather than leaving unrestricted Desktop Commander as an equivalent action path; (3) investigate an independent broker identity/Windows Hello consent only if stronger threat resistance is required. A Session-0 service is not an automatic GUI automation solution, and a named-pipe DACL does not distinguish trusted from malicious same-account clients.

## Release principle

**P0B result:** SDB and Microsoft WinApp CLI were compared read-only on the same disposable WPF/WinForms windows for five successful inspections per adapter/fixture. WinApp returned meaningful WinForms Button elements that SDB missed and was faster in this small unequal-coverage sample, but its JSON was larger and must be filtered before ChatGPT sees it. [Measured evidence](evidence/P0B_WINAPP_COMPARISON_20261031.md). No tool was authorized for real input. Any initial GUI mutation remains gated by a new P1 non-mutating grant/dry-run phase, exact target, separate owner approval and postcondition. Browser and creative-app workflows remain conditional. See [DELIVERY_PLAN](DELIVERY_PLAN.md), [ROADMAP](ROADMAP.md), [SECURITY](SECURITY.md) and [RELEASE_GATES](RELEASE_GATES.md).

---

---

## PRODUCT_REQUIREMENTS.md — replaced active prefix

# Maple product requirements v4 — computer-use tools inside ChatGPT

## Maple MVP v1 — owner scope revision (2026-11-04)

**Owner intent:** All six capabilities belong to MVP: (1) supported browser navigation/click/fill; (2) Windows UIA actions; (3) music playback with evidence; (4) targeted screenshot understanding; (5) Android voice-initiated commands on Windows; (6) enforced task-scoped permissions. **Speed is a release requirement.** This supersedes the historical Windows-only MVP exclusion of Android, but does not authorize a separate Android app or AI service.

**Critical revisions:**
- Six capabilities are six **thin independently accepted journeys**, not universal automation of every app/site. Ship limited previews separately; MVP completion requires all six.
- **Host-permission enforcement blocks general release.** The connected Desktop Commander Power Mode has broad shell/filesystem privileges and can bypass Maple-only policy. An owned fixture can be run via the existing bridge, but do not claim independent enforcement until a constrained tool lane and host-deny tests pass. An OS principal may be needed; CLI flags alone are not a security sandbox.
- **Android voice feasibility is a gate:** First establish that mobile ChatGPT Voice can invoke the connected Maple plugin and return a result. A launcher shortcut cannot grant tool access. If unsupported, document a separate entry-point product decision; do not silently implement another chatbot, generic Android AccessibilityService or continuous microphone.
- **Visual fallback, not screen streaming:** Prefer browser DOM/accessibility and Windows UIA. Screenshots require exact window/region, bounded size, sensitive-data controls and **actual image transfer to ChatGPT**, not a file path masquerading as visual understanding.
- **Music verification:** correct media identity, actual player state and progression are necessary for verified playback; physical audibility may remain NOT_VERIFIED.
- **Unknown side effects:** output VERIFIED, PARTIAL, BLOCKED, FAILED, UNKNOWN or NOT_VERIFIED with independent evidence. After an uncertain action, reconcile state before retry; no silent downgrade to coordinate clicks.

**Five acceptance journeys:** (A) Controlled browser page: navigate, fill, click, verify exactly one server effect. (B) Supported Windows fixture: approve one exact-target toggle and independently observe state. (C) Supported media player: start, pause, resume and verify correct track/video progression. (D) Selected app window: capture a permitted screenshot region, transfer the actual image, report bounded understanding. (E) Android voice: speak one bounded Windows-status request and receive a verified response in the phone ChatGPT session. Permission denial, stale target, ambiguity and interruption are negative gates for relevant journeys.

**Provisional speed targets:** Report cold startup, warm action, independent verification, tunnel transport and user-perceived ChatGPT/voice duration separately. Local p50/p95 targets: Windows UI inspection <1.5s/<3s; warm browser action+verification <2.5s/<6s; cold browser first action <8s/<15s; targeted screenshot capture+transfer <2s/<5s; local command <2s/<5s. These are **targets, not observed promises**; do not compare the prior full B2.1 session p50 43.7s to single-step targets. Use at least five matched pilot samples per engine and at least ten independent-session trials for release; report failures, p50/p95, start overhead, bytes and full perceived latency. Never meet a budget by removing verification.

**MVP performance workstream (M0, 2026-11-04):** Minimize **user-perceived end-to-end latency**, not only the local adapter's milliseconds. Previous live Maple source reads averaged around **6s median at the remote tool layer (n=4)**, while warm local reads were **~1.8ms median**. [Transport baseline and measurement limits](evidence/MAPLE_M0_TOOL_LATENCY_20261104.md). Treat tool-call count, MCP/control-plane overhead, cold/warm engine times, bytes, verified outcome and user-perceived ChatGPT/Voice time as separate dimensions. Reuse existing batched reads and one-call scoped project diagnostics for safe read-only work; use one *authorized* finite local SDK workflow for bounded UI tasks, with independent postcondition after each permitted effect. Do not build generic shell macros or auto-retry uncertain writes to improve benchmark numbers. **Aspirational** simple warm tool p50 under 2s, subject to upstream floor; do not claim it until measured. First acceptance is a **five-pair matched separate-versus-batched read test**, verified output parity and fewer round trips, with honest p50/p95/error data. This is part of M0 and applies to all six MVP jobs, not a seventh product feature.

**Minimal architecture:** ChatGPT Web/Voice where available → existing Maple Secure MCP Tunnel → scoped capability router reusing Playwright, WinApp UIA and OS media API → observation or explicitly approved action → independent postcondition → compact receipt. No new browser, LLM, agent framework, daemon or dashboard unless a measured gap justifies it. [Canonical status](PROJECT_STATE.md), [roadmap](ROADMAP.md), [permission gate](R2_P4_TRUST_BOUNDARY_DESIGN.md).

**2026-11-02 acceptance clarification:** Maple's product promise is **verified task outcomes**, not merely launching an app, returning HTTP 200, receiving a UI toast or showing a browser page. Every bounded workflow must declare a target, exact observable postcondition, side-effect classification, safe stop policy and evidence source before action. Return `VERIFIED` only after checking the intended effect; otherwise distinguish `PARTIAL`, `BLOCKED`, `FAILED`, `UNKNOWN` or `NOT_VERIFIED` without hiding uncertainty. An exercise-music request requires exact-video and playback/audio evidence, not `Start-Process` success. Playwright CLI is the preferred **candidate**, with SDK verification and no personal Firefox attachment; [browser phased plan](BROWSER_ADAPTER_DECISION_AND_PLAN_20261102.md). This is a **new requirement and plan**, not an implemented universal task engine.

**CURRENT PRODUCT, 2026-10-31:** This supersedes the historical v3 independent dual-device app below. The user talks to **ordinary ChatGPT Web** (and supported Voice once verified); ChatGPT uses the **already-connected Desktop Commander Remote** to call bounded local Maple CLI tools on Windows. **No required independent Maple chat UI, OpenAI API, Codex, server or subscription.** The current SDB implementation is read-only, not an action-capable product.

**User jobs and acceptance:**
- Inspect a chosen Windows application's exposed UI tree through small privacy-limited JSON; know when it is incomplete or stale.
- Find a unique named control and inspect its supported actions without treating window/node IDs as durable authority.
- Approve and execute **one reversible** operation with exact app/window/task scope; verify the expected resulting UI state; stop on unexpected changes.
- Later operate an isolated browser test page using DOM/accessibility and app-supported scripting before visual click fallback.
- For Photoshop prefer official scripting on duplicate documents, CapCut only a read-only feasibility study until a proven safe route; no general "control anything" promise.
- Maintain only a small compatibility catalog, ephemeral UI snapshots and redacted action receipts; no whole-desktop/whole-project history by default.

**Non-goals until proven:** separate chatbot/voice app, API-powered reasoning, remote browser-injection, universal Firefox current-tab attachment, privileged/elevated UI control, keylogging, invisible unattended desktop actions, Android MVP, arbitrary shell through Maple, generic screen coordinate agents, proprietary app-file mutation.

**Critical product limitations:** ChatGPT's tool availability and Voice capability vary by session/account; Desktop Commander is independently more powerful than Maple's policy boundary. `VERIFIED` means a directly checked postcondition, not that a command was accepted. Read-only/proposed features must remain visibly distinguishable from implemented capabilities.

---

---

## RELEASE_GATES.md — replaced active prefix

# Maple release gates v4 — Windows-first ChatGPT tool extension

## Maple MVP v1 gates — speed-first supersession (2026-11-04)

This is an additive **acceptance plan**, not a declaration that any general UI action is already released. The six MVP goals are defined in [product requirements](PRODUCT_REQUIREMENTS.md) and ordered in [roadmap](ROADMAP.md); actual completion is tracked only in [PROJECT_STATE](PROJECT_STATE.md).

| Gate | Minimum evidence | Current |
|---|---|---|
| **M0 cache and lifecycle diagnosis** | Measure cache vs fresh local file read; do not cache mutable source unless real bottleneck warrants it. Redacted, local-only MCP initialization/rejection snapshot; fail closed for bad origin/runtime; no live profile change. | **PARTIAL VERIFIED:** warmed file read 0.0461ms vs metadata-validated cached 0.0173ms, so global source caching rejected. `maple-mcp-lifecycle-snapshot.cjs` and the new bounded watcher **20/20 focused checks PASS**; a 45-second live timeline captured the failed read-only request during a same-child initialization-state reset and 409 increment. The precise upstream request-order cause and user-visible speedup remain UNVERIFIED. [Evidence](evidence/MAPLE_M0_TOOL_LATENCY_20261104.md). |
| **M0 cross-cutting transport speed** | Benchmark *same* read-only two/three-step task separately vs task-scoped batched Maple calls (minimum 5 paired runs), report remote-tool wall, local execution, payload bytes, counts, p50/p95 and errors; same observed outputs, no hidden side effects. Later measure full ChatGPT/Android Voice perceived time. | **BASELINE / RELIABILITY BLOCKED**: prior 40-line Maple reads p50 ~5.97s (n=4), local reads ~1.8ms warm; one 2-file batch 5.58s, one 3-file batch 9.98s. Two paired pilots were invalid because 2/4 separate calls hit initialization 409 while both batch calls succeeded. Do not claim a speedup; require redacted handshake diagnosis then >=5 matched successful pairs. No live transport flags changed. [Evidence](evidence/MAPLE_M0_TOOL_LATENCY_20261104.md). |
| **M0 browser performance** | Same owned localhost fixture and independently observed effect for Playwright SDK vs CLI. At least five matched pilots, cold and warm separated; p50/p95 and failures. | **EXPLORATORY 3 matched pairs PASS**, SDK cold/warm median 550/82ms; CLI 13,642/10,651ms; 5-trial pilot and full user-perceived latency UNRUN. [Evidence](evidence/MAPLE_M0_BROWSER_SPEED_PILOT_20261104.md). |
| **M0 Android compatibility** | One real Android ChatGPT Voice interaction invoking the Maple tool and receiving a result; if unavailable, record BLOCKED and a specific product entry-point decision. | UNKNOWN — no live Android test here |
| **M1 parallel restricted connection** | Distinct new ChatGPT-workspace-linked tunnel (not the Power/Safe shared ID), native Maple MCP runtime healthy beside untouched Power, plugin explicitly connected, and the restricted action context independently denies unrestricted shell/file alternatives. | **STAGED LOCALLY / ACCOUNT BLOCKED:** existing Safe and Power profiles share the same remote ID. Dedicated Platform tunnel not created; no established admin Manage credential. Guarded `maple-restricted-bootstrap.ps1` preflight and negative tests **8/8 PASS**, Power unchanged. Real Connect/plugin/host-deny **UNRUN**. [Runbook](MAPLE_EVERYDAY.md), [evidence](evidence/R2_G2_REMOTE_TOOL_SCOPE_FEASIBILITY_20261101.md). |
| **M1 host-restricted permission** | Owner-scoped action, privilege/session/expiry enforcement, equivalent broad-host action DENIED by actual host configuration, loss-of-ACK/UNKNOWN/no-retry and exact target revalidation tests. | **PARTIAL OFFLINE / HOST FAIL:** native `tools/maple-mcp` stdio candidate advertises five narrowly scoped tools (three read-only observations/status plus synthetic image and browser fixture) and **20/20 combined tests PASS**. An asynchronous single-flight synthetic browser executor now denies concurrent operations, classifies uncertain outcomes UNKNOWN, and preserves forged consent/shell-denial tests. However the real chat exposes 25 Maple and 29 Remote Desktop Commander methods with shell/edit bypasses; both plugin-specific overrides remain **Allow all actions**. No actual host deny, consent broker, or owner-scoped action release. [Live G2 evidence](evidence/R2_G2_REMOTE_TOOL_SCOPE_FEASIBILITY_20261101.md). |
| **M2 browser + screenshot** | Zero wrong-target effects in owned negative tests; successful owned click/fill/form effect, verification; scoped screenshot actually delivered to ChatGPT and reviewed for privacy. | **PARTIAL — ONE-CALL SDK FIXTURE VERIFIED:** real ChatGPT→Maple invocation completed owned form/fill/review/one POST/independent state check, 1.46s local / 9.70s remote tool wall; **23/23 focused tests PASS** incl. duplicate/stale target refusal, scoped cleanup. Synthetic fixture screenshot capture + actual image transfer is VERIFIED (one call, 480x300; separate native stdio ImageContent test 14/14 PASS). Real Windows screenshots, general website authorization and host isolation remain UNVERIFIED. [Evidence](evidence/MAPLE_M0_SINGLE_CALL_SDK_FIXTURE_20261104.md). |
| **M3 Windows UI** | WinApp exact HWND/PID identity, approval, 20 reversible fixture trials, 0 wrong-target actions, independent postcondition. | Prior reversible fixture PASS; general action HOLD |
| **M4 supported media** | Correct player/video ID, observable playback progression and pause/resume state. Mark physical audibility UNKNOWN without device evidence. | NOT VERIFIED |
| **M5 Android → Windows voice** | Mobile voice tool call, authorized Windows status action, returned verified receipt, disconnection/permission negative case; no new app assumed. | UNKNOWN |

**M2 native connector fixture gate (2026-11-04):** **PASS for local synthetic browser integration only**: five-tool Maple MCP stdio server exposes a fixed `maple_browser_fixture`; independent local client received a VERIFIED receipt for exactly one synthetic state change and denied forged approval/shell methods; combined suites **20/20 pass**. A three-call local stdio check returned status AVAILABLE, a second fixture BLOCKED, and the first fixture VERIFIED (response IDs 2,3,1), proving the fixture no longer blocks status dispatch. **NOT a real-app permission gate**: host bypass, owner consent, durable replay/UNKNOWN journal, verified child-tree cancellation, actual ChatGPT plugin cutover, and recovery/latency acceptance remain open. [Proof](evidence/MAPLE_NATIVE_MCP_BROWSER_FIXTURE_20261104.md).

**Speed gate:** Initial local targets in product requirements are budgets, not assurances. Cold/warm process/browser launch, tool transport and model/voice latency must be separate. Do not reduce target checks, persist user browser credentials, add a daemon, or rely on opaque success signals to satisfy benchmarks. Root cause or blocked evidence must be reported.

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

---

## TEST_PLAN.md — replaced active prefix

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



---

# Additional archived legacy proposals (v3 and earlier; non-authoritative)



## Original ROADMAP.md legacy history

## Archived history — legacy proposals (non-authoritative)

# Historical proposal: Maple roadmap v3 — dual-device independent assistant (superseded)



**Updated:** 2026-10-31 | **Status:** accepted product direction, implementation phases proposed; no Maple application code implemented.
**Current state:** [PROJECT_STATE](PROJECT_STATE.md). **Detailed gates:** [DELIVERY_PLAN](DELIVERY_PLAN.md), [RELEASE_GATES](RELEASE_GATES.md). **Architecture:** [ARCHITECTURE](ARCHITECTURE.md).

This supersedes the **Windows-first SDB M0–M8 plan for future development only**. Do not erase or relabel completed SDB work. M0 and M0.5 completed historically; M1-A verified; M1-B partial on branch `feat/m1b-semantic-identity-20261030`; M1-C/M2+ incomplete. See [evidence](evidence/M1B_PROGRESS.md). Existing SDB security gates still apply whenever UI automation is later enabled.

| Phase | Deliverable | Demonstrable gate | Status |
|---|---|---|---|
| **P0 — Reconcile/feasibility** | Canonical Maple docs, security boundaries, open-source license/reuse register, toolchain check; no code | Evidence recorded; dependency choices are PROPOSED; no assumption that hosted MCP is available to Maple | **Docs drafted; pending review** |
| **P1 — Two-device first slice** | Android native app-launch + dialer handoff, Windows native RAM status, typed contract, provisional secure phone->Windows request | Android local action AND secured Android->Windows memory read on same Wi-Fi; invalid grants rejected | Planned |
| **P2 — Bidirectional remote** | Windows->Android permitted **foreground** native request, revocation/reconnect; separate mobile-data cross-network test | Foreground Android success or HANDOFF/BLOCKED; background notification/tap behavior explicitly tested; actual cross-network evidence reported separately | Planned |
| **P3 — Personal MVP UX** | Maple UI on both, text + push-to-talk, optional OpenAI API reasoning with budget, visible status/approvals/cancel/log, reversible install | The user does not open ChatGPT; full test matrix passes; offline and crash recovery honest | Planned |
| **P4 — Scoped agentic actions** | Typed bounded multi-step runner + Windows browser/UIA and optional Android AccessibilityService adapters | Approved fresh target actions, independent permission tests, UNKNOWN/recovery, supported-app matrix | Deferred until proven need |
| **P5 — Hardening/open-source prep** | Update/rollback, lifecycle watchdog, install/uninstall, privacy audit, dependency/license notices, release quality | Real device OS-version acceptance, security review, provenance; decide publication license | Deferred |
| **P6 — Optional integrations** | User-controlled relay/cloud, wake word, Shizuku, complex phone/UI automation | Separate feasibility + explicit approval; no MVP dependency | Deferred |

## Required first acceptance journeys

1. **Android local launch:** Maple opens explicitly chosen installed app (e.g. Maps/YouTube); report verified foreground/package where OS allows, otherwise HANDOFF or UNKNOWN. Do not claim arbitrary app internals work.
2. **Prepare call:** user selects/contact-picker resolves recipient with consent -> open Android ACTION_DIAL with intended number -> HANDOFF, not connected call. No silent ACTION_CALL.
3. **Android -> Windows RAM:** a paired phone requests `windows.system.memory.read`, Windows returns minimally scoped data and verifies actual measurement source/units. Same-WiFi authenticated proof first.
4. **Windows -> Android:** user requests a permitted phone status or app launch; target may issue notification for user tap if in background; reports HANDOFF/BLOCKED/VERIFIED accurately.
5. **Cross-network:** mobile-data phone and laptop on distinct network, separately prove authenticated request, revocation, receipt, disconnection recovery; **not** declared passed from Wi-Fi testing.

## Mandatory negative gates

Wrong/unpaired device, expired/revoked grants, tampered arguments, replay/duplicate task, lost connection before/after dispatch, device locked, Android background restriction, foreground changed, missing app, user denies confirmation, cancellation, executor crash, LLM prompt injection, UIA/Accessibility unavailable. Side effects with UNKNOWN outcome are reconciled, never blindly repeated.

## Stop or pivot rules

- No independent hosted MCP client access -> **not a Maple MVP blocker**. Keep hosted remote as optional vendor-gated integration, use native Windows typed actions or MIT local MCP privately. Clarify vendor restriction on substantially similar competing products before public distribution.
- No reliable secure transport by P1 -> keep Android-local actions working, defer remote execution rather than expose unsafe open port.
- No postcondition -> HANDOFF or UNKNOWN rather than VERIFIED.
- No value from general UI automation -> keep native-capability MVP and defer expensive visual/agentic layers.
- Host quotas or API model cost exceeds owner-set budget -> default to deterministic commands or require explicit consent.
- Android launch from background blocked -> use notification/user initiation, never bypass OS controls.

## Phase discipline

Before any code phase, inspect actual branch/HEAD/status/docs and compare existing SDB work. Preserve unrelated changes; do not auto-merge the partial M1-B branch. Tests and records must distinguish static, synthetic, on-device, same-WiFi and genuine mobile-data execution. Every meaningful milestone updates **only** [PROJECT_STATE](PROJECT_STATE.md) for project progress; architecture/decisions remain separate technical records.


## Original DELIVERY_PLAN.md legacy history

## Archived history — legacy delivery experiments (non-authoritative)

# Historical proposal: Maple delivery plan v3 — two-device stand-alone assistant (superseded)



**Reconciled:** 2026-10-31. **Status:** planning; no new Maple agent code. This is the **canonical future delivery plan**. The previous SDB v2 M0–M8 roadmap is historical context referenced through [DECISIONS](DECISIONS.md) ADR-008–015 and [SDB evidence](evidence/M1B_PROGRESS.md), not an active competing plan.

## 1. User outcome

One personal-first Maple UI per platform. Commands originate from Android or Windows and target either device: type or push-to-talk -> understand -> choose device -> check capability/permission -> execute via native tool or existing adapter -> **verify observed postcondition** -> show receipt. No manual ChatGPT window or multi-app orchestration per task. Sideload-first, optionally open-source later; no Google Play dependency for v1.

Successful outcomes include Android installed-app launch, user-confirmed dialer preparation, non-sensitive Windows system status from Android, and Windows-to-Android permitted actions. UI automation and multi-step agentic control are progressively enhanced, not prerequisites. Always limit autonomous tasks by time, steps and granted capabilities.

## 2. Evidence and architecture constraints

- Repo inspected: PowerShell Windows UIA observation scripts and evidence; M1-B partial on an unmerged branch. No Android app, Maple coordinator, network auth or action implementation.
- ChatGPT product's connected Desktop Commander Remote agent is online from this chat. Neither a transferable ChatGPT session nor Maple's independent hosted MCP OAuth handshake has been proven.
- Vendor docs: hosted Remote MCP is proprietary OAuth Streamable HTTP; local DesktopCommanderMCP is MIT. The public website mentions custom MCP clients, but independent integration, grant scope and legal/distribution details require proof.
- OpenAI API is billed independently from ChatGPT subscriptions. Keep API secrets out of distributed Android clients. Deterministic local intents and status reads should not consume model tokens.
- Android native Intents/APIs are preferred. AccessibilityService can enable supported UI actions but is privacy-sensitive, user-enabled and UI-provider dependent; Shizuku and root/ADB are excluded from MVP.

## 3. Decisions and alternatives

| Question | Baseline choice | Reconsider when |
|---|---|---|
| Runtime | Task coordinator where command begins, executor/policy on target; no mandatory single cloud brain | Offline background/cloud tasks become primary |
| Windows execution | Native typed ops first, evaluate existing local Desktop Commander MCP adapter, preserve SDB UIA observer | Hosted MCP independently supports narrow compatible grants |
| Hosted transport | Read-only standalone MCP auth/terms proof before making it a dependency | Successful authorized end-to-end test with scoped permissions |
| Connectivity | Same-WiFi private secure channel in development, transport abstraction; no public inbound port | Cross-network requirement and privacy/security tradeoff proven |
| Android | Kotlin app + native app launch / dialer / approved status | Real supported task requires accessibility |
| Storage | Minimal device-local task/receipt store; no multi-tenant backend | Multi-device persistence cannot be achieved by device reconciliation |
| Distribution | Personal sideload, consent-aware local helper lifecycle | Publishing externally, Play policies, updater requirements |

Reject for MVP: forking hosted proprietary server; assuming Android sign-in is the network channel; exposing arbitrary shell; Shizuku requirement; persistent cloud agent; wake word; universal UI completion promises.

## 4. Build sequence and release gates

### P0 — Reconcile architecture (docs and read-only feasibility)

Maintain this plan, [ARCHITECTURE](ARCHITECTURE.md), [ROADMAP](ROADMAP.md), [PROTOCOL](PROTOCOL.md), [SECURITY](SECURITY.md), [PRODUCT_REQUIREMENTS](PRODUCT_REQUIREMENTS.md), [DECISIONS](DECISIONS.md), [PROJECT_STATE](PROJECT_STATE.md). Record exact SDB baseline and existing M1-B risk. Treat independent hosted MCP OAuth/terms as an optional read-only compatibility investigation, **not** P1's blocking dependency. Inspect vendor terms (including restrictions concerning substantially similar competing products) before choosing it for a public or distributed assistant. Prefer native Windows status read first, with MIT local Desktop Commander MCP privately behind the Windows Maple capability adapter only when needed. Never expose raw shell/file MCP functions to remote phone or an untrusted model.

**Exit:** written source/contract/licensing comparison; one clearly bounded proof task chosen. Hosted tool integration remains UNKNOWN until independently exercised.

### P1 — First real vertical slice on **both** devices

Define typed commands and result receipt. Android local launches a chosen installed app and opens ACTION_DIAL for a user-selected number (not direct call). Windows returns safe RAM-status details through a typed adapter. Pair devices in development and use an encrypted, authenticated same-WiFi route to request Windows status from Android. Target device rejects unauthorized/replayed commands.

**Exit:** Android-local action AND Android->Windows action both demonstrated, under real OS permissions and postconditions. Tests for wrong device, stale token, missing application, unexpected state and duplicate task.

### P2 — Bidirectional and cross-network proof

From Windows request a permitted Android app launch/status. Android may need visible foreground activity or notification tap; do not silently launch background activities when OS forbids it. Add revocation, expiry, task reconciliation and device offline status. Test a cross-network case specifically with mobile-data phone and laptop elsewhere. Choose hosted MCP only if independent client path and narrow-security design pass, else local MCP + controlled authenticated route.

**Exit:** separate same-WiFi and actual cross-network results, including denial and disconnection handling; no false success.

### P3 — One-assistant usable MVP

One UI per platform with keyboard text, visible push-to-talk, target-device status, progress, scoped approvals, stop/cancel and readable redacted task log. Prefer device-supported local speech recognition; fallback to text or explicitly approved API transcription. Use supported OpenAI model API only for commands requiring reasoning; set cost ceilings and model allowlists. Device enrollment, update/restart behavior, manual disable and reversible uninstall included.

**Exit:** no ChatGPT UI needed for operation; both source/target directions and offline behavior demonstrated; sensitive operations require local confirmation.

### P4+ — Add capabilities only after proof

P4 narrowly scoped bounded inspect/decide/act/verify workflows, browser/UIA and opt-in AccessibilityService. P5 real-device regression, packaging, source/license review, rollback. P6 optional Shizuku, wake word, self-hosted relay/cloud tasks. Do not treat any of these as MVP blockers.

## 5. Task semantics, consent and restart/recovery

- User request -> `RECEIVED` -> target `AUTHORIZED` or `NEEDS_APPROVAL` -> `RUNNING` -> `VERIFYING` -> terminal `VERIFIED|HANDOFF|BLOCKED|UNSUPPORTED|FAILED|UNKNOWN|CANCELED|EXPIRED`.
- The executor persists task/action-id and idempotency record **before** side effects when feasible. A retry after transport loss must first query task status; no automatic retries for dialing/sending/purchases/deletion/other uncertain effects.
- Confirmation binds action ID, target device, parameters, side-effect class and expiry. Target checks own OS grants; Google account credentials alone authorize nothing.
- Cancellation prevents future steps and attempts to interrupt safe in-flight operations; it cannot undo already committed external effects. User takeover or unexpected UI aborts a batch.
- Android background launch can be BLOCKED or require user notification. Locked/elevated Windows UI targets unsupported; native non-sensitive status reads may remain possible where allowed.
- An app launch can often only be verified as OS handoff unless exact foreground target can be observed. Opening dialer is HANDOFF; never claim call connected.
- Audit includes ID, action class, target, times, transitions and redacted evidence; no raw tokens, full UI text, contact lists or prompts by default. Provide retention and deletion controls.

## 6. Minimum test matrix (no assertions without runtime evidence)

| Scenario | Android local | Android -> Windows | Windows -> Android | Cross-network |
|---|---|---|---|---|
| Valid explicit capability + verified/handoff result | P1 | P1 | P2 | P2 |
| Unpaired, expired, revoked or altered request | P1 | P1 | P2 | P2 |
| Duplicate action/reconnect after uncertain result | P1 | P1 | P2 | P2 |
| Target offline / permission denied / missing app | P1 | P1 | P2 | P2 |
| User confirmation denied / cancellation | P1 | P1 | P2 | P2 |
| Foreground switch, Android background restriction | P1 | P1 (Windows) | P2 | P2 |
| Restart/crash/partial execution recovery | P3 | P3 | P3 | P3 |

Observe actual target output and application lifecycle, not just a successful HTTP call. Track end-to-end duration, tool calls, model tokens, user confirmations, false success count and failure classes.

## 7. Risks, cost and stop conditions

- **P0 security:** remote shell or file exposure, unpaired/compromised device, account hijack, lost/replayed approval, UI prompt injection. Mitigate by capability gates, per-device keys and expiry/revocation; hosted MCP broad permissions cannot be treated as sufficient app sandboxing.
- **P1 reliability:** Android background/permission boundaries, partial Windows UIA M1-B, lost transport and duplicate side effects. Recover through notification/tap, explicit unsupported/UNKNOWN and task reconciliation.
- **P1 vendor:** hosted MCP client terms, proprietary backend, service uptime/quotas. Provide a replaceable transport and locally managed MIT fallback.
- **P2 cost/privacy:** possible hosted free tier limits, optional OpenAI model/transcription charges, data sent to third-party providers. Do not invent a committed monthly cost; consult provider prices when choosing a model/route.
- **P2 maintainability:** multi-process Windows startup, foreground user sessions, OS upgrades. Define ownership of installation/health/restart/rollback.

If standalone hosted MCP cannot be safely or contractually accessed, stop that integration path rather than bypass OAuth or automate the consumer ChatGPT session. If a task cannot be verified, return UNKNOWN/HANDOFF. If native APIs satisfy the first journeys, do not add general UI automation merely to demonstrate agent sophistication.

## References

[PROJECT_STATE](PROJECT_STATE.md) is the only project-state file. [DECISIONS](DECISIONS.md) preserves SDB history and new ADRs. External references: https://github.com/desktop-commander/remote-desktop-commander ; https://github.com/wonderwhy-er/DesktopCommanderMCP ; https://desktopcommander.app/pricing/ ; https://developer.android.com/guide/components/intents-common ; https://developer.android.com/guide/components/activities/secure-bal ; https://developer.android.com/reference/android/accessibilityservice/AccessibilityService ; https://shizuku.rikka.app/guide/setup/ ; https://help.openai.com/en/articles/9039756-managing-billing-for-chatgpt-and-the-api-platform .

---

## P1 development handoff — dependency-informed, implementation-ready design (2026-10-31)

**Status:** plan only; code has NOT started. This is a refinement of existing P1/P2, not a parallel milestone. The initial native Android and Windows tasks are independent of hosted Desktop Commander and of any model API.

### Platform and dependency decisions

- Android: Kotlin + Jetpack Compose, a small app module, native Intents/APIs, `kotlinx.serialization`, and OkHttp only for P1B network work. Use Android Keystore, Android platform speech later, and tests on the owner's real phone. Study `android/nowinandroid`; do not fork its full architecture.
- Windows: Node.js/TypeScript (already present in user's Windows PATH), Zod runtime boundary validation, OS `os.totalmem()/os.freemem()` bytes and time, and a small per-user process; **no general shell-execute API**. Whether the future Windows UI uses Tauri/React or another shell is a P3 packaging decision; don't force Rust/Electron setup for P1.
- Maple phone-to-PC link: P1B explicit same-WiFi pair-and-request prototype using maintained TLS/network libraries and device-local secret storage. The pairing code alone must not be trusted without channel fingerprint/identity binding. The phone grants no host-wide authority. No cloud/Tailscale/vendor relay in the P1 critical path.
- MCP v2 TypeScript SDK and the MIT local Desktop Commander MCP are **conditional Windows adapters** when a later capability cannot be covered by a simpler native OS API. They are not required for RAM status read or the Android launch/dialer tasks.
- Do NOT bundle Mobilerun Portal (AGPL-3.0 after v0.7.18) or its adb/accessibility lifecycle. Maestro (Apache-2.0) is accepted for Android E2E tests after a working APK; phone OS and environment support must first be checked. SpeechRecognizer with text fallback precedes Vosk (Apache-2.0 code but individual acoustic models require license verification).

### P1A — Local execution proof (no network, no LLM)

1. Confirm Android test-device OS/API level, USB-debugging or manual sideload path, Gradle/Android Studio JDK compatibility and build signing strategy. No production privileges required.
2. Add a minimal Maple Android activity with text command entry and two explicitly supported commands: open *one chosen installed app* (package/intent allowlist), and prepare a phone dialer with ACTION_DIAL. If contact-name search is not permitted, ask for explicit number or invoke Android's consented picker.
3. Implement the same two operations as typed `capability + arguments` calls through a local Android executor. Define `HANDOFF` separately from OS-observed `VERIFIED`, with blocked/missing-app cases.
4. Create a Windows TypeScript typed RAM status handler using native OS data only: total and free memory in bytes, timestamp, metric source; do not call a free-form shell for system status.
5. Contract fixtures round-trip between TypeScript/Zod and Kotlin serialization; malformed/unknown capability or missing target is denied. Platform unit tests + actual Android launch/dialer + Windows RAM observations.

**P1A exit:** real Android app and dialer handoffs demonstrated, Windows metrics actually read, failed commands truthful, code build/tests recorded. Independent of ChatGPT, Desktop Commander Remote and the phone network.

### P1B — Secure local phone-to-Windows proof

1. Implement minimal Windows per-user target listener, bound only to an explicitly approved local interface; user-visible on/off/health. No public NAT rule, no unrestricted MCP/PowerShell endpoint.
2. Pair using explicit owner-confirmed short-lived QR/challenge bound to the Windows endpoint certificate/public key and device identity; Android Keystore and Windows protected storage hold credentials. Use standard TLS; review the complete handshake against local attacker/MITM before shipping. App registration/approval is separate from Google sign-in.
3. P1 requests only `windows.system.memory.read` from a paired phone; Windows checks permission scope, expiry, target/device identity, replay and task ID, then returns a bounded typed receipt. If device offline/permission missing, return BLOCKED/EXPIRED and do not queue surprise later execution.
4. Test legitimate path, attacker/unpaired phone, expired/revoked grant, duplicate action, tampering, permission denied, offline/reconnect and version mismatch. Verify LAN permission on Android 17 target SDK 37+; determine actual phone API level rather than assuming.
5. Security gate: no unrestricted file, process, UI, desktop control or shell tool remotely reachable. Do not mark cross-network success from this LAN test.

**P1B exit:** real Android -> Windows authenticated status read with target-side denial tests; minimal redacted task history and stop/revoke controls. No general workflow engine.

### P2/P3 explicit independence gates

- P2A: Windows -> Android with Maple foregrounded and OS-supported action only; background notification and cellular network are **separate** gates.
- P2B: phone mobile data + laptop separate network, using a selected replaceable secure transport (hosted vendor only if third-party terms/access pass; alternatively private networking/outbound relay). No public unauthenticated laptop listener.
- P3: actual single-UI experience and opt-in push-to-talk on both platforms; supported OpenAI model API for ambiguous reasoning only after safe credential/cost solution. Windows interactive UI automation remains a later adapter requiring logged-in interactive session.

### Acceptance checklist and development stop rules

- The user can open one Android app, prepare (not silently place) a call, and read actual Windows memory status from Android. Each yields observed evidence/HANDOFF and an accurate reason for failure.
- No task bypasses target grants; malformed arguments, replay, expired device tokens, revoked peer, unsupported packages, Android background restrictions and unexpected OS state are tested.
- Code and docs are reconciled against `docs/PROJECT_STATE.md` after each actual gate, including current branch/HEAD, tests, risks and next phase.
- Stop before irreversible actions, code merges, production connectivity, background service install, public port exposure, vendor OAuth credential changes or deployment without explicit approval.
- If the owner's machine lacks Android build tooling, **installation of the Android SDK/Studio is a separate approved preparation step**. Do not claim P1A can pass without a real device/build path.

### Current environment preflight (read-only, 2026-10-31)

Windows CLI probing found Node/npm available. `adb`, `gradle` and Android Studio were not found in PATH/default Android Studio and SDK locations, while the `java` path resolved through an Oracle Java8 compatibility path. This is a limited environment check (SDK might exist elsewhere), not an install or a device test. Global npm listing did not show the MIT local Desktop Commander package installed globally; this does not rule out an npx/local installation. The hosted remote agent is separately confirmed online in the ChatGPT connector.

**Next safe action before implementing P1A:** agree to Android build tooling setup and establish the real phone model/API level and USB/ADB or manual APK installation route. This does not require deciding about cloud relay or model billing.

**Reuse reference:** [ARCHITECTURE](ARCHITECTURE.md), section "Open-source reuse gate"; [PROTOCOL](PROTOCOL.md) for proposed contract; [SECURITY](SECURITY.md) and [RELEASE_GATES](RELEASE_GATES.md) for threats and evidence.


## Original ARCHITECTURE.md legacy history

## Archived history — legacy architecture proposals (non-authoritative)

# Historical proposal: Maple architecture v3 — dual-device independent assistant (superseded)



**Updated:** 2026-10-31 | **Status:** product direction approved by owner; architecture and transport choices are proposals, NOT implemented.
**Repository:** `SanamRai001/SemanticDesktopBridge`. **Current implementation:** SDB's Windows read-only observer; see [PROJECT_STATE](PROJECT_STATE.md) and [PROTOCOL](PROTOCOL.md). Historical Windows-first design is superseded as a *product plan*, not deleted as engineering evidence.

## Objective and hard boundary

Maple is a personal-first, sideload-first, open-source-first assistant. One visible Maple UI on Windows and Android; typed or push-to-talk requests can target the originating device or the paired other device. The user should not need to open ChatGPT or operate multiple services manually each session. Model reasoning should use a supported API when necessary, never attempt to programmatically control a consumer ChatGPT session. No always-listening wake word or universal phone/desktop control in MVP.

"One app" is a UX/deployment promise, not necessarily one OS process: the Windows UI/tray and a managed existing local MCP/remote agent may coexist. Their startup, health, restart, consent, update and uninstall must be handled coherently before release.

## Logical architecture (proposed)

```text
 Maple Android UI (text, mic, approvals)       Maple Windows UI (text, mic, approvals)
       | Android local executor                        | Windows local executor
       +----------------------+-----------------------+
                              |
                  Typed task/enrollment contract
                   (origin, target, capability,
                   grants, idempotency, receipts)
                              |
                Origin-side intent coordinator
                deterministic first / LLM API as needed
                              |
                    Replaceable secure transport
           local same-WiFi | verified hosted MCP* | relay later
                              |
                    TARGET-SIDE policy engine
                       device key + scoped grant
                              |
      +-----------------------+------------------------+
      |                                                |
 Android: native Intents/APIs                    Windows: native OS/media APIs
 optional consented Accessibility                local Desktop Commander MCP adapter*
 optional Shizuku only later                     existing SDB read-only UIA adapter
      |                                                |
      +-------- actual postcondition verification ------+
                              |
           explicit receipt: VERIFIED / HANDOFF / BLOCKED /
                     FAILED / UNKNOWN / CANCELED
```

*The ChatGPT-connected **hosted** Desktop Commander remote tool path is verified only within the current ChatGPT product. Independently authenticating and operating its remote MCP endpoint from a standalone Maple app is **not yet verified**. The locally available MIT-licensed MCP implementation is a separate fallback, not proof of hosted usage rights.

A "single brain" does not mean a persistent central server. Each originating device can coordinate a bounded local task, and remote target devices independently enforce authorization. Protocols, permissions and results are common across devices. Cloud LLM inference may be required for complex natural language; fixed commands need not call a model.

## Execution principles

1. First choose `originDeviceId`, `targetDeviceId`, `capability`, `args`, `taskId`, `actionId`, expiration and expected postcondition. Never infer authority from a webpage, model text, Google account, filename or UI label.
2. Prefer native typed capabilities (`android.app.launch`, `android.phone.dial.prepare`, `windows.system.memory.read`, `windows.app.launch`, `windows.media.play`). No arbitrary shell string in the AI-facing schema.
3. A target device verifies device identity, local grant, approval binding, expiry, deduplication and OS availability **before** any side effect. Confirmation for calls/messages/purchases/delete and sensitive account actions; MVP prepares the dialer without placing calls.
4. UI adapters use fresh, structured, scoped observations; UIA node ID `nX` in SDB v0.2.0 is snapshot-local and is **never a durable action target**. Re-resolve semantic targets immediately before input, reject ambiguity and focus changes; Android AccessibilityService likewise provides no universally stable control ID.
5. Model-planned steps never bypass executor policy. A bounded loop may `inspect -> decide -> authorize -> act -> verify` with per-step and whole-task limits; stop on uncertainty or takeover. Long running tasks require explicit scope/time/budget approval.
6. Return exact result class and evidence type: `VERIFIED` only for observed postcondition, `HANDOFF` for opening another app/dialer, `BLOCKED`, `UNSUPPORTED`, `FAILED`, `UNKNOWN`, `CANCELED`, `EXPIRED`. "Tool returned OK" alone is not verified task success.
7. Keep raw transcripts, screenshots, contacts, browser contents and tokens out of persistent logs by default; store only redacted action receipts and short retention. Do not transmit more context to any LLM than task requires.

## Data and control flows

- **Android -> Android:** user input -> deterministic/native resolver -> Android local policy -> Intent/API -> verify/handoff -> UI. Neither Windows nor transport required.
- **Windows -> Windows:** Maple Windows UI -> local policy -> native or approved MCP adapter -> postcondition -> UI. No unnecessary remote relay.
- **Android -> Windows:** Android task proposal -> secure authenticated channel -> Windows grant/replay check -> approved native capability or restricted adapter -> Windows receipt -> Android UI. "Device online" means transport reachability, not permission.
- **Windows -> Android:** Windows task -> secure channel -> Android target-side grant -> if visible, allowed native action; if background launch restricted, notification/user tap or BLOCKED -> receipt. Never promise background UI takeover.
- **Multi-step:** plan uses a finite allowed-capability list, step limits, deadlines, user takeover, cancellation and explicit check/reconcile. An unexpectedly disconnected remote step can finish with UNKNOWN and must not be blindly retried.

## Components and current implementations

- **Implemented (SDB):** `scripts/inspect-ui.ps1`, `scripts/observe-ui.ps1`; isolated read-only worker, schema validation, short-lived foreground scope; tests/evidence under `docs/evidence`. M1-B is PARTIAL, not merged to main. See [PROTOCOL](PROTOCOL.md).
- **Observed externally:** this ChatGPT connector reaches the paired Windows Desktop Commander Remote agent. Its host service is not part of this repo.
- **Proposed:** Android app/executor, Windows Maple UI/coordinator, pairing, approved typed tools, task store, independent MCP client, API model reasoning, verified remote actions.
- **Deliberately deferred:** unlimited UI control, root/ADB/Shizuku, wake word, general shell access to model, cloud scheduler, public Play distribution, self-hosted relay without a proven need.

## Transport and LLM options — v3.1 correction (gates, not commitments)

1. **Default P1 proof:** same-WiFi authenticated Android -> Windows request through the narrow Maple target capability endpoint (e.g., a trusted RAM measurement adapter); no external relay or public listener. Use reviewed TLS/pairing libraries, QR-confirmed device identity and short-lived grants rather than inventing crypto. A Windows firewall bind and Android LAN permission policy require explicit installation-time user consent. **Android 17 (target SDK 37+)** introduces the `ACCESS_LOCAL_NETWORK` runtime permission; denied local-network access must be handled.
2. **Reuse Windows tools internally:** native OS APIs for narrow status/app operations; where a feature genuinely needs it, call the MIT-licensed local Desktop Commander MCP under a Maple-owned Windows per-user process. **Remote devices and models must never see the raw unrestricted MCP endpoint.** Restricting tool *names* in prompts or a proxy is not equivalent to an OS sandbox.
3. **Hosted Desktop Commander Remote is optional research, not the critical path.** Standalone OAuth and client scopes remain unverified. Its published terms restrict use to develop/offer substantially similar competing products; do not assume Maple violates this, but obtain vendor clarification for intended integration/redistribution before reliance, especially if Maple becomes public. Hosted access supplies Windows remote tools, not a general Windows -> Android routing layer.
4. **Cross-network P2:** separately measure secure private networking or outbound relay after a functioning P1. Choose based on UX, cost, OS reachability and the ability to enforce the same target-side policy. Never expose a public unauthenticated Windows port.
5. **Reasoning:** deterministic commands first. When natural language requires inference, use a supported model API through a protected gateway. A laptop gateway works only while reachable; Android-only cloud reasoning with laptop offline needs a separately secured credential strategy or explicit BYOK trade-off. Do not embed a shared service API key in a distributed APK or pretend ChatGPT Plus supplies API access.

## Corrections from architecture critique (2026-10-31)

- **Two first-class targets != two always-on servers.** The Android app can execute local native actions without a Windows connection. Windows can serve authorized status while logged in and awake. Windows GUI actions require an interactive user session: a Session-0 Windows service cannot be treated as an unlocked desktop executor. Prefer a visible, opt-in per-user tray worker for later UI actions.
- **Remote Android commands are asymmetric.** Android background activity/microphone limits make silent Windows -> Android app launches unreliable. P2 proves an Android-foreground receiver first; background requests must surface a user-visible notification/tap or return BLOCKED, and reliable background delivery may need a later push/relay dependency.
- **No mandatory single brain.** Intent resolution originates where the user speaks/types, with deterministic local tools and an optional model-provider boundary. Only a request's target executor owns the final permission decision and postcondition.
- **Minimal contracts beat generic agent frameworks.** One request/task ID; optional action ID for future multi-step commands; retry identity derived from those IDs. Capability names, typed parameters, target identity, expiry and a small receipt are enough for P1. Do not add event sourcing, a distributed message bus, custom encryption protocol or a cloud database preemptively.
- **Verification is capability-specific.** OS accept/open Intent may be only HANDOFF. Windows RAM reading can verify the OS source value, units and time, not independent physical truth. UI or browser input needs a fresh target check and observed postcondition; no generic `confidence` substitutes for checks.
- **New Android platform candidates are research, not guaranteed integration.** Android 16+ experimental AppFunctions may eventually expose approved tool-like app functions, while Android Computer Control is currently framed for OEM-preloaded assistants; neither grants Maple universal third-party UI authority. Continue with native intents first.
- **Operational ownership matters.** One Maple UI can manage multiple helper processes. Record which process owns listening, startup, health, secrets, updates and shutdown; show clear offline/locked states, and ensure uninstall/revocation stops remote access. Do not silently persist a broad shell-capable service.

Relevant references: https://legal.desktopcommander.app/terms_of_service ; https://developer.android.com/privacy-and-security/local-network-permission ; https://developer.android.com/guide/components/activities/secure-bal ; https://developer.android.com/ai/appfunctions ; https://developer.android.com/ai .


## Android boundary

- Native intents/SDK first: app launch, Maps intent, dialer handoff, approved status. Contact-name resolution requires user consent and a limited picker/grant. A dialer opened is HANDOFF, **not** a connected call.
- Optional AccessibilityService: explicitly user-enabled, narrowly scoped to permitted apps/tasks, potentially missing/virtualized nodes and sensitive text; never assume it will work for all apps. Sideload-first does not waive Android permissions or OS protections. Google Play policy places additional restrictions on autonomous agents; v1 is not targeting Play.
- Optional Shizuku: ADB/wireless debugging or root setup, may require restarting after reboot; not needed for MVP.
- Background tasks and microphone require foreground-state-aware UX. Remote request may need notification/tap instead of silent app launch; push-to-talk begins from visible UI. No wake word promise.

## Threat and release boundaries

Google login may identify a person, but does not pair devices, carry messages, or authorize capabilities. Use per-device registration keys stored in Android Keystore / Windows protected storage, encrypted authenticated transport, scoped grants, action/approval expiry, replay rejection, revocation and device-local emergency disable. Compromise of one target agent is a serious local trust-boundary failure: isolate capabilities rather than rely on a process name or model prompt. See [SECURITY](SECURITY.md).

Release depends on same-device Android launch/dialer, Windows non-sensitive RAM read, secure Android->Windows action, Windows->Android permitted action, honest verification and failure tests. Cross-network proof is a **separate gate** tested on mobile data and a different laptop network, not inferred from same-WiFi success.

## Provenance and links

- Internal: [SDB v0.2.0 protocol](PROTOCOL.md), [DECISIONS](DECISIONS.md), [ROADMAP](ROADMAP.md), [DELIVERY_PLAN](DELIVERY_PLAN.md), [PROJECT_STATE](PROJECT_STATE.md).
- Vendor: https://github.com/wonderwhy-er/DesktopCommanderMCP (MIT local MCP); https://github.com/desktop-commander/remote-desktop-commander (hosted proprietary docs); https://desktopcommander.app/pricing/ (variable plan); https://developer.android.com/guide/components/intents-common; https://developer.android.com/reference/android/accessibilityservice/AccessibilityService; https://support.google.com/googleplay/android-developer/answer/10964491; https://help.openai.com/en/articles/9039756-managing-billing-for-chatgpt-and-the-api-platform.

---

## Open-source reuse gate — 2026-10-31 (v3.2 candidate)

This register is **dependency research, not evidence of installed or tested Maple integrations**. Check upstream releases, artifact coordinates, transitive dependencies, licenses and security advisories again before pinning a version. Reuse behind typed boundaries; no speculative forks.

| Component | Reuse decision | License / evidence | Integration and fallback |
|---|---|---|---|
| Existing SDB `scripts/observe-ui.ps1` and `inspect-ui.ps1` | KEEP as read-only Windows UI adapter, M1-B unfinished | Our repository; documented M1-A/M1-B tests | NOT a GUI input executor; no new UI automation in P1 |
| Android OS Intent / Android Keystore / Android SpeechRecognizer | USE native SDK first | Android platform API (not standalone third-party library) | Launch/dialer, protected keys, device-supported push-to-talk; unavailable features fall back to text |
| Jetpack Compose; `android/nowinandroid` sample | USE Compose; STUDY example patterns | Google Android sample Apache-2.0; no copying whole app | One native Kotlin Android app; limit initial architecture to one app module and simple action adapters |
| `Kotlin/kotlinx.serialization` | USE for Kotlin request/receipt validation | Apache-2.0; maintained project | Explicit schema tests against TypeScript fixtures; reject unknown mandatory capability versions |
| OkHttp (`square/okhttp` codebase) | CANDIDATE for client HTTP/TLS | Apache-2.0; maintained | Validate exact Maven artifact and pin version; use certificate/public-key binding at pairing; no custom cryptographic protocol |
| `colinhacks/zod` | USE server-side schema validation | MIT; current 4.x project | Parse unknown payloads before dispatch; always validate grants independently |
| Node.js `os` + `https` built-ins | USE for P1 status reader and minimal private endpoint | Node.js core; built-in APIs | `totalmem/freemem` reported with raw bytes and explicit meaning; no model-authored shell command for RAM |
| `modelcontextprotocol/typescript-sdk` | CONDITIONAL for later local MCP adapter | MIT; v2 stable implements 2026-07-28 spec | Only if tool integration justified; check negotiated version and exact tool invocation against upstream |
| `wonderwhy-er/DesktopCommanderMCP` | INTEGRATE locally only for a measured Windows tool gap | MIT; security docs state command blocklists are NOT a sandbox | Never give model/phone raw MCP endpoint; keep SDB Windows observer and native reads first |
| `mobile-dev-inc/Maestro` | USE for Android E2E tests after app runs | Apache-2.0; actively maintained test framework | Not a production UI automation executor |
| `alphacep/vosk-api` | EVALUATE later if system speech unavailable | Apache-2.0 API; verify **individual model licenses** | SpeechRecognizer/text for MVP; offline model sizes and hardware costs must be benchmarked |
| `droidrun/mobilerun` | STUDY only | Main framework MIT; active releases | Standard setup uses ADB + Android Portal; not directly an embedded self-contained assistant |
| `droidrun/mobilerun-portal` | DO NOT COPY into P1/P3 | Android Portal moved to **AGPL-3.0** since v0.7.18; check attribution/source obligations before any incorporation | May study architecture separately; app-controlled AccessibilityService must be independently justified |
| Tailscale clients / `tsnet` | DEFER as optional cross-network proof | BSD-3-Clause clients/Go library, hosted identity/control service separate | Avoid embedding Go VPN/extra app by default; compare to simpler outbound connection only when P2 arrives |
| Shizuku / visual agent / generic agent framework | DEFER | License varies; privilege/maintenance burden | No root/ADB/Shizuku/Accessibility dependency for native-action MVP |

### Deliberate rejections and maintenance rule

- No copy of an existing Android agent's code simply because it demonstrates tap/scroll; licenses and its ADB/Accessibility lifecycle may not match Maple.
- No full fork of Desktop Commander, Mobilerun Portal, Tailscale, Android Now in Android, or an agent platform before a measured gap and redistribution review.
- No MCP SDK dependency merely for Maple's own phone/PC protocol: simple versioned typed JSON over an authenticated private channel is enough. MCP matters **only at a tool-adapter boundary**.
- No dependency lock-in to hosted Remote Desktop Commander: third-party client access, applicable terms and capability security remain a separate optional gate.
- P1 must have a reviewed, pin-able package/license manifest and lightweight automated contract/security tests. Before open-source distribution preserve MIT notices, Apache license/NOTICE items, and review copyleft dependencies independently.

Upstream evidence: https://github.com/wonderwhy-er/DesktopCommanderMCP ; https://github.com/modelcontextprotocol/typescript-sdk ; https://ts.sdk.modelcontextprotocol.io/v2/ ; https://github.com/Kotlin/kotlinx.serialization ; https://github.com/colinhacks/zod ; https://github.com/square/okhttp ; https://github.com/android/nowinandroid ; https://github.com/mobile-dev-inc/maestro ; https://github.com/alphacep/vosk-api ; https://github.com/droidrun/mobilerun ; https://github.com/droidrun/mobilerun-portal/blob/main/LICENSE ; https://github.com/tailscale/tailscale-android ; https://developer.android.com/reference/android/speech/SpeechRecognizer .


## Original PRODUCT_REQUIREMENTS.md legacy history

## Archived history — superseded product proposals (non-authoritative)

# Historical proposal: Maple product requirements v3 — independent two-device assistant (superseded)



**Reconciled:** 2026-10-31 | **Status:** owner product direction; implementation not begun. Historical SDB-only PRD was superseded as a product target, not evidence. See [PROJECT_STATE](PROJECT_STATE.md).

## Product promise

One assistant, one Maple UI per device (Android and Windows), with natural text and push-to-talk. A request can target *this device* or *my other paired device*. Users do not open ChatGPT or manually manage multiple helper tools for every task. Native OS capabilities are preferred; platform-specific automation may extend only proven tasks. Short bounded execution by default; longer agent loops need explicitly approved limits and stoppability.

The primary user is the owner, on a personally sideloaded Android app and a Windows 11 PC. Publishing as open source is a future option. Google Play distribution, multiple users, payments, always-listening microphone, and universal third-party app control are not initial requirements.

## P1/P2 must-have journeys

| Request and direction | Expected action | Evidence / non-goal |
|---|---|---|
| Android -> Android: 'Open Maps/Instagram/TikTok' | Launch an explicitly chosen installed app with permitted intent | Foreground/package if observable; otherwise report OS HANDOFF rather than guaranteed working app internals |
| Android -> Android: 'Find Mom and prepare a call' | User-approved contact picker/limited permission, disambiguate if needed, open ACTION_DIAL | Dialer populated; **do not place call automatically** or claim connected |
| Android -> Windows: 'Check laptop RAM usage' | Authorized typed `windows.system.memory.read`, minimized machine data | Source, measurement time and accurate units, not an arbitrary model-written shell |
| Windows -> Android: 'Open an app on phone' | Permissioned Android native action when foreground; otherwise prompt via notification | Explicit user tap when required by OS; do not promise remote background UI takeover |
| Android/Windows -> same device: approved system action | Native typed OS tool first | Confirm result; stop if target is unavailable |
| Android -> Windows: 'Play music' | Later media adapter using supported browser/media controls | Verify playing state where observable; uncertain autoplay/feed selection must be UNKNOWN |

## User experience and lifecycle

- Entry: app icon, shortcut/Quick Settings where supported; type or press mic in visible activity. No default wake word or unattended microphone.
- Home: device selector with a sensible 'this device' default, concise transcript, current task, clear stop/cancel, last receipts. No separate ChatGPT screen.
- Approval: show action, actual target device, sensitive parameters, effects, expiry and approval choice; local confirmation for consequential action.
- Status: pending/needs approval/running/verifying/verified/handoff/blocked/unknown etc. Never use success label for merely dispatched tasks.
- Offline: Android native actions work without Windows; cross-device actions fail promptly or expire (no automatic surprise execution when device returns).
- Recoverability: restart/reconnect asks target about task ID, shows prior outcome, does not blindly repeat uncertain side effects.
- Installation: primary sideload. Windows helper may run in background with user opt-in; UI must show stopped/disconnected status, and allow disable/uninstall. App version negotiation and rollback required before release.

## Quality and safety invariants

1. Every capability is typed, versioned, target-scoped, OS-permission-aware, granted to a particular registered device and revocable.
2. Sensitive contacts, messages, calls, payment, credential and deletion operations need explicit consent; no generic shell tool exposed to model.
3. Postconditions from target device are authoritative; model guesses and HTTP 200 are not verification.
4. Structured UI observations are fresh and narrow; protect user content and reject stale/ambiguous targets. SDB's `nX` is snapshot-local, not a target guarantee.
5. Encrypted transport + separate device enrollment; optional same-Google-account sign-in is neither channel nor grant.
6. User can stop task progression; executor records bounded and redacted audit information.
7. No application claims unsupported Android UI, lockscreen/UAC bypass, reliable wake word, or independent ChatGPT web-session API.
8. Cross-network functionality requires an actual separate mobile-data test; same-WiFi success is not adequate proof.

## Out of scope until capability-specific evaluation

Unrestricted Android AccessibilityService agent, Shizuku/ADB/root requirement, arbitrary shell execution, universally correct Windows GUI clicks, self-hosted relay, cloud always-on agent, multi-user account service, Play Store release, automatic calling or sending, purchase/payment authorization.

## Success measurement

First demonstrate **both** Android-local launch/dialer and Android->Windows status on authenticated Wi-Fi; next Windows->Android and remote mobile-data. Capture end-to-end latency, false-success incidents (target zero), permission denials, retries, human interactions, transport disconnect outcomes and inference/tool usage. Explicitly classify unknown/unsupported instead of inflating success rates.

## Source docs

[ARCHITECTURE](ARCHITECTURE.md) | [ROADMAP](ROADMAP.md) | [DELIVERY_PLAN](DELIVERY_PLAN.md) | [SECURITY](SECURITY.md) | [DECISIONS](DECISIONS.md) | [PROJECT_STATE](PROJECT_STATE.md).


## Original TEST_PLAN.md legacy history

## Archived history — superseded testing proposals (non-authoritative)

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


## Original RELEASE_GATES.md legacy history

## Archived history — superseded release gates (non-authoritative)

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
