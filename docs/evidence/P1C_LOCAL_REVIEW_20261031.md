# Maple P1C — local review prototype and negative-test evidence

**Date:** 2026-10-31\
**Repository:** `E:\Projects\SemanticDesktopBridge`, `feat/m1b-semantic-identity-20261030`, base HEAD `fb99c89`\
**Scope:** Local review and expiry only. No package installs, credentials, UI input, persistent approvals, service, commit or push.

## Implemented

- `scripts/maple-local-review.ps1`, schema `maple.review/0.1`: `Validate` (default) re-runs the scoped P1B `plan` and returns a sanitized `PREVIEW_VALIDATED` or `BLOCKED`; `Prompt` opt-in opens a bounded Windows Forms local review dialog with Cancel and "I reviewed this request".
- Review displays the Windows process name/PID and the selected control/action/expected outcome for the person at the keyboard. The foreground window must match PID/HWND/start when planned; for `Prompt`, target HWND owner and process start are also checked before and after the modal dialog. The modal review itself takes focus, so it cannot guarantee that the original app is still foreground afterward.
- Both modes always return `authorization=NOT_ISSUED`, `execution=NONE` and `reviewIsExecutionGrant=false`. Review confirmation means only that the review button was activated, **not** physical human proof and **never an execution grant**. No `act` adapter, local approval issuer, token/signature, IPC server, persisted grants or input mechanism exists.
- A valid review window expires no later than P1B's current 10-second advisory preview. This is intentionally conservative but too short for many real consent UX flows; a future design should separate reading time from fresh pre-execution revalidation.
- The P1B planning code and production SDB observer remain unchanged.

## Verification

| Suite | Observed result | Classification |
|---|---|---|
| `scripts/test-maple-local-review.ps1` (missing scope, task ID, wrong window, invalid selector/action, invalid Prompt) | **7/7 PASS** | Invalid-request rejections |
| WPF focused `-Quick` with local `Validate` | **17/17 PASS** | Disposable GUI, no action |
| WPF focused `-Quick -TestReviewPromptTimeout` | **18/18 PASS** | Disposable modal opens, auto-expires, no click |
| Full WPF regression | **30/30 PASS** | Disposable GUI |
| Focused WinForms regression | **17/17 PASS** | Disposable GUI |
| P1B offline policy | **28/28 PASS** | Pure simulation |
| SDB M1-A regression | **8/8 PASS**, no worker leftovers | Worker fault tests |

Reproduction from the repository root:

```powershell
powershell.exe -NoProfile -NonInteractive -File .\scripts\test-maple-local-review.ps1
powershell.exe -NoProfile -NonInteractive -File .\scripts\test-maple-cli.ps1 -FixtureKind Wpf
powershell.exe -NoProfile -NonInteractive -File .\scripts\test-maple-cli.ps1 -FixtureKind WinForms -Quick
powershell.exe -NoProfile -NonInteractive -File .\scripts\test-maple-cli.ps1 -FixtureKind Wpf -Quick -TestReviewPromptTimeout
powershell.exe -NoProfile -NonInteractive -File .\scripts\test-maple-plan-policy.ps1
powershell.exe -NoProfile -NonInteractive -File .\scripts\test-observe-ui.ps1
```

**NOT TESTED:** real person clicking confirmation, tamper resistance against same-account automation, user-presence authentication, durable grants/revocation/replay ledger, real UI input, Photoshop, CapCut or browser workflows. The earlier extended WinForms focus-sensitive acceptance remains a separate known failure.

## Security decision

This is an **owner-facing review UX prototype**, not an independently trusted authorization issuer. Desktop Commander and this dialog can both be operated by processes under the same Windows user account. A synthetic click could activate the button, and the result is not accepted as authority by any executor. Thus `REVIEW_NOTED` must not become `GRANTED`.

Before P2, decide on a constrained execution broker, actual user-presence/consent trust boundary where feasible, exact action binding, short-lived grants, fresh post-dialog revalidation, stop/takeover, and observed postcondition. The user requires explaining and seeking permission before **any additional installation**.

Canonical status: [PROJECT_STATE](../PROJECT_STATE.md).
