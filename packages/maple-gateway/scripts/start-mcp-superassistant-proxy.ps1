# Starts the open-source MCP-SuperAssistant local proxy wired to Maple's full 50-tool stdio MCP server.
# After starting, install the "MCP SuperAssistant" Chrome/Edge extension and connect it to http://127.0.0.1:3006/mcp (HTTP-based streaming connection).
$ErrorActionPreference = 'Stop'
$configPath = Join-Path $PSScriptRoot 'mcp-superassistant.config.json'
Write-Host "[Maple] Starting MCP-SuperAssistant Proxy on http://127.0.0.1:3006/mcp using $configPath"
npx -y @srbhptl39/mcp-superassistant-proxy@latest --config $configPath --outputTransport streamableHttp --host 127.0.0.1 --port 3006 --healthEndpoint /healthz
