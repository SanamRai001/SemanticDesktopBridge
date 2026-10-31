# Maple P2A — First reversible Windows UIA action, disposable WPF only

**Date:** 2026-10-31\
**Repository:** `SanamRai001/SemanticDesktopBridge`, local `E:\Projects\SemanticDesktopBridge`\
**Base branch/HEAD:** `feat/m1b-semantic-identity-20261030` / `fb99c89dd855a68f313af7b607231e9bd026fc55`\
**Scope:** Owner-approved first reversible fixture action only. No real application edits, general action executor, grant issuer, service, package install, commit or push.

## What was implemented

- `scripts/test-maple-p2-fixture-toggle.ps1` is a **standalone, test-only action harness**; `scripts/maple-cli.ps1` is unchanged and its `act` operation still returns `BLOCKED/action_execution_disabled`.
- The harness launches exactly `tests/fixtures/semantic-wpf-window.ps1` in its own Windows PowerShell process. It only operates on the fixture checkbox with fixed AutomationId `SyntheticOption`, role `CheckBox`, label `Sample Option` and an expected enabled TogglePattern. It takes no user-provided app path, target HWND/PID or selector.
- Before actions, verify the spawned process PID, start ticks, exact GUI HWND, WPF class, fixed fixture title, child process command line, one enabled checkbox, and one matching WinApp semantic search result. Foreground must match the owned HWND before every action and after return.
- Uses the already installed **Microsoft WinApp CLI v0.7.1** via `ui invoke SyntheticOption -w <owned fixture HWND> --action toggle-on|toggle-off --json`. No mouse coordinates, typing or synthetic clicks.
- Reads each state independently through .NET Windows UIAutomation `TogglePattern.Current.ToggleState`, separate from the WinApp invocation result. Each reversible trial requires **Off -> On observed -> Off observed**; any mismatch is fail-closed.
- `-Mode Probe` is read-only by default. `-Mode Toggle` requires `-PermitFixtureToggle` or fails **before spawning a fixture**. Optional `-PermitOwnedFixtureActivation` is restricted to activating exactly the newly launched WPF test window after checking owner PID, HWND, class, title, command line and enabled target control. It can momentarily change desktop focus; no unrelated window is targeted.
- The harness tracks in-process one-use trial IDs and never retries a possibly executed UIA action. On timeout, unobserved result or focus change after potential input, report `UNKNOWN_AFTER_POSSIBLE_INPUT` and stop; no unconditional retry or blind reversion. The fixture process is disposed/terminated by PID only after verifying its fixture command line.

## Observed test history — include failures

| Test | Actual outcome | Checkbox attempts |
|---|---|---:|
| Missing `-PermitFixtureToggle` | `BLOCKED/fixture_mutation_permission_required`, exit 1 | 0 |
| Initial read-only probe | `BLOCKED/fixture_not_foreground_ready`; test window existed but never foreground | 0 |
| Owned-window focus probe before bug fix | BLOCKED due reserved PowerShell `$PID` name | 0 |
| Owned-window focus probe after correction | **PROBE_VERIFIED**, 5/5 fixture identity/selector/negative checks | 0 |
| First action-enabled attempt | `BLOCKED/foreground_scope_mismatch` after transient foreground match | 0 |
| One-action trial after 3-sample readiness correction | **FIXTURE_VERIFIED 1/1**, 2/2 observed postconditions, exit 0 | 2 |
| Full main-plan acceptance | **FIXTURE_VERIFIED 20/20**, 40/40 independently observed postconditions, exit 0 | 40 |

**Main 20-trial receipt:** `requestedTrials=20`, `completedTrials=20`, `postconditionsVerified=40`, `attemptedFixtureUIAOperations=40`, `checksPassed=5`, `checksFailed=0`, `ownedFixtureFocusAttempts=0`, `executedUserAppAction=false`. Execution finished in approximately 30 seconds. No wrong-target action was observed in this controlled acceptance.

The earlier unstable foreground attempts are **not** presented as passing tests; they led to a three-consecutive-foreground-sample readiness gate without relaxing exact PID/HWND/start checks. The new harness may still fail safely if other software takes focus.

**Fresh regressions after P2 action:** P1D broker-model 50/50, P1B policy 28/28, P1C invalid local review 7/7, and original SDB M1-A 8/8 — all returned exit 0. The general Maple CLI `act` was explicitly exercised and remained denied.

## How to reproduce — only with explicit fixture action consent

```powershell
cd E:\Projects\SemanticDesktopBridge

# Safe default: read-only probe; may BLOCK if Windows doesn't foreground fixture.
powershell.exe -NoProfile -NonInteractive -File .\scripts\test-maple-p2-fixture-toggle.ps1 -Mode Probe

# Intentional test-only checkbox state changes in an owned disposable WPF window;
# optional owned-fixture focus may briefly interrupt desktop foreground.
powershell.exe -NoProfile -NonInteractive -File .\scripts\test-maple-p2-fixture-toggle.ps1 -Mode Toggle -Trials 20 -PermitFixtureToggle -PermitOwnedFixtureActivation
```

Do **not** invoke the mutating command against arbitrary windows, or present it as a general Maple capability. Do not run concurrently with important interactive work, as Windows has one foreground window.

## What this proves — and doesn't

**VERIFIED:** one narrowly scoped UIA-pattern action can be invoked on an owned disposable WPF control and its target state independently observed; 20 controlled reversible cycles completed without observed wrong-target input. Strict foreground checks prevented attempted input during earlier mismatches.

**NOT VERIFIED / HOLD:** authenticated human grants, application-neutral action executor, Web/Voice invocation, real-world app controls, safe elevation/UAC, durable idempotency ledger, process-tree cleanup, stronger Desktop Commander isolation, concurrent hostile tool calls, target replacement under races, crash-restart recovery, browser DOM/Firefox, Photoshop/CapCut or Android. In-process one-use IDs are not durable anti-replay security. The synthetic fixture proof does not make UI automation safe for arbitrary apps.

**Next under the existing roadmap:** P3's separate **Playwright-managed isolated-browser** proof, beginning with read-only/browser-permission planning; no existing Firefox-tab attachment assumed. The P1 approval/grant gap, P4 resilience checks, and constrained ChatGPT-facing tool surface remain release blockers for general actions. Do not invent a new milestone or widen P2 beyond this synthetic checkbox. The owner’s installation-permission rule continues to apply.

Canonical state: [PROJECT_STATE](../PROJECT_STATE.md).
