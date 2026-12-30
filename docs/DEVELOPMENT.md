# Maple Developer & AI-Agent Runbook

> **Last updated:** 2026-12-30
> **Target Checkout:** `E:\Projects\SemanticDesktopBridge-main` (`main` · `48cc2b0`)
> **Primary Agent Entry:** [`AGENTS.md`](../AGENTS.md)

---

## 1. Prerequisites

- **OS:** Windows 10 / 11 (PowerShell 5.1+ — use `;` rather than `&&` in shell commands).
- **Node.js `>= 22`** (`v24.19.0` verified) + `npm`.
  - **Invariant:** `packages/maple-gateway/package.json` MUST remain at **0 `dependencies` and 0 `devDependencies`**. Root `package.json` declares `@google/genai: ^3.10.0` (used dynamically by `maple-coding-agent.cjs` when `GEMINI_API_KEY` is configured).
- **Python `>= 3.12`** (`3.13.7` verified) + **`uv`** (`0.12.3` verified, optional — `setup:noca` falls back to `python -m venv`). Required for `packages/maple-noca-desktop` and `packages/maple-noca-browser`.
- **OpenSSL** (Git for Windows `openssl.exe` or `openssl` on PATH) for generating loopback CA/TLS certificates (`cert.pem`/`key.pem`) for NOCA services.
- **Optional External Tools:**
  - `ripgrep` (`rg`) — faster code search in `search-sessions.cjs` (pure-Node recursive fallback exists).
  - `ffmpeg` / `ffprobe` — required for live `maple_media_probe` / `maple_media_ffmpeg`.
  - `freefall-windows.exe` — optional Rust WS backend (`ws://127.0.0.1:8765`) for `maple_freefall_inspect` / `maple_freefall_act`.
  - `cloudflared` / `tunnel-client.exe` + `CONTROL_PLANE_API_KEY` (stored via Windows DPAPI) for remote ChatGPT/Gemini OAuth access (`<your-tunnel-domain>`).
  - Playwright `1.64.1` (`tools/browser/`) — optional in `-main` for live `maple_visual_fixture` / `maple_browser_fixture` (handlers fail closed if absent).
  - Microsoft WinApp CLI (`winapp.exe` v0.8.0) — legacy `maple_desktop` session backend.

---

## 2. Initial Setup & Read-Only Preflight

```powershell
Set-Location E:\Projects\SemanticDesktopBridge-main

# 1. Inspect local environment readiness (read-only, safe before starting Maple, prints zero secrets)
npm --prefix packages\maple-gateway run doctor:local

# 2. Preview or install optional NOCA Desktop & Browser Python .venv environments
node .\packages\maple-gateway\scripts\setup-noca.cjs --dry-run
npm --prefix packages\maple-gateway run setup:noca

# 3. Run standalone stdio smoke test (uses isolated temp LOCALAPPDATA, verifies 50 tools & audit logging)
npm --prefix packages\maple-gateway run smoke

# 4. Run release qualification scorecard (6 gates)
npm --prefix packages\maple-gateway run qualify
```

---

## 3. Starting & Managing the Local Stack

### 3.1 One-Click Launcher vs. Direct Supervisor

```powershell
# Option A: One-click Windows launcher (starts supervisor detached, reuses healthy instance, opens UI)
.\Maple.cmd
# or directly:
node .\packages\maple-gateway\scripts\start-maple.cjs

# Option B: Direct Unified Local Supervisor (loopback-only, HTTP dev writes enabled)
node .\packages\maple-gateway\scripts\unified-local-supervisor.cjs --no-tunnel --enable-http-dev-writes
```

**Common `unified-local-supervisor.cjs` flags (PowerShell aliases also supported):**
- `--no-tunnel` / `-NoTunnel` *(default)* — keep all access loopback-only.
- `--tunnel` / `-EnableTunnel` — enable remote tunnel (`<your-tunnel-domain>`) using DPAPI credential or `CONTROL_PLANE_API_KEY`.
- `--enable-http-dev-writes` / `-EnableHttpDevWrites` — expose Tier B dev writes & grantable UnifiedToolHub writes on HTTP `/mcp` (**72** tools vs **52** default).
- `--no-ui` / `-NoUi`, `--no-browser` / `-NoBrowser`, `--no-mcp-proxy` — skip Vite UI, browser auto-open, or `:3006` proxy metadata.
- `--hub-port`, `--oauth-port`, `--control-port`, `--ui-port`, `--lifecycle-port`, `--state-dir` — override default ports/state directory.

### 3.2 Services & Ports Started

- **Maple Hub MCP:** `http://127.0.0.1:47821/mcp` (`/health`)
- **Remote OAuth 2.1 Gateway:** `http://127.0.0.1:47822`
- **Owner Control API:** `http://127.0.0.1:47823/api/v1/*`
- **Supervisor Lifecycle Control:** `http://127.0.0.1:47824/lifecycle/*`
- **Control Center & My Maple UI:** `http://127.0.0.1:5173`
- **MCP SuperAssistant Proxy (optional):** `http://127.0.0.1:3006/mcp` (`packages/maple-gateway/scripts/start-mcp-superassistant-proxy.ps1` → `stdio-http-proxy.cjs`)
- **On-Demand Bridges:** NOCA Desktop (`https://127.0.0.1:18000`), NOCA Browser (`https://127.0.0.1:8001`), Freefall WS (`ws://127.0.0.1:8765/v1/session`)

### 3.3 Standalone UI Dev & CLI Management

```powershell
# Run Vite UI standalone (automatically mounts dev-embedded-gateway.cjs on :47823 using %TEMP%)
npm run dev

# Unified Maple CLI (talks to :47823 Control API & :47824 Lifecycle API)
node .\packages\maple-gateway\scripts\maple-cli.cjs status
node .\packages\maple-gateway\scripts\maple-cli.cjs doctor --qualify
node .\packages\maple-gateway\scripts\maple-cli.cjs auth status

# Provision or manage Hub MCP client tokens (never print or commit generated tokens)
node .\packages\maple-gateway\src\hub-server.cjs --list-clients
node .\packages\maple-gateway\src\hub-server.cjs --provision <client-id> --name "<Client Name>" --token-out <path>

# Manage DPAPI-protected tunnel secret (reads from stdin only)
node .\packages\maple-gateway\scripts\tunnel-credential-cli.cjs status

# Generate client configs (claude-code | claude-desktop | gemini-cli | chatgpt-desktop)
node .\packages\maple-gateway\scripts\setup-client.cjs claude-code
```

---

## 4. Complete Offline Test, Lint, Build & Syntax Verification Suite

> **Important Port-Conflict Caveat:** `packages/maple-gateway` tests bind loopback ports (`47822`, `47824`, `18000`, `8001`, `5173`) in `launcher-startup`, `noca-browser-bridge`, `noca-desktop-hardening`, `noca-verify-after`, `runtime-self-recovery`, `supervisor-args`, `supervisor-lifecycle`, and `tunnel-credential-store`. **Stop running Maple services before running `test:serial`**, or those 8 test files will fail with `EADDRINUSE` / `port_conflict`.

```powershell
Set-Location E:\Projects\SemanticDesktopBridge-main

# 1. Zero-dependency invariant check on maple-gateway
node -e "const p=require('./packages/maple-gateway/package.json'); console.log({deps:Object.keys(p.dependencies||{}).length, devDeps:Object.keys(p.devDependencies||{}).length})"

# 2. Maple Gateway full test suite (69 files in test/ + 1 co-located test in src/)
npm --prefix packages\maple-gateway run test:serial
node --test .\packages\maple-gateway\src\durable-job-command.test.cjs

# 3. Maple Gateway offline CLIs & JS syntax check (src/, scripts/, test/)
npm --prefix packages\maple-gateway run doctor:local; npm --prefix packages\maple-gateway run qualify; npm --prefix packages\maple-gateway run smoke
Get-ChildItem .\packages\maple-gateway\src, .\packages\maple-gateway\scripts, .\packages\maple-gateway\test -Recurse -Filter *.cjs | ForEach-Object { node --check $_.FullName }

# 4. Control Center unit tests, TypeScript check, and Vite build
npm --prefix packages\maple-control-center test
npm --prefix packages\maple-control-center run lint
npm --prefix packages\maple-control-center run build

# 5. Landing Page TypeScript check and Vite build
.\packages\maple-landing\node_modules\.bin\tsc.cmd -p .\packages\maple-landing\tsconfig.json --noEmit
npm --prefix packages\maple-landing run build

# 6. Android Companion (ON HOLD — node_modules not installed in checkout by default)
# Only run typecheck if packages/maple-android/node_modules exists; do NOT run npm install without owner direction.
if (Test-Path .\packages\maple-android\node_modules) { npm --prefix packages\maple-android run typecheck } else { Write-Output 'maple-android ON HOLD: node_modules not installed' }

# 7. Browser Extension JS syntax & manifest JSON validation
Get-ChildItem .\packages\maple-browser-extension\src\*.js | ForEach-Object { node --check $_.FullName }
node -e "JSON.parse(require('fs').readFileSync('packages/maple-browser-extension/manifest.json','utf8')); console.log('manifest.json OK')"

# 8. NOCA Python services (non-mutating AST parse; NEVER creates __pycache__ inside packages/ and skips .venv/)
python -B -c "import ast, pathlib; [ast.parse(p.read_text('utf-8'), filename=str(p)) for d in ('packages/maple-noca-desktop','packages/maple-noca-browser') for p in pathlib.Path(d).rglob('*.py') if '.venv' not in p.parts and '__pycache__' not in p.parts]; print('Python AST OK')"

# 9. Legacy tools/maple-mcp, root scripts/, and tests/ syntax checks
npm --prefix tools\maple-mcp run check
npm --prefix tools\maple-mcp test
Get-ChildItem .\scripts, .\tests -Recurse -Include *.cjs,*.js | ForEach-Object { node --check $_.FullName }
node .\scripts\test-maple-safe-entry.cjs
Get-ChildItem .\scripts, .\tests, .\packages\maple-gateway\scripts -Recurse -Filter *.ps1 | ForEach-Object { $e=$null; [void][System.Management.Automation.Language.Parser]::ParseFile($_.FullName,[ref]$null,[ref]$e); if($e.Count){$e; exit 1} }
```

*(Note: Never use `python -m py_compile` directly without setting `PYTHONPYCACHEPREFIX` to a temp directory, or Python writes `__pycache__/*.pyc` inside `packages/maple-noca-*`. Prefer `python -B` with `ast.parse`.)*

---

## 5. Safe Engineering Workflow & Troubleshooting

1. **Inspect before editing:** Confirm `E:\Projects\SemanticDesktopBridge-main`, branch `main`, and `git status --short`. Never touch `E:\Projects\SemanticDesktopBridge-consolidation-20261204`.
2. **Preserve security boundaries:** Keep loopback-only bindings, DPAPI secret storage, NTFS owner-only ACL checks before reading tokens, fail-closed extension defaults, and separate client identities.
3. **Never fabricate verification:** Clearly distinguish offline unit/syntax/build checks from live Windows UIA, Cloudflare Tunnel, or external browser checks.
4. **Common issues:**
   - **Port already in use / `EADDRINUSE`:** Stop the running Maple Supervisor cleanly via Control Center **System → Lifecycle** or `maple-cli.cjs lifecycle shutdown --confirm`. Never blindly kill unrelated processes.
   - **MCP SuperAssistant proxy disconnected (`:3006`):** Confirm live Supervisor is up (`http://127.0.0.1:47821/health`) and the proxy's `%LOCALAPPDATA%\Maple\mcp-superassistant.token` has valid owner-only ACLs.
   - **NOCA Desktop/Browser fails to start:** Run `npm --prefix packages\maple-gateway run doctor:local` and `setup:noca` to confirm Python `>=3.12`, `.venv`, and OpenSSL are present.
   - **Tunnel key missing/invalid:** Set it via **Connect → ChatGPT Tunnel** or `tunnel-credential-cli.cjs set` (stdin only; DPAPI-protected).
   - **Fixture handler missing Playwright:** Expected in `-main` unless Playwright `1.64.1` is installed under `tools/browser`; handlers fail closed by design.

---

## 6. Documentation Index

- [`AGENTS.md`](../AGENTS.md) — Primary AI-agent entry point
- [`CURRENT_STATUS.md`](CURRENT_STATUS.md) — Reconciled runtime status, ports, and verified test baseline
- [`PROJECT_STATE.md`](PROJECT_STATE.md) — Concise state summary
- [`ARCHITECTURE.md`](ARCHITECTURE.md) — Topology, ports, request flows, and lock hierarchy
- [`PACKAGES.md`](PACKAGES.md) — Complete module-by-module map of all 7 packages + `scripts/`/`tests/`/`tools/`
- [`BRIDGES_AND_TOOLS.md`](BRIDGES_AND_TOOLS.md) — Desktop/browser/media/DC bridges & full tool catalog
- [`CODEBASE_AUDIT_REPORT.md`](CODEBASE_AUDIT_REPORT.md) — Feature inventory, gaps, redundancies, and P0–P2 audit findings
- [`PROTOCOL.md`](PROTOCOL.md) & [`PERMISSION_MODEL.md`](PERMISSION_MODEL.md) & [`SECURITY.md`](SECURITY.md) — Contracts & security boundaries
- [`ROADMAP.md`](ROADMAP.md) & [`DECISIONS.md`](DECISIONS.md) — Stabilization priorities & ADRs
- [`archive/`](archive/) — Historical SDB docs (read-only)
