# SDB development roadmap

## Phase 0 — Repository and safety baseline
- Create isolated local repo under E:\Projects\SemanticDesktopBridge.
- Use personal GitHub, private initially.
- Do not fork Microsoft UFO / Windows-MCP or copy Orbit code.
- No daemon, admin elevation, public port or app control.

## Phase 1 — Semantic observer (current)
- [x] Read-only Windows UI Automation Control View collector.
- [x] Bounded JSON output and metadata minimization.
- [x] One-shot smoke test.
- [ ] Verify behavior on File Explorer, browser and one third-party app.
- [ ] Measure snapshot JSON bytes, latency and UIA provider failure rate.
- [ ] Add process-isolated timeout for unresponsive UI providers.

### Acceptance gate
A single snapshot has valid parent-linked IDs, bounded nodes, no field values or screenshots; smoke test passes on the real Windows PC.

## Phase 2 — Target resolution and dry-run plans
- Explicit application allowlist and snapshot-scoped action references.
- Resolve and verify proposed target without clicking.
- Window identity validation; stale-target and mismatched-process rejection.
- Audit logs, no sensitive text, test fixtures and negative tests.

## Phase 3 — Safe actual actions
- Only harmless approved actions in a designated test app initially.
- UIA Invoke/Select/SetValue where appropriate; no shell interpolation.
- Local waits with timeouts, stop-on-failure, preconditions/postconditions.
- User approval and action-specific authorization.

## Phase 4 — General-purpose workflows
- Browser DOM and native app adapters.
- Reuse or interoperate with Windows-MCP as benchmarks indicate.
- Scoped state deltas, batching, targeted visual fallback.
- Three-app and cross-application workflow evaluation.
- Metrics: task success, wrong-target actions, privacy, bytes, latency, round trips.

## Explicit non-goals for now
New LLM backend, remote public service, automatic startup, unbounded autonomous control, production deployment, Orbit repo changes.
