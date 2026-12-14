'use strict';
// Maple D1 owned process lifecycle. Only reviewed local recipes may enter here;
// no remote PID, executable, cwd, arguments or environment are accepted.
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const {spawn}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {ROOT}=require('./windows-execution-core.cjs');
const PREVIEW=path.join(__dirname,'owned-preview-server.cjs');
const START_MS=6000,STOP_MS=2500;
const SCHEMA='maple.owned-process/0.1';
const recipe='preview_fixture';

function receipt(status,reason=null,extra={}){
  return {schema:SCHEMA,status,reason,scope:'OWNED_LOCAL_PREVIEW_ONLY',
    hostEnforcement:'NOT_ATTESTED',arbitraryCommandEnabled:false,
    otherProcessesTouched:false,...extra};
}
function valid(args){
  if(!args||typeof args!=='object'||Array.isArray(args)||
    Object.getPrototypeOf(args)!==Object.prototype)return false;
  const keys=Object.keys(args).sort();
  if(args.action==='start')return keys.join(',')==='action,recipe'&&args.recipe===recipe;
  if(args.action==='status'||args.action==='stop')
    return keys.join(',')==='action,sessionId'&&
      typeof args.sessionId==='string'&&
      /^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(args.sessionId);
  return false;
}
function probe(port,timeoutMs=1200){
  return new Promise(resolve=>{
    const req=http.get({hostname:'127.0.0.1',port,path:'/healthz',
      agent:false,timeout:timeoutMs},res=>{
      let text='';
      res.on('data',b=>{if(text.length<256)text+=b.toString('utf8');});
      res.on('end',()=>resolve(res.statusCode===200&&
        text==='{"status":"ok","service":"maple-owned-preview"}'));
    });
    req.on('timeout',()=>req.destroy());
    req.on('error',()=>resolve(false));
  });
}
function validPreviewFile(){
  try{
    const stat=fs.lstatSync(PREVIEW);
    return stat.isFile()&&!stat.isSymbolicLink()&&
      fs.realpathSync(PREVIEW)===PREVIEW;
  }catch{return false;}
}
async function bounded(promise,ms,fallback){
  let timer;
  try{
    return await Promise.race([promise,new Promise(resolve=>{
      timer=setTimeout(()=>resolve(fallback),ms);
    })]);
  }finally{clearTimeout(timer);}
}

function createOwnedProcessManager({launch=spawn,health=probe}={}){
  let active=null;

  function visible(record){
    return {sessionId:record.id,recipe,processId:record.pid??null,
      port:record.port??null,events:[...record.events],
      cleanupVerified:record.cleanupVerified===true,
      // PID is observation, never authority to kill an arbitrary Windows PID.
      stopAuthority:'EXACT_OWNED_CHILD_HANDLE_ONLY'};
  }
  async function waitForExit(record,ms){
    if(record.exited)return true;
    return bounded(record.exitPromise.then(()=>true),ms,false);
  }
  async function stopRecord(record){
    if(record.cleanupVerified)return true;
    record.state='STOPPING';
    try{
      if(!record.exited&&record.child?.connected)
        record.child.send({op:'stop',sessionId:record.id});
    }catch{}
    let exited=await waitForExit(record,STOP_MS);
    if(!exited){
      try{record.child?.kill('SIGTERM');}catch{}
      exited=await waitForExit(record,1000);
    }
    // Exit is mandatory. A closed HTTP socket alone cannot prove process exit.
    const closed=record.port? !(await health(record.port)) : true;
    record.cleanupVerified=exited&&closed;
    record.state=record.cleanupVerified?'CLOSED':'UNKNOWN';
    return record.cleanupVerified;
  }

  async function start(){
    if(active&&!['CLOSED'].includes(active.state))
      return receipt('BLOCKED','owned_process_busy',{sessionId:active.id});
    if(!validPreviewFile())return receipt('BLOCKED','preview_recipe_missing_or_unsafe');
    const id=randomUUID(),record={id,state:'STARTING',events:[],port:null,
      pid:null,exited:false,cleanupVerified:false,child:null,exitPromise:null};
    active=record;
    let exitResolve;
    record.exitPromise=new Promise(resolve=>exitResolve=resolve);
    let child;
    try{
      child=launch(process.execPath,[PREVIEW,id],{
        cwd:ROOT,windowsHide:true,shell:false,
        stdio:['ignore','pipe','pipe','ipc'],
        // Do not inherit credentials, DATABASE_URL, npm tokens or host secrets.
        env:{NODE_ENV:'test',SystemRoot:process.env.SystemRoot||'C:\\Windows'}
      });
      if(!Number.isInteger(child?.pid)||child.pid<=0||
         typeof child.on!=='function'||typeof child.send!=='function')
        throw Error('invalid_spawn');
      record.child=child;record.pid=child.pid;
    }catch{
      record.state='UNKNOWN';
      const clean=await stopRecord(record);
      return receipt('UNKNOWN','owned_process_spawn_unverified',
        {cleanupVerified:clean});
    }
    child.once('exit',()=>{
      record.exited=true;exitResolve();
      if(record.state==='READY'||record.state==='STARTING')
        record.state='EXITED';
    });
    child.once('error',()=>{record.events.push('CHILD_ERROR');});
    // Never relay untrusted stdout/stderr; accept only one fixed fixture line.
    let out='';
    child.stdout?.on('data',chunk=>{
      out=(out+chunk.toString('utf8')).slice(-256);
      if(out.includes('MAPLE_PREVIEW READY')&&!record.events.includes('PREVIEW_READY'))
        record.events.push('PREVIEW_READY');
    });
    child.stderr?.on('data',()=>{}); // drain without disclosing values
    const readiness=new Promise(resolve=>{
      const onMessage=m=>{
        if(m?.kind==='READY'&&m.sessionId===id&&
           Number.isInteger(m.port)&&m.port>=1024&&m.port<=65535){
          child.off('message',onMessage);
          resolve(m.port);
        }
      };
      child.on('message',onMessage);
      record.exitPromise.then(()=>{child.off('message',onMessage);resolve(null);});
    });
    const port=await bounded(readiness,START_MS,null);
    if(!port||record.exited){
      const clean=await stopRecord(record);
      return receipt('UNKNOWN','preview_start_unverified',{cleanupVerified:clean});
    }
    record.port=port;
    const healthy=await health(port);
    if(!healthy||record.exited){
      const clean=await stopRecord(record);
      return receipt('UNKNOWN','preview_health_unverified',{cleanupVerified:clean});
    }
    record.state='READY';
    return receipt('READY',null,{...visible(record),healthVerified:true,
      address:'http://127.0.0.1:'+port+'/healthz'});
  }

  async function act(args){
    if(!valid(args))return receipt('BLOCKED','invalid_owned_process_request');
    if(args.action==='start')return start();
    if(!active||active.id!==args.sessionId)
      return receipt('BLOCKED','unknown_or_unowned_session');
    if(args.action==='status'){
      if(active.state==='READY'&&active.exited)active.state='EXITED';
      const status=active.state;
      return receipt(status,null,visible(active));
    }
    if(active.state==='STARTING'||active.state==='STOPPING')
      return receipt('BLOCKED','process_transition_in_progress');
    const clean=await stopRecord(active);
    return receipt(clean?'CLOSED':'UNKNOWN',
      clean?null:'owned_process_cleanup_unverified',visible(active));
  }
  async function shutdown(){
    if(!active||active.cleanupVerified)return true;
    return stopRecord(active);
  }
  return Object.freeze({act,shutdown});
}
module.exports={createOwnedProcessManager,valid,probe};
