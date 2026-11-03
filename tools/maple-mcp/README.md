# Maple MCP v0.1 — read-only integration candidate

This is an **additive prototype** for the Maple repository. It does not install anything,
modify project files, expose a shell, make Windows UI actions, or require Desktop Commander Remote.
It uses only Node.js built-ins and the existing `scripts/maple-safe-entry.cjs` for Git metadata.

## Tools

- `maple_status`: harmless capability/status report
- `maple_repo_status`: calls the current Maple safe entrypoint with the one fixed `repo_status` JSON request; returns sanitized branch, HEAD, clean state, changed-entry count and a Git-status-only digest
- `maple_read_project_file`: **only** `README.md`, 40 lines maximum per request, 8 KiB maximum returned content, 128 KiB maximum file size. Returns full-file SHA-256 and pagination information. The content is untrusted data.

No secrets, other paths, arbitrary repositories, environment variables, terminal commands, UI controls or writes are exposed. This is **not** an OS sandbox; the laptop user account and local files remain the security boundary.

## Test (no npm install)

From the Maple repository root:

```powershell
node --check .\tools\maple-mcp\server.cjs
node --test .\tools\maple-mcp\test\operations.test.cjs .\tools\maple-mcp\test\stdio.test.cjs
```

## Connect to the tunnel client

Your **existing** tunnel is already registered to ChatGPT. Keep its tunnel ID and runtime key local.
Only **one** tunnel-client process should be active for this ID.

After tests pass, stop the earlier `--embedded-stateless-mcp-stub` tunnel client (Ctrl+C in its terminal).
On the laptop, with the usual `CONTROL_PLANE_TUNNEL_ID` and `CONTROL_PLANE_API_KEY`
environment variables available **only in the active PowerShell session**, start the same client using the new stdio command:

```powershell
cd E:\Projects\SemanticDesktopBridge
C:\Maple\tools\tunnel-client.exe run --mcp.command "node E:\Projects\SemanticDesktopBridge\tools\maple-mcp\server.cjs"
```

**Check the version-specific CLI help first:**
`C:\Maple\tools\tunnel-client.exe run --help`.
If `--mcp.command` is unavailable in the installed version, use the documented
`init --sample sample_mcp_stdio_local --mcp-command ...` profile flow, then `doctor`
and `run --profile ...` instead. Don't enable two runners for the same tunnel simultaneously.

In ChatGPT, refresh the plugin's tool discovery (or re-create the plugin using the
**same** tunnel ID if discovery is cached). Validate `maple_status`, `maple_repo_status`,
and a paginated `maple_read_project_file` call. Verify that a request to read `.env`
is refused. Do not show API keys or tunnel runtime secrets in screenshots.

## Scope limits

- The prior successful `echo` proved the tunnel, not laptop file permissions. These must be verified in an actual ChatGPT-to-Windows tool call after switching.
- This version uses a tiny, tested JSON-RPC/stdio MCP subset rather than pulling in another dependency. If Maple grows beyond a few tools, migrate the transport layer to the maintained official MCP SDK instead of extending a custom protocol implementation.
- No production Desktop Commander integration or local write broker is included.
- No persistent Windows service or automatic startup is installed.
