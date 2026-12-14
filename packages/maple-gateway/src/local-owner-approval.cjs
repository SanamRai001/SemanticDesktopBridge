'use strict';
// Local Windows Yes/No confirmation. This is NOT a remote approval flag.
// Owner must click the Windows dialog; a hidden/non-interactive session fails closed.
const path=require('node:path');
const {execFile}=require('node:child_process');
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
const TIMEOUT=30000;
function requestLocalApproval(prompt,{runner=execFile}={}){
  if(typeof prompt!=='string'||prompt.length<1||prompt.length>3500||
     /[\0\x01-\x08\x0b-\x1f\x7f]/.test(prompt))
    return Promise.resolve({status:'BLOCKED',reason:'invalid_approval_preview'});
  return new Promise(resolve=>{
    try{
      runner(PS,['-NoProfile','-NonInteractive','-Sta','-EncodedCommand',ENCODED],{
        timeout:TIMEOUT,maxBuffer:1024,encoding:'utf8',windowsHide:true,shell:false,
        env:{
          SystemRoot:process.env.SystemRoot||'C:\\Windows',
          WINDIR:process.env.WINDIR||process.env.SystemRoot||'C:\\Windows',
          TEMP:process.env.TEMP||'C:\\Windows\\Temp',
          MAPLE_LOCAL_APPROVAL_PROMPT:prompt
        }
      },(err,out)=>{
        if(err||typeof out!=='string')
          return resolve({status:'BLOCKED',reason:'owner_approval_unavailable_or_expired'});
        const answer=out.trim();
        if(answer==='MAPLE_LOCAL_YES')return resolve({status:'APPROVED'});
        if(answer==='MAPLE_LOCAL_NO')return resolve({status:'DENIED',reason:'owner_declined'});
        return resolve({status:'BLOCKED',reason:'invalid_owner_approval_receipt'});
      });
    }catch{return resolve({status:'BLOCKED',reason:'owner_approval_unavailable_or_expired'});}
  });
}
module.exports={requestLocalApproval,PS,TIMEOUT};
