# SDB architecture decision record

Each decision identifies a choice and rationale. **Accepted** decisions describe our current project direction, not necessarily implemented functionality. Revise through an appended ADR, never silently overwrite history.

## ADR-001: Independent repository, private first

- **Status:** accepted 2026-10-30
- **Decision:** use `SanamRai001/SemanticDesktopBridge`, working copy on E:, separate from Orbit and other projects.
- **Why:** permission clarity, controlled security review, and avoiding accidental modifications to collaborative code.
- **Consequences:** document any external dependency and code-license provenance before reuse.

## ADR-002: Regular ChatGPT Web is the planner

- **Status:** accepted 2026-10-30
- **Decision:** use connected Desktop Commander as existing transport. SDB handles observation and deterministic execution, not a second reasoning model.
- **Why:** matches product goal and avoids dependence on separate Work/Codex sessions or paid inference.
- **Trade-off:** local executor cannot invoke this chat's model autonomously; complex surprises may need a new tool round trip.

## ADR-003: UI Automation Control View and parent-linked JSON

- **Status:** accepted; read-only implementation present
- **Decision:** start with Windows UIA Control View. Return bounded flat nodes with parent IDs rather than screens or a binary tree.
- **Why:** structure is suitable for semantic targeting and reduces transferred data in many applications.
- **Trade-off:** virtualized or custom-drawn controls may be missing; action labels can still leak private content.

## ADR-004: No fork of Windows-MCP / Microsoft UFO yet

- **Status:** accepted 2026-10-30
- **Decision:** benchmark these projects as references. Fork only after a measured gap requires changing upstream internals.
- **Why:** avoids support/merge burden and helps establish where SDB adds real value.

## ADR-005: Fail closed before adding actions

- **Status:** accepted; enforcement planned
- **Decision:** no GUI input until snapshot-scoped targeting, revalidation, app scope, consent and negative tests exist.
- **Why:** an outdated tree or injected UI content could cause the wrong action.
- **Trade-off:** slower early development, lower chance of destructive mistakes.

## ADR-006: Do not copy private Orbit code

- **Status:** accepted 2026-10-30
- **Decision:** use design patterns from Orbit's deterministic QA, file matching and state-machine techniques, but not code without collaborator authorization and license review.
- **Why:** preserve ownership and avoid accidental redistribution.

## ADR-007: Privacy-minimized observation by default

- **Status:** accepted; partially implemented
- **Decision:** only read foreground process metadata and short action-control labels; exclude screenshots, field values, content-item labels and raw clipboard.
- **Why:** privacy risk should scale with actual task need, not with what the Windows API can retrieve.
- **Trade-off:** some tasks will require explicit further permission or visual fallback.

## Pending decisions

- Whether SDB should integrate Windows-MCP through a compatibility adapter or use a native C# / FlaUI process for larger workloads.
- Schema evolution approach for event-driven deltas and scoped state reconciliation.
- Actual approval identity/session mechanism; storage and expiry policies.
- Visual fallback design and what UI data may be captured.
- Public licensing and dependency review if the repository is eventually made public.

Record outcome, alternatives, rationale, evidence and migration implications when resolving each.
