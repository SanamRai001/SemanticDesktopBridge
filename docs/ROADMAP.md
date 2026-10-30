# SDB roadmap — milestone summary

**Canonical detail:** [End-to-end delivery plan](DELIVERY_PLAN.md)
**Feature-level coverage:** [Feature catalog](FEATURE_CATALOG.md)
**Acceptance gates:** [Release gates](RELEASE_GATES.md)
**Status:** milestone plan, updated 2026-10-30. A completed design is not an implemented capability.

| Milestone | Focus | Exit result | Status |
|---|---|---|---|
| M0 | Repo, safety baseline and observer | Private GitHub project, working read-only UIA snapshot | Complete |
| M1 | Observer hardening | Timeout isolation, privacy/schema tests, multi-app observation evidence | Next |
| M2 | Semantic resolution and authorization | Validated, scope-bound **dry-run only** targeting | Planned |
| M3 | Safe atomic interactions | Approved UIA focus/invoke/select/typing with verification | Planned |
| M4 | Local workflows and Web ChatGPT bridge | Bounded multi-step execution; **MVP release** | Planned |
| M5 | Browser, file and native adapters | Browser DOM + permitted local files and app launch | Planned |
| M6 | Custom interface/visual fallback | Explicit opt-in targeted visual observations | Planned |
| M7 | Security/reliability/usage hardening | Recoverability, permissions, audit, installer/uninstaller | Planned |
| M8 | Evaluation and final packaging | Cross-app benchmark, docs, versioned release; **V1** | Planned |

## Sequencing rule

M0 -> M1 -> M2 -> M3 -> M4 (MVP) -> M5 -> M6 -> M7 -> M8 (V1).

Actual GUI actions cannot be enabled before M2 safety validation. Multi-step local batching cannot be declared functional before M3 atomic action verification. V1 requires documented supported/unsupported application classes; it does not guarantee universal Windows control.

## What is already working

The local `scripts/inspect-ui.ps1` observer emits a bounded parent-linked Windows UIA JSON snapshot, and `scripts/smoke-test.ps1` passed on the connected Windows laptop. No actual UI actions, browser DOM integration, file operations or local workflow executor have been implemented.

## Next engineering slice

M1A: schema/observation contract tests, safe process timeout wrapper, structured error envelope, and non-sensitive telemetry. Then M1B: test a native window, File Explorer and Electron/browser host with explicit consent and measure UI coverage, latency and JSON bytes.

## Scope control

Do not treat a feature as complete until implementation, negative tests, integration evidence and documentation agree. Deferred features (another LLM, always-on agent, multi-device, remote public server) require a separate later release decision.
