'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const path=require('node:path');
const {invokeVisualFixture}=require('../lib/visual-fixture.cjs');
const script=path.resolve(__dirname,'../../../scripts/maple-owned-visual-fixture.cjs');
const server=path.resolve(__dirname,'../server.cjs');
test('visual screenshot refuses model parameters and runtime injection',()=>{
 for(const value of [null,[],{url:'https://example.com'},{window:'Firefox'},
   {approved:true},{path:'.env'},{selector:'*'},{format:'raw'}]){
  const r=invokeVisualFixture(value);
  assert.equal(r.isError,true);
  assert.equal(JSON.parse(r.content[0].text).status,'BLOCKED');
  assert.equal(r.content.length,1);
 }
});
test('visual screenshot rejects malformed transport output and failure',()=>{
 for(const value of ['not json','{}',JSON.stringify({content:[],isError:false})]){
  const result=invokeVisualFixture({},{
   run:()=>({status:0,stdout:value})
  });
  assert.equal(result.isError,true);
  assert.equal(result.content.length,1);
 }
 const failure=invokeVisualFixture({},{
   run:()=>({status:2,stdout:'{"error":"fail"}'})
 });
 assert.equal(failure.isError,true);
});
test('visual CLI has no screenshot without exact allowlisted flag',()=>{
 const r=spawnSync(process.execPath,[script],{
  shell:false,encoding:'utf8',windowsHide:true,timeout:4000,maxBuffer:4096
 });
 assert.equal(r.status,2);
 const receipt=JSON.parse(r.stdout.trim());
 assert.equal(receipt.status,'BLOCKED');
 assert.equal(receipt.execution,'NONE');
});
test('standalone screenshot returns bounded MCP image of owned fixture',()=>{
 const r=spawnSync(process.execPath,[script,'--permit-owned-visual-fixture'],{
  shell:false,encoding:'utf8',windowsHide:true,timeout:14000,maxBuffer:180000
 });
 assert.equal(r.status,0,r.stderr);
 const output=JSON.parse(r.stdout.trim());
 assert.equal(output.isError,false);
 assert.equal(output.content.length,2);
 const receipt=JSON.parse(output.content[0].text);
 assert.equal(receipt.status,'CAPTURED');
 assert.equal(receipt.serverEffects,0);
 assert.equal(receipt.cleanupVerified,true);
 assert.equal(receipt.blockedRequests,0);
 assert.equal(receipt.unexpectedPages,0);
 assert.equal(receipt.realWindow,false);
 const png=Buffer.from(output.content[1].data,'base64');
 assert.equal(output.content[1].mimeType,'image/png');
 assert.equal(png.readUInt32BE(16),480);
 assert.equal(png.readUInt32BE(20),300);
 assert.ok(png.length>100&&png.length<=90000);
});
test('standard MCP stdio client receives actual image content without Desktop Commander',()=>{
 const messages=[
  {jsonrpc:'2.0',id:1,method:'tools/list'},
  {jsonrpc:'2.0',id:2,method:'tools/call',
   params:{name:'maple_visual_fixture',arguments:{}}},
  {jsonrpc:'2.0',id:3,method:'tools/call',
   params:{name:'maple_visual_fixture',arguments:{url:'http://example.com'}}}
 ];
 const r=spawnSync(process.execPath,[server],{
  input:messages.map(m=>JSON.stringify(m)).join('\n')+'\n',
  shell:false,encoding:'utf8',windowsHide:true,timeout:16000,maxBuffer:230000
 });
 assert.equal(r.status,0,r.stderr);
 const replies=r.stdout.trim().split('\n').map(line=>JSON.parse(line));
 assert.deepEqual(replies.map(x=>x.id),[1,2,3]);
 assert.ok(replies[0].result.tools.some(x=>x.name==='maple_visual_fixture'&&
  x.annotations.readOnlyHint));
 const output=replies[1].result;
 assert.equal(output.isError,false);
 assert.equal(output.content[0].type,'text');
 assert.equal(output.content[1].type,'image');
 assert.equal(output.content[1].mimeType,'image/png');
 assert.ok(output.content[1].data.length>100);
 assert.equal(JSON.parse(output.content[0].text).status,'CAPTURED');
 assert.equal(replies[2].result.isError,true);
 assert.equal(replies[2].result.content.length,1);
 assert.equal(JSON.parse(replies[2].result.content[0].text).status,'BLOCKED');
});
