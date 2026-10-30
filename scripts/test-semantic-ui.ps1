# Read-only M1-B fixture tests; no input actions.
[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$fixture=Join-Path $root 'tests\fixtures\semantic-window.ps1'
$observe=Join-Path $PSScriptRoot 'observe-ui.ps1'
$p=$null
$checks=[Collections.Generic.List[object]]::new()
function Check([string]$name,[bool]$pass){$checks.Add([pscustomobject]@{case=$name;passed=$pass})}
try{
 $p=Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList @('-NoProfile','-STA','-File',('"'+$fixture+'"'),'-LifetimeMs','60000') -PassThru
 Start-Sleep -Milliseconds 1800
 $raw=& $observe -MaxDepth 3 -MaxNodes 70 -TimeoutMs 10000
 $view=$raw|ConvertFrom-Json
 if(-not $view.ok -or $view.observation.window.processId -ne $p.Id){
  Check 'fixture-foreground' $false
 }else{
  Check 'fixture-foreground' $true
  $snap=$view.observation
  $dups=@($snap.elements|Where-Object{$_.role -eq 'Button' -and $_.label -eq 'Demo Action'})
  Check 'duplicate-button-detection' ($dups.Count -eq 2 -and @($dups|Where-Object{-not $_.ambiguous -or $_.sameParentRoleLabelCount -ne 2}).Count -eq 0)
  Check 'window-identity' ($snap.window.handle -gt 0 -and $snap.window.processStartUtcTicks -gt 0 -and -not $snap.window.scopeApplied -and $null -eq $snap.window.scopeMatched)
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
}finally{
 if($null -ne $p){
  $target=Get-CimInstance Win32_Process -Filter "ProcessId=$($p.Id)" -ErrorAction SilentlyContinue
  if($target -and $target.Name -ieq 'powershell.exe' -and $target.CommandLine -like '*tests\fixtures\semantic-window.ps1*'){
   Stop-Process -Id $p.Id -Force -ErrorAction Stop
  }
  $p.Dispose()
 }
}
$failed=@($checks|Where-Object{-not $_.passed})
[pscustomobject]@{suite='m1b-semantic-readonly';passed=($checks.Count-$failed.Count);failed=$failed.Count;checks=@($checks.ToArray())}|ConvertTo-Json -Depth 5 -Compress
if($failed.Count){exit 1}
