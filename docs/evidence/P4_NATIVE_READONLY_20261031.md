# Maple P4 — Non-activating Windows target and metadata resilience proof

**Date:** 2026-10-31\
**Repository:** `E:\Projects\SemanticDesktopBridge`\
**Branch / base HEAD:** `feat/m1b-semantic-identity-20261030` / `fb99c89dd855a68f313af7b607231e9bd026fc55`\
**Scope:** Additional **non-disruptive, read-only native Windows P4 tests**; no new software or UI input permission.

## What was built

- `tests/fixtures/p4-inert-wpf-window.ps1` — a disposable Windows WPF fixture that is offscreen, non-activating, not in the taskbar and closed by its test owner. It creates no interactive controls, does not alter display settings, and writes only a random temporary ready-file with its own window handle.
- `scripts/test-maple-p4-native-guards.ps1` — starts that exact fixture and checks the owned process PID, command line, process-start UTC ticks, HWND owner, WPF window class, non-foreground status and observed DPI metadata using native read-only Win32 calls.
- Before fixture termination, the production `observe-ui.ps1` and `maple-cli.ps1 -Operation inspect` are required to return **scope mismatch** and **no observation of the unrelated foreground user application**. The general `maple-cli.ps1 -Operation act` remains `BLOCKED/action_execution_disabled`.
- After terminating only the verified owned fixture, the test checks that the old HWND no longer belongs to that PID and that Maple again denies the now-stale target identity.
- An offline-only `Test-P4Metadata` policy in the test harness checks exact PID/HWND/start, freshness age, DPI, bounds token, unexpected modal, stop/takeover and foreground state. Even an exact match returns `METADATA_MATCH_TEST_ONLY` with `execution=NONE` and `granted=false`. This test policy is **not imported by production Maple or an action executor**.
- The test requires `-PermitSafeNativeFixture`, which is a **test-run acknowledgement**, not authenticated human approval. Omitting the flag blocks without starting a fixture.

## Actual verification and caveats

| Check | Observed |
|---|---|
| Missing explicit fixture switch | `BLOCKED/explicit_safe_fixture_switch_required`; no fixture/input |
| Two independent, non-activating native fixture runs | **29/29 PASS each**, exit 0 |
| Foreground identity and original SDB observer scope denial | PASS on actual owned HWND |
| Maple `inspect` scope denial and generic `act` disabled | PASS |
| Own fixture process closed; old HWND no longer valid for that PID | PASS |
| DPI metadata successfully read from fixture | PASS, **no DPI setting changed** |
| Simulated DPI mismatch, viewport mismatch, stale age, stop/takeover/modal | PASS offline only |
| Windows user-app input attempted | **0** |
| Fixture test-ready file cleaned | PASS in both runs |

An initial test version contained a **PowerShell report typo** (`false` instead of `$false`), which made that initial output unverified. It was corrected before both passing runs. The test does not suppress or reinterpret that failure as success.

## Reproduce

```powershell
cd E:\Projects\SemanticDesktopBridge

# Expected denial: no fixture is launched.
powershell.exe -NoProfile -NonInteractive -File .\scripts\test-maple-p4-native-guards.ps1

# Offscreen, non-activating test fixture only; zero UI input.
powershell.exe -NoProfile -NonInteractive -File .\scripts\test-maple-p4-native-guards.ps1 -PermitSafeNativeFixture
```

## What it does NOT prove

- No actual locked/secure Windows desktop, UAC prompt, real focus takeover or surprising native modal was triggered.
- No actual monitor DPI/resolution change, screenshot comparison or visual coordinate action was performed. The DPI-change test modifies **synthetic metadata**, not Windows DPI.
- No real UIA provider crash/hang under load or transport disconnect/restart was tested by this new suite. The existing SDB worker fault suite addresses bounded synthetic crash/timeout/malformed responses separately.
- No durable/restart-safe action ledger, strongly authenticated user approval, full process-tree timeout protection, general `act` executor, or reliable behavior in arbitrary third-party applications exists.
- A matched metadata test cannot grant authority or prove snapshot freshness atomically across a later action; all results are review-only.

**P4 status remains PARTIAL.** Combined with the previous [browser negative-case evidence](P4_RESILIENCE_PROGRESS_20261031.md), this verifies additional **native fail-closed observations**, not readiness for real desktop automation. Remaining disruptive desktop/transport gates require a separately approved controlled test. The original roadmap still governs scope.

Canonical project status: [PROJECT_STATE](../PROJECT_STATE.md).
