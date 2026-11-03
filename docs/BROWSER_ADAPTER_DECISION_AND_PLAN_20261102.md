# Maple browser adapter decision and phased implementation plan

**Decision date:** 2026-11-02
**Decision type:** accepted architecture direction, **not** action permission, install approval or completed browser integration
**Canonical implementation status:** [PROJECT_STATE](PROJECT_STATE.md); this document defines boundaries, design choices and future acceptance, not another progress ledger
**Existing plan:** [ROADMAP](ROADMAP.md) P3/P4/P6, [DELIVERY_PLAN](DELIVERY_PLAN.md), [SECURITY](SECURITY.md), [RELEASE_GATES](RELEASE_GATES.md)

## Executive decision

**Select existing Microsoft Playwright CLI as the first agent-oriented browser-controller candidate. Retain the existing Playwright SDK as the deterministic, in-process test/verification engine. Do not fork Chromium or install agent-browser, BrowserOS, another MCP server, browser extension or separate LLM runtime by default.** Do not build a generic natural-language browser executor before an isolated, correct-target, end-to-end proof. The direct tool remains preferable when it already solves a task with less complexity.

**Verified locally at review:** Maple's Windows checkout `E:\Projects\SemanticDesktopBridge` has Playwright **1.64.1** in `tools/browser/node_modules`; the command `node tools/browser/node_modules/playwright/cli.js cli --help` exited **0** and listed `playwright-cli` `open`, `goto`, `snapshot`, `find`, `click`, `fill`, `eval`, `tab-list` and `tab-select`. This verifies **CLI availability/help only**, not a CLI-managed running browser, identity guarantees, network isolation or successful audio playback. Previous **Playwright SDK** isolated-browser tests and the FMS frontend Chromium tests are separate evidence, not CLI integration passes. No new installation, CLI browsing action or personal Firefox-tab control was performed in this research.

**Official reference sources:**
- [Microsoft Playwright CLI](https://github.com/microsoft/playwright-cli) and [CLI sessions reference](https://github.com/microsoft/playwright-cli/blob/main/skills/playwright-cli/references/session-management.md) — per-session browser state, snapshots, commands, dashboard, and cleanup
- [Playwright CLI getting-started](https://github.com/microsoft/playwright/blob/main/docs/src/getting-started-cli.md) — named sessions, use from local Playwright installation
- [Playwright MCP](https://playwright.dev/docs/getting-started-mcp) — structured actions, but arbitrary `browser_run_code_unsafe` is RCE-equivalent and page-provided tools are untrusted
- [agent-browser](https://github.com/vercel-labs/agent-browser) — comparative reference for Rust daemon, stable tab IDs and strict `--pin-tab`, not an adopted Maple dependency

## Why this wins against the two scoped alternatives

| Alternative | Evidence-based advantage | Cost/risk for Maple | Disposition |
|---|---|---|---|
| **Playwright CLI + existing SDK** | Already installed; named isolated sessions, snapshot refs, automation commands, optional dashboard, SDK has native page objects, request interception and rich assertions | CLI commands include unrestricted `eval`, storage/cookie access, upload, CDP attach and network/body inspection; sessions are not grants. CLI tab-selection syntax may be positional and lacks proven immutable per-page binding in Maple. | **First bounded trial**, NO general action release |
| **vercel-labs/agent-browser** | Fast CLI and persistent Rust daemon; source implements persistent CDP-target tab binding, `--pin-tab` stale-tab refusal and action-policy configuration | New runtime/daemon, separate browser-state surface and install/maintenance work; shared CDP risks; policy flags do not independently restrict broad Desktop Commander host methods | **Keep as measured fallback**, install only if Playwright CLI fails a specific acceptance gate |
| **Playwright MCP server** | Convenient native MCP commands and browser-model management | Duplicate server/tool surface when ordinary Desktop Commander can invoke local CLI and Maple already has the SDK; action exposure and trust boundary stay unresolved | **Defer**; no new MCP connection now |
| **Dedicated Chromium fork / agent-only browser** | Potential deeper integrated user-visible sessions | Browser maintenance/security updates, policies, authentication/profile isolation and distribution/licensing burden for little demonstrated need | **Reject for current MVP** |

Sources and license/provenance must be pinned to versions and checked before copying upstream code or redistribution. We are **using installed tools**, not importing upstream source. Do not interpret a GitHub README as proof of runtime behavior on this Windows machine.

## Criticism of the current design and corrections

1. **HTTP-looking numeric task codes cause confusion.** An HTTP `200` means a transport response, not successful user intent; `206` already means Partial Content. Task lifecycle, action submission, final outcome, reason, effect certainty and verification are separate axes. Use explicit enums as the primary wire contract. Numeric/UI aliases are optional and never drive retry.
2. **An action response is not a result.** A browser opened is only `ACTION_ACCEPTED`; a video is `VERIFIED` only if identity and media progression are observed. A successful toast or 201 is not a database postcondition.
3. **A snapshot ref is not durable identity.** Snapshot refs and positional tab indices can become stale when DOM and tabs change. Bind the task to an owned browser/session + explicit page identity and origin. Reobserve before each consequential step; if CLI cannot establish stable page identity, use in-process Playwright SDK or STOP. Do not silently adopt another tab after close/restart.
4. **Browser policies are not a host sandbox.** A CLI allowlist/config does not stop the independently broad Desktop Commander connection from issuing other commands. R2/P4's host-enforced action separation remains a HARD HOLD for general/sensitive actions. An isolated owned-fixture test can be run under narrow explicit task authorization without claiming host isolation.
5. **Unrestricted CLI control is too powerful for an autonomous worker.** Deny by default: arbitrary URL/redirect, `eval`, CDP/remote attach, cookie/storage inspection or persistence, direct file upload/download, raw body/headers, screenshot outside opted-in fixture, web-page MCP tool calls, permission changes, global session kills and unbounded loops. Fixture-only trials use exact local origin, fresh owned session, bounded commands/time/bytes, no inherited personal profile and controlled egress.
6. **No reliable audio = no music completion.** Windows GSMTC previously showed zero Firefox media sessions; it cannot identify the requested YouTube tab or prove audible audio. A future dedicated managed browser may prove player identity/progress/muted state, but hearing or physical speaker output remains a separate, potentially unobservable condition. If blocked, return `NOT_VERIFIED` or `BLOCKED`, never claim played.
7. **No redundant generalized wrapper.** Use direct SDK for finite deterministic tests, CLI for valuable cross-call structured agent observation only. Measure extra process and tool round trips; remove the wrapper if it increases complexity without verified correctness gains.
8. **No background autonomous claims.** ChatGPT can only perform work within active tool-supported execution. Session/dashboard support does not imply Maple can continue reasoning and deliver results after the conversation ends. Any future scheduled tasks need separately supported automation/host design.

## 2026-11-02 challenge review — corrections before B2 execution

**Correction A — browser ownership is not OS/host isolation.** A fresh named Playwright CLI session has useful logical separation, but does not prove it is protected from the same Windows account, other agent tools, or a compromised website. Headless Chromium can still contact the Internet unless network access is independently constrained. The B2 fixture must bind to a dynamically selected `127.0.0.1` port, serve only constant controlled HTML/CSP and an independent state endpoint, never load third-party content, and never claim global egress prevention from observing only the fixture server. Negative off-origin tests must use `about:blank` or another guaranteed no-network target; any unknown navigation aborts the workflow. Do **not** claim the CLI `route` command, page CSP, or a typed wrapper makes a host firewall.

**Correction B — identity must survive only when actually proven.** A CLI snapshot reference and `tab-select 0` can refer to different objects after tab changes. Record session name, snapshot-derived identity, target URL/origin, control uniqueness and command result before each permitted click; reject or re-observe when those are stale. If the CLI cannot keep a stable tab binding, **report the gap**, keep the SDK page-object adapter, and borrow agent-browser's fail-closed pinned-tab design later if measured necessary. Don't compensate by clicking whatever tab is now selected.

**Correction C — an HTTP-like 200 is not Maple task success.** Lifecycle `FINISHED` means no more steps are running, not that the task succeeded. The proposed `completed` boolean is ambiguous: use `verifiedGoal:true/false` in design notes and keep outcome explicitly `VERIFIED | PARTIAL | FAILED | BLOCKED | UNKNOWN | NOT_VERIFIED`. `UNKNOWN` after possible persistence must be reconciled before retry; a missing acknowledgement is not proof of a failed write. Do not deploy this proposed result schema through existing `maple.safe-entry/0.1` until backward compatibility and tests are reviewed.

**Correction D — test correctness, not tooling novelty.** First run one bounded owned trial to establish actual CLI behavior/config/output; only then run a specified ≥10 fresh-context or fresh-session acceptance matrix with accurate trial independence labels. Compare against direct SDK using identical fixture/expected outcomes and measure process spawning overhead. If the CLI adds no correctness/usability win, retain it as a developer convenience without adding an extra Maple action layer.

**Correction E — restricted actions versus real user workflows.** An explicitly owner-authorized, disposable *fixture* test may run under the current Lane A connection; it does not meet independent host-enforcement required to expose a general Maple browser `act` API or to perform consequential logged-in actions. For B2, no profile import, secrets, persistent cookies, background autorun, external target, real user-site actions or global browser-close commands.

## B2.1 serial reliability and positional-tab critique — 2026-11-02

**VERIFIED, fixture-only:** ten individually launched and closed named Playwright CLI 1.64.1 Chromium sessions in two serial batches, **280/280 checks PASS**, ten independently observed localhost POST effects, no leaked sessions/marker-owned temp artifacts. The expanded harness fails closed on a wrong currently selected tab, duplicate accessible controls, navigation away and **numeric tab-index reuse after closing the original tab**; zero action on those stale/ambiguous targets. [B2.1 exact evidence, timings and unverified gates](evidence/MAPLE_B21_SERIAL_SESSION_RELIABILITY_20261102.md). **Nearest-rank p50 43.701s, conventional median 45.8445s, nearest-rank p95 52.126s** across ten end-to-end sessions: overhead now warrants B3 SDK parity/performance testing. This guards a fixture's current tab, **not** an immutable page/CDP target ID across restart/replacement. No external network isolation, orphan-process/restart proof, browser dashboard, music/audio verification or protected host. No package install or general `act` grant. **Next B3**, then B4 task outcome contracts; retain R2/P4 HOLD.

## B2 actual implementation checkpoint (2026-11-02)

**VERIFIED — first disposable owned CLI trial 19/19 PASS**, with explicit user-authorized fixture flag; [detailed runtime evidence and reproducible commands](evidence/MAPLE_B2_PLAYWRIGHT_CLI_OWNED_TRIAL_20261102.md). Installed CLI initially failed because it selected missing system Chrome; temporary isolated config now uses existing bundled Chromium. The first click returned exit 0 but targeted the generic page root, causing no server write; structured unique button ref selection corrected this, and independent server state confirmed **one POST**. Duplicate-label and stale about:blank guards refused to act; arbitrary `eval` never reached CLI; session-specific close/list and owned artifact cleanup passed. A default CLI snapshot-output directory had leaked ten untracked test-generated files; those were verified as trial-owned and cleaned, with future trial output redirected under ignored isolated `artifacts/` ownership. This is **one full test session, not B2's ≥10-session reliability gate**. CLI is still not a protected host sandbox; no external egress isolation proof, personal Firefox, YouTube playback or real user-site actions.

**Next B2.1:** only repeat independently owned sessions/contexts and add tab reorder, close/restart, identity and orphan-process tests; label independence accurately. Then B3 compare direct SDK under equivalent fixture. No install or new framework without demonstrated need.

## Proposed Maple task receipt (design only)

This is a versioned **proposed** contract, not current `maple.safe-entry/0.1` output and not a request to add API compatibility prematurely:

```json
{
  "schema": "maple.task-result/0.1-proposal",
  "taskId": "opaque-task-id",
  "lifecycle": "FINISHED",
  "outcome": "NOT_VERIFIED",
  "actionState": "ACTION_ACCEPTED",
  "reasonCode": "BROWSER_MEDIA_POSTCONDITION_ABSENT",
  "sideEffect": "POSSIBLE",
  "retryDisposition": "RECONCILE_FIRST",
  "target": {"kind": "owned_browser", "scope": "explicit-session-and-origin"},
  "postcondition": {"expected": "correct_video_playing", "observed": "navigation_accepted"},
  "evidence": {"source": "bounded_observation", "identityMatched": false},
  "completed": false
}
```

**Lifecycle:** `PENDING | RUNNING | FINISHED`. **Final outcome:** `VERIFIED | PARTIAL | FAILED | BLOCKED | UNKNOWN | NOT_VERIFIED`. `UNKNOWN` is especially important when a side effect might have happened but the response was interrupted. **Effect certainty:** `NONE | POSSIBLE | CONFIRMED`. **Retry:** `NEVER | RECONCILE_FIRST | SAFE_TO_RETRY` only with proven idempotency/no-effect. A task is complete **only when its declared postcondition is independently verified**; `PARTIAL` is not success. A task result must not pretend that the verifier is independent if it merely re-reads the same UI toast or mocked response.

**Protocol restrictions:** avoid raw secret content, cookies, titles of unrelated tabs, arbitrary screenshot paths, input fields, full DOM payloads or embedded model/page instructions in receipts. Include evidence type, check time, target identity/scope, observed states and limitations. Prefer structured reason codes over HTTP-number analogies. Cross-tool task IDs are correlation, **not** consent grants.

## Phased implementation — one slice at a time

| Phase | Scope, primary work | Acceptance and stop conditions | Permission / release |
|---|---|---|---|
| **B0. Decision + documentation** | Reconcile active docs to CLI selection, record actual installed command, explicit statuses and legacy evidence; no software install or browser launch | Canonical state, protocol, security, roadmap, gates and references agree; markdown links/diff validation pass | **Documentation only**; does not satisfy P4 |
| **B1. CLI capability & baseline** | Read-only verify exact installed CLI version/help and binary provenance, root/session behavior, command/output shapes and workspace artifact paths; choose only pre-reviewed options and own session name | Record CLI version, supported flags, fixture plan, output bounds, cleanup strategy; no persistent profile or personal browser used. Unsupported flags => STOP | May be done with read-only commands |
| **B2. Local owned-browser CLI acceptance** | One disposable loopback HTTP site, fresh named temporary CLI session, isolated browser, restricted origin, basic snapshot and exact-target navigation/interaction, stale/ambiguous and close/reopen refusal, no third-party auth or stored profile | **At least 10** independent trials; zero wrong-target clicks, zero external requests admitted by controlled harness, zero unapproved effects, verify browser/session process cleanup. Explicit negative tests for `eval`, cookie, CDP, arbitrary URL/redirect and off-scope operation (reject before CLI). Do not infer the CLI alone provides a sandbox. | Test-only fixed fixture and explicit scoped authorization; general `act` still HOLD |
| **B3. Direct SDK vs CLI comparison** | Equivalent fixture and same postcondition; measure end-to-end time, CLI/tool invocations, observation bytes, cold/warm resource cost, failures, session restart and correct-target semantics | >=10 comparable runs each; report p50/p95 and wrong-target/UNKNOWN rates separately. **SDK remains default if CLI offers no measurable benefit**; stop adoption or use selectively | Test-only owned local browser |
| **B4. Outcome contract & verifier** | Pure, separately unit-tested lifecycle/reason/effect/retry state machine and bounded receipts. Add an independent read-only server-state check to a fixture workflow. No generic executor | Test `ACTION_ACCEPTED != VERIFIED`, `PARTIAL != success`, stale identity, ambiguous target, lost ACK after committed write, duplicate and timeout, stop/retry refusal. All tests produce real postcondition observations and honest failures | Pure model or owned fixtures; keep external `act` denied |
| **B5. Optional headed/media feasibility** | Only on specific owner consent: isolated owned browser and one public verified video; exact video identity, player paused/mute state, media clock progression, separate OS session/audio check, without personal Firefox profile | Do **not** call it audio verified from page state alone; report `NOT_VERIFIED` if autoplay/browser policy or OS audio evidence prevents confirmation. No remote login, personal profile, extension or global volume/autoplay setting changes | Optional, bounded experiment; requires separate approval and safe host plan |
| **B6. Host boundary decision (R2/P4)** | Test whether actual ChatGPT tool host can expose only narrowly authorized action methods; independent grant principal, exact target, cancellation, replay/UNKNOWN and recovery model | Must demonstrably deny broad command/file/browser bypass **at the host**, not only inside Maple JSON; no approval by website text or same-user click simulation. Failed host restriction => **STOP general-action release** | Existing R2-G2 FAIL, G3–G5 NOT RUN |
| **B7. P6 workflows/release** | Only after B2–B4 and B6: two representative owned workflows with preconditions, bounded steps, outcome receipts, user takeover and teardown; one could involve a real development app on owned isolated data | No wrong-target or unapproved side effects, independently verified outcome, honest UNKNOWN/partial state, process cleanup, measurable parity/better reliability than direct tool, install/uninstall/disposal plan | **NOT AUTHORIZED** until action and host gates pass |

**Execution order:** B0/B1 → B2 → B3/B4 (B4 can be developed as pure logic independently) → optional B5. B6 remains the separate mandatory host gate, **not a dependency on documentation or read-only CLI help**, but absolutely required before general action release and B7. Do not start multiple new frameworks or branch per trivial slice.

## Scope of user-facing success and recovery

- **Music:** `open URL` is `ACTION_ACCEPTED`; `playing` requires exact video identity + advancing media time + unpaused player and appropriate audio evidence. If browser cannot provide that, **report unverified**. No unbounded autoplay retries or hidden clicks into personal tabs.
- **FMS / MIHDineOS tests:** `process exit 0` is not `VERIFIED` unless the specific test receipt and postconditions pass and target source remained stable; compare before/after [reviewed-source FMS fingerprint](evidence/MAPLE_REVIEWED_SOURCE_FINGERPRINT_20261102.md). Current fingerprint covers fixed reviewed files, not all dependencies.
- **Bookings/payments/saves:** browser success toast or HTTP response only proves some client-visible state; check an independent authoritative state and idempotency before confirming or retrying. Never silently repeat a potentially committed write.
- **Stop:** allow clear `BLOCKED`/`UNKNOWN`/`NOT_VERIFIED` instead of risky fallback. Retain explicit user control and avoid taking over a personal browser or closing unrelated processes.

## Development and documentation discipline

Implement only after inspecting **current Git HEAD/status, actual relevant source/test suite, package versions, session and policy boundary**. Preserve existing dirty worktrees; do not install, commit, push, deploy, change persistent OS permissions, start a background service or delete browser profiles without separately scoped approval. Keep one `docs/PROJECT_STATE.md` as status authority. Evidence files record runs; roadmaps and this file are design, not duplicate progress. Update docs and focused tests at milestone boundaries only.

**Next actionable slice:** **B2 owned loopback CLI proof** after B0/B1 docs and read-only capability verification are complete. It must be isolated, finite, reversible and independently verified. If tab identity, origin containment or safe session cleanup cannot be established, report blocker and improve the existing SDK route; do not promote a weaker automation path.
