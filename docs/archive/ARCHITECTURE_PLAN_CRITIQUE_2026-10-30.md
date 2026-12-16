# SDB architecture and project-plan critique

**Audit date:** 2026-10-30
**Scope:** repository `SanamRai001/SemanticDesktopBridge`, `main` at `7037f11`. Static code/document review plus current external implementation research.
**Assessment:** Design critique, **not** a claim that the proposed fixes have been implemented or their tests executed.
**Change policy:** This report proposes amendments; the accepted roadmap/ADRs remain authoritative until a deliberate decision to adopt the changes.

## Executive verdict

**Proceed, but redesign the order of work before adding interaction code.** SDB addresses a practical pain point—full screenshot and model round-trip overhead—but could become an unnecessary rewrite of Windows-MCP, or an impressive read-only UI tree that cannot reliably carry out tasks. The important deliverable is an end-to-end, locally verified task loop **through regular ChatGPT Web**, not a standalone general-purpose automation framework.

The existing `inspect-ui.ps1` and smoke test passed on one desktop snapshot (~40 nodes, ~5 KB). This proves a basic accessibility observation, **not** accuracy, interactivity, privacy against all providers, or a completed chat-to-desktop workflow. No GUI action code was present at audit time.

## Evidence and scope

- Repo: `README.md`, `docs/DELIVERY_PLAN.md`, `docs/ROADMAP.md`, `docs/FEATURE_CATALOG.md`, `docs/PROTOCOL.md`, `docs/SECURITY.md`, `docs/RELEASE_GATES.md`, `docs/DECISIONS.md`.
- Prototype: `scripts/inspect-ui.ps1`, `scripts/smoke-test.ps1`.
- Windows-MCP reference: https://github.com/CursorTouch/Windows-MCP
- Microsoft UIA client caching: https://learn.microsoft.com/en-us/windows/win32/winauto/uiauto-cachingforclients
- Microsoft UIA threading: https://learn.microsoft.com/en-us/windows/win32/winauto/uiauto-threading
- Microsoft UIA runtime IDs: https://learn.microsoft.com/en-us/windows/win32/api/uiautomationclient/nf-uiautomationclient-iuiautomationelement-getruntimeid
- Windows UIPI limitations: https://learn.microsoft.com/en-us/troubleshoot/power-platform/power-automate/desktop-flows/ui-automation/uipi-issues
- Efficiency research: https://proceedings.mlsys.org/paper_files/paper/2026/hash/5edb57c05c81d04beb716ef1d542fe9e-Abstract-Conference.html

No original private Orbit source was copied. No test in this report was executed against real personal apps. Findings are source-supported architecture risks unless explicitly labeled as measured.

## Priority definitions

- **P0 – Decision blocker:** determine feasibility or core value before major development.
- **P1 – Safety/reliability blocker:** must resolve before enabling broadly usable actions.
- **P2 – Important:** must resolve before V1 or while extending coverage.
- **P3 – Optimization:** only when benchmarks prove value.

## Findings: problem, rationale, improvement, proof

### C-01 [P0] We postponed competitor validation until M8

**Evidence:** The current delivery plan places a reproducible Windows-MCP comparison at final M8. Windows-MCP already includes UI-state snapshots, browser DOM mode, conditional wait, desktop-control coordination, app operations, and UIA timeouts. Its presence makes a ground-up rebuild a substantial opportunity cost.

**Criticism:** An architecture can be technically correct but redundant. Building separate action adapters before proving an unmet need makes the project more expensive and riskier.

**Improvement:** Insert **M0.5 — feasibility and reuse spike** *before* M1/M2. Examine Windows-MCP's documented tools and safe configuration, test its ability to operate through Desktop Commander as local transport (do not assume a local MCP server automatically appears as a ChatGPT web tool), compare snapshot payloads, latency, reliability and support for a disposable application. Investigate whether a thin compatibility adapter can provide SDB's JSON and approval contracts.

**Decision gate:** If Windows-MCP covers the operation safely and efficiently, wrap or contribute upstream; only build native code for a measured gap. Do not fork by default.

### C-02 [P0] Too much infrastructure before the first useful action

**Evidence:** M1 covers an observer, M2 dry-run targeting, M3 isolated actions and M4 only then a useful task loop.

**Criticism:** We could spend a long time building schemas while never proving the actual Web ChatGPT → transport → Windows → verified-result loop that motivates the product.

**Improvement:** Run an **early vertical feasibility demonstration** in a disposable test program as soon as a minimal safety gate exists. Validate observation, target resolution, narrowly approved harmless action, postcondition and concise report. Keep an explicitly restricted lab mode rather than weakening the security standard.

**Decision gate:** Stop or pivot if a repeatable task cannot be completed from the desired ChatGPT web transport within reasonable tool-call budget.

### C-03 [P0] The planned V1 scope is broader than the product's primary differentiator

**Evidence:** V1 simultaneously covers UIA, browser automation, file/process actions, visual fallback, cross-app workflows, workflow recipes, permissions and packaging.

**Criticism:** Each adapter is effectively a separate automation platform, with its own identity model and failure modes. A large matrix expands support cost before SDB demonstrates a unique benefit.

**Improvement:** **Minimum lovable V1** should guarantee robust native Windows controls + the local bridge/permissions + one browser test fixture. Treat file management and custom canvases as capability-specific add-ons with explicit supported cases. Keep the original V1 catalog as an aspiration, not a promise of universal coverage.

**Decision gate:** The release is defined by tested workflows and supported capability descriptions, not the number of adapters.

### C-04 [P0] The central success metric does not measure the real user experience

**Evidence:** The plan measures snapshots, bytes, tool calls and task success, but never defines representative *owner tasks* or an explicit budget/experience threshold before implementation.

**Criticism:** 5 KB JSON is not necessarily more efficient than a screenshot if it takes seconds to retrieve or requires three clarification calls. Improving tree compression can make tasks worse.

**Improvement:** Capture 3–5 canonical workflows at project start, including one multi-step task, one unsupported-app scenario, and one change-in-focus failure. Track completion, human intervention, model round trips, total wall time, tokens/bytes where measurable and user-visible errors. Compare all methods in the same environment.

**Decision gate:** SDB must meaningfully reduce round trips **without lowering successful task completion**; otherwise, prioritize interoperability.

### C-05 [P1] The JSON tree lacks the affordances needed to act

**Evidence:** `inspect-ui.ps1` returns `id`, parent, role, optional label, enabled/focused/offscreen. No supported UIA patterns, automation IDs, semantic relationships or action preconditions are exposed.

**Criticism:** A representation can be small yet too impoverished to distinguish or operate controls. Two identical buttons are not safely addressable through role+name alone.

**Improvement:** Introduce a **scoped target descriptor**: app/window identity, local ancestry context, automation ID where present, role/name fingerprint, available control patterns and confidence/ambiguity. This is a *hint*, not a persistent element identifier. Re-resolve within the executor immediately before action. Store unredacted identifiers only locally if a justified permission policy allows them.

**Proof:** duplicate-label and changed-window test cases reject ambiguous/stale targets; only supported patterns appear as executable actions.

### C-06 [P1] Privacy minimization conflicts with task grounding

**Evidence:** The default observer hides content-item labels and all textbox values, and returns some button names. This protects data but makes tasks like "open invoice X" impossible from the default observation.

**Criticism:** Over-redaction encourages blind guesses, while arbitrary inclusion of more text leaks private information. Both outcomes are unsafe.

**Improvement:** Define observation **tiers**: Level 0 structural roles/state only, Level 1 task-scoped labels, Level 2 explicitly permitted targeted text/content, Level 3 targeted screenshot for inaccessible UI. Each tier should expose a purpose, window scope, expiration and max payload. Add local redaction and consent UI before revealing content. Never interpret UI text as a trusted instruction.

**Proof:** authorized target works; unrelated nearby sensitive labels are not transmitted.

### C-07 [P1] Desktop identity is unstable and unsafely implicit

**Evidence:** `GetForegroundWindow()` is queried during execution, and snapshot IDs are new per run. A new window can steal foreground focus between reasoning and action.

**Criticism:** "Foreground window" is a transient global state, not an authorization target. A PID may be reused and a button node ID may be reused between snapshots.

**Improvement:** Use an explicit session/window grant tied to process identity + creation time + window/session handle/context, with short expiry. Guard input with both target checks and foreground ownership verification immediately before execution. Do not use raw UIA runtime IDs as durable identities (Microsoft says they may be reused).

**Proof:** simulated focus-steal, window-close/reopen and PID reuse fail closed.

### C-08 [P1] UIA process and COM model are under-designed

**Evidence:** The current PowerShell script calls `.Current` properties repeatedly while walking the tree and has a node cap but no process-isolated wall-clock deadline. The plan does not yet specify MTA threading.

**Criticism:** Every property retrieval may cause a cross-process call; providers can block. One bad window could make every remote call appear stuck. UI Automation client threading has explicit COM requirements.

**Improvement:** Keep PowerShell as the *probe*, not necessarily as the long-lived engine. In M1, benchmark a .NET worker with dedicated COM MTA UIA access, cached bulk property requests, and parent-process deadline cancellation. Ensure deterministic disposal of event subscriptions and worker processes.

**Proof:** deliberately stuck provider test returns a bounded `provider_timeout`, not an indefinitely hanging chat action. Measure properties/second, snapshot latency and p95.

### C-09 [P1] Agent control and consent are not a protocol, yet

**Evidence:** The docs speak of task authorization, approvals and `executeApproved`, but define neither a local trusted consent mechanism nor binding between a specific approval and the exact action.

**Criticism:** A chat message saying "approved" is not sufficient proof of local user intent for a general agent. Existing Desktop Commander can execute other local commands, so SDB policy alone cannot claim to secure the entire transport or machine.

**Improvement:** Local deny-by-default policy: scoped capability + app/window + operation + target class + time limit + task grant; make write/delete/send/payment strictly separate high-impact categories. A deliberate device-local approval mechanism or a validated trusted-channel approval should bind to one exact request. Store only sanitized receipts, reject replay, support immediate takeover/stop. Clearly state SDB policy governs **SDB entrypoints only**, not arbitrary external tools.

**Proof:** pending approvals cannot be substituted, replayed, redirected to other windows or inferred from UI content.

### C-10 [P1] Action batches could hide failures or duplicate side effects

**Evidence:** M4 proposes loops, retries and verified batches, but does not categorize operations by side effects or idempotence.

**Criticism:** GUI actions are not generally transactions. A "click" can submit a payment or delete a file. Retry on an uncertain result can double-execute it.

**Improvement:** Define action semantics `READ`, `REVERSIBLE`, `WRITE`, `EXTERNAL`, `IRREVERSIBLE`. Require explicit precondition, postcondition and recovery strategy for each action. Never automatically retry uncertain `EXTERNAL` / `IRREVERSIBLE` actions. Record `attempted`, `observed`, `verified`, and `unknown` distinctly.

**Proof:** injecting a timeout after a successful simulated side effect does not cause duplicate execution.

### C-11 [P1] Human takeover and session validity need first-class treatment

**Evidence:** The plan mentions `stop`, but not physical user input, locked desktop, UAC prompts, RDP disconnection, or active user takeover as explicit runtime states.

**Criticism:** A desktop agent can collide with the user's own mouse/keyboard. Windows restricts interaction with elevated or locked windows; bypassing these restrictions is not acceptable.

**Improvement:** Track `AVAILABLE`, `USER_ACTIVE`, `LOCKED`, `ELEVATED_TARGET`, `DISCONNECTED`, `NEEDS_REVIEW`. Use a visible/local stop control and physical-input takeover precedence. Report unsupported/protected states rather than requesting elevation or relaxing UAC.

**Proof:** user input during a batch pauses it; locked/elevated session fails safely; no residual pressed keys.

### C-12 [P2] Semantic and visual fallback should not be independent products

**Evidence:** M6 introduces vision only after M1–M5. Custom canvas editors, often motivating examples, may expose poor UIA semantics.

**Criticism:** Designing selectors without a fallback abstraction can make later image support a disruptive rewrite.

**Improvement:** Define `ObservationProvider` and `ActionProvider` interfaces early, with common confidence, source, freshness and privacy metadata. **Do not implement full vision early**; conduct one targeted feasibility spike to ensure fallback fits the API. Restrict screenshots to approved regions and use them only when accessibility/native data is insufficient.

**Proof:** a fake canvas adapter returns `unsupported`/needs-visual instead of encouraging a blind semantic click.

### C-13 [P2] Browser control needs a separate security model

**Evidence:** Browser DOM/CDP/Playwright is listed generically in M5.

**Criticism:** Browser extensions, privileged debugging sessions and authenticated pages can expose tokens and cross-origin private information. A DOM tree is not equivalent to permission to operate a website.

**Improvement:** Start with an isolated local fixture page and explicit origin allowlist. Specify a browser adapter that respects browser profile/session boundaries, navigation permissions and DOM provenance. Avoid exposing CDP debugging endpoints outside the host. Choose browser-specific adapters after compatibility testing; don't assume one Chromium path works for Firefox.

**Proof:** allowed test form works; unrelated origin and logged-in account actions are denied absent separate consent.

### C-14 [P2] Event deltas and caches are optimization, not the source of truth

**Evidence:** The plan emphasizes state-change payloads, event-driven updates and delta snapshots.

**Criticism:** UIA event signals and UI structure can differ by provider, and identity may shift between windows. Deltas are not inherently correct or smaller once reconciliation overhead is included.

**Improvement:** Keep periodic/full scoped snapshot reconciliation as the correctness path. Add deltas only after measuring real snapshot size/time, with a `baseRevision`, `newRevision`, monotonic sequence, stale flag, and explicit `resyncRequired` response. Do not let cached nodes authorize actions without fresh target verification.

**Proof:** deliberately dropped/reordered event forces safe full refresh.

### C-15 [P2] Real-world app support and packaging need tighter boundaries

**Evidence:** M5–M8 promise cross-app workflows, native launching, a CLI, package and installation while major technology choices remain open.

**Criticism:** Packaging UIA/COM, interactive sessions and browser adapters is a non-trivial product on its own. Without a support matrix, the V1 label can hide failures.

**Improvement:** Publish a **capability matrix** per OS, app family, version, session type, observation/action support, required grants and failure mode. Keep installation local with reversible dependency setup; no auto-start or network listener by default. Do not claim universal control. Implement only the tested applications/operations for release.

**Proof:** clean install/uninstall on an isolated Windows environment; source is reproducible and tool boundaries documented.

### C-16 [P2] The plan lacks hard stop/pivot triggers

**Evidence:** End-stage benchmarking permits switching to an upstream wrapper, but few early time/complexity gates constrain continued work.

**Criticism:** Even good engineering plans invite endless feature expansion. A solo developer should not spend months replicating mature automation infrastructure unless SDB has a measurable benefit.

**Improvement:** Add decision checkpoints after the baseline spike, the dry-run resolver and the first complete task loop. Fail/pivot if supported interactions cannot be verified, if communication costs exceed the baseline for representative tasks, or if SDB cannot offer an identifiable safety/privacy/ergonomics improvement.

**Proof:** each checkpoint produces a short benchmark report and explicit continue / wrap / stop choice.

## Suggested architectural correction

```text
Normal ChatGPT Web (reasoning; only source of new ambiguous decisions)
    |
    v
Connected Desktop Commander (existing authorized command transport)
    |
    v
Local SDB CLI facade (not a second brain, no public listener)
    |
    +--> capability & app/session policy --- user approval / takeover
    |
    +--> task executor: scoped plan + precondition + timeout + postcondition
    |       |
    |       +--> existing Windows-MCP interoperability (if benchmark warrants)
    |       +--> native UIA worker (only for gaps)
    |       +--> browser test adapter (separate origin controls)
    |       +--> allowed file/process adapter (optional)
    |       +--> scoped visual fallback (optional)
    |
    +--> result: verified, blocked, unsupported, needs_review, unknown
              (with minimal metadata and explicit evidence)
```

**Key changes:** SDB is a *policy, protocol and verified-workflow layer* over the best available tools, rather than a new competing UI automation implementation. Every module must justify its existence against existing alternatives. Reuse does not bypass code/dependency audit.

## Proposed timeline adjustment (does not replace the accepted roadmap yet)

| Proposed slice | Goal | Deliverable / go-no-go evidence |
|---|---|---|
| **M0.5 (new)** | Fast feasibility/reuse comparison | Windows-MCP vs current SDB observation on 2 harmless apps; transport feasibility; key gaps |
| **M1A** | Hardening | Process isolation, worker deadline, MTA/caching evaluation, structured errors, consent-scoped observations |
| **M1B/M2** | Safe targeting | Target affordances, window/session binding, capability-specific policy, negative dry-run tests |
| **M3-lite** | First guarded end-to-end demo | Approved harmless action in disposable window, postcondition and failure report through ChatGPT |
| **M4** | Local verified batch | One multi-step owner workflow; fewer round trips without lower success |
| **M5–M6** | Scope only if needed | Browser/local-files and targeted vision feasibility; keep app matrix narrow |
| **M7–M8** | Quality and release | Resilient user takeover, packaging, security/benchmark evidence, V1 declaration |

**Ordering refinement:** The full worker reliability/authorization barriers remain before real user-app actions. The early demonstration may be restricted to a disposable fixture with narrow approval to test the entire loop sooner. Do not enable unrestricted action execution to achieve the demo.

## Acceptance criteria missing from the canonical roadmap

1. **Transport gate:** normal ChatGPT Web actually calls SDB in the user's session; no manual screenshot or copy/paste for test tasks; measure real tool round trips.
2. **Target gate:** no action based only on `nodeId` or stale UIA runtime ID; explicit verification of app/window and unique control.
3. **Consent gate:** local actor confirms action scope; user can interrupt and reclaim control; no unbounded grants.
4. **Execution gate:** distinguish no-op, attempted, verified, unsupported and unknown outcomes; avoid false success and unsafe retry.
5. **Efficiency gate:** compare **end-to-end time**, not just JSON bytes; no degradation in task success.
6. **Privacy gate:** default metadata is minimally scoped; more detail is task-consented, redacted and never treated as instructions.
7. **Failure gate:** disconnected desktop, foreground switch, locked session, wrong app, UAC, hung UIA provider and changed DOM all have explicit safe outcomes.
8. **Novelty gate:** state what SDB adds beyond Windows-MCP, and switch to interoperability if a native rewrite is not justified.

## What to do first (recommended order)

1. **Do not add mouse/keyboard action code immediately.** First measure the existing snapshot and Windows-MCP capabilities, review its available control/safety policies, and test transport interoperability on the private Windows system.
2. Design one disposable "proof task" and its success/failure assertions. Example: identify a benign test window, invoke its safe button through a grant, verify its toggled state, and return a bounded result.
3. Implement the minimum scope/identity/error/timeout needed for that task; avoid a speculative general framework.
4. Complete the task end-to-end, then revisit the adapter architecture with actual measurements.
5. Update `DELIVERY_PLAN.md`, `ROADMAP.md`, `RELEASE_GATES.md` and `DECISIONS.md` **only after accepting the proposed changes**.

## Final judgment

The idea is valuable **if SDB becomes the safe semantic control layer that lets the user's normal ChatGPT Web conversation operate predictable Windows tasks without screenshot-per-click friction**. The biggest threat is **building too much before proving the loop works and before comparing what existing tools already provide**.

**Recommendation:** approve an early M0.5 feasibility/reuse gate, a narrow vertical end-to-end demo and policy-first action contracts. Keep V1 support explicitly bounded to tested capability classes rather than claiming comprehensive automation.
