# Maple P4: disposable, non-activating WPF automation provider and exact-HWND probe.
# Fixture Mode creates only a test-owned offscreen window. Probe Mode is strictly read-only.
[CmdletBinding()]
param(
 [ValidateSet('Fixture','Probe')][string]$Mode='Probe',
 [string]$FixtureDir='',
 [ValidateRange(1,2147483647)][int]$ExpectedProcessId=1,
 [ValidateRange(1,[long]::MaxValue)][long]$ExpectedHandle=1,
 [ValidateRange(1,[long]::MaxValue)][long]$ExpectedStartUtcTicks=1
)
$ErrorActionPreference='Stop'
function Assert-P4FixtureDir([string]$folder) {
 if([string]::IsNullOrWhiteSpace($folder)){throw 'fixture_path_missing'}
 $absolute=[IO.Path]::GetFullPath($folder).TrimEnd('\')
 $root=[IO.Path]::GetFullPath($env:TEMP).TrimEnd('\')
 if(-not [string]::Equals([IO.Path]::GetDirectoryName($absolute),$root,[StringComparison]::OrdinalIgnoreCase)){
  throw 'fixture_path_not_direct_temp_child'
 }
 if([IO.Path]::GetFileName($absolute) -cnotmatch '^maple-p4-uia-[a-f0-9]{32}$'){
  throw 'fixture_path_not_owned_name'
 }
 if(-not(Test-Path -LiteralPath $absolute -PathType Container)){throw 'fixture_directory_missing'}
 $item=Get-Item -LiteralPath $absolute
 if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'fixture_directory_reparse'}
 return $absolute
}
$dir=Assert-P4FixtureDir $FixtureDir
$ready=Join-Path $dir 'ready.txt'
$trigger=Join-Path $dir 'stall.flag'
$entered=Join-Path $dir 'entered.txt'
if($Mode -eq 'Fixture'){
 Add-Type -AssemblyName PresentationFramework
 Add-Type -AssemblyName PresentationCore
 Add-Type -AssemblyName WindowsBase
 Add-Type -AssemblyName UIAutomationTypes
 Add-Type -AssemblyName UIAutomationProvider
 Add-Type -AssemblyName System.Xaml
 $csharp=@'
using System;
using System.IO;
using System.Threading;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Automation.Peers;
public sealed class MapleP4SlowButton : Button {
 protected override AutomationPeer OnCreateAutomationPeer() { return new MapleP4SlowButtonPeer(this); }
}
public sealed class MapleP4SlowButtonPeer : ButtonAutomationPeer {
 public static string TriggerPath;
 public static string EnteredPath;
 public MapleP4SlowButtonPeer(Button b):base(b) {}
 protected override string GetNameCore(){
   if(!String.IsNullOrEmpty(TriggerPath) && File.Exists(TriggerPath)){
     File.WriteAllText(EnteredPath, "slow-name-read-entered");
     Thread.Sleep(4500);
   }
   return "P4 Synthetic Slow Button";
 }
}
'@
 Add-Type -TypeDefinition $csharp -ReferencedAssemblies @(
  [Windows.Controls.Button].Assembly.Location,
  [Windows.UIElement].Assembly.Location,
  [Windows.Threading.Dispatcher].Assembly.Location,
  [Windows.Automation.AutomationElementIdentifiers].Assembly.Location,
  [System.Windows.Markup.IQueryAmbient].Assembly.Location,
  [Windows.Automation.Provider.IInvokeProvider].Assembly.Location
 ) -ErrorAction Stop
 [MapleP4SlowButtonPeer]::TriggerPath=$trigger
 [MapleP4SlowButtonPeer]::EnteredPath=$entered
 $w=[Windows.Window]::new()
 $w.Title='Maple P4 Disposable Slow Provider'
 $w.ShowActivated=$false;$w.ShowInTaskbar=$false
 $w.WindowStyle=[Windows.WindowStyle]::ToolWindow
 $w.WindowStartupLocation=[Windows.WindowStartupLocation]::Manual
 $w.Left=-16000;$w.Top=-16000
 $w.Width=230;$w.Height=110
 $b=[MapleP4SlowButton]::new()
 $b.Content='P4 synthetic'
 [Windows.Automation.AutomationProperties]::SetAutomationId($b,'P4SlowName')
 $w.Content=$b
 $w.Add_SourceInitialized({
  $handle=[Windows.Interop.WindowInteropHelper]::new($w).Handle.ToInt64()
  [IO.File]::WriteAllText($ready,([string]$handle))
 })
 $timer=[Windows.Threading.DispatcherTimer]::new()
 $timer.Interval=[TimeSpan]::FromMilliseconds(25000)
 $timer.Add_Tick({$timer.Stop();$w.Close()})
 $timer.Start()
 $app=[Windows.Application]::new()
 [void]$app.Run($w)
 exit 0
}
# Probe: do not enumerate arbitrary windows, focus, click or read user data.
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
if(-not ('MapleP4WinHandle' -as [type])){
 Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class MapleP4WinHandle {
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr window,System.Text.StringBuilder buffer,int count);
}
'@
}
$proc=Get-Process -Id $ExpectedProcessId -ErrorAction Stop
if([long]$proc.StartTime.ToUniversalTime().Ticks -ne $ExpectedStartUtcTicks){throw 'process_recycled'}
[uint32]$owner=0
$h=[IntPtr]::new($ExpectedHandle)
[void][MapleP4WinHandle]::GetWindowThreadProcessId($h,[ref]$owner)
if($owner -ne $ExpectedProcessId){throw 'window_owner_changed'}
$titleBuffer=[Text.StringBuilder]::new(160)
[void][MapleP4WinHandle]::GetWindowText($h,$titleBuffer,160)
if($titleBuffer.ToString() -cne 'Maple P4 Disposable Slow Provider'){throw 'wrong_fixture_window_title'}
$element=[Windows.Automation.AutomationElement]::FromHandle($h)
if($null -eq $element){throw 'root_not_found'}
$condition=[Windows.Automation.PropertyCondition]::new(
 [Windows.Automation.AutomationElement]::AutomationIdProperty,'P4SlowName')
$controls=$element.FindAll([Windows.Automation.TreeScope]::Descendants,$condition)
if($controls.Count -ne 1){throw 'not_unique'}
$name=[string]$controls.Item(0).Current.Name
if($name -cne 'P4 Synthetic Slow Button'){throw 'unexpected_control_name'}
[ordered]@{status='HEALTHY_EXACT_PROVIDER_READ';windowOwned=$true;observedOneControl=$true;execution='NONE'}|ConvertTo-Json -Compress
