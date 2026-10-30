# SDB project state

**Updated:** 2026-10-30
**Project:** Semantic Desktop Bridge (private personal project)
**Canonical plan:** [Delivery plan v2](DELIVERY_PLAN.md)
**Workspace:** `E:\Projects\SemanticDesktopBridge`
**Integration branch:** `main`; M1-A feature branch `feat/m1a-bounded-observer-20261030`, implementation commit `a8ff291` from baseline `fe434dd`. For the latest integration HEAD, run `git rev-parse --short HEAD`.

## Goal and boundaries

Let ordinary ChatGPT Web reason about approved Windows desktop tasks, using connected Desktop Commander as transport and SDB as a local, deterministic, policy-controlled observer/executor. Prioritize task-scoped accessibility data over screenshot-per-click, fresh target checks and verified results. No second paid LLM, remote listener or unrestricted desktop control is required.

## Accepted decisions

- **M0.5:** choose `NATIVE_GAP` for narrow Windows accessibility observation; evaluate Windows-MCP for later DOM/action adapters only when safely scoped. See [evidence](evidence/M05_DECISION.md).
- **M1-A:** retain read-only `inspect-ui.ps1` as raw primitive; invoke via `observe-ui.ps1` subprocess wrapper with a finite deadline, sanitized output errors and result validation.
- Actions stay disabled until **M2** authorization and stale-target validation pass; the first controlled action is **M3**.

## Verified progress

- M0: private GitHub repo and PowerShell UIA inspector; original smoke test passed.
- M0.5: read-only isolated Windows-MCP comparison; documented limitations and `NATIVE_GAP` decision.
- M1-A: new isolated PowerShell worker, bounded deadline and stdout/stderr draining, snapshot privacy/schema/parent validation, sanitized error envelope, synthetic cases for hang/crash/malformed output/invalid parent/privacy/oversized output, plus success and depth-zero observation.
- **Behavioral tests:** `powershell.exe -NoProfile -NonInteractive -File .\scripts\test-observe-ui.ps1` returned **8 passed, 0 failed, exit code 0** on connected Windows.
- **Regression:** `scripts/smoke-test.ps1` returned PASS (40 bounded UIA nodes at the observed foreground state).
- No application clicks, typing, screenshots or unapproved app changes were introduced.

## Outstanding risks and incomplete gates

- M1-A process timeout is tested for direct child workers, **not** all COM/UIA provider stalls, abrupt parent death or descendant process trees.
- Child stdout is buffered in memory before the 98,304-byte result limit is enforced; a bounded streaming sink is a potential later hardening task.
- Windows UIA providers vary; the current observation lacks durable target identity, supported control-pattern affordances and authorized app/window scope.
- Real-world File Explorer, browser, VS Code/Electron coverage has not passed M1-C.
- M1-B/C remain required; M1 as a whole is **NOT** complete. M2 policy and M3 real actions are still unimplemented.
- Local fresh-worker startup overhead is measurable; optimize only after preserving the safety contract.

## Next phase

1. **M1-B:** add consent-scoped window/process instance identity, safe UIA capability/affordance hints and explicit unsupported results, with no input capability.
2. **M1-C:** test across a disposable native window, File Explorer, and one browser/Electron app using sanitized metrics, then record limitations.
3. Revalidate architecture/docs/tests; only after the M1 gate, proceed to M2 dry-run permission and stale-target safety.

## Source of truth

Actual repository code and test output override planned docs. See [Protocol](PROTOCOL.md), [M1-A results](evidence/M1A_RESULTS.md), [Release gates](RELEASE_GATES.md) and [Security](SECURITY.md). Keep future milestone updates **in this file**; do not create duplicate status files.
