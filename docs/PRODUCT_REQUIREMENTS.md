# SDB product requirements (PRD)

**Status:** baseline specification (not a claim of implementation)
**Owner:** SanamRai001 personal project
**Working repository:** `E:\Projects\SemanticDesktopBridge`
**Updated:** 2026-10-30

## The problem

A regular ChatGPT Web conversation can reason about desktop tasks using a connected tool, but taking and transferring screenshots after every action is costly, repetitive and privacy-sensitive. Windows applications expose some task-relevant information through accessibility APIs, native APIs and browser DOMs. SDB will convert that information into compact, safe, actionable observations.

## Product goal

Enable a user to ask **this normal ChatGPT Web conversation** to perform approved Windows workflows using Desktop Commander as the existing transport and a local executor for deterministic steps. The local executor must not silently become an unrestricted remote-control service.

## Primary users and use cases

- The device owner: inspect the current application, find a relevant control, request a safe and verified action.
- Files: locate a user-authorized document or project using metadata, then open it after the appropriate permission check.
- Applications: navigate File Explorer, a browser, a developer tool, or a media editor through the best available adapter.
- Repetitive work: execute approved, bounded action sequences locally, with a concise result and escalation on ambiguity.
- Research: measure whether semantic observation is more efficient than screenshot-first automation.

## Essential requirements

| ID | Requirement | Priority | First planned phase |
|---|---|---|---|
| R-01 | Read-only inspection of foreground application in bounded JSON | Must | 1 (prototype implemented) |
| R-02 | No screenshot or text-field value needed for semantic controls | Must | 1 (basic implementation) |
| R-03 | Stable schema version and snapshot-scoped element references | Must | 1 / 2 |
| R-04 | Explicit app/session scope, consent, and minimization before wider access | Must | 2 |
| R-05 | Dry-run target resolution with stale-target and ambiguous-target rejection | Must | 2 |
| R-06 | Approved semantic UI actions with pre/postconditions | Must | 3 |
| R-07 | Timeout and cancellation of potentially hung UIA workers | Must | 1 (pending) |
| R-08 | Privacy-aware logs and redaction of sensitive UI information | Must | 2 |
| R-09 | Browser DOM/native API integration where it improves reliability | Should | 4 |
| R-10 | Optional targeted visual fallback for inaccessible custom UI | Should | 4 |
| R-11 | Locally batched, bounded workflows with escalation | Should | 4 |
| R-12 | Benchmarking against screenshots and existing automation libraries | Must | 1–4 |

## Non-goals

- Replacing ChatGPT, maintaining a second reasoning model, or assuming a Plus subscription provides an LLM API.
- Circumventing Windows login, UAC secure desktop, application protection, or consent.
- Unrestricted remote shell access from an untrusted UI instruction.
- Guaranteed operation of every Windows application.
- Full desktop streaming, hidden persistence, or unsupervised startup.
- Copying Orbit's private implementation without permission.

## Project milestones

**Note:** The **canonical accepted v2 delivery plan** is [Delivery plan](DELIVERY_PLAN.md), starting with new **M0.5** early reuse/feasibility testing, then M1–M4 for the MVP and M5–M8 for bounded V1. This section is an earlier high-level MVP summary; the detailed v2 gates and scope take precedence. See [Feature catalog](FEATURE_CATALOG.md), [M0.5 checklist](M0_5_EXECUTION.md) and [Release gates](RELEASE_GATES.md).

**M0 (done):** private GitHub repository, isolated Windows checkout, architecture notes, first observer and smoke test.

**M0.5 (complete, limited):** compared SDB's small native fixture snapshot against commit-pinned Windows-MCP in read-only stdio mode; selected NATIVE_GAP for scoped observation. See [evidence and decision](evidence/M05_DECISION.md).

**M1 (planned):** harden read-only observation, worker timeout, scoped identities and action affordances; the first real desktop action remains blocked until M2 authorization gates pass.

**M2:** safe target-resolution-only API, explicit scope policies, revalidation and negative tests. No clicks.

**M3:** prove one harmless, approved, verified GUI action from **regular ChatGPT Web** via Desktop Commander and SDB on a disposable test application; enforce human takeover and safe unknown results.

**M4 (MVP):** locally verified bounded multi-step execution for at least two supported workflows at fewer remote round trips and no lower success than a click-by-click baseline. **M5–M8 (V1):** restricted browser/native adapters, optional targeted visual fallback, operational hardening and comparative final evaluation.

Each milestone requires a recorded test result. A feature is not complete because a file exists or code compiles.

## Success and failure criteria

- A supported test app yields valid, bounded JSON without a required screenshot.
- An invalid, ambiguous or stale target is **rejected**, never guessed.
- The user explicitly authorizes sensitive or irreversible actions.
- A hung UI provider or unsupported app fails safely within a configured wall-clock deadline.
- Median/p95 latency, bytes per observation, remote round trips, task success and wrong-target count are recorded.
- If SDB is not materially better than Windows-MCP or native tools, prefer integration over duplication.

## Constraints

Use existing connected Desktop Commander on Windows 11. Keep working files on E:. Use free native APIs/OSS when practical. No public network listener or automatically installed background daemon in early phases. Document why any new dependency, fork or elevated privilege is necessary.

## Related documents

[Architecture](ARCHITECTURE.md) · [Protocol](PROTOCOL.md) · [Security](SECURITY.md) · [Test plan](TEST_PLAN.md) · [Roadmap](ROADMAP.md).
