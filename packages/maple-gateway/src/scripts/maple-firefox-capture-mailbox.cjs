'use strict';
// One-shot, read-only Firefox capture mailbox, not an OS trust boundary.
// The browser worker requests a fixed public site; a *separate*, explicitly
// clicked Firefox extension sends validated structural counts to the host.
// Never treat a local receipt as independent proof of human consent.
const fs=require('node:fs');
const path=require('node:path');

const ROOT=path.resolve(__dirname,'../artifacts/maple-firefox-adapter');
const REQUEST=path.join(ROOT,'request.json');
const CAPTURE=path.join(ROOT,'capture.json');
const REQUEST_SCHEMA='maple.firefox-adapter-request/0.1';
const CAPTURE_SCHEMA='maple.firefox-adapter-capture/0.1';
const SITES=Object.freeze({ 'example.com':'https://example.com/',
 'www.wikipedia.org':'https://www.wikipedia.org/' });
const ROLES=Object.freeze(['button','link','textbox','spinbutton','checkbox',
 'radio','tab','heading','navigation','main','form','list','listitem']);
const REQUEST_TTL_MS=300000; // matches the existing worker's maximum idle lease
const CAPTURE_TTL_MS=20000;
const idPattern=/^[a-f0-9-]{36}$/;
const selectionPattern=/^[a-f0-9]{32}$/;
const owns=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&
 Object.keys(v).length===keys.length&&
 Object.keys(v).every(k=>keys.includes(k));
function readJson(filename) {
 let stat;
 try {stat=fs.lstatSync(filename);}
 catch(e){if(e.code==='ENOENT')return null;throw e;}
 if(!stat.isFile()||stat.isSymbolicLink()||stat.size>2048||stat.size<2)
  throw Error('unsafe_mailbox_file');
 return JSON.parse(fs.readFileSync(filename,'utf8'));
}
function requestValid(v,now=Date.now()) {
 return owns(v,['schema','sessionId','pageId','site','requestedAt','expiresAt']) &&
  v.schema===REQUEST_SCHEMA && idPattern.test(v.sessionId) &&
  idPattern.test(v.pageId) && Object.hasOwn(SITES,v.site) &&
  Number.isSafeInteger(v.requestedAt) && Number.isSafeInteger(v.expiresAt) &&
  v.expiresAt-v.requestedAt===REQUEST_TTL_MS &&
  now>=v.requestedAt && now<v.expiresAt;
}
function countsValid(v) {
 return owns(v,ROLES) && ROLES.every(r=>Number.isInteger(v[r])&&v[r]>=0&&v[r]<=50);
}
function captureValid(v) {
 return owns(v,['schema','sessionId','pageId','site','selectionId',
  'roleCounts','capturedAt','readOnly','privateValuesIncluded']) &&
  v.schema===CAPTURE_SCHEMA && idPattern.test(v.sessionId) &&
  idPattern.test(v.pageId) && Object.hasOwn(SITES,v.site) &&
  selectionPattern.test(v.selectionId) && countsValid(v.roleCounts) &&
  Number.isSafeInteger(v.capturedAt) && v.capturedAt>0 &&
  v.readOnly===true && v.privateValuesIncluded===false;
}
function removeOwned(filename,expected,idKey='sessionId') {
 let value;
 try {value=readJson(filename);}catch{return false;}
 if(!value)return true;
 if(value[idKey]!==expected)return false;
 try{fs.unlinkSync(filename);return true;}catch{return false;}
}
function start({sessionId,pageId,site,now=Date.now()}={}) {
 if(!idPattern.test(sessionId||'')||!idPattern.test(pageId||'')||
    !Object.hasOwn(SITES,site||'')||!Number.isSafeInteger(now))
  return {status:'BLOCKED',reason:'invalid_adapter_request'};
 try{
  fs.mkdirSync(ROOT,{recursive:true});
  // Another task's request/receipt is never taken over or silently erased.
  if(fs.existsSync(REQUEST)||fs.existsSync(CAPTURE))
   return {status:'BLOCKED',reason:'adapter_mailbox_occupied'};
  fs.writeFileSync(REQUEST,JSON.stringify({schema:REQUEST_SCHEMA,
   sessionId,pageId,site,requestedAt:now,expiresAt:now+REQUEST_TTL_MS}),
   {flag:'wx',mode:0o600});
  return {status:'AWAITING_USER',reason:'explicit_firefox_click_required'};
 }catch{return {status:'UNKNOWN',reason:'adapter_mailbox_unavailable'};}
}
function publish({site,selectionId,roleCounts,readOnly,privateValuesIncluded,
 now=Date.now()}={}) {
 if(!Object.hasOwn(SITES,site||'')||!selectionPattern.test(selectionId||'')||
  !countsValid(roleCounts)||readOnly!==true||privateValuesIncluded!==false||
  !Number.isSafeInteger(now))
  return {status:'BLOCKED',reason:'invalid_adapter_snapshot'};
 let request;
 try{request=readJson(REQUEST);}
 catch{return {status:'UNKNOWN',reason:'adapter_mailbox_unavailable'};}
 if(!request)return {status:'NOT_REQUESTED',reason:'no_active_firefox_request'};
 if(!requestValid(request,now))
  return {status:'BLOCKED',reason:'adapter_request_expired_or_invalid'};
 if(site!==request.site)
  return {status:'BLOCKED',reason:'site_mismatch'};
 try{
  // Exclusive write means one explicit snapshot, never overwrite/replay.
  fs.writeFileSync(CAPTURE,JSON.stringify({schema:CAPTURE_SCHEMA,
    sessionId:request.sessionId,pageId:request.pageId,site,
    selectionId,roleCounts,capturedAt:now,readOnly:true,
    privateValuesIncluded:false}),{flag:'wx',mode:0o600});
  return {status:'QUEUED',reason:null};
 }catch(e){
  return {status:e.code==='EEXIST'?'BLOCKED':'UNKNOWN',
    reason:e.code==='EEXIST'?'unconsumed_snapshot_exists':'adapter_write_failed'};
 }
}
function status({sessionId,pageId,now=Date.now()}={}) {
 let request,capture;
 try{request=readJson(REQUEST);capture=readJson(CAPTURE);}
 catch{return {status:'UNKNOWN',reason:'adapter_mailbox_unavailable'};}
 if(!request||request.sessionId!==sessionId||request.pageId!==pageId)
  return {status:'UNKNOWN',reason:'session_identity_lost'};
 if(!requestValid(request,now))
  return {status:'BLOCKED',reason:'adapter_request_expired_or_invalid'};
 if(!capture)return {status:'AWAITING_USER',reason:'explicit_firefox_click_required'};
 if(!captureValid(capture)||capture.sessionId!==sessionId||
    capture.pageId!==pageId||capture.site!==request.site)
  return {status:'UNKNOWN',reason:'capture_identity_invalid'};
 if(now<capture.capturedAt||now-capture.capturedAt>CAPTURE_TTL_MS)
  return {status:'BLOCKED',reason:'snapshot_expired'};
 return {status:'SNAPSHOT_AVAILABLE',reason:null};
}
function inspect({sessionId,pageId,now=Date.now()}={}) {
 const state=status({sessionId,pageId,now});
 if(state.status!=='SNAPSHOT_AVAILABLE')return state;
 let capture;
 try{capture=readJson(CAPTURE);}
 catch{return {status:'UNKNOWN',reason:'adapter_mailbox_unavailable'};}
 if(!captureValid(capture)||capture.sessionId!==sessionId||
    capture.pageId!==pageId)
  return {status:'UNKNOWN',reason:'capture_identity_invalid'};
 // Reading is one-shot; after this receipt the user must click again.
 if(!removeOwned(CAPTURE,sessionId))
  return {status:'UNKNOWN',reason:'capture_consumption_unverified'};
 const counts=Object.fromEntries(ROLES.map(role=>[role,Math.min(30,capture.roleCounts[role])]));
 return {status:'READONLY_OK',reason:null,
  operation:'inspectControls',roleCounts:counts,
  truncated:ROLES.some(role=>capture.roleCounts[role]>=30),
  coverage:'dom_selector_role_counts_only',inputValuesRead:false,
  pageTextRead:false,actionExecuted:false,
  freshness:'captured_at_explicit_click',capturedAt:capture.capturedAt,
  liveTabIdentityProven:false,permissionStillGranted:'UNKNOWN',
  nativeReceiptSource:'local_same_user_unattested'};
}
function close({sessionId,pageId}={}) {
 // Never delete a different task's request/capture or unrecognized content.
 let request;
 try{request=readJson(REQUEST);}
 catch{return {cleanupVerified:false};}
 if(!request)return {cleanupVerified:!fs.existsSync(CAPTURE)};
 if(request.sessionId!==sessionId||request.pageId!==pageId)
  return {cleanupVerified:false};
 const captured=removeOwned(CAPTURE,sessionId);
 const pending=removeOwned(REQUEST,sessionId);
 return {cleanupVerified:captured&&pending};
}
module.exports={start,publish,status,inspect,close,ROLES,SITES,
 REQUEST,CAPTURE,REQUEST_TTL_MS,CAPTURE_TTL_MS,requestValid,countsValid,
 captureValid};
