'use strict';
// Universal selected-window session, independent of the UI provider.
// A reference is a locator, never authorization. Transport requester identity
// is not attested: every effect needs its own exact local approval.
const {randomBytes,createHash}=require('node:crypto');
const {performance}=require('node:perf_hooks');
const SCHEMA='maple.desktop-session/1';
const REF=/^[a-f0-9]{32}$/;
const SAFE=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const BLOCKED=/^(?:winlogon|lsass|csrss|smss|services|consent|credentialui|taskmgr|regedit|mmc|powershell|pwsh|cmd|conhost|windowsterminal|securityhealthui|systemsettingsadminflows)$/i;
const SENSITIVE=/(?:password|passcode|credential|secret|token|private.?key|api.?key|recovery.?code|sign.?in|log.?in)/i;
const consequential=/(?:delete|remove|erase|reset|format|uninstall|purchase|buy|pay|submit|send|publish|deploy|transfer|share|admin|elevat|security|permission|allow access)/i;
// Strict allowlist of non-destructive navigation and editing keys (never Alt+F4, Win+R, Ctrl+Alt+Del, etc.).
const SAFE_KEYS=Object.freeze([
 'Enter','Tab','Escape','Space','Backspace','Delete',
 'Up','Down','Left','Right','Home','End','PageUp','PageDown',
 'Ctrl+A','Ctrl+C','Ctrl+V','Ctrl+Z','Ctrl+S'
]);
const SAFE_KEY_SET=new Set(SAFE_KEYS);
const MAX_SCREENSHOT_BYTES=512*1024;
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
const SUPPORTED_ACTIONS=new Set([
 'list','list_windows','select','select_operate','inspect','act','verify','release','close',
 'invoke','click_control','set_text','focus','press_key','screenshot','plan'
]);
function requiredFieldsForAction(action){
 switch(action){
  case 'select':
  case 'select_operate': return ['action','windowRef'];
  case 'act': return ['action','elementRef','expected','value'];
  case 'verify': return ['action','elementRef','expected'];
  case 'invoke':
  case 'click_control': return ['action','elementRef'];
  case 'set_text': return ['action','elementRef','expectedText','text'];
  case 'press_key': return ['action','key'];
  case 'plan': return ['action','steps'];
  default: return ['action'];
 }
}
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
  if(!a||!SUPPORTED_ACTIONS.has(a.action))return receipt('BLOCKED','invalid_action');
  if(!exact(args,requiredFieldsForAction(a.action)))return receipt('BLOCKED','invalid_arguments');
  if(a.action==='set_text'&&(!safeText(a.expectedText)||!safeText(a.text)||a.text===a.expectedText||a.text.length===0||/^[\s]*[-/]/.test(a.text)))return receipt('BLOCKED','invalid_text_transition');
  if(a.action==='press_key'&&(typeof a.key!=='string'||!SAFE_KEY_SET.has(a.key)))return receipt('BLOCKED','unsafe_key_blocked');
  busy=true;let dispatched=false;
  const startEpoch=epoch;
  const active=()=>!closed&&epoch===startEpoch;
  try{
   if(a.action==='release'||a.action==='close'){clear();return receipt('OK',null,{released:true})}
   if(a.action==='list'||a.action==='list_windows'){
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
   if(a.action==='select'||a.action==='select_operate'){
    const row=REF.test(a.windowRef||'')?inventory.get(a.windowRef):null;
    if(!row||clock()>=row.until)return receipt('BLOCKED','window_reference_expired');
    const w=row.window;
    if(!await current(w))return receipt('BLOCKED','window_changed');
    const isOperate=a.action==='select_operate';
    const consent=await approve([
     isOperate?'Maple — select a Windows window for guarded operation?':'Maple — select a Windows window for this task?',
     'Application: '+w.app,
     'Exact window title (application data): '+JSON.stringify(w.title),
     isOperate
      ?'Permit bounded UI inspection and individually-approved actions (focus, safe keys, controls, bounded screenshot) on this exact window for 3 minutes. Each mutation and screenshot still requires separate explicit approval.'
      :'Permit bounded control names/types and checkbox state from this exact window for 3 minutes. No text-field values or screenshots. Each mutation needs separate approval unless you explicitly approve a reviewed checkbox group.'
    ].join('\n'),{kind:isOperate?'select_operate':'select'});
    if(consent?.status!=='APPROVED')return receipt('BLOCKED','selection_not_approved');
    if(!active()||!await current(w))return receipt('BLOCKED','window_changed_after_approval');
    if(!active())return receipt('BLOCKED','desktop_scope_revoked');
    onScopeEnd();snapshot.clear();selection={window:w,until:clock()+selectionMs,scopeId:makeRef(),mode:isOperate?'OPERATE':'INSPECT'};
    return receipt('OK',null,{app:w.app,selected:true,mode:selection.mode,expiresInMs:selectionMs});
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
     const canInvoke=(typeof backend.invokeButton==='function'||typeof backend.clickControl==='function')&&e.invokable&&counts.get(e.selector)===1;
     const canText=typeof backend.setText==='function'&&e.textEditable&&e.textValueSupported&&counts.get(e.selector)===1;
     snapshot.set(ref,{element:Object.freeze({...e,actionable:canAct,invokable:canInvoke,textEditable:canText}),until:clock()+refMs});
     controls.push({elementRef:ref,role:e.type,name:e.name,toggleState:e.toggle,actions:[...(canAct?['set_toggle']:[]),...(canInvoke?['invoke','click_control']:[]),...(canText?['set_text']:[])]});
    }
    return receipt('OK',null,{app:w.app,controls,truncated:normalized.length>150,valuesReturned:false});
   }
   if(a.action==='plan'){
    if(!Array.isArray(a.steps)||a.steps.length===0||a.steps.length>20)return receipt('BLOCKED','invalid_plan_steps');
    if(!await current(w))return receipt('BLOCKED','window_changed');
    const evaluated=[];
    let allValid=true;
    for(const step of a.steps){
     if(!step||typeof step!=='object'||Array.isArray(step)||typeof step.action!=='string'){
      evaluated.push({action:null,valid:false,reason:'invalid_step'});allValid=false;continue;
     }
     if(step.action==='press_key'){
      const ok=typeof step.key==='string'&&SAFE_KEY_SET.has(step.key);
      evaluated.push({action:'press_key',key:step.key||null,valid:ok,reason:ok?null:'unsafe_key_blocked',requiresApproval:true});
      if(!ok)allValid=false;
      continue;
     }
     if(step.action==='focus'||step.action==='screenshot'){
      evaluated.push({action:step.action,valid:true,reason:null,requiresApproval:true});
      continue;
     }
     if(['act','invoke','click_control','set_text','verify'].includes(step.action)){
      const r=REF.test(step.elementRef||'')?snapshot.get(step.elementRef):null;
      const supported=Boolean(r&&clock()<r.until&&(
       step.action==='set_text'?r.element.textEditable:
       (step.action==='invoke'||step.action==='click_control')?r.element.invokable:r.element.actionable
      ));
      let reason=supported?null:'control_reference_stale_or_unsupported';
      if(supported&&step.action==='set_text'&&(!safeText(step.expectedText)||!safeText(step.text)||step.text===step.expectedText||!step.text.length||/^[\s]*[-/]/.test(step.text))){
       reason='invalid_text_transition';
      }
      const ok=reason===null;
      evaluated.push({action:step.action,elementRef:step.elementRef||null,controlName:r?.element?.name||null,valid:ok,reason,requiresApproval:step.action!=='verify'});
      if(!ok)allValid=false;
      continue;
     }
     evaluated.push({action:step.action,valid:false,reason:'unsupported_plan_action'});allValid=false;
    }
    return receipt('OK',null,{dryRun:true,app:w.app,valid:allValid,stepCount:evaluated.length,steps:evaluated});
   }
   if(a.action==='focus'){
    if(typeof backend.focusWindow!=='function')return receipt('BLOCKED','focus_unsupported');
    if(!await current(w))return receipt('BLOCKED','window_changed');
    const consent=await approve(['Maple — bring the selected Windows window to the foreground?','Application: '+w.app,'Window (application data): '+JSON.stringify(w.title),'Focuses only this exact window without typing or clicking.'].join('\n'),{kind:'focus'});
    if(consent?.status!=='APPROVED')return receipt('BLOCKED','action_not_approved');
    if(!active()||!selected()||!await current(w))return receipt('BLOCKED','window_changed_after_approval');
    dispatched=true;
    await backend.focusWindow(w);
    if(!active())return receipt('UNKNOWN','scope_revoked_during_action',{effectMayHaveOccurred:true});
    return receipt('OBSERVED_EXPECTED',null,{app:w.app,focused:true,verification:'FRESH_WINDOW_CHECK'});
   }
   if(a.action==='press_key'){
    if(typeof backend.pressKey!=='function')return receipt('BLOCKED','press_key_unsupported');
    if(!await current(w))return receipt('BLOCKED','window_changed');
    const consent=await approve(['Maple — send one allowlisted key press to the selected window?','Application: '+w.app,'Window (application data): '+JSON.stringify(w.title),'Key: '+a.key,'Only allowlisted navigation/editing keys are permitted. No system shortcuts or automatic retry.'].join('\n'),{kind:'press_key',key:a.key});
    if(consent?.status!=='APPROVED')return receipt('BLOCKED','action_not_approved');
    if(!active()||!selected()||!await current(w))return receipt('BLOCKED','window_changed_after_approval');
    snapshot.clear();
    dispatched=true;
    await backend.pressKey(w,a.key);
    if(!active())return receipt('UNKNOWN','scope_revoked_during_action',{effectMayHaveOccurred:true});
    return receipt('DISPATCHED_UNVERIFIED',null,{app:w.app,key:a.key,effectMayHaveOccurred:true,verification:'PROVIDER_DISPATCH_ONLY',retrySafe:false});
   }
   if(a.action==='screenshot'){
    if(typeof backend.screenshot!=='function')return receipt('BLOCKED','screenshot_unsupported');
    if(!await current(w))return receipt('BLOCKED','window_changed');
    const consent=await approve(['Maple — capture one bounded screenshot of the selected window?','Application: '+w.app,'Window (application data): '+JSON.stringify(w.title),'Visual disclosure: pixels from this exact window only (PrintWindow, never full desktop) will be returned to the caller.'].join('\n'),{kind:'screenshot'});
    if(consent?.status!=='APPROVED')return receipt('BLOCKED','visual_disclosure_not_approved');
    if(!active()||!selected()||!await current(w))return receipt('BLOCKED','window_changed_after_approval');
    const shot=await backend.screenshot(w);
    if(!active())return receipt('BLOCKED','desktop_scope_revoked');
    if(!shot||typeof shot.dataBase64!=='string'||!shot.dataBase64.length)return receipt('BLOCKED','screenshot_capture_failed');
    const rawBuf=Buffer.from(shot.dataBase64,'base64');
    if(rawBuf.length===0||rawBuf.length>MAX_SCREENSHOT_BYTES)return receipt('BLOCKED','screenshot_size_limit_exceeded');
    const sha256=createHash('sha256').update(rawBuf).digest('hex');
    return receipt('OK',null,{
     app:w.app,
     mimeType:shot.mimeType||'image/png',
     width:Number.isInteger(shot.width)?shot.width:null,
     height:Number.isInteger(shot.height)?shot.height:null,
     bytes:rawBuf.length,
     sha256,
     dataBase64:shot.dataBase64,
     captureMethod:'PRINT_WINDOW_BOUNDED'
    });
   }
   const row=REF.test(a.elementRef||'')?snapshot.get(a.elementRef):null;
   if(!row||clock()>=row.until||!((a.action==='invoke'||a.action==='click_control')?row.element.invokable:a.action==='set_text'?row.element.textEditable:row.element.actionable))return receipt('BLOCKED','control_reference_stale_or_unsupported');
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
   if(a.action==='invoke'||a.action==='click_control'){
    const e=row.element;
    const before=await fresh(w,e);
    if(!active()||!selected()||clock()>=row.until||!before?.invokable)return receipt('BLOCKED','control_or_window_changed');
    const consent=await approve(['Maple — authorize one Windows button invocation?', 'Application: '+w.app,'Window (application data): '+JSON.stringify(w.title),'Button (application data): '+JSON.stringify(e.name),'Automation ID (application data): '+JSON.stringify(e.automationId),'Invoke exactly once; application effects may be irreversible. No global input or automatic retry.'].join('\n'),{kind:a.action});
    if(consent?.status!=='APPROVED')return receipt('BLOCKED','action_not_approved');
    if(!active()||!selected()||clock()>=row.until)return receipt('BLOCKED','scope_expired_after_approval');
    const again=await fresh(w,e);
    if(!active()||!selected()||clock()>=row.until||!again?.invokable)return receipt('BLOCKED','state_changed_after_approval');
    snapshot.clear();
    dispatched=true;
    if(a.action==='click_control'&&typeof backend.clickControl==='function'){
     await backend.clickControl(w,e.selector);
    }else{
     await backend.invokeButton(w,e.selector);
    }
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
 return {handle,shutdown(){closed=true;clear()},revoke:clear,permissionStatus:()=>({active:Boolean(selected()),mode:selection?.mode||null,app:selection?.window?.app||null,pending:busy,scope:'SELECTED_WINDOW',requesterIdentityAttested:false})};
}
module.exports={createDesktopSession,normalizeElement,validWindow,SAFE_KEYS,MAX_SCREENSHOT_BYTES};
