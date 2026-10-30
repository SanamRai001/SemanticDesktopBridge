# SDB project state

**Updated:** 2026-10-30
**Repo:** `SanamRai001/SemanticDesktopBridge` (private), `E:\Projects\SemanticDesktopBridge`
**Canonical plan:** [Delivery plan](DELIVERY_PLAN.md)
**M1-B development branch:** `feat/m1b-semantic-identity-20261030`, based on `6508d2f`.
**Integration baseline:** `main` at `6508d2f` before M1-B; use `git rev-parse HEAD` to verify latest. This state document does **not** imply M1-B has been merged.

## Product goal

Regular ChatGPT Web uses connected Desktop Commander to request approved, deterministic desktop tasks via a local semantic bridge. No additional LLM or public server. UI content is untrusted and permissions will be enforced locally before any input in M3.

## Accepted architecture

- M0.5 selected native scoped UIA observation; Windows-MCP remains a later optional adapter if benchmarks justify it.
- M1-A provides a read-only bounded worker and sanitized errors.
- M1-B adds a short-lived foreground identity and capability hints **only**. Pattern availability and UI labels are not permission to act.
- M2 must implement authorization, dry-run resolution, approval and stale-target rejection before any input.

## Verified

- M0 repo and original read-only smoke baseline; M0.5 upstream comparison documented.
- M1-A synthetic worker/timeout/JSON/privacy regression remains **8/8 PASS** after M1-B edits.
- Raw inspector smoke test **PASS** with new `0.2.0` snapshot schema.
- M1-B code emits foreground HWND/PID/start-time, per-role UIA pattern hints, sibling index, password metadata redaction and same-parent duplicate-label flags.
- M1-B scope-rejection probes **4/4 PASS**: wrong PID, HWND, process-start ticks, partial scope.

## Incomplete / blocked

- M1-B positive exact foreground scope retry: **BLOCKED**, because foreground changed across separate tool invocations.
- Disposable WinForms duplicate-label/password-field integration: **NOT PASSED**; fixture was opened and visible in UIA, but the OS did not assign it foreground focus. No background-window capture was enabled to circumvent this.
- No M1-B test has proven actual duplicate-label flagging on a live app or password field provider behavior.
- UIA provider completeness/performance varies; child output temporarily buffers in memory; no process-tree Job Object hardening yet.
- M1-C File Explorer/browser/Electron coverage is NOT RUN.
- M1 (whole milestone) incomplete; M2/M3 input authorization/execution not implemented.

## Next

1. Finish the M1-B live foreground fixture gate and identity-repeat positive case without widening observation permissions.
2. Add synthetic ambiguity validation and window-close/focus-change negative tests.
3. Perform read-only M1-C coverage and benchmark, then update [Release gates](RELEASE_GATES.md).
4. Once M1 passes, implement M2 dry-run authorization, not GUI clicks.

## Evidence

[M1-A results](evidence/M1A_RESULTS.md), [M1-B partial result](evidence/M1B_PROGRESS.md), [Protocol](PROTOCOL.md), [Roadmap](ROADMAP.md).
