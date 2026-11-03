# Maple B2 — first real Playwright CLI owned-loopback trial

**Date:** 2026-11-02
**Scope:** fixed disposable localhost fixture only; **NOT** general browser-control release, personal Firefox control, or a completed music workflow.
**Git source:** `feat/m1b-semantic-identity-20261030`, committed base `9557fc67cc333025a7ab0b2bd60de1e695d12f0a`, with pre-existing changes preserved.
**Script:** `scripts/test-maple-playwright-cli-owned.cjs` — local and uncommitted; pinned installed Playwright `1.64.1` reused with no new package.

## Why this proof was necessary

The plan previously treated availability of `playwright-cli --help` as enough to begin adoption. A real controlled trial immediately revealed two separate failures:

1. **Wrong default browser:** CLI `open` selected system Chrome (missing on this Windows machine) even though Playwright SDK's bundled Chromium was installed. Session start failed before any fixture requests. **Correction:** the fixture creates an exact temporary CLI config pointing to the already installed Playwright Chromium executable and selects an isolated headless session. No Chrome installation, browser extension, imported user profile, or global CLI config edit.
2. **Wrong snapshot target despite exit 0:** a naive regex selected `e1` (page's top-level generic container), not `e3` (button). CLI click returned exit 0, **but the independent server observed zero POST effects**. **Correction:** parse the structured CLI JSON snapshot, require exactly one `role:button` with the expected accessible name, and only then click that specific snapshot ref. The corrected run verified one POST. This is why command acceptance cannot equal task success.
3. **Untracked output leakage:** CLI created `.playwright-cli/page-*.yml` in Maple's repository root. These ten files were inspected as trial-owned by exact names/size and cleaned up. **Correction:** every new test gets a fresh random `artifacts/maple-b2-...-work` directory with a marker; CLI runs inside that folder. Cleanup removes only that owned folder and its exact temporary config after a session-specific `close` and inventory check. No blanket `close-all`, `kill-all`, or deletion outside the owned fixture.

## Verified runtime observations

| Trial | Result | Evidence |
|---|---|---|
| Without the explicit `--permit-owned-loopback-cli` flag | **BLOCKED** | Exit nonzero, `browserActions:0`, no server/session |
| Initial default Chrome | **FAILED, diagnosable** | Missing system Chrome; zero fixture requests; `close` attempted for the named session |
| Configured Chromium, naive page-ref selection | **FAILED expected postcondition** | CLI click exit 0 but `posts:0` (not falsely counted as success) |
| Configured Chromium, parsed unique button | **9/9 PASS** | `posts:1`, correct exact button, session closed |
| Duplicate control and off-page negatives | **18/18 PASS** | Two buttons of same name => wrapper refuses to select; `about:blank` => stale target not resolved; no extra POST; eval not allowlisted |
| Artifact cleanup and negative-suite replay | **19/19 PASS**, exit 0 | `requests:3`, `posts:1`, `artifactCleanupVerified:true`, no browser session in CLI inventory, `.playwright-cli` root not recreated |

**Final verified 19-check run** used one fresh random named CLI browser session and one dynamically bound `127.0.0.1` HTTP fixture. Commands: `list`, `open`, `snapshot`, `click`, `tab-list`, `goto` to fixed duplicate fixture, `snapshot`, `goto about:blank`, `snapshot`, `close`, `list`. A attempted `eval` was rejected **inside this fixed test harness before invoking CLI**. The fixture server observed exactly one authorized POST, even though navigation and duplicate controls were exercised afterwards. No user website, personal Firefox session, password or other project data was accessed.

## Reproduce — explicit scoped local test

```powershell
Set-Location E:\Projects\SemanticDesktopBridge

# Syntax and zero-action negative:
node --check .\scripts\test-maple-playwright-cli-owned.cjs
node .\scripts\test-maple-playwright-cli-owned.cjs
# Expected: BLOCKED, exit 1, browserActions:0

# Explicit test-only opt-in: starts and closes ONLY its owned Chromium session.
node .\scripts\test-maple-playwright-cli-owned.cjs --permit-owned-loopback-cli
# Last observed: PASSED, 19 passed, 0 failed, posts:1,
# artifactCleanupVerified:true, personalBrowserUsed:false.

# Check session inventory afterward:
node .\tools\browser\node_modules\playwright\cli.js cli list --json
# Last observed: {"browsers":[]}
```

## Security limits and criticism

- **One successful comprehensive run is not ≥10 independent-session evidence.** B2's full repeatability and browser restart/tab-switch acceptance remain **NOT RUN**. The trial used same-session page navigation for stale and duplicate negatives; no live tab reorder/detach/reattach was tested.
- The CLI is **not** a sandbox. The harness only permits hard-coded local URLs, `about:blank`, a fixed command allowlist and a temporary isolated profile. **External egress is NOT independently proven blocked** (receipt explicitly reports `externalEgressIndependentlyProven:false`). CSP and fixed URLs reduce the fixture's accidental exposure but cannot constrain an adversarial browser or broad Desktop Commander host.
- **Artifact cleanup proof is scoped:** session inventory was empty and exactly owned test directories were removed. This is not an independent Windows process-tree orphan audit or test of daemon crash recovery.
- **Verification quality:** the server-side POST counter is independent of CLI click return and DOM toast; it is not a real production database or an authentication/authorization proof. Server currently lacks a persistent idempotency ledger because this stage tests one reversible fixture click; lost ACK and duplicate committed writes remain B4 acceptance work.
- **Browser choice:** default Chrome failure makes explicit installed Chromium configuration mandatory for any subsequent CLI trial. That is a development implementation detail, not a request to install Chrome.
- **Security hold:** Maple's production `act` remains deny-all and current Desktop Commander connection retains broad separate file/shell powers. These B2 tests are **Lane A explicit owned-fixture experiments**, not a demonstrated independent trusted host; R2/P4 general-action gate stays HOLD.
- **No music playback claim:** YouTube session identity, stable media time, muted state and actual Windows audio output were not tested.

## Next minimal milestones

**B2.1:** add and run ≥10 individually fresh, serial CLI sessions/contexts only when suitable for the owner's local testing budget; verify exact button, stale and ambiguous negatives, ownership and cleanup each time; collect outcomes/latency/resources and classify any flaky failure without suppressing it. Add deliberately reordered/closed tabs and use stable target binding or refuse action if CLI's tab index proves unsafe.

**B3:** with the same owned fixture and equivalent postconditions, compare direct Playwright SDK against CLI on separate bounded trials (latency, correct-target rate, fresh-session overhead, privacy/output bytes, memory, failed cleanup). If CLI gives no material benefit, use SDK by default.

**B4:** build a small pure task-outcome/effect/retry result model with tests for `ACTION_ACCEPTED != VERIFIED`, `UNKNOWN` after potentially committed writes and reconciliation-before-retry; do not expose a general browser command gateway while R2/P4 remains HOLD.
