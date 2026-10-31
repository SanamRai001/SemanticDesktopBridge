# Maple P4: TEST-ONLY Windows target-scope and synthetic metadata freshness checks.
# Creates a tiny offscreen, non-activating WPF window; NO input, screenshot, display change or real-app inspection.
[CmdletBinding()]
param([switch]$PermitSafeNativeFixture)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$repo=Split-Path -Parent $PSScriptRoot
$fixture=Join-Path $repo 'tests\fixtures\p4-inert-wpf-window.ps1'
$readObserver=Join-Path $PSScriptRoot 'observe-ui.ps1'
$maple=Join-Path $PSScriptRoot 'maple-cli.ps1'
$checks=[Collections.Generic.List[object]]::new()
$child=$null;$expectedProcess=0;$expectedStart=0L;$expectedHandle=0L
$readyFile=Join-Path $env:TEMP ('maple-p4-native-'+[guid]::NewGuid().ToString('N')+'.txt')
$state='BLOCKED';$reason=$null;$fixtureCleaned=$false
function Check([string]$name,[bool]$ok) {
 $checks.Add([pscustomobject]@{name=$name;passed=[bool]$ok})
 if(-not $ok){throw ('assertion_failed:'+ $name)}
}
if(-not ('MapleP4ReadOnlyNative' -as [type])){
 Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class MapleP4ReadOnlyNative {
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hwnd);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr hwnd,StringBuilder builder,int max);
 [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr hwnd);
}
'@
}
function Test-P4Metadata($reference,$current,[datetime]$utc) {
 $response=[ordered]@{reason='invalid_metadata';execution='NONE';granted=$false}
 try{
  if($null -eq $reference -or $null -eq $current){return [pscustomobject]$response}
  if([bool]$current.stopRequested){$response.reason='stop_requested'}
  elseif([bool]$current.userTakeover){$response.reason='user_takeover'}
  elseif([bool]$current.unexpectedModal){$response.reason='unexpected_modal'}
  elseif([long]$reference.pid -le 0 -or [long]$reference.hwnd -le 0 -or
    [long]$reference.processStartUtcTicks -le 0 -or
    [long]$reference.pid -ne [long]$current.pid -or [long]$reference.hwnd -ne [long]$current.hwnd -or
    [long]$reference.processStartUtcTicks -ne [long]$current.processStartUtcTicks){
    $response.reason='target_identity_changed'
  }
  elseif([int]$reference.dpi -le 0 -or [int]$current.dpi -le 0){
    $response.reason='dpi_unavailable'
  }
  elseif([int]$reference.dpi -ne [int]$current.dpi){
    $response.reason='dpi_changed'
  }
  elseif([string]$reference.boundsToken -cne [string]$current.boundsToken){
    $response.reason='viewport_changed'
  }
  else{
    $t=[datetime]::Parse([string]$reference.observedUtc,
      [Globalization.CultureInfo]::InvariantCulture,
      [Globalization.DateTimeStyles]::RoundtripKind).ToUniversalTime()
    $age=($utc.ToUniversalTime()-$t).TotalMilliseconds
    if($age -lt -250 -or $age -gt 2000){$response.reason='snapshot_stale'}
    elseif(-not [bool]$current.isForeground){$response.reason='foreground_lost'}
    else{$response.reason='METADATA_MATCH_TEST_ONLY'}
  }
 }catch{$response.reason='invalid_metadata'}
 return [pscustomobject]$response
}
function Copy-P4Object($obj){return ($obj|ConvertTo-Json -Depth 7|ConvertFrom-Json)}
function Owned-ChildStillSame {
 if($null -eq $child){return $false}
 try{
  $proc=Get-Process -Id $child.Id -ErrorAction Stop
  if($expectedStart -gt 0 -and [long]$proc.StartTime.ToUniversalTime().Ticks -ne $expectedStart){return $false}
  $meta=Get-CimInstance Win32_Process -Filter "ProcessId=$($child.Id)" -ErrorAction Stop
  return $meta.Name -ieq 'powershell.exe' -and
    $meta.CommandLine -like '*p4-inert-wpf-window.ps1*'
 }catch{return $false}
}
try{
 if(-not $PermitSafeNativeFixture){throw 'explicit_safe_fixture_switch_required'}
 Check 'fixture-is-present' (Test-Path -LiteralPath $fixture -PathType Leaf)
 Check 'observers-present' ((Test-Path -LiteralPath $readObserver -PathType Leaf) -and
   (Test-Path -LiteralPath $maple -PathType Leaf))
 $foregroundBefore=[MapleP4ReadOnlyNative]::GetForegroundWindow()
 $child=Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList @(
   '-NoProfile','-NonInteractive','-STA','-WindowStyle','Hidden',
   '-File',('"'+$fixture+'"'),'-ReadyFile',('"'+$readyFile+'"'),'-LifetimeMs','20000'
 ) -WindowStyle Hidden -PassThru
 $hasReady=$false
 for($n=0;$n -lt 60;$n++){
  Start-Sleep -Milliseconds 100
  if(Test-Path -LiteralPath $readyFile -PathType Leaf){$hasReady=$true;break}
  if($child.HasExited){break}
 }
 if(-not $hasReady){throw 'inert_fixture_not_ready'}
 $handleText=[IO.File]::ReadAllText($readyFile).Trim()
 if(-not [long]::TryParse($handleText,[ref]$expectedHandle) -or $expectedHandle -le 0){
  throw 'invalid_fixture_handle'
 }
 $info=Get-Process -Id $child.Id -ErrorAction Stop
 $expectedProcess=[int]$info.Id
 $expectedStart=[long]$info.StartTime.ToUniversalTime().Ticks
 Check 'fixture-owned-process-confirmed' (Owned-ChildStillSame)
 $handle=[IntPtr]::new($expectedHandle)
 Check 'fixture-hwnd-live' ([MapleP4ReadOnlyNative]::IsWindow($handle))
 [uint32]$windowPid=0
 [void][MapleP4ReadOnlyNative]::GetWindowThreadProcessId($handle,[ref]$windowPid)
 Check 'fixture-hwnd-process-owner' ($windowPid -eq $expectedProcess)
 $class=[Text.StringBuilder]::new(160)
 [void][MapleP4ReadOnlyNative]::GetClassName($handle,$class,160)
 Check 'fixture-wpf-window-class' ($class.ToString().StartsWith('HwndWrapper[',[StringComparison]::Ordinal))
 $fg=[MapleP4ReadOnlyNative]::GetForegroundWindow()
 Check 'inert-fixture-did-not-take-foreground' ($fg -ne $handle -and $fg -ne [IntPtr]::Zero)
 $dpi=[int][MapleP4ReadOnlyNative]::GetDpiForWindow($handle)
 Check 'dpi-metadata-readable' ($dpi -ge 96 -and $dpi -le 768)
 $fixedNow=[datetime]::UtcNow
 $reference=[pscustomobject]@{
  pid=$expectedProcess;hwnd=$expectedHandle;processStartUtcTicks=$expectedStart
  dpi=$dpi;boundsToken='synthetic-bounds-token'
  observedUtc=$fixedNow.AddMilliseconds(-100).ToString('o')
 }
 $current=Copy-P4Object $reference
 $current|Add-Member -NotePropertyName isForeground -NotePropertyValue $true
 $current|Add-Member -NotePropertyName stopRequested -NotePropertyValue $false
 $current|Add-Member -NotePropertyName userTakeover -NotePropertyValue $false
 $current|Add-Member -NotePropertyName unexpectedModal -NotePropertyValue $false
 function Reason($original,$candidate,$clock) {return (Test-P4Metadata $original $candidate $clock).reason}
 $allow=Test-P4Metadata $reference $current $fixedNow
 Check 'matching-metadata-never-authorizes-input' ($allow.reason -eq 'METADATA_MATCH_TEST_ONLY' -and
   $allow.execution -eq 'NONE' -and -not $allow.granted)
 $c=Copy-P4Object $current;$c.isForeground=$false
 Check 'foreground-loss-denied-synthetic' ((Reason $reference $c $fixedNow) -eq 'foreground_lost')
 $c=Copy-P4Object $current;$c.hwnd++
 Check 'changed-hwnd-denied-synthetic' ((Reason $reference $c $fixedNow) -eq 'target_identity_changed')
 $c=Copy-P4Object $current;$c.pid++
 Check 'changed-pid-denied-synthetic' ((Reason $reference $c $fixedNow) -eq 'target_identity_changed')
 $c=Copy-P4Object $current;$c.processStartUtcTicks++
 Check 'changed-process-start-denied-synthetic' ((Reason $reference $c $fixedNow) -eq 'target_identity_changed')
 $c=Copy-P4Object $current;$c.dpi=($dpi+24)
 Check 'dpi-change-denied-synthetic' ((Reason $reference $c $fixedNow) -eq 'dpi_changed')
 $c=Copy-P4Object $current;$c.boundsToken='synthetic-reposition'
 Check 'viewport-change-denied-synthetic' ((Reason $reference $c $fixedNow) -eq 'viewport_changed')
 $c=Copy-P4Object $current;$c.unexpectedModal=$true
 Check 'modal-interrupt-denied-synthetic' ((Reason $reference $c $fixedNow) -eq 'unexpected_modal')
 $c=Copy-P4Object $current;$c.userTakeover=$true
 Check 'takeover-denied-synthetic' ((Reason $reference $c $fixedNow) -eq 'user_takeover')
 $c=Copy-P4Object $current;$c.stopRequested=$true
 Check 'stop-denied-synthetic' ((Reason $reference $c $fixedNow) -eq 'stop_requested')
 Check 'expired-metadata-denied-synthetic' ((Reason $reference $current ($fixedNow.AddSeconds(3))) -eq 'snapshot_stale')
 Check 'future-metadata-denied-synthetic' ((Reason $reference $current ($fixedNow.AddSeconds(-1))) -eq 'snapshot_stale')
 $c=Copy-P4Object $current;$c.dpi=0
 Check 'unavailable-dpi-denied-synthetic' ((Reason $reference $c $fixedNow) -eq 'dpi_unavailable')
 $actualCurrent=Copy-P4Object $current
 $actualCurrent.isForeground=([MapleP4ReadOnlyNative]::GetForegroundWindow() -eq $handle)
 Check 'live-inert-window-rejected-by-metadata-policy' ((Reason $reference $actualCurrent $fixedNow) -eq 'foreground_lost')
 $obsRaw=& $readObserver -MaxDepth 1 -MaxNodes 10 -TimeoutMs 4000 -ExpectedProcessId $expectedProcess -ExpectedWindowHandle $expectedHandle -ExpectedStartUtcTicks $expectedStart
 $obs=ConvertFrom-Json -InputObject ([string]$obsRaw) -ErrorAction Stop
 Check 'production-sdb-rejects-nonforeground-owned-window' (
  $obs.status -eq 'blocked' -and $obs.error.code -eq 'window_scope_mismatch' -and
  $null -eq $obs.observation -and $obs.worker.exited)
 $mapleRaw=& $maple -Operation inspect -ExpectedProcessId $expectedProcess -ExpectedWindowHandle $expectedHandle -ExpectedStartUtcTicks $expectedStart
 $inspect=ConvertFrom-Json -InputObject ([string]$mapleRaw) -ErrorAction Stop
 Check 'maple-cli-rejects-nonforeground-owned-window' (
  $inspect.status -eq 'BLOCKED' -and $inspect.errorCode -eq 'window_scope_mismatch' -and
  @($inspect.elements).Count -eq 0 -and $inspect.execution -eq 'NONE')
 $actRaw=& $maple -Operation act -ExpectedProcessId $expectedProcess -ExpectedWindowHandle $expectedHandle -ExpectedStartUtcTicks $expectedStart -Role CheckBox -Label 'Sample Option'
 $act=ConvertFrom-Json -InputObject ([string]$actRaw) -ErrorAction Stop
 Check 'production-act-remains-disabled' ($act.status -eq 'BLOCKED' -and
  $act.errorCode -eq 'action_execution_disabled' -and $act.execution -eq 'NONE')
 # Close ONLY the known child fixture. Never interact with or inspect another app.
 Check 'before-termination-still-owned' (Owned-ChildStillSame)
 Stop-Process -Id $expectedProcess -Force -ErrorAction Stop
 [void]$child.WaitForExit(2000)
 Check 'owned-fixture-process-terminated' ($child.HasExited)
 [uint32]$afterOwner=0
 $windowAlive=[MapleP4ReadOnlyNative]::IsWindow($handle)
 if($windowAlive){[void][MapleP4ReadOnlyNative]::GetWindowThreadProcessId($handle,[ref]$afterOwner)}
 Check 'closed-window-identity-invalidated' (-not $windowAlive -or $afterOwner -ne $expectedProcess)
 $staleRaw=& $maple -Operation inspect -ExpectedProcessId $expectedProcess -ExpectedWindowHandle $expectedHandle -ExpectedStartUtcTicks $expectedStart
 $staleReply=ConvertFrom-Json -InputObject ([string]$staleRaw) -ErrorAction Stop
 Check 'maple-rejects-closed-fixture-identity' ($staleReply.status -eq 'BLOCKED' -and
  $null -eq $staleReply.target -and @($staleReply.elements).Count -eq 0 -and
  $staleReply.execution -eq 'NONE')
 $state='NATIVE_NEGATIVE_GATES_VERIFIED'
}catch{
 $message=[string]$_.Exception.Message
 $reason=if($message -match '^(?:assertion_failed:|explicit_safe_fixture_switch_required|inert_fixture_not_ready|invalid_fixture_handle)'){$message}else{'native_test_failed'}
 $state='BLOCKED'
}finally{
 if($child){
  if(Owned-ChildStillSame){
   try{Stop-Process -Id $child.Id -Force -ErrorAction Stop}catch{}
  }
  try{[void]$child.WaitForExit(1800)}catch{}
  $child.Dispose()
 }
 if(Test-Path -LiteralPath $readyFile -PathType Leaf){
  try{Remove-Item -LiteralPath $readyFile -Force -ErrorAction Stop}catch{}
 }
 $fixtureCleaned= -not (Test-Path -LiteralPath $readyFile)
}
# Do not expose the foreground application's identity, UI content, raw window title or values.
$failed=@($checks|Where-Object{-not $_.passed})
[ordered]@{
 suite='maple-p4-native-readonly-negative'
 status=$state;errorCode=$reason;checksPassed=$checks.Count-$failed.Count
 checksFailed=$failed.Count;fixtureCleanup=$fixtureCleaned
 windowsInputAttempts=0;displayChanges=0;lockedDesktop=$false
 realDpiChangeTested=$false;realTakeoverTested=$false
 checks=@($checks.ToArray())
}|ConvertTo-Json -Compress -Depth 5
if($state -ne 'NATIVE_NEGATIVE_GATES_VERIFIED' -or $failed.Count){exit 1}
