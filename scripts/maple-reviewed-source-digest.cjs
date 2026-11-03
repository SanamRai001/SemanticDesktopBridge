'use strict';
// Read-only content evidence for a fixed, internally reviewed file list.
// No user paths, network, index writes, Git object writes, or host grant.
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const FILE_LIMIT=24;
const MAX_FILE=1024*1024;
const MAX_TOTAL=4*1024*1024;
const NAME=/^[A-Za-z0-9_.\/-]{1,180}$/;
function reviewedDigest(root,files,statusRaw){
 try{
  if(typeof root!=='string'||!path.isAbsolute(root)||
     !Array.isArray(files)||files.length<1||files.length>FILE_LIMIT||
     typeof statusRaw!=='string'||statusRaw.length>65536)return null;
  const base=fs.realpathSync.native(root);
  const paths=[],entries=[],seen=new Set();
  let bytes=0;
  for(const rel of files){
   if(typeof rel!=='string'||!NAME.test(rel)||rel.startsWith('/')||
      rel.split('/').some(p=>p==='.'||p==='..'||p==='')||seen.has(rel))return null;
   seen.add(rel);
   const filename=path.join(base,...rel.split('/'));
   if(!fs.existsSync(filename)){entries.push([rel,'MISSING']);continue;}
   const target=fs.realpathSync.native(filename);
   if(!target.toLowerCase().startsWith(base.toLowerCase()+path.sep))return null;
   const stat=fs.lstatSync(filename);
   if(!stat.isFile()||stat.size>MAX_FILE||bytes+stat.size>MAX_TOTAL)return null;
   bytes+=stat.size;
   paths.push(rel);entries.push([rel,'PRESENT']);
  }
  const proc=spawnSync('git',['-C',base,'hash-object','--no-filters','--stdin-paths'],{
   input:paths.join('\n')+(paths.length?'\n':''),
   encoding:'utf8',shell:false,windowsHide:true,timeout:8000,maxBuffer:4096,
   env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0'}
  });
  if(proc.status!==0||proc.error||proc.signal||typeof proc.stdout!=='string')return null;
  const hashes=proc.stdout.trim()?proc.stdout.trim().split(/\r?\n/):[];
  if(hashes.length!==paths.length||hashes.some(h=>!(/^[a-f0-9]{40}$/.test(h)||/^[a-f0-9]{64}$/.test(h))))return null;
  let i=0;
  for(const entry of entries)if(entry[1]==='PRESENT')entry[1]=hashes[i++];
  const fingerprint=createHash('sha256')
   .update('maple.reviewed-files/1\0').update(statusRaw,'utf8')
   .update('\0').update(JSON.stringify(entries)).digest('hex');
  return {fingerprint,filesReviewed:files.length,filesHashed:paths.length,
   bytesBudgeted:bytes,method:'GIT_NO_FILTERS_REVIEWED_FILES_V1',
   coverage:'REVIEWED_FMS_FILES_AND_GIT_STATUS_ONLY'};
 }catch{return null;}
}
module.exports={reviewedDigest};
