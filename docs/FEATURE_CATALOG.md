# Maple capability catalog v4 — Windows-first CLI extension

**Current browser-tool inventory (2026-11-02):** installed Microsoft Playwright **SDK + CLI 1.64.1**; local CLI help **VERIFIED** (no installation needed). The existing managed-browser session reader is read-only and owned-browser-only; isolated SDK fixtures and FMS mocked-API frontend runs were tested, and a **dedicated test-only Playwright CLI named-session harness** has **10/10 fresh owned sessions and 280/280 checks PASS** (unique button, exact active tab, index-reuse/stale/ambiguity denial, ten independent local POST effects, scoped cleanup). [B2.1 evidence](evidence/MAPLE_B21_SERIAL_SESSION_RELIABILITY_20261102.md). However a **general CLI action adapter, CLI dashboard, robust cross-tab/stale-ref enforcement, page-media verifier, and independent task-result state machine remain NOT RELEASED/NOT VERIFIED**. [B2 trial](evidence/MAPLE_B2_PLAYWRIGHT_CLI_OWNED_TRIAL_20261102.md). A proposed task-result receipt is **not** the existing `maple.safe-entry/0.1` schema. Do not mislabel `Start-Process`/URL navigation as media playback. See [browser decision, exact gates and priorities](BROWSER_ADAPTER_DECISION_AND_PLAN_20261102.md) and [canonical live state](PROJECT_STATE.md). General `act` remains DENY ALL.

**ACTIVE, 2026-10-31:** Prior v3 Android-first plan and SDB inventory are preserved below as history. Current reality is SDB's read-only UIA observer plus Maple P1's bounded read-only WinApp CLI facade; no input-enabled Maple operation exists.

| Capability | Status | Gate |
|---|---|---|
| Scoped Windows UIA `inspect` through `observe-ui.ps1` | **Implemented, M1-B partial** | Existing M1-A tests; finish M1-B positive fixtures |
| Semantic `find` through pinned WinApp CLI, exact role/label with ambiguity and bounded scope | **P1 READ-ONLY IMPLEMENTED; candidate-only, not action authority** | P1 synthetic tests |
| Action proposal `plan` + dry-run policy simulation | **P1B IMPLEMENTED, REVIEW-ONLY**; no trusted approval or action | [P1B evidence](evidence/P1B_PLAN_POLICY_20261031.md) |
| `act` / non-mutating `dry-run` | **Only DENY-ALL dry-run implemented**; real action and grant issuer **NOT IMPLEMENTED** | P1/P2 |
| Local owner-review prompt | **P1C REVIEW-ONLY IMPLEMENTED**, expiry/cancel, no grant or authenticated user-presence | [P1C evidence](evidence/P1C_LOCAL_REVIEW_20261031.md) |
| Broker boundary and one-time grant lifecycle | **P1D TEST-ONLY STATE MODEL**; no running broker or grant | [P1D evidence](evidence/P1D_BROKER_BOUNDARY_20261031.md) |
| Fixture-only TogglePattern action + independently observed state | **P2 CONTROLLED PILOT VERIFIED**: 20/20 cycles, 40/40 postconditions; executable ONLY as dedicated disposable WPF test script, no general action API | [P2 evidence](evidence/P2A_WPF_TOGGLE_20261031.md) |
| Read-only postcondition `verify` | NOT IMPLEMENTED | P1/P2 |
| Bound `stop` / takeover / state receipt | NOT IMPLEMENTED | P1/P2 |
| Microsoft WinApp CLI v0.7.1 read-only inspection facade | **INSTALLED + P1 READ-ONLY IMPLEMENTED**; action adapter NOT IMPLEMENTED | [P0B](evidence/P0B_WINAPP_COMPARISON_20261031.md) / P1 |
| Managed Playwright browser adapter | **P3 FIXTURE-ONLY VERIFIED:** owned loopback form, isolated Chromium, 20/20 runs; now pinned Playwright 1.64.1 for dev tests; no arbitrary URL/site or Firefox session control | [P3 evidence](evidence/P3_ISOLATED_BROWSER_20261031.md) / [tools](evidence/TOOLCHAIN_INSTALL_20261031.md) |
| P4 failure and uncertainty guard test harness | **PARTIAL:** browser 10 cases/30 checks ×3; inert native WPF read-only 29/29 ×2; locked desktop, real DPI/provider crash and general action release remain HOLD | [Browser](evidence/P4_RESILIENCE_PROGRESS_20261031.md) / [native](evidence/P4_NATIVE_READONLY_20261031.md) |
| Firefox personal active-tab DOM adapter | UNKNOWN, NOT MVP | Separate consented WebExtension feasibility |
| Photoshop UXP and CapCut adapters | RESEARCHED, NOT INTEGRATED | P5 |
| Screenshot-region visual fallback | NOT IMPLEMENTED | After measured structured-accessibility gap |
| Android/native cross-device extensions | DEFERRED, not rejected | New separate gate after Windows proof |

---

# Historical proposal: Maple feature catalog v3 — two-device native assistant (superseded)



**Updated:** 2026-10-31 | **Status:** future Maple scope. Only SDB Windows read-only UIA is implemented; see [PROJECT_STATE](PROJECT_STATE.md). Historical SDB inventory preserved below; its old M-phases are NOT active Maple delivery priorities.

## Active Maple capability inventory

| ID | Capability | Phase | Status |
|---|---|---|---|
| MAP-01 | Android installed-app native launch | P1 | Planned |
| MAP-02 | Android ACTION_DIAL handoff, consented contact selection | P1 | Planned |
| MAP-03 | Windows narrow RAM/status read with typed args | P1 | Planned |
| MAP-04 | Shared task IDs, target grants, per-device policy and receipt | P1 | Planned |
| MAP-05 | Authenticated Android -> Windows same-WiFi request | P1 | Planned |
| MAP-06 | Permitted Windows -> Android app/status with foreground constraints | P2 | Planned |
| MAP-07 | Actual mobile-data cross-network verification | P2 | Planned |
| MAP-08 | One text+push-to-talk Maple UI on both; approvals, stop, log | P3 | Planned |
| MAP-09 | Supported OpenAI model API for nontrivial reasoning, spending cap | P3 | Planned |
| MAP-10 | Local Desktop Commander MCP or hosted MCP integration gated by independent client proof | P0–P3 | Evaluation, NOT VERIFIED |
| MAP-11 | Scoped Windows UIA adapter from existing SDB observer | P4 | Prototype read-only only; action NOT implemented |
| MAP-12 | Optional Android AccessibilityService app-specific UI control | P4+ | Deferred |
| MAP-13 | Shizuku, wake word, generic agent workflows, relay/cloud | P6+ | Deferred |

**Priority correction:** Android native actions AND Android->Windows authenticated action must both appear in the first working slice. Existing SDB F-01..F-24 inventory below is historical traceability, not Maple's release checklist.

---

## Historical SDB v2 inventory (preserved verbatim below)

## Desired user capabilities

| User asks | Intended result | Minimum gate | Scope |
|---|---|---|---|
| "What app is open and what controls exist?" | Scoped metadata, roles, action labels with consent | M0 limited, reliable by M1 | Core |
| "What can you safely do in this app?" | Affordance list with allowed methods and missing capabilities | M1–M2 | Core |
| "Click this button and verify the result" | Re-resolved authorized action, observed postcondition | M3 | Core |
| "Run these safe steps, stop when something changes" | Local bounded task graph; concise receipt | M4 | Core MVP |
| "Stop SDB and let me take over" | Safe cancellation / user-priority input | M3–M7 | Core |
| "Fill a test webpage without screenshots" | Isolated allowed-origin DOM controls | M5 | Core V1 |
| "Find/open a file I authorized" | Allowed-root metadata discovery + safe opening | M5 (limited) | V1 add-on |
| "Open an approved app/project" | Typed native app launch, no shell interpolation | M5 (limited) | V1 add-on |
| "Work on a custom-drawn canvas" | Opt-in narrow cropped image or unsupported result | M6 | Conditional |
| "Show task status and why it failed" | Verified/blocked/unknown receipts, minimal logs | M3–M7 | Core |
| "Work anywhere forever without another prompt/model" | Requires distinct runtime/permissions; **not** supplied by ChatGPT Web | Beyond V1 | Deferred |

## Engineering features and ownership

| ID | Component | Phase | Status | Acceptance condition |
|---|---|---|---|---|
| F-01 | UIA Control View read-only inspector | M0 | **Done (prototype)** | Snapshot works without screens/field values |
| F-02 | Versioned parent-linked JSON + node cap | M0 | **Done (prototype)** | Snapshot-local IDs and bounded output |
| F-03 | Windows-MCP reuse feasibility/compatibility spike | M0.5 | **Done, limited** | [Comparison and choice](evidence/M05_DECISION.md) |
| F-04 | Representative fixture workflows + baseline metrics | M0.5 | **Done, limited** | [Measured disposable fixture](evidence/M05_BASELINE.md); future actions only defined |
| F-05 | Isolated UIA process deadline + structured errors | M1 | **Done (M1-A, limited)** | [8/8 synthetic and desktop checks](evidence/M1A_RESULTS.md); parent crash not tested |
| F-06 | Scoped observation/consent tiers + redaction | M1 | Planned | Unrelated secrets not exposed |
| F-07 | App/window/session identification + supported patterns | M1 | **Partial** | Foreground identity/pattern hints coded; [M1-B scope negatives pass, live duplicate fixture pending](evidence/M1B_PROGRESS.md) |
| F-08 | Re-resolved unique semantic target + dry run | M2 | Planned | Wrong/stale/ambiguous target denied |
| F-09 | Local policy and task-bound authorization | M2 | Planned | No unauthorized execute paths |
| F-10 | Human takeover/session-state gate | M2–M3 | Planned | Locked/focus-stolen/user-active safely stops |
| F-11 | Safe UIA actions via chosen adapter | M3 | Planned | Verified action from real ChatGPT Web turn |
| F-12 | Action verification/receipts/unknown outcome | M3 | Planned | No false success or risky retry |
| F-13 | Typed bounded task runner and local waits | M4 | Planned | 2 repeated multi-step demo workflows |
| F-14 | Cancellation, conditional path, recovery budget | M4 | Planned | Interruptible, no unbounded loops |
| F-15 | Scoped reinspection/delta optimization | M4+ | Conditional | Gains measured; safe full resync |
| F-16 | Browser DOM + origin scope adapter | M5 | Planned | Isolated webpage workflow passes |
| F-17 | Allowlisted native file/process adapters | M5 | Planned | No out-of-root traversal/shell injection |
| F-18 | Adapter interface, capability negotiation | M1–M5 | Planned | Cannot bypass policy; unsupported explicit |
| F-19 | Cropped visual fallback for custom UI | M6 | Conditional | Opt-in fixture proof or explicit deferral |
| F-20 | Hardened audit/security/stop controls | M2–M7 | Planned | Threat/negative tests pass |
| F-21 | Reversible install/uninstall, diagnostic tooling | M7 | Planned | Clean isolation smoke test |
| F-22 | Cross-baseline benchmark, app support matrix and V1 docs | M8 | Planned | Reproducible evidence & ship decision |
| F-23 | Another LLM backend / continuous autonomous reasoning | After V1 | Deferred | Separate cost/design/user approval |
| F-24 | Multi-device, plugin marketplace, auto-start scheduling | After V1 | Deferred | Independent roadmap |

## Side-effect categories

- **READ:** metadata/observation; allowed only within task-authorized scope.
- **REVERSIBLE:** focus or safe test navigation; requires approved task and target revalidation.
- **WRITE:** typing and file changes; require explicit permission, scope and recovery/backup where meaningful.
- **EXTERNAL:** sending, publishing, purchases, account modifications; excluded from MVP, individually authorized where ever supported.
- **IRREVERSIBLE:** destructive actions; never auto-retry an uncertain result; excluded from general default automation.

## Priorities and ownership

**Core must-have:** F-03–F-14, F-16, F-18, F-20–F-22. **Conditional:** F-15 and F-19 only if justified by measurements or real user tasks. **Deferred:** F-23/F-24.

SDB does not aim to reproduce full Windows-MCP or Microsoft UFO. Native adapters are justified only for measured, missing functionality. Browser actions and native file operations maintain separate scope policies.

## Status rule

New feature planning must identify user workflow, threat class, existing alternative, observable postcondition and benchmark/test gate. Checkmarks alone do not establish completion.

See [Delivery plan](DELIVERY_PLAN.md), [Roadmap](ROADMAP.md) and [Release gates](RELEASE_GATES.md).
