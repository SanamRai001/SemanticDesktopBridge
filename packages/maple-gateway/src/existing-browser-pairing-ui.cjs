'use strict';
const {execFile}=require('node:child_process');
const path=require('node:path');
const SOURCE=String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$code=[Environment]::GetEnvironmentVariable('MAPLE_LOCAL_PAIR_CODE')
[Environment]::SetEnvironmentVariable('MAPLE_LOCAL_PAIR_CODE',$null,'Process')
if($code -cnotmatch '^[a-f0-9]{32}\.[a-f0-9]{64}$'){exit 3}
$f=New-Object Windows.Forms.Form
$f.Text='Maple - pair selected browser'
$f.ClientSize=[Drawing.Size]::new(610,230)
$f.StartPosition='CenterScreen'
$f.TopMost=$true
$f.FormBorderStyle='FixedDialog'
$f.MaximizeBox=$false
$f.MinimizeBox=$false
$l=New-Object Windows.Forms.Label
$l.Location=[Drawing.Point]::new(16,14)
$l.Size=[Drawing.Size]::new(575,72)
$l.Text='Copy the one-use code, close this dialog, then paste it into the Maple Browser extension popup on the selected site. Do not send this code in chat. Pair within two minutes. Cancel if you did not request this.'
$f.Controls.Add($l)
$t=New-Object Windows.Forms.TextBox
$t.Location=[Drawing.Point]::new(16,88)
$t.Size=[Drawing.Size]::new(575,25)
$t.ReadOnly=$true
$t.UseSystemPasswordChar=$true
$t.Text=$code
$f.Controls.Add($t)
$copy=New-Object Windows.Forms.Button
$copy.Location=[Drawing.Point]::new(16,132)
$copy.Size=[Drawing.Size]::new(275,40)
$copy.Text='Copy code and close'
$copy.Add_Click({try{[Windows.Forms.Clipboard]::SetText($t.Text);$f.Tag='COPIED';$f.Close()}catch{$l.Text='Clipboard unavailable. Cancel and retry only when ready.'}})
$f.Controls.Add($copy)
$cancel=New-Object Windows.Forms.Button
$cancel.Location=[Drawing.Point]::new(310,132)
$cancel.Size=[Drawing.Size]::new(281,40)
$cancel.Text='Cancel pairing'
$cancel.Add_Click({$f.Close()})
$f.Controls.Add($cancel)
$f.CancelButton=$cancel
$f.AcceptButton=$cancel
$f.Tag='CANCELLED'
$f.Add_Shown({$f.Activate();$cancel.Focus()})
[void]$f.ShowDialog()
$t.Clear()
$code=$null
[Console]::Out.Write([string]$f.Tag)
$f.Dispose()
`;
const ENCODED=Buffer.from(SOURCE,'utf16le').toString('base64');
function showLocalPairing({code},{runner=execFile}={}){
 if(typeof code!=='string'||!/^[a-f0-9]{32}\.[a-f0-9]{64}$/.test(code))return Promise.resolve(false);
 const root=process.env.SystemRoot||'C:\\Windows';
 return new Promise(resolve=>{
  try{runner(path.win32.join(root,'System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoProfile','-NonInteractive','-Sta','-EncodedCommand',ENCODED],{timeout:30000,maxBuffer:128,encoding:'utf8',windowsHide:false,shell:false,env:{SystemRoot:root,WINDIR:root,TEMP:process.env.TEMP||'C:\\Windows\\Temp',MAPLE_LOCAL_PAIR_CODE:code}},(e,out)=>resolve(!e&&typeof out==='string'&&out.trim()==='COPIED'))}catch{resolve(false)}
 });
}
module.exports={showLocalPairing,SOURCE};
