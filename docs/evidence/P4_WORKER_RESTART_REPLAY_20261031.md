# Maple P4 — Owned worker crash, IPC disconnect and cross-process replay proof

**Date:** 2026-10-31\
**Base:** `feat/m1b-semantic-identity-20261030` / `fb99c89dd855a68f313af7b607231e9bd026fc55`\
**Mode:** disposable **test-only** Node child processes, no network, GUI, personal apps, credential grants or production Maple `act` changes. No installation, commit, push or deployment.

## Scope and test mechanism

- `tests/fixtures/p4-owned-restart-worker.cjs` is an isolated child process restricted to an exact, newly owned direct child of the user's OS temporary directory named `maple-p4-restart-<UUID>`. It has no network, UI or arbitrary shell command capability. All effects are **synthetic JSON files**, not Windows tasks.
- `scripts/test-maple-p4-worker-restart.cjs` creates and owns each temporary fixture directory; launches Node workers via `child_process.spawn` with `shell:false`; bounds output, time and stderr; kills **only owned child PIDs** on timeout; validates results; and cleans only its own known temp directories. An explicit `--permit-owned-worker-faults` switch is required or it refuses to start.
- Workers use exclusive `fs.openSync(...,'wx')` reservation creation, file `fsyncSync`, and then optional synthetic effect and verification markers. The real `fsync` calls improve this **fixture's file persistence**, but no parent-directory sync, filesystem crash consistency, arbitrary tamper resistance, or real production ledger is established.
- Reservation is written *before* any synthetic side effect. If a worker exits after reserve but before effect, or writes the effect and then crashes before verification, a new worker process marks the outcome `UNKNOWN_AFTER_RESTART`. It does **not retry**.
- An actual parent-child Node IPC channel is disconnected by the orchestrator after receiving a reservation or effect milestone. This is **real local process IPC loss, not real network/Desktop Commander transport disconnection**. Test-only process recovery remains fail-closed.
- Even a correctly verified synthetic operation cannot be executed again using the same reservation. A damaged/partly written reservation is `UNKNOWN_CORRUPT_RESERVATION` and also blocks replay.
- Four separate child processes attempt the same reservation concurrently: exactly one creates a synthetic effect/verified record and three receive `BLOCKED_REPLAY_OR_UNKNOWN`. This demonstrates file-level exclusive creation on this machine, **not** proof of exactly-once execution against tampering or actual UI actions.

## Verified results and test history

| Verification | Actual result |
|---|---|
| Worker and harness `node --check` | Both PASS |
| Missing explicit test permission | `BLOCKED/explicit_fixture_fault_permission_required`, exit 1; zero fixture directories |
| Wrong/unowned working directory | `UNOWNED_TEST_PATH`, denied before file writes |
| Worker exit immediately after reservation | Fresh process detects `UNKNOWN_AFTER_RESTART` and rejects replay |
| Worker exit after synthetic effect before acknowledgement | Exactly one effect file; fresh process detects `UNKNOWN_AFTER_RESTART`, replay rejected |
| Worker completes verification | Fresh process sees `VERIFIED_TEST_ONLY`, replay rejected |
| IPC disconnect after reservation | Child exits after *actual* IPC disconnect; unknown on restart; no replay |
| IPC disconnect after effect | One effect, no verification; unknown on restart; no replay |
| Owned hanging child | Bounded parent timeout/kill of only spawned worker, reservation remains unknown; replay rejected |
| Corrupted reservation | Recovery reports unknown/corrupt; replay denied |
| Four concurrent child processes | One verified synthetic effect, three blocked; a new process reads verified |
| **Acceptance** | **33/33 checks passed on 3 consecutive runs**, exit 0 each; nine owned temp fixture directories cleaned per run; zero GUI/network operations |

**Initially failed / corrected:**
1. Worker had a missing JavaScript closing brace; syntax check failed, so no results were accepted.
2. The orchestrator's first temporary-folder helper used `mkdtempSync` on a UUID prefix, appending additional characters to the synthetic ID. Worker correctly rejected it; the harness switched to an exclusive `mkdirSync` with an exact UUID.
3. The parent process initially exited without a JSON result because an unused IPC descriptor and reliance on the child `close` event left an unresolved completion promise. The harness now creates IPC **only** for disconnect tests and uses an owned child `exit` fallback with bounded stdout drain. Zero-receipt runs were **not** counted. It was then repeated with full JSON-receipt assertions.

## Reproduction (Windows, Node.js; no new packages)

```powershell
cd E:\Projects\SemanticDesktopBridge
node --check .\tests\fixtures\p4-owned-restart-worker.cjs
node --check .\scripts\test-maple-p4-worker-restart.cjs

# Expected BLOCKED; no worker/file fixture:
node .\scripts\test-maple-p4-worker-restart.cjs

# Test-only synthetic files in owned OS temp; crashes/restarts its own worker only:
node .\scripts\test-maple-p4-worker-restart.cjs --permit-owned-worker-faults
```

The final run's JSON has `status=P4_RESTART_SIMULATION_VERIFIED`, `checksPassed=33`, `checksFailed=0`, `testFoldersCleaned=true`, `uiOperations=0`, `networkOperations=0`. It should exit 0 only with a complete result and cleanup; a worker exit code alone is not proof.

## Earlier orphaned test fixtures and verified cleanup

During initial debugging, the parent orchestration process sometimes exited without executing its `finally` block because it awaited an unresolved child-process completion promise. Later tests passed, but a final OS temporary-directory scan found **30 previously orphaned synthetic fixture directories** from those earlier attempts. This was not a leftover running worker or a user application.

A separate, **read-only** inventory required each directory to have an exact `maple-p4-restart-<UUID>` name, creation within two days, no reparse-point attribute, and only allowed `reservation.json`, `effect.json`, or `verified.json` files (each at most 2 KB, no nested directories). **30/30 satisfied these independent criteria; 0 were ambiguous.** A first cleanup command had an overly combined PowerShell condition and skipped all 30, with **nothing deleted**. After decomposing the checks into explicit booleans, cleanup removed exactly **30 verified owned fixtures, 0 ambiguous folders**, and a fresh scan returned **0 remaining**, with **0 running owned workers**.

This is evidence of a **test-harness lifecycle limitation**: process exit before `finally` may leave orphaned local test files. The production plan must not rely solely on an in-process cleanup callback. Any future janitor should require strict ownership metadata and deliberate policy rather than indiscriminate temp deletion.

## Limits / remaining P4 HOLD

This adds **real process exit/kill and local IPC-disconnect evidence** to the earlier [browser negative cases](P4_RESILIENCE_PROGRESS_20261031.md) and [native non-activating target checks](P4_NATIVE_READONLY_20261031.md). It does **not** implement or verify a live trusted broker, durable production idempotency ledger, credential-backed user approval, restart recovery of real UIA/Playwright tasks, true network disconnection, Desktop Commander transport loss, power-loss crash consistency, arbitrary same-account tampering, locked Windows desktop/UAC, real takeover, monitor DPI changes or provider crashes.

**P4 remains PARTIAL.** Continue the original roadmap, not P5, until unverified release gates are either safely tested in an approved environment or explicitly scoped out with the owner. Maple's production `act` remains disabled.

Canonical progress: [PROJECT_STATE](../PROJECT_STATE.md).
