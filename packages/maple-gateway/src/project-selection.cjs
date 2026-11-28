'use strict';
// Targeted identity resolution is independent of authorization. An explicitly
// supplied exact checkout is validated, not granted execution permission.
const fs=require('node:fs');
const path=require('node:path');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const run=promisify(execFile);
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype;
const equal=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const excluded=new Set(['.git','.ssh','.aws','node_modules','appdata','program files','program files (x86)','windows','programdata','system volume information','$recycle.bin','secrets','credentials','private','certs','certificates','desktop-commander']);
const reply=(status,reason=null,extra={})=>({schema:'maple.project-selection/1',status,reason,...extra});
function within(root,p){
 const relative=path.relative(root,p);
 return relative!==''&&relative!=='..'&&!relative.startsWith('..'+path.sep)&&!path.isAbsolute(relative);
}
function canonicalDirectory(input){
 if(typeof input!=='string'||!path.isAbsolute(input)||input.startsWith('\\\\')||/[\0-\x1f\x7f]/.test(input))
  throw Error('invalid_project_path');
 const dir=path.resolve(input);
 const st=fs.lstatSync(dir);
 if(!st.isDirectory()||st.isSymbolicLink()||!equal(fs.realpathSync.native(dir),dir))throw Error('unsafe_project_directory');
 return dir;
}
function environment(){
 const allow=new Set(['path','pathext','systemroot','windir','systemdrive','comspec','home','userprofile','homedrive','homepath','appdata','localappdata','temp','tmp','programfiles','programfiles(x86)','programw6432']);
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>allow.has(k.toLowerCase())));
 return {...env,GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0',GIT_PAGER:'cat'};
}
async function git(root,args){
 const r=await run('git',['-C',root,...args],{encoding:'utf8',windowsHide:true,timeout:3500,maxBuffer:16384,env:environment()});
 return r.stdout.trim();
}
function safeRemote(raw){
 try{
  const url=new URL(raw.startsWith('git@github.com:')?'https://github.com/'+raw.slice('git@github.com:'.length):raw);
  if(!['https:','ssh:'].includes(url.protocol)||url.hostname.toLowerCase()!=='github.com'||url.password||
   (url.username&&!(url.protocol==='ssh:'&&url.username==='git'))||url.search||url.hash)return null;
  const id='github.com'+url.pathname.replace(/\.git$/,'').replace(/\/$/,'');
  return /^github\.com\/[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(id)?id:null;
 }catch{return null}
}
function createProjectSelection({repoConfig,discovery,refresh,gitRead=git}={}){
 if(!plain(repoConfig?.repositories)||typeof discovery?.expandRoot!=='function'||typeof discovery?.identifier!=='function'||
   typeof refresh!=='function')throw TypeError('trusted_project_dependencies_required');
 let pending=false,closed=false;
 const automaticIds=new Set();
 async function inspect(input){
  if(repoConfig.discovery?.enabled!==true)throw Error('project_discovery_disabled');
  const dir=canonicalDirectory(input);
  const roots=(repoConfig.discovery.roots||[]).map(r=>discovery.expandRoot(r)).filter(Boolean);
  if(!roots.some(root=>within(root,dir)||equal(root,dir)))throw Error('outside_configured_project_roots');
  if(!roots.some(root=>(within(root,dir)||equal(root,dir))&&!path.relative(root,dir).split(path.sep).some(part=>excluded.has(part.toLowerCase()))))throw Error('excluded_project_path');
  const dot=fs.lstatSync(path.join(dir,'.git'));
  if(dot.isSymbolicLink()||!(dot.isDirectory()||dot.isFile()))throw Error('invalid_git_metadata');
  const top=path.resolve((await gitRead(dir,['rev-parse','--show-toplevel'])).replaceAll('/',path.sep));
  if(!equal(top,dir))throw Error('not_exact_git_checkout');
  const branch=await gitRead(dir,['branch','--show-current']);
  const head=await gitRead(dir,['rev-parse','HEAD']);
  if(!/^[a-f0-9]{40}$/.test(head))throw Error('git_head_unverified');
  let remote=null;
  try{remote=safeRemote(await gitRead(dir,['remote','get-url','origin']))}catch{}
  const existing=Object.entries(repoConfig.repositories).find(([,v])=>typeof v.path==='string'&&equal(path.resolve(v.path),dir));
  if(existing&&existing[1].expectedRemote&&remote?.toLowerCase()!==existing[1].expectedRemote.toLowerCase())throw Error('remote_identity_mismatch');
  return {id:existing?.[0]||discovery.identifier(dir),path:dir,branch,head,remote,registered:!!existing};
 }
 async function resolve(input){
  if(closed||pending)return reply('BLOCKED','project_resolution_unavailable');
  pending=true;
  try{
   let before;
   try{before=await inspect(input)}catch(e){return reply('BLOCKED',e.code==='ENOENT'?'checkout_or_git_metadata_missing':/^[a-z_]{1,80}$/.test(e.message)?e.message:'git_identity_unverified')}
   if(closed)return reply('BLOCKED','project_resolution_unavailable');
   if(before.registered)return reply('OK',null,{project:before,executionAuthorized:false});
   if(automaticIds.size>=256)return reply('BLOCKED','project_identity_cache_limit');
   if(Object.hasOwn(repoConfig.repositories,before.id))return reply('BLOCKED','project_id_collision');
   // Internal routing metadata only. Existing gateway policy decides every
   // operation; resolving a path never calls or satisfies an approval.
   repoConfig.repositories[before.id]={path:before.path,...(before.remote?{expectedRemote:before.remote}:{})};
   try{await refresh()}catch{delete repoConfig.repositories[before.id];return reply('BLOCKED','registry_refresh_failed')}
   automaticIds.add(before.id);
   return reply('OK',null,{project:{...before,registered:true},persistence:'GATEWAY_PROCESS_ONLY',executionAuthorized:false});
  }finally{pending=false}
 }
 async function handle(x){
  if(!plain(x)||Object.keys(x).sort().join(',')!=='action,path'||!['lookup','select'].includes(x.action))return reply('BLOCKED','invalid_project_selection');
  if(x.action==='select')return resolve(x.path);
  if(closed)return reply('BLOCKED','project_resolution_unavailable');
  try{return reply('OK',null,{project:await inspect(x.path),executionAuthorized:false})}
  catch(e){return reply('BLOCKED',e.code==='ENOENT'?'checkout_or_git_metadata_missing':/^[a-z_]{1,80}$/.test(e.message)?e.message:'git_identity_unverified')}
 }
 return Object.freeze({handle,resolve,shutdown:()=>{closed=true}});
}
module.exports={createProjectSelection,canonicalDirectory,safeRemote};
