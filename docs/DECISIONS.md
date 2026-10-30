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

## Accepted plan revision — 2026-10-30

### ADR-008: Adopt the architecture critique as delivery plan v2

- **Status:** accepted 2026-10-30 by user request to replace the earlier plan.
- **Decision:** `DELIVERY_PLAN.md`, `ROADMAP.md`, `FEATURE_CATALOG.md` and `RELEASE_GATES.md` v2 supersede the v1 delivery sequence recorded at commit `7037f11`. Keep `ARCHITECTURE_PLAN_CRITIQUE_2026-10-30.md` as the rationale/history, not as an alternative active plan.
- **Reason:** v1 delayed upstream comparison until M8, placed the first actual ChatGPT-to-desktop proof too late, and made custom-canvas support an implicit V1 dependency.
- **Consequence:** add M0.5 reuse/transport assessment; first real approved action at M3, bounded workflow MVP at M4, narrower supported V1 rather than universal-app promises.

### ADR-009: SDB is a policy/orchestration layer; benchmark existing tools first

- **Status:** accepted as a direction; final adapter selection pending M0.5 evidence.
- **Decision:** evaluate Windows-MCP before building native UIA action infrastructure. Choose `WRAP_UPSTREAM`, `NATIVE_GAP`, `HYBRID` or `STOP` with measurements.
- **Reason:** we should not replicate capable upstream automation without a concrete gap. Microsoft UFO remains an architectural research reference, not a required runtime or fork.
- **Consequence:** implementation choice is **not predetermined**; no unreviewed upstream install or new public network listener.

### ADR-010: Authorization precedes input, but first proof comes early

- **Status:** accepted.
- **Decision:** M0.5 is read-only, M1 improves observation, M2 enforces task-specific consent, scope, target revalidation and dry-run negative tests; M3 then demonstrates one harmless action from normal ChatGPT Web.
- **Reason:** prove the actual product without weakening the security boundary or spending months on speculative architecture.
- **Consequence:** no click/type handlers until M2 gates pass. SDB policy governs its entrypoints, not arbitrary other Desktop Commander commands.

### ADR-011: V1 capability-based and benchmark-driven

- **Status:** accepted.
- **Decision:** ship tested native Windows UI and one isolated browser workflow plus permitted selected native/file operations; visual fallback is opt-in and may be explicitly deferred after evaluation.
- **Reason:** no desktop automation architecture can guarantee complete control of custom-drawn applications; small verified scope is more honest and maintainable.
- **Consequence:** document unsupported apps; the M4 MVP must demonstrate fewer remote round trips at no worse task success; stop/pivot if these gains cannot be justified.

### ADR-012: Local outcomes and human takeover are first-class

- **Status:** accepted as design requirement, not yet implemented.
- **Decision:** action states distinguish `attempted`, `verified`, `unknown`, `blocked`, `unsupported`, `needs_review`; the user can interrupt and take back input control. Unknown side effects are not blindly retried.
- **Reason:** GUI actions are not transactions; false success and duplicate external side effects are unacceptable.
- **Consequence:** policy/identity/stop/timeout tests block action-enabled release; a task can always end in an honest `unknown` state.

**Traceability:** [Canonical v2 delivery plan](DELIVERY_PLAN.md), [M0.5 execution checklist](M0_5_EXECUTION.md), [Release gates](RELEASE_GATES.md), [Historic critique](ARCHITECTURE_PLAN_CRITIQUE_2026-10-30.md).

### ADR-013: M0.5 chooses scoped native observation over upstream Snapshot default

- **Status:** accepted on 2026-10-30 from measured read-only M0.5 feasibility results.
- **Decision:** `NATIVE_GAP` for SDB's default **task-scoped observer**, with a future optional upstream compatibility adapter. Do not fork Windows-MCP or rewrite general GUI input tooling prematurely.
- **Evidence:** [native fixture baseline](evidence/M05_BASELINE.md) (five samples, 4 nodes each, median 44 ms, 910 bytes); [pinned Windows-MCP runtime comparison](evidence/M05_UPSTREAM_COMPARISON.md) (three local `stdio` snapshots, each 13.4–20.1 sec, 500-element truncation, no image). Because upstream scope and response format differ, these numbers are **not** a fair general performance comparison.
- **Version caveat:** public PyPI `windows-mcp==0.8.8` did not expose `--no-control` despite current upstream source. Safe runtime benchmark used exact Git revision `66690fdbccc08d9688a430d4a84be75349eacd33`, disabled input coordinator/telemetry and exposed only Snapshot (plus read-only ControlStatus). Do not run a default control-enabled server for SDB M1.
- **Why:** default Snapshot traversal covered far more than the disposable target and had large latencies in this setup; the current SDB prototype already provides a narrow observation. Reuse existing action/DOM tools later only after their safety, scope and cost are verified.
- **Consequence:** M0.5 marked PASS WITH LIMITATIONS. M1-A is process-isolated UIA timeout and structured error contract; M1-B/C add affordance hints, privacy and app coverage. M2 authorization precedes any input. Re-evaluate this decision if upstream gains safe app/window-specific snapshots or native worker proves unreliable.
- **Provenance:** [M0.5 decision](evidence/M05_DECISION.md), [canonical plan](DELIVERY_PLAN.md).

### ADR-014: Keep the read-only worker isolated with an explicit deadline

- **Status:** accepted 2026-10-30 for M1-A; broader M1 scope remains incomplete.
- **Decision:** the supported CLI is `scripts/observe-ui.ps1`, which starts the fixed `inspect-ui.ps1` worker through `System.Diagnostics.Process`, streams stdout/stderr asynchronously, kills a worker after a finite deadline, and returns only a sanitized, versioned JSON envelope. The existing `0.1.0` observation remains nested unchanged on success.
- **Why:** a node budget cannot stop a blocked COM/UIA provider. Fault tests showed `Start-Process` with redirected files can produce an unusable ExitCode reference on Windows PowerShell 5.1; the explicit .NET launcher was tested instead.
- **Verified evidence:** [M1-A Windows results](evidence/M1A_RESULTS.md): 8/8 tests, including a forced hang, crash, invalid JSON, malformed parent structure, privacy-flag violation and oversized output; zero child processes alive after tests and zero temp-file residue.
- **Privacy:** the parent does not persist stderr or raw snapshots as diagnostic files. It returns limited sanitized error codes; UI content is returned only in the successful user-initiated observation.
- **Limitations:** fresh PowerShell startup adds about 2–3.3 seconds on the measured success tests; stdout is buffered in memory before size checking. Parent-process abrupt termination and process-tree/Windows Job Object cleanup are not yet tested. The old direct inspector remains unbounded. No mouse/keyboard input was added.
- **Next:** M1-B adds scoped app/window identity and UIA affordance metadata; M1-C tests multiple application classes. M2 approval and target-safety gates remain mandatory before any action.

### ADR-015: Read-only foreground identity and role-scoped UIA hints

- **Status:** provisional implementation in M1-B; integration acceptance is **not complete** (2026-10-30).
- **Decision:** expose short-lived foreground HWND, PID and process start time; allow future read calls to require an exact triple match. Continue to deny background-window inspection. Expose narrowly probed UIA pattern availability hints, sibling order and same-parent duplicate-name flags. Do not expose text-field values, document bodies or automation IDs.
- **Why:** node IDs alone cannot distinguish changed windows or repeated controls. Microsoft documentation cautions that `GetSupportedPatterns()` queries many patterns and is expensive, so per-role checks are preferable for the prototype.
- **Tradeoff:** exact scope is brittle across tool calls when the user's foreground focus changes; this is a safety feature, not a reason to fall back to another window. M2 must re-resolve and authorize before an actual action. Duplicate-label checks only see the bounded captured subtree, not every hidden control.
- **Evidence:** [M1-B progress](evidence/M1B_PROGRESS.md): all four negative scope probes passed; positive exact-scope repeat and live duplicate/password fixture are not verified. M1-B must remain open.
- **Compatibility:** snapshot version changed to `0.2.0` and wrapper to `0.2.0-m1b`, intentionally not silently compatible with earlier schema versions.
