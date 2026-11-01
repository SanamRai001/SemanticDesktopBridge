# Maple: one-command project health diagnostic (bounded, direct-tool-first)

**Date:** 2026-11-01 | **Execution:** one authorized existing Desktop Commander Remote → Maple CLI operation.
**Repo:** `E:\Projects\SemanticDesktopBridge`, branch `feat/m1b-semantic-identity-20261030`, committed HEAD `4584d94c8fdf845136aa09e5f4e1afc55d43386f`; all existing dirty/untracked work preserved.
**Release:** local developer diagnostic **VERIFIED**; general Windows app `act` **DENY ALL**, R2/P4 host-isolation release **HOLD**.

## Objective and why the wrapper is justified here

The user wants Maple to make **multi-step tasks simple**, not force Maple into straightforward Git, Node or PowerShell calls. `repo_status` remains best as direct Git for many one-off questions; a developer health check requires **two Git snapshots, four reviewed fixed regression suites, accurate failure/unknown classification, and one concise privacy-minimized result**. That coordination may justify a single bounded wrapper; do not generalize it to arbitrary project scripts.

## Implementation / scope

- `scripts/maple-project-health.cjs`: **pure aggregation** of before/after sanitized Git metadata and exactly the existing fixed suite IDs from `maple-fixed-checks.cjs`. Distinct outcomes: `CHECKS_VERIFIED`, `CHECKS_FAILED`, `CHECKS_INCOMPLETE`, `SCOPE_CHANGED`. Does not execute commands.
- `scripts/maple-safe-entry.cjs`: additive, zero-argument `project_health` operation and `route(project_diagnosis)` tagged `TASK_AUTHORIZATION_REQUIRED` (repository tests are executable local code). Uses the already fixed Git porcelain-v2 reader and four existing reviewed JavaScript suites; no user-selected path, shell/command, URL, permissions, repository, test command, or script arguments. Reads Git again after the checks, and hashes **only the porcelain-v2 status text**, retaining the digest internally. Returns branch/HEAD/changed count, per-suite statuses/evidence labels and whether the **Git-status fingerprint** changed. No Git filenames, diffs, file bytes, secret data or raw test logs returned.
- `scripts/test-maple-project-health.cjs`: 21 pure contract negatives/positives for mixed test failures, unavailable results, forged/mock evidence, missing/reordered suite, changing HEAD/branch/status fingerprint and zero action authority.
- `scripts/test-maple-safe-entry.cjs`: expanded to **48/48 PASS**, including real invocation of one-command `project_health`, explicit route authorization, fake approval rejection and injected shell/path rejection.

**Important:** a stable Git-status fingerprint is **not** proof that source contents did not change: modifying an already-dirty file may leave Git porcelain-v2 status unchanged. The command verifies a bounded status *observation*, not comprehensive filesystem immutability, not that tests are sandboxed, and not a live app/browser feature acceptance. A test suite is local executable code and may have side effects. No one-use grant broker or independent host restriction exists here.

## Observed real PC results

The live fixture run returned `CHECKS_VERIFIED` on the user's current dirty Maple working tree: `GIT_PARSER 17/17`, `SESSION_CORE 39/39`, `BROWSER_READER 16/16` (mock only) and `WINAPP_READER 20/20` (synthetic only), all `TEST_VERIFIED`; before/after Git-status fingerprint equal; `generalActEnabled=false`. The health command does **not** claim all project functionality works.

**Local stopwatch comparison** (five consecutive trials each, same fixed repo, same four suites, one PowerShell/Remote call for benchmark; not independently timed network round trips):

| Trial | One `project_health` CLI invocation | Two `repo_status` + four `run_checks` CLI invocations |
|---|---:|---:|
| 1 | 1762 ms | 3140 ms |
| 2 | 1259 ms | 2924 ms |
| 3 | 1358 ms | 2465 ms |
| 4 | 1517 ms | 2743 ms |
| 5 | 1244 ms | 2151 ms |
| **Nearest-rank p50** | **1358 ms** | **2743 ms** |

There were **0 unexpected states** in the 5×(1 + 6) command execution comparison. Both routes reuse the same existing Node process-spawning work; the improvement mainly avoids restarting Maple CLI six times and returns a consolidated result. These small sequential samples are **not** a controlled proof of ChatGPT-to-Windows round-trip savings, and do not show whether a single direct bespoke PowerShell workflow might be faster. The direct-tool-first decision remains active.

## Test summary and safety

- `node scripts/test-maple-project-health.cjs` → **21/21 PASS**, pure synthetic contract.
- `node scripts/test-maple-safe-entry.cjs` → **48/48 PASS**, real fixed Node/Git/PowerShell entrypoint, exit 0.
- One real `project_health` invocation → **4/4 suites verified, no Git-status fingerprint change**, exit 0.
- One-command negative requests `approved:true`, arbitrary `root` or `command` rejected as `unexpected_fields`; unknown commands remain blocked. **No new package installed, no UAC/desktop action, no app/window inspection, no background worker.**

## Reproduction (Windows PowerShell)

```powershell
cd E:\Projects\SemanticDesktopBridge

# Owner-authorized local diagnostics only:
'{"version":1,"operation":"project_health"}' | node .\scripts\maple-safe-entry.cjs

# Does not execute; classifies a proposed task:
'{"version":1,"operation":"route","task":"project_diagnosis"}' | node .\scripts\maple-safe-entry.cjs

node .\scripts\test-maple-project-health.cjs
node .\scripts\test-maple-safe-entry.cjs
```

**Next:** apply the direct-tool-first principle to a real user-requested *developer diagnosis* on a target project after inspecting its test suite, README and Git. Do not add a generic `npm test` runner or action engine to Maple without specific need and authorization. Prefer direct Git/Node for isolated checks. For genuine recurring multi-step work, compare Maple end-to-end latency and correctness to a native shell script before adding more orchestration.
