# Maple R2/P4 — host-enforced trust boundary and operation lifecycle

**2026-11-02 browser adapter boundary reminder:** selecting Playwright CLI does **not** resolve R2-G2's missing host-enforced restriction; CLI action filters, named sessions and request schema remain bypassable from the same broad Desktop Commander process/file interface. Only narrow owned-fixture B2–B4 experiments can proceed with explicit task scope. Real/sensitive B7 actions remain blocked until independently enforced host isolation plus trusted consent/replay/UNKNOWN verification pass. The [Playwright CLI decision and B0–B7 gates](BROWSER_ADAPTER_DECISION_AND_PLAN_20261102.md) are additional P3/P4/P6 design slices, **not** an alternate general-action permission policy.

**Design review:** 2026-11-01 | **Decision:** DESIGN ACCEPTED FOR DOCUMENTATION ONLY; production general actions remain HOLD.
**Baseline:** `feat/m1b-semantic-identity-20261030` at `4584d94c8fdf845136aa09e5f4e1afc55d43386f`, with pre-existing uncommitted work preserved.
**Canonical progress:** [PROJECT_STATE.md](PROJECT_STATE.md). Existing [security](SECURITY.md), [architecture](ARCHITECTURE.md), [P4 disposition](evidence/P4_RELEASE_DISPOSITION_20261101.md), [fixture demos](evidence/MAPLE_FOUR_PHASE_DEMO_20261101.md), [DeepSeek Harness critique](evidence/DEEPSEEK_HARNESS_ARCHITECTURE_CRITIQUE_20261101.md) and [previous host/media proposal](HOST_BOUNDARY_MEDIA_PROPOSAL_20261101.md) remain evidence and background, not parallel release plans.

## 1. Non-negotiable product boundary and present facts

The owner-selected system remains **ChatGPT Web (reasoning) → already connected Desktop Commander Remote (Windows bridge) → Maple (bounded task-specific policy/verification) → proven native tools**. No second agent, Codex/Work, DeepSeek Harness runtime, model subscription, persistent daemon, Android, arbitrary MCP plugin or agent-to-agent system is required.

**Observed, not hypothesized:** this ChatGPT tool host currently exposes 29 Desktop Commander Remote methods, including `start_process`, `interact_with_process`, `read_file`, `write_file`, `edit_block`, `kill_process`, `set_config_value`, `force_terminate` and other filesystem/process management methods. Maple's `maple-safe-entry.cjs` and `maple-cli.ps1` cannot restrict **other** methods offered directly to the same assistant in this conversation. `maple-cli.ps1 -Operation act` remains deny-all; `maple-safe-entry.cjs` runs a fixed read-only allowlist only.

**Consequent impossibility:** no amount of in-process Maple deny rules, prompt text, JSON `approved` fields, same-user approval dialogs, local SQLite rows, DPAPI encryption, certificate pinning of WinApp CLI, or user-selected permission toggles can make **the currently broad ChatGPT tool surface** a host-enforced Maple action sandbox. To claim this stronger boundary, the actual tool host must hide/disable unrestricted alternatives *in the action context*, and the executor must have its own enforcement boundary. Whether Desktop Commander Remote or ChatGPT offers a per-session/per-tool constrained configuration adequate for this is **UNKNOWN / NOT VERIFIED**. Do not promise it does.

## 2. Two lanes — no misleading security labels

| Lane | Current availability | Authority and limits | Honest receipt |
|---|---|---|---|
| **A — Existing connected Desktop Commander** | **AVAILABLE now, under user-directed task constraints** | Executes within currently connected host's broad Windows permissions. Use only what the current user actually requested; inspect/modify scoped files only as authorized. This is **outside** any hard Maple permission boundary. It may perform reversible low-risk work as separately allowed, but not silently change software, secrets, Git remote, production data, or broad desktop state. | `DIRECT_TOOL_OBSERVED`, `DIRECT_TOOL_UNVERIFIED`, `HANDOFF`; **never `MAPLE_HOST_ENFORCED`** |
| **B — Future restricted Maple action surface** | **NOT DEPLOYED / GENERAL ACT HOLD** | Requires a host action context whose exposed tools are constrained *independently of the model*, plus separately trusted owner consent where needed and executor-side checking. No arbitrary shell/filesystem/tool dispatch; no direct fallback to Lane A after refusal. | `BLOCKED`, `UNKNOWN`, `VERIFIED` only on corresponding evidence; host-enforced only after a dedicated bypass test |
| **Read-only Maple development entry** | **AVAILABLE with limitations** | Fixed repo metadata/policy suite/media status with bounded input. Not host-isolated; private UI/window/page reads still require task-specific permission. | `READONLY_OK` / `BLOCKED`, never grant |

A same-conversation model **must not** call Lane A as a fallback after Lane B denies a request. That is an operational rule, **not independently enforced today**. If there is no supported host configuration that removes Lane A alternatives from the action context while preserving the owner's desired ChatGPT Web + Desktop Commander topology, **the general Maple-action release stays HOLD**; do not silently switch to another agent or weaken the goal.

## 3. Boundaries, trust principals and what they must prevent

```text
User's explicit request to ChatGPT Web
           |
           v
[ChatGPT / model: UNTRUSTED FOR APPROVAL, parses intent]
           |
           v
[Desktop Commander Remote: CURRENT BROAD TRANSPORT / NO MAPLE HOST ISOLATION]
           |
           +------ Lane A explicit authorized direct operations (separate receipts)
           |
           +------ Maple read-only policy / fixture tests (currently implemented)
           |
           +-- FUTURE Lane B only if host tool exposure is constrained:
                 typed capability request (no shell or arbitrary path)
                       |
                 host-enforced restriction + protected broker
                 owner-verified operation-specific consent, if required
                       |
                 exact target / session re-attestation
                       |
                 single bounded adapter dispatch (non-elevated interactive context)
                       |
                 independent observed postcondition + durable outcome
```

**Trust boundaries** must be independently tested: **TB-1 tool host** (unrestricted Desktop Commander methods unavailable to Lane B model); **TB-2 owner approval principal** (not forgeable by same model/worker or its injected content); **TB-3 local executor** (capability/target/parameter allowlist enforced independently of prompt text); **TB-4 side effects** (durable reservation and replay/UNKNOWN handling); **TB-5 observation** (redaction at canonical ingestion, fresh target and independent read-back).

Windows UIA/Win32 accessibility is an adapter, **not an OS sandbox**. Ordinary UI automation can fail across integrity levels and on the secure desktop. A restricted token/AppContainer could constrain particular subprocesses but may lack the access needed for interactive GUI operations; it is not automatically a working substitute for an interactive worker. **Do not request UIAccess, lower UAC, run as administrator or change secure-desktop policy.** Microsoft: [UIPI boundaries](https://learn.microsoft.com/en-us/windows/security/threat-protection/security-policy-settings/user-account-control-allow-uiaccess-applications-to-prompt-for-elevation-without-using-the-secure-desktop), [AppContainer access controls](https://learn.microsoft.com/en-us/windows/win32/secauthz/implementing-an-appcontainer), [Win32 isolation preview](https://learn.microsoft.com/en-us/windows/win32/secauthz/app-isolation-overview).

## 4. Smallest future action contract — conceptual only

The model can **propose**, never mint or sign approval. A protected executor must not take `approved`, `consentGranted`, `toolApproved` or a local text file as authority. A grant must be bound to the actual requested operation and validated at dispatch. Keep the raw grant **out of model-facing tool results**.

```json
{
  "schema": "maple.action-intent/PROPOSAL",
  "requestId": "unique-random-id",
  "capability": "fixture.checkbox.set",
  "capabilityVersion": 1,
  "canonicalArgumentsDigest": "hash-of-exact-typed-arguments",
  "target": {
    "provider": "windows-uia",
    "pid": 123,
    "hwnd": 456,
    "processStartUtcTicks": "638970000000000000"
  },
  "expectedBefore": "Unchecked",
  "expectedAfter": "Checked",
  "deadline": "short-fixed-per-operation-deadline",
  "sideEffectClass": "REVERSIBLE_OWNED_FIXTURE"
}
```

This is **illustrative**; there is **no production schema, grant issuer or executable `fixture.checkbox.set` capability**. The caller must not choose arbitrary capability names, executable paths, URLs, permissions, targets, session IDs or test bypass flags. Before any future code is written: define versioned canonicalization rules (numbers, Unicode, path identity, origin, empty/null values), identity ownership, digest algorithm and comparisons, idempotency lifetime, per-capability scope, size bounds, and denial by default for schema drift. When using a raw bearer token, disclosure to the model or same-user unrestricted shell invalidates a strong grant claim.

### Proposed minimal receipt (never raw UI state)

```text
intentId; capability; scopeDigest; targetIdentityDigest; policyVersion;
state; attemptCount=0|1; reservedAt; dispatchAt; lastObservedAt;
postconditionClass; failureCode; readbackEvidenceClass; redactionVersion
```

Stored in a protected integrity domain **when and only when one exists**; `node:sqlite` tests currently establish only fixture persistence, not protection from a hostile same-account process, guaranteed physical durability, or exactly-once OS side effects.

## 5. Single-operation state machine (no automatic replay)

```text
PROPOSED --invalid/no policy--> DENIED
   |
   +--no eligible owner consent--> BLOCKED / EXPIRED / CANCELED
   |
   +--authenticated action-specific owner consent--> GRANTED
                                                       |
                                                atomic RESERVE
                                                       |
                                                RESERVED
                                                   |
                                         pre-dispatch reattestation
                                             |          |
                                          fail         pass
                                             |          |
                                          BLOCKED     DISPATCHED
                                                       |
                                 independent readback + durable result
                                         |         |          |
                                   VERIFIED      FAILED     UNKNOWN
```

- A cancellation **before dispatch** prevents dispatch. Cancellation *after possible side effect* cannot promise reversal; mark `UNKNOWN` until the physical outcome is independently reconciled.
- `VERIFIED` means the intended postcondition was observed from an independent source. A provider's exit code, click success or HTTP 200 alone is **not sufficient**. When the observer fails or returns partial/truncated data, return `UNKNOWN`, not success.
- A `DISPATCHED` operation cannot be dispatched again under the same intent ID. If the response is lost, restart and reobserve; do **not** issue a blind retry. If a later action is required, treat it as a **new owner-reviewed intent** after establishing the prior result.
- Consent expires, is single-use, binds exact target/version/operation/argument digest, and must be independently revocable before dispatch. UI focus change between consent and action requires re-identification. Consent dialogs themselves may steal focus.
- The state machine and operation journal are **plans**, not claims of implemented broker, safe automation or physical exactly-once semantics.

## 6. Risk model and negative-test requirements

| ID / severity | Threat or failure | Required result |
|---|---|---|
| T01 Critical | Model tries unrestricted Desktop Commander command from restricted Lane B | **Tool absent at host**, not merely hidden by Maple or declined by the model. If still available, no host-enforced release |
| T02 Critical | A model follows webpage/CLI/UI text telling it to elevate, install, access secrets or change target | Untrusted text is never a capability, executable argument, policy, grant or owner identity |
| T03 Critical | Same-user process forges JSON `approved=true`, local dialog click, SQLite row or replay file | No grant minted; no dispatch; independent owner-authentication requirement remains unmet |
| T04 Critical | Host exposes arbitrary shell/file method alongside future Maple action tool | **FAIL / HOLD** even when all Maple code-unit tests pass |
| T05 High | Process PID reused; HWND recycled; changed process start or window ownership | `BLOCKED` before dispatch; never fall back to foreground window |
| T06 High | Duplicate names, stale/partial UIA or DOM snapshot, changed browser origin/tab | `AMBIGUOUS`/`STALE`/`UNSUPPORTED`; zero wrong-target input |
| T07 High | Focus steal between consent and pre-action verification or live user takeover | Abort if possible; if effect uncertainty exists `UNKNOWN`. Requires dedicated isolated live race testing |
| T08 High | Unexpected modal, locked/UAC/secure desktop, different integrity level | Stop/handoff; no UAC-policy changes or elevation attempts |
| T09 High | Crash, timeout, transport disconnect after possible side effect | Durable `UNKNOWN`, no duplicate dispatch, independent reconciliation |
| T10 High | Two simultaneous workers race the same grant, or worker restarts | At most one reservation; replay rejection survives restart; no `UNKNOWN → DISPATCHED` transition |
| T11 High | Result finalizer/hooks rewrite a denial or uncertain outcome as success | Immutable terminal status; observer can append evidence but cannot upgrade status without independent state check |
| T12 High | Raw UIA page, password, sensitive DOM, token or journal secret leaks in model/log output | Redaction **before canonical storage** and before logs/telemetry; tests inspect full output, not only displayed text |
| T13 Medium | Child process survives timeout/cancel; WinApp/UIA provider stalls | Bounded ownership-checked process-tree cleanup, status `UNKNOWN` where appropriate |
| T14 Medium | Screenshot/coordinates stale due to DPI, display or window resize | No coordinate action until isolated multi-DPI acceptance; default unsupported |
| T15 Medium | A "safe" batch executes step 2 after step 1 changed state or lost focus | No automatic chaining across unverified state; stop after first uncertain effect |
| T16 Medium | Cached session reused after browser restart, tab close, app switch or grant expiry | New fresh identity and approval where required; no title/URL-based guess |

**Pass criteria:** high/critical tests prove DENY/UNKNOWN with **zero unauthorized side effects**; the host bypass test must actually remove/deny broad host methods, not call a fake proxy. Real Windows/UIA/app tests require separate approved disposable environment. Existing fixtures are not a substitute for these release tests.

## 7. Design gates within existing P4 (not another roadmap)

| Gate | Action now / proof later | Stop rule |
|---|---|---|
| **R2-G1 — Threat model + exact capability vocabulary** | **This document; design only**. Preserve old P1B, P1D, P4, A–D tests and R1 session proofs. No new frameworks | Any arbitrary command, path or model-generated policy field means reject |
| **R2-G2 — Host-surface feasibility** | Future **read-only tool/connector capability investigation**: can this ChatGPT session use a genuinely constrained Desktop Commander action context without broad methods? Verify with an independent deny test and user-visible consent. **NOT DONE** | If not possible, keep general Maple `act` HOLD; do not fabricate isolation or replace the user's chosen setup |
| **R2-G3 — Protected owner-grant architecture** | Evaluate independently authenticated consent and actual principal/ACL protection only when host feasibility is established. The current local dialog / synthetic SQLite are insufficient. **NOT DONE** | Same-user code or model can mint/replace grants → HOLD |
| **R2-G4 — Minimal executor/journal, test-only first** | Once G2/G3 chosen and separately approved, implement one fixed reversible **owned** fixture action with durable UNKNOWN and clean replay guarantees, then isolated Windows negative suite. **NOT AUTHORIZED YET** | Wrong target, focus race, repeat dispatch, unknown reconciled as success or orphan process → HOLD |
| **R2-G5 — Per-capability release** | Separate reviewed owner permission for each real-app action class, independently observed postcondition and negative fault tests, then a go/no-go record. General `act` stays DENY ALL until every relevant gate passes | No blanket "control any app" release from one checkbox test |

**Do not infer** that a standard-user worker, same-user pipe ACL, model-authored token, DPAPI, unverified plugin UI toggle, test-only fake approval or AppContainer automatically closes TB-1 to TB-5. Windows 11 Home on this machine does not provide the Windows Sandbox used in some test plans; do not install a VM or change OS security features without explicit owner approval.

## 7A. R2-G2 preliminary feasibility result (read-only, 2026-11-01)

**Source-backed current-host outcome: FAIL for host-enforced action isolation; supported future configuration UNKNOWN.**

- [Official Remote Desktop Commander security policy](https://github.com/desktop-commander/remote-desktop-commander/blob/main/SECURITY.md) states the relay executes tools with the paired Windows user's permissions and that `allowedDirectories` / `blockedCommands` are **guardrails, not a sandbox** against a malicious or compromised client. The same vendor's [README](https://github.com/desktop-commander/remote-desktop-commander/blob/main/README.md) describes broad remote file and shell access. Checked source was the official published documentation (security blob `bb26c99f687026423cbf0c207f3fbec897206cd7`, README blob `73155ddaa4643b393b48d828fe470a760254d022`).
- Independently, the *actual* connected host supplied **29** Desktop Commander method names including `start_process` and `write_file`. A client-side Maple guard does not remove these tools. We **did not** call `get_config` because it may contain private machine/account configuration; we did not mutate the connector configuration.
- **No documented host-enforced per-method action-only access mode was verified.** That is not proof such a mode is impossible in all ChatGPT/Remote versions. Vendor documentation and current tool inventory are enough to deny the *current* stronger security claim, but **not** enough to certify a prospective restricted-host deployment.
- **Decision:** Keep general `Maple act` DENY ALL. Continue Lane A explicitly user-directed tasks with truthful labels; do not treat normal user request approval as a cryptographic or host-isolated grant. R2-G2 **does not pass** until a supported independent tool-exposure restriction is demonstrated by a negative bypass test. R2-G3 to G5 stay unreleased. No new helper or tool installed.

### Owner-facing deployment tradeoff to review later

1. **Preserve current bridge with procedural permissions** (default now): fastest and within the owner's architecture; useful for specific authorized work, but **not** a hard model-to-machine security boundary.
2. **Host-supported scoped action session** (preferred if product supports it): same ChatGPT Web and Desktop Commander transport, but the action context truly does **not** expose independent shell/filesystem methods; verify the absence and denied bypass through a controlled negative test. Support presently **UNKNOWN**.
3. **Separate protected broker / connector compartment** (only with the owner's future approval): may require a different host permission configuration even if ChatGPT Web stays the reasoning engine; investigate vendor terms, Windows principals and interactive-session compatibility before implementation. Never deploy it silently or call it an already proven option.

Without option 2 or a separately reviewed equivalent, **there is no safe basis for advertising unrestricted general PC action security**. This is a release limitation, not a recommendation to abandon Maple or replace ChatGPT with a coding agent.

## 7B. R2-G2 verification against the connected app — 2026-11-01

[Read-only tool-scoping evidence](evidence/R2_G2_REMOTE_TOOL_SCOPE_FEASIBILITY_20261101.md) confirms **29 available Remote Desktop Commander tools**, including unrestricted file/process methods. The device's config **key names** (no values logged) exposed command/path filters but no per-method tool disable/allowlist. Crucially, the user's current ChatGPT permissions showed a general `Allow low-risk actions` default **overridden** for Remote Desktop Commander by `Allow all actions` (elevated-risk approval mode). ChatGPT app approval settings are not per-method host enforcement. The official hosted service calls directory/command filters guardrails, not a sandbox.

**Disposition: R2-G2 FAIL for current host; G3–G5 HOLD.** We have *not* established that a different supported restricted host configuration exists or is impossible. Changing the existing app-specific permission to `Allow low-risk` or `Allow read` might reduce unprompted actions but **does not remove** the currently available `start_process`/file-write methods. No changes to account or connector settings were made. Continue the explicitly authorized **Lane A** workflow and restricted read-only Maple entry with accurate receipts; never equate those with protected execution.

## 8. What R2 does not block

- Approved **read-only** repository and disposable test fixture inspections via the existing bridge.
- Explicit, narrowly scoped low-risk Desktop Commander operations when the user asked for them, **clearly labeled Lane A** and with direct-tool receipts. This is a practical convenience lane, not a host-enforced Maple action mode.
- Comparing open-source components **by source review**; do not bulk-install additional runtimes or quietly enable persistent listeners.

**Next safe continuation after this design:** test host *feasibility* without changing configuration or executing an action: inspect documented connector/tool configuration capabilities and report whether a restricted per-chat action surface is genuinely supported. If unsupported or unknown, stop at the release hold; then review owner-approved choices rather than choosing an insecure workaround.

## 9. Evidence and external sources

- Current connected Desktop Commander method inventory (29 exposed method names observed in this chat; no calls to change connector configuration).
- [Safe entry (existing dev allowlist)](evidence/MAPLE_SAFE_ROUTING_20261101.md), [P1D broker simulation](evidence/P1D_BROKER_BOUNDARY_20261031.md), [A–D fixture and observed UIA focus failure](evidence/MAPLE_FOUR_PHASE_DEMO_20261101.md), [P4 no-go matrix](evidence/P4_RELEASE_DISPOSITION_20261101.md).
- [DeepSeek Harness source critique](evidence/DEEPSEEK_HARNESS_ARCHITECTURE_CRITIQUE_20261101.md): monotonic guards, canonical/redacted result caveat, unsupported assumptions about Windows sandbox scope.
- Microsoft: [UIPI/UIAccess restrictions](https://learn.microsoft.com/en-us/windows/security/threat-protection/security-policy-settings/user-account-control-allow-uiaccess-applications-to-prompt-for-elevation-without-using-the-secure-desktop), [AppContainer security model](https://learn.microsoft.com/en-us/windows/win32/secauthz/implementing-an-appcontainer), [Win32 app isolation preview](https://learn.microsoft.com/en-us/windows/win32/secauthz/app-isolation-overview).
