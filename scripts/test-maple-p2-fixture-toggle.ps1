# Maple P2 fixture-only controlled UIA proof. This is NOT a general action API.
# Only fixed synthetic CheckBox 'SyntheticOption' in a child WPF test fixture.
[CmdletBinding()]
param(
 [ValidateSet('Probe','Toggle')][string]$Mode='Probe',
 [ValidateRange(1,20)][int]$Trials=1,
 [switch]$PermitFixtureToggle,
 [switch]$PermitOwnedFixtureActivation
)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$repo=Split-Path -Parent $PSScriptRoot
$fixture=Join-Path $repo 'tests\fixtures\semantic-wpf-window.ps1'
$winapp=Join-Path $env:LOCALAPPDATA 'Maple\tools\winappcli\v0.7.1\winapp.exe'
$script:sideEffectAttemptCount=0
$script:ownedFixtureFocusAttempts=0
$script:unknown=$false
$script:checks=[Collections.Generic.List[object]]::new()
$p=$null
function Check([string]$name,[bool]$ok) {
 $script:checks.Add([pscustomobject]@{name=$name;pass=$ok})
 if(-not $ok){throw ('assertion_failed:'+$name)}
}
function Invoke-ExactWinapp([string]$verb,[long]$hwnd,[string]$action='') {
 $args=if($verb -eq 'search'){"ui search SyntheticOption -w $hwnd --json"}
 elseif($verb -eq 'focus'){"ui focus SyntheticOption -w $hwnd --json"}
 elseif($verb -eq 'invoke' -and $action -in @('toggle-on','toggle-off')){"ui invoke SyntheticOption -w $hwnd --action $action --json"}
 else{throw 'disallowed_winapp_command'}
 $start=[Diagnostics.ProcessStartInfo]::new()
 $start.FileName=$winapp;$start.Arguments=$args
 $start.UseShellExecute=$false;$start.CreateNoWindow=$true
 $start.RedirectStandardOutput=$true;$start.RedirectStandardError=$true
 $start.StandardOutputEncoding=[Text.Encoding]::UTF8
 $start.EnvironmentVariables['WINAPP_CLI_TELEMETRY_OPTOUT']='1'
 $proc=[Diagnostics.Process]::new();$proc.StartInfo=$start
 try {
  if(-not $proc.Start()){throw 'winapp_start_failed'}
  $outputTask=$proc.StandardOutput.ReadToEndAsync()
  $errorTask=$proc.StandardError.ReadToEndAsync()
  if(-not $proc.WaitForExit(8000)){throw 'winapp_timeout'}
  if(-not $outputTask.Wait(2000) -or -not $errorTask.Wait(2000)){throw 'winapp_stream_timeout'}
  $raw=[string]$outputTask.Result
  if([Text.Encoding]::UTF8.GetByteCount($raw) -gt 131072){throw 'winapp_output_limit'}
  if($proc.ExitCode -ne 0){throw 'winapp_returned_failure'}
  try{return (ConvertFrom-Json -InputObject $raw -ErrorAction Stop)}
  catch{throw 'winapp_invalid_json'}
 }finally{
  if($proc -and -not $proc.HasExited){try{$proc.Kill();[void]$proc.WaitForExit(1500)}catch{}}
  $proc.Dispose()
 }
}
if(-not ('MapleP2FixtureOnly' -as [type])){
 Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class MapleP2FixtureOnly {
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
 [DllImport("user32.dll",CharSet=CharSet.Auto)] public static extern int GetClassName(IntPtr hwnd,StringBuilder sb,int max);
}
'@
}
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
function Assert-FixtureIdentity([int]$expectedProcess,[long]$hwnd,[long]$startUtcTicks) {
 $proc=Get-Process -Id $expectedProcess -ErrorAction SilentlyContinue
 if(-not $proc){throw 'target_process_gone'}
 if([long]$proc.StartTime.ToUniversalTime().Ticks -ne $startUtcTicks){throw 'target_process_replaced'}
 $fg=[MapleP2FixtureOnly]::GetForegroundWindow()
 [uint32]$fgpid=0
 if($fg -ne [IntPtr]::Zero){[void][MapleP2FixtureOnly]::GetWindowThreadProcessId($fg,[ref]$fgpid)}
 if($fgpid -ne $expectedProcess -or $fg.ToInt64() -ne $hwnd){throw 'foreground_scope_mismatch'}
 $sb=[Text.StringBuilder]::new(120)
 [void][MapleP2FixtureOnly]::GetClassName($fg,$sb,120)
 if(-not $sb.ToString().StartsWith('HwndWrapper[',[StringComparison]::Ordinal)){throw 'fixture_class_mismatch'}
}
function Get-SyntheticCheckBox([long]$hwnd) {
 $root=[Windows.Automation.AutomationElement]::FromHandle([IntPtr]::new($hwnd))
 if($null -eq $root){throw 'fixture_ui_root_missing'}
 if([string]$root.Current.Name -cne 'SDB M1B Disposable WPF Window'){throw 'fixture_window_title_mismatch'}
 $cond=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::AutomationIdProperty,'SyntheticOption')
 $children=$root.FindAll([Windows.Automation.TreeScope]::Descendants,$cond)
 if($children.Count -ne 1){throw 'fixture_checkbox_not_unique'}
 $control=$children.Item(0)
 if($control.Current.ControlType -ne [Windows.Automation.ControlType]::CheckBox -or
    [string]$control.Current.Name -cne 'Sample Option' -or
    -not $control.Current.IsEnabled){throw 'fixture_checkbox_not_enabled_or_wrong_role'}
 try{
  $pattern=[Windows.Automation.TogglePattern]$control.GetCurrentPattern([Windows.Automation.TogglePattern]::Pattern)
  if($null -eq $pattern){throw 'no_toggle_pattern'}
  return [pscustomobject]@{element=$control;state=[string]$pattern.Current.ToggleState}
 }catch{throw 'fixture_toggle_pattern_unavailable'}
}
function Assert-WinappUniqueFixtureSelector([long]$hwnd) {
 $data=Invoke-ExactWinapp -verb 'search' -hwnd $hwnd
 if([int]$data.matchCount -ne 1){throw 'winapp_checkbox_search_ambiguous'}
 $match=@($data.matches)[0]
 $e=if($null -ne $match.element){$match.element}else{$match}
 if([string]$e.type -ne 'CheckBox' -or [string]$e.name -cne 'Sample Option'){
  throw 'winapp_checkbox_selector_mismatch'
 }
}
$state='BLOCKED';$code=$null;$verified=0;$completed=0;$probe=$false
$readiness=[ordered]@{polls=0;fixtureAlivePolls=0;fixtureHasWindowPolls=0;fixtureForegroundPolls=0}
try{
 if($Mode -eq 'Toggle' -and -not $PermitFixtureToggle){throw 'fixture_mutation_permission_required'}
 if(-not (Test-Path -LiteralPath $fixture -PathType Leaf)){throw 'fixture_not_found'}
 if(-not (Test-Path -LiteralPath $winapp -PathType Leaf)){throw 'winapp_not_found'}
 $signature=Get-AuthenticodeSignature -LiteralPath $winapp
 if($signature.Status -ne 'Valid' -or -not $signature.SignerCertificate -or
    $signature.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation'){throw 'winapp_signature_invalid'}
 $p=Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList @('-NoProfile','-STA','-File',('"'+$fixture+'"'),'-LifetimeMs','120000') -PassThru
 $ready=$false
 $foregroundStreak=0
 for($n=0;$n -lt 60;$n++){
  Start-Sleep -Milliseconds 250
  $readiness.polls++
  $info=Get-Process -Id $p.Id -ErrorAction SilentlyContinue
  if(-not $info){break}
  $readiness.fixtureAlivePolls++
  if($info.MainWindowHandle -eq [IntPtr]::Zero){continue}
  $readiness.fixtureHasWindowPolls++
  $fg=[MapleP2FixtureOnly]::GetForegroundWindow()
  if($info.MainWindowHandle -eq $fg){
   $readiness.fixtureForegroundPolls++
   $foregroundStreak++
   if($foregroundStreak -ge 3){$ready=$true;break}
  }else{$foregroundStreak=0}
 }
 if(-not $ready -and $PermitOwnedFixtureActivation){
  # Allow one focus attempt ONLY on this process-owned disposable WPF test window.
  $info=Get-Process -Id $p.Id -ErrorAction SilentlyContinue
  if(-not $info -or $info.MainWindowHandle -eq [IntPtr]::Zero){throw 'owned_fixture_window_missing'}
  $unfocusedHwnd=[long]$info.MainWindowHandle.ToInt64()
  [uint32]$actualOwner=0
  [void][MapleP2FixtureOnly]::GetWindowThreadProcessId($info.MainWindowHandle,[ref]$actualOwner)
  if($actualOwner -ne $p.Id){throw 'owned_fixture_pid_mismatch'}
  $windowClass=[Text.StringBuilder]::new(120)
  [void][MapleP2FixtureOnly]::GetClassName($info.MainWindowHandle,$windowClass,120)
  if(-not $windowClass.ToString().StartsWith('HwndWrapper[',[StringComparison]::Ordinal)){throw 'owned_fixture_class_mismatch'}
  $ownerBeforeFocus=Get-CimInstance Win32_Process -Filter "ProcessId=$($p.Id)" -ErrorAction SilentlyContinue
  if(-not $ownerBeforeFocus -or $ownerBeforeFocus.Name -ine 'powershell.exe' -or
      $ownerBeforeFocus.CommandLine -notlike '*semantic-wpf-window.ps1*'){throw 'owned_fixture_launch_not_verified'}
  $fixtureControl=Get-SyntheticCheckBox $unfocusedHwnd
  if($fixtureControl.state -ne 'Off'){throw 'owned_fixture_precondition_changed'}
  $script:ownedFixtureFocusAttempts++
  [void](Invoke-ExactWinapp -verb 'focus' -hwnd $unfocusedHwnd)
  Start-Sleep -Milliseconds 200
  Assert-FixtureIdentity ([int]$info.Id) $unfocusedHwnd ([long]$info.StartTime.ToUniversalTime().Ticks)
  $ready=$true
 }
 if(-not $ready){throw 'fixture_not_foreground_ready'}
 $expectedPid=[int]$info.Id
 $expectedHwnd=[long]$info.MainWindowHandle.ToInt64()
 $expectedStart=[long]$info.StartTime.ToUniversalTime().Ticks
 # Cross-check this PID belongs to the exact disposable fixture that this script launched.
 $owner=Get-CimInstance Win32_Process -Filter "ProcessId=$expectedPid" -ErrorAction Stop
 if($owner.Name -ine 'powershell.exe' -or $owner.CommandLine -notlike '*semantic-wpf-window.ps1*'){
  throw 'fixture_ownership_unknown'
 }
 Assert-FixtureIdentity $expectedPid $expectedHwnd $expectedStart
 $first=Get-SyntheticCheckBox $expectedHwnd
 Check 'initial-checkbox-is-off' ($first.state -eq 'Off')
 Assert-WinappUniqueFixtureSelector $expectedHwnd
 Check 'winapp-selector-is-exactly-one' $true
 # Negative baseline: exact foreground and process start guard cannot accept a forged handle.
 $wrongBlocked=$false
 try{Assert-FixtureIdentity $expectedPid ($expectedHwnd+1) $expectedStart}catch{$wrongBlocked=$true}
 Check 'wrong-hwnd-denied-before-input' $wrongBlocked
 $wrongStartBlocked=$false
 try{Assert-FixtureIdentity $expectedPid $expectedHwnd ($expectedStart+1)}catch{$wrongStartBlocked=$true}
 Check 'wrong-start-denied-before-input' $wrongStartBlocked
 Check 'no-input-during-probe' ($script:sideEffectAttemptCount -eq 0)
 $probe=$true
 if($Mode -eq 'Probe'){
  $state='PROBE_VERIFIED'
 }else{
  # Only the fixed synthetic fixture is ever actionable. No arbitrary target or selector args.
  $consumed=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
  for($i=1;$i -le $Trials;$i++){
   $trialId=('fixture-'+$i)
   if(-not $consumed.Add($trialId)){throw 'duplicate_fixture_trial'}
   Assert-FixtureIdentity $expectedPid $expectedHwnd $expectedStart
   $before=Get-SyntheticCheckBox $expectedHwnd
   if($before.state -ne 'Off'){throw 'unexpected_initial_state'}
   Assert-WinappUniqueFixtureSelector $expectedHwnd
   Assert-FixtureIdentity $expectedPid $expectedHwnd $expectedStart
   $script:sideEffectAttemptCount++
   $script:unknown=$true
   [void](Invoke-ExactWinapp -verb 'invoke' -hwnd $expectedHwnd -action 'toggle-on')
   Assert-FixtureIdentity $expectedPid $expectedHwnd $expectedStart
   $after=Get-SyntheticCheckBox $expectedHwnd
   if($after.state -ne 'On'){throw 'postcondition_on_not_observed'}
   $verified++
   # Reversion is a second explicit bounded action on the SAME synthetic control.
   Assert-WinappUniqueFixtureSelector $expectedHwnd
   Assert-FixtureIdentity $expectedPid $expectedHwnd $expectedStart
   $script:sideEffectAttemptCount++
   [void](Invoke-ExactWinapp -verb 'invoke' -hwnd $expectedHwnd -action 'toggle-off')
   Assert-FixtureIdentity $expectedPid $expectedHwnd $expectedStart
   $returned=Get-SyntheticCheckBox $expectedHwnd
   if($returned.state -ne 'Off'){throw 'postcondition_off_not_observed'}
   $verified++
   $completed++
   $script:unknown=$false
  }
  $state='FIXTURE_VERIFIED'
 }
}catch{
 $code=[string]$_.Exception.Message
 if($script:unknown){$state='UNKNOWN_AFTER_POSSIBLE_INPUT';$code='uncertain_effect_stop_no_retry'}
 else{$state='BLOCKED'}
}finally{
 if($p){
  $owner=Get-CimInstance Win32_Process -Filter "ProcessId=$($p.Id)" -ErrorAction SilentlyContinue
  if($owner -and $owner.Name -ieq 'powershell.exe' -and $owner.CommandLine -like '*semantic-wpf-window.ps1*'){
   Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
  }
  $p.Dispose()
 }
}
$failed=@($script:checks | Where-Object{-not $_.pass})
$result=[ordered]@{
 suite='maple-p2-fixture-toggle-only'
 mode=$Mode;status=$state;errorCode=$code
 requestedTrials=$Trials;completedTrials=$completed
 postconditionsVerified=$verified
 fixtureOnly=$true;executedUserAppAction=$false
 attemptedFixtureUIAOperations=$script:sideEffectAttemptCount
 ownedFixtureFocusAttempts=$script:ownedFixtureFocusAttempts
 probePassed=$probe
 fixtureReadiness=$readiness
 checksPassed=$script:checks.Count-$failed.Count
 checksFailed=$failed.Count
}
$result|ConvertTo-Json -Compress -Depth 5
if($state -notin @('PROBE_VERIFIED','FIXTURE_VERIFIED') -or $failed.Count -gt 0){exit 1}
