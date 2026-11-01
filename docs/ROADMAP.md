# Maple roadmap v4 — ChatGPT-Web-first Windows capability layer

**ACTIVE; reviewed 2026-11-01.** P4 real-app release remains HOLD, P5 read-only research is permitted. Supersedes the v3 dual-device/standalone-assistant roadmap below. One source of status is [PROJECT_STATE](PROJECT_STATE.md). No OpenAI API, Codex, extra chatbot, always-on agent, independent ChatGPT message injection, or Android build requirement for the initial Windows milestones.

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
