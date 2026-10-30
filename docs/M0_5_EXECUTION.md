# M0.5 execution checklist — reuse and feasibility (NEXT)

**Authority:** [Delivery plan v2](DELIVERY_PLAN.md), [Release gates](RELEASE_GATES.md).
**Status:** PASS WITH LIMITATIONS on 2026-10-30. Completed gate evidence is recorded in [M0.5 decision](evidence/M05_DECISION.md), [baseline](evidence/M05_BASELINE.md), and [upstream comparison](evidence/M05_UPSTREAM_COMPARISON.md). Original tasks remain listed for reproducibility; actual GUI action tests stay blocked until M2/M3.
**Safety:** no SDB GUI actions, no changes to personal apps, no installations until their privileges/dependencies have been reviewed.

## Why this phase exists

We cannot justify a standalone Windows automation framework until we compare Windows-MCP's real behavior with SDB's existing observer and verify normal ChatGPT Web ↔ Desktop Commander works reliably.

## Phase A — Baseline and fixture selection (read only)

1. Check `git status --short`, `git branch --show-current`, `git remote -v` in `E:\Projects\SemanticDesktopBridge`. Work from a new small feature branch.
2. Inventory the exact Windows runtime, desktop session type, tested PowerShell version and .NET availability.
3. Prepare *disposable* test data and windows only (e.g. blank Notepad/test window and a local test page later).
4. Define tasks:
   - T1: inspect one native window, return role/label/affordance metadata without a screenshot.
   - T2: harmless approved button/menu action plus expected observable postcondition (**definition only in M0.5; actual input waits until M3**).
   - T3: wrong/focused-app-changed or unexpected dialog → explicit refusal/escalation.
5. Capture SDB baseline via `scripts/smoke-test.ps1` and `inspect-ui.ps1` against the permitted test window; record duration, bytes, node count and errors without emitting sensitive labels.

**Output:** `docs/evidence/M05_BASELINE.md` sanitized summary or date-stamped local ignored artifact. Distinguish test fixture from personal app contents.

## Phase B — Existing-tool review (no blind installation)

1. Inspect Windows-MCP's **current** README, exact version and license, required Python/tool runtime, UIA/DOM/screenshot/action/conditional-wait functions and security model.
2. Determine whether running it locally via CLI/stdio/bridge is feasible with our connected Desktop Commander. A local MCP server does not magically appear as a ChatGPT Web tool.
3. Examine how tool results/DOM and accessibility state can be converted to SDB's contract.
4. Document license, dependency integrity, process lifecycle, privileges, network listeners, auto-start behavior, and what to disable.
5. If installation is justified, use isolated project or temporary location, pin version and verify **read-only** commands first. No automatic UI input or production changes.
6. Compare direct native UIA vs Windows-MCP observation of the same consented test window.

**Output:** `docs/evidence/M05_UPSTREAM_COMPARISON.md` with verified tool facts, limitations and code references.

## Phase C — Transport and architecture decision

1. Confirm ChatGPT can use Desktop Commander to invoke an SDB read-only CLI and obtain compact parseable JSON with no manual user transfer.
2. Record p50/p95 where sample size allows, bytes, tool-call round trips, failure rate, missing UI controls and privacy exposure for both methods.
3. Select one:
   - `WRAP_UPSTREAM`: use Windows-MCP behind a constrained SDB policy/JSON facade.
   - `NATIVE_GAP`: native worker required for a verified missing capability.
   - `HYBRID`: both, with adapter boundaries and narrower responsibilities.
   - `STOP`: transport/capability fundamentally unsuitable for the product goal.
4. Add a one-page ADR with evidence, versions and rejected alternatives.

**Output:** `docs/evidence/M05_DECISION.md`, no unsupported claims.

## Phase D — M1 handoff

1. Draft v0.2 observation/affordance/error schema and app/window scope rules for the chosen approach.
2. Define one process-timeout fixture and one stale/mismatched-target dry-run fixture.
3. Update the active feature catalog and security gap list.
4. Record explicit `M0.5 PASS` or `BLOCKED`, what evidence is missing, and the exact M1 implementation slice.
5. Commit to focused branch, verify no personal data/secrets, then integrate by ordinary reviewed Git procedure.

## Required phase acceptance summary

| Gate | Pass condition |
|---|---|
| G-1 | SDB read-only behavior reverified; environment and command recorded |
| G-2 | Windows-MCP capability/dependency/license facts verified, with explicit install/no-install rationale |
| G-3 | Tested normal-chat/Desktop Commander one-shot observation transport |
| G-4 | Reuse/native/hybrid/stop choice tied to measured task performance and security |
| G-5 | No GUI input, unexpected persistence, privileged process or private-data export in this phase |
| G-6 | M1 contract/test tasks documented, no blanket "all apps supported" claim |

## Stop/pivot rules

If Windows-MCP provides better safe observation/actions: prefer **wrapper**. If automation in this specific chat transport cannot satisfy the basic task: revise interface before building adapters. If UIA cannot provide enough semantics in selected app: keep the limitation explicit and test a supported app before adding vision. If safety boundaries are unclear: stop action development.

## Next-turn instruction

Start with read-only A/B checks and real evidence. Do not implement M3 actions or declare this phase complete from documentation alone. Mark tasks checked only after commands or actual source review and include verifiable evidence.
