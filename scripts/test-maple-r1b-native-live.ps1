# R1B: disposable, non-activating native window + 10 read-only WinApp observations.
# NEVER inspect the foreground app, change focus, send input or return WinApp raw trees.
[CmdletBinding()]
param([switch]$PermitOwnedReadOnlyFixture)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$repo=Split-Path -Parent $PSScriptRoot
$fixture=Join-Path $repo 'tests\fixtures\p4-inert-wpf-window.ps1'
$nodeCheck=Join-Path $PSScriptRoot 'test-maple-r1b-live-receipts.cjs'
$exe=Join-Path $env:LOCALAPPDATA 'Maple\tools\winappcli\v0.7.1\winapp.exe'
$readyFile=Join-Path $env:TEMP ('maple-p4-native-'+[guid]::NewGuid().ToString('N')+'.txt')
$child=$null;$childStartTicks=0L;$identity=$null;$samples=[Collections.Generic.List[object]]::new()
$timings=[Collections.Generic.List[int]]::new()
$result='FAILED';$reason='not_run';$phase='initial';$liveReceipt=$null
$fixtureProcessStopped=$true
$clock=[Diagnostics.Stopwatch]::StartNew()
if(-not ('MapleR1BWin32' -as [type])){
 Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class MapleR1BWin32 {
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hwnd);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr hwnd,StringBuilder builder,int max);
}
'@
}
function Read-OwnedIdentity([long]$handle,[int]$ownedProcessId) {
 $h=[IntPtr]::new($handle)
 if(-not [MapleR1BWin32]::IsWindow($h)){throw 'fixture_window_closed'}
 [uint32]$actualPid=0
 [void][MapleR1BWin32]::GetWindowThreadProcessId($h,[ref]$actualPid)
 if($actualPid -ne $ownedProcessId){throw 'fixture_owner_changed'}
 $p=Get-Process -Id $ownedProcessId -ErrorAction Stop
 $startTicks=[string]([long]$p.StartTime.ToUniversalTime().Ticks)
 $cls=[Text.StringBuilder]::new(160)
 [void][MapleR1BWin32]::GetClassName($h,$cls,160)
 if(-not $cls.ToString().StartsWith('HwndWrapper[',[StringComparison]::Ordinal)){
  throw 'unexpected_fixture_window_class'
 }
 if([MapleR1BWin32]::GetForegroundWindow() -eq $h){
  throw 'fixture_unexpectedly_foreground'
 }
 return @{pid=[int]$ownedProcessId;hwnd=[long]$handle;processStartTicks=$startTicks}
}
function Is-OwnedChild {
 if(-not $child){return $false}
 try{
  $p=Get-Process -Id $child.Id -ErrorAction Stop
  if($childStartTicks -le 0 -or [long]$p.StartTime.ToUniversalTime().Ticks -ne $childStartTicks){
   return $false
  }
  $cmd=Get-CimInstance Win32_Process -Filter ('ProcessId='+$child.Id) -ErrorAction Stop
  return $cmd.Name -ieq 'powershell.exe' -and
    $cmd.CommandLine -like '*p4-inert-wpf-window.ps1*' -and
    $cmd.CommandLine -like ('*'+$readyFile+'*')
 }catch{return $false}
}
try {
 if(-not $PermitOwnedReadOnlyFixture){throw 'explicit_fixture_read_switch_required'}
 foreach($p in @($fixture,$nodeCheck,$exe)){
  if(-not(Test-Path -LiteralPath $p -PathType Leaf)){throw 'required_local_file_missing'}
 }
 $phase='certificate_check'
 $sig=Get-AuthenticodeSignature -LiteralPath $exe
 if($sig.Status -ne 'Valid' -or -not $sig.SignerCertificate -or
    $sig.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation'){
  throw 'winapp_signature_not_verified'
 }
 $phase='fixture_launch'
 $child=Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList @(
  '-NoProfile','-NonInteractive','-STA','-WindowStyle','Hidden',
  '-File',('"'+$fixture+'"'),'-ReadyFile',('"'+$readyFile+'"'),'-LifetimeMs','30000'
 ) -WindowStyle Hidden -PassThru
 $childStartTicks=[long](Get-Process -Id $child.Id -ErrorAction Stop).StartTime.ToUniversalTime().Ticks
 for($i=0;$i -lt 60;$i++){
  if(Test-Path -LiteralPath $readyFile){break}
  if($child.HasExited){break}
  Start-Sleep -Milliseconds 100
 }
 if(-not(Test-Path -LiteralPath $readyFile)){throw 'fixture_not_ready'}
 $phase='fixture_identity'
 $phase='ready_handle_parse'
 $handle=[long]([IO.File]::ReadAllText($readyFile).Trim())
 $phase='read_window_identity'
 $identity=Read-OwnedIdentity $handle $child.Id
 $phase='verify_child_identity'
 if(-not (Is-OwnedChild)){throw 'fixture_process_not_owned'}
 $env:WINAPP_CLI_TELEMETRY_OPTOUT='1'
 for($i=0;$i -lt 10;$i++){
  $before=Read-OwnedIdentity $handle $child.Id
  if($before.processStartTicks -cne $identity.processStartTicks){throw 'fixture_process_replaced'}
  $sampleTime=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $t=[Diagnostics.Stopwatch]::StartNew()
  $phase='winapp_read'
  $responseText=(& $exe ui inspect -w $handle --depth 1 --json 2>$null | Out-String)
  $exit=$LASTEXITCODE
  $t.Stop()
  if($exit -ne 0){throw 'winapp_read_failure'}
  $phase='winapp_parse'
  $json=ConvertFrom-Json -InputObject $responseText
  $windows=@($json.windows)
  if($windows.Count -ne 1 -or [long]$windows[0].hwnd -ne $handle -or
    $null -eq $windows[0].elements){throw 'winapp_scope_or_schema_mismatch'}
  $after=Read-OwnedIdentity $handle $child.Id
  $phase='sample_collect'
  $samples.Add(@{
   expected=$identity;before=$before;after=$after
   winapp=@{windows=@(@{hwnd=$handle;elements=@()})}
   observedAtMs=$sampleTime
   nowMs=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  })
  $timings.Add([int]$t.ElapsedMilliseconds)
 }
 # Node receives only the fixture HWND/owner and a sanitized WinApp root,
 # never window title, content, raw element names or other desktop state.
 $phase='node_bridge'
 $payload=ConvertTo-Json -InputObject @($samples.ToArray()) -Compress -Depth 8
 $output=($payload | & node $nodeCheck | Out-String).Trim()
 $bridgeExit=$LASTEXITCODE
 $liveReceipt=ConvertFrom-Json -InputObject $output
 if($bridgeExit -ne 0){throw 'read_only_session_bridge_failed'}
 if($liveReceipt.status -ne 'PASSED' -or $liveReceipt.passed -ne 30){throw 'bridge_checks_failed'}
 $result='PASSED';$reason=$null
}catch{
 $msg=[string]$_.Exception.Message
 $allowed=@('explicit_fixture_read_switch_required','required_local_file_missing',
 'winapp_signature_not_verified','fixture_not_ready','fixture_window_closed',
 'fixture_owner_changed','unexpected_fixture_window_class',
 'fixture_unexpectedly_foreground','fixture_process_not_owned','fixture_process_replaced',
 'winapp_read_failure','winapp_scope_or_schema_mismatch',
 'read_only_session_bridge_failed','bridge_checks_failed')
 $reason=if($msg -in $allowed){$msg}else{'fixture_test_failed_at_'+$phase}
}finally{
 if(Is-OwnedChild){try{Stop-Process -Id $child.Id -Force -ErrorAction Stop}catch{}}
 if($child){
  try{$fixtureProcessStopped=[bool]$child.WaitForExit(1200)}catch{$fixtureProcessStopped=$false}
  $child.Dispose()
 }
 if(Test-Path -LiteralPath $readyFile){try{Remove-Item -LiteralPath $readyFile -Force}catch{}}
 if(-not $fixtureProcessStopped -or (Test-Path -LiteralPath $readyFile)){
  $result='FAILED';$reason='fixture_cleanup_incomplete'
 }
 $clock.Stop()
}
$values=@($timings.ToArray()|Sort-Object)
function Percentile([double]$ratio){
 if($values.Count -eq 0){return $null}
 return $values[[int]([math]::Ceiling($ratio*$values.Count)-1)]
}
[ordered]@{
 suite='maple-r1b-native-live';status=$result;errorCode=$reason
 reads=$samples.Count;liveBridgeChecks=$liveReceipt.passed
 bridgeFailedCount=[int]$liveReceipt.failed
 bridgeError=$liveReceipt.errorCode
 bridgeInputLength=$liveReceipt.inputLength
 bridgeInputFirstCode=$liveReceipt.firstCharCode
 bridgeInputLimited=$liveReceipt.exceededInputLimit
 p50WinAppMs=(Percentile 0.5);p95WinAppMs=(Percentile 0.95)
 totalWallMs=[int]$clock.ElapsedMilliseconds
 rawWindowDataReturned=$false;personalAppsInspected=$false
 fixtureActivationObserved=($reason -eq 'fixture_unexpectedly_foreground');inputAttempts=0
 fixtureCleaned=($fixtureProcessStopped -and -not (Test-Path -LiteralPath $readyFile))
 generalActEnabled=$false
}|ConvertTo-Json -Compress -Depth 4
if($result -ne 'PASSED'){exit 1}
