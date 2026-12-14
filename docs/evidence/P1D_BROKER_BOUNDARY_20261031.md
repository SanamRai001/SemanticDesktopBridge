# P1D — Execution-broker boundary: design decision and offline evidence

**Date:** 2026-10-31\
**Base:** `feat/m1b-semantic-identity-20261030` at `fb99c89`, existing uncommitted work preserved\
**Scope:** offline state-model and architecture contract, **NOT a running broker, trusted approval system or Windows action executor**.

## Design verdict

A standalone elevated Windows service is **not justified** for the first reversible fixture action. The immediate reliability problems are **scope, ambiguity, approval UX and postcondition correctness**, not administrative privilege. A service running in Session 0 also cannot be treated as an ordinary interactive UIAutomation driver in the user's desktop session. Build and verify a restricted interactive worker first; only introduce a separate broker/security principal if the threat model requires enforcement against the model or malicious same-account code.

Important architectural contradiction: Maple policies apply only to calls made through Maple. **Desktop Commander Remote independently exposes broad PowerShell/file access.** Therefore no Maple-only in-process grant or local dialog can impose a security boundary around what ChatGPT can do via other Desktop Commander functions. User presence and actual consent are not proven by a click on a same-account modal.

### Three options

| Option | Protection | Practical fit |
|---|---|---|
| A. Same-account, foreground-scoped CLI + visible checkpoints | Reduces accidental wrong-target actions; **not tamper-resistant** against same-account automation | **P2 disposable fixture pilot only**, explicit owner approval |
| B. Constrained ChatGPT-facing tool surface + local interactive capability worker | Makes the computer-use action path narrower, supports per-task capabilities and receipts; still review exact trust grants and avoid leaving an unrestricted side channel | **Recommended product direction** once fixture action is demonstrated |
| C. Distinct-principal broker/Windows service + trusted user verification (potentially Windows Hello) and tightly ACL'd IPC | Stronger boundary, but brings session/worker architecture, installation, identity, compatibility and support complexity | **Defer** until proven needed, after owner approves installations/permissions |

Official references for future research: [Windows named-pipe security and ACLs](https://learn.microsoft.com/en-us/windows/win32/ipc/named-pipe-security-and-access-rights), [Windows desktop user-consent verification](https://learn.microsoft.com/en-us/uwp/api/windows.security.credentials.ui.userconsentverifier), [UIPI/UI Automation privilege boundaries](https://learn.microsoft.com/en-us/windows/security/threat-protection/security-policy-settings/user-account-control-allow-uiaccess-applications-to-prompt-for-elevation-without-using-the-secure-desktop). **None were installed or tested.** A named-pipe ACL restricting other Windows accounts does not differentiate trusted vs malicious clients under the *same* account; Windows Hello does not automatically bind an authenticated person to an action unless the broker itself handles the outcome securely.

## P1D code

- `tests/broker-state-model.ps1`: **test-only**, in-memory, deterministic state machine. It is **not imported by `scripts/maple-cli.ps1`**, has no WinApp/OS input verbs, no IPC endpoint and cannot issue any executable capability. Every response explicitly includes `authorization=SIMULATED_ONLY`, `execution=NONE`, `capabilityIssued=false`.
- `scripts/test-maple-broker-model.ps1`: deterministic tests with a fake UTC clock and synthetic action scopes (task ID, plan ID, HWND, PID, process-start ticks, role/selector fingerprint, action, expected outcome, snapshot and deadline).

### Lifecycle (simulation only)

```text
REGISTER -> PENDING_TEST_REVIEW
           -> REVIEWED_TEST_ONLY   (explicit synthetic test signal)
           -> RESERVED_TEST_ONLY   (single, in-process atomic claim)
           -> SIMULATED_VERIFIED | SIMULATED_FAILED | UNKNOWN_TEST_ONLY
PENDING/REVIEWED -- Cancel/Stop --> CANCELLED_TEST_ONLY
RESERVED         -- Cancel/Stop --> UNKNOWN_TEST_ONLY (do not assume undo)
EXPIRED/UNKNOWN/CANCELLED/terminal -- reattempt --> BLOCKED
```

The model checks a SHA-256 fingerprint over a canonicalized collection of plan scope fields; this is **tamper detection inside an honest test model only**, NOT a MAC, signature, protection against a model controlling its own process, or evidence that a human consented. Simulated review is never interchangeable with P1C `REVIEW_NOTED`.

## Observed verification

**Three independent runs of `powershell.exe -NoProfile -NonInteractive -File .\scripts\test-maple-broker-model.ps1`: each 50/50 PASS, exit 0.**

Covered: duplicate plan IDs; exact PID/HWND/start, snapshot, task, action/outcome, selector fingerprint binding; expiry at registration/transition; wrong action/role; fake model grant/approval; invalid P1C review origin; one-time reservation/replay denial; cancel before reservation; uncertain cancel after reservation; terminal outcome/replay; stop of pending/reviewed/reserved actions; invalid model/scope; and four concurrent reserves in separate **in-process runspaces**, exactly one simulated success and three replay rejections. No application, desktop or user document was inspected by this suite.

**Limitations:** in-memory state can be modified by same-account code, is lost on restart and is not durable/recoverable; no cross-process concurrency, OS user presence, IPC/ACL, Windows service, hardware-backed authentication, live target verification, process-tree stop, actual input, or real postcondition was tested. `SIMULATED_VERIFIED` is a test state, not completion of a Windows task.

## Acceptance gates before P2

1. Review and approve **one reversible action on a disposable fixture** with a specified expected state. Do not infer approval from "next" or successful tests alone.
2. Choose and document the target threat model: owner-assisted accidental-error reduction vs enforcement against misbehaving/malicious ChatGPT tool calls. The latter requires removing/restricting unrestricted alternative tool paths.
3. Re-inspect foreground exact PID/HWND/start and unique control after any consent modal returns, verify enabled/action pattern, deny if ambiguous/stale, and stop on owner takeover/unknown dialog.
4. Reserve action idempotency **before** the side effect, then record `UNKNOWN` on timeout/disconnect instead of repeating it blindly. A real ledger needs persistence and restart recovery, not this mock.
5. Verify the actual UI postcondition; an Invoke return code, click receipt or screenshot alone is not success. Test 20 controlled trials with zero wrong-target input and explicit negative cases.
6. Obtain explicit permission before installing any additional software/service or executing a real UI operation.

**P1D result:** test-only broker state contract and architecture review complete; **trusted broker, live grants and P2 execution remain HOLD**. Canonical progress is [PROJECT_STATE](../PROJECT_STATE.md).
