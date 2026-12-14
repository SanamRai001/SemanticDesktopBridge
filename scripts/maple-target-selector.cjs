'use strict';
// Pure FMS worktree inventory/identity contract. No OS reads or code execution.
const path=require('node:path');
const ROOT_PARENT='d:\\projects';
const PATTERN=/^FMS(?:-[A-Za-z0-9][A-Za-z0-9_-]{0,75})?$/;
function parseWorktrees(raw){
 if(typeof raw!=='string'||!raw.length||raw.length>32768)return null;
 const entries=raw.trim().split(/\r?\n\r?\n/);
 if(entries.length<1||entries.length>40)return null;
 const out=[],seen=new Set();
 for(const part of entries){
  const fields=part.split(/\r?\n/);
  let physicalPath=null,head=null,branch=null,detached=false,skip=false;
  for(const line of fields){
   if(line.startsWith('worktree ')){if(physicalPath!==null)return null;physicalPath=line.slice(9);}
   else if(line.startsWith('HEAD ')){if(head!==null)return null;head=line.slice(5);}
   else if(line.startsWith('branch ')){if(branch!==null)return null;branch=line.slice(7);}
   else if(line==='detached')detached=true;
   else if(line==='prunable'||line.startsWith('prunable ')||line==='bare')skip=true;
   else if(line==='locked'||line.startsWith('locked '))skip=true;
   else return null;
  }
  if(!physicalPath||!head||!(/^[a-f0-9]{40}$/.test(head)||/^[a-f0-9]{64}$/.test(head)))return null;
  const native=path.win32.normalize(physicalPath.replace(/\//g,'\\'));
  if(path.win32.dirname(native).toLowerCase()!==ROOT_PARENT)return null;
  const checkout=path.win32.basename(native);
  if(!PATTERN.test(checkout)||seen.has(checkout.toLowerCase()))return null;
  if(detached&&branch!==null || !detached&&(!branch||!branch.startsWith('refs/heads/')))return null;
  if(branch!==null)branch=branch.slice('refs/heads/'.length);
  if(branch!==null&&(!branch||branch.length>180||/[\x00-\x1f\x7f]/.test(branch)))return null;
  seen.add(checkout.toLowerCase());
  if(!skip)out.push({checkout,branch,head,detached,path:native});
 }
 return out.length?out:null;
}
function selectWorktree(list,{checkout,expectedBranch,expectedHead}={}){
 const invalid=reason=>({status:'TARGET_BLOCKED',reason});
 if(!Array.isArray(list)||list.length===0)return invalid('inventory_unavailable');
 if(checkout===undefined&&expectedBranch===undefined&&expectedHead===undefined)
  return {status:'TARGET_SELECTION_REQUIRED',candidateCount:list.length,
   candidates:list.map(({checkout,branch,head,detached})=>({checkout,branch,head,detached}))};
 if(typeof checkout!=='string'||!PATTERN.test(checkout)||
    typeof expectedHead!=='string'||!(/^[a-f0-9]{40}$/.test(expectedHead)||/^[a-f0-9]{64}$/.test(expectedHead))||
    (expectedBranch!==null&&typeof expectedBranch!=='string'))return invalid('invalid_target_identity');
 const matches=list.filter(x=>x.checkout===checkout);
 if(matches.length!==1)return invalid('target_not_in_inventory');
 const target=matches[0];
 if(target.head!==expectedHead||target.branch!==expectedBranch)return {status:'TARGET_STALE',reason:'branch_or_head_changed'};
 return {status:'TARGET_MATCHED',target};
}
module.exports={parseWorktrees,selectWorktree};
