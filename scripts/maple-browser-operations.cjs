'use strict';
// Reusable Playwright operations for an explicitly owned page. Not a remote
// debugging interface, general code evaluator, cookie reader or approval issuer.
// The caller owns the session, navigation policy, per-task consent and independent
// server-side verification of consequential changes.
const ROLES=Object.freeze({
  fill:new Set(['textbox','spinbutton','searchbox','combobox']),
  click:new Set(['button','link','checkbox','radio','tab']),
  read:new Set(['status','alert','heading','button','link','textbox','spinbutton'])
});
class BrowserOperationError extends Error {
  constructor(code,dispatched=false){
    super(code);this.name='BrowserOperationError';
    this.code=code;this.dispatched=dispatched;
  }
}
function validName(name){
  return typeof name==='string'&&name.length>0&&name.length<=100&&
    !/[\u0000-\u001f\u007f]/.test(name);
}
function createBrowserOperations({page,assertPage}={}){
  if(!page||typeof page.getByRole!=='function'||typeof assertPage!=='function')
    throw new TypeError('owned_page_and_identity_assertion_required');
  async function exact(role,name,type){
    if(!ROLES[type]?.has(role)||!validName(name))
      throw new BrowserOperationError('invalid_role_or_name');
    await assertPage();
    const el=page.getByRole(role,{name,exact:true});
    const count=await el.count();
    if(count!==1)throw new BrowserOperationError(count===0?
      'control_not_found':'control_ambiguous');
    if(!(await el.isVisible())||!(await el.isEnabled()))
      throw new BrowserOperationError('control_not_interactable');
    await assertPage();
    return el;
  }
  async function fill({role,name,value}={}){
    if(!ROLES.fill.has(role)||!validName(name)||typeof value!=='string'||
       value.length>200||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value))
      throw new BrowserOperationError('invalid_fill_request');
    const el=await exact(role,name,'fill');
    const type=(await el.getAttribute('type')||'').toLowerCase();
    if(['password','hidden','file'].includes(type))
      throw new BrowserOperationError('sensitive_or_unsupported_input');
    if(role==='spinbutton'&&!/^-?\d+(?:\.\d+)?$/.test(value))
      throw new BrowserOperationError('invalid_numeric_input');
    let dispatched=false;
    try{
      await assertPage();
      dispatched=true;
      await el.fill(value,{timeout:2500});
      await assertPage();
      if(await el.inputValue()!==value)
        throw new BrowserOperationError('fill_readback_mismatch',true);
      return {status:'VERIFIED',operation:'fill',role,valueReturned:false,
        verification:'fresh_same_page_dom',effect:'INPUT_CHANGED'};
    }catch(e){
      if(e instanceof BrowserOperationError)throw e;
      throw new BrowserOperationError('fill_result_unknown',dispatched);
    }
  }
  async function click({role,name}={}){
    const el=await exact(role,name,'click');
    let dispatched=false;
    try{
      await assertPage();
      dispatched=true;
      await el.click({timeout:2500});
      await assertPage();
      return {status:'DISPATCHED',operation:'click',role,
        effect:'POSSIBLE',verification:'CALLER_MUST_VERIFY_OUTCOME'};
    }catch(e){
      if(e instanceof BrowserOperationError)throw e;
      throw new BrowserOperationError('click_result_unknown',dispatched);
    }
  }
  async function expectText({role,text}={}){
    if(!ROLES.read.has(role)||typeof text!=='string'||text.length>120)
      throw new BrowserOperationError('invalid_readback_request');
    await assertPage();
    const el=page.getByRole(role);
    const count=await el.count();
    if(count!==1)throw new BrowserOperationError(count===0?
      'readback_not_found':'readback_ambiguous');
    const actual=(await el.textContent()||'').trim();
    await assertPage();
    if(actual!==text)throw new BrowserOperationError('readback_mismatch');
    return {status:'VERIFIED',operation:'expectText',role,
      valueReturned:false,verification:'fresh_same_page_dom'};
  }
  async function inspectControls({limit=30}={}){
    if(!Number.isInteger(limit)||limit<1||limit>50)
      throw new BrowserOperationError('invalid_inspection_limit');
    await assertPage();
    // Counts only: no element text, input values, URLs, secrets or arbitrary JS.
    const counts={};
    for(const role of ['button','link','textbox','spinbutton','checkbox','radio','tab',
      'heading','navigation','main','form','list','listitem']){
      const n=await page.getByRole(role).count();
      counts[role]=Math.min(n,limit);
    }
    await assertPage();
    return {status:'READONLY_OK',operation:'inspectControls',
      coverage:'role_counts_only',counts,truncated:Object.values(counts).some(n=>n>=limit),
      inputValuesRead:false,pageTextRead:false};
  }
  return Object.freeze({fill,click,expectText,inspectControls});
}
module.exports={createBrowserOperations,BrowserOperationError};
