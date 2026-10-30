# SDB observation protocol

**Active development version:** snapshot `0.2.0`, bounded wrapper `0.2.0-m1b` (M1-B partial)
**Previous contract:** snapshot `0.1.0`, wrapper `0.2.0-m1a`. The new snapshot version is breaking; consumers must check versions.
**No UI input capability exists.**

## Transport and safety

A normal ChatGPT Web conversation invokes a local PowerShell CLI through Desktop Commander. The supported `scripts/observe-ui.ps1` wrapper starts a separate read-only UIA process, checks its schema, limits its runtime, and returns a sanitized JSON result. There is no web listener, unattended background agent or LLM API.

```powershell
cd E:\Projects\SemanticDesktopBridge
.\scripts\observe-ui.ps1 -MaxDepth 2 -MaxNodes 40 -TimeoutMs 8000
```

The raw `scripts/inspect-ui.ps1` is for internal use only; it has no hard wall-clock deadline.

## Response envelope

```json
{
  "contractVersion": "0.2.0-m1b",
  "ok": true,
  "status": "ok",
  "elapsedMs": 2590,
  "worker": { "pid": 1234, "exited": true },
  "observation": {
    "schemaVersion": "0.2.0",
    "snapshotId": "new-opaque-id-per-observation",
    "source": "windows-uia-control-view",
    "window": {
      "processName": "example",
      "processId": 100,
      "handle": 200,
      "processStartUtcTicks": 638000000000000000,
      "scopeApplied": false,
      "scopeMatched": null
    },
    "privacy": {
      "screenshotsCaptured": false,
      "fieldValuesRead": false,
      "controlNames": "action-controls-only",
      "passwordFieldsRedacted": true,
      "automationIdsRead": false
    },
    "limits": { "maxDepth": 2, "maxNodes": 40 },
    "stats": {
      "nodeCount": 1,
      "skippedNodes": 0,
      "truncated": false,
      "depthLimited": true
    },
    "elements": [
      {
        "id": "n0", "parentId": null, "depth": 0,
        "siblingIndex": 0, "role": "Window", "label": null,
        "enabled": true, "focused": false, "offscreen": false,
        "password": false, "patterns": [],
        "sameParentRoleLabelCount": 1, "ambiguous": false
      }
    ]
  },
  "error": null
}
```

This JSON is illustrative, not a captured Windows state. The actual response also includes `observedAtUtc`. A `scopeApplied=false` observation is **not evidence of an authorization grant**.

## Explicit foreground scope

Observations default to the **foreground window only**, with no arbitrary background-window collection. To require the same window identity on a later read, send **all three** parameters observed previously:

```powershell
.\scripts\observe-ui.ps1 -ExpectedProcessId 100 -ExpectedWindowHandle 200 -ExpectedStartUtcTicks 638000000000000000
```

These sample values are placeholders, not functional IDs. A missing scope field or mismatched process, HWND or process start time produces `status=blocked`, `error.code=window_scope_mismatch`. A foreground switch during sampling yields `window_changed`. No process or window handle is a permanent identifier, and checking identity still does **not** authorize an input action.

A later exact-match read is not guaranteed to succeed: normal Windows focus changes are allowed to invalidate the scope. Caller should stop and re-evaluate, not fall back to a different foreground target.

## Semantic metadata

Each node has a snapshot-scoped `nX` ID, parent ID, depth, sibling index, type/role, enabled/focused/offscreen states, and a limited label for Button/MenuItem/TabItem/CheckBox/RadioButton only (up to 80 chars). Textbox values, document content, list item names, screenshots, and automation IDs are not read.

`patterns` lists discovered UIA **capability hints** for supported roles (Invoke, Toggle, ExpandCollapse, SelectionItem, Value); it is not an executable command list. Availability may vary across UI providers, and no pattern value is fetched.

`sameParentRoleLabelCount` and `ambiguous` flag repeated labeled controls of the same role under the same captured parent. This is only a **local, partial-tree ambiguity signal**. `ambiguous=false` is NOT proof of a safe, unique target.

`truncated` covers the node budget; `depthLimited` indicates the requested depth limit may omit descendants. Some providers virtualize/hide elements. `skippedNodes` counts provider/metadata exceptions. No field can guarantee complete UI coverage.

## Failure semantics

The wrapper returns `status=ok` and `observation` on success, `status=blocked` for window identity mismatch/change, or `status=error` for an inaccessible window and worker errors. Errors include `window_scope_mismatch`, `window_changed`, `window_unavailable`, `worker_timeout`, `worker_stream_timeout`, `worker_failed`, `worker_no_output`, `output_limit_exceeded`, `invalid_json`, `invalid_observation`, `worker_start_failed`, `worker_cleanup_failed`. Child stderr is not sent to ChatGPT.

The parent enforces a time limit and rejects more than 98,304 UTF-8 bytes, though stdout is temporarily buffered in memory. Windows Job Object process-tree cleanup and forced parent termination are not fully tested.

## Future action protocol — NOT IMPLEMENTED

A future M2/M3 action must require a task-specific approval, app/window grant, fresh re-resolution, operation allowlist, timeout, and testable postcondition. A snapshot node ID, matching HWND or advertised UIA pattern alone **never** authorizes an action. No click/type/SetValue APIs exist yet.

## Evidence and status

[M1-A tests](evidence/M1A_RESULTS.md) are 8/8 passing after the schema upgrade. [M1-B partial evidence](evidence/M1B_PROGRESS.md) documents four negative-scope passes and unverified foreground-retry/duplicate-field integration.
