'use strict';
// Discover repositories only below explicitly configured, local developer roots.
// No traversal through symlink directories and no runtime caller-chosen paths.
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const DEFAULT_MAX_DEPTH=6;
const MAX_ROOTS=12;
const MAX_DIRS=10000;
const MAX_REPOS=150;
const MAX_MS=5000;
const IGNORE=new Set([
 '.git','node_modules','.next','.nuxt','.venv','venv','__pycache__',
 'dist','build','coverage','.turbo','.cache','.idea','.vscode','.gradle',
 '.npm','.pnpm-store','.yarn','target','vendor','.terraform','bin','obj',
 '$recycle.bin','system volume information','windows','program files',
 'program files (x86)','programdata','appdata','recovery','.ssh','.aws',
 'secrets','credentials','private','certs','certificates','desktop-commander'
]);
function canonical(p){return fs.realpathSync.native(path.resolve(p));}
function fingerprint(p){return createHash('sha256').update(p.replaceAll('\\','/').toLowerCase()).digest('hex').slice(0,8);}
function identifier(p){
 const slug=path.basename(p).toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,44)||'repo';
 return `project-${slug}-${fingerprint(p)}`;
}
function expandRoot(root,env=process.env){
 if(typeof root!=='string'||root.length>350||!root.trim())return null;
 const expanded=root.replace(/%USERPROFILE%/gi,env.USERPROFILE||'')
  .replace(/\$\{HOME\}/g,env.HOME||'');
 if(/%[A-Z_]+%/i.test(expanded)||!path.isAbsolute(expanded))return null;
 try{
  const real=canonical(expanded);
  return fs.statSync(real).isDirectory()?real:null;
 }catch{return null;}
}
function withinRoot(root,candidate){
 const rel=path.relative(root,candidate);
 return rel===''||(!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel));
}
function isGitCheckout(directory){
 try{
  const git=fs.lstatSync(path.join(directory,'.git'));
  return git.isDirectory()||git.isFile(); // worktrees use a regular .git file
 }catch{return false;}
}
function scanRepositories(config={},opts={}){
 const began=Date.now();
 const roots=(Array.isArray(config.roots)?config.roots:[]).slice(0,MAX_ROOTS)
  .map(r=>expandRoot(r,opts.env||process.env)).filter(Boolean);
 const uniqueRoots=[...new Set(roots.map(x=>process.platform==='win32'?x.toLowerCase():x))]
  .map(x=>roots.find(y=>(process.platform==='win32'?y.toLowerCase():y)===x));
 const queue=uniqueRoots.map(root=>({path:root,depth:0}));
 const seen=new Set();
 const repositories={};
 const maxDepth=Number.isInteger(config.maxDepth)?Math.min(Math.max(0,config.maxDepth),8):DEFAULT_MAX_DEPTH;
 let visited=0,ignoredSymlinks=0,errors=0,truncated=false;
 while(queue.length){
  if(visited>=MAX_DIRS||Object.keys(repositories).length>=MAX_REPOS||Date.now()-began>MAX_MS){truncated=true;break;}
  const item=queue.shift();
  const key=process.platform==='win32'?item.path.toLowerCase():item.path;
  if(seen.has(key))continue;
  seen.add(key);visited++;
  if(isGitCheckout(item.path)){
   // Revalidate the canonical path. Junctions/mount aliases must never escape
   // a configured development root, even if the directory entry looked normal.
   let actual;try{actual=canonical(item.path);}catch{errors++;continue;}
   if(!uniqueRoots.some(root=>withinRoot(root,actual)))continue;
   const id=identifier(actual);
   // The operation handler independently checks git rev-parse --show-toplevel.
   repositories[id]={path:actual};
   continue;
  }
  if(item.depth>=maxDepth)continue;
  let names;
  try{names=fs.readdirSync(item.path,{withFileTypes:true});}catch{errors++;continue;}
  for(const entry of names){
   if(entry.isSymbolicLink()){ignoredSymlinks++;continue;}
   if(!entry.isDirectory()||IGNORE.has(entry.name.toLowerCase()))continue;
   queue.push({path:path.join(item.path,entry.name),depth:item.depth+1});
  }
 }
 return {repositories,roots:uniqueRoots,visited,ignoredSymlinks,errors,truncated,elapsedMs:Date.now()-began};
}
module.exports={scanRepositories,identifier,expandRoot,isGitCheckout};
