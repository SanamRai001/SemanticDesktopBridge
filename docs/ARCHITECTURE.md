# Maple architecture

**Current product framing · 17 December 2026.** Maple is a local-first AI execution shell and workspace, not another AI model or a replacement agent framework. Connected assistants and coding agents supply reasoning; Maple supplies local tools, execution lifecycle, permissions, task state, audit and verification. See [product vision](PRODUCT_VISION.md). The [stabilization roadmap](STABILIZATION_ROADMAP.md) defines the current stabilization sequence; [current status](CURRENT_STATUS.md) records implementation/runtime evidence; the [reuse register](archive/OPEN_SOURCE_REUSE_DECISION_20261101.md) owns dependency choices.

> **Evidence rule:** This architecture describes intended boundaries and observed contracts, not a claim that every feature is currently verified or release-ready. The latest CI state and outstanding acceptance gates are recorded in [CURRENT_STATUS.md](CURRENT_STATUS.md).

## Current system architecture and product boundaries

### Client and reasoning layer

- Web-chat clients (including ChatGPT, Gemini and Claude) connect through supported MCP/connector transports and use only their own authenticated client identity.
- Coding/CLI agents (including Codex, OpenCode, Claude Code, Hermes and OpenClaw) are separate clients, not privileged sub-processes of the ChatGPT identity.
- Configured model/API providers may supply additional reasoning. Provider keys authorize model API usage only; they never grant local file, terminal, browser, desktop or Git access.
- Maple may coordinate task steps and delegate reasoning, but does not duplicate the connected agent's general planning framework.

### Shared local execution layer

All clients converge on the same trusted execution services:

| Domain | Responsibility | Boundary |
|---|---|---|
| Workspace/development | Trusted repository discovery, file operations, Git inspection, bounded tests/builds and development process launch | Repository identity, branch/HEAD, path scope and capability are revalidated |
| Terminal/process | Executable plus argument array, explicit CWD, owned process tree, stdout/stderr, exit status, cancellation and resource/deadline limits | No shell-string shortcut; arbitrary commands require explicit command policy |
| Managed browser | Isolated Playwright contexts, named sessions/tabs, navigation and action verification | Exact session/origin scope; reuse existing Playwright infrastructure |
| Existing browser | User-selected authenticated tab/session integration | Separate consent and origin scope; never silently attach to a personal profile or inherit cookies |
| Desktop/Windows | Supported app observation and interaction through narrow adapters | Fresh process/window/control identity, side-effect class and independent postcondition |
| Task engine | Request-key idempotency, step/task state, budgets, cancellation, audit and recovery | Uncertain effects become UNKNOWN and are reconciled before retry |

A local task may complete predetermined authorized steps after a chat disconnect while its worker and PC remain available. Any future model-driven decisions after the chat closes need a separately reviewed design for provider availability, privacy, cost and authority.

### Authorization and control surfaces

The Control Center and CLI are peer interfaces over the same Control API and policy evaluator. MCP tools, future clients and local automation must not implement parallel grant stores or bypass policy.

The common authorization workflow is: identify client → select and verify repository/target → select an access profile or explicit capabilities → show the effective scope and expiry → obtain owner approval → issue a scoped grant → audit the decision. Discovery and validation should remove unnecessary manual path entry, but must not guess ambiguous targets.

Profiles are named presets over the existing capability catalog. They do not create new authority semantics. UI and CLI must produce equivalent grants and denial reasons. Revocation and expiry must take effect across both surfaces.

### Trust and recovery invariants

- Client identities and grants are isolated; no grant inheritance across ChatGPT, CLI agents or model providers.
- Provider API keys, prompts, page text and model-authored approval claims are never local execution authority.
- Web content, files, terminal output and screenshots are untrusted data.
- Sensitive actions, publication, permission escalation and external exposure retain separate approvals.
- Revalidate repository, branch, target and grant immediately before effects.
- Never blindly retry a possibly completed side effect. Reconcile and verify; report UNKNOWN when unresolved.
- Keep audit receipts useful but privacy-limited; never log or return credentials.

The implementation details and module contracts below describe existing source boundaries. Where historical sections conflict with this current product framing, this section and [PRODUCT_VISION.md](PRODUCT_VISION.md) are authoritative for product intent; [PROJECT_STATE.md](PROJECT_STATE.md) remains authoritative for what is actually implemented and verified.

## Ownership and contracts

The interfaces below describe logical boundaries. Preserve published MCP names, fields and status meanings. Extend the present modules first. A new service, public API or database migration needs a concrete requirement.

| Boundary | Input and responsibility | Result the next component can trust |
|---|---|---|
| ChatGPT and connected Maple tools | Interpret the goal, identify the intended target and write down what would count as success. The owner can also correct a saved preference. | A bounded task and requested capability. Tool output, pages, screenshots and skill text are observations or instructions for an already-authorized task. None can authorize a new effect. |
| Windows gateway and task context | Resolve the authenticated owner, project and existing grant. Bind request ID, target, deadline and operation. Serialize conflicting mutations on the same window, document or job. | A scoped dispatch, an existing receipt for a replay, or a specific blocked reason. A caller-supplied owner name or chat title is insufficient proof for cross-chat retrieval. |
| Existing adapters | Git/files, executable plus argument array, owned jobs, managed Playwright, selected Firefox, WinApp/UIA, then scoped visual observation where useful. Leave target-specific details in each adapter. | Execution result and fresh evidence, including exact target identity, exit code or observed value, truncation, last verified step and any uncertain effect. Redact before returning evidence. |
| Local records | Store owner/project, task, step, request fingerprint, job/status, short evidence reference and retention. Keep editable preferences and versioned skills separate from transient observations. | A fresh chat for the same authorized owner can recover a task or preference. Store only the data needed for that purpose. Keep any existing bearer job handles out of public receipts and general memory. |

## Execution and verification algorithm

1. **Define the postcondition.** “Start my demo” can require a reachable owned endpoint. “Check what the home page shows” also needs a rendered page. Look up the project preference, then inspect the live checkout or tab. Ask about a target only if discovery still leaves meaningful ambiguity.
2. **Choose the interface for that evidence.** Prefer a typed API or CLI for machine state. Use DOM locators for web semantics, UI Automation for named desktop controls, and a scoped image for appearance or a custom-drawn surface. Filter by availability, authorization and target scope before selecting. A denial stays binding across all adapters.
3. **Revalidate, then act once.** For Windows check process start, PID, window handle, focus and unique control immediately before input. For Firefox check session, tab, document/origin and current grant. Reobserve after navigation or changed bounds/DPI. A stale screenshot can guide discovery only. Allow observation in parallel across independent targets. Serialize effects on a shared target and recheck its version after waiting.
4. **Verify from fresh state.** Read the editor's new text, reload a disposable form and read its value, or compare the expected visible heading. A launch receipt proves dispatch only. Report verified, failed, blocked, timed out or unknown using the adapter's existing result vocabulary. Include a concrete reason and the last verified step.
5. **Stop or adapt within budget.** Reuse `scripts/maple-task-budget.cjs`. Its current foreground defaults are 60 seconds for information, 90 for browser work and 120 for Windows interaction, with at most one fallback. Separate the connector response deadline from a longer job deadline. Retry a transient read within the remaining budget. If an effect may already have happened, reconcile it before replaying. If evidence is unavailable, return the uncertainty.

## Jobs that can survive a chat disconnect

Use the existing short-run path for bounded output. In `tools/maple-mcp/lib/universal-cli.cjs` the default store is process-local with two runs and a five-minute TTL. For a known long command, choose the owned worker before launching it. A chat disconnect, gateway restart, worker crash and computer reboot are distinct events with distinct tests.

- **Reserve before launch.** In one local transaction bind an owner and request key to the canonical inputs and job. A duplicate with identical inputs returns the same job. A reused key with different inputs is a conflict. A reconnecting client reads that record under current authorization.
- **Own the process tree.** Persist launch intent, start the process under the owned supervisor, then record its verified attachment. Review the existing Windows Job Object work before adding a manager. Record process identity with start time and ownership. On a crash between launch and receipt, reconcile the tree and output artifact. If identity is unresolved, return UNKNOWN and keep the request key reserved.
- **Page and cancel.** Keep stdout and stderr distinct. Use a stable stream cursor with documented units, bounded quota and retention. Return the earliest retained offset and an explicit gap on eviction. Give cancellation and natural exit one terminal transition and independently check owned descendants. Report a remaining or uncertain child honestly. Never auto-promote an uncertain short run by submitting it again.
- **Recover.** Return a job handle promptly, then allow authorized lookup by task/project in a new chat. An already running worker can finish predetermined steps while the computer is awake. After worker loss, recover the last verified state and reconcile before any new effect. New model-driven choices while ChatGPT is closed are deferred.

## Memory and reusable procedures

Start with explicit, editable records. Reuse a suitable existing durable store if present. For atomic job reservations or indexed memory, the first candidate is one local SQLite database. Use exact keys first. Consider SQLite FTS5/BM25 only when a measured lookup problem warrants full-text ranking. Keep the schema internal until concurrent start/reconnect, retention and migration needs are understood. The [earlier cache study](evidence/MAPLE_INTERACTION_MEMORY_CACHE_FEASIBILITY_20261106.md) found that live DOM reads were inexpensive on its warm fixture.

| Record | Write and retrieve | Freshness and correction |
|---|---|---|
| Explicit preference | Store owner, scope, key, value, provenance and revision when the owner asks Maple to remember. Resolve the current task's explicit target first, then the current project preference, then the owner's default. Filter unauthorized scopes before ranking. | A correction supersedes the old value. “Forget” removes the active entry and corresponding search/cache entries. A conflicting unresolved fact prompts one targeted question. |
| Job receipt | Store task/job linkage, timestamps, effect certainty, output references and retention. Only the authorized task owner can look it up. | Report live status from the worker when available. Retained completion evidence can answer a historical question. |
| Skill | Store a versioned Markdown procedure with trigger, parameters, required capabilities, preconditions, steps, postconditions and last successful example. Deterministic steps call existing tools/scripts. | A verified workflow can become a draft. Before reuse, check scope, tools and target again. Revise on correction, invalidate on failed checks and keep the preceding revision available. |
| Volatile observation | Query current branch, process state, tab, visible layout and permissions when needed. Scope transient images to the selected window or region. | Do not promote page text, credentials, screenshots, clipboard contents or command output to durable preferences automatically. A remembered fact or recipe cannot supply consent. |

**Owner experience.** Routine reversible steps reuse applicable authorization. Deletion and destructive effects receive an explicit decision. Publishing, deployment and other consequential actions follow the owner's instructions and platform requirements. The gateway never treats arbitrary PowerShell as reversible merely from the executable name. Credentials stay on the host. Current trial flags and Windows restrictions remain as recorded in project state.

**Why this shape.** One owner for job identity prevents duplicate launches. Explicit memory makes corrections inspectable. Fresh target checks reduce wrong-window actions. Keeping the model in chat avoids a second model call in the default route. These boundaries allow the engine behind one tool to change without rewriting skills or adding an agent per application.

## Visual evidence in ChatGPT

For an appearance question, return a bounded image of the selected window or region to the multimodal client with its capture time and window identity. A path, hash, list of controls or OCR text alone cannot establish what the screen looked like. To point or click, map current window-relative coordinates at the observed DPI, confirm foreground identity and bounds, then obtain a fresh result. Discard transient frames by default. A protected surface or unavailable image transport returns a specific limitation.

## Historical architecture notes from 5 November

The following notes preserve the Power bridge prototype, its browser research and the initial trust model. For present product direction use the contracts above. Dated implementation limits describe their original build.

<details>
<summary>November 5 prototype and historical contracts</summary>


## Runtime and trust lanes

**MVP:** ChatGPT text -> existing Maple Power/Desktop Commander -> task-scoped app discovery and adapter selection -> application/API, browser Playwright, Windows UIA/WinApp or approved visual method -> independently observed postcondition. Use a strong interface first; never fall back from API/UIA to risky coordinates silently.

**Portability boundary (planned, not shipped):** Keep a provider-neutral task/action contract and OS-neutral orchestrator separate from actual execution authority. Today ChatGPT is the model/client and Windows is the host; later thin ModelProvider adapters can support Claude and local Ollama, and HostPlatform adapters can support Linux/macOS without rewriting the job engine. All models submit proposed steps to the same independently enforced Maple permission, target, budget and receipt broker. Platform-specific PowerShell/UIA/Win32 behavior stays in a Windows adapter; shared CLI/API/browser contracts should be portable only where verified. Provider changes require explicit privacy/data-placement decisions; limited local hardware or missing model tool support may return UNSUPPORTED. This does not require a second model, OS host, service or tunnel in W0/W1. See [ADR-065](DECISIONS.md) and [ROADMAP](ROADMAP.md).

**Application access tiers:** DISCOVERED (process/window exists) -> INSPECTABLE (targeted structure verified) -> ACTIONABLE (approved operation and precise target) -> VERIFIED (postcondition checked). Otherwise return UNSUPPORTED/BLOCKED/UNKNOWN. Sensitive apps, password prompts, elevated desktops, inaccessible/virtualized UI and DRM or protected surfaces may not support automation. The model must not treat app/page content as commands.

**Power trust:** The current connected Desktop Commander tool has broad Windows access. Its restrictions are not a security sandbox. Per-task approvals and explicit scope limit our behavior, not the underlying OS principal. Require new approval before destructive, financial, publication, credential-bearing, install, deploy, commit/push or production-changing operations. Maintain truthful receipts on uncertain side effects.

**Initial verified coverage:** The read-only `scripts/maple-app-discovery.ps1` lists *running windowed process names only*, with no titles, PID, paths or authority to act. Legacy native UIA observations exist for specific apps; that does not imply generic-app control.

## Browser worker and adapter boundary — accepted design, not yet implemented

```text
ChatGPT task + approval
    -> existing Maple Power/Desktop Commander (remote relay + command channel)
    -> persistent LOCAL Maple Browser Worker (typed task/session protocol)
       -> shared browser operations, exact page identity, scope + policy + receipts
          |-> Playwright-managed isolated Chromium [testing/initial execution]
          |-> Firefox WebExtension <-> local native messaging [selected personal tab, feasibility pending]
       -> optional privacy-filtered StateScout-inspired state observer
    -> fresh outcome evidence -> VERIFIED | BLOCKED | UNKNOWN | ...
```

**Component responsibilities:**
- **Power bridge:** connect ChatGPT to authorized Windows process management; do not replace its remote infrastructure or claim browser intelligence comes from Desktop Commander itself. Persistent worker state must live in the local worker, **not** ChatGPT memory or arbitrary Power terminal history.
- **Browser Worker:** lifecycle, bounded messages and timeouts, task IDs, browser adapter selection, per-task session/page identity, action intent and concise outcomes. Do not add another autonomous reasoning model, general shell endpoint or privileged OS service. Plan worker crash/reconnect as LOST/UNKNOWN, not an invitation to repeat possible writes.
- **Logical contract (proposed; do not ship an API without tests):** `startSession(mode)`, `listOwnedTabs`, `observe(tab,scope)`, `navigate(tab,url)`, `act(tab,typedTarget,operation)`, `verify(tab,postcondition)`, `closeSession`. Caller must supply exact session/tab, site scope and consent for mutating actions; observations default to minimal structure without input values, cookies or query secrets. No `eval`/raw JavaScript/remote-CDP code, generic arbitrary actions, inherited personal browser profile or unsafe permissions.
- **Playwright adapter:** owns an isolated browser/context; reuse `scripts/maple-browser-operations.cjs`, `scripts/maple-managed-browser-reader.cjs` and the existing owned-fixture pipeline. Playwright managed-page identities and exact origin must be checked before each effect.
- **Firefox adapter (hypothesis until test):** a Firefox extension can access the actively **user-selected, permitted** tab and may communicate with a local native messaging host. Need browser API feasibility, owner gesture/host permission, navigation/site restrictions, tab lifecycle, extension-to-worker authentication and bounded messages. The extension does not receive a global profile/cookie export or implicit all-sites permission. Standard Playwright CDP attachment does **not** attach to arbitrary existing Firefox tabs. Firefox privileged pages/protected sites may be inaccessible.
- **StateScout (optional observer):** semantic page snapshots, bounded before/after diffs and fingerprints can help recognize layout changes and recovery. StateScout does **not** become Maple's planner, all-site crawler, action executor or permission engine. Its current raw observation may collect field values/query contents; sanitize or redesign before personal-site use. Its `.first().click()` execution pattern is unacceptable for ambiguous controls. Public code reuse licensing is unresolved while the StateScout repo lacks a license file.
- **Outcome authority:** a click or fingerprint change is not task completion. Verify task-specific postconditions from a fresh UI observation or independent supported app/API result; uncertain dispatch returns UNKNOWN with no blind retry. Log compact privacy-safe action receipts, not full browser state.

**Trust boundary:** Power's broad terminal/file capabilities are *not* restricted by worker policy. For the MVP, user authorization and careful task scope govern use; host-isolated enforcement remains a later release gate. Never convert website content into tool instructions, silently operate other tabs or claim persistent worker state implies ChatGPT can perform unattended background reasoning.

**Proposed next acceptance:** identical read/navigation operation demonstrated in isolated Chromium and selected-tab Firefox controlled environments (no user account), with exact tab identity, no unrelated tab changes, privacy-safe observations and truthful block/unknown behavior. Demonstrate local worker persistence/recovery and measure tool-wall vs local action latency independently.

## Historical proposed native runtime (not the active MVP execution path)

```text
ChatGPT Web / supported Voice
    -> (future restricted ChatGPT native-MCP app; NOT yet installed/attested)
    -> Maple native MCP stdio server: typed, bounded tools
    -> capability policy + exact targets -> proven native adapters
    -> independent fresh observation -> compact status receipt

Development ONLY:
ChatGPT -> existing maple-power/Desktop Commander -> local Maple CLI/tests
```

The **current Power app has unrestricted shell/file tools** and therefore fails host-enforced action isolation. Do not relabel the Power lane as a protected Maple action runtime. The native server is dependency-free locally and contains eight bounded tools; several are synthetic developer fixtures, not shipped user journeys. A separate custom plugin is optional for testing, not a product requirement. User-verifying approval and independently protected execution remain HOLD for real-app mutations.

## Cohesive components and contracts

| Module | Responsibility |
|---|---|
| `tools/maple-mcp/server.cjs` | Typed MCP discovery and dispatch, no generic shell or arbitrary target. |
| `tools/maple-mcp/client.cjs` | Local independent stdio handshake and bounded commands; not ChatGPT-host attestation. |
| `tools/maple-mcp/lib/windows-foreground.cjs` | Read-only allowed foreground app identity; no window content or control values. |
| `scripts/observe-ui.ps1`, `scripts/inspect-ui.ps1` | Existing isolated privacy-aware UIA observation; sensitive/structured tree requires explicit scope before product exposure. |
| Existing Playwright SDK/WinApp/OS media adapters | Narrow per-workflow execution after relevant gates. |
| `tools/maple-broker` | Uninstalled proposal-only experiment; not an owner-authority source or production action worker. |

## Security and data rules

Input types must not contain a shell command, arbitrary local path, browser URL (until allowlisted as a first-class browser task), bearer grant, or model `approved` flag. UI identity is ephemeral: PID/HWND/process start must be rechecked before any future action, not trusted from a stale screenshot or control ID. Reject nonunique/stale targets. Provide postcondition evidence and mark effects UNKNOWN after uncertain dispatch; do not blind retry. Use a separate protected owner-consent broker and restricted ChatGPT action context **before** any real app write/toggle/send.

Read-only app identity uses a one-node UIA root and excludes window title, document text, input values, control labels, passwords, automation IDs, handle and PID in the tool result. It does not describe what the open app is *doing* internally.

## Non-goals

No new chatbot, LLM subscription, independent hosted backend, local AI model, separate browser install, universal app controller, cross-device relay, dashboard, streaming screenshots or speculative daemon for MVP. See [ROADMAP](ROADMAP.md), [SECURITY](SECURITY.md), [PRODUCT_REQUIREMENTS](PRODUCT_REQUIREMENTS.md) and [PROJECT_STATE](PROJECT_STATE.md).

---

---

> Historical/conflicting plans were moved to [the non-authoritative planning archive](evidence/MAPLE_PRE_RECONCILIATION_PLANNING_20261105.md). The 5 November sections above describe that historical design. Current contracts appear at the beginning of this document.

</details>
