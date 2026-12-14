'use strict';
// Host-only rank grants. A rank is never an OS sandbox or a resource grant.
// No caller-supplied requester IDs, scope keys, decisions, or approval flags.
//
// Reusable grants are keyed by (verified requester principal, scope key). Each
// broker instance still declares its own reviewed action set; a broad default
// would silently opt new brokers into Git publication, process, and desktop
// actions. Grant storage is bounded and process-only: MAX_GRANTS total and
// MAX_GRANTS_PER_PRINCIPAL per requester. Expired grants are evicted lazily;
// a live grant is never evicted to make room.
const {createHash}=require('node:crypto');
const {performance}=require('node:perf_hooks');
const {CATALOG,createRankPolicy,RANK}=require('./permission-ranks.cjs');
const {requestRankApproval}=require('./local-rank-approval.cjs');

const SCHEMA='maple.rank-wide-broker/0.3';
// Reuseable rank TTLs. Rank 2 (Development) is 8 hours, the approved workspace
// session lifetime; it is additionally bounded by owner-session expiry at the
// minting layer (workspace-grant/control-api).
const MAX_TTL_MS=Object.freeze({1:8*60*60*1000,2:8*60*60*1000,3:30*60*1000});
const RANKS=Object.freeze({1:'Observe',2:'Develop',3:'Operate'});
const MAX_GRANTS=64;
const MAX_GRANTS_PER_PRINCIPAL=8;
const validRequester=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{16,128}$/.test(x);
const sha=x=>createHash('sha256').update(x).digest('hex');
const pin=()=>sha(JSON.stringify(CATALOG));
const result=(status,reason=null,fields={})=>Object.freeze({
  schema:SCHEMA,status,reason,persistence:'PROCESS_ONLY',
  hostEnforcement:'NOT_ATTESTED',...fields
});
const defaultScope=request=>JSON.stringify(request.resource);
// Canonical serialization of a repository workspace for the Development broker.
// The grant key is the repository only (never the branch): ordinary branch
// switching must not invalidate the grant; live branch/HEAD are revalidated per
// operation by the dispatcher's target/lookup checks.
const repositoryScopeKey=repoId=>JSON.stringify({kind:'repository',id:repoId});

function createRankWideBroker({
  approve=requestRankApproval,resolveRequester=null,authorizeTarget,
  scopeForRequest=defaultScope,eligibleActions,
  now=()=>performance.now(),
  maxGrants=MAX_GRANTS,maxGrantsPerPrincipal=MAX_GRANTS_PER_PRINCIPAL
}={}){
  if(typeof approve!=='function'||typeof authorizeTarget!=='function'||
    typeof scopeForRequest!=='function'||typeof now!=='function'||
    (resolveRequester!==null&&typeof resolveRequester!=='function')||
    !Array.isArray(eligibleActions)||!eligibleActions.length||
    new Set(eligibleActions).size!==eligibleActions.length||
    eligibleActions.some(a=>!Object.hasOwn(CATALOG,a)||CATALOG[a].rank===RANK.CRITICAL))
    throw TypeError('trusted_host_callbacks_required');
  const policy=createRankPolicy({now});
  const catalogPin=pin();
  const allowed=new Set(eligibleActions);
  const actionPin=sha(JSON.stringify([...allowed].sort()));
  // principalKey -> grant (immutable)
  const grants=new Map();
  // pendingKey -> {at}
  const pending=new Map();
  let epoch=0,terminated=false,lastGrantChange='GATEWAY_STARTED',grantEpoch=0;
  const principalKey=(id,key)=>id+'\0'+key;
  const pendKey=(id,key,action)=>principalKey(id,key)+'\0'+action;
  function bumpGrantEpoch(){grantEpoch++;}

  function clear(reason){
    const had=grants.size>0;
    grants.clear();
    if(had)lastGrantChange=reason;
    bumpGrantEpoch();
  }
  function expire(){
    let removed=false;
    for(const [k,g] of grants){
      if(now()>=g.expiresAt||pin()!==g.catalogPin||sha(JSON.stringify([...allowed].sort()))!==g.actionPin){
        grants.delete(k);removed=true;
      }
    }
    if(removed){lastGrantChange='EXPIRED';bumpGrantEpoch();}
  }
  // Insert honoring bounds. Expired grants are evicted first; a live grant is
  // never evicted. Returns true on success, false when the budget is exhausted.
  function putGrant(g){
    expire();
    if(grants.size>=maxGrants)return false;
    let per=0;
    for(const [,x] of grants)if(x.principal===g.principal)per++;
    if(per>=maxGrantsPerPrincipal)return false;
    grants.set(principalKey(g.principal,g.key),g);
    lastGrantChange='GRANTED';
    bumpGrantEpoch();
    return true;
  }

  async function requester(){
    if(!resolveRequester)return null;
    try{const id=await resolveRequester();return validRequester(id)?id:null;}
    catch{return null;}
  }
  async function targetAllowed(request){
    try{return await authorizeTarget(Object.freeze({...request}))===true;}
    catch{return false;}
  }
  function scope(request){
    try{
      const key=scopeForRequest(Object.freeze({...request}));
      return typeof key==='string'&&key.length>0&&key.length<=512?sha(key):null;
    }catch{return null;}
  }
  function classified(request){
    const verdict=policy.evaluate(request,null);
    if(verdict.status!=='ASK_RANK')return verdict;
    if(!allowed.has(request.action))return {status:'DENY',reason:'feature_not_integrated'};
    return verdict;
  }
  const actionsForRank=rank=>[...allowed].filter(a=>CATALOG[a].rank<=rank).sort();

  async function check(request){
    if(terminated)return result('BLOCKED','broker_shutdown');
    const classifiedResult=classified(request);
    if(classifiedResult.status!=='ASK_RANK')return result(classifiedResult.status,classifiedResult.reason);
    if(!await targetAllowed(request))return result('DENY','target_policy_refused');
    expire();
    if(grants.size===0)return result('ASK_RANK','rank_approval_required',
      {requiredRank:classifiedResult.requiredRank});
    const id=await requester();
    expire();
    if(terminated||grants.size===0)return result('BLOCKED','grant_changed_during_check');
    const key=scope(request);
    if(!id||!key)return result('ASK_RANK','requester_identity_unverified_or_changed',
      {requiredRank:classifiedResult.requiredRank});
    const grant=grants.get(principalKey(id,key));
    if(!grant)return result('ASK_RANK','rank_approval_required',
      {requiredRank:classifiedResult.requiredRank});
    if(grant.rank<classifiedResult.requiredRank||!grant.actions.includes(request.action))
      return result('ASK_RANK','insufficient_rank',
        {requiredRank:classifiedResult.requiredRank});
    if(pin()!==catalogPin||sha(JSON.stringify([...allowed].sort()))!==actionPin){
      clear('CATALOG_CHANGED');return result('BLOCKED','catalog_changed');
    }
    // Live revalidation of the request's branch/HEAD happens in targetAllowed (per
    // operation); here we only touch the immutable grant record.
    return result('ALLOW','rank_wide_grant_active',
      {approvalMode:'RANK',rank:grant.rank,expiresInMs:Math.max(0,Math.floor(grant.expiresAt-now()))});
  }

  async function authorize(request,{ttlMs,rankOnly=false}={}){
    if(terminated)return result('BLOCKED','broker_shutdown');
    const classification=classified(request);
    if(classification.status!=='ASK_RANK')return result(classification.status,classification.reason);
    const cached=await check(request);
    if(cached.status!=='ASK_RANK')return cached;
    const id=await requester();
    const key=scope(request);
    if(!id||!key)return result('BLOCKED','trusted_requester_binding_required');
    const pk=pendKey(id,key,request.action);
    if(pending.has(pk))return result('BLOCKED','approval_busy');
    // Reserve before any await: concurrent identical requests cannot both enter a dialog.
    pending.set(pk,{at:now()});const startEpoch=epoch;
    try{
      const latest=await check(request);
      if(terminated||startEpoch!==epoch)return result('BLOCKED','revoked_during_approval');
      if(latest.status!=='ASK_RANK')return latest;
      if(!await targetAllowed(request))return result('DENY','target_policy_refused');
      if(scope(request)!==key)return result('DENY','workspace_scope_unavailable');
      const rank=classification.requiredRank;
      const ttl=ttlMs===undefined?MAX_TTL_MS[rank]:ttlMs;
      if(!Number.isInteger(ttl)||ttl<1000||ttl>MAX_TTL_MS[rank])return result('DENY','invalid_ttl');
      const actions=actionsForRank(rank);
      const choice=await approve(Object.freeze({
        rank,rankName:RANKS[rank],durationMs:ttl,
        canRemember:true,rankOnly,actions:Object.freeze(actions),
        // No disclosure of raw resource paths or secrets in generic dialog.
        workspaceLabel:request.resource.kind==='repository'?
          'Repository '+request.resource.id+' / '+request.resource.branch:
          request.resource.kind+' / '+request.resource.id,
        note:'Resource restrictions still apply. Critical operations are always separate.'
      }));
      if(terminated||startEpoch!==epoch)return result('BLOCKED','revoked_during_approval');
      if(choice?.status==='DENIED')return result('DENIED','owner_declined');
      if(!await targetAllowed(request)||scope(request)!==key)
        return result('DENY','target_changed_after_approval');
      if(choice?.status==='ALLOW_ONCE'){
        if(rankOnly)return result('BLOCKED','rank_renewal_requires_rank_choice');
        if(await requester()!==id)return result('BLOCKED','requester_changed_after_approval');
        if(terminated||startEpoch!==epoch)return result('BLOCKED','revoked_during_approval');
        return result('ALLOW','one_action_approved',
          {approvalMode:'ONCE',action:request.action});
      }
      if(choice?.status!=='ALLOW_RANK')return result('BLOCKED','local_approval_unavailable');
      if(await requester()!==id)return result('BLOCKED','trusted_requester_binding_required');
      if(terminated||startEpoch!==epoch)return result('BLOCKED','revoked_during_approval');
      if(pin()!==catalogPin)return result('BLOCKED','action_catalog_changed');
      const grant=Object.freeze({principal:id,key,rank,
        repoId:request.resource?.kind==='repository'?request.resource.id:null,
        actions:Object.freeze(actions),expiresAt:now()+ttl,
        catalogPin,actionPin,createdAt:now(),lastUsedAt:now()});
      if(!putGrant(grant))return result('BLOCKED','grant_budget_exhausted');
      return result('ALLOW','rank_wide_granted',
        {approvalMode:'RANK',rank,eligibleActions:actions.length,expiresInMs:ttl});
    }catch{return result('BLOCKED','local_approval_failed');}
    finally{pending.delete(pk);}
  }

  function revokeAll(){
    epoch++;const hadGrant=grants.size>0;
    clear(terminated?'GATEWAY_SHUTDOWN':'REVOKED');
    return result('REVOKED',null,{hadGrant});
  }
  function revokePrincipal(principal){
    if(!validRequester(principal))return result('REVOKED',null,{hadGrant:false});
    let removed=0;
    for(const [k,g] of grants)if(g.principal===principal){grants.delete(k);removed++;}
    if(removed){lastGrantChange='REQUESTER_REVOKED';bumpGrantEpoch();}
    return result('REVOKED',null,{hadGrant:removed>0});
  }
  function revokeScope(principal,key){
    if(!validRequester(principal)||typeof key!=='string')return result('REVOKED',null,{hadGrant:false});
    const k=principalKey(principal,key);
    const had=grants.has(k);
    if(had){grants.delete(k);lastGrantChange='WORKSPACE_REVOKED';bumpGrantEpoch();}
    return result('REVOKED',null,{hadGrant:had});
  }
  // Mint a reusable workspace grant on behalf of an owner consent decision (Control
  // Center flow). The owner dialog IS the approval; no second prompt is shown. This
  // is the only entry point that creates a grant without an interactive approve().
  function mintWorkspaceGrant({principal,repoId,clientId=null,rank=2,ttlMs}={}){
    if(terminated)return result('BLOCKED','broker_shutdown');
    if(!validRequester(principal)||typeof repoId!=='string'||!repoId||repoId.length>90)
      return result('DENY','invalid_mint_request');
    if(!Number.isInteger(rank)||rank<1||rank>3||rank===RANK.CRITICAL)
      return result('DENY','invalid_rank');
    const ttl=ttlMs===undefined?MAX_TTL_MS[rank]:ttlMs;
    if(!Number.isInteger(ttl)||ttl<1000||ttl>MAX_TTL_MS[rank])return result('DENY','invalid_ttl');
    const actions=actionsForRank(rank);
    if(!actions.length)return result('DENY','no_eligible_actions');
    const g=Object.freeze({principal,key:sha(repositoryScopeKey(repoId)),repoId,rank,
      clientId:typeof clientId==='string'?clientId:null,
      actions:Object.freeze(actions),expiresAt:now()+ttl,
      catalogPin,actionPin,createdAt:now(),lastUsedAt:now(),minted:true});
    if(!putGrant(g))return result('BLOCKED','grant_budget_exhausted');
    return result('ALLOW','rank_wide_granted',{approvalMode:'RANK',rank,eligibleActions:actions.length,expiresInMs:ttl,repoId});
  }
  function revokeRepository(principal,repoId){
    if(!validRequester(principal)||typeof repoId!=='string')return result('REVOKED',null,{hadGrant:false});
    let removed=0;
    for(const [k,g] of grants)if(g.principal===principal&&g.repoId===repoId){grants.delete(k);removed++;}
    if(removed){lastGrantChange='WORKSPACE_REVOKED';bumpGrantEpoch();}
    return result('REVOKED',null,{hadGrant:removed>0});
  }
  function shutdown(){terminated=true;return revokeAll();}
  function status(){
    expire();
    let active=false,rank=null,expiresInMs=0,eligibleActions=0;
    for(const g of grants.values()){
      active=true;
      if(rank===null||g.rank>rank)rank=g.rank;
      expiresInMs=Math.max(expiresInMs,Math.max(0,Math.floor(g.expiresAt-now())));
      eligibleActions=g.actions.length;
    }
    return result('OBSERVED',null,
      {active,rank,pending:pending.size>0,
       expiresInMs,eligibleActions,shutdown:terminated,lastGrantChange,
       grantCount:grants.size,principalCount:new Set([...grants.values()].map(g=>g.principal)).size});
  }
  // Token for durable-queue launch gating and race detection. Any grant-map
  // mutation produces a new token, so a captured token cannot outlive the grant
  // set that authorized a queued job. 0 (falsy) means no grants exist.
  function queueGrant(){expire();return terminated?0:grantEpoch;}
  function listGrants(){
    expire();
    return Object.freeze([...grants.values()].map(g=>Object.freeze({
      schema:SCHEMA,
      principal:g.principal,
      repository:g.repoId??null,
      clientId:g.clientId??null,
      scopeKey:g.key,
      rank:g.rank,
      actions:g.actions,
      expiresInMs:Math.max(0,Math.floor(g.expiresAt-now())),
      createdAt:g.createdAt,
      lastUsedAt:g.lastUsedAt
    })));
  }
  return Object.freeze({
    authorize,check,status,revokeAll,revokePrincipal,revokeScope,revokeRepository,
    mintWorkspaceGrant,shutdown,
    queueGrant,listGrants,maxGrants,maxGrantsPerPrincipal
  });
}
module.exports={createRankWideBroker,MAX_TTL_MS,SCHEMA,repositoryScopeKey};
