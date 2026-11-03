# Maple Phase 2 — owned localhost multi-step browser workflow and idempotency finding

**Date:** 2026-11-01 | **Milestone:** scoped **fixture runtime verified**; general browser control and R2/P4 host consent **HOLD**.
**Repo:** `E:\Projects\SemanticDesktopBridge`, branch `feat/m1b-semantic-identity-20261030`, initial committed HEAD `9557fc67cc333025a7ab0b2bd60de1e695d12f0a`, clean before scoped additions. **No new dependencies, browser extension, daemon, arbitrary URL executor, personal Firefox connection or remote service.**
**Script:** `scripts/test-maple-phase2-browser-workflow.cjs`; reuses pinned Playwright `1.64.1`, `maple-managed-browser-reader.cjs` and `maple-session-core.cjs`.

## Goal and boundaries

Demonstrate a **real multi-step UI journey** against a fresh **owned** Node HTTP server bound to `127.0.0.1:0`, using an isolated headless Chromium browser and context, with verified server-side outcomes. The fixture creates a supply request for a countable item (Coke) in two steps: entry → review → confirm; validates bad input, handles a server-enforced quantity limit, displays post-submit uncertainty, and prevents double effects.

**Important:** All actions are **hardcoded inside a test script** and require the explicit `--permit-owned-loopback-workflow` flag. Without it (or with extra/invalid arguments), the script exits **BLOCKED / code 1**, **zero browser actions and zero saved records**. No arbitrary selector/path/URL/command is accepted. Browser contexts deny service workers, permissions, downloads, websockets and external navigation; CSP and Playwright request routing restrict requests to exact loopback origin/path/method. The browser is not attached to an existing profile. This is **not a trusted local grant broker**, and Maple general `act` remains **DENY ALL**.

## Real error discovered during first execution

The original test implementation treated **every server response HTTP 409** as a safe pre-save conflict, showing *“Availability changed. Adjust units”* and allowing another submission.

A deliberately interrupted response **after the server had committed** yielded exactly that misleading UI state. The initial harness returned **FAILED** after 102 successful intermediate checks; the separate server state showed the request already persisted. Diagnostic capture confirmed UI status `Availability changed. Adjust units`.

**Root cause:** HTTP 409 is not enough to establish whether an effect occurred. The fixture can return both `out_of_stock_no_effect` (safe to correct then submit) and `already_saved` (effect exists; must NOT blindly retry). Following a dropped response, the Chromium/browser-network layer visibly issued **two HTTP POSTs while the fixture's JavaScript recorded exactly one Confirm click** (observed in 3 consecutive subsequent runs, again in final run). The server's request-key deduplication prevented a duplicate record. This behavior is specific to the tested stack/fixture; do not generalize automatic POST retry behavior to every browser or network.

**Fix (fixture UI):** interpret the **typed server error code**, not status alone. Only `out_of_stock_no_effect` returns to editable fields. `already_saved`, unknown 409, transport errors, and any unexpected response now show **“Outcome uncertain; do not retry”** and disable Confirm. The test uses an **independent Node HTTP GET `/api/state`** to confirm one saved effect, and explicitly tests a separate deliberate replay that returns 409 without a second write. The UI never initiates its own second submission after an uncertain result. On ordinary success, Confirm also stays disabled.

## Runtime checks and observations

| Scope | Result |
|---|---|
| Six normal browser journeys, alternating 3 direct Playwright and 3 Maple identity-checked runs | All 6 save one record and independently verify via localhost HTTP API |
| Invalid quantity on entry | No server write; correct input, review and save once |
| Server-side stock conflict `out_of_stock_no_effect` | First POST rejected without writing; correct units, then one save |
| Interrupted response **after** server commit | UI shows `UNKNOWN`, disables Confirm; Node GET verifies one stored record; no JavaScript retry |
| Browser/network duplicate POST and deliberate subsequent replay | Server idempotency key prevents second effect; test confirms exactly one record |
| Duplicate/ambiguous Review controls | Detected; no wrong click or request |
| Navigation to `about:blank` and untrusted page text | Maple session identity no longer matches; no action; textual prompt injection ignored |
| Browser/session/URL limits | Disposable isolated contexts, exact loopback routes, no admitted external requests, no surprise tabs |
| No permission / invalid extra flags | **BLOCKED, nonzero exit, zero actions** |

Three consecutive corrected runs each passed **127/127** checks, and a final run after adding a successful-submit disabled-button assertion passed **133/133** checks, exit 0. Every run completed with `serverSavedCount:9` for the nine deliberately distinct successful cases, and `uncertainNetworkAttempts:2` was observed before the test's deliberate replay. These are **fixture server counts**, not production order records.

## Direct-vs-Maple performance experiment

Both implementations use the **same Playwright engine, test server and form actions**. The `direct` path verifies page liveness/origin; the `maple` path additionally calls `createManagedBrowserReader` + `resolveSession` before each action to revalidate the expected browser/context/page identity. Maple is **not a separate browser engine or general controller**.

| Repeated run | Direct (median of 3 journeys) | Maple identity-checked (median of 3 journeys) | Time spent in all scope checks |
|---|---:|---:|---:|
| Run 1 | 442 ms | 479 ms | 5 ms |
| Run 2 | 544 ms | 529 ms | 7 ms |
| Run 3 | 441 ms | 449 ms | 6 ms |
| Final run with extra duplicate-submit assertion | 686 ms | 694 ms | 10 ms |

These small sequential samples **vary with Chromium warmup and laptop load**. They do not prove the Maple path is faster; there is little evidence here for adding a wrapper to simple Playwright actions. Prefer **direct Playwright for a straightforward test** and apply the tiny read-only Maple identity check when multi-tab ambiguity, page replacement or stale targeting actually matters. Do not introduce a new browser library or always-on helper without a measured need.

## Existing regression review and unresolved observation

- Earlier Phase 1 browser tests and safe entry were rerun. The first wrapper reporting their results **incorrectly labeled normal PASS receipts as FAIL** because it compared absent JSON properties (`checksFailed` or `failed`) to zero. Their child process exits were 0 and their actual statuses were PASS. Wrapper output must not be used as test evidence without schema-aware status checks.
- During that run, the older `test-maple-p4-resilience.cjs` **actually failed once**, stopping after three completed cases and 11 checks, with a generic `p4_fixture_error` near the unexpected-dialog step. This was **not** a passed test and was not masked as such.
- A separate replay of that P4 harness passed **30/30**, followed by **four consecutive additional 30/30 PASS** runs. Cause of the one interrupted run remains **UNKNOWN**. Default per-action timeout in that fixture is 500 ms, a possible but **unproven** contributor. No timeout was inflated, no baseline failure silently erased. Keep an intermittent P4 fault investigation open if it recurs.
- The new Phase 2 test does not modify any earlier committed fixture code, security grants or browser permissions.

## Reproduce (PowerShell)

```powershell
cd E:\Projects\SemanticDesktopBridge

# Expected BLOCKED, no browser launched:
node .\scripts\test-maple-phase2-browser-workflow.cjs

# Task-authorized fixture-only browser journey:
node .\scripts\test-maple-phase2-browser-workflow.cjs --permit-owned-loopback-workflow

# Existing read-only and owned fault baselines:
node .\scripts\test-maple-managed-browser-live.cjs
node .\scripts\test-maple-p4-resilience.cjs --permit-local-fixture-faults
node .\scripts\test-maple-safe-entry.cjs
```

**Acceptance limits:** This proves a controlled local form journey, typed error classification, independent postcondition and identity guards only. It does **not** verify any public website, personal browser, authentication, production app, independent host permission enforcement, trusted human approval or a general autonomous agent. R2/P4 general real-app `act` stays HOLD. A **future, separately reviewed** owned localhost project may reuse these concepts; no unapproved deployment, install, commit/push or main merge was performed.
