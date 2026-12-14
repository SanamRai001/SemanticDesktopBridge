# Maple P1 read-only facade — verification (2026-10-31)

Branch: `feat/m1b-semantic-identity-20261030`; base HEAD `fb99c89`. Verified on Windows 11 with the previously approved Microsoft WinApp CLI v0.7.1. No packages installed in this phase, no application input, and no commit or push.

## Implemented

`scripts/maple-cli.ps1` implements bounded `inspect` and `find` of the current exact foreground window. The caller must provide PID, HWND and process start ticks. WinApp's read-only JSON is reduced to allowlisted action-control roles; labels are hidden unless `-IncludeLabels` is supplied. Findings are observation candidates, not permission to act.

`act` without dry-run is rejected immediately. `act -DryRun` can evaluate a selector but always denies execution because no local approval issuer exists. No GUI action command is implemented. Output uses `maple.cli/0.1`; response size, node count, depth and execution time are bounded.

## Actual tests

| Test | Result |
|---|---|
| Full WPF synthetic window acceptance | **24/24 PASS** |
| Focused WinForms synthetic window acceptance | **10/10 PASS** |
| Full WinForms first trial | **18/21**; acceptance FAILED on focus changes |
| Full WinForms second trial | **12/21**; acceptance FAILED on focus changes |
| PowerShell parser checks | **0 errors** |

Test file: `scripts/test-maple-cli.ps1`. Commands: `powershell.exe -NoProfile -NonInteractive -File .\scripts\test-maple-cli.ps1 -FixtureKind Wpf` and `-FixtureKind WinForms -Quick`.

The full WinForms suite experienced foreground changes. Maple correctly returned `BLOCKED/window_scope_mismatch` instead of inspecting other applications; this is not a full-suite pass. WPF verified wrong identity denials, default label hiding, dummy password exclusion, duplicate control ambiguity, incomplete-tree rejection, safe JSON fields and disabled dry-run execution.

## Remaining gates

No real user application was inspected in P1. No user-grant issuer, action postcondition verifier, stop/takeover runtime, browser adapter, creative-app automation, or Voice test exists. Input-enabled work requires separate approval and tests. Bounded stderr memory and process-tree cleanup remain unverified.

Canonical progress: [PROJECT_STATE](../PROJECT_STATE.md).
