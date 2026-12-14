# Maple Diagnosis v2 — real FMS cross-project trial and misleading-green guard

**Date:** 2026-11-01 | **Mode:** targeted local read-only investigation / one directly authorized focused unit-test run, plus scoped Maple regression fix.
**Maple repo:** `E:\Projects\SemanticDesktopBridge`, branch `feat/m1b-semantic-identity-20261030`, HEAD `4584d94c8fdf845136aa09e5f4e1afc55d43386f` (existing uncommitted work preserved).
**External repo:** FMS with multiple independent Windows Git worktrees. **No FMS code edits, commits, installs, merges, deployments or database access.**

## Real project discovery — worktree identity is a prerequisite

Local worktree inspection, without assuming the root folder is current:

| Checkout | Branch | Committed HEAD | Last commit time | Tracked dirty? |
|---|---|---|---|---|
| `D:\Projects\FMS` | `rescue/fms-root-20261028-a5b95d2` | `52b2f59` | 2026-10-28 19:51 +05:45 | **Yes**: `.claude/settings.json`; eight visible untracked asset/baseline paths |
| `D:\Projects\FMS-g7-player-discovery` | detached | `9e09352` | 2026-10-31 12:52 +05:45 | No tracked modifications |
| `D:\Projects\FMS-g8a-a11y-routes` | `docs/futu-g8a-merge-record-20261031` | `130d2ee` | 2026-10-31 13:37 +05:45 | No tracked modifications |
| `D:\Projects\FMS-figma-fidelity-20261031` | `feat/futu-figma-fidelity-20261031` | `f303c44` | 2026-11-01 08:31 +05:45 | **Clean** |

**Finding:** A naive `D:\Projects\FMS` shortcut targets a **rescue branch**, not the newer Figma-fidelity branch. A green result from the rescue checkout cannot establish that the latest UI changes pass. Likewise, *most recent commit date* is a helpful candidate hint but not an unambiguous selection/authorization rule. An ambiguous project request must distinguish chosen checkout and desired goal before edits, migrations, deployment or broad testing.

## Test review and actual execution

Inspected root `package.json`, `scripts/verify.mjs`, web/API package scripts, Vitest config, FMS's booking unit suite and newer Figma checkout's `BestCourtFinder.test.tsx` / `owner-operations.contract.test.ts`.

- `verify:all` explicitly performs disposable database migration, PostgreSQL integration tests, contention stress, resilience and npm audit; **NOT RUN** because the task did not authorize shared/production DB operations, and the checkout is ambiguous.
- `verify:quick` invokes a TypeScript API build and a broad API test suite; **NOT RUN** because this diagnosis was scoped to a small focused unit check and old rescue branch.
- Direct read-only test on rescue checkout: `D:\Projects\FMS\node_modules\vitest\vitest.mjs run apps/web/src/utils/bookingGroups.test.ts --maxWorkers=1 --minWorkers=1` → **5/5 PASS**, exit **0**, stopwatch **4209 ms** (Vitest internal reported 2.40s and 5ms actual tests). Git porcelain output **identical before and after**. This is a **real Vitest run of unit tests** on the **rescue checkout only**; it proves nothing about the new Figma branch.
- The newer clean Figma checkout contains a **workspace-local** Vitest at `apps/web/node_modules/vitest`; looking only for `root/node_modules/vitest` incorrectly suggests the runner is missing. A runner preflight must inspect npm workspaces and the exact package location.
- Attempt to execute the newly reviewed focused Figma checkout tests was **blocked by the connected tool's safety checks**. **Those tests are NOT RUN / UNKNOWN**. No workaround, install, or alternate execution route was attempted.
- The two newer test files use mocked network/API paths and target UI discovery/owner court operation contracts; their **source was inspected**, but this is **not runtime proof**.

## Criticisms and selected improvements

| Severity | Risk in naïve project-diagnosis automation | Minimal correction / stop criterion |
|---|---|---|
| **High** | Wrong Git worktree selected; stale green checks falsely treated as the user's latest feature branch | Record **absolute worktree + branch + HEAD + tracked/untracked changes**, cross-check supplied project goal and candidate worktrees before running tests or editing. Never choose by folder name alone or mutate another worktree automatically. |
| **High** | Maple `project_health` previously returned `CHECKS_VERIFIED` without explicit scope disclaimer in machine-readable fields | Added `targetScope=MAPLE_FIXED_REPOSITORY_ONLY`, `coverage=FOCUSED_REGRESSIONS_ONLY`, `fullProjectVerified=false` to the canonical result (including incomplete/error results), and an assertion in `test-maple-project-health.cjs`. A successful synthetic/mock suite is **not** overall product health. |
| **Medium** | Checking `root/node_modules/vitest` misses workspace-local dependencies; unnecessary `npm install` could destroy reproducibility | Inspect each workspace's actual `package.json`, installed command location, and test config before assuming missing dependencies. **Do not install** to satisfy diagnosis unless separately authorized. |
| **Medium** | Treating API suite/migrations as harmless tests | Read `verify.mjs` and npm scripts first; split pure focused unit tests from database migrations/stress, external providers and builds that may write generated files. |
| **Medium** | Building a generic command runner just to diagnose another project | **Direct-tool-first** applies: prefer existing Git/Vitest/PowerShell for a one-off; Maple adds value primarily in identity, scope policy, safe receipts and multi-step coordination. Do not add an arbitrary repo-path + shell entrypoint to the fixed Maple CLI. |
| **Medium** | Unavailable or blocked runner represented as test failure or pass | Report **NOT RUN / BLOCKED BY TOOL SAFETY** separately from `FAILED`. Do not override a tool denial by trying different command routes. |

## Verified Maple correction

- Modified `scripts/maple-project-health.cjs` to emit exactly three additive scope/coverage fields (no new execution rights).
- Modified `scripts/test-maple-project-health.cjs` to prove that a green result is **restricted to this Maple checkout and focused synthetic/mock suites**.
- Actual Maple `node scripts/test-maple-project-health.cjs`: **22/22 PASS**, exit 0.
- Actual Maple `node scripts/test-maple-safe-entry.cjs`: **48/48 PASS**, no real app action or independently restricted host.
- Actual Maple `project_health`: **CHECKS_VERIFIED** for **four known synthetic/mock suites**, now with `fullProjectVerified:false`. Not a verified FMS outcome.

## Product decision and next acceptance

**Diagnosis v2 is proven as a disciplined direct-tools process for repo selection and focused testing, with one machine-readable Maple correction.** It is **not** a universal autonomous coding agent. FMS's current newer UI branch was **identified and source-reviewed**, but its test execution remains **NOT RUN**, and no defect was verified there. Do not claim a fix for FMS.

**Next safely valuable step:** a specifically identified target checkout, followed by one reviewed unit/contract suite under the connected tool's permitted execution path; reproduce a real failure and consider only a reversible isolated fix after verification. If the tool still blocks the operation, stop and report that blocker rather than install another runner or use a less-restricted command path.

**Unchanged:** ChatGPT Web → Desktop Commander Remote → Maple where useful; direct Git/Node for simple requests; **Maple general `act` DENY ALL**, R2/P4 independent host boundary HOLD. No Git commit/push/merge/deploy.
