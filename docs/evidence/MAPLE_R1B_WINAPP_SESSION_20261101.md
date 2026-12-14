# Maple R1B — actual WinApp CLI observation to shared native-window resolver

**Date:** 2026-11-01
**Scope:** existing ChatGPT Web → Desktop Commander Remote → Maple; **read-only owned fixture**, not real-app authorization.
**Working branch / committed HEAD:** `feat/m1b-semantic-identity-20261030` / `4584d94c8fdf845136aa09e5f4e1afc55d43386f`. Previous unrelated modified and untracked work preserved; no commit, push, merge, dependency install or OS policy change.

## Implementation

- New `scripts/maple-winapp-window-reader.cjs` is a pure sanitizer/adapter. It checks exact process ID, HWND and process-start UTC ticks in **pre- and post-observation attestation**, verifies a unique WinApp root matching the HWND, and delegates freshness/identity to existing `maple-session-core.cjs`. It returns identity and status only; **no labels, titles, elements or user input**. This function **does not itself attest the OS**; forged JS parameters can forge a fixture-style `FOUND`, which is **never authorization**.
- New `scripts/test-maple-winapp-window-reader.cjs`: 20 synthetic checks for wrong process/window/start, multiple WinApp roots, malformed/oversized HWND, stale/future snapshots, no raw text and zero execution authority.
- New `scripts/test-maple-r1b-native-live.ps1` and `scripts/test-maple-r1b-live-receipts.cjs`: hardcoded, disposable offscreen WPF fixture **already in repo**. A specific switch is required to launch it; test checks child PID/command-line/start, WPF HWND and class, signed Microsoft WinApp v0.7.1, **no foreground takeover**, and `winapp ui inspect -w <fixtureHWND> --depth 1 --json` only. After each read, native identity is checked again. Raw WinApp JSON stays in the local test process. Only a sanitized root/identity is passed to the Node resolver; the verifier checks the ten observations and synthetic stale/recycled-start negatives. Cleanup kills only the recognized launched fixture child and removes its owned temporary ready file. The fixture itself has a 30-second failsafe lifetime.
- **Important boundary:** The production `scripts/maple-cli.ps1` **remains foreground-scoped and denies general `act`**. The test's nonforeground WinApp reads are permitted **solely against its known disposable fixture**. No new general background-window inspection or action tool was created.

## Live results

| Run | WinApp scoped reads | Shared-resolver checks | WinApp read p50 / p95 | Full test wall time | Outcome |
|---|---:|---:|---:|---:|---|
| 1 | 10 | 30/30 | 148 / 164 ms | 3656 ms | PASS |
| 2 | 10 | 30/30 | 352 / 515 ms | 8458 ms | PASS |
| 3 | 10 | 30/30 | 239 / 393 ms | 6412 ms | PASS |
| **Total** | **30** | **90/90** | *No pooled percentile computed* | — | **PASS** |

This measurement is for **depth-1, offscreen, simple WPF tree**; no comparable WinApp/Windows-MCP/Firefox benchmark was performed here. The P0B WinApp depth-3 results used different scope and user-interaction conditions; **do not advertise a general speedup**. Desktop Commander call latencies and conversational end-to-end time are not included. No raw window content, input or personal app data was returned. The fixture was confirmed **not foreground at each checked observation**; unrelated foreground changes initiated by the user were neither controlled nor classified.

**Additional verification:** JS adapter synthetic **20/20 PASS**; shared session core **39/39 PASS**; mocked browser reader **16/16 PASS**; restricted safe entry **38/38 PASS**. Existing native P4 negative suite **29/29 PASS**, isolated PowerShell process exit **0**, including production Maple `act` denial. Missing explicit fixture-read switch returns refusal with **0 reads**, exit **1**. PowerShell parse check **0 errors**, nine Node syntax checks passed. Zero user-app input, focus change or leftover owned ready file were observed.

## Failing baselines and small fixes

1. **Initial fixture identity failure:** PowerShell function parameter `$pid` collided with automatic read-only `$PID` (names are case-insensitive). Renamed it to `$ownedProcessId`. No authorization or provider logic changed.
2. **Initial JS bridge failure:** Windows PowerShell piped JSON with leading Unicode BOM `U+FEFF`; `JSON.parse` rejected it. Strip at most one *leading* BOM in the test-only stdin JSON verifier; preserve strict JSON parsing for all other input. Rerun passed.
3. **Cleanup hardening:** on early failure, verify the exact launched process by PID, recorded start tick, script command line and unique ready-file path before stopping it. Do not terminate any other desktop process. The runner now fails its overall receipt if the child does not exit or its owned ready file remains; a separate post-hardening live run passed 10/10 reads, 30/30 checks, and `fixtureCleaned=true`.
4. **Regression harness nuance:** invoking a successful PowerShell `.ps1` after an expected nonzero denial can leave `$LASTEXITCODE` nonzero in the same shell. Retested P4 through a fresh `powershell.exe -File` invocation: 29/29 PASS, **process exit 0**.

## What is and is not proved

**VERIFIED:** The already installed and signed WinApp CLI can observe an exact known owned native window; fresh pre/post owner checks and shared resolver detect the same identity without leaking UI text, assuming the test harness is trusted. Nonforeground read-only fixture input did not change foreground. Existing production foreground policy remains intact.

**NOT VERIFIED:** independent tool-host security, a tamper-proof approval grant, general background-window inspection, actual third-party WinApp behavior, Firefox tab identity/autoplay, locked/UAC desktop, arbitrary UIA provider timeout in this new path, persistent worker performance, or cross-conversation session ownership. Pure adapter inputs can be forged; never promote the fixture's test receipt to real action authority.

## Reproduction

```powershell
cd E:\Projects\SemanticDesktopBridge
node --check .\scripts\maple-winapp-window-reader.cjs
node --check .\scripts\test-maple-winapp-window-reader.cjs
node --check .\scripts\test-maple-r1b-live-receipts.cjs
node .\scripts\test-maple-winapp-window-reader.cjs
.\scripts\test-maple-r1b-native-live.ps1 -PermitOwnedReadOnlyFixture
powershell.exe -NoProfile -NonInteractive -File .\scripts\test-maple-p4-native-guards.ps1 -PermitSafeNativeFixture
```

**Next action (per improved integrated plan):** R1C is **source-only**, initially review what exact Firefox accessibility data WinApp cannot provide and whether Windows-MCP actually exposes stable tab identity. An isolated Python 3.14 runtime or new MCP server needs separate explicit approval. Skip a new dependency if no specific gap is proven. General R2/P4 action-security release remains HOLD.
