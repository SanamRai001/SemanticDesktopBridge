# SDB semantic observation protocol

**Version:** raw snapshot `0.1.0` (implemented), isolated wrapper envelope `0.2.0-m1a` (implemented), and further `0.2` target/action features below are design proposals only. See [M1-A verification](evidence/M1A_RESULTS.md). **Accepted architecture direction:** [Delivery plan v2](DELIVERY_PLAN.md) and [M0.5 execution](M0_5_EXECUTION.md). No action endpoint is implemented.

## 1. Purpose and transport

SDB presents a task-relevant, parent-linked *n-ary* UIA Control View snapshot to an external planner. Desktop Commander invokes the local one-shot inspector and returns the JSON through the existing connected-tool channel. There is **no HTTP API**, action endpoint, daemon or live event stream yet.

The first version uses a flat `elements` array to avoid deep JSON nesting. Every element's `parentId` points to another element in **the same snapshot**; `n0` is the foreground window.

## 2. Original raw snapshot command (internal primitive)

```powershell
powershell.exe -NoProfile -File .\scripts\inspect-ui.ps1 -MaxDepth 2 -MaxNodes 40
```

The raw worker retains `MaxDepth` 0–5 and `MaxNodes` 1–200 (defaults 3 and 80). **Do not invoke this raw command for remote operation:** it has no wall-clock timeout. The supported bounded entry point is described immediately below.

## 2A. Implemented bounded-observer envelope (`0.2.0-m1a`)

The supported entry point for connected ChatGPT/remote-tool invocations is now:

```powershell
powershell.exe -NoProfile -File .\scripts\observe-ui.ps1 -MaxDepth 2 -MaxNodes 40 -TimeoutMs 8000
```

Parameters: `MaxDepth=0..5`, `MaxNodes=1..200`, `TimeoutMs=250..60000`. The private `InternalTestCase` argument selects bundled synthetic fault cases only; it is for QA, **not** an agent action capability.

The wrapper starts the existing read-only inspector as an isolated Windows PowerShell subprocess. A hard deadline stops the child; stdout and stderr are asynchronously drained in memory without logging UI data. The wrapper returns **one JSON object**, even when the child exits unexpectedly, times out, produces malformed JSON, or violates the snapshot/privacy contract.

**Success shape:**

```json
{
  "contractVersion": "0.2.0-m1a",
  "ok": true,
  "status": "ok",
  "elapsedMs": 2029,
  "worker": { "pid": 1234, "exited": true },
  "observation": { "schemaVersion": "0.1.0", "snapshotId": "example", "elements": [] },
  "error": null
}
```

The success example is schematic: a real `observation` contains the entire validated 0.1.0 structure, including at least one root node. A `worker.pid` is diagnostic metadata, not an action target.

**Failure shape:**

```json
{
  "contractVersion": "0.2.0-m1a",
  "ok": false,
  "status": "error",
  "elapsedMs": 779,
  "worker": { "pid": 1234, "exited": true },
  "observation": null,
  "error": { "code": "worker_timeout", "message": "The UI observation exceeded the deadline." }
}
```

Implemented error codes: `worker_timeout`, `worker_stream_timeout`, `worker_failed`, `worker_no_output`, `output_limit_exceeded`, `invalid_json`, `invalid_observation`, `worker_start_failed`, and `worker_cleanup_failed`. A `temporary_cleanup_failed` message remains in the implementation's code table but is not emitted by the current in-memory capture path. Output-stream draining has bounded waits; a descendant that keeps a pipe open is reported as an error, not waited on indefinitely. Error text is deliberately generic; child stderr is **never forwarded** to the model.

Safety constraints: wrapper enforces a 98,304-byte UTF-8 response limit **after** reading stdout, which is currently buffered in memory; the worker can still emit more bytes temporarily. No action methods, user-approval system, window targeting or task execution exist yet. Child cleanup has tests; unexpected termination of the parent process and some COM edge cases remain untested. A raw invocation of `inspect-ui.ps1` bypasses this deadline.

## 3. Implemented snapshot schema (illustrative sample)

```json
{
  "schemaVersion": "0.1.0",
  "snapshotId": "example-single-snapshot-id",
  "observedAtUtc": "2026-10-30T00:00:00.0000000Z",
  "source": "windows-uia-control-view",
  "window": { "processName": "notepad", "processId": 1234 },
  "privacy": {
    "screenshotsCaptured": false,
    "fieldValuesRead": false,
    "controlNames": "action-controls-only",
    "passwordFieldsRedacted": true
  },
  "limits": { "maxDepth": 2, "maxNodes": 40 },
  "stats": { "nodeCount": 2, "skippedNodes": 0, "truncated": false },
  "elements": [
    { "id": "n0", "parentId": null, "depth": 0, "role": "Window", "label": null, "enabled": true, "focused": false, "offscreen": false },
    { "id": "n1", "parentId": "n0", "depth": 1, "role": "Button", "label": "Close", "enabled": true, "focused": false, "offscreen": false }
  ]
}
```

The above is a *shape example*, not a captured state or guaranteed Notepad control layout.

### Field meanings

- `schemaVersion`: immutable contract identifier for parsers.
- `snapshotId`: new random opaque identifier for each inspection; not an authentication token.
- `observedAtUtc`: observation timestamp, not proof that the window remains unchanged.
- `window`: owning foreground process name and PID (PID alone is not a stable identity).
- `privacy`: declared sampling policy, not a substitute for auditing.
- `limits`: requested maximum traversal depth and node budget.
- `stats`: emitted node count, skipped inaccessible nodes, and whether traversal was cut short by node budget.
- `elements[]`: snapshot-local `id`, `parentId`, depth, UIA role, optional short label, enabled/focus/offscreen flags.

Only the following roles may currently carry a label: `Button`, `MenuItem`, `TabItem`, `CheckBox`, `RadioButton`; label is limited to 80 characters and omitted for password controls. **Do not assume labels are safe**: even an action label can contain private information. Textbox values and content-item names are not read.

### Known limitations

- `truncated=false` does not mean all invisible/virtual controls were discovered; depth caps and provider failures can omit content.
- Elements can become stale immediately after sampling. ID `n7` in snapshot A is unrelated to `n7` in B.
- A `role` alone does not imply any action is supported; the implemented snapshot contains **no action affordance list**.
- The raw inspector can still throw an exception instead of returning JSON. The supported `observe-ui.ps1` wrapper converts worker errors into the structured 0.2.0-m1a error envelope.

## 4. Candidate v0.2 extension — NOT IMPLEMENTED

Proposed additions after security and target tests: `windowInstance` with a short-lived identity, `capabilities` for proven UIA patterns, explicit `appScope`, `error` codes, `snapshotRevision` and local timeouts. A future state delta must state which snapshot it depends on and fall back to a complete resync if an event is lost.

### Proposed dry-run request (not an existing endpoint)

```json
{
  "protocolVersion": "0.2-draft",
  "kind": "resolveTarget",
  "taskId": "test-task",
  "expectedSnapshotId": "snapshot-from-current-inspection",
  "target": { "nodeId": "n4", "expectedRole": "Button", "expectedLabel": "Open" },
  "mode": "dry-run"
}
```

`nodeId` alone must never authorize an action. Resolver rules: verify app/window, recapture or re-resolve target, check ambiguity and enabled state, and refuse if stale or mismatched.

### Proposed execution envelope (Phase 3+, not implemented)

A permission-bound instruction must include an approved task, action ID, app scope, target expectation, allowed operation, finite timeout, and postcondition; actions must be idempotent when feasible, and fail closed on ambiguity. Separate authorization is required for deleting, overwriting, sending, payment, credentials and system modifications.

## 5. Protocol evolution rules

- Changes to existing fields or semantics require a new version and contract tests.
- Additive optional fields can be supported only with backwards-compatible parsers.
- Use structural IDs, not absolute pixel positions, for supported semantic actions.
- Never embed screenshots, raw clipboard contents, field values, secrets, network tokens or full document contents in default snapshots.
- Instrument local size/latency and avoid optimization by assumption.

See [Security](SECURITY.md) and [Test plan](TEST_PLAN.md).
