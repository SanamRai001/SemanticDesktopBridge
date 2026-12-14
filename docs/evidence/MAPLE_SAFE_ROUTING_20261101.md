# Maple automatic routing and narrow safe-entry — development milestone

**Date:** 2026-11-01
**Base Git:** `feat/m1b-semantic-identity-20261030` / `4584d94c8fdf845136aa09e5f4e1afc55d43386f`
**Files:** `scripts/maple-safe-entry.cjs`; `scripts/test-maple-safe-entry.cjs`.
**Status:** **Development allowlist verified; trusted host/broker NOT implemented.**

## Owner-requested user experience

Maple should be selected automatically when it helps with a **current user request** in a chat where the required tools are connected. The owner should not need to add "use Maple" to a request.

- **Automatic when scoped to the task:** Maple project status, relevant code/research, existing low-risk offline policy tests, bounded diagnostics of explicitly identified files/components. Avoid repeated ceremonial confirmation.
- **Task-authorized scoped fixes:** if a task specifically authorizes implementation or fixing, a reproducible low-risk problem can be corrected and regression-tested without requiring another prompt. Preserve Git state and existing behavior; report the fix and verification.
- **Always stop/review:** private foreground-app observations without a clear user request; secret/credential access; any real application mutation before release gates; installation, deletion, privileged OS changes, external side effects, Git commit/push/merge or deployment without appropriate specific approval. A standing request to use Maple is NOT standing consent for these.
- **Continuous improvement within the active task, not background self-modification:** detect → reproduce → inspect → narrowly fix → focused+regression verification → document evidence. Never expand Maple's permissions, host API or task scope autonomously.
- This does **not** schedule monitoring or run an always-on assistant.

## Executable local entry point

`maple-safe-entry.cjs` accepts **one JSON document via stdin**, no command-line arguments. It offers only:

| Operation | Allowed behavior |
|---|---|
| `capabilities` | List its own fixed verbs, without reading app data |
| `route` | Classify exact task enums; no execution and no grants |
| `repo_status` | Read the fixed Maple Git branch, HEAD and dirty count |
| `verify_policy` | Invoke only the known P1B or P1D **offline** policy tests with fixed paths/arguments; return counts, not raw stdout |

The allowlist excludes arbitrary shell, arbitrary paths and UI targets, file edits, secret reads, app actions and scheduling. Unexpected fields including `approved`, `grant`, `shell`, `script` and `path` are denied. Input is limited to 8 KiB; open stdin expires after 2.5 seconds; spawned commands use `shell:false` and fixed argument lists, deadlines and output caps. Every response has `schema:"maple.safe-entry/0.1"`, `trustedGrant:false` and `generalActEnabled:false`.

A route response is **policy guidance** for the assistant, not evidence of a real owner grant. The present broad Desktop Commander tools remain available elsewhere in the same ChatGPT session; they are NOT controlled by this script. A malicious same-user process could forge results or modify the source. This is not a sandbox or an authenticated execution boundary.

## Reproduction

```powershell
cd E:\Projects\SemanticDesktopBridge

# Bounded project metadata without asking to 'use Maple':
'{"version":1,"operation":"repo_status"}' | node .\scripts\maple-safe-entry.cjs

# Classifier only; real-app edit is still BLOCKED:
'{"version":1,"operation":"route","task":"real_app_edit"}' | node .\scripts\maple-safe-entry.cjs

# Offline validation, no user applications:
node .\scripts\test-maple-safe-entry.cjs
```

A `BLOCKED` or `BLOCKED_RELEASE_HOLD` result exits with code 1 and indicates **refusal**, not successful action.

## Actual tests and failure learning

- First suite: **30/33 PASS** because three test assertions wrongly expected process exit 0 for correctly rejected tasks. Fixed the test; no policy relaxation.
- Next suite: **33/33 PASS**. A direct call with no closed stdin then **hung**, because remote PowerShell kept its input pipe open. An exactly identified test-owned Node process was terminated after validating its PID, parent PID and command line; unrelated processes were untouched.
- Fixed input handling with a 2.5-second deadline and a new test simulating a never-closed pipe. **Final 34/34 PASS on three complete runs**, each exit 0 (the first clean run plus two independent repeats); both new JavaScript parsers PASS; no orphaned safe-entry workers.
- The code is purposefully limited to built-in Node and existing PowerShell/Git. No packages/services were installed.

## Remaining design decision before a REAL permission boundary

**A local allowlist cannot restrict an unrestricted alternative host tool.** To enforce action mode, ChatGPT's host must expose **only** a separately audited, restricted Maple MCP/plugin interface—no arbitrary Desktop Commander shell/file path for that action-capable context. For real state changes, a protected separate-principal broker and independently verified, action-bound owner consent must be designed and tested; a same-account JSON flag, click or local SQLite record cannot provide this assurance.

Next phase: host-side tool exposure design (what tools are actually installed/available), separate action-mode context, owner review of installation/permissions, then isolated Windows P4 acceptance before any live action. Preserve the current production `act` deny-all gate and [P4 release restrictions](P4_RELEASE_DISPOSITION_20261101.md).

Canonical status: [PROJECT_STATE](../PROJECT_STATE.md). No commit, push, merge or deploy was authorized by this implementation.
