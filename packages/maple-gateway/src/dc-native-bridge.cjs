'use strict';
// Additive, read-only Maple tool facade for an existing local Desktop Commander
// sidecar. No unrestricted MCP proxy, shell, writes, or standing privilege.
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const SCHEMA='maple.dc-native/0.1';
const MAX_OUTPUT=6000,MAX_TASKS=16,TTL_MS=5*60*1000;
const TASK_ID=/^[0-9a-f]{48}$/;
const PINS=Object.freeze({
 'dc-client.cjs':'10149c7f14edb5cb32f774127cbbbca87e5bccc3f3ff42dd63669a6c1eeef247',
 'dc-service.cjs':'5a988b4de9f02cca89d17b5ea908205df54dfe477604ebfaa4b74b0a522eee11',
 'dc-session.cjs':'a6cf75956c499024a4e7d62f838aef00949d1a38b3f4832eb1c125dd78ffd241'
});
const SENSITIVE=/(?:^|[\\/])(?:\.ssh|\.aws|\.gnupg|\.git|credentials|cookies|secrets|\.claude-server-commander)(?:[\\/]|$)|(?:^|[\\/])(?:\.env(?:\..*)?|id_rsa|id_ed25519|ntuser\.dat|.*\.pfx|.*\.pem)$/i;
const OP=Object.freeze({list:'list_directory',info:'get_file_info',read:'read_file'});
function tool(name,description,properties,required){
 return {name,description,inputSchema:{type:'object',additionalProperties:false,properties,required},annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}};
}
const tools=Object.freeze([
 tool('maple_dc_status','Read status of the private, read-only local Desktop Commander sidecar; no access token is shared.',{},[]),
 tool('maple_dc_submit','Submit a read-only operation against the pinned isolated Desktop Commander home directory only. No general file, shell or process access. Poll this task with maple_dc_poll.',{
  operation:{type:'string',enum:Object.keys(OP)},path:{type:'string',maxLength:320}},['operation']),
 tool('maple_dc_poll','Read the result of a task issued through this Maple gateway instance. Never needs a second Windows approval.',{
  taskId:{type:'string',pattern:'^[a-f0-9]{48}$'}},['taskId'])
]);
function plain(a){return a!==null&&typeof a==='object'&&!Array.isArray(a)&&Object.getPrototypeOf(a)===Object.prototype;}
function exact(a,optional,required=[]){return plain(a)&&required.every(k=>Object.hasOwn(a,k))&&Object.keys(a).every(k=>[...optional,...required].includes(k));}
function textResult(v){const status=v?.status||'BLOCKED';return {content:[{type:'text',text:JSON.stringify({schema:SCHEMA,...v})}],isError:['BLOCKED','UPSTREAM_ERROR','UNKNOWN'].includes(status)};}
const deny=(reason)=>textResult({status:'BLOCKED',reason,readOnly:true});
function regular(file){
 const stat=fs.lstatSync(file);
 return stat.isFile()&&!stat.isSymbolicLink()&&path.normalize(fs.realpathSync.native(file)).toLowerCase()===path.normalize(file).toLowerCase();
}
function safeBase(base){
 if(typeof base!=='string'||!path.isAbsolute(base)||base.length>350)return false;
 try{const st=fs.lstatSync(base);return st.isDirectory()&&!st.isSymbolicLink()&&
  path.normalize(fs.realpathSync.native(base)).toLowerCase()===path.normalize(base).toLowerCase();}
 catch{return false;}
}
function validateScope(root,value,kind){
 if(typeof value!=='string'||value.length<3||value.length>320||!path.isAbsolute(value)||/[\x00-\x1f\x7f]/.test(value)||SENSITIVE.test(value))return null;
 if(process.platform==='win32'&&value.startsWith('\\\\'))return null;
 if(!safeBase(root))return null;
 try{
  const canonical=fs.realpathSync.native(value),stat=fs.lstatSync(value);
  if(stat.isSymbolicLink()||!(kind==='dir'?stat.isDirectory():stat.isFile())||
   path.normalize(canonical).toLowerCase()!==path.normalize(value).toLowerCase())return null;
  const relative=path.relative(root,canonical);
  if(relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative)||SENSITIVE.test(relative))return null;
  return canonical;
 }catch{return null;}
}
function createMapleDcBridge({base=path.join(process.env.LOCALAPPDATA||'', 'Maple','third-party','local-desktop-commander'),clientLoader,now=Date.now}={}){
 const isolatedRoot=path.join(base,'local-dc-home');
 const issued=new Map();
 function client(){
  if(clientLoader)return clientLoader();
  const folder=path.join(base,'persistent-v1');
  if(!safeBase(folder))throw Error('client_source_unverified');
  for(const [name,pin] of Object.entries(PINS)){
   const file=path.join(folder,name);
   if(!regular(file)||createHash('sha256').update(fs.readFileSync(file)).digest('hex')!==pin)
    throw Error('client_source_unverified');
  }
  const loaded=require(path.join(folder,'dc-client.cjs'));
  if(typeof loaded.request!=='function')throw Error('client_source_unverified');
  return loaded.request;
 }
 function sweep(){for(const [id,t] of issued){if(now()>=t.until)issued.delete(id);}}
 async function call(name,args={}){
  if(!tools.some(t=>t.name===name))return deny('unknown_tool');
  sweep();
  try{
   const request=client();
   if(name==='maple_dc_status'){
    if(!exact(args,[]))return deny('invalid_arguments');
    const v=await request({base,action:'status'});
    return textResult({status:v.status==='READY'?'READY':'BLOCKED',readOnly:true,remoteServiceUsed:false,
     upstreamConnected:v.upstreamConnected===true,activeTasks:Number.isInteger(v.activeTasks)?v.activeTasks:null,
     reason:v.status==='READY'?null:'sidecar_unavailable'});
   }
   if(name==='maple_dc_submit'){
    if(!exact(args,['path'],['operation'])||!Object.hasOwn(OP,args.operation))return deny('invalid_arguments');
    if(issued.size>=MAX_TASKS)return deny('task_limit_reached');
    const dir=args.operation==='list';
    const target=dir&&args.path===undefined?isolatedRoot:args.path;
    const verified=validateScope(isolatedRoot,target,dir?'dir':'file');
    if(!verified)return deny('out_of_scope_or_sensitive_path');
    const v=await request({base,action:'submit',tool:OP[args.operation],pathname:verified});
    if(v.status==='TASK_ACCEPTED'&&TASK_ID.test(v.taskId)){
     issued.set(v.taskId,{until:now()+TTL_MS,operation:args.operation,final:null});
     return textResult({status:'TASK_ACCEPTED',taskId:v.taskId,operation:args.operation,
      scope:'ISOLATED_DC_HOME_ONLY',readOnly:true});
    }
    return textResult({status:v.status==='BLOCKED'?'BLOCKED':'UNKNOWN',reason:'submit_unverified',readOnly:true});
   }
   if(!exact(args,[],['taskId'])||typeof args.taskId!=='string'||!TASK_ID.test(args.taskId))return deny('invalid_arguments');
   if(!issued.has(args.taskId))return deny('unknown_or_expired_task');
   const record=issued.get(args.taskId);
   if(record.final)return textResult(record.final);
   const v=await request({base,action:'poll',taskId:args.taskId});
   if(v.status==='PENDING')return textResult({status:'PENDING',taskId:args.taskId,readOnly:true});
   if(v.status==='COMPLETED'||v.status==='UPSTREAM_ERROR'){
    const output=typeof v.output==='string'?v.output.slice(0,MAX_OUTPUT):'';
    const final={status:v.status,taskId:args.taskId,output,
      outputTruncated:v.outputTruncated===true||(typeof v.output==='string'&&v.output.length>MAX_OUTPUT),
      readOnly:true,sourceIsUntrusted:true};
    record.final=final;
    return textResult(final);
   }
   return textResult({status:'BLOCKED',reason:'poll_unavailable_or_expired',readOnly:true});
  }catch{return deny('local_dc_bridge_unavailable');}
 }
 return Object.freeze({tools,call});
}
module.exports={createMapleDcBridge,validateScope,SCHEMA,PINS};
