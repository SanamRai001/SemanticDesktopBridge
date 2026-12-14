# Maple P4: disposable WPF UIA peer stall; no focus, input, user app or system changes.
[CmdletBinding()]
param([switch]$PermitSafeProviderFixture)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$fixture=Join-Path (Split-Path -Parent $PSScriptRoot) 'tests\fixtures\p4-slow-wpf-provider.ps1'
$dir=$null;$hostProc=$null;$hostStart=0L;$h=0L
$checks=[Collections.Generic.List[object]]::new()
$probes=[Collections.Generic.List[object]]::new()
$code=$null;$status='BLOCKED'
function Check([string]$name,[bool]$pass) {
 $checks.Add([pscustomobject]@{name=$name;passed=$pass})
 if(-not $pass){throw ('assertion_failed:'+$name)}
}
if(-not ('MapleP4SlowOwner' -as [type])){
 Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class MapleP4SlowOwner {
 [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
'@
}
function Is-OwnedProcess($proc,[string]$mode,[long]$startTicks=0){
 if($null -eq $proc){return $false}
 try{
  $p=Get-Process -Id $proc.Id -ErrorAction Stop
  if($startTicks -gt 0 -and [long]$p.StartTime.ToUniversalTime().Ticks -ne $startTicks){return $false}
  $c=Get-CimInstance Win32_Process -Filter "ProcessId=$($proc.Id)" -ErrorAction Stop
  return ($c.Name -ieq 'powershell.exe' -and $c.CommandLine -like '*p4-slow-wpf-provider.ps1*' -and
    $c.CommandLine -like "*-Mode $mode*")
 }catch{return $false}
}
function Start-Probe([int]$timeoutMs,[int]$sequence,[bool]$awaitProviderEntry=$false){
 $out=Join-Path $dir ('probe-'+$sequence+'.out')
 $err=Join-Path $dir ('probe-'+$sequence+'.err')
 $argv=@('-NoProfile','-NonInteractive','-STA','-File',('"'+$fixture+'"'),'-Mode','Probe',
   '-FixtureDir',('"'+$dir+'"'),'-ExpectedProcessId',"$($hostProc.Id)",
   '-ExpectedHandle',"$h",'-ExpectedStartUtcTicks',"$hostStart")
 $proc=Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList $argv -WindowStyle Hidden -RedirectStandardOutput $out -RedirectStandardError $err -PassThru
 $startTicks=[long](Get-Process -Id $proc.Id).StartTime.ToUniversalTime().Ticks
 $probes.Add([pscustomobject]@{process=$proc;start=$startTicks})
 $timedOut=$false;$entryObserved=$false
 if($awaitProviderEntry){
  $clock=[Diagnostics.Stopwatch]::StartNew()
  while($clock.Elapsed.TotalMilliseconds -lt $timeoutMs){
   if(Test-Path -LiteralPath (Join-Path $dir 'entered.txt') -PathType Leaf){$entryObserved=$true;break}
   if($proc.HasExited){break}
   Start-Sleep -Milliseconds 40
  }
  if($entryObserved){Start-Sleep -Milliseconds 250}
  if(-not $proc.HasExited){
   $timedOut=$true
   if(Is-OwnedProcess $proc 'Probe' $startTicks){Stop-Process -Id $proc.Id -Force -ErrorAction Stop}
   else{throw 'probe_ownership_lost'}
   [void]$proc.WaitForExit(1600)
  }
 }elseif(-not $proc.WaitForExit($timeoutMs)){
  $timedOut=$true
  if(Is-OwnedProcess $proc 'Probe' $startTicks){Stop-Process -Id $proc.Id -Force -ErrorAction Stop}
  else{throw 'probe_ownership_lost'}
  [void]$proc.WaitForExit(1600)
 }
 $exited=$proc.HasExited
 $exit=if($exited){$proc.ExitCode}else{$null}
 $reply=$null
 if($exited -and -not $timedOut -and (Test-Path -LiteralPath $out -PathType Leaf) -and (Test-Path -LiteralPath $err -PathType Leaf) -and (Get-Item -LiteralPath $err).Length -eq 0){
  $raw=[IO.File]::ReadAllText($out)
  if([Text.Encoding]::UTF8.GetByteCount($raw) -le 4096){
   try{$reply=ConvertFrom-Json -InputObject $raw -ErrorAction Stop}catch{}
  }
 }
 $errKind='none'
 if(Test-Path -LiteralPath $err -PathType Leaf){
  $first=@(Get-Content -LiteralPath $err -TotalCount 1 -ErrorAction SilentlyContinue)
  if($first.Count -and $first[0]){
   $errKind=if($first[0] -match 'wrong_fixture_window_title'){ 'wrong_fixture_window_title' }
    elseif($first[0] -match 'process_recycled|window_owner_changed|not_unique|unexpected_control_name'){ 'scope_or_semantics' }
    else{'other_probe_error'}
  }
 }
 $hasOutput=(Test-Path -LiteralPath $out) -and ((Get-Item -LiteralPath $out).Length -gt 0)
 return [pscustomobject]@{timeout=$timedOut;exited=$exited;code=$exit;reply=$reply;hasOutput=$hasOutput;errKind=$errKind;providerEntryObserved=$entryObserved}
}
try{
 if(-not $PermitSafeProviderFixture){throw 'explicit_fixture_permission_required'}
 Check 'fixture-source-present' (Test-Path -LiteralPath $fixture -PathType Leaf)
 $dir=Join-Path $env:TEMP ('maple-p4-uia-'+[guid]::NewGuid().ToString('N'))
 New-Item -ItemType Directory -Path $dir -ErrorAction Stop|Out-Null
 $ready=Join-Path $dir 'ready.txt'
 $argv=@('-NoProfile','-NonInteractive','-STA','-File',('"'+$fixture+'"'),'-Mode','Fixture','-FixtureDir',('"'+$dir+'"'))
 $hostProc=Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList $argv -WindowStyle Hidden -PassThru -RedirectStandardError (Join-Path $dir 'fixture.err') -RedirectStandardOutput (Join-Path $dir 'fixture.out')
 $hostStart=[long](Get-Process -Id $hostProc.Id).StartTime.ToUniversalTime().Ticks
 $readyFound=$false
 for($n=0;$n -lt 80;$n++){
  Start-Sleep -Milliseconds 100
  if(Test-Path -LiteralPath $ready -PathType Leaf){$readyFound=$true;break}
  if($hostProc.HasExited){break}
 }
 Check 'disposable-provider-fixture-ready' $readyFound
 Check 'fixture-process-owned' (Is-OwnedProcess $hostProc 'Fixture' $hostStart)
 $txt=[IO.File]::ReadAllText($ready).Trim()
 [long]$h=0
 Check 'fixture-hwnd-valid' ([long]::TryParse($txt,[ref]$h) -and $h -gt 0)
 $hwnd=[IntPtr]::new($h)
 [uint32]$windowOwner=0
 [void][MapleP4SlowOwner]::GetWindowThreadProcessId($hwnd,[ref]$windowOwner)
 Check 'window-exact-owned-process' ([MapleP4SlowOwner]::IsWindow($hwnd) -and $windowOwner -eq $hostProc.Id)
 Check 'window-not-foreground' ([MapleP4SlowOwner]::GetForegroundWindow() -ne $hwnd)
 $healthy=Start-Probe 6500 1
 $script:baselineDiag=[ordered]@{timedOut=$healthy.timeout;exited=$healthy.exited;exit=$healthy.code;replyStatus=$healthy.reply.status;replyExecution=$healthy.reply.execution}
 Check 'healthy-exact-provider-read' (-not $healthy.timeout -and $healthy.exited -and
  $healthy.reply.status -eq 'HEALTHY_EXACT_PROVIDER_READ' -and $healthy.reply.execution -eq 'NONE')
 [IO.File]::WriteAllText((Join-Path $dir 'stall.flag'),'synthetic flag')
 $stall=Start-Probe 8000 2 $true
 Check 'provider-entry-confirmed-before-cancellation' $stall.providerEntryObserved
 Check 'provider-read-cancelled-and-worker-terminated' ($stall.timeout -and $stall.exited)
 Check 'provider-entered-getname-stall' ((Test-Path (Join-Path $dir 'entered.txt')) -and
  [IO.File]::ReadAllText((Join-Path $dir 'entered.txt')) -ceq 'slow-name-read-entered')
 Check 'provider-fixture-survived-probe-termination' (Is-OwnedProcess $hostProc 'Fixture' $hostStart)
 Remove-Item -LiteralPath (Join-Path $dir 'stall.flag') -Force -ErrorAction Stop
 Start-Sleep -Milliseconds 4900
 $recovered=Start-Probe 6500 3
 Check 'fresh-client-recovered' (-not $recovered.timeout -and $recovered.exited -and
  $recovered.reply.status -eq 'HEALTHY_EXACT_PROVIDER_READ')
 Check 'provider-fixture-did-not-take-foreground' ([MapleP4SlowOwner]::GetForegroundWindow() -ne $hwnd)
 $status='P4_OWNED_PROVIDER_STALL_VERIFIED'
}catch{
 $msg=[string]$_.Exception.Message
 $code=if($msg -match '^(assertion_failed:|explicit_fixture_permission_required)'){$msg}else{'p4_provider_fixture_failed'}
}finally{
 foreach($record in $probes){
  if(Is-OwnedProcess $record.process 'Probe' $record.start){
   try{Stop-Process -Id $record.process.Id -Force -ErrorAction Stop}catch{}
  }
  try{$record.process.Dispose()}catch{}
 }
 if($hostProc){
  if(Is-OwnedProcess $hostProc 'Fixture' $hostStart){
   try{Stop-Process -Id $hostProc.Id -Force -ErrorAction Stop}catch{}
  }
  try{[void]$hostProc.WaitForExit(1600)}catch{}
  $hostProc.Dispose()
 }
 $cleaned=$false
 if($dir -and (Test-Path -LiteralPath $dir -PathType Container)){
  $folder=Get-Item -LiteralPath $dir
  $allowed=@('ready.txt','stall.flag','entered.txt','fixture.err','fixture.out',
   'probe-1.out','probe-1.err','probe-2.out','probe-2.err','probe-3.out','probe-3.err')
  $contents=@(Get-ChildItem -LiteralPath $dir -Force -ErrorAction SilentlyContinue)
  $root=[IO.Path]::GetFullPath($env:TEMP).TrimEnd('\')
  $validParent=[string]::Equals([IO.Path]::GetDirectoryName($folder.FullName),$root,[StringComparison]::OrdinalIgnoreCase)
  $validName=$folder.Name -cmatch '^maple-p4-uia-[a-f0-9]{32}$'
  $isLink=[bool]($folder.Attributes -band [IO.FileAttributes]::ReparsePoint)
  $unexpected=@($contents|Where-Object{$_.PSIsContainer -or $_.Name -notin $allowed -or
   ($_.Attributes -band [IO.FileAttributes]::ReparsePoint)})
  if($validParent -and $validName -and -not $isLink -and $unexpected.Count -eq 0){
   try{Remove-Item -LiteralPath $folder.FullName -Recurse -Force -ErrorAction Stop;$cleaned=$true}catch{}
  }
 }else{$cleaned=$true}
}
$bad=@($checks|Where-Object{-not $_.passed})
[ordered]@{
 suite='maple-p4-real-owned-provider-stall';status=$status;reason=$code
 checksPassed=$checks.Count-$bad.Count;checksFailed=$bad.Count;ownedFixtureCleaned=$cleaned
 nativeInputs=0;realAppsTouched=$false;dpiChanged=$false;desktopLocked=$false
 baselineDiagnostic=$script:baselineDiag
 checks=@($checks.ToArray())
}|ConvertTo-Json -Compress -Depth 5
if($status -ne 'P4_OWNED_PROVIDER_STALL_VERIFIED' -or $bad.Count -gt 0 -or -not $cleaned){exit 1}
