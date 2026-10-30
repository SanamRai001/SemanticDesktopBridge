# SDB architecture v2 — policy and verified workflows

**Status:** accepted target architecture (not fully implemented). See [Delivery plan](DELIVERY_PLAN.md).

## Goal

Let normal ChatGPT Web request approved desktop work through connected Desktop Commander, using minimal structured UI observations and locally verifiable actions. The differentiator is **task reliability and low round-trip friction**—not another general AI backend or a new implementation of every automation API.

## Components and responsibility

1. **ChatGPT Web:** reasons about intent, handles ambiguities, forms plans and presents user approval. Not accessible to a local program as an unrestricted API or autonomous background reasoning service.
2. **Desktop Commander:** existing authenticated tool transport to the owner's PC. Its own command permissions are outside SDB's control.
3. **SDB CLI facade:** locally invoked, non-public protocol entrypoint, JSON schema/versioning, sanitization. No network listener/autostart by default.
4. **Policy/session gate:** binds task grant, app/window/origin/file scope, action class, expiration and user takeover. Deny by default; scope required before input.
5. **Executor:** bounded action plan, selected adapter, fresh target re-resolution, pre/postcondition checks, cancel/timeout and truthful outcome.
6. **Adapters:** established Windows-MCP if safe/viable, small native UIA gap implementation, isolated browser DOM test adapter, allowlisted native/file actions and optional cropped vision fallback.
7. **Observation provider:** task-scoped snapshot or fresh reinspection. Deltas/caches are optional performance optimizations, never authorization sources.

```text
ChatGPT Web -> Desktop Commander -> SDB CLI
                                     |
                        Task scope + user consent
                                     |
                           Policy / identity gate
                                     |
                          Verified task executor
                                     |
                  Existing automation tools / adapters
                                     |
                            Windows application
                                     |
                     Postcondition -> verified result
```

## Observation contract

The current `0.1.0` inspector uses UIA Control View and a *flat parent-linked n-ary tree*, not a binary tree. It returns a new `snapshotId` per call, role/state, optionally a short label for chosen action roles. This is a read-only prototype; its `nX` element IDs are **not persistent targets**. As of M1-A, `observe-ui.ps1` wraps the raw inspector in a child process with a tested deadline and sanitized JSON errors, while the raw inspector remains unbounded when called directly. UI provider errors, missing nodes and node limits must be represented explicitly. Parent-process crashes and some COM-provider hangs remain untested.

**V2 improvement:** action affordances, window/session identity, freshness, provenance, coverage status, observation tiers (structure, allowed labels, scoped content, approved crop), and strict error envelope. Confidential content stays local until approved.

## Action identity and safety

Every action request must specify a task and scoped grant, selected app/window, expected observation/target properties, operation, timeout, verification condition and side-effect class. The executor checks authorization and uniquely re-resolves current target before input. A chosen `nodeId` is not sufficient.

Never silently transition to another window when focus is stolen, guess the closest button, or retry uncertain external/destructive actions. Outcomes must distinguish `verified`, `blocked`, `unsupported`, `unknown` and `needs_review`.

## Task coordinator

Plan contains bounded steps and local condition checks. It can continue on predictable known paths without another model call. When unexpected UI, stale state, missing capability or human takeover occurs, stop and emit a small structured report for ChatGPT to reason about. Do not claim unlimited unattended autonomy. Caches/events may suggest when to refresh but cannot replace fresh pre-action checks.

## Design decisions and open choices

- **M0.5 completed:** pinned-source Windows-MCP comparison established a scoped-observation gap; chose `NATIVE_GAP` for the observer, preserving possible upstream adapters later. See [M0.5 decision](evidence/M05_DECISION.md).
- **PowerShell:** keep as minimal probe, not automatically the permanent engine. Evaluate dedicated Windows UIA MTA worker and caching only if measured benefit warrants the additional complexity.
- **Browser:** restricted test origin/profile, not cross-origin authority; Firefox and Chromium support need distinct compatibility testing.
- **Files/OS:** permissioned roots, reparse/symlink guards, argument-safe process APIs; no generic unrestricted shell command from the action JSON.
- **Vision:** common adapter interface early; implementation only if semantic/native inspection demonstrably fails and permissioned crop can be safely verified.
- **Orbit:** private source stays private; only design patterns from the audit are considered.
- **Windows session limits:** locked desktop, protected/UAC and elevated targets are explicit unsupported/blocked states; user takeover takes priority.

See [Security](SECURITY.md), [Protocol](PROTOCOL.md), [Decisions](DECISIONS.md) and [Release gates](RELEASE_GATES.md).
