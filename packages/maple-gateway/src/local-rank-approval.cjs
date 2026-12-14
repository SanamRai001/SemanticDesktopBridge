'use strict';
// Owner-only, explicit 3-choice Windows dialog. No remote approval parameter.
const path=require('node:path');
const {execFile}=require('node:child_process');
const PS=path.win32.join(process.env.SystemRoot||'C:\\Windows',
  'System32','WindowsPowerShell','v1.0','powershell.exe');
const SOURCE=String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$message=[Environment]::GetEnvironmentVariable('MAPLE_RANK_APPROVAL_TEXT')
$reuse=[Environment]::GetEnvironmentVariable('MAPLE_RANK_APPROVAL_REUSE') -eq '1'
$rankOnly=[Environment]::GetEnvironmentVariable('MAPLE_RANK_APPROVAL_RANK_ONLY') -eq '1'
if([string]::IsNullOrWhiteSpace($message)){exit 3}
$form=New-Object System.Windows.Forms.Form
$form.Text='Maple — permissions'
$form.StartPosition='CenterScreen'
$form.FormBorderStyle='FixedDialog'
$form.MaximizeBox=$false
$form.MinimizeBox=$false
$form.ClientSize=[System.Drawing.Size]::new(630,385)
$form.TopMost=$true
$form.ShowInTaskbar=$true
$form.Add_Shown({$form.Activate();$form.BringToFront()})
$label=New-Object System.Windows.Forms.RichTextBox
$label.Location=[System.Drawing.Point]::new(18,16)
$label.Size=[System.Drawing.Size]::new(595,295)
$label.ReadOnly=$true
$label.Multiline=$true
$label.DetectUrls=$false
$label.ScrollBars='Vertical'
$label.MaxLength=3500
$label.Text=$message
if($label.Text.Replace([string][char]13,'') -cne $message.Replace([string][char]13,'')){ $form.Dispose();exit 3 }
$label.Font=[System.Drawing.Font]::new('Segoe UI',10)
$form.Controls.Add($label)
$once=New-Object System.Windows.Forms.Button
$once.Text='Allow once';$once.Location=[System.Drawing.Point]::new(18,327)
$once.Size=[System.Drawing.Size]::new(165,39)
$once.Enabled=-not $rankOnly
$once.Add_Click({$form.Tag='MAPLE_ALLOW_ONCE';$form.Close()})
$form.Controls.Add($once)
$rank=New-Object System.Windows.Forms.Button
$rank.Text='Allow all of this rank';$rank.Location=[System.Drawing.Point]::new(192,327)
$rank.Size=[System.Drawing.Size]::new(230,39)
$rank.Enabled=$reuse
$rank.Add_Click({$form.Tag='MAPLE_ALLOW_RANK';$form.Close()})
$form.Controls.Add($rank)
$deny=New-Object System.Windows.Forms.Button
$deny.Text='Deny';$deny.Location=[System.Drawing.Point]::new(435,327)
$deny.Size=[System.Drawing.Size]::new(177,39)
$deny.Add_Click({$form.Tag='MAPLE_DENY';$form.Close()})
$form.Controls.Add($deny)
$form.AcceptButton=$deny
$form.CancelButton=$deny
$form.Add_Shown({$deny.Focus()})
$form.Tag='MAPLE_DENY'
[void]$form.ShowDialog()
[Console]::Out.Write([string]$form.Tag)
`;
const ENCODED=Buffer.from(SOURCE,'utf16le').toString('base64');
function requestRankApproval(details,{runner=execFile}={}){
  if(!details||!Number.isInteger(details.rank)||details.rank<1||details.rank>3||
      !Array.isArray(details.actions)||typeof details.canRemember!=='boolean'||
      !Number.isInteger(details.durationMs)||details.durationMs<1000)
    return Promise.resolve({status:'BLOCKED',reason:'invalid_approval_details'});
  const minutes=Math.ceil(details.durationMs/60000);
  const lines=[
    ...(typeof details.clientLabel==='string'&&details.clientLabel.trim()&&!/[\0\x01-\x08\x0b-\x1f\x7f]/.test(details.clientLabel)?['Requesting AI client: '+details.clientLabel.trim()]:[]),
    'Maple wants permission for Rank '+details.rank+' — '+details.rankName+'.',
    details.rankOnly?'Renew development access only; no edit or test will execute now. Allow once is disabled.':details.taskBatch?'Allow once: exactly the requested edit-and-test task.':
      'Allow once: only the requested operation.',
    'Allow all of this rank: all eligible features at this rank and lower.',
    'Eligibility: '+details.actions.join(', '),
    ...(details.taskBatch&&typeof details.note==='string'?[details.note]:[]),
    ...(typeof details.rankScopeNote==='string'?[details.rankScopeNote]:[]),
    'Duration: '+minutes+' minutes; revoke anytime.',
    'Approved scope: '+(typeof details.workspaceLabel==='string'?details.workspaceLabel:'Current reviewed resource'),
    'Existing repository, branch, window and process restrictions remain.',
    'Never includes deletion, destructive resets, force-push or production deployment.',
    details.canRemember?'Reusable approval applies to this Maple gateway transport, NOT a verified individual identity. Do not share the tunnel.':
      'Reusable approval is DISABLED: trustworthy requester identity is unavailable.',
    'Deny is the default. No generic shell or OS security bypass.'
  ];
  const message=lines.join('\n');
  if(message.length>3500)return Promise.resolve({status:'BLOCKED',reason:'preview_too_long'});
  return new Promise(resolve=>{
    try{
      runner(PS,['-NoProfile','-NonInteractive','-Sta','-EncodedCommand',ENCODED],{
        timeout:30000,maxBuffer:1024,encoding:'utf8',windowsHide:false,shell:false,
        env:{SystemRoot:process.env.SystemRoot||'C:\\Windows',
          WINDIR:process.env.WINDIR||process.env.SystemRoot||'C:\\Windows',
          TEMP:process.env.TEMP||'C:\\Windows\\Temp',
          MAPLE_RANK_APPROVAL_TEXT:message,
          MAPLE_RANK_APPROVAL_REUSE:details.canRemember?'1':'0',MAPLE_RANK_APPROVAL_RANK_ONLY:details.rankOnly?'1':'0'}
      },(err,out)=>{
        if(err||typeof out!=='string')return resolve({status:'BLOCKED',reason:err?.killed?'dialog_timeout':err?.code?'dialog_process_failed':'dialog_unavailable'});
        const token=out.trim();
        if(token==='MAPLE_ALLOW_ONCE'&&!details.rankOnly)return resolve({status:'ALLOW_ONCE'});
        if(token==='MAPLE_ALLOW_RANK'&&details.canRemember)
          return resolve({status:'ALLOW_RANK'});
        if(token==='MAPLE_DENY')return resolve({status:'DENIED'});
        return resolve({status:'BLOCKED',reason:'invalid_dialog_receipt'});
      });
    }catch{return resolve({status:'BLOCKED',reason:'dialog_unavailable'});}
  });
}
module.exports={requestRankApproval,SOURCE};
