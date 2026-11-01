# Maple Diagnosis v2 — FMS focused Vitest verification and one-line native-loader fix

**Date:** 2026-11-01 | **Mode:** existing Desktop Commander → **direct** Git/Vitest for simple tasks; Maple assists selection and evidence.
**Target:** `D:\Projects\FMS-figma-fidelity-20261031`, branch `feat/futu-figma-fidelity-20261031`, committed HEAD `f303c44554dd9cce31a01507b4f4fb8b4fb1e9a9`. Initial Git worktree **clean**, no stashes.
**Scope:** two previously inspected web unit/contract suites. No database, migrations, installation, dependencies, browser E2E, deployment or general Maple desktop action.

## Diagnostic path and real failure

1. Exact FMS worktree, HEAD and workspace-local `apps/web/node_modules/vitest` confirmed first. Vitest **5.0.5** `run --help` shows `--maxWorkers` and `--no-file-parallelism`, but **not** `--minWorkers`. First test invocation with `--minWorkers=1` failed early with `CACError: Unknown option` (**runner invocation error, NOT a failed FMS test**).
2. Corrected invocation `--maxWorkers=1 --no-file-parallelism` passed **13/13** across `src/components/BestCourtFinder.test.tsx` (7) and `src/api/owner-operations.contract.test.ts` (6), exit 0, Vitest reported duration **23.60s**, Desktop Commander runtime approximately **31.19s**. Initial startup had **13.24s** jsdom environment creation (two environments, 63% of tracked time). No application defect reproduced in these two suites.
3. Reproduced a **real config compatibility bug**: `vitest run src/api/owner-operations.contract.test.ts --configLoader native --pool=vmThreads --maxWorkers=1 --no-file-parallelism` **failed** with `ERR_MODULE_NOT_FOUND` looking for `apps/web/vite.config`. Existing `vitest.config.ts` imported `./vite.config` without a file extension. The default loader had only warned that it cannot be resolved by the future native loader.
4. **One-line fix:** `apps/web/vitest.config.ts` now imports `./vite.config.ts`. Web `tsconfig.json` has `allowImportingTsExtensions: true` and `noEmit: true`. Retest with `--configLoader native --pool=vmThreads` **passed 13/13**, exit 0, wall **4.926s**. Retest with regular default loader **passed 13/13**, exit 0, wall **6.738s**, and the prior native-loader warning disappeared.
5. **Editing-tool diff problem found:** the Desktop Commander edit initially converted this small LF file to CRLF, producing a whole-file diff and `git -c core.autocrlf=false diff --check` failure. Corrected only this file's newline encoding to original LF; final `git diff` is exactly **one line deleted, one line added**, `diff --check` exit 0. No unrelated FMS edits.

## Performance experiments — local, not a project-wide optimization decision

| Runner variation | Same 13 tests | Observed local wall time | Isolation tradeoff |
|---|---:|---:|---|
| Initial default pool, default config | **13/13 PASS** | approx. **31.19s** | Fresh environment per test file |
| `--pool=vmThreads --maxWorkers=1 --no-file-parallelism` | **13/13 PASS** | **16.868s** | Fresh VM context per file, environment reused per worker; cross-realm/memory caveats |
| `--pool=threads --no-isolate --maxWorkers=1 --no-file-parallelism` | **13/13 PASS** | **6.772s** | **No per-file isolation**; shared DOM/modules can mask leaks or cause order dependence |
| `--configLoader native --pool=vmThreads` after import fix | **13/13 PASS** | **4.926s** | Native loader; warm/cached run; VM caveats remain |
| Default loader, default pool after import fix | **13/13 PASS** | **6.738s** | Preserves prior test isolation |

The runs occurred sequentially, with changing caches and possible Windows background-load effects. **Do not attribute the total speed difference to the one-line import fix or treat these samples as a controlled apples-to-apples benchmark.** The primary verified improvement is native-loader **compatibility**, not a proven sustained performance gain. No global `pool`, `isolate`, package script or CLI default was changed. The direct default tool remains appropriate; `--pool=vmThreads` can be optionally benchmarked on a full suite later, and **nonisolated mode should not become default without full-suite order-dependence checks**.

[Official Vitest performance / isolation tradeoffs](https://vitest.dev/guide/improving-performance) and [Vite native config loading](https://vite.dev/config/) corroborate these risks.

## Maple preflight improvement tested after the FMS finding

Updated the existing `scripts/maple-fms-target-reader.cjs` to read and validate the installed workspace-local Vitest package `version` from a **bounded** manifest, returning `runnerVersion` and `cliFlagsVerified:false` in the existing `target_preflight` response. A discovered version does **not** prove supported flags; any execution path must still inspect that version's actual runner help before invocation. Unknown/missing version fails readiness rather than trusting a runner path alone. No arbitrary command, runner installation, or cross-repository test execution was introduced.

- Actual read-only FMS preflight tests: **12/12 PASS** (previous 11 plus runner-version and CLI-flag-not-proven assertion).
- Pure FMS worktree selection: **18/18 PASS**.
- Integrated Maple safe-entry: **56/56 PASS**. All run with `generalActionExecuted:false`; FMS preflight `testExecution:NOT_RUN`.
- The FMS focused **13/13** test results were obtained with direct Vitest, **not** by this Maple read-only preflight. General Maple `act` remains DENY ALL.

## Verification, limitations and the Maple improvement

- **VERIFIED:** exact target branch and SHA; initial clean FMS Git status; focused tests **13/13** under default loader and native loader; actual native failure baseline; final intended **1-line only** diff and `git diff --check` 0.
- **NOT VERIFIED / NOT RUN:** complete frontend suite/build, API/PostgreSQL tests, Playwright real browser E2E, full Vitest performance comparison under controlled load, a release/CI run, or any system-wide app action.
- **Maple lesson:** select and re-attest exact worktree, introspect the installed runner's actual `--help` before supplying version-sensitive flags, classify CLI/config startup errors as **RUNNER ERROR** rather than product test failure, prefer direct tools for a focused run, preserve file encoding/newlines when editing and require `git diff --check` plus the smallest scoped diff. Do not build a generic Maple test executor or new agent just to call Vitest.

**Owner-visible next step:** full-web-suite + UI/browser verification can be run on the same worktree by the user or in an explicitly authorized bounded session; merge/commit/push remain separate decisions. FMS's current changed file must be preserved and integrated by the FMS owner workflow; **do not reset, auto-merge or auto-commit it**.
