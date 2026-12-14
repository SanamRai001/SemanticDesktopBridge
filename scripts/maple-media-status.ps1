# Read-only Windows system media session probe.
# Does not open windows, read media titles/history, or change playback.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Write-MediaStatus {
  param([string]$Status,[string]$Reason,[int]$FirefoxSessionCount=0,[string]$PlaybackStatus='UNKNOWN')
  $receipt = @{
    schema = 'maple.media-status/0.1'
    status = $Status
    reason = $Reason
    firefoxSessionCount = $FirefoxSessionCount
    playbackStatus = $PlaybackStatus
    metadataRead = $false
    appActionExecuted = $false
    autoplayVerified = $false
  }
  $receipt | ConvertTo-Json -Compress -Depth 3
}

try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $managerType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime]
  if ($null -eq $managerType) {
    Write-MediaStatus -Status 'UNSUPPORTED' -Reason 'manager_type_not_available'
    exit 0
  }
  $operation = $managerType::RequestAsync()
  $asTaskMethod = @([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and $_.GetParameters().Length -eq 1
  } | Select-Object -First 1)
  if ($asTaskMethod.Count -ne 1) {
    Write-MediaStatus -Status 'UNSUPPORTED' -Reason 'winrt_task_bridge_unavailable'
    exit 0
  }
  $task = $asTaskMethod[0].MakeGenericMethod($managerType).Invoke($null,@($operation))
  if (-not $task.Wait(2500)) {
    Write-MediaStatus -Status 'UNKNOWN' -Reason 'media_manager_timeout'
    exit 0
  }
  $sessions = @($task.Result.GetSessions())
  $firefox = @($sessions | Where-Object { $_.SourceAppUserModelId -match '(?i)(firefox|mozilla)' })
  if ($firefox.Count -eq 0) {
    Write-MediaStatus -Status 'NO_FIREFOX_SESSION' -Reason 'media_session_not_exposed'
    exit 0
  }
  if ($firefox.Count -gt 1) {
    Write-MediaStatus -Status 'AMBIGUOUS' -Reason 'multiple_firefox_sessions' -FirefoxSessionCount $firefox.Count
    exit 0
  }
  $playback = [string]$firefox[0].GetPlaybackInfo().PlaybackStatus
  if ($playback -notin @('Playing','Paused','Stopped','Changing','Closed','Opened')) {
    $playback = 'UNKNOWN'
  }
  Write-MediaStatus -Status 'FIREFOX_SESSION_FOUND' -Reason 'read_only_session_snapshot' -FirefoxSessionCount 1 -PlaybackStatus $playback
} catch {
  # Do not return raw OS exceptions, session titles or private app information.
  Write-MediaStatus -Status 'UNKNOWN' -Reason 'media_api_unavailable_or_failed'
}
