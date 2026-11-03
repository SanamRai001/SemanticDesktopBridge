# Maple — Computer-use capabilities for ChatGPT Web (evolving Semantic Desktop Bridge)

**Current 2026-11-02 direction:** [Playwright CLI is the selected *candidate* for Maple's next isolated agent-browser trial](docs/BROWSER_ADAPTER_DECISION_AND_PLAN_20261102.md). The installed Playwright **1.64.1** CLI responds to `node tools/browser/node_modules/playwright/cli.js cli --help`, so **no install is needed to evaluate it**. Preserve the SDK for deterministic browser tests; do not create a new browser/MCP server or attach personal Firefox profiles. **B2.1 test-only repeatability is verified:** **10/10 fresh owned sessions and 280/280 checks passed**, with exact pre-click tab checks, observed tab-index reuse without wrong-target action, one independent localhost POST each and no observed session/artifact leaks. [B2.1 evidence](docs/evidence/MAPLE_B21_SERIAL_SESSION_RELIABILITY_20261102.md). However, tab indices/URLs are not durable CDP identities; **crash/restart behavior, external egress restrictions, general action permissions and real music playback remain unverified**. The nearest-rank p50 was **43.7s** per full fixture trial, so **B3 SDK-vs-CLI comparison is next**. Maple's **R2/P4 general action permission gate is still HOLD**. [Canonical project state](docs/PROJECT_STATE.md) tracks what's done; [roadmap](docs/ROADMAP.md) and [release gates](docs/RELEASE_GATES.md) track what comes next. A launched URL is not a finished task.

**ACTIVE direction (31 October 2026):** ordinary ChatGPT Web (supported Voice later) is the reasoning interface; existing Desktop Commander Remote is the bridge; **Maple** is a local, permissioned CLI layer providing scoped Windows `inspect / find / act / verify / stop` operations. No separate chatbot, OpenAI API, Codex, background AI service or Android requirement for the Windows MVP. App-supported scripting, UIA, managed Playwright browser and future targeted screenshots are adapter candidates, not promises of universal automation.

**Current code reality:** SDB's bounded Windows UIA observer and Maple's read-only `inspect/find/plan` CLI remain intact. General `act` is always denied; no trusted local grant broker exists. **P2 has a test-only reversible WPF checkbox action (20/20 trials), and P3 has a test-only Playwright isolated-browser form flow (20/20 trials).** Neither exposes general desktop/browser actions or accesses real user applications. No standalone model or cloud service was added. See [PROJECT_STATE](docs/PROJECT_STATE.md).

**Canonical ACTIVE docs:** [Architecture v4](docs/ARCHITECTURE.md) · [Delivery plan v4](docs/DELIVERY_PLAN.md) · [Roadmap v4](docs/ROADMAP.md) · [Requirements v4](docs/PRODUCT_REQUIREMENTS.md) · [Security v4](docs/SECURITY.md) · [Decisions](docs/DECISIONS.md). [PROJECT_STATE](docs/PROJECT_STATE.md) is the **only project status source**. [PROTOCOL](docs/PROTOCOL.md) separates the implemented read-only SDB snapshot from proposed CLI tools. Older Android/API product plans remain historical sections/ADRs for possible future use.

## A–D permission and creative-workflow demos (fixture-only)

A runnable, **disposable** four-phase demonstration now covers typed tool restrictions (A), cross-process SQLite reservation/UNKNOWN/replay refusal (B), an offscreen owned WPF checkbox with an independently re-observed postcondition (C), and a duplicate-only editable SVG modification (D). It passed **44/44 checks on three full runs**. No Photoshop, CapCut, personal apps or production Maple `act` paths were used.

```powershell
cd E:\Projects\SemanticDesktopBridge

# Expected BLOCKED (no fixture created):
node .\scripts\demo-maple-boundary-phases.cjs

# Test-only; creates and removes owned temporary fixtures:
node .\scripts\demo-maple-boundary-phases.cjs --permit-disposable-demos
```

**Important:** The broker approval is simulated and cannot protect against Desktop Commander or code running under the same Windows account. Early direct UIA toggle attempts also revealed unexpected foreground activation; the final demo uses internal fixture dispatch instead. See [complete evidence, test failures and limits](docs/evidence/MAPLE_FOUR_PHASE_DEMO_20261101.md). P4 real-app release remains HOLD.

## Automatic Maple selection (development-only safe entry)

When a requested task is suited to Maple, I can use the available Maple tools directly rather than asking you to say "use Maple". The `scripts/maple-safe-entry.cjs` development helper supplies a **fixed-root Git summary, offline policy tests and four explicitly allowlisted synthetic/mock code checks**, plus a non-executing task-risk classifier. Running repository tests still executes local code and requires authorization by the current task. It does **not** automatically run in the background or grant permission to edit real applications.

```powershell
# Read-only Maple Git summary:
'{"version":1,"operation":"repo_status"}' | node .\scripts\maple-safe-entry.cjs

# Run one reviewed, fixed-source JS regression suite:
'{"version":1,"operation":"run_checks","suite":"SESSION_CORE"}' | node .\scripts\maple-safe-entry.cjs

# One owner-authorized multi-step project diagnosis (fixed Maple repository):
'{"version":1,"operation":"project_health"}' | node .\scripts\maple-safe-entry.cjs

# FMS-only read-only target discovery: lists candidate worktrees (no test runs):
'{"version":1,"operation":"target_preflight","project":"FMS"}' |
  node .\scripts\maple-safe-entry.cjs

# FMS exact-checkout preflight, NOT execution:
'{"version":1,"operation":"target_preflight","project":"FMS","checkout":"FMS-figma-fidelity-20261031","expectedBranch":"feat/futu-figma-fidelity-20261031","expectedHead":"f303c44554dd9cce31a01507b4f4fb8b4fb1e9a9"}' |
  node .\scripts\maple-safe-entry.cjs

# Full negative tests; includes independent P1B/P1D policy checks:
node .\scripts\test-maple-safe-entry.cjs
```

The safe entry now passes **60/60 checks**, including denial of arbitrary commands/fake approvals, stale reviewed-source fingerprints, test-runner exit/status mismatches and an input deadline for abandoned pipes. For repeated FMS diagnosis, save the first `target_preflight` result's `target.sourceFingerprint` and send it as `expectedFingerprint` alongside the exact checkout/branch/HEAD in the next request; a mismatch returns `TARGET_STALE` without running tests. The digest covers **only eleven reviewed FMS source/test/config files plus Git status**, not the whole repository. [Source-drift evidence and limits](docs/evidence/MAPLE_REVIEWED_SOURCE_FINGERPRINT_20261102.md). Git status uses a single structured Git call rather than three processes; [real-world measurements and parser bug fixes](docs/evidence/MAPLE_DEV_WORKFLOW_AUDIT_20261101.md). The owner-authorized `project_health` operation combines Git state and all four reviewed synthetic/mock **Maple-only** suites into one result ([local evidence](docs/evidence/MAPLE_PROJECT_HEALTH_20261101.md)); it now explicitly returns `fullProjectVerified:false`, `targetScope:MAPLE_FIXED_REPOSITORY_ONLY`. [Cross-project FMS trial](docs/evidence/MAPLE_DIAGNOSIS_V2_FMS_20261101.md) demonstrated why the correct Git worktree and workspace-local test runner must be identified before interpreting any green test. It does not constrain ChatGPT's separate Desktop Commander access and is **not** a trusted execution broker; the production `act` command remains disabled. [Evidence and automatic-use policy](docs/evidence/MAPLE_SAFE_ROUTING_20261101.md).

## Phase 2: owned multi-step browser workflow (test-only)

The [Phase 2 fixture acceptance](docs/evidence/MAPLE_PHASE2_OWNED_BROWSER_WORKFLOW_20261101.md) reuses Playwright 1.64.1 and Maple's read-only session identity for a **local-only** entry → review → confirm flow. It checks bad form data, a definite no-write stock rejection, lost acknowledgment **after** persistence, server-enforced idempotency, stale targets and independent HTTP postconditions. A generic HTTP 409 is **not** proof that retry is safe.

```powershell
cd E:\Projects\SemanticDesktopBridge

# No opt-in: fails closed with zero browser actions:
node .\scripts\test-maple-phase2-browser-workflow.cjs

# Explicitly owned localhost fixture only:
node .\scripts\test-maple-phase2-browser-workflow.cjs --permit-owned-loopback-workflow
```

This is **not** a reusable arbitrary-site browser action API or permission-grant mechanism. Use **direct Playwright for a simple browser test**; Maple identity checks are useful when exact tab/page targeting and stale-session detection matter. General Windows and browser `act` remains on security HOLD.

## Historical SDB Windows prototype

SDB originally allowed a ChatGPT web conversation using connected Desktop Commander to inspect limited Windows UI as compact JSON rather than repeated screenshots. This **working baseline is not a standalone Maple app**.

**SDB is not yet a desktop-control agent.** There is no mouse/keyboard input, GUI action execution, cloud server, authentication service, or model dependency in this first version.

## Original implemented SDB architecture (historical)

```text
ChatGPT Web (planner)
  -> Desktop Commander Remote (existing transport)
    -> local SDB scripts (Windows UI Automation / control view)
      -> compact, bounded JSON snapshot
```

### Run (Windows PowerShell)

```powershell
cd E:\Projects\SemanticDesktopBridge
powershell.exe -NoProfile -File .\scripts\observe-ui.ps1 -MaxDepth 2 -MaxNodes 40 -TimeoutMs 8000
powershell.exe -NoProfile -File .\scripts\test-observe-ui.ps1
powershell.exe -NoProfile -File .\scripts\test-semantic-ui.ps1 -FixtureKind Wpf
powershell.exe -NoProfile -File .\scripts\smoke-test.ps1
```

Run the inspector only when you are comfortable revealing **limited UI metadata** from your foreground application to the invoking tool. By default, it includes application process name, element roles, states, and short labels for selected action controls. It deliberately excludes text field values, window titles, screenshots, and names of content/list items.

## Maple P1 — bounded Windows read-only facade

P1 uses the owner-approved, signed Microsoft WinApp CLI v0.7.1 portable binary at `%LOCALAPPDATA%\Maple\tools\winappcli\v0.7.1\winapp.exe`. **No additional installation is required.** The CLI exposes `inspect`, `find` and intentionally non-executing `act -DryRun` only.

```powershell
# Placeholder identity values: obtain exact foreground PID/HWND/start ticks
# using the existing bounded SDB observation or a controlled fixture.
powershell.exe -NoProfile -NonInteractive -File .\scripts\maple-cli.ps1 -Operation inspect -ExpectedProcessId 123 -ExpectedWindowHandle 456 -ExpectedStartUtcTicks 638000000000000000

powershell.exe -NoProfile -NonInteractive -File .\scripts\maple-cli.ps1 -Operation find -ExpectedProcessId 123 -ExpectedWindowHandle 456 -ExpectedStartUtcTicks 638000000000000000 -Role Button -Label 'Demo Action'

# Always reports DRY_RUN_BLOCKED or BLOCKED. Never clicks or changes the UI.
powershell.exe -NoProfile -NonInteractive -File .\scripts\maple-cli.ps1 -Operation act -DryRun -ExpectedProcessId 123 -ExpectedWindowHandle 456 -ExpectedStartUtcTicks 638000000000000000 -Role Button -Label 'Demo Action'

# Acceptance on disposable windows only:
powershell.exe -NoProfile -NonInteractive -File .\scripts\test-maple-cli.ps1 -FixtureKind Wpf
powershell.exe -NoProfile -NonInteractive -File .\scripts\test-maple-cli.ps1 -FixtureKind WinForms -Quick
```

*These are placeholder IDs, not a real target.* Default output hides even action-control labels. `-IncludeLabels` optionally returns short action-control labels and may disclose sensitive or adversarial UI text; use only with deliberate inspection consent. Text-field values, screenshots, window titles, raw WinApp trees, browser DOM and arbitrary shell/GUI commands are never emitted by the P1 CLI. `find` returns an **observation candidate**, never an authorized action. Changing window focus causes a fail-closed `BLOCKED` result. See [implemented P1 CLI contract](docs/PROTOCOL.md) and [security boundaries](docs/SECURITY.md).

## P1B — Action proposal preview (never executes)

`scripts/maple-cli.ps1 -Operation plan` adds a **review-only** plan for a supported action/expected-outcome pair on a fresh, uniquely matched foreground control. It requires a UUID task ID, `-ActionKind`, `-ExpectedOutcome`, typed role and exact label, and the same full PID/HWND/process-start scope as P1. Example using **placeholder IDs** (not a real app):

```powershell
powershell.exe -NoProfile -NonInteractive -File .\scripts\maple-cli.ps1 -Operation plan -TaskId '12345678-1234-1234-1234-1234567890ab' -ActionKind Toggle -ExpectedOutcome Checked -Role CheckBox -Label 'Sample Option' -ExpectedProcessId 123 -ExpectedWindowHandle 456 -ExpectedStartUtcTicks 638000000000000000
# Offline policy and real disposable-window regression:
powershell.exe -NoProfile -NonInteractive -File .\scripts\test-maple-plan-policy.ps1
```

A valid preview returns `REVIEW_REQUIRED`, not `AUTHORIZED`; execution stays `NONE`. Fake `approved` fields and stale/incomplete/ambiguous targets cannot grant permission. It does not yet monitor real user takeover/stop/replay or issue trusted local approvals. [P1B evidence](docs/evidence/P1B_PLAN_POLICY_20261031.md).

## P1C — local review without granting execution authority

`scripts/maple-local-review.ps1` has an opt-in local confirmation dialog. Default `-Mode Validate` rechecks the proposed action against a *fresh* exact foreground window and returns a sanitized `PREVIEW_VALIDATED` or `BLOCKED`. `-Mode Prompt` displays the requested control/action/outcome for local review and always returns `authorization=NOT_ISSUED` and `execution=NONE`, even after the review button is clicked. A normal dialog cannot prove physical human presence against software running under the same Windows account.

To test safely on **disposable fixtures** without any clicking or application edits:

```powershell
powershell.exe -NoProfile -NonInteractive -File .\scripts\test-maple-local-review.ps1
powershell.exe -NoProfile -NonInteractive -File .\scripts\test-maple-cli.ps1 -FixtureKind Wpf
# Opt-in: briefly displays a synthetic review dialog and lets it auto-expire.
powershell.exe -NoProfile -NonInteractive -File .\scripts\test-maple-cli.ps1 -FixtureKind Wpf -Quick -TestReviewPromptTimeout
```

A real `-Mode Prompt` request requires the exact live PID/HWND/process start time, UUID task ID, action, outcome, role and label; never supply arbitrary current-window details on behalf of an unrelated app. A **P2 fixture-only** toggle was later verified, but general app execution and trusted local approval grants remain **NOT IMPLEMENTED**. [P1C results](docs/evidence/P1C_LOCAL_REVIEW_20261031.md).

## P1D — Broker boundary simulation (not installed or executable)

`tests/broker-state-model.ps1` provides a **test-only, in-memory** state machine for one-time reservation, plan/action binding, expiry, cancel/stop, replay rejection and uncertain outcomes. It is never imported into the live `scripts/maple-cli.ps1` and cannot issue grants or operate Windows controls.

Run the offline test without opening any window:

```powershell
powershell.exe -NoProfile -NonInteractive -File .\scripts\test-maple-broker-model.ps1
```

Verified: 50/50 checks passed in each of three runs, including four concurrent **in-process** simulated reservations (one accepted, three rejected). This is not cross-process persistence, a trusted user-presence mechanism or a real action executor. [P1D architecture and evidence](docs/evidence/P1D_BROKER_BOUNDARY_20261031.md).

**Critical trust limitation:** independent Desktop Commander PowerShell access is outside Maple's rules. A future strongly enforced broker requires a restricted computer-use tool surface, not merely a local dialog and state machine. Do not build an elevated service before proving a reversible fixture action and defining the threat model.

## P2 — First real UIA action (fixture-only verified)

The main-plan P2 gate passed on a **disposable WPF checkbox**, not on a personal application. `scripts/test-maple-p2-fixture-toggle.ps1` launches and owns the test window, verifies exact PID/HWND/process start, class/title, unique enabled checkbox and foreground, then uses signed Microsoft WinApp CLI `toggle-on`/`toggle-off` and independently reads TogglePattern state.

**Verified:** 20/20 reversible cycles, 40/40 independently observed postconditions, zero wrong-target actions observed. Earlier foreground failures blocked with **0 checkbox operations**. `scripts/maple-cli.ps1 -Operation act` remains DENIED. No trusted owner-grant issuer, general UI actions, service or additional dependency was introduced. [P2 evidence](docs/evidence/P2A_WPF_TOGGLE_20261031.md).

To run a safe read-only probe (it may fail closed if the fixture cannot take foreground):

```powershell
powershell.exe -NoProfile -NonInteractive -File .\scripts\test-maple-p2-fixture-toggle.ps1 -Mode Probe
```

The **mutating test-only** command requires explicit `-PermitFixtureToggle` and can optionally activate **only its own fixture** with `-PermitOwnedFixtureActivation`. It should be run only with deliberate approval and while no other important desktop interaction is in progress. Do not reuse it for real apps. The next stage in the [active roadmap](docs/ROADMAP.md) is **P3 managed browser**, not broad desktop input.

## P3 — Isolated Playwright browser fixture (not a general browser agent)

The test-only `scripts/test-maple-p3-browser.cjs` launches an ephemeral HTTP form on `127.0.0.1` and a fresh headless Playwright Chromium context. It uses semantic DOM/accessibility locators, strict origin/path guards, duplicate/stale-control denial and independent local server-state verification. **20/20 independent form trials passed (400/400 checks)**. No personal Firefox/Edge profile or outside website is accessed. [P3 evidence](docs/evidence/P3_ISOLATED_BROWSER_20261031.md).

**Approved tooling update (2026-10-31):** pinned Playwright **1.64.1** in `tools/browser/package.json` and `package-lock.json`. The existing cached Chromium was reused; installation skipped browser downloads and lifecycle scripts. The P3 runner now resolves this local pinned package by default. [Exact install evidence](docs/evidence/TOOLCHAIN_INSTALL_20261031.md).

```powershell
node .\scripts\test-maple-p3-browser.cjs --mode probe
# Test-only: submits one fake local draft
node .\scripts\test-maple-p3-browser.cjs --mode submit --permit-fixture-submit

# Optional session-only PATH helper for official pinned rg, fd and jq:
. .\scripts\use-maple-tools.ps1
rg -n 'P4' .\docs\ROADMAP.md
fd 'test-maple-p4' .\scripts
'{"status":"ok"}' | jq -r '.status'
```

**P4 partial resilience proof:** `scripts/test-maple-p4-resilience.cjs` tests 10 synthetic failure cases including surprising dialogs, hidden/duplicate controls, stale DOM, browser disconnect, navigation timeouts and UNKNOWN after a persisted-but-unacknowledged submit. **30/30 checks passed in three runs.** Real locked-desktop/DPI/UIA-provider crash/restart gates are still open. [P4 evidence](docs/evidence/P4_RESILIENCE_PROGRESS_20261031.md). This browser test is not an OS network sandbox or a general action executor. New installations still require advance permission.

## P4 native non-activating resilience proof

`scripts/test-maple-p4-native-guards.ps1` creates and closes **only its own offscreen, non-activating WPF test window**. It checks that the original SDB observer and Maple's read-only CLI reject that nonforeground window and its stale identity after the fixture process is closed. It tests synthetic DPI, viewport, modal, takeover and stop metadata without changing display settings or using any native input.

Verified **29/29 checks in two separate runs**; zero attempted Windows input. **Real** lock-screen, DPI reconfiguration, user takeover, UIA crash and restart-safe transport gates are still unverified. [P4 native evidence](docs/evidence/P4_NATIVE_READONLY_20261031.md).

```powershell
# No general application operation; synthetic fixture only:
powershell.exe -NoProfile -NonInteractive -File .\scripts\test-maple-p4-native-guards.ps1 -PermitSafeNativeFixture
```

## P4 restart and worker failure simulation (still test-only)

`scripts/test-maple-p4-worker-restart.cjs` launches only owned, short-lived Node test workers and tests worker crashes, local IPC disconnects, exclusive synthetic reservation, UNKNOWN-after-restart, replay denial and cleanup. **33/33 checks ×3 runs**; no real app/GUI/network actions. [Measured evidence](docs/evidence/P4_WORKER_RESTART_REPLAY_20261031.md).

```powershell
# Explicitly synthetic; no actual Windows UIA action
node .\scripts\test-maple-p4-worker-restart.cjs --permit-owned-worker-faults
```

A separate offscreen WPF automation-peer test demonstrated a **real cross-process property-read stall**, bounded termination of its own read-only probe, and successful fresh-client recovery (**13/13 checks ×2 event-synchronized runs**). This is [fixture-only evidence](docs/evidence/P4_UIA_PROVIDER_STALL_20261031.md), not a production observer or third-party provider crash test.

P4 remains PARTIAL for real secure-desktop/UAC, arbitrary UIA-provider crash recovery, real display/user takeover and production durable-ledger behavior. The general Maple `act` interface remains disabled.

## Why not fork Windows-MCP or UFO now?

[Windows-MCP](https://github.com/CursorTouch/Windows-MCP) provides useful existing Windows accessibility and computer-use tools. [Microsoft UFO](https://github.com/microsoft/UFO) is a broader agent research platform. We will benchmark/reuse them after the small SDB protocol proves useful. Forking first would add unnecessary maintenance.

Orbit's private project was reviewed for ideas, but **no Orbit code is included**. Concepts worth adapting later: deterministic verification, bounded execution budgets, file search ranking, fail-closed authorization.

## Important limitations

- This first snapshot is not a DOM and its IDs are valid **only within that one snapshot**.
- Windows UI Automation providers vary; some apps expose incomplete, slow, or inaccessible trees.
- The bounded `observe-ui.ps1` wrapper applies a child-process deadline. The old raw `inspect-ui.ps1` remains unbounded when called directly; parent-process crashes are not yet covered by Windows Job Objects.
- Labels may still contain sensitive information. Treat all returned UI strings as untrusted; do not expose them publicly.
- Do not automatically execute UI actions based on webpage content, chat messages, or labels.
- No unattended background work or persistent daemon is installed.

## Documentation index

**Maple v4 active plan:** [Delivery plan](docs/DELIVERY_PLAN.md), [Roadmap](docs/ROADMAP.md), [Feature catalog](docs/FEATURE_CATALOG.md), [Release gates](docs/RELEASE_GATES.md), [Product requirements](docs/PRODUCT_REQUIREMENTS.md), [Architecture](docs/ARCHITECTURE.md), [Security](docs/SECURITY.md) and [Project state](docs/PROJECT_STATE.md). The [SDB protocol](docs/PROTOCOL.md) remains an implemented Windows read-only snapshot, with a separately proposed Maple task contract. [Test plan](docs/TEST_PLAN.md) and [Developer runbook](docs/DEVELOPMENT.md) describe legacy SDB methods and future review gates.

For history and design rationale, see [Architecture decisions](docs/DECISIONS.md) (including superseding Maple ADRs), the [Orbit reuse review](docs/ORBIT_REUSE.md), the [SDB M0.5 choice](docs/evidence/M05_DECISION.md), and the [October 30 SDB critique](docs/ARCHITECTURE_PLAN_CRITIQUE_2026-10-30.md). The earlier SDB v2 plan is historical, not a parallel Maple roadmap.

**Current implementation:** SDB observer `0.2.0-m1b` (M1-A regressions 8/8; WPF M1-B fixtures 10/10 x3; WinForms SDB remains 8/10); and Maple P1 read-only WinApp CLI facade `maple.cli/0.1`. [P0B comparison](docs/evidence/P0B_WINAPP_COMPARISON_20261031.md) and [project state](docs/PROJECT_STATE.md) record limitations. Maple P1 WPF 24/24 and WinForms focused 10/10 passed. Since then, **P2 reversible WPF and P3 isolated browser fixture tests** also passed, with independently observed fixture postconditions; **general application input, trusted authorization/grant backend, cross-app event deltas and production browser integration are NOT implemented**. See the canonical [project state](docs/PROJECT_STATE.md).

## License

Private prototype. A public open-source license will be selected before publication or outside contributions.
