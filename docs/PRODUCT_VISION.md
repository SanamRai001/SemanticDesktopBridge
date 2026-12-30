# Maple product vision

**Decision record: 4 December 2026 (reconciled 2026-12-30 for `main` · `48cc2b0`)**

> **Current Implementation Alignment (`48cc2b0`):** Maple now pairs its default **My Maple** daily workspace with a **5-tab Control Center** (`Home`, `Connect`, `Permissions`, `Agent`, `System`), zero-dependency Hub (`47821`), Remote OAuth 2.1 (`47822`), Control API (`47823`), Supervisor Lifecycle (`47824`), MV3 Browser Extension (`Maple Web AI Bridge`), **NOCA Desktop** (`18000`) & **NOCA Browser** (`8001`), **Freefall** (`8765`), typed **Media/FFmpeg/CapCut** adapters, and native **Desktop Commander parity** modules (`smart-edit`, `document-reader`, `search-sessions`, `terminal-agent`). The **Android Companion (`packages/maple-android`)** is preserved in the repo and currently **on hold**. See [`CURRENT_STATUS.md`](./CURRENT_STATUS.md) and [`ARCHITECTURE.md`](./ARCHITECTURE.md).

## Product identity

Maple is a **local-first AI execution shell and workspace** for the user's computer. It is not another chatbot, foundation model, or replacement for Codex, Claude Code, OpenCode, Hermes, OpenClaw, or other agent frameworks.

Maple provides the trusted local environment, connected tools, execution lifecycle, permissions, persistence, and verification. The connected AI client or model supplies reasoning. Maple may coordinate work and request additional model reasoning, but it does not need to duplicate every agent's planning framework.

The product promise is:

> Bring the AI you already use to the tools and workflows you control, with clear permissions, observable execution, and verifiable results.

## Clients and reasoning providers

Maple supports multiple independent client types:

- **Web-chat assistants:** ChatGPT, Gemini, Claude, DeepSeek, and other supported assistants connect through Remote OAuth + MCP, the local MCP SuperAssistant proxy (`stdio-http-proxy.cjs`), or the MV3 Browser Extension (`packages/maple-browser-extension`). An ordinary chat can use Maple's authorized tools without requiring a separate coding agent.
- **Coding agents and CLI agents:** Codex, OpenCode, Claude Code, Hermes, OpenClaw, and similar tools connect over stdio or Streamable HTTP as distinct clients, each with its own SHA-256-hashed Bearer identity and grants.
- **Model/API providers:** owner-configured DPAPI-encrypted API credentials (`ai-providers.json` + `provider-master.dpapi`) and local runtimes (Ollama, LM Studio) let Maple's built-in Coding/Personal Agent (`maple-coding-agent.cjs`) supply reasoning, code review, or recovery suggestions. Provider credentials are for model access only; they do not grant computer permissions.

Clients do not inherit one another's grants, sessions, approvals, or identity. A client label or model response is not proof of owner identity.

## Maple execution environment

Maple unifies access to the user's local development, media, personal, and desktop environment through typed, bounded capabilities:

1. **Repository, document, and development tools:** discover trusted workspaces; inspect, search (`rg` + Node fallback), read (`.docx`/`.xlsx`/`.pdf` + UTF-8), and smart-edit files; inspect and stage Git; run bounded tests, builds, and checks (`maple_dev_*`, `maple_code_*`).
2. **Terminal, durable jobs, and managed processes:** support workspace-confined `shell: false` sessions (`terminal-agent.cjs`), durable `maple_host_job` runs, and long-running `maple_managed_process` dev servers with streaming/paged logs, exit status, cancellation, deadlines, and output limits—never an unsafe generic shell shortcut.
3. **Browser automation:** primary NOCA Browser (`packages/maple-noca-browser` via `browser-use` + Playwright with `http(s)` URL validation), isolated Playwright QA (`maple_browser`), and separate origin-scoped existing-browser pairing (`existing_*`).
4. **Desktop and Windows interaction:** primary NOCA Desktop (`packages/maple-noca-desktop` with `stateId`-bound SendInput + UIA, modifier hotkeys, `idempotency_key`, and `controls_only` privacy default), Freefall app-launching/fallback (`freefall-bridge.cjs`), and legacy WinApp/UIA sessions—all enforcing permanent Rank 3 password-manager and shell/admin denylists.
5. **Media & My Maple workspace:** typed Windows media keys, bounded FFmpeg/FFprobe operations, read-only CapCut draft inspection, and the My Maple personal workspace (`Today`, objectives, tasks, habits, notes).
6. **Tasks, workflows, and durable receipts:** coordinate task/session state, scheduled workflows, budgets, Action Receipts (`receipt-store.cjs`), cancellation, and restart/reconnect recovery.

Prefer consolidating and repairing existing adapters over building parallel execution engines.

## Control Center and CLI

The **My Maple + 5-tab Control Center** (`Home`, `Connect`, `Permissions`, `Agent`, `System`) and **Maple CLI** (`packages/maple-gateway/scripts/maple-cli.cjs`, `auth-cli.cjs`) are two first-class interfaces to the same authorization and execution services.

The Control Center keeps common actions understandable without exposing raw internal vocabulary: owners select a connected client, select verified repositories (or Quick Space folder prefixes), review effective capabilities and duration, and approve once—while Rank 3 desktop/browser control uses short-lived (1–30 minute) in-memory grants with instant kill-switch revocation.

The CLI offers equivalent inspection, preflight, grant preview, owner-confirmed authorization, and lifecycle control over the same loopback Control API and Supervisor Lifecycle API. Neither interface edits grant storage directly or creates a weaker alternate policy path.

## Security principles

- **Local-first and least privilege:** local listeners bind strictly to `127.0.0.1`; grants are scoped by client, repository/target, capability, and expiry.
- **One policy engine:** UI, CLI, MCP, Extension, and Coding Agent converge on the same `PolicyStore` / `AuthzEngine` / `UnifiedToolHub` decisions and `ReceiptStore` audit semantics.
- **Reasoning is not authority:** model output, webpage text, repository content, tool descriptions, and provider API keys cannot grant permissions.
- **Separate client identities:** no cross-client grant inheritance or shared bearer credentials.
- **Explicit consequential approval:** destructive actions, permission escalation, credential rotation, Git publication, and Rank 3 desktop/browser mutations require explicit approval.
- **Untrusted content stays data:** webpages, files, terminal output, and screenshots cannot authorize new effects or override task scope.
- **Safe uncertainty:** after a timeout or uncertain side effect, reconcile state before retrying. Report `UNKNOWN` or `STALE_OBSERVATION` when the outcome cannot be established.
- **Audit without secrets:** `scrubSecrets()` and `redactSensitiveText()` strip tokens, credentials, and private paths from receipts, logs, and responses.

## Product boundaries and non-goals

Maple is not intended to become another general-purpose LLM, a hosted multi-tenant agent SaaS, a replacement for every coding agent, an unrestricted remote-control endpoint, or an active Android app while desktop/web AI stabilization is underway (`packages/maple-android` remains **on hold**).

Do not equate more enabled capabilities with a better product. Add capabilities when they complete a useful end-to-end workflow and can be secured, observed, recovered, and verified.

## Definition of success

A user connects an AI client, authorizes a specific workspace and task scope through a clear UI or CLI flow, asks for useful work in their normal AI interface, and receives a result backed by fresh verification. The user can inspect what happened, understand a denial, cancel work, revoke access, and reconnect without losing task integrity.

Tool count, successful dispatch, a green offline unit test, or an attractive dashboard alone is not product success.
