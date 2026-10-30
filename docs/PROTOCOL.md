# SDB semantic observation protocol

**Version:** current `0.1.0` (implemented); candidate `0.2` features below are design proposals only. **Accepted architecture direction:** [Delivery plan v2](DELIVERY_PLAN.md) and [M0.5 execution](M0_5_EXECUTION.md). No action endpoint is implemented.

## 1. Purpose and transport

SDB presents a task-relevant, parent-linked *n-ary* UIA Control View snapshot to an external planner. Desktop Commander invokes the local one-shot inspector and returns the JSON through the existing connected-tool channel. There is **no HTTP API**, action endpoint, daemon or live event stream yet.

The first version uses a flat `elements` array to avoid deep JSON nesting. Every element's `parentId` points to another element in **the same snapshot**; `n0` is the foreground window.

## 2. Current command

```powershell
powershell.exe -NoProfile -File .\scripts\inspect-ui.ps1 -MaxDepth 2 -MaxNodes 40
```

Parameter bounds enforced by PowerShell: `MaxDepth` 0–5, `MaxNodes` 1–200. Default inspector values are depth 3 and nodes 80. The traversal uses UIA Control View, breadth-first within limits. The current code may block on a slow UIA provider; process timeout isolation is not yet implemented.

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
- On execution errors the current script may throw an error instead of producing a standardized JSON failure response.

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
