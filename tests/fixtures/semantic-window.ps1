# Disposable Windows Forms fixture for read-only semantic observation QA.
# Opens synthetic controls, no user content and no automatic UI interactions.
[CmdletBinding()]
param([ValidateRange(5000,120000)][int]$LifetimeMs=45000)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$form=New-Object System.Windows.Forms.Form
$form.Text='SDB M1B Disposable Semantic Window'
$form.Name='SdbSemanticFixture'
$form.Size=New-Object System.Drawing.Size(520,280)
$form.StartPosition='CenterScreen'
$buttons=@()
for($i=0;$i -lt 2;$i++){
 $btn=New-Object System.Windows.Forms.Button
 $btn.Name="DuplicateButton$i"
 $btn.Text='Demo Action'
 $btn.Location=New-Object System.Drawing.Point((25+($i*165)),30)
 $btn.Size=New-Object System.Drawing.Size(145,38)
 $buttons+= $btn
}
$check=New-Object System.Windows.Forms.CheckBox
$check.Name='SyntheticOption'
$check.Text='Sample Option'
$check.Location=New-Object System.Drawing.Point(25,90)
$check.Size=New-Object System.Drawing.Size(260,30)
$secret=New-Object System.Windows.Forms.TextBox
$secret.Name='SecretFixtureInput'
$secret.UseSystemPasswordChar=$true
$secret.Text='DO_NOT_TRANSMIT_M1B_FIXTURE'
$secret.Location=New-Object System.Drawing.Point(25,150)
$secret.Size=New-Object System.Drawing.Size(245,28)
$form.Controls.AddRange(@($buttons[0],$buttons[1],$check,$secret))
$timer=New-Object System.Windows.Forms.Timer
$timer.Interval=$LifetimeMs
$timer.Add_Tick({$timer.Stop();$form.Close()})
$timer.Start()
[System.Windows.Forms.Application]::Run($form)
