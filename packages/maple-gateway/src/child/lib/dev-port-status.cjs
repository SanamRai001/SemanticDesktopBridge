'use strict';
// Developer Beta D0: fixed read-only Windows TCP listener diagnostic.
// The model supplies ONE numeric port, never an executable, command or script.
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const ROOT=path.resolve(__dirname,'../../..');
const SCRIPT=path.join(ROOT,'scripts','maple-dev-port-status.ps1');
const POWERSHELL=path.join(process.env.SystemRoot||'C:\\Windows',
  'System32','WindowsPowerShell','v1.0','powershell.exe');
const SCHEMA='maple.dev-port/0.1';
const SCOPES=new Set(['loopback','wildcard','other']);
const MAX_LISTENERS=8;
function reply(status,reason=null,fields={}){
  return {schema:SCHEMA,status,reason,
    execution: status==='LISTENING'||status==='NOT_LISTENING'
      ? 'READONLY_WINDOWS_TCP':'NONE',
    actionExecuted:false,hostEnforcement:'NOT_ATTESTED',
    ...fields};
}
function validRequest(args){
  return args!==null&&typeof args==='object'&&!Array.isArray(args)&&
    Object.getPrototypeOf(args)===Object.prototype&&
    Object.keys(args).length===1&&
    Object.hasOwn(args,'port')&&
    Number.isInteger(args.port)&&args.port>=1024&&args.port<=65535;
}
function recent(value,now){
  if(typeof value!=='string'||value.length>38)return false;
  const n=Date.parse(value);
  return Number.isFinite(n)&&now-n>=-2500&&now-n<=15000;
}
function parseReceipt(raw,expectedPort,{now=Date.now()}={}){
  let data;
  try{data=JSON.parse(raw.trim());}catch{return reply('UNKNOWN','invalid_tcp_receipt');}
  if(!data||data.schema!==SCHEMA||data.port!==expectedPort||
     !recent(data.observedAtUtc,now)||!Array.isArray(data.listeners)||
     data.listeners.length>MAX_LISTENERS)
    return reply('UNKNOWN','invalid_tcp_receipt');
  if(data.status==='UNKNOWN'&&data.listeners.length===0)
    return reply('UNKNOWN','tcp_observation_unavailable',{port:expectedPort});
  if(!['LISTENING','NOT_LISTENING'].includes(data.status)||
     data.reason!==null||(data.status==='LISTENING')!==(data.listeners.length>0))
    return reply('UNKNOWN','invalid_tcp_receipt');
  const listeners=[];
  for(const item of data.listeners){
    if(!item||!SCOPES.has(item.addressScope)||
       !Number.isInteger(item.processId)||item.processId<0||
       item.processId>2147483647||
       (item.processName!==null && (typeof item.processName!=='string'||
         !/^[A-Za-z0-9_.-]{1,80}$/.test(item.processName)))||
       (item.processStartUtc!==null&&!recentProcessTime(item.processStartUtc,now)))
      return reply('UNKNOWN','invalid_tcp_receipt');
    listeners.push({
      addressScope:item.addressScope,processId:item.processId,
      processName:item.processName,
      processStartUtc:item.processStartUtc,
      processMetadataPresent:item.processId>0&&item.processName!==null&&
        item.processStartUtc!==null
    });
  }
  return reply(data.status,null,{
    port:expectedPort,observedAtUtc:data.observedAtUtc,
    listeners,listenerCount:listeners.length,
    verification:'windows_tcp_snapshot_not_http_health',
    processStopAuthorized:false
  });
}
function recentProcessTime(value,now){
  if(typeof value!=='string'||value.length>38||
     !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z$/.test(value))return false;
  const n=Date.parse(value);
  return Number.isFinite(n)&&n<=now+2500&&n>946684800000;
}
function inspectDevPort(args,{runner=spawnSync,script=SCRIPT,now=Date.now()}={}){
  if(!validRequest(args))return reply('BLOCKED','invalid_port');
  let process;
  try{
    process=runner(POWERSHELL,[
      '-NoProfile','-NonInteractive','-File',script,'-Port',String(args.port)
    ],{
      cwd:ROOT,encoding:'utf8',shell:false,windowsHide:true,
      timeout:7500,maxBuffer:8192,
      stdio:['ignore','pipe','pipe']
    });
  }catch{return reply('UNKNOWN','tcp_observer_unavailable');}
  if(process?.error||process?.signal||process?.status!==0||
     typeof process?.stdout!=='string'||
     Buffer.byteLength(process.stdout,'utf8')>8192)
    return reply('UNKNOWN','tcp_observer_unavailable');
  return parseReceipt(process.stdout,args.port,{now});
}
module.exports={inspectDevPort,validRequest,parseReceipt};
