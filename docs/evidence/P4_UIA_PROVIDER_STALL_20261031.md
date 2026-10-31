# Maple P4 — Controlled WPF UI Automation provider stall

**Date:** 2026-10-31\
**Branch / HEAD:** `feat/m1b-semantic-identity-20261030` / `fb99c89dd855a68f313af7b607231e9bd026fc55`\
**Scope:** Test-only, user-approved progression of safe P4 resilience. No real app access, user desktop focus, native input, locked desktop, monitor changes, dependencies, commits or pushes.

## Purpose and method

The earlier M1-A `observe-ui.ps1` suite already verifies synthetic worker hang/crash/invalid payload handling. This new test independently asks whether a **real out-of-process Windows UI Automation property read can be stalled by an intentionally misbehaving WPF provider**, and whether an owned read-only client process can be stopped without terminating the target fixture.

- `tests/fixtures/p4-slow-wpf-provider.ps1` launches an **offscreen, non-activating, non-taskbar WPF window** in an owned child PowerShell process. A custom `ButtonAutomationPeer.GetNameCore()` writes a test-only `entered.txt` marker and deliberately sleeps **4,500 ms** only while the owner-created `stall.flag` exists. A healthy read returns a fixed synthetic name. This models a slow provider without injecting faults into Windows or an unrelated app.
- `scripts/test-maple-p4-provider-stall.ps1` independently verifies the fixture process's PID, start ticks, HWND owner and absence from foreground. It launches separate STA Windows PowerShell probe processes targeting **only that exact HWND**; probes validate the fixed Win32 window title and unique synthetic AutomationId before reading the custom UIA Name property. No enumeration of user windows, click, focus, text field read or action pattern execution.
- Baseline: healthy provider read returns `HEALTHY_EXACT_PROVIDER_READ`, with `execution=NONE` and no stderr.
- Fault: enable `stall.flag`; launch the separate read-only probe; **wait for the provider's own entry marker** (bounded 8-second startup/entry deadline), then check that the probe remains blocked and terminate **only the exact owned probe process** shortly after that entry. The WPF fixture stays alive.
- Recovery: remove the flag; wait for the fixture's blocked provider call to return; a new out-of-process client successfully observes the same named control. Fixture and probe processes are stopped by exact owned PID/start/command-line checks; temporary files are deleted only within the exact owned temp directory.

This follows Microsoft's documented WPF customization model: [UI Automation of a WPF Custom Control](https://learn.microsoft.com/en-us/dotnet/desktop/wpf/controls/ui-automation-of-a-wpf-custom-control).

## Evidence, including failed attempts

| Check | Observation |
|---|---|
| PowerShell parser | Both new scripts: 0 syntax errors |
| No `-PermitSafeProviderFixture` | `BLOCKED/explicit_fixture_permission_required`, no fixture/input |
| First fixture startup | FAILED due omitted C# references to `System.Xaml` and then `UIAutomationProvider`; both explicitly added |
| First healthy UIA read | FAILED because UIA root name was assumed equal to window title; corrected to check fixed **Win32** title plus exact PID/HWND |
| Windows PowerShell process result | `Start-Process -PassThru` returned null `ExitCode` in this environment even for a healthy probe with correct JSON. Test now requires **actual child exit, bounded redacted JSON response and empty stderr**, rather than assuming an unavailable exit code means failure |
| Original fixed 1,400 ms stall deadline | **1 PASS and 1 FAIL** on repeat; the failed run timed out **before the provider entry marker**, a startup-timing false positive. These attempts do **not** count towards final acceptance |
| Final event-synchronized stall test | **13/13 checks PASS ×2 consecutive runs**, each exit 0 and owned temporary directory cleaned |
| Provider entry before worker kill | PASS: custom UIA provider marker was observed, then the exact owned probe was terminated while still blocked |
| New client after provider delay | PASS: fresh UIA read succeeded |
| Real apps, user foreground, native UI input, DPI change | None performed |
| Final cleanup | One diagnostic-only orphaned temp folder verified (strict UUID name, recent creation, only allowed test files, zero matching running workers), removed; **0 ambiguous folders, 0 remaining** |

### Reproduce

```powershell
cd E:\Projects\SemanticDesktopBridge

# Must deny without launching a fixture:
powershell.exe -NoProfile -NonInteractive -File .\scripts\test-maple-p4-provider-stall.ps1

# Only owned offscreen WPF test fixture and its read-only probe subprocess:
powershell.exe -NoProfile -NonInteractive -File .\scripts\test-maple-p4-provider-stall.ps1 -PermitSafeProviderFixture
```

The successful test JSON uses `status=P4_OWNED_PROVIDER_STALL_VERIFIED`, `checksPassed=13`, `checksFailed=0` and `ownedFixtureCleaned=true`. No raw UIA tree or personal app data is returned.

## Limits / release status

**VERIFIED:** this particular WPF automation peer really delayed an out-of-process accessibility property read; the owned probe was bounded and terminated; target fixture survived; a new client recovered. This is distinct from merely sleeping in a fake worker.

**NOT VERIFIED:** the general production Maple/WinApp CLI observer operating against an arbitrary stuck third-party UIA provider; COM failure handling on locked/UAC desktops; crash of the WPF provider process; other providers (WinForms, Electron, browsers), process-tree ownership against hostile descendants; a secure owner-grant broker; true Desktop Commander transport isolation; real focus takeover, screenshots or DPI changes; durable externally authorized action effects. The tested probe deliberately reads the background **owned fixture** and is not wired into the foreground-only production observer. Its test permission switch is not an authenticated user grant.

**P4 remains PARTIAL.** Continue original roadmap; do not move to P5 or enable general `act` based on this test. Canonical progress: [PROJECT_STATE](../PROJECT_STATE.md).
