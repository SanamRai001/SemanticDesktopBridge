'use strict';
// Project identity resolver for typed developer tools only. Not an authority
// broker: every resulting request still goes through the original dispatcher.
const path=require('node:path');
const ID=/^[a-z0-9][a-z0-9_-]{0,89}$/;
const ROUTED=new Set(['maple_dev_git','maple_dev_search','maple_dev_read_file','maple_dev_replace_text','maple_dev_create_file','maple_dev_check','maple_dev_git_stage']);
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype;
const fail=reason=>({status:'BLOCKED',reason});
function createProjectRouter({selection,repoConfig,inventory}={}){
 if(typeof selection?.resolve!=='function'||!plain(repoConfig?.repositories)||typeof inventory!=='function')throw Error('trusted_project_router_dependencies_required');
 async function resolveArgs(name,input){
  if(!ROUTED.has(name))return {status:'OK',args:input};
  if(!plain(input))return fail('invalid_arguments');
  if(!Object.hasOwn(input,'repo'))return {status:'OK',args:input};
  const value=input.repo;
  if(typeof value!=='string'||value.length<1||value.length>500)return fail('invalid_project_reference');
  if(ID.test(value)&&Object.hasOwn(repoConfig.repositories,value))return {status:'OK',args:input};
  let root=value,expectedId=null;
  if(!path.isAbsolute(root)){
   if(!ID.test(value))return fail('invalid_project_reference');
   // Compatibility for IDs returned by bounded discovery. Explicit absolute
   // paths are independent of that inventory, even when it is truncated.
   const result=await inventory();
   if(result?.status!=='OK'||!Array.isArray(result.repos))return fail('project_inventory_unavailable');
   const matches=result.repos.filter(row=>row?.id===value);
   if(matches.length!==1||typeof matches[0].path!=='string')return fail('project_path_required');
   root=matches[0].path;expectedId=value;
  }
  const result=await selection.resolve(root);
  if(result?.status!=='OK')return result||fail('project_identity_unverified');
  const id=result.project?.id;
  if(!ID.test(id??'')||!Object.hasOwn(repoConfig.repositories,id)||(expectedId!==null&&expectedId!==id))return fail('project_identity_mismatch');
  return {status:'OK',args:{...input,repo:id}};
 }
 async function route(name,input){
  if(name==='maple_host_job'&&plain(input)&&input.action==='start_dev'){
   // No generic start, recover, stop or other operation receives new authority.
   // Preserve every field; the existing job adapter still validates the exact schema.
   const r=await resolveArgs('maple_dev_check',input.check);
   if(r.status!=='OK')return r;
   return {status:'OK',args:{...input,check:r.args}};
  }
  return resolveArgs(name,input);
 }
 return Object.freeze({route});
}
// Scope is selected by the host, not by caller arguments. A new broker and an
// explicit new owner grant are needed on activation; old grants cannot migrate.
function workspaceScope(repoConfig,discovery){
 if(!plain(repoConfig?.repositories)||typeof discovery?.expandRoot!=='function')throw Error('invalid_workspace_config');
 const roots=()=>[...new Set((repoConfig.discovery?.enabled===true?repoConfig.discovery.roots||[]:[]).map(x=>discovery.expandRoot(x)).filter(Boolean).map(x=>path.resolve(x).toLowerCase()))].sort();
 const initialRoots=JSON.stringify(roots());
 const aliases=Object.entries(repoConfig.repositories).map(([id,row])=>[id,path.resolve(row.path)]).sort((a,b)=>a[0].localeCompare(b[0]));
 const key=JSON.stringify({policy:'local-projects-rank2-v1',roots:initialRoots,aliases});
 // Broker's scope key has a 512-character maximum; hash the configuration.
 const digest=require('node:crypto').createHash('sha256').update(key).digest('hex');
 return Object.freeze({
  scopeForRequest:()=>JSON.stringify(roots())===initialRoots?'local-projects-rank2-v1:'+digest:null,
  approvalDetails:details=>Object.freeze({...details,workspaceLabel:'All verified Git checkouts within configured project roots and existing configured aliases. No generic shell or Git publication.'})
 });
}
module.exports={createProjectRouter,workspaceScope};
