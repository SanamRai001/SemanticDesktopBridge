# Disposable, non-activating WPF window for Maple P4 negative scope tests.
# No UI input, files except the explicit test-ready signal, or user-app access.
[CmdletBinding()]
param(
 [Parameter(Mandatory)][string]$ReadyFile,
 [ValidateRange(1000,30000)][int]$LifetimeMs=15000
)
$ErrorActionPreference='Stop'
if(-not $ReadyFile.StartsWith((Join-Path $env:TEMP 'maple-p4-native-'),[StringComparison]::OrdinalIgnoreCase)){
 throw 'ready_file_must_be_fixture_temp'
}
Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName PresentationCore
Add-Type -AssemblyName WindowsBase
$window=[Windows.Window]::new()
$window.Title='Maple P4 Inert Disposable Test Window'
$window.ShowActivated=$false
$window.ShowInTaskbar=$false
$window.WindowStyle=[Windows.WindowStyle]::ToolWindow
$window.ResizeMode=[Windows.ResizeMode]::NoResize
$window.WindowStartupLocation=[Windows.WindowStartupLocation]::Manual
$window.Left=-16000
$window.Top=-16000
$window.Width=160
$window.Height=110
$window.Content=[Windows.Controls.TextBlock]::new()
$window.Content.Text='Synthetic fixture; no interactive controls'
$window.Add_SourceInitialized({
 $handle=[Windows.Interop.WindowInteropHelper]::new($window).Handle
 [IO.File]::WriteAllText($ReadyFile, [string]$handle.ToInt64())
})
$timer=[Windows.Threading.DispatcherTimer]::new()
$timer.Interval=[TimeSpan]::FromMilliseconds($LifetimeMs)
$timer.Add_Tick({$timer.Stop();$window.Close()})
$timer.Start()
$app=[Windows.Application]::new()
[void]$app.Run($window)
