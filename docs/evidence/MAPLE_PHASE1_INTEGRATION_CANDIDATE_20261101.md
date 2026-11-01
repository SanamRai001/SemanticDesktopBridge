# Maple Phase 1 — Verified local integration candidate (NOT committed or merged)

**Date:** 2026-11-01 | **Result:** runtime/static verification PASS within defined fixture scope; **local working tree remains dirty**. No releases or privileged host-action gates passed.
**Repo:** `E:\Projects\SemanticDesktopBridge`. Branch `feat/m1b-semantic-identity-20261030` at `4584d94c8fdf845136aa09e5f4e1afc55d43386f`. Local `main` and `origin/main` snapshot: `6508d2fb76e59931a45e72e1f5b51edee1f09557`.
**GitHub verification:** read-only GitHub comparison of current remote `main` to remote `feat/m1b-semantic-identity-20261030` showed base `6508d2f`, remote feature **ahead 2, behind 0**. Local working branch HEAD is **ahead 3, behind 0** relative to the recorded local `main`; remote feature ref is at `c79654a`. These are different comparisons; **no fetch, staging, commit, push or merge** occurred.
**Pre-evidence worktree:** **49** changed paths: **10 modified tracked docs** (`README.md` and 9 `docs/*.md`), **24 untracked `scripts/*` source/test files**, **15 untracked `docs/*` docs/evidence. `git stash list` empty; one Maple worktree; no unrelated files reset.

## Scope review / what candidate includes

1. **Already committed in feature branch:** SDB/WinApp bounded read-only observer, Maple CLI review-only and deny-all `act` design, P1B/P1C/P1D policy models, P2 disposable WPF toggle, P3 isolated Playwright form, P4 fixture resilience and A–D synthetic permission demo. These contain fixture actions only, not trusted desktop authorization.
2. **Uncommitted source/test additions:** fixed typed session resolver, managed Playwright and native WinApp readers, scoped Git porcelain-v2 parser, fixed regression suite adapter, `project_health`, `target_preflight` with FMS worktree exact branch+SHA and workspace Vitest version, read-only media status, all named accompanying regression scripts. No generic `act`, no arbitrary path/shell commands, no new service/model.
3. **Uncommitted documentation:** R1/R2 research and feasibility, P4 host security HOLD, direct-tool-first choice, FMS diagnostic and Vitest native-loader evidence, roadmap/security/architecture/release gates, one canonical `docs/PROJECT_STATE.md`. Keep old evidence dated/historical instead of silently rewriting it as current.
4. **External FMS source change is NOT part of Maple's candidate:** the one-line `apps/web/vitest.config.ts` import extension fix lives in `D:\Projects\FMS-figma-fidelity-20261031` and requires the FMS owner's independent verification and Git workflow. Do not sweep it into Maple.

## Current verification (fresh local Windows run)

| Evidence class | Test | Outcome |
|---|---|---|
| Pure / synthetic source | Git status parser, fixture, live Git, receipt normalizer, session resolver, browser reader, WinApp reader, project health aggregation, target selector, real FMS read-only preflight | **10 suites, 0 failures**. Per-suite checks respectively **17, 7, 5, 17, 39, 16, 20, 22, 18, 12**; total **173/173** |
| Browser live read-only | `test-maple-managed-browser-live.cjs` with pinned Playwright 1.64.1 and owned local loopback Chromium | **PASS**, no user browser attached, no external navigation admitted |
| Browser local form (probe) | `test-maple-p3-browser.cjs --mode probe` | **17/17 PASS**, no submission |
| Browser local form (owned action) | `test-maple-p3-browser.cjs --mode submit --permit-fixture-submit` | **20/20 PASS**, server confirms exactly one local synthetic draft, replay denied |
| Browser recovery negative fixtures | `test-maple-p4-resilience.cjs --permit-local-fixture-faults` | **30/30 PASS**, owned localhost only, explicit UNKNOWN after possible submit, no blind retry |
| Worker restart/replay | `test-maple-p4-worker-restart.cjs --permit-owned-worker-faults` | **33/33 PASS**, owned temp dirs cleaned, only owned child PIDs managed |
| PowerShell pure policy | `test-maple-plan-policy.ps1` | **28/28 PASS**, no UI |
| PowerShell broker model | `test-maple-broker-model.ps1` | **50/50 PASS**, simulated grant only |
| PowerShell review denials | `test-maple-local-review.ps1` | **7/7 PASS**, no prompt/UI |
| CLI integration | `test-maple-safe-entry.cjs` | **56/56 PASS**, `generalActionExecuted:false`, `restrictedHostEnforced:false` |
| Static syntax | `node --check` all **27 JS/CJS/MJS** source/test files; PowerShell parser all **25 .ps1** under `scripts` and `tests` | **0 syntax errors** |
| Docs | **53 Markdown files** including README; **442** relative local Markdown links | **0 missing targets** |
| Git shape | Read-only worktree and history review; `git -c core.autocrlf=false diff --check` | **No known whitespace errors**; verify after final edits |

**Not rerun / NOT VERIFIED this milestone:** foreground-interacting P1C review prompt, signed WinApp live WPF/WinForms GUI acceptance on current desktop, all user apps, locked/UAC secure desktop, full P4 host isolation negative test, real registered app actions, arbitrary website browser tasks, real project deployment, full FMS tests, P5 creative edits. Historical fixture results remain historical.

## Source/design critique and decision

- **Stop hiding status inside long documentation:** previous release gate still said `34/34` auto-routing while the latest tests reached `56/56`. Correct the active gate with a pointer to this fresh evidence; retain the older number only as a historical checkpoint.
- **Do not relabel tests as a release:** 56 passing local CLI checks cannot certify broad Desktop Commander security. Current R2-G2 **fails** host-enforced tool scoping, so general Maple `act` stays **DENY ALL**. The logged-in PC's broad connector operations are a separate trust boundary.
- **Keep task performance rule:** direct Git/Node/PowerShell for isolated tasks. Use Maple only where exact target identity, multi-step coordination, safety evidence or compact receipts justify overhead.
- **Native UI focus caution:** an earlier direct UIA toggle unexpectedly activated the fixture. Phase 1 intentionally omitted P1/native focus tests that can affect the active desktop. A headless Playwright **localhost fixture** is safe to replay and is NOT evidence that controlling personal Firefox/external sites is released.
- **Don't blend FMS and Maple Git histories:** Maple currently has extensive uncommitted code/docs on one feature branch. Preserve all 49 pre-evidence changed paths; review each file before any future selective staging. No need to create a new branch or extra agent for this.

## Next controlled integration steps

1. Review this evidence and the local **10 modified tracked + 24 untracked source + 15 untracked docs** inventory, including any unrelated owner edits. Keep `docs/PROJECT_STATE.md` canonical.
2. **Only after explicit commit approval:** stage scoped Maple files (exclude `artifacts/`, local `node_modules/`, secrets, and unrelated files), `git diff --cached --check`, create a source/test commit and a coordinated docs/evidence commit on the **existing feature branch**, then verify tree and focused suites. No silent commit/push or automatic merge.
3. Remote feature branch is still behind local HEAD; a separate explicit push/merge decision must follow integration review. Do not infer GitHub CI or production readiness from these local runs.
4. Phase 2 next: show an **owned localhost browser journey** with locator confidence and independently observed form postcondition, compare reliability/latency against direct Playwright. The existing P3 fixture run provides a successful baseline; don't introduce another browser automation runtime without a concrete missing capability.

**No action authorization is implied by this evidence; P4 host boundary and real-app release remain HOLD.**
