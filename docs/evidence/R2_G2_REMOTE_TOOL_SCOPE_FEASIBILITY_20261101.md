# Maple R2-G2 — remote tool surface and permission feasibility audit

**Date:** 2026-11-01
**Method:** read-only connected-tool metadata and current-device config **KEY NAMES ONLY**, current ChatGPT app permission inspection, public official Desktop Commander and OpenAI documentation. No permission or connector configuration changed; no new package, plugin, host, service or UI action.
**Repository:** `E:\Projects\SemanticDesktopBridge`; branch `feat/m1b-semantic-identity-20261030`, committed HEAD `4584d94c8fdf845136aa09e5f4e1afc55d43386f`. Existing unrelated modified/untracked state retained.
**Related design:** [R2/P4 trust boundary](../R2_P4_TRUST_BOUNDARY_DESIGN.md), [current P4 release hold](P4_RELEASE_DISPOSITION_20261101.md).

## Question / acceptance standard

Can **this ordinary ChatGPT Web context** use the **existing Remote Desktop Commander bridge** while its model-facing action context is *genuinely unable* to invoke independently broad terminal/file/process methods? An internal Maple denylist, chat instructions, app action approval prompt, `blockedCommands`, or `allowedDirectories` is **not sufficient**. Gate R2-G2 requires independent host-enforced tool visibility/denial, with a negative bypass test.

## Observed connected-tool and account controls

| Check | Read-only observation | Interpretation |
|---|---|---|
| Connected tool exposure | **29** Remote Desktop Commander callable methods available in this chat; examples include `start_process`, `interact_with_process`, `read_file`, `write_file`, `edit_block`, `set_config_value`, `kill_process`, `force_terminate` | Host has not removed broad methods from the action context, so a Maple CLI check cannot control all possible effects |
| Device configuration schema (keys inspected, **values not logged**) | Available fields include `blockedCommands`, `allowedDirectories`, `defaultShell`, `telemetryEnabled`, file read/write line limits, `featureFlags`, current client metadata; **no per-tool allowlist/denylist or capability-scope key seen** | Not proof that *no* future/cloud/administrative restriction exists; it establishes no such setting in the inspected device configuration |
| ChatGPT default plugin approval | **Allow low-risk actions** | General default is weaker than the plugin-specific override below |
| ChatGPT **Remote Desktop Commander** plugin-specific approval | **Allow all actions** (custom override) | Supported app actions can proceed without extra app-action approval prompts. **This is an elevated-risk setting**, not an OS sandbox or proof of a person physically approving a local GUI action |
| Current host-level restrictions | No narrower host-action context or negative bypass acceptance evidence found | **FAIL CURRENT HOST for strong Maple-action isolation**; alternative narrower configuration remains **NOT VERIFIED** |
| Installed runtime | Existing Desktop Commander connection and Maple read-only tooling reused; no new tools installed | User-selected topology preserved |

**Privacy:** We did not print/log the device's directory paths, machine identity, client history, system information, shell value, or telemetry values. Only schema keys and current app permission mode were examined.

## Primary documentation checked

- [Remote Desktop Commander security policy](https://github.com/desktop-commander/remote-desktop-commander/blob/main/SECURITY.md): execution has local user-account authority; allowed directories / blocked commands are **guardrails, not a security sandbox** against hostile/compromised clients.
- [Remote Desktop Commander README](https://github.com/desktop-commander/remote-desktop-commander/blob/main/README.md): hosted remote MCP relays tools to local device, with full file/shell access. The hosted service is proprietary, and the public repository contains manifests and documentation rather than an auditable implementation.
- [Local DesktopCommanderMCP documentation](https://github.com/wonderwhy-er/DesktopCommanderMCP): `allowedDirectories` limits built-in file operations but **does not constrain arbitrary terminal commands**.
- [OpenAI: Managing app permissions](https://help.openai.com/en/articles/20001495-managing-app-permissions-in-chatgpt): permissions determine whether an app asks before a supported read or write, not an independently sandboxed tool registry. `Allow all actions` reduces approval prompts and is elevated risk. Controls vary by plan/account/workspace/app.
- [OpenAI: Plugin admin controls](https://help.openai.com/en/articles/11509118-admin-controls-security-and-compliance-for-plugins-and-apps) and [enterprise plugin controls](https://learn.chatgpt.com/docs/enterprise/apps-and-connectors): managed workspaces **may** have explicit Tools/Actions or Read/Write action settings for supported apps. Not every app exposes those controls; **no equivalent method-level restriction was verified for this current personal chat/connection**.

## Criticism and corrected architectural decision

1. **Prompt hygiene ≠ capability isolation.** A model could call broad `start_process` directly even after `maple-cli.ps1 -Operation act` denies the same intended effect. A local script/JSON guard does not eliminate that path.
2. **Command blocklists and directory paths ≠ sandbox.** A generic terminal can invoke file/process APIs beyond a built-in file tool's path restrictions. Config keys do not supply per-capability host authority.
3. **Approval mode ≠ host scope.** The plugin-specific `Allow all actions` is useful for speed but raises unattended-action risk. It is separate from (and insufficient for) R2-G2 restricted tool exposure, owner identity, and local Windows privilege boundaries.
4. **A custom MCP proxy or extra agent would alter the chosen architecture and create another security boundary to maintain.** Do not deploy one silently. A genuine reduced host tool surface would need vendor-supported/ChatGPT-supported configuration and a real negative test, with owner review.
5. **Don't block all useful Maple work on an unproven product feature.** Maintain the current **Lane A**: explicit user-scoped Desktop Commander tasks with accurate direct-tool receipts. Keep Maple `act` DENY ALL; continue read-only/owned fixtures and future user-authorized low-risk tasks. Never label Lane A as host-sandboxed or internally authorized by Maple.

### Feasibility disposition

- **R2-G2 restricted host: FAIL for current connected session.** Broad method visibility is direct evidence. An alternative restricted per-chat/per-app/tool host setting is **UNKNOWN, not proven impossible**; do not invent availability.
- **Recommended immediate risk reduction (owner decision needed):** consider changing the Remote Desktop Commander app-specific permission from `Allow all actions` to `Allow low-risk actions` (less friction) or `Allow read actions` (confirmation before modifications). This does **not** hide `start_process` or certify a host sandbox; it may increase prompts. We **did not change it**. The owner prefers rapid authorized tool use, so treat this as a UX/security tradeoff, not an automatic change.
- **Required before R2-G2 PASS:** host/connector vendor confirms a supported per-method or narrowly constrained action context that remains compatible with ChatGPT Web → Desktop Commander → Maple; configure only with owner's explicit approval; test that `start_process`/file-write alternatives are absent or refused at the host level, not just by a Maple wrapper. A second independent security principal may still be needed for high-assurance owner grants and tamper-resistant records.

## Next engineering work without relaxing the hold

1. Keep **R2/P4 real-app/general `act` HOLD**. Do not add a one-size-fits-all dispatcher, credentials/consent broker, background service, browser extension, WPF user-focus takeover test or VM on the daily-driver PC.
2. Finish **bounded owner-workflow acceptance in Lane A** (for example fixed-root repository read/status/test with independent result and a concise receipt), if explicitly requested. That delivers practical value without claiming stronger sandboxing.
3. Vendor/support feasibility or a future account/workspace host-configuration review can run separately; until then, avoid repeatedly designing hypothetical brokers. If adopting a restricted tool host would change architecture or connection, review that change with the owner first.

**No bypass denial at a constrained host was run** because no constrained host was available. **No new code tests** were necessary for this read-only tool-scope inspection. Current Maple safe-entry tests from the previous milestone remain independent fixture evidence, not an R2-G2 pass.
