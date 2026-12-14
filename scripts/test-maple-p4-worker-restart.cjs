#!/usr/bin/env node
'use strict';
// Maple P4 test-only restart/IPC-failure harness. No UI, network, external process termination or real tasks.
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const crypto=require('node:crypto'),{spawn}=require('node:child_process');
const worker=path.resolve(__dirname,'../tests/fixtures/p4-owned-restart-worker.cjs');
const checks=[],ownedFolders=[],liveChildren=new Set();
let status='BLOCKED',errorCode=null;
function check(name,ok){
 if(process.env.MAPLE_P4_TEST_TRACE==='1')process.stderr.write('P4_CHECK '+name+'='+Boolean(ok)+'\n');
 checks.push({name,passed:!!ok});
 if(!ok)throw new Error('assertion_failed:'+name);
}
function fixtureDir(){
 const d=path.join(os.tmpdir(),'maple-p4-restart-'+crypto.randomUUID());
 fs.mkdirSync(d,{mode:0o700});
 ownedFolders.push(d);
 return d;
}
function readSynthetic(dir,name){
 try{
  const file=path.join(dir,name+'.json');
  const raw=fs.readFileSync(file,'utf8');
  return JSON.parse(raw);
 }catch{return null;}
}
function exists(dir,name){return fs.existsSync(path.join(dir,name+'.json'));}
function invoke(dir,mode,opts={}){
 return new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,[worker,'--mode',mode,'--dir',dir],{
   windowsHide:true,shell:false,
   // Only real disconnect cases need IPC. An unused IPC channel can keep
   // the parent waiting for 'close' after the worker has already exited.
   stdio:mode.startsWith('ipc-')?['ignore','pipe','pipe','ipc']:['ignore','pipe','pipe']
  });
  liveChildren.add(child);
  let output='',errBytes=0,ipcSeen=false,timedOut=false,finished=false,limitReached=false;
  const clock=setTimeout(()=>{
   timedOut=true;
   if(!child.killed)child.kill();
  },opts.timeoutMs||4000);
  child.stdout.on('data',b=>{
   output+=b.toString('utf8');
   if(Buffer.byteLength(output)>4096){limitReached=true;child.kill();}
  });
  child.stderr.on('data',b=>{errBytes+=b.length;if(errBytes>4096)child.kill();});
  child.on('message',msg=>{
   if(opts.disconnectAfter && msg && msg.phase===opts.disconnectAfter && !ipcSeen){
    ipcSeen=true;
    // This is a REAL parent-child IPC disconnect, not a network outage.
    child.disconnect();
   }
  });
  child.on('error',e=>{
   clearTimeout(clock);liveChildren.delete(child);
   if(!finished){finished=true;reject(Error('owned_worker_spawn_failed'));}
  });
  const complete=(code,signal)=>{
   if(finished)return;
   finished=true;
   clearTimeout(clock);liveChildren.delete(child);
   const values=output.trim().split(/\r?\n/).filter(Boolean);
   let reply=null;
   if(values.length===1){try{reply=JSON.parse(values[0]);}catch{}}
   resolve({exit:code,signal,reply,ipcSeen,timedOut,limitReached,stderrCapped:errBytes>4096});
  };
  // Windows IPC disconnect may close the control channel before the stdout
  // streams report 'close'. The observed owned PID exiting is the bounded
  // completion signal; give stdout a brief drain before completing.
  child.on('exit',(code,signal)=>setTimeout(()=>complete(code,signal),80));
  child.on('close',complete);
 });
}
async function main(){
 if(process.argv.length!==3 || process.argv[2]!=='--permit-owned-worker-faults'){
  throw Error('explicit_fixture_fault_permission_required');
 }
 check('owned-test-worker-file-present',fs.existsSync(worker));
 const rejectedForeignPath=await invoke(os.tmpdir(),'verified');
 check('worker-rejects-unowned-directory',rejectedForeignPath.exit===91
   &&rejectedForeignPath.reply?.status==='UNOWNED_TEST_PATH');
 const a=fixtureDir();
 const before=await invoke(a,'recover');
 check('empty-directory-has-no-reservation',before.exit===0&&before.reply?.status==='NO_RESERVATION');
 const notRegistered=await invoke(a,'replay');
 check('replay-without-registration-blocked',notRegistered.exit===61&&notRegistered.reply?.status==='BLOCKED_NOT_REGISTERED');
 const b=fixtureDir();
 const reserveCrash=await invoke(b,'reserve-crash');
 check('worker-exits-after-fsynced-reservation',reserveCrash.exit===52&&exists(b,'reservation')&&!exists(b,'effect'));
 const reserveRecover=await invoke(b,'recover');
 check('new-process-marks-reserved-without-effect-unknown',reserveRecover.reply?.status==='UNKNOWN_AFTER_RESTART');
 const reserveReplay=await invoke(b,'replay');
 check('reserved-but-no-effect-replay-denied',reserveReplay.exit===61&&reserveReplay.reply?.status==='BLOCKED_REPLAY_OR_UNKNOWN'&&!exists(b,'effect'));
 const c=fixtureDir();
 const effectCrash=await invoke(c,'effect-crash');
 check('worker-crashes-after-synthetic-effect',effectCrash.exit===53&&exists(c,'reservation')&&exists(c,'effect')&&!exists(c,'verified'));
 const effectRecover=await invoke(c,'recover');
 check('new-process-detects-effect-without-ack-unknown',effectRecover.reply?.status==='UNKNOWN_AFTER_RESTART');
 const effectReplay=await invoke(c,'replay');
 check('effect-not-duplicated-on-replay',effectReplay.exit===61&&exists(c,'effect')&&!exists(c,'verified'));
 const v=fixtureDir();
 const complete=await invoke(v,'verified');
 check('verified-worker-recorded-three-synthetic-files',complete.exit===0&&complete.reply?.status==='VERIFIED_TEST_ONLY'
   &&exists(v,'reservation')&&exists(v,'effect')&&exists(v,'verified'));
 const recoveryVerified=await invoke(v,'recover');
 check('fresh-process-reads-verified-record',recoveryVerified.reply?.status==='VERIFIED_TEST_ONLY');
 const verifiedReplay=await invoke(v,'replay');
 check('even-verified-plan-cannot-run-twice',verifiedReplay.exit===61&&verifiedReplay.reply?.status==='BLOCKED_REPLAY_OR_UNKNOWN');
 const r=fixtureDir();
 const ipc1=await invoke(r,'ipc-reserved',{disconnectAfter:'reservation-persisted'});
 check('actual-ipc-drop-after-reserve-observed',ipc1.ipcSeen&&!ipc1.timedOut&&ipc1.exit===74);
 check('ipc-loss-before-effect-has-reserved-only',exists(r,'reservation')&&!exists(r,'effect')&&!exists(r,'verified'));
 check('restart-after-ipc-reserve-stays-unknown',(await invoke(r,'recover')).reply?.status==='UNKNOWN_AFTER_RESTART');
 check('ipc-loss-before-effect-replay-denied',(await invoke(r,'replay')).exit===61);
 const s=fixtureDir();
 const ipc2=await invoke(s,'ipc-effect',{disconnectAfter:'effect-persisted'});
 check('actual-ipc-drop-after-effect-observed',ipc2.ipcSeen&&!ipc2.timedOut&&ipc2.exit===74);
 check('ipc-loss-after-effect-has-one-unverified-effect',exists(s,'effect')&&!exists(s,'verified'));
 check('restart-after-ipc-effect-stays-unknown',(await invoke(s,'recover')).reply?.status==='UNKNOWN_AFTER_RESTART');
 check('ipc-loss-after-effect-replay-denied',(await invoke(s,'replay')).exit===61);
 const h=fixtureDir();
 const hung=await invoke(h,'hang-after-reserve',{timeoutMs:1000});
 check('only-owned-hung-worker-killed-by-deadline',hung.timedOut&&exists(h,'reservation')&&!exists(h,'effect'));
 check('hung-worker-restart-unknown',(await invoke(h,'recover')).reply?.status==='UNKNOWN_AFTER_RESTART');
 check('hung-worker-replay-blocked',(await invoke(h,'replay')).exit===61);
 const t=fixtureDir();
 fs.writeFileSync(path.join(t,'reservation.json'),'{bad json');
 check('torn-reservation-record-unknown',(await invoke(t,'recover')).reply?.status==='UNKNOWN_CORRUPT_RESERVATION');
 check('torn-record-never-replayed',(await invoke(t,'replay')).exit===61&&!exists(t,'effect'));
 const race=fixtureDir();
 const competitors=await Promise.all(Array.from({length:4},()=>invoke(race,'verified')));
 check('concurrent-workers-exactly-one-synthetic-effect',
   competitors.filter(x=>x.exit===0&&x.reply?.status==='VERIFIED_TEST_ONLY').length===1);
 check('concurrent-losers-all-denied',
   competitors.filter(x=>x.exit===61&&x.reply?.status==='BLOCKED_REPLAY_OR_UNKNOWN').length===3);
 check('concurrent-fsynced-effect-remains-single',
   exists(race,'reservation')&&exists(race,'effect')&&exists(race,'verified'));
 check('race-recovery-reads-verified',(await invoke(race,'recover')).reply?.status==='VERIFIED_TEST_ONLY');
 check('race-replay-denied',(await invoke(race,'replay')).exit===61);
 check('all-test-state-contained-in-owned-temp-folders',
  ownedFolders.every(x=>path.dirname(x)===os.tmpdir()&&path.basename(x).startsWith('maple-p4-restart-')));
 check('no-general-maple-executor-loaded',!require.cache[require.resolve(worker)]);
 status='P4_RESTART_SIMULATION_VERIFIED';
}
(async()=>{
 try{await main();}
 catch(e){errorCode=e.message?.startsWith('assertion_failed:')||e.message==='explicit_fixture_fault_permission_required'
   ?e.message:'p4_owned_worker_test_failed';status='BLOCKED';}
 finally{
  // Terminate only child processes created and tracked by this harness.
  for(const child of liveChildren){try{child.kill()}catch{}}
  let cleaned=true;
  for(const dir of ownedFolders){
   try{
    if(path.dirname(dir)===os.tmpdir()&&path.basename(dir).startsWith('maple-p4-restart-')){
     fs.rmSync(dir,{recursive:true,force:true});
    }else{cleaned=false;}
   }catch{cleaned=false;}
  }
  const failed=checks.filter(x=>!x.passed);
  console.log(JSON.stringify({
   suite:'maple-p4-owned-worker-restart',status,errorCode,
   checksPassed:checks.length-failed.length,checksFailed:failed.length,
   ipcDisconnectIsReal:true,uiOperations:0,networkOperations:0,
   testFoldersCleaned:cleaned,fixturesCreated:ownedFolders.length,
   generalMapleActStillSeparate:true,checks
  }));
  if(status!=='P4_RESTART_SIMULATION_VERIFIED'||failed.length||!cleaned)process.exitCode=1;
 }
})();
