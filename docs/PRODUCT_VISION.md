# Maple product vision

**Decision record: 4 December 2026**

## Product identity

Maple is a **local-first AI execution shell and workspace** for the user's computer. It is not another chatbot, foundation model, or replacement for Codex, Claude Code, OpenCode, Hermes, OpenClaw, or other agent frameworks.

Maple provides the trusted local environment, connected tools, execution lifecycle, permissions, persistence, and verification. The connected AI client or model supplies reasoning. Maple may coordinate work and request additional model reasoning, but it does not need to duplicate every agent's planning framework.

The product promise is:

> Bring the AI you already use to the tools and workflows you control, with clear permissions, observable execution, and verifiable results.

## Clients and reasoning providers

Maple should support multiple independent client types:

- **Web-chat assistants:** ChatGPT, Gemini, Claude and other supported assistants connect through MCP or another explicitly supported connector. An ordinary chat should be able to use Maple's authorized tools without requiring a separate coding agent.
- **Coding agents and CLI agents:** Codex, OpenCode, Claude Code, Hermes, OpenClaw and similar tools can connect as distinct clients, each with its own identity and grants.
- **Model/API providers:** owner-configured API credentials let Maple or an authorized workflow ask another model for additional reasoning, code review, diagnosis or recovery suggestions. Provider credentials are for model access only; they do not grant computer permissions.

Clients do not inherit one another's grants, sessions, approvals or identity. A client label or model response is not proof of owner identity.

## Maple execution environment

Maple unifies access to the user's local development and desktop environment through typed, bounded capabilities:

1. **Repository and development tools:** discover trusted workspaces; inspect and edit files; inspect Git; run bounded tests, builds and checks; launch and observe development processes.
2. **Terminal and process sessions:** support executable-plus-argument execution, working directories, owned process trees, streaming stdout/stderr, exit status, cancellation, deadlines, output limits and long-running development servers. Arbitrary commands may be supported under explicit policy, not through an unsafe generic shell shortcut.
3. **Browser automation:** reuse Playwright for managed isolated browser sessions. Treat existing logged-in browser sessions as a separate, higher-sensitivity integration with explicit tab/session identity, user selection, origin scope and consent.
4. **Desktop and Windows interaction:** observe and operate supported applications through narrow adapters, fresh target identity checks and explicit side-effect controls.
5. **Tasks and durable work:** coordinate steps, request keys, task/session state, budgets, audit receipts, cancellation and restart/reconnect recovery. A predetermined authorized job may finish while its worker and PC remain available after a chat disconnect. New model-driven decisions after the chat closes require a separate future design.

Prefer existing, proven adapters and schedulers. Do not build parallel browser engines, terminal managers, task engines or agent frameworks without a demonstrated gap.

## Control Center and CLI

The Control Center and Maple CLI are two first-class interfaces to the same authorization and execution services.

The Control Center should make common actions understandable without exposing internal implementation vocabulary. A normal authorization flow should let the owner select a connected client, select a verified repository, choose a simple access profile, review the effective capabilities and duration, then approve once. Test targets and package scripts should be discovered and validated automatically where possible; errors should explain how to recover.

The CLI should offer equivalent inspection, preflight, grant preview, owner-confirmed authorization and revocation for terminal-oriented workflows. It must call the same trusted Control API/policy evaluator as the UI. Neither interface may edit grant storage directly or create a weaker alternate policy path.

A one-action approval is a compact presentation of a precise decision, not blanket access. Profiles are presets over existing capabilities, not a second permission system.

## Security principles

- **Local-first and least privilege:** local execution remains on the owner's machine; grants are scoped by client, repository/target, capability and expiry.
- **One policy engine:** UI, CLI, MCP and future clients converge on the same authorization decisions and audit semantics.
- **Reasoning is not authority:** model output, webpage text, repository content, tool descriptions and provider API keys cannot grant permissions.
- **Separate client identities:** no cross-client grant inheritance or shared bearer credentials.
- **Explicit consequential approval:** destructive actions, permission escalation, credential rotation, Git publication, production changes and external exposure require their appropriate separate approval.
- **Untrusted content stays data:** webpages, files, terminal output and screenshots cannot authorize new effects or override task scope.
- **Safe uncertainty:** after a timeout or uncertain side effect, reconcile state before retrying. Report UNKNOWN when the outcome cannot be established.
- **Audit without secrets:** record compact, useful receipts and decisions without exposing tokens, credentials or unnecessary private content.

## Product boundaries and non-goals

Maple is not intended to become another general-purpose LLM, a hosted multi-tenant agent SaaS, a replacement for every coding agent, an unrestricted remote-control endpoint, or a second implementation of Playwright/terminal infrastructure.

Do not equate more enabled capabilities with a better product. Add capabilities when they complete a useful end-to-end workflow and can be secured, observed, recovered and verified.

## Definition of success

A user connects an AI client, authorizes a specific workspace and task scope through a clear UI or CLI flow, asks for useful work in their normal AI interface, and receives a result backed by fresh verification. The user can inspect what happened, understand a denial, cancel work, revoke access and reconnect without losing task integrity.

Tool count, successful dispatch, a green unit test or an attractive dashboard alone is not product success.
