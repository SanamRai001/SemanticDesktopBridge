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

---

## Maple v3 superseding product and architecture decisions (2026-10-31)

These ADRs update the **future product direction** without rewriting historical SDB test evidence. Where they conflict with earlier Windows-only assumptions (especially ADR-002, ADR-008, ADR-011 and the old M0–M8 roadmap), the newer Maple direction prevails **for future work only**. Do not infer that any planned feature has been implemented.

### ADR-016: One personal-first assistant; Android and Windows equally capable

- **Status:** product direction confirmed by owner, 2026-10-31. Engineering implementation pending.
- **Decision:** one Maple UI per platform; both devices can originate and receive tasks, with locally enforced permissions; text and push-to-talk from either; sideload-first Android, open-source-first intent. A background Windows MCP/agent can be a managed dependency, not an extra UI the user manually opens for each action.
- **Supersedes:** ADR-002's assumption that regular ChatGPT Web is the mandatory planner and the old Windows-only MVP milestone definition. ChatGPT product connectors remain a separate optional way to test SDB; they are not Maple's runtime.
- **Consequence:** first slice must prove an Android-native local action **and** authenticated Android-to-Windows read. Windows-to-Android and actual mobile-data cross-network follow as explicit separate gates.

### ADR-017: Typed native capabilities and target-side authorization

- **Status:** accepted security/product requirement; implementation proposed.
- **Decision:** native Intents/APIs first, reusable existing MCP adapters second, task-scoped UI automation only when justified. Common versioned actions include task/action IDs, originating and target device, allowlisted capability, typed parameters, expiry, local grant, idempotency/replay protection and an executor-observed postcondition. The model cannot grant itself tools/permissions or inject general shell commands.
- **Evidence:** SDB M1-A verified isolated read-only UIA worker and M1-B partial scope hints; no actions implemented. Earlier ADR-003/005/007/012/013–015 remain useful and in force for Windows UI.
- **Tradeoff:** no universal click-anything promise; explicit UNSUPPORTED or UNKNOWN is an allowed end state.

### ADR-018: Desktop Commander integration before fork; hosted standalone client not established

- **Status:** **PROPOSED** integration selection, pending read-only auth/contract proof.
- **Decision:** test the documented hosted Remote MCP endpoint from an independent authorized MCP client before relying on it. Its public docs mention custom clients and OAuth; this chat's working connector is **not proof of a supported Maple OAuth client**. The hosted service implementation is proprietary; do not fork/copy its backend or proprietary manifests. The local `@wonderwhy-er/desktop-commander` MCP is MIT licensed and a legitimate alternative.
- **Alternatives:** (A) hosted MCP adapter if independently supported and grants adequately constrained; (B) local MIT MCP behind a narrowly permissioned Maple adapter plus authenticated replaceable transport; (C) fork MIT component only for proven upstream gaps; (D) rewrite full remote/file/terminal engine — rejected for MVP.
- **Tradeoff:** hosted relay offers ready cross-network connectivity but creates dependency, cost/quotas and broad tool-permission risk. Local MCP avoids proprietary hosted reliance but Maple must securely connect devices. Transport cannot be silently switched without user authorization.
- **Sources:** https://github.com/desktop-commander/remote-desktop-commander ; https://github.com/desktop-commander/remote-desktop-commander/blob/main/LICENSE ; https://github.com/wonderwhy-er/DesktopCommanderMCP ; https://github.com/wonderwhy-er/DesktopCommanderMCP/security ; https://desktopcommander.app/pricing/ .

### ADR-019: Android native-first, Accessibility conditional, Shizuku deferred

- **Status:** Android native-first and sideload-first confirmed by owner; specific Android UI adapter not selected.
- **Decision:** use supported native intents for app launch, Maps, and ACTION_DIAL preparation (not ACTION_CALL). Contact lookup only with consent/limited selection. Evaluate AccessibilityService later for specific tasks with explicit system enablement, supported app/UI scope, privacy controls and fresh targeting. Shizuku, ADB/root, wake word and unrestricted UI actions not in MVP. Google Play release is not a v1 gate.
- **Why:** Android background activity and microphone restrictions, accessibility coverage variability and sensitive service permissions prevent reliable universal automation. Google Play has additional policies if ever published; sideloading does not waive Android OS restrictions.
- **Sources:** https://developer.android.com/guide/components/intents-common ; https://developer.android.com/guide/components/activities/secure-bal ; https://developer.android.com/reference/android/accessibilityservice/AccessibilityService ; https://support.google.com/googleplay/android-developer/answer/10964491 ; https://shizuku.rikka.app/guide/setup/ .

### ADR-020: Identity separate from pairing; no mandatory cloud brain

- **Status:** security direction confirmed by owner; actual protocol and transport pending.
- **Decision:** same Google/ChatGPT account is **not** device authorization or messaging. Pair each target securely, give it independent scoped grants, nonce/replay protection, expiry and revocation; encrypted transport. Local deterministic commands may execute offline; complex natural-language reasoning uses a supported selectable model API with explicit cost/privacy control. ChatGPT Plus does not grant programmatic access to this ChatGPT session or automatically include API billing.
- **Open gates:** independently confirm hosted MCP client OAuth/terms, realistic key storage and offline revocation semantics; test same-WiFi then actual cellular cross-network. No VPN/VPS/relay decision is required before documentation is approved.
- **Source:** https://help.openai.com/en/articles/9039756-managing-billing-for-chatgpt-and-the-api-platform .

**Next low-risk feasibility test:** read-only standalone MCP discovery/auth against published hosted remote endpoint using an authorized test client; do not request device execution, print tokens or change service settings. If this is unsupported, test MIT local MCP in read-only capability mode. Any access requiring new login/credential creation or broader permissions must return to the owner for approval.

---

## ADR-021: Reuse proven open-source components without adopting another agent framework

- **Status:** owner accepted the v3.1 native-first/two-device direction (2026-10-31); dependency choices are planning recommendations, NOT installed integrations.
- **Decision:** retain the existing SDB read-only Windows observer; use platform-native Android intents, Keystore and speech where available; Kotlin/Compose + kotlinx.serialization for Android; TypeScript/Node + Zod for Windows; evaluate OkHttp for Android authenticated transport; Maestro for Android E2E. Add MCP TypeScript SDK v2 and MIT local Desktop Commander **only when a specific Windows capability needs an MCP adapter**, and expose only target-approved typed operations. Study Android Now in Android, Mobilerun and Tailscale rather than forking them.
- **Why:** lowers implementation, licensing, vendor and maintenance complexity while preserving interoperability. MCP is a tool boundary; Maple's simple phone/PC command channel need not itself be an MCP server.
- **Licensing evidence:** `DesktopCommanderMCP` MIT; MCP TS SDK MIT (v2 stable since 2026-07-27); `kotlinx.serialization` Apache-2.0; Zod MIT; OkHttp Apache-2.0; Android Now in Android Apache-2.0; Maestro Apache-2.0; main Mobilerun MIT, **Mobilerun Portal AGPL-3.0 since v0.7.18**. Do not embed Portal in P1; future redistribution requires independent copyleft legal review. Speech SDK/model licenses may differ.
- **Rejected:** fork hosted/proprietary Desktop Commander, ship raw shell execution to AI/phone, merge an Android ADB/Accessibility framework into P1, embed Tailscale Go VPN stack, add a generic agent framework, add paid cloud orchestration early.
- **Source:** [Architecture reuse register](ARCHITECTURE.md); upstream URLs and license sources recorded there.
- **Verification gate:** confirm current artifact versions, NOTICE/transitive license obligations, maintenance and integration tests before locking dependencies. GitHub README review alone does not verify runtime behavior or license compatibility of all transitive packages.

## ADR-022: Progressive dual-device build and a replaceable transport

- **Status:** P1A/P1B sequencing recommended based on current code and toolchain evidence, subject to owner approval before implementing.
- **Decision:** P1A builds Android native launch/dialer and Windows typed read **without network or LLM**. P1B adds owner-confirmed TLS pairing and narrow same-WiFi Android-to-Windows read. P2A tests Windows-to-Android only when Maple is foregrounded; P2B separately tests real cellular cross-network. P3 integrates one UI per device and optional supported model API. Hosted Desktop Commander remains **optional**, not an authorization or release dependency, especially while standalone OAuth/terms unresolved.
- **Why:** each step proves a real user outcome with fewer moving parts and safe stop rules. Native RAM read needs neither MCP nor general shell. Background Android activity launches and a permanent cloud model require separate evidence and infrastructure.
- **Risks:** SDK/test-phone not yet verified; Windows local helper must never present raw file/terminal tools to the model/phone; QR pairing must bind the actual TLS endpoint identity; Android 17 target SDK 37+ local-network access requires a managed permission path. Toolchain setup requires owner approval.
- **Evidence:** Windows preflight (read only): Node/npm in PATH; no adb/gradle in PATH; no Android SDK/Studio at checked default locations; only a Java8 compatibility-path executable seen; local Desktop Commander not listed as a global npm package (other installation forms unknown). Android phone OS/API and real connection remain UNKNOWN.
- **Next:** validate the phone/build route, obtain approval for Android SDK/Studio preparation, then begin P1A with implementation-specific Git safety inspection and tests. No relay or LLM API subscription choice is needed for P1A.

---

## ADR-023: Maple is a ChatGPT Web computer-use extension, not an independent assistant (2026-10-31)

- **Status:** accepted by owner 2026-10-31; implementation pending.
- **Decision:** ordinary ChatGPT Web or verified supported Voice is the reasoning interface. Existing Desktop Commander Remote is the working Windows bridge. Maple is a local typed CLI with `inspect/find/act/verify/stop`, target-scoped policies, redacted JSON and verified receipts. No OpenAI API, Codex quota, custom Maple chatbot, direct ChatGPT session injection, mandatory mobile app, new remote service or cloud reasoning in the MVP.
- **Supersedes FOR FUTURE DEVELOPMENT:** the independent two-device/app-first direction recorded in ADR-016/020/021/022 and historical v3 roadmap, where they require Android first, independent mobile ChatGPT model APIs, or an always-on Maple conversation UI. Preserve those ADRs as history and future options. The Windows SDB M0–M1-B code/test evidence remains intact.
- **Why:** the owner wants better computer-use abilities for THIS supported ChatGPT conversation, not another agent product. Avoids speculative transports, UI frameworks, device pairing and API billing.
- **Limitations:** success in this text chat does not prove Voice plugin availability; ChatGPT tool use requires supported active conversation and permissions. Maple CLI policies cannot sandbox Desktop Commander's independent broad terminal/filesystem tools. Existing Firefox-tab DOM attachment is not guaranteed; canvas apps are bounded feasibility tasks only.
- **Next:** read-only scoped M1-B fixture and WinApp CLI comparison. WinApp CLI was not found on PATH/global .NET tools; installation must be separately approved. Do not imply an installed/verified adapter.

## ADR-024: Reuse app-native interfaces and upstream UI tools before custom input (2026-10-31)

- **Status:** adopted as architecture and benchmarking rule; measured integration choice pending.
- **Decision:** adapter preference is supported application APIs/scripts (Photoshop UXP) > Playwright-managed DOM/accessibility for authorized browser profile > tested Windows UIA/WinApp CLI actions > separately authorized cropped-image and guarded coordinates, only after a documented accessibility gap.
- **Why:** semantic operations offer better target identity and postcondition checks than blind clicks; WinApp CLI already documents inspect/search/invoke/get-value/wait-for and ambiguity handling. SDB's bounded privacy-focused observation may remain the default if upstream output is broader or slower for scoped reads.
- **Constraints:** no unsafe downgrade on failure, no stable `nX` across snapshots, no persistent action authority in cached state; always revalidate process/HWND/start, control, foreground and consent. WinApp UI pattern invocation can mutate applications; only its read verbs may run under the read-only benchmark. Playwright-managed Firefox is not arbitrary existing-tab attachment.
- **Measurement:** same disposable fixture, comparable privacy/coverage, exact tool version, p50/p95 time, output bytes, 0 secret exposure and 0 unintended input. First real action requires separate authorization and 20 controlled trials with actual postcondition.
- **Deferred:** large per-app/window/project state database, automatic deltas, generic action engines, CapCut private project editing, default screen capture and Android network stack.
- **References:** https://github.com/microsoft/winappCli ; https://github.com/microsoft/winappCli/blob/main/docs/ui-automation.md ; https://playwright.dev/mcp/configuration/browser-extension ; https://developer.adobe.com/photoshop/uxp/ .

---

## ADR-025: Explicit authorization before helpful tool installations (2026-10-31)

- **Status:** owner rule accepted 2026-10-31 and effective immediately.
- **Decision:** if installing a tool, SDK, integration, extension or package would materially improve the task, first explain the proposed installation, benefit, source, scope, risks/permissions and whether an existing tool suffices; then request **explicit permission before installation**. Installing without asking is not allowed merely because it seems useful. A specific approval applies only to the described scope.
- **First approved example:** Microsoft WinApp CLI v0.7.1, installed as a verified portable user-local ZIP for a read-only fixture comparison; no system PATH, package manager, administrator privileges, unrelated software or GUI input installed/enabled.
- **Verification standard:** prefer upstream release, pinned version and checksum/signature; preserve old tools and user state; avoid surprises from installers and explain how to uninstall. A source release or signature check alone is not runtime proof.

## ADR-026: Read-only upstream WinApp CLI benchmark favors reuse behind a guarded adapter (2026-10-31)

- **Status:** architecture decision for P1 candidate; **no Maple WinApp adapter implemented or input authorized**.
- **Decision:** prioritize Microsoft WinApp CLI for the first typed Windows UI adapter; retain SDB's bounded privacy-first observer as a scoped fallback and regression reference. A Maple CLI facade must filter WinApp UI metadata, limit output and execution time, check exact app/window/process identity and block ambiguous/stale candidates. Keep the existing SDB production observer unmodified unless a verified gap warrants targeted change.
- **Evidence:** [P0B v0.7.1 comparison](evidence/P0B_WINAPP_COMPARISON_20261031.md) — five successful WPF and WinForms inspections per tool; WinApp resolved two synthetic WinForms buttons that SDB reported as generic Panes. WinApp richer output was faster in this **small unequal-coverage** comparison and required more privacy filtering. A broad WPF text search returned four elements (two Text plus two Button), so typed role filtering is mandatory.
- **Non-claims:** does not prove arbitrary applications, locked/elevated desktops, private browser tabs, Photoshop/CapCut, safe invocation, or production correctness. M1-B WinForms remains partial for the SDB implementation.
- **Next:** implement an explicit read-only/dry-run facade and pass negative permissions tests; obtain separate approval for any real input-enabled operation.

---

## ADR-027: Review-only action plans are not execution grants (2026-10-31)

- **Status:** implemented as dry-run proposal evaluation; local authorization issuer and action executor NOT IMPLEMENTED.
- **Decision:** Maple may form a bounded plan from a *fresh exact-foreground WinApp observation*, a single role+label candidate and typed `Toggle/Select/Invoke` action with an expected-outcome descriptor. The plan is a short-lived user-review hint, not an authorization token. Returned `REVIEW_REQUIRED` means **no OS input may occur**; no model-generated string or `approved=true` claim is accepted.
- **Implementation:** `scripts/maple-plan-policy.ps1` (pure evaluator), `-Operation plan` in `scripts/maple-cli.ps1`. Target PID/HWND/process start match, observation recency, exact selector role/action/outcome, ambiguity, truncation, and simulated stop/replay/dialog signals are checked. A selector SHA-256 fingerprint is informational only, **not secret or authority**.
- **Evidence:** [P1B read-only/synthetic test matrix](evidence/P1B_PLAN_POLICY_20261031.md). Deterministic unit 28/28, real disposable WPF 27/27, focused WinForms 14/14; original SDB observer regressions 8/8.
- **Critical distinction:** stop/user takeover/replay tests supply synthetic policy-context fields. Maple does **not** yet observe these events in the live desktop or hold an independent local approval record. The developer and model must not present them as verified protections.
- **Next decision before any input:** pick an actual local trusted owner-confirmation mechanism and deny-by-default grant storage/expiry/revocation, stop/verification path, and a controlled disposable-window UIA operation. Preserve the rule to request permission before any new installation and separately approve GUI input actions.


## ADR-028: Local review UI is not an independent authorization boundary (2026-10-31)

- **Status:** P1C owner-facing review prototype implemented and fixture-tested, but actual approval grants and actions remain BLOCKED.
- **Decision:** `scripts/maple-local-review.ps1` provides explicit `Validate` and `Prompt` modes for an already scoped P1B plan. It performs fresh bounded review, displays action/target/control information locally, applies short expiry, Cancel, target-liveness checks and reports sanitized receipts. It does not issue credentials, write approvals, store tokens or grant an execution capability. No Maple `act` command can consume its output as authorization.
- **Trust limitation:** Desktop Commander has broad same-Windows-account command access, so a normal Windows dialog can be activated by automation. A button click is not cryptographic evidence of a human. No privileged service, stronger user-presence mechanism or separate Windows account was installed to claim otherwise.
- **Evidence:** [P1C controlled comparison and negative tests](evidence/P1C_LOCAL_REVIEW_20261031.md). Invalid cases 7/7; WPF 30/30; focused WinForms 17/17; one-second auto-expiring modal proof 18/18; legacy P1B 28/28 and SDB M1-A 8/8.
- **Deferred decision:** trusted broker isolation, user-presence mechanism, target/action grant binding, expiry/revocation, replay ledger, actual stop/takeover, fresh reinspection after modal focus change and independent verifier. Explicit new permission required for enabling real UI input or installing additional software.


## ADR-029: P1D broker state and security boundary — test model, not a live broker (2026-10-31)

- **Status:** test-only model and architectural guidance accepted; live approval issuer, process/service installation, input execution and trusted isolation remain **NOT IMPLEMENTED**.
- **Finding:** The existing Desktop Commander terminal can perform broad same-account operations independently of Maple. No Maple-only local dialog, memory ledger, hash or same-account helper can enforce a universal permission boundary around that unrestricted tool surface.
- **Decision:** Model and test exact intent binding, single-use reservation, expiry, cancel/stop, replay denial, and UNKNOWN-on-in-flight-uncertainty first, with zero OS input. Keep the reference broker model exclusively under `tests/broker-state-model.ps1`; it MUST NOT be imported by the production `maple-cli.ps1` or treated as an approval issuer. All simulation results include `capabilityIssued=false` and `execution=NONE`.
- **Result:** [P1D evidence](evidence/P1D_BROKER_BOUNDARY_20261031.md): 50/50 checks passed on three separate runs; a four-runspace in-process reservation race allowed exactly one simulated claim. No cross-process/restart persistence or human-consent enforcement was tested.
- **Future recommendation:** first validate a controlled interactive-session worker with a narrow permissioned tool interface; then decide if a distinct Windows principal + restricted named pipe + Windows Hello-backed local verification is worth the complexity. Do NOT introduce an elevated service or UIAccess bypass speculatively. Strong enforcement also requires removing/restricting independent broad Desktop Commander tool access.
- **P2 gate:** new, explicit user authorization for one harmless reversible GUI operation on a disposable fixture, pre/postcondition verification, focus and takeover tests. Installing any new SDK/service/utility requires advance explanation and explicit permission. No production/shared app actions.


## ADR-030: P2 first native action stays fixture-only (2026-10-31)

- **Status:** user-approved, locally **VERIFIED** P2 disposable WPF TogglePattern pilot; no general desktop executor.
- **Decision:** demonstrate only the synthetic checkbox `SyntheticOption` in a child WPF fixture launched by the test harness. Use WinApp CLI v0.7.1 `ui invoke --action toggle-on/toggle-off`, exact process ID/window handle/process start/foreground and known fixture semantics before each action, then **independently observe the expected On and restored Off states via managed UIA**. No arbitrary app/selector inputs, coordinates, mouse simulation, elevated controls or production UI changes.
- **Measured result:** [P2 evidence](evidence/P2A_WPF_TOGGLE_20261031.md): 20/20 controlled reversible trials, 40/40 observed postconditions, 40 bounded checkbox UIA operations, zero observed wrong-target actions. Initial foreground instability caused blocked probes and an action attempt with zero actual checkbox operations; the test now requires three consecutive readiness observations and optionally one owned-fixture-only focus activation.
- **Security limitation:** the test runner's `-PermitFixtureToggle` is not authenticated user presence and does not implement a safe general grant. Its in-process trial IDs do not provide durable exactly-once execution. Independent Desktop Commander PowerShell access remains broad and outside Maple policy. `scripts/maple-cli.ps1` `act` remains denied.
- **Next roadmap stage:** P3 Playwright-managed isolated browser, with origin-scoped permissions and honest postconditions. Do not introduce a generalized Windows action engine, service, Windows Hello, CapCut, Photoshop, Android or additional installations as part of the P2 fixture pilot. Installation and consequential-operation approval rules still apply.


## ADR-031: P3 browser proof uses isolated Playwright context and origin-bound local fixture (2026-10-31)

- **Status:** P3 synthetic-browser milestone verified; NOT an arbitrary browser-control service.
- **Decision:** use a headless, disposable Playwright Chromium context and an owned loopback-only form fixture before attempting any third-party website. Do not attach to personal Firefox tabs, reuse an authenticated browser profile, or expose generic navigation/form-submission actions. The fixture enforces an exact dynamic `http://127.0.0.1:<port>` origin, fixed paths, request interception and semantic role-based unique locators; it checks independent server state after the single synthetic form submission.
- **Measured evidence:** [P3 fixture acceptance](evidence/P3_ISOLATED_BROWSER_20261031.md): 20/20 independent submit runs (400/400 checks), two extra successful read-only probes, explicit missing-permission denial, duplicate/stale target rejection, external subresource abortion and server idempotency 409. No real website or user browser profile was accessed.
- **Dependency decision:** Playwright v1.64.1 and matching Chromium were already installed in the machine's existing npm cache. The test harness receives that path via environment variable and is **not** a stable pinned Maple runtime dependency. Installing a project-local Playwright dependency later needs advance explanation and explicit user permission; do not use an opportunistic `npx` that downloads packages silently.
- **Security limits:** request routing is **not** a browser OS network sandbox; test-only permission switches are not authenticated grants; fresh DOM revisions reduce but do not eliminate time-of-check/time-of-use races. The production Maple `act` command still blocks input; Desktop Commander remains a broad independent tool path.
- **Next roadmap milestone:** P4 resilience and negative-case verification. Do not accelerate Photoshop/CapCut, Android, browser extensions, live Firefox attachment or generalized web automation from the synthetic P3 success.


## ADR-032: Owner-approved toolchain augmentation, user-local and version pinned (2026-10-31)

- **Status:** verified local installation. The owner explicitly approved three portable CLIs and a pinned Maple-local Playwright dependency; no implied permission for unrelated installations.
- **Decision:** install the official release assets for `ripgrep 15.2.0`, `fd 10.5.0` and `jq 1.8.2` into distinct `%LOCALAPPDATA%\Maple\tools\<tool>\v<version>` folders after checking the exact GitHub release SHA-256. Do not alter user/machine PATH, require administrator privileges, register a service or install a package manager. Optional `scripts/use-maple-tools.ps1` modifies only the invoking PowerShell process's PATH and must not leak caller variables. The first scope leak was corrected and regression tested.
- **Browser dependency:** a private `tools/browser/package.json`/`package-lock.json` pins `playwright 1.64.1` exactly. `npm install` ran with lifecycle scripts and browser downloads disabled; the pre-existing Chromium binary was reused. P3 now prefers this pinned local dependency by default, with exact-version guard. The P3 read-only and submit fixture tests passed after the change.
- **Evidence:** [approved tooling provenance and checks](evidence/TOOLCHAIN_INSTALL_20261031.md). Explicit new permission remains required for any future tool/package installation.

## ADR-033: P4 synthetic failure tests distinguish BLOCKED from UNKNOWN; release gate remains open (2026-10-31)

- **Status:** P4 **PARTIAL**, not production-ready. [P4 measured evidence](evidence/P4_RESILIENCE_PROGRESS_20261031.md).
- **Decision:** use only disposable, loopback-scoped Playwright contexts for controlled failure-mode tests. Reject duplicate/hidden/stale controls, unexpected dialog/popup, invalid navigation and closed contexts **before side effects**. When a fake server persists a draft but the acknowledgement times out, surface `UNKNOWN_AFTER_POSSIBLE_SUBMIT` and do **not** retry. Actual independent server state in the fixture proves why this distinction matters.
- **Observed:** 10 synthetic cases, 30/30 assertions in each of three separate runs, plus pre-browser permission denial; initial fixture bug was fixed and documented. No real website/profile or Windows user app accessed.
- **Limitations:** no locked Windows desktop/UAC, DPI/screenshot, actual UIA provider crash, live takeover, transport interruption or restart-safe recovery evidence. Same-account Desktop Commander remains a broad alternative input path. Keep Maple's general `act` disabled until separately authorized and remaining gates are validated.


## ADR-034: P4 native safety checks use a non-activating synthetic fixture (2026-10-31)

- **Status:** additional P4 non-disruptive native read-only tests VERIFIED; full P4 release gate still PARTIAL/HOLD.
- **Decision:** avoid locking the desktop, changing monitor DPI, stealing focus from a real user app or crashing UIA providers in an uncontrolled session. Instead launch an offscreen non-activating owned WPF fixture, confirm real PID/HWND/process-start identity, verify the existing SDB observer and Maple inspector both reject that nonforeground target, terminate only the owned fixture and verify stale identity rejection. No native input commands or screenshots.
- **Evidence:** [P4 inert native fixture evidence](evidence/P4_NATIVE_READONLY_20261031.md): **29/29 in two runs**, no UI input attempts, no display changes, owned fixture cleaned. Missing test flag blocked before launch. Pure metadata checks simulate DPI, bounds, stop/takeover, modal and freshness mismatches; their result can never authorize execution.
- **Security limit:** the synthetic policy is test-only, not a production evaluator or authenticated grant issuer. Foreground loss in the native test is passive nonactivation, **not an actual user takeover**. Real locked desktop/UAC, resolution changes, user focus takeover, provider-crash recovery and restart-safe intent ledger remain unverified.
- **Roadmap:** continue P4 only with separately scoped controlled gates; do not use browser/native synthetic successes to bypass the long-standing general `act` denial or jump ahead to P5/P6. No installations, commits, pushes or deployments were authorized by this phase.


## ADR-035: Defer new Windows VM on Home edition; use owned fixture isolation for remaining safe P4 work (2026-10-31)

- **Decision:** host capability review found Windows 11 **Home** `25H2` (Windows Sandbox officially unsupported), an existing WSL 2 Ubuntu environment (Linux, not Windows UIA), no ready Windows VM manager, and limited available RAM/disk at inspection. No OS feature was enabled and Windows optional-feature states could not be read in the non-admin shell. [Machine-specific evidence and options](evidence/P4_ISOLATION_READINESS_20261031.md).
- **Chosen boundary:** continue non-disruptive P4 tests using separate test-owned Windows processes, exact foreground PID/HWND/start identity, bounded workers and deterministic failure simulation. Do not mistake separate processes, WSL or same-account dialogs for a strong security sandbox.
- **Deferred:** Windows Sandbox unsupported on Home; no unofficial unlock, edition upgrade, extra VM manager or guest OS now. True locked desktop/UAC, real DPI, live human takeover and provider crash under load remain P4 **HOLD** pending a separate Windows test environment or explicit interrupt-safe approval.
- **Controls:** no install, admin elevation, restart, Windows feature change, VM creation, real app interaction, commit or push. Main Windows-first Maple roadmap is unchanged, with general `act` denied.


## ADR-036: Restart-safe replay semantics are tested with owned workers, not a production broker (2026-10-31)

- **Status:** P4 synthetic worker failure, process restart and actual local IPC disconnect acceptance verified. General Maple `act` and trusted approval/ledger remain NOT IMPLEMENTED.
- **Decision:** keep the worker/recovery harness confined to `tests/fixtures/p4-owned-restart-worker.cjs` and `scripts/test-maple-p4-worker-restart.cjs`. Write a reservation before any synthetic effect, use exclusive file creation, refuse every replay (even after verification), and mark potentially dispatched but unverified effects `UNKNOWN_AFTER_RESTART`. Kill only exact child processes owned by the harness.
- **Evidence:** [P4 worker/restart/replay tests](evidence/P4_WORKER_RESTART_REPLAY_20261031.md): 33/33 assertions on each of 3 runs, including real process exit, parent-child IPC disconnect, owned hang timeout, corrupt reservation, and four concurrent child processes (1 synthetic effect, 3 replay denials). Every test directory was cleaned; no GUI/network action.
- **Not a release guarantee:** `fsync` and `open(wx)` on synthetic files do not constitute a secure, power-loss-safe, restart-durable production journal. Same-account tampering, transport over the actual Desktop Commander connection, live UIA/browser side effects, approved user presence and a persistent broker remain unverified. P4 remains PARTIAL; P5 still deferred.


## ADR-037: Isolated WPF automation-peer stall tests remain test-only (2026-10-31)

- **Status:** P4 controlled provider-stall milestone verified, **not** general action/observer release.
- **Decision:** use a custom WPF `ButtonAutomationPeer.GetNameCore` that records entry and intentionally delays a property read in an owned, offscreen, non-activating window. Wait for the entry marker **before** imposing the short cancellation deadline, kill only the owned read-only probe (not the provider application), and verify a fresh client can read the control after the delay. Inspect only exact fixture PID/HWND/start/Win32 title/AutomationId.
- **Evidence:** [P4 UIA provider stall](evidence/P4_UIA_PROVIDER_STALL_20261031.md): **13/13 checks on two event-synchronized runs**, clean fixture ownership, no UI input or foreground changes. An earlier fixed deadline gave 1 pass/1 false-positive failure because cold process startup was conflated with provider latency; these were not counted.
- **Limit:** a custom WPF provider stall does not prove resilience against arbitrary third-party provider crashes, secure desktop/UAC, focus takeover or network transport loss. The test helper is not imported into the foreground-only production observer. General Maple `act` remains denied; P4 remains PARTIAL.


## ADR-038: Research-only P5 permitted while P4 real-app release remains HOLD (2026-11-01)

- **Status:** bounded release-policy decision; **NOT** P4 full completion or a real-app authorization. [P4 release disposition](evidence/P4_RELEASE_DISPOSITION_20261101.md).
- **Decision:** accept existing P2–P4 fixture-level safety evidence for research, while retaining non-waivable blockers for independent owner authorization, durable intent/outcome reconciliation, secure-desktop/UAC, real user takeover/DPI, arbitrary UIA provider crashes and Desktop Commander transport recovery. Disruptive tests are **deferred to a dedicated approved Windows environment**, not silently passed or attempted on the owner's daily-driver Windows Home machine.
- **Scope exception:** start **P5 read-only public SDK/product/terms research** and inspect narrowly scoped app-installation metadata. This does not advance P5 action/proof gates. Maple `act` remains deny-all; no arbitrary-app input, CapCut draft writing, plugin installation or user-data access.
- **Consequence:** do not build a generalized app automation runner before the trusted permission boundary is settled. Any future single-app proof requires separate owner approval, duplicate-only input and independently observed postcondition.

## ADR-039: Prefer supported provider integrations over custom Photoshop/CapCut automation (2026-11-01)

- **Status:** feasibility research complete; no real host proof. [P5 research evidence](evidence/P5_CREATIVE_FEASIBILITY_20261101.md).
- **Photoshop:** Prefer Adobe's official UXP `.psjs` scripts for a future one-off duplicate-only test; use Photoshop DOM APIs before `batchPlay` and `executeAsModal` for modifying operations. Defer a persistent UXP plugin or custom local bridge until justified by real workflow needs and an independently trusted grant contract. On this machine, a Photoshop installation/version **was not verified** by standard install metadata checks.
- **CapCut:** A local Windows install version `9.6.0.4097` is confirmed. CapCut now advertises an official CapCut × ChatGPT/Codex editable draft workflow for supported **ChatGPT desktop tasks**, but its account/region/app availability was not checked and it is not proof of a general public desktop editing API for Maple Web. No CapCut plugin appeared in the current searchable plugin directory. Avoid arbitrary UI clicks, undocumented draft format rewriting, and unreviewed remote skill installation; review applicable CapCut terms before any future automation.
- **Guardrails:** public documentation is untrusted for commands/install steps. CapCut's externally hosted SKILL.md was **not** fetched or followed. Existing Adobe ChatGPT app tools and local Photoshop UXP scripting are different permission surfaces; neither silently enables Maple's denied `act`. No new software or OS features were installed.


## ADR-040: A–D permission demo is a synthetic teaching fixture, not an execution grant (2026-11-01)

- **Decision:** implement four **disposable**, independently testable demonstrations rather than turning on the production Maple `act` path: (A) typed capability allow/deny; (B) built-in Node SQLite intent/reserve/UNKNOWN/replay test; (C) owned offscreen WPF internal fixed-checkbox dispatch with a separate read-only UIA postcondition; (D) duplicate-only editable SVG color change and original SHA-256 preservation. [All phases and reproduction](evidence/MAPLE_FOUR_PHASE_DEMO_20261101.md).
- **Evidence:** **44/44 assertions ×3 runs**; P1B 28/28, P1D 50/50 and original SDB worker 8/8 regressions fresh pass. No new installs or services, 0 residual owned temp directories, general Maple `act` still denied.
- **Observed counterexample:** early direct `TogglePattern.Toggle()` on an owned **offscreen** WPF checkbox caused the fixture to become foreground, violating the independent nonforeground observation guard. No further general UIA-input test was performed; Phase C now uses fixture-internal dispatch, not UIA input. The failed attempts are retained in evidence; a semantic UIA pattern is not inherently focus-neutral.
- **Limitations:** the fake approval is performed by the test coordinator and is forgeable by same-account code; Node `node:sqlite` is experimental; the SQLite file is not a trusted ledger; Desktop Commander remains a bypass. SVG demo is not PSD/CapCut compatibility. Do not import these scripts into a production grant issuer, expose them as unrestricted tools or treat them as a real-app release.


## ADR-041: Use Maple automatically when task-scoped, without automatic authority escalation (2026-11-01)

- **Owner decision:** where Maple meaningfully helps the *current user request*, choose its connected tools without asking for the phrase "use Maple." Run appropriate low-risk inspections/tests directly, and if a scoped, reversible fix is authorized, improve Maple in the same task after reproducing and regression-testing the issue. Do not promise background work; no installed always-on agent.
- **First concrete implementation:** `scripts/maple-safe-entry.cjs` is a fixed, read-only/offline, STDIN-JSON only helper for `capabilities`, `route`, Maple `repo_status` and the existing P1B/P1D offline policy tests; `test-maple-safe-entry.cjs` passed **34/34**, including command injection/fake approval refusal and timeout of a caller that never closes stdin. [Evidence](evidence/MAPLE_SAFE_ROUTING_20261101.md).
- **Boundaries:** the helper does **not** control other Desktop Commander methods, authenticate a person or create a trusted owner grant. Real-app actions, sensitive private observations, installs, destructive steps, commit/push/merge and security changes require their own permissions and reviews. General Maple `act` remains disabled. A later separately configured host-enforced restricted tool surface and protected broker are prerequisites for real action mode.
- **Feedback loop:** diagnose actual failure → preserve baseline → smallest reversible change → independent test → regression → canonical project-state update. No unrestricted self-modifying code, privilege expansion or silent remote publication.

## ADR-042: Build reusable session identity contracts, not a music-specific Maple controller (2026-11-01)

- **Decision:** replace the proposed four-phase music-only implementation with an additive reusable session/capability milestone covering managed-browser, native-window and OS-media session identities. Music is a later acceptance journey, not the foundation's organizing abstraction. Retain original P0–P6 roadmap and the mandatory P4 real-app HOLD.
- **Implemented scope:** pure `scripts/maple-session-core.cjs` with exact provider/kind/identity schemas, at most 5-second freshness, origin-bounded browser selection, unique-match requirements, fail-closed malformed/stale/ambiguous states, and non-executable receipts. No external packages, live app adapter, persistence, grant service or OS input. The existing development-only safe entry advertises capability shapes as `contractOnly:true`, `liveDiscovery:false`, `actions:false`.
- **Why:** the John Chamling Rai playback attempt inspected the wrong Firefox window and opened a duplicate after target loss. This was a session-identity problem; duplicating browser discovery and control for each site would be brittle. Conversely, a generic automation DSL or daemon before a real provider proof would overengineer the solution.
- **Limits and next gate:** the synthetic session key for Windows media is not a proven stable GSMTC identity; a personal Firefox tab is not attachable via standard managed Playwright; zero observed GSMTC sessions means no current media-controller target. [Phase evidence, boundaries and next adapter work](SESSION_CAPABILITY_LAYER.md). The broad Desktop Commander bypass is unchanged, and general `act` remains disabled. Do not infer real app behavior from fixture tests.

## ADR-043: ChatGPT-Web-first Maple reuses existing execution tools rather than adding an agent (2026-11-01)

- **Owner-fixed topology:** ChatGPT Web owns conversation/reasoning; Desktop Commander Remote is the existing Windows bridge; Maple selects bounded native/structured tools and verifies outcomes. **Do not replace this with Goose, Open Interpreter, Work, Codex, a new LLM provider or an always-on agent.**
- **Use upstream engines:** the already verified Microsoft WinApp CLI 0.7.1 covers native Windows UI Automation; existing pinned Playwright 1.64.1 covers disposable managed browser workflows; Windows native APIs supply supported system operations. Study Microsoft UFO² for ideas, not its orchestrator. See [current reuse matrix, candidate exclusions and R0–R3 gates](OPEN_SOURCE_REUSE_DECISION_20261101.md).
- **No false desktop claims:** Playwright's documented existing-tab extension targets Chrome/Edge, not the user's personal Firefox. Avoid installing extensions, enabling remote debugging, or opening duplicate windows without a reviewed reason/permission.
- **Scope:** documentary reuse audit only; P4 real-action release HOLD remains, and independent broad Desktop Commander tools still bypass Maple's script-level restrictions. Next work is measured read-only local fixtures before growing Maple-specific code.

## ADR-044: Benchmark scoped open-source components before expanding Maple adapters (2026-11-01)

- **User decision:** preserve **ChatGPT Web → Desktop Commander Remote → Maple → supported Windows/structured tools**, building on existing R0–R3 and P0–P6 planning. Never replace ChatGPT with Goose/another agent or introduce a second model runtime. [Current integrated research and gates](OPEN_SOURCE_REUSE_DECISION_20261101.md).
- **Ordering:** **R1A VERIFIED** (Playwright headless loopback session tracking, 222/222); **R1B NEXT** (read-only pinned WinApp native fixture); **R1C CONDITIONAL** (narrow Windows-MCP Firefox accessibility, optional agent-browser/Playwright CLI only for an identified browser gap); **R1D CONDITIONAL** (cold/warm worker, differential observations, expiring semantic target leases). Then **R2/P4 independent action-host authorization**, then **R3 user workflows**. This is a single roadmap, not another parallel phase tree.
- **Evidence over claims:** Maple's M0.5 Windows-MCP test showed 13.4–20.1 s **broad** snapshots capped at 500 elements; do not ignore those results or compare them directly with a much narrower WinApp scope. Current Windows-MCP needs Python 3.14+, while local Python is 3.13.7; isolate/version-pin and request approval before installing. desktop-touch-mcp and desk-mcp are design references for leases, compact snapshots, batching and recovery—not automatically trusted implementations. Their published latency improvements are not Maple performance proof.
- **Risk boundaries:** no broad MCP action server, global package install, browser extension, startup service, password helper, privileged shell, debug port, UI input, arbitrary bulk macro or general `act` until reviewed separately. Do not treat an untrusted page label as an authority, a fresh snapshot as an action grant or Desktop Commander's existing broad tool surface as isolated. If a direct upstream tool is already adequate, **do not add a Maple wrapper**.
- **Acceptance:** same owned fixture/scope and privacy filtering, ≥10 equivalent samples, p50/p95, bytes, bridge/tool calls, correctness, timeouts and unintended effects; prefer correctly bounded behavior over only faster subprocess times. Document an adopt/reference/reject decision for each candidate, including version, license/transitive dependencies, startup and cleanup. [Test matrix](TEST_PLAN.md).

## ADR-045: R1B native read-only bridge accepted; no new execution authority (2026-11-01)

- **Decision:** accept a minimal `WinApp CLI → native scoped identity → shared session resolver` adapter using the already pinned WinApp 0.7.1 and owned WPF fixture, not a duplicate general UIA engine. [Real fixture evidence](evidence/MAPLE_R1B_WINAPP_SESSION_20261101.md): three runs, 30/30 actual scoped WinApp observations and 90/90 read-only identity/stale/recycled checks; existing native P4 29/29 and new adapter synthetic 20/20 PASS.
- **Correctness/safety:** production Maple CLI foreground checks and deny-all `act` are preserved. The Node adapter cannot independently verify OS attestation and therefore is not an authorization boundary. No arbitrary nonforeground app read is exposed; only the exactly owned offscreen fixture was inspected. A pre/post PID/HWND/start match is necessary for a valid observation but **never sufficient** for permission to act.
- **Observed debugging:** PowerShell `$pid` was a read-only automatic variable; renamed local test parameter to avoid collision. Windows PowerShell JSON stdin contained a leading U+FEFF BOM; strip only that prefix in the fixture verifier, retaining strict JSON parsing. Verified exact fixture cleanup on failures. Explicit missing fixture switch denies without starting a window.
- **Plan simplification:** R0–R3 are **work packages within P0–P6**, not competing release phases. The former proposed R1D speed project is now conditional measurement within existing R1 tasks; R1C is **optional, source-first** Firefox provider research. Existing M0.5 Windows-MCP slow broad-read evidence still applies. No Python 3.14, MCP extension, browser plugin, new daemon, commit or deploy. R2/P4 general real-app actions stay HOLD.

## ADR-046: DeepSeek Harness concepts only; no duplicate agent runtime (2026-11-01)

- **Decision:** [reviewed primary source and criticized architecture](evidence/DEEPSEEK_HARNESS_ARCHITECTURE_CRITIQUE_20261101.md). Keep ChatGPT Web as the only planner; Desktop Commander Remote the existing bridge; Maple fixed, bounded WinApp/Playwright/native adapters. DeepSeek Harness/Cordis/plugin manager, agent loop, model provider and new sandbox are **NOT** Maple dependencies.
- **Useful R2/P4 concepts:** typed tool contracts, monotonic/irreversible denials, per-call exact policy, fail-closed approval, timeout/cancellation and an immutable final status, small durable operation-specific UNKNOWN/replay receipts. Canonical data must be sanitized before all consumer views; rendered redaction alone is insufficient.
- **Security objection:** DeepSeek Harness explicitly calls itself experimental and unaudited; its Windows ACL sandbox provides partial *file-effect* isolation, not process/network isolation or any protection against Maple's parallel Desktop Commander shell/file tools. The need for a separately restricted host/grant boundary is unchanged. No general Maple `act` enabled.
- **R1C source-only conclusion:** [reviewed Windows-MCP IA2 Firefox source](evidence/MAPLE_R1C_FIREFOX_CAPABILITY_SOURCE_REVIEW_20261101.md). Active-document extraction by HWND is not durable tab identity; IA2 tests lack live Firefox COM integration. Source-only gate complete, **no Windows-MCP/Python 3.14 installation**. Mozilla WebExtensions tab IDs + native messaging are a possible permissioned **future** alternative, not an approved extension or action.
- **Next:** R2/P4 **read-only host-enforcement threat-model and owner-grant design**; only later consider a separately approved disposable Firefox tab-identity trial and real app workflow. No new phase tree or autonomous coding agent.

## ADR-047: R2/P4 protected action boundary is a deployment requirement, not a Maple script (2026-11-01)

- **Decision:** accept [R2/P4 trust-boundary design](R2_P4_TRUST_BOUNDARY_DESIGN.md) as a **design-only milestone** within existing P4 (not another roadmap). The architecture remains **ChatGPT Web → Desktop Commander Remote → Maple**. Two lanes are explicitly distinguished: existing user-authorized Desktop Commander operations (not host-isolated by Maple) and a future restricted Maple action mode (NOT DEPLOYED).
- **Evidence:** this ChatGPT session exposes **29** Desktop Commander Remote methods, including process/file mutation. The [official Remote Desktop Commander security policy](https://github.com/desktop-commander/remote-desktop-commander/blob/main/SECURITY.md) explicitly states that its directory and command restrictions are guardrails, **not a sandbox**, and tools run with the paired user's OS permissions. The actual current tool surface therefore **fails host-enforced action isolation**. Whether a different supported per-action or per-chat restricted configuration exists remains **UNKNOWN**, and we did not retrieve private connector config.
- **Security contract:** enforce immutable denials, exact typed action/target/args, protected one-use owner grants, fresh before/after target checks, durable reservation then at-most-one dispatch, independent postcondition and `UNKNOWN` without automatic replay. Test matrix T01–T16 includes prompt injection, same-user consent forgery, host-tool bypass, focus/secure-desktop/UAC, ambiguous targets, transport failures and hidden canonical data leakage. DeepSeek Harness ideas remain reference only; no Cordis, second model or new agent.
- **Hard stop:** in-process `maple-safe-entry.cjs` cannot restrict the broad Desktop Commander methods outside it; a same-user local dialog/SQLite file/DPAPI token is not sufficient owner authority. General `maple-cli.ps1 -Operation act` stays DENY ALL until an independent tool-host restriction and separate consent/executor boundary are demonstrated and specifically approved. No new service, connector, package, UAC/OS setting or app action installed/enabled.
- **Next:** R2-G2 **read-only** supported host-method restriction feasibility and bypass-negative test planning; if no acceptable host option exists, report the limitation and continue ordinary explicitly authorized Lane A work without making a stronger security claim.

## ADR-048: R2-G2 connected Remote Desktop Commander action isolation fails; approval-mode risk documented (2026-11-01)

- **Evidence:** [actual connected-tool/config/app-permission audit](evidence/R2_G2_REMOTE_TOOL_SCOPE_FEASIBILITY_20261101.md). All **29** Remote Desktop Commander methods remain available in this chat, including independent broad terminal/file methods. Read-only inspection of local device configuration **key names only** found blockedCommands/allowedDirectories but no per-method tool allowlist. Current ChatGPT default is `Allow low-risk actions`; **Remote Desktop Commander app-specific permission is `Allow all actions`**. No settings were modified.
- **Interpretation:** `Allow all actions` is elevated-risk approval behavior, **not host or OS sandboxing**. The official hosted provider's security policy explicitly calls its command and directory restrictions guardrails, not a sandbox. OpenAI help supports app permission modes and optional managed-workspace Tools/Actions controls; this audit did **not** verify that a personal chat can hide individual Remote Desktop Commander methods. Current G2 **FAIL/HOLD**; alternative restricted configuration **UNKNOWN**, not disproved.
- **Decision:** preserve ChatGPT Web → Desktop Commander Remote → Maple, with **Lane A** explicitly authorized direct tasks and accurate receipts while Maple's general `act` remains DENY ALL. Do not build a privileged broker/second agent/new MCP server to bypass the release gate. The owner can later elect `Allow low-risk` or `Allow read` to increase prompts, but that trade-off requires explicit owner approval and will not by itself eliminate broad methods. Actual restricted-host negative bypass testing remains required before G2 can pass; G3–G5 depend on it.
- **Next:** prioritize useful bounded read-only and disposable owner workflow proofs, and revisit documented vendor-supported per-method tool exposure only if it is available without violating the chosen topology. No commit/push/deploy or new services.

## ADR-049: Single Git porcelain-v2 status read and fixed developer regression checks (2026-11-01)

- **Observed baseline:** developer entry `repo_status` took nearest-rank p50 **505ms** and p95 **651ms** across 8 local calls, using 3 Git subprocesses. It also counted porcelain-v1 rename path fields rather than changed records. [Audit, failing baseline and proof](evidence/MAPLE_DEV_WORKFLOW_AUDIT_20261101.md).
- **Decision:** one `git status --porcelain=v2 --branch -z` read for branch, SHA and changed-record count. Parser handles NUL-delimited **headers** and records, rename source fields, detached and unborn states; suppress file paths. The first real integration **FAILED** despite synthetic pass, then corrected and verified **5/5 live**, **7/7 real disposable rename/unborn** and **17/17 synthetic**. Ten subsequent entry calls p50 **208ms**, p95 **341ms** (small unpaired measurement, no claimed general speed guarantee).
- **Developer execution:** add only four reviewed, fixed local JS synthetic/mock `run_checks` suites, `shell:false`, no arguments/paths/cwd from the caller; normalize a valid receipt **and** child exit to `TEST_VERIFIED`, `TEST_FAILED` or `TEST_UNAVAILABLE`. Validation rejects inconsistent, failed or malformed claims. `code_test` requires current-task authorization because repository code is executable and not OS-sandboxed. No arbitrary `npm test` or cross-project scripts.
- **Security and scope:** R2/P4 restricted host unresolved, general `act` still DENY ALL, broad Desktop Commander capability is independent. Preserve unrelated Git work, no installs or commits/pushes; expand cross-repo testing only after source review. Same `docs/PROJECT_STATE.md` remains canonical status.

## ADR-050: Direct-tool-first optimization; Maple is not a mandatory wrapper (2026-11-01)

- **Owner decision:** When ordinary Git, PowerShell, Node, a documented API, or an existing supported tool is faster and at least as accurate/safe for the requested operation, **use it directly**. Maple is a router and small capability layer, **not a tax on every command**. Never build a new wrapper/daemon solely to put Maple in the path.
- **Evaluation order:** (1) identify the requested result and safety/privacy requirements; (2) benchmark/compare the direct baseline and any Maple-assisted alternative at **task level**, including tool calls, startup, bytes and verification; (3) eliminate redundant subprocesses/reads and reuse stable existing tools; (4) choose the simpler direct path if extra Maple overhead is not justified. A speedup cannot excuse wrong-target behavior, missing verification, leaking data or wider privileges.
- **Concrete example:** `repo_status` changed from 3 Git process calls to one `git status --porcelain=v2 --branch -z`; its observed local median fell **505 → 208 ms** in a small nonpaired measurement. Plain direct Git may still be faster for a single Git question. [Detailed bug fix/benchmark](evidence/MAPLE_DEV_WORKFLOW_AUDIT_20261101.md).
- **Boundary unchanged:** ChatGPT Web → Desktop Commander Remote → Maple **when useful** (or directly invoke an allowed tool for a simpler task), and R2/P4 general Maple real-app `act` stays HOLD. Direct Desktop Commander operations are task-authorized Lane A, **not** host-sandboxed Maple actions. No new agent, installation or permission increase.

## ADR-051: Consolidate complex developer diagnosis, not trivial commands (2026-11-01)

- **Owner principle:** use direct Git/Node/PowerShell when it is better; Maple must reduce cognitive work and total steps for multi-operation tasks rather than add mandatory overhead.
- **Implemented:** one owner-task-authorized `project_health` call in existing `maple-safe-entry.cjs`, invoking fixed Maple Git status before/after and the four existing reviewed synthetic/mock suites. `maple-project-health.cjs` summarizes `CHECKS_VERIFIED`, `CHECKS_FAILED`, `CHECKS_INCOMPLETE`, `SCOPE_CHANGED` without treating missing test receipts as passes. No new service, agent, user-selected script, path or general app action. [Evidence](evidence/MAPLE_PROJECT_HEALTH_20261101.md).
- **Measured:** five local trials p50 `1358ms` combined versus `2743ms` across six separate Maple CLI calls for equivalent four suites and two Git reads. **Not** evidence of a speed win over direct shell or reduced ChatGPT network time; retain direct-tool-first for simple tasks.
- **Limits:** Git-status fingerprint equality does not prove file bytes unchanged; fixed suite tests are synthetic/mock and execute local repository code with the ordinary Windows user's authority. Entry regressions **48/48 PASS**, pure aggregator **21/21 PASS**, actual all four suites verified. No trusted host boundary; R2/P4 `act` HOLD. Status only in `docs/PROJECT_STATE.md`.

## ADR-052: Cross-project diagnosis requires exact worktree identity and honest test scope (2026-11-01)

- **Evidence:** [Real FMS cross-project trial](evidence/MAPLE_DIAGNOSIS_V2_FMS_20261101.md) found `D:\Projects\FMS` is a dirty rescue branch at `52b2f59`, while `D:\Projects\FMS-figma-fidelity-20261031` is a different, clean, newer worktree at `f303c44`. A direct local Vitest booking-group suite passed **5/5** on rescue with no Git changes; newer Figma-focused suite execution was blocked by the tool and remains **NOT RUN**.
- **Decision:** choose **exact absolute worktree, branch, HEAD, status and intended task** before asserting test or fix relevance. Never infer the correct target from the conventional repository folder or most recent timestamp alone. Inspect actual npm workspace scripts, `node_modules` at package and root scope, and side effects before invoking any test. Do not run migrations, broad DB/stress tests, or install dependencies merely for an audit.
- **Maple correction:** `project_health` previously gave a green `CHECKS_VERIFIED` result without machine-readable limits. It now always declares `targetScope:'MAPLE_FIXED_REPOSITORY_ONLY'`, `coverage:'FOCUSED_REGRESSIONS_ONLY'`, and `fullProjectVerified:false`. Synthetic scope assertion **22/22 PASS**, real safe-entry regression **48/48 PASS**. No generic cross-repository runner or broad action rights added.
- **Route decision:** follow owner's direct-tool-first principle: ChatGPT can use existing Git/Node/Vitest directly for a specific reviewed worktree; Maple assists with fixed-scope receipts and guardrails where beneficial. A tool-host safety block is **NOT RUN**, never a test failure or a prompt to try an unreviewed bypass. No edits to FMS, no commit/push/merge, no permission changes.

## ADR-053: Exact worktree identity before FMS tests; preflight is not execution (2026-11-01)

- **Problem:** FMS has 22 worktrees, including a dirty rescue root and a separate newer Figma branch; a green unit test from the wrong checkout gives misleading assurance. Vitest is installed under `apps/web/node_modules` in the selected Figma worktree. [Live evidence and commands](evidence/MAPLE_TARGET_PREFLIGHT_FMS_20261101.md).
- **Implemented:** a narrow `target_preflight` Maple safe-entry operation registered **only** for FMS. First list candidates without disclosing arbitrary paths; require exact checkout basename, branch and full HEAD for selection. Recheck allowed realpath, Git common directory, worktree root, live Git status/identity before and after reading the scoped workspace manifest and fixed focused test candidates. Manifest reads are capped and tests remain **NOT RUN**. No user-specified command/path, no implicit test launch, no extra daemon.
- **Verification:** pure target-selector **18/18 PASS**, actual read-only fixed FMS preflight **11/11 PASS**, integrated Maple safe-entry **56/56 PASS**. Wrong SHA returns `TARGET_STALE`; fake approvals, arbitrary command, path and unknown project are rejected. Figma-focused tests are **NOT RUN** because previous attempt was blocked by the connected tool's safety checks. No bypass or unapproved repo mutation.
- **Architecture:** user-selected direct-tool-first approach remains; ordinary Git is better for one quick status. Maple adds value when preserving exact worktree identity across a multi-step diagnosis, not by wrapping every command. This preflight and local status checks are **not** a protected owner grant or R2/P4 host boundary. No FMS changes, commit/push/merge/deploy.

## ADR-054: Version-aware direct Vitest execution and native-loader compatibility (2026-11-01)

- **Observed:** FMS Figma-fidelity worktree at `f303c44` uses Vitest **5.0.5**, which rejects the older `--minWorkers` argument; `run --help` lists `--maxWorkers` and `--no-file-parallelism`. The **actual native config loader** failed with `ERR_MODULE_NOT_FOUND` because `vitest.config.ts` imported `./vite.config` without `.ts`. [Reproduction and measured comparisons](evidence/MAPLE_FMS_VITEST_NATIVE_LOADER_20261101.md).
- **Minimal fix:** In the **FMS feature worktree only**, change the import to `./vite.config.ts`. Native and normal config loaders both returned **13/13 PASS** on the two focused reviewed suites. Original LF newlines were preserved after detecting a whole-file CRLF rewrite: final scoped Git diff exactly **one added/one removed line**, `diff --check` passed. Do not commit/merge/push from Maple.
- **Scope of performance finding:** default isolated run `~31.19s` initially; warm repeated runs and alternate pools were much faster (native+vmThreads `4.93s`, default loader+default pool `6.74s`). Sequential caching/load differences prevent claiming one-line import fix caused speedup; **no default isolation/pool changes**. Non-isolated DOM sharing threatens test order correctness.
- **Maple improvement:** existing FMS `target_preflight` now reads the installed Vitest `version` via a size-bounded, scoped manifest and sets `cliFlagsVerified:false`. This exposes the need to verify CLI compatibility without adding test execution to preflight. Real FMS preflight **12/12 PASS**; pure selection **18/18 PASS**; safe-entry **56/56 PASS**.
- **Next:** use direct Git/Vitest for focused diagnostics; let FMS owner workflow run full frontend/build/browser gates before any feature merge. Maple's R2/P4 generic `act` remains DENY ALL; no model-generated executor or new package.

## ADR-055: Scope content drift attestation to reviewed FMS files, not universal repository bytes (2026-11-02)

- **Problem:** unchanged branch/HEAD and Git porcelain can conceal an edit to an already-modified source file. This happened during a real FMS browser trial; a later green result would have been misleading without fresh source verification.
- **Implemented:** fixed FMS `target_preflight` computes a 64-hex SHA-256 digest of Git status plus Git blob IDs for **eleven reviewed source/test/config files** using read-only `git hash-object --no-filters --stdin-paths`. Requests may provide an exact `expectedFingerprint`; drift => nonzero `TARGET_STALE`, malformed => `TARGET_BLOCKED`. Two captures check for visible changes during preflight. No arbitrary caller paths, broad filesystem walker, extra dependency or executable action. [Tests and limitations](evidence/MAPLE_REVIEWED_SOURCE_FINGERPRINT_20261102.md).
- **Verified:** disposable Git same-status/different-file-content **12/12 PASS**, actual FMS read-only preflight **16/16 PASS**, safe-entry contract/denial **60/60 PASS**; FMS not mutated. The current registered test runner and `project_health` contracts are unchanged.
- **Explicit limits:** not an atomic view, adversarial host sandbox, whole-worktree or ignored-file attestation; edited files outside the reviewed set and dependencies are not covered. Re-attest just before separately authorized execution and stop on mismatch. Direct Git remains preferable for trivial checks. General Maple desktop `act` and the independent R2/P4 host boundary remain HOLD.

## ADR-056: Verified task outcomes, not successful tool invocation (2026-11-02)

- **Trigger:** a workout-music request was reported as completed after a YouTube URL launched, despite no playback proof. Subsequent Maple and general Windows GSMTC checks showed zero exposed media sessions; playback remains **NOT VERIFIED**. A real action can succeed at transport/process level while failing at the user's desired result.
- **Decision:** every Maple-assisted action workflow must specify the **observable end state** and relevant exact target before execution. Treat tool acknowledgement as **ACTION_ACCEPTED**, not **VERIFIED**. Re-observe independently after each consequential step and compare against the original acceptance criterion. Use bounded recovery only when permissions, correct target and non-duplication can be proven; do not blindly retry effects after transport uncertainty. Final task receipt must distinguish `VERIFIED`, `FAILED`, `BLOCKED`, `NOT_VERIFIED`, and `UNKNOWN` after possibly committed side effects, with evidence and remaining gaps.
- **Examples:** YouTube URL opened != video actively playing or audible; a successful HTTP response != persisted booking; a CLI exit code of 0 != a passed test; a UI success toast != a recorded refund. Independent authoritative state and idempotency matter. Audio requires exact tab/video plus playback and output verification, which current Maple Firefox read-only media probing does **not** provide.
- **Security:** observation is not permission. No broad Desktop Commander action channel, unrestricted shell, raw browser input, host security bypass, or unverified retries are enabled by this decision; existing R2/P4 general `act` HOLD persists.
- **Status:** accepted product and assistant-operation requirement; **universal execution/verifier implementation NOT SHIPPED**. Future tested capability must include correct-target checks, uncertain-result handling, independent postconditions, and explicit truthful incomplete receipts before release.

## ADR-057: Prefer existing Playwright CLI as Maple's agent-browser candidate (2026-11-02)

- **Status:** accepted **for bounded experimental evaluation**, not a production browser executor or expanded action permission. [Phased B0–B7 decision and acceptance plan](BROWSER_ADAPTER_DECISION_AND_PLAN_20261102.md). [Canonical current state](PROJECT_STATE.md).
- **Evidence:** Maple's pinned Playwright `1.64.1` under `tools/browser/node_modules` exposes `node tools/browser/node_modules/playwright/cli.js cli --help` (exit 0; named `-s=` sessions, open/goto/snapshot/find/click/fill, tab commands and powerful extras). Microsoft's maintained CLI docs describe isolated browser sessions and monitoring. The local test proves **availability/help only**; no agent CLI-managed browser run, dashboard/session isolation proof, personal Firefox control or verified audio was achieved in this decision.
- **Choice:** trial **Playwright CLI** for bounded cross-call browser observations while continuing to use the **existing Playwright SDK/Test** for deterministic controlled fixture workflows and independent page/network assertions. Do **not** install BrowserOS, vercel-labs/agent-browser, Playwright MCP, fork Chromium or create an additional chatbot/daemon by default. Keep agent-browser's strict `--pin-tab` and durable CDP-tab identity design as comparative references if the CLI proves inadequate; its daemon/runtime and policy risk are not justified yet. Compare direct SDK against CLI with the same fixture, correct-target semantics, output size, p50/p95 and recovery behavior before adoption.
- **Security and product constraints:** never treat CLI session state, snapshot refs, local allowlist or an HTTP response as authority; CLI exposes `eval`, CDP/remote attach, raw network/credential/storage, file transfer and other potentially dangerous verbs. Start only owned localhost, temporary nonpersistent sessions with explicit task-scoped limits. `ACTION_ACCEPTED` and `VERIFIED` remain distinct (ADR-056); no blind retries on unknown side effects. Existing Desktop Commander host cannot enforce Maple-only authority, so **R2/P4 general `act` remains HOLD**, regardless of CLI adoption.
- **Sequencing:** B0 documentation → B1 pinned capability/help → B2 finite isolated CLI fixture tests → B3 SDK-vs-CLI comparison + B4 task-result contract → optional separately consented B5 media → B6 existing R2/P4 trust boundary → B7 real/sensitive workflow release. A blocked gate stops escalation, not a reason to switch to a broader untrusted tool.
- **B2/B2.1 evidence checkpoint (2026-11-02):** The original one-session CLI proof passed **19/19** after correcting default Chrome, wrong-root snapshot reference and artifact cleanup. Follow-up **B2.1 ten fresh serial CLI sessions passed 280/280** with exact pre-action tab validation, tab-index reuse refusal, one independently verified localhost effect each and scoped session/artifact cleanup. **Not** a durable CDP page identity, browser crash/restart test, independent network isolation, performance win or R2/P4 general action release. [Current B2.1 evidence](evidence/MAPLE_B21_SERIAL_SESSION_RELIABILITY_20261102.md).
