# Maple permission model — route audit and target contract

Decision date: 2026-11-26. This is an architecture contract, not a second status file or a grant registry. Runtime evidence and delivery checkpoints belong in PROJECT_STATE.md / ROADMAP.md. No policy change is implied by this document.

## Problem and evidence

Live predecessor: w1-multi-chat-fair-20261126, manifest SHA-256 0ea0b96967fa46096c3abedb71604a34cdd70bb96c755e284400f329b36237aa. 49 exposed tools. Static pinned-release route inspection (live-permission-route-audit.test.cjs) and connector descriptors were compared to maple_rank_session and maple_command_permissions status. Rank 2 was active, eligible actions exactly source.edit and tests.run (dev-rank-dispatcher.cjs:16,120,135-144). Legacy child command policy is independent: W1 command-policy.cjs (pin dc67beddca4327721c5d1ff3a17f6d405b3df566d90ed3d8be9757aa5a9d668b) auto-approves only fixed Node/Git version commands, allows exact source-pinned tests in two old roots to be remembered (20 minutes/8 uses), otherwise requests exact approval. Generic durable job starts have a separate exact-launch gate (durable-job-command.cjs:130), generic cooperative jobs have exact one-use consent. Reviewed services are not configured on the live host. General file-read grant is explicit content-pinned exact windows, not directory-wide Rank 1 (child/task-read-grants.cjs:94-135). Browser, desktop and media use separate scope/consent paths. Rank 2 status alone does not prove operational authority.

## Rank contract

- R1 OBSERVE: bounded non-sensitive reads, discovery, status, verification; automatic inside owner-enabled approved scopes; new private content disclosure requires explicit scoped consent. Never treat read-only as non-sensitive.
- R2 DEVELOP: scoped reversible local development writes, validated test/build execution, local asset creation, reviewed tool invocations, proposed scoped staging. One reusable locally approved development grant. Not permission for arbitrary interpreters, unreviewed installs, system changes, publishing, protected branches or production.
- R3 OPERATE: selected-window focus, reviewed app launch, approved input workflows, owned process lifecycle, bounded browser sessions. One reusable owner-approved operational scope, not every application, website or external consequence.
- R4 CRITICAL / UNCLASSIFIED: exact explicit decision only for destructive/irreversible, external publication/payment, security/elevation/credentials, production, unknown scripts and arbitrary effects. Unsupported operations remain blocked. Separate explicit user authorization for git commit/push/merge; local approval does not override conversation-level authorization.

Ranks identify capability classes; resource/target/scope are separate constraints. A lower numerical rank does not automatically grant all private data reads. Reuse existing broker, trusted target validation and scoped continuation; no caller-controlled approved flag, no keyword-only shell classification, no inferred requester identity. Existing transport is gateway-wide, not per chat/user attested. Grants are process-local, revoke/expiry and change of approved scope block future dispatch. Existing jobs are not silently stopped. Distinguish Maple approval, connector confirmation and Windows/application prompts; connector UI observations cannot be inferred from local logs.

## Live inventory (all 49 tool names; grouped aliases)

Names below omit the maple_ prefix. This is a classification inventory, not a proof that each route has been invoked or its full sub-action implementation verified. "Target" is the proposed authorization class, not current behavior. Where runtime route details have not been tested, preserve existing restrictions and verify before changing them.

| Tools | Current authorization path | Target |
|---|---|---|
| status, repo_status, windows_diagnostic, media_status, foreground_app_status, window_inspect, playwright_preflight, read_project_file | Fixed limited observation; foreground/app and registered-path limitations remain | R1 |
| dev_repos, dev_git, dev_search, dev_read_file; project_git, project_search, project_read_file | Validated checkout identity, scoped safe reads | R1 |
| dev_replace_text, dev_create_file; project_replace_text, project_create_file | Rank dispatcher source.edit, CAS/create-only and path preflight | R2 |
| dev_check, project_check | Rank dispatcher tests.run; typed validated check | R2 |
| dev_git_stage, project_git_stage | Legacy write grant, exact path/branch/HEAD; not in live R2 dispatcher | R2 explicit stage intent, review actual legacy route before integration |
| dev_git_commit, project_git_commit | Separate exact COMMIT consent | Exact publication-sensitive boundary; preserve explicit authorization |
| dev_git_push_review, project_git_push_review | Separate exact PUSH consent, review/* non-force | R4 exact external publication |
| dev_edit_test_once | Legacy exact edit-and-test task | Prefer existing R2 edit then typed check; preserve one-shot contract |
| rank_session, command_permissions | status / revoke_all; never creates authority | R1 status, owner-controlled revocation |
| host_command | preview no execution; run fixed auto diagnostic, exact source-pinned reuse, or fresh approval | R1 preview/fixed reads, R2 reviewed dev execution, R3 reviewed operations, R4 opaque |
| host_output | read bounded owned run; discard exact output handle | R1 scoped read, explicitly requested owned-output cleanup; no arbitrary file deletion |
| host_read_file | exact read or task grant | R1 bounded approved non-sensitive read scope; private exact disclosure |
| task_read_grant | preview/status/revoke; start exact 4-read plan with content pins | R1 scope lifecycle; reuse only approved target/content |
| host_job | start_dev / start_dev_batch R2; generic start exact/repeat recipe, cooperative exact one-use; list/status/output/cancel/recover see below | R2 typed checks, R3 reviewed finite operation, R4 unclassified; owned control handles |
| managed_process | start exact/repeat; start_reviewed configured recipe + R3 broker; list/list_reviewed/status/output/stop/recover see below | R3 scoped owned lifecycle, R1 observation, R4 unknown launch |
| owned_process | Fixed disposable preview start/status/stop | R3 scoped fixture lifecycle; R1 status |
| demo_workflow | Fixed disposable workflow; shutdown preview only | R3 fixture lifecycle, no shutdown authority |
| browser_fixture, browser_public_read, visual_fixture | Fixed synthetic or approved public read workflows; no personal profiles | R1 reviewed read/synthetic image, R3 fixture execution |
| browser | Isolated open explicit plan (public plan has scoped rank broker); existing_begin separate rank + pairing; steps within session | R3 scoped operation; R1 bounded observation/disclosure under approved session |
| desktop | select exact R1, inspect/verify selected scope; act reviewed checkbox group or exact; set_text exact R3; invoke exact R4; release | R1 observe, R3 reviewed operation, R4 uncertain critical action |
| media_review_catalog, media_review_frames, media_audio_context | Fresh exact local share approval; frames content pinned, audio transcript disclosure | R1 content-scoped disclosure; no standing blanket media access |
| dc_status, dc_submit, dc_poll | Isolated read-only sidecar status/list/info/read/poll; exact approval behavior of submit to verify | R1 approved isolated read scope |

### Sub-action boundaries

- Host jobs: list/status/output observe existing owned records; cancel only exact owned handle (including waiting ticket); recover separate local authorization to regain handle; start_dev_batch two independent admissions, no atomicity; generic start and repeat_exact remain exact with actual recipe preflight. Resource concurrency is not authorization.
- Managed processes: list/list_reviewed/status/output R1 within owned records; stop exact owned job only; recover exact owner consent, start_reviewed uses locally configured recipe group; unknown start remains exact; never global PID kill. Reviewed-service group currently unavailable.
- Browser: open public or disposable local plan; existing_begin local pairing, selected window and allowed origins. status/existing_status read; close/existing_revoke scoped cleanup. step inspect/observe/layout/expect_visible/expect_text/expect_json/discover/tabs/screenshot = scoped observation; navigate/viewport/fill/click/click_ref/fill_ref/press_ref/scroll_ref/scroll/fill_test_password/tab_open/tab_select/tab_close = scoped operation, actual plan preflight still required. Synthetic password only, method-specific local test API rules, public read-only network restrictions, no real credentials or production. Existing_step only tabs/tab_open/tab_select/tab_close within existing-session scope; cannot close pre-existing tabs.
- Desktop live: list opaque refs, select exact, inspect and verify selected scope, act reviewed checkbox transition, set_text exact expected nonsecret text, invoke exact uncertain effect, release clears scope. Staged candidate adds focus (scoped R3), press_key/click_control (exact R4), screenshot (exact R1); source-only select_operate combines selection and optional reusable focus. These additions are not live. Selected-window title changes invalidate scope; actual input and capture acceptance pending.
- Task read grant: exact bytes, path, range, expiry and use count; no arbitrary read permission. User can revoke without expanding grant.
- DC submit: list/info/read only; poll own task, status sidecar; no shell or arbitrary file access.
- Git read status/head/branches/worktrees/log/diff/staged_diff; dev_repos list/lookup/select identity only; check node_syntax/node_test/git_diff_check/npm_script, actual accepted finite typed subset node_test/npm_script. All paths and repo resolution still verified. No silent commit/push.

## Implementation priority

B2 first: route guidance and equivalence review for generic commands that duplicate existing typed checks. Prefer typed start_dev/dev_check, not repeated generic exact launches. Only normalize when executable, argv, cwd, deadline, resource and replay semantics are equivalent; do not silently change an explicitly requested exact approval into a rank grant. Existing generic path remains available. Add policy regression cases for equivalent operations, malformed/opaque commands and grant revocation. Do not build a second execution engine.

B3: expand reviewed local development command and read scopes using existing validated project/root and source preflights; inventory stage and one-shot legacy paths. Do not grant arbitrary shell based on executable name. Preserve source/CAS and explicit Git publication restrictions.

B4: combine scoped operational session entry and routine actions; prefer select_operate and existing reviewed service/public/browser scope, improve no-repeat behavior for approved recipes. Unknown shortcuts/clicks are app-specific and cannot be made universally harmless by a key or label allowlist. Private image/audio disclosure remains separate until a content-scoped review policy is validated.

B5: test real gateway decisions, expiry/revoke, pending decisions, rank reuse across chats, refusal on scope drift, critical exact decisions and connector-vs-host prompt attribution. Then one combined handover, live acceptance after the owner explicitly allows desktop disturbance. No restart, approval popup or actual desktop effects during quiet work.

## Acceptance

A representative multi-chat development workflow should edit/create, run typed checks, build, observe output and repeat within one valid approved scope without new Maple dialogs. A reviewed operational workflow should start, use and stop an owned scope without repeated approval inside that scope. New authority, critical action and private disclosure must still be explicit. Verify live grant, actual route, receipt and effect; mock tests alone are not acceptance. Record observed prompt type, route, reason and whether reuse failed. Connector and Windows prompts may still appear independently; do not claim to eliminate them.

## Interactive Windows OAuth Account-Linking Consent

When `--enable-remote-oauth` is active, remote OAuth 2.1 account linking (`/oauth/authorize`) requires explicit local owner approval via Maple's Windows Forms `TopMost` dialog (`Maple — Remote Account Linking Approval`) before any authorization code is issued.

- **Why interactive desktop access is required:** The approval dialog is a local OS-level trust boundary rendered directly on the signed-in owner's Windows desktop (`WinSta0\Default`) outside the browser and outside the remote AI client's control.
- **Why background processes cannot display the dialog:** A process launched in a non-interactive Windows session (such as a detached background runner, headless SSH session, scheduled task without interactive logon, or Windows Session 0 service) has no access to the interactive desktop station. Even when `powershell.exe` starts, the Windows Forms window cannot appear to the owner.
- **Fail-closed behavior when the owner is unavailable:** Consent requests enforce a bounded timeout (30 seconds) with `Deny` as the default action. If the dialog cannot be shown or the owner does not explicitly click Approve, the gateway fails closed (`oauth_authorize_denied` with `owner_consent_timed_out` or `owner_declined`), redirects back with `access_denied`, and never mints an authorization code or token.
- **Never bypass human consent:** Remote OAuth account linking binds an external cloud client to a local Maple client identity (`gemini-web`). Automatic approval, headless bypass flags, or accepting consent from untrusted HTTP parameters would allow silent remote account takeover and are strictly prohibited.
- **Requirement for future Windows service / tray architecture:** If Maple is later run as a background Windows service (Session 0), the service must NOT attempt to spawn UI dialogs directly or weaken consent. Instead, it must pair with a dedicated interactive user-session tray/UI broker running in the signed-in owner's desktop session that receives consent prompts over authenticated local IPC and fails closed whenever no interactive broker is connected.
