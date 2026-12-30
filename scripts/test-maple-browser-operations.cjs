'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createBrowserOperations,BrowserOperationError}=require('../packages/maple-gateway/src/scripts/maple-browser-operations.cjs');
function harness({count=1,type='text',visible=true,enabled=true,initial='',readback}={}){
 let value=initial,clicks=0,reads=0,checks=0;
 const locator={
  count:async()=>count,isVisible:async()=>visible,isEnabled:async()=>enabled,
  getAttribute:async()=>type,inputValue:async()=>readback??value,
  fill:async next=>{value=next;},click:async()=>{clicks++;},
  textContent:async()=>value
 };
 const page={getByRole:()=>{reads++;return locator}};
 const assertPage=async()=>{checks++};
 return {ops:createBrowserOperations({page,assertPage}),get:()=>({value,clicks,reads,checks})};
}
test('rejects unowned pages and unsafe input without dispatch',async()=>{
 assert.throws(()=>createBrowserOperations({page:null,assertPage:()=>{}}),TypeError);
 const h=harness();
 for(const value of [null,{},'a'.repeat(201),'hello\u0001world']){
  await assert.rejects(()=>h.ops.fill({role:'textbox',name:'Item',value}),
   e=>e instanceof BrowserOperationError&&e.code==='invalid_fill_request');
 }
 await assert.rejects(()=>h.ops.click({role:'invalid',name:'Test'}),
  e=>e.code==='invalid_role_or_name');
 assert.equal(h.get().clicks,0);
 assert.equal(h.get().reads,0);
});
test('password targets never receive text',async()=>{
 const h=harness({type:'password'});
 await assert.rejects(()=>h.ops.fill({role:'textbox',name:'Password',value:'secret'}),
  e=>e.code==='sensitive_or_unsupported_input');
 assert.equal(h.get().value,'');
});
test('duplicate controls and non-interactable targets fail before action',async()=>{
 for(const opts of [{count:2},{count:0},{visible:false},{enabled:false}]){
  const h=harness(opts);
  await assert.rejects(()=>h.ops.click({role:'button',name:'Review'}),
   e=>['control_not_found','control_ambiguous','control_not_interactable'].includes(e.code));
  assert.equal(h.get().clicks,0);
 }
});
test('valid fill is observed but input value does not enter receipt',async()=>{
 const h=harness();
 const r=await h.ops.fill({role:'textbox',name:'Item',value:'private input'});
 assert.equal(r.status,'VERIFIED');
 assert.equal(r.valueReturned,false);
 assert.equal(h.get().value,'private input');
 assert.ok(!JSON.stringify(r).includes('private input'));
 assert.ok(h.get().checks>=3);
});
test('wrong readback is not marked verified',async()=>{
 const h=harness({readback:'incorrect'});
 await assert.rejects(()=>h.ops.fill({role:'textbox',name:'Item',value:'expected'}),
  e=>e.code==='fill_readback_mismatch'&&e.dispatched===true);
});
test('click receipt never claims independent server-side completion',async()=>{
 const h=harness();
 const result=await h.ops.click({role:'button',name:'Confirm'});
 assert.equal(result.status,'DISPATCHED');
 assert.equal(result.effect,'POSSIBLE');
 assert.equal(result.verification,'CALLER_MUST_VERIFY_OUTCOME');
 assert.equal(h.get().clicks,1);
});
test('generic page inspection returns counts only, never form values',async()=>{
 const h=harness({initial:'DO_NOT_LEAK'});
 const r=await h.ops.inspectControls();
 assert.equal(r.status,'READONLY_OK');
 assert.equal(r.pageTextRead,false);
 assert.equal(r.inputValuesRead,false);
 assert.ok(!JSON.stringify(r).includes('DO_NOT_LEAK'));
 assert.equal(Object.keys(r.counts).length,13);
 assert.ok(Number.isInteger(r.counts.heading));
 assert.ok(Number.isInteger(r.counts.main));
});
