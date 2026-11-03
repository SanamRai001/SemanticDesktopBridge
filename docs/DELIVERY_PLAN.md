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
