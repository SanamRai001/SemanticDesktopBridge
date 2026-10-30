# SDB Phase 1: read-only, bounded Windows UI Automation observation.
# No mouse/keyboard input. No screenshots. No text-field values.
[CmdletBinding()]
param(
    [ValidateRange(0, 5)][int]$MaxDepth = 3,
    [ValidateRange(1, 200)][int]$MaxNodes = 80
)
$ErrorActionPreference = 'Stop'
# Child-process stdout is UTF-8 so non-English UI control labels survive JSON transport.
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
if (-not ('SdbNativeWindow' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class SdbNativeWindow {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr handle, out uint processId);
}
'@
}
$handle = [SdbNativeWindow]::GetForegroundWindow()
if ($handle -eq [IntPtr]::Zero) { throw 'No foreground Windows window detected.' }
[uint32]$processId = 0
[void][SdbNativeWindow]::GetWindowThreadProcessId($handle, [ref]$processId)
$window = [System.Windows.Automation.AutomationElement]::FromHandle($handle)
if ($null -eq $window) { throw 'Foreground window is inaccessible to UI Automation.' }
$processName = 'unknown'
try { $processName = (Get-Process -Id $processId -ErrorAction Stop).ProcessName } catch {}
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$queue = [System.Collections.Generic.Queue[object]]::new()
$queue.Enqueue([pscustomobject]@{ element = $window; parent = $null; depth = 0 })
$elements = [System.Collections.Generic.List[object]]::new()
$skipped = 0
$nodeLimitReached = $false
$labelRoles = @('Button', 'MenuItem', 'TabItem', 'CheckBox', 'RadioButton')
while ($queue.Count -gt 0 -and $elements.Count -lt $MaxNodes) {
    $entry = $queue.Dequeue()
    try {
        $current = $entry.element.Current
        $role = [string]$current.ControlType.ProgrammaticName -replace '^ControlType\.', ''
        $isPassword = [bool]$current.IsPassword
        $label = $null
        if (-not $isPassword -and $labelRoles -contains $role) {
            $raw = [string]$current.Name
            if ($raw.Length -gt 80) { $raw = $raw.Substring(0, 80) }
            if ($raw) { $label = $raw }
        }
        $id = 'n' + $elements.Count
        $elements.Add([ordered]@{
            id = $id
            parentId = $entry.parent
            depth = [int]$entry.depth
            role = $role
            label = $label
            enabled = [bool]$current.IsEnabled
            focused = [bool]$current.HasKeyboardFocus
            offscreen = [bool]$current.IsOffscreen
        })
    } catch {
        $skipped++
        continue
    }
    if ($entry.depth -ge $MaxDepth) { continue }
    try {
        $child = $walker.GetFirstChild($entry.element)
        while ($null -ne $child -and ($elements.Count + $queue.Count) -lt $MaxNodes) {
            $queue.Enqueue([pscustomobject]@{
                element = $child
                parent = $id
                depth = ($entry.depth + 1)
            })
            $child = $walker.GetNextSibling($child)
        }
        if ($null -ne $child) { $nodeLimitReached = $true }
    } catch { $skipped++ }
}
$result = [ordered]@{
    schemaVersion = '0.1.0'
    snapshotId = [guid]::NewGuid().ToString('N')
    observedAtUtc = [DateTime]::UtcNow.ToString('o')
    source = 'windows-uia-control-view'
    window = [ordered]@{
        processName = $processName
        processId = [int]$processId
    }
    privacy = [ordered]@{
        screenshotsCaptured = $false
        fieldValuesRead = $false
        controlNames = 'action-controls-only'
        passwordFieldsRedacted = $true
    }
    limits = [ordered]@{ maxDepth = $MaxDepth; maxNodes = $MaxNodes }
    stats = [ordered]@{
        nodeCount = $elements.Count
        skippedNodes = $skipped
        truncated = ($nodeLimitReached -or $queue.Count -gt 0)
    }
    elements = @($elements.ToArray())
}
$result | ConvertTo-Json -Depth 8 -Compress
