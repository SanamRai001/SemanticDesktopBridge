# Maple product requirements v4 — computer-use tools inside ChatGPT

**2026-11-02 acceptance clarification:** Maple's product promise is **verified task outcomes**, not merely launching an app, returning HTTP 200, receiving a UI toast or showing a browser page. Every bounded workflow must declare a target, exact observable postcondition, side-effect classification, safe stop policy and evidence source before action. Return `VERIFIED` only after checking the intended effect; otherwise distinguish `PARTIAL`, `BLOCKED`, `FAILED`, `UNKNOWN` or `NOT_VERIFIED` without hiding uncertainty. An exercise-music request requires exact-video and playback/audio evidence, not `Start-Process` success. Playwright CLI is the preferred **candidate**, with SDK verification and no personal Firefox attachment; [browser phased plan](BROWSER_ADAPTER_DECISION_AND_PLAN_20261102.md). This is a **new requirement and plan**, not an implemented universal task engine.

**CURRENT PRODUCT, 2026-10-31:** This supersedes the historical v3 independent dual-device app below. The user talks to **ordinary ChatGPT Web** (and supported Voice once verified); ChatGPT uses the **already-connected Desktop Commander Remote** to call bounded local Maple CLI tools on Windows. **No required independent Maple chat UI, OpenAI API, Codex, server or subscription.** The current SDB implementation is read-only, not an action-capable product.

**User jobs and acceptance:**
- Inspect a chosen Windows application's exposed UI tree through small privacy-limited JSON; know when it is incomplete or stale.
- Find a unique named control and inspect its supported actions without treating window/node IDs as durable authority.
- Approve and execute **one reversible** operation with exact app/window/task scope; verify the expected resulting UI state; stop on unexpected changes.
- Later operate an isolated browser test page using DOM/accessibility and app-supported scripting before visual click fallback.
- For Photoshop prefer official scripting on duplicate documents, CapCut only a read-only feasibility study until a proven safe route; no general "control anything" promise.
- Maintain only a small compatibility catalog, ephemeral UI snapshots and redacted action receipts; no whole-desktop/whole-project history by default.

**Non-goals until proven:** separate chatbot/voice app, API-powered reasoning, remote browser-injection, universal Firefox current-tab attachment, privileged/elevated UI control, keylogging, invisible unattended desktop actions, Android MVP, arbitrary shell through Maple, generic screen coordinate agents, proprietary app-file mutation.

**Critical product limitations:** ChatGPT's tool availability and Voice capability vary by session/account; Desktop Commander is independently more powerful than Maple's policy boundary. `VERIFIED` means a directly checked postcondition, not that a command was accepted. Read-only/proposed features must remain visibly distinguishable from implemented capabilities.

---

# Historical proposal: Maple product requirements v3 — independent two-device assistant (superseded)



**Reconciled:** 2026-10-31 | **Status:** owner product direction; implementation not begun. Historical SDB-only PRD was superseded as a product target, not evidence. See [PROJECT_STATE](PROJECT_STATE.md).

## Product promise

One assistant, one Maple UI per device (Android and Windows), with natural text and push-to-talk. A request can target *this device* or *my other paired device*. Users do not open ChatGPT or manually manage multiple helper tools for every task. Native OS capabilities are preferred; platform-specific automation may extend only proven tasks. Short bounded execution by default; longer agent loops need explicitly approved limits and stoppability.

The primary user is the owner, on a personally sideloaded Android app and a Windows 11 PC. Publishing as open source is a future option. Google Play distribution, multiple users, payments, always-listening microphone, and universal third-party app control are not initial requirements.

## P1/P2 must-have journeys

| Request and direction | Expected action | Evidence / non-goal |
|---|---|---|
| Android -> Android: 'Open Maps/Instagram/TikTok' | Launch an explicitly chosen installed app with permitted intent | Foreground/package if observable; otherwise report OS HANDOFF rather than guaranteed working app internals |
| Android -> Android: 'Find Mom and prepare a call' | User-approved contact picker/limited permission, disambiguate if needed, open ACTION_DIAL | Dialer populated; **do not place call automatically** or claim connected |
| Android -> Windows: 'Check laptop RAM usage' | Authorized typed `windows.system.memory.read`, minimized machine data | Source, measurement time and accurate units, not an arbitrary model-written shell |
| Windows -> Android: 'Open an app on phone' | Permissioned Android native action when foreground; otherwise prompt via notification | Explicit user tap when required by OS; do not promise remote background UI takeover |
| Android/Windows -> same device: approved system action | Native typed OS tool first | Confirm result; stop if target is unavailable |
| Android -> Windows: 'Play music' | Later media adapter using supported browser/media controls | Verify playing state where observable; uncertain autoplay/feed selection must be UNKNOWN |

## User experience and lifecycle

- Entry: app icon, shortcut/Quick Settings where supported; type or press mic in visible activity. No default wake word or unattended microphone.
- Home: device selector with a sensible 'this device' default, concise transcript, current task, clear stop/cancel, last receipts. No separate ChatGPT screen.
- Approval: show action, actual target device, sensitive parameters, effects, expiry and approval choice; local confirmation for consequential action.
- Status: pending/needs approval/running/verifying/verified/handoff/blocked/unknown etc. Never use success label for merely dispatched tasks.
- Offline: Android native actions work without Windows; cross-device actions fail promptly or expire (no automatic surprise execution when device returns).
- Recoverability: restart/reconnect asks target about task ID, shows prior outcome, does not blindly repeat uncertain side effects.
- Installation: primary sideload. Windows helper may run in background with user opt-in; UI must show stopped/disconnected status, and allow disable/uninstall. App version negotiation and rollback required before release.

## Quality and safety invariants

1. Every capability is typed, versioned, target-scoped, OS-permission-aware, granted to a particular registered device and revocable.
2. Sensitive contacts, messages, calls, payment, credential and deletion operations need explicit consent; no generic shell tool exposed to model.
3. Postconditions from target device are authoritative; model guesses and HTTP 200 are not verification.
4. Structured UI observations are fresh and narrow; protect user content and reject stale/ambiguous targets. SDB's `nX` is snapshot-local, not a target guarantee.
5. Encrypted transport + separate device enrollment; optional same-Google-account sign-in is neither channel nor grant.
6. User can stop task progression; executor records bounded and redacted audit information.
7. No application claims unsupported Android UI, lockscreen/UAC bypass, reliable wake word, or independent ChatGPT web-session API.
8. Cross-network functionality requires an actual separate mobile-data test; same-WiFi success is not adequate proof.

## Out of scope until capability-specific evaluation

Unrestricted Android AccessibilityService agent, Shizuku/ADB/root requirement, arbitrary shell execution, universally correct Windows GUI clicks, self-hosted relay, cloud always-on agent, multi-user account service, Play Store release, automatic calling or sending, purchase/payment authorization.

## Success measurement

First demonstrate **both** Android-local launch/dialer and Android->Windows status on authenticated Wi-Fi; next Windows->Android and remote mobile-data. Capture end-to-end latency, false-success incidents (target zero), permission denials, retries, human interactions, transport disconnect outcomes and inference/tool usage. Explicitly classify unknown/unsupported instead of inflating success rates.

## Source docs

[ARCHITECTURE](ARCHITECTURE.md) | [ROADMAP](ROADMAP.md) | [DELIVERY_PLAN](DELIVERY_PLAN.md) | [SECURITY](SECURITY.md) | [DECISIONS](DECISIONS.md) | [PROJECT_STATE](PROJECT_STATE.md).
