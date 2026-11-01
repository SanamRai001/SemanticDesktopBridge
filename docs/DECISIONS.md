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
