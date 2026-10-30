# SDB feature catalog and scope

**Status:** planned inventory; statuses are accurate as of 2026-10-30.
**Legend:** Implemented = working prototype only; Planned = not yet developed; Deferred = out of V1; Unsupported = deliberately excluded.

## What the owner should be able to ask

| User request (example) | Capability | Method | Minimum release |
|---|---|---|---|
| "What app is open and what buttons can you use?" | Read-only UI state | Windows UIA -> compact JSON | Prototype (limited) |
| "Click the named menu item, then verify it opened" | Validated semantic action | UIA patterns + postcondition | MVP |
| "Fill this harmless test form" | Approved text entry | UIA/DOM with target check | MVP / V1 browser |
| "Do these five predictable steps and tell me only what changed" | Bounded local workflow | State machine + waits + checks | MVP |
| "Stop the current agent task" | Kill switch | Task/worker cancellation | MVP |
| "Open VS Code in this authorized project folder" | Trusted app launch | Native API with safe argv | V1 |
| "Find my large recording on E: and open it" | Scoped local file search | Metadata + ranking; no automatic bulk content read | V1 |
| "Work with a website" | Browser interaction | DOM/Playwright/CDP, origin scope | V1 |
| "Operate a custom canvas when no accessibility tree exists" | Targeted visual fallback | Approved cropped image + state check | V1, best effort |
| "Tell me what changed since the last view" | Structured state deltas | Cache/reconcile/events | MVP research / V1 |
| "Run a repeated set of verified actions" | Reusable recipes | Versioned workflow plans and local validation | V1 |
| "Show what actions were attempted and why they failed" | Audit/reporting | Sanitized task receipts and errors | MVP |
| "Approve this specific file modification" | Sensitive task authorization | Scoped user permission + backup/verification | V1 for selected actions only |
| "Uninstall random apps or bypass Windows admin prompts" | Unsafe or privileged execution | Not accepted as unrestricted workflow | Unsupported |
| "Run forever with ChatGPT Web autonomously deciding new steps" | Independent model runtime | Would need separate supported inference service/model | Deferred |

## Engineering feature groups

| ID | Feature | Status | Milestone | Key quality requirement |
|---|---|---|---|---|
| F-01 | Foreground UIA Control View observation | Implemented prototype | M0 | No field values/screenshots; bounded nodes |
| F-02 | Versioned JSON schema and parent-linked UI nodes | Implemented prototype | M0 | Short-lived IDs, explicit truncation |
| F-03 | Process-isolated UIA worker and timeout | Planned | M1 | Hung provider can be terminated |
| F-04 | Observation scope, filtering, privacy diagnostics | Planned | M1 | No excess data by default |
| F-05 | Runtime error envelope and performance counters | Planned | M1 | Structured failures, no false success |
| F-06 | Window/app identity and semantic target resolution | Planned | M2 | No stale/cross-window execution |
| F-07 | Deny-by-default policy and approval binding | Planned | M2 | Each action checked locally |
| F-08 | Dry-run and capability discovery | Planned | M2 | No side effects |
| F-09 | UIA select/invoke/toggle/focus controls | Planned | M3 | Recheck precondition and verify result |
| F-10 | Opt-in typing/set-value with target protections | Planned | M3 | Guarded input, no credential harvesting |
| F-11 | Action receipts, cancellation and failure recovery | Planned | M3–M4 | Observable outcome, bounded wait |
| F-12 | Batched task graph / guarded conditions | Planned | M4 | Less back-and-forth, not blind batching |
| F-13 | Snapshot change reports / selective refresh | Planned | M4–M5 | Resync on drift; measure actual gains |
| F-14 | Browser DOM + controlled navigation | Planned | M5 | Scope to authorized origin/task |
| F-15 | Filesystem metadata search and safe opening | Planned | M5 | Allowed roots; symlink handling |
| F-16 | Native process/app actions | Planned | M5 | No arbitrary shell interpolation |
| F-17 | Custom app UI fallback | Planned | M6 | Explicit consent, targeted crop only |
| F-18 | Cross-app capability routing | Planned | M5–M6 | One plan, multiple safe adapters |
| F-19 | Security, log redaction and task authorization | Partially documented | M2–M7 | Tested implementation, not policy text alone |
| F-20 | Benchmark and coverage matrix | Planned | M1–M8 | Reproducible success, latency, bytes |
| F-21 | CLI/package/install/uninstall | Planned | M7–M8 | No privilege creep or stealth service |
| F-22 | Optional workflows/plugins ecosystem | Deferred | After V1 | Design only if real use demands it |

## Scope clarifications

- **Application class support is not a compatibility guarantee.** An app exposing only a bitmap or inaccessible custom canvas may require manual intervention or remain unsupported.
- **Text capture is opt-in, not a default.** The current observer deliberately hides textbox values and list-entry names. Future tasks need specific justifications to collect more.
- **File operations are dangerous.** Read/metadata search and opening an allowed file are separate from editing, overwriting, uploading or deleting it. Those need additional grants and verification.
- **Internet/web tasks differ from browser UI.** A browser DOM adapter is not a universal authenticated-service API.
- **Desktop Commander is transport, not SDB's authorization engine.**
- **No hidden subagent.** ChatGPT Web remains the reasoning engine; local tasks must have known, deterministic conditional paths to proceed without another model turn.
- **No universal "AI-free intelligence" claim.** SDB can execute deterministic logic without calling AI; unknown situations require planner intervention.

## Feature inclusion rule

Add features only if (1) they support a real owner workflow, (2) they can be permissioned/tested, (3) comparable upstream tools don't already solve them more economically, and (4) they do not shift the V1 finish line without an explicit decision.

See [Delivery plan](DELIVERY_PLAN.md) and [Release gates](RELEASE_GATES.md).
