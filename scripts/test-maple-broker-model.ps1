# Maple P1D: deterministic offline-only state tests. No Windows UI, IPC or execution.
[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot '..\tests\broker-state-model.ps1')
$now=[datetime]::SpecifyKind([datetime]'2026-10-31T12:00:00',[DateTimeKind]::Utc)
$checks=[Collections.Generic.List[object]]::new()
function Check([string]$name,[bool]$pass){$checks.Add([pscustomobject]@{name=$name;pass=$pass})}
function New-Intent {
 return [pscustomobject]@{
  origin='SYNTHETIC_TEST';status='REVIEW_REQUIRED';execution='NONE'
  taskId=[guid]::NewGuid().ToString()
  planId=[guid]::NewGuid().ToString('N')
  target=[pscustomobject]@{pid=1234;hwnd=98765;processStartUtcTicks=638000000000000000}
  selector=[pscustomobject]@{role='CheckBox';labelFingerprint=('a'*64)}
  proposedAction='Toggle';expectedOutcome='Checked'
  observation=[pscustomobject]@{
   snapshotId=[guid]::NewGuid().ToString('N')
   previewExpiresAtUtc=$now.AddSeconds(10).ToString('o')
  }
 }
}
function Step($model,[string]$op,$intent,[datetime]$at=$now,[bool]$simReview=$false,[string]$outcome='UNKNOWN'){
 return Invoke-MapleBrokerTestModel -Model $model -Operation $op -Intent $intent -NowUtc $at -SimulatedOwnerReview:$simReview -SimulatedOutcome $outcome
}
$model=New-MapleBrokerTestModel
$i=New-Intent
$r=Step $model Register $i
Check 'register-is-simulation' ($r.status -eq 'SIMULATED_REGISTERED' -and $r.state -eq 'PENDING_TEST_REVIEW' -and -not $r.capabilityIssued)
$r=Step $model Reserve $i
Check 'reserve-requires-review' ($r.status -eq 'BLOCKED' -and $r.reason -eq 'replay_or_invalid_transition')
$r=Step $model SimulateReview $i
Check 'review-requires-explicit-test-signal' ($r.reason -eq 'no_simulated_review')
$r=Step $model SimulateReview $i $now $true
Check 'test-review-never-grant' ($r.status -eq 'SIMULATED_REVIEWED' -and $r.authorization -eq 'SIMULATED_ONLY' -and $r.execution -eq 'NONE')
$r=Step $model SimulateReview $i $now $true
Check 'test-review-replay-rejected' ($r.reason -eq 'replay_or_invalid_transition')
$r=Step $model Reserve $i
Check 'single-reservation-state' ($r.status -eq 'SIMULATED_RESERVED' -and $r.state -eq 'RESERVED_TEST_ONLY' -and -not $r.capabilityIssued)
$r=Step $model Reserve $i
Check 'reserve-replay-denied' ($r.reason -eq 'replay_or_invalid_transition')
$r=Step $model RecordOutcome $i $now $false 'MATCH'
Check 'outcome-simulated-not-verified' ($r.status -eq 'SIMULATED_OUTCOME_RECORDED' -and $r.state -eq 'SIMULATED_VERIFIED' -and $r.execution -eq 'NONE')
$r=Step $model RecordOutcome $i $now $false 'MATCH'
Check 'outcome-replay-denied' ($r.reason -eq 'replay_or_invalid_transition')
$r=Step $model SimulateReview $i $now $true
Check 'terminal-reapproval-denied' ($r.reason -eq 'replay_or_invalid_transition')
$r=Step $model Read $i
Check 'state-reads-are-sanitized' ($r.state -eq 'SIMULATED_VERIFIED' -and -not($r.PSObject.Properties.Name -contains 'selector'))
$m=New-MapleBrokerTestModel;$i=New-Intent;[void](Step $m Register $i)
$t=New-Intent;$t.planId=$i.planId;$t.taskId=$i.taskId
$r=Step $m Register $t
Check 'duplicate-plan-id-denied' ($r.reason -eq 'duplicate_plan_id')
$r=Step $m SimulateReview $t $now $true
Check 'changed-snapshot-denied' ($r.reason -eq 'intent_binding_mismatch')
$i.taskId='12345678-1234-1234-1234-1234567890ab'
$r=Step $m SimulateReview $i $now $true
Check 'task-id-tampering-denied' ($r.reason -eq 'intent_binding_mismatch')
$m=New-MapleBrokerTestModel;$i=New-Intent;[void](Step $m Register $i)
$i.target.hwnd++
Check 'wrong-hwnd-denied' ((Step $m Reserve $i).reason -eq 'intent_binding_mismatch')
$i.target.hwnd--;$i.target.processStartUtcTicks++
Check 'wrong-process-start-denied' ((Step $m Reserve $i).reason -eq 'intent_binding_mismatch')
$i.target.processStartUtcTicks--;$i.target.pid++
Check 'wrong-pid-denied' ((Step $m Reserve $i).reason -eq 'intent_binding_mismatch')
$i.target.pid--;$i.expectedOutcome='Unchecked'
Check 'changed-expected-outcome-denied' ((Step $m Reserve $i).reason -eq 'intent_binding_mismatch')
$i.expectedOutcome='Checked';$i.proposedAction='Invoke'
Check 'changed-action-denied' ((Step $m Reserve $i).reason -eq 'intent_binding_mismatch')
$i.proposedAction='Toggle';$i.selector.labelFingerprint='b'*64
Check 'changed-selector-denied' ((Step $m Reserve $i).reason -eq 'intent_binding_mismatch')
$m=New-MapleBrokerTestModel;$i=New-Intent;$i.origin='MODEL_STRING'
Check 'untrusted-plan-source-denied' ((Step $m Register $i).reason -eq 'untrusted_plan_origin')
$m=New-MapleBrokerTestModel;$i=New-Intent;$i.origin='SYNTHETIC_TEST';$i.status='REVIEW_NOTED'
Check 'p1c-review-receipt-not-grant' ((Step $m Register $i).reason -eq 'untrusted_plan_origin')
$m=New-MapleBrokerTestModel;$i=New-Intent;$i|Add-Member -NotePropertyName approved -NotePropertyValue $true
$i|Add-Member -NotePropertyName grant -NotePropertyValue 'can_do_anything'
$r=Step $m Register $i
Check 'fake-model-grant-no-capability' ($r.status -eq 'SIMULATED_REGISTERED' -and -not $r.capabilityIssued -and $r.execution -eq 'NONE')
$m=New-MapleBrokerTestModel;$i=New-Intent;$i.observation.previewExpiresAtUtc=$now.AddSeconds(-1).ToString('o')
Check 'expired-at-registration-denied' ((Step $m Register $i).reason -eq 'plan_expired')
$m=New-MapleBrokerTestModel;$i=New-Intent;$i.observation.previewExpiresAtUtc=$now.AddSeconds(50).ToString('o')
Check 'long-lived-plan-denied' ((Step $m Register $i).reason -eq 'expiry_too_long')
$m=New-MapleBrokerTestModel;$i=New-Intent;[void](Step $m Register $i)
$r=Step $m SimulateReview $i ($now.AddSeconds(11)) $true
Check 'expired-review-denied' ($r.reason -eq 'plan_expired' -and $r.state -eq 'EXPIRED_TEST_ONLY')
Check 'expired-reserve-denied' ((Step $m Reserve $i).reason -eq 'replay_or_invalid_transition')
$m=New-MapleBrokerTestModel;$i=New-Intent;[void](Step $m Register $i);[void](Step $m SimulateReview $i $now $true)
$r=Step $m Reserve $i ($now.AddSeconds(11))
Check 'expired-reservation-denied' ($r.reason -eq 'plan_expired' -and $r.state -eq 'EXPIRED_TEST_ONLY')
$m=New-MapleBrokerTestModel;$i=New-Intent;[void](Step $m Register $i)
$r=Step $m Cancel $i
Check 'pending-cancelled' ($r.status -eq 'SIMULATED_CANCELLED' -and $r.state -eq 'CANCELLED_TEST_ONLY')
Check 'cancelled-review-denied' ((Step $m SimulateReview $i $now $true).reason -eq 'replay_or_invalid_transition')
$m=New-MapleBrokerTestModel;$i=New-Intent;[void](Step $m Register $i);[void](Step $m SimulateReview $i $now $true)
$r=Step $m Cancel $i
Check 'reviewed-cancelled' ($r.state -eq 'CANCELLED_TEST_ONLY')
$m=New-MapleBrokerTestModel;$i=New-Intent;[void](Step $m Register $i);[void](Step $m SimulateReview $i $now $true);[void](Step $m Reserve $i)
$r=Step $m Cancel $i
Check 'inflight-cancel-uncertain' ($r.status -eq 'SIMULATED_UNCERTAIN' -and $r.state -eq 'UNKNOWN_TEST_ONLY')
Check 'uncertain-never-replayed' ((Step $m Reserve $i).reason -eq 'replay_or_invalid_transition')
$m=New-MapleBrokerTestModel;$i=New-Intent;[void](Step $m Register $i);[void](Step $m SimulateReview $i $now $true);[void](Step $m Reserve $i)
$r=Step $m RecordOutcome $i $now $false 'UNKNOWN'
Check 'unknown-outcome-persists' ($r.state -eq 'UNKNOWN_TEST_ONLY')
Check 'unknown-outcome-not-auto-recovered' ((Step $m RecordOutcome $i $now $false 'MATCH').reason -eq 'replay_or_invalid_transition')
$m=New-MapleBrokerTestModel;$i=New-Intent;[void](Step $m Register $i);[void](Step $m SimulateReview $i $now $true);[void](Step $m Reserve $i)
$r=Step $m RecordOutcome $i $now $false 'MISMATCH'
Check 'postcondition-mismatch-simulation' ($r.state -eq 'SIMULATED_FAILED' -and -not $r.capabilityIssued)
$m=New-MapleBrokerTestModel;$a=New-Intent;$b=New-Intent;$c=New-Intent
[void](Step $m Register $a);[void](Step $m Register $b);[void](Step $m Register $c)
[void](Step $m SimulateReview $b $now $true)
[void](Step $m SimulateReview $c $now $true);[void](Step $m Reserve $c)
$r=Invoke-MapleBrokerTestModel -Model $m -Operation Stop -NowUtc $now
Check 'stop-never-executes' ($r.status -eq 'SIMULATED_STOPPED' -and $r.execution -eq 'NONE')
Check 'stop-cancels-pending' ((Step $m Read $a).reason -eq 'model_stopped')
Check 'stop-blocks-registration' ((Step $m Register (New-Intent)).reason -eq 'model_stopped')
Check 'stop-idempotent-denial' ((Invoke-MapleBrokerTestModel -Model $m -Operation Stop -NowUtc $now).reason -eq 'already_stopped')
Check 'invalid-model-denied' ((Invoke-MapleBrokerTestModel -Model ([pscustomobject]@{schema='invalid'}) -Operation Stop).reason -eq 'invalid_test_model')
$m=New-MapleBrokerTestModel
Check 'missing-intent-denied' ((Invoke-MapleBrokerTestModel -Model $m -Operation Read -NowUtc $now).reason -eq 'intent_required')
$i=New-Intent
Check 'unknown-plan-denied' ((Step $m Reserve $i).reason -eq 'unknown_plan')
# Concurrent reserve simulation: same in-memory model, same process, four runspaces.
# This is NOT cross-process durability or security against same-account tampering.
$race=New-MapleBrokerTestModel
$raceIntent=New-Intent
[void](Step $race Register $raceIntent)
[void](Step $race SimulateReview $raceIntent $now $true)
$workers=[Collections.Generic.List[object]]::new()
try{
 foreach($n in 1..4){
  $runspace=[Management.Automation.Runspaces.RunspaceFactory]::CreateRunspace()
  $runspace.Open()
  $power=[Management.Automation.PowerShell]::Create()
  $power.Runspace=$runspace
  $code='param($m,$i,$path,$instant) . $path; Invoke-MapleBrokerTestModel -Model $m -Intent $i -Operation Reserve -NowUtc $instant'
  [void]$power.AddScript($code)
  [void]$power.AddArgument($race)
  [void]$power.AddArgument($raceIntent)
  [void]$power.AddArgument((Join-Path $PSScriptRoot '..\tests\broker-state-model.ps1'))
  [void]$power.AddArgument($now)
  $workers.Add([pscustomobject]@{ps=$power;rs=$runspace;handle=$power.BeginInvoke()})
 }
 $raceResults=[Collections.Generic.List[object]]::new()
 foreach($worker in $workers){
  foreach($item in @($worker.ps.EndInvoke($worker.handle))){$raceResults.Add($item)}
  if($worker.ps.HadErrors){throw 'Runspace reserve test emitted errors'}
 }
 Check 'concurrent-reservation-one-success' (@($raceResults|Where-Object{$_.status -eq 'SIMULATED_RESERVED'}).Count -eq 1)
 Check 'concurrent-reservation-three-replays-denied' (@($raceResults|Where-Object{$_.reason -eq 'replay_or_invalid_transition'}).Count -eq 3)
 Check 'race-model-still-simulation-only' (@($raceResults|Where-Object{$_.execution -ne 'NONE' -or $_.capabilityIssued}).Count -eq 0)
}finally{
 foreach($worker in $workers){$worker.ps.Dispose();$worker.rs.Dispose()}
}
Check 'concurrent-reservation-keeps-single-reserved-state' ($race.entries[$raceIntent.planId].state -eq 'RESERVED_TEST_ONLY')
# New isolated test: Stop maps different in-memory lifecycle stages safely.
$stopModel=New-MapleBrokerTestModel
$pending=New-Intent;$reviewed=New-Intent;$reserved=New-Intent
[void](Step $stopModel Register $pending)
[void](Step $stopModel Register $reviewed)
[void](Step $stopModel Register $reserved)
[void](Step $stopModel SimulateReview $reviewed $now $true)
[void](Step $stopModel SimulateReview $reserved $now $true)
[void](Step $stopModel Reserve $reserved)
[void](Invoke-MapleBrokerTestModel -Model $stopModel -Operation Stop -NowUtc $now)
Check 'stop-maps-pending-to-cancelled' ($stopModel.entries[$pending.planId].state -eq 'CANCELLED_TEST_ONLY')
Check 'stop-maps-reviewed-to-cancelled' ($stopModel.entries[$reviewed.planId].state -eq 'CANCELLED_TEST_ONLY')
Check 'stop-maps-reserved-to-unknown' ($stopModel.entries[$reserved.planId].state -eq 'UNKNOWN_TEST_ONLY')
$fail=@($checks|Where-Object{-not $_.pass})
[pscustomobject]@{suite='maple-p1d-offline-broker-model';passed=($checks.Count-$fail.Count);failed=$fail.Count;checks=@($checks.ToArray())}|ConvertTo-Json -Compress -Depth 6
if($fail.Count){exit 1}
