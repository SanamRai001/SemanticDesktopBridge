# M0.5 architecture decision and acceptance

**Date:** 2026-10-30
**Phase result:** **PASS WITH LIMITATIONS** (read-only feasibility only; no real actions authorized)
**Explicit selection:** `NATIVE_GAP` for **scoped observation**, preserve an optional upstream adapter evaluation later.

## What was established

1. Read-only native SDB observation worked on a disposable Windows form: five valid snapshots, four nodes each, 910 bytes each, 44 ms median within a warm PowerShell benchmark host.
2. Normal ChatGPT Web can invoke Desktop Commander to execute the local SDB inspector and receive a small parseable JSON summary.
3. Windows-MCP upstream has an established toolset and local stdio transport. Its published PyPI distribution at version `0.8.8` did **not** match the GitHub source's `--no-control` CLI option; the unsafe/default hook configuration was therefore not tested.
4. The pinned current-source version `66690fdb...` worked over local stdio with `--no-control`, telemetry disabled and only `Snapshot`/read-only `ControlStatus` exposed.
5. Three real screenshot-free upstream snapshots returned successfully, but the UI traversal reached its 500-element cap and took 13.4–20.1 seconds each on a synthetic fixture; coverage was much broader than SDB's narrow foreground control tree.
6. No GUI input or screenshot was used. No persistent Windows-MCP service, HTTP port, startup task or admin elevation was introduced.

## Why `NATIVE_GAP`, not `WRAP_UPSTREAM`

SDB's primary output should be **fast, minimized, task-scoped observation**. The current upstream `Snapshot` default path did not meet that requirement under our measured fixture. SDB already provides a quick narrow UIA observation, though it lacks robust timeouts/target identity/action semantics.

A wrapper over Windows-MCP is still plausible for browser DOM or input actions **after** we validate narrow task scope and authorization. Selecting `NATIVE_GAP` now does **not** mean rewriting mature mouse, keyboard, browser or UIA frameworks; build only a scoped native observation/verification worker and keep a thin adapter boundary.

## Tradeoffs and evidence limitations

- The 44 ms vs 15,478 ms medians come from **different observation scopes** and client startup models; they are not a fair general speed contest.
- The Windows-MCP source has capabilities not exercised in the read-only test, so SDB cannot claim superior capability coverage.
- The test fixture was launched as a temporary native window; no browser/VS Code benchmark was performed. Those are **M1 open items**.
- Live action authorization, target freshness, failure recovery and safe input are **not tested**.
- SDB's own observer can hang on a bad UIA provider and omits control affordances. Both are M1 blockers.

## M0.5 checklist result

| Gate | Status | Evidence |
|---|---|---|
| G-1 | PASS | [Native baseline](M05_BASELINE.md) |
| G-2 | PASS WITH LIMITATIONS | [Upstream source/runtime comparison](M05_UPSTREAM_COMPARISON.md); PyPI/source mismatch identified |
| G-3 | PASS | Connected ChatGPT → Desktop Commander → local SDB read-only test, no manual transfer |
| G-4 | PASS | Recorded `NATIVE_GAP` decision, latency/size/scope/privilege tradeoffs |
| G-5 | PASS | No input; only isolated test fixture; telemetry/control disabled for upstream; no persistent services |
| G-6 | PASS | M1 tasks below and canonical plan updated |

## Immediate M1 execution slices

**M1-A: reliability:** isolated UIA worker with hard wall-clock timeout; `ok`/error JSON envelope; no orphan process. Tests include simulated provider freeze, inaccessible window, limits and strict no-side-effect assertion.

**M1-B: useful affordances:** task-specified window identity, UIA supported-control patterns, limited label/role/ancestry/automation ID hints, privacy tiers and an explicit `unsupported` status. **No input yet**.

**M1-C: coverage:** test native fixture, File Explorer and browser/Electron read-only, with sanitized measurement of execution time, JSON bytes and accessible capabilities. Reconcile any scope expansion with consent.

**M1-D: phase handoff:** design M2 target re-resolution and policy contract, negative tests for focus stealing, duplicate labels and stale targets; no action execution until M2 gate.

## Stop/pivot trigger

If further tests show native inspection cannot be made reliably bounded, or upstream offers equivalent scoped data more cheaply after configuration improvements, revisit `NATIVE_GAP` and switch to `WRAP_UPSTREAM` / `HYBRID`. This is a reversible decision, not an open-ended commitment.

**Current approved milestone:** M1-A reliability, then M1-B/C; M2–M3 actions remain forbidden until their gates pass.
