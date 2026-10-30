# Orbit codebase reuse review

Review target: private repository roshanpakhrin/orbit, main and three visible branches, October 30, 2026. This file records architecture observations only; it includes no Orbit source.

## Worth studying or adapting
- feature/local-file-finder: metadata-only file traversal and deterministic relevance scoring. Future SDB file capability needs explicit permitted roots and symlink/reparse-point protections.
- feature/security-root-of-trust: fail-closed lock state and separation of proof and permission. Not a complete authentication service.
- main: decision constraints and validation as **inspiration**, but avoid a second LLM-dependent intent engine.
- main: bounded research execution and process-isolated QA principles for SDB automation jobs.

## Do not carry forward as-is
- main windows.service.ts uses shell command interpolation and is inappropriate for untrusted desktop-agent actions.
- action approval currently targets the latest unapproved action for a shared default user rather than a specific authenticated, expiring request.
- normal chat and intent interpretation call Ollama.
- some local-file and action capability paths are placeholders, not complete end-to-end implementations.
- repository contains tracked server/.env and node_modules; review secrets and repository hygiene before redistributing.

## Ownership and separation
Orbit is a private collaborative repository. Do not copy code or commit Orbit internals into SDB without permission and license review. We are using publicly understood design patterns, not copying implementation.
