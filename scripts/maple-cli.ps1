# Maple P1: read-only WinApp CLI facade. No command in this file invokes UI input.
# ChatGPT -> Desktop Commander -> this bounded local PowerShell CLI.
[CmdletBinding()]
param(
 [string]$Operation='inspect',
 [int]$ExpectedProcessId=0,
 [long]$ExpectedWindowHandle=0,
 [long]$ExpectedStartUtcTicks=0,
 [string]$Role='',
 [string]$Label='',
 [string]$TaskId='',
 [string]$ActionKind='',
 [string]$ExpectedOutcome='',
 [switch]$IncludeLabels,
 [switch]$DryRun,
 [int]$MaxNodes=40,
 [int]$MaxDepth=3,
 [int]$TimeoutMs=8000
)
$ErrorActionPreference='Stop'
$watch=[Diagnostics.Stopwatch]::StartNew()
$schema='maple.cli/0.1'
$winappVersion='0.7.1'
$readRoleList=@('Button','MenuItem','TabItem','CheckBox','RadioButton')
$maxRawBytes=196608
$maxResponseBytes=16384
$proc=$null
$result=[ordered]@{
 schemaVersion=$schema;operation=$Operation;status='BLOCKED';errorCode=$null
 snapshotId=$null;observedAtUtc=$null;source='winappcli'
 target=$null
 coverage=$null;elements=@();matchCount=$null;ambiguous=$null
 authorization='NOT_EVALUATED';execution='NONE';plan=$null;elapsedMs=0
}
function Fail([string]$reason){throw [InvalidOperationException]::new('MAPLE:'+ $reason)}
function Read-ForegroundIdentity {
 $hwnd=[MapleWin32]::GetForegroundWindow()
 if($hwnd -eq [IntPtr]::Zero){Fail 'foreground_unavailable'}
 [uint32]$foregroundPid=0
 [void][MapleWin32]::GetWindowThreadProcessId($hwnd,[ref]$foregroundPid)
 if($foregroundPid -le 0){Fail 'foreground_unavailable'}
 try{
  $process=Get-Process -Id $foregroundPid -ErrorAction Stop
  return [pscustomobject]@{
   pid=[int]$foregroundPid
   hwnd=[long]$hwnd.ToInt64()
   startUtcTicks=[long]$process.StartTime.ToUniversalTime().Ticks
  }
 }catch{Fail 'foreground_unavailable'}
}
function Assert-Identity($actual){
 if($actual.pid -ne $ExpectedProcessId -or
    $actual.hwnd -ne $ExpectedWindowHandle -or
    $actual.startUtcTicks -ne $ExpectedStartUtcTicks){Fail 'window_scope_mismatch'}
}
function Invoke-ReadOnlyWinapp([string]$path,[long]$handle,[int]$depth,[int]$deadline) {
 $process=[Diagnostics.Process]::new()
 $start=[Diagnostics.ProcessStartInfo]::new()
 $start.FileName=$path
 # Numeric handle/depth only. Untrusted role/label never enters command arguments.
 $start.Arguments='ui inspect -w '+$handle+' --depth '+$depth+' --json'
 $start.UseShellExecute=$false
 $start.CreateNoWindow=$true
 $start.RedirectStandardOutput=$true
 $start.RedirectStandardError=$true
 $start.EnvironmentVariables['WINAPP_CLI_TELEMETRY_OPTOUT']='1'
 $process.StartInfo=$start
 $output=[IO.MemoryStream]::new()
 try{
  if(-not $process.Start()){Fail 'adapter_start_failed'}
  # Concurrently drain stderr but NEVER return its untrusted content.
  $errorDrain=$process.StandardError.ReadToEndAsync()
  $bytes=New-Object byte[] 8192
  while($true){
   $remaining=[math]::Max(0,$deadline-[int]$watch.ElapsedMilliseconds)
   if($remaining -eq 0){Fail 'adapter_timeout'}
   $read=$process.StandardOutput.BaseStream.ReadAsync($bytes,0,$bytes.Length)
   if(-not $read.Wait($remaining)){Fail 'adapter_timeout'}
   $count=[int]$read.Result
   if($count -eq 0){break}
   if($output.Length+$count -gt $maxRawBytes){Fail 'adapter_output_limit'}
   $output.Write($bytes,0,$count)
  }
  $remaining=[math]::Max(0,$deadline-[int]$watch.ElapsedMilliseconds)
  if(-not $process.WaitForExit($remaining)){Fail 'adapter_timeout'}
  $remaining=[math]::Max(0,$deadline-[int]$watch.ElapsedMilliseconds)
  if(-not $errorDrain.Wait($remaining)){Fail 'adapter_stream_timeout'}
  if($process.ExitCode -ne 0){Fail 'adapter_failed'}
  return [Text.Encoding]::UTF8.GetString($output.ToArray())
 }finally{
  try{if(-not $process.HasExited){$process.Kill();[void]$process.WaitForExit(1500)}}catch{}
  $output.Dispose()
  $process.Dispose()
 }
}
function Safe-Label([string]$value){
 if(-not $IncludeLabels -or [string]::IsNullOrWhiteSpace($value)){return $null}
 if($value -match '(?i)(password|secret|api.?key|bearer|auth.?token|private.?key)'){return '[redacted]'}
 $clean=([regex]::Replace($value,'[\p{Cc}\p{Cf}]',' ')).Trim()
 if($clean.Length -gt 64){$clean=$clean.Substring(0,64)}
 return $clean
}
try{
 if($Operation -notin @('inspect','find','plan','act')){Fail 'unsupported_operation'}
 # There is no action dispatcher or approval service in P1.
 if($Operation -eq 'act' -and -not $DryRun){Fail 'action_execution_disabled'}
 if($MaxNodes -lt 1 -or $MaxNodes -gt 60 -or $MaxDepth -lt 1 -or $MaxDepth -gt 3 -or
    $TimeoutMs -lt 500 -or $TimeoutMs -gt 15000){Fail 'invalid_limits'}
 if($ExpectedProcessId -le 0 -or $ExpectedWindowHandle -le 0 -or $ExpectedStartUtcTicks -le 0){
  Fail 'scope_required'
 }
 if($Operation -ne 'inspect'){
  if($Role -notin $readRoleList -or [string]::IsNullOrWhiteSpace($Label) -or
     $Label.Length -gt 80 -or $Label -match '[\p{Cc}\p{Cf}]'){Fail 'invalid_selector'}
 }
 if($Operation -eq 'plan'){
  if($TaskId -notmatch '^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$'){Fail 'invalid_task_id'}
  if($ActionKind -notin @('Toggle','Select','Invoke') -or $ExpectedOutcome -notin @('Checked','Unchecked','Selected','DialogOpened','ControlStateChanged')){
   Fail 'invalid_plan_request'
  }
 }
 if(-not ('MapleWin32' -as [type])){
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class MapleWin32 {
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
}
'@
 }
 $initial=Read-ForegroundIdentity
 Assert-Identity $initial
 $exe=Join-Path $env:LOCALAPPDATA ('Maple\tools\winappcli\v'+$winappVersion+'\winapp.exe')
 if(-not (Test-Path -LiteralPath $exe -PathType Leaf)){Fail 'adapter_unavailable'}
 # Pinned version and vendor certificate; no user-supplied executable path.
 $sig=Get-AuthenticodeSignature -LiteralPath $exe
 if($sig.Status -ne 'Valid' -or -not $sig.SignerCertificate -or
    $sig.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation'){Fail 'adapter_untrusted'}
 $raw=Invoke-ReadOnlyWinapp $exe $ExpectedWindowHandle $MaxDepth $TimeoutMs
 $after=Read-ForegroundIdentity
 Assert-Identity $after
 try{$tree=ConvertFrom-Json -InputObject $raw -ErrorAction Stop}catch{Fail 'adapter_invalid_json'}
 if($null -eq $tree -or $null -eq $tree.windows){Fail 'adapter_invalid_schema'}
 $windows=@($tree.windows|Where-Object{[long]$_.hwnd -eq $ExpectedWindowHandle})
 if($windows.Count -ne 1){Fail 'adapter_wrong_window'}
 $window=$windows[0]
 if($null -eq $window.elements){Fail 'adapter_invalid_schema'}
 $q=[Collections.Generic.Queue[object]]::new()
 foreach($element in @($window.elements)){
  if($null -ne $element){$q.Enqueue([pscustomobject]@{node=$element;parentOutput=$null;depth=0})}
 }
 $visible=[Collections.Generic.List[object]]::new()
 $matched=[Collections.Generic.List[object]]::new()
 $visited=0
 $truncated=$false
 while($q.Count -gt 0){
  $entry=$q.Dequeue();$visited++
  if($visited -gt $MaxNodes){$truncated=$true;break}
  $node=$entry.node
  $roleText=[string]$node.type
  $nearestVisibleParent=$entry.parentOutput
  if($roleText -in $readRoleList){
   $name=[string]$node.name
   $id='n'+$visited
   $item=[ordered]@{
    id=$id;role=$roleText;label=(Safe-Label $name)
    depth=[int]$entry.depth;parentId=$entry.parentOutput
   }
   $visible.Add($item)
   $nearestVisibleParent=$id
   if($Operation -in @('find','plan','act') -and
      $roleText -ceq $Role -and [string]::Equals($name,$Label,[StringComparison]::Ordinal)){
    $matched.Add($item)
   }
  }
  if($entry.depth -lt $MaxDepth){
   foreach($child in @($node.children)){
    if($null -ne $child){$q.Enqueue([pscustomobject]@{node=$child;parentOutput=$nearestVisibleParent;depth=$entry.depth+1})}
   }
  }
 }
 $result.snapshotId=[guid]::NewGuid().ToString('N')
 $result.observedAtUtc=[DateTime]::UtcNow.ToString('o')
 $result.target=[ordered]@{pid=$initial.pid;hwnd=$initial.hwnd;processStartUtcTicks=$initial.startUtcTicks}
 $result.coverage=[ordered]@{
  maxDepth=$MaxDepth;maxNodes=$MaxNodes;truncated=$truncated
  depthBounded=$true;scannedNodes=[math]::Min($visited,$MaxNodes)
  disclosedRoles=@($readRoleList);labelsIncluded=[bool]$IncludeLabels
  contentsComplete=$false
 }
 if($Operation -eq 'inspect'){
  $result.status='OBSERVED'
  $result.elements=@($visible.ToArray())
 }else{
  $result.matchCount=$matched.Count
  $result.ambiguous=($matched.Count -gt 1)
  # Only candidates are returned, so their omitted ancestors are not addressable.
  foreach($candidate in $matched){$candidate.parentId=$null}
  $result.elements=@($matched.ToArray())
  if($matched.Count -gt 1){$result.status='AMBIGUOUS'}
  elseif($truncated){$result.status='INCOMPLETE'}
  elseif($matched.Count -eq 1){$result.status='CANDIDATE_ONLY'}
  else{$result.status='NOT_FOUND_IN_SCOPE'}
  if($Operation -eq 'plan'){
   . (Join-Path $PSScriptRoot 'maple-plan-policy.ps1')
   $context=[pscustomobject]@{
    target=$result.target
    snapshotId=$result.snapshotId
    observedAtUtc=$result.observedAtUtc
    matchCount=$matched.Count
    ambiguous=[bool]($matched.Count -gt 1)
    truncated=[bool]$truncated
    stopRequested=$false;userTakeover=$false;unexpectedDialog=$false;replayDetected=$false
   }
   $request=[pscustomobject]@{
    taskId=$TaskId;actionKind=$ActionKind;expectedOutcome=$ExpectedOutcome
    role=$Role;label=$Label;target=$result.target
   }
   $decision=Test-MaplePlanPolicy -Context $context -Request $request
   $result.status=[string]$decision.status
   $result.errorCode=[string]$decision.reason
   $result.authorization='NOT_AVAILABLE'
   $result.execution='NONE'
   $result.plan=$decision.plan
  }
  if($Operation -eq 'act'){
   $result.authorization='DENIED_NO_LOCAL_GRANT_BACKEND'
   $result.execution='NONE'
   $result.status='DRY_RUN_BLOCKED'
   $result.errorCode=if($matched.Count -gt 1){'ambiguous_selector'}elseif($truncated){'incomplete_scope'}else{'action_execution_disabled'}
  }
 }
 # Double check identity after parsing as well, to fail closed on focus changes.
 Assert-Identity (Read-ForegroundIdentity)
}catch{
 $message=[string]$_.Exception.Message
 $code='internal_error'
 if($message.StartsWith('MAPLE:',[StringComparison]::Ordinal)){
  $code=$message.Substring(6)
 }
 $result.status='BLOCKED'
 $result.errorCode=$code
 $result.snapshotId=$null
 $result.elements=@()
 $result.matchCount=$null
 $result.ambiguous=$null
 $result.coverage=$null
 $result.target=$null
 $result.plan=$null
 $result.authorization='DENIED'
}finally{
 $watch.Stop()
 $result.elapsedMs=[math]::Round($watch.Elapsed.TotalMilliseconds)
 $json=$result|ConvertTo-Json -Compress -Depth 12
 if([Text.Encoding]::UTF8.GetByteCount($json) -gt $maxResponseBytes){
  $json=([ordered]@{schemaVersion=$schema;operation=$Operation;status='BLOCKED';errorCode='response_output_limit';execution='NONE';elapsedMs=$result.elapsedMs}|ConvertTo-Json -Compress)
 }
 [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
 Write-Output $json
}
