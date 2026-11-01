# Maple — Four-phase permission-boundary demonstration (A → D)

**Date:** 2026-11-01
**Base Git branch/HEAD:** `feat/m1b-semantic-identity-20261030` / `c79654afb0cebacdb41eb6ae5aea0552ba59407f`.
**Scope:** test-only integration demonstration under an owned OS temporary directory; **not an installed broker, an independently trusted human approval, an action-capable Maple release, a Photoshop/CapCut integration, or a Windows security sandbox**.

## Commands

```powershell
cd E:\Projects\SemanticDesktopBridge
node --check .\scripts\demo-maple-boundary-phases.cjs

# Without fixture permission: expected BLOCKED and exit 1; creates no test directory
node .\scripts\demo-maple-boundary-phases.cjs

# Explicitly scoped temporary demo: starts its own offscreen WPF checkbox.
node .\scripts\demo-maple-boundary-phases.cjs --permit-disposable-demos
```

**Source files:**
- `scripts/demo-maple-boundary-phases.cjs` — fixture-only typed request validator, SQLite database, fresh-process journal transitions, WPF fixture orchestration, editable vector duplicate demo, negative checks and cleanup.
- `tests/fixtures/maple-boundary-demo-checkbox.ps1` — offscreen, nonactivating, not-in-taskbar **owned WPF checkbox**, fixed title/AutomationId, exact PID/HWND/start checks for read-only UIA, and a self-applied fixed “Checked” request from an owned local test file. Does not expose a general-purpose UIA Set/Click operation.

## Phase A — Restrict the proposed action vocabulary

**Demo:** two typed synthetic operations: `fixture.checkbox.set` and `fixture.vector.recolor`, each with fixed target and expected state. Nine negative/positive boundaries reject arbitrary shell capability, unrecognized click capability, fake model approval, wrong window, unwanted command argument, wrong expected state and a misleading HTML parameter.

**Result:** 10/10 checks. This validates an *honest caller's filter* only. It does **not** prevent ChatGPT from using unrestricted Desktop Commander commands in another tool path. No signed user permission or constrained host plugin has been installed.

## Phase B — Persist unknown state and block replay

**Demo:** Node 24's built-in `node:sqlite` API (experimental) creates a test-only SQLite journal with `synchronous=FULL` and `BEGIN IMMEDIATE` transactions. A proposal is registered, and reserve is denied until the harness applies **SIMULATED_APPROVED**. A fresh child process atomically reserves. A second process cannot reserve again; after simulated interruption, another fresh child marks the entry **UNKNOWN** and denies replay or false verification. All files are in the exact owned temp directory and removed.

**Result:** 10/10 checks. SQLite persistence across worker processes is real, but this test does NOT demonstrate power-loss consistency, malicious same-user modification resistance, authenticated consent or safe exactly-once Windows side effects. The `--worker` subcommand and in-process simulated approval are expressly **not a production permission issuer**.

## Phase C — Owned Windows fixture + independent UIA postcondition

**Initial design failure (important):** early test attempts invoked UIA `TogglePattern.Toggle()` on the owned offscreen WPF checkbox after a reserved test request. The Set probe returned Checked, **but the fixture window became foreground**, causing the independently scoped read-only UIA postcondition probe to fail with `fixture_is_foreground`. Those runs failed and are NOT included in acceptance. The apparent semantic-control automation changed focus; do not generalize UIA patterns as safe from focus effects.

**Corrected safe design:** the demo creates its own offscreen WPF process and checks exact HWND, PID and start time. A separate UIA observer first confirms Unchecked, refuses wrong HWND, and rejects the now-disabled direct Set mode. The SQLite reservation occurs before the test's fixed request file is written. Only the owned fixture watches its fixed `request.checked` file and updates its own WPF checkbox property on its dispatcher. An independent new UIA process sees Checked; the journal records VERIFIED and denies replay. This is **internal fixture dispatch, not generic UIA input into other applications**.

**Result:** 14/14 checks in each accepted run. No general Desktop Commander or Maple `act` capability was enabled. The final approach avoids direct UIA mutation and never intentionally activates the owned fixture. This does not prove user-focus safety for future real UIA actions.

## Phase D — Editable creative duplicate without Photoshop/CapCut

**Demo:** create a disposable, editable `original.svg` with a single neutral-colored vector element. After a synthetic journal reservation, copy to `duplicate.svg` using exclusive creation and replace exactly one expected fill attribute. Independent file re-reads confirm the **original SHA-256 is unchanged**, the duplicate has the expected new color, its content remains editable SVG and its SHA-256 differs. Verification is recorded and replay is denied. Both files are then cleaned up.

**Result:** 9/9 checks. This is a **format-agnostic workflow proof**, not a Photoshop PSD/UXP edit, CapCut timeline, independent Photoshop/CapCut verification or a media quality assessment. No user photo/video was accessed.

## Measured outcomes

| Gate | Full run 1 | Full run 2 | Full run 3 |
|---|---:|---:|---:|
| A — validator | 10/10 | 10/10 | 10/10 |
| B — SQLite replay | 10/10 | 10/10 | 10/10 |
| C — WPF fixture | 14/14 | 14/14 | 14/14 |
| D — vector duplicate | 9/9 | 9/9 | 9/9 |
| Owned cleanup | 1/1 | 1/1 | 1/1 |
| **Total** | **44/44 PASS** | **44/44 PASS** | **44/44 PASS** |

- **Exit:** 0 each accepted full run; expected permission-denial baseline: `BLOCKED/explicit_demo_permission_required`, exit 1, zero fixture creation.
- **Temp hygiene:** 0 remaining `maple-boundary-demo-*` test directories after accepted runs. The test creates a separate owned PowerShell/WPF fixture process and terminates only that child. The user-app filesystem, real creative projects, environment variables, Windows security features and Git were not modified by test execution.
- **Fresh regressions:** P1B 28/28 PASS; P1D 50/50 PASS; original SDB M1A 8/8 PASS; `maple-cli.ps1 -Operation act` remained `BLOCKED/action_execution_disabled`, `execution=NONE`.
- **P4 release gate:** remains **PARTIAL / real-app HOLD**. The demonstration does not fix the unrestricted Desktop Commander bypass, trusted approval or live Windows negative-case gates.

## Architecture criticisms and required next decisions

1. The validator is inside a test process that ChatGPT can also bypass with broad tools. **Do not present it as a trustworthy policy boundary**. Before real-app access, expose a host-enforced restricted tool surface and remove unrestricted same-agent alternatives.
2. Simulated approval is caller-controlled; SQLite action states can be changed by the same Windows user. **No independent owner verification exists**. Future broker requires its own trust domain, authenticated action-bound approval and durable integrity checks. A named-pipe ACL under the same user is insufficient by itself.
3. `node:sqlite` is currently experimental in Node 24; a production SQLite implementation requires lifecycle, upgrade/recovery and version guarantees. Do not reuse this toy schema or treat a SQLite file as tamper-evident.
4. WPF internal dispatch is safe as an owned fixture but is **not an arbitrary UIA execution adapter**. The earlier focus-stealing result is an explicit reason to demand a dedicated Windows test environment before introducing live generic UI input.
5. The creative SVG proof shows **duplicate-first, explicit postcondition, immutable original, no replay**, not Photoshop/CapCut compatibility. Real app/version, a disposable owner-owned test asset and independent supported API proof require separate consent.

**No commit/push/merge/deploy, additional package installation, new service, OS configuration change, arbitrary desktop actions, Photoshop access or CapCut project mutation was authorized or performed during this demo.**

Canonical project state: [PROJECT_STATE](../PROJECT_STATE.md).
