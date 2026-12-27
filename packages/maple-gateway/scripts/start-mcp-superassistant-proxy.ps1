# Starts the open-source MCP-SuperAssistant local proxy bridged to Maple's live Hub (http://127.0.0.1:47821/mcp).
# After starting, install the "MCP SuperAssistant" Chrome/Edge extension and connect it to http://127.0.0.1:3006/mcp (HTTP-based streaming connection).
$ErrorActionPreference = 'Stop'
$configPath = Join-Path $PSScriptRoot 'mcp-superassistant.config.json'
if (-not $env:MAPLE_HUB_URL) { $env:MAPLE_HUB_URL = 'http://127.0.0.1:47821/mcp' }
if (-not $env:MAPLE_HUB_TOKEN_FILE) {
  $env:MAPLE_HUB_TOKEN_FILE = Join-Path $env:LOCALAPPDATA 'Maple\mcp-superassistant.token'
}
Write-Host "[Maple] Starting MCP-SuperAssistant Proxy on http://127.0.0.1:3006/mcp using $configPath"
npx -y @srbhptl39/mcp-superassistant-proxy@latest --config $configPath --outputTransport streamableHttp --host 127.0.0.1 --port 3006 --healthEndpoint /healthz
