# Maple P4 release review and development checkpoint audit

**Date:** 2026-10-31\
**Decision status at audit:** REVIEWED / CHECKPOINT PREPARED; subsequent owner authorization permits a local checkpoint commit only. This evidence describes the **pre-commit** Git state, not a production release.\
**Checkout:** `E:\Projects\SemanticDesktopBridge`\
**Branch:** `feat/m1b-semantic-identity-20261030`\
**HEAD:** `fb99c89dd855a68f313af7b607231e9bd026fc55`\
**Observed local main:** `6508d2f` (locally cached, not freshly fetched). Feature HEAD descends from this main commit.\
**Source of current phase status:** [PROJECT_STATE](../PROJECT_STATE.md); this file is one audit/evidence record, not a competing state file.

## 1. Actual Git inventory

- `git status --short --branch`: no staged changes, **14 modified tracked files** and **33 untracked status entries**. The final `?? tools/` entry contains two actual package manifests, so `git ls-files --others --exclude-standard` exposes **34 individual untracked files**. Total individual existing changes before this audit document: **48 files**. Creating this audit adds one more explicitly scoped untracked evidence file.
- Existing tracked changes: `README.md`; 12 documents under `docs` including `docs/evidence/M1B_PROGRESS.md`; and `scripts/test-semantic-ui.ps1`. Latest changes within these files are prior owner work and subsequent Maple documentation/test work; **do not discard or split their hunks without a reviewed plan**.
- New files: 13 prior evidence documents (P0B–P4/tooling), 14 Maple CLI or test scripts, five synthetic test/model/fixture files, and two pinned browser package manifests. This audit document is an additional evidence file.
- No stashes, no staged files and no commits from this continuation. `git diff --check` passed. The existing repository has `core.autocrlf=true` from the Git installation; Git warns about possible LF→CRLF conversion in modified Markdown files, but **no normalization or reset** is authorized.
- `tools/browser/node_modules` is already ignored. `tools/browser/package.json` and `package-lock.json` pin Playwright `1.64.1`, verified against the installed local development package. No unexpected `.env`, private key or obvious credential filename appeared in the untracked inventory; that filename check is not a complete secret scan.

## 2. Source and contract review

| Surface | Source inspected / result | Release interpretation |
|---|---|---|
| Scoped observer | `scripts/observe-ui.ps1` and production `inspect-ui.ps1` remain unchanged in the tracked diff | Original SDB M1-A bounded read-only path preserved |
| Maple facade | `scripts/maple-cli.ps1`: non-dry-run `act` immediately rejects; `act -DryRun` returns `DRY_RUN_BLOCKED` with `execution=NONE`; WinApp read requires pinned signed executable and matching exact foreground PID/HWND/process-start | Read-only/planning path ONLY; no general action authorization |
| Planning/review | `maple-plan-policy.ps1` and `maple-local-review.ps1` output proposals/review receipts without grants or execution | Same-account dialog is **not** authenticated human presence |
| P1D broker | `tests/broker-state-model.ps1` is a synchronized, in-memory state machine imported by the offline test, not production Maple CLI | Simulated state transitions do not provide durable permissions |
| P2 fixture | Dedicated `test-maple-p2-fixture-toggle.ps1` uses WinApp invoke on a fixed synthetic WPF checkbox with observed TogglePattern state | Verified fixture-only action; unrelated applications are out of scope |
| P3 fixture | `test-maple-p3-browser.cjs` uses an isolated, ephemeral loopback form and exact Playwright role/label locators; pinned test dependency | Synthetic browser workflow; no general URL/Firefox profile permission |
| P4 native/browser/provider | `test-maple-p4-native-guards.ps1`, `test-maple-p4-resilience.cjs`, `test-maple-p4-provider-stall.ps1` operate disposable fixtures | Fail-closed tests do not demonstrate behavior against arbitrary applications |
| P4 worker recovery | `tests/fixtures/p4-owned-restart-worker.cjs`, `scripts/test-maple-p4-worker-restart.cjs` use exclusive files and process restarts for synthetic effects | Demonstrates unknown/replay decisions, **not** a secure production ledger |

## 3. Fresh non-disruptive tests

Run from the actual checkout on 2026-10-31; every listed tool returned exit code 0 with a structured test result:

| Command / test | Passed | Failed |
|---|---:|---:|
| `scripts/test-observe-ui.ps1` — M1-A | 8 | 0 |
| `scripts/test-maple-plan-policy.ps1` — P1B | 28 | 0 |
| `scripts/test-maple-local-review.ps1` — invalid-review P1C | 7 | 0 |
| `scripts/test-maple-broker-model.ps1` — P1D | 50 | 0 |
| `node scripts/test-maple-p3-browser.cjs --mode probe` | 17 | 0 |
| `node scripts/test-maple-p4-resilience.cjs --permit-local-fixture-faults` | 30 | 0 |
| `node scripts/test-maple-p4-worker-restart.cjs --permit-owned-worker-faults` | 33 | 0 |
| **Total** | **173** | **0** |

Worker-restart owned temp directories after the run: **0**. These are **focused local tests**, not fresh full graphical P1/P2/P3 acceptance or third-party application verification. Previous controlled fixture runs are recorded in their own phase evidence; do not relabel them as fresh.

## 4. Findings ranked by consequence

### BLOCKING-1 — No independently trusted action authorization

**Verified source:** `maple-cli.ps1` denies general `act`; `maple-local-review.ps1` issues `authorization=NOT_ISSUED`; P1D is a test-only state model. Desktop Commander still exposes a broader same-account PowerShell/file tool surface outside Maple's policy.

**Risk:** a script, review dialog or tool argument cannot serve as an independent owner-grant boundary. Do **not** wire the existing fixture action/test switches into an arbitrary-app API. Address in a separate owner-reviewed architecture/security phase with the actual Desktop Commander tool boundary considered.

### BLOCKING-2 — P4 still missing real Windows and transport evidence

No actual secure desktop/UAC, monitor DPI configuration change, human take-over during native action, third-party UIA provider crash, or real Desktop Commander transport/power-loss recovery has passed. Provider-stall and IPC tests are intentionally narrower than those requirements.

**Decision recommended:** mark P4 `PARTIAL/HOLD` and formally defer disruptive tests to a dedicated Windows test machine or separately authorized interrupt-safe session. Do not promote to real-app automation or claim P5 production readiness.

### REUSE-RISK-1 — File-backed restart **fixture** is not an integrity-safe ledger

In `tests/fixtures/p4-owned-restart-worker.cjs`, `readRecord` checks JSON schema and request ID shape but does **not** validate each marker's expected `kind` before recovery; `recover` treats a matching reservation/effect/verified request ID as test verification. These are untrusted files writable by the same Windows account.

**Consequence:** a modified/forged record could be mistakenly considered verified if copied into a real system. This is a **test-fixture design limitation, not evidence of an exploitable production API**, because the worker is not connected to production Maple. A future real ledger needs exact marker schemas, authenticated origin/permissions, atomic transitions, durable storage and postcondition reconciliation. Do not reuse this worker implementation as a production broker.

### DOCUMENTATION-DRIFT — Corrected in this audit

The active v4 roadmap had carried an older “P2 remains HOLD” note after the separately approved synthetic P2 action succeeded. The active security section also said the P3 test still depended on an npm cache even after Playwright was pinned locally. These statements have been reconciled to distinguish **fixture gates passed** from **real-application authorization not implemented**. The historical v3 roadmap remains explicitly archived, not an active competing plan. The README's implementation summary was also updated.

### CHECKPOINT-RISK — Large uncommitted milestone

The observed branch has one local feature commit beyond the locally cached `main` plus P0–P4 work from this long continuation that is still uncommitted. A careless blanket commit, Git reset/clean, line-ending rewrite, branch switch or attempt to merge into main could lose or intermingle changes.

**Recommendation:** preserve all files; use a named, reviewable checkpoint commit on **this existing feature branch only**, only after explicit owner approval. This does **not** imply merge/push/deploy.

## 5. Prepared commit scope (NOT STAGED)

- **Intended group:** all current Maple-specific changes: `README.md`; modified `docs` and new `docs/evidence`; `scripts/test-semantic-ui.ps1` plus new `scripts/maple-*`, `scripts/test-maple-*` and `scripts/use-maple-tools.ps1`; `tests/broker-state-model.ps1` and new owned fixtures; `tools/browser/package.json` and `package-lock.json`. Exclude `tools/browser/node_modules` and any new unrelated files appearing after this audit.
- **Commit strategy proposed:** one **coherent feature checkpoint** because shared documentation contains interleaved P0–P4 hunks; splitting staged hunks across multiple commits now would have a higher chance of losing context or misrepresenting phase dependencies. Suggested message: `feat(maple): checkpoint Windows-first P0-P4 fixtures and safety evidence`. A separate future commit should implement actual security/adapter changes only after design approval.
- **Precommit gate:** recheck branch/HEAD/working tree, exact changed path allowlist and secrets, fresh `git diff --check`, parser/static checks, targeted test receipts, npm lockfile consistency. Inspect the staged diff **before** committing. No `git add -A`, `git reset --hard`, `git clean`, `git stash`, force push, merge or deploy.
- **Owner decision (after the audit):** explicit approval granted to stage and commit the scoped local checkpoint on the existing feature branch. **Push and merge into main remain separately unauthorized.** If any unrelated changes appear, stop and reconcile.

## 6. Scope and next milestone

This audit is an evidence checkpoint, not an implementation/release certificate. Main roadmap remains Windows-first. **P4 PARTIAL/HOLD** and broader authorization is absent. P5 creative app feasibility may only be considered as separately approved **read-only research**, not as a reason to waive P4 gates or perform Photoshop/CapCut edits. No new packages or OS settings are required for this checkpoint.

Canonical current status: [PROJECT_STATE](../PROJECT_STATE.md).
