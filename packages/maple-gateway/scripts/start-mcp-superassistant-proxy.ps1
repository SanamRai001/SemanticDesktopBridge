# Starts the open-source MCP-SuperAssistant local proxy wired to Maple's full 50-tool stdio MCP server.
# After starting, install the "MCP SuperAssistant" Chrome/Edge extension and connect it to http://localhost:3006/sse.
$ErrorActionPreference = 'Stop'
$configPath = Join-Path $PSScriptRoot 'mcp-superassistant.config.json'
Write-Host "[Maple] Starting MCP-SuperAssistant Proxy on http://localhost:3006/sse using $configPath"
npx -y @srbhptl39/mcp-superassistant-proxy@latest --config $configPath --outputTransport sse --port 3006
