'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const os=require('node:os'),fs=require('node:fs'),path=require('node:path');
const {createDurableJobCommand}=require('./durable-job-command.cjs');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const spec=code=>({action:'start',program:process.execPath,args:['-e',code],cwd:os.tmpdir(),timeoutMs:10000});
async function ending(manager,id,expected='SUCCEEDED'){
 for(let i=0;i<100;i++){const r=await manager.handle({action:'status',jobId:id});if(['SUCCEEDED','FAILED','CANCELLED','TIMED_OUT','UNKNOWN'].includes(r.status)){assert.equal(r.status,expected,JSON.stringify(r));return r}await sleep(100)}
 throw Error('worker_timeout');
}
test('detached worker retains result after a new gateway instance and a replayed start', {timeout:18000},async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'maple-durable-'));
 try{
  let approves=0;
  const manager=createDurableJobCommand({root,approve:async()=>{approves++;return {status:'APPROVED'}}});
  const input={...spec("console.log('BEGIN');setTimeout(()=>console.log('END'),1200)"),requestKey:'a'.repeat(32)};
  const run=await manager.handle(input);assert.match(run.jobId,/^[0-9a-f]{64}$/);
  await manager.shutdown();
  const restarted=createDurableJobCommand({root,approve:async()=>{approves++;return {status:'APPROVED'}}});
  const replay=await restarted.handle(input);assert.equal(replay.jobId,run.jobId);
  assert.equal(approves,1,'replay should not request a new approval');
  const status=await ending(restarted,run.jobId);
  assert.equal(status.exitCode,0);
  const out=await restarted.handle({action:'output',jobId:run.jobId,stream:'stdout',offset:0,length:200});
  assert.equal(out.text,'BEGIN\nEND\n');
  assert.equal((await restarted.handle({action:'cancel',jobId:run.jobId})).status,'SUCCEEDED');
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});
test('cancel request reaches detached worker after gateway replacement',{timeout:12000},async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'maple-durable-'));
 try{
  const one=createDurableJobCommand({root,approve:async()=>({status:'APPROVED'})});
  const a=await one.handle(spec("console.log('READY');setInterval(()=>{},1000)"));
  await one.shutdown();
  const two=createDurableJobCommand({root,approve:async()=>({status:'APPROVED'})});
  const req=await two.handle({action:'cancel',jobId:a.jobId});assert.equal(req.status,'STOPPING');
  const state=await ending(two,a.jobId,'CANCELLED');assert.ok(['TREE_STOP_REQUESTED','TREE_STOP_VERIFIED'].includes(state.cleanup));
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});
test('cannot start concurrent job; unknown ID and out-of-bounds output fail closed',{timeout:12000},async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'maple-durable-'));
 try{
  const m=createDurableJobCommand({root,approve:async()=>({status:'APPROVED'})});
  const a=await m.handle(spec('setTimeout(()=>{},2000)'));
  assert.equal((await m.handle(spec('console.log(1)'))).reason,'job_busy');
  assert.equal((await m.handle({action:'output',jobId:'f'.repeat(64),stream:'stdout',offset:0,length:10})).reason,'unknown_job');
  assert.equal((await m.handle({action:'output',jobId:a.jobId,stream:'stdout',offset:65537,length:10})).reason,'offset_out_of_bounds');
  assert.equal((await m.handle({action:'output',jobId:a.jobId,stream:'stdout',offset:2147483648,length:10})).reason,'invalid_job_request');
  await ending(m,a.jobId);
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});
test('same request key cannot be repurposed for another command',{timeout:12000},async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'maple-durable-'));
 try{
  const m=createDurableJobCommand({root,approve:async()=>({status:'APPROVED'})});
  const a={...spec("console.log('ORIGINAL')"),requestKey:'b'.repeat(32)};
  const id=(await m.handle(a)).jobId;
  assert.equal((await m.handle({...a,args:['-e',"console.log('ALTERED')"]})).reason,'request_key_conflict');
  await ending(m,id);
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});
test('nonzero process outcome is retained with stdout',{timeout:12000},async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'maple-durable-'));
 try{
  const m=createDurableJobCommand({root,approve:async()=>({status:'APPROVED'})});
  const a=await m.handle(spec("console.log('FAILURE_MARKER');process.exit(7)"));
  const s=await ending(m,a.jobId,'FAILED');assert.equal(s.exitCode,7);
  const out=await m.handle({action:'output',jobId:a.jobId,stream:'stdout',offset:0,length:100});
  assert.equal(out.text,'FAILURE_MARKER\n');
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});
test('deadline is enforced by detached worker, not by MCP request',{timeout:12000},async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'maple-durable-'));
 try{
  const m=createDurableJobCommand({root,approve:async()=>({status:'APPROVED'})});
  const a=await m.handle({...spec('setInterval(()=>{},1000)'),timeoutMs:1000});
  await m.shutdown();
  const recovered=createDurableJobCommand({root,approve:async()=>({status:'APPROVED'})});
  const state=await ending(recovered,a.jobId,'TIMED_OUT');
  assert.equal(state.reason,'deadline_exceeded');
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});
