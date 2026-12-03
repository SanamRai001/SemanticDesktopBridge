# Maple MVP product requirements — productivity first (2026-11-05)

> **November 21 update.** The dated outcomes below preserve the original product brief. The personal-agent target now includes owner-controlled memory, Windows CLI and desktop operation, selected-browser control and verified visual feedback. The [roadmap](ROADMAP.md) owns delivery order, the [architecture](ARCHITECTURE.md) owns runtime choices and [project state](PROJECT_STATE.md) records evidence. Desktop Commander is a transitional adapter.

## Promise

The owner gives Maple a goal in a ChatGPT conversation. Maple can recall the requested project, choose a supported interface, perform the task on Windows, and verify the result. Coverage grows by verified tasks across PowerShell, files and Git, browser sessions, desktop controls and selected-screen observation. A known job can continue under its local worker. Independent reasoning after the chat closes and Android voice are later decisions.

## Seven MVP user outcomes and acceptance

1. **Applications:** Discover a requested installed/running app and establish its real supported interface; inspect/select exact window, perform one task-scoped approved operation and verify the effect. App presence is not control proof.
2. **Developer workflows:** Inspect Git and relevant code, diagnose a concrete fault, make authorized scoped edits and verify with appropriate checks. Never auto-commit/push/deploy.
3. **Browser:** Navigate, fill and submit a permitted workflow using supported API/Playwright or site interface with exact origin and independent persisted result.
4. **Visual:** Explain a permitted selected window/region using real transferred screenshot only when structured data is insufficient; avoid unnecessary private data.
5. **Music:** Identify the requested media, play/pause/resume and verify player source/state, not guessed audio audibility.
6. **Multi-step tasks:** Coordinate bounded app/browser/developer steps with stop, checkpoints and accurate VERIFIED/PARTIAL/BLOCKED/FAILED/UNKNOWN receipts, including failed and uncertain effects.
7. **Android Voice (conditional):** Verify real phone-to-Windows tool invocation and spoken response when reliable; do not block text-first productivity on unsupported or slow Voice.

**Safety is cross-cutting, not postponed:** scope each request and preserve unrelated work; consequential actions require approval; Power's broad execution access is not a secure host boundary. App API > supported browser DOM > UIA/WinApp > specially approved visual interaction. Never bypass UAC, passwords, account authentication, protected applications or anti-automation controls. Native independence and hardened multi-user packaging are post-MVP goals.

## Quality and UX invariants

- State transitions: BLOCKED (denied before effect), VERIFIED (independent postcondition), PARTIAL, FAILED, UNKNOWN or NOT_VERIFIED. Give user-visible target, uncertainty, proof and elapsed time. One request yields one bounded receipt.
- Never claim a user-app task complete from an HTTP 200, process launch, UI toast, fixture PASS or screenshot alone.
- Keep API/commands narrowly typed, client payloads small, secrets redacted, timeouts/cancellation bounded. Avoid arbitrary shell/paths, credentials, unlimited screenshots, silent retry and privileged desktop bypass.
- Release requires real task completion across at least three distinct application surfaces, truthful negative cases and independently verified postconditions. Measure end-to-end task success/latency and only run repeated benchmarks when risk or instability warrants them.
- No separate Android app, local LLM, new backend, always-on microphone, broad unattended controller, Photoshop/CapCut editing framework or second permanent plugin without a demonstrated need and explicit decision.

**Execution sequence:** [ROADMAP](ROADMAP.md). **Current evidence:** [PROJECT_STATE](PROJECT_STATE.md). **Hard release criteria:** [RELEASE_GATES](RELEASE_GATES.md).

---

---

> Historical/conflicting plans were moved to [the non-authoritative planning archive](evidence/MAPLE_PRE_RECONCILIATION_PLANNING_20261105.md). The sections above are the only active contract for this document.
