# Maple MVP test strategy — task-first (2026-11-05)

## Phase 4.1–4.2B integration verification (2026-12-02)

The integration worktree `feat/maple-phase4-2b-integration` was validated separately from the canonical source checkout. Recorded local results: Gateway serial suite **89/89 PASS**, Gateway smoke **PASS**, and Control Center production build **PASS**. These results establish only the executed local checks; they do not establish live provider connectivity, detached-worker lifecycle behavior, standalone Hub boot, production deployment, or ChatGPT delegation.

Before treating this phase as release-ready, retain these distinct gates:

1. Re-run focused provider, task-engine, Control API, agent-loop and authorization tests after subsequent source changes.
2. Run the complete Gateway serial suite and smoke check from the exact candidate worktree; record command, exit code and test totals.
3. Build the Control Center from its own package and record the build exit code.
4. Exercise live local-provider calls only in an explicitly isolated test environment; verify credential redaction and confirm no paid-provider fallback or usage.
5. Verify detached worker start, polling, cancellation and active-step timeout with disposable jobs; uncertain side effects must remain `UNKNOWN`, never blindly retried.
6. Verify standalone Hub/child-process startup and restart recovery before claiming independent runtime readiness.
7. Keep production rollout, tunnel changes, OAuth changes and external ChatGPT delegation as separate owner-approved gates.



> **Active policy (2026-11-05):** Test real productivity tasks on the existing Maple Power bridge, including independent outcome and side effects. Preserve native MCP tests for later independence work, but do not let them block app task development. [ROADMAP](ROADMAP.md) is the only active sequence and [PROJECT_STATE](PROJECT_STATE.md) is the sole status source.

Do not implement a parallel test-driven roadmap. Test the **current [ROADMAP](ROADMAP.md) journey** at the correct boundary and record evidence in [PROJECT_STATE](PROJECT_STATE.md).

## For each journey

1. **Static/unit:** schemas, allowlists, sanitizer, redaction, input-size limits, invalid/missing parameters, stale clock and wrong-target guard.
2. **Local native:** exact MCP initialize/list/call and separate-client tests; real Windows UIA/Playwright/media readback on a disposable owned fixture where needed. Desktop Commander may invoke tests but must not be part of the tested native executable.
3. **External entry:** actual ChatGPT plugin/Voice tool invocation separately; do not infer transport from local stdio. Compare before/after tunnel metrics; 409 counters without request IDs do not prove an individual failure.
4. **Negative behavior:** no wrong-target effects; denied/replayed/ambiguous/stale calls never dispatch. After uncertain effect return UNKNOWN and independently reconcile without blind repeat.
5. **Performance:** warm/cold local worker, native MCP, remote tool-wall, full ChatGPT/Voice task, bytes; five matched performance runs and at least 10 independent successful sessions per released journey, with failures included.

## Current runnable checks

```powershell
cd E:ProjectsSemanticDesktopBridge
node --test --test-concurrency=1 .	oolsmaple-mcp	est*.test.cjs
node .	oolsmaple-mcpclient.cjs status
node .	oolsmaple-mcpclient.cjs foreground
node --test .scripts	est-maple-m1b-boundary-preflight.cjs
```

`foreground` must return only a supported app identity/time or an explicit BLOCKED/UNKNOWN reason; it never authorizes UI input or reveals window content. The live WPF/WinForms fixture tests may change focus; run only during a controlled manual test session and verify cleanup.

---

> Historical/conflicting plans are preserved in the [non-authoritative planning archive](evidence/MAPLE_PRE_RECONCILIATION_PLANNING_20261105.md). That archive is historical evidence only; the active criteria above govern this document.
