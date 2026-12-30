[CmdletBinding()]
param(
    [ValidateSet('Preview','Switch','Rollback')]
    [string]$Action = 'Preview',

    [string]$ReleaseName = 'maple-gateway-v0.2.0',
    [string]$RollbackRelease = 'w1-job-context-20261127',
    [string]$ReleaseRoot = $(Join-Path $env:LOCALAPPDATA 'Maple\release-candidates'),
    [string]$TunnelBin = $(if ($env:MAPLE_TUNNEL_BIN) { $env:MAPLE_TUNNEL_BIN } else { 'C:\Maple\tools\tunnel-client.exe' }),
    [string]$ProfileName = 'maple-power-managed',
    [string]$ProfileDir = $(Join-Path $env:LOCALAPPDATA 'Maple\bridge\managed-profiles'),

    [ValidateRange(1,16)]
    [int]$MaxActive = 4,

    [switch]$StageIfMissing,
    [switch]$EnableFeedback,
    [switch]$EnableFeedbackRead,
    [switch]$EnableTerminal,
    [switch]$DisableInitializationShim
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$pkgRoot = Split-Path -Parent $PSScriptRoot
$stageScript = Join-Path $PSScriptRoot 'stage-release.cjs'
$targetRelease = if ($Action -eq 'Rollback') { $RollbackRelease } else { $ReleaseName }
$targetDir = Join-Path $ReleaseRoot $targetRelease
$targetServer = Join-Path $targetDir 'server.cjs'
$stateDir = Join-Path $env:LOCALAPPDATA 'Maple\bridge\handover-gateway'
$leasePort = 47294

function Get-FileSha256([string]$Path) {
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
}

function Assert-OutsideMapleTunnel {
    $currentPid = $PID
    for ($depth = 0; $depth -lt 8; $depth++) {
        $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$currentPid" -ErrorAction SilentlyContinue
        if ($null -eq $proc) { break }
        if ($proc.Name -ieq 'tunnel-client.exe') {
            throw 'must_run_outside_maple_tunnel'
        }
        if ($proc.ParentProcessId -eq 0 -or $proc.ParentProcessId -eq $currentPid) { break }
        $currentPid = $proc.ParentProcessId
    }
}

function Get-RunningTunnels {
    return @(Get-CimInstance Win32_Process -Filter "Name='tunnel-client.exe'" -ErrorAction SilentlyContinue)
}

function Verify-ReleaseManifest([string]$Dir) {
    $manifestPath = Join-Path $Dir 'release-manifest.json'
    if (Test-Path -LiteralPath $manifestPath -PathType Leaf) {
        $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
        if ([string]$manifest.schema -notin @('maple.gateway-release/1', 'maple.gateway-release/2')) {
            throw "unsupported_manifest_schema:$($manifest.schema)"
        }
        foreach ($prop in $manifest.files.PSObject.Properties) {
            $relPath = $prop.Name -replace '/', '\'
            $full = Join-Path $Dir $relPath
            if (-not (Test-Path -LiteralPath $full -PathType Leaf)) {
                throw "missing_manifest_file:$($prop.Name)"
            }
            if ((Get-FileSha256 $full) -ne $prop.Value) {
                throw "manifest_hash_mismatch:$($prop.Name)"
            }
        }
        return [pscustomobject]@{
            kind = [string]$manifest.schema
            fileCount = [int]$manifest.fileCount
            toolCount = [int]$manifest.toolCount
        }
    }

    $legacyManifest = Join-Path $Dir 'candidate-manifest.json'
    if (Test-Path -LiteralPath $legacyManifest -PathType Leaf) {
        $m = Get-Content -LiteralPath $legacyManifest -Raw | ConvertFrom-Json
        return [pscustomobject]@{
            kind = [string]$m.schema
            fileCount = @($m.files.PSObject.Properties).Count
            toolCount = [int]$m.acceptance.toolCount
        }
    }

    throw "manifest_not_found:$Dir"
}

if ($EnableFeedbackRead -and (-not $EnableFeedback)) {
    throw 'enable_feedback_read_requires_enable_feedback'
}

if (-not (Test-Path -LiteralPath $targetDir -PathType Container)) {
    if ($Action -ne 'Rollback' -and $StageIfMissing) {
        $stageOut = & node $stageScript --out $targetDir
        if ($LASTEXITCODE -ne 0) {
            throw "stage_release_failed:$stageOut"
        }
    } else {
        throw "target_release_not_found:$targetDir (run: node `"$stageScript`" --out `"$targetDir`" or pass -StageIfMissing)"
    }
}

if (-not (Test-Path -LiteralPath $targetServer -PathType Leaf)) {
    throw "target_server_missing:$targetServer"
}

$manifestInfo = Verify-ReleaseManifest -Dir $targetDir
$tunnels = @(Get-RunningTunnels)
$tunnelBinPresent = Test-Path -LiteralPath $TunnelBin -PathType Leaf

if ($Action -eq 'Preview') {
    $previewObj = [pscustomobject]@{
        status = 'READY_FOR_OWNER_HANDOVER'
        action = $Action
        targetRelease = $targetRelease
        targetServer = $targetServer
        manifestSchema = $manifestInfo.kind
        fileCount = $manifestInfo.fileCount
        toolCount = $(if ($EnableTerminal) { $manifestInfo.toolCount + 1 } else { $manifestInfo.toolCount })
        rollbackRelease = $RollbackRelease
        rollbackAvailable = (Test-Path -LiteralPath (Join-Path $ReleaseRoot "$RollbackRelease\server.cjs") -PathType Leaf)
        tunnelBinPresent = $tunnelBinPresent
        activeTunnelCount = $tunnels.Count
        configuredMaxActive = $MaxActive
        feedbackEnabled = [bool]$EnableFeedback
        feedbackReadEnabled = [bool]$EnableFeedbackRead
        terminalEnabled = [bool]$EnableTerminal
        liveTunnelTouched = $false
    }
    $previewObj | ConvertTo-Json -Compress
    exit 0
}

Assert-OutsideMapleTunnel
if (-not [Environment]::UserInteractive) {
    throw 'interactive_local_terminal_required'
}
if (-not $tunnelBinPresent) {
    throw "tunnel_client_not_found:$TunnelBin"
}

Write-Output "OWNER HANDOVER: $Action -> $targetRelease (rollback: $RollbackRelease)"
Write-Output "Settings: MaxActive=$MaxActive Feedback=$([bool]$EnableFeedback) FeedbackRead=$([bool]$EnableFeedbackRead) Terminal=$([bool]$EnableTerminal)"
$confirm = Read-Host 'Type SWITCH to authorize this handover; anything else cancels'
if ($confirm -cne 'SWITCH') {
    throw 'owner_declined'
}

if ([string]::IsNullOrWhiteSpace($env:CONTROL_PLANE_API_KEY)) {
    $secret = Read-Host 'Existing Maple runtime key (local only)' -AsSecureString
    $cred = [Management.Automation.PSCredential]::new('maple', $secret)
    $env:CONTROL_PLANE_API_KEY = $cred.GetNetworkCredential().Password
    Remove-Variable secret, cred -ErrorAction SilentlyContinue
}
if ([string]::IsNullOrWhiteSpace($env:CONTROL_PLANE_API_KEY)) {
    throw 'runtime_key_missing'
}

if (@(Get-RunningTunnels).Count -gt 0) {
    Write-Output 'ACTION_REQUIRED: Press Ctrl+C in the OLD Maple terminal to stop the existing tunnel. Keep this NEW terminal open.'
    $cleared = $false
    for ($i = 0; $i -lt 120; $i++) {
        if (@(Get-RunningTunnels).Count -eq 0) { $cleared = $true; break }
        if ($i % 5 -eq 0) { Write-Output "WAITING_FOR_OLD_TUNNEL_EXIT (${i}s)" }
        Start-Sleep -Seconds 1
    }
    if (-not $cleared) { throw 'owner_handover_timeout_old_tunnel_still_running' }
}

$hold = $null
$envNames = @(
    'MAPLE_LONG_TASKS','MAPLE_DURABLE_JOBS','MAPLE_OWNER_TRANSPORT_GRANT','MAPLE_DC_PROJECT_ALPHA',
    'MAPLE_JOB_MAX_MS','MAPLE_JOB_LOG_BYTES','MAPLE_COOPERATIVE_DEV_SCHEDULING','MAPLE_JOB_MAX_ACTIVE',
    'MAPLE_FEEDBACK_ENABLED','MAPLE_FEEDBACK_READ_ENABLED','MAPLE_TERMINAL_ENABLED',
    'MCP_STDIO_SEND_INITIALIZED_NOTIFICATION'
)
$prior = @{}
foreach ($name in $envNames) { $prior[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }

try {
    $hold = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $leasePort)
    $hold.Server.ExclusiveAddressUse = $true
    $hold.Start(1)

    if (-not (Test-Path -LiteralPath $stateDir -PathType Container)) {
        New-Item -ItemType Directory -Path $stateDir -Force | Out-Null
    }

    $env:MAPLE_LONG_TASKS = '1'
    $env:MAPLE_DURABLE_JOBS = '1'
    $env:MAPLE_OWNER_TRANSPORT_GRANT = '1'
    $env:MAPLE_DC_PROJECT_ALPHA = '0'
    $env:MAPLE_JOB_MAX_MS = '86400000'
    $env:MAPLE_JOB_LOG_BYTES = '33554432'
    $env:MAPLE_COOPERATIVE_DEV_SCHEDULING = '1'
    $env:MAPLE_JOB_MAX_ACTIVE = [string]$MaxActive
    $env:MAPLE_FEEDBACK_ENABLED = if ($EnableFeedback) { '1' } else { '0' }
    $env:MAPLE_FEEDBACK_READ_ENABLED = if ($EnableFeedback -and $EnableFeedbackRead) { '1' } else { '0' }
    $env:MAPLE_TERMINAL_ENABLED = if ($EnableTerminal) { '1' } else { '0' }
    $env:MCP_STDIO_SEND_INITIALIZED_NOTIFICATION = if ($DisableInitializationShim) { 'false' } else { 'true' }

    $runId = [guid]::NewGuid().ToString('N')
    $argv = @(
        'run',
        '--profile', $ProfileName,
        '--profile-dir', $ProfileDir,
        '--mcp.command', ('node ' + $targetServer.Replace('\', '/')),
        '--mcp.stdio-failure-policy', 'exit',
        '--health.listen-addr', '127.0.0.1:0',
        '--health.url-file', (Join-Path $stateDir "$runId.txt"),
        '--pid.file', (Join-Path $stateDir "$runId.pid"),
        '--log.level', 'warn'
    )

    Write-Output "STARTING_MAPLE_GATEWAY release=$targetRelease; keep this terminal open (Ctrl+C to stop)."
    & $TunnelBin @argv | Out-Host
    exit [int]$LASTEXITCODE
} finally {
    if ($null -ne $hold) { try { $hold.Stop() } catch {} }
    foreach ($name in $envNames) { [Environment]::SetEnvironmentVariable($name, $prior[$name], 'Process') }
}
