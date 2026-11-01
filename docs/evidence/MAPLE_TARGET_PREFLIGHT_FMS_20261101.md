# Maple target-aware Diagnosis v2 — fixed FMS worktree preflight

**Date:** 2026-11-01 | **Milestone:** implemented and read-only runtime VERIFIED; focused FMS UI tests remain NOT RUN.
**Maple source:** `E:\Projects\SemanticDesktopBridge`, branch `feat/m1b-semantic-identity-20261030`, committed HEAD `4584d94c8fdf845136aa09e5f4e1afc55d43386f`. Existing dirty/untracked work preserved.
**Registered target only:** `D:\Projects\FMS` with worktrees under `D:\Projects\FMS*`. This is a **pilot registry**, not an arbitrary filesystem walker, executor, Git state manager, install helper or autonomous coding agent.

## Problem and architectural criticism

The default `D:\Projects\FMS` folder is an older dirty rescue checkout (`52b2f59`) while the newer clean `FMS-figma-fidelity-20261031` checkout is a separate worktree (`f303c44554dd9cce31a01507b4f4fb8b4fb1e9a9`). Earlier FMS rescue booking-group tests **5/5 PASS** do not prove the newer UI branch works. Its Vitest lives at `apps/web/node_modules`, not repository-root `node_modules`. A naive generic `npm test` would choose the wrong tree, misclassify missing runners or trigger database-dependent scripts.

**Improvement:** first inventory and select an exact **checkout + branch + full commit**; then verify physical worktree path, Git common directory, live branch/HEAD, repository status, package manifest, workspace runner and pre-reviewed test-source presence. Return **PREFLIGHT_REVIEW_READY**, not `TEST_VERIFIED`. Never run a test from this command.

## Implementation

- `scripts/maple-target-selector.cjs`: pure parser for `git worktree list --porcelain` and explicit identity selection. Rejects ambiguous/nonregistered paths, duplicate or malformed records, missing identity and stale HEAD/branch. Returns candidate **identities only**, not full machine paths. Worktrees must be immediate named children of `D:\Projects` matching the fixed `FMS*` registry.
- `scripts/maple-fms-target-reader.cjs`: fixed-root read-only Git subprocesses (`shell:false`, no network, `GIT_OPTIONAL_LOCKS=0`, bounded time/buffers), scoped Windows realpath and Git-common-dir validation, recheck HEAD/branch after inspecting files, and bounded 32 KiB workspace package-manifest read. Returns only boolean test presence, reviewed `@fms/web` script, runner location (`workspace-local` or `root`), Git metadata and **NOT_RUN** flags. It cannot grant test execution.
- `scripts/maple-safe-entry.cjs`: new `target_preflight` with `project:FMS` and exact schema only. Inventory request returns `TARGET_SELECTION_REQUIRED`; selected request must provide **checkout + expectedBranch + expectedHead**. Rejects arbitrary path, shell, fake approval and unregistered projects. `route(target_inspection)` returns `SCOPED_REQUEST_REQUIRED`.
- `scripts/test-maple-target-selector.cjs`: synthetic fixed-worktree parsing, duplicate/path traversal, detached branch, missing/stale identity negatives.
- `scripts/test-maple-fms-target-live.cjs`: actual read-only inventory/selection against the connected FMS project; checks workspace-local runner, exact identity and the stale-HEAD negative. **Does not run FMS tests**.
- Existing safe-entry integration assertions expanded to include target listing, exact selection and denied input. General Maple `act` unchanged: **DENY ALL**.

## Verification

| Evidence | Outcome |
|---|---|
| Actual FMS Git worktree inventory | **22** registered worktrees discovered |
| Pure selection contract suite | **18/18 PASS**, synthetic |
| Actual FMS target preflight suite | **11/11 PASS**; runtime read-only, no tests |
| Updated Maple safe-entry regression | **56/56 PASS**, process exit 0 |
| Exact selected newer worktree | `FMS-figma-fidelity-20261031`, `feat/futu-figma-fidelity-20261031`, `f303c44554dd9cce31a01507b4f4fb8b4fb1e9a9`; `clean:true` |
| Focused test candidates | `BestCourtFinder.test.tsx`, `owner-operations.contract.test.ts` both present; **NOT RUN** |
| Runner discovery | `@fms/web` `vitest run`, installed **workspace-local** |
| Stale selection | Incorrect HEAD returned `TARGET_STALE`, nonzero exit |
| Unauthorized input | Arbitrary path/command/approval fields and unsupported project rejected |

**One actual test-run blocker remains from the preceding cross-repo diagnosis:** execution of the newer FMS focused UI tests was blocked by the connected tool safety check; no bypass was attempted. `PREFLIGHT_REVIEW_READY` means only that the selected worktree and test setup are inspectable and consistent. It is **not** evidence of successful unit/browser/API tests. The previous **5/5** Vitest booking-group result applies only to the **older rescue worktree**.

## How to use the fixed pilot

```powershell
cd E:\Projects\SemanticDesktopBridge

# List registered checkout names and exact branch/head identities:
'{"version":1,"operation":"target_preflight","project":"FMS"}' |
  node .\scripts\maple-safe-entry.cjs

# Explicitly choose the reviewed Figma checkout:
'{"version":1,"operation":"target_preflight","project":"FMS","checkout":"FMS-figma-fidelity-20261031","expectedBranch":"feat/futu-figma-fidelity-20261031","expectedHead":"f303c44554dd9cce31a01507b4f4fb8b4fb1e9a9"}' |
  node .\scripts\maple-safe-entry.cjs

node .\scripts\test-maple-target-selector.cjs
node .\scripts\test-maple-fms-target-live.cjs
node .\scripts\test-maple-safe-entry.cjs
```

No request may specify an arbitrary root, script, executable, command, package or test filename. The suggested test list is **hardcoded/read-only**. Actual test execution requires a separate task-authorized, reviewed tool action and accurate PASS/FAIL/NOT_RUN reporting. No data migrations, `npm install`, production changes, staging, commit or push.

## Criticism and next decision

1. **Fixed registry versus portability:** hardcoded `D:\Projects\FMS` is appropriate for one authorized pilot, but not a general project system. If other projects need this, use a reviewed registry/alias per project, not user-submitted filesystem roots or a global crawler.
2. **Security:** same-user repository metadata and package manifests are not trusted commands. Protect against symlinks, oversized manifests, Git worktree paths outside the allowlist and concurrent checkout changes. These checks are fail-closed preflight conditions, **not** a host-level sandbox.
3. **Performance:** target preflight is more expensive than plain `git status`, but resolves a **different problem**: selecting the correct checkout/workspace and preventing misleading green results. Continue using direct Git/Node for single checks and preflight only when context is ambiguous.
4. **TOCTOU:** selected checkout branch/HEAD rechecked after source review, but Git status and package content could change afterward. Before *any future execution*, recheck exact selected checkout and test script; never treat this receipt as an indefinite authorization.
5. **Follow-up:** when the connected tool safely permits it, run the two separately reviewed focused FMS UI/contract tests on this exact checkout, observe exit and unchanged worktree. If blocked, mark **NOT_RUN** and stop. Do not edit FMS based on preflight alone.

**Release:** this proves scoped target selection and package-aware planning only; it does **not** release Maple P4 general actions or guarantee system-wide tool isolation.
