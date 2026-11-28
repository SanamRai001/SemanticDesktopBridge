'use strict';
// Bounded, semantic discovery for disposable QA pages. A reference identifies
// one actual DOM node, not an ordinal, coordinate, or caller-supplied selector.
const {randomBytes}=require('node:crypto');
const CLICK=new Set(['button','link','checkbox','radio','tab']);
const FILL=new Set(['textbox','spinbutton','searchbox','combobox']);
const ROLES=[...CLICK,...FILL];
const KEYS=['Enter','Space','Escape','Tab','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End'];
const SENSITIVE=/(password|passcode|credential|secret|token|private.?key|api.?key|recovery.?code|payment.?card)/i;
class TargetBlocked extends Error{constructor(code){super(code);this.code=code}}
const deny=code=>{throw new TargetBlocked(code)};
const refOk=x=>typeof x==='string'&&/^[a-f0-9]{32}$/.test(x);
const normalize=s=>String(s||'').replace(/\s+/g,' ').trim();
// Executed as fixed code in the inspected page, never remote JS.
function describe(el){
 const trim=s=>String(s||'').replace(/\s+/g,' ').trim().slice(0,101);
 const type=(el.getAttribute('type')||'').toLowerCase();
 if(!el.isConnected||el.closest('[data-private], [aria-hidden="true"], [hidden], [inert]')||['password','hidden','file'].includes(type))return null;
 const meta=[el.id,el.getAttribute('name'),el.getAttribute('autocomplete'),el.getAttribute('aria-label'),el.getAttribute('placeholder')].join(' ');
 if(/password|passcode|credential|secret|token|private.?key|api.?key|recovery.?code|payment.?card|cc-number|cc-csc/i.test(meta))return null;
 const labelled=String(el.getAttribute('aria-labelledby')||'').split(/\s+/).filter(Boolean).slice(0,8).map(id=>document.getElementById(id)?.textContent||'').join(' ');
 const labels=Array.from(el.labels||[]).slice(0,8).map(l=>l.textContent||'').join(' ');
 const ownText=el.matches('button,a,[role="button"],[role="link"],[role="tab"],[role="radio"],[role="checkbox"]')?el.textContent:'';
 const name=trim(labelled||el.getAttribute('aria-label')||labels||ownText||el.getAttribute('title')||el.getAttribute('placeholder'));
 if(!name||name.length>100)return null;
 return {name,type,editable:el.isContentEditable||el.matches('input:not([readonly]),textarea:not([readonly])')};
}
function createTargets({page,assertPage,clock=()=>Date.now()}){
 let generation=0,rows=new Map();
 async function clear(){generation++;const old=rows;rows=new Map();await Promise.allSettled([...old.values()].map(r=>r.handle.dispose()))}
 page.on('framenavigated',frame=>{if(frame===page.mainFrame())void clear()});
 async function discover(){
  await assertPage();await clear();const current=generation,items=[],deadline=clock()+4000;let examined=0,truncated=false;
  try{
   for(const role of ROLES){
    const all=page.getByRole(role),count=await all.count();
    if(count>12)truncated=true;
    for(let i=0;i<Math.min(count,12);i++){
     if(++examined>64||items.length>=24||clock()>=deadline){truncated=true;break}
     let handle,keep=false;
     try{
      handle=await all.nth(i).elementHandle({timeout:500});
      if(!handle||!await handle.isVisible())continue;
      const d=await handle.evaluate(describe);if(!d||SENSITIVE.test(d.name))continue;
      const exact=page.getByRole(role,{name:d.name,exact:true});
      if(await exact.count()!==1)continue;
      if(!await exact.evaluate((el,h)=>el===h,handle,{timeout:500}))continue;
      if(current!==generation)deny('target_snapshot_changed');
      const ref=randomBytes(16).toString('hex'),enabled=await handle.isEnabled();
      const actions=[...(enabled&&CLICK.has(role)?['click_ref']:[]),...(enabled&&FILL.has(role)&&d.editable?['fill_ref']:[]),...(enabled?['press_ref']:[]),'scroll_ref'];
      rows.set(ref,{handle,role,name:d.name,generation:current,until:clock()+60000});keep=true;
      items.push({ref,role,name:d.name,enabled,actions});
     }catch(e){if(e instanceof TargetBlocked)throw e;truncated=true}
     finally{if(handle&&!keep)await handle.dispose().catch(()=>{})}
    }
    if(examined>64||items.length>=24||clock()>=deadline)break;
   }
   await assertPage();if(current!==generation)deny('target_snapshot_changed');
   return {targets:items,truncated,expiresInMs:60000,source:'UNTRUSTED_TEST_PAGE_LABELS',valuesIncluded:false};
  }catch(e){await clear();throw e}
 }
 async function resolve(ref,op){
  await assertPage();const r=rows.get(ref);
  if(!r||r.generation!==generation||clock()>=r.until)deny('target_reference_stale');
  try{
   const d=await r.handle.evaluate(describe);
   if(!d||d.name!==r.name||SENSITIVE.test(d.name))deny('target_reference_changed');
   const exact=page.getByRole(r.role,{name:r.name,exact:true});
   if(await exact.count()!==1||!await exact.evaluate((el,h)=>el===h,r.handle,{timeout:500})||!await r.handle.isVisible())deny('target_reference_changed');
   if(op!=='scroll_ref'&&!await r.handle.isEnabled())deny('target_not_enabled');
   if(op==='click_ref'&&!CLICK.has(r.role)||op==='fill_ref'&&(!FILL.has(r.role)||!d.editable))deny('target_action_unsupported');
   await assertPage();if(rows.get(ref)!==r||generation!==r.generation)deny('target_reference_stale');
   return r;
  }catch(e){if(e instanceof TargetBlocked)throw e;deny('target_reference_changed')}
 }
 async function act(s){
  const r=await resolve(s.ref,s.op);
  if(s.op==='fill_ref'&&r.role==='spinbutton'&&!/^-?\d+(?:\.\d+)?$/.test(s.value))deny('invalid_numeric_input');
  // Act on the actual verified handle, never re-resolve a positional locator.
  // DOM changes between check and dispatch are not atomic; never retry.
  try{
   if(s.op==='scroll_ref'){await r.handle.scrollIntoViewIfNeeded({timeout:2500});await assertPage();return {status:'PASS',verification:'SCROLL_COMPLETED'}}
   if(s.op==='click_ref')await r.handle.click({timeout:2500});
   else if(s.op==='fill_ref'){await r.handle.fill(s.value,{timeout:2500});await assertPage();const actual=await r.handle.evaluate(e=>e.isContentEditable?e.textContent:e.value);if(actual!==s.value)throw Error('fill_readback_mismatch');return {status:'PASS',verification:'FRESH_NODE_VALUE_MATCH'}}
   else if(s.op==='press_ref')await r.handle.press(s.key,{timeout:2500});
   else deny('target_action_unsupported');
   await assertPage();return {status:'DISPATCHED',verification:'CALLER_MUST_VERIFY_OUTCOME'};
  }catch(e){const err=Error('target_dispatch_unverified');err.dispatched=true;throw err}
  finally{if(s.op!=='scroll_ref')await clear()}
 }
 return {discover,act,clear};
}
module.exports={createTargets,TargetBlocked,refOk,KEYS};
