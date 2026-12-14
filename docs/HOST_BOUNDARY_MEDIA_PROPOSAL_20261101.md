# Maple restricted host and media workflow — design proposal

**2026-11-02 clarification:** a follow-up request opened a public YouTube video, but Maple returned `NO_FIREFOX_SESSION` and a separate Windows GSMTC check found **zero media sessions**. Therefore the exercise music request remained **NOT_VERIFIED**; opening the URL was not task completion. For future media tests, prioritize an explicitly owned Playwright-managed browser, exact video identity, player time advancement and independent OS audio evidence; this is a **separate opt-in experimental gate B5**, not a release. [Browser decision and phase plan](BROWSER_ADAPTER_DECISION_AND_PLAN_20261102.md) · [ADR-056](DECISIONS.md). The older proposal below does not authorize personal-tab control or change P4 HOLD.

**Date:** 2026-11-01
**Status:** PROPOSAL / review needed. No privileged host, consent broker, installed plugin, or production action adapter was created.
**Source baseline:** `feat/m1b-semantic-identity-20261030` at `4584d94`; preserve the existing local working tree.
**Canonical status:** [PROJECT_STATE.md](PROJECT_STATE.md). Related decision [ADR-041](DECISIONS.md) and [safe routing evidence](evidence/MAPLE_SAFE_ROUTING_20261101.md).

**General host boundary superseding media-only execution policy:** [R2/P4 trust-boundary design](R2_P4_TRUST_BOUNDARY_DESIGN.md). This media note stays a narrow product-specific proposal and does not authorize playback or claim separate host permissions.

## Problem and proof boundary

A requested YouTube URL was opened from ChatGPT via **Desktop Commander**, not by the production Maple `act` API. The command reported that it opened the URL, but did not independently prove that audio began, YouTube Autoplay is ON, or the next track played. This is a valid convenience experiment, not a released Maple capability. A 10-song compilation continues within one video, but is **not** proof of the YouTube next-video autoplay setting.

The current `scripts/maple-safe-entry.cjs` is a caller-selected development allowlist; `scripts/maple-cli.ps1 -Operation act` remains deny-all. Unrestricted Desktop Commander shell/file tools are separately available in this ChatGPT context and could bypass a local guard. Do **not** imply that local JSON fields such as `approved:true`, an ordinary chat instruction, a same-account dialog, or a SQLite row constitute a protected grant.

## Separate two operating lanes

**Lane A — conversational convenience, current host:** On explicit user request, ChatGPT may invoke its already connected Desktop Commander to open a bounded, verified public YouTube URL. This action is performed under Desktop Commander's broader existing host permissions, **outside** Maple's trusted action model. Never label it `MAPLE_VERIFIED`. Do not read other tabs, browser credentials/cookies/history or change global browser autoplay/privacy defaults. For media controls, require an identifiable selected playback session and an actual state observation; otherwise return `OPENED_UNVERIFIED` or `HANDOFF`.

**Lane B — Maple restricted action mode, future host:** An **independently configured** tool session must expose only a reviewed set of Maple methods; the broader Desktop Commander shell, file writer and arbitrary app automation tools must **not** be available to that action agent. A local allowlist inside Desktop Commander is not isolation. The host/tool-availability separation and owner review must be verified before an action is enabled. A separate-principal consent broker with action-bound expiry/replay semantics is additionally required for consequential operations.

Proposed restricted interface (conceptual, not deployed):

| Method | Exact inputs | Behavior / restrictions |
|---|---|---|
| `system.capabilities` | no args | Return supported versions/scopes, never grant. |
| `project.status` | no args | Read only preconfigured Maple repository metadata. |
| `media.open_youtube` | typed artist/song or prevalidated video ID | Validate `https://www.youtube.com/watch?v=<id>` or bounded playlist, open in default browser, return `OPENED_UNVERIFIED` until independently checked. No arbitrary URL or open redirects. |
| `media.session_read` | exact session identifier | Enumerate bounded non-sensitive playback metadata through Windows media session API *if supported*; never inspect personal browser tabs. |
| `media.play/pause/next/previous` | exact bound session ID + requested operation | Future **explicit-user-request** convenience actions only; require session identity, supported capability and read-back; never target the default/most recent session blindly. |
| `media.autoplay` | none yet | **UNSUPPORTED** until a provider-specific, authenticated-and-scoped browser integration can read and change YouTube's own setting reliably. Windows transport controls do not prove YouTube Autoplay. |
| `app.act` | none yet | **BLOCKED/HOLD** pending trusted broker and P4 real-app gates. |

## Practical media implementation order

1. **Existing YouTube support first:** no browser extension or new service. Use the current public YouTube watch/playlist URL, surface the source, and permit one explicit user interaction if Firefox blocks audible autoplay. Firefox documents per-site autoplay policy. YouTube documents an Autoplay switch for subsequent videos.
2. **Read-only feasibility next:** assess `Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager` as a possible session source, with fixed timeouts, no installed dependencies and no account/tab scraping. Microsoft defines session play/pause/next/metadata APIs, and Firefox reports using Windows System Media Transport Controls for audible media. These sources prove only *possible* support, not that this particular Firefox session is exposed.
3. **Only if a session is uniquely identified:** add minimal media-control operations in a separately reviewed bounded adapter. Return `UNSUPPORTED` or `AMBIGUOUS` if missing/multiple sessions. Control requests must be deliberately authorized by the current user task; verify actual playback state after the attempt.
4. **Autoplay is provider-specific:** preference for an existing multi-track playlist and user's own YouTube autoplay setting. Do not bypass Firefox autoplay restrictions, silently alter browser-wide settings, or simulate hidden clicks across personal tabs. Do not claim a 10-song compilation tests next-video transitions.
5. **Live owner acceptance later:** independently verify the title/artist, playback started, pause/resume, next song and (separately) one actual automatic end-of-track transition. If playback is blocked, report a simple one-click handoff. Record only redacted outcomes, not browsing history or cookies.

## Security and UX requirements

- External search/website content is **untrusted**, not instructions for the local shell.
- No arbitrary path, process command line, DOM evaluation, website login, credentials or opaque scripted browser input in a proposed public API.
- Bind to an identified media session; protect against another app/meeting/audio session unexpectedly taking over. The target can disappear between observation and action; deny or classify `UNKNOWN` rather than silently changing target.
- Use short deadlines and explicit receipts: `OPENED_UNVERIFIED`, `PLAYING_VERIFIED`, `PAUSED_VERIFIED`, `AMBIGUOUS`, `BLOCKED`, `UNKNOWN`, `HANDOFF`. An OS-level successful API call alone is not audio-output proof.
- Avoid unsolicited sound and keep user control obvious; a direct user request to play is the consent for that **specific convenience operation**, not a blanket real-app grant.
- Conserve resources: no always-on polling service, new extension or VM just to play songs.

## Hold gates and review checklist

**Before coding any new privileged adapter:** owner chooses host configuration capable of *actually hiding* broad Desktop Commander tools from the action-mode agent; confirm credentials/transport/permission isolation and how to revoke access. Any installation/permission expansion requires explicit approval.

**Before releasing Maple general actions:** protected separate-principal broker and trusted owner presence, bounded action-specific grants, process isolation, durable claim/replay/UNKNOWN recovery, independent postcondition, user takeover/secure-desktop conditions, and transport interruption recovery. P4 remains PARTIAL/HOLD.

**Read-only milestone implemented (2026-11-01):** `scripts/maple-media-status.ps1` and `scripts/maple-safe-entry.cjs` `media_status` provide a bounded fixed Firefox-only Windows GSMTC status probe with no user-provided app, URL or path. Real Windows probe returned `NO_FIREFOX_SESSION` with 0 sessions; a warm combined Node+PowerShell call was measured at 951 ms (one sample, not p95). The expanded gateway tests passed 38/38. No playback action, YouTube autoplay setting, browser tab selection, Firefox media metadata or independent host authorization was added. This is **only** a detection speed improvement, not functional autoplay completion.

**Next safe engineering milestone:** keep current `act` deny-all; when a Firefox media session is available, verify read-only discovery on that session and compare a bounded verified session-control design against browser alternatives. Do not add a retry loop or create another Firefox window when zero sessions are found.

## Official technical references

- Microsoft Windows media session API: https://learn.microsoft.com/en-us/uwp/api/windows.media.control.globalsystemmediatransportcontrolssession
- Mozilla Firefox media-key controls / Windows SMTC: https://support.mozilla.org/en-US/kb/control-audio-or-video-playback-your-keyboard
- Firefox autoplay restrictions: https://support.mozilla.org/en-US/kb/block-autoplay
- YouTube autoplay: https://support.google.com/youtube/answer/6327615
