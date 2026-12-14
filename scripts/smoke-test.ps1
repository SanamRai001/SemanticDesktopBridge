# Runs only read-only UIA observation; outputs counts and assertions, never labels.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$script = Join-Path $PSScriptRoot 'inspect-ui.ps1'
if (-not (Test-Path -LiteralPath $script)) { throw 'Inspector not found.' }
$raw = & $script -MaxDepth 2 -MaxNodes 40
$snapshot = $raw | ConvertFrom-Json
if ($snapshot.schemaVersion -ne '0.2.0') { throw 'Unexpected schema version.' }
if ($snapshot.source -ne 'windows-uia-control-view') { throw 'Unexpected source.' }
if ($snapshot.stats.nodeCount -lt 1 -or $snapshot.stats.nodeCount -gt 40) {
    throw 'Node bounds violated.'
}
if ($snapshot.privacy.fieldValuesRead -or $snapshot.privacy.screenshotsCaptured) {
    throw 'Privacy requirements violated.'
}
if ($snapshot.elements.Count -ne $snapshot.stats.nodeCount) {
    throw 'Node count mismatch.'
}
$ids = @($snapshot.elements | ForEach-Object { $_.id })
if (@($ids | Select-Object -Unique).Count -ne $ids.Count) {
    throw 'Duplicate snapshot-scoped node IDs.'
}
[pscustomobject]@{
    status = 'PASS'
    schemaVersion = $snapshot.schemaVersion
    nodes = $snapshot.stats.nodeCount
    skipped = $snapshot.stats.skippedNodes
    truncated = $snapshot.stats.truncated
    screenshotUsed = $snapshot.privacy.screenshotsCaptured
    valuesRead = $snapshot.privacy.fieldValuesRead
    jsonBytes = [Text.Encoding]::UTF8.GetByteCount([string]$raw)
} | ConvertTo-Json -Compress
