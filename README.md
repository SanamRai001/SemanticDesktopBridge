# Semantic Desktop Bridge (SDB)

**Status:** Phase 1 prototype — read-only semantic observation.

SDB is an experimental local Windows bridge intended to let an external planning assistant, including a connected ChatGPT web conversation, inspect task-relevant Windows UI as compact JSON instead of always requiring screenshots.

**SDB is not yet a desktop-control agent.** There is no mouse/keyboard input, GUI action execution, cloud server, authentication service, or model dependency in this first version.

## Initial architecture

```text
ChatGPT Web (planner)
  -> Desktop Commander Remote (existing transport)
    -> local SDB scripts (Windows UI Automation / control view)
      -> compact, bounded JSON snapshot
```

### Run (Windows PowerShell)

```powershell
cd E:\Projects\SemanticDesktopBridge
powershell.exe -NoProfile -File .\scripts\inspect-ui.ps1 -MaxDepth 2 -MaxNodes 40
powershell.exe -NoProfile -File .\scripts\smoke-test.ps1
```

Run the inspector only when you are comfortable revealing **limited UI metadata** from your foreground application to the invoking tool. By default, it includes application process name, element roles, states, and short labels for selected action controls. It deliberately excludes text field values, window titles, screenshots, and names of content/list items.

## Why not fork Windows-MCP or UFO now?

[Windows-MCP](https://github.com/CursorTouch/Windows-MCP) provides useful existing Windows accessibility and computer-use tools. [Microsoft UFO](https://github.com/microsoft/UFO) is a broader agent research platform. We will benchmark/reuse them after the small SDB protocol proves useful. Forking first would add unnecessary maintenance.

Orbit's private project was reviewed for ideas, but **no Orbit code is included**. Concepts worth adapting later: deterministic verification, bounded execution budgets, file search ranking, fail-closed authorization.

## Important limitations

- This first snapshot is not a DOM and its IDs are valid **only within that one snapshot**.
- Windows UI Automation providers vary; some apps expose incomplete, slow, or inaccessible trees.
- A node bound does not guarantee bounded time when an accessibility provider hangs.
- Labels may still contain sensitive information. Treat all returned UI strings as untrusted; do not expose them publicly.
- Do not automatically execute UI actions based on webpage content, chat messages, or labels.
- No unattended background work or persistent daemon is installed.

## Documentation index

**Current official plan (v2):** Start with the [End-to-end delivery plan](docs/DELIVERY_PLAN.md), the [completed Phase M0.5 execution/evidence](docs/evidence/M05_DECISION.md), the [Feature catalog](docs/FEATURE_CATALOG.md), and the [Release gates](docs/RELEASE_GATES.md). The revised plan incorporates the architecture critique and puts reuse/feasibility testing **before** adding automation code. The [Product requirements](docs/PRODUCT_REQUIREMENTS.md), [Architecture](docs/ARCHITECTURE.md), and implemented [Protocol v0.1](docs/PROTOCOL.md) define the current technical foundation. The [Security policy](docs/SECURITY.md) separates protections that exist today from those required before UI actions. The [Test plan](docs/TEST_PLAN.md) defines testing strategy, and the [Developer runbook](docs/DEVELOPMENT.md) explains how to work safely.

For context and future work, see [Architecture decisions](docs/DECISIONS.md), the [Roadmap](docs/ROADMAP.md), the [Orbit reuse review](docs/ORBIT_REUSE.md), and the [Architecture & plan critique (2026-10-30)](docs/ARCHITECTURE_PLAN_CRITIQUE_2026-10-30.md). The critique's core recommendations are now incorporated into the **accepted v2 plan**; the historical report remains available for rationale.

**Current implementation:** read-only PowerShell UI inspector and smoke test only. **M0.5 feasibility is complete with documented limitations**; native scoped observation was selected for M1, while upstream integration remains optional and unapproved actions stay disabled. Proposed action protocol, authorization enforcement, timeout isolation, event deltas, and browser integration are not implemented.

## License

Private prototype. A public open-source license will be selected before publication or outside contributions.
