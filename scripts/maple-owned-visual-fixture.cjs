'use strict';
// Test-only visual transfer proof: exactly one newly owned 127.0.0.1 browser fixture.
// NO arbitrary URLs, personal windows, browser profile reuse, persistent images or input.
const fs=require('node:fs');
const path=require('node:path');
const {performance}=require('node:perf_hooks');
const {createOwnedFixture}=require('../packages/maple-gateway/src/scripts/maple-owned-browser-fixture.cjs');
const {createManagedBrowserReader}=require('./maple-managed-browser-reader.cjs');
const {resolveSession}=require('./maple-session-core.cjs');

const ROOT=path.resolve(__dirname,'..');
const PLAYWRIGHT=path.join(ROOT,'tools/browser/node_modules/playwright');
const MAX_PNG_BYTES=90000;
const PNG_HEADER=Buffer.from('89504e470d0a1a0a','hex');
const WIDTH=480,HEIGHT=300;

function verifyPng(data){
 if(!Buffer.isBuffer(data)||data.length<33||data.length>MAX_PNG_BYTES)
  throw Error('image_size_invalid');
 if(!data.subarray(0,8).equals(PNG_HEADER)||data.toString('ascii',12,16)!=='IHDR' ||
   data.readUInt32BE(16)!==WIDTH ||data.readUInt32BE(20)!==HEIGHT)
  throw Error('image_format_invalid');
}
function mcpContent(receipt,png){
 const text={type:'text',text:JSON.stringify(receipt)};
 const content=[text];
 if(receipt.status==='CAPTURED'&&Buffer.isBuffer(png)){
  verifyPng(png);
  content.push({type:'image',mimeType:'image/png',data:png.toString('base64')});
 }
 return {content,isError:receipt.status!=='CAPTURED'};
}
async function captureOwnedVisual(){
 const now=performance.now();
 const manifest=JSON.parse(fs.readFileSync(path.join(PLAYWRIGHT,'package.json'),'utf8'));
 if(manifest.version!=='1.64.1')return {receipt:{status:'BLOCKED',reason:'pin_mismatch'},png:null};
 const {chromium}=require(PLAYWRIGHT);
 if(!fs.existsSync(chromium.executablePath()))
  return {receipt:{status:'BLOCKED',reason:'private_browser_unavailable'},png:null};
 let fixture=null,browser=null,context=null,png=null,blockedRequests=0,unexpectedPages=0,closed=false;
 let status='FAILED',reason='visual_unavailable',captureMs=null;
 try{
  fixture=await createOwnedFixture();
  browser=await chromium.launch({headless:true});
  context=await browser.newContext({
   viewport:{width:WIDTH,height:HEIGHT},deviceScaleFactor:1,
   permissions:[],acceptDownloads:false,serviceWorkers:'block',
   storageState:{cookies:[],origins:[]}
  });
  context.setDefaultTimeout(2500);
  await context.route('**/*',r=>{
   let target;
   try{target=new URL(r.request().url());}catch{target=null;}
   const permitted=target && target.origin===fixture.origin &&
    target.pathname==='/fixture' && target.searchParams.size===1 &&
    target.searchParams.get('key')===fixture.requestKey &&
    r.request().method()==='GET';
   if(!permitted){blockedRequests++;return r.abort('blockedbyclient');}
   return r.continue();
  });
  if(typeof context.routeWebSocket==='function')
   await context.routeWebSocket('**/*',ws=>ws.close());
  const page=await context.newPage();
  context.on('page',p=>{
   if(p!==page){unexpectedPages++;p.close().catch(()=>{});}
  });
  page.on('dialog',dialog=>dialog.dismiss().catch(()=>{}));
  await page.goto(fixture.url,{waitUntil:'domcontentloaded',timeout:4000});
  const reader=createManagedBrowserReader(browser,{allowedOrigin:fixture.origin});
  const first=resolveSession({kind:'browser',sessions:reader.snapshot(),origin:fixture.origin});
  if(first.status!=='FOUND')throw Error('owned_page_not_unique');
  const validate=()=>{
   if(page.isClosed()||page.url()!==fixture.url||context.pages().length!==1 ||
      browser.contexts().length!==1||unexpectedPages!==0)throw Error('page_identity_changed');
   const fresh=resolveSession({kind:'browser',sessions:reader.snapshot(),
     expected:first.identity,origin:fixture.origin});
   if(fresh.status!=='FOUND')throw Error('page_identity_changed');
  };
  validate();
  if(await page.getByRole('heading',{name:'Maple browser fixture',exact:true}).count()!==1)
   throw Error('fixture_not_present');
  validate();
  png=await page.screenshot({type:'png',animations:'disabled',fullPage:false,timeout:4000});
  verifyPng(png);
  validate();
  if(blockedRequests!==0||unexpectedPages!==0||fixture.unexpectedRequests()!==0)
   throw Error('scope_was_violated');
  status='CAPTURED';reason=null;captureMs=Math.round(performance.now()-now);
 }catch(e){
  png=null;
  reason=['owned_page_not_unique','page_identity_changed','fixture_not_present',
    'image_size_invalid','image_format_invalid','scope_was_violated'].includes(e.message)?
    e.message:'visual_unavailable';
 }finally{
  let contextClosed=!context,browserClosed=!browser,fixtureClosed=!fixture;
  try{if(context){await context.close();contextClosed=true;}}catch{}
  try{if(browser){await browser.close();browserClosed=true;}}catch{}
  try{if(fixture){await fixture.close();fixtureClosed=true;}}catch{}
  closed=!!fixture&&contextClosed&&browserClosed&&fixtureClosed&&!browser?.isConnected();
 }
 if(!closed){status='UNKNOWN';reason='cleanup_not_verified';png=null;}
 const receipt={
  schema:'maple.owned-visual/0.1',status,reason,
  source:'EPHEMERAL_OWNED_LOOPBACK',hostEnforced:false,realWindow:false,
  imageTransferred:false,privacyScope:'SYNTHETIC_ONLY',
  width:status==='CAPTURED'?WIDTH:null,height:status==='CAPTURED'?HEIGHT:null,
  imageBytes:status==='CAPTURED'?png.length:0,
  blockedRequests,unexpectedPages,
  serverEffects:fixture?.record.effects??0,
  cleanupVerified:closed,localCaptureMs:captureMs,
  localTotalMs:Math.round(performance.now()-now)
 };
 return {receipt,png};
}
module.exports={captureOwnedVisual,mcpContent,verifyPng};
if(require.main===module){
 (async()=>{
  if(process.argv.length!==3||process.argv[2]!=='--permit-owned-visual-fixture'){
   console.log(JSON.stringify({status:'BLOCKED',reason:'exact_owned_visual_flag_required',execution:'NONE'}));
   process.exitCode=2;return;
  }
  const {receipt,png}=await captureOwnedVisual();
  // A consumer can pass the MCP content items unchanged to a compatible image-capable client.
  console.log(JSON.stringify(mcpContent(receipt,png)));
  if(receipt.status!=='CAPTURED')process.exitCode=2;
 })().catch(()=>{
  console.log(JSON.stringify({status:'FAILED',reason:'owned_visual_internal_error',execution:'NONE'}));
  process.exitCode=2;
 });
}
