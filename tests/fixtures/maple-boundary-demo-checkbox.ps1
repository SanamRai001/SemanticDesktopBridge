# Maple Phases A-D DEMO ONLY: owned offscreen WPF checkbox; no arbitrary target.
[CmdletBinding()]
param(
 [ValidateSet('Fixture','Observe')][string]$Mode='Observe',
 [Parameter(Mandatory)][string]$FixtureDir,
 [ValidateRange(1,2147483647)][int]$ExpectedProcessId=1,
 [ValidateRange(1,[long]::MaxValue)][long]$ExpectedStartUtcTicks=1,
 [ValidateRange(1,[long]::MaxValue)][long]$ExpectedHandle=1,
 [ValidateSet('Checked','Unchecked')][string]$DesiredState='Checked'
)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
function Assert-OwnDir([string]$value){
 $full=[IO.Path]::GetFullPath($value).TrimEnd('\')
 $temp=[IO.Path]::GetFullPath($env:TEMP).TrimEnd('\')
 if(-not [string]::Equals([IO.Path]::GetDirectoryName($full),$temp,[StringComparison]::OrdinalIgnoreCase)){
  throw 'not_direct_child_of_os_temp'
 }
 if([IO.Path]::GetFileName($full) -cnotmatch '^maple-boundary-demo-[a-f0-9]{32}$'){
  throw 'not_owned_fixture_name'
 }
 $info=Get-Item -LiteralPath $full -ErrorAction Stop
 if(-not $info.PSIsContainer -or ($info.Attributes -band [IO.FileAttributes]::ReparsePoint)){
  throw 'not_real_owned_folder'
 }
 return $full
}
$dir=Assert-OwnDir $FixtureDir
$ready=Join-Path $dir 'ready.txt'
if($Mode -eq 'Fixture'){
 Add-Type -AssemblyName PresentationFramework
 Add-Type -AssemblyName PresentationCore
 Add-Type -AssemblyName WindowsBase
 $w=[Windows.Window]::new()
 $w.Title='Maple Owned Boundary Demo Checkbox'
 $w.ShowActivated=$false
 $w.ShowInTaskbar=$false
 $w.WindowStyle=[Windows.WindowStyle]::ToolWindow
 $w.WindowStartupLocation=[Windows.WindowStartupLocation]::Manual
 $w.Left=-16000;$w.Top=-16000
 $w.Width=210;$w.Height=110
 $check=[Windows.Controls.CheckBox]::new()
 $check.Content='Synthetic demo option'
 $check.IsChecked=$false
 [Windows.Automation.AutomationProperties]::SetAutomationId($check,'MapleDemoSyntheticOption')
 $w.Content=$check
 $w.Add_SourceInitialized({
  $handle=[Windows.Interop.WindowInteropHelper]::new($w).Handle
  [IO.File]::WriteAllText($ready,[string]$handle.ToInt64())
 })
 $signal=Join-Path $dir 'request.checked'
 $applied=Join-Path $dir 'applied.txt'
 $signalTimer=[Windows.Threading.DispatcherTimer]::new()
 $signalTimer.Interval=[TimeSpan]::FromMilliseconds(80)
 $signalTimer.Add_Tick({
  if(Test-Path -LiteralPath $signal -PathType Leaf){
   if([IO.File]::ReadAllText($signal) -cne 'Checked'){$signalTimer.Stop();return}
   $check.IsChecked=$true
   [IO.File]::WriteAllText($applied,'Checked')
   $signalTimer.Stop()
  }
 })
 $signalTimer.Start()
 $timer=[Windows.Threading.DispatcherTimer]::new()
 $timer.Interval=[TimeSpan]::FromMilliseconds(30000)
 $timer.Add_Tick({$timer.Stop();$w.Close()})
 $timer.Start()
 $app=[Windows.Application]::new()
 [void]$app.Run($w)
 exit 0
}
# All targeted UIA requests use exact PID/HWND/start and fixed test title + AutomationId.
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
if(-not ('MapleDemoWindowOwnership' -as [type])){
 Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class MapleDemoWindowOwnership{
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hwnd,StringBuilder buffer,int len);
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
'@
}
$process=Get-Process -Id $ExpectedProcessId -ErrorAction Stop
if([long]$process.StartTime.ToUniversalTime().Ticks -ne $ExpectedStartUtcTicks){throw 'stale_pid_start'}
[uint32]$owner=0
$handle=[IntPtr]::new($ExpectedHandle)
[void][MapleDemoWindowOwnership]::GetWindowThreadProcessId($handle,[ref]$owner)
if($owner -ne $ExpectedProcessId){throw 'wrong_window_owner'}
$name=[Text.StringBuilder]::new(128)
[void][MapleDemoWindowOwnership]::GetWindowText($handle,$name,128)
if($name.ToString() -cne 'Maple Owned Boundary Demo Checkbox'){throw 'not_demo_window'}
if([MapleDemoWindowOwnership]::GetForegroundWindow() -eq $handle){throw 'fixture_is_foreground'}
$root=[Windows.Automation.AutomationElement]::FromHandle($handle)
if($null -eq $root){throw 'demo_root_unavailable'}
$condition=[Windows.Automation.PropertyCondition]::new(
 [Windows.Automation.AutomationElement]::AutomationIdProperty,'MapleDemoSyntheticOption')
$found=$root.FindAll([Windows.Automation.TreeScope]::Descendants,$condition)
if($found.Count -ne 1){throw 'demo_selector_not_unique'}
$element=$found.Item(0)
if(-not $element.Current.IsEnabled){throw 'demo_control_disabled'}
$pattern=[Windows.Automation.TogglePattern]$element.GetCurrentPattern([Windows.Automation.TogglePattern]::Pattern)
$before=[string]$pattern.Current.ToggleState
if($before -notin @('On','Off')){throw 'unsupported_toggle_state'}
$after=[string]$pattern.Current.ToggleState
[ordered]@{
 status='OWNED_FIXTURE_OBSERVED';mode=$Mode
 state=if($after -eq 'On'){'Checked'}else{'Unchecked'}
 scopeMatched=$true;uniqueControl=$true;execution='NONE'
}|ConvertTo-Json -Compress
