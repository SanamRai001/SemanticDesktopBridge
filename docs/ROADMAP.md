# Maple — Active Roadmap

> **Last updated:** 2026-12-30
> **Baseline:** `E:\Projects\SemanticDesktopBridge-main` (`main` · `48cc2b0`)
> **Audit Findings:** [`docs/CODEBASE_AUDIT_REPORT.md`](./CODEBASE_AUDIT_REPORT.md) · **Current Status:** [`docs/CURRENT_STATUS.md`](./CURRENT_STATUS.md)
> **Historical roadmap:** Preserved in [`docs/archive/ROADMAP.md`](./archive/ROADMAP.md)

This document is the single active roadmap for Maple. Completed foundations are summarized briefly; current stabilization items are prioritized directly from the `48cc2b0` codebase audit and baseline verification suite.

---

## 1. Completed Foundations (`main` · `48cc2b0`)

- **Unified Local Supervisor & Zero-Dep Gateway (`v0.3.1`):** Loopback-only Hub (`47821`), Remote OAuth 2.1 Gateway (`47822`), Control API (`47823`), Lifecycle Control (`47824`), Control Center (`5173`), and MCP SuperAssistant Proxy (`3006`).
- **My Maple + 5-Tab Control Center:** Default personal workspace (`MyMapleWorkspace.tsx`) + 5-tab Control Center (`Home`, `Connect`, `Permissions`, `Agent`, `System`), DPAPI `ChatGptTunnelPanel`, Quick Space multi-repo grants, and `Action Receipts`.
- **NVIDIA NOCA Desktop & Browser (`packages/maple-noca-desktop`, `packages/maple-noca-browser`):** Loopback CA-verified HTTPS + Bearer controllers (`:18000` and `:8001`) with `stateId`-bound actions, modifier hotkeys, `verifyAfter`, `controls_only` redaction, and `http(s)`-only browser navigation, alongside Freefall (`:8765`) for app launching and fallback.
- **Native Desktop Commander Parity & Media Adapters:** `smart-edit.cjs`, `document-reader.cjs` (`.docx`/`.xlsx`/`.pdf`), `search-sessions.cjs`, `terminal-agent.cjs`, `windows-media-keys.cjs`, `ffmpeg-adapter.cjs`, and `capcut-draft-reader.cjs`.
- **MV3 Browser Extension (`packages/maple-browser-extension` v1.1.0):** Fail-closed defaults, per-site toggles, port-`5173` auto-pair, `revoke-self`, and Side Panel Rank 2+ owner approval.

---

## 2. Immediate Stabilization & Repair Priorities (From `48cc2b0` Audit)

| Priority | Item | Target Files / Symbols | Goal / Acceptance Criteria |
|---|---|---|---|
| **P0** | **Fix broken specialist agent tool dispatches** | `src/modules/agents/desktop-agent.cjs`, `src/modules/agents/browser-agent.cjs` | Route `desktop-agent.cjs` to registered `maple_desktop` (or NOCA/Freefall) instead of nonexistent `maple_desktop_observe`, and align `browser-agent.cjs` actions with `maple_browser`'s `open`/`step`/`status`/`close` schema. |
| **P0** | **Resolve `maple_media_ffmpeg` HTTP exposure gap** | `src/gateway-runtime.cjs` (`HTTP_GRANTABLE_UNIFIED_WRITE_TOOLS`), `src/adapters/ffmpeg-adapter.cjs` | Either add `maple_media_ffmpeg` to `HTTP_GRANTABLE_UNIFIED_WRITE_TOOLS` behind explicit policy/grant checks, or document/surface it cleanly as Control Center / Coding Agent only. |
| **P0** | **Repair failing unit & contract tests** | `packages/maple-control-center/test/navigation.test.mts`, `packages/maple-gateway/src/durable-job-command.test.cjs`, 5 failing files in `packages/maple-gateway/test/` (`control-api-phase2`, `lifecycle-proxy`, `remote-oauth`, `switch-gateway`, `unified-local-startup`) | Update `navigation.test.mts` to the 5-tab IA, fix the 2 `durable-job-command` assertions, and resolve the 7 intrinsic gateway test mismatches (including `52` vs `21` tool count and 8 vs 6 lifecycle routes). |
| **P1** | **Eliminate port collisions in gateway tests** | `packages/maple-gateway/test/{launcher-startup,noca-browser-bridge,noca-desktop-hardening,noca-verify-after,runtime-self-recovery,supervisor-args,supervisor-lifecycle,tunnel-credential-store}.test.cjs` | Use ephemeral (`port: 0`) or isolated test ports instead of fixed defaults (`47822`, `47824`, `18000`, `8001`, `5173`) so `test:serial` passes even when local Maple services are running. |
| **P1** | **Update stale `adapter-registry.cjs` & `qualification-runner.cjs`** | `src/adapter-registry.cjs`, `src/qualification-runner.cjs` | Reflect implemented `media-playback` (`windows-media-keys.cjs`) and `creative-apps` (`ffmpeg-adapter.cjs`, `capcut-draft-reader.cjs`) readiness instead of hardcoded `deferred`, and fix the stale `"6-tab"` assertion comment. |
| **P1** | **Decouple NOCA Rank 3 grants from Freefall** | `src/hub-server.cjs`, `src/adapters/freefall-bridge.cjs`, `src/adapters/noca-desktop-bridge.cjs`, `src/adapters/noca-browser-bridge.cjs` | Extract the shared in-memory Rank 3 `controlGrant` & denylists into a neutral `rank3-control-grant` module so NOCA Desktop/Browser do not depend on `freefallController`. |
| **P1** | **Align tool counts across UI/landing & docs** | `packages/maple-landing/src/App.tsx` (`63`), root `README.md` (`59`) | Reconcile public copy to the verified **52** (default HTTP) / **72** (`--enable-http-dev-writes` HTTP) / **53** (`STATIC_TOOLS`) counts. |
| **P2** | **Consolidate duplicated scripts & legacy prototypes** | `tools/maple-mcp/lib/*` vs `src/child/lib/*`, `scripts/*` vs `src/scripts/*`, `dc-native-bridge.cjs` | Deduplicate the 7 `child/lib` + 3 `src/scripts` copies and clarify deprecation/removal of legacy `tools/maple-mcp` and `dc-native-bridge.cjs` once verified. |

---

## 3. Live Owner-Device Verification Checklist

1. **DeepSeek Web via MCP SuperAssistant (`http://127.0.0.1:3006/mcp`) or MV3 Extension:** Run read-only checks (`maple_status`, `maple_code_repos`) from DeepSeek Web.
2. **ChatGPT / Gemini via Cloudflare Tunnel + Remote OAuth (`https://<your-tunnel-domain>/mcp`):** Start tunnel from **Connect → ChatGPT Tunnel**, verify OAuth linking consent, confirm unauthenticated rejection, and verify Rank 2/3 gating.
3. **Live NOCA Desktop (`:18000`) & NOCA Browser (`:8001`):** Run owner-approved `maple_noca_windows`, `maple_noca_snapshot`, `maple_noca_act`, and `maple_noca_browser_navigate` checks on non-sensitive targets.
4. **Live FFmpeg / CapCut Verification:** Run `maple_media_probe`, `maple_media_ffmpeg`, and `maple_capcut_drafts` on local test media.
5. **Prune unused AI provider entries:** Clean up unused entries in `%LOCALAPPDATA%\Maple\ai-providers.json` via **Connect → AI Providers**.

---

## 4. Deferred / On Hold

These are **not** active development priorities unless explicitly re-opened by the owner:

- **Android Companion (`packages/maple-android`):** Kept in repo, **ON HOLD** per owner direction while Windows desktop, NOCA, and web AI connectivity are stabilized. Do not expand scope into Android builds or new mobile features.
- **Additional Creative App Integrations:** Photoshop / Premiere adapters beyond `ffmpeg-adapter.cjs` and read-only `capcut-draft-reader.cjs`.
- **Always-On Wake-Word Voice Listener.**
- **Unrestricted Shell / Unattended Autonomous Execution** (conflicts with Maple's least-privilege security model).

---

## 5. Non-Negotiable Constraints

- `packages/maple-gateway/package.json` MUST remain at **0 `dependencies` and 0 `devDependencies`**.
- Loopback-only local listeners (`127.0.0.1`); external access only through authenticated HTTPS tunnel + OAuth.
- Zero secrets, bootstrap tokens, `.pem`, `.dpapi`, `.venv/`, or personal tunnel domains in Git, configs, logs, SSE streams, or docs.
- Separate client identities and explicit owner approval for Rank 2–4 effects.
- Never claim a capability works live solely because offline unit tests or builds pass.
