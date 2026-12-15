'use strict';
// Legacy permission tiers are separate from canonical action risk ranks.
// Classification is SOURCE-ONLY, not a permission grant; broker instances must
// explicitly allowlist actions and the host must supply independently approved scope.
// Never expose a remote tool that accepts a caller-supplied scope as authority.
const {performance}=require('node:perf_hooks');

const RANK=Object.freeze({OBSERVE:1,DEVELOP:2,OPERATE:3,CRITICAL:4});
const CATALOG=Object.freeze({
 'repository.read':{rank:RANK.OBSERVE,kind:'repository'},
 'source.read':{rank:RANK.OBSERVE,kind:'repository',path:true},
 'source.edit':{rank:RANK.DEVELOP,kind:'repository',path:true},
 'tests.run':{rank:RANK.DEVELOP,kind:'repository'},
 'git.stage':{rank:RANK.DEVELOP,kind:'repository'},
 // Opt-in Rank 2 Git capabilities on non-protected branches only.
 // Protected branches (main, master, production, release, release/*) and force pushes remain blocked.
 'git.commit':{rank:RANK.DEVELOP,kind:'repository'},
 'git.push_review':{rank:RANK.DEVELOP,kind:'repository'},
 'process.start_owned':{rank:RANK.OPERATE,kind:'owned_process'},
 'process.stop_owned':{rank:RANK.OPERATE,kind:'owned_process'},
 // Exact foreground window only; action-granting remains host-owned.
 'desktop.inspect':{rank:RANK.OBSERVE,kind:'desktop_window'},
 'browser.public_open':{rank:RANK.OPERATE,kind:'browser_session'},
 'browser.existing_session':{rank:RANK.OPERATE,kind:'browser_session'},
 'desktop.toggle_checkbox':{rank:RANK.OPERATE,kind:'desktop_window'},
 'desktop.set_nonsecret_text':{rank:RANK.OPERATE,kind:'desktop_window'},
 // These are only classifications. No implementation can auto-execute them.
 'git.force_push':{rank:RANK.CRITICAL,kind:'repository'},
 'repository.delete':{rank:RANK.CRITICAL,kind:'repository'},
 'system.format_drive':{rank:RANK.CRITICAL,kind:'device'},
 'system.disable_security':{rank:RANK.CRITICAL,kind:'device'},
 'system.shutdown':{rank:RANK.CRITICAL,kind:'device'},
 'backup.delete':{rank:RANK.CRITICAL,kind:'backup'},
 'database.destroy_production':{rank:RANK.CRITICAL,kind:'database'},
 'deployment.production':{rank:RANK.CRITICAL,kind:'deployment'}
});
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&
 Object.getPrototypeOf(x)===Object.prototype;
const exact=(x,keys)=>plain(x)&&
 Object.keys(x).sort().join(',')===[...keys].sort().join(',');
const ID=/^[a-z0-9][a-z0-9_-]{0,89}$/;
const REF=/^[a-z0-9][a-z0-9._/-]{0,100}$/i;
const SAFE_PATH=/^[a-z0-9][a-z0-9._/-]{0,239}$/i;
const SAFE_SOURCE_EXT=/\.(?:md|txt|json|js|jsx|ts|tsx|cjs|mjs|yml|yaml|css|html|ps1|py|go|rs)$/i;
function safeParts(x){
 return !x.includes('..')&&!x.includes('//')&&
 x.split('/').every(p=>p!=='.'&&p!=='..'&&!p.endsWith('.')&&!p.endsWith('.lock'));
}
function validResource(r){
 if(!plain(r)||!['repository','owned_process','desktop_window','browser_session','device','backup','database','deployment'].includes(r.kind))
  return false;
 if(r.kind==='repository'){
  return exact(r,['kind','id','branch'])&&typeof r.id==='string'&&ID.test(r.id)&&
   typeof r.branch==='string'&&REF.test(r.branch)&&safeParts(r.branch);
 }
 return exact(r,['kind','id'])&&typeof r.id==='string'&&ID.test(r.id);
}
function validPath(p){
 return typeof p==='string'&&SAFE_PATH.test(p)&&SAFE_SOURCE_EXT.test(p)&&safeParts(p)&&
 !p.split('/').some(part=>/^(?:\.git|\.ssh|node_modules|con|nul|prn|aux|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)||
 /^(?:\.env(?:\.|$)|\.npmrc$)/i.test(part)||
 /(?:secret|credential|password|token|api[-_]?key|private[-_]?key)/i.test(part));
}
function validScope(s){
 if(!exact(s,['rank','resource','paths','expiresAt','revoked'])||
  !Number.isInteger(s.rank)||s.rank<1||s.rank>3||
  !validResource(s.resource)||!Array.isArray(s.paths)||
  s.paths.length>20||!s.paths.every(validPath)||
  new Set(s.paths.map(x=>x.toLowerCase())).size!==s.paths.length||
  !Number.isFinite(s.expiresAt)||s.expiresAt<0||typeof s.revoked!=='boolean')
  return false;
 return s.resource.kind==='repository'||s.paths.length===0;
}
function decision(status,reason,requiredRank=null){
 return Object.freeze({schema:'maple.permission-ranks/0.1',status,reason,requiredRank,
  hostEnforcement:'NOT_ATTESTED'});
}
function createRankPolicy({now=()=>performance.now()}={}){
 function evaluate(request,scope){
  if(!exact(request,['action','resource','path'])||
   typeof request.action!=='string'||!validResource(request.resource)||
   !(request.path===null||validPath(request.path)))
   return decision('DENY','invalid_request');
  const rule=CATALOG[request.action];
  if(!rule)return decision('DENY','unknown_action');
  if(rule.kind!==request.resource.kind)return decision('DENY','resource_kind_mismatch');
  if(rule.path&&request.path===null)return decision('DENY','path_required');
  if(!rule.path&&request.path!==null)return decision('DENY','unexpected_path');
  if(rule.rank===RANK.CRITICAL)
   return decision('ASK_CRITICAL','exact_action_approval_required',RANK.CRITICAL);
  if(request.resource.kind==='repository'&&rule.rank>=RANK.DEVELOP&&
   (['main','master','production','release'].includes(request.resource.branch.toLowerCase())||
    request.resource.branch.toLowerCase().startsWith('release/')))
   return decision('DENY','protected_branch');
  if(scope===null||scope===undefined)return decision('ASK_RANK','owner_rank_grant_required',rule.rank);
  if(!validScope(scope))return decision('DENY','invalid_trusted_scope');
  if(scope.revoked)return decision('DENY','grant_revoked');
  if(now()>=scope.expiresAt)return decision('DENY','grant_expired');
  if(scope.resource.kind!==request.resource.kind||scope.resource.id!==request.resource.id||
   (scope.resource.kind==='repository'&&scope.resource.branch!==request.resource.branch))
   return decision('DENY','resource_out_of_scope');
  if(scope.rank<rule.rank)return decision('ASK_RANK','insufficient_rank',rule.rank);
  if(rule.path&&!scope.paths.includes(request.path))
   return decision('DENY','path_out_of_scope');
  if(rule.rank>=RANK.DEVELOP&&scope.resource.kind==='repository'&&scope.paths.length===0)
   return decision('DENY','file_scope_required');
  return decision('ALLOW','trusted_scope_matches',rule.rank);
 }
 return Object.freeze({evaluate});
}
module.exports={RANK,CATALOG,createRankPolicy,validResource,validScope};
