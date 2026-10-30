# M1-B semantic observer — progress and evidence

**Date:** 2026-10-30
**Status:** PARTIAL; not an M1-B acceptance pass
**Branch:** `feat/m1b-semantic-identity-20261030`
**Security:** read-only foreground Windows UIA only. No UI input, screenshots, text-field values, arbitrary background-window capture, or network listener.

## Changes implemented

- Raw snapshot schema advanced from `0.1.0` to `0.2.0`. The bounded parent envelope is now `0.2.0-m1b`.
- Foreground window identity now includes HWND (numeric), PID and process creation time (UTC ticks); a supplied scope requires **all three** values. No identity is considered durable across sessions.
- Explicit-scope mismatch yields `blocked/window_scope_mismatch`; missing foreground window and changed foreground during traversal use `window_unavailable` and `window_changed`.
- Rechecks foreground HWND, PID and process creation time after traversal to avoid mixing two windows.
- Adds per-node sibling index, role-specific pattern *availability hints*, a password flag, sibling-label duplicate count and ambiguity flag.
- The allowed pattern probes are narrow: Invoke, Toggle, ExpandCollapse, SelectionItem and Value (availability only); no pattern's content or textbox value is read. Microsoft cautions that querying *every* supported pattern can be expensive.
- Omitted label types and password controls remain redacted. Automation IDs are not read.
- A disposable Windows Forms test fixture contains duplicate demo buttons and a synthetic password field. The fixture itself does not change application data.

## Verified checks on the connected Windows session

- PowerShell parser: **PASS** for inspector, bounded wrapper, smoke and test files.
- Legacy read-only smoke test: **PASS**, 0.2.0 schema.
- M1-A subprocess/fault suite: **8/8 PASS**, including forced hang cleanup and malformed observations.
- New explicit scope-rejection probes: **4/4 PASS** for wrong PID, changed HWND, altered process-start ticks and incomplete scope.
- An initial unscoped observation returned valid JSON with a 0.2.0 schema and a positive HWND/process identity.

## Unverified / blocked

- **Positive re-observation with the exact same foreground identity**: the second invocation returned `blocked`, likely because the foreground changed between the two CLI calls. It therefore **did not pass**.
- **Duplicate-button and password-style form integration**: the disposable fixture launched successfully and was accessible as an owned window, but it did not become the OS foreground window. SDB correctly remained foreground-only; the live test ended with `fixture-foreground` failing. Neither duplicate detection nor real password-field provider behavior is confirmed end-to-end.
- We did not widen the observer to capture background application content solely to make a test pass.
- This phase has not yet demonstrated reliable semantics for multiple app classes, or permission-backed target re-resolution for actions. Those remain future gates.
- Patterns are read-only *availability hints*, not authorized actions or proof of unique target identity. A snapshot ID or HWND must never authorize interaction.

## Test observations

- The new bounded inspector's semantics were confirmed on the current foreground window.
- An exact-match multi-call retry is inherently susceptible to focus changes: for any later action, re-resolution and approval must happen in one guarded execution transaction after M2 policies, not across loosely connected chat turns.
- Additional API calls for pattern probes increase UIA cost; record timings at M1-C and consider a task-focused subset.

## Next work to close M1-B

1. Build a reliable disposable foreground test harness without broadening observation access, and rerun duplicate/password/affordance and exact-scope cases.
2. Add negative tests for a window closed during sampling and changing foreground mid-traversal.
3. Validate ambiguity metadata against controlled synthetic structures; do not infer safety from labels alone.
4. Keep the default read-only foreground boundary and hand off only after all M1-B gates are demonstrated.

## Source of truth

`scripts/inspect-ui.ps1`, `scripts/observe-ui.ps1`, `scripts/test-semantic-ui.ps1`, `tests/fixtures/semantic-window.ps1`. See [Current project state](../PROJECT_STATE.md) and [Release gates](../RELEASE_GATES.md).
