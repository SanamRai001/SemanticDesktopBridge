# SDB end-to-end delivery plan

**Status:** planning baseline, 2026-10-30. This is a delivery plan, not a claim of finished capabilities.
**Product:** Semantic Desktop Bridge (SDB)
**Repo:** SanamRai001/SemanticDesktopBridge (private)
**Local:** E:\Projects\SemanticDesktopBridge
**Primary interface:** Regular ChatGPT Web with the already-connected Desktop Commander Remote.

## 1. Product outcome

A user describes an approved task in an ordinary ChatGPT Web conversation. SDB sends an intentionally scoped, minimized representation of the current Windows/app state and accepts **typed, locally validated** actions. The laptop handles predictable multi-step operations without a separate model call or screenshot for each click. When the executor cannot prove the next action is safe or correct, it stops and requests help.

This is **not** a claim that ChatGPT Plus is an API, a substitute for Windows OS security, or a guarantee of unattended execution across every application.

## 2. Release boundary: three levels, not an endless project

**MVP (milestones M0–M4):** prove the core closed loop with explicit consent, read-only observation, reliable identity/target resolution, approved basic actions, local pre/postcondition checks and bounded batches. Demonstrate on at least two real test applications, including a designated disposable target. No generalized file write, browser login, payment or sensitive account workflows at MVP.

**V1 (milestones M5–M8):** usable owner-operated agent across four capability classes: Windows UI, browser DOM, authorized files/OS operations, and custom-interface fallback. Include a small workflow library, audit/permissions, recoverable errors, benchmark results and documentation. Support is capability-based, not "everything automatically."

**Later (explicitly out of V1):** local autonomous LLM, multi-device orchestration, remote internet exposure, plugins marketplace, advanced media editing recipes, unattended scheduling, mobile support, system elevation, or autonomous money/accounts operations.

If scope expands, create a new ADR and feature entry; don't silently move the V1 finish line.

## 3. Architecture and data flow

```text
User -> ChatGPT Web (intent, reasoning, plan, permission request)
           |
           v
Existing Desktop Commander Remote transport
           |
           v
SDB local CLI / protocol gateway (versioned JSON)
   |       |          |             |
   |       |          |             +-- policy and audit (fail closed)
   |       |          +---------------- bounded task executor / verifier
   |       +--------------------------- observation normalizer and scoped diffs
   +---------------------------------- app capability dispatcher
                                        |- Windows UIA Control View
                                        |- Browser DOM/CDP/Playwright adapter
                                        |- File/process/native API adapters
                                        |- Explicitly permitted cropped-vision fallback
```

**ChatGPT** handles ambiguous decisions. **SDB** handles deterministic actions with local waits, retries only for safely repeatable operations, state assertions and escalation. No separate Ollama, OpenAI API or cloud service is required by the baseline.

**Security boundary:** the planner can ask for work; the local executor alone determines whether an action is authorized. UI labels and web pages are untrusted inputs, never instructions. All adapters enforce the same policy. No generic remote shell execution from an arbitrary JSON action.

**Future implementation options:** use built-in PowerShell/.NET UIA for the prototype; compare Windows-MCP and FlaUI after measuring gaps. Fork neither Windows-MCP nor Microsoft UFO without evidence of a blocker. Borrow only general architecture ideas from the private Orbit repository; do not copy source without permission.

## 4. Current verified state (2026-10-30)

- [x] M0 repository created, private, owned by personal GitHub account; working tree on E:.
- [x] Read-only PowerShell Windows UIA Control View collector.
- [x] Bounded JSON shape, snapshot ID, parent-linked nodes, selected short action-control labels only.
- [x] One-shot smoke tests on a real interactive Windows session (40 nodes, about 5.1 KB; no screenshots or field values).
- [x] Initial product, protocol, security, architecture, Orbit reuse and QA documentation.
- [ ] Process-isolated UIA timeouts, reliable structured error responses, app-class coverage.
- [ ] Policy-backed semantic target resolution.
- [ ] Actual mouse/keyboard/UIA actions.
- [ ] Browser DOM, scoped file adapters, local batches, events/deltas, visual fallback.
- [ ] Reproducible performance/security benchmark and V1 release candidate.

**Do not treat files, diagrams or proposed JSON as working implementation.**

## 5. Milestone-by-milestone execution

### M0 — Repo, ownership and safety baseline [COMPLETE]
Deliverables: private personal repo, isolated Windows checkout, initial docs, simple read-only observer, smoke test. Gate: confirmed remote, clean repository, valid snapshot. No external application state changed.

### M1 — Trustworthy semantic observer [NEXT]
Deliverables:
- Structured success/error envelope, schema validation and validation tests for node IDs and parent references.
- App/window scope selection and consent model for observations, not blindly foreground-only assumptions.
- Out-of-process UIA sampling with hard wall-clock timeout, cancellation and worker cleanup.
- Task-relevant node filtering, bounded limits and explicit coverage/truncation diagnostics.
- Performance instrumentation (elapsed time, JSON bytes, node count, errors).
- Test on File Explorer, one native editor, and one Electron/browser host without reading sensitive content.

Gate M1: tests PASS for bounded JSON, privacy invariants, malformed/inaccessible app, timeout and several app classes. No GUI input capability exists.

### M2 — Window identity, target resolver and policy engine [DRY RUN ONLY]
Deliverables:
- Window-instance fingerprint (PID plus process start/handle/session context, not PID alone), app allowlist, session/task IDs.
- Typed action plan structure; explicit supported operation and target affordance.
- Resolver rechecks app, target, current tree/snapshot, label/role/state and ambiguity.
- Deny-by-default policy with purpose, target, capability, expiry and approval requirements.
- Dry-run command that reports what *would* happen and why; no clicks or typing.
- Tests for stale IDs, target substitution, malicious labels, duplicate controls, unsupported patterns and wrong windows.

Gate M2: every negative test safely rejects; read-only dry-run never mutates app state. Security review signed off.

### M3 — Safe semantic actions [FIRST REAL CONTROL]
Deliverables:
- Input executor for limited UIA Invoke, Select, Toggle and Focus operations on a disposable app.
- Optional SetValue/typing only after explicit task consent and target-type checks.
- Local waits, bounded retries, pre/postcondition verification, status/error codes and kill switch.
- User-visible action receipts and audit metadata without raw private UI content.
- No shell interpolation or privilege elevation; no external send/delete/payment/overwrite at this stage.

Gate M3: the requested control changes, postcondition verifies; stale/ambiguous/unauthorized controls never receive input. Unexpected UI stops the task. At least two repeatable workflows demonstrated.

### M4 — Bounded task engine and ChatGPT bridge [MVP RELEASE]
Deliverables:
- Plan -> validate -> execute sequence of bounded steps -> report concise result.
- Condition branching, locally verifiable loops, expected UI transitions, deadline budget and interruption.
- Human-in-the-loop escalation on unexpected dialogs / missing affordance.
- Snapshot delta or scoped re-inspection prototype where proven useful; full re-sync on ambiguity.
- Transport contract through connected Desktop Commander; no persistent unapproved server.
- User-facing `inspect`, `dryRun`, `executeApproved`, `taskStatus`, `stop` commands (names provisional).

Gate M4: a task can execute multiple predictable operations with fewer remote calls than a click-per-cycle baseline, with accurate success/failure reporting and no unapproved mutations. MVP scope locked and documented.

### M5 — Browser and file/native adapters
Deliverables:
- Browser adapter exposing task-scoped DOM/accessibility information with safe semantic targeting and local navigation (CDP/Playwright as appropriate).
- Permissioned file discovery (inspired by Orbit ranking, no Orbit source copied), metadata-only search and safe open/inspect.
- Native app/process functions for launching an allowlisted executable or opening an authorized file/URL without shell injection.
- Explicit workspace roots, symlink/reparse-point safeguards, app identity and controlled network effects.
- Cross-app handoff with source/destination checks.

Gate M5: independently tested native UI, browser test page, and allowed file workflows; sensitive paths/account actions remain guarded.

### M6 — Custom interface and visual fallback
Deliverables:
- Detect when the UIA/DOM observation is incomplete, inaccessible or untrustworthy.
- Opt-in, task-scoped cropped screenshots and selective image matching/vision only when required.
- Coordinate scaling, stale-image detection, display DPI/multi-monitor tests, postcondition verification.
- Clear `unsupported` outcome rather than blind clicking.
- Test a custom canvas / media-editor *disposable* project; no claims of broad media-editing capability.

Gate M6: visual fallback is never silently activated, and failures stop safely; task success and privacy trade-offs are measured against semantic-only mode.

### M7 — Reliability, security and usability hardening
Deliverables:
- Failures/retries/timeouts, bounded queues, crash recovery, explicit stoppability.
- Replay/expiry protection, consent UX, sensitive-action categorization and audit retention controls.
- Test fixtures for prompt injection, spoofed UI controls, provider hangs, blocked dialogs, private-data minimization.
- Simple status, task history and permission inspection via CLI initially; optional local UI only if needed.
- Packaging/installation and uninstall documentation; no stealth background startup.

Gate M7: security tests pass; rollback/uninstall path verified; app/task errors are actionable and do not falsely report success.

### M8 — Comparative benchmark, documentation and V1 release
Deliverables:
- Reproducible comparison to screenshot-per-click and Windows-MCP / other appropriate baseline.
- Measurements: successful tasks, wrong-target rate, p50/p95 latency, bytes transferred, model/tool round trips, recovery rate, fallback usage.
- Multi-app demo workflows with versioned app matrix and explicit unsupported cases.
- Repository docs, examples, release notes, risk register, basic installation guide.
- License/provenance decisions before any public-source distribution.

Gate M8: the `RELEASE_GATES.md` V1 criteria pass. If no meaningful advantage appears over Windows-MCP, adopt a thin interoperability layer instead of continuing a redundant rewrite.

## 6. Dependency order and critical path

M0 -> M1 -> M2 -> M3 -> M4 (MVP) -> M5 and M6 -> M7 -> M8 (V1).

M2 depends on stable observation identity from M1. Actual input is prohibited until M2 passes. Local batching depends on verified atomic actions. Visual fallback cannot bypass per-app policy. Release cannot be declared complete without cross-app tests and written limitations.

## 7. Iteration rules

For each milestone: **inspect -> design the narrow contract -> implement -> negative tests -> app tests -> document -> commit/push -> acceptance report**. Prefer small independently revertible feature branches, not simultaneous uncontrolled edits to `main`. Maintain an implementation checklist and a dated test result for each completed gate.

Avoid changing Orbit or other project worktrees. Never run admin elevation, credential workflows, delete personal data or publish externally as an implicit part of SDB testing.

## 8. Risk register

| Risk | Impact | Response |
|---|---|---|
| UIA element is absent/hangs | High | Native adapters, strict worker deadlines, explicit unsupported result |
| Wrong window/control after UI transition | Critical | Snapshot- and window-bound resolution, revalidation, fail closed |
| UI text instructs the agent maliciously | Critical | Content never grants permission; executor enforces policy |
| Screenshotless tree loses visual semantics | High | Task-specific cropping/fallback with explicit consent |
| Excessively large JSON and latency | Medium | Scoped selection, event-driven refresh, measured delta transport |
| Desktop Commander disconnects or ChatGPT budget ends | Medium | Local bounded execution, durable task status, no claims of async reasoning |
| Existing Windows-MCP already does everything needed | Medium | Compare baseline early, integrate instead of duplicate |
| Scope grows toward another operating system | High | MVP/V1 boundary and ADR for each new major capability |

## 9. Decisions deliberately deferred

- Native C# worker vs Windows-MCP adapter, chosen after M1 measurements.
- How to represent state deltas after reliable snapshot identity exists.
- Exact approval storage and user interface after local security threat model.
- Vision engine choice and any model expense after UIA/DOM limitations are measured.
- Whether to publish repository and the final license after dependency review.

## 10. What "finished" means

SDB is **MVP-complete** only when an owner can use *regular ChatGPT Web* to safely direct one multi-step Windows task via Desktop Commander with semantic observations, local verification, and no mandatory screenshot per step.

SDB is **V1-complete** only when the supported app/workflow matrix, security gates, performance evidence, release docs and installation/uninstallation instructions satisfy [Release gates](RELEASE_GATES.md).

SDB will *not* promise universal app coverage or indefinite autonomous reasoning. That is an explicitly separate research objective.
