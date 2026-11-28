'use strict';
// Job-scoped public/nonsecret input. No inheritance of arbitrary host secrets.
// Name checks are defense in depth, not a way to identify secrets in values.
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype;
const protectedName=/^(?:PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|TEMP|TMP|LOCALAPPDATA|APPDATA|USERPROFILE|HOME|HOMEDRIVE|HOMEPATH|COMSPEC|PSMODULEPATH|PROGRAMFILES|PROGRAMDATA|NODE_OPTIONS|NODE_PATH|PYTHONPATH|PYTHONHOME|LD_.*|DYLD_.*|MAPLE_.*|CONTROL_PLANE_.*)$/i;
const sensitiveName=/(?:SECRET|PASSW(?:ORD|D)|TOKEN|CREDENTIAL|PRIVATE_KEY|API_?KEY|ACCESS_?KEY|AUTH|COOKIE|DATABASE_URL|CONNECTION_STRING)/i;
const hasContext=x=>plain(x)&&Object.hasOwn(x,'context');
function safeText(s,max,multiline=false){
 return typeof s==='string'&&Buffer.byteLength(s,'utf8')<=max&&Buffer.from(s,'utf8').toString('utf8')===s&&!(multiline?/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/:/[\x00-\x1f\x7f]/).test(s);
}
function validContext(x){
 if(!plain(x)||!Object.keys(x).length||Object.keys(x).some(k=>!['env','stdinText'].includes(k)))return false;
 if(Object.hasOwn(x,'stdinText')&&!safeText(x.stdinText,4096,true))return false;
 if(Object.hasOwn(x,'env')){
  if(!Array.isArray(x.env)||x.env.length>16)return false;
  const seen=new Set();let bytes=0;
  for(const e of x.env){
   if(!plain(e)||Object.keys(e).sort().join(',')!=='name,value'||typeof e.name!=='string'||!/^[A-Z][A-Z0-9_]{0,63}$/.test(e.name)||protectedName.test(e.name)||sensitiveName.test(e.name)||seen.has(e.name)||!safeText(e.value,512))return false;
   seen.add(e.name);bytes+=Buffer.byteLength(e.name+e.value,'utf8');if(bytes>4096)return false;
  }
 }
 return true;
}
function mergeEnvironment(base,context){
 if(context===undefined)return base;
 if(!validContext(context))throw Error('invalid_job_context');
 const env={...base};
 for(const {name,value} of context.env??[]){
  for(const key of Object.keys(env))if(key.toUpperCase()===name)delete env[key];
  env[name]=value;
 }
 return env;
}
function contextPreview(x){
 if(!hasContext(x))return '';
 if(!validContext(x.context))throw Error('invalid_job_context');
 return '\nJob-specific NONSECRET input (exact one-run review; values may be retained in launch records until consumed, and echoed by the command): '+JSON.stringify(x.context)+'\nDo not approve credentials or secret data. Input is delivered as UTF-8 and stdin closes after the supplied text.';
}
module.exports={hasContext,validContext,mergeEnvironment,contextPreview};
