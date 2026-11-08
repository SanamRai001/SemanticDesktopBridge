# M1-A bounded read-only UIA invocation. Error output is sanitized.
[CmdletBinding()]
param(
 [ValidateRange(0,5)][int]$MaxDepth=3,
 [ValidateRange(1,200)][int]$MaxNodes=80,
 [ValidateRange(250,60000)][int]$TimeoutMs=8000,
 [ValidateRange(0,2147483647)][int]$ExpectedProcessId=0,
 [ValidateRange(0,[long]::MaxValue)][long]$ExpectedWindowHandle=0,
 [ValidateRange(0,[long]::MaxValue)][long]$ExpectedStartUtcTicks=0,
 [ValidateSet('','firefox','notepad','code','explorer','chrome','msedge')][string]$ExpectedProcessName='',
 [ValidateSet('None','Hang','Crash','Malformed','BadParent','BadPrivacy','LargeOutput')][string]$InternalTestCase='None'
)
$ErrorActionPreference='Stop'
$sw=[Diagnostics.Stopwatch]::StartNew()
$proc=$null;$code=$null;$data=$null;$workerPid=$null;$exited=$false
function Assert-Observation($s,[int]$limit) {
 if($null -eq $s -or $s.schemaVersion -ne '0.2.0' -or $s.source -ne 'windows-uia-control-view' -or $null -eq $s.elements -or $null -eq $s.stats -or $null -eq $s.privacy -or $null -eq $s.window){throw 'Invalid schema'}
 if([string]$s.snapshotId -notmatch '^[a-f0-9]{32}$'){throw 'Invalid id'}
 if($s.privacy.fieldValuesRead -ne $false -or $s.privacy.screenshotsCaptured -ne $false -or $s.privacy.automationIdsRead -ne $false){throw 'Privacy mismatch'}
 if([long]$s.window.handle -le 0 -or [int]$s.window.processId -le 0 -or [long]$s.window.processStartUtcTicks -le 0){throw 'Missing window identity'}
 if($s.window.scopeApplied -eq $true -and $s.window.scopeMatched -ne $true){throw 'Unmatched window scope'}
 $nodes=@($s.elements)
 if($nodes.Count -lt 1 -or $nodes.Count -gt $limit -or $nodes.Count -ne [int]$s.stats.nodeCount){throw 'Node count'}
 $known=@{}
 $named=@('Button','MenuItem','TabItem','CheckBox','RadioButton')
 for($i=0;$i -lt $nodes.Count;$i++){
   $n=$nodes[$i];$expect='n'+$i
   if($n.id -ne $expect -or [string]::IsNullOrEmpty([string]$n.role)){throw 'Element identity'}
   if($null -ne $n.label -and (([string]$n.role -notin $named) -or ([string]$n.label).Length -gt 80)){throw 'Label policy'}
   if($n.password -and ($null -ne $n.label -or @($n.patterns).Count -ne 0)){throw 'Password metadata leak'}
   if(@($n.patterns).Count -gt 2 -or @($n.patterns | Where-Object {$_ -notin @('Invoke','ExpandCollapse','Toggle','SelectionItem','Value')}).Count -gt 0){throw 'Unexpected pattern'}
   if([int]$n.siblingIndex -lt 0 -or [int]$n.sameParentRoleLabelCount -lt 1){throw 'Invalid structural metadata'}
   if($i -eq 0){if($null -ne $n.parentId -or [int]$n.depth -ne 0){throw 'Root invalid'}}
   else{
      $p=[string]$n.parentId
      if(-not $known.ContainsKey($p) -or [int]$n.depth -ne ([int]$known[$p].depth+1)){throw 'Parent invalid'}
   }
   $known[$expect]=$n
 }
}
try {
 $root=Split-Path -Parent $PSScriptRoot
 $worker=Join-Path $PSScriptRoot 'inspect-ui.ps1'
 if($InternalTestCase -ne 'None'){$worker=Join-Path $root 'tests\fixtures\observation-worker.ps1'}
 if(!(Test-Path -LiteralPath $worker -PathType Leaf)){throw 'Worker unavailable'}
 $argv=@('-NoProfile','-NonInteractive','-File',('"'+$worker+'"'))
 if($InternalTestCase -eq 'None'){
  $argv+=@('-MaxDepth',"$MaxDepth",'-MaxNodes',"$MaxNodes",'-ExpectedProcessId',"$ExpectedProcessId",'-ExpectedWindowHandle',"$ExpectedWindowHandle",'-ExpectedStartUtcTicks',"$ExpectedStartUtcTicks")
  # Omit an empty optional argument; ProcessStartInfo.Arguments is a joined string.
  if($ExpectedProcessName -ne ''){$argv+=@('-ExpectedProcessName',$ExpectedProcessName)}
 }
 else{$argv+=@('-Case',$InternalTestCase)}
 $start=[Diagnostics.ProcessStartInfo]::new()
 $start.FileName=Join-Path $PSHOME 'powershell.exe'
 $start.Arguments=($argv -join ' ')
 $start.UseShellExecute=$false
 $start.CreateNoWindow=$true
 $start.WindowStyle=[Diagnostics.ProcessWindowStyle]::Hidden
 $start.RedirectStandardOutput=$true
 $start.RedirectStandardError=$true
 $start.StandardOutputEncoding=[Text.Encoding]::UTF8
 $start.StandardErrorEncoding=[Text.Encoding]::UTF8
 $proc=[Diagnostics.Process]::new()
 $proc.StartInfo=$start
 if(-not $proc.Start()){throw 'Worker start returned false'}
 $workerPid=$proc.Id
 # Drain stdout/stderr concurrently to avoid pipes filling and deadlocking a worker.
 # Do not log or return stderr: UIA providers can embed private content.
 $stdoutTask=$proc.StandardOutput.ReadToEndAsync()
 $stderrTask=$proc.StandardError.ReadToEndAsync()
 if(-not $proc.WaitForExit($TimeoutMs)){$code='worker_timeout'}
 else {
   $exited=$true
   # A descendant can keep inherited pipes open even after the worker exits.
   # Bound stream-drain waits by the same deadline; never block indefinitely.
   $remaining=[math]::Max(0,$TimeoutMs - [int]$sw.Elapsed.TotalMilliseconds)
   if(-not $stdoutTask.Wait($remaining)){$code='worker_stream_timeout'}
   else {
     $remaining=[math]::Max(0,$TimeoutMs - [int]$sw.Elapsed.TotalMilliseconds)
     if(-not $stderrTask.Wait($remaining)){$code='worker_stream_timeout'}
   }
   if(-not $code){
     $raw=[string]$stdoutTask.Result
     if($proc.ExitCode -eq 41){$code='window_scope_mismatch'}
     elseif($proc.ExitCode -eq 42){$code='window_unavailable'}
     elseif($proc.ExitCode -eq 43){$code='window_changed'}
     elseif($proc.ExitCode -ne 0){$code='worker_failed'}
     elseif([Text.Encoding]::UTF8.GetByteCount($raw) -gt 98304){$code='output_limit_exceeded'}
     elseif([string]::IsNullOrWhiteSpace($raw)){$code='worker_no_output'}
     else {
       try{$data=ConvertFrom-Json -InputObject $raw -ErrorAction Stop}catch{$code='invalid_json'}
       if(!$code){try{Assert-Observation $data $MaxNodes}catch{$code='invalid_observation';$data=$null}}
     }
   }
 }
}catch{
 if(!$code){$code='worker_start_failed'}
 $data=$null
}finally{
 if($null -ne $proc){
   try{
     if(-not $proc.HasExited){$proc.Kill();[void]$proc.WaitForExit(1500)}
     $exited=$proc.HasExited
   }catch{$exited=$false;$data=$null;$code='worker_cleanup_failed'}
   $proc.Dispose()
 }
 $sw.Stop()
}
$messages=@{
 window_scope_mismatch='The foreground window does not match the requested scope.'
 window_unavailable='The foreground window is not available for observation.'
 window_changed='The foreground window changed during observation.'
 worker_timeout='The UI observation exceeded the deadline.'
 worker_stream_timeout='The observer output stream remained open beyond the deadline.'
 worker_failed='The UI observer did not finish successfully.'
 worker_no_output='The UI observer produced no result.'
 output_limit_exceeded='The observer exceeded the safe output limit.'
 invalid_json='The observer returned malformed JSON.'
 invalid_observation='The observer returned an invalid observation.'
 worker_start_failed='The UI observer could not be started.'
 worker_cleanup_failed='The UI observer could not be stopped safely.'
 temporary_cleanup_failed='Temporary observation files could not be cleaned.'
}
$response=[ordered]@{
 contractVersion='0.2.0-m1b'
 ok=($null -eq $code)
 status=if($code -in @('window_scope_mismatch','window_changed')){'blocked'}elseif($code){'error'}else{'ok'}
 elapsedMs=[math]::Round($sw.Elapsed.TotalMilliseconds)
 worker=[ordered]@{pid=$workerPid;exited=$exited}
 observation=if($code){$null}else{$data}
 error=if($code){[ordered]@{code=$code;message=$messages[$code]}}else{$null}
}
$response|ConvertTo-Json -Depth 12 -Compress
