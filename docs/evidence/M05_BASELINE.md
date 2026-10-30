# M0.5 baseline — native SDB UI inspector

**Date:** 2026-10-30
**Status:** measured, read-only and limited to a disposable UI fixture
**Branch:** `feat/m05-feasibility-20261030`
**App class:** test Windows Forms window, spawned under `powershell.exe`, three synthetic child controls (button, checkbox, empty textbox). This is not personal application content.

## Environment

- Windows 11 Home, interactive session.
- Windows PowerShell 5.1.26100.9711, .NET SDK 9.0.203.
- Default Python 3.13.7, uv 0.12.3.
- Local project at `E:\Projects\SemanticDesktopBridge`; free E: space before setup approximately 22.4 GB.
- Foreground test form text: `SDB M0.5 Disposable UI Fixture`; automatically closes.
- SDB command: `scripts/inspect-ui.ps1 -MaxDepth 3 -MaxNodes 80`.
- No UI text fields, screenshots or content-item names transferred to the research output.

## Measured read-only results

| Run | Time (ms) | Returned nodes | JSON bytes | Truncated | Parent references valid | Text values read |
|---|---:|---:|---:|---|---|---|
| 1 | 782 | 4 | 910 | No | Yes | No |
| 2 | 44 | 4 | 910 | No | Yes | No |
| 3 | 29 | 4 | 910 | No | Yes | No |
| 4 | 40 | 4 | 910 | No | Yes | No |
| 5 | 72 | 4 | 910 | No | Yes | No |

**Five-run median:** 44 ms. **Range:** 29–782 ms. **Warm-only median (runs 2–5):** 42 ms. First-run initialization is a significant contributor.

All samples returned `powershell` as the application process (the synthetic Windows Forms fixture). Parent-linkage/uniqueness checks were run locally. Actual UI labels, field values or full trees were not emitted to this research tool; the collector's metadata privacy flag is not proof of comprehensive secret redaction.

## Scope and limitations

1. Only a small fixture was benchmarked at this stage, not File Explorer, Firefox or VS Code.
2. Stopwatch measured an **in-process PowerShell script invocation** within a benchmark PowerShell process; launching a new PowerShell CLI and remote transport may add startup/round-trip overhead.
3. Current inspector has no child-process timeout; a problematic UIA provider could hang despite node caps.
4. No app control, automation IDs/affordances or authorization were tested.
5. Three canonical M0.5 scenarios were **defined**, not all executed: T1 read-only inspection (tested); T2 harmless action + expected postcondition (blocked until M2/M3); T3 wrong-window/unexpected dialog (negative case for M2/M3).

## Transport verified

Regular ChatGPT Web invoked the connected Desktop Commander tool to run the local SDB inspector and received parseable **aggregate JSON results** without any manual screenshot transfer. This proves the one-shot transport path. It does not yet prove a long-running or action-enabled desktop task loop.

## Next

See [Upstream comparison](M05_UPSTREAM_COMPARISON.md), [Decision](M05_DECISION.md), and [M1 proposed work](../M0_5_EXECUTION.md).
