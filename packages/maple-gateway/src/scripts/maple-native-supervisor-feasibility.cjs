'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {checked,hash,csharp}=require('./maple-native-terminal-launcher-lab.cjs');
const {createTerminalSupervisor}=require('./maple-terminal-supervisor.cjs');
const worker=checked(path.join(__dirname,'maple-conpty-worker-lab.cjs'));
assert.equal(hash(fs.readFileSync(worker)),'ca5b20c73d860bf7a34d072a3b08a717f9e42b11e1b1a9cf3dd31832e272f061');
assert.equal(hash(fs.readFileSync(path.join(__dirname,'maple-conpty-exit-cleanup.cjs'))),'bac5d91a852fbe710eef6d8e641a4378bcbccb4c4f0dbbb1f21fa206572310df');
assert.equal(hash(fs.readFileSync(path.join(__dirname,'maple-terminal-supervisor.cjs'))),'c5cc28e82bd31ac1c1b4b887e7d59b6fa12182be248c8e0b9d74992abe26dfd9');
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(PATH|PATHEXT|SYSTEMROOT|WINDIR|SYSTEMDRIVE|COMSPEC|TEMP|TMP|USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|PROGRAMFILES|PROGRAMFILES\(X86\)|PROGRAMW6432)$/i.test(k)));
const node=checked(process.execPath),powershell=checked(path.join(process.env.SystemRoot??'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe'));
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const defer=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve}};
function createNativeTerminalLab(root,{recordCleanup=false,requireLaunchPermit=false}={}){
 let pkg;
 if (root) {
  require('./maple-terminal-dependency-pins.cjs').verifyTerminalDependencies(root);
  pkg=checked(path.join(root,'node_modules','node-pty'));
 } else {
  pkg=require('./maple-native-terminal-launcher-lab.cjs').locate();
 }
 const lab=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'maple-terminal-integration-'));
 const cs=path.join(lab,'helper.cs'),ps=path.join(lab,'run.ps1');
 fs.writeFileSync(cs,csharp,{flag:'wx'});
 const record=recordCleanup?"[IO.File]::WriteAllText(($Ready + '.cleanup'), $proof); ":'';
 fs.writeFileSync(ps,"param([string]$Source,[string]$Node,[string]$Fixture,[string]$Lab,[string]$Ready,[string]$PipeName)\n$ErrorActionPreference='Stop'\ntry {Add-Type -Path $Source; $proof=[MapleJobContainmentLab]::Run($Node,$Fixture,$Lab,$Ready,$PipeName); "+record+"Write-Output $proof} catch { $m=$_.Exception; while($m.InnerException){$m=$m.InnerException}; if($m.Message -match '^[a-z0-9_]+:[0-9]+$'){Write-Output ('LAB_BLOCKED '+$m.Message)}else{Write-Output ('LAB_BLOCKED '+$m.GetType().Name)};exit 2 }\n",{flag:'wx'});
 let starts=0;const launchers=[],proofs=[];
 async function start(spec,cb){
  const permit=cb.launchPermit;
  if(requireLaunchPermit||permit!==undefined){
   if(!permit || typeof permit.identity!=='string' || !/^[0-9a-f]{64}$/.test(permit.identity) ||
      typeof permit.file!=='string' || !path.isAbsolute(permit.file) ||
      path.basename(permit.file)!=='terminal-lease-v1.json.'+permit.identity+'.permit')throw Error('invalid_launch_permit');
  }
  const identity=permit?.identity??crypto.randomBytes(32).toString('hex');
  const token=crypto.randomBytes(32).toString('hex'),pipe='\\\\.\\pipe\\maple-pty-lab-'+identity;
  const config=path.join(lab,'session-'+(++starts)+'.json');
  fs.writeFileSync(config,JSON.stringify({...spec,pkg,token,pipe}),{flag:'wx'});
  const ready=defer(),finished=defer();let socket=null,authenticated=false,exited=false,natural=false,final=false,seq=0,pending=null,closed=false,child,log='',diag=0;
  let owned=false,buf='';
  function onOutput(chunk){
    buf+=chunk;if(buf.length>524288){child.stdin.end();return}
    let i;while((i=buf.indexOf('\n'))>=0){const line=buf.slice(0,i);buf=buf.slice(i+1);if(line.length>16384){child.stdin.end();return}
     if(!owned && line.trim()==='MAPLE_OWNED_PIPE'){owned=true;continue}
     if(line.startsWith('LAB_BLOCKED ')||line.startsWith('{"peerVerified":true,')){log=line.trim();continue}
     try{
      assert.equal(owned,true);
      const m=JSON.parse(line);
      if(!authenticated){assert.equal(m.kind,'hello');assert.equal(m.token,token);authenticated=true;continue}
      if(m.kind==='output'){assert.match(m.bytes,/^[A-Za-z0-9+/]*={0,2}$/);const b=Buffer.from(m.bytes,'base64');assert.ok(b.length<=4096);cb.onOutput(b)}
      else if(m.kind==='ready')ready.resolve(true);
      else if(m.kind==='ack'){assert.equal(m.seq,pending?.seq);pending.resolve({accepted:true});pending=null}
      else if(m.kind==='exit'){assert.equal(m.jsResourcesClosed,true);natural=true;final=true;cb.onExit()}
      else throw Error('unexpected_message');
     }catch{child.stdin.end();return}
    }
  }
  child=spawn(powershell,['-NoProfile','-NonInteractive','-File',ps,'-Source',cs,'-Node',node,'-Fixture',worker,'-Lab',lab,'-Ready',config,'-PipeName',pipe.slice(pipe.lastIndexOf('\\')+1)],{cwd:lab,env:permit?{...env,MAPLE_TERMINAL_LAUNCH_PERMIT:permit.file}:env,windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']});
  launchers.push(child);
  child.stdin.on('error',()=>{});socket=child.stdin;child.stdout.setEncoding('utf8');child.stdout.on('data',onOutput);child.stderr.on('data',b=>diag+=b.length);
  child.once('error',()=>{ready.resolve(false);finished.resolve({cleanupVerified:false})});
  child.once('close',code=>{
   exited=true;ready.resolve(false);let proof=null;try{proof=JSON.parse(log.trim())}catch{}
   const verified=code===0&&owned&&proof?.peerVerified===true&&proof?.activeZero===true&&proof?.hostSignaled===true&&proof?.creationTimeJobAssignment===true;
   proofs.push({verified,forced:proof?.forced??null,natural,stderrBytes:diag,category:verified?null:log.match(/LAB_BLOCKED ([A-Za-z0-9_:]+)/)?.[1]??'unverified'});
   finished.resolve({cleanupVerified:verified,outputFinalVerified:verified&&natural&&final&&!proof.forced});
   if(!closed)cb.onExit();
  });
  function command(kind,data){
   if(!authenticated||!socket||socket.destroyed||closed||exited||pending)return Promise.resolve({accepted:false});
   const d=defer();pending={...d,seq:seq++};
   socket.write(JSON.stringify({kind,seq:pending.seq,...data})+'\n');return d.promise;
  }
  const adapter={write:text=>command('write',{text}),resize:(cols,rows)=>command('resize',{cols,rows}),close:async()=>{
   closed=true;if(!natural&&!exited)child.stdin.end();
   const result=await finished.promise;
   socket?.destroy();if(pending){pending.resolve({accepted:false});pending=null}
   return result;
  }};
  let timer;const ok=await Promise.race([ready.promise,new Promise(resolve=>{timer=setTimeout(()=>resolve(false),12000)})]);clearTimeout(timer);
  if(!ok){const result=await adapter.close();throw Error('native_start_unverified:'+JSON.stringify(result))}
  return {status:'READY',adapter,jobIdentity:pipe.slice(-64)};
 }
 return {node,lab,start,launchers,proofs,get starts(){return starts}};
}
async function main(){
 const runtime=createNativeTerminalLab(process.argv[2]);
 const {node,lab,start,launchers,proofs}=runtime;
 let lease=false;
 const sup=createTerminalSupervisor({validate:s=>s.program===node&&JSON.stringify(s.args)==='["--interactive"]'&&s.cwd===lab,
  approve:async()=>({approved:true}),reserve:()=>{if(lease)return null;lease=true;return{release:()=>{lease=false;return true}}},start,limits:{idleMs:15000,lifetimeMs:25000,startMs:24000,closeMs:10000,ioMs:4000,maxOpens:2}});
 const h=x=>sup.handle(x),key=n=>n.toString(16).padStart(32,'0');
 const open=n=>h({action:'open',requestKey:key(n),program:node,args:['--interactive'],cwd:lab,cols:80,rows:24});
 const status=id=>h({action:'status',sessionId:id});
 async function output(id){let offset=0,parts=[];for(let i=0;i<128;i++){const r=await h({action:'read',sessionId:id,offset,length:4096});assert.equal(r.status,'OK');parts.push(Buffer.from(r.bytesBase64,'base64'));if(r.nextOffset===offset||r.nextOffset===r.outputEnd)break;offset=r.nextOffset}return Buffer.concat(parts).toString('utf8')}
 async function waitFor(id,pattern){const until=Date.now()+4000;while(Date.now()<until){const s=await output(id);if(pattern.test(s))return;await delay(40)}throw Error('expected_terminal_output_missing')}
 async function write(id,n,sequence,text){const x={action:'write',sessionId:id,requestKey:key(n),sequence,text};const r=await h(x);assert.equal(r.status,'DISPATCHED_UNVERIFIED',JSON.stringify(r));assert.deepEqual(await h(x),r)}
 let stage='open_first';
 try{
  const a=await open(1);assert.equal(a.status,'ACTIVE',JSON.stringify(a));const id=a.sessionId;
  stage='first_write';await write(id,11,0,'globalThis.mapleValue = 41\r');await waitFor(id,/\b41\b/);
  stage='second_write';await write(id,12,1,'console.log("MAPLE_"+"ANSWER_"+(mapleValue+1))\r');await waitFor(id,/MAPLE_ANSWER_42/);
  stage='resize';const z=await h({action:'resize',sessionId:id,requestKey:key(13),sequence:2,cols:101,rows:37});assert.equal(z.status,'DISPATCHED_UNVERIFIED');
  await write(id,14,3,'console.log("MAPLE_"+"SIZE_"+process.stdout.columns+"x"+process.stdout.rows)\r');await waitFor(id,/MAPLE_SIZE_101x37/);
  stage='natural_exit';await write(id,15,4,'.exit\r');
  const end=Date.now()+12000;let last;while(Date.now()<end){last=await status(id);if(['CLOSED','UNKNOWN'].includes(last.status))break;await delay(50)}
  assert.equal(last.status,'CLOSED',JSON.stringify(last));assert.equal(last.cleanupVerified,true);assert.equal(lease,false);
  stage='open_second';const b=await open(2);assert.equal(b.status,'ACTIVE',JSON.stringify(b));const bid=b.sessionId;
  await write(bid,21,0,'console.log("MAPLE_"+"FRESH_"+typeof mapleValue)\r');await waitFor(bid,/MAPLE_FRESH_undefined/);
  const closed=await h({action:'close',sessionId:bid});assert.equal(closed.status,'CLOSED',JSON.stringify(closed));assert.equal(lease,false);
  assert.equal(proofs.length,2);assert.ok(proofs.every(p=>p.verified));
  console.log('NATIVE_SUPERVISOR_PROOF '+JSON.stringify({realNodeRepl:true,persistentState:true,resizeObserved:true,duplicateReceipts:true,secondSessionIsolated:true,verifiedJobCleanup:true,ownedPipePeerVerified:true,proofs,liveGatewayTouched:false,approvalSimulatedInsideExactApprovedLab:true,outputRepresentation:'UTF8_ENCODED_NODE_PTY_TEXT'}));
 }catch(e){console.log('NATIVE_SUPERVISOR_DIAGNOSTIC '+JSON.stringify({stage,proofs,lease,starts:runtime.starts}));throw e}
 finally{await sup.shutdown();for(const child of launchers)if(child.exitCode===null)child.stdin.end()}
}
module.exports={createNativeTerminalLab};
if(require.main===module)main().catch(e=>{console.log('NATIVE_SUPERVISOR_BLOCKED '+JSON.stringify({reason:String(e.message).slice(0,240),liveGatewayTouched:false}));process.exitCode=2});
