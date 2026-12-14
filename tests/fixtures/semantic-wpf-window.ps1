# Disposable WPF semantic controls for read-only Windows UIA tests only.
# No file, network, user-account, mouse, or keyboard operations.
[CmdletBinding()]
param([ValidateRange(5000,120000)][int]$LifetimeMs=45000)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName PresentationCore
Add-Type -AssemblyName WindowsBase
$window=[System.Windows.Window]::new()
$window.Title='SDB M1B Disposable WPF Window'
$window.Width=520
$window.Height=280
$window.WindowStartupLocation=[System.Windows.WindowStartupLocation]::CenterScreen
$panel=[System.Windows.Controls.StackPanel]::new()
foreach($i in 0..1){
 $button=[System.Windows.Controls.Button]::new()
 $button.Content='Demo Action'
 $button.Name="DuplicateButton$i"
 $button.Height=38
 $button.Margin=[System.Windows.Thickness]::new(10)
 [void]$panel.Children.Add($button)
}
$check=[System.Windows.Controls.CheckBox]::new()
$check.Content='Sample Option'
$check.Name='SyntheticOption'
[void]$panel.Children.Add($check)
$secret=[System.Windows.Controls.PasswordBox]::new()
$secret.Name='SecretFixtureInput'
$secret.Password='DO_NOT_TRANSMIT_M1B_FIXTURE'
[void]$panel.Children.Add($secret)
$window.Content=$panel
$timer=[System.Windows.Threading.DispatcherTimer]::new()
$timer.Interval=[TimeSpan]::FromMilliseconds($LifetimeMs)
$timer.Add_Tick({$timer.Stop();$window.Close()})
$timer.Start()
$app=[System.Windows.Application]::new()
[void]$app.Run($window)
