'use strict';
// Public-page read only, through Maple's existing isolated Playwright worker.
// No arbitrary origins, browser profiles, page writes or command execution.
const {worker}=require('../../scripts/maple-browser-worker.cjs');
const {PUBLIC_ORIGINS,allowedOrigin}=require('../../scripts/maple-browser-https-policy.cjs');
const {validObservations}=require('../../scripts/maple-firefox-observation-relay.cjs');

let busy=false;
const SCHEMA='maple.browser-public-read/0.1';
function result(status,reason=null,extra={}){
  return {schema:SCHEMA,status,reason,readOnly:true,
    externalWrites:false,personalProfileReused:false,
    generalActEnabled:false,hostEnforcement:'NOT_ATTESTED',...extra};
}
function plain(v){
  return v!==null&&typeof v==='object'&&!Array.isArray(v)&&
    Object.getPrototypeOf(v)===Object.prototype;
}
function validInput(args){
  return plain(args)&&Object.keys(args).length===1&&
    Object.hasOwn(args,'site')&&typeof args.site==='string'&&
    PUBLIC_ORIGINS.includes(args.site)&&allowedOrigin(args.site)===args.site;
}
const uuid=v=>typeof v==='string'&&/^[a-f0-9-]{36}$/.test(v);
async function publicBrowserRead(args,{createWorker=worker}={}){
  if(!validInput(args))return result('BLOCKED','public_origin_not_allowed',{cleanupVerified:true});
  if(busy)return result('BLOCKED','public_browser_busy',{cleanupVerified:true});
  busy=true;
  let core,output=result('UNKNOWN','browser_unavailable'),clean=false;
  try{
    core=createWorker({idleTimeoutMs:30000,taskBudgetMs:90000});
    const started=await core.handle({rid:1,op:'start',mode:'https_readonly',site:args.site});
    if(started?.status!=='READY'||started.mode!=='https_readonly'||
       !uuid(started.sessionId)||!uuid(started.pageId)){
      output=result(started?.status==='BLOCKED'?'BLOCKED':'UNKNOWN','browser_start_unverified');
    }else{
      const ids={sessionId:started.sessionId,pageId:started.pageId};
      const navigated=await core.handle({rid:2,op:'navigate',...ids,target:'site'});
      if(navigated?.status!=='VERIFIED'||navigated.page!=='site'||
         navigated.externalWrites!==false||
         navigated.sessionId!==ids.sessionId||navigated.pageId!==ids.pageId){
        output=result('UNKNOWN','public_navigation_unverified');
      }else{
        const observed=await core.handle({rid:3,op:'observe',...ids});
        if(observed?.status!=='READONLY_OK'||observed.readOnly!==true||
           observed.actionExecuted!==false||observed.inputValuesRead!==false||
           observed.source!=='maple_managed_browser'||
           observed.sessionId!==ids.sessionId||observed.pageId!==ids.pageId||
           !validObservations(observed.observations)||
           observed.observations.length===0){
          output=result('UNKNOWN','public_observation_unverified');
        }else{
          const stopped=await core.handle({rid:4,op:'stop',...ids});
          if(stopped?.status!=='CLOSED'||stopped.cleanupVerified!==true||
             stopped.serverEffects!==0){
            output=result('UNKNOWN','browser_stop_unverified');
          }else{
            output=result('VERIFIED',null,{site:args.site,
              observations:observed.observations,
              observationCount:observed.observations.length,
              verification:'fresh_owned_page_semantics_and_cleanup'});
          }
        }
      }
    }
  }catch{
    output=result('UNKNOWN','browser_operation_unavailable');
  }finally{
    try{clean=(await core?.cleanup())?.cleanupVerified===true || !core;}
    catch{clean=false;}
    busy=false;
  }
  if(!clean)return result('UNKNOWN','browser_cleanup_unverified',{cleanupVerified:false});
  return {...output,cleanupVerified:true};
}
module.exports={publicBrowserRead,validInput};
