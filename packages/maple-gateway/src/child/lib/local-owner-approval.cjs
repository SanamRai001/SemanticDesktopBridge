'use strict';
// Local Windows Yes/No confirmation. This is NOT a remote approval flag.
// Owner must click the Windows dialog; a hidden/non-interactive session fails closed.
const path=require('node:path');
const {execFile}=require('node:child_process');
const {MAX_APPROVAL_PREVIEW}=require('./command-input.cjs');
const PS=path.win32.join(process.env.SystemRoot||'C:\\Windows',
  'System32','WindowsPowerShell','v1.0','powershell.exe');
const SOURCE=String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
$text = [Environment]::GetEnvironmentVariable('MAPLE_LOCAL_APPROVAL_PROMPT')
if ([string]::IsNullOrWhiteSpace($text)) { exit 3 }
$result = [System.Windows.Forms.MessageBox]::Show(
  $text, 'Maple - authorize Windows task?',
  [System.Windows.Forms.MessageBoxButtons]::YesNo,
  [System.Windows.Forms.MessageBoxIcon]::Warning,
  [System.Windows.Forms.MessageBoxDefaultButton]::Button2)
if ($result -eq [System.Windows.Forms.DialogResult]::Yes) {
  [Console]::Out.Write('MAPLE_LOCAL_YES')
} else {
  [Console]::Out.Write('MAPLE_LOCAL_NO')
}
`;
const ENCODED=Buffer.from(SOURCE,'utf16le').toString('base64');
// Long previews are supplied as full UTF-8 stdin, not truncated or embedded in argv.
const LONG_SOURCE=String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$text = [Console]::In.ReadToEnd()
if ([string]::IsNullOrWhiteSpace($text) -or $text.Length -ne [int]$env:MAPLE_LOCAL_APPROVAL_LENGTH) { exit 3 }
$form = New-Object System.Windows.Forms.Form
$form.Text = 'Maple - authorize Windows task?'
$form.Size = New-Object System.Drawing.Size(900,650)
$form.StartPosition = 'CenterScreen'
$form.ShowInTaskbar = $true
$details = New-Object System.Windows.Forms.RichTextBox
$details.Multiline = $true
$details.DetectUrls = $false
$details.MaxLength = 131072
$details.ReadOnly = $true
$details.ScrollBars = 'Vertical'
$details.WordWrap = $true
$details.Dock = 'Fill'
$details.Text = $text
if ($details.Text.Replace([string][char]13,'') -cne $text.Replace([string][char]13,'')) { $form.Dispose(); exit 3 }
$buttons = New-Object System.Windows.Forms.FlowLayoutPanel
$buttons.Dock = 'Bottom'
$buttons.Height = 48
$buttons.FlowDirection = 'RightToLeft'
$yes = New-Object System.Windows.Forms.Button
$yes.Text = 'Yes'
$yes.DialogResult = 'Yes'
$no = New-Object System.Windows.Forms.Button
$no.Text = 'No'
$no.DialogResult = 'No'
$buttons.Controls.Add($no)
$buttons.Controls.Add($yes)
$form.Controls.Add($details)
$form.Controls.Add($buttons)
$form.AcceptButton = $no
$form.CancelButton = $no
$form.Add_Shown({ $form.Activate(); $form.BringToFront(); $no.Focus() })
$result = $form.ShowDialog()
$form.Dispose()
if ($result -eq [System.Windows.Forms.DialogResult]::Yes) {
  [Console]::Out.Write('MAPLE_LOCAL_YES')
} else {
  [Console]::Out.Write('MAPLE_LOCAL_NO')
}
`;
const LONG_ENCODED=Buffer.from(LONG_SOURCE,'utf16le').toString('base64');
const TIMEOUT=30000;
function requestLocalApproval(prompt,{runner=execFile}={}){
  if(typeof prompt!=='string'||prompt.length<1||prompt.length>MAX_APPROVAL_PREVIEW||
     /[\0\x01-\x08\x0b-\x1f\x7f]/.test(prompt))
    return Promise.resolve({status:'BLOCKED',reason:'invalid_approval_preview'});
  return new Promise(resolve=>{
    try{
      const long=prompt.length>3500;
      const child=runner(PS,['-NoProfile','-NonInteractive','-Sta','-EncodedCommand',long?LONG_ENCODED:ENCODED],{
        timeout:TIMEOUT,maxBuffer:1024,encoding:'utf8',windowsHide:!long,shell:false,
        env:{
          SystemRoot:process.env.SystemRoot||'C:\\Windows',
          WINDIR:process.env.WINDIR||process.env.SystemRoot||'C:\\Windows',
          TEMP:process.env.TEMP||'C:\\Windows\\Temp',
          ...(long?{MAPLE_LOCAL_APPROVAL_LENGTH:String(prompt.length)}:{MAPLE_LOCAL_APPROVAL_PROMPT:prompt})
        }
      },(err,out)=>{
        if(err||typeof out!=='string')
          return resolve({status:'BLOCKED',reason:'owner_approval_unavailable_or_expired'});
        const answer=out.trim();
        if(answer==='MAPLE_LOCAL_YES')return resolve({status:'APPROVED'});
        if(answer==='MAPLE_LOCAL_NO')return resolve({status:'DENIED',reason:'owner_declined'});
        return resolve({status:'BLOCKED',reason:'invalid_owner_approval_receipt'});
      });
      if(long){
        if(!child?.stdin)return resolve({status:'BLOCKED',reason:'approval_input_unavailable'});
        child.stdin.on('error',()=>resolve({status:'BLOCKED',reason:'approval_input_failed'}));
        child.stdin.end(prompt,'utf8');
      }
    }catch{return resolve({status:'BLOCKED',reason:'owner_approval_unavailable_or_expired'});}
  });
}
module.exports={requestLocalApproval,PS,TIMEOUT};
