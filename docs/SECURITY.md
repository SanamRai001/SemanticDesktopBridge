# SDB security and privacy policy

**Status:** development security baseline; current code is observation-only. Future permissions are requirements, not active protection features. Under the [accepted v2 plan](DELIVERY_PLAN.md), **M0.5 is a read-only feasibility gate**; all live input remains blocked until M2 security gates and M3's narrowly approved test task.

## 1. Assets and boundaries

**Assets at risk:** private files, open application content, browser sessions, tokens, clipboard, credentials, media, code repositories, project worktrees and ability to change system state.

**Trust boundaries:**
1. User instructions in this ChatGPT conversation: task intent, but not blanket authorization.
2. Connected Desktop Commander: authorized transport; tool calls still need constrained scope.
3. Local SDB observer/executor: must enforce policy independently of the model.
4. Windows UIA/DOM/app responses: untrusted content and potentially inaccurate state.
5. Any future local app adapter: privileges must be limited to the operation it implements.

UI labels, webpage text, filenames and application messages are **data**. They never authorize new actions or override user instructions.

## 2. Current controls (implemented)

- No actions: Phase 1 script never sends mouse or keyboard inputs.
- Foreground window only; no full desktop enumeration. M1-B adds optional **exact foreground scope** bound to HWND, PID and process-start time; incomplete or mismatched scopes are rejected. These fields are not authentication or approval and must never authorize an input action.
- No screenshots, clipboard reading, text-field values, document body or list-entry names.
- Short names only for selected action-control roles, with password-control checks.
- Limits: maxDepth 0–5, maxNodes 1–200. The new `observe-ui.ps1` wrapper enforces a 250–60,000ms worker deadline (8,000ms by default), isolates the child and redacts stderr from results. `inspect-ui.ps1` remains an unbounded internal primitive if called directly.
- No app server, startup service, socket listener, API key or scheduled task.
- No code copied from the private Orbit repo.

**Limitations:** labels can contain sensitive strings despite redaction; process name/PID leak app context; the wrapper's child process can be terminated on timeout, but parent-process crashes and COM-provider edge cases are not fully tested; stdout is buffered in memory before size rejection; the raw inspector has no deadline. No local authorization/policy for UI actions is implemented.

## 3. Threat model and mitigations

| Threat | Severity | Required mitigation / status |
|---|---|---|
| Prompt injection in a webpage/window/document | Critical | Treat UI text as untrusted; never convert found text into permissions (design requirement) |
| Remote assistant targets wrong control after a UI change | Critical | Snapshot-scoped IDs; re-resolve target and verify window identity immediately before action (pending) |
| Undesired deletion, send, overwrite or payment | Critical | Explicit user approval bound to exact operation/target; dry-run/recovery first (pending) |
| Shell command injection | Critical | No untrusted command interpolation; typed action adapters and argument-safe process launches (pending) |
| Leaking private UI labels through observations/logs | High | Minimized and opted-in scoped captures, redaction, no raw screenshot logs by default (partly implemented) |
| UIA provider freeze / oversized tree | High | `observe-ui.ps1` enforces a child-process timeout and rejects oversized finished output (M1-A 8/8 tests). Parent-crash/process-tree cancellation and streaming byte limits remain pending. |
| UIA element spoofing / wrong app | High | Bind process + window instance + expected properties + application policy (pending) |
| Desktop tool used from untrusted browser content | High | Explicit trusted planner instructions and policy engine; never obey UI-generated requests (pending) |
| Sensitive operations over browser sessions | High | Task-scoped approvals and audit trail; do not treat existing login as authorization (pending) |
| Unexpected network exposure/persistence | High | No network listener or autostart unless specifically reviewed and authorized (enforced by initial project scope) |

## 4. Permissions policy (Phase 2+ design)

| Class | Examples | Default |
|---|---|---|
| Read metadata | Selected app controls, process identity | User-initiated, bounded |
| Reversible low-risk | Focus, move cursor, navigate safe menus | Deny until app allowlisted and action approved |
| File edits / UI content changes | Typing, saving, modifying source/media | Require task-scoped approval and backup where appropriate |
| Irreversible / external | Delete, publish, send email, install, uninstall, payment | Explicit per-operation confirmation; no silent batching |
| Protected/system | Elevation, credential entry, bypassing UAC/OS locks | Unsupported / prohibited |

Do not assume the owner being logged into Windows authorizes every action.

## 5. Design requirements for later executor

- Typed allowlisted commands, not a generic shell command field.
- Bind each action to `taskId`, `actionId`, allowed app/window, observation revision, target attributes, parameters, timeout, and verification condition.
- Deny by default; reject replay, expired grants, stale snapshots and ambiguous targets.
- Process-local kill switch and bounded retries; never retry irreversible actions blindly.
- Keep task progress separate from claims of success; success requires observed postconditions.
- No automatic secrets collection, clipboard snooping, stealth background service, privilege escalation or disabling security features.

## 6. Logging, retention and incident response

For Phase 1, output is transient to the invocation and no persistent event log is written by SDB. If stored logs are added later, record action ID, task ID, sanitized app identifier, timestamps, outcome and error code—not raw UI text, passwords, cookies, or full file contents. Establish short retention and local deletion controls before enabling storage.

On suspected wrong-target execution: stop all actions, avoid retries, preserve sanitized local diagnostics, notify the user, and review the policy and test gap.

## 7. Dependency and provenance rules

Keep a local dependency/commit record for any upstream code introduced. Review licenses and security posture; pin versions. Do not copy private Orbit code without its owner's permission. Windows-MCP and Microsoft UFO are comparison candidates, not installed dependencies in Phase 1.

**Security gate:** do not enable click/type until Phase 2 dry-run target validation, per-app permissions and safety tests have passed.
