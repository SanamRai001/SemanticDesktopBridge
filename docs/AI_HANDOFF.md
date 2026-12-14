# Maple — AI Coding Agent Handoff

> **Source of truth:** Always read [PROJECT_STATE.md](PROJECT_STATE.md) first for current architecture, verification evidence, known gaps, and milestone status. This document only covers how to start safely and work effectively in this repo.

## 1. Repository & Branch Setup

- **Active integration checkout:** `E:\Projects\SemanticDesktopBridge-integration`
- **Branch:** `feat/maple-phase4-2b-integration` (do **not** commit or push directly to `main`; do **not** force-push).
- **Canonical fallback checkout:** `E:\Projects\SemanticDesktopBridge` (`feat/m1b-semantic-identity-20261030`) — preserve untouched as fallback.
- **First commands to run before any edit:**
  ```powershell
  git status --short
  git branch --show-current
  git rev-parse HEAD
  ```

## 2. Read First (Minimum Context)

1. [docs/PROJECT_STATE.md](PROJECT_STATE.md) — current state, verified evidence, limitations, and next milestone.
2. [docs/PERMISSION_MODEL.md](PERMISSION_MODEL.md) — Rank 1 / Rank 2 / Rank 3 permission rules and fail-closed guarantees.
3. `packages/maple-gateway/src/hub-server.cjs` & `gateway-runtime.cjs` — Hub runtime, HTTP tier gate, and tool dispatch.
4. `packages/maple-gateway/src/control-api.cjs` & `grant-store.cjs` — owner auth, CSRF, and execution-time grant revalidation.
5. `packages/maple-gateway/scripts/unified-local-supervisor.cjs` & `start-maple-local.ps1` — unified local startup/shutdown.

## 3. Running Maple Locally

Start Hub (`127.0.0.1:47821`), Control API (`127.0.0.1:47823`), Control Center UI (`127.0.0.1:5173`), and ChatGPT tunnel together:

```powershell
# Safe read-only HTTP mode (default):
powershell -ExecutionPolicy Bypass -File .\packages\maple-gateway\scripts\start-maple-local.ps1

# With scoped Rank 2 HTTP dev writes & bounded tests enabled:
powershell -ExecutionPolicy Bypass -File .\packages\maple-gateway\scripts\start-maple-local.ps1 -EnableHttpDevWrites

# Without external tunnel (local Hub + Dashboard only):
powershell -ExecutionPolicy Bypass -File .\packages\maple-gateway\scripts\start-maple-local.ps1 -NoTunnel -EnableHttpDevWrites
```

- Copy the Control Center bootstrap token **without printing it** or pasting it in chat:
  ```powershell
  Get-Content "$env:LOCALAPPDATA\Maple\maple-control-bootstrap.token" -Raw | Set-Clipboard
  ```
- Press `Ctrl+C` once in the launcher terminal for graceful IPC shutdown (`hubGraceful=true, hubAcked=true, childOrphaned=false`).

## 4. Verification & Test Commands

```powershell
# Focused Hub, Control API, and unified startup / developer-access tests:
cd packages\maple-gateway
node --test --test-concurrency=1 test/control-api-phase2.test.cjs test/hub-phase1.test.cjs test/unified-local-startup.test.cjs

# Full serial gateway suite:
npm run test:serial
npm run smoke

# Control Center TypeScript check:
..\maple-control-center\node_modules\.bin\tsc.cmd -p ..\maple-control-center\tsconfig.json --noEmit

# Hygiene:
git diff --check
```

## 5. Non-Negotiable Architecture & Security Constraints

- **Loopback-only Control API:** Never bind Control API to `0.0.0.0` or weaken `Host`, `Origin`, `HttpOnly; SameSite=Strict`, or `X-Maple-Csrf` checks.
- **No secret leakage:** Never log, commit, or echo bootstrap tokens, `CONTROL_PLANE_API_KEY`, session cookies, or `%LOCALAPPDATA%\Maple\` files. `CONTROL_PLANE_API_KEY` belongs only in the tunnel process environment.
- **Strict Rank boundaries:** Keep `httpDevWritesEnabled` OFF by default. Never allow `POST /api/v1/security/grants` to issue Rank 3 grants (`git commit`, `git push`, delete, policy edits, credentials) or accept arbitrary paths/client IDs outside Maple-side discovery.
- **Protected branches:** Keep Rank 2 writes/tests blocked on `main`, `master`, `production`, and `release`.
- **No duplicate frameworks:** Reuse `maple_dev_*`, `authz-engine.cjs`, `grant-store.cjs`, `task-engine.cjs`, and `agent-loop.cjs`.
- **Git safety:** Never `git reset`, `git clean`, `git stash`, or stage unrelated files. Always preserve pre-existing uncommitted work.

## 6. Known Risks & Recommended Next Task

- **Known risks:** Live external ChatGPT Web UI round-trip via `tunnel-client.exe` still needs owner confirmation after restarting with `-EnableHttpDevWrites`; bootstrap token rotation requires a Hub restart; desktop-observation script path mismatch (`scripts/observe-ui.ps1`) and Hub-aware release packaging remain open.
- **Recommended next task:** Connect a minimal Tasks/Chat tab in `packages/maple-control-center` to the existing `/api/v1/tasks` Control API endpoints and qualify a real bounded task with a local model (Ollama / LM Studio) under Option B+.
