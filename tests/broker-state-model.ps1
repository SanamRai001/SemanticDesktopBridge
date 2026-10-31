# Maple P1D: OFFLINE TEST-ONLY broker state machine.
# NEVER import this into maple-cli.ps1, never use it to authorize Windows actions.
# No OS inspection, IPC listener, credential, user-approval API, file storage or UI input.
function New-MapleBrokerTestModel {
 [CmdletBinding()]
 param()
 return [pscustomobject]@{
  schema='maple.broker-test/0.1'
  stopped=$false
  entries=@{}
  syncRoot=[object]::new()
 }
}
function New-MapleBrokerTestDigest {
 param([Parameter(Mandatory)][psobject]$Intent)
 $canonical=[ordered]@{
  planId=[string]$Intent.planId;taskId=[string]$Intent.taskId
  pid=[int]$Intent.target.pid;hwnd=[long]$Intent.target.hwnd
  processStartUtcTicks=[long]$Intent.target.processStartUtcTicks
  role=[string]$Intent.selector.role
  labelFingerprint=[string]$Intent.selector.labelFingerprint
  action=[string]$Intent.proposedAction
  expectedOutcome=[string]$Intent.expectedOutcome
  snapshotId=[string]$Intent.observation.snapshotId
  previewExpiresAtUtc=[string]$Intent.observation.previewExpiresAtUtc
 }
 $hash=[Security.Cryptography.SHA256]::Create()
 try{
  $bytes=[Text.Encoding]::UTF8.GetBytes(($canonical|ConvertTo-Json -Compress -Depth 5))
  return ([BitConverter]::ToString($hash.ComputeHash($bytes))).Replace('-','').ToLowerInvariant()
 }finally{$hash.Dispose()}
}
function Invoke-MapleBrokerTestModel {
 [CmdletBinding()]
 param(
  [Parameter(Mandatory)][psobject]$Model,
  [Parameter(Mandatory)][ValidateSet('Register','SimulateReview','Reserve','RecordOutcome','Cancel','Stop','Read')][string]$Operation,
  [psobject]$Intent,
  [datetime]$NowUtc=[datetime]::UtcNow,
  [bool]$SimulatedOwnerReview=$false,
  [ValidateSet('MATCH','MISMATCH','UNKNOWN')][string]$SimulatedOutcome='UNKNOWN'
 )
 $response=[ordered]@{
  schemaVersion='maple.broker-test/0.1'
  operation=$Operation
  status='BLOCKED'
  reason='invalid_request'
  state=$null
  authorization='SIMULATED_ONLY'
  execution='NONE'
  capabilityIssued=$false
 }
 if($null -eq $Model -or $Model.schema -ne 'maple.broker-test/0.1'){
  $response.reason='invalid_test_model';return [pscustomobject]$response
 }
 $utc=$NowUtc.ToUniversalTime()
 [Threading.Monitor]::Enter($Model.syncRoot)
 try{
  if($Operation -eq 'Stop'){
   if($Model.stopped){$response.reason='already_stopped';return [pscustomobject]$response}
   $Model.stopped=$true
   foreach($entry in @($Model.entries.Values)){
    if($entry.state -eq 'RESERVED_TEST_ONLY'){$entry.state='UNKNOWN_TEST_ONLY'}
    elseif($entry.state -in @('PENDING_TEST_REVIEW','REVIEWED_TEST_ONLY')){$entry.state='CANCELLED_TEST_ONLY'}
   }
   $response.status='SIMULATED_STOPPED'
   $response.reason='no_real_operations'
   return [pscustomobject]$response
  }
  if($Model.stopped){$response.reason='model_stopped';return [pscustomobject]$response}
  if($null -eq $Intent){$response.reason='intent_required';return [pscustomobject]$response}
  $planId=[string]$Intent.planId
  if($planId -cnotmatch '^[a-f0-9]{32}$'){
   $response.reason='invalid_plan_id';return [pscustomobject]$response
  }
  $response.planId=$planId
  $entry=$Model.entries[$planId]
  if($Operation -eq 'Register'){
   if($null -ne $entry){$response.reason='duplicate_plan_id';return [pscustomobject]$response}
   try{
    if([string]$Intent.origin -cne 'SYNTHETIC_TEST' -or
       [string]$Intent.status -cne 'REVIEW_REQUIRED' -or
       [string]$Intent.execution -cne 'NONE'){
     $response.reason='untrusted_plan_origin';return [pscustomobject]$response
    }
    if([string]$Intent.taskId -notmatch '^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$' -or
       [string]$Intent.observation.snapshotId -notmatch '^[a-f0-9]{32}$' -or
       [int]$Intent.target.pid -le 0 -or [long]$Intent.target.hwnd -le 0 -or
       [long]$Intent.target.processStartUtcTicks -le 0){
      $response.reason='invalid_intent_scope';return [pscustomobject]$response
    }
    $role=[string]$Intent.selector.role
    $action=[string]$Intent.proposedAction
    $outcome=[string]$Intent.expectedOutcome
    $compatible=($action -ceq 'Toggle' -and $role -ceq 'CheckBox' -and $outcome -cin @('Checked','Unchecked')) -or
      ($action -ceq 'Select' -and $role -cin @('TabItem','RadioButton') -and $outcome -ceq 'Selected') -or
      ($action -ceq 'Invoke' -and $role -cin @('Button','MenuItem') -and $outcome -cin @('DialogOpened','ControlStateChanged'))
    if(-not $compatible -or [string]$Intent.selector.labelFingerprint -cnotmatch '^[a-f0-9]{64}$'){
     $response.reason='invalid_action_binding';return [pscustomobject]$response
    }
    $expiry=[datetime]::Parse([string]$Intent.observation.previewExpiresAtUtc,[Globalization.CultureInfo]::InvariantCulture,[Globalization.DateTimeStyles]::RoundtripKind).ToUniversalTime()
    if($expiry -le $utc){$response.reason='plan_expired';return [pscustomobject]$response}
    if(($expiry-$utc).TotalSeconds -gt 30){$response.reason='expiry_too_long';return [pscustomobject]$response}
    $digest=New-MapleBrokerTestDigest $Intent
   }catch{$response.reason='invalid_intent_schema';return [pscustomobject]$response}
   $entry=[pscustomobject]@{
    digest=$digest
    expiresUtc=$expiry
    state='PENDING_TEST_REVIEW'
   }
   $Model.entries[$planId]=$entry
   $response.status='SIMULATED_REGISTERED'
   $response.reason='test_only'
   $response.state=$entry.state
   return [pscustomobject]$response
  }
  if($null -eq $entry){$response.reason='unknown_plan';return [pscustomobject]$response}
  try{$currentDigest=New-MapleBrokerTestDigest $Intent}
  catch{$response.reason='invalid_intent_schema';return [pscustomobject]$response}
  if($currentDigest -cne $entry.digest){$response.reason='intent_binding_mismatch';return [pscustomobject]$response}
  $response.state=[string]$entry.state
  if($Operation -eq 'Read'){
   $response.status='SIMULATED_STATE'
   $response.reason='test_only'
   return [pscustomobject]$response
  }
  # Check expiry before every attempted transition, not just at registration.
  if($utc -ge $entry.expiresUtc -and $entry.state -in @('PENDING_TEST_REVIEW','REVIEWED_TEST_ONLY')){
   $entry.state='EXPIRED_TEST_ONLY'
   $response.reason='plan_expired'
   $response.state=$entry.state
   return [pscustomobject]$response
  }
  if($Operation -eq 'Cancel'){
   if($entry.state -in @('PENDING_TEST_REVIEW','REVIEWED_TEST_ONLY')){
    $entry.state='CANCELLED_TEST_ONLY'
    $response.status='SIMULATED_CANCELLED';$response.reason='test_only'
   }elseif($entry.state -eq 'RESERVED_TEST_ONLY'){
    # A stop after potential dispatch cannot claim an external side effect was undone.
    $entry.state='UNKNOWN_TEST_ONLY'
    $response.status='SIMULATED_UNCERTAIN';$response.reason='in_flight_effect_unknown'
   }else{$response.reason='terminal_or_already_consumed'}
   $response.state=$entry.state
   return [pscustomobject]$response
  }
  if($Operation -eq 'SimulateReview'){
   if(-not $SimulatedOwnerReview){$response.reason='no_simulated_review';return [pscustomobject]$response}
   if($entry.state -ne 'PENDING_TEST_REVIEW'){$response.reason='replay_or_invalid_transition';return [pscustomobject]$response}
   $entry.state='REVIEWED_TEST_ONLY'
   $response.status='SIMULATED_REVIEWED';$response.reason='test_only'
  }elseif($Operation -eq 'Reserve'){
   if($entry.state -ne 'REVIEWED_TEST_ONLY'){$response.reason='replay_or_invalid_transition';return [pscustomobject]$response}
   $entry.state='RESERVED_TEST_ONLY'
   $response.status='SIMULATED_RESERVED';$response.reason='no_dispatcher'
  }elseif($Operation -eq 'RecordOutcome'){
   if($entry.state -ne 'RESERVED_TEST_ONLY'){$response.reason='replay_or_invalid_transition';return [pscustomobject]$response}
   switch($SimulatedOutcome){
    'MATCH' {$entry.state='SIMULATED_VERIFIED'}
    'MISMATCH' {$entry.state='SIMULATED_FAILED'}
    default {$entry.state='UNKNOWN_TEST_ONLY'}
   }
   $response.status='SIMULATED_OUTCOME_RECORDED';$response.reason='no_actual_postcondition'
  }
  $response.state=$entry.state
  return [pscustomobject]$response
 }finally{[Threading.Monitor]::Exit($Model.syncRoot)}
}
