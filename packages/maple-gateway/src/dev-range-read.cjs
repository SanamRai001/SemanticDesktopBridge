'use strict';
// Bounded read-only snapshot pages; caller must validate repository/path first.
// No new file permission, edit authority, or arbitrary binary read.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const MAX_FILE=8*1024*1024,MAX_PAGE=16384;
const int=(v,a,b)=>Number.isSafeInteger(v)&&v>=a&&v<=b;
const fail=reason=>({status:'BLOCKED',reason});
const hash=b=>createHash('sha256').update(b).digest('hex');
const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
function safePath(root,abs){
 const real=fs.realpathSync.native(root),rel=path.relative(root,abs);
 if(!rel||rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel))throw Error('range_path_unverified');
 let p=root;for(const part of rel.split(path.sep)){p=path.join(p,part);const s=fs.lstatSync(p);if(s.isSymbolicLink())throw Error('symlink_file')}
 const canonical=fs.realpathSync.native(abs),expected=path.join(real,rel);
 if(process.platform==='win32'?canonical.toLowerCase()!==expected.toLowerCase():canonical!==expected)throw Error('range_path_unverified');
}
function snapshot(root,abs){
 safePath(root,abs);
 const initial=fs.lstatSync(abs,{bigint:true});
 if(!initial.isFile()||initial.size>BigInt(MAX_FILE))throw Error('file_too_large_or_not_regular');
 const fd=fs.openSync(abs,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
 try{
  const before=fs.fstatSync(fd,{bigint:true});
  if(!same(initial,before)||!before.isFile())throw Error('file_changed_during_read');
  const buf=Buffer.alloc(Number(before.size));let n=0;
  while(n<buf.length){const count=fs.readSync(fd,buf,n,buf.length-n,n);if(!count)throw Error('file_changed_during_read');n+=count}
  const after=fs.fstatSync(fd,{bigint:true});
  safePath(root,abs);
  if(!same(before,after)||!same(after,fs.lstatSync(abs,{bigint:true})))throw Error('file_changed_during_read');
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(buf);
  if(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text))throw Error('binary_file');
  return buf;
 }finally{fs.closeSync(fd)}
}
function rangeRead(root,abs,args){
 const lineMode=args.startLine!==undefined||args.endLine!==undefined;
 const byteMode=args.offset!==undefined;
 const maxBytes=args.maxBytes??MAX_PAGE;
 if((lineMode&&byteMode)||(!lineMode&&!byteMode)||!int(maxBytes,4,MAX_PAGE)||
  (args.expectedSha256!==undefined&&(typeof args.expectedSha256!=='string'||!/^[a-f0-9]{64}$/.test(args.expectedSha256)))||
  (lineMode&&(!int(args.startLine,1,MAX_FILE+1)||!int(args.endLine??args.startLine+199,args.startLine,Math.min(MAX_FILE+1,args.startLine+499))))||
  (byteMode&&!int(args.offset,0,MAX_FILE)))return fail('invalid_range');
 // Explicit continuation must use the hash from the initial page.
 if(byteMode&&args.offset>0&&!args.expectedSha256)return fail('expected_sha256_required');
 try{
  const b=snapshot(root,abs),sha256=hash(b);
  if(args.expectedSha256!==undefined&&args.expectedSha256!==sha256)return fail('file_changed_since_read');
  let start=byteMode?args.offset:0,limit=b.length,totalLines=b.length===0?0:1,startFound=!lineMode||args.startLine===1;
  const requestedEnd=lineMode?(args.endLine??args.startLine+199):null;
  let lineLimitFound=false;
  for(let i=0;i<b.length;i++)if(b[i]===10){
   if(lineMode&&totalLines===requestedEnd&&!lineLimitFound){limit=i+1;lineLimitFound=true}
   if(i+1<b.length){totalLines++;if(lineMode&&totalLines===args.startLine){start=i+1;startFound=true}}
  }
  if(lineMode&&(!startFound||args.startLine>totalLines))return fail('line_out_of_bounds');
  if(start>b.length)return fail('offset_out_of_bounds');
  const continuation=i=>i<b.length&&(b[i]&0xc0)===0x80;
  if(continuation(start))return fail('offset_not_utf8_boundary');
  let end=Math.min(limit,start+maxBytes);
  while(end>start&&continuation(end))end--;
  if(end===start&&start<limit)return fail('page_too_small');
  const content=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(b.subarray(start,end));
  return {status:'OK',sha256,bytes:b.length,content,truncated:end<b.length,range:{mode:lineMode?'lines':'bytes',startOffset:start,endOffset:end,nextOffset:end<b.length?end:null,requestedEndOffset:limit,rangeComplete:end===limit,eof:end===b.length,totalLines,returnedBytes:end-start,maxBytes,maxFileBytes:MAX_FILE,expectedSha256RequiredForContinuation:true}};
 }catch(e){const safe=['file_too_large_or_not_regular','file_changed_during_read','range_path_unverified','symlink_file','binary_file','ENOENT','EACCES'];return fail(safe.includes(e.code||e.message)?e.code||e.message:'source_unavailable')}
}
module.exports={rangeRead,MAX_FILE,MAX_PAGE};
