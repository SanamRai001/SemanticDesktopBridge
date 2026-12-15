'use strict';
// Pinned WinApp adapter. All raw UIA output stays in this local process.
// No arbitrary executable, CLI verb, coordinates, clipboard or input injection.
const {execFile}=require('node:child_process');
const path=require('node:path');
const fs=require('node:fs');
const os=require('node:os');
const {createHash}=require('node:crypto');
const {validWindow}=require('./desktop-session.cjs');
const INVENTORY=String.raw`
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
public static class MapleWindows {
 private delegate bool EnumProc(IntPtr h,IntPtr p);
 [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc f,IntPtr p);
 [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] private static extern int GetWindowText(IntPtr h,StringBuilder s,int cap);
 [DllImport("user32.dll")] private static extern IntPtr GetShellWindow();
 public static int Main() {
  try {
   Console.OutputEncoding=new UTF8Encoding(false);
   int session=Process.GetCurrentProcess().SessionId;
   if(session==0 || !Environment.UserInteractive) throw new Exception("not_interactive");
   var fg=GetForegroundWindow();
   if(fg==IntPtr.Zero) throw new Exception("desktop_unavailable");
   var handles=new List<IntPtr>();
   EnumWindows((h,p)=>{if(IsWindowVisible(h)&&h!=GetShellWindow())handles.Add(h);return handles.Count<513;},IntPtr.Zero);
   if(handles.Count>512) throw new Exception("window_inventory_limit");
   var rows=new List<object>();
   foreach(var h in handles) {
    uint owner=0; GetWindowThreadProcessId(h,out owner);
    try {
     using(var proc=Process.GetProcessById((int)owner)) {
      if(proc.SessionId!=session)continue;
      var title=new StringBuilder(201);
      int len=GetWindowText(h,title,201);
      if(len<=0||len>=200)continue;
      rows.Add(new {pid=(int)owner,hwnd=h.ToInt64().ToString(),startTicks=proc.StartTime.ToUniversalTime().Ticks.ToString(),app=proc.ProcessName,title=title.ToString(),foreground=h==fg});
     }
    }catch{}
   }
   var json=new JavaScriptSerializer();json.MaxJsonLength=1024*1024;
   Console.WriteLine(json.Serialize(rows));return 0;
  } catch { return 1; }
 }
}
`;
const CHECK=String.raw`
$ErrorActionPreference='Stop'
$p=Join-Path $env:LOCALAPPDATA 'Maple\tools\winappcli\v0.8.0\winapp.exe'
$sig=Get-AuthenticodeSignature -LiteralPath $p
if($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation'){throw 'winapp_signature_invalid'}
if((Get-Item -LiteralPath $p).VersionInfo.ProductVersion -notmatch '^0\.8\.0(?:[.+-]|$)'){throw 'winapp_version_mismatch'}
(Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLowerInvariant()
`;
const encoded=s=>Buffer.from(s,'utf16le').toString('base64');
function createWinAppBackend({runner=execFile,env=process.env,platform=process.platform}={}){
 const ps=path.win32.join(env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 const exe=path.win32.join(env.LOCALAPPDATA||'','Maple','tools','winappcli','v0.8.0','winapp.exe');
 // Do not inherit connector secrets into UI automation workers.
 const clean={};
 for(const k of ['SystemRoot','WINDIR','LOCALAPPDATA','APPDATA','USERPROFILE','TEMP','TMP','PATH','PATHEXT','PSModulePath'])if(typeof env[k]==='string')clean[k]=env[k];
 clean.WINAPP_CLI_TELEMETRY_OPTOUT='1';clean.WINAPP_CLI_UPDATE_CHECK='0';
 function run(file,args,ms=6500){
  if(platform!=='win32'||!env.LOCALAPPDATA)return Promise.reject(Error('windows_only'));
  return new Promise((resolve,reject)=>{
   try{runner(file,args,{encoding:'utf8',timeout:ms,maxBuffer:1024*1024,windowsHide:true,shell:false,env:clean},(err,out)=>err?reject(Error('desktop_provider_failed')):resolve(out))}
   catch{reject(Error('desktop_provider_failed'))}
  });
 }
 const powershell=source=>run(ps,['-NoProfile','-NonInteractive','-EncodedCommand',encoded(source)]);
 let pin=null;
 async function checked(){
  const stat=fs.lstatSync(exe);
  if(!stat.isFile()||stat.isSymbolicLink())throw Error('unsafe_winapp_binary');
  const hash=createHash('sha256').update(fs.readFileSync(exe)).digest('hex');
  if(hash!=='2f39de49b8ae37017d1c7b168883834f7a7eb607facc8c1de62ab114454892e7')throw Error('winapp_release_pin_mismatch');
  if(pin===null){const observed=(await powershell(CHECK)).trim();if(observed!==hash)throw Error('winapp_signature_or_pin_failed');pin=observed}
  if(hash!==pin)throw Error('winapp_binary_changed');
 }
 // Compile the fixed inventory helper once per backend instance, not on every
 // observation. Its output is still fresh; no window identity cache.
 let inventoryHelper=null;
 async function prepareInventory(){
  if(platform!=='win32'||!env.LOCALAPPDATA)throw Error('windows_only');
  if(!inventoryHelper)inventoryHelper=(async()=>{
   const root=env.SystemRoot||'C:\\Windows';
   const csc=['Framework64','Framework'].map(d=>path.win32.join(root,'Microsoft.NET',d,'v4.0.30319','csc.exe')).find(p=>fs.existsSync(p));
   if(!csc)throw Error('inventory_compiler_unavailable');
   const dir=fs.mkdtempSync(path.join(os.tmpdir(),'maple-window-inventory-'));
   const source=path.join(dir,'Inventory.cs'),binary=path.join(dir,'MapleWindowInventory.exe');
   fs.writeFileSync(source,INVENTORY,{flag:'wx'});
   await run(csc,['/nologo','/target:exe','/r:System.Web.Extensions.dll','/out:'+binary,source],15000);
   const stat=fs.lstatSync(binary);
   if(!stat.isFile()||stat.isSymbolicLink())throw Error('unsafe_inventory_binary');
   return {binary,hash:createHash('sha256').update(fs.readFileSync(binary)).digest('hex')};
  })();
  return inventoryHelper;
 }
 async function list(){
  const {binary,hash}=await prepareInventory();
  const stat=fs.lstatSync(binary);
  if(!stat.isFile()||stat.isSymbolicLink()||createHash('sha256').update(fs.readFileSync(binary)).digest('hex')!==hash)throw Error('inventory_binary_changed');
  const x=JSON.parse(await run(binary,[]));
  if(!Array.isArray(x)||x.length>512)throw Error('invalid_inventory');
  return x;
 }
 const same=(a,b)=>a.pid===b.pid&&a.hwnd===b.hwnd&&a.startTicks===b.startTicks&&a.app===b.app&&a.title===b.title;
 async function guard(w){if(!validWindow(w)||(await list()).filter(x=>same(x,w)).length!==1)throw Error('target_changed')}
 async function cli(w,verb,selector,invokeAction='toggle',text){
  await checked();await guard(w);
  const a=['ui',verb];
  if(selector!==undefined){if(typeof selector!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(selector))throw Error('invalid_selector');a.push(selector)}
  if(verb==='set-value')a.push(text);
  a.push('-w',w.hwnd,'--json');
  if(verb==='inspect')a.push('--depth','5');
  if(verb==='invoke'){
   if(!['toggle','invoke'].includes(invokeAction))throw Error('unsupported_semantic_action');
   a.push('--type',invokeAction==='invoke'?'Button':'CheckBox','--action',invokeAction);
  }
  if(['get-property','set-value'].includes(verb))a.push('--type','Edit');
  const raw=JSON.parse(await run(exe,a));
  await guard(w);
  if(!raw||typeof raw!=='object'||raw.error)throw Error('winapp_invalid_receipt');
  return raw;
 }
 async function inspect(w){
  const raw=await cli(w,'inspect');
  if(!Array.isArray(raw.windows)||raw.windows.length!==1||String(raw.windows[0].hwnd)!==w.hwnd||!Array.isArray(raw.windows[0].elements))throw Error('inspect_scope_mismatch');
  const flat=[];let complete=true;
  function walk(nodes,depth){
   if(!Array.isArray(nodes)||depth>6){complete=false;return}
   for(const x of nodes){
    if(!x||typeof x!=='object'||flat.length>=500){complete=false;return}
    flat.push(x);
    if(x.children!==undefined)walk(x.children,depth+1);
   }
  }
  walk(raw.windows[0].elements,0);
  // Fail closed unless the same provider confirms exact Edit identity and
  // actual writable, non-password Value metadata. Limit per-inspection probes.
  const candidates=flat.filter(e=>e.type==='Edit'&&e.isEnabled===true&&e.isOffscreen===false&&e.isPassword!==true&&e.automationId===e.selector&&safeId(e.selector)&&!sensitive.test((e.name||'')+' '+e.selector));
  const counts=new Map();for(const e of flat)counts.set(e.selector,(counts.get(e.selector)||0)+1);
  for(const e of flat)if(e.type==='Edit')e.textValueSupported=false;
  for(const e of candidates.filter(x=>counts.get(x.selector)===1).slice(0,8)){
   try{const p=await editProperties(w,e.selector,e);if(p){e.isPassword=false;e.isReadOnly=p.readonly;e.textValueSupported=!p.readonly}}catch{}
  }
  // This means parse/size completeness, not that all descendants were reached.
  // A fresh exact search is mandatory before each action.
  return {complete,elements:flat};
 }
 async function resolve(w,selector){return cli(w,'search',selector)}
 async function toggle(w,selector){return cli(w,'invoke',selector)}
 async function invokeButton(w,selector){return cli(w,'invoke',selector,'invoke')}
 const safeId=s=>typeof s==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(s);
 const sensitive=/(?:password|passcode|credential|secret|token|private.?key|api.?key|recovery.?code|sign.?in|log.?in)/i;
 const consequential=/(?:delete|remove|erase|reset|format|uninstall|purchase|buy|pay|submit|send|publish|deploy|transfer|share|admin|elevat|security|permission|allow access)/i;
 const safeText=s=>typeof s==='string'&&s.length<=256&&!/[\p{Cc}\p{Cf}\p{Cs}]/u.test(s)&&!sensitive.test(s);
 const flag=(v,w)=>v===w||v===(w?'True':'False');
 async function editProperties(w,selector,snapshotElement=null){
  if(!safeId(selector)||sensitive.test(selector)||consequential.test(selector))return null;
  // A unique current inspection row suffices for capability advertisement.
  // Every mutation and postcheck still requires a fresh unique search.
  let e=snapshotElement;
  if(!e){
   const matches=await resolve(w,selector);
   if(matches?.hasMore!==false||matches.matchCount!==1||matches.matches?.length!==1)return null;
   e=matches.matches[0];
  }
  if(e.type!=='Edit'||e.automationId!==selector||e.selector!==selector||e.isEnabled!==true||e.isOffscreen!==false||e.isPassword===true||sensitive.test((e.name||'')+' '+selector)||consequential.test((e.name||'')+' '+selector))return null;
  const q=await cli(w,'get-property',selector);
  const p=q.properties;
  if(q.element?.automationId!==selector||q.element?.type!=='Edit'||!p||p.AutomationId!==selector||!flag(p.IsPassword,false)||!flag(p.IsEnabled,true)||!flag(p.IsOffscreen,false)||typeof p.Value!=='string'||(!flag(p.IsReadOnly,false)&&!flag(p.IsReadOnly,true))||sensitive.test((p.Name||'')+' '+selector)||consequential.test((p.Name||'')+' '+selector))return null;
  return {readonly:flag(p.IsReadOnly,true),value:p.Value};
 }
 async function setText(w,selector,expectedText,text){
  // CLI text is visible to local process monitors: non-secret text only.
  // Reject option-like inputs; no shell, global input, or implicit retry.
  if(!safeId(selector)||!safeText(expectedText)||!safeText(text)||!text.length||/^[\s]*[-/]/.test(text)||text===expectedText)throw Error('invalid_text_transition');
  const p=await editProperties(w,selector);
  if(!p)return {status:'BLOCKED',reason:'text_control_unavailable'};
  if(p.readonly)return {status:'BLOCKED',reason:'text_control_readonly'};
  if(p.value!==expectedText)return {status:'BLOCKED',reason:'unexpected_current_text'};
  await cli(w,'set-value',selector,'toggle',text);
  const after=await editProperties(w,selector);
  return after&&after.value===text?{status:'OBSERVED_EXPECTED'}:{status:'UNKNOWN'};
 }
 async function clickControl(w,selector){return invokeButton(w,selector)}
 const SENDKEYS_MAP=Object.freeze({
  Enter:'{ENTER}',Tab:'{TAB}',Escape:'{ESC}',Space:' ',Backspace:'{BACKSPACE}',Delete:'{DELETE}',
  Up:'{UP}',Down:'{DOWN}',Left:'{LEFT}',Right:'{RIGHT}',Home:'{HOME}',End:'{END}',PageUp:'{PGUP}',PageDown:'{PGDN}',
  'Ctrl+A':'^a','Ctrl+C':'^c','Ctrl+V':'^v','Ctrl+Z':'^z','Ctrl+S':'^s'
 });
 async function focusWindow(w){
  await guard(w);
  const script=`Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public static class MFocus{[DllImport("user32.dll")]public static extern bool SetForegroundWindow(IntPtr h);[DllImport("user32.dll")]public static extern bool ShowWindow(IntPtr h,int c);}';$h=[IntPtr]::new(${w.hwnd});[void][MFocus]::ShowWindow($h,9);[void][MFocus]::SetForegroundWindow($h)`;
  await powershell(script);
  await guard(w);
  return {status:'OBSERVED_EXPECTED'};
 }
 async function pressKey(w,key){
  if(!Object.prototype.hasOwnProperty.call(SENDKEYS_MAP,key))throw Error('unsafe_key_blocked');
  await focusWindow(w);
  const seq=SENDKEYS_MAP[key];
  const script=`Add-Type -AssemblyName System.Windows.Forms;[System.Windows.Forms.SendKeys]::SendWait('${seq}')`;
  await powershell(script);
  await guard(w);
  return {status:'DISPATCHED_UNVERIFIED',key};
 }
 async function screenshot(w){
  await guard(w);
  const script=`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class MShot {
 [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L,T,R,B; }
 [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
 [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
}
"@
$h=[IntPtr]::new(${w.hwnd})
$r=New-Object MShot+RECT
if(-not [MShot]::GetWindowRect($h,[ref]$r)){throw 'window_rect_failed'}
$w0=[Math]::Max(1,$r.R-$r.L);$h0=[Math]::Max(1,$r.B-$r.T)
$bmp=New-Object System.Drawing.Bitmap($w0,$h0)
$g=[System.Drawing.Graphics]::FromImage($bmp)
$hdc=$g.GetHdc()
try{ $ok=[MShot]::PrintWindow($h,$hdc,2); if(-not $ok){[void][MShot]::PrintWindow($h,$hdc,0)} }finally{ $g.ReleaseHdc($hdc);$g.Dispose() }
$maxDim=1280
if($w0 -gt $maxDim -or $h0 -gt $maxDim){
 $scale=[Math]::Min($maxDim/$w0,$maxDim/$h0)
 $nw=[Math]::Max(1,[int]($w0*$scale));$nh=[Math]::Max(1,[int]($h0*$scale))
 $resized=New-Object System.Drawing.Bitmap($bmp,$nw,$nh)
 $bmp.Dispose();$bmp=$resized;$w0=$nw;$h0=$nh
}
$ms=New-Object System.IO.MemoryStream
$bmp.Save($ms,[System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
$bytes=$ms.ToArray();$ms.Dispose()
if($bytes.Length -gt 524288){throw 'screenshot_size_limit_exceeded'}
@{mimeType='image/png';width=$w0;height=$h0;dataBase64=[Convert]::ToBase64String($bytes)} | ConvertTo-Json -Compress
`;
  const raw=JSON.parse((await powershell(script)).trim());
  await guard(w);
  return raw;
 }
 return {list,inspect,resolve,toggle,invokeButton,clickControl,setText,focusWindow,pressKey,screenshot};
}
module.exports={createWinAppBackend};
