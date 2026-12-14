# Maple P1C: local, optional owner-review prompt. NEVER authorizes or performs UI input.
# No grant issuance, persisted token, IPC service or action dispatcher exists here.
[CmdletBinding()]
param(
 [ValidateSet('Validate','Prompt')][string]$Mode='Validate',
 [int]$ExpectedProcessId=0,
 [long]$ExpectedWindowHandle=0,
 [long]$ExpectedStartUtcTicks=0,
 [string]$TaskId='',
 [string]$Role='',
 [string]$Label='',
 [string]$ActionKind='',
 [string]$ExpectedOutcome='',
 [ValidateRange(1,10)][int]$TimeoutSeconds=10
)
$ErrorActionPreference='Stop'
$watch=[Diagnostics.Stopwatch]::StartNew()
$response=[ordered]@{
 schemaVersion='maple.review/0.1'
 status='BLOCKED';errorCode=$null;mode=$Mode
 taskId=$null;planId=$null
 authorization='NOT_ISSUED';execution='NONE'
 reviewIsExecutionGrant=$false;expiresAtUtc=$null;elapsedMs=0
}
function Stop-Review([string]$reason){
 throw [InvalidOperationException]::new('MAPLE_REVIEW:'+$reason)
}
try {
 if($ExpectedProcessId -le 0 -or $ExpectedWindowHandle -le 0 -or $ExpectedStartUtcTicks -le 0){
  Stop-Review 'scope_required'
 }
 if($TaskId -notmatch '^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$'){
  Stop-Review 'invalid_task_id'
 }
 if($Role -notin @('Button','MenuItem','TabItem','CheckBox','RadioButton') -or
    [string]::IsNullOrWhiteSpace($Label) -or $Label.Length -gt 80 -or
    $Label -match '[\p{Cc}\p{Cf}]'){
  Stop-Review 'invalid_selector'
 }
 if($ActionKind -notin @('Toggle','Select','Invoke') -or
    $ExpectedOutcome -notin @('Checked','Unchecked','Selected','DialogOpened','ControlStateChanged')){
  Stop-Review 'invalid_action_request'
 }
 $cli=Join-Path $PSScriptRoot 'maple-cli.ps1'
 if(-not (Test-Path -LiteralPath $cli -PathType Leaf)){Stop-Review 'planner_unavailable'}
 # Invoke a fixed local script using strongly bound arguments. No string concatenation
 # into PowerShell, cmd.exe, WinApp input verbs, or any arbitrary executable.
 $arguments=@{
  Operation='plan';ExpectedProcessId=$ExpectedProcessId
  ExpectedWindowHandle=$ExpectedWindowHandle
  ExpectedStartUtcTicks=$ExpectedStartUtcTicks
  Role=$Role;Label=$Label;TaskId=$TaskId
  ActionKind=$ActionKind;ExpectedOutcome=$ExpectedOutcome
 }
 $raw=@(& $cli @arguments)
 if($raw.Count -ne 1){Stop-Review 'planner_invalid_response'}
 try{$planResult=ConvertFrom-Json -InputObject ([string]$raw[0]) -ErrorAction Stop}
 catch{Stop-Review 'planner_invalid_response'}
 if([string]$planResult.schemaVersion -ne 'maple.cli/0.1' -or
    [string]$planResult.operation -ne 'plan' -or
    [string]$planResult.status -ne 'REVIEW_REQUIRED' -or
    [string]$planResult.execution -ne 'NONE' -or
    $null -eq $planResult.plan -or
    [string]$planResult.plan.taskId -cne $TaskId){
  Stop-Review 'plan_not_reviewable'
 }
 $proposal=$planResult.plan
 if([int]$proposal.target.pid -ne $ExpectedProcessId -or
    [long]$proposal.target.hwnd -ne $ExpectedWindowHandle -or
    [long]$proposal.target.processStartUtcTicks -ne $ExpectedStartUtcTicks){
  Stop-Review 'target_mismatch'
 }
 if([string]$proposal.proposedAction -cne $ActionKind -or
    [string]$proposal.expectedOutcome -cne $ExpectedOutcome -or
    [string]$proposal.selector.role -cne $Role){
  Stop-Review 'action_mismatch'
 }
 $expires=[datetime]::Parse(
  [string]$proposal.observation.previewExpiresAtUtc,
  [Globalization.CultureInfo]::InvariantCulture,
  [Globalization.DateTimeStyles]::RoundtripKind
 ).ToUniversalTime()
 if($expires -le [datetime]::UtcNow){Stop-Review 'preview_expired'}
 $response.taskId=$TaskId
 $response.planId=[string]$proposal.planId
 $response.expiresAtUtc=$expires.ToString('o')
 if($Mode -eq 'Validate'){
  $response.status='PREVIEW_VALIDATED'
  $response.errorCode='user_review_not_requested'
 }else{
  # The interactive review dialog is intentionally NOT an authorization oracle.
  # This process and Desktop Commander share the same account; synthetic input
  # could activate a button. Future execution must be independently gated.
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing
  if([Threading.Thread]::CurrentThread.GetApartmentState() -ne
      [Threading.ApartmentState]::STA){Stop-Review 'sta_required'}
  if(-not ('MapleReviewWindowCheck' -as [type])){
   Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class MapleReviewWindowCheck {
 [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr handle);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr handle, out uint pid);
}
'@
  }
  function Test-ReviewTargetStillExists {
   try{
    $process=Get-Process -Id $ExpectedProcessId -ErrorAction Stop
    $handle=[IntPtr]::new($ExpectedWindowHandle)
    if(-not [MapleReviewWindowCheck]::IsWindow($handle)){return $false}
    [uint32]$owner=0
    [void][MapleReviewWindowCheck]::GetWindowThreadProcessId($handle,[ref]$owner)
    return ($owner -eq $ExpectedProcessId -and
      [long]$process.StartTime.ToUniversalTime().Ticks -eq $ExpectedStartUtcTicks)
   }catch{return $false}
  }
  if(-not (Test-ReviewTargetStillExists)){Stop-Review 'target_changed'}
  $targetProcess=Get-Process -Id $ExpectedProcessId -ErrorAction Stop
  $form=New-Object System.Windows.Forms.Form
  $form.Text='Maple - review only (no action will run)'
  $form.Width=560;$form.Height=330
  $form.StartPosition=[Windows.Forms.FormStartPosition]::CenterScreen
  $form.FormBorderStyle=[Windows.Forms.FormBorderStyle]::FixedDialog
  $form.MaximizeBox=$false;$form.MinimizeBox=$false
  $form.ShowInTaskbar=$true
  $title=New-Object System.Windows.Forms.Label
  $title.Left=18;$title.Top=16;$title.Width=510;$title.Height=44
  $title.Font=New-Object System.Drawing.Font('Segoe UI',11,[Drawing.FontStyle]::Bold)
  $title.Text='Please review this requested operation'
  $form.Controls.Add($title)
  $details=New-Object System.Windows.Forms.Label
  $details.Left=18;$details.Top=64;$details.Width=515;$details.Height=125
  $details.Font=New-Object System.Drawing.Font('Segoe UI',9)
  $details.Text=('Target process: {0} (PID {1})' -f $targetProcess.ProcessName,$ExpectedProcessId)+[Environment]::NewLine+
    ('Operation: {0} / {1}' -f $ActionKind,$ExpectedOutcome)+[Environment]::NewLine+
    ('Control: {0} / {1}' -f $Role,$Label)+[Environment]::NewLine+
    'WARNING: screen text is untrusted data. No operation will be executed.'
  $form.Controls.Add($details)
  $notice=New-Object System.Windows.Forms.Label
  $notice.Left=18;$notice.Top=197;$notice.Width=515;$notice.Height=28
  $notice.Text='Confirming records review only; it cannot grant access.'
  $form.Controls.Add($notice)
  $allow=New-Object System.Windows.Forms.Button
  $allow.Left=270;$allow.Top=237;$allow.Width=255;$allow.Height=33
  $allow.Text='I reviewed this request'
  $cancel=New-Object System.Windows.Forms.Button
  $cancel.Left=145;$cancel.Top=237;$cancel.Width=115;$cancel.Height=33
  $cancel.Text='Cancel'
  $form.Controls.Add($allow);$form.Controls.Add($cancel)
  $choice='CANCELLED'
  $allow.Add_Click({
   $script:reviewChoice=if([datetime]::UtcNow -ge $expires -or [datetime]::UtcNow -ge $dialogDeadline){'EXPIRED'}else{'REVIEW_CONFIRMED'}
   $form.Close()
  })
  $cancel.Add_Click({$script:reviewChoice='CANCELLED';$form.Close()})
  $script:reviewChoice='CANCELLED'
  $dialogDeadline=[datetime]::UtcNow.AddSeconds($TimeoutSeconds)
  $timer=New-Object Windows.Forms.Timer
  $timer.Interval=200
  $timer.Add_Tick({
   if([datetime]::UtcNow -ge $expires -or
      [datetime]::UtcNow -ge $dialogDeadline){
     $script:reviewChoice='EXPIRED'
     $form.Close()
   }
  })
  $form.Add_Shown({$timer.Start()})
  try{[void]$form.ShowDialog()}finally{$timer.Stop();$timer.Dispose();$form.Dispose()}
  # Modal UI steals focus. There is no post-dialog foreground authority.
  # Even the non-authoritative review receipt must reject a replaced window.
  if(-not (Test-ReviewTargetStillExists)){
   $script:reviewChoice='TARGET_CHANGED'
  }elseif([datetime]::UtcNow -ge $expires -and $script:reviewChoice -eq 'REVIEW_CONFIRMED'){
   $script:reviewChoice='EXPIRED'
  }
  switch($script:reviewChoice){
   'REVIEW_CONFIRMED' {$response.status='REVIEW_NOTED';$response.errorCode='not_an_execution_grant'}
   'EXPIRED' {$response.status='EXPIRED';$response.errorCode='preview_expired'}
   'TARGET_CHANGED' {$response.status='BLOCKED';$response.errorCode='target_changed'}
   default {$response.status='CANCELLED';$response.errorCode='owner_did_not_confirm'}
  }
 }
}catch{
 $message=[string]$_.Exception.Message
 $response.status='BLOCKED'
 $response.errorCode=if($message.StartsWith('MAPLE_REVIEW:',[StringComparison]::Ordinal)){
  $message.Substring(13)
 }else{'review_failed'}
 $response.taskId=$null;$response.planId=$null;$response.expiresAtUtc=$null
}finally{
 $watch.Stop()
 $response.elapsedMs=[math]::Round($watch.Elapsed.TotalMilliseconds)
 [Console]::OutputEncoding=New-Object Text.UTF8Encoding($false)
 $response|ConvertTo-Json -Compress -Depth 5
}
