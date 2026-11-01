# Maple R1 — live managed browser session reuse evidence

**Date:** 2026-11-01 | **Scope:** existing ChatGPT Web → Desktop Commander → Maple.
**Repo branch/committed HEAD at run:** `feat/m1b-semantic-identity-20261030` / `4584d94c8fdf845136aa09e5f4e1afc55d43386f`. Worktree was already modified; nothing discarded.
**Source under test:** `scripts/maple-session-core.cjs`, `scripts/maple-managed-browser-reader.cjs`, new `scripts/test-maple-managed-browser-live.cjs`.

## Real fixture configuration

- Windows 11 owner machine through Desktop Commander Remote; Node v24.19.0; preinstalled/pinned Playwright v1.64.1 with already cached Chromium. No package/extension/service/remote debugging endpoint installed.
- Each run creates one disposable **headless** Chromium Browser, fresh no-cookie context, and an HTTP server bound to loopback `127.0.0.1` at an OS-assigned port. All pages are local static GET responses with CSP `default-src 'none'`; the browser route permits only `/fixture` and `/other` on the same loopback origin. No personal Firefox tabs or profiles accessed.
- At each of 10 sequential iterations: create owned page and resolve exact identity; open second owned page; mark unbound selection ambiguous; bring other page to front; re-find originally selected page by exact identity; navigate original to `about:blank` and reject stale/out-of-scope selection; navigate back and resolve same in-process page identity; close target and reject it; close spare and verify empty observation. This is **real Playwright page lifecycle** but not visible physical Windows foreground takeover.
- No `Maple act` permission, OS mouse/keyboard input, third-party URL navigation, user-data observation, file mutation outside this test artifact, or privileged host action.

## Commands and observed results

```powershell
cd E:\Projects\SemanticDesktopBridge
node --check .\scripts\test-maple-managed-browser-live.cjs
node .\scripts\test-maple-managed-browser-live.cjs
node .\scripts\test-maple-managed-browser-live.cjs
node .\scripts\test-maple-managed-browser-live.cjs
node .\scripts\test-maple-managed-browser-reader.cjs
node .\scripts\test-maple-session-core.cjs
node .\scripts\test-maple-safe-entry.cjs
```

| Run | Real-browser checks | Iterations | Iteration p50 / p95 (ms) | External requests |
|---|---:|---:|---:|---:|
| 1 | 74/74 PASS | 10 | 396 / 699 | 0 |
| 2 | 74/74 PASS | 10 | 302 / 368 | 0 |
| 3 | 74/74 PASS | 10 | 281 / 349 | 0 |
| **Combined** | **222/222 PASS** | **30** | NOT calculated across samples | **0** |

Regressions after those runs: managed-browser mock 16/16 PASS; session-core synthetic 39/39 PASS; safe-entry allowlist 38/38 PASS. The regression process exited **0**. Each p50/p95 is computed from ten per-iteration samples within one already-launched browser; **not** total user-response latency, process startup, or network bridge overhead. No evidence of genuine Firefox-tab access, YouTube autoplay, exact audio output, native WinApp read-only fixture comparison in this run, or independent Desktop Commander tool-host isolation.

## Decision / remaining R1 gates

**R1 managed-browser sub-slice ACCEPTED:** a reusable per-reader Playwright Browser/Context/Page identity survives switching between two owned local tabs and rejects ambiguous, changed-origin and closed targets. No music-specific automation was needed.

**R1 overall PARTIAL:** independent native WinApp fixture comparison is not rerun here; the personal Firefox issue remains unresolved because Playwright-managed Chromium cannot be assumed to attach to pre-existing Firefox. Browsers may not expose stable page identities across browser restart, reader process restart, or disconnections; the generated IDs are in-memory per reader. No performance claim for end-to-end ChatGPT instruction latency.

**Next:** run separately authorized read-only native fixture identity tests (if useful) and evaluate a provider-supported explicit existing-tab connection only after browser choice, access scope, extension permissions and privacy are reviewed. General app actions stay P4 HOLD. Prefer direct upstream tools where adding Maple layering does not improve task success.
