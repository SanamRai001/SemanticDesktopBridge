'use strict';
// Cooperative scheduling is an owner-selected, advisory conflict policy.
// It neither grants execution nor proves arbitrary code is isolated.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const sha=x=>createHash('sha256').update(x).digest('hex');
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype;
const exact=(x,keys)=>plain(x)&&Object.keys(x).sort().join(',')===[...keys].sort().join(',');
function claim(value){
 if(typeof value!=='string'||!/^(?:database|tcp-port|filesystem|device|group|gpu):[a-z0-9][a-z0-9_.:-]{0,127}$/.test(value))throw Error('invalid_cooperative_resource');
 const i=value.indexOf(':'),kind=value.slice(0,i),name=value.slice(i+1);
 if(kind==='tcp-port'&&(!/^[1-9][0-9]{0,4}$/.test(name)||Number(name)>65535))throw Error('invalid_cooperative_port');
 return kind+':'+sha(name);
}
function parseScheduling(input){
 if(!exact(input,['mode','sharedResources'])||input.mode!=='cooperative'||!Array.isArray(input.sharedResources)||input.sharedResources.length>8)throw Error('invalid_cooperative_scheduling');
 const resources=input.sharedResources.map(claim);
 if(new Set(resources).size!==resources.length)throw Error('duplicate_cooperative_resource');
 return Object.freeze(resources.sort());
}
function canonical(dir){
 if(typeof dir!=='string'||!path.isAbsolute(dir)||dir.startsWith('\\\\')||/[\0-\x1f]/.test(dir))throw Error('cooperative_identity_unverified');
 const st=fs.lstatSync(dir),real=fs.realpathSync.native(dir);
 const key=x=>process.platform==='win32'?path.resolve(x).toLowerCase():path.resolve(x);
 if(!st.isDirectory()||st.isSymbolicLink()||key(real)!==key(dir))throw Error('cooperative_identity_unverified');
 return key(real);
}
function createCooperativePlanner({enabled=false}={}){
 if(typeof enabled!=='boolean')throw Error('invalid_cooperative_policy');
 function resolve(plan,scheduling,readCommonDir,legacy=null){
  if(scheduling===undefined&&(!enabled||legacy===null))return legacy;
  if(!enabled)throw Error('cooperative_scheduling_not_enabled');
  const declared=scheduling===undefined?[]:parseScheduling(scheduling);
  try{
   const root=canonical(plan.root),common=canonical(readCommonDir());
   const claims=new Set([...(legacy||[]),...declared,'workspace:'+sha(root),'git-common:'+sha(common)]);
   // Siblings share ancestor labels but do not conflict merely for sharing
   // a parent. A workspace label matching another's ancestor DOES conflict.
   for(let p=path.dirname(root);p!==root;){
    claims.add('workspace-ancestor:'+sha(p));
    const next=path.dirname(p);if(next===p)break;p=next;
   }
   if(claims.size>16)throw Error('cooperative_resource_limit');
   return Object.freeze([...claims].sort());
  }catch(e){
   // Previously reviewed workload can fall back to exclusive admission.
   if(scheduling===undefined)return null;
   throw Error(e.message==='cooperative_resource_limit'?e.message:'cooperative_identity_unverified');
  }
 }
 return Object.freeze({enabled,resolve});
}
function overlaps(a,b){
 if(a===null||b===null)return true;
 const other=new Set(b);
 return a.some(x=>{
  if(x.startsWith('workspace-ancestor:'))return other.has('workspace:'+x.slice('workspace-ancestor:'.length));
  if(x.startsWith('workspace:'))return other.has(x)||other.has('workspace-ancestor:'+x.slice('workspace:'.length));
  return other.has(x);
 });
}
function rewrite(source,edits){
 for(const [a,b] of edits){if(source.split(a).length!==2)throw Error('cooperative_patch_anchor_drift:'+a.slice(0,80));source=source.replace(a,()=>b)}
 return source;
}
function patchScheduler(source){
 return rewrite(source,[["const overlaps=(a,b)=>a===null||b===null||a.some(x=>b.includes(x));","const {overlaps}=require('./cooperative-dev-scheduling.cjs');"]]);
}
function patchAdapter(source){
 return rewrite(source,[
 ["limits=readLocalLimits(),parallelPolicy=null}={})","limits=readLocalLimits(),parallelPolicy=null,cooperativePlanner=null}={})"],
 [" async function start(input){"," async function start(input,scheduling){"],
 ["  const resources=parallelPolicy?.resolve(plan)??null;", "  const resolveResources=()=>{\n   const legacy=parallelPolicy?.resolve(plan)??null;\n   if(!cooperativePlanner){if(scheduling!==undefined)throw Error('cooperative_scheduling_not_enabled');return legacy}\n   return cooperativePlanner.resolve(plan,scheduling,()=>git(plan.root,['rev-parse','--path-format=absolute','--git-common-dir']),legacy);\n  };\n  let resources;try{resources=resolveResources()}catch(e){return blocked(/^[a-z0-9_]{1,80}$/.test(e.message)?e.message:'cooperative_identity_unverified')}"],
 ["    if(JSON.stringify(parallelPolicy?.resolve(plan)??null)!==JSON.stringify(resources))return blocked('parallel_resource_contract_changed');","    try{if(JSON.stringify(resolveResources())!==JSON.stringify(resources))return blocked('parallel_resource_contract_changed')}catch{return blocked('parallel_resource_contract_changed')}"],
 ["Object.keys(input).sort().join(',')!=='action,check,requestKey,timeoutMs'","!['action,check,requestKey,timeoutMs','action,check,requestKey,scheduling,timeoutMs'].includes(Object.keys(input).sort().join(','))"],
 ["return adapter.start({...input.check,timeoutMs:input.timeoutMs,requestKey:input.requestKey});","return adapter.start({...input.check,timeoutMs:input.timeoutMs,requestKey:input.requestKey},input.scheduling);"]
 ]);
}
function patchBatch(source){
 return rewrite(source,[
 ["const KEY=/^[a-f0-9]{32,64}$/;","const {parseScheduling}=require('./cooperative-dev-scheduling.cjs');\nconst KEY=/^[a-f0-9]{32,64}$/;"],
 ["if(!exact(x,['check','timeoutMs','requestKey'])","if(!(exact(x,['check','timeoutMs','requestKey'])||exact(x,['check','timeoutMs','requestKey','scheduling']))"],
 [" const c=x.check,keys="," if(Object.hasOwn(x,'scheduling'))try{parseScheduling(x.scheduling)}catch{return false}\n const c=x.check,keys="],
 ["timeoutMs:item.timeoutMs,requestKey:item.requestKey})","timeoutMs:item.timeoutMs,requestKey:item.requestKey,...(Object.hasOwn(item,'scheduling')?{scheduling:item.scheduling}:{})})"]
 ]);
}
function patchGateway(source){
 const schema="{type:'object',additionalProperties:false,required:['mode','sharedResources'],description:'Optional advisory scheduling for known independent developer checks. Requires owner-enabled cooperative mode; not isolation or authorization. Declare shared database, tcp-port, filesystem, device, group or gpu dependencies. Omit when unknown.',properties:{mode:{type:'string',enum:['cooperative']},sharedResources:{type:'array',maxItems:8,items:{type:'string',maxLength:160}}}}";
 return rewrite(source,[
 ["delete process.env.MAPLE_PARALLEL_POLICY_FILE;delete process.env.MAPLE_PARALLEL_POLICY_SHA256;","delete process.env.MAPLE_PARALLEL_POLICY_FILE;delete process.env.MAPLE_PARALLEL_POLICY_SHA256;\nconst cooperativePlanner=durableEnabled?require('./cooperative-dev-scheduling.cjs').createCooperativePlanner({enabled:process.env.MAPLE_COOPERATIVE_DEV_SCHEDULING==='1'}):null;\ndelete process.env.MAPLE_COOPERATIVE_DEV_SCHEDULING;\nconst cooperativeScheduleSchema="+schema+";"],
 ["profileCount:parallelPolicy.profileCount","profileCount:parallelPolicy.profileCount,cooperativeSchedulingEnabled:cooperativePlanner.enabled"],
 ["resolveTarget,parallelPolicy\n","resolveTarget,parallelPolicy,cooperativePlanner\n"],
 ["...(devJob?['start_dev','start_dev_batch']:[]),...(jobDiscovery?['list','recover']:[])]},","...(devJob?['start_dev','start_dev_batch']:[]),...(jobDiscovery?['list','recover']:[])]},\n   ...(devJob?{scheduling:cooperativeScheduleSchema}:{}),"],
 ["requestKey:{type:'string',pattern:'^[a-f0-9]{32,64}$'},timeoutMs:{type:'integer',minimum:1000,maximum:86400000}}}}}","requestKey:{type:'string',pattern:'^[a-f0-9]{32,64}$'},timeoutMs:{type:'integer',minimum:1000,maximum:86400000},scheduling:cooperativeScheduleSchema}}}}"],
 ["without bypassing resource conflicts or individual job preflight;","without bypassing resource conflicts or individual job preflight; optional cooperative scheduling is advisory and owner-enabled;"]
 ]);
}
module.exports={createCooperativePlanner,parseScheduling,overlaps,patchScheduler,patchAdapter,patchBatch,patchGateway};
