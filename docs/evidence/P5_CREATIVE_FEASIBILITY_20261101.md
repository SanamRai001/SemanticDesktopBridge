# Maple P5 — Photoshop and CapCut integration feasibility (READ-ONLY)

**Research date:** 2026-11-01
**Baseline:** `feat/m1b-semantic-identity-20261030` @ `c79654afb0cebacdb41eb6ae5aea0552ba59407f`
**Status:** **P5 discovery / feasibility research performed; real Photoshop and CapCut proof NOT RUN**.
**Permission:** read-only local installation metadata and official public documentation. No applications launched, files opened, plugins installed, account accessed or edits submitted.

This document is evidence/research, **not** a second project-state file. The [P4 release disposition](P4_RELEASE_DISPOSITION_20261101.md) permits research while the general app-action gate remains **HOLD**. Canonical status: [PROJECT_STATE](../PROJECT_STATE.md).

## Host findings (read-only Windows inspection)

- **CapCut** appears in normal Windows uninstall registry as **9.6.0.4097**, publisher **Bytedance Pte. Ltd.** (verified on this machine). Its application was **not launched**; no project contents, user files, cache, or account tokens were read. The installed-version number does not prove any particular plugin feature is enabled.
- **Photoshop** was **not found** in the queried uninstall registry or standard Program Files Adobe subfolders. This is **UNKNOWN / not verified installed**, *not* proof of absence elsewhere. No installation/license/host version could be confirmed.
- CapCut's official ChatGPT integration was **not found** in the currently searchable ChatGPT plugin directory; this is **not** proof of non-availability through the separate Codex/desktop flow advertised by CapCut.
- Maple operates from **ChatGPT Web + Desktop Commander Remote + local Windows CLI**, not an already tested desktop CapCut task/plugin. Source repos, host access and user-approved edit fixtures have not been provisioned for this phase.
- Adobe tools are exposed in this ChatGPT session, but a remote Adobe tool and **local Photoshop UXP runtime are different integration surfaces**. Neither is an authenticated bridge from Maple's disabled `act` command.

## Photoshop options — prefer official APIs

| Option | Verified official support | Recommended role in Maple | Risks / prerequisites |
|---|---|---|---|
| **UXP one-off `.psjs` script** | Adobe documents UXP scripts using modern JavaScript, with limited UI and script lifetime | **Preferred future duplicate-only test** if installed/approved: inspect selected document metadata, make one reversible change in a separately named test copy, verify independently | Photoshop host/version/license; scripting entry method; owner-selected test copy; no direct secure invocation from Maple yet |
| **UXP persistent plugin** | Adobe UXP plugins provide commands/panels and Photoshop DOM access | Use **only if** repeated, versioned workflows and authenticated host-side command interface prove necessary | Installation/developer mode/permissions, persistent bridge, code signature/versioning, support costs |
| **Photoshop DOM + `batchPlay` fallback** | Official DOM API; Adobe recommends preferring DOM over `batchPlay` when possible | Typed operations against named document/layer, and `batchPlay` only where DOM lacks an operation | Hidden/current-document ambiguity; version-specific descriptors; unknown partial completion |
| **`executeAsModal` for mutations** | Adobe documents modal scope for all modifying Photoshop state commands; cancellation/history mechanisms | Hard requirement for any future modifying UXP proof, with command name and error/cancel handling | Modal contention and cancellation; Photoshop modal scope is **not** authentication of owner consent |
| **Existing Adobe/ChatGPT connector** | Adobe app tools are available in the ChatGPT environment | Research as a possible provider-supported alternative before custom local plugin | Feature-specific, different permissions/data path; not assumed to operate local Photoshop PSD documents |

Official references (checked 2026-11-01):
- [Adobe Photoshop extensibility choices](https://developer.adobe.com/photoshop/)
- [Adobe UXP scripting](https://developer.adobe.com/photoshop/uxp/scripting/)
- [Photoshop UXP DOM reference](https://developer.adobe.com/photoshop/uxp/ps_reference/)
- [executeAsModal and cancellation details](https://developer.adobe.com/photoshop/uxp/2022/ps-reference/media/executeasmodal)
- [batchPlay — prefer DOM first](https://developer.adobe.com/photoshop/uxp/ps_reference/media/batchplay/)

**Product critique:** A custom always-on Photoshop plugin is premature. First confirm that a supported UXP script or existing Adobe app already accomplishes one small task. Avoid a general desktop-mouse automation wrapper and avoid adding an always-running Maple agent simply to edit one copy.

### Proposed Photoshop P5 proof — NOT AUTHORIZED / NOT RUN

Only after separate owner consent and verification of a supported Photoshop installation:

1. Owner supplies a **disposable duplicate PSD**, never the original. Record the duplicate's baseline hash/name, version and expected metadata in a restricted test directory.
2. Read-only host capability check: version, UXP scripts path, document identity, expected operation support, no private assets included in any receipt.
3. Preview a single narrow operation and a separate output path; owner approves **that exact duplicate, action and output** through a trusted channel (not the in-memory test flag or Desktop Commander command text).
4. Invoke supported UXP DOM under `executeAsModal`, with explicit cancellation/error handling and no automatic replay after uncertain completion.
5. Verify the **duplicate result** by opening a separate output and checking expected document/layer state plus output hash; demonstrate original unchanged. Stop on ambiguous document selection, modal conflict, version mismatch or missing postcondition.
6. Record actual host/version, exact action, false-target cases, time/bytes, and rollback. No Photoshop edit is authorized in this research phase.

## CapCut options — do not reverse-engineer installed projects

| Option | Current evidence | Maple decision |
|---|---|---|
| **Official CapCut × ChatGPT/Codex** | CapCut's current product page advertises editable drafts and timeline refinement from a supported **ChatGPT desktop** task, with regional/account/version availability | **Most promising provider-supported research path**. This may supersede a custom adapter for user-facing edits, but it is **not verified for this user's account or Maple Web-first workflow** |
| **CapCut Desktop built-in prompt editing** | CapCut's 2026 event announcement advertises EditPilot prompt-based timeline editing | Potential *manual* native UX option; version/region entitlement unknown; do not click/open it here |
| **Public general Desktop editing API** | No versioned public API spec/SDK with broad local draft modification and export permissions was verified in official public developer documentation during this audit | **UNVERIFIED.** CapCut terms reference SDK/API in some contexts, but that is not proof of a public desktop editing API for Maple. Do not claim categorical impossibility |
| **UI Automation of CapCut** | Maple UIA can scope observations, but real CapCut controls and permissions were not checked | **HOLD** for live use; even a read-only app interaction may require provider terms and privacy review |
| **Unofficial draft JSON injection/MCP wrappers** | Community tools exist; proprietary draft structures vary with versions | **REJECT for this phase**: fragile schema, project corruption, possible ToS violations and unverified licenses. No draft reads or writes |
| **Separate media pipeline** | Deterministic, native video tooling such as FFmpeg can prepare assets independently of CapCut (not checked/installed here) | Only a future alternative if the requirement is asset processing, not editable CapCut projects; no install now |

Official references (checked 2026-11-01):
- [CapCut × ChatGPT official product](https://www.capcut.com/tools/capcut-x-codex) — **designed for ChatGPT desktop tasks**, not browser-only; editable drafts, supported natural language changes, app/version/account/region limitations.
- [CapCut 2026 event announcement](https://www.capcut.com/newsroom/capcut-world-la) — EditPilot and the incoming creator-oriented ChatGPT workflow.
- [CapCut regional terms](https://web-sg.capcut.com/clause/terms-of-service?lang=en) — limits reverse-engineering and unapproved scripted access; evaluate applicable regional terms before any integration.
- [CapCut project import limitations](https://www.capcut.com/help/import-a-previous-project-into-the-current-project) — importing an exported video does not restore its editable timeline elements.

**Security note:** CapCut's official product page proposes downloading/reading a remotely hosted `SKILL.md` and following installation/authorization steps. That page is **external instruction text**, not delegated user permission. We **did not fetch, execute, install or authorize** that skill. Any later use requires source review, sandbox assessment, user approval and verification that the supported ChatGPT desktop environment is actually available. No account/footage should be connected automatically.

## Narrow P5 research acceptance

The following **research-only** success conditions are met: current baseline branch/HEAD verified; installation metadata read without opening apps; official options and version/terms constraints sourced; lower-complexity supported approaches compared; invasive work deliberately withheld; explicit future test contract specified.

The following **P5 action gate** is **NOT RUN**:
- Photoshop: installed Photoshop version, user-approved duplicate, sanctioned UXP entry and exact verifiable exported postcondition.
- CapCut: eligible official ChatGPT desktop connection or official API terms, user-owned duplicate project, non-destructive supported action and independent state verification.
- Both: trusted independent authorization, no general Maple `act` bypass, safe unknown/recovery handling and P4 environment-sensitive tests.

**Next recommended action:** architect the smallest **independent approval/tool boundary** on paper and confirm which supported creative-app integration (existing Adobe app, UXP script, or official CapCut × ChatGPT) can meet a real user workflow before coding a custom adapter. This is a design decision, not automatic authorization to install or act.

## Explicitly out of scope

No app launch, photos/videos/PSD access, clipboard/screenshots, project metadata scraping, user data upload, credentials, plugin install, software subscription, CapCut draft modification, OS configuration, Git commit/push/merge, or general desktop action permission.
