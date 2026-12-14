# Read-only M1-B fixture tests; no input actions.
[CmdletBinding()]
param([ValidateSet('WinForms','Wpf')][string]$FixtureKind='WinForms')
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$fixtureRelative=if($FixtureKind -eq 'Wpf'){'tests\fixtures\semantic-wpf-window.ps1'}else{'tests\fixtures\semantic-window.ps1'}
$fixture=Join-Path $root $fixtureRelative
$fixtureLeaf=Split-Path $fixture -Leaf
$expectedClassPrefix=if($FixtureKind -eq 'Wpf'){'HwndWrapper['}else{'WindowsForms10.Window.'}
$observe=Join-Path $PSScriptRoot 'observe-ui.ps1'
$p=$null
$checks=[Collections.Generic.List[object]]::new()
function Check([string]$name,[bool]$pass){$checks.Add([pscustomobject]@{case=$name;passed=$pass})}
try{
 $p=Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList @('-NoProfile','-STA','-File',('"'+$fixture+'"'),'-LifetimeMs','60000') -PassThru
 # The GUI process starting does not mean its HWND is ready or foreground.
 # Only observe the exact disposable fixture, never whichever user app has focus.
 if(-not ('SdbFixtureForegroundProbe' -as [type])){
  Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class SdbFixtureForegroundProbe {
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr handle, out uint processId);
 [DllImport("user32.dll", CharSet=CharSet.Auto)] public static extern int GetClassName(IntPtr handle, StringBuilder name, int maxCount);
}
'@
 }
 $ready=$false
 $candidate=$null
 for($attempt=0;$attempt -lt 40;$attempt++){
  Start-Sleep -Milliseconds 250
  $candidate=Get-Process -Id $p.Id -ErrorAction SilentlyContinue
  if(-not $candidate){break}
  $foreground=[SdbFixtureForegroundProbe]::GetForegroundWindow()
  [uint32]$foregroundPid=0
  if($foreground -ne [IntPtr]::Zero){
   [void][SdbFixtureForegroundProbe]::GetWindowThreadProcessId($foreground,[ref]$foregroundPid)
  }
  $foregroundClass=[Text.StringBuilder]::new(128)
  if($foreground -ne [IntPtr]::Zero){
   [void][SdbFixtureForegroundProbe]::GetClassName($foreground,$foregroundClass,128)
  }
  # The PowerShell host can temporarily own foreground before the WinForms form.
  if($candidate.MainWindowHandle -ne [IntPtr]::Zero -and
   $candidate.MainWindowHandle -eq $foreground -and $foregroundPid -eq $p.Id -and
   $foregroundClass.ToString().StartsWith($expectedClassPrefix,[StringComparison]::Ordinal)){
   $ready=$true
   break
  }
 }
 if(-not $ready){
  Check 'fixture-foreground' $false
 }else{
  $fixtureScope=@{
   ExpectedProcessId=[int]$candidate.Id
   ExpectedWindowHandle=[long]$candidate.MainWindowHandle.ToInt64()
   ExpectedStartUtcTicks=[long]$candidate.StartTime.ToUniversalTime().Ticks
  }
  $raw=& $observe @fixtureScope -MaxDepth 3 -MaxNodes 70 -TimeoutMs 10000
  $view=$raw|ConvertFrom-Json
  if(-not $view.ok -or $view.observation.window.processId -ne $p.Id){
   Check 'fixture-foreground' $false
  }else{
   Check 'fixture-foreground' $true
  $snap=$view.observation
  $dups=@($snap.elements|Where-Object{$_.role -eq 'Button' -and $_.label -eq 'Demo Action'})
  Check 'duplicate-button-detection' ($dups.Count -eq 2 -and @($dups|Where-Object{-not $_.ambiguous -or $_.sameParentRoleLabelCount -ne 2}).Count -eq 0)
  Check 'window-identity' ($snap.window.handle -gt 0 -and $snap.window.processStartUtcTicks -gt 0 -and $snap.window.scopeApplied -and $snap.window.scopeMatched)
  Check 'password-redaction' (-not $raw.Contains('DO_NOT_TRANSMIT_M1B_FIXTURE') -and -not $raw.Contains('SecretFixtureInput') -and @($snap.elements|Where-Object{$_.password -and ($_.label -or $_.patterns.Count -gt 0)}).Count -eq 0)
  Check 'discovered-affordances' (@($snap.elements|Where-Object{$_.role -eq 'Button' -and $_.patterns -contains 'Invoke'}).Count -ge 1)
  $expected=@{ExpectedProcessId=[int]$snap.window.processId;ExpectedWindowHandle=[long]$snap.window.handle;ExpectedStartUtcTicks=[long]$snap.window.processStartUtcTicks}
  $again=& $observe @expected -MaxDepth 2 -MaxNodes 40 -TimeoutMs 10000|ConvertFrom-Json
  Check 'matching-window-scope' ($again.ok -and $again.observation.window.scopeApplied -and $again.observation.window.scopeMatched)
  $wrong=$expected.Clone();$wrong.ExpectedProcessId=$expected.ExpectedProcessId+1
  $mismatch=& $observe @wrong -MaxDepth 2 -MaxNodes 40 -TimeoutMs 10000|ConvertFrom-Json
  Check 'wrong-process-rejection' (-not $mismatch.ok -and $mismatch.status -eq 'blocked' -and $mismatch.error.code -eq 'window_scope_mismatch' -and $null -eq $mismatch.observation)
  $wrong=$expected.Clone();$wrong.ExpectedWindowHandle=$expected.ExpectedWindowHandle+1
  $mismatch=& $observe @wrong -MaxDepth 2 -MaxNodes 40 -TimeoutMs 10000|ConvertFrom-Json
  Check 'wrong-handle-rejection' (-not $mismatch.ok -and $mismatch.error.code -eq 'window_scope_mismatch')
  $wrong=$expected.Clone();$wrong.ExpectedStartUtcTicks=$expected.ExpectedStartUtcTicks+1
  $mismatch=& $observe @wrong -MaxDepth 2 -MaxNodes 40 -TimeoutMs 10000|ConvertFrom-Json
  Check 'wrong-start-time-rejection' (-not $mismatch.ok -and $mismatch.error.code -eq 'window_scope_mismatch')
  $partial=& $observe -ExpectedProcessId $expected.ExpectedProcessId -MaxDepth 2 -MaxNodes 40 -TimeoutMs 10000|ConvertFrom-Json
  Check 'partial-scope-rejection' (-not $partial.ok -and $partial.error.code -eq 'window_scope_mismatch')
  }
 }
}finally{
 if($null -ne $p){
  $target=Get-CimInstance Win32_Process -Filter "ProcessId=$($p.Id)" -ErrorAction SilentlyContinue
  if($target -and $target.Name -ieq 'powershell.exe' -and $target.CommandLine -like "*$fixtureLeaf*"){
   Stop-Process -Id $p.Id -Force -ErrorAction Stop
  }
  $p.Dispose()
 }
}
$failed=@($checks|Where-Object{-not $_.passed})
[pscustomobject]@{suite=('m1b-semantic-readonly-'+$FixtureKind.ToLowerInvariant());passed=($checks.Count-$failed.Count);failed=$failed.Count;checks=@($checks.ToArray())}|ConvertTo-Json -Depth 5 -Compress
if($failed.Count){exit 1}
