# SDB test strategy and acceptance gates

**Status:** planned validation plus existing smoke-test evidence. Tests described here are **not automatically passed**. The [accepted v2 delivery plan](DELIVERY_PLAN.md) adds M0.5 reuse feasibility and an early verified ChatGPT→desktop action at M3.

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
