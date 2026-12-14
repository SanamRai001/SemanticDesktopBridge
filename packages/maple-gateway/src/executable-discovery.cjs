'use strict';
// Discovery only. Never launches a process, infers a shell or grants authority.
const fs=require('node:fs'),path=require('node:path');
const MAX_PATH_UNITS=32767,MAX_DIRS=128,MAX_EXT=16,MAX_CANDIDATES=16;
const DEFAULT_EXT=['.COM','.EXE','.BAT','.CMD'];
const reserved=/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const validName=name=>typeof name==='string'&&/^[a-z0-9][a-z0-9_.-]{0,119}$/i.test(name)&&!name.includes('..')&&!name.endsWith('.')&&!reserved.test(name);
function localAbsolute(p){
 return typeof p==='string'&&p.length<=400&&/^[a-z]:[\\/]/i.test(p)&&!/[<>"|?*\x00-\x1f\x7f]/.test(p)&&!p.slice(2).includes(':')&&!p.split(/[\\/]/).some(s=>s==='..'||s==='.'||/[. ]$/.test(s));
}
function canonical(p,directory){
 if(!localAbsolute(p))return false;
 try{const st=fs.lstatSync(p);return !st.isSymbolicLink()&&(directory?st.isDirectory():st.isFile())&&fs.realpathSync.native(p).toLowerCase()===path.normalize(p).toLowerCase()}catch{return false}
}
function envValue(env,name){
 const keys=Object.keys(env).filter(k=>k.toUpperCase()===name);
 if(!keys.length)return undefined;
 const value=env[keys[0]];
 if(keys.some(k=>env[k]!==value))return null;
 return typeof value==='string'&&value.length<=MAX_PATH_UNITS&&!value.includes('\0')?value:null;
}
function nodePackageHint(wrapper){
 const leaf=path.basename(wrapper).toLowerCase();
 const match=/^(npm|npx)\.(?:cmd|ps1)$/.exec(leaf);
 if(!match||!canonical(wrapper,false))return null;
 const command=match[1],root=path.dirname(wrapper),program=path.join(root,'node.exe');
 const packageRoot=path.join(root,'node_modules','npm'),manifest=path.join(packageRoot,'package.json');
 const entry='bin/'+command+'-cli.js',script=path.join(packageRoot,...entry.split('/'));
 try{
  if(!canonical(program,false)||!canonical(packageRoot,true)||!canonical(manifest,false)||!canonical(script,false))return null;
  // Open the exact verified manifest, bound the read and reject substitution.
  const before=fs.lstatSync(manifest),fd=fs.openSync(manifest,'r');
  let pkg;
  try{
   const stat=fs.fstatSync(fd);
   if(!stat.isFile()||stat.size>262144||stat.dev!==before.dev||stat.ino!==before.ino)return null;
   const bytes=Buffer.alloc(stat.size),count=fs.readSync(fd,bytes,0,bytes.length,0);
   if(count!==bytes.length)return null;
   pkg=JSON.parse(bytes.toString('utf8'));
  }finally{fs.closeSync(fd)}
  if(pkg?.name!=='npm'||!pkg.bin||pkg.bin[command]!==entry)return null;
  return {kind:'EXPLICIT_NODE_ENTRYPOINT',program,argvPrefix:[script],requiresReviewedLaunch:true,
   wrapperSemanticsEquivalent:false,trustAttested:false,
   guidance:'Append the intended CLI arguments to argvPrefix and submit an explicit approved launch. This selects the adjacent npm installation; wrapper prefix overrides may differ.'};
 }catch{return null}
}
function discoverExecutable(name,env=process.env){
 const result={status:'NOT_FOUND',name:validName(name)?name:null,candidates:[],complete:true,skippedDirectories:0,searchPolicy:'ABSOLUTE_CANONICAL_PATH_ONLY',executionAuthorized:false,dispatchAttempted:false};
 if(!validName(name))return {...result,status:'INVALID_NAME'};
 if(process.platform!=='win32')return {...result,status:'UNSUPPORTED_PLATFORM'};
 const raw=envValue(env,'PATH'),ext=envValue(env,'PATHEXT');
 if(raw===null||ext===null)return {...result,status:'ENVIRONMENT_UNVERIFIED',complete:false};
 if(!raw)return {...result,status:'PATH_UNAVAILABLE',complete:false};
 let extensions=ext===undefined||ext===''?DEFAULT_EXT:ext.split(';').map(s=>s.toUpperCase());
 if(extensions.length>MAX_EXT)result.complete=false;
 extensions=[...new Set(extensions.slice(0,MAX_EXT).filter(s=>/^\.[A-Z0-9]{1,12}$/.test(s)))];
 const explicit=path.extname(name);
 const names=explicit?[name]:extensions.map(e=>name+e.toLowerCase());
 const dirs=raw.split(';');if(dirs.length>MAX_DIRS)result.complete=false;
 const seenDirs=new Set(),seenFiles=new Set();
 for(let i=0;i<Math.min(MAX_DIRS,dirs.length);i++){
  let dir=dirs[i];
  if(dir.startsWith('"')&&dir.endsWith('"'))dir=dir.slice(1,-1);
  if(!localAbsolute(dir)){result.skippedDirectories++;continue}
  dir=path.normalize(dir);
  if(dir.length>3)dir=dir.replace(/[\\/]+$/,'');
  if(seenDirs.has(dir.toLowerCase()))continue;seenDirs.add(dir.toLowerCase());
  if(!canonical(dir,true)){result.skippedDirectories++;continue}
  for(const leaf of names){
   const candidate=path.join(dir,leaf);
   if(!canonical(candidate,false))continue;
   const key=candidate.toLowerCase();if(seenFiles.has(key))continue;seenFiles.add(key);
   const suffix=path.extname(candidate).toUpperCase();
   const form=['.EXE','.COM'].includes(suffix)?'ABSOLUTE_EXECUTABLE': ['.BAT','.CMD'].includes(suffix)?'SCRIPT_REQUIRES_EXPLICIT_INTERPRETER':'UNSUPPORTED_DIRECT_LAUNCH';
   if(result.candidates.length===MAX_CANDIDATES){result.complete=false;result.status='FOUND';return result}
   const hint=nodePackageHint(candidate);
   result.candidates.push({program:candidate,launchForm:form,...(hint?{launchHint:hint}:{})});
  }
 }
 if(result.candidates.length)result.status='FOUND';
 return result;
}
function executableCandidates(name,env){return discoverExecutable(name,env).candidates}
function resolutionGuidance(name,env){
 const discovery=discoverExecutable(name,env);
 return {executableDiscovery:discovery,guidance:'Select an explicit absolute executable and submit a new reviewed request. Script candidates require an explicitly selected interpreter and reviewed arguments; no shell is inferred. An available launchHint is a nonexecuting suggestion, not a trust decision. Discovery does not attest executable trust.'};
}
module.exports={discoverExecutable,executableCandidates,resolutionGuidance,validName};
