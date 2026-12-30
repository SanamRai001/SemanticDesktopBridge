'use strict';
// Focused scoped acceptance. Only this script's owned loopback fixture may be modified.
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const path=require('node:path');
const {classifyInput,allowPageRequest}=require('./maple-owned-browser-task.cjs');
const {createOwnedFixture}=require('../packages/maple-gateway/src/scripts/maple-owned-browser-fixture.cjs');
const cli=path.join(__dirname,'maple-owned-browser-task.cjs');
let passed=0;
function check(condition,name){assert.ok(condition,name);passed++;console.log('PASS '+name);}
function call(args,expectedExit){
 const r=spawnSync(process.execPath,[cli,...args],{
  shell:false,windowsHide:true,encoding:'utf8',timeout:12000,maxBuffer:8192});
 check(!r.error&&!r.signal&&r.status===expectedExit,'expected process exit '+expectedExit+' for '+args.join(' '));
 const lines=r.stdout.trim().split(/\r?\n/);
 check(lines.length===1,'one compact receipt');
 return JSON.parse(lines[0]);
}
(async()=>{
 check(classifyInput([]).status==='BLOCKED','permission flag required');
 check(classifyInput(['--permit-owned-loopback-task','--case=normal','extra']).status==='BLOCKED',
  'extra argument denied');
 check(classifyInput(['--permit-owned-loopback-task','--case=external']).status==='BLOCKED',
  'unreviewed case denied');
 const fixtureInfo={origin:'http://127.0.0.1:12345',requestKey:'abc123'};
 check(allowPageRequest('http://127.0.0.1:12345/fixture?key=abc123','GET',fixtureInfo),
  'exact owned route admitted');
 check(allowPageRequest('http://127.0.0.1:12345/commit?key=abc123','POST',fixtureInfo),
  'exact owned POST admitted');
 check(!allowPageRequest('https://example.com/fixture?key=abc123','GET',fixtureInfo),
  'external origin denied');
 check(!allowPageRequest('http://127.0.0.1:12345/fixture?key=abc123&extra=1','GET',fixtureInfo),
  'unexpected query denied');
 check(!allowPageRequest('http://user:pw@127.0.0.1:12345/fixture?key=abc123','GET',fixtureInfo),
  'credential-bearing URL denied');
 check(!allowPageRequest('http://127.0.0.1:12345/commit?key=abc123','GET',fixtureInfo),
  'unapproved HTTP method denied');
 const missing=call([],2);
 check(missing.status==='BLOCKED'&&missing.execution==='NONE',
  'no authorization, no browser');
 const normal=call(['--permit-owned-loopback-task','--case=normal'],0);
 check(normal.status==='VERIFIED'&&normal.serverEffects===1&&normal.serverAttempts===1,
  'single real persisted fixture effect independently verified');
 check(normal.testExpectationMet&&normal.cleanupVerified&&normal.unexpectedRequests===0&&
   normal.requestBlocked===0&&!normal.generalActEnabled&&!normal.trustedGrant,
   'verified receipt scoped and cleaned');
 const renamed=call(['--permit-owned-loopback-task','--case=renamed'],0);
 check(renamed.status==='VERIFIED'&&renamed.serverEffects===1&&renamed.serverAttempts===1&&
   renamed.cleanupVerified&&renamed.testExpectationMet,
   'generic browser operations verified with different DOM control names');
 const duplicate=call(['--permit-owned-loopback-task','--case=ambiguous'],2);
 check(duplicate.status==='BLOCKED'&&duplicate.reason==='review_target_ambiguous'&&
   !duplicate.actionAttempted&&duplicate.serverEffects===0&&duplicate.serverAttempts===0&&
   duplicate.testExpectationMet&&duplicate.cleanupVerified,
   'ambiguous control blocked before write');
 const stale=call(['--permit-owned-loopback-task','--case=stale'],2);
 check(stale.status==='BLOCKED'&&stale.reason==='stale_or_ambiguous_page'&&
   !stale.actionAttempted&&stale.serverEffects===0&&stale.serverAttempts===0&&
   stale.testExpectationMet&&stale.cleanupVerified,
   'stale page blocked before write');
 // Independently test server-side idempotency: repeated POST never duplicates effect.
 const own=await createOwnedFixture();
 try {
  const headers={'content-type':'application/json'};
  const url=own.origin+'/commit?key='+own.requestKey;
  const body=JSON.stringify({item:'Coke',units:1});
  const one=await fetch(url,{method:'POST',headers,body});
  const two=await fetch(url,{method:'POST',headers,body});
  const state=await own.independentState();
  check(one.status===200&&two.status===409&&state.effects===1&&state.attempts===2,
    'server rejects duplicate submission with single persistent effect');
 }finally{await own.close();}
 console.log('RESULT PASS '+passed+' focused assertions; one owned submit and two negative UI cases');
})().catch(e=>{console.error('RESULT FAIL '+String(e.message).slice(0,130));process.exitCode=1;});
