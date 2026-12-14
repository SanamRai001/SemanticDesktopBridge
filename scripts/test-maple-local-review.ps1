# Maple P1C local-review entry rejection tests. No UI shown or OS input.
[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$script=Join-Path $PSScriptRoot 'maple-local-review.ps1'
$pwsh=Join-Path $PSHOME 'powershell.exe'
$checks=[Collections.Generic.List[object]]::new()
function Check([string]$name,[bool]$ok){
 $checks.Add([pscustomobject]@{name=$name;passed=$ok})
}
$base=@(
 '-Mode','Validate','-ExpectedProcessId','1','-ExpectedWindowHandle','1',
 '-ExpectedStartUtcTicks','1','-TaskId','12345678-1234-1234-1234-1234567890ab',
 '-Role','CheckBox','-Label','Sample Option',
 '-ActionKind','Toggle','-ExpectedOutcome','Checked'
)
function Invoke-Check([string]$name,[string[]]$arguments,[string]$expected){
 $raw=@(& $pwsh -NoProfile -NonInteractive -File $script @arguments)
 $value=$null
 try{
  if($raw.Count -eq 1){$value=$raw[0]|ConvertFrom-Json -ErrorAction Stop}
 }catch{}
 Check $name ($null -ne $value -and $value.status -eq 'BLOCKED' -and
  $value.errorCode -eq $expected -and $value.authorization -eq 'NOT_ISSUED' -and
  $value.execution -eq 'NONE' -and -not $value.reviewIsExecutionGrant)
}
Invoke-Check 'missing-scope' @('-Mode','Validate') 'scope_required'
Invoke-Check 'invalid-task' @('-Mode','Validate','-ExpectedProcessId','1','-ExpectedWindowHandle','1','-ExpectedStartUtcTicks','1','-TaskId','oops') 'invalid_task_id'
Invoke-Check 'mismatched-live-window' $base 'plan_not_reviewable'
$badLabel=@($base);$index=[array]::IndexOf($badLabel,'-Label')
$badLabel[$index+1]='A'*81
Invoke-Check 'oversized-label' $badLabel 'invalid_selector'
$badAction=@($base);$index=[array]::IndexOf($badAction,'-ActionKind')
$badAction[$index+1]='Shell'
Invoke-Check 'deny-shell-proposal' $badAction 'invalid_action_request'
$wrongPair=@($base);$index=[array]::IndexOf($wrongPair,'-Role')
$wrongPair[$index+1]='Button'
Invoke-Check 'deny-invalid-role-action-pair' $wrongPair 'plan_not_reviewable'
$blockedPrompt=@($base);$blockedPrompt[1]='Prompt'
Invoke-Check 'invalid-scope-prompt-does-not-show' $blockedPrompt 'plan_not_reviewable'
$failed=@($checks|Where-Object{-not $_.passed})
[pscustomobject]@{
 suite='maple-p1c-local-review-rejections'
 passed=$checks.Count-$failed.Count;failed=$failed.Count
 checks=@($checks.ToArray())
}|ConvertTo-Json -Compress -Depth 5
if($failed.Count){exit 1}
