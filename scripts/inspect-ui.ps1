# Windows UI Automation read-only observation, M1-B semantic metadata.
# Snapshot IDs and UIA pattern hints NEVER authorize execution.
[CmdletBinding()]
param(
 [ValidateRange(0,5)][int]$MaxDepth=3,
 [ValidateRange(1,200)][int]$MaxNodes=80,
 [ValidateRange(0,2147483647)][int]$ExpectedProcessId=0,
 [ValidateRange(0,[long]::MaxValue)][long]$ExpectedWindowHandle=0,
 [ValidateRange(0,[long]::MaxValue)][long]$ExpectedStartUtcTicks=0
)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
if(-not ('SdbNativeWindow' -as [type])){
 Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class SdbNativeWindow {
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr handle,out uint processId);
}
'@
}
# Exit codes are recognized by the parent wrapper; no user/app content in stderr.
$scopeProvided=($ExpectedProcessId -gt 0 -or $ExpectedWindowHandle -gt 0 -or $ExpectedStartUtcTicks -gt 0)
if($scopeProvided -and ($ExpectedProcessId -eq 0 -or $ExpectedWindowHandle -eq 0 -or $ExpectedStartUtcTicks -eq 0)){exit 41}
$handle=[SdbNativeWindow]::GetForegroundWindow()
if($handle -eq [IntPtr]::Zero){exit 42}
[uint32]$pidValue=0
[void][SdbNativeWindow]::GetWindowThreadProcessId($handle,[ref]$pidValue)
if($pidValue -eq 0){exit 42}
try {
 $process=Get-Process -Id $pidValue -ErrorAction Stop
 $started=[long]$process.StartTime.ToUniversalTime().Ticks
 $processName=[string]$process.ProcessName
} catch {exit 42}
$handleValue=[long]$handle.ToInt64()
if($scopeProvided -and ($ExpectedProcessId -ne [int]$pidValue -or
 $ExpectedWindowHandle -ne $handleValue -or $ExpectedStartUtcTicks -ne $started)){exit 41}
try {$window=[System.Windows.Automation.AutomationElement]::FromHandle($handle)}
catch {exit 42}
if($null -eq $window){exit 42}
$walker=[System.Windows.Automation.TreeWalker]::ControlViewWalker
$queue=[Collections.Generic.Queue[object]]::new()
$queue.Enqueue([pscustomobject]@{element=$window;parent=$null;depth=0;sibling=0})
$elements=[Collections.Generic.List[object]]::new()
$skipped=0
$nodeLimitReached=$false
$depthLimited=$false
$labelRoles=@('Button','MenuItem','TabItem','CheckBox','RadioButton')
# Narrow role-specific probes: no GetSupportedPatterns (expensive), and no ValuePattern.Current.Value.
$patterns=@{
 Button=@('Invoke')
 MenuItem=@('Invoke','ExpandCollapse')
 CheckBox=@('Toggle')
 RadioButton=@('SelectionItem')
 TabItem=@('SelectionItem')
 ComboBox=@('ExpandCollapse')
 TreeItem=@('ExpandCollapse','SelectionItem')
 Edit=@('Value')
}
$patternTokens=@{
 Invoke=[System.Windows.Automation.InvokePattern]::Pattern
 ExpandCollapse=[System.Windows.Automation.ExpandCollapsePattern]::Pattern
 Toggle=[System.Windows.Automation.TogglePattern]::Pattern
 SelectionItem=[System.Windows.Automation.SelectionItemPattern]::Pattern
 Value=[System.Windows.Automation.ValuePattern]::Pattern
}
while($queue.Count -gt 0 -and $elements.Count -lt $MaxNodes){
 $entry=$queue.Dequeue()
 try{
  $current=$entry.element.Current
  $role=([string]$current.ControlType.ProgrammaticName -replace '^ControlType\.','')
  $password=[bool]$current.IsPassword
  $label=$null
  if(-not $password -and $role -in $labelRoles){
   $name=[string]$current.Name
   if($name.Length -gt 80){$name=$name.Substring(0,80)}
   if($name){$label=$name}
  }
  $capabilities=@()
  if(-not $password -and $current.IsEnabled -and $patterns.ContainsKey($role)){
   foreach($p in $patterns[$role]){
    try{
     $patternObject=$null
     if($entry.element.TryGetCurrentPattern($patternTokens[$p],[ref]$patternObject)){$capabilities+= $p}
    } catch {$skipped++}
   }
  }
  $id='n'+$elements.Count
  $elements.Add([ordered]@{
   id=$id;parentId=$entry.parent;depth=[int]$entry.depth;siblingIndex=[int]$entry.sibling
   role=$role;label=$label;enabled=[bool]$current.IsEnabled
   focused=[bool]$current.HasKeyboardFocus;offscreen=[bool]$current.IsOffscreen
   password=$password;patterns=@($capabilities)
   sameParentRoleLabelCount=1;ambiguous=$false
  })
 }catch{$skipped++;continue}
 if($entry.depth -ge $MaxDepth){$depthLimited=$true;continue}
 try{
  $child=$walker.GetFirstChild($entry.element)
  $index=0
  while($null -ne $child -and ($elements.Count + $queue.Count) -lt $MaxNodes){
   $queue.Enqueue([pscustomobject]@{
    element=$child;parent=$id;depth=($entry.depth+1);sibling=$index
   })
   $index++
   $child=$walker.GetNextSibling($child)
  }
  if($null -ne $child){$nodeLimitReached=$true}
 }catch{$skipped++}
}
# Duplicate labels in the same parent/role are ambiguous; even unique labels are not durable target IDs.
$counts=@{}
foreach($n in $elements){
 if($null -eq $n.label){continue}
 $key=([string]$n.parentId)+'|'+$n.role+'|'+$n.label
 if(-not $counts.ContainsKey($key)){$counts[$key]=0}
 $counts[$key]++
}
foreach($n in $elements){
 if($null -eq $n.label){continue}
 $key=([string]$n.parentId)+'|'+$n.role+'|'+$n.label
 $n.sameParentRoleLabelCount=[int]$counts[$key]
 $n.ambiguous=($counts[$key] -gt 1)
}
# Check window identity again after sampling; do not return a stale/mixed-window tree.
$after=[SdbNativeWindow]::GetForegroundWindow()
[uint32]$afterPid=0
if($after -ne [IntPtr]::Zero){
 [void][SdbNativeWindow]::GetWindowThreadProcessId($after,[ref]$afterPid)
}
if($after -ne $handle -or $afterPid -ne $pidValue){exit 43}
try{
 $afterStarted=[long](Get-Process -Id $pidValue -ErrorAction Stop).StartTime.ToUniversalTime().Ticks
 if($afterStarted -ne $started){exit 43}
}catch{exit 43}
$result=[ordered]@{
 schemaVersion='0.2.0'
 snapshotId=[guid]::NewGuid().ToString('N')
 observedAtUtc=[DateTime]::UtcNow.ToString('o')
 source='windows-uia-control-view'
 window=[ordered]@{
  processName=$processName;processId=[int]$pidValue
  handle=$handleValue;processStartUtcTicks=$started
  scopeApplied=[bool]$scopeProvided
  scopeMatched=if($scopeProvided){($ExpectedProcessId -eq [int]$pidValue -and
   $ExpectedWindowHandle -eq $handleValue -and $ExpectedStartUtcTicks -eq $started)}else{$null}
 }
 privacy=[ordered]@{
  screenshotsCaptured=$false;fieldValuesRead=$false;controlNames='action-controls-only'
  passwordFieldsRedacted=$true;automationIdsRead=$false
 }
 limits=[ordered]@{maxDepth=$MaxDepth;maxNodes=$MaxNodes}
 stats=[ordered]@{
  nodeCount=$elements.Count;skippedNodes=$skipped
  truncated=($nodeLimitReached -or $queue.Count -gt 0)
  depthLimited=$depthLimited
 }
 elements=@($elements.ToArray())
}
$result|ConvertTo-Json -Depth 10 -Compress
