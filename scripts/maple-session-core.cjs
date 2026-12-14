'use strict';
// Pure read-only resolution of adapter-provided session snapshots.
// NO OS access, action dispatcher, grant issuer, persistent cache or arbitrary adapter loading.
const POLICY = Object.freeze({
  browser: Object.freeze({provider:'playwright-managed', keys:['browserId','contextId','pageId'], scopedOrigin:true}),
  window: Object.freeze({provider:'windows-uia', keys:['pid','hwnd','processStartTicks'], scopedOrigin:false}),
  media: Object.freeze({provider:'windows-gsmtc', keys:['sourceId','sessionKey'], scopedOrigin:false})
});
const MAX_SESSIONS=32;
const MAX_AGE_MS=5000;
const ID_PATTERN=/^[a-zA-Z0-9_.:-]{1,100}$/;
const DECIMAL_PATTERN=/^[1-9][0-9]{0,19}$/;
const own=(o,k)=>Object.hasOwn(o,k);
const plain=o=>o!==null && typeof o==='object' && !Array.isArray(o) &&
  Object.getPrototypeOf(o)===Object.prototype;
const exact=(o,keys)=>plain(o) && Object.keys(o).length===keys.length &&
  keys.every(k=>own(o,k));
const result=(status,reason,extra={})=>({
  schema:'maple.session-core/0.1',status,reason,execution:'NONE',trustedGrant:false,...extra
});
function isOrigin(s) {
  if(typeof s!=='string'||s.length>200)return false;
  try {
    const u=new URL(s);
    return (u.protocol==='https:' || (u.protocol==='http:' && u.hostname==='127.0.0.1')) &&
      u.username==='' && u.password==='' && u.origin===s;
  } catch {return false;}
}
function isIdentity(kind,identity){
  const spec=POLICY[kind];
  if(!spec||!exact(identity,spec.keys))return false;
  if(kind==='window')return Number.isSafeInteger(identity.pid)&&identity.pid>0 &&
    Number.isSafeInteger(identity.hwnd)&&identity.hwnd>0 &&
    typeof identity.processStartTicks==='string' && DECIMAL_PATTERN.test(identity.processStartTicks);
  return spec.keys.every(k=>typeof identity[k]==='string' && ID_PATTERN.test(identity[k]));
}
function validSession(s){
  if(!plain(s)||!own(POLICY,s.kind))return false;
  const spec=POLICY[s.kind];
  const keys=spec.scopedOrigin?['kind','provider','identity','origin','observedAtMs']:
    ['kind','provider','identity','observedAtMs'];
  return exact(s,keys)&&s.provider===spec.provider&&isIdentity(s.kind,s.identity)&&
    Number.isSafeInteger(s.observedAtMs)&&s.observedAtMs>=0 &&
    (!spec.scopedOrigin || isOrigin(s.origin));
}
function sameIdentity(kind,a,b){
  return POLICY[kind].keys.every(k=>a[k]===b[k]);
}
// Matching a target never authorizes an action. Every use requires a fresh adapter read.
function resolveSession({kind,sessions,expected=null,origin=null,nowMs=Date.now(),maxAgeMs=MAX_AGE_MS}={}){
  if(!own(POLICY,kind))return result('BLOCKED','unsupported_kind');
  if(!Array.isArray(sessions)||sessions.length>MAX_SESSIONS)return result('BLOCKED','invalid_session_collection');
  if(!Number.isSafeInteger(nowMs)||nowMs<0||!Number.isSafeInteger(maxAgeMs)||
    maxAgeMs<1||maxAgeMs>MAX_AGE_MS)return result('BLOCKED','invalid_freshness_bound');
  if(expected!==null&&!isIdentity(kind,expected))return result('BLOCKED','invalid_expected_identity');
  if(kind==='browser' ? (origin!==null&&!isOrigin(origin)) : origin!==null)
    return result('BLOCKED','invalid_origin_scope');
  // Malformed or foreign-provider entries are never silently ignored.
  if(sessions.some(s=>!validSession(s)||s.kind!==kind))
    return result('BLOCKED','invalid_adapter_snapshot');
  if(sessions.some(s=>s.observedAtMs>nowMs||nowMs-s.observedAtMs>maxAgeMs))
    return result('STALE','snapshot_expired_or_future');
  const matches=sessions.filter(s=>
    (expected===null||sameIdentity(kind,s.identity,expected)) &&
    (origin===null||s.origin===origin));
  if(matches.length===0)return result('NOT_FOUND','no_matching_session');
  if(matches.length>1)return result('AMBIGUOUS','multiple_matching_sessions',{matchCount:matches.length});
  const s=matches[0];
  // No labels, titles, URLs, documents, playback values or action capability are returned.
  return result('FOUND','unique_fresh_session',{
    kind:s.kind,provider:s.provider,
    identity:{...s.identity}, ...(s.kind==='browser'?{origin:s.origin}:{})
  });
}
function supportedKinds(){
  return Object.freeze(Object.entries(POLICY).map(([kind,p])=>Object.freeze({
    kind,provider:p.provider,contractOnly:true,liveDiscovery:false,actions:false,
    identityFields:[...p.keys],maxAgeMs:MAX_AGE_MS
  })));
}
module.exports={resolveSession,supportedKinds};
