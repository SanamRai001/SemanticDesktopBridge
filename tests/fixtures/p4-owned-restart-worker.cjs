#!/usr/bin/env node
'use strict';
// Maple P4 fixture worker — TEST ONLY. No UI, network, shell commands, IPC server, or user apps.
// All writes are confined to a newly-owned, direct child of OS temp and use exclusive creates.
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const args=process.argv.slice(2);
const MODES=new Set(['reserve-crash','effect-crash','verified','ipc-reserved','ipc-effect','hang-after-reserve','recover','replay']);
function exitWith(status,code){
 console.log(JSON.stringify({schema:'maple.p4-worker-test/0.1',status,execution:'NONE_REAL_UI'}));
 process.exitCode=code;
}
function writeExclusive(file,object){
 const fd=fs.openSync(file,'wx',0o600);
 try{
  fs.writeSync(fd,Buffer.from(JSON.stringify(object),'utf8'));
  fs.fsyncSync(fd);
 }finally{fs.closeSync(fd);}
}
function readRecord(file){
 try{
  if(!fs.existsSync(file))return {status:'ABSENT'};
  const raw=fs.readFileSync(file,'utf8');
  if(raw.length>2048)return {status:'CORRUPT'};
  const value=JSON.parse(raw);
  if(!value || value.schema!=='maple.p4-record/0.1'
     || typeof value.requestId!=='string'
     || !/^[a-f0-9-]{36}$/.test(value.requestId))return {status:'CORRUPT'};
  return {status:'VALID',value};
 }catch{return {status:'CORRUPT'};}
}
try{
 if(args.length!==4 || args[0]!=='--mode' || args[2]!=='--dir' || !MODES.has(args[1])){
  exitWith('BAD_PARAMETERS',90);
 }else{
  const mode=args[1],folder=args[3],tmp=fs.realpathSync(os.tmpdir());
  const real=fs.realpathSync(folder);
  // A strict direct descendant of the OS temp dir. Never follow a passed symlink to a user file.
  if(path.dirname(real)!==tmp || !path.basename(real).startsWith('maple-p4-restart-')
      || real!==path.resolve(folder) || fs.lstatSync(folder).isSymbolicLink()){
   exitWith('UNOWNED_TEST_PATH',91);
  }else{
   const reservation=path.join(real,'reservation.json');
   const effect=path.join(real,'effect.json');
   const verified=path.join(real,'verified.json');
   const existing=readRecord(reservation);
   if(mode==='recover'){
    if(existing.status==='ABSENT')exitWith('NO_RESERVATION',0);
    else if(existing.status==='CORRUPT')exitWith('UNKNOWN_CORRUPT_RESERVATION',0);
    else{
     const observed=readRecord(effect),proof=readRecord(verified);
     const good=observed.status==='VALID' && proof.status==='VALID'
       && observed.value.requestId===existing.value.requestId
       && proof.value.requestId===existing.value.requestId;
     exitWith(good?'VERIFIED_TEST_ONLY':'UNKNOWN_AFTER_RESTART',0);
    }
   }else if(mode==='replay'){
    // Even a corrupt or unknown reservation must NEVER be replayed automatically.
    exitWith(existing.status==='ABSENT'?'BLOCKED_NOT_REGISTERED':'BLOCKED_REPLAY_OR_UNKNOWN',61);
   }else if(existing.status!=='ABSENT'){
    exitWith('BLOCKED_REPLAY_OR_UNKNOWN',61);
   }else{
    const id=path.basename(real).substring('maple-p4-restart-'.length);
    if(!/^[a-f0-9-]{36}$/.test(id)){
     exitWith('INVALID_SYNTHETIC_ID',91);
    }else{
     try{
      writeExclusive(reservation,{schema:'maple.p4-record/0.1',requestId:id,kind:'RESERVED_TEST_ONLY'});
     }catch(e){
      if(e.code==='EEXIST')exitWith('BLOCKED_REPLAY_OR_UNKNOWN',61);
      else throw e;
     }
     if(!process.exitCode){
      if(mode==='reserve-crash')process.exit(52);
      if(mode==='hang-after-reserve')setTimeout(()=>process.exit(79),30000);
      else{
       if(mode==='effect-crash' || mode==='verified' || mode==='ipc-effect'){
        writeExclusive(effect,{schema:'maple.p4-record/0.1',requestId:id,kind:'SYNTHETIC_EFFECT'});
       }
       if(mode==='effect-crash')process.exit(53);
       if(mode==='verified'){
        if(readRecord(effect).status!=='VALID')throw Error('effect_missing');
        writeExclusive(verified,{schema:'maple.p4-record/0.1',requestId:id,kind:'VERIFIED_TEST_ONLY'});
        exitWith('VERIFIED_TEST_ONLY',0);
       }else if(mode==='ipc-reserved'||mode==='ipc-effect'){
        if(typeof process.send!=='function')exitWith('NO_TEST_IPC',90);
        else{
         process.on('disconnect',()=>process.exit(74));
         process.send({phase:mode==='ipc-effect'?'effect-persisted':'reservation-persisted'});
         setTimeout(()=>process.exit(75),7000);
        }
       }
     }
    }
   }
  }
 }
 }
}catch{
 // Avoid logging file paths or private data. The parent records only status/exit code.
 exitWith('TEST_WORKER_FAILED',90);
}
