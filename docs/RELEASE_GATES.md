# SDB release gates v2 — accepted checks

**Updated:** 2026-10-30 | **Status:** official prospective criteria, *not* evidence that they have passed.

## Evidence standard

Each gate needs: commit SHA, app/version/session fixture, actual input/scopes, commands, outcome, negative cases, bounded elapsed time, payload/tool calls when available, and sanitized reproduction evidence. Differentiate `NOT_RUN`, `PASS`, `FAIL`, `SKIPPED` and `BLOCKED`. No implementation may self-certify with only a typecheck or unverified narrative.

## M0 — Existing probe [PASSED, LIMITED]

- Private SDB repo exists; local E: checkout; read-only PowerShell inspector.
- Real desktop smoke response: 40 UIA nodes, ~5.1 KB; no screenshot or textbox values.
- **Not covered:** all app classes, UIA hangs, input, authorization, or end-to-end task completion.

## M0.5 — Reuse and transport proof [PASS WITH LIMITATIONS]

**Actual evidence:** [baseline](evidence/M05_BASELINE.md), [upstream comparison](evidence/M05_UPSTREAM_COMPARISON.md), and [gate decision](evidence/M05_DECISION.md). The comparison was **not equal scope**; cross-app and any action-enabled testing remain pending.

- Three canonical disposable task definitions, including unexpected-state case.
- Read-only side-by-side SDB/Windows-MCP or justified unavailable baseline: installed dependencies, source/version/license, control accessibility and observed response size/time.
- Verified ChatGPT Web -> Desktop Commander -> local SDB *read* integration (existing basic probe demonstrated; record fresh baseline).
- Explicit `WRAP_UPSTREAM`, `NATIVE_GAP`, `HYBRID`, or `STOP` decision with tradeoffs.
- No real GUI input during this phase.

## M1 — Observer and capability representation [IN PROGRESS; M1-A PASSED]

**M1-A evidence:** [Eight passing worker and fault cases](evidence/M1A_RESULTS.md) cover bounded process execution, error envelope, node/privacy rejection and cleanup. **M1-B is partial:** [four rejection checks passed](evidence/M1B_PROGRESS.md), but exact-scope positive retry and live duplicate/password fixture did not pass. M1-C app coverage and explicit observation permission tiers remain NOT RUN.

- JSON schema validated, bounded outputs and correct parent structure. `partial`/truncation distinguished from complete.
- Hard process timeout verified against a simulated unresponsive provider; cleanup tested.
- App/window identity and capability/affordance metadata; no assumption role guarantees supported action.
- Privacy tiers default to no content/values/screens; deliberate consent for more sensitive observation.
- Three app classes measured; UI provider failures return structured, non-sensitive errors.
- No actual UI action execution present.

## M2 — Authorization and dry-run targeting

- Allowlisted app/window/session/task scope and expiring authorization.
- Stale snapshot, focus change, multiple matches, wrong process, unsupported pattern and malicious UI text all safely denied.
- Dry-run cannot send mouse/key events or mutate apps.
- Trusted approval is tied to exact task/action, not "approve latest" or text inside UI.
- Explicit stop/takeover state; negative tests pass before enabling M3.

## M3 — First real guarded action [EARLY PROOF]

- One harmless action executed from **regular ChatGPT Web** through Desktop Commander and SDB in a disposable test app.
- Fresh app/target revalidation, approved request, expected postcondition and a verified result.
- Wrong-target/stale-target test performs **zero incorrect inputs**; unexpected dialog pauses safely.
- Human takeover and cancellation demonstrated. No UAC/elevation/real-account operations.
- Distinguishes `attempted` vs `verified` vs `unknown`; uncertain external/irreversible actions never blindly retried.
- If the bridge cannot work end-to-end, do **not** proceed to more adapters.

## M4 — MVP local workflow

- Two multi-step workflows from normal ChatGPT Web, with local conditional waits and bounded execution.
- Each step has scope, precondition, deadline, postcondition and safe stop.
- Fewer ChatGPT/tool round trips than click-by-click on identical tasks **without reducing success**.
- No unexpected inputs after human takeover, disconnection or failed verification.
- Report task outcome accurately; unsupported operation is not treated as success.

## M5 — Browser and allowed native operations

- Isolated browser DOM fixture is runnable through a restricted origin/browser profile.
- Safe native app launch and authorized-file metadata/search on a scoped root.
- Reject out-of-root symlink/reparse traversal, unsafe shell string and unrelated website origin.
- A browser logged-in session does not automatically confer authority to change accounts or send messages.

## M6 — Targeted visual fallback [CONDITIONAL]

- A real semantic accessibility gap and user task justify image fallback.
- Cropped/captured region uses explicit consent, scope and expiration; no silent whole-screen fallback.
- Verify visual-to-action targeting under DPI/monitor/focus changes and detect stale image.
- If unsupported, record clear unsupported outcome and defer rather than force unsafe automation.

## M7 — Reliability, permissions and packaging

- Tests cover provider hang, locked/elevated window, focus-steal, user takeover, transport disconnect, rollback and restart.
- Process cancellation/kill switch; action logs sanitize secrets and have deletion/retention controls.
- No unintended network listener, autostart, admin elevation, or persistent injected hooks.
- Clean install, update and uninstall in a disposable Windows test environment.

## M8 — V1

- Supported task matrix includes native Windows UI and at least one isolated browser workflow.
- Reproducible task comparisons: screenshot-per-step vs chosen upstream baseline vs SDB.
- Metrics: success, wrong-target count, p50/p95 wall time, bytes, tool rounds, interventions, stale-target/errors/unsupported responses.
- Current architecture/PROTOCOL/SECURITY/README/user guide, known limitations and dependency/license provenance.
- Release decision `SHIP_V1` / `RESTRICT_SCOPE` / `WRAP_UPSTREAM` / `STOP`, supported by actual evidence.

## Release-wide red lines

An action-enabled release is blocked by known critical security flaw, ambiguous/wrong targeting, false-success results, unbounded UIA worker, unsafe retry after uncertain side effect, or absent user interruption.

**Safety goal:** zero wrong-target inputs in controlled acceptance tests (not a guarantee of zero production risk).
**Efficiency goal:** fewer remote model/tool decisions at comparable or better task success. No arbitrary % claimed before measurements.

See [Canonical plan](DELIVERY_PLAN.md) and [Security](SECURITY.md).
