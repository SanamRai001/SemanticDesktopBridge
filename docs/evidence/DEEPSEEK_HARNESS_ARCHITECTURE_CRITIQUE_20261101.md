# DeepSeek Harness architecture critique and selective Maple reuse

**Date:** 2026-11-01 | **Scope:** public-source read-only design review, NOT installed/executed on owner PC.
**Owner topology (unchanged):** ChatGPT Web → Desktop Commander Remote → Maple → existing WinApp CLI / Playwright / native Windows APIs.
**Canonical progress:** [PROJECT_STATE.md](../PROJECT_STATE.md); [single execution roadmap](../ROADMAP.md); [reuse decisions](../OPEN_SOURCE_REUSE_DECISION_20261101.md).

## Verified primary sources

- [DeepSeek Harness architecture](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/architecture.md) — Cordis plugins for models, tools, session log and agent loop; bundles/profiles.
- [Tool execution pipeline](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/tool-execution-pipeline.md) — pre-execute hooks, monotonic guards, approval, around-dispatch wrappers, post-execute/finalized outcomes and durable call/result events.
- [Core tools contract](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/core/tools/README.md) — typed tool schema, scoped registry, timeout/cancellation, canonical result versus rendered content.
- [Process sandbox](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/sandbox.md) — per-call file-effect mode with Windows restricted-token/ACL backend and **partial** enforcement; process/network access is outside the guarantee.
- [Upstream safety notice](https://github.com/deepseek-ai/deepseek-harness/blob/master/SAFETY.md) — experimental preview, no independent security audit, plugins and generated commands may expose machine/data. MIT project license is not an independent security guarantee.

These are **source-documented behaviors**, not capabilities verified by executing Harness on the user's machine; current upstream may change. No third-party code copied.

## Criticisms, impact and smallest Maple improvement

| Severity | What to challenge | Reason / failure mode | Decision and measurable improvement |
|---|---|---|---|
| **High** | Copy the complete Cordis plugin/agent runtime | Adds another model loop, plugin registry, config lifecycle, session stack, extra attack surface and startup overhead. ChatGPT already plans actions in this conversation | **Reject** architecture transplant. Retain Maple's fixed allowlisted adapters; add an adapter only after a reproduced feature gap and test evidence |
| **High** | Treat an in-process `pre-execute` or policy plugin as a secure execution boundary | A separate Desktop Commander shell/file method bypasses Maple's script, and same-account code can manipulate local prompts/records | **Adapt concept, not claim:** enforce an irreversible deny in Maple's future internal dispatcher, while requiring a separately constrained host/tool surface and independently verified owner grants before general actions. R2/P4 remains HOLD |
| **High** | Equate Windows sandbox mode with full device isolation | Upstream documents **partial** Windows ACL file-effect enforcement; process and network isolation are not covered by that policy | **Do not integrate sandbox as an assurance claim.** For any future coding-agent comparison use disposable worktree/VM, least privilege, no secrets; verify actual allowed writes, child processes and network separately |
| **High** | Redact tool output only when showing it to the model | Upstream distinguishes canonical execution values from rendered content; redaction of a rendered view may not protect programmatic consumers | Keep sensitive fields **out of Maple's canonical receipt at ingestion**. Strict size/field allowlists, no raw UIA text/passwords, no raw browser authenticated pages in logs. Test programmatic as well as visible outputs |
| **Medium** | Copy the full durable event log/event bus | Double bookkeeping with Desktop Commander and `docs/PROJECT_STATE.md`, extra storage of sensitive paths/content; log replay complexity | Extend **minimal per-operation receipts**, not full conversation/event sourcing: typed intent ID, target identity digest, state, disposition, timestamps, observed postcondition; use `UNKNOWN` for uncertain effects |
| **Medium** | Assume tool timeout or cancellation means the side effect did not happen | Subprocess/GUI may complete after caller timeout or bridge disconnect; blind retry may duplicate writes | Once a future action starts, persist reservation before sending; on timeout mark `UNKNOWN`, re-observe independently, then require explicit recovery decision before retry. Keep existing P1D simulation as reference |
| **Medium** | Automatically retry, batch or parallelize calls to improve speed | Can reorder effects, execute after focus loss or violate the owner approval scope | Only run bounded read-only/idempotent operations without a new grant; write batch requires exact ordered plan and R2 approval, per-action revalidation and postcondition |
| **Medium** | Treat upstream preview as tested on this Windows computer | Compatibility, security and performance claims may not match pinned versions or our bridge latency | No package installation or performance claims from README. Benchmark identical tasks only after a concrete need; capture startup, bridge/tool calls, p50/p95, bytes, wrong-target and incomplete-result failures |

## Reuse decision and sequencing within existing phases

**Adopt as design principles (NOT imported code):**
1. **P1/P3 capability contracts:** typed operation/adapter shapes and strict input/output; already partly present in `maple-safe-entry.cjs` and `maple-session-core.cjs`. Do not rebuild a plugin runtime.
2. **R2/P4 guarded dispatch:** separate `parse → validate scope → immutable deny/approval decision → fresh target check → execute exactly once → independent verify → receipt`. A failed/unknown outcome cannot be rewritten as success by post-processing.
3. **R2/P4 minimal durable journal:** ensure operation ID, intent binding, grant lifetime, reservation/replay protection, UNKNOWN reconciliation, cancellation; **not implemented** in production, do not promote existing simulation.
4. **P6 developer workflow acceptance:** validate a safe read-only repo inspect/test and later owner-authorized worktree edit as an end-to-end task, not another autonomous agent inside Maple.

**Do not adopt:** Cordis framework, DeepSeek model/router, generated plugins, ACP server, always-on runner, desktop app, global workspace crawler or new sandbox runtime. No DeepSeek Harness installation, local dependency, model subscription, new permission or action bridge was introduced.

## Acceptance gates before any implementation

- Existing real `Maple act` remains **DENY ALL**; independently exposed Desktop Commander operations are **not protected by Maple**.
- Prove host-level separation, request-specific owner consent, unique fresh target, correct before/after attestation, bounded cancellation, durable replay/UNKNOWN semantics and no unauthorized writes.
- A policy-denied request must not be changeable by another hook/adapter; error/result normalization must never cause a false verified success.
- No dynamic registration of unrestricted file/shell/desktop tools; never execute content returned by applications or web pages as a command.

**Decision:** **REFERENCE ONLY**. There is no demonstrated need for new Maple code from this research. Carry these constraints into the existing R2/P4 security design review, keeping the established R1C Firefox source inspection and P6 workflow plan separate.
