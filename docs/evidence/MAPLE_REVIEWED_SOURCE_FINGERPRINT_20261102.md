# Maple — FMS reviewed-source content fingerprint (2026-11-02)

**Status:** IMPLEMENTED / local read-only acceptance VERIFIED; changes remain **uncommitted**. **Not** a universal worktree snapshot, sandbox, trusted grant, or test-runner authorization.
**Source:** `E:\Projects\SemanticDesktopBridge`, `feat/m1b-semantic-identity-20261030`, committed base `9557fc67cc333025a7ab0b2bd60de1e695d12f0a`, existing unrelated dirty Phase 2 work preserved.
**Actual target:** registered `D:\Projects\FMS-figma-fidelity-20261031` at `f303c44554dd9cce31a01507b4f4fb8b4fb1e9a9`; six pre-existing FMS modifications observed during preflight; **zero FMS writes**.

## Issue reproduced and intended guarantee

A previous real FMS browser trial passed 3/3 against an initially stable checkout. During later tests other processes modified FMS files **without changing branch or committed HEAD**. Git status can remain *byte-identical* when an already-dirty file is edited again; the original `target_preflight` only compared branch, HEAD, and Git status metadata.

The new implementation supplies a digest of **actual bytes** for a fixed list of eleven reviewed FMS source/test/config paths. `git hash-object --no-filters --stdin-paths` reads their Git blob IDs without `-w` or modifying Git objects. The helper combines ordered path/ID pairs (including missing-file markers) with the raw Git porcelain-v2 status using SHA-256. This generates a 64-hex `target.sourceFingerprint`. No raw source or path enumeration is returned in the external receipt.

The existing `target_preflight(project:FMS,checkout,expectedBranch,expectedHead)` now reports the fingerprint and `sourceCoverage:REVIEWED_FMS_FILES_AND_GIT_STATUS_ONLY`. A later request may additionally supply **exactly** `expectedFingerprint`, which must be a lowercase 64-hex digest. A different digest returns **TARGET_STALE** (nonzero exit; reason `source_fingerprint_changed`); invalid input returns **TARGET_BLOCKED**. The code captures source contents **twice**, before and after reviewing package/test metadata, and compares both digests; detected mid-preflight changes fail closed.

Strict fixed-input shape still rejects arbitrary commands, paths, fake approvals and unknown projects. Existing test execution is unchanged: every FMS preflight says `testExecution:NOT_RUN` and `trustedGrant:false`.

## Code and checks

| Source | Purpose |
|---|---|
| `scripts/maple-reviewed-source-digest.cjs` | New bounded read-only Git hashing of internally reviewed paths; max 24 paths, 1 MiB/file and 4 MiB cumulative stat budget; reject traversal, duplicate paths and escaping symlinks |
| `scripts/maple-fms-target-reader.cjs` | Fixed FMS list of eleven files, before/after fingerprint, optional expectation; no arbitrary target |
| `scripts/maple-safe-entry.cjs` | New exact `expectedFingerprint` option in existing `target_preflight` only; no new action |
| `scripts/test-maple-reviewed-source-digest.cjs` | Real disposable Git fixture: clean repeat; already-dirty version A/B with **unchanged porcelain but changed digest**; missing-file transition; bounds/path negatives; owned temp cleanup |
| `scripts/test-maple-fms-target-live.cjs` | Actual FMS no-write preflight; matching/stale/invalid digest tests |
| `scripts/test-maple-safe-entry.cjs` | Real entrypoint matching/stale/malformed expectation and shell-injection negative |

**Fresh observed results (2026-11-02):**

- Disposable Git fingerprint suite: **12/12 PASS**, fixture removed.
- Real FMS read-only preflight suite: **16/16 PASS**, 23 worktree candidates observed, no FMS test executed.
- Real Maple safe-entry integration: **60/60 PASS**, zero general actions, no host isolation claimed.
- Six changed/new JavaScript files: `node --check` successful; `git -c core.autocrlf=false diff --check` passed before docs update.

## Reproduce (Windows PowerShell)

```powershell
cd E:\Projects\SemanticDesktopBridge
node .\scripts\test-maple-reviewed-source-digest.cjs
node .\scripts\test-maple-fms-target-live.cjs
node .\scripts\test-maple-safe-entry.cjs

# List exact registered FMS checkout identities:
'{"version":1,"operation":"target_preflight","project":"FMS"}' |
  node .\scripts\maple-safe-entry.cjs

# First read: supply selected exact checkout/branch/commit without expectedFingerprint.
# Save result.target.sourceFingerprint, then repeat the SAME exact request with
# expectedFingerprint equal to that digest. A changed digest => TARGET_STALE.
```

## Design criticism and limits

1. **Narrow coverage by design:** these eleven FMS source/test/config paths are explicitly reviewed; unrelated in-place changes to other already-dirty files, ignored files, installed dependencies, Git config/environment, or unobserved external state are **not** proved stable. Git status contribution detects *status changes*, not same-status content edits outside the reviewed list. Do not call this `fullProjectVerified` or `entireWorktreeFingerprint`.
2. **No atomic filesystem snapshot:** two reads reduce unnoticed capture-time edits but cannot prevent a file being changed immediately after preflight or a change/revert between samples. Re-attest immediately before separately authorized execution; never use fingerprint as an approval token or bypass R2/P4 host security.
3. **Hash privacy and resources:** sources are only read to compute digests and are not returned as text. However Git hashes can disclose equality for known inputs; do not extend this to secrets or arbitrary caller-provided files. Read sizes are checked before invoking Git, but a same-user process could race those checks; this is a developer guard, **not adversarial filesystem containment**.
4. **Performance and benefit:** the attestation adds disk reads and Git hashing and does **not** accelerate simple commands. Use direct Git/Node for a single easy task. Maple adds value when coordinating work against multiple worktrees and preventing misleading green tests.
5. **Separate health check:** existing fixed-repository `project_health` still uses **Git status fingerprint only**; this improvement applies to the **FMS target preflight**, not to every Maple project or test action. No automatic tests, new background process, installation, deployment, commit, push or merge was performed.

**Next:** if useful, expand to a reviewed per-project registry and a pre/post execution receipt with bounded file scope; do not generalize arbitrary path discovery or claim a host security boundary. Preserve the FMS team's concurrent edits.
