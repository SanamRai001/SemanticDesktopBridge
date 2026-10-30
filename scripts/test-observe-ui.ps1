# M1-A process/deadline/schema negative suite; results contain no UI labels.
[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$subject=Join-Path $PSScriptRoot 'observe-ui.ps1'
$failures=[Collections.Generic.List[string]]::new()
$cases=@(
 @{name='success';fixture='None';timeout=8000;expected='ok';error=$null},
 @{name='single-node';fixture='None';timeout=8000;expected='ok';error=$null;maxNodes=1;maxDepth=0},
 @{name='deadline';fixture='Hang';timeout=700;expected='error';error='worker_timeout'},
 @{name='crash';fixture='Crash';timeout=5000;expected='error';error='worker_failed'},
 @{name='invalid-json';fixture='Malformed';timeout=5000;expected='error';error='invalid_json'},
 @{name='invalid-parent';fixture='BadParent';timeout=5000;expected='error';error='invalid_observation'},
 @{name='privacy-rejection';fixture='BadPrivacy';timeout=5000;expected='error';error='invalid_observation'},
 @{name='oversized';fixture='LargeOutput';timeout=5000;expected='error';error='output_limit_exceeded'}
)
$results=@()
foreach($test in $cases){
 $nodeLimit=if($test.maxNodes){[int]$test.maxNodes}else{40}
 $depthLimit=if($null -ne $test.maxDepth){[int]$test.maxDepth}else{2}
 $raw=& $subject -MaxDepth $depthLimit -MaxNodes $nodeLimit -TimeoutMs $test.timeout -InternalTestCase $test.fixture
 try{$reply=ConvertFrom-Json -InputObject $raw -ErrorAction Stop}catch{throw "Malformed response: $($test.name)"}
 $errCode=if($reply.error){[string]$reply.error.code}else{$null}
 $alive=$false
 if($reply.worker.pid){$alive=$null -ne (Get-Process -Id $reply.worker.pid -ErrorAction SilentlyContinue)}
 $pass=($reply.contractVersion -eq '0.2.0-m1a' -and
   $reply.status -eq $test.expected -and $errCode -eq $test.error -and
   -not $alive -and $reply.worker.exited -eq $true)
 if($test.name -in @('success','single-node')){
   $pass=$pass -and $reply.ok -and $null -ne $reply.observation -and
      $reply.observation.stats.nodeCount -ge 1 -and
      $reply.observation.stats.nodeCount -le 40 -and
      $reply.observation.privacy.fieldValuesRead -eq $false -and
      $reply.observation.privacy.screenshotsCaptured -eq $false
   if($test.name -eq 'single-node'){$pass=$pass -and $reply.observation.stats.nodeCount -eq 1}
 }else{$pass=$pass -and -not $reply.ok -and $null -eq $reply.observation}
 if(-not $pass){$failures.Add($test.name)}
 $results += [ordered]@{
  case=$test.name;passed=[bool]$pass;code=$errCode;elapsedMs=$reply.elapsedMs
  workerExited=$reply.worker.exited;childStillAlive=$alive
 }
}
$root=Split-Path -Parent $PSScriptRoot
$tempRoot=Join-Path $root 'artifacts\worker-temp'
$leftovers=if(Test-Path $tempRoot){@(Get-ChildItem -LiteralPath $tempRoot -Force -ErrorAction Stop).Count}else{0}
if($leftovers -ne 0){$failures.Add("temporary-files:$leftovers")}
[ordered]@{suite='m1a-isolated-observer';passed=$cases.Count-$failures.Count
 failed=$failures.Count;leftovers=$leftovers;results=$results}|ConvertTo-Json -Depth 6 -Compress
if($failures.Count -gt 0){exit 1}
