'use strict';
// Host-owned scheduling contract, never a remote approval or a sandbox.
// A missing/unmatched contract falls back to the global-exclusive slot.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const sha=x=>createHash('sha256').update(x).digest('hex');
const HEX=/^[a-f0-9]{64}$/;
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype;
const exact=(x,keys)=>plain(x)&&Object.keys(x).sort().join(',')===[...keys].sort().join(',');
const keyPath=p=>process.platform==='win32'?path.resolve(p).toLowerCase():path.resolve(p);
const SCRIPT=new Set(['test','lint','typecheck','build','test:unit','test:ci']);
const CWD=new Set(['.','apps/web','apps/api']);
function canonicalRoot(root){
 if(typeof root!=='string'||!path.isAbsolute(root)||root.startsWith('\\\\')||/[\0-\x1f]/.test(root))throw Error('invalid_contract_root');
 const s=fs.lstatSync(root),real=fs.realpathSync.native(root);
 if(!s.isDirectory()||s.isSymbolicLink()||keyPath(real)!==keyPath(root))throw Error('unsafe_contract_root');
 return keyPath(real);
}
function recipe(check){
 if(!plain(check))throw Error('invalid_contract_check');
 if(check.operation==='node_test'&&typeof check.path==='string'&&/^[a-zA-Z0-9_./-]{1,240}\.(?:js|mjs|cjs)$/.test(check.path)&&!check.path.startsWith('/')&&!check.path.split('/').some(x=>!x||x==='.'||x==='..'))
  return JSON.stringify({operation:'node_test',path:check.path});
 if(check.operation==='npm_script'&&CWD.has(check.cwd)&&SCRIPT.has(check.script))
  return JSON.stringify({operation:'npm_script',cwd:check.cwd,script:check.script});
 throw Error('invalid_contract_check');
}
function claim(value){
 if(typeof value!=='string'||! /^(?:database|tcp-port|filesystem|device|group|gpu):[a-z0-9][a-z0-9_.:-]{0,127}$/.test(value))throw Error('invalid_contract_resource');
 const i=value.indexOf(':'),kind=value.slice(0,i),name=value.slice(i+1);
 if(kind==='tcp-port'&&(!/^[1-9][0-9]{0,4}$/.test(name)||Number(name)>65535))throw Error('invalid_contract_port');
 return kind+':'+sha(name);
}
function contains(a,b){const rel=path.relative(a,b);return rel===''||rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel)}
function loadParallelDevPolicy({file,pin}={}){
 if(file===undefined&&pin===undefined)return Object.freeze({resolve:()=>null,profileCount:0,enabled:false});
 if(typeof file!=='string'||!path.isAbsolute(file)||!HEX.test(pin??''))throw Error('invalid_parallel_policy_pin');
 const st=fs.lstatSync(file);
 if(!st.isFile()||st.isSymbolicLink()||st.size>65536||keyPath(fs.realpathSync.native(file))!==keyPath(file))throw Error('unsafe_parallel_policy_file');
 const raw=fs.readFileSync(file);
 if(sha(raw)!==pin)throw Error('parallel_policy_changed');
 const doc=JSON.parse(raw.toString('utf8'));
 if(!exact(doc,['schema','profiles'])||doc.schema!=='maple.parallel-dev-policy/1'||!Array.isArray(doc.profiles)||doc.profiles.length>64)throw Error('invalid_parallel_policy');
 const profiles=new Map(),roots=new Set();
 for(const item of doc.profiles){
  if(!exact(item,['root','check','codePin','sharedResources'])||!HEX.test(item.codePin??'')||
     !Array.isArray(item.sharedResources)||item.sharedResources.length>15)throw Error('invalid_parallel_profile');
  const root=canonicalRoot(item.root);
  const check=item.check;
  if(!exact(check,check?.operation==='node_test'?['operation','path']:['operation','cwd','script']))throw Error('invalid_parallel_recipe');
  const recipeId=recipe(check),id=JSON.stringify([root,recipeId,item.codePin]);
  const shared=item.sharedResources.map(claim);
  if(new Set(shared).size!==shared.length||profiles.has(id))throw Error('duplicate_parallel_profile');
  roots.add(root);profiles.set(id,Object.freeze(['workspace:'+sha(root),...shared].sort()));
 }
 // Nested repositories must not accidentally receive independent workspace
 // keys. A future host planner can model shared ancestor scopes explicitly.
 const list=[...roots];
 for(let i=0;i<list.length;i++)for(let j=i+1;j<list.length;j++)if(contains(list[i],list[j])||contains(list[j],list[i]))throw Error('overlapping_parallel_workspace_roots');
 function resolve(plan){
  try{
   if(!plain(plan)||!HEX.test(plan.codePin??''))return null;
   // A locally changed policy is not silently reloaded. Stop admitting
   // parallel work; current jobs retain their durable resource leases.
   const s=fs.lstatSync(file);
   if(!s.isFile()||s.isSymbolicLink()||s.size>65536||keyPath(fs.realpathSync.native(file))!==keyPath(file)||sha(fs.readFileSync(file))!==pin)return null;
   const id=JSON.stringify([canonicalRoot(plan.root),recipe(plan.check),plan.codePin]);
   return profiles.get(id)||null;
  }catch{return null}
 }
 return Object.freeze({resolve,profileCount:profiles.size,enabled:true});
}
function patchDevCheck(source){
 const anchor="  return manager.startScopedCheck(job,launch=>dispatcher.dispatchCheckJob(parsed.check,after=>{";
 const end="  }));\n }\n return Object.freeze({start});";
 if(source.split(anchor).length!==2||source.split(end).length!==2)throw Error('dev_check_anchor_not_unique');
 const launch="   return launch();";
 if(source.split(launch).length!==2)throw Error('dev_check_launch_anchor_not_unique');
 const signature="function createDurableDevCheck({manager,dispatcher,repoConfig,lookup,limits=readLocalLimits()}={}){";
 if(source.split(signature).length!==2)throw Error('dev_check_signature_drift');
 return source.replace(signature,()=>signature.replace("limits=readLocalLimits()","limits=readLocalLimits(),parallelPolicy=null"))
  .replace(anchor,()=>"  const resources=parallelPolicy?.resolve(plan)??null;\n"+anchor)
  .replace(launch,()=>"    if(JSON.stringify(parallelPolicy?.resolve(plan)??null)!==JSON.stringify(resources))return blocked('parallel_resource_contract_changed');\n"+launch)
  .replace(end,()=>"  }),resources);\n }\n return Object.freeze({start});");
}
module.exports={loadParallelDevPolicy,patchDevCheck};
