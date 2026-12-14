# Maple reusable session and capability layer — phased design and read-only prototype

**Current addendum (2026-11-02):** Phase A (pure session core) and R1A/R1B read-only owned-fixture proofs have run; historic text below naming them “next” describes the earlier sequence. The new selected **Playwright CLI** is present locally but **ten named-session owned-fixture runtimes passed 280/280** with exact current tab, unique button, local server effect and cleanup; **tab-index reuse was guarded against**, but immutable CDP identity, process restart and real-app semantics remain NOT VERIFIED. [B2.1 evidence](evidence/MAPLE_B21_SERIAL_SESSION_RELIABILITY_20261102.md). Run isolated loopback B2 tests before deciding whether to adapt it, retaining SDK page-object identity for tasks where a positional CLI tab reference is insufficient. No personal Firefox-tab access, audio verification or general action grant. [Browser adapter phased plan](BROWSER_ADAPTER_DECISION_AND_PLAN_20261102.md) · [canonical state](PROJECT_STATE.md).

**Date:** 2026-11-01
**Decision:** Replace the music-only four-phase roadmap with a small **cross-application read-only session/capability milestone**. This is an additive cross-cutting slice under the existing Windows-first v4 roadmap, **not** permission to skip P4 trusted execution gates.
**Source branch/HEAD at start:** `feat/m1b-semantic-identity-20261030` / `4584d94c8fdf845136aa09e5f4e1afc55d43386f`. Existing unrelated local work is preserved.
**Canonical progress:** [PROJECT_STATE.md](PROJECT_STATE.md); this file describes architecture, outcomes and acceptance, not an alternative status log.

## Why the music-specific proposal was rejected

The unsuccessful John Chamling Rai YouTube request created a second Firefox window because the caller lost the correct target, inspected the wrong window, and fell back to opening a new one. Two UIA searches took about 8.9s and 3.7s; no playback or next-video autoplay postcondition was verified. Windows GSMTC later reported **zero Firefox media sessions**, so a global media-key adapter cannot reliably control that scenario yet.

An app-by-app controller would duplicate target discovery, freshness/ambiguity checks, retries, receipts, and approval semantics. But a giant universal app/DOM automation engine would be just as risky and expensive. **Reuse invariants; keep provider-specific semantics at the adapters.** YouTube Autoplay is not identical to Windows media play/pause, nor is a GitHub form analogous to a desktop check box.

## Architecture — constrained and incremental

```text
ChatGPT request (active connected conversation)
       |
Existing Desktop Commander (broad host tool; NOT isolated by Maple)
       |
Restricted Maple dev entrypoint ----> fixed allowlisted status/test calls
       |
Pure typed session-core  <---- adapter-owned snapshots (currently synthetic)
       |                  (browser, native window, OS media session)
       +--> FOUND/NOT_FOUND/AMBIGUOUS/STALE/BLOCKED (no action)
       |
FUTURE independently restricted action host + protected permission broker
       |
FUTURE adapter-specific act + independent observed postcondition
```

**Already implemented:**

- `scripts/maple-session-core.cjs`: pure, dependency-free `resolveSession` and `supportedKinds`. Three exact schema families: `browser/playwright-managed` with `browserId + contextId + pageId + origin`; `window/windows-uia` with `pid + hwnd + processStartTicks`; `media/windows-gsmtc` with `sourceId + sessionKey` (synthetic identity contract only; Windows GSMTC session-key derivation is NOT solved).
- Snapshot validity: exact key/provider checks, no extra metadata, no mixed kind snapshots, no arbitrary provider, 32-session cap, 5-second maximum freshness, fail-closed if any included observation is stale/future. Exact identity + optional browser origin is revalidated on every resolution; never follow foreground focus by default.
- Results contain no track title, tab URL, document content, user text, raw UIA tree or authorization token. Resolved identity is not executable authority. API surfaces `execution:NONE` and `trustedGrant:false`.
- `scripts/maple-managed-browser-reader.cjs` supplies an initial **read-only** adapter for a caller-owned Playwright Browser object: random per-reader browser/context/page identities, page URL reduced to allowed origin, no action methods or access to unrelated browsers. **R1A real headless loopback-browser proof later passed 222/222 across 30 iterations**, as well as mocked-reader checks; [evidence](evidence/MAPLE_REUSE_R1_BROWSER_20261101.md). Fresh identities require the same reader instance; no personal Firefox attachment or cross-process session persistence is claimed.
- `scripts/maple-safe-entry.cjs` capabilities now advertise the three **contract-only** session kinds. No new command accepts client-provided snapshots or arbitrary apps; existing `media_status` remains a fixed Firefox-only read, returning a count/status without stable media session ID. All general `act` operations remain DENIED.

**Explicitly NOT implemented:** persistent sessions across separate CLI calls or conversations; live Playwright page/tab registry; connection to a personal Firefox tab; a Windows window enumerator bound to this pure core; a reusable real GSMTC session identity; browser playback controls; YouTube Autoplay; OS action dispatcher; authenticated owner grants; host isolation; timers/daemon; app-specific action adapters.

## Sequenced delivery phases

| Phase | Outcome | Exact acceptance |
|---|---|---|
| **A — Contracts / pure resolution (THIS MILESTONE)** | Define identity, freshness, ambiguity and fail-closed receipts once, independently of any application | Synthetic browser, window and media fixtures cover duplicate/changed/stale/missing targets and tab-focus changes. Zero OS input and no personal browser reads. |
| **B — Real read-only adapter proof (NEXT)** | Connect one verified adapter at a time to trusted fresh snapshots; **do not infer** browser tab identity from a window HWND | A permitted disposable Playwright profile reidentifies the *same page* across focus changes and rejects navigation/restart; Windows/UIA identity tested on owned fixture; media reports unsupported/absent honestly. Metrics with n>=10. |
| **C — Restricted host/action boundary (P4 RELEASE HOLD)** | Independently configure restricted action-tool surface that cannot invoke arbitrary Desktop Commander shell/file methods; separately decide a protected broker | Security review shows actual host separation, action-bound consent, freshness, durable replay/UNKNOWN semantics and revocation. No grant from model-controlled JSON or same-account dialogs. |
| **D — Three measured user journeys (AFTER C)** | Music playback, an origin-bound browser task, and a file/developer workflow share discovery and receipts without universal automation | Compare each with direct approved tool baseline; bounded calls/deadlines, no duplicate windows, independent postconditions, clear HANDOFF on unsupported; zero wrong-target or unapproved writes. |

**R1B native proof completed (2026-11-01):** `maple-winapp-window-reader.cjs` checks an OS-attested identity tuple before and after an actual read-only WinApp observation, then delegates to `maple-session-core.cjs`. The hardcoded owned-offscreen-fixture harness passed **30/30 real WinApp depth-1 reads and 90/90 JS checks**, with zero OS input. The JS adapter alone **cannot verify its caller's attestation**; it is not a new production window-control interface and does not widen Maple's foreground-only CLI policy. [Evidence](evidence/MAPLE_R1B_WINAPP_SESSION_20261101.md). The later R1C [Firefox source-only review](evidence/MAPLE_R1C_FIREFOX_CAPABILITY_SOURCE_REVIEW_20261101.md) is complete: Windows-MCP's visible-document fallback does **not** establish browser-owned exact tab identity. No server adopted or installed. Optional Mozilla WebExtensions investigation would require separate owner consent and security review.

**Open-source reuse inserted into Phase B (R1):** The first managed-browser subtest **R1A is verified**; **R1B native WinApp read-only fixture** is next. **R1C** is only a conditional, scoped Firefox accessibility comparison against Windows-MCP after reviewing the existing slower M0.5 broad-snapshot evidence and any isolated Python 3.14 dependency approval. **R1D** may compare a bounded warm worker, differential snapshot and expiring target lease ideas from desk-mcp/desktop-touch-mcp; their claimed performance/safety is **not Maple evidence**. The current WinApp and Playwright remain primary engines. [Integrated decision matrix](OPEN_SOURCE_REUSE_DECISION_20261101.md). Do not import whole agent MCP servers or assume a lease establishes authorization.

**Scope control:** Phase B is read-only and only on specifically permitted disposable targets; P5 creative apps remain conditional research and must not be silently promoted. No platform-wide automation daemon, extension, VM or custom workflow DSL until evidence justifies one.

## Invariants and failure policy

1. The active Firefox window is **not** a tab/session identity. A changed foreground window must not trigger a new YouTube window; instead reacquire via a supported adapter or report NOT_FOUND/HANDOFF.
2. A snapshot is only observation; expiry, another app, provider change, partial identity, duplicate match or navigation outside the bound origin must invalidate the target.
3. A known intent/URL is not a live selected playback session. No blanket `send-keys` to the currently focused app, no global media-key broadcast without exact session selection.
4. Normal external page/app content is untrusted. No provider-supplied string may select shell commands, code, grant lifetime, or an executable target.
5. Actual adapter/device capability may be missing. `NOT_FOUND` and `UNSUPPORTED` are valid outcomes; no retry storms or window-opening fallback.
6. Timing must include ChatGPT round trips plus CLI/adapter/verification, not just warm CLI milliseconds. Set baselines then propose p50/p95 budgets from measured runs.
7. The existing broad Desktop Commander remains a **separate bypass** in this chat. A typed code module does not enforce host permissions. Keep `scripts/maple-cli.ps1 -Operation act` deny-all.

## Reproduction for phase A

```powershell
cd E:\Projects\SemanticDesktopBridge
node --check .\scripts\maple-session-core.cjs
node --check .\scripts\test-maple-session-core.cjs
node .\scripts\test-maple-session-core.cjs
node .\scripts\test-maple-managed-browser-reader.cjs  # MOCK adapter only

# Safe-entry regression + read-only Windows media status
node .\scripts\test-maple-safe-entry.cjs
'{"version":1,"operation":"capabilities"}' | node .\scripts\maple-safe-entry.cjs
'{"version":1,"operation":"media_status"}' | node .\scripts\maple-safe-entry.cjs
```

The session-core test is **synthetic only**: it does not prove Firefox tab reuse or real browser media control. The earlier owner machine reported `NO_FIREFOX_SESSION`; this state may change at runtime, but never authorizes an action. Tests and actual receipts, not this plan, determine milestone status.

## Risk / next implementation review

The first real adapter should reuse the pinned local Playwright dependency on its existing owned loopback fixture, but must prove it can publish stable **per-page identifiers within a single managed browser lifetime**. Never use a random Firefox HWND or a fabricated GSMTC session key to imply identity. Decide what process/session memory is needed, and whether a simple per-task scoped process is sufficient, *before* introducing any service or cross-turn cache. If added latency exceeds direct tooling for the same task, simplify or stop the abstraction.
