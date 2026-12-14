# Maple — Comprehensive Product Feature Map

**Document purpose:** Single product-capability map covering Maple's retained visions, existing implementation, remaining work and delivery dependencies.  
**Baseline:** GitHub `main`, commit `06cc6124b8bc982a9974e2eef355dd4f4055aa3d` (14 December 2026).  
**Working branch:** `docs/maple-comprehensive-feature-map`, created from that exact baseline.  
**Status rule:** This document classifies product capabilities against inspected source and existing evidence. `PROJECT_STATE.md` remains the canonical record for current local branch, runtime, tests and live verification.  
**Important:** Source presence, fixture tests, live runtime behavior and complete end-to-end product acceptance are different levels of evidence.

---

## 1. Product vision — all three foundations are retained

Maple is a personal AI operating environment that connects AI conversations, Windows computer control, personal workflows and multiple devices through one secure, extensible platform.

The complete product must preserve and combine all three foundations below. None replaces another.

### 1.1 Original SDB: Windows computer automation

**Retained as a core product requirement.**

Maple must progressively let its owner operate their Windows computer through authorized AI conversations and task workflows.

Required capabilities:
- Windows UI Automation (UIA) and semantic control discovery.
- Native Windows controls and supported application interaction.
- Browser automation and browser interaction.
- Terminal, PowerShell and other supported command execution.
- Filesystem and project operations.
- Process and application lifecycle management.
- Multi-step task planning, execution and recovery.
- Independent verification of intended effects.
- Permission boundaries, owner approvals, cancellation and audit history.
- Honest outcomes when an action is blocked, failed or uncertain.

The old SDB implementation plans may be historical. The computer-control ambition is not.

### 1.2 Two-device personal assistant: Android + Windows

**Retained as a core product requirement.**

Maple must connect the Windows execution host and a native Android companion into one personal-assistant experience.

Required capabilities:
- Windows as the primary computer-execution host.
- Native Android companion application.
- Secure device pairing and revocation.
- Same-Wi-Fi access.
- Secure remote access from outside the local network.
- Shared task, activity and notification experience.
- Cross-device task submission and monitoring.
- Personal assistant workflows.
- Voice interaction.
- Optional synchronization of selected personal data.

The previous Android-first plan was archived as an implementation sequence, not rejected as a product ambition.

### 1.3 Current Maple platform: AI execution and management

**Retained as the implementation foundation.**

Required capabilities:
- Maple Gateway, local services and lifecycle management.
- Control Center and CLI.
- Shared task orchestration.
- Multiple AI clients and model providers.
- MCP and integration management.
- Capability/adapter discovery.
- Central authorization and audit.
- Configuration and secret management.
- Workspaces and developer tooling.
- Extensible capabilities and reusable workflows.

### 1.4 Product promise

An owner can ask an AI interface to do useful work on their Windows PC. Maple resolves the authorized workspace and capabilities, plans and executes bounded work, requests approval when required, verifies the result and reports what happened. The same owner can manage personal life workflows and access Maple from Android, locally or remotely.

Maple is not merely a chatbot, dashboard, MCP server, productivity tracker or generic agent framework. It is the system connecting reasoning to authorized actions and personal workflows.

---

## 2. Product experience and system boundaries

These are connected surfaces over shared capabilities, not separate products with duplicated execution engines.

| Experience | Primary responsibility | Must not become |
|---|---|---|
| **My Maple / Personal Workspace** | Personal dashboard, goals, tasks, schedule, learning and reflections | A duplicate technical administration console |
| **Maple Control Center** | Configure, monitor and manage Maple services, permissions, providers, MCP, integrations, workspaces and tasks | The computer-execution engine itself |
| **Maple Android** | Mobile access to personal workflows, Ask Maple, task activity, approvals and paired devices | A second independent agent/runtime |
| **Supported AI clients** | Submit requests and use authorized Maple capabilities through supported contracts such as MCP | A route around Maple's authorization and audit policy |
| **Windows execution host** | Execute authorized terminal, browser, desktop, filesystem and process operations | An unrestricted shell or implicit permission boundary |

### 2.1 Logical architecture

1. **Experience layer:** Personal Workspace, Control Center, Android and external AI clients.
2. **Intelligence/orchestration layer:** provider routing, planning, task lifecycle, memory and approvals.
3. **Capability layer:** MCP, adapters, integrations, skills and capability registry.
4. **Execution/device layer:** Windows terminal, files, processes, browser, UIA/native controls and paired devices.
5. **Trust layer across all layers:** owner identity, client identity, scoped authorization, secret handling, audit, verification and recovery.

The Control Center manages Maple; it does not replace the Gateway, policy evaluator, task engine or execution adapters.

---

## 3. Status and evidence definitions

Use two separate questions for every capability:

- **Implementation status:** Does the relevant source or product surface exist?
- **Verification status:** What has actually been demonstrated, and at what level?

### 3.1 Implementation labels

| Label | Meaning |
|---|---|
| **Implemented foundation** | Relevant code/API/module exists, but the complete user workflow may not. |
| **Partial** | Some product behavior exists; important capability, UX, lifecycle or acceptance gaps remain. |
| **Planned** | Accepted product requirement with no verified implementation found in the inspected source/docs. |
| **Unknown** | Available evidence is insufficient to make a reliable claim. |
| **Historical** | Old plan or implementation evidence retained for traceability; not an active delivery sequence by itself. |

### 3.2 Verification labels

| Label | Meaning |
|---|---|
| **Source inspected** | Relevant implementation was inspected in the GitHub source snapshot. |
| **Test evidence** | A named test or fixture result exists in project evidence. |
| **Live verified** | Real local service/application/device behavior was exercised and independently checked. |
| **End-to-end accepted** | The full user workflow works through its intended interface, with authorization, failure handling and result verification. |
| **Not verified** | No sufficient evidence was found for the relevant level. |

A UI screen, route, adapter registration, test fixture or tool schema does not by itself establish end-to-end completion.

---

# 4. Feature inventory and current status

The following classifications reflect the inspected 14 December GitHub source and the available documentation. They are deliberately conservative where the project-state record is stale or where live acceptance was not inspected.

## F1 — Maple Control Center

**Priority:** P0 — first product-delivery focus.

| ID | Capability | Current status | Evidence / remaining work |
|---|---|---|---|
| F1.1 | Overview dashboard | **Partial** | `OverviewView.tsx` exists and displays runtime/adapter information. Verify accuracy against live runtime, useful empty/error states and responsive UX. |
| F1.2 | Workspaces | **Partial** | Config API supports workspace listing/upsert/activation/removal. No dedicated Workspaces navigation view was found in the inspected Control Center navigation. Add a complete management experience. |
| F1.3 | Tasks | **Partial** | `TasksView.tsx` supports task listing, creation, input, events/SSE, cancellation, resume and reconciliation. Verify full task workflow and connect remaining AI conversation experience. |
| F1.4 | Permissions | **Partial** | `PermissionsView.tsx` provides grant, folder/block, feature and policy simulation surfaces. Simplify and verify complete owner authorization, expiry, revocation and consistent UI/CLI policy. |
| F1.5 | Providers | **Partial** | Providers view and provider types/configuration foundations exist. Verify complete add/edit/test/default/model/fallback/cost/secret UX. |
| F1.6 | MCP management | **Partial** | `McpView.tsx` includes inbound, outbound and tunnel sections. Outbound lifecycle routes and manager exist. Verify real connections, tool execution, failure handling and permissions. |
| F1.7 | Integrations catalog | **Partial / Unknown** | Adapter registry exists and MCP is grouped as “MCP & Integrations”. A complete separate integration catalog, installation/configuration UX and first-party integration ecosystem are not established. |
| F1.8 | Tunnel management | **Partial** | Tunnel configuration API and Control Center form exist. Configuration is not proof of an active tunnel lifecycle, secure remote mobile API or recovery. |
| F1.9 | Service management | **Partial** | Runtime status and unified lifecycle/CLI foundations exist. Complete owner-facing start/stop/restart, readiness, failure diagnosis and recovery need verification. |
| F1.10 | Activity and audit | **Partial** | Activity view and audit foundations exist. Verify filtering, useful event detail, actor attribution and links to task/permission outcomes. |
| F1.11 | Control Center UX quality | **Partial** | 14 December commit overhauled navigation, authentication, styles and core views. Browser-level visual, accessibility, responsive and workflow acceptance remains outstanding. |

### F1 current navigation

The inspected navigation defines six main areas:
- Overview.
- Permissions.
- MCP & Integrations.
- Tasks.
- AI Providers.
- Activity.

**Identified product gaps:** dedicated Workspaces management; a clearer integration catalog; complete service/tunnel lifecycle controls; and a consistent cross-surface view of devices once mobile exists.

## F2 — Integrations and capability ecosystem

**Priority:** P0.

| ID | Capability | Current status | Evidence / remaining work |
|---|---|---|---|
| F2.1 | Adapter registry | **Implemented foundation** | `adapter-registry.cjs` describes workspace, terminal, browser, desktop/UIA and outbound MCP adapters. Verify all reported states against actual availability and authorization. |
| F2.2 | Outbound MCP connections | **Partial** | `outbound-mcp-manager.cjs` supports stdio and Streamable HTTP transports, connection lifecycle and discovery. Complete production acceptance, security review and failure recovery. |
| F2.3 | Outbound MCP tool discovery | **Implemented foundation** | Manager and routes expose discovered tools. Verify schema validation, namespacing, refresh, stale-tool handling and user-visible diagnostics. |
| F2.4 | Outbound MCP tool calls | **Partial** | Tool-call route and policy/audit path exist. Review owner-approval semantics carefully; caller-supplied confirmation must never become proof of owner consent. |
| F2.5 | Inbound MCP configuration | **Partial** | Inbound client/link configuration and provisioning UI exist. Verify each configured link is connected to its intended live transport and authenticated client identity. |
| F2.6 | Capability contracts | **Partial** | Adapter metadata and MCP namespacing exist. Define consistent typed inputs/outputs, availability, permission declarations, versioning and failure contracts where missing. |
| F2.7 | Integration registry/catalog | **Planned / Partial** | Adapter registry is not yet a full user-facing installable integration ecosystem. |
| F2.8 | First-party integrations | **Partial / Unknown** | Existing workspace, terminal, browser and desktop capabilities are candidate first-party integrations. A complete set of independently managed integrations was not established. |
| F2.9 | Third-party integrations | **Planned** | Installation, configuration, version compatibility, removal and lifecycle experience remain to be delivered. |

### First-party integration candidates

Prioritize useful capabilities that Maple already needs:
1. Windows workspace/filesystem.
2. Terminal and process management.
3. Browser.
4. Windows desktop/UIA.
5. Git and GitHub.
6. Database tooling, including PostgreSQL.
7. Calendar and notifications.
8. Additional personal services only when a real workflow justifies them.

Do not build duplicate engines. Reuse the existing execution/task/policy boundaries and integrate proven libraries or tools behind clear adapters.

## F3 — Execution experience and Windows computer control

**Priority:** P0 — defining Maple capability.

**This phase is mandatory. Terminal, browser and desktop control through AI conversations must not be dropped or treated as optional advanced extras.**

| ID | Capability | Current status | Evidence / remaining work |
|---|---|---|---|
| F3.1 | Prompt-to-task | **Partial** | Task engine and task-creation UI exist. Complete the ordinary AI-chat-to-task workflow, context binding, progress, approval and result retrieval. |
| F3.2 | Durable task lifecycle | **Implemented foundation / Partial product** | `task-engine.cjs` has a substantial state machine, task events, budgets, recovery and UNKNOWN handling. Verify live restart/reconnect and real workflow acceptance. |
| F3.3 | Task progress and history | **Partial** | Tasks UI, events and SSE updates exist. Improve step-level progress, output/evidence presentation and cross-client retrieval. |
| F3.4 | Cancellation and recovery | **Partial** | UI actions and task-engine states exist. Verify real worker cancellation, uncertain side effects and restart recovery end-to-end. |
| F3.5 | Terminal and commands | **Implemented foundation / Partial** | Maple command/job tools and bounded execution contracts exist. Complete reliable interactive/noninteractive workflows, output streaming, resource limits, cleanup and task-level verification. Do not expose an unsafe unrestricted shell shortcut. |
| F3.6 | Persistent processes | **Implemented foundation / Partial** | Managed process lifecycle tools exist. Verify readiness, ownership, logs, reconnect, stop and recovery without affecting unrelated processes. |
| F3.7 | Files and project operations | **Implemented foundation / Partial** | Scoped repository discovery, file read/edit, Git and bounded checks exist. Complete consistent task integration, workspace UX, diff/result presentation and real end-to-end verification. |
| F3.8 | Managed browser automation | **Partial** | Playwright and isolated browser workflows exist. General multi-step browser operations, origin/session safety, independent effect verification and recovery require acceptance. |
| F3.9 | Existing personal browser access | **Partial / Unknown** | Existing-browser consent/selected-tab foundations are separate from isolated Playwright. Verify actual supported browser extension and page-operation contract; never silently attach to personal profiles. |
| F3.10 | Windows desktop observation | **Implemented foundation / Partial** | UIA/WinApp observation and supported-app inspection exist. App compatibility, freshness and safe information disclosure require further acceptance. |
| F3.11 | Windows desktop actions | **Partial** | Narrow semantic operations exist for selected supported controls. Some dispatches are explicitly unverified; provider readback is not necessarily independent application evidence. Broader reliable interaction remains open. |
| F3.12 | Native Windows controls | **Partial** | UIA/WinApp control discovery and narrow interaction foundations exist. Complete action classes, target revalidation, approval, effect verification and recovery. |
| F3.13 | Visual/screenshot interaction | **Partial / Unknown** | Bounded screenshot-provider design/evidence exists, but capture compilation, application compatibility, disclosure and connector delivery need explicit verification. |
| F3.14 | Multi-step computer workflows | **Partial** | Task engine and adapters provide foundations. Complete planning, bounded steps, checkpoints, stop/takeover, recovery and independent postconditions across terminal/browser/desktop. |
| F3.15 | AI-client PC control | **Partial — core requirement** | Maple is designed for ordinary ChatGPT and other supported AI clients through MCP. Complete and qualify the full conversation → authorized task/tool → progress → approval → verified result workflow. |

### Required PC-control workflow

A defining acceptance scenario:

1. Owner asks in an ordinary supported AI chat: “Open my project, run its tests and investigate the failures.”
2. Maple identifies the intended workspace and available capabilities.
3. Maple prepares a bounded plan and identifies required permissions.
4. The correct owner/client authorization is enforced; approvals are explicit where required.
5. Maple performs terminal, filesystem, browser or desktop steps through the relevant adapters.
6. Maple reports progress and supports cancellation.
7. Maple independently checks the requested outcome.
8. Maple returns evidence, changed files/logs and a truthful result.
9. The owner can inspect the task later in the Control Center or Android app.

A successful tool dispatch is not proof that the requested computer task succeeded.

### Supported execution strategy

Prefer the strongest suitable interface for the task:
- Typed application API or CLI for machine state.
- DOM/ARIA and Playwright for browser semantics.
- UIA/WinApp for supported native desktop controls.
- Narrow, explicitly approved visual interaction only when structured interfaces are insufficient.

Unsupported applications and uncertain outcomes must be reported honestly. Never bypass login, UAC, protected application boundaries or anti-automation controls.

## F4 — Personal Workspace / My Maple

**Priority:** P1.

**Current status: Planned.** The inspected source and active docs do not establish a complete personal productivity workspace. This is an additional product domain, not a replacement for developer workspaces or Maple's execution workspace.

| ID | Capability | Status |
|---|---|---|
| F4.1 | Personal home/dashboard | Planned |
| F4.2 | Daily objectives | Planned |
| F4.3 | Long-term goals and milestones | Planned |
| F4.4 | Habits and routines | Planned |
| F4.5 | Calendar, events and schedule | Planned |
| F4.6 | Personal tasks and reminders | Planned |
| F4.7 | Personal projects | Planned |
| F4.8 | Learning/study plans and progress | Planned |
| F4.9 | Notes, reflections and journal | Planned |
| F4.10 | Weekly/monthly reviews | Planned |
| F4.11 | AI-assisted daily planning and summaries | Planned |

### Important boundary

Personal Workspace data must remain useful when the Windows Gateway is stopped or offline. It should have an intentional persistence model and should not depend on the computer-execution runtime merely to display personal information.

Do not adopt Neon or another cloud database as a mandatory dependency without a separate data ownership, offline, privacy, sync and cost decision. Local-first persistence remains the default product principle.

## F5 — Maple Android

**Priority:** P1.

**Current status: Planned.** No complete Android application was established in the inspected current source snapshot.

**Approved product direction:** Native Android companion, quality-first, Android support.

**Proposed implementation technology:** React Native + Expo + TypeScript. This is a proposed technical direction, not a claim that the mobile architecture or dependency choice has already been implemented.

### Four primary destinations

| Destination | Main responsibilities |
|---|---|
| **Today** | Personal dashboard, objectives, schedule, tasks and daily summary. |
| **Ask** | Chat with Maple, submit tasks, view progress, approvals and results. |
| **Activity** | Running/recent/completed/failed tasks, notifications and evidence. |
| **Devices** | Paired Windows hosts, connection health, pairing and revocation. |

Additional mobile requirements:
- Secure authentication and device identity.
- QR pairing.
- Offline-aware cached views.
- Reconnection.
- Notification preferences.
- Approval interactions.
- Accessible and polished Android UX.
- Voice input/output as a later capability.
- No duplicate agent engine on the phone.

## F6 — Local and remote mobile connectivity

**Priority:** P1.

**Current status: Planned / Partial foundations.** Tunnel and OAuth/configuration foundations exist, but they do not establish a secure mobile device API or working phone-to-Windows experience.

| ID | Capability | Status |
|---|---|---|
| F6.1 | Secure device identity and pairing | Planned |
| F6.2 | Same-Wi-Fi access | Planned |
| F6.3 | Authenticated mobile API | Planned |
| F6.4 | Remote access from anywhere | Planned |
| F6.5 | Device-scoped authorization | Planned |
| F6.6 | Reconnection and connection health | Planned |
| F6.7 | Task/activity synchronization | Planned |
| F6.8 | Offline state and conflict handling | Planned |
| F6.9 | Push notifications and approval alerts | Planned |
| F6.10 | Device revocation and audit | Planned |

Remote connectivity must be designed as a secure device-access boundary. A configured Cloudflare Tunnel or MCP endpoint is not automatically the mobile API. Use separate, explicit endpoint and authentication contracts.

## F7 — Intelligence, memory and automation

**Priority:** P2.

| ID | Capability | Current status | Remaining work |
|---|---|---|---|
| F7.1 | Multiple AI providers/models | **Partial** | Provider routing/configuration exists; complete provider UX, model selection, fallback, cost controls and real provider acceptance. |
| F7.2 | Long-term personal memory | **Planned / Unknown** | Define product-owned memory, consent, retrieval, correction, retention and deletion boundaries. Do not confuse ChatGPT account memory with Maple's own memory system. |
| F7.3 | Project/context memory | **Partial foundations** | Workspace/task context exists. Establish reusable, scoped context contracts without duplicating existing state. |
| F7.4 | Reusable skills/procedures | **Planned / Partial** | Define typed skill contracts, capability requirements, versioning, permission declarations and execution evidence. |
| F7.5 | Scheduled/recurring workflows | **Partial** | Scheduler foundations exist. Complete user-facing creation, inspection, cancellation, authorization revalidation and run history. |
| F7.6 | Daily AI summaries | Planned | Integrate Personal Workspace, task history and user-controlled context. |
| F7.7 | Proactive assistance | Planned | User-controlled reminders and suggestions; no silent external actions or uncontrolled spend. |
| F7.8 | Voice | Planned | Text-first remains useful. Add voice only with clear microphone permissions, interruption, latency and mobile/desktop acceptance. |
| F7.9 | Provider fallback/recovery | Partial | Ensure fallback never silently transfers private data or authority to another provider. |

## F8 — Advanced capabilities and extensibility

**Priority:** P3, after core workflows are useful and dependable.

- Advanced browser workflows.
- Broader Windows application compatibility.
- Advanced desktop automation and visual fallback.
- More first-party and third-party integrations.
- Reusable capability packages.
- Extensible skills ecosystem.
- Additional host platforms (Linux/macOS) behind truthful host capability contracts.
- Additional device types.
- Advanced voice workflows.
- More sophisticated cross-device synchronization and automation.

Additional host platforms must not be advertised as supported until their host adapters and acceptance suites exist. Windows remains the primary computer-control host.

---

# 5. Cross-cutting product requirements

These requirements apply to every phase, not just a later stabilization milestone.

## 5.1 Security and authorization
- Local-first by default.
- Single trusted owner unless a separately approved multi-user design is introduced.
- Every client has its own identity and scoped permissions.
- One policy evaluator across Control Center, CLI, MCP, mobile and future clients.
- Model output, page content, tool descriptions and provider API keys never grant execution authority.
- Secrets stay out of logs, SSE, task output and client responses.
- Device revocation and permission revocation take effect reliably.
- Network exposure is explicit and disabled by default.
- Validate untrusted network integrations, including SSRF-sensitive endpoints.
- Never use a caller-supplied boolean as proof of human approval.

## 5.2 Execution correctness
- Typed bounded operations.
- Explicit task lifecycle and stable request identity.
- Budgets for time, output and cost where applicable.
- Cancellation and recovery.
- No blind retries after uncertain side effects.
- Independent postcondition checks.
- Distinguish BLOCKED, VERIFIED/COMPLETED, PARTIAL, FAILED and UNKNOWN/NOT_VERIFIED.
- Dispatch receipts do not equal successful task outcomes.

## 5.3 Architecture
- Modular, cohesive components with clear contracts.
- Loose coupling and acyclic dependencies.
- One task engine, one authorization model and shared capability contracts.
- Thin adapters around proven tools.
- Avoid parallel browser engines, terminal managers, schedulers or agent frameworks without demonstrated need.
- Keep Personal Workspace persistence independent from Windows execution availability.
- Preserve platform-neutral orchestration contracts while implementing Windows first.

## 5.4 UX
- Premium, consistent, responsive and accessible interfaces.
- Clear hierarchy and useful defaults.
- Progressive disclosure for advanced settings.
- Honest loading, empty, unavailable, blocked and error states.
- Explain why an operation was denied and how to recover.
- Clear progress, evidence and final result.
- Avoid making owners understand internal rank names or raw implementation details for ordinary workflows.

## 5.5 Testing and evidence
- Unit and state-machine tests.
- Contract tests for APIs and adapters.
- Integration tests across Gateway, Control API and UI.
- Negative authorization and security tests.
- Disposable fixture tests for desktop/browser behavior.
- Real local workflow verification.
- Real browser and Android device verification when those features exist.
- End-to-end acceptance through ordinary supported AI chats.
- Record what was mocked versus what was live.

---

# 6. Key gaps and product risks identified

These are the most important known gaps from the source/docs comparison. They are not a new stabilization-first roadmap; they are constraints to preserve while feature work proceeds.

1. **Documentation drift:** `PROJECT_STATE.md` ends at 3 December, while the latest source commit is 14 December. The old feature catalogue still describes the October Windows-first and archived two-device sequences. The product vision and roadmap are also dated 4 December/November and need reconciliation after this map is accepted.
2. **Control Center completeness:** Current views cover several important management areas, but Workspaces is not a first-class navigation view, and a complete integration catalog and service lifecycle UX are not established.
3. **MCP approval contract:** Outbound MCP exists, but caller-supplied confirmation must not be treated as trusted owner consent. Audit this boundary before considering tool-call authorization complete.
4. **Tunnel versus mobile connectivity:** Tunnel configuration is not a complete remote device API, secure pairing system or Android connectivity solution.
5. **AI-chat-to-PC completion:** Tools and task foundations exist, but the complete ordinary AI-chat → authorized task → progress → approval → verified result workflow still needs explicit end-to-end acceptance.
6. **Desktop capability scope:** Existing UIA/WinApp support is narrow and application-dependent. Dispatch, provider readback and independently verified application effects must remain distinct.
7. **Browser capability scope:** Isolated Playwright and selected-browser designs are not equivalent to unrestricted logged-in browser automation.
8. **Personal Workspace and Android:** These are accepted product requirements but are not implemented as complete experiences in the inspected source.
9. **Memory and voice:** Treat these as Maple product capabilities to design and build, not as features that automatically exist because an external AI client provides them.
10. **Network exposure:** The latest source snapshot's Vite configuration and host settings require an explicit local-only versus exposed-development review before any remote-access feature is enabled. Do not solve mobile access by casually exposing the development server.

---

# 7. Delivery roadmap

The approved delivery order is retained, with the original SDB and two-device ambitions made explicit.

| Phase | Focus | Primary outcome | Priority |
|---|---|---|---|
| **F1** | Complete Maple Control Center | One polished place to understand and manage Maple. | P0 |
| **F2** | Complete integrations ecosystem | Discover, configure, authorize and manage useful capabilities. | P0 |
| **F3** | Complete execution and Windows computer control | Use AI conversations to perform verified work through terminal, browser and Windows desktop controls. | P0 |
| **F4** | Personal Workspace | Useful personal home for objectives, goals, habits, schedule, projects and learning. | P1 |
| **F5** | Maple Android | Quality native Android companion with Today, Ask, Activity and Devices. | P1 |
| **F6** | Local and remote connectivity | Secure pairing, same-Wi-Fi and remote access, synchronization and notifications. | P1 |
| **F7** | Intelligence and automation | Memory, reusable skills, scheduled workflows, summaries, proactive assistance and voice. | P2 |
| **F8** | Advanced capabilities | Broader automation, integrations, host platforms and extensibility. | P3 |

### Cross-phase rule: PC control stays core

F1 and F2 must preserve the contracts and management surfaces needed by F3. F3 completes the user-facing and end-to-end execution experience; it is not permission to defer the original computer-control vision indefinitely.

### Practical sequencing within F1–F3

1. Finish the current Control Center views and connect them to truthful APIs.
2. Make Workspaces, Integrations, Services and Tunnel lifecycle manageable without duplicating existing modules.
3. Complete MCP configuration, discovery, permissions, connection and diagnostics.
4. Connect task creation/progress/result flows across the Control Center and supported AI clients.
5. Qualify terminal, browser and desktop workflows separately, then as bounded multi-step tasks.
6. Verify cancellation, recovery, uncertainty and independent postconditions.
7. Preserve a clear interface for Android to use the same task/capability contracts later.

Do not start a second task engine, second MCP framework, second browser engine or parallel authorization system to achieve these outcomes.

---

# 8. Feature acceptance template

Every feature implementation should identify:

- User problem and expected outcome.
- Phase and feature IDs from this map.
- Current implementation and existing alternatives.
- Scope and explicit non-goals.
- UI/UX behavior.
- API, event and data contracts.
- Capability and authorization requirements.
- Failure, cancellation and recovery behavior.
- Independent verification method.
- Tests and acceptance evidence.
- Dependencies and migration/compatibility risks.

A feature is complete only when its intended user workflow is usable and its important success and failure paths have evidence.

Examples:
- **MCP management:** configure a server, connect, discover tools, inspect permissions, execute an authorized operation, inspect its result and recover from a failure.
- **Windows computer control:** request work in a supported AI chat, authorize it, execute through a supported adapter, verify the intended application effect and retrieve the result.
- **Android connectivity:** pair a real Android device, connect locally, submit and monitor a task, then repeat remotely with device-scoped authorization and revocation.

---

# 9. Documentation ownership and reconciliation

This file is the comprehensive **product feature map**. It does not replace technical architecture, security contracts or live project state.

| Document | Responsibility |
|---|---|
| `MAPLE_FEATURE_MAP.md` | Complete product capabilities, retained visions, status and delivery phases. |
| `PRODUCT_VISION.md` | Product identity, promise and boundaries. |
| `PRODUCT_REQUIREMENTS.md` | User outcomes and functional acceptance requirements. |
| `ROADMAP.md` | Active delivery order and near-term priorities. |
| `ARCHITECTURE.md` | System boundaries, contracts and execution architecture. |
| `PERMISSION_MODEL.md` / `SECURITY.md` | Authorization and trust requirements. |
| `PROJECT_STATE.md` | Current branch/HEAD, runtime, completed work, verification, risks and next implementation phase. |
| `docs/evidence/` | Historical test evidence and investigations. |

### Reconciliation rules

- Preserve evidence documents; do not delete history merely because a plan is superseded.
- Mark old delivery sequences as historical when they conflict with the approved feature map.
- Retain the original SDB Windows automation requirements as active product capabilities.
- Retain the two-device Android + Windows personal-assistant requirements as active product capabilities.
- Avoid creating another project-state/status document.
- Update the other active product documents only as a separate, reviewed documentation-reconciliation step.
- Do not treat this feature map as evidence that a feature has been implemented or live-verified.

---

# 10. Immediate next actions

1. Reconcile the local checkout's branch, HEAD, dirty worktree and stashes before any local integration.
2. Refresh implementation status against the current local source and live runtime; the Maple repository bridge was unavailable during this inspection.
3. Reconcile `PROJECT_STATE.md` with the December 14 source changes and current runtime evidence.
4. Use this map to define the smallest F1 delivery slice, without losing the F3 computer-control contracts.
5. Keep F2/F3 requirements visible while building F1, so the Control Center and integration APIs do not create dead ends.
6. After F1, build F2 and F3 with end-to-end acceptance, then proceed to Personal Workspace and Android.

**Final product principle:** The roadmap stages implementation; it does not shrink Maple's vision. Original SDB computer control, the Android + Windows personal assistant and the current Maple AI execution platform all remain part of one product.
