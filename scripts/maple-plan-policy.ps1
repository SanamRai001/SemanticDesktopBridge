# Maple P1B policy simulation. Pure evaluation: no OS calls, grants or input.
# This module CANNOT authorize an action. It only emits a reviewable proposal.
function Test-MaplePlanPolicy {
 [CmdletBinding()]
 param(
  [Parameter(Mandatory)][psobject]$Context,
  [Parameter(Mandatory)][psobject]$Request,
  [datetime]$NowUtc=[datetime]::UtcNow
 )
 $decision=[ordered]@{
  status='BLOCKED';reason='invalid_request';executionAllowed=$false
  localApproval='NOT_AVAILABLE';plan=$null
 }
 # Deliberately ignore any user/model-supplied "approved" or "grant" field.
 # Only a future trusted local issuer may supply grants outside this module.
 try{
  if([string]$Request.taskId -notmatch '^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$'){
   $decision.reason='invalid_task_id';return [pscustomobject]$decision
  }
  $action=[string]$Request.actionKind
  $expected=[string]$Request.expectedOutcome
  $role=[string]$Request.role
  $compatible=$false
  switch($action){
   'Toggle' {$compatible=($role -ceq 'CheckBox' -and $expected -cin @('Checked','Unchecked'))}
   'Select' {$compatible=($role -cin @('TabItem','RadioButton') -and $expected -ceq 'Selected')}
   'Invoke' {$compatible=($role -cin @('Button','MenuItem') -and $expected -cin @('DialogOpened','ControlStateChanged'))}
   default {$decision.reason='unsupported_action';return [pscustomobject]$decision}
  }
  if(-not $compatible){$decision.reason='invalid_action_postcondition';return [pscustomobject]$decision}
  if([string]::IsNullOrWhiteSpace([string]$Request.label) -or ([string]$Request.label).Length -gt 80 -or
     [string]$Request.label -match '[\p{Cc}\p{Cf}]'){
   $decision.reason='invalid_selector';return [pscustomobject]$decision
  }
  $target=$Context.target
  $wanted=$Request.target
  if($null -eq $target -or $null -eq $wanted -or
   [long]$target.pid -le 0 -or [long]$target.hwnd -le 0 -or [long]$target.processStartUtcTicks -le 0 -or
   [long]$target.pid -ne [long]$wanted.pid -or
   [long]$target.hwnd -ne [long]$wanted.hwnd -or
   [long]$target.processStartUtcTicks -ne [long]$wanted.processStartUtcTicks){
   $decision.reason='target_mismatch';return [pscustomobject]$decision
  }
  if([bool]$Context.stopRequested){$decision.reason='stop_requested';return [pscustomobject]$decision}
  if([bool]$Context.userTakeover){$decision.reason='user_takeover';return [pscustomobject]$decision}
  if([bool]$Context.unexpectedDialog){$decision.reason='unexpected_dialog';return [pscustomobject]$decision}
  if([bool]$Context.replayDetected){$decision.reason='replay_detected';return [pscustomobject]$decision}
  $observed=[datetime]::Parse([string]$Context.observedAtUtc,[Globalization.CultureInfo]::InvariantCulture,[Globalization.DateTimeStyles]::AssumeUniversal).ToUniversalTime()
  $now=$NowUtc.ToUniversalTime()
  $age=($now-$observed).TotalMilliseconds
  if($age -lt -250 -or $age -gt 5000){$decision.reason='observation_stale';return [pscustomobject]$decision}
  if([int]$Context.matchCount -gt 1 -or [bool]$Context.ambiguous){$decision.reason='ambiguous_selector';return [pscustomobject]$decision}
  if([bool]$Context.truncated){$decision.reason='incomplete_scope';return [pscustomobject]$decision}
  if([int]$Context.matchCount -ne 1){$decision.reason='target_not_found';return [pscustomobject]$decision}
  if([string]$Context.snapshotId -notmatch '^[a-f0-9]{32}$'){
   $decision.reason='invalid_snapshot';return [pscustomobject]$decision
  }
  $fingerprint=[Security.Cryptography.SHA256]::Create()
  try{
   # Fingerprint labels locally; never echo raw UI labels or task intent.
   $value=([string]$Request.role)+'|'+([string]$Request.label)
   $hash=([BitConverter]::ToString($fingerprint.ComputeHash([Text.Encoding]::UTF8.GetBytes($value)))).Replace('-','').ToLowerInvariant()
  }finally{$fingerprint.Dispose()}
  $decision.status='REVIEW_REQUIRED'
  $decision.reason='local_approval_unavailable'
  $decision.plan=[ordered]@{
   planId=[guid]::NewGuid().ToString('N')
   taskId=[string]$Request.taskId
   proposedAction=$action
   expectedOutcome=$expected
   target=[ordered]@{
    pid=[int]$target.pid
    hwnd=[long]$target.hwnd
    processStartUtcTicks=[long]$target.processStartUtcTicks
   }
   selector=[ordered]@{role=$role;labelFingerprint=$hash;displayLabel=$null}
   observation=[ordered]@{
    snapshotId=[string]$Context.snapshotId
    observedAtUtc=$observed.ToString('o')
    previewExpiresAtUtc=$now.AddSeconds(10).ToString('o')
    globalCompleteness='NOT_ESTABLISHED'
   }
   missingGates=@('trusted_local_approval','fresh_revalidation','operation_support','verified_postcondition','stop_and_replay_controls')
  }
 }catch{
  $decision.status='BLOCKED'
  $decision.reason='invalid_policy_context'
  $decision.plan=$null
 }
 return [pscustomobject]$decision
}
