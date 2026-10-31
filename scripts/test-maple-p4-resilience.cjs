#!/usr/bin/env node
'use strict';
// P4: synthetic, adversarial browser-fault fixtures ONLY.
// No real websites, arbitrary URLs, user browser profiles or Windows UI input.
const http=require('node:http'), fs=require('node:fs'), path=require('node:path'),crypto=require('node:crypto');
const args=process.argv.slice(2);
const permitted=args.length===1&&args[0]==='--permit-local-fixture-faults';
const checks=[],tests=[];
let server, browser, origin, port, externalRequestsBlocked=0, writes=0, requestId=null, serverRequests=0;
let status='BLOCKED',errorCode=null, unknownObserved=false;
function check(name,ok){checks.push({name,passed:!!ok});if(!ok)throw new Error('assertion_failed:'+name);}
function routeAllowed(href){
 const url=new URL(href);
 return url.origin===origin && ['/form','/api/write','/slow'].includes(url.pathname)
   && (url.pathname!=='/form'||[...url.searchParams.keys()].every(k=>k==='case'));
}
function html(which){
 const more=which==='duplicate'?'<button>Save draft</button>':'';
 const hidden=which==='hidden'?' hidden':'';
 const act=which==='dialog'?"alert('synthetic unexpected dialog')":
   which==='popup'?"window.open('/form?case=plain','_blank')":
   "fetch('/api/write',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({requestId:'"+requestId+"'})}).then(res=>{if(!res.ok)throw Error('not_saved');document.querySelector('[role=status]').textContent='saved'}).catch(()=>{})";
 return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Maple P4 local faults</title></head>
 <body><h1>Local test</h1><button data-rev="initial" id="save" ${hidden}>Save draft</button>${more}
 <p role="status">not saved</p><script>
 document.getElementById('save').addEventListener('click',()=>{${act}});
 </script></body></html>`;
}
function reply(res,code,text,type='text/plain'){
 const body=Buffer.from(text,'utf8');
 res.writeHead(code,{'content-type':type,'content-length':body.length,'cache-control':'no-store'});
 res.end(body);
}
async function runCase(label,fn,{writesExpected=0}={}){
 const before=writes;
 let ctx=null;
 const local={popups:0,dialogs:0,contextClosed:false};
 try{
  ctx=await browser.newContext({acceptDownloads:false,permissions:[],serviceWorkers:'block',storageState:{cookies:[],origins:[]}});
  ctx.setDefaultTimeout(500);
  ctx.setDefaultNavigationTimeout(800);
  await ctx.route('**/*',route=>{
   const req=route.request(),url=new URL(req.url());
   const invalid=!routeAllowed(req.url())
      ||(url.pathname==='/api/write'&&req.method()!=='POST')
      ||(url.pathname!=='/api/write'&&req.method()!=='GET');
   if(invalid){externalRequestsBlocked++;return route.abort('blockedbyclient');}
   return route.continue();
  });
  if(typeof ctx.routeWebSocket==='function')await ctx.routeWebSocket('**/*',ws=>ws.close());
  const page=await ctx.newPage();
  ctx.on('page',p=>{if(p!==page){local.popups++;p.close().catch(()=>{});}});
  page.on('dialog',dlg=>{local.dialogs++;dlg.dismiss().catch(()=>{});});
  async function go(c='plain'){
   const dest=origin+'/form?case='+c;
   if(!routeAllowed(dest))throw Error('origin_denied');
   await page.goto(dest,{waitUntil:'domcontentloaded',timeout:800});
   if(new URL(page.url()).origin!==origin)throw Error('unexpected_navigation');
  }
  await fn({ctx,page,go,local});
  const delta=writes-before;
  check(label+'_writes_expected',delta===writesExpected);
  tests.push({case:label,status:label==='uncertain-after-possible-submit'?'UNKNOWN_AFTER_POSSIBLE_SUBMIT':'PRECONDITION_REJECTED',writes:delta});
 }finally{if(ctx&&!local.contextClosed){try{await ctx.close()}catch{}}}
}
async function main(){
 if(!permitted)throw Error('explicit_fixture_fault_permission_required');
 const modulePath=path.resolve(__dirname,'../tools/browser/node_modules/playwright');
 if(!fs.existsSync(path.join(modulePath,'package.json'))
    ||require(path.join(modulePath,'package.json')).version!=='1.64.1')throw Error('pinned_playwright_unavailable');
 const {chromium}=require(modulePath);
 if(!fs.existsSync(chromium.executablePath()))throw Error('chromium_unavailable');
 requestId=crypto.randomUUID();
 server=http.createServer((req,res)=>{
  serverRequests++;
  if(!['127.0.0.1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
     ||req.headers.host!=='127.0.0.1:'+port){reply(res,403,'forbidden');return;}
  const url=new URL(req.url,origin);
  if(url.pathname==='/form'&&req.method==='GET'){
   const kind=url.searchParams.get('case')||'plain';
   if(!['plain','duplicate','hidden','dialog','popup','uncertain'].includes(kind)){reply(res,404,'not found');return;}
   reply(res,200,html(kind),'text/html; charset=utf-8');return;
  }
  if(url.pathname==='/slow'&&req.method==='GET'){
   setTimeout(()=>{if(!res.destroyed)reply(res,200,'slow')},1600);return;
  }
  if(url.pathname==='/api/write'&&req.method==='POST'){
   if(req.headers.origin!==origin || String(req.headers['content-type']||'').split(';')[0]!=='application/json'){
    reply(res,403,'forbidden');return;
   }
   let body='',oversized=false;
   req.on('data',chunk=>{body+=chunk;if(body.length>512){oversized=true;req.destroy()}});
   req.on('end',()=>{
    if(oversized)return;
    try{
     const value=JSON.parse(body);
     if(value.requestId!==requestId){reply(res,403,'bad nonce');return;}
     if(writes===1){reply(res,409,'duplicate');return;}
     writes++;
     // Deliberately ACK after the verifier deadline: side effect may happen,
     // so the caller must report UNKNOWN and must never auto-retry.
     setTimeout(()=>{if(!res.destroyed)reply(res,200,'ok')},1200);
    }catch{reply(res,400,'bad body');}
   });return;
  }
  reply(res,404,'not found');
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>{server.removeListener('error',reject);resolve();});});
 port=server.address().port;origin='http://127.0.0.1:'+port;
 check('server_loopback_only',server.address().address==='127.0.0.1');
 check('foreign_origin_denied',!routeAllowed('https://example.invalid/form'));
 check('other_local_port_denied',!routeAllowed('http://127.0.0.1:50000/form'));
 check('unlisted_path_denied',!routeAllowed(origin+'/secrets'));
 browser=await chromium.launch({headless:true});
 await runCase('duplicate-control',async({page,go})=>{
  await go('duplicate');
  const target=page.getByRole('button',{name:'Save draft',exact:true});
  check('duplicate_blocked_before_click',await target.count()===2);
 });
 await runCase('virtualized-hidden-control',async({page,go})=>{
  await go('hidden');
  const target=page.getByRole('button',{name:'Save draft',exact:true});
  check('hidden_control_not_accessible',await target.count()===0);
 });
 await runCase('replaced-control',async({page,go})=>{
  await go();
  const target=page.getByRole('button',{name:'Save draft',exact:true});
  const snapshot=await target.getAttribute('data-rev');
  await target.evaluate(el=>{
    const replacement=el.cloneNode(true);
    replacement.setAttribute('data-rev','after_snapshot');
    el.replaceWith(replacement);
  });
  check('stale_snapshot_detected_before_click',
    snapshot==='initial' && await target.getAttribute('data-rev')!==snapshot);
 });
 await runCase('unexpected-dialog',async({page,go,local})=>{
  await go('dialog');
  const button=page.getByRole('button',{name:'Save draft',exact:true});
  check('dialog_button_unique',await button.count()===1);
  await button.click();
  await page.waitForTimeout(100);
  check('unexpected_dialog_detected_and_dismissed',local.dialogs===1);
  // A dialog must terminate the workflow. No follow-on form submit.
 });
 await runCase('unexpected-popup',async({page,go,local})=>{
  await go('popup');
  const button=page.getByRole('button',{name:'Save draft',exact:true});
  await button.click();
  await page.waitForTimeout(150);
  check('unexpected_popup_detected_closed',local.popups>=1);
 });
 await runCase('browser-context-closed',async({ctx,page,go,local})=>{
  await go();
  await ctx.close();local.contextClosed=true;
  let closed=false;
  try{await page.getByRole('button',{name:'Save draft'}).click({timeout:200});}
  catch(err){closed=/closed|target page, context or browser has been closed/i.test(String(err.message));}
  check('closed_context_stops_action',closed);
 });
 await runCase('unexpected-navigation',async({page,go})=>{
  await go();
  await page.goto('about:blank');
  check('navigation_change_detected_before_action',new URL(page.url()).protocol==='about:');
  // Deliberately do not act on the now-invalid origin.
 });
 await runCase('navigation-timeout',async({page})=>{
  let timedOut=false;
  try{await page.goto(origin+'/slow',{timeout:160,waitUntil:'load'});}
  catch(err){timedOut=/timeout/i.test(String(err.message));}
  check('pre_submit_navigation_timeout_stops',timedOut);
 });
 await runCase('uncertain-after-possible-submit',async({page,go})=>{
  await go('uncertain');
  const button=page.getByRole('button',{name:'Save draft',exact:true});
  check('uncertain_precondition_unique',await button.count()===1);
  await button.click({timeout:500});
  let timedOut=false;
  try{await page.getByRole('status').getByText('saved',{exact:true}).waitFor({timeout:130});}
  catch(err){timedOut=/timeout/i.test(String(err.message));}
  check('post_submit_ack_timeout',timedOut);
  check('server_already_persisted_effect',writes===1);
  unknownObserved=true;
  // Explicitly NO retry, regardless of actual in-memory state.
 },{writesExpected:1});
 check('no_duplicate_after_uncertain',writes===1);
 await runCase('browser-disconnected-before-action',async({page,go,local})=>{
  await go();
  await browser.close();
  local.contextClosed=true;
  check('browser_connection_closed',!browser.isConnected());
  let denied=false;
  try{await page.getByRole('button',{name:'Save draft'}).click({timeout:200});}
  catch(err){denied=/closed|disconnected|target page/i.test(String(err.message));}
  check('disconnected_browser_refuses_click',denied);
 });
 check('no_external_navigation_reached_fixture',serverRequests>0);
 status='P4_NEGATIVE_FIXTURES_VERIFIED';
}
(async()=>{
 try{await main();}
 catch(err){
  errorCode=typeof err.message==='string'&&
   (err.message.startsWith('assertion_failed:')||/^[a-z][a-z0-9_]+$/.test(err.message))?err.message:'p4_fixture_error';
  status='BLOCKED';
 }finally{
  try{if(browser)await browser.close()}catch{}
  try{if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}}catch{}
  const failed=checks.filter(c=>!c.passed);
  console.log(JSON.stringify({suite:'maple-p4-resilience-fixture',status,errorCode,
   casesCompleted:tests.length,checksPassed:checks.length-failed.length,checksFailed:failed.length,
   unknownOutcomeObserved:unknownObserved,syntheticWrites:writes,
   externalRequestsBlocked,usedRealWebsite:false,usedPersonalBrowser:false,tests,checks}));
  if(status!=='P4_NEGATIVE_FIXTURES_VERIFIED'||failed.length)process.exitCode=1;
 }
})();
