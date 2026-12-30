'use strict';
// Single-call browser workflow for an ephemeral owned localhost fixture ONLY.
// Deliberately does not accept user URLs, app profiles, selectors, scripts or grants.
const fs=require('node:fs');
const path=require('node:path');
const {performance}=require('node:perf_hooks');
const {createOwnedFixture}=require('../packages/maple-gateway/src/scripts/maple-owned-browser-fixture.cjs');
const {createManagedBrowserReader}=require('./maple-managed-browser-reader.cjs');
const {resolveSession}=require('./maple-session-core.cjs');
const {createBrowserOperations}=require('../packages/maple-gateway/src/scripts/maple-browser-operations.cjs');
const root=path.resolve(__dirname,'..');
const pkg=path.join(root,'tools/browser/node_modules/playwright/package.json');
const allowedCases=new Set(['normal','renamed','ambiguous','stale']);
function classifyInput(args){
 if(args.length!==2||args[0]!=='--permit-owned-loopback-task'||
   !/^--case=(normal|renamed|ambiguous|stale)$/.test(args[1]||''))
  return {status:'BLOCKED',reason:'exact_owned_fixture_flag_and_case_required'};
 return {status:'ALLOWED',variant:args[1].slice(7)};
}
function allowPageRequest(href,method,fixture){
 let u;try{u=new URL(href);}catch{return false;}
 if(u.origin!==fixture.origin||u.username||u.password||u.hash||u.searchParams.size!==1||
    u.searchParams.get('key')!==fixture.requestKey)return false;
 return method==='GET'&&u.pathname==='/fixture' ||
   method==='POST'&&u.pathname==='/commit';
}
async function runOwnedBrowserTask(variant='normal'){
 if(!allowedCases.has(variant))return {status:'BLOCKED',reason:'unsupported_case'};
 if(!fs.existsSync(pkg)||JSON.parse(fs.readFileSync(pkg,'utf8')).version!=='1.64.1')
  return {status:'BLOCKED',reason:'playwright_version_unavailable'};
 const {chromium}=require(path.join(root,'tools/browser/node_modules/playwright'));
 if(!fs.existsSync(chromium.executablePath()))
  return {status:'BLOCKED',reason:'owned_chromium_unavailable'};
 let fixture=null,browser=null,context=null;
 const began=performance.now();
 let actionAttempted=false,requestBlocked=0,unexpectedPages=0,cleanup=false;
 let status='FAILED',reason=null,localBrowserMs=null,actionVerifiedMs=null;
 let actionStart=null;
 try{
  fixture=await createOwnedFixture({variant});
  browser=await chromium.launch({headless:true});
  context=await browser.newContext({serviceWorkers:'block',acceptDownloads:false,
    permissions:[],storageState:{cookies:[],origins:[]}});
  context.setDefaultTimeout(2500);
  context.setDefaultNavigationTimeout(4000);
  await context.route('**/*',route=>{
   if(allowPageRequest(route.request().url(),route.request().method(),fixture))
    return route.continue();
   requestBlocked++;
   return route.abort('blockedbyclient');
  });
  if(typeof context.routeWebSocket==='function')
   await context.routeWebSocket('**/*',ws=>ws.close());
  const page=await context.newPage();
  context.on('page',p=>{if(p!==page){unexpectedPages++;p.close().catch(()=>{});}});
  page.on('dialog',dialog=>dialog.dismiss().catch(()=>{}));
  await page.goto(fixture.url,{waitUntil:'domcontentloaded'});
  localBrowserMs=Math.round(performance.now()-began);
  actionStart=performance.now();
  const reader=createManagedBrowserReader(browser,{allowedOrigin:fixture.origin});
  const first=resolveSession({kind:'browser',sessions:reader.snapshot(),origin:fixture.origin});
  if(first.status!=='FOUND')throw Error('initial_session_not_unique');
  const exactPage=()=>{
   if(page.isClosed()||page.url()!==fixture.url||context.pages().length!==1||
     browser.contexts().length!==1||unexpectedPages!==0)
    throw Error('stale_or_ambiguous_page');
   const identity=resolveSession({kind:'browser',sessions:reader.snapshot(),
     origin:fixture.origin,expected:first.identity});
   if(identity.status!=='FOUND')throw Error('session_identity_changed');
  };
  if(variant==='stale')await page.goto('about:blank');
  exactPage();
  // The workflow describes the current page; the operations engine below
  // is generic and contains no product, site or app-specific selectors.
  const names=variant==='renamed'
    ?{item:'Product',units:'Quantity',review:'Check details',confirm:'Send request'}
    :{item:'Item',units:'Units',review:'Review request',confirm:'Confirm request'};
  const ops=createBrowserOperations({page,assertPage:exactPage});
  await ops.inspectControls();
  await ops.fill({role:'textbox',name:names.item,value:'Coke'});
  await ops.fill({role:'spinbutton',name:names.units,value:'1'});
  try{await ops.click({role:'button',name:names.review});}
  catch(e){if(e.code==='control_ambiguous')throw Error('review_target_ambiguous');throw e;}
  await ops.expectText({role:'status',text:'reviewed'});
  // In the owned fixture the request to submit is explicitly authorized.
  // This is not blanket consent for submitting arbitrary external forms.
  actionAttempted=true;
  await ops.click({role:'button',name:names.confirm});
  // Independent Node HTTP read of server-owned state: not an exit-code or UI toast.
  let state=null;
  const deadline=performance.now()+1200;
  do{
   state=await fixture.independentState();
   if(state.attempts>0||state.effects>0)break;
   await new Promise(done=>setTimeout(done,25));
  }while(performance.now()<deadline);
  if(state.effects!==1||state.attempts!==1||state.item!=='Coke'||state.units!==1)
   throw Error('independent_postcondition_failed');
  await page.getByRole('status').getByText('saved',{exact:true}).waitFor();
  exactPage();
  actionVerifiedMs=Math.round(performance.now()-actionStart);
  status='VERIFIED';
 }catch(e){
  reason=['initial_session_not_unique','stale_or_ambiguous_page',
    'form_target_ambiguous','review_target_ambiguous','confirm_not_unique_or_ready',
    'review_postcondition_missing','session_identity_changed'].includes(e.message)?
      e.message:actionAttempted?'outcome_requires_reconciliation':'owned_browser_workflow_failed';
  status=actionAttempted?'UNKNOWN':reason==='review_target_ambiguous'||
    reason==='stale_or_ambiguous_page'?'BLOCKED':'FAILED';
 }finally{
  let contextClosed=!context,browserClosed=!browser,serverClosed=!fixture;
  try{if(context){await context.close();contextClosed=true;}}catch{}
  try{if(browser){await browser.close();browserClosed=true;}}catch{}
  try{if(fixture){await fixture.close();serverClosed=true;}}catch{}
  cleanup=!!fixture&&contextClosed&&browserClosed&&serverClosed&&!browser?.isConnected();
 }
 const observed=fixture?.record||{attempts:0,effects:0};
 const ok=['normal','renamed'].includes(variant)?status==='VERIFIED':status==='BLOCKED';
 return {
  schema:'maple.owned-browser-task/0.1',status,variant,
  reason,execution:'OWNED_FIXTURE_ONLY',trustedGrant:false,generalActEnabled:false,
  target:'TEMPORARY_LOOPBACK_ONLY',actionAttempted,
  serverAttempts:observed.attempts,serverEffects:observed.effects,
  unexpectedRequests:fixture?.unexpectedRequests()||0,requestBlocked,unexpectedPages,
  browserStartMs:localBrowserMs,verifiedActionElapsedMs:actionVerifiedMs,
  localElapsedMs:Math.round(performance.now()-began),
  cleanupVerified:cleanup,testExpectationMet:ok&&observed.effects===(['normal','renamed'].includes(variant)?1:0)&&
    observed.attempts===(['normal','renamed'].includes(variant)?1:0)&&cleanup&&unexpectedPages===0&&
    requestBlocked===0&&fixture?.unexpectedRequests()===0
 };
}
module.exports={classifyInput,allowPageRequest,runOwnedBrowserTask};
if(require.main===module){
 (async()=>{
  const request=classifyInput(process.argv.slice(2));
  if(request.status!=='ALLOWED'){
   console.log(JSON.stringify({schema:'maple.owned-browser-task/0.1',...request,execution:'NONE'}));
   process.exitCode=2;return;
  }
  const result=await runOwnedBrowserTask(request.variant);
  console.log(JSON.stringify(result));
  if(!result.testExpectationMet||result.status!=='VERIFIED')process.exitCode=2;
 })().catch(()=>{
  console.log(JSON.stringify({schema:'maple.owned-browser-task/0.1',status:'UNKNOWN',
   reason:'unexpected_task_error',execution:'OWNED_FIXTURE_ONLY'}));
  process.exitCode=2;
 });
}
