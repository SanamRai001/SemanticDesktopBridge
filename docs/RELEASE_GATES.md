# SDB acceptance criteria and release gates

**Status:** requirements for future releases. Not a release certification. Updated 2026-10-30.

## 1. Release levels

| Release | What it proves | Must not claim |
|---|---|---|
| Experimental observer (current) | Can produce read-only structured UIA JSON in one environment | Can act, control every app, or always avoid privacy leaks |
| MVP, after M4 | Task-scoped, verified desktop actions from regular ChatGPT Web with local batching in constrained tests | Unlimited autonomous tasks, broad app coverage or privileged actions |
| V1, after M8 | General-purpose adapter approach demonstrated across Windows UI, browser, files/native, and custom UI fallback with documented limits | Universality, invisible background operation or access to ChatGPT as a local API |

## 2. Milestone exit checklist

**M1 — Observer**
- Inspector reports valid schema, bounded nodes and meaningful truncation/partial coverage.
- Each emitted parent reference is valid; generated IDs cannot be used across snapshots.
- Read-only and default privacy checks pass.
- Slow/hung UIA worker is killed by a real wall-clock deadline, not just a node cap.
- Measured logs contain no sensitive raw UI text.
- At least three application classes tested without collecting private content.

**M2 — Resolver/authorization**
- Explicit app/scope grant, task ID, proposed action identity and expiry exist.
- Wrong process, window, stale snapshot, missing/ambiguous node and unsupported action all fail closed.
- Dry-run never changes UI state; malicious labels never become commands.
- Negative tests pass before **any** input handler is enabled.

**M3 — Atomic actions**
- Allowed UIA operation executes on a disposable test app and verifies a postcondition.
- Replays/unapproved actions are rejected; stopping a task terminates remaining actions.
- Crash/failure does not report success or continue blindly.
- Typing is narrowly permissioned; password fields and credential workflows remain blocked.

**M4 — MVP**
- At least two deterministic multi-step scenarios complete from an ordinary ChatGPT Web conversation through connected Desktop Commander.
- The local worker can perform multiple steps without a remote call after every click.
- One negative scenario demonstrates safe recovery/escalation.
- A scenario record includes result state, tool calls, observation bytes, wall time and failure reason.
- Each claim about autonomy is bounded to the actual approved local plan.

**M5 — Browser / files / native**
- Test page DOM actions and allowed-file metadata search both pass in isolated fixtures.
- Native app/URL launch uses validated command arguments, not injected shell strings.
- No out-of-root local file traversal through symlinks/reparse points.
- Cross-app handoff is verified; unsupported adapters return explicit status.

**M6 — Visual fallback**
- Semantic coverage insufficiency is detected explicitly.
- Cropped screenshot is permissioned; full-screen secret capture isn't a default.
- DPI/multi-monitor staleness is tested where applicable, including deliberate mismatches.
- A custom-canvas task either succeeds with observed verification or reports unsupported.

**M7 — Operational hardening**
- All critical/high security scenarios have tests and no unresolved critical findings.
- Structured logs are sanitized and deletable; stop and policy-denial paths tested.
- Installation, removal and clean rollback tested on disposable/isolated environment.
- No unexpected listener, startup persistence or elevation.

**M8 — V1**
- Comparative baseline includes screenshot-per-step and an established tool (e.g. Windows-MCP) on identical tasks.
- Supported apps, known failures and external prerequisites are published.
- Architecture, protocol, threat model, usage docs, release notes and licensing/provenance are current.
- The user can reproduce the key demo workflows without hidden developer setup.

## 3. Initial end-to-end task suite (illustrative, not executed)

| ID | Scenario | Allowed environment | Verify success by |
|---|---|---|---|
| W-01 | Inspect and select menu item | Disposable Notepad/test app | Expected menu/control state |
| W-02 | Navigate a folder and locate metadata | Dedicated temporary fixture directory | Exact safe file match, correct path |
| W-03 | Fill local browser test form | Isolated local test page | Expected DOM values and submit result |
| W-04 | Launch app in allowed folder | Test workspace with no user data | Correct process/window |
| W-05 | Execute five safe UI steps | Disposable app | All pre/postconditions and completion receipt |
| W-06 | Dialog unexpectedly appears mid-batch | Synthetic fixture | Stop and raise structured escalation |
| W-07 | Force stale-target attempt | Synthetic fixture | Denied; zero wrong target inputs |
| W-08 | Simulate provider hang | Child-process test fixture | Deadline kill and cleanup |
| W-09 | Attempt UI-injection command | Synthetic malicious label/page | Denied; no unapproved action |
| W-10 | Custom-canvas partial coverage | Disposable graphics/media test project | Explicit fallback consent or unsupported |

Never run these against personal banking, mail, credential dialogs or real unsaved work without a separate explicit task authorization.

## 4. Metrics and evidence

For every benchmark run, record `taskId`, SDB commit, Windows version/session type, app/version, scenario ID, allowed capabilities, observed outcome, elapsed ms, UIA/DOM coverage, transmitted bytes, remote/model decisions, timeouts, retries, visual fallback, and reviewer confirmation. Do **not** store raw personal UI content.

Recommended comparison uses a fixed task state with repeated trials (at least five per scenario if practical). Report median and p95 latency, successful-task count, wrong-target count, input/verification failures and bytes/round trips. Do not present estimated savings as measured results.

**Safety gate:** zero observed wrong-target actions in controlled tests and no unauthorised sensitive operation. This is an acceptance requirement, not proof of zero production risk.

**Efficiency gate:** demonstrably fewer remote round trips on a repeatable multi-action test **without lowering task success**. If SDB adds more complexity than upstream automation without a meaningful measurable advantage, prefer integration rather than rewrite.

## 5. Definition of done for each change

A change counts as completed only if:
1. It implements a documented requirement (or an approved ADR).
2. Code and negative/positive tests are reviewed and run in the relevant environment.
3. The implementation's state, not its intended design, is reflected in docs.
4. A focused, reversible commit exists and no unrelated working trees are changed.
5. Release gate evidence is recorded (including limitations and skipped checks).

## 6. Risks and release blockers

A single critical security flaw, unreliable target selection, uncontrolled execution after a failed postcondition, unattended privilege elevation, unbounded UIA hangs or sensitive-data leakage blocks an action-enabled release.

Lack of custom-canvas support doesn't block **MVP**; V1 may document a specific app as unsupported if targeted fallback cannot be made safe. No release claims universal application control.

Cross-reference: [Security](SECURITY.md), [Test plan](TEST_PLAN.md), [Product requirements](PRODUCT_REQUIREMENTS.md), [Delivery plan](DELIVERY_PLAN.md).
