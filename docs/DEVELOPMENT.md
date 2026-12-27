# Maple Developer Runbook

**Last updated:** 2026-12-27
**Active branch:** `fix/maple-main-security-and-wiring-20261217` (HEAD `9dbfdfb`)
**Repository:** `https://github.com/SanamRai001/SemanticDesktopBridge` (private)

---

## 1. Prerequisites

- **Windows 10/11** with **Node.js >= 22** (`v24.19.0` verified)
- **npm** for `packages/maple-control-center`
- Optional: Microsoft WinApp CLI for live Windows UIA desktop actions
- Optional: Cloudflare `tunnel-client.exe` + `CONTROL_PLANE_API_KEY` (stored via Windows DPAPI) for remote ChatGPT/Gemini OAuth access
- Optional: Playwright `1.64.1` + Chromium (currently installed only in the separate consolidation worktree `tools/browser`)

---

## 2. Start the Local Stack

```powershell
# Unified Local Supervisor (loopback-only, no tunnel, HTTP dev writes enabled)
node .\packages\maple-gateway\scripts\unified-local-supervisor.cjs --no-tunnel --enable-http-dev-writes
```

Services started:
- Hub MCP: `http://127.0.0.1:47821/mcp`
- Remote OAuth Gateway: `http://127.0.0.1:47822`
- Control API: `http://127.0.0.1:47823`
- Lifecycle Control: `http://127.0.0.1:47824`
- Control Center UI: `http://127.0.0.1:5173`
- MCP SuperAssistant Proxy: `http://127.0.0.1:3006/mcp` (bridged to live Hub via `stdio-http-proxy.cjs`)

Use **Connect → ChatGPT Tunnel** in the Control Center to save/replace/clear the DPAPI tunnel key and start/stop the tunnel without restarting manually.

---

## 3. Test & Verify

```powershell
# Check branch & worktree cleanliness before editing
git status --short
git diff --check

# Syntax check supervisor
node --check .\packages\maple-gateway\scripts\unified-local-supervisor.cjs

# Focused Gateway security & audit tests
Push-Location packages/maple-gateway
node --test --test-concurrency=1 test/mcp-audit-blockers.test.cjs test/owned-fixtures.test.cjs test/tunnel-credential-store.test.cjs test/authz-phase2.test.cjs test/authorization-contract.test.cjs
Pop-Location

# Control Center production build
npm --prefix packages/maple-control-center run build
```

---

## 4. Safe Engineering Workflow

1. **Inspect first:** Confirm repo, branch, HEAD, and existing uncommitted changes before editing. Never reset/stash/clean unrelated work.
2. **Smallest evidenced change:** Fix the root cause cleanly without speculative refactoring or weakening tests.
3. **Preserve security boundaries:** Keep loopback-only bindings, DPAPI secret storage, ACL checks before reading secrets, fail-closed extension defaults, and separate client identities.
4. **Verify honestly:** Distinguish unit tests, local API/browser checks, and external live checks (e.g., Cloudflare Tunnel, DeepSeek Web, Windows UIA).
5. **Commit hygiene:** Check `git diff --check` and confirm zero tokens, credentials, or local secret files are staged.

---

## 5. Troubleshooting

- **Port already in use:** Stop the existing Maple Supervisor cleanly before restarting; never kill unrelated processes.
- **MCP SuperAssistant proxy disconnected:** Verify the live Supervisor is running (`http://127.0.0.1:3006/healthz`) and that `%LOCALAPPDATA%\Maple\mcp-superassistant.token` has valid owner-only ACLs.
- **Tunnel key missing or invalid:** Save it once via **Connect → ChatGPT Tunnel** (DPAPI-protected). Do not paste keys into config files or Git.
- **Fixture handler fails with missing Playwright:** Expected in `-main` unless Playwright `1.64.1` is installed locally; handlers fail closed by design.
- **Dirty working tree:** Inspect `git status` and preserve user changes before modifying files.

---

## 6. Documentation Index

- [`CURRENT_STATUS.md`](CURRENT_STATUS.md) — Current verified state, ports, tests, commits
- [`ROADMAP.md`](ROADMAP.md) — Active roadmap & next steps
- [`PRODUCT_VISION.md`](PRODUCT_VISION.md) — Product identity & principles
- [`MAPLE_FEATURE_MAP.md`](MAPLE_FEATURE_MAP.md) — Feature inventory
- [`ARCHITECTURE.md`](ARCHITECTURE.md) — System boundaries & contracts
- [`SECURITY.md`](SECURITY.md) — Security model
- [`PERMISSION_MODEL.md`](PERMISSION_MODEL.md) — Risk ranks & grants
- [`DECISIONS.md`](DECISIONS.md) — ADRs
- [`archive/`](archive/) — Historical SDB plans & superseded docs
