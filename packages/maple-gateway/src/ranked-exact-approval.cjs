'use strict';
// One local consent UI for exact operations. No authorization registry here:
// callers retain their original content pins, grant windows and use counters.
// Unknown legacy calls default to Rank 4 exact-only. Rank selection is from
// trusted source call sites, never a tool argument or prompt text.
const path=require('node:path');
const {execFile}=require('node:child_process');
const {MAX_APPROVAL_PREVIEW}=require('./command-input.cjs');
const PS=path.win32.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
const modes=Object.freeze({
 desktop_select:{rank:1,title:'Selected window',button:'Allow selected window',note:'Exact window for the selected session only.'},
 desktop_toggle:{rank:3,title:'Checkbox operation',button:'Allow exact transition',note:'Exact control and state transition only.'},
 desktop_text:{rank:3,title:'Text operation',button:'Allow exact text change',note:'Exact non-secret text transition only.'},
 desktop_critical:{rank:4,title:'Unverified application effect',button:'Allow exact action',note:'No reusable authority for clicks or button invocations.'},
 qa_session:{rank:2,title:'Disposable QA',button:'Allow this QA session',note:'Exact local test scope; no standing write grant.'},
 public_browser:{rank:3,title:'Public browsing',button:'Allow this session',note:'Exact isolated public session; no personal profile.'},
 read_once:{rank:1,title:'Observe',button:'Allow this read',note:'Only this exact file and line range.'},
 read_directory:{rank:1,title:'Observe directory',button:'Allow Rank 1 scope',note:'Only the listed unchanged immediate text files; at most 30 minutes / 120 bounded reads.'},
 read_plan:{rank:1,title:'Observe',button:'Allow Rank 1 scope',note:'Only the listed content-pinned read windows; at most 5 minutes / 8 uses.'},
 source_test:{rank:2,title:'Develop',button:'Allow scoped test',note:'Only the reviewed test invocation and source snapshot; existing reuse limits apply.'},
 owned_recover:{rank:3,title:'Operate',button:'Allow this recovery',note:'Only the existing owned control handle; does not launch a process.'},
 exact_launch:{rank:4,title:'Critical / unclassified',button:'Allow exact command',note:'This is not a general shell permission. Only the displayed operation.'},
 repeat_recipe:{rank:4,title:'Exact launch recipe',button:'Allow exact repeats',note:'Only the explicitly listed repeat recipe and existing use/time limits. Not blanket Rank 4 approval.'}
});
const SOURCE=String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$text = [Console]::In.ReadToEnd()
if ([string]::IsNullOrWhiteSpace($text) -or $text.Length -ne [int]$env:MAPLE_APPROVAL_LENGTH) { exit 3 }
$form = New-Object System.Windows.Forms.Form
$form.Text = $env:MAPLE_APPROVAL_TITLE
$form.Size = New-Object System.Drawing.Size(900,650)
$form.MinimumSize = New-Object System.Drawing.Size(640,450)
$form.StartPosition = 'CenterScreen'
$form.ShowInTaskbar = $true
$form.TopMost = $true
$details = New-Object System.Windows.Forms.RichTextBox
$details.ReadOnly = $true
$details.Multiline = $true
$details.WordWrap = $true
$details.DetectUrls = $false
$details.MaxLength = 131072
$details.ScrollBars = 'Vertical'
$details.Dock = 'Fill'
$details.Text = $text
if ($details.Text.Replace([string][char]13,'') -cne $text.Replace([string][char]13,'')) { $form.Dispose(); exit 3 }
$buttons = New-Object System.Windows.Forms.FlowLayoutPanel
$buttons.Dock = 'Bottom'
$buttons.Height = 54
$buttons.FlowDirection = 'RightToLeft'
$deny = New-Object System.Windows.Forms.Button
$deny.Text = 'Deny'
$deny.Size = New-Object System.Drawing.Size(120,40)
$deny.DialogResult = 'Cancel'
$allow = New-Object System.Windows.Forms.Button
$allow.Text = $env:MAPLE_APPROVAL_BUTTON
$allow.Size = New-Object System.Drawing.Size(220,40)
$allow.DialogResult = 'OK'
$buttons.Controls.Add($deny)
$buttons.Controls.Add($allow)
$form.Controls.Add($details)
$form.Controls.Add($buttons)
$form.AcceptButton = $deny
$form.CancelButton = $deny
$form.Add_Shown({$form.Activate();$form.BringToFront();$deny.Focus()})
$result = $form.ShowDialog()
$form.Dispose()
if ($result -eq [System.Windows.Forms.DialogResult]::OK) {[Console]::Out.Write('MAPLE_EXACT_ALLOW')}
else {[Console]::Out.Write('MAPLE_EXACT_DENY')}
`;
const ENCODED=Buffer.from(SOURCE,'utf16le').toString('base64');
function requestExactApproval(prompt,mode='exact_launch',{runner=execFile,clientLabel=null}={}){
 const policy=Object.hasOwn(modes,mode)?modes[mode]:null;
 const blocked=reason=>({status:'BLOCKED',reason});
 if(!policy||typeof prompt!=='string'||!prompt.trim()||/[\0\x01-\x08\x0b-\x1f\x7f]/.test(prompt))return Promise.resolve(blocked('invalid_approval_preview'));
 const hasClient=typeof clientLabel==='string'&&clientLabel.trim().length>0;
 if(hasClient&&/[\0\x01-\x08\x0b-\x1f\x7f]/.test(clientLabel))return Promise.resolve(blocked('invalid_approval_preview'));
 const header='Rank '+policy.rank+' — '+policy.title+'\n'+(hasClient?'Requesting AI client: '+clientLabel.trim()+'\n':'')+policy.note+'\n\n';
 const preview=header+prompt;
 if(preview.length>MAX_APPROVAL_PREVIEW)return Promise.resolve(blocked('approval_preview_too_large'));
 return new Promise(resolve=>{
  try{
   const child=runner(PS,['-NoProfile','-NonInteractive','-Sta','-EncodedCommand',ENCODED],{
    timeout:30000,maxBuffer:1024,encoding:'utf8',windowsHide:false,shell:false,
    env:{SystemRoot:process.env.SystemRoot||'C:\\Windows',WINDIR:process.env.WINDIR||'C:\\Windows',
     TEMP:process.env.TEMP||'C:\\Windows\\Temp',MAPLE_APPROVAL_LENGTH:String(preview.length),
     MAPLE_APPROVAL_TITLE:'Maple — Rank '+policy.rank+' / '+policy.title,MAPLE_APPROVAL_BUTTON:policy.button}
   },(err,out)=>{
    if(err?.killed===true)return resolve(blocked('owner_approval_timed_out'));
    if(err||typeof out!=='string')return resolve(blocked('owner_approval_unavailable_or_expired'));
    const result=out.trim();
    if(result==='MAPLE_EXACT_ALLOW')return resolve({status:'APPROVED'});
    if(result==='MAPLE_EXACT_DENY')return resolve({status:'DENIED',reason:'owner_declined'});
    return resolve(blocked('invalid_owner_approval_receipt'));
   });
   if(!child?.stdin)return resolve(blocked('approval_input_unavailable'));
   child.stdin.on('error',()=>resolve(blocked('approval_input_failed')));
   child.stdin.end(preview,'utf8');
  }catch{resolve(blocked('owner_approval_unavailable_or_expired'))}
 });
}
module.exports={requestExactApproval,SOURCE,modes};
