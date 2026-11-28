'use strict';
// Bounded owner-approved read of one caller-selected Windows source file.
// Not a sandbox. Standalone reads need fresh consent; an exact, local, short-lived
// grant can cover repeated preapproved read windows only.
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {requestExactApproval}=require('../ranked-exact-approval.cjs');
const requestLocalApproval=prompt=>requestExactApproval(prompt,'read_once');
const SCHEMA='maple.host-file-read/0.1';
const MAX_SOURCE_BYTES=262144;
const MAX_RETURN_BYTES=12288;
const MAX_LINES=120;
const EXTENSIONS=new Set([
  '.cjs','.mjs','.js','.jsx','.ts','.tsx','.json','.md','.txt','.ps1',
  '.py','.go','.rs','.java','.cs','.sql','.xml','.yaml','.yml','.toml',
  '.html','.css','.scss','.sh','.bat','.cmd','.ini','.conf','.csv','.log'
]);
const SENSITIVE=/(?:^\.env(?:\.|$)|^\.npmrc$|^\.pypirc$|^id_(?:rsa|ed25519)$|private.?key|credential|password|secret|(?:^|[-_.])tokens?(?:[-_.]|$))/i;
const PRIVATE_DIRS=new Set(['.ssh','.aws','.gnupg','.git']);
function receipt(status,reason,extra={}){
  return {schema:SCHEMA,status,reason,execution:'OWNER_APPROVED_FILE_READ',
    hostEnforcement:'NOT_ATTESTED',readOnly:true,...extra};
}
function valid(args){
  if(args===null||typeof args!=='object'||Array.isArray(args)||
      Object.getPrototypeOf(args)!==Object.prototype)return false;
  const keys=Object.keys(args);
  if(keys.some(k=>!['file','startLine','maxLines','grantId'].includes(k))||
      (Object.hasOwn(args,'grantId')&&
       (typeof args.grantId!=='string'||!/^[a-f0-9]{64}$/.test(args.grantId)))||
      !Object.hasOwn(args,'file')||
      typeof args.file!=='string'||args.file.length<4||args.file.length>500||
      /[\x00-\x1f\x7f]/.test(args.file))return false;
  const file=path.win32.normalize(args.file);
  const root=path.win32.parse(file).root;
  if(!/^[A-Za-z]:\\$/.test(root)||!path.win32.isAbsolute(file))return false;
  const segments=file.slice(root.length).split('\\');
  if(segments.some(s=>!s||s==='.'||s==='..'||PRIVATE_DIRS.has(s.toLowerCase())))return false;
  const name=segments.at(-1);
  if(SENSITIVE.test(name)||!EXTENSIONS.has(path.win32.extname(name).toLowerCase()))return false;
  const start=args.startLine??1, count=args.maxLines??60;
  return Number.isInteger(start)&&start>=1&&start<=100000 &&
    Number.isInteger(count)&&count>=1&&count<=MAX_LINES;
}
function verifyNoSymlinkAncestors(target){
  const normalized=path.win32.normalize(target);
  const root=path.win32.parse(normalized).root;
  if(!root)return false;
  const parts=normalized.slice(root.length).split('\\').filter(Boolean);
  let cur=root;
  for(const part of parts){
    cur=path.win32.join(cur,part);
    const st=fs.lstatSync(cur);
    if(st.isSymbolicLink())return false;
  }
  return true;
}
function inspect(file){
  try{
    const requested=path.win32.normalize(file);
    if(!verifyNoSymlinkAncestors(requested))return null;
    const canonical=fs.realpathSync.native(requested);
    // Fail closed on junctions, symlinks, substituted parent directories.
    if(path.win32.normalize(canonical).toLowerCase()!==requested.toLowerCase())
      return null;
    const stat=fs.lstatSync(requested);
    if(stat.isSymbolicLink()||!stat.isFile()||stat.nlink!==1||stat.size>MAX_SOURCE_BYTES)return null;
    return {requested,stat};
  }catch{return null;}
}
function sameFile(before,after){
  return before.size===after.size&&before.mtimeMs===after.mtimeMs&&
    (!before.ino||!after.ino||before.ino===after.ino)&&
    (!before.dev||!after.dev||before.dev===after.dev);
}
function createHostFileRead({approve=requestLocalApproval,grants=null}={}){
  let busy=false,epoch=0;
  async function handle(args){
    if(!valid(args))return receipt('BLOCKED','invalid_or_sensitive_file_request');
    const candidate=inspect(args.file);
    if(!candidate)return receipt('BLOCKED','file_unavailable_or_unsafe');
    if(busy)return receipt('BLOCKED','file_read_busy');
    const file=candidate.requested;
    const startLine=args.startLine??1,maxLines=args.maxLines??60;
    const requestId=createHash('sha256').update(JSON.stringify({
      file,startLine,maxLines,size:candidate.stat.size
    })).digest('hex');
    const message=[
      'MAPLE requests permission to READ a local Windows source file.',
      'The selected text will be sent to ChatGPT. It may contain private data.',
      'Approve only if you recognize this EXACT file and intended access.',
      'File: '+file,
      'Line range: '+startLine+' - '+(startLine+maxLines-1),
      'File size (bytes): '+candidate.stat.size,
      'Request SHA-256: '+requestId,
      'No standing grant. Select No to refuse.'
    ].join('\n');
    if(!args.grantId && message.length>3400)
      return receipt('BLOCKED','approval_preview_too_large');
    busy=true;const generation=epoch;
    try{
      if(args.grantId){
        if(!grants||typeof grants.consume!=='function')
          return receipt('BLOCKED','task_grants_unavailable',{executed:false});
      }else{
        let gate;
        try{gate=await approve(message);}catch{gate={status:'BLOCKED'};}
        if(gate?.status==='DENIED')
          return receipt('DENIED','owner_declined',{executed:false});
        if(gate?.status!=='APPROVED')
          return receipt('BLOCKED','local_approval_unavailable',{executed:false});
      }
      if(generation!==epoch)return receipt('BLOCKED','read_scope_revoked',{executed:false});
      // Revalidate after approval: the user must authorize the same file.
      const second=inspect(file);
      if(!second||!sameFile(candidate.stat,second.stat))
        return receipt('BLOCKED','file_changed_before_read');
      let bytes,fdStat;
      const fd=fs.openSync(file,'r');
      try{
        const before=fs.fstatSync(fd);
        if(!before.isFile()||before.nlink!==1||before.size>MAX_SOURCE_BYTES||
          !sameFile(second.stat,before))
          return receipt('BLOCKED','file_changed_before_read');
        bytes=fs.readFileSync(fd);
        const after=fs.fstatSync(fd);
        if(!sameFile(before,after)||after.nlink!==1||bytes.length!==after.size||
          bytes.length>MAX_SOURCE_BYTES)
          return receipt('BLOCKED','file_changed_during_read');
        if(path.win32.normalize(fs.realpathSync.native(file)).toLowerCase()!==file.toLowerCase())
          return receipt('BLOCKED','file_changed_during_read');
        fdStat=after;
      }finally{fs.closeSync(fd);}
      let sourceText;
      try{sourceText=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
      catch{return receipt('BLOCKED','not_utf8_text');}
      if(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(sourceText))
        return receipt('BLOCKED','non_text_control_character');
      const lines=sourceText.split(/\r?\n/);
      if(lines.at(-1)==='')lines.pop();
      if(startLine>lines.length)return receipt('BLOCKED','line_out_of_bounds');
      const selected=[];let total=0;
      for(const line of lines.slice(startLine-1,startLine-1+maxLines)){
        const next=Buffer.byteLength(line+'\n','utf8');
        if(next>MAX_RETURN_BYTES&&selected.length===0)
          return receipt('BLOCKED','line_too_large');
        if(total+next>MAX_RETURN_BYTES)break;
        selected.push(line);total+=next;
      }
      const nextLine=startLine+selected.length<=lines.length?
        startLine+selected.length:null;
      // Check exact approved path, line window and current full-file digest.
      // If a token is unknown, expired, revoked or the source changed,
      // never fall back to an invisible fresh permission.
      if(args.grantId&&!grants.consume(args.grantId,{
        file,startLine,maxLines,bytes,stat:fdStat
      }))return receipt('BLOCKED','task_grant_invalid_or_stale',{executed:false});
      return receipt('READONLY_OK',null,{
        file,sha256:createHash('sha256').update(bytes).digest('hex'),
        sourceBytes:bytes.length,totalLines:lines.length,startLine,
        returnedLines:selected.length,nextLine,
        sourceText:selected.join('\n'),sourceIsUntrusted:true,
        taskGrantUsed:Boolean(args.grantId)
      });
    }catch{return receipt('UNKNOWN','file_read_failed');}
    finally{busy=false;}
  }
  return {handle,revoke:()=>{epoch++}};
}
module.exports={createHostFileRead,valid,inspect,verifyNoSymlinkAncestors};
