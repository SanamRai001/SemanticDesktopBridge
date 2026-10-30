# M1-A acceptance evidence — bounded read-only UIA observer

**Date:** 2026-10-30
**Phase:** M1-A (worker reliability)
**Scope:** Windows laptop, local source `E:\Projects\SemanticDesktopBridge`; synthetic fault cases and an interactive foreground UIA snapshot. No other application control or UI input.
**Status:** **PASS WITH LIMITATIONS**, pending documentation commit.

## Implemented

- `scripts/observe-ui.ps1`: stable JSON envelope around an isolated Windows PowerShell child running `inspect-ui.ps1`.
- Real child-process elapsed deadline, `Kill()` on timeout and bounded `WaitForExit(1500)` cleanup.
- Asynchronous stdout/stderr capture to prevent pipe-buffer deadlock; **stderr not returned**, no raw UI capture written to temporary files. Stream completion is checked against the remaining observation deadline to avoid an indefinitely blocked read when a pipe remains open.
- Success schema and structure checks: original snapshot version, 32-character snapshot ID, parent ancestry/depth, node bounds, allowed short labels and privacy metadata.
- Typed error codes with sanitized descriptions: `worker_timeout`, `worker_stream_timeout`, `worker_failed`, `worker_no_output`, `output_limit_exceeded`, `invalid_json`, `invalid_observation`, `worker_start_failed`, `worker_cleanup_failed`. The stream timeout branch is implemented but was not fault-injected in the 8-case suite.
- The original raw `inspect-ui.ps1` remains for internal baseline compatibility. **Use the bounded wrapper** for connected-tool invocations.
- Explicit `InternalTestCase` modes load only a bundled synthetic fixture script, never a caller-selected executable.

## Verification on the real connected Windows desktop

Run: `powershell.exe -NoProfile -File .\scripts\test-observe-ui.ps1`.

| Case | Expected outcome | Observed | Runtime |
|---|---|---|---:|
| Real read-only observation | `ok` | PASS | 3,260 ms |
| MaxDepth=0, MaxNodes=1 | One root | PASS | 2,072 ms |
| Forced 60s hang, 700ms deadline | `worker_timeout`, process terminated | PASS | 779 ms |
| Synthetic child exit 17 | `worker_failed` | PASS | 1,030 ms |
| Invalid JSON text | `invalid_json` | PASS | 1,299 ms |
| Invalid parent ID | `invalid_observation` | PASS | 1,294 ms |
| Invalid privacy claim | `invalid_observation` | PASS | 1,341 ms |
| 120,000-char synthetic output | `output_limit_exceeded` | PASS | 1,102 ms |

**Totals:** 8 passed, 0 failed. Independently rerun after bounded stream-drain hardening: 8/8 passing, fresh PowerShell child exit code 0; the original raw observer smoke test also passed. All observed children had exited when checked. Temporary-file leftovers: 0. No screenshots or textbox values were read by the wrapped observer. The suite prints only sanitized case names, error codes, latencies and process-exit status.

An initial local test iteration failed because PowerShell `Start-Process -RedirectStandardOutput` returned a process object without reliable `ExitCode` access. We replaced the launcher with `System.Diagnostics.Process`, redirected both streams in memory asynchronously, and reran the entire suite successfully. Do not reinstate `Start-Process` for the child executor.

## API example (envelope; values illustrative)

```json
{
  "contractVersion": "0.2.0-m1a",
  "ok": false,
  "status": "error",
  "elapsedMs": 779,
  "worker": { "pid": 1234, "exited": true },
  "observation": null,
  "error": {
    "code": "worker_timeout",
    "message": "The UI observation exceeded the deadline."
  }
}
```

On success, `observation` contains the unchanged `0.1.0` UIA snapshot from `inspect-ui.ps1`, which remains snapshot-scoped and read-only.

## Limitations and next gates

1. The timeout is enforced by the **parent observer wrapper** on its worker; launching the old raw `inspect-ui.ps1` directly remains unbounded. This is not a system-wide guarantee against a parent-process crash or forced termination, which may leave descendants until OS cleanup. Windows Job Objects could harden that later.
2. The input is a fixed local inspector; a malicious or broken local worker can emit large data during the configured deadline. The result is rejected above 98,304 UTF-8 bytes, but stdout is currently buffered in memory before enforcing the cap. A bounded streaming reader is recommended before hostile/untrusted worker sources.
3. Worker time reflects fresh PowerShell process startup; compare process reuse/compiled .NET worker only after verifying the privacy and cancellation tradeoffs.
4. Tests used a controlled synthetic fixture and current foreground app, not inaccessible/locked sessions, cross-user windows, alternate DPI, File Explorer/Firefox/VS Code coverage, or COM-provider deadlocks. M1-B/C and additional reliability tests remain.
5. Child stderr is intentionally discarded from user output; local diagnosis requires a controlled synthetic fixture rather than forwarding arbitrary exception text to the model.
6. Authorization, action patterns, window identity and mouse/keyboard execution remain **not implemented**.

**Phase decision:** M1-A basic worker reliability gate passed for the tested process failure modes. Next: **M1-B scoped app/window identity and control affordances**, then M1-C multi-application observations. M1 as a whole is not yet completed.
