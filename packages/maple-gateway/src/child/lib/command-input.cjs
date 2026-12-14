'use strict';
// Windows CreateProcessW's command line limit is 32,767 UTF-16 units including NUL.
// Match the conservative quoted argv form used by Node/libuv (no shell).
const MAX_COMMAND_UNITS=32767;
const MAX_APPROVAL_PREVIEW=131072;
function quotedUnits(value){
  if(value.length===0)return 2;
  if(!/[ \t"]/.test(value))return value.length;
  let n=2,slashes=0;
  for(let i=0;i<value.length;i++){
    const c=value[i];
    if(c==='\\'){slashes++;continue;}
    n+=c==='"'?2*slashes+2:slashes+1;
    slashes=0;
  }
  return n+2*slashes;
}
function commandUnits(program,args){
  if(typeof program!=='string'||!Array.isArray(args))return Infinity;
  // Always quote the executable conservatively, including the terminating NUL.
  let n=Math.max(program.length+2,quotedUnits(program))+1;
  for(const arg of args){
    if(typeof arg!=='string'||/[\0\x01-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(arg))return Infinity;
    n+=1+quotedUnits(arg);
    if(n>MAX_COMMAND_UNITS)return n;
  }
  return n;
}
function validArgv(program,args){
  return commandUnits(program,args)<=MAX_COMMAND_UNITS;
}
module.exports={MAX_COMMAND_UNITS,MAX_APPROVAL_PREVIEW,quotedUnits,commandUnits,validArgv};
