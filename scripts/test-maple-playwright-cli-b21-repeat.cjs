'use strict';
// B2.1: serial, independently fresh owned-localhost CLI sessions only.
// No arbitrary URLs, shell commands, real sites, personal profiles or global cleanup.
const path=require('node:path');
const fs=require('node:fs');
const {spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
const test=path.join(__dirname,'test-maple-playwright-cli-owned.cjs');
const cli=path.join(root,'tools/browser/node_modules/playwright/cli.js');
const artifacts=path.join(root,'artifacts');
const args=process.argv.slice(2);
const count=args.includes('--runs=5')?5:args.includes('--runs=2')?2:0;
if(args.length!==2||args[0]!=='--permit-owned-loopback-cli'||
  !(args[1]==='--runs=5'||args[1]==='--runs=2')){
 console.log(JSON.stringify({suite:'maple-b21-independent-sessions',status:'BLOCKED',
  reason:'exact_owned_fixture_and_run_count_required',sessions:0}));
 process.exitCode=1;
}else{
 const results=[],seen=new Set();
 const initialLeftovers=fs.existsSync(artifacts)?
  fs.readdirSync(artifacts).filter(n=>/^maple-b2-/.test(n)):[];
 let failure=null;
 if(initialLeftovers.length)failure='preexisting_b2_artifacts_stop';
 for(let i=0;i<count&&!failure;i++){
  const start=Date.now();
  const run=spawnSync(process.execPath,[test,'--permit-owned-loopback-cli'],{
   cwd:root,windowsHide:true,shell:false,encoding:'utf8',
   timeout:75000,maxBuffer:64000,env:{...process.env,GIT_OPTIONAL_LOCKS:'0'}
  });
  let receipt=null;
  try{receipt=JSON.parse(run.stdout.trim().split(/\r?\n/).at(-1));}catch{}
  const parsed=receipt&&receipt.suite==='maple-playwright-cli-owned';
  const isNewSession=!!parsed&&!seen.has(receipt.session);
  const okay=run.status===0&&!run.error&&!run.signal&&parsed&&
   receipt.status==='PASSED'&&receipt.failed===0&&receipt.passed===28&&
   receipt.posts===1&&receipt.requests===3&&receipt.artifactCleanupVerified===true&&
   receipt.fixedLocalOriginOnly===true&&receipt.personalBrowserUsed===false&&
   receipt.installedPackages===0&&receipt.globalSessionActions===0&&
   isNewSession;
  if(parsed)seen.add(receipt.session);
  let inventoryOkay=false;
  const audit=spawnSync(process.execPath,[cli,'cli','list','--json'],{
   cwd:root,windowsHide:true,shell:false,encoding:'utf8',
   timeout:10000,maxBuffer:16000
  });
  try{const x=JSON.parse(audit.stdout);inventoryOkay=audit.status===0&&
      Array.isArray(x.browsers)&&x.browsers.length===0;}catch{}
  const leftover=fs.existsSync(artifacts)?
   fs.readdirSync(artifacts).some(n=>/^maple-b2-/.test(n)):true;
  const verified=!!okay&&inventoryOkay&&!leftover;
  const item={trial:i+1,verified,checks:parsed?receipt.passed:null,
   postcondition:parsed?receipt.posts:null,sessionUnique:isNewSession,
   inventoryEmpty:inventoryOkay,ownedArtifactsAbsent:!leftover,
   elapsedMs:Date.now()-start};
  results.push(item);
  console.log(JSON.stringify({progress:'b21_trial_complete',...item}));
  if(!verified)failure=run.error?'child_timed_out_or_failed':
   !parsed?'missing_receipt':!okay?'acceptance_failed':
   !inventoryOkay?'session_inventory_not_empty':'owned_artifacts_leaked';
 }
 const durations=results.map(x=>x.elapsedMs).sort((a,b)=>a-b);
 const percentile=(p)=>durations.length?durations[Math.ceil(durations.length*p)-1]:null;
 console.log(JSON.stringify({suite:'maple-b21-independent-sessions',
  status:failure?'FAILED':'PASSED',failure,requested:count,completed:results.length,
  verified:results.filter(x=>x.verified).length,
  totalChecks:results.reduce((s,x)=>s+(x.checks||0),0),
  p50ElapsedMs:percentile(0.5),p95ElapsedMs:percentile(0.95),
  distinctSessionCount:seen.size,serial:true,
  fullHostIsolationProven:false,otherProcessesAudited:false,
  furtherBrowserActionsAllowed:false}));
 if(failure)process.exitCode=1;
}