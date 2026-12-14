'use strict';
// Universal selected-window session, independent of the UI provider.
// A reference is a locator, never authorization. Transport requester identity
// is not attested: every effect needs its own exact local approval.
const {randomBytes}=require('node:crypto');
const {performance}=require('node:perf_hooks');
const SCHEMA='maple.desktop-session/1';
const REF=/^[a-f0-9]{32}$/;
const SAFE=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const BLOCKED=/^(?:winlogon|lsass|csrss|smss|services|consent|credentialui|taskmgr|regedit|mmc|powershell|pwsh|cmd|conhost|windowsterminal|securityhealthui|systemsettingsadminflows)$/i;
const SENSITIVE=/(?:password|passcode|credential|secret|token|private.?key|api.?key|recovery.?code|sign.?in|log.?in)/i;
const consequential=/(?:delete|remove|erase|reset|format|uninstall|purchase|buy|pay|submit|send|publish|deploy|transfer|share|admin|elevat|security|permission|allow access)/i;
const printable=(s,max)=>typeof s==='string'&&s.length>0&&s.length<=max&&!/[\p{Cc}\p{Cf}]/u.test(s);
// Non-secret bounded single-line text; known existing value must be supplied.
const safeText=s=>typeof s==='string'&&s.length<=256&&!/[\p{Cc}\p{Cf}\p{Cs}]/u.test(s)&&!SENSITIVE.test(s);
const exact=(x,fields)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype&&Object.keys(x).sort().join(',')===fields.slice().sort().join(',');
const makeRef=()=>randomBytes(16).toString('hex');
const receipt=(status,reason=null,extras={})=>({schema:SCHEMA,status,reason,requesterIdentityAttested:false,...extras});
function validWindow(w){
 return w&&Number.isSafeInteger(w.pid)&&w.pid>0&&typeof w.hwnd==='string'&&/^[1-9][0-9]{0,18}$/.test(w.hwnd)&&
 typeof w.startTicks==='string'&&/^[1-9][0-9]{14,18}$/.test(w.startTicks)&&
 typeof w.app==='string'&&/^[a-zA-Z0-9_.-]{1,64}$/.test(w.app)&&!BLOCKED.test(w.app)&&
 printable(w.title,200)&&!SENSITIVE.test(w.title);
}
const windowKey=w=>JSON.stringify([w.pid,w.hwnd,w.startTicks,w.app,w.title]);
function normalizeElement(e){
 if(!e||!printable(e.type,40)||!SAFE.test(e.selector||'')||e.isPassword===true||e.isEnabled!==true||e.isOffscreen!==false)return null;
 const name=typeof e.name==='string'?e.name:'';
 const aid=typeof e.automationId==='string'?e.automationId:'';
 if(SENSITIVE.test(name+' '+aid+' '+e.selector))return null;
 // Do not disclose document/editor text or arbitrary input values.
 const displayName=['Edit','Document','Text'].includes(e.type)?null:printable(name,120)?name:null;
 const toggle=e.type==='CheckBox'&&['on','off'].includes(e.toggleState)&&displayName&&!consequential.test(displayName+' '+aid+' '+e.selector)?e.toggleState:null;
 return {type:e.type,selector:e.selector,automationId:printable(aid,160)?aid:null,name:displayName,toggle,
  // Controls without stable automation IDs are observable but not actionable yet.
  actionable:toggle!==null&&aid===e.selector&&SAFE.test(aid),
  textValueSupported:e.textValueSupported===true,
  textEditable:e.type==='Edit'&&aid===e.selector&&SAFE.test(aid)&&
   !consequential.test(name+' '+aid+' '+e.selector)&&e.isReadOnly!==true,
  invokable:e.type==='Button'&&displayName!==null&&aid===e.selector&&SAFE.test(aid)&&
   !consequential.test(displayName+' '+aid+' '+e.selector)&&
   !/(?:close|minimize|maximize|restore|cancel|exit|quit|stop|shutdown|restart|sign.?out|log.?out)/i.test(displayName+' '+aid)};
}
const elementKey=e=>JSON.stringify([e.type,e.selector,e.automationId,e.name]);
function createDesktopSession({backend,approve,clock=()=>performance.now(),id=makeRef,selectionMs=180000,refMs=30000,onScopeEnd=()=>{}}={}){
 if(!backend||!['list','inspect','resolve','toggle'].every(k=>typeof backend[k]==='function')||typeof approve!=='function')throw Error('trusted_desktop_backend_required');
 let inventory=new Map(),selection=null,snapshot=new Map(),closed=false,busy=false,epoch=0;
 const clear=()=>{inventory.clear();snapshot.clear();selection=null;epoch++;onScopeEnd()};
 const selected=()=>selection&&clock()<selection.until;
 async function current(w){
  const windows=await backend.list();
  if(!Array.isArray(windows)||windows.length>512)return false;
  return windows.filter(x=>validWindow(x)&&windowKey(x)===windowKey(w)).length===1;
 }
 async function fresh(w,e){
  if(!await current(w))return null;
  const raw=await backend.resolve(w,e.selector);
  if(!raw||raw.hasMore!==false||raw.matchCount!==1||!Array.isArray(raw.matches)||raw.matches.length!==1)return null;
  const item=normalizeElement(raw.matches[0]);
  if(!item||elementKey(item)!==elementKey(e)||!await current(w))return null;
  return item;
 }
 async function handle(args){
  if(closed)return receipt('BLOCKED','desktop_shutdown');
  if(busy)return receipt('BLOCKED','desktop_busy');
  const a=args&&typeof args==='object'?{...args}:null;
  if(!a||!['list','select','inspect','act','verify','release','invoke','set_text'].includes(a.action))return receipt('BLOCKED','invalid_action');
  if(!exact(args,a.action==='select'?['action','windowRef']:a.action==='act'?['action','elementRef','expected','value']:a.action==='verify'?['action','elementRef','expected']:a.action==='invoke'?['action','elementRef']:a.action==='set_text'?['action','elementRef','expectedText','text']:['action']))return receipt('BLOCKED','invalid_arguments');
  if(a.action==='set_text'&&(!safeText(a.expectedText)||!safeText(a.text)||a.text===a.expectedText||a.text.length===0||/^[\s]*[-/]/.test(a.text)))return receipt('BLOCKED','invalid_text_transition');
  busy=true;let dispatched=false;
  const startEpoch=epoch;
  const active=()=>!closed&&epoch===startEpoch;
  try{
   if(a.action==='release'){clear();return receipt('OK',null,{released:true})}
   if(a.action==='list'){
    const list=await backend.list();
    if(!active())return receipt('BLOCKED','desktop_scope_revoked');
    if(!Array.isArray(list)||list.length>512)return receipt('UNKNOWN','invalid_window_inventory');
    inventory.clear();
    const windows=[];
    for(const w of list.filter(validWindow).slice(0,80)){
     const ref=id();inventory.set(ref,{window:Object.freeze({...w}),until:clock()+refMs});
     windows.push({windowRef:ref,app:w.app,foreground:w.foreground===true});
    }
    return receipt('OK',null,{windows,titlesReturned:false,truncated:list.length>80});
   }
   if(a.action==='select'){
    const row=REF.test(a.windowRef||'')?inventory.get(a.windowRef):null;
    if(!row||clock()>=row.until)return receipt('BLOCKED','window_reference_expired');
    const w=row.window;
    if(!await current(w))return receipt('BLOCKED','window_changed');
    const consent=await approve(['Maple — select a Windows window for this task?', 'Application: '+w.app,'Exact window title (application data): '+JSON.stringify(w.title),'Permit bounded control names/types and checkbox state from this exact window for 3 minutes. No text-field values or screenshots. Each mutation needs separate approval unless you explicitly approve a reviewed checkbox group.'].join('\n'),{kind:"select"});
    if(consent?.status!=='APPROVED')return receipt('BLOCKED','selection_not_approved');
    if(!active()||!await current(w))return receipt('BLOCKED','window_changed_after_approval');
    if(!active())return receipt('BLOCKED','desktop_scope_revoked');
    onScopeEnd();snapshot.clear();selection={window:w,until:clock()+selectionMs,scopeId:makeRef()};
    return receipt('OK',null,{app:w.app,selected:true,expiresInMs:selectionMs});
   }
   if(!selected())return receipt('BLOCKED','select_window_first');
   const w=selection.window;
   if(a.action==='inspect'){
    snapshot.clear();
    if(!await current(w))return receipt('BLOCKED','window_changed');
    const raw=await backend.inspect(w);
    if(!active()||!selected()||!await current(w))return receipt('BLOCKED','window_changed_during_inspection');
    if(!active())return receipt('BLOCKED','desktop_scope_revoked');
    if(!raw||raw.complete!==true||!Array.isArray(raw.elements)||raw.elements.length>500)return receipt('BLOCKED','incomplete_control_snapshot');
    const normalized=raw.elements.map(normalizeElement).filter(Boolean);
    const counts=new Map();for(const e of normalized)counts.set(e.selector,(counts.get(e.selector)||0)+1);
    const controls=[];
    for(const e of normalized.slice(0,150)){
     const ref=id();const canAct=e.actionable&&counts.get(e.selector)===1;
     const canInvoke=typeof backend.invokeButton==='function'&&e.invokable&&counts.get(e.selector)===1;
     const canText=typeof backend.setText==='function'&&e.textEditable&&e.textValueSupported&&counts.get(e.selector)===1;
     snapshot.set(ref,{element:Object.freeze({...e,actionable:canAct,invokable:canInvoke,textEditable:canText}),until:clock()+refMs});
     controls.push({elementRef:ref,role:e.type,name:e.name,toggleState:e.toggle,actions:[...(canAct?['set_toggle']:[]),...(canInvoke?['invoke']:[]),...(canText?['set_text']:[])]});
    }
    return receipt('OK',null,{app:w.app,controls,truncated:normalized.length>150,valuesReturned:false});
   }
   const row=REF.test(a.elementRef||'')?snapshot.get(a.elementRef):null;
   if(!row||clock()>=row.until||!(a.action==='invoke'?row.element.invokable:a.action==='set_text'?row.element.textEditable:row.element.actionable))return receipt('BLOCKED','control_reference_stale_or_unsupported');
   if(a.action==='set_text'){
    const e=row.element;
    const before=await fresh(w,e);
    if(!active()||!selected()||clock()>=row.until||!before?.textEditable)return receipt('BLOCKED','control_or_window_changed');
    const consent=await approve(['Maple — authorize exact Windows text replacement?', 'Application: '+w.app,'Window (application data): '+JSON.stringify(w.title),'Edit automation ID (application data): '+JSON.stringify(e.automationId),'Expected existing text (caller supplied): '+JSON.stringify(a.expectedText),'New text (caller supplied): '+JSON.stringify(a.text),'Replace only if the existing value matches the fresh precheck. New text is visible to local process monitors: public/non-sensitive text only. No password fields, clipboard, global keys, or automatic retry.'].join('\n'),{kind:"text"});
    if(consent?.status!=='APPROVED')return receipt('BLOCKED','action_not_approved');
    if(!active()||!selected()||clock()>=row.until)return receipt('BLOCKED','scope_expired_after_approval');
    const again=await fresh(w,e);
    if(!active()||!selected()||clock()>=row.until||!again?.textEditable)return receipt('BLOCKED','state_changed_after_approval');
    snapshot.clear();
    dispatched=true;
    const result=await backend.setText(w,e.selector,a.expectedText,a.text);
    if(!active())return receipt('UNKNOWN','scope_revoked_during_action',{effectMayHaveOccurred:true});
    if(result?.status==='BLOCKED'&&['unexpected_current_text','text_control_unavailable','text_control_readonly','text_target_changed'].includes(result.reason))return receipt('BLOCKED',result.reason);
    if(result?.status!=='OBSERVED_EXPECTED')return receipt('UNKNOWN','text_postcondition_not_observed',{effectMayHaveOccurred:true,retrySafe:false});
    return receipt('OBSERVED_EXPECTED',null,{verification:'FRESH_PROVIDER_VALUE_COMPARISON',independentApplicationEvidence:false,valuesReturned:false});
   }
   if(a.action==='invoke'){
    const e=row.element;
    const before=await fresh(w,e);
    if(!active()||!selected()||clock()>=row.until||!before?.invokable)return receipt('BLOCKED','control_or_window_changed');
    const consent=await approve(['Maple — authorize one Windows button invocation?', 'Application: '+w.app,'Window (application data): '+JSON.stringify(w.title),'Button (application data): '+JSON.stringify(e.name),'Automation ID (application data): '+JSON.stringify(e.automationId),'Invoke exactly once; application effects may be irreversible. No global input or automatic retry.'].join('\n'),{kind:"invoke"});
    if(consent?.status!=='APPROVED')return receipt('BLOCKED','action_not_approved');
    if(!active()||!selected()||clock()>=row.until)return receipt('BLOCKED','scope_expired_after_approval');
    const again=await fresh(w,e);
    if(!active()||!selected()||clock()>=row.until||!again?.invokable)return receipt('BLOCKED','state_changed_after_approval');
    snapshot.clear();
    dispatched=true;
    await backend.invokeButton(w,e.selector);
    if(!active())return receipt('UNKNOWN','scope_revoked_during_action',{effectMayHaveOccurred:true});
    return receipt('DISPATCHED_UNVERIFIED',null,{effectMayHaveOccurred:true,verification:'PROVIDER_DISPATCH_ONLY',independentApplicationEvidence:false,retrySafe:false});
   }
   if(!['on','off'].includes(a.expected)||a.action==='act'&&(!['on','off'].includes(a.value)||a.value===a.expected))return receipt('BLOCKED','invalid_toggle_transition');
   const e=row.element;
   const before=await fresh(w,e);
   if(!active()||!selected()||!before)return receipt('BLOCKED','control_or_window_changed');
   if(a.action==='verify')return receipt(before.toggle===a.expected?'OBSERVED_EXPECTED':'OBSERVED_DIFFERENT',null,{observed:before.toggle,verification:'FRESH_PROVIDER_STATE'});
   if(before.toggle!==a.expected)return receipt('BLOCKED','unexpected_current_state');
   const consent=await approve(['Maple — authorize exact Windows checkbox change?', 'Application: '+w.app,'Window (application data): '+JSON.stringify(w.title),'Control (application data): '+JSON.stringify(e.name),'Expected: '+a.expected+'; new state: '+a.value,'No global input. A reusable grant requires separate explicit approval of the listed checkbox group.'].join('\n'),{kind:'toggle',window:windowKey(w),selectionId:selection.scopeId,target:e.selector,controls:[...snapshot.values()].filter(v=>v.element.actionable).map(v=>({selector:v.element.selector,name:v.element.name})).sort((a,b)=>a.selector.localeCompare(b.selector))});
   if(consent?.status!=='APPROVED')return receipt('BLOCKED','action_not_approved');
   if(!active()||!selected()||clock()>=row.until)return receipt('BLOCKED','scope_expired_after_approval');
   const again=await fresh(w,e);
   if(!active()||!selected()||!again||again.toggle!==a.expected)return receipt('BLOCKED','state_changed_after_approval');
   snapshot.clear(); // never reuse a pre-effect snapshot, even on uncertain results
   dispatched=true;
   await backend.toggle(w,e.selector);
   if(!active())return receipt('UNKNOWN','scope_revoked_during_action',{effectMayHaveOccurred:true});
   const after=await fresh(w,e);
   if(!active()||!after||after.toggle!==a.value){clear();return receipt('UNKNOWN','postcondition_not_observed',{effectMayHaveOccurred:true})}
   return receipt('OBSERVED_EXPECTED',null,{observed:after.toggle,verification:'FRESH_PROVIDER_STATE',independentApplicationEvidence:false});
  }catch{if(dispatched)clear();return receipt(dispatched?'UNKNOWN':'BLOCKED',dispatched?'effect_uncertain':'desktop_backend_unavailable',dispatched?{effectMayHaveOccurred:true}:{})}
  finally{busy=false}
 }
 return {handle,shutdown(){closed=true;clear()},revoke:clear,permissionStatus:()=>({active:Boolean(selected()),pending:busy,scope:'SELECTED_WINDOW',requesterIdentityAttested:false})};
}
module.exports={createDesktopSession,normalizeElement,validWindow};
