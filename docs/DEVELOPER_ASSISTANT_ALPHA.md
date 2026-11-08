# Maple Developer Assistant Alpha — focused delivery plan

**Decision:** 2026-11-08. **Status:** APPROVED DIRECTION / IMPLEMENTATION IN PROGRESS.
**This is a delivery and acceptance plan, not a second project-status log.** Keep verified progress, branch/HEAD, risks and next work exclusively in `docs/PROJECT_STATE.md`. The existing `docs/ROADMAP.md` remains the overall product roadmap. This document narrows its current Developer Assistant outcome.

## 1. Product outcome

From ChatGPT, Maple can finish an authorized, bounded development task on a registered Windows checkout: identify repository and existing work; inspect relevant source; make a scoped, reversible modification when requested; run relevant checks; inspect the diff; and give an evidence-backed result. Git stage/commit/review-branch push happen **only when explicitly requested as part of the task**. A working connection or execution exit code alone is not task success.

Focus: reliability and useful user outcomes, not increasing the number of MCP tools or adopting new frameworks. First supported checkouts are Maple and FMS; broad arbitrary-folder access is out of scope.

## 2. Verified baseline (snapshot, not ongoing status)

- Live Maple checkout: `E:\Projects\SemanticDesktopBridge`, branch `feat/m1b-semantic-identity-20261030`, HEAD `5486a5198d84cf1038d9bfb29f335147f4ab4e4e`; 92 modified/untracked entries remain and no staged files were reported immediately before this plan.
- Three reviewed commits are on GitHub branch `review/maple-phase1-owned-browser-20261108`, not merged into the original feature branch; keep that distinction.
- Development Bridge v2.1 exposes registered-repo Git, search, read, hash-checked replacement, create-only file, bounded checks, stage, commit and non-force review push. Live Git, staging, commit and review push succeeded. The live read-file tool returned `{}` for an existing small package manifest and for this newly created plan, while rejecting a nonexistent path. Direct external-bridge fixture tests had passed; the actual response-loss root cause remains unverified.
- Native Maple MCP and owned browser fixture were verified separately; these do NOT establish arbitrary Windows action safety, an unrestricted terminal, or a general autonomous browser.
- Permission settings and session grants do not prove host/OS isolation. The live tunnel is working: do not replace its target or edit its profile during this milestone.

Reconcile against current Git and evidence before each consequential code phase. Never treat this snapshot as newer than the live checkout.

## 3. Critique of the earlier plan

1. **Time estimate is not a deliverable.** Replace “5–7 sessions” with measurable gates and short, bounded work slices.
2. **Three happy-path trials are insufficient alone.** Include at least one wrong-target or stale-state refusal, one failed-check/uncertain-outcome case, and manual inspection of effects.
3. **“No manual intervention” is too absolute.** Routine technical setup should be unnecessary during a task; genuine account permission, credential entry, sensitive external actions and platform confirmation are allowed exceptions.
4. **Transport is not the product.** The externally installed Development Bridge is a transitional executor. Do not count tool discovery, protocol tests or Git writes as independent product features.
5. **Safety cannot be delegated to prompts.** Check Git identity and working state before edits; protect against stale hashes, path escapes, unexpected writes, secret exposure and non-idempotent retries. Existing host enforcement remains NOT_ATTESTED.
6. **Documentation/Git hygiene must not consume the whole milestone.** Preserve unresolved local work, checkpoint only well-understood changes, do not bulk-stage the backlog.

## 4. Four gates, in order

### A0 — Establish exact baseline and reproduce the blocker

- Inspect current branch, HEAD, status, existing stashes/worktrees as tools permit, and the remote review branch. Do not pull/reset/rebase.
- Confirm which allowed files can be read, whether reading fails because of response serialization/size, and whether the reported SHA-256 is actually accessible.
- Run targeted already-allowlisted checks and record static vs runtime evidence.
- **Exit:** a concise failing/passing tool transcript, identified root cause or bounded hypothesis, and an explicit safe remediation path. If the bridge cannot be changed from the registered checkout, do not pretend the Windows bridge was patched.

### A1 — Reliable inspect and scoped edit

- For a small pre-approved disposable fixture, prove create/read; then prove hash-checked unique-text replacement when file bytes and SHA are available.
- Reject stale SHA, missing/multiple oldText matches, unsafe paths, secret files and symlinks. Preserve unrelated files and preexisting work.
- Keep the implementation narrow; reuse existing tools and contracts, not a new generic shell executor.
- **Exit:** read/modify/readback and negative tests succeed via the actual ChatGPT-to-Windows route, with exact file and diff evidence.

### A2 — Tests, change review and Git handoff

- One task triggers the appropriate existing bounded Node test or allowlisted npm script and records command scope, exit, elapsed time, output truncation and failure/timeout clearly.
- Inspect post-change Git status and scoped diffs. Test failure means NOT VERIFIED; an action with possible effects and lost confirmation is UNKNOWN, never automatically replayed.
- If requested, stage/commit only the named verified paths with expected branch + HEAD; a review-branch push must be explicit and non-force. Verify remote HEAD independently.
- **Exit:** one passing task and one deliberately failing/blocked task both produce accurate receipts; unrelated work is preserved.

### A3 — Real user-task acceptance

Complete these three distinct trials, not three repetitions of one synthetic test:

1. **Maple project, low risk:** inspect a genuine small issue, make one approved scoped change, run a focused regression, show review diff. Keep the live tunnel operational.
2. **FMS project, low risk:** follow an actual request from source inspection to verified UI/backend check without changing schemas, production data, credentials or deployment.
3. **Negative/recovery trial:** a stale hash, branch drift, test failure or simulated interrupted acknowledgment must stop safely; reconcile any possible effect before retry.

**Alpha release gate:** all three have complete receipts, no wrong-target/unrelated-file change, no secret leakage, and a reproducible next-user workflow; any failed gate stays open and is reported precisely. Three trials establish limited alpha acceptance, **not** statistically demonstrated general reliability.

## 5. Execution contract (reuse existing layers)

Each task states: goal; selected registered repo; authorized paths/actions; side-effect policy; bounded deadline per consequential step; success postcondition; verification source; task status; and next action. Preferred statuses: `VERIFIED`, `PARTIAL`, `BLOCKED`, `FAILED`, `UNKNOWN`, `NOT_VERIFIED`. Use the existing policy vocabulary; don't add parallel status systems.

Always read current Git state before modifications. Recheck branch/HEAD and relevant file hashes immediately before writes. Use the existing tool's bounded operations; do not hide failures with uncontrolled retries. Read-only discovery or a failed precondition does not authorize edits. Unknown side effects require observation/reconciliation first.

Expected assistant handoff: files affected, behavior changed, exact checks/run outputs, working-tree impact, unverified claims, Git publication state, and next bounded task.

## 6. Explicit freeze / non-goals

- Do not restart or redesign the live tunnel, uninstall Desktop Commander, add a new MCP/agent framework, or change stored credentials.
- No browser expansion, signed-in Firefox permissions, personal tab scraping, music controls, general UIA mutation, Android or always-on automation in this milestone.
- No force-push, history rewrite, worktree cleanup, bulk `git add`, hidden commits, merges, deployment, real account actions or production database changes.
- Do not assume the current external bridge is reproducibly installable from the Maple repo; document the packaging gap separately after Alpha works.

## 7. Immediate work order and decision rule

**Start A0 now.** The first defect to resolve is `maple_dev_read_file` returning `{}` despite valid paths. Prove the failure on a known small file and on this new plan file. If it is a connector/tool-return serialization issue, prioritize a small backwards-compatible fix in the existing external bridge, independently tested in a disposable setup before any optional live switch. Do not swap a working tunnel simply to perform diagnostics.

Next, perform an end-to-end create/read/edit/test/review workflow only after A0 provides reliable read bytes and SHA.

**Stop/pivot criterion:** If A0 requires an unsafe tunnel replacement or cannot establish source provenance, keep working Git/search/check capabilities but explicitly report that Alpha's write acceptance is blocked. No feature expansion as a substitute.
