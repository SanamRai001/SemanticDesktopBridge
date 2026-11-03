# Maple architecture v4 — ChatGPT Web computer-use capability layer

**2026-11-02 browser-controller decision (design, not release):** Prefer **already available Playwright CLI** for bounded cross-call agent-browser observations, retaining the **Playwright SDK** for deterministic owned-browser tests, exact page-object binding and independent postconditions. Both remain behind Maple's exact-session/target checks; the current `maple-managed-browser-reader.cjs` is read-only and no general CLI action adapter has been released. **Ten explicit owned-loopback CLI sessions passed 280/280 fixture checks**, with one independently observed server effect each, tab focus/index-reuse refusal and scoped cleanup; this is not a protected action host, immutable CDP binding or browser-restart proof. [B2.1 evidence](evidence/MAPLE_B21_SERIAL_SESSION_RELIABILITY_20261102.md). **Do not install a second browser, agent-browser, new MCP server or Chromium fork** without an evidence-based gap. Separate *task lifecycle*, *action acceptance*, *outcome evidence* and *side-effect certainty*; browser navigation alone does not mean playback or task completion. R2/P4 independent host/tool isolation **still fails on this Desktop Commander connection**, and general `act` remains DENY ALL. [Current browser adapter decision and phased gates](BROWSER_ADAPTER_DECISION_AND_PLAN_20261102.md) · [Canonical state](PROJECT_STATE.md).

**Active direction (2026-10-31):** User-approved Windows-first Maple. This section supersedes the historical v3 dual-device/API plan below. SDB's Windows read-only observer is preserved; Maple has a read-only scoped CLI and fixture-only Windows UIA and managed-browser test harnesses. **General desktop/browser action adapters, trusted grant issuer, app scripting and visual fallback are NOT IMPLEMENTED.** [PROJECT_STATE](PROJECT_STATE.md) is the only status source.

## Product boundary and deployment

ChatGPT **ordinary Web or supported Voice** owns conversation, interpretation, and the choice to call tools. Desktop Commander Remote is the *already-working* bridge from this chat to the Windows machine. Maple is a local, bounded computer-use CLI called by Desktop Commander's terminal/process tools. Maple is **not** a new chatbot, model host, OpenAI API client, Codex agent, web-browser session injection hack, persistent remote listener, or cloud service. ChatGPT is not guaranteed to autonomously run while no active supported conversation exists.

```text
User -> ChatGPT Web/Voice -> existing Desktop Commander Remote
     -> Maple local CLI (inspect/find/act/verify/stop)
     -> local policy (app/window/task/operation scope, approval, deadline)
     -> chosen adapter -> Windows app or managed browser
     -> adapter-specific postcondition check -> concise redacted JSON receipt
```

Desktop Commander already offers broad file/terminal/process access outside Maple. **Maple policies constrain Maple operations only**; do not present them as a security sandbox around the independent Desktop Commander tool. **R2/P4 design review (2026-11-01):** [explicit two-lane architecture, host restriction gates, operation state machine, and high-risk negative tests](R2_P4_TRUST_BOUNDARY_DESIGN.md). The current ChatGPT connection exposes 29 broad Desktop Commander methods; its official security documentation calls directory/command restrictions *guardrails, not an isolation sandbox*. Therefore current host isolation **fails**, and any narrower configuration is unverified. General `act` remains DENY ALL; a protected owner broker and separately constrained host would have to be demonstrated before claiming stronger action permissions. Keep low-risk, explicitly requested direct Desktop Commander operations separate and honestly labeled.

## Minimal local components

| Component | Responsibility | Initial implementation |
|---|---|---|
| CLI facade | Versioned command/JSON envelope; bounded read-only output and deadline | **P1 `scripts/maple-cli.ps1` `inspect/find` IMPLEMENTED on pinned WinApp v0.7.1**; no input or grant backend |
| SDB UIA observer | Scoped, privacy-minimized foreground UIA snapshot | **Existing** `scripts/observe-ui.ps1` (M1-B partial; no input) |
| Native Windows adapter | Exact-window find, typed Invoke/Toggle/Value actions | **WinApp CLI v0.7.1 portable installation verified; P0B read-only WPF/WinForms comparison complete.** No Maple action adapter yet; see [P0B results](evidence/P0B_WINAPP_COMPARISON_20261031.md). |
| Browser adapter | Managed isolated Playwright browser, locators, accessibility/DOM | **P3 synthetic local form proof VERIFIED (20/20; 400/400 checks)**; still NO generalized browser adapter or existing Firefox-tab access. [Evidence](evidence/P3_ISOLATED_BROWSER_20261031.md) |
| App-specific adapter | Document/layer APIs (e.g., Photoshop UXP) where available | Research only, future; CapCut desktop scripting NOT established |
| Visual fallback | Consented region image, scale/transform checks, cautious action | Future only after demonstrated structured-API gap |
| Local policy/receipt | Scope, approval, precondition, revalidation, stop, evidence | Design gate before first input; bounded minimal task journal later |

The adapter selection order is **native/app-supported API > trusted browser DOM > UIA pattern > explicitly authorized coordinates/vision**. Do not silently downgrade to a riskier adapter if the first choice fails. No generic unrestricted shell action enters Maple's proposed capability schema.

## Five external operations (logical design, not implemented)

1. `inspect`: target named foreground window/app, apply node/time/depth/byte/privacy limits, return `snapshotId`, observedAt, identity, source, coverage/truncation and bounded nodes. Existing SDB provides an early *read-only* subset.
2. `find`: search a **fresh snapshot** for a role/label/parent-context selector, return ambiguity and stable *descriptive* selectors when possible. A matched `nX` is snapshot-local, NOT a durable target or permission.
3. `act`: only after exact task/window grant, unique fresh target, precondition, side-effect classification, approval where required and single-adapter selection. Never authorize via page/UI text.
4. `verify`: observe the actual expected state using an appropriate source, distinguish `VERIFIED` from `HANDOFF`/`UNKNOWN`. Process exit 0, UIA invoke success, HTTP 200 and screenshots alone do not prove user goal completion.
5. `stop`: stop new steps, release any local input ownership and report in-flight uncertainty. No guarantee an already-completed external effect can be undone.

CLI shape and exact schema remain design proposals; implement one command at a time. Output avoids secrets, whole trees and arbitrary screenshots by default. A screenshot path in JSON is not a viewable image for ChatGPT unless the bridge separately transfers that actual image.

## Reusable session contract (additive read-only prototype, 2026-11-01)

The [cross-application session milestone](SESSION_CAPABILITY_LAYER.md) replaces a one-off music controller. `scripts/maple-session-core.cjs` is a **pure, contract-only** session resolver for synthetic Playwright-managed browser tabs, Windows UIA process/window identities and Windows GSMTC media identities. Exact provider/schema, fresh observation (at most 5 seconds), optional browser-origin binding and unique match are required. Ambiguous/stale/malformed/missing sessions fail closed. It never launches apps, uses a tab title/foreground HWND as a browser ID, grants actions or persists sessions. The existing `maple-safe-entry.cjs` advertises these as `contractOnly:true`, `liveDiscovery:false`, `actions:false`. The first `maple-managed-browser-reader.cjs` adapter reads only a caller-owned Playwright Browser and has passed mocked browser-object tests; it has **not** been integrated into an actual Chromium runtime. Other real adapters and protected host separation remain future work; the existing `media_status` count cannot supply a stable GSMTC identity.

## Identity and state model

Maintain (a) small persistent adapter capability/version notes; (b) ephemeral per-snapshot `snapshotId`, target process ID + HWND + process start time, foreground, timestamp, adapter, scope and truncation; (c) minimal task grant, cancellation and redacted receipt record. **Never cache UI targets as action authority.** Always re-identify before mutation. No cross-application live state database, automatic UI event streaming or complex delta reconciliation in P0–P3.

Browsers: isolated Playwright-managed Firefox/Chromium profiles are practical; standard Playwright does not attach directly to an arbitrary existing Firefox tab. Chrome/Edge may use documented extension attach with explicit permissions; Firefox existing-tab DOM may require a separate opted-in WebExtension. Native UIA can inspect Firefox chrome/exposed controls, not guarantee DOM semantics.

Windows: UIA supports incomplete/virtualized providers; UI controls may be ambiguous, stale, inaccessible or moving. Pixel coordinates additionally depend on DPI, zoom, scroll, monitor transform, focus and overlays. Protected/elevated desktops cannot be bypassed. ChatGPT's Voice/plugin availability and user approvals must be separately tested, not inferred from text-mode tool success.

## P3 pinned browser tooling and P4 negative tests (2026-10-31)

Approved official portable `rg/fd/jq` binaries live in versioned user-local directories; the per-session helper does not alter global PATH. Maple's P3 browser test now uses a locked private Playwright `1.64.1` dev dependency under `tools/browser`, preserving its isolated test-only origin. [Install provenance](evidence/TOOLCHAIN_INSTALL_20261031.md). The P4 fixture exercises 10 browser failure conditions and uncertain post-submit outcomes, but **does not yet complete the native Windows/transport resilience gates**. [P4 partial evidence](evidence/P4_RESILIENCE_PROGRESS_20261031.md).

## P1D broker boundary (reference model only, 2026-10-31)

The only implementation here is a **test-only state model** in `tests/broker-state-model.ps1` and its test runner. It is **not imported into the production Maple CLI**; the current `act` command still denies all execution. The model covers exact action binding, single-use reservation, expiry, stop/cancel and UNKNOWN-on-uncertain-effect with an in-process mutex. There is no durable ledger, local grant issuer, Windows service, IPC endpoint, real verifier or input dispatcher. [P1D findings](evidence/P1D_BROKER_BOUNDARY_20261031.md).

**Recommended migration path:** (1) prove one reversible fixture action with independently revalidated foreground UI under separate permission; (2) make ChatGPT's action-facing tool surface capability-limited rather than leaving unrestricted Desktop Commander as an equivalent action path; (3) investigate an independent broker identity/Windows Hello consent only if stronger threat resistance is required. A Session-0 service is not an automatic GUI automation solution, and a named-pipe DACL does not distinguish trusted from malicious same-account clients.

## Release principle

**P0B result:** SDB and Microsoft WinApp CLI were compared read-only on the same disposable WPF/WinForms windows for five successful inspections per adapter/fixture. WinApp returned meaningful WinForms Button elements that SDB missed and was faster in this small unequal-coverage sample, but its JSON was larger and must be filtered before ChatGPT sees it. [Measured evidence](evidence/P0B_WINAPP_COMPARISON_20261031.md). No tool was authorized for real input. Any initial GUI mutation remains gated by a new P1 non-mutating grant/dry-run phase, exact target, separate owner approval and postcondition. Browser and creative-app workflows remain conditional. See [DELIVERY_PLAN](DELIVERY_PLAN.md), [ROADMAP](ROADMAP.md), [SECURITY](SECURITY.md) and [RELEASE_GATES](RELEASE_GATES.md).

---

# Historical proposal: Maple architecture v3 — dual-device independent assistant (superseded)



**Updated:** 2026-10-31 | **Status:** product direction approved by owner; architecture and transport choices are proposals, NOT implemented.
**Repository:** `SanamRai001/SemanticDesktopBridge`. **Current implementation:** SDB's Windows read-only observer; see [PROJECT_STATE](PROJECT_STATE.md) and [PROTOCOL](PROTOCOL.md). Historical Windows-first design is superseded as a *product plan*, not deleted as engineering evidence.

## Objective and hard boundary

Maple is a personal-first, sideload-first, open-source-first assistant. One visible Maple UI on Windows and Android; typed or push-to-talk requests can target the originating device or the paired other device. The user should not need to open ChatGPT or operate multiple services manually each session. Model reasoning should use a supported API when necessary, never attempt to programmatically control a consumer ChatGPT session. No always-listening wake word or universal phone/desktop control in MVP.

"One app" is a UX/deployment promise, not necessarily one OS process: the Windows UI/tray and a managed existing local MCP/remote agent may coexist. Their startup, health, restart, consent, update and uninstall must be handled coherently before release.

## Logical architecture (proposed)

```text
 Maple Android UI (text, mic, approvals)       Maple Windows UI (text, mic, approvals)
       | Android local executor                        | Windows local executor
       +----------------------+-----------------------+
                              |
                  Typed task/enrollment contract
                   (origin, target, capability,
                   grants, idempotency, receipts)
                              |
                Origin-side intent coordinator
                deterministic first / LLM API as needed
                              |
                    Replaceable secure transport
           local same-WiFi | verified hosted MCP* | relay later
                              |
                    TARGET-SIDE policy engine
                       device key + scoped grant
                              |
      +-----------------------+------------------------+
      |                                                |
 Android: native Intents/APIs                    Windows: native OS/media APIs
 optional consented Accessibility                local Desktop Commander MCP adapter*
 optional Shizuku only later                     existing SDB read-only UIA adapter
      |                                                |
      +-------- actual postcondition verification ------+
                              |
           explicit receipt: VERIFIED / HANDOFF / BLOCKED /
                     FAILED / UNKNOWN / CANCELED
```

*The ChatGPT-connected **hosted** Desktop Commander remote tool path is verified only within the current ChatGPT product. Independently authenticating and operating its remote MCP endpoint from a standalone Maple app is **not yet verified**. The locally available MIT-licensed MCP implementation is a separate fallback, not proof of hosted usage rights.

A "single brain" does not mean a persistent central server. Each originating device can coordinate a bounded local task, and remote target devices independently enforce authorization. Protocols, permissions and results are common across devices. Cloud LLM inference may be required for complex natural language; fixed commands need not call a model.

## Execution principles

1. First choose `originDeviceId`, `targetDeviceId`, `capability`, `args`, `taskId`, `actionId`, expiration and expected postcondition. Never infer authority from a webpage, model text, Google account, filename or UI label.
2. Prefer native typed capabilities (`android.app.launch`, `android.phone.dial.prepare`, `windows.system.memory.read`, `windows.app.launch`, `windows.media.play`). No arbitrary shell string in the AI-facing schema.
3. A target device verifies device identity, local grant, approval binding, expiry, deduplication and OS availability **before** any side effect. Confirmation for calls/messages/purchases/delete and sensitive account actions; MVP prepares the dialer without placing calls.
4. UI adapters use fresh, structured, scoped observations; UIA node ID `nX` in SDB v0.2.0 is snapshot-local and is **never a durable action target**. Re-resolve semantic targets immediately before input, reject ambiguity and focus changes; Android AccessibilityService likewise provides no universally stable control ID.
5. Model-planned steps never bypass executor policy. A bounded loop may `inspect -> decide -> authorize -> act -> verify` with per-step and whole-task limits; stop on uncertainty or takeover. Long running tasks require explicit scope/time/budget approval.
6. Return exact result class and evidence type: `VERIFIED` only for observed postcondition, `HANDOFF` for opening another app/dialer, `BLOCKED`, `UNSUPPORTED`, `FAILED`, `UNKNOWN`, `CANCELED`, `EXPIRED`. "Tool returned OK" alone is not verified task success.
7. Keep raw transcripts, screenshots, contacts, browser contents and tokens out of persistent logs by default; store only redacted action receipts and short retention. Do not transmit more context to any LLM than task requires.

## Data and control flows

- **Android -> Android:** user input -> deterministic/native resolver -> Android local policy -> Intent/API -> verify/handoff -> UI. Neither Windows nor transport required.
- **Windows -> Windows:** Maple Windows UI -> local policy -> native or approved MCP adapter -> postcondition -> UI. No unnecessary remote relay.
- **Android -> Windows:** Android task proposal -> secure authenticated channel -> Windows grant/replay check -> approved native capability or restricted adapter -> Windows receipt -> Android UI. "Device online" means transport reachability, not permission.
- **Windows -> Android:** Windows task -> secure channel -> Android target-side grant -> if visible, allowed native action; if background launch restricted, notification/user tap or BLOCKED -> receipt. Never promise background UI takeover.
- **Multi-step:** plan uses a finite allowed-capability list, step limits, deadlines, user takeover, cancellation and explicit check/reconcile. An unexpectedly disconnected remote step can finish with UNKNOWN and must not be blindly retried.

## Components and current implementations

- **Implemented (SDB):** `scripts/inspect-ui.ps1`, `scripts/observe-ui.ps1`; isolated read-only worker, schema validation, short-lived foreground scope; tests/evidence under `docs/evidence`. M1-B is PARTIAL, not merged to main. See [PROTOCOL](PROTOCOL.md).
- **Observed externally:** this ChatGPT connector reaches the paired Windows Desktop Commander Remote agent. Its host service is not part of this repo.
- **Proposed:** Android app/executor, Windows Maple UI/coordinator, pairing, approved typed tools, task store, independent MCP client, API model reasoning, verified remote actions.
- **Deliberately deferred:** unlimited UI control, root/ADB/Shizuku, wake word, general shell access to model, cloud scheduler, public Play distribution, self-hosted relay without a proven need.

## Transport and LLM options — v3.1 correction (gates, not commitments)

1. **Default P1 proof:** same-WiFi authenticated Android -> Windows request through the narrow Maple target capability endpoint (e.g., a trusted RAM measurement adapter); no external relay or public listener. Use reviewed TLS/pairing libraries, QR-confirmed device identity and short-lived grants rather than inventing crypto. A Windows firewall bind and Android LAN permission policy require explicit installation-time user consent. **Android 17 (target SDK 37+)** introduces the `ACCESS_LOCAL_NETWORK` runtime permission; denied local-network access must be handled.
2. **Reuse Windows tools internally:** native OS APIs for narrow status/app operations; where a feature genuinely needs it, call the MIT-licensed local Desktop Commander MCP under a Maple-owned Windows per-user process. **Remote devices and models must never see the raw unrestricted MCP endpoint.** Restricting tool *names* in prompts or a proxy is not equivalent to an OS sandbox.
3. **Hosted Desktop Commander Remote is optional research, not the critical path.** Standalone OAuth and client scopes remain unverified. Its published terms restrict use to develop/offer substantially similar competing products; do not assume Maple violates this, but obtain vendor clarification for intended integration/redistribution before reliance, especially if Maple becomes public. Hosted access supplies Windows remote tools, not a general Windows -> Android routing layer.
4. **Cross-network P2:** separately measure secure private networking or outbound relay after a functioning P1. Choose based on UX, cost, OS reachability and the ability to enforce the same target-side policy. Never expose a public unauthenticated Windows port.
5. **Reasoning:** deterministic commands first. When natural language requires inference, use a supported model API through a protected gateway. A laptop gateway works only while reachable; Android-only cloud reasoning with laptop offline needs a separately secured credential strategy or explicit BYOK trade-off. Do not embed a shared service API key in a distributed APK or pretend ChatGPT Plus supplies API access.

## Corrections from architecture critique (2026-10-31)

- **Two first-class targets != two always-on servers.** The Android app can execute local native actions without a Windows connection. Windows can serve authorized status while logged in and awake. Windows GUI actions require an interactive user session: a Session-0 Windows service cannot be treated as an unlocked desktop executor. Prefer a visible, opt-in per-user tray worker for later UI actions.
- **Remote Android commands are asymmetric.** Android background activity/microphone limits make silent Windows -> Android app launches unreliable. P2 proves an Android-foreground receiver first; background requests must surface a user-visible notification/tap or return BLOCKED, and reliable background delivery may need a later push/relay dependency.
- **No mandatory single brain.** Intent resolution originates where the user speaks/types, with deterministic local tools and an optional model-provider boundary. Only a request's target executor owns the final permission decision and postcondition.
- **Minimal contracts beat generic agent frameworks.** One request/task ID; optional action ID for future multi-step commands; retry identity derived from those IDs. Capability names, typed parameters, target identity, expiry and a small receipt are enough for P1. Do not add event sourcing, a distributed message bus, custom encryption protocol or a cloud database preemptively.
- **Verification is capability-specific.** OS accept/open Intent may be only HANDOFF. Windows RAM reading can verify the OS source value, units and time, not independent physical truth. UI or browser input needs a fresh target check and observed postcondition; no generic `confidence` substitutes for checks.
- **New Android platform candidates are research, not guaranteed integration.** Android 16+ experimental AppFunctions may eventually expose approved tool-like app functions, while Android Computer Control is currently framed for OEM-preloaded assistants; neither grants Maple universal third-party UI authority. Continue with native intents first.
- **Operational ownership matters.** One Maple UI can manage multiple helper processes. Record which process owns listening, startup, health, secrets, updates and shutdown; show clear offline/locked states, and ensure uninstall/revocation stops remote access. Do not silently persist a broad shell-capable service.

Relevant references: https://legal.desktopcommander.app/terms_of_service ; https://developer.android.com/privacy-and-security/local-network-permission ; https://developer.android.com/guide/components/activities/secure-bal ; https://developer.android.com/ai/appfunctions ; https://developer.android.com/ai .


## Android boundary

- Native intents/SDK first: app launch, Maps intent, dialer handoff, approved status. Contact-name resolution requires user consent and a limited picker/grant. A dialer opened is HANDOFF, **not** a connected call.
- Optional AccessibilityService: explicitly user-enabled, narrowly scoped to permitted apps/tasks, potentially missing/virtualized nodes and sensitive text; never assume it will work for all apps. Sideload-first does not waive Android permissions or OS protections. Google Play policy places additional restrictions on autonomous agents; v1 is not targeting Play.
- Optional Shizuku: ADB/wireless debugging or root setup, may require restarting after reboot; not needed for MVP.
- Background tasks and microphone require foreground-state-aware UX. Remote request may need notification/tap instead of silent app launch; push-to-talk begins from visible UI. No wake word promise.

## Threat and release boundaries

Google login may identify a person, but does not pair devices, carry messages, or authorize capabilities. Use per-device registration keys stored in Android Keystore / Windows protected storage, encrypted authenticated transport, scoped grants, action/approval expiry, replay rejection, revocation and device-local emergency disable. Compromise of one target agent is a serious local trust-boundary failure: isolate capabilities rather than rely on a process name or model prompt. See [SECURITY](SECURITY.md).

Release depends on same-device Android launch/dialer, Windows non-sensitive RAM read, secure Android->Windows action, Windows->Android permitted action, honest verification and failure tests. Cross-network proof is a **separate gate** tested on mobile data and a different laptop network, not inferred from same-WiFi success.

## Provenance and links

- Internal: [SDB v0.2.0 protocol](PROTOCOL.md), [DECISIONS](DECISIONS.md), [ROADMAP](ROADMAP.md), [DELIVERY_PLAN](DELIVERY_PLAN.md), [PROJECT_STATE](PROJECT_STATE.md).
- Vendor: https://github.com/wonderwhy-er/DesktopCommanderMCP (MIT local MCP); https://github.com/desktop-commander/remote-desktop-commander (hosted proprietary docs); https://desktopcommander.app/pricing/ (variable plan); https://developer.android.com/guide/components/intents-common; https://developer.android.com/reference/android/accessibilityservice/AccessibilityService; https://support.google.com/googleplay/android-developer/answer/10964491; https://help.openai.com/en/articles/9039756-managing-billing-for-chatgpt-and-the-api-platform.

---

## Open-source reuse gate — 2026-10-31 (v3.2 candidate)

This register is **dependency research, not evidence of installed or tested Maple integrations**. Check upstream releases, artifact coordinates, transitive dependencies, licenses and security advisories again before pinning a version. Reuse behind typed boundaries; no speculative forks.

| Component | Reuse decision | License / evidence | Integration and fallback |
|---|---|---|---|
| Existing SDB `scripts/observe-ui.ps1` and `inspect-ui.ps1` | KEEP as read-only Windows UI adapter, M1-B unfinished | Our repository; documented M1-A/M1-B tests | NOT a GUI input executor; no new UI automation in P1 |
| Android OS Intent / Android Keystore / Android SpeechRecognizer | USE native SDK first | Android platform API (not standalone third-party library) | Launch/dialer, protected keys, device-supported push-to-talk; unavailable features fall back to text |
| Jetpack Compose; `android/nowinandroid` sample | USE Compose; STUDY example patterns | Google Android sample Apache-2.0; no copying whole app | One native Kotlin Android app; limit initial architecture to one app module and simple action adapters |
| `Kotlin/kotlinx.serialization` | USE for Kotlin request/receipt validation | Apache-2.0; maintained project | Explicit schema tests against TypeScript fixtures; reject unknown mandatory capability versions |
| OkHttp (`square/okhttp` codebase) | CANDIDATE for client HTTP/TLS | Apache-2.0; maintained | Validate exact Maven artifact and pin version; use certificate/public-key binding at pairing; no custom cryptographic protocol |
| `colinhacks/zod` | USE server-side schema validation | MIT; current 4.x project | Parse unknown payloads before dispatch; always validate grants independently |
| Node.js `os` + `https` built-ins | USE for P1 status reader and minimal private endpoint | Node.js core; built-in APIs | `totalmem/freemem` reported with raw bytes and explicit meaning; no model-authored shell command for RAM |
| `modelcontextprotocol/typescript-sdk` | CONDITIONAL for later local MCP adapter | MIT; v2 stable implements 2026-07-28 spec | Only if tool integration justified; check negotiated version and exact tool invocation against upstream |
| `wonderwhy-er/DesktopCommanderMCP` | INTEGRATE locally only for a measured Windows tool gap | MIT; security docs state command blocklists are NOT a sandbox | Never give model/phone raw MCP endpoint; keep SDB Windows observer and native reads first |
| `mobile-dev-inc/Maestro` | USE for Android E2E tests after app runs | Apache-2.0; actively maintained test framework | Not a production UI automation executor |
| `alphacep/vosk-api` | EVALUATE later if system speech unavailable | Apache-2.0 API; verify **individual model licenses** | SpeechRecognizer/text for MVP; offline model sizes and hardware costs must be benchmarked |
| `droidrun/mobilerun` | STUDY only | Main framework MIT; active releases | Standard setup uses ADB + Android Portal; not directly an embedded self-contained assistant |
| `droidrun/mobilerun-portal` | DO NOT COPY into P1/P3 | Android Portal moved to **AGPL-3.0** since v0.7.18; check attribution/source obligations before any incorporation | May study architecture separately; app-controlled AccessibilityService must be independently justified |
| Tailscale clients / `tsnet` | DEFER as optional cross-network proof | BSD-3-Clause clients/Go library, hosted identity/control service separate | Avoid embedding Go VPN/extra app by default; compare to simpler outbound connection only when P2 arrives |
| Shizuku / visual agent / generic agent framework | DEFER | License varies; privilege/maintenance burden | No root/ADB/Shizuku/Accessibility dependency for native-action MVP |

### Deliberate rejections and maintenance rule

- No copy of an existing Android agent's code simply because it demonstrates tap/scroll; licenses and its ADB/Accessibility lifecycle may not match Maple.
- No full fork of Desktop Commander, Mobilerun Portal, Tailscale, Android Now in Android, or an agent platform before a measured gap and redistribution review.
- No MCP SDK dependency merely for Maple's own phone/PC protocol: simple versioned typed JSON over an authenticated private channel is enough. MCP matters **only at a tool-adapter boundary**.
- No dependency lock-in to hosted Remote Desktop Commander: third-party client access, applicable terms and capability security remain a separate optional gate.
- P1 must have a reviewed, pin-able package/license manifest and lightweight automated contract/security tests. Before open-source distribution preserve MIT notices, Apache license/NOTICE items, and review copyleft dependencies independently.

Upstream evidence: https://github.com/wonderwhy-er/DesktopCommanderMCP ; https://github.com/modelcontextprotocol/typescript-sdk ; https://ts.sdk.modelcontextprotocol.io/v2/ ; https://github.com/Kotlin/kotlinx.serialization ; https://github.com/colinhacks/zod ; https://github.com/square/okhttp ; https://github.com/android/nowinandroid ; https://github.com/mobile-dev-inc/maestro ; https://github.com/alphacep/vosk-api ; https://github.com/droidrun/mobilerun ; https://github.com/droidrun/mobilerun-portal/blob/main/LICENSE ; https://github.com/tailscale/tailscale-android ; https://developer.android.com/reference/android/speech/SpeechRecognizer .
