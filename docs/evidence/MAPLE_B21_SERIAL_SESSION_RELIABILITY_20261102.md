# Maple B2.1 — serial independent Playwright CLI session and tab-identity acceptance

**Date:** 2026-11-02
**Source:** `E:\Projects\SemanticDesktopBridge`, branch `feat/m1b-semantic-identity-20261030`, committed base `9557fc67cc333025a7ab0b2bd60de1e695d12f0a`; all pre-existing uncommitted work preserved.
**Status:** **VERIFIED for 10 serial owned-localhost test sessions / 280 of 280 fixture checks**. This does **NOT** release general browser `act` or close R2/P4 security.
**Scripts:** `scripts/test-maple-playwright-cli-owned.cjs` (extended to 28 checks), `scripts/test-maple-playwright-cli-b21-repeat.cjs` (new serial 5-run wrapper).

## Reproducible run and acceptance contract

Playwright CLI **1.64.1**, using its already installed **bundled Chromium** through exact temporary config, never system Chrome or a personal browser. The fixture binds `127.0.0.1` to an ephemeral port; the owned process creates an isolated named CLI session and a marker-protected ignored `artifacts/` workdir. It explicitly allowlists `list/open/snapshot/tab-list/click/tab-new/tab-select/goto/tab-close/close`; navigation targets are only its exact local fixture paths and `about:blank`. The test's attempted arbitrary `eval` is refused before the CLI process.

A run requires `--permit-owned-loopback-cli`. With no opt-in, the single-session and repeat scripts return **BLOCKED / exit nonzero**, performing **zero browser actions**. The repeat runner accepts only `--runs=2` or `--runs=5`; it spawns the owned trial in **serial child processes**, each with a fresh randomized named session, waits for the exact JSON acceptance receipt, checks one server-side effect, checks the CLI session inventory is empty, and verifies no `maple-b2-` temporary config/workdir leaks before starting the next. Any uncertain/failing child **stops**, never retries a possibly completed action.

```powershell
Set-Location E:\Projects\SemanticDesktopBridge
node --check .\scripts\test-maple-playwright-cli-owned.cjs
node --check .\scripts\test-maple-playwright-cli-b21-repeat.cjs
node .\scripts\test-maple-playwright-cli-b21-repeat.cjs
# BLOCKED (exit 1) without fixture opt-in
node .\scripts\test-maple-playwright-cli-b21-repeat.cjs --permit-owned-loopback-cli --runs=5
# Run the same command again for five more *new* serial sessions
node .\tools\browser\node_modules\playwright\cli.js cli list --json
# Observed after both batches: {"browsers":[]}
```

## Real observed results

| Serial batch | Fresh session trials | Passed checks | Independently confirmed local POSTs | Cleanup/ownership failures | Runner |
|---|---:|---:|---:|---:|---|
| Batch 1 | 5/5 | 140/140 | 5 (one per separate fixture server) | 0 | `PASSED`, exit 0 |
| Batch 2 | 5/5 | 140/140 | 5 (one per separate fixture server) | 0 | `PASSED`, exit 0 |
| **Combined** | **10/10** | **280/280** | **10** | **0 observed** | **VERIFIED for test scope only** |

Observed per-run end-to-end durations in milliseconds, including separate CLI subprocess invocations, browser launch, observation, local action, independent server verification, tabs checks and cleanup:

- Batch 1: **43,701; 37,062; 37,581; 40,326; 49,071**. Batch p50 nearest rank **40,326ms**, p95 nearest rank **49,071ms**.
- Batch 2: **52,126; 48,081; 40,542; 47,988; 50,338**. Batch p50 nearest rank **48,081ms**, p95 nearest rank **52,126ms**.
- Combined **nearest-rank p50 43,701ms**; **conventional even-N median 45,844.5ms**; **nearest-rank p95 52,126ms**; average **44,681.6ms** (ten samples, not statistically representative of broader hardware).

Each test confirmed exactly one `POST /commit` on its own localhost fixture server **from observed server state**, not a CLI click response or DOM success toast. The harness deliberately uses a single owned fixture counter, not a production DB or payment-like side effect.

## Tab-identity regression (28 checks per run)

1. Parse the CLI's actual `tab-list --json` result as an exact positional tab listing, not as a durable CDP identifier. Before the only click, require **one currently selected tab** with the exact owned fixture URL/title, and require **exactly one** accessible `button` with the expected name and snapshot ref. Otherwise **do not click**.
2. Create an owned blank tab. Verify that a stale button ref captured on the original page is **not used** while the blank tab is current. Observe tab inventory, then explicitly reselect only the uniquely located original fixture tab.
3. Navigate the selected original tab to a local page with **two same-named buttons**; reject selection as ambiguous before an action. Then navigate to `about:blank` and reject the old button/ref. No additional server write.
4. Close the original tab (previously index 0); verify that the remaining blank tab is **now index 0**, and the old target is **not accepted** merely because the numeric index was reused. This proves the danger of using tab position as identity.
5. Close **only the named owned CLI browser session**, verify it is absent from CLI inventory, and remove only its marker-confirmed ignored temporary artifacts. No `close-all`, `kill-all`, installed dependency, browser login or personal browser profile.

## Limits and risk disposition

- **Important:** tab title + URL + observed current index do **not** establish immutable page identity across browser restart/reopen, same-origin duplicate tabs, concurrent content replacement or transport loss. This is a *fail-closed tab-selection guard in a synthetic fixture*, not a production CDP-target lease. Snapshot refs are still short-lived.
- **Not proven:** independent network egress blockade, hostile/redirecting third-party origins, full Windows process-tree orphan audit, crash/kill/restart recovery, cross-batch cryptographic verification of session-name uniqueness, real site permissions, browser dashboard reliability, real YouTube audio, Chrome/Firefox personal tabs, protected owner approvals, and any R2/P4 host isolation. The current ChatGPT Desktop Commander surface remains broadly privileged outside Maple.
- **Performance criticism:** approximately 44.7 seconds average per 28-check short fixture is substantial. It includes many separate Node CLI processes; compare against direct SDK on an *identical* test before committing to CLI as an always-used action layer. This B2.1 reliability pass is **not** a measured performance win.
- **Failure semantics:** on an abnormal child timeout the runner fails closed and leaves uncertain effects to reconciliation; it does not silently retry or globally kill browser sessions. Cleanup under forced parent crash is not established, and automatic orphan reaping needs independent authorization/scoping.
- Existing `maple-safe-entry.cjs` and production Maple `act` APIs are **unchanged** by this trial. No production or shared database, FMS, MIHDineOS, remote Git, user browser, installer or system configuration was modified.

**Next:** **B3** directly benchmark a controlled equivalent Playwright SDK workflow against the CLI (latency, memory, output bytes, correctness, failure behavior), followed by **B4** task-outcome/reconciliation contracts. Keep the stronger requirement for a stable adapter-owned page identity before any real site action. **R2/P4 general-action release remains HOLD.**
