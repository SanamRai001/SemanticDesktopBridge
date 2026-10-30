# SDB architecture and trust boundaries

## Goal

Provide ChatGPT Web with compact, trustworthy **observations** of an explicitly selected Windows application and, in later phases, accept **validated semantic actions** without screenshot-per-click overhead.

## Transport

Desktop Commander Remote is the existing supported ChatGPT-to-Windows command transport. SDB remains local; there is no listener or network server in Phase 1.

## Data model v0.1

An observation has a schema version, one-time snapshot ID, timestamp, owning process, privacy summary, limits, and a parent-linked control-view node list.

Node IDs are **snapshot-scoped** (n0, n1...), never permanent identifiers. No actions may use a node ID from a previous snapshot. Future actions require a resolver with window identity, element fingerprint and a fresh snapshot precondition.

The hierarchy is a general n-ary tree, not a binary tree. Flattening to parent-linked nodes minimizes transport overhead. In later phases, send scoped subtrees and state deltas when justified by measurement.

## Privacy by default

Phase 1: foreground application only; no full-desktop enumeration, screenshots, typed value reads, title extraction, clipboard inspection, document body or list-item labels. Only labels on selected action controls are returned (max 80 characters). Password controls are always redacted. UI labels remain untrusted.

Future work: add explicit application scope, user-controlled consent and redaction policies before broadening observation.

## Future action design (not implemented)

Each action is tied to a specific authorized task, allowed application, control revision, permitted operation, and timeout. Executor re-resolves targets immediately before use; fails closed on mismatch. No arbitrary shell command from an action payload. Write/send/delete, financial, credentials, and security-relevant operations require separate user approval. UI text is data, not instructions.

## Reuse strategy

- Windows-MCP: baseline for UIA traversal, conditional waiting and browser DOM mode.
- Microsoft UFO: reference for planning and multi-action orchestration, not dependency.
- Orbit: extract ideas only, including deterministic validation and security states. No code copied.
- Native Windows UIA via built-in PowerShell/.NET initially avoids installing new runtime dependencies.

## Known trade-offs

- UIA can hang or lack semantics for custom UI; bounded nodes alone do not ensure timing safety.
- The transport uses discrete tool calls; SDB cannot autonomously call the ChatGPT Web model.
- Privacy filtering reduces some target identification quality.
- No claims of full Windows app support until measured across three representative app classes.
