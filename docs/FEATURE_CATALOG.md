# SDB feature catalog v2 — accepted scope

**Updated:** 2026-10-30 | **Status:** canonical feature inventory. `Done` means working in the inspected repository; `Planned` is not implemented.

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
