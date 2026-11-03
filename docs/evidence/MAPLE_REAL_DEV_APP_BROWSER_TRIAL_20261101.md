# Maple Phase 2 — real FMS development frontend browser verification

**Date:** 2026-11-01 | **Result:** **3/3 real-Chromium frontend workflows PASS with synthetic intercepted APIs**. Second existing suite **NOT RUN because the target worktree changed**. This is **not real-backend or database E2E** and not the general Maple desktop-action release.

## Exact target and why

- **Target:** `D:\Projects\FMS-figma-fidelity-20261031`, `feat/futu-figma-fidelity-20261031`, committed HEAD `f303c44554dd9cce31a01507b4f4fb8b4fb1e9a9`. Before the first browser run its Git status had **one** modified file, `apps/web/vitest.config.ts`, a separately verified pre-existing import-extension fix. No FMS files were changed by this Maple milestone.
- Existing FMS Playwright 1.64.1 is installed in **monorepo root `node_modules`**; it is *not* installed separately under `apps/web/node_modules`. The browser suites import `@playwright/test` directly from the project's normal module resolution. Existing Vite 8.3.4 is in `apps/web/node_modules`.
- FMS's default Playwright config uses port **5175** with `reuseExistingServer:false`. The connected Windows PC already has **MIHDineOS** Vite processes on `127.0.0.1:5173` and `:5175`. **Neither was stopped, reused or modified**.
- The FMS **real database** Playwright config `playwright.real.config.ts` requires `NODE_ENV=test`, matching localhost `fms_test` URLs and explicit opt-in; **NOT RUN**. No migrations, auth, registered user or shared Postgres data touched.

## Existing app/browser execution — what passed

Used the project's checked-in `apps/web/e2e/figma-owner-actions.spec.ts` in **real headless Chromium** against the actual FMS Vite/React development frontend started with loopback-only Vite on **port 5189**. The test file injects actor-scoped Playwright `page.route('**/v1/**')` fixtures for *all observed API actions*, with unexpected API paths returning **501**. The dev server's fallback `FMS_VITE_PROXY_TARGET` was pointed to an **unused loopback port 65531**, not any running production/API service. It does **not** create real venues, courts, invitations or users.

All three checked-in browser tests passed:

| Test | Observation | Outcome |
|---|---|---|
| Signed-in draft creation | Rejects invalid latitude before POST; valid create returns private `DRAFT`; exactly one synthetic API POST | **PASS**, 7.0s |
| Player accepts own invitation | Review action is non-mutating; single confirmation triggers one synthetic accept POST | **PASS**, 4.9s |
| Owner creates court | Form review, venue-scoped court identity and correct amount fields; no POST before confirmation | **PASS**, 5.3s |

**Playwright summary:** **3 passed (25.0s)**, process exit **0**; parent PowerShell stopwatch **27,865ms**. Vite reported server ready in **2,291ms**. FMS branch/HEAD remained unchanged and first run Git status remained the same **one modified Vitest config**. Playwright shut down the owned `:5189` server after testing; existing MIHDineOS servers on :5173/:5175 remained listening.

**Important evidence classification:** these are the *real compiled/development React screens, browser DOM, route transitions, validation, user interaction and UI-to-mocked-API contracts*. They do **not** verify real NestJS authorization, PostgreSQL persistence, external navigation restrictions for arbitrary websites, or trust-boundary isolation. The app is not an invented Maple fixture, but the backend responses are synthetic.

## Reproduction approach (Windows; only after target worktree stabilized)

An **ignored temporary test config** was placed at:
`E:\Projects\SemanticDesktopBridge\artifacts\fms-real-browser.config.cjs`.
It uses FMS's already installed `@playwright/test`, runs only the two reviewed `figma-owner-actions` and `owner-workspace` suites, starts Vite with `127.0.0.1:5189`, `strictPort`, `reuseExistingServer:false`, no real API fallback, workers 1, retries 0, test artifacts under Maple's ignored `artifacts/` directory.

```powershell
# Confirm this is STILL the intended exact checkout and its working-tree edits are understood.
$repo = 'D:\Projects\FMS-figma-fidelity-20261031'
git -C $repo branch --show-current
git -C $repo rev-parse HEAD
git -C $repo status --short

# Only when approved and stable. Starts + stops a locally owned Vite test server.
node "$repo\node_modules\@playwright\test\cli.js" test figma-owner-actions.spec.ts --config "E:\Projects\SemanticDesktopBridge\artifacts\fms-real-browser.config.cjs"
```

This config is a **temporary ignored development artifact**, not an added dependency or generic Maple browser action permission. On future machines, inspect actual port occupancy, Git checkout and installed versions first.

## Concurrent edit encountered — second suite deliberately not run

After the 3/3 PASS run, an attempted separate `owner-workspace.spec.ts` execution stopped **before Playwright launched**: the preflight expected one known modified FMS file, but the worktree now contained **three** modified files:

- `apps/web/vitest.config.ts` (previously known)
- `apps/web/src/api/owner.ts` (newly observed)
- `apps/web/src/screens/OwnerOnboardingScreen.tsx` (newly observed)

Branch and committed HEAD still match `feat/futu-figma-fidelity-20261031` / `f303c44`; therefore **HEAD alone is not sufficient proof of the same working-tree contents**. The origin of these edits is **unknown** (possibly another concurrent session). Do not attribute them to this browser test or discard/overwrite them. The second suite is **NOT RUN**, not failed or passed. No test rerun or mutation was attempted after detecting the drift. This also motivates checking Git status and relevant source-file state immediately before testing, not just branch/HEAD.

## Maple engineering conclusion

- **Direct-tool-first wins for this job:** use FMS's existing Playwright and Vite rather than a Maple-specific action executor. Maple contributed repository/worktree selection, exact preflight, isolation decisions, result interpretation and evidence; its `createManagedBrowserReader` was **not** injected into the FMS test process. Do not claim FMS browser tests exercised Maple's managed session reader.
- **Correctness outranks automation:** detect port conflicts and don't disturb other projects. Distinguish mocked API contract checks from genuine DB E2E. Stop on source drift instead of blindly accepting green tests from a changed checkout. Keep a concise PASS/FAIL/NOT RUN result with exact scope.
- **Next:** after the FMS-owning workflow stabilizes the source checkout, retest the selected owner-workspace suite if useful, and separately consider a **real isolated API/database** acceptance using its guarded harness only when test-DB ownership and risk are explicitly approved. No arbitrary-site automation, no security bypass, no `npm install`, no Git commit/push/merge from this milestone. **R2/P4 general `act` remains HOLD**.

## Final observation: FMS was still changing during documentation

At the final read-only verification, the FMS worktree showed **five modified files** under the **same branch and committed HEAD**:

- `apps/web/vitest.config.ts` — pre-existing before this browser milestone
- `apps/web/src/api/owner.ts` — appeared after first test run
- `apps/web/src/screens/OwnerOnboardingScreen.tsx` — appeared after first test run
- `apps/web/src/api/owner.contract.test.ts` — appeared later
- `apps/web/e2e/figma-owner-actions.spec.ts` — appeared later; the **test source itself** has changed

These changes were **not** made by this Maple milestone, and their author/intent are UNKNOWN. The **3/3 PASS applies to the test source and real frontend as executed earlier, not to the later modified browser specification or current dirty worktree**. No retest was attempted after the concurrency guard activated.

**Final environment:** Maple's temporary Vite :5189 server **stopped** (zero listeners); MIHDineOS :5173 and :5175 each still had a listener. Maple's 56 Markdown documents / **451 local links** checked, **0 broken**; tracked Git diff check 0, no staged files; Maple remains on `feat/m1b-semantic-identity-20261030` at `9557fc6`, with Phase 2 changes local/uncommitted.
