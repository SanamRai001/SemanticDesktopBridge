'use strict';
// Git porcelain-v2/-z metadata only. Never emit repository filenames or commit messages.
// @see https://git-scm.com/docs/git-status#_porcelain_format_version_2
function parseGitStatus(raw){
 if(typeof raw!=='string'||raw.length===0||raw.length>65536)return null;
 // In Git's -z mode BOTH branch headers and status records are NUL-delimited.
 const records=raw.split('\0');
 if(records.at(-1)==='')records.pop();
 let oid=null,branch=null,i=0;
 for(;i<records.length&&records[i].startsWith('# ');i++){
  const header=records[i];
  if(header.startsWith('# branch.oid ')){
   if(oid!==null)return null;
   oid=header.slice('# branch.oid '.length);
  }else if(header.startsWith('# branch.head ')){
   if(branch!==null)return null;
   branch=header.slice('# branch.head '.length);
  }
 }
 const unborn=oid==='(initial)',detached=branch==='(detached)';
 if((!unborn&&!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(oid||''))||
    typeof branch!=='string'||branch.length===0||branch.length>120||
    /[\x00-\x1f\x7f]/.test(branch))return null;
 let changedEntries=0;
 for(;i<records.length;i++){
  const r=records[i];
  if(!r)return null;
  const type=r.slice(0,2);
  if(!['1 ','2 ','u ','? '].includes(type))return null;
  changedEntries++;
  if(type==='2 '){
   if(++i>=records.length||!records[i])return null;
   // A renamed/copied record's second pathname is NOT a second changed entry.
  }
 }
 return {branch,head:unborn?null:oid,unborn,detached,changedEntries,clean:changedEntries===0};
}
module.exports={parseGitStatus};
