'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {randomBytes,createHash}=require('node:crypto');
const {MAX_TIMER_MS,MAX_LOG_BYTES,recordLogLimit}=require('./durable-job-limits.cjs');
const SCHEMA='maple.durable-job/0.1',MAX_JOB_MS=1800000,MAX_OUTPUT=65536;
const JOB_ID=/^[0-9a-f]{64}$/;
const TERMINAL=new Set(['SUCCEEDED','FAILED','CANCELLED','TIMED_OUT','UNKNOWN']);
const sha=x=>createHash('sha256').update(x).digest('hex');
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype;
const receipt=(status,reason=null,more={})=>Object.freeze({schema:'maple.host-job/0.1',status,reason,hostEnforcement:'NOT_ATTESTED',...more});
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function safeDirectory(dir,create=false){
 if(typeof dir!=='string'||!path.isAbsolute(dir)||dir.includes('\0')||dir.startsWith('\\\\'))throw Error('invalid_job_directory');
 if(create)fs.mkdirSync(dir,{recursive:true,mode:0o700});
 const stat=fs.lstatSync(dir);
 if(!stat.isDirectory()||stat.isSymbolicLink()||fs.realpathSync.native(dir).toLowerCase()!==path.resolve(dir).toLowerCase())throw Error('unsafe_job_directory');
 return dir;
}
function writeAtomic(file,value){
 const tmp=file+'.tmp-'+process.pid+'-'+randomBytes(8).toString('hex');
 try{
  fs.writeFileSync(tmp,JSON.stringify(value),{flag:'wx',mode:0o600});
  fs.renameSync(tmp,file);
 }finally{try{fs.unlinkSync(tmp)}catch{}}
}
function validateRecord(dir,x){
 if(!plain(x)||x.schema!==SCHEMA||!JOB_ID.test(x.jobId)||path.basename(dir)!==x.jobId||
    !Number.isFinite(x.created)||!Number.isInteger(x.timeoutMs)||x.timeoutMs<1000||x.timeoutMs>MAX_TIMER_MS||
    !Number.isInteger(x.stdoutBytes)||!Number.isInteger(x.stderrBytes)||
    !Number.isInteger(x.stdoutStored)||!Number.isInteger(x.stderrStored)||
    (!Number.isInteger(recordLogLimit(x))||recordLogLimit(x)<MAX_OUTPUT||recordLogLimit(x)>MAX_LOG_BYTES)||
    x.stdoutStored<0||x.stdoutStored>recordLogLimit(x)||x.stderrStored<0||x.stderrStored>recordLogLimit(x)||
    !/^(STARTING|RUNNING|STOPPING|SUCCEEDED|FAILED|CANCELLED|TIMED_OUT|UNKNOWN)$/.test(x.status))return null;
 return x;
}
function readRecord(dir){
 try{
  safeDirectory(dir);
  const file=path.join(dir,'state.json'),s=fs.lstatSync(file);
  if(!s.isFile()||s.isSymbolicLink()||s.size>8192)return null;
  return validateRecord(dir,JSON.parse(fs.readFileSync(file,'utf8')));
 }catch{return null;}
}
async function safeDirectoryAsync(dir){
 if(typeof dir!=='string'||!path.isAbsolute(dir)||dir.includes('\0')||dir.startsWith('\\\\'))throw Error('invalid_job_directory');
 const stat=await fs.promises.lstat(dir);
 if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('unsafe_job_directory');
 const real=await fs.promises.realpath(dir);
 if(real.toLowerCase()!==path.resolve(dir).toLowerCase())throw Error('unsafe_job_directory');
 return dir;
}
async function readRecordWithStatAsync(dir){
 try{
  await safeDirectoryAsync(dir);
  const file=path.join(dir,'state.json'),s=await fs.promises.lstat(file);
  if(!s.isFile()||s.isSymbolicLink()||s.size>8192)return null;
  const raw=await fs.promises.readFile(file,'utf8');
  const record=validateRecord(dir,JSON.parse(raw));
  return record?{record,mtimeMs:s.mtimeMs,size:s.size}:null;
 }catch{return null;}
}
async function readRecordAsync(dir){
 const res=await readRecordWithStatAsync(dir);
 return res?res.record:null;
}
function lockFile(root){return path.join(root,'active.lock')}
function releaseLock(root,id){
 const f=lockFile(root);
 try{if(fs.readFileSync(f,'utf8')===id)fs.unlinkSync(f)}catch{}
}
function cleanEnv(){
 const out={};
 for(const k of ['SystemRoot','WINDIR','TEMP','TMP','PATH','PATHEXT','LOCALAPPDATA','APPDATA','USERPROFILE','COMSPEC','PSModulePath']){
  const v=process.env[k];if(typeof v==='string'&&v.length<4096&&!v.includes('\0'))out[k]=v;
 }
 return out;
}
module.exports={fs,path,randomBytes,sha,plain,receipt,sleep,safeDirectory,safeDirectoryAsync,writeAtomic,readRecord,readRecordAsync,readRecordWithStatAsync,lockFile,releaseLock,cleanEnv,SCHEMA,MAX_JOB_MS,MAX_OUTPUT,JOB_ID,TERMINAL};
