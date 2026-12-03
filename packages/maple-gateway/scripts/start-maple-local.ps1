[CmdletBinding()]
param(
    [int]$HubPort = 47821,
    [int]$ControlPort = 47823,
    [int]$UiPort = 5173,
    [string]$StorePath = '',
    [string]$ChatGptClientId = 'chatgpt-tunnel',
    [string]$ChatGptTokenFile = '',
    [string]$TunnelBin = $(if ($env:MAPLE_TUNNEL_BIN) { $env:MAPLE_TUNNEL_BIN } else { 'C:\Maple\tools\tunnel-client.exe' }),
    [string]$ProfileName = 'maple-power-managed',
    [string]$ProfileDir = $(Join-Path $env:LOCALAPPDATA 'Maple\bridge\managed-profiles'),
    [switch]$EnableHttpDevWrites,
    [switch]$EnableFeedback,
    [switch]$EnableFeedbackRead,
    [switch]$NoTunnel,
    [switch]$NoUi,
    [switch]$NoBrowser
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ($EnableFeedbackRead -and (-not $EnableFeedback)) {
    throw 'enable_feedback_read_requires_enable_feedback'
}

$supervisorScript = Join-Path $PSScriptRoot 'unified-local-supervisor.cjs'
if (-not (Test-Path -LiteralPath $supervisorScript -PathType Leaf)) {
    throw "unified_supervisor_not_found:$supervisorScript"
}

# Prompt securely for the existing tunnel API key only when tunnel is enabled and env var is unset.
$clearedKey = $false
if (-not $NoTunnel -and [string]::IsNullOrWhiteSpace($env:CONTROL_PLANE_API_KEY)) {
    if ([Environment]::UserInteractive) {
        $secret = Read-Host 'Existing Maple runtime key (local only; press Enter to abort)' -AsSecureString
        $cred = [Management.Automation.PSCredential]::new('maple', $secret)
        $env:CONTROL_PLANE_API_KEY = $cred.GetNetworkCredential().Password
        Remove-Variable secret, cred -ErrorAction SilentlyContinue
        $clearedKey = $true
    }
    if ([string]::IsNullOrWhiteSpace($env:CONTROL_PLANE_API_KEY)) {
        throw 'runtime_key_missing:Set CONTROL_PLANE_API_KEY or pass -NoTunnel'
    }
}

$nodeArgs = @(
    $supervisorScript,
    '--hub-port', [string]$HubPort,
    '--control-port', [string]$ControlPort,
    '--ui-port', [string]$UiPort,
    '--chatgpt-client-id', $ChatGptClientId,
    '--tunnel-bin', $TunnelBin,
    '--profile', $ProfileName,
    '--profile-dir', $ProfileDir
)
if ($StorePath) { $nodeArgs += @('--store', $StorePath) }
if ($ChatGptTokenFile) { $nodeArgs += @('--chatgpt-token-file', $ChatGptTokenFile) }
if ($EnableHttpDevWrites) { $nodeArgs += '--enable-http-dev-writes' }
if ($EnableFeedback) { $nodeArgs += '--enable-feedback' }
if ($EnableFeedbackRead) { $nodeArgs += '--enable-feedback-read' }
if ($NoTunnel) { $nodeArgs += '--no-tunnel' }
if ($NoUi) { $nodeArgs += '--no-ui' }
if ($NoBrowser) { $nodeArgs += '--no-browser' }

$devWritesBanner = if ($EnableHttpDevWrites) { 'ENABLED (-EnableHttpDevWrites)' } else { 'READ-ONLY (pass -EnableHttpDevWrites to allow scoped edits/tests)' }
Write-Host "[Maple Unified] Dashboard: http://127.0.0.1:$UiPort | ChatGPT Dev Writes: $devWritesBanner"
Write-Host '[Maple Unified] Copy Control Center token safely (without displaying it): Get-Content "$env:LOCALAPPDATA\Maple\maple-control-bootstrap.token" -Raw | Set-Clipboard'

try {
    & node @nodeArgs
    exit [int]$LASTEXITCODE
} finally {
    if ($clearedKey) {
        [Environment]::SetEnvironmentVariable('CONTROL_PLANE_API_KEY', $null, 'Process')
    }
}
