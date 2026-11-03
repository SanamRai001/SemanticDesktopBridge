# Maple / SDB developer runbook — current v4 and historical observer

## Active phase and engineering order

**Current v4 engineering order (2026-11-02):** [Canonical state](PROJECT_STATE.md) first, [delivery plan](DELIVERY_PLAN.md) and [roadmap](ROADMAP.md) P0–P6 next. For browser workflows the [Playwright CLI B0–B7 plan](BROWSER_ADAPTER_DECISION_AND_PLAN_20261102.md) is the active scoped path: document/inspect installed CLI → controlled named-session localhost fixture → SDK-vs-CLI reliability and outcome receipt proof → optional media experiment → **R2/P4 independent host/consent gate before general real-app actions**. Playwright CLI help and **10/10 fresh owned sessions, 280/280 fixture checks** are verified, including stale numeric tab-index refusal and independent server-side postconditions. [B2.1 evidence](evidence/MAPLE_B21_SERIAL_SESSION_RELIABILITY_20261102.md). Next run B3 SDK-vs-CLI parity/latency; immutable cross-restart tab identity, host restriction and real-app action release remain unverified. Reuse the installed CLI/SDK; don't add servers/packages by default. Historical SDB M0.5/M1-A/M1-B evidence remains valid for *those early tests*, but the old v2/M3/M4 phase language is **not** the current Maple build order.

## Repository and ownership

- Remote: `https://github.com/SanamRai001/SemanticDesktopBridge` (private, personal).
- Local: `E:\Projects\SemanticDesktopBridge`.
- Main integration target: `main` (verify remotely before any release). **Actual inspected local development branch on 2026-11-02:** `feat/m1b-semantic-identity-20261030` at committed base `9557fc6`, with substantial preserved uncommitted Phase 2/fingerprint work. Never assume the checkout is clean or reset it.
- Orbit is a distinct private collaborator repository; do not copy its code or change its branches as part of SDB.
- Neither Windows-MCP nor Microsoft UFO must be forked for initial development.

## Prerequisites (initial phase)

Windows 11 with an interactive session, PowerShell 5.1+ and Microsoft UI Automation .NET assemblies. Existing Desktop Commander connection is the remote transport for this chat; no extra model, Python package, service or web server is required in Phase 1.

## Inspect and test

```powershell
cd E:\Projects\SemanticDesktopBridge
git status --short
powershell.exe -NoProfile -File .\scripts\smoke-test.ps1
powershell.exe -NoProfile -File .\scripts\observe-ui.ps1 -MaxDepth 2 -MaxNodes 40 -TimeoutMs 8000
powershell.exe -NoProfile -File .\scripts\test-observe-ui.ps1
# Internal raw probe only: .\scripts\inspect-ui.ps1 (does not enforce a hard deadline)
```

Only run the inspector with an application you are comfortable inspecting in the foreground. It may reveal **some** control labels and process metadata.

## Safe engineering workflow

1. **Inspect:** verify correct repository, owner, branch, clean/dirty status and existing tests. Avoid overwriting concurrent uncommitted work.
2. **Plan:** identify the smallest scoped change, its threat impact and a corresponding acceptance test.
3. **Implement:** keep modules small, add typed contracts before writing action handlers, and avoid modifying Windows settings or unrelated projects.
4. **Verify:** run read-only smoke tests, negative cases and only the application integration tests expressly scoped to the change.
5. **Document:** update protocol, security, roadmap and decision record when assumptions or behavior change.
6. **Commit/push:** check the diff, absence of credentials and ignored artifacts; push only to the intended personal SDB remote.

For meaningful features, use a focused feature branch and a pull request. Do not commit sensitive log files, UI captures, credentials, generated installers, local config or device-specific absolute paths containing secrets.

## API/code principles

- Default to one-shot **read-only** operations; new write/input capabilities require a separate design review.
- Represent UI elements as short-lived snapshot-scoped nodes; never assume persistent coordinates or persistent IDs.
- Use finite work budgets and process-isolated timeouts for UIA.
- Prefer semantic UIA patterns and native APIs over synthesized mouse coordinates.
- Preserve explicit errors; never claim success without observed postconditions.
- Treat UI output as untrusted data and apply content/permission redaction locally before returning results.
- Keep deterministic logic local; ChatGPT Web remains the planner. Do not add an LLM dependency without a separate decision and cost analysis.
- Use pinned, auditable dependencies; avoid network-open listener and auto-start until separately approved.

## PR/commit checklist

- [ ] Scope is explicit; no unrelated local projects, apps or branches were modified.
- [ ] Schema version and documentation match emitted fields.
- [ ] Test evidence (including failures/limitations) is recorded.
- [ ] Input/privilege expansion is covered by threat modeling.
- [ ] No secrets, private Orbit files, sensitive UI contents, screenshots or `.env` values are committed.
- [ ] New dependencies carry a license/provenance note.
- [ ] Git remote and branch checked before push.

## Troubleshooting

- **No foreground window / UIA inaccessible:** stop; switch to a known harmless application and try again. Never bypass desktop isolation or privilege boundaries.
- **Unexpected/empty control tree:** may be a custom canvas or provider limitation; do not force mouse actions. Record the limitation.
- **Inspector hangs:** invoke `observe-ui.ps1` (not raw `inspect-ui.ps1`); it terminates a timed-out worker. The wrapper itself is still subject to a parent process crash and has not been certified under every UIA/COM failure mode.
- **Read-only command returns JSON but wrong window:** verify foreground app scope; don't act on the observation.
- **Git working tree dirty:** inspect before editing; don't reset/rebase/drop unrelated work.

## Documentation index

[PRD](PRODUCT_REQUIREMENTS.md) · [Architecture](ARCHITECTURE.md) · [Protocol](PROTOCOL.md) · [Security](SECURITY.md) · [Tests](TEST_PLAN.md) · [ADRs](DECISIONS.md) · [Roadmap](ROADMAP.md) · [Browser adapter B0–B7 plan](BROWSER_ADAPTER_DECISION_AND_PLAN_20261102.md) · [Canonical state](PROJECT_STATE.md) · [Orbit study](ORBIT_REUSE.md).
