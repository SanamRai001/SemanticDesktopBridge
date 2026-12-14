'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createDesktopSession}=require('../src/desktop-session.cjs');
const {createWinAppBackend}=require('../src/winapp-desktop-backend.cjs');
const w={pid:123,hwnd:'123456',startTicks:'638987654321012345',app:'fixture',title:'Synthetic settings',foreground:true};
const base={type:'CheckBox',name:'Sample Option',automationId:'SyntheticOption',selector:'SyntheticOption',isEnabled:true,isOffscreen:false,toggleState:'off'};
function fixture(){
 let windows=[w],state='off',now=0,actions=0,approvals=0,grant=true,extra=[],resolveOverride=null,afterToggle=null,approvalHook=null;
 const element=()=>({...base,toggleState:state});
 const backend={list:async()=>windows,inspect:async()=>({complete:true,elements:[element(),...extra]}),resolve:async()=>resolveOverride||({hasMore:false,matchCount:1,matches:[element()]}),toggle:async()=>{actions++;state=state==='off'?'on':'off';if(afterToggle)await afterToggle()}};
 const session=createDesktopSession({backend,approve:async()=>{approvals++;if(approvalHook)await approvalHook();return {status:grant?'APPROVED':'DENIED'}},clock:()=>now});
 return {session,element,counts:()=>({actions,approvals,state}),setWindows:v=>windows=v,setState:v=>state=v,setNow:v=>now=v,setGrant:v=>grant=v,setExtra:v=>extra=v,setResolve:v=>resolveOverride=v,setAfter:v=>afterToggle=v,setApprovalHook:v=>approvalHook=v};
}
async function select(f){
 const l=await f.session.handle({action:'list'});assert.equal(l.status,'OK');
 assert.equal(l.titlesReturned,false);assert.ok(!JSON.stringify(l).includes(w.title));assert.ok(!JSON.stringify(l).includes(w.hwnd));
 const s=await f.session.handle({action:'select',windowRef:l.windows[0].windowRef});assert.equal(s.status,'OK');
}
async function inspect(f){
 const i=await f.session.handle({action:'inspect'});assert.equal(i.status,'OK');return i;
}
async function ready(f){await select(f);return (await inspect(f)).controls[0].elementRef}
const act=(f,ref)=>f.session.handle({action:'act',elementRef:ref,expected:'off',value:'on'});
test('list/select/inspect/toggle/independent fresh provider observation; stale references consumed',async()=>{
 const f=fixture();const ref=await ready(f);
 const r=await act(f,ref);assert.equal(r.status,'OBSERVED_EXPECTED');assert.equal(r.independentApplicationEvidence,false);
 assert.deepEqual(f.counts(),{actions:1,approvals:2,state:'on'});
 assert.equal((await act(f,ref)).reason,'control_reference_stale_or_unsupported');
 const fresh=(await inspect(f)).controls[0].elementRef;
 assert.equal((await f.session.handle({action:'verify',elementRef:fresh,expected:'on'})).status,'OBSERVED_EXPECTED');
 assert.equal(f.counts().actions,1);
});
test('scope, privacy, and exact selector boundaries',async()=>{
 const f=fixture();f.setExtra([
 {...base,selector:'other',automationId:'other',name:'Delete data'},
 {...base,selector:'password',automationId:'password',name:'Password'},
 {...base,selector:'secretInput',automationId:'secretInput',name:'My password',isPassword:true,value:'NEVER RETURN'},
 {...base,type:'Document',selector:'document',automationId:'document',name:'PRIVATE DOCUMENT TEXT',value:'PRIVATE VALUE'},
 {...base,selector:'-bad',automationId:'-bad'},
 ]);
 await select(f);const i=await inspect(f);const s=JSON.stringify(i);
 for(const forbidden of ['NEVER RETURN','PRIVATE DOCUMENT TEXT','PRIVATE VALUE','password','SyntheticOption'])assert.ok(!s.includes(forbidden),s);
 assert.deepEqual(i.controls.find(c=>c.name==='Delete data').actions,[]);
 assert.equal(i.controls.find(c=>c.role==='Document').name,null);
 assert.equal((await f.session.handle({action:'act',elementRef:i.controls[0].elementRef,expected:'off',value:'on',approved:true})).reason,'invalid_arguments');
});
test('duplicate controls and re-resolved ambiguity fail closed',async()=>{
 const f=fixture();f.setExtra([f.element()]);await select(f);
 const i=await inspect(f);assert.deepEqual(i.controls[0].actions,[]);
 assert.equal((await act(f,i.controls[0].elementRef)).status,'BLOCKED');
 f.setExtra([]);const ref=(await inspect(f)).controls[0].elementRef;
 f.setResolve({hasMore:false,matchCount:2,matches:[f.element(),f.element()]});
 assert.equal((await act(f,ref)).reason,'control_or_window_changed');assert.equal(f.counts().actions,0);
});
test('denied consent, expired references, stale process start and state block effects',async()=>{
 const f=fixture();const ref=await ready(f);
 f.setGrant(false);assert.equal((await act(f,ref)).reason,'action_not_approved');
 f.setGrant(true);f.setState('on');assert.equal((await act(f,ref)).reason,'unexpected_current_state');
 f.setState('off');f.setWindows([{...w,startTicks:'638987654321012346'}]);
 assert.equal((await act(f,ref)).reason,'control_or_window_changed');
 f.setWindows([w]);f.setNow(30001);assert.equal((await act(f,ref)).reason,'control_reference_stale_or_unsupported');
 assert.equal(f.counts().actions,0);
});
test('window or state changes during local approval prevent dispatch',async()=>{
 const f=fixture();const ref=await ready(f);f.setApprovalHook(()=>f.setWindows([{...w,title:'Another tab'}]));
 assert.equal((await act(f,ref)).reason,'state_changed_after_approval');assert.equal(f.counts().actions,0);
});
test('uncertain effect is never silently retried',async()=>{
 const f=fixture();const ref=await ready(f);f.setAfter(()=>{throw Error('provider timeout')});
 const r=await act(f,ref);assert.equal(r.status,'UNKNOWN');assert.equal(r.effectMayHaveOccurred,true);
 assert.equal((await act(f,ref)).status,'BLOCKED');assert.equal(f.counts().actions,1);
});
test('revocation during approval and shutdown preserve authority boundaries',async()=>{
 const f=fixture();const ref=await ready(f);f.setApprovalHook(()=>f.session.revoke());
 assert.equal((await act(f,ref)).reason,'scope_expired_after_approval');assert.equal(f.counts().actions,0);
 f.session.shutdown();assert.equal((await f.session.handle({action:'list'})).reason,'desktop_shutdown');
});
test('backend is Windows-only and does not invoke an arbitrary executable',async()=>{
 const b=createWinAppBackend({platform:'linux',env:{LOCALAPPDATA:'C:\\Users\\fixture'},runner:()=>{throw Error('unexpected runner')}});
 await assert.rejects(b.list(),/windows_only/);
});

const button={type:'Button',name:'Preview',automationId:'PreviewButton',selector:'PreviewButton',isEnabled:true,isOffscreen:false};
function buttonFixture(){
 let elements=[button],matches=null,now=0,allowed=true,hook=null,invokeError=false,calls=0,prompts=[];
 const backend={list:async()=>[w],inspect:async()=>({complete:true,elements}),resolve:async()=>matches||({hasMore:false,matchCount:1,matches:[elements[0]]}),toggle:async()=>{throw Error('wrong action')},invokeButton:async(window,selector)=>{assert.equal(window.hwnd,w.hwnd);assert.equal(selector,button.selector);calls++;if(invokeError)throw Error('provider uncertain')}};
 const session=createDesktopSession({backend,clock:()=>now,approve:async p=>{prompts.push(p);if(hook)await hook();return {status:allowed?'APPROVED':'DENIED'}}});
 return {session,setElements:v=>elements=v,setMatches:v=>matches=v,setNow:v=>now=v,setAllowed:v=>allowed=v,setHook:v=>hook=v,setError:v=>invokeError=v,calls:()=>calls,prompts};
}
const invoke=(f,ref)=>f.session.handle({action:'invoke',elementRef:ref});
test('button dispatch requires exact local consent and returns unverified receipt, consumes refs',async()=>{
 const f=buttonFixture(),ref=await ready(f);
 const r=await invoke(f,ref);
 assert.equal(r.status,'DISPATCHED_UNVERIFIED');assert.equal(r.independentApplicationEvidence,false);assert.equal(r.retrySafe,false);
 assert.equal(f.calls(),1);assert.equal(f.prompts.length,2);assert.match(f.prompts[1],/"PreviewButton"/);
 assert.equal((await invoke(f,ref)).reason,'control_reference_stale_or_unsupported');assert.equal(f.calls(),1);
});
test('unsupported, destructive, ambiguous and sensitive buttons never advertised as invokable',async()=>{
 const f=buttonFixture();f.setElements([button,{...button},{...button,selector:'DeleteButton',automationId:'DeleteButton',name:'Delete data'},{...button,selector:'Close',automationId:'Close',name:'Close'},{...button,selector:'SecretToken',automationId:'SecretToken'},{...button,automationId:'',selector:'slug'}]);
 await select(f);const i=await inspect(f);
 assert.ok(i.controls.every(c=>c.actions.length===0));assert.ok(!JSON.stringify(i).includes('SecretToken'));assert.equal(f.calls(),0);
});
test('button action rejects extra args, denial, mismatched identity, expiry and revocation',async()=>{
 const f=buttonFixture(),ref=await ready(f);
 assert.equal((await f.session.handle({action:'invoke',elementRef:ref,approved:true})).reason,'invalid_arguments');
 f.setAllowed(false);assert.equal((await invoke(f,ref)).reason,'action_not_approved');
 f.setAllowed(true);f.setMatches({hasMore:false,matchCount:2,matches:[button,button]});
 assert.equal((await invoke(f,ref)).reason,'control_or_window_changed');
 f.setMatches(null);f.setHook(()=>f.setNow(30001));
 assert.equal((await invoke(f,ref)).reason,'scope_expired_after_approval');assert.equal(f.calls(),0);
 const g=buttonFixture(),r=await ready(g);g.setHook(()=>g.session.revoke());
 assert.equal((await invoke(g,r)).reason,'scope_expired_after_approval');assert.equal(g.calls(),0);
});
test('uncertain button dispatch is never repeated automatically',async()=>{
 const f=buttonFixture(),ref=await ready(f);f.setError(true);
 const r=await invoke(f,ref);assert.equal(r.status,'UNKNOWN');assert.equal(r.effectMayHaveOccurred,true);
 assert.equal((await invoke(f,ref)).status,'BLOCKED');assert.equal(f.calls(),1);
});

const edit={type:'Edit',name:'Demo entry',automationId:'DemoEntry',selector:'DemoEntry',isEnabled:true,isOffscreen:false,isPassword:false,textValueSupported:true};
function textFixture(){
 let elements=[edit],value='',calls=0,allowed=true,hook=null,now=0,mode='normal',prompts=[];
 const backend={list:async()=>[w],inspect:async()=>({complete:true,elements}),resolve:async()=>({hasMore:false,matchCount:1,matches:[elements[0]]}),toggle:async()=>{throw Error('wrong action')},setText:async(window,selector,expected,next)=>{assert.equal(window.hwnd,w.hwnd);assert.equal(selector,edit.selector);calls++;if(mode==='error')throw Error('uncertain');if(value!==expected)return {status:'BLOCKED',reason:'unexpected_current_text'};value=next;return {status:'OBSERVED_EXPECTED'}}};
 const session=createDesktopSession({backend,clock:()=>now,approve:async p=>{prompts.push(p);if(hook)await hook();return {status:allowed?'APPROVED':'DENIED'}}});
 return {session,setElements:v=>elements=v,setValue:v=>value=v,setAllowed:v=>allowed=v,setHook:v=>hook=v,setNow:v=>now=v,setMode:v=>mode=v,calls:()=>calls,value:()=>value,prompts};
}
const setText=(f,ref,expectedText='',text='Hello Maple')=>f.session.handle({action:'set_text',elementRef:ref,expectedText,text});
test('text replacement requires caller-known exact expected value, returns no value, consumes ref',async()=>{
 const f=textFixture();await select(f);const i=await inspect(f);assert.deepEqual(i.controls[0].actions,['set_text']);assert.equal(i.controls[0].name,null);
 const ref=i.controls[0].elementRef,r=await setText(f,ref);
 assert.equal(r.status,'OBSERVED_EXPECTED');assert.equal(r.valuesReturned,false);assert.ok(!JSON.stringify(r).includes('Hello Maple'));assert.equal(f.value(),'Hello Maple');
 assert.match(f.prompts[1],/"Hello Maple"/);assert.equal((await setText(f,ref)).status,'BLOCKED');assert.equal(f.calls(),1);
 const next=(await inspect(f)).controls[0].elementRef;assert.equal((await setText(f,next,'Hello Maple','नमस्ते')).status,'OBSERVED_EXPECTED');assert.equal(f.value(),'नमस्ते');
});
test('text edit rejects unknown existing value, invalid strings, password and read-only controls',async()=>{
 const f=textFixture(),ref=await ready(f);
 for(const value of ['', 'a\nb', 'x'.repeat(257), 'password=example'])assert.equal((await setText(f,ref,'',value)).reason,'invalid_text_transition');
 assert.equal(f.calls(),0);f.setValue('Existing value');
 const r=await setText(f,ref);assert.equal(r.reason,'unexpected_current_text');assert.equal(f.value(),'Existing value');assert.ok(!JSON.stringify(r).includes('Existing value'));
 f.setElements([{...edit,isPassword:true},{...edit,name:'Read only',selector:'ReadOnly',automationId:'ReadOnly',isReadOnly:true},{...edit,name:'Send message',selector:'Message',automationId:'Message'}]);
 const i=await inspect(f);assert.equal(i.controls.length,2);assert.ok(i.controls.every(c=>!c.actions.includes('set_text')));
});
test('text edit blocks denial, expiry and changed target, never retries uncertain effects',async()=>{
 const f=textFixture(),ref=await ready(f);f.setAllowed(false);assert.equal((await setText(f,ref)).reason,'action_not_approved');
 f.setAllowed(true);f.setHook(()=>f.setElements([{...edit,isReadOnly:true}]));assert.equal((await setText(f,ref)).reason,'state_changed_after_approval');assert.equal(f.calls(),0);
 const g=textFixture(),r=await ready(g);g.setMode('error');assert.equal((await setText(g,r)).status,'UNKNOWN');assert.equal((await setText(g,r)).status,'BLOCKED');assert.equal(g.calls(),1);
});

