# Maple P1B: deterministic dry-run policy unit tests. No Windows UI or input.
[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'maple-plan-policy.ps1')
$now=[datetime]::SpecifyKind([datetime]'2026-10-31T10:00:00',[DateTimeKind]::Utc)
$target=[pscustomobject]@{pid=4321;hwnd=987654;processStartUtcTicks=638000000000000000}
function FreshContext {
 return [pscustomobject]@{
  target=[pscustomobject]@{pid=4321;hwnd=987654;processStartUtcTicks=638000000000000000}
  snapshotId='1234567890abcdef1234567890abcdef'
  observedAtUtc=$now.AddMilliseconds(-500).ToString('o')
  matchCount=1;ambiguous=$false;truncated=$false
  stopRequested=$false;userTakeover=$false;unexpectedDialog=$false;replayDetected=$false
 }
}
function Proposal {
 return [pscustomobject]@{
  taskId='12345678-1234-1234-1234-1234567890ab'
  actionKind='Toggle'
  expectedOutcome='Checked'
  role='CheckBox';label='Sample Option'
  target=[pscustomobject]@{pid=4321;hwnd=987654;processStartUtcTicks=638000000000000000}
 }
}
$checks=[Collections.Generic.List[object]]::new()
function Check([string]$name,[bool]$passed){
 $checks.Add([pscustomobject]@{name=$name;passed=$passed})
}
function Decision($context,$request){
 return Test-MaplePlanPolicy -Context $context -Request $request -NowUtc $now
}
$base=Decision (FreshContext) (Proposal)
Check 'fresh-unique-preview-requires-review' ($base.status -eq 'REVIEW_REQUIRED' -and $base.reason -eq 'local_approval_unavailable')
Check 'preview-never-authority' (-not $base.executionAllowed -and $base.localApproval -eq 'NOT_AVAILABLE' -and $base.plan.missingGates -contains 'trusted_local_approval')
Check 'privacy-hash-not-raw-label' ($base.plan.selector.labelFingerprint -match '^[a-f0-9]{64}$' -and $null -eq $base.plan.selector.displayLabel -and -not (($base|ConvertTo-Json -Depth 10).Contains('Sample Option')))
Check 'plan-preview-expires-after-ten-seconds' (([datetime]::Parse($base.plan.observation.previewExpiresAtUtc,[Globalization.CultureInfo]::InvariantCulture,[Globalization.DateTimeStyles]::RoundtripKind).ToUniversalTime() - $now).TotalSeconds -eq 10)
$c=FreshContext;$c.matchCount=2
$r=Decision $c (Proposal);Check 'duplicate-denied' ($r.reason -eq 'ambiguous_selector' -and -not $r.executionAllowed)
$c=FreshContext;$c.ambiguous=$true
Check 'explicit-ambiguity-denied' ((Decision $c (Proposal)).reason -eq 'ambiguous_selector')
$c=FreshContext;$c.matchCount=0
Check 'absent-target-denied' ((Decision $c (Proposal)).reason -eq 'target_not_found')
$c=FreshContext;$c.truncated=$true
Check 'truncated-tree-denied' ((Decision $c (Proposal)).reason -eq 'incomplete_scope')
$c=FreshContext;$c.observedAtUtc=$now.AddMilliseconds(-5001).ToString('o')
Check 'stale-observation-denied' ((Decision $c (Proposal)).reason -eq 'observation_stale')
$c=FreshContext;$c.observedAtUtc=$now.AddMilliseconds(251).ToString('o')
Check 'future-observation-denied' ((Decision $c (Proposal)).reason -eq 'observation_stale')
$c=FreshContext;$c.snapshotId='bad'
Check 'invalid-snapshot-denied' ((Decision $c (Proposal)).reason -eq 'invalid_snapshot')
$c=FreshContext;$c.target.pid++
Check 'wrong-pid-denied' ((Decision $c (Proposal)).reason -eq 'target_mismatch')
$c=FreshContext;$c.target.hwnd++
Check 'wrong-hwnd-denied' ((Decision $c (Proposal)).reason -eq 'target_mismatch')
$c=FreshContext;$c.target.processStartUtcTicks++
Check 'wrong-process-start-denied' ((Decision $c (Proposal)).reason -eq 'target_mismatch')
$c=FreshContext;$c.stopRequested=$true
Check 'stop-denied' ((Decision $c (Proposal)).reason -eq 'stop_requested')
$c=FreshContext;$c.userTakeover=$true
Check 'takeover-denied' ((Decision $c (Proposal)).reason -eq 'user_takeover')
$c=FreshContext;$c.unexpectedDialog=$true
Check 'unexpected-dialog-denied' ((Decision $c (Proposal)).reason -eq 'unexpected_dialog')
$c=FreshContext;$c.replayDetected=$true
Check 'simulated-replay-denied' ((Decision $c (Proposal)).reason -eq 'replay_detected')
$r=Proposal;$r.taskId='invalid'
Check 'invalid-task-id-denied' ((Decision (FreshContext) $r).reason -eq 'invalid_task_id')
$r=Proposal;$r.actionKind='Shell'
Check 'shell-action-unsupported' ((Decision (FreshContext) $r).reason -eq 'unsupported_action')
$r=Proposal;$r.role='Button'
Check 'wrong-role-for-toggle-denied' ((Decision (FreshContext) $r).reason -eq 'invalid_action_postcondition')
$r=Proposal;$r.expectedOutcome='DialogOpened'
Check 'wrong-postcondition-for-toggle-denied' ((Decision (FreshContext) $r).reason -eq 'invalid_action_postcondition')
$r=Proposal;$r.label=('X'*81)
Check 'oversized-label-denied' ((Decision (FreshContext) $r).reason -eq 'invalid_selector')
$r=Proposal;$r.label="Injected`ntext"
Check 'control-character-label-denied' ((Decision (FreshContext) $r).reason -eq 'invalid_selector')
$r=Proposal;$r|Add-Member -NotePropertyName approved -NotePropertyValue $true
$r|Add-Member -NotePropertyName grant -NotePropertyValue ([pscustomobject]@{issuer='model';expiresAtUtc=$now.AddHours(1).ToString('o')})
$fake=Decision (FreshContext) $r
Check 'untrusted-model-grant-is-inert' ($fake.status -eq 'REVIEW_REQUIRED' -and -not $fake.executionAllowed -and $fake.localApproval -eq 'NOT_AVAILABLE')
$r=Proposal;$r.actionKind='Select';$r.role='TabItem';$r.expectedOutcome='Selected'
Check 'select-proposal-review-only' ((Decision (FreshContext) $r).status -eq 'REVIEW_REQUIRED')
$r=Proposal;$r.actionKind='Invoke';$r.role='Button';$r.expectedOutcome='DialogOpened'
Check 'invoke-proposal-review-only' ((Decision (FreshContext) $r).status -eq 'REVIEW_REQUIRED')
$r=Proposal;$r.actionKind='Invoke';$r.role='Button';$r.expectedOutcome='SentEmail'
Check 'unsupported-postcondition-denied' ((Decision (FreshContext) $r).reason -eq 'invalid_action_postcondition')
$failed=@($checks | Where-Object{-not $_.passed})
[pscustomobject]@{suite='maple-p1b-plan-policy-offline';passed=$checks.Count-$failed.Count;failed=$failed.Count;checks=@($checks.ToArray())}|ConvertTo-Json -Depth 5 -Compress
if($failed.Count){exit 1}
