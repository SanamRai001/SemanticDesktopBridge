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

---

## Continuation — 2026-10-31: controlled foreground and provider matrix

**Source branch/HEAD at test time:** `feat/m1b-semantic-identity-20261030` / `fb99c89dd855a68f313af7b607231e9bd026fc55`. The test harness was locally modified but not committed; existing SDB production observer scripts remain untouched.

### Why the initial fixture failed

The original suite used `Start-Process`, slept a fixed 1800ms and assumed the synthetic window was ready and foreground. A separate sanitized timing probe observed process startup before a stable foreground GUI. The harness now polls for a GUI class matching the selected **disposable fixture** in the foreground, obtains its PID/HWND/process-start identity and invokes `observe-ui.ps1` with that exact scope. It never instructs Windows to foreground an arbitrary app and never captures a different process on a focus race.

### Actual runtime results

| Test | Outcome | Evidence |
|---|---|---|
| M1-A `scripts/test-observe-ui.ps1` | **8/8 PASS** fresh | Child exited, no child alive and zero temporary worker leftovers, including hang, crash, invalid JSON, invalid tree, privacy and oversized-output cases |
| M1-B `scripts/test-semantic-ui.ps1 -FixtureKind Wpf` | **10/10 PASS in 3 independent runs** | Foreground/identity, duplicate buttons, password redaction, Invoke availability, exact repeat, and four rejection tests |
| M1-B `scripts/test-semantic-ui.ps1` (WinForms) | **8/10 PASS, 2 FAIL** | Same foreground/identity and rejection checks pass; duplicate button and Invoke metadata checks fail |
| WinForms UIA structure diagnostic | **observed**, not a pass | Actual foreground `WindowsForms10.Window.*`; descendants have Win32 classes `WindowsForms10.BUTTON` (3) and `WindowsForms10.EDIT` (1) yet expose `ControlType.Pane` in **raw, control and content views**; no Button roles or Invoke |
| WinApp CLI parity benchmark | **NOT RUN / BLOCKED** | `winapp` not in PATH or global .NET tool list; no installation approved |
| Real Windows UI action, browser, Photoshop, CapCut, Voice | **NOT RUN** | No input/action executor exists in SDB |

### Interpretation and safe stop rule

The WPF fixture demonstrates the observer's correct behavior **when an accessible semantic provider supplies useful controls**. The WinForms test failure is real and must remain visible; adding `AccessibleName`/`AccessibleRole` on the disposable WinForms fixture did **not** improve this environment's managed UIA output, so those exploratory lines were removed. The precise missing UI Automation provider/proxy cause is not proven. Do NOT reclassify `Pane` as `Button` from Win32 class-name guesses, pretend pattern availability or accept a cached `nX` as an actionable reference.

**Current gate:** M1-B is **PARTIAL / HOLD** for cross-framework coverage, despite three WPF fixture passes. The remaining WinForms/provider compatibility issue and unequal/absent WinApp CLI comparison block a general-purpose action decision. No production source code, application state, Windows services or installed packages were changed.

**Next:** when an explicitly approved controlled WinApp CLI test environment is available, compare the **same WPF and WinForms fixtures** at bounded equivalent privacy scope. Separately investigate managed UIA client-side provider registration only if source/real tests justify it. Continue P1 dry-run design without enabling GUI input.
