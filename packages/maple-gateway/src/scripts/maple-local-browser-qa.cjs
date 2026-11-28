'use strict';
// Finite local development QA. Reuses installed Playwright and existing exact
// semantic operations. Only run against owner-authorized disposable test data.
// No personal profile, arbitrary JS, real credentials, or production endpoints.
const path=require('node:path'),fs=require('node:fs');
const {createBrowserOperations,BrowserOperationError}=require('./maple-browser-operations.cjs');
const {validObservations}=require('./maple-firefox-observation-relay.cjs');
const {capture,readEvidence,createDiagnostics}=require('./maple-browser-qa-evidence.cjs');
const {createTargets,TargetBlocked,refOk,KEYS}=require('./maple-browser-targets.cjs');
const {compileRules,apiAllows}=require('./maple-browser-api-rules.cjs');
const publicWeb=require('./maple-public-web-policy.cjs');
const {randomUUID}=require('node:crypto');
const tabIdOk=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
const observeSource=fs.readFileSync(path.resolve(__dirname,'../tools/firefox-feasibility/observe.js'),'utf8');
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype;
const exact=(x,keys)=>plain(x)&&Object.keys(x).sort().join(',')===[...keys].sort().join(',');
const roles=new Set(['button','link','textbox','spinbutton','searchbox','combobox','checkbox','radio','tab','heading','status','alert','listitem','main']);
const safeText=(v,max=160)=>typeof v==='string'&&v.length>0&&v.length<=max&&!/[\x00-\x1f\x7f]/.test(v);
const sensitive=/(password|passcode|credential|secret|token|private.?key|api.?key|recovery.?code|payment.?card)/i;
function localOrigin(value){
 if(typeof value!=='string'||!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(value))throw Error('literal_loopback_origin_required');
 const u=new URL(value);
 if(u.origin!==value||!u.port)throw Error('invalid_local_origin');
 return value;
}
function localUrl(origin,relative){
 if(!safeText(relative,500)||!relative.startsWith('/')||relative.startsWith('//')||relative.includes('\\')||relative.includes('#'))throw Error('invalid_local_path');
 const u=new URL(relative,origin);
 if(u.origin!==origin||u.username||u.password)throw Error('outside_local_origin');
 return u.href;
}
function validatePlan(plan,{maxSteps=24}={}){
 if(!Number.isInteger(maxSteps)||maxSteps<1||maxSteps>96)throw Error('invalid_step_budget');
 if(!(exact(plan,['origin','writePaths','steps',...(Object.hasOwn(plan||{},'api')?['api']:[]),...(Object.hasOwn(plan||{},'testAuth')?['testAuth']:[]),...(Object.hasOwn(plan||{},'publicWeb')?['publicWeb']:[])]))||!Array.isArray(plan.steps)||plan.steps.length<1||plan.steps.length>maxSteps||!Array.isArray(plan.writePaths)||plan.writePaths.length>8)throw Error('invalid_qa_plan');
 const web=Object.hasOwn(plan,'publicWeb')?publicWeb.scope(plan.origin,plan.publicWeb):null;
 if(web&&(plan.writePaths.length||Object.hasOwn(plan,'api')||Object.hasOwn(plan,'testAuth')))throw Error('public_web_read_scope_only');
 const origin=web?web.primary:localOrigin(plan.origin),writes=new Set(plan.writePaths.map(p=>localUrl(origin,p)));
 let api=null;
 if(Object.hasOwn(plan,'api')){
  const a=plan.api;if(!exact(a,['origin','readPaths','writePaths',...(Object.hasOwn(a||{},'rules')?['rules']:[])])||!Array.isArray(a.readPaths)||!Array.isArray(a.writePaths)||a.readPaths.length>12||a.writePaths.length>8||a.readPaths.length+a.writePaths.length+(Array.isArray(a.rules)?a.rules.length:0)===0)throw Error('invalid_api_scope');
  const apiOrigin=localOrigin(a.origin);if(apiOrigin===origin)throw Error('api_origin_must_differ');
  const reads=new Set(a.readPaths.map(p=>localUrl(apiOrigin,p))),apiWrites=new Set(a.writePaths.map(p=>localUrl(apiOrigin,p)));
  if(reads.size!==a.readPaths.length||apiWrites.size!==a.writePaths.length)throw Error('duplicate_api_path');
  api={origin:apiOrigin,reads,writes:apiWrites,rules:compileRules(Object.hasOwn(a,'rules')?a.rules:[],apiOrigin)};
 }
 let testAuth=null;
 if(Object.hasOwn(plan,'testAuth')){
  const a=plan.testAuth;if(!exact(a,['pagePath','fieldName','loginPath','source'])||!safeText(a.fieldName,100)||!['frontend','api'].includes(a.source))throw Error('invalid_test_auth_scope');
  const pageUrl=localUrl(origin,a.pagePath),loginUrl=localUrl(a.source==='api'&&api?api.origin:origin,a.loginPath);
  if(a.source==='api'&&(!api||!api.writes.has(loginUrl))||a.source==='frontend'&&!writes.has(loginUrl))throw Error('test_login_endpoint_not_declared');
  testAuth={pageUrl,loginUrl,fieldName:a.fieldName};
 }
 if(plan.steps.filter(s=>s?.op==='fill_test_password').length>1)throw Error('test_password_fill_limit');
 if(plan.steps.filter(s=>s?.op==='screenshot').length>3)throw Error('evidence_capture_limit');
 if(writes.size!==plan.writePaths.length)throw Error('duplicate_write_path');
 if(plan.steps[0]?.op!=='navigate')throw Error('navigate_first');
 for(const raw of plan.steps){
  if(!plain(raw))throw Error('invalid_qa_step');
  if(web&&raw.op==='tabs'&&exact(raw,['op']))continue;
  if(web&&['tab_select','tab_close'].includes(raw.op)&&exact(raw,['op','tabId'])&&tabIdOk(raw.tabId))continue;
  if(web&&raw.op==='tab_open'&&exact(raw,['op','tabId','path'])&&tabIdOk(raw.tabId)){publicWeb.navigation(web,raw.path);continue}
  let s=raw;
  if(web&&Object.hasOwn(raw,'tabId')){
   if(!tabIdOk(raw.tabId))throw Error('invalid_tab_identity');
   const {tabId,...operation}=raw;s=operation;
  }
  if(s.op==='fill_test_password'){
   if(!testAuth||!exact(s,['op','value'])||typeof s.value!=='string'||!/^MapleQA-[a-f0-9]{32}!$/.test(s.value))throw Error('synthetic_test_password_required');
   continue;
  }
  if(s.op==='navigate'&&exact(s,['op','path'])){if(web)publicWeb.navigation(web,s.path);else localUrl(origin,s.path);continue}
  if(['inspect','observe','layout','screenshot','discover'].includes(s.op)&&exact(s,['op']))continue;
  if(['click_ref','scroll_ref'].includes(s.op)&&exact(s,['op','ref'])&&refOk(s.ref))continue;
  if(s.op==='fill_ref'&&exact(s,['op','ref','value'])&&refOk(s.ref)&&typeof s.value==='string'&&s.value.length<=200&&!/[\x00-\x1f\x7f]/.test(s.value))continue;
  if(s.op==='press_ref'&&exact(s,['op','ref','key'])&&refOk(s.ref)&&KEYS.includes(s.key))continue;
  if(s.op==='scroll'&&exact(s,['op','deltaY'])&&Number.isInteger(s.deltaY)&&s.deltaY!==0&&Math.abs(s.deltaY)<=2400)continue;
  if(s.op==='viewport'&&exact(s,['op','width','height'])&&Number.isInteger(s.width)&&s.width>=320&&s.width<=1920&&Number.isInteger(s.height)&&s.height>=480&&s.height<=1200)continue;
  if(web&&s.op==='expect_json')throw Error('public_web_no_independent_fetch');
  if(s.op==='expect_json'&&(exact(s,['op','path','key','value'])||exact(s,['op','path','key','value','source']))){
   if(Object.hasOwn(s,'source')&&(s.source!=='api'||!api||!apiAllows(api,'GET',localUrl(api.origin,s.path))))throw Error('api_assertion_outside_scope');
   localUrl(s.source==='api'?api.origin:origin,s.path);
   if(!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(s.key??'')||sensitive.test(s.key)||!['string','number','boolean'].includes(typeof s.value)||typeof s.value==='string'&&!safeText(s.value,160)||typeof s.value==='number'&&!Number.isFinite(s.value))throw Error('invalid_json_assertion');
   continue;
  }
  if(!roles.has(s.role)||!(safeText(s.name,100)||s.name===''&&['expect_text','expect_visible'].includes(s.op))||sensitive.test(s.name))throw Error('invalid_or_sensitive_control');
  if(['click','expect_visible'].includes(s.op)&&exact(s,['op','role','name']))continue;
  if(s.op==='fill'&&exact(s,['op','role','name','value'])&&typeof s.value==='string'&&s.value.length<=200&&!/[\x00-\x1f\x7f]/.test(s.value))continue;
  if(s.op==='expect_text'&&exact(s,['op','role','name','text'])&&safeText(s.text,160))continue;
  throw Error('invalid_qa_step');
 }
 return {origin,writes,api,testAuth,web};
}
async function createLocalQaSession(plan,{launchBrowser,sessionMs=45000,maxSteps=24}={}){
 plan=structuredClone(plan);
 const spec=validatePlan(plan,{maxSteps});
 if(!Number.isInteger(sessionMs)||sessionMs<1000||sessionMs>900000)throw Error('invalid_session_budget');
 const result={schema:'maple.local-browser-qa/1',status:'UNKNOWN',reason:null,steps:[],network:{blocked:0,postAttempts:0,httpErrors:0},consoleErrors:0,pageErrors:0,cleanupVerified:false,profileReused:false,hostEnforcement:'NOT_ATTESTED'};
 const diagnostics=createDiagnostics();
 let transport,browser,context,page,active=false,violation=false,possibleEffect=false,deadlineTimer,execute,busy=false,closing=null,ownedClose=null;
 const accepted=[],tabs=new Map();
 let currentTab=null,tabMode=false,creatingPage=false,pendingNav=null,ops,targets;
 const registryValid=()=>context.pages().length===tabs.size&&context.pages().every(p=>[...tabs.values()].includes(p)&&!p.isClosed());
 const tabList=()=>[...tabs].map(([tabId,p])=>({tabId,active:tabId===currentTab,url:p.url()}));
 const remaining=()=>Math.max(1,deadline-Date.now()),deadline=Date.now()+sessionMs;
 const assertPage=()=>{
  if(!active||Date.now()>=deadline||violation||!browser?.isConnected()||!registryValid()||tabs.get(currentTab)!==page||page.isClosed()||(spec.web?!spec.web.nav.has(new URL(page.url()).origin):new URL(page.url()).origin!==spec.origin))throw Error('page_scope_or_deadline_unverified');
 };
 function count(){if(++result.network.blocked>1000)violation=true}
 function closeOwned(){
  if(ownedClose)return ownedClose;
  active=false;ownedClose=(async()=>{let clean=true;try{await context?.close()}catch{clean=false}try{await browser?.close()}catch{clean=false}try{await transport?.close()}catch{clean=false}return clean&&!browser?.isConnected()})();
  return ownedClose;
 }
 try{
  const root=require('./maple-browser-runtime.cjs')();
  if(require(path.join(root,'package.json')).version!=='1.64.1')throw Error('playwright_pin_mismatch');
  const {chromium}=require(root);
  if(!fs.existsSync(chromium.executablePath()))throw Error('chromium_unavailable');
  if(spec.web)transport=await publicWeb.createTransport(spec.web);
  browser=await (launchBrowser||chromium.launch.bind(chromium))({headless:true,timeout:Math.min(15000,remaining()),...(transport?{proxy:transport.proxy,args:['--disable-quic','--disable-background-networking','--force-webrtc-ip-handling-policy=disable_non_proxied_udp']}:{} )});
  deadlineTimer=setTimeout(()=>{violation=true;void closeOwned()},remaining());
  context=await browser.newContext({serviceWorkers:'block',acceptDownloads:false,permissions:[],storageState:{cookies:[],origins:[]}});
  context.setDefaultTimeout(3000);context.setDefaultNavigationTimeout(8000);
  // Playwright route.continue follows redirects without another route callback.
  // For the initial finite QA transport, fetch WITHOUT redirects and refuse 3xx
  // (except 304). This deliberately does not support streaming/HMR/redirects.
  await context.route('**/*',async route=>{
   let u;try{u=new URL(route.request().url())}catch{count();diagnostics.record('network','invalid_url');return route.abort('blockedbyclient')}
   const req=route.request(),method=req.method();
   if(spec.web){
    const nav=req.isNavigationRequest();
    let registered=false,mainFrame=false,requestPage;
    try{const frame=req.frame();requestPage=frame.page();registered=[...tabs.values()].includes(requestPage);mainFrame=frame===requestPage.mainFrame()}catch{}
    if(violation||Date.now()>=deadline||!registered||nav&&!mainFrame||!publicWeb.allows(spec.web,u.href,method,nav)){
     count();diagnostics.record('network','public_request_blocked');return route.abort('blockedbyclient');
    }
    const expected=pendingNav&&nav&&mainFrame&&requestPage===pendingNav.page&&u.href===pendingNav.url&&method==='GET'?pendingNav:null;
    try{
     const r=await transport.fetch(u.href,method,remaining(),Boolean(expected));
     if(r.redirect){
      if(!expected||pendingNav!==expected)throw Error('public_redirect_unexpected');
      expected.redirect=r.redirect;
      await route.abort('aborted');return;
     }
     if(r.status>=400)result.network.httpErrors++;
     await route.fulfill(r);
    }catch(e){if(expected)expected.error=e.message;count();diagnostics.record('network','public_fetch_unavailable');await route.abort('failed').catch(()=>{})}
    return;
   }
   const main=u.origin===spec.origin,api=spec.api&&u.origin===spec.api.origin?spec.api:null;
   const headers=req.headers();
   let allowed=main&&(['GET','HEAD'].includes(method)||method==='POST'&&spec.writes.has(u.href));
   if(api){
    const preflight=method==='OPTIONS'&&headers.origin===spec.origin&&apiAllows(api,headers['access-control-request-method'],u.href);
    allowed=!req.isNavigationRequest()&&(['fetch','xhr','other'].includes(req.resourceType()))&&(preflight||apiAllows(api,method,u.href));
   }
   if(violation||Date.now()>=deadline||!allowed){
    count();diagnostics.record('network',!main&&!api?'outside_origin_blocked':violation||Date.now()>=deadline?'session_unavailable':api?'undeclared_api_request_blocked':'undeclared_method_blocked');if((main||api)&&!['GET','HEAD','OPTIONS'].includes(method))violation=true;return route.abort('blockedbyclient');
   }
   if(['POST','PUT','PATCH','DELETE'].includes(method)){possibleEffect=true;if(method==='POST')result.network.postAttempts++;else{result.network.writeAttempts??={};result.network.writeAttempts[method]=(result.network.writeAttempts[method]||0)+1;}}
   let response;
   try{
    response=await route.fetch({maxRedirects:0,maxRetries:0,timeout:Math.min(8000,remaining())});
    const status=response.status();
    if(status>=300&&status<400&&status!==304){count();diagnostics.record('network','redirect_blocked',String(status));violation=true;await route.abort('blockedbyclient');return}
    if(status>=400){result.network.httpErrors++;diagnostics.record('network','http_error',String(status));}
    await route.fulfill({response});
   }catch{violation=true;diagnostics.record('network','request_transport_failed');await route.abort('failed').catch(()=>{})}
   finally{if(response)await response.dispose().catch(()=>{})}
  });
  await context.routeWebSocket('**/*',ws=>{count();diagnostics.record('network','websocket_blocked');ws.close()});
  context.on('page',other=>{if(!creatingPage&&![...tabs.values()].includes(other)){violation=true;other.close().catch(()=>{})}});
  async function newOwnedPage(){
   creatingPage=true;let p;
   try{p=await context.newPage()}finally{creatingPage=false}
   const id=randomUUID();tabs.set(id,p);
   if(!registryValid()){violation=true;throw Error('unexpected_browser_page')}
   p.on('dialog',d=>{violation=true;d.dismiss().catch(()=>{})});
   p.on('console',m=>{if(m.type()==='error'){result.consoleErrors++;diagnostics.consoleError(m.text())}});
   p.on('pageerror',e=>{result.pageErrors++;diagnostics.pageError(e)});
   p.on('download',d=>{violation=true;d.cancel().catch(()=>{})});
   return id;
  }
  async function bindPage(id){
   if(targets)await targets.clear();
   currentTab=id;page=tabs.get(id);
   ops=createBrowserOperations({page,assertPage});
   targets=createTargets({page,assertPage});
  }
  async function navigatePublic(value,step){
   let url=publicWeb.navigation(spec.web,value);
   const seen=new Set(),redirects=[];
   for(;;){
    if(violation||Date.now()>=deadline||!registryValid())throw Error('page_scope_or_deadline_unverified');
    if(seen.has(url))throw Error('public_redirect_loop');
    seen.add(url);
    const requestUrl=new URL(url);requestUrl.hash='';
    const nav={page,url:requestUrl.href,redirect:null,error:null};
    pendingNav=nav;
    let response,failed=false;
    try{response=await page.goto(url,{waitUntil:'domcontentloaded',timeout:Math.min(8000,remaining())})}catch{failed=true}finally{pendingNav=null}
    if(nav.redirect){
     if(!failed||redirects.length>=5)throw Error('public_redirect_limit_or_unverified');
     redirects.push({from:url,to:nav.redirect});url=nav.redirect;continue;
    }
    if(failed||!response||response.status()>=400||page.url()!==url)throw Error(nav.error&&/^public_[a-z_]+$/.test(nav.error)?nav.error:'navigation_unverified');
    await assertPage();step.url=page.url();step.redirects=redirects;return;
   }
  }
  await bindPage(await newOwnedPage());active=true;
  async function fillTestPassword(value){
   await assertPage();if(!spec.testAuth||page.url()!==spec.testAuth.pageUrl)throw new TargetBlocked('test_password_page_mismatch');
   const label=page.getByLabel(spec.testAuth.fieldName,{exact:true});
   if(await label.count()!==1)throw new TargetBlocked('test_password_control_ambiguous');
   let handle;try{
    handle=await label.elementHandle({timeout:1000});
    if(!handle||!await handle.isVisible()||!await handle.isEnabled()||!await handle.isEditable()||!await handle.evaluate(el=>el instanceof HTMLInputElement&&el.type==='password'&&!el.closest('[data-private],[inert],[hidden],[aria-hidden="true"]')))throw new TargetBlocked('test_password_control_not_eligible');
    await assertPage();if(page.url()!==spec.testAuth.pageUrl||!await label.evaluate((el,h)=>el===h,handle,{timeout:500}))throw new TargetBlocked('test_password_control_changed');
    possibleEffect=true;await targets.clear();
    try{await handle.fill(value,{timeout:2500});await assertPage();if(page.url()!==spec.testAuth.pageUrl||!await handle.evaluate((el,v)=>el.type==='password'&&el.value===v,value))throw Error('test_password_fill_unverified')}
    catch{const e=Error('test_password_fill_unverified');e.dispatched=true;throw e}
   }finally{if(handle)await handle.dispose().catch(()=>{})}
  }
  async function target(s){
   await assertPage();const el=page.getByRole(s.role,{name:s.name,exact:true});
   await el.waitFor({state:'visible',timeout:Math.min(3000,remaining())});
   if(await el.count()!==1)throw Error('control_ambiguous');
   await assertPage();return el;
  }
  execute=async s=>{
   const step={index:result.steps.length+1,operation:s.op,status:'FAILED',...(spec.web?{tabId:currentTab}:{})};
   result.steps.push(step);
   try{
    if(s.op==='navigate'){
     if(page.url()!=='about:blank')await assertPage();
     if(spec.web)await navigatePublic(s.path,step);
     else{
      const url=localUrl(spec.origin,s.path),r=await page.goto(url,{waitUntil:'domcontentloaded',timeout:Math.min(8000,remaining())});
      await assertPage();if(!r||r.status()>=400||page.url()!==url)throw Error('navigation_unverified');
     }
    }else if(s.op==='tabs'){await assertPage();step.tabs=tabList();}
    else if(s.op==='tab_open'){
     await assertPage();tabMode=true;await bindPage(await newOwnedPage());step.tabId=currentTab;
     await navigatePublic(s.path,step);step.tabs=tabList();
    }else if(s.op==='tab_select'){
     await assertPage();await bindPage(s.tabId);await assertPage();step.tabId=currentTab;step.tabs=tabList();
    }else if(s.op==='tab_close'){
     await assertPage();const owned=tabs.get(s.tabId);await owned.close();tabs.delete(s.tabId);step.tabs=tabList();
    }else if(s.op==='inspect'){const obs=await ops.inspectControls();step.roleCounts=obs.counts;step.truncated=obs.truncated;}
    else if(s.op==='observe'){
     await assertPage();const obs=await page.evaluate(observeSource);
     if(obs?.inputValuesIncluded!==false||obs?.readOnly!==true||!validObservations(obs.observations))throw Error('semantic_observation_unavailable');
     step.observations=obs.observations;step.source=spec.web?'UNTRUSTED_VISIBLE_PUBLIC_PAGE_TEXT':'UNTRUSTED_VISIBLE_TEST_PAGE_TEXT';
    }else if(s.op==='fill_test_password'){
     await fillTestPassword(s.value);step.verification='SYNTHETIC_PASSWORD_FIELD_MATCH';
    }else if(s.op==='discover'){
     const snapshot=await targets.discover();await assertPage();step.status='PASS';step.targetCount=snapshot.targets.length;step.truncated=snapshot.truncated;return {...structuredClone(step),snapshot};
    }else if(['click_ref','fill_ref','press_ref','scroll_ref'].includes(s.op)){
     if(s.op!=='scroll_ref')possibleEffect=true;
     const r=await targets.act(s);step.verification=r.verification;step.status=r.status;return structuredClone(step);
    }else if(s.op==='scroll'){
     await assertPage();step.geometry=await page.evaluate(y=>{const before=scrollY;window.scrollBy({top:y,behavior:'instant'});return {before,after:scrollY,viewportHeight:innerHeight,documentHeight:document.documentElement.scrollHeight}},s.deltaY);
     step.verification='DOCUMENT_SCROLL_POSITION';
    }else if(s.op==='viewport'){
     await assertPage();await page.setViewportSize({width:s.width,height:s.height});
     const size=page.viewportSize();if(size?.width!==s.width||size?.height!==s.height)throw Error('viewport_unverified');step.viewport=size;
    }else if(s.op==='screenshot'){
     step.evidence=await capture(page,assertPage);
    }else if(s.op==='layout'){
     await assertPage();step.layout=await page.evaluate(()=>({width:innerWidth,height:innerHeight,documentWidth:document.documentElement.scrollWidth,horizontalOverflow:Math.max(0,document.documentElement.scrollWidth-innerWidth)}));
     step.verification='DOCUMENT_GEOMETRY_ONLY';
    }else if(s.op==='fill'){possibleEffect=true;await targets.clear();await ops.fill(s);}
    else if(s.op==='click'){possibleEffect=true;await targets.clear();await ops.click(s);step.status='DISPATCHED';return structuredClone(step);}
    else if(s.op==='expect_visible'){await target(s);}
    else if(s.op==='expect_text'){
     const el=await target(s);
     // Wait for asynchronous UI effects without repeating an action.
     const until=Date.now()+Math.min(3000,remaining());let matched=false;
     do{await assertPage();if((await el.innerText({timeout:1000})).trim()===s.text){matched=true;break}await new Promise(r=>setTimeout(r,50));}while(Date.now()<until);
     if(!matched)throw Error('text_assertion_failed');
    }else if(s.op==='expect_json'){
     await assertPage();
     const r=await fetch(localUrl(s.source==='api'?spec.api.origin:spec.origin,s.path),{redirect:'manual',signal:AbortSignal.timeout(Math.min(3000,remaining()))});
     if(!r.ok||!r.headers.get('content-type')?.includes('application/json'))throw Error('json_assertion_response_invalid');
     const reader=r.body.getReader();let length=0;const chunks=[];
     try{for(;;){const q=await reader.read();if(q.done)break;length+=q.value.length;if(length>65536)throw Error('json_assertion_limit');chunks.push(Buffer.from(q.value))}}finally{await reader.cancel().catch(()=>{})}
     const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
     if(!plain(data)||!Object.hasOwn(data,s.key)||data[s.key]!==s.value)throw Error('json_assertion_failed');
     step.verification='independent_http_json';
    }
    await assertPage();step.status='PASS';
   }catch(e){
    if(e instanceof TargetBlocked&&!violation){step.status='BLOCKED';step.reason=e.code;return structuredClone(step)}
    const reason=e instanceof BrowserOperationError?e.code:/^[a-z0-9_]{1,80}$/.test(e.message||'')?e.message:'browser_step_unverified';
    step.reason=reason;result.reason=reason;
    result.status=violation||e.dispatched?'UNKNOWN':'FAILED';step.status=result.status;
   }
   return structuredClone(step);
  };
 }catch(e){result.reason=/^[a-z0-9_]{1,80}$/.test(e.message||'')?e.message:'browser_run_unverified';result.status='UNKNOWN'}
 function status(){
  return {status:closing?'CLOSING_OR_CLOSED':result.reason?result.status:Date.now()>=deadline?'EXPIRED':active&&!violation&&browser?.isConnected()?'READY':'UNKNOWN',
   reason:result.reason,steps:result.steps.length,remainingMs:Math.max(0,deadline-Date.now()),...(spec.web?{tabId:currentTab,tabMode}: {})};
 }
 async function step(s){
  if(busy)return {status:'BLOCKED',reason:'browser_session_busy'};
  if(status().status!=='READY'||!execute)return {status:'BLOCKED',reason:'browser_session_unavailable'};
  let safe;
  try{
   // Validate every operation under the same finite plan contract; retain
   // cumulative limits, but never accept a caller-supplied browser or page.
   safe=structuredClone(s);
   validatePlan({origin:plan.origin,writePaths:plan.writePaths,steps:[...accepted,safe],...(plan.api?{api:plan.api}:{}),...(plan.testAuth?{testAuth:plan.testAuth}:{}),...(plan.publicWeb?{publicWeb:plan.publicWeb}:{})},{maxSteps});
  }catch(e){return {status:'BLOCKED',reason:/^[a-z0-9_]{1,80}$/.test(e.message||'')?e.message:'invalid_qa_step'}}
  if(spec.web){
   if(safe.op==='tab_open'){
    if(safe.tabId!==currentTab)return {status:'BLOCKED',reason:'active_tab_identity_required'};
    if(tabs.size>=4)return {status:'BLOCKED',reason:'public_tab_limit'};
   }else if(['tab_select','tab_close'].includes(safe.op)){
    if(!tabs.has(safe.tabId))return {status:'BLOCKED',reason:'unknown_tab_identity'};
    if(safe.op==='tab_close'&&safe.tabId===currentTab)return {status:'BLOCKED',reason:'select_another_tab_before_close'};
   }else if(safe.op!=='tabs'&&(tabMode||Object.hasOwn(safe,'tabId'))&&safe.tabId!==currentTab)return {status:'BLOCKED',reason:'active_tab_identity_required'};
  }
  busy=true;accepted.push(safe);
  try{return await execute(safe)}finally{busy=false}
 }
 async function finish(){
  if(busy)return {status:'BLOCKED',reason:'browser_session_busy',cleanupVerified:false};
  if(closing)return structuredClone(await closing);
  closing=(async()=>{
   if(result.reason===null){
    try{await assertPage();if(result.steps.length===0)throw Error('no_steps_executed');result.status='PASS';result.verification='DECLARED_ASSERTIONS_ONLY'}
    catch{result.status='UNKNOWN';result.reason='page_scope_or_deadline_unverified'}
   }
   clearTimeout(deadlineTimer);active=false;
   result.cleanupVerified=await closeOwned();
   if(!result.cleanupVerified){result.status='UNKNOWN';result.reason='cleanup_unverified'}
   result.diagnostics=diagnostics.summary();
   result.effectCertainty=possibleEffect?'POSSIBLE':'NOT_ATTESTED';
   result.retryDisposition=possibleEffect?'RECONCILE_BEFORE_RETRY':'NO_AUTOMATIC_RETRY';
   return result;
  })();
  return structuredClone(await closing);
 }
 return Object.freeze({step,status,finish});
}
async function runLocalQa(plan,{launchBrowser}={}){
 if(plan?.publicWeb)return {status:'BLOCKED',reason:'public_web_requires_interactive_session',steps:[],cleanupVerified:true};
 if(plan?.testAuth||plan?.steps?.some?.(s=>s?.op==='fill_test_password'))return {status:'BLOCKED',reason:'test_auth_requires_interactive_session',steps:[],cleanupVerified:true};
 try{validatePlan(plan)}catch(e){return {status:'BLOCKED',reason:e.message,steps:[],cleanupVerified:true}}
 const core=await createLocalQaSession(plan,{launchBrowser});
 let interrupted=false;
 try{
  for(const step of plan.steps){
   if(core.status().status!=='READY'){interrupted=true;break;}
   const r=await core.step(step);if(!['PASS','DISPATCHED'].includes(r.status)){interrupted=r.status==='BLOCKED';break}
  }
 }catch{interrupted=true}
 const result=await core.finish();
 return interrupted&&result.status==='PASS'?{...result,status:'UNKNOWN',reason:'plan_execution_interrupted'}:result;
}
module.exports={runLocalQa,createLocalQaSession,validatePlan,localUrl};
// Approved finite job entry. Plan arguments may be visible to local process
// monitors: only public/synthetic test data. Do not pass real passwords.
if(require.main===module&&process.argv[2]==='--read-evidence'){
 try{if(process.argv.length!==5)throw Error('invalid_evidence_request');const b=readEvidence(process.argv[3],process.argv[4]);console.log(JSON.stringify({status:'OK',mime:'image/jpeg',bytes:b.length,base64:b.toString('base64')}))}catch{console.log(JSON.stringify({status:'BLOCKED',reason:'evidence_read_unverified'}));process.exitCode=2}
}else if(require.main===module){
 let plan;
 try{
  if(process.argv.length!==4||process.argv[2]!=='--plan-json'||Buffer.byteLength(process.argv[3],'utf8')>16384)throw Error('invalid_plan_argument');
  plan=JSON.parse(process.argv[3]);validatePlan(plan);
 }catch{
  console.log(JSON.stringify({schema:'maple.local-browser-qa/1',status:'BLOCKED',reason:'invalid_plan_argument',cleanupVerified:true}));
  process.exitCode=2;
 }
 if(plan&&process.exitCode!==2)runLocalQa(plan).then(r=>{console.log(JSON.stringify(r));if(r.status!=='PASS')process.exitCode=1},()=>{console.log(JSON.stringify({schema:'maple.local-browser-qa/1',status:'UNKNOWN',reason:'runner_failed'}));process.exitCode=2});
}
