'use strict';
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const sha=b=>createHash('sha256').update(b).digest('hex'),same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const allowed=/\.(?:js|jsx|ts|tsx|cjs|mjs|mts|cts|json|md|css|scss|html|yml|yaml|sql|txt|ps1|toml|xml|svg|vue|svelte|py|go|rs)$/i;
const forbidden=/(?:^\.|^(?:con|nul|prn|aux|com[1-9]|lpt[1-9])(?:\.|$)|secret|credential|password|token|api[-_]?key|private|node_modules|dist|build|coverage|certificates|certs|venv)/i;
function stagePin(root,args){
 try{
  if(!args||Object.getPrototypeOf(args)!==Object.prototype||Object.keys(args).some(k=>!['repo','paths','expectedBranch','expectedHead'].includes(k))||
  !Array.isArray(args.paths)||args.paths.length<1||args.paths.length>10||typeof args.expectedBranch!=='string'||!args.expectedBranch||['main','master','production','release'].includes(args.expectedBranch.toLowerCase())||!/^[a-f0-9]{40}$/.test(args.expectedHead??''))return null;
  if(args.paths.some(p=>typeof p!=='string')||new Set(args.paths.map(p=>p.toLowerCase())).size!==args.paths.length)return null;
  if(!path.isAbsolute(root)||!same(fs.realpathSync.native(root),path.resolve(root)))return null;
  const rows=[];
  for(const p of args.paths){
   if(p.length>240||!/^[A-Za-z0-9][A-Za-z0-9._/ -]*$/.test(p)||!allowed.test(p)||p.split('/').some(s=>!s||s.endsWith('.')||s.endsWith(' ')||forbidden.test(s)))return null;
   const file=path.resolve(root,...p.split('/')),rel=path.relative(root,file);
   if(!rel||rel.startsWith('..')||path.isAbsolute(rel)||!same(fs.realpathSync.native(file),file))return null;
   const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>1024*1024||!st.ino||!st.dev)return null;
   const fd=fs.openSync(file,'r');try{
    const matches=s=>s.isFile()&&s.nlink===1&&s.dev===st.dev&&s.ino===st.ino&&s.size===st.size&&s.mtimeMs===st.mtimeMs;
    if(!matches(fs.fstatSync(fd)))return null;
    const b=fs.readFileSync(fd);if(b.length!==st.size||!matches(fs.fstatSync(fd)))return null;
    const text=new TextDecoder('utf8',{fatal:true}).decode(b);if(text.includes('\0'))return null;
    rows.push([p,st.dev,st.ino,sha(b)]);
   }finally{fs.closeSync(fd)}
  }
  return sha(JSON.stringify([root,args.expectedBranch,args.expectedHead,rows]));
 }catch{return null}
}
module.exports={stagePin};
