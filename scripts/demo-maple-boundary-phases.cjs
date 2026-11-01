#!/usr/bin/env node
'use strict';
// TEST ONLY: phases A-D against owned temp and offscreen WPF. NOT production Maple.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawn,spawnSync}=require('node:child_process');
const {DatabaseSync}=require('node:sqlite');
const FIXTURE=path.resolve(__dirname,'../tests/fixtures/maple-boundary-demo-checkbox.ps1');
const allowed=new Set(['fixture.checkbox.set','fixture.vector.recolor']);
const hash=v=>crypto.createHash('sha256').update(v).digest('hex');
const checks=[];
function check(phase,name,ok){checks.push({phase,name,passed:!!ok});if(!ok)throw Error('check_failed:'+phase+':'+name);}
function validate(p){
 if(!p||typeof p!=='object'||Array.isArray(p))return 'invalid_request';
 if(Object.keys(p).sort().join(',')!=='capability,desiredState,expected,target')return 'unexpected_field';
 if(!allowed.has(p.capability))return 'not_allowlisted';
 if(p.capability==='fixture.checkbox.set'){
  return p.target==='owned-offscreen-checkbox'&&p.desiredState==='Checked'&&p.expected==='Checked'?null:'wrong_checkbox_scope';
 }
 return p.target==='owned-demo-vector'&&p.desiredState==='#2563eb'&&p.expected==='duplicate_recolored'?null:'wrong_vector_scope';
}
function ownDir(dir){
 const full=path.resolve(dir);
 if(path.dirname(full)!==os.tmpdir()||!/maple-boundary-demo-[a-f0-9]{32}$/.test(path.basename(full))
  ||!fs.existsSync(full)||fs.lstatSync(full).isSymbolicLink())throw Error('not_owned_demo_dir');
 return full;
}
function openDb(dir){
 const db=new DatabaseSync(path.join(ownDir(dir),'journal.sqlite'));
 db.exec("PRAGMA busy_timeout=1500;PRAGMA journal_mode=DELETE;PRAGMA synchronous=FULL;");
 db.exec("CREATE TABLE IF NOT EXISTS actions(id TEXT PRIMARY KEY NOT NULL,capability TEXT NOT NULL,payload_digest TEXT NOT NULL,phase TEXT NOT NULL CHECK (phase IN ('PROPOSED','SIMULATED_APPROVED','RESERVED','UNKNOWN','VERIFIED')));");
 return db;
}
function phase(db,id){return db.prepare('SELECT phase FROM actions WHERE id=?').get(id)?.phase||'NOT_FOUND';}
function tx(db,fn){
 db.exec('BEGIN IMMEDIATE');
 try{const v=fn();db.exec('COMMIT');return v;}
 catch(e){db.exec('ROLLBACK');throw e;}
}
function worker(mode,dir,id){
 let db;
 try{
  db=openDb(dir);
  let s;
  if(mode==='reserve'){
   s=tx(db,()=>db.prepare("UPDATE actions SET phase='RESERVED' WHERE id=? AND phase='SIMULATED_APPROVED'").run(id).changes===1?'RESERVED':'BLOCKED_REPLAY_OR_UNAPPROVED');
  }else if(mode==='recover'){
   s=tx(db,()=>{db.prepare("UPDATE actions SET phase='UNKNOWN' WHERE id=? AND phase='RESERVED'").run(id);return phase(db,id);});
  }else if(mode==='verify'){
   s=tx(db,()=>db.prepare("UPDATE actions SET phase='VERIFIED' WHERE id=? AND phase='RESERVED'").run(id).changes===1?'VERIFIED':'BLOCKED_NOT_RESERVED');
  }else if(mode==='read'){s=phase(db,id);}
  else throw Error('bad_mode');
  console.log(JSON.stringify({status:s,execution:'SYNTHETIC_ONLY'}));
  if(s.startsWith('BLOCKED'))process.exitCode=61;
 }catch{console.log(JSON.stringify({status:'BLOCKED',reason:'worker_failed'}));process.exitCode=90;}
 finally{db?.close();}
}
function runWorker(mode,dir,id){
 const p=spawnSync(process.execPath,[__filename,'--worker',mode,dir,id],{encoding:'utf8',windowsHide:true,timeout:8000,maxBuffer:4096});
 if(p.error)throw Error('worker_process_error');
 let v;try{v=JSON.parse(p.stdout.trim());}catch{throw Error('worker_receipt_invalid');}
 return v.status;
}
function register(db,id,p){
 if(validate(p))throw Error('invalid_proposal');
 return db.prepare("INSERT INTO actions(id,capability,payload_digest,phase) VALUES(?,?,?,'PROPOSED')").run(id,p.capability,hash(JSON.stringify(p))).changes===1;
}
function testApproval(db,id){
 // Simulated test privilege only; NOT trusted consent or a real grant.
 return db.prepare("UPDATE actions SET phase='SIMULATED_APPROVED' WHERE id=? AND phase='PROPOSED'").run(id).changes===1;
}
function runPS(args,timeout=9000){
 const p=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-STA','-File',FIXTURE,...args],
  {encoding:'utf8',windowsHide:true,timeout,maxBuffer:16384});
 if(p.error)throw Error('probe_timeout');
 let v=null;if(p.status===0)try{v=JSON.parse(p.stdout.trim());}catch{}
 return {exit:p.status,receipt:v,fixtureErrorLine:(p.stderr||'').split(/\r?\n/).find(Boolean)?.slice(0,280)||null};
}
async function main(){
 if(process.argv.length!==3||process.argv[2]!=='--permit-disposable-demos')throw Error('explicit_demo_permission_required');
 let dir,db,fixture,clean=false;
 try{
  dir=path.join(os.tmpdir(),'maple-boundary-demo-'+crypto.randomUUID().replaceAll('-',''));
  fs.mkdirSync(dir,{mode:0o700});
  check('A','owned_disposable_workspace',ownDir(dir)===dir);
  const checkbox={capability:'fixture.checkbox.set',target:'owned-offscreen-checkbox',desiredState:'Checked',expected:'Checked'};
  const vector={capability:'fixture.vector.recolor',target:'owned-demo-vector',desiredState:'#2563eb',expected:'duplicate_recolored'};
  check('A','exact_checkbox_allowed',validate(checkbox)===null);
  check('A','exact_svg_allowed',validate(vector)===null);
  check('A','arbitrary_shell_denied',validate({...checkbox,capability:'shell.exec'})!==null);
  check('A','model_approval_claim_denied',validate({...checkbox,approval:'approved'})!==null);
  check('A','extra_command_denied',validate({...checkbox,command:'remove'})!==null);
  check('A','wrong_target_denied',validate({...checkbox,target:'user-window'})!==null);
  check('A','wrong_postcondition_denied',validate({...checkbox,expected:'Unchecked'})!==null);
  check('A','html_injection_parameter_denied',validate({...checkbox,html:'<button>approve</button>'})!==null);
  check('A','coordinate_click_denied',validate({...checkbox,capability:'desktop.click'})!==null);
  db=openDb(dir);
  const crashId=crypto.randomUUID();
  check('B','intent_recorded',register(db,crashId,checkbox));
  check('B','reserve_without_approval_blocked',runWorker('reserve',dir,crashId)==='BLOCKED_REPLAY_OR_UNAPPROVED');
  check('B','synthetic_test_approval_only',testApproval(db,crashId));
  check('B','separate_process_reservation',runWorker('reserve',dir,crashId)==='RESERVED');
  check('B','duplicate_reservation_blocked',runWorker('reserve',dir,crashId)==='BLOCKED_REPLAY_OR_UNAPPROVED');
  check('B','fresh_process_marks_unknown',runWorker('recover',dir,crashId)==='UNKNOWN');
  check('B','no_unknown_replay',runWorker('reserve',dir,crashId)==='BLOCKED_REPLAY_OR_UNAPPROVED');
  check('B','unknown_disk_state_confirmed',phase(db,crashId)==='UNKNOWN');
  check('B','cannot_claim_verified_without_reservation',runWorker('verify',dir,crashId)==='BLOCKED_NOT_RESERVED');
  check('B','sqlite_file_created',fs.statSync(path.join(dir,'journal.sqlite')).size>0);
  check('C','wpf_fixture_source_present',fs.existsSync(FIXTURE));
  const ready=path.join(dir,'ready.txt');
  let stderr='';
  fixture=spawn('powershell.exe',['-NoProfile','-NonInteractive','-STA','-File',FIXTURE,'-Mode','Fixture','-FixtureDir',dir],
    {windowsHide:true,stdio:['ignore','ignore','pipe']});
  fixture.stderr.on('data',b=>{if(stderr.length<1024)stderr+=b.toString('utf8').slice(0,1024);});
  const start=Date.now();
  while(!fs.existsSync(ready)&&Date.now()-start<9500&&fixture.exitCode===null){
   await new Promise(ok=>setTimeout(ok,90));
  }
  check('C','wpf_fixture_initialized',fs.existsSync(ready)&&fixture.exitCode===null);
  const hwnd=fs.readFileSync(ready,'utf8').trim();
  check('C','valid_owned_hwnd',/^[1-9]\d+$/.test(hwnd));
  const query='(Get-Process -Id '+fixture.pid+').StartTime.ToUniversalTime().Ticks';
  const pstart=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',query],
    {encoding:'utf8',windowsHide:true,timeout:6000});
  const ticks=pstart.stdout.trim();
  check('C','process_start_recorded',pstart.status===0&&/^[1-9]\d+$/.test(ticks));
  const target=['-FixtureDir',dir,'-ExpectedProcessId',String(fixture.pid),
    '-ExpectedStartUtcTicks',ticks,'-ExpectedHandle',hwnd];
  const initial=runPS(['-Mode','Observe',...target]);
  check('C','initial_read_unchecked',initial.exit===0&&initial.receipt?.state==='Unchecked');
  const badTarget=runPS(['-Mode','Observe',...target.slice(0,-1),'1']);
  check('C','wrong_hwnd_rejected',badTarget.exit!==0&&!badTarget.receipt);
  const bypass=runPS(['-Mode','Set',...target,'-DesiredState','Checked']);
  check('C','general_ui_set_mode_disabled',bypass.exit!==0&&!bypass.receipt);
  const cId=crypto.randomUUID();
  check('C','typed_action_recorded',register(db,cId,checkbox));
  check('C','synthetic_approval_recorded',testApproval(db,cId));
  check('C','reserve_before_fixture_dispatch',runWorker('reserve',dir,cId)==='RESERVED');
  // Only this exact owned WPF fixture watches this local request; never injects UIA input.
  fs.writeFileSync(path.join(dir,'request.checked'),'Checked',{flag:'wx'});
  const applied=path.join(dir,'applied.txt'),applyStart=Date.now();
  while(!fs.existsSync(applied)&&Date.now()-applyStart<3000){
   await new Promise(done=>setTimeout(done,65));
  }
  check('C','owned_fixture_internal_request_acknowledged',fs.existsSync(applied)&&fs.readFileSync(applied,'utf8')==='Checked');
  const independent=runPS(['-Mode','Observe',...target]);
  if(!(independent.exit===0&&independent.receipt?.state==='Checked'&&independent.receipt?.execution==='NONE')){
   process.stderr.write(JSON.stringify({phase:'C',probeExit:independent.exit,observedState:independent.receipt?.state||null,fixtureDiagnostic:independent.fixtureErrorLine})+'\n');
  }
  check('C','fresh_independent_postcondition',independent.exit===0&&independent.receipt?.state==='Checked'&&independent.receipt?.execution==='NONE');
  check('C','verified_after_postcondition',runWorker('verify',dir,cId)==='VERIFIED');
  check('C','ui_replay_denied',runWorker('reserve',dir,cId)==='BLOCKED_REPLAY_OR_UNAPPROVED');
  const original=path.join(dir,'original.svg'),duplicate=path.join(dir,'duplicate.svg');
  const svg='<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="#6b7280"/></svg>\n';
  fs.writeFileSync(original,svg,{flag:'wx'});
  const before=hash(fs.readFileSync(original));
  const dId=crypto.randomUUID();
  check('D','vector_action_recorded',register(db,dId,vector));
  check('D','vector_fixture_approved',testApproval(db,dId));
  check('D','reserve_before_duplicate_edit',runWorker('reserve',dir,dId)==='RESERVED');
  fs.copyFileSync(original,duplicate,fs.constants.COPYFILE_EXCL);
  const copy=fs.readFileSync(duplicate,'utf8');
  if((copy.match(/fill="#6b7280"/g)||[]).length!==1)throw Error('unsupported_vector_source');
  fs.writeFileSync(duplicate,copy.replace('fill="#6b7280"','fill="#2563eb"'));
  check('D','source_bytes_unchanged',hash(fs.readFileSync(original))===before);
  check('D','output_is_editable_vector',fs.readFileSync(duplicate,'utf8').startsWith('<svg'));
  check('D','exact_expected_color_verified',fs.readFileSync(duplicate,'utf8').includes('fill="#2563eb"'));
  check('D','different_source_and_output_hash',hash(fs.readFileSync(duplicate))!==before);
  check('D','vector_verification_recorded',runWorker('verify',dir,dId)==='VERIFIED');
  check('D','vector_replay_refused',runWorker('reserve',dir,dId)==='BLOCKED_REPLAY_OR_UNAPPROVED');
 }finally{
  db?.close();
  if(fixture&&fixture.exitCode===null)fixture.kill();
  if(fixture)await new Promise(done=>{if(fixture.exitCode!==null)done();else{fixture.once('exit',done);setTimeout(done,1300);}});
  if(dir&&fs.existsSync(dir)&&ownDir(dir)===dir){
   for(let attempt=0;attempt<6;attempt++){
    try{fs.rmSync(dir,{recursive:true,force:true});break;}
    catch{await new Promise(done=>setTimeout(done,150));}
   }
  }
  clean=!dir||!fs.existsSync(dir);
  check('ALL','fixture_directory_cleaned',clean);
 }
}
(async()=>{
 if(process.argv[2]==='--worker'&&process.argv.length===6){worker(process.argv[3],process.argv[4],process.argv[5]);return;}
 let status='BLOCKED',reason=null;
 try{await main();status='FOUR_PHASE_FIXTURE_DEMO_VERIFIED';}
 catch(e){reason=(e.message||'').startsWith('check_failed:')||e.message==='explicit_demo_permission_required'?e.message:'demo_failed';}
 const fails=checks.filter(c=>!c.passed);
 console.log(JSON.stringify({
  suite:'maple-a-b-c-d-disposable',status,reason,
  checksPassed:checks.length-fails.length,checksFailed:fails.length,
  phases:Object.fromEntries(['A','B','C','D','ALL'].map(p=>[p,checks.filter(c=>c.phase===p).length])),
  realAppActions:0,systemSettingsChanged:false,
  permissionAssurance:'SIMULATED_FIXTURE_ONLY',checks
 }));
 if(status!=='FOUR_PHASE_FIXTURE_DEMO_VERIFIED'||fails.length)process.exitCode=1;
})();
