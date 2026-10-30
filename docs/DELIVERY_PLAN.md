# SDB delivery plan v2 — accepted architecture

**Effective:** 2026-10-30 | **Status:** ACTIVE canonical plan (replaces the original M0–M8 delivery plan at commit `7037f11`)
**Scope:** regular ChatGPT Web → connected Desktop Commander → local Windows executor.
**Repository:** private `SanamRai001/SemanticDesktopBridge`; Windows checkout `E:\Projects\SemanticDesktopBridge`.

## 1. The user outcome, not the framework

In a normal ChatGPT Web conversation, the owner can request a desktop task. SDB obtains an **explicitly scoped** Windows/DOM/native observation, returns compact structured state, receives an **approved typed plan**, and runs safe predictable steps locally. It verifies actual outcomes, pauses when the user takes control, and escalates ambiguity rather than guessing. A screenshot is a last-resort, consented observation, not the default after every click.

**Primary differentiator:** lower model/tool round-trip friction **without worse task success, privacy, or safety**. JSON compression alone is not a product.

**Limits:** ChatGPT Web is not a background API available to local code. A deterministic local task may continue to its predefined stopping point, but an unforeseen decision requires a new assistant interaction. Full unattended autonomy and guaranteed control of every application are explicitly excluded from V1.

## 2. Architectural choice — reuse first

```text
User -> regular ChatGPT Web [intent, reasoning, approval request]
                 |
                 v
          Desktop Commander [existing transport]
                 |
                 v
      SDB local CLI / JSON protocol [no public listener]
                 |
      +----------+--------------------+
      |                               |
   Policy gate                    Task coordinator
   task grants                    bounded steps and timeouts
   app/origin scope                fresh target resolution
   local consent                  pre/postconditions
   stop/takeover                  verified result envelope
      |                               |
      +-------------------------------+
                 |
          Capability adapters
    Windows-MCP integration (if benchmark wins)
    Native Windows UIA (only useful gaps)
    Browser DOM adapter (isolated origin)
    Allowlisted file/process adapters
    Consent-scoped visual fallback (best effort)
```

SDB should be the **safety, protocol and verified-workflow layer** over proven automation libraries, not a replacement implementation of the entire desktop automation stack. Do not assume a local MCP tool is directly accessible to ChatGPT Web without Desktop Commander or another supported connector.

**Trust model:** UI labels, filenames, website text, app logs and screenshots are untrusted *observations*, not commands. SDB authorizes only its own entrypoints. It cannot claim to secure separate Desktop Commander shell permissions. Actions never accept a general free-form shell command field.

## 3. The release definition

- **Proof gate:** one harmless end-to-end desktop action from **this normal ChatGPT Web** conversation, performed through the existing transport with a scoped authorization and verified postcondition, no screenshot.
- **MVP at M4:** at least two deterministic multi-step workflows through the same bridge in supported disposable apps, with local verification, interruption, stale-target rejection, bounded time and fewer round trips than step-by-step baseline.
- **V1 at M8:** robust documented support for **native Windows UI + one isolated browser workflow + the connected ChatGPT transport**, plus opt-in supported file/native and visual fallback cases if they pass separate readiness gates. These extensions are *best-effort adapters*, not a universal application guarantee.
- **Later, not V1:** additional LLM inference runtime, multi-device network service, autonomous scheduling, browser account management, broad third-party editing skills, payments or privilege elevation.

Don't call a plan complete because the last checkbox is coded: evidence, security gates and usability are part of the release.

## 4. Verified baseline, not projected capability

At `57440ac`, the repo has a read-only PowerShell Windows UIA Control View inspector and smoke test. Real desktop smoke evidence reported 40 nodes, ~5.1 KB JSON, no screenshots and no textbox values. It does **not** implement clicking, action authorization, a process timeout, a native browser adapter, crash recovery, or task execution. The first release is therefore a *prototype observer*, not a computer-use agent.

## 5. Updated phases and hard gates

### M0 — Initial repository and read-only probe [DONE]

Deliverables: private personal GitHub repo, working checkout on E:, basic docs, short-lived parent-linked node IDs, bounded PowerShell UIA read-only snapshot, smoke test.

Verified evidence: root commit `1affa28`; smoke-test pass. Continue to M0.5; do not rewrite working code preemptively.

### M0.5 — Reuse + vertical feasibility [COMPLETE — LIMITED EVIDENCE]

**Recorded outcome:** `NATIVE_GAP` for narrow foreground observation; Windows-MCP remains a potential later input/DOM adapter. [Measured SDB baseline](evidence/M05_BASELINE.md), [upstream comparison](evidence/M05_UPSTREAM_COMPARISON.md) and [explicit decision](evidence/M05_DECISION.md). Upstream snapshot did not achieve equivalent scope, so general speed superiority is **not** claimed. All planned UI input remains gated by M2/M3.

**Objective:** prove there is a useful gap before building an automation engine.

Implementation/research tasks:
1. Choose disposable test windows and three canonical tasks: (A) harmless native window inspection and click; (B) 3–5-step local workflow with one predictable branch; (C) wrong-window / surprise-dialog negative case.
2. Inspect current Windows-MCP functionality, dependency/security restrictions, local availability, and whether we can invoke it via Desktop Commander **without pretending a new ChatGPT connector exists**.
3. Compare current SDB UIA snapshot and the upstream tool on **the same harmless windows**. Collect observed coverage, labels/actions available, bytes, latency, tool calls and failure modes. Avoid private content.
4. Evaluate wrapper vs native worker vs hybrid, including upstream license/version and security audit.
5. Draft minimal vertical demonstration protocol: `observe -> authorize -> resolve -> act once -> verify`. **Do not enable input before M2 gates**; this step specifies and simulates the flow.

**Gate:** record actual comparison and explicit decision `WRAP_UPSTREAM`, `NATIVE_GAP`, `HYBRID` or `STOP`; identify the first safe proof task. If Windows-MCP solves the task with an appropriate security wrapper, choose wrapper and delete redundant planned engine work.

### M1 — Observer reliability and capability contract [IN PROGRESS]

**Verified M1-A slice:** isolated PowerShell worker, hard deadline, structured JSON response and eight passing negative/positive cases. [Evidence](evidence/M1A_RESULTS.md). M1-B targeting/affordances and M1-C app coverage remain unimplemented; M1 is **not release-gate complete**.

**Objective:** return trustworthy **actionable** semantic state with bounded costs, before actions.

Tasks:
- Versioned success/error envelope and no false `complete` claims; structural schema validation and negative contract fixtures.
- Out-of-process UIA worker with hard wall-clock deadline and cleanup, consider MTA COM isolation/bulk cached properties where evidence supports it.
- Window/process identity, foreground/session metadata and explicit task scope; report when locked/unsupported/elevated instead of bypassing safeguards.
- Lightweight affordance/capability metadata (supported UIA patterns and alternatives) with context sufficient to disambiguate repeated controls.
- Observation privacy tiers: L0 structure, L1 permitted action labels, L2 explicit targeted content, L3 separate consent for cropped image. Redaction occurs locally.
- Measure real time, bytes, coverage and provider errors in a native Windows window, File Explorer and an Electron/browser host.

**Gate:** bounded worker timeout and errors tested, no fields/screenshots by default, meaningful action affordance capture and parent/identity invariants tested. Unsupported targets return explicit status, not guessed names.

### M2 — Policy, dry-run resolver and human control

**Objective:** prove authorization and unique targeting before clicking.

Tasks:
- Session/task grants bound to app/window/origin, allowed operation, scope and expiration; trusted local user approval for impactful work.
- Re-resolve targets immediately before execution; reject stale IDs, focus switches, duplicate names, closed/reopened windows and unsupported patterns.
- Deny by default; typed actions only. No executable general-purpose shell string from task JSON.
- Define result states: `observed`, `approved`, `attempted`, `verified`, `blocked`, `unknown`, `needs_review`.
- Build dry-run mode and simulated executor; add stop/takeover precedence and negative tests for prompt injection, replay, wrong identity and ambiguous targets.

**Gate:** dry runs change nothing, malformed/mismatched commands fail closed, and authorization cannot be inferred from text found in the app. Only then may M3 implement real input.

### M3 — Early real vertical slice [FIRST CLOSED LOOP]

**Objective:** demonstrate the *actual goal* early: ChatGPT Web → Desktop Commander → SDB → safe desktop action → verified result.

Tasks:
- Use one disposable controlled test application/window (do not act in real email, banking, repositories or unsaved user content).
- Implement minimal `Invoke/Select/Toggle/Focus` via the **chosen existing tool/adapter**; only a narrow opt-in `SetValue` test if needed.
- Attach precondition, expected postcondition, finite timeout and verified result to every action.
- Stop on surprise dialog/focus switch; distinguish uncertain execution from failure. Never automatically retry uncertain non-idempotent actions.
- Test interruption and local user takeover; avoid UAC/locked/elevated desktop actions.
- Run this exact workflow from a **normal ChatGPT Web conversation**, not just a local test script.

**Gate:** one harmless action from this chat completes with correct observed state and bounded tool calls; wrong-target and unexpected-state tests safely refuse. If not, stop and reconsider feasibility rather than adding more modules.

### M4 — Locally verified multi-step execution [MVP]

**Objective:** replace screenshot-per-click/roundtrip-per-click with a local bounded workflow.

Tasks:
- Typed step graph: observe, resolve, invoke, wait, assert, condition, stop; each step has deadline and scope.
- Task budgets: max actions, duration, repeated observations and retry limits.
- Explicit action classes: `READ`, `REVERSIBLE`, `WRITE`, `EXTERNAL`, `IRREVERSIBLE`; only approved safe classes included in MVP.
- Audit/receipts with minimal metadata, `unknown` outcome when the postcondition can't be proven, emergency cancellation and human takeover.
- Optional scoped change summaries; prioritize correct full refresh over fragile UI event delta cache.
- Compare 2+ multi-step tasks against manual snapshot/action loop and selected upstream baseline.

**Gate (MVP):** at least two repeated supported workflows from ChatGPT Web, fewer remote round trips **without reducing success**, no observed wrong targets in controlled tests, safe interruption and honest failure reporting. Unsupported apps do not prevent release if limits are explicit.

### M5 — Tested browser and native workflow adapters [V1 CORE]

**Objective:** extend proven coordinator to one browser fixture and selected safe OS operations.

Tasks:
- Browser DOM/accessibility on an isolated local test page; origin/profile/session boundaries; never expose CDP/debug endpoints publicly.
- Handle Firefox separately where applicable; do not assume Chromium debugging works in every browser.
- Optional allowlisted local-file **metadata** search and safe opening; respect real path, allowed roots, symlink/reparse protection.
- Explicit safe native launch of approved apps/URLs with argument-array process APIs, not interpolated `exec` shell strings.
- Common observation/action adapter contract with provenance, freshness, confidence and `unsupported` results.

**Gate:** isolated browser form and native workflow pass; unrelated origin/file root access denied. No broad permission over logged-in accounts.

### M6 — Targeted visual fallback [OPTIONAL CAPABILITY]

**Objective:** handle missing UIA/DOM semantics without blindly clicking.

Tasks:
- First benchmark whether visual fallback is needed for the owner's actual tasks; define no-fallback unsupported case.
- Implement only consent-scoped cropped image capture/interpretation for a disposable canvas or media-test project if the benefit is demonstrated.
- Handle coordinate scaling, DPI, multiple monitors, focus, image staleness and verified postconditions.
- Enforce same policy/identity boundaries as semantic actions.

**Gate:** demonstrated safe opt-in fallback or **documented unsupported result and defer**. No demand that every custom app works.

### M7 — Operational hardening and ownership UX

**Objective:** make supported workflows safe to operate and easy to stop/recover.

Tasks:
- Session states `AVAILABLE`, `USER_ACTIVE`, `LOCKED`, `ELEVATED_TARGET`, `DISCONNECTED`, `NEEDS_REVIEW`; refuse protected boundaries.
- Cancel/stop command, local visible takeover indicator if persistent worker exists, no stuck key/mouse, bounded background child processes.
- Tamper-aware approval logs, redaction/retention, self-diagnostics, loss-of-transport handling, no stealth autostart.
- Repeatable installation, update and uninstall on Windows; no dependency on unrelated development folders.
- Refresh security threat model and support matrix.

**Gate:** crash, loss of focus, disconnect, lock, replay, injected UI text and timeout tests all fail safe. Installation/uninstall is reversible and documented.

### M8 — Evidence-based V1 decision and release

**Objective:** verify the product actually reduces friction for defined supported tasks.

Tasks:
- Benchmarks using identical app versions/task fixtures against screenshot-per-step, existing upstream tools, and SDB where reproducible.
- Report success, wrong-target count, p50/p95 elapsed time, output bytes, number of tool/model decisions, human interventions and escalation rate.
- Publish supported/unsupported capability matrix, reproducible tests, security limitations, user guide, release notes and open-source licensing/provenance decision.
- Explicit decision `SHIP_V1`, `RESTRICT_SCOPE`, `WRAP_UPSTREAM` or `STOP`.

**Gate:** all blocking checks in [Release gates](RELEASE_GATES.md) pass. If our layer brings no meaningful verified advantage, retain a lightweight wrapper instead of reinventing all adapters.

## 6. Critical path and deferral

```text
M0 DONE
  -> M0.5 reuse/transport decision
    -> M1 trustworthy observation + action affordances
      -> M2 scope/permissions + dry-run rejection tests
        -> M3 one verified action from ChatGPT Web
          -> M4 guarded local multi-step loop = MVP
            -> M5 browser/native support
              -> M6 optional fallback (skip if disproven)
                -> M7 safety/packaging
                  -> M8 evaluation = V1
```

M0.5 is a **research/dry-run** phase. It does **not** waive M2 authorization for input. M6 may result in an explicitly documented deferral; it must not become endless unsolved "universal" support.

## 7. Decisions after each checkpoint

- **After M0.5:** choose existing-tool wrapper vs local native worker. Avoid duplicating mature automation.
- **After M2:** if unique target identity or policy can't be proven, do not introduce clicks.
- **After M3:** if we can't produce a verified result from a normal ChatGPT chat, **pivot**; don't pretend it is a usable ChatGPT desktop agent.
- **After M4:** if round trips are not lower at equal success, simplify or integrate rather than ship the extra complexity.
- **After M8:** ship only tested app capabilities, not blanket "controls all Windows".

## 8. Change procedure and evidence

Every phase uses **inspect -> minimal design -> tests -> implementation -> adversarial/negative tests -> real integration -> docs -> commit/push -> explicit gate report**. For research phases, record verified facts separately from assumptions. Keep small reversible branches, respect concurrent checkout work, never modify Orbit, and never copy Orbit's private source.

Each completed gate records: SDB commit, test fixtures, Windows/app version, task, exact command, pass/fail/blocked count, latency/bytes/tool calls where available, and links to sanitized evidence. No credential, private screenshot or raw app content may enter reports.

## 9. Documentation hierarchy

- This file is the **canonical active implementation plan**.
- [Roadmap](ROADMAP.md) is a status summary and must match milestone names.
- [Feature catalog](FEATURE_CATALOG.md) records capability scope and owners.
- [Release gates](RELEASE_GATES.md) contains mandatory exit tests.
- [Architecture](ARCHITECTURE.md), [Security](SECURITY.md) and [Protocol](PROTOCOL.md) specify boundaries and contracts.
- [Critique](ARCHITECTURE_PLAN_CRITIQUE_2026-10-30.md) retains historical analysis and rationale; it has been **accepted in principle and incorporated here**, not deleted.
- [Decisions](DECISIONS.md) records why the plan changed and future changes.
