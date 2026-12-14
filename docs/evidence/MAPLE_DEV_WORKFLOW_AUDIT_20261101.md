# Maple: developer workflow performance and correctness audit

**Date:** 2026-11-01 | **Result:** Scoped implementation and focused regression VERIFIED; no host-action security release.
**Repo:** `E:\Projects\SemanticDesktopBridge` | **Branch:** `feat/m1b-semantic-identity-20261030` | **Committed HEAD at audit:** `4584d94c8fdf845136aa09e5f4e1afc55d43386f`. Pre-existing modified/untracked work was **not** reset, staged, committed or pushed. Existing authorized Desktop Commander Lane A used for scoped local edits/tests.

## Bug and inefficiency findings

| Severity | Reproduction / criticism | Correction |
|---|---|---|
| **Medium / measurable slowdown** | `maple-safe-entry.cjs` `repo_status` launched **three** Git child processes: `symbolic-ref`, `rev-parse`, then porcelain v1 status. On the connected Windows PC, **8** wrapper trials took `651,368,439,561,555,453,505,510` ms (nearest-rank p50 **505**, p95 **651**). Direct `git status --porcelain=v1 -uno` samples took 75–91 ms; different command scope means this is only a rough lower-bound indicator, not a fair apples-to-apples benchmark. | Replace with **one** fixed-root `git status --porcelain=v2 --branch -z` process. Preserve branch, commit, dirty count and clean flag, adding explicit `detached` and `unborn` fields. No filenames or diffs returned. |
| **Medium / incorrect dirty count** | Previous `dirty.split('\\0').filter(Boolean).length` counts **both paths of one rename** as two changed entries; ASCII-only branch regex also rejected legitimate `feature/v1.2` names and detached HEAD. | Parse the documented Git porcelain-v2 records and branch headers with NUL separation. A rename/copy's source pathname does **not** increment the changed-record count. Handle detached/unborn identities explicitly. [Git specification](https://git-scm.com/docs/git-status#_porcelain_format_version_2). |
| **High if used for developer diagnostics** | No bounded `run_checks` operation existed, so ChatGPT either had to invoke separate unrestricted commands or could not distinguish a test failing from a command failing. | Add four **fixed, reviewed** local synthetic/mock suites. Normalize stdout **and exit status** together: `TEST_VERIFIED` for matching pass, `TEST_FAILED` for reported failures, `TEST_UNAVAILABLE` for corrupted output/spawn/timeout/disagreement, and `BLOCKED` for unknown suite/parameters. Never interpret a successful process launch as a successful test. |
| **Medium / authorization language** | Treating *any* repository test as `AUTO_SAFE` is unsafe, because running even a checked-in JavaScript test executes code with local user permissions. | Classify `code_test` as `TASK_AUTHORIZATION_REQUIRED`; an explicit user instruction to run checks is task authorization, not a sandbox or a standing blanket permission. Tests remain **hardcoded to Maple's own repository**; do not generalize to arbitrary project scripts. |

## Failed baseline during this implementation

The first rewrite of the porcelain-v2 parser incorrectly assumed that `--branch` headers were newline-delimited under `-z`. New **synthetic tests passed 17/17**, but the live Maple repository test **failed 4/5**, and `repo_status` correctly returned `BLOCKED/unexpected_git_metadata`. A sanitized structural diagnostic (not pathnames) showed Git on this PC separated **headers with NUL**, too. Fixed the parser to handle NUL records, then reran the live test: **5/5 PASS**, entrypoint `READONLY_OK`. This is why real-runtime acceptance was required before claiming a speed improvement.

## Implementation scope

- `scripts/maple-git-status.cjs`: pure, bounded v2/NUL parser, no shell or OS access.
- `scripts/maple-fixed-checks.cjs`: explicit allowlist and receipt classifier for `GIT_PARSER`, `SESSION_CORE`, `BROWSER_READER`, `WINAPP_READER`. Only exact reviewed `test-maple-*.cjs` files in fixed Maple `scripts` directory; no caller-selected script, argument, cwd, origin, app or path. Max 7s, stdout cap 8 KiB, `shell:false`; no UI interaction.
- `scripts/maple-safe-entry.cjs`: one Git read and new `run_checks` route/operation. Retains all prior `act` denials and development-only `trustedGrant:false`/`generalActEnabled:false`.
- `scripts/test-maple-git-status.cjs`: 17 synthetic cases, including rename/newline/Unicode path handling without disclosure, detached and unborn Git, SHA-256, malformed headers.
- `scripts/test-maple-git-live.cjs`: actual fixed-repo read-only metadata acceptance, output includes **no filenames**.
- `scripts/test-maple-git-fixture.cjs`: **real disposable local Git repository** with uncommitted/unborn status, one indexed rename, one Unicode untracked filename, a dotted branch and an independent HEAD read. The exact owned temporary directory is removed; never touches the user's repository.
- `scripts/test-maple-fixed-checks.cjs`: 17 synthetic receipt acceptance/rejection cases; failed tests and runner failures are distinct; forged evidence, unexpected suite, output overflow, exit/status mismatch denied.
- `scripts/test-maple-safe-entry.cjs`: expanded from prior **38** to **43** real CLI assertions, including task classification, unknown suite, fake approval/shell and the fixed `SESSION_CORE` suite.

**Residual risk:** these are user-writable repository test scripts launched by the current Windows user, not an independently sandboxed runner. Do not auto-run arbitrary project `npm test`, `npm install` or user-provided scripts; and do not claim local tests are host-authorized. R2/P4 real-app `act` **still DENY ALL**. Failure-name output is bounded and constrained to simple static test labels, with no Git filenames/credentials returned.

## Results

**After change**, ten equivalent Maple `repo_status` wrapper calls: `341,204,201,198,211,202,220,215,208,216` ms, **0 failures**. Nearest-rank p50 **208 ms**, p95 **341 ms**. Relative to earlier 8-call baseline this is approximately **59% lower observed median** and **48% lower observed p95** on this laptop, but samples are small and not paired under controlled load. The tool-host/chat network overhead is not included; do not claim general user-task performance improved by these percentages.

| Check | Outcome | Evidence level |
|---|---|---|
| Git v2 parser | **17/17 PASS** | synthetic, no OS action |
| Git fixed-repo integration | **5/5 PASS** | actual read-only local Git |
| Disposable real Git rename/unborn integration | **7/7 PASS; fixture cleaned** | isolated temporary repo with actual local Git commands |
| Subprocess receipt normalizer | **17/17 PASS** | synthetic fault outcomes |
| Maple dev entry CLI | **43/43 PASS** | real Node + fixed Git/PowerShell reads |
| `run_checks` `GIT_PARSER` | **17/17 TEST_VERIFIED** | synthetic test called via real entrypoint |
| `run_checks` `SESSION_CORE` | **39/39 TEST_VERIFIED** | synthetic |
| `run_checks` `BROWSER_READER` | **16/16 TEST_VERIFIED** | mocked Playwright objects |
| `run_checks` `WINAPP_READER` | **20/20 TEST_VERIFIED** | synthetic identity only |
| JavaScript syntax | Seven new/modified scripts parse | static |
| App-side effects | **0 requested/authorized** | read-only testing, not a Windows sandbox |

## Reproduce (PowerShell)

```powershell
cd E:\Projects\SemanticDesktopBridge
'{"version":1,"operation":"repo_status"}' | node .\scripts\maple-safe-entry.cjs
'{"version":1,"operation":"route","task":"code_test"}' | node .\scripts\maple-safe-entry.cjs
'{"version":1,"operation":"run_checks","suite":"SESSION_CORE"}' | node .\scripts\maple-safe-entry.cjs
node .\scripts\test-maple-git-live.cjs
node .\scripts\test-maple-git-fixture.cjs
node .\scripts\test-maple-fixed-checks.cjs
node .\scripts\test-maple-safe-entry.cjs
```

**Next:** preserve the restricted fixed suite interface and measure *complete* ChatGPT → Desktop Commander → Maple task latency against direct Desktop Commander; expand to **other projects only after reviewing each project's actual test scripts and consequences**. Follow up on provider/client overhead, orphan child-process behavior for heavier tests and stale documentation separately if observed; don't add an always-on worker without a measured need.
