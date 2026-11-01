'use strict';
// Pure integration of a PRE-SCOPED WinApp CLI observation with Maple's shared resolver.
// The caller must independently attest OS ownership before/after the read.
// This is NOT a process/window attestor, authorization grant or general UI reader.
const {resolveSession}=require('./maple-session-core.cjs');
const exact=(v,keys)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&
 Object.getPrototypeOf(v)===Object.prototype&&
 Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const fields=['pid','hwnd','processStartTicks'];
const isIdentity=v=>exact(v,fields)&&
 Number.isSafeInteger(v.pid)&&v.pid>0&&
 Number.isSafeInteger(v.hwnd)&&v.hwnd>0&&
 typeof v.processStartTicks==='string'&&/^[1-9][0-9]{0,19}$/.test(v.processStartTicks);
const same=(a,b)=>fields.every(k=>a[k]===b[k]);
const result=(status,reason)=>({
 schema:'maple.winapp-window-reader/0.1',status,reason,
 execution:'NONE',trustedGrant:false
});
function toHwnd(v){
 if(typeof v==='number')return Number.isSafeInteger(v)&&v>0?v:null;
 if(typeof v!=='string'||!/^[1-9][0-9]{0,15}$/.test(v))return null;
 const n=Number(v);
 return Number.isSafeInteger(n)&&n>0?n:null;
}
function resolveWinAppWindow({expected,before,after,winapp,observedAtMs,nowMs=Date.now()}={}){
 if(!isIdentity(expected)||!isIdentity(before)||!isIdentity(after))
  return result('BLOCKED','invalid_window_attestation');
 if(!same(expected,before)||!same(expected,after))
  return result('BLOCKED','window_identity_changed');
 if(!winapp||typeof winapp!=='object'||!Array.isArray(winapp.windows)||
    winapp.windows.length!==1)return result('BLOCKED','invalid_or_ambiguous_winapp_response');
 const window=winapp.windows[0];
 if(!window||toHwnd(window.hwnd)!==expected.hwnd||
    !Array.isArray(window.elements))
  return result('BLOCKED','wrong_window_or_invalid_tree');
 const resolved=resolveSession({
  kind:'window',expected,sessions:[{
   kind:'window',provider:'windows-uia',
   identity:{...expected},observedAtMs
  }],nowMs
 });
 if(resolved.status!=='FOUND')return result(resolved.status,resolved.reason);
 // The caller receives no WinApp text, labels, raw UI tree or window title.
 return {...result('FOUND','scoped_winapp_observation'),identity:resolved.identity,
  observedAtMs,provider:'windows-uia'};
}
module.exports={resolveWinAppWindow};
