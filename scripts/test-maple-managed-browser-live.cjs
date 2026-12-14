'use strict';
// R1: existing pinned Playwright, disposable headless Chromium, loopback-only fixture.
// This does NOT attach to personal Firefox, send UI input, or authorize actions.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {performance}=require('node:perf_hooks');
const {createManagedBrowserReader}=require('./maple-managed-browser-reader.cjs');
const {resolveSession}=require('./maple-session-core.cjs');
const pkg=path.resolve(__dirname,'../tools/browser/node_modules/playwright');
let browser=null,server=null,origin='',passed=0,external=0;
const failed=[],times=[];
function check(name,ok){if(ok)passed++;else failed.push(name);}
function state(reader,expected=null){
 return resolveSession({kind:'browser',sessions:reader.snapshot(),expected,origin,nowMs:Date.now()});
}
async function main(){
 if(!fs.existsSync(path.join(pkg,'package.json')) ||
   require(path.join(pkg,'package.json')).version!=='1.64.1')throw Error('playwright_pin_unavailable');
 const {chromium}=require(pkg);
 if(!fs.existsSync(chromium.executablePath()))throw Error('chromium_cache_missing');
 server=http.createServer((req,res)=>{
  if(!origin || req.headers.host!==new URL(origin).host ||
     !['/fixture','/other'].includes(new URL(req.url,origin).pathname) ||
     req.method!=='GET'){
    res.writeHead(404);res.end('not found');return;
  }
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8',
    'Content-Security-Policy':"default-src 'none'",'Cache-Control':'no-store'});
  res.end('<!doctype html><title>Maple owned fixture</title><p>Local only</p>');
 });
 await new Promise((ok,no)=>{
  server.once('error',no);
  server.listen(0,'127.0.0.1',()=>{server.off('error',no);ok();});
 });
 origin='http://127.0.0.1:'+server.address().port;
 browser=await chromium.launch({headless:true});
 const context=await browser.newContext({
  acceptDownloads:false,serviceWorkers:'block',permissions:[],
  storageState:{cookies:[],origins:[]}
 });
 context.setDefaultNavigationTimeout(5000);
 await context.route('**/*',route=>{
  let allow=false;
  try{
   const u=new URL(route.request().url());
   allow=u.origin===origin && ['/fixture','/other'].includes(u.pathname) &&
     u.search==='' && route.request().method()==='GET';
  }catch{}
  if(!allow){external++;return route.abort();}
  return route.continue();
 });
 const reader=createManagedBrowserReader(browser,{allowedOrigin:origin});
 check('starts_empty',state(reader).status==='NOT_FOUND');
 for(let i=0;i<10;i++){
  const t=performance.now();
  const page=await context.newPage();
  await page.goto(origin+'/fixture',{waitUntil:'domcontentloaded'});
  const original=state(reader);
  check('trial'+i+'_one_page',original.status==='FOUND');
  const extra=await context.newPage();
  await extra.goto(origin+'/other',{waitUntil:'domcontentloaded'});
  await extra.bringToFront();
  check('trial'+i+'_two_tabs_ambiguous',state(reader).status==='AMBIGUOUS');
  const afterFocus=state(reader,original.identity);
  check('trial'+i+'_identity_survives_focus',afterFocus.status==='FOUND' &&
   afterFocus.identity.pageId===original.identity.pageId);
  await page.goto('about:blank',{waitUntil:'domcontentloaded'});
  check('trial'+i+'_navigation_out_denied',state(reader,original.identity).status==='NOT_FOUND');
  await page.goto(origin+'/fixture',{waitUntil:'domcontentloaded'});
  check('trial'+i+'_return_to_origin_same_page',
    state(reader,original.identity).status==='FOUND');
  await page.close();
  check('trial'+i+'_closed_target_denied',state(reader,original.identity).status==='NOT_FOUND');
  await extra.close();
  check('trial'+i+'_clean_state',state(reader).status==='NOT_FOUND');
  times.push(Math.round(performance.now()-t));
 }
 const snapshot=reader.snapshot();
 check('no_sessions_left',snapshot.length===0);
 check('no_external_requests',external===0);
 await browser.close();
 browser=null;
 check('closed_browser_unavailable',reader.snapshot().length===0);
}
main().catch(e=>failed.push('runtime:'+String(e.message).slice(0,110)))
 .finally(async()=>{
  try{if(browser)await browser.close();}catch{}
  if(server)await new Promise(resolve=>server.close(()=>resolve()));
  const sorted=[...times].sort((a,b)=>a-b);
  const at=p=>sorted.length?sorted[Math.ceil(p*sorted.length)-1]:null;
  console.log(JSON.stringify({
   suite:'maple-managed-browser-live',status:failed.length?'FAILED':'PASSED',
   passed,failed:failed.length,failedNames:failed,iterations:times.length,
   p50IterationMs:at(0.5),p95IterationMs:at(0.95),
   evidence:'HEADLESS_OWNED_CHROMIUM_LOOPBACK',
   userBrowserAttached:false,externalRequests:external,generalActEnabled:false
  }));
  if(failed.length)process.exitCode=1;
 });
