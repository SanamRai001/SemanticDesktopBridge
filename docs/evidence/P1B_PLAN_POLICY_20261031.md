# P1B — Dry-run action planning and authorization-policy simulation

**Date:** 2026-10-31
**Repository:** `SanamRai001/SemanticDesktopBridge`
**Branch/HEAD at start:** `feat/m1b-semantic-identity-20261030` / `fb99c89dd855a68f313af7b607231e9bd026fc55`
**Mode:** P1B dry-run only. No mouse/keyboard, UIA actions, app edits, package installations, commit or push.

## Implemented and scope

- New `scripts/maple-plan-policy.ps1`: pure `Test-MaplePlanPolicy` evaluator. **Cannot issue a grant, authorize execution or mutate OS state.** Allowed proposed pairs: `Toggle/CheckBox/Checked|Unchecked`, `Select/TabItem|RadioButton/Selected`, `Invoke/Button|MenuItem/DialogOpened|ControlStateChanged`.
- Existing `scripts/maple-cli.ps1` adds `-Operation plan`, `-TaskId`, `-ActionKind` and `-ExpectedOutcome`. Plan first performs the same signed/pinned WinApp read-only scoped observation and exact PID/HWND/start recheck as `find`. Role and label are used locally to match a fresh control, but raw label is withheld from plan output; preview contains a selector SHA-256 fingerprint, **not an authorization signature**.
- A plan is returned only for one matching control in the bounded tree without node-budget truncation and with observation age at most 5000ms. Even then, `status=REVIEW_REQUIRED`, `localApproval=NOT_AVAILABLE`, `executionAllowed=false`, `execution=NONE`, with a 10-second advisory preview expiry. **Full/global UI uniqueness is not established by a partial tree**. The preview is never a durable action reference.
- All `act` operations remain disabled (including dry-run action dispatch). No input adapter, trusted approval issuer, stop signal receiver, action verifier or replay ledger has been added.
- `Test-MaplePlanPolicy` supports *simulated* negative checks of stop, user takeover, surprise dialog and replay booleans for deterministic unit testing. **There is no live monitoring of these signals yet**. These flags are *not* an authority model.
- Fake `approved` and `grant` properties supplied in a request cannot elevate any decision. This is a **dry-run property test**, not proof that a future local approval system is secure.

## Reproducible verification

```powershell
cd E:\Projects\SemanticDesktopBridge
powershell.exe -NoProfile -NonInteractive -File .\scripts\test-maple-plan-policy.ps1
powershell.exe -NoProfile -NonInteractive -File .\scripts\test-maple-cli.ps1 -FixtureKind Wpf
powershell.exe -NoProfile -NonInteractive -File .\scripts\test-maple-cli.ps1 -FixtureKind WinForms -Quick
powershell.exe -NoProfile -NonInteractive -File .\scripts\test-observe-ui.ps1
```

| Test | Observed result | Evidence type |
|---|---|---|
| P1B policy simulation | **28/28 PASS** | Pure deterministic unit tests with fixed UTC clock |
| P1B + P1 real WPF fixture | **27/27 PASS** | Disposable real Windows WPF via signed WinApp CLI |
| P1B + P1 real WinForms focused fixture | **14/14 PASS** | Disposable real Windows WinForms via signed WinApp CLI |
| Existing SDB M1-A observer regression | **8/8 PASS** | Fault/worker test suite |

Earlier P1 extended WinForms focus-sensitive suite remains NOT accepted: two prior attempts failed when the fixture lost foreground. P1B did not change that safeguard.

## Current limitations and next gate

- A plan is an **advisory request for local review**, not permission. There is no user approval UI, independently authenticated grant, expiry ledger, revocation, replay protection or execution channel.
- SHA-256 of a short UI label is *not a secret* and may be guessed; it must never be treated as an identity proof or grant. Stored/cross-session target identity is deliberately unsupported.
- Signed WinApp executable provenance and synthetic UI tests are not proof of real Photoshop/CapCut/Firebase/browser control.
- Provider stderr buffering, process-tree cleanup and real focus-race stress tests remain pending. User takeover/stop/dialog/replay results are **simulations** only.
- Next: design and independently validate a **trusted local owner approval issuer** that is not controlled by ChatGPT messages or webpage content, plus a bounded stop/verification interface, before considering any OS input. No P2 approval is implied by this milestone.

[PROJECT_STATE](../PROJECT_STATE.md) remains the only project-status source.
