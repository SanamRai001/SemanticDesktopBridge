'use strict';
// Explicit file-based execution recipe for the existing owner-approved
// maple_host_job route. Does not grant permission, install tools, or alter
// PowerShell execution policy. Keep the script content out of argv.
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {spawn}=require('node:child_process');
const {validArgv}=require('./command-input.cjs');
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const HASH=/^[a-f0-9]{64}$/;
function exactFile(file){
 if(typeof file!=='string'||!path.isAbsolute(file)||/[\0\r\n]/.test(file))throw Error('invalid_script_path');
 const absolute=path.resolve(file);
 const st=fs.lstatSync(absolute);
 if(!st.isFile()||st.isSymbolicLink()||!same(fs.realpathSync.native(absolute),absolute))
  throw Error('unsafe_script_file');
 return {absolute,st};
}
function verifyScript(file,expected){
 if(typeof expected!=='string'||!HASH.test(expected))throw Error('invalid_script_sha256');
 const {absolute,st}=exactFile(file);
 const fd=fs.openSync(absolute,'r');
 try{
  const before=fs.fstatSync(fd,{bigint:true});
  if(!before.isFile()||Number(before.dev)!==st.dev||Number(before.ino)!==st.ino)throw Error('script_changed');
  const hash=createHash('sha256'),buf=Buffer.allocUnsafe(64*1024);
  let n;
  while((n=fs.readSync(fd,buf,0,buf.length,null))>0)hash.update(buf.subarray(0,n));
  const after=fs.fstatSync(fd,{bigint:true});
  const latest=fs.lstatSync(absolute,{bigint:true});
  if(latest.isSymbolicLink()||!latest.isFile()||
     ['dev','ino','size','mtimeNs','ctimeNs'].some(k=>before[k]!==after[k]||after[k]!==latest[k])||
     !same(fs.realpathSync.native(absolute),absolute))throw Error('script_changed');
  if(hash.digest('hex')!==expected)throw Error('script_sha256_mismatch');
  return absolute;
 }finally{fs.closeSync(fd)}
}
function plan(interpreter,file,expected,args=[]){
 if(!Array.isArray(args)||!args.every(a=>typeof a==='string'))throw Error('invalid_script_arguments');
 const absolute=verifyScript(file,expected);
 let program,argv;
 if(interpreter==='node'&&/\.(?:cjs|mjs|js)$/i.test(absolute)){
  program=process.execPath;
  argv=[absolute,...args];
 }else if(interpreter==='powershell'&&process.platform==='win32'&&/\.ps1$/i.test(absolute)){
  const root=process.env.SystemRoot||'C:\\Windows';
  program=exactFile(path.join(root,'System32','WindowsPowerShell','v1.0','powershell.exe')).absolute;
  argv=['-NoProfile','-NonInteractive','-File',absolute,...args];
 }else throw Error('unsupported_script_interpreter');
 if(!validArgv(program,argv))throw Error('windows_command_budget_exceeded');
 return {program,args:argv};
}
function run(argv){
 let command;
 try{
  const [interpreter,file,hash,separator,...args]=argv;
  if(separator!=='--')throw Error('script_arguments_separator_required');
  command=plan(interpreter,file,hash,args);
 }catch(e){
  process.stderr.write('MAPLE_SCRIPT_BLOCKED '+(/^[a-z0-9_]{1,80}$/.test(e.message)?e.message:'script_preflight_failed')+'\n');
  process.exitCode=2;return;
 }
 const env={...process.env};
 for(const key of Object.keys(env))if(/SECRET|PASSWORD|TOKEN|API_KEY|PRIVATE_KEY|^MAPLE_DEV_.*APPROVED$/i.test(key))delete env[key];
 const child=spawn(command.program,command.args,{cwd:process.cwd(),env,stdio:'inherit',shell:false,windowsHide:true});
 child.once('error',()=>{process.stderr.write('MAPLE_SCRIPT_SPAWN_FAILED\n');process.exitCode=2});
 child.once('close',(code,signal)=>{if(process.exitCode!==2)process.exitCode=signal?1:(Number.isInteger(code)?code:1)});
}
if(require.main===module)run(process.argv.slice(2));
module.exports={plan,verifyScript};
