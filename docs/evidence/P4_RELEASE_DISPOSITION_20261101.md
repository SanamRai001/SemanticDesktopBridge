# Maple P4 — Scoped release disposition and deferred Windows gate matrix

**Decision date:** 2026-11-01\
**Baseline:** `feat/m1b-semantic-identity-20261030` at `c79654afb0cebacdb41eb6ae5aea0552ba59407f` (already pushed; no changes to that baseline in this review)\
**Disposition:** **P4 PARTIAL / HOLD for real application actions**; **GO for P5 read-only feasibility research only**.

This is a release restriction, **not a claim that the whole P4 phase has passed** and not a waiver of incomplete negative testing. Canonical status remains [PROJECT_STATE](../PROJECT_STATE.md).

## What is genuinely verified at fixture scope

| Scenario | Prior evidence | What it does NOT demonstrate |
|---|---|---|
| Native one-control reversible checkbox | [P2A](P2A_WPF_TOGGLE_20261031.md): 20/20 cycles, 40/40 independent state readings | General Windows applications or trusted authorization |
| Isolated loopback form submission | [P3](P3_ISOLATED_BROWSER_20261031.md): 20 trials, 400 checks | Unrestricted browsing/user sessions, production backend |
| Browser failure rejection | [P4 browser](P4_RESILIENCE_PROGRESS_20261031.md): 10 cases, 30/30 checks x3 | General websites, OS network sandbox, arbitrary dialogs |
| Native invalid/nonforeground target | [P4 native](P4_NATIVE_READONLY_20261031.md): 29/29 x2 | User takeover during real privileged action, secure desktop |
| Owner-created worker restart and IPC loss | [P4 worker](P4_WORKER_RESTART_REPLAY_20261031.md): 33/33 x3, one synthetic effect and replay refusal | Desktop Commander transport loss, secure journal, power failure |
| Deliberately stalled WPF accessibility peer | [P4 provider](P4_UIA_PROVIDER_STALL_20261031.md): 13/13 x2 | Arbitrary third-party UIA crashes, production observer handling |
| Stable local/pushed checkpoint | [Checkpoint audit](P4_CHECKPOINT_AUDIT_20261031.md) | Deployment or general-action release |

Test flags are **fixture acknowledgements**, not authenticated approvals. These results support test architecture and fault handling only.

## Release-critical no-go gates

| Gate | State | Why this matters | Requirement before general real-app execution |
|---|---|---|---|
| **Independent authorization and constrained tool surface** | **BLOCKER — NOT IMPLEMENTED** | The same-account Desktop Commander tool can run arbitrary commands outside Maple; a confirmation dialog or in-memory broker cannot enforce authorization independently | Owner-reviewed security architecture; constrained host-enforced scope/separate principal; authenticated action grant; revocation/stop and bypass tests |
| **Real side-effect reconciliation** | **BLOCKER — NOT IMPLEMENTED** | Unknown after timeout must never become blind re-execution. Test file records are forgeable by the same account and not a production ledger | Durable validated intent/outcome records, expected postconditions, explicit unknown state, safe manual reconciliation and crash/restart tests |
| **Target identity/focus with live user interruption** | **DEFERRED LIVE TEST / RELEASE BLOCKER** | Passive focus denial is not a live takeover race test | Dedicated Windows test machine or separately approved interrupt-safe session; prove deny-before-input and no wrong-target effects |
| **Locked desktop, UAC/secure desktop** | **DEFERRED LIVE TEST / RELEASE BLOCKER** | An ordinary user session is not a secure desktop | Separate test Windows session with safe recovery and no personal-app data; explicit authorization |
| **Monitor DPI/viewport/screenshot staleness** | **DEFERRED LIVE TEST / RELEASE BLOCKER for coordinate fallback** | Synthetic metadata mismatch does not validate screenshot and coordinate coupling | Real multi-DPI test on isolated host, fresh snapshot token, no coordinate input without verified target |
| **Arbitrary third-party provider hangs/crashes** | **DEFERRED LIVE TEST / RELEASE BLOCKER for broad UIA support** | One owned WPF slow peer is not representative of all third-party apps | Known-host test matrix with bounded subprocess trees, independent process tracking, timeout and cleanup under load |
| **Remote Desktop Commander transport loss** | **DEFERRED LIVE TEST / RELEASE BLOCKER for reconnecting actions** | A local Node IPC disconnect is not a network/session failure | Controlled disconnect and reconnect tests, persistent intent states, no replay, session owner takeover handling |

The fact that some tests are *deferred* means no disruptive test is done on the owner's active Windows 11 Home desktop. It does **not** change the blocker status of the associated real-app capability.

## Permitted NOW (research/test surface only)

- Use the existing read-only `inspect/find/plan` facade and narrowly scoped disposable WPF/loopback fixtures. Keep existing test constraints and receipts.
- Read official public SDK/API documentation, inspect locally installed app/version metadata, evaluate provider terms and open-source licenses, and write architecture/evidence docs.
- Examine possible supported integrations **without** installing extensions, downloading executable skills, launching personal apps, reading user projects, logging into services or writing project files.
- Design a future scoped grant/stop/recovery contract read-only, preserving current `act` deny-all behavior.

**Not permitted:** general `act`, using P2/P3 test flags against real apps, changing production observers, UAC/dpi/lock/focus testing on this daily-driver PC, adapting CapCut's undocumented project format, installing integrations without owner approval, committing/pushing/merging/deploying from this research approval.

## P4 follow-up gate order

1. Complete a *read-only* trust-boundary proposal addressing Desktop Commander bypass and a smallest viable authenticated action grant. An offline model cannot be promoted unchanged.
2. Choose an appropriate isolated Windows test environment only when the owner explicitly approves its cost, installation and disruption envelope.
3. Implement one app-specific, user-approved, bounded action on a **duplicate test document**, with independent state verification, abort semantics and no production data exposure. Do not infer that one app's proof generalizes to others.
4. Re-evaluate remaining P4 risk matrix based on *actual* evidence. Only then can any real-app action category be separately released. General `act` remains deny-all until all required controls exist.

**Decision:** P4 scoped synthetic resilience research is sufficient to start **P5 read-only feasibility research**. P4 full release remains **HOLD**. This is an explicitly limited scope exception, not stage-skipping or automatic authorization to run Photoshop/CapCut operations.

## System constraints and status preservation

Local laptop: Windows 11 Home 25H2; Windows Sandbox unsupported, WSL 2 is not a Windows desktop, and RAM/free disk previously had limited headroom. See [isolation assessment](P4_ISOLATION_READINESS_20261031.md). No VM/Windows feature/administrator changes approved.

This decision is documented but **not committed or pushed** without additional owner authorization. All historical fixture evidence and the checkpoint baseline remain unchanged.
