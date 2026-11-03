'use strict';
// B2 feasibility: CLI may act ONLY on a disposable 127.0.0.1 fixture.
// No personal browser/profile, arbitrary URL/command, installs, or global kill.
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const BASE=path.resolve(__dirname,'..');
const CLI=path.join(BASE,'tools','browser','node_modules','playwright','cli.js');
const PKG=path.join(BASE,'tools','browser','node_modules','playwright','package.json');
const SESSION='maple-b2-'+crypto.randomBytes(5).toString('hex');
const CONFIG=path.join(BASE,'artifacts',SESSION+'.cli.config.json');
const WORKDIR=path.join(BASE,'artifacts',SESSION+'-work');
const MARKER=path.join(WORKDIR,'.maple-b2-owned');
let configCreated=false,workdirCreated=false,artifactCleanupVerified=false;
const MAX_OUT=24*1024;
const allowed=new Set(['list','open','snapshot','click','tab-list','tab-new','tab-select','tab-close','goto','close']);
let server=null,origin='',requests=0,posts=0,sessionOpened=false;

// No source HTML, raw snapshot, or unrelated tab metadata in the final receipt.
const checks=[],failures=[],receipts=[];
const check=(name,ok)=>{checks.push(name);if(!ok)failures.push(name);};
const duplicateHtml='<!doctype html><title>Maple B2 duplicate fixture</title>'+ 
 '<button>Confirm owned change</button><button>Confirm owned change</button>';
const html=[
 '<!doctype html><html lang="en"><meta charset="UTF-8"><title>Maple B2 Owned</title>',
 '<h1>Maple B2 owned local test</h1>',
 '<button id="confirm" type="button">Confirm owned change</button>',
 '<output id="receipt">idle</output>',
 '<script>',
 'document.getElementById("confirm").addEventListener("click",async()=>{',
 'const result=await fetch("/commit",{method:"POST",headers:{"Content-Type":"text/plain"},body:"confirm-once"});',
 'document.getElementById("receipt").textContent=result.ok?"saved":"failed";',
 '});',
 '</script></html>'
].join('');
function command(args,timeout=10000){
 return new Promise(resolve=>{
  const proc=spawn(process.execPath,[CLI,'cli','-s='+SESSION,...args,'--json'],{
   cwd:WORKDIR,windowsHide:true,shell:false,env:{...process.env,PLAYWRIGHT_CLI_B2_OWNED_FIXTURE:'1'},
   stdio:['ignore','pipe','pipe']});
  let stdout='',stderr='',size=0,ended=false,killed=false;
  const timer=setTimeout(()=>{killed=true;proc.kill();},timeout);
  const append=(s,b)=>{
   size+=b.length;
   if(size>MAX_OUT){killed=true;proc.kill();return s;}
   return s+b.toString('utf8');
  };
  proc.stdout.on('data',b=>{stdout=append(stdout,b);});
  proc.stderr.on('data',b=>{stderr=append(stderr,b);});
  proc.on('error',()=>{});
  proc.on('close',code=>{
   if(ended)return;ended=true;clearTimeout(timer);
   resolve({code,stdout,stderr,timeout:killed});
  });
 });
}
async function cli(kind,...args){
 if(!allowed.has(kind))throw Error('non_allowlisted_cli_operation');
 if(kind==='open'&&(!origin||args[0]!==origin+'/fixture'))throw Error('unexpected_browser_url');
 if(kind==='click'&&args.length!==1)throw Error('invalid_click_ref');
 if(kind==='tab-new'&&args.length!==0)throw Error('tab_new_args_denied');
 if(kind==='tab-select'&&!(args.length===1&&['0','1'].includes(args[0])))
  throw Error('tab_select_index_denied');
 if(kind==='tab-close'&&!(args.length===1&&args[0]==='0'))
  throw Error('tab_close_index_denied');
 if(kind==='goto'&&args.length!==1 || kind==='goto'&&
    ![origin+'/duplicate','about:blank'].includes(args[0]))
  throw Error('unexpected_navigation_url');
 const result=await command([kind,...args],kind==='open'?20000:12000);
 receipts.push({operation:kind,exit:result.code,timeout:result.timeout,
  stdoutBytes:Buffer.byteLength(result.stdout),stderrBytes:Buffer.byteLength(result.stderr)});
 return result;
}
function matchingButtonRefs(raw){
 const refs=[];
 try{
  const doc=JSON.parse(raw);
  const visit=(node,depth)=>{
   if(depth>12||!node||typeof node!=='object')return;
   if(node.role==='button'&&node.name==='Confirm owned change'&&
      typeof node.ref==='string'&&/^e[0-9]+$/.test(node.ref))refs.push(node.ref);
   if(Array.isArray(node.children))for(const child of node.children)visit(child,depth+1);
  };
  for(const root of doc.snapshot||[])visit(root,0);
 }catch{}
 return refs;
}
function uniqueButtonRef(raw){
 const refs=matchingButtonRefs(raw);
 return refs.length===1?refs[0]:null;
}
function parseOwnedTabList(raw){
 let text;
 try{text=JSON.parse(raw).result;}catch{return null;}
 if(typeof text!=='string'||text.length>4096)return null;
 if(text==='No open tabs. Navigate to a URL to create one.')return [];
 const result=[];
 for(const line of text.split('\n')){
  const hit=/^- ([0-9]+):( \(current\))? \[([^\]]*)\]\(([^)]*)\)$/.exec(line);
  if(!hit||result.length>=8)return null;
  const index=Number(hit[1]);
  if(index!==result.length)return null;
  result.push({index,current:!!hit[2],title:hit[3],url:hit[4]});
 }
 return result;
}
function exactCurrentOwnedTab(raw,url){
 const tabs=parseOwnedTabList(raw);
 return !!tabs&&tabs.filter(t=>t.current).length===1&&
  tabs.filter(t=>t.url===url).length===1&&
  tabs.some(t=>t.current&&t.url===url&&t.title==='Maple B2 Owned');
}
async function main(){
 if(process.argv.length!==3||process.argv[2]!=='--permit-owned-loopback-cli'){
  throw Error('explicit_owned_fixture_flag_required');
 }
 if(!fs.existsSync(PKG)||JSON.parse(fs.readFileSync(PKG,'utf8')).version!=='1.64.1')
  throw Error('pin_not_verified');
 const {chromium}=require(path.join(BASE,'tools','browser','node_modules','playwright'));
 if(!fs.existsSync(chromium.executablePath()))throw Error('chromium_not_present');
 // Use the already-installed bundled Chromium, never system Chrome or a personal profile.
 fs.mkdirSync(path.dirname(CONFIG),{recursive:true});
 fs.mkdirSync(WORKDIR);
 fs.writeFileSync(MARKER,SESSION,{flag:'wx'});
 workdirCreated=true;
 fs.writeFileSync(CONFIG,JSON.stringify({browser:{browserName:'chromium',isolated:true,
  launchOptions:{executablePath:chromium.executablePath(),headless:true},
  contextOptions:{serviceWorkers:'block',acceptDownloads:false,permissions:[]}},
  timeouts:{idle:20000}}),{flag:'wx'});
 configCreated=true;
 server=http.createServer((req,res)=>{
  requests++;
  const url=new URL(req.url,'http://127.0.0.1');
  if(req.headers.host!==new URL(origin).host){res.writeHead(404);res.end();return;}
  if(req.method==='GET'&&url.pathname==='/duplicate'&&!url.search){
   res.writeHead(200,{'Content-Type':'text/html; charset=utf-8',
    'Content-Security-Policy':"default-src 'none'; base-uri 'none'; form-action 'none'",
    'Cache-Control':'no-store'});res.end(duplicateHtml);return;
  }
  if(req.method==='GET'&&url.pathname==='/fixture'&&!url.search){
   res.writeHead(200,{'Content-Type':'text/html; charset=utf-8',
    'Content-Security-Policy':"default-src 'none'; connect-src 'self'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
   res.end(html);return;
  }
  if(req.method==='POST'&&url.pathname==='/commit'){
   let size=0,body='';
   req.on('data',part=>{size+=part.length;if(size<=64)body+=part.toString('utf8');});
   req.on('end',()=>{
    if(size>64||body!=='confirm-once'){res.writeHead(422);res.end('bad');return;}
    posts++;
    res.writeHead(200,{'Content-Type':'text/plain','Cache-Control':'no-store'});
    res.end('ok');
   });return;
  }
  res.writeHead(404);res.end('unknown');
 });
 await new Promise((ok,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',()=>{
  server.off('error',no);ok();});});
 origin='http://127.0.0.1:'+server.address().port;
 const listed=await cli('list');
 check('fresh_session_not_in_inventory',listed.code===0&&!listed.stdout.includes(SESSION));
 const opened=await cli('open',origin+'/fixture','--config',CONFIG,'--idle-timeout','20000');
 check('owned_browser_open_accepted',opened.code===0&&!opened.timeout);
 if(opened.code!==0)throw Error('owned_browser_open_failed:'+opened.stderr.slice(0,300));
 sessionOpened=true;
 const snap=await cli('snapshot');
 check('owned_page_observed',snap.code===0&&snap.stdout.includes('Confirm owned change'));
 const refs=matchingButtonRefs(snap.stdout);
 const ref=refs.length===1?refs[0]:null;
 check('unique_button_reference_resolved',refs.length===1);
 const beforeClickTabs=await cli('tab-list');
 const rightPageBeforeClick=beforeClickTabs.code===0&&
  exactCurrentOwnedTab(beforeClickTabs.stdout,origin+'/fixture');
 check('preclick_exact_current_owned_tab',rightPageBeforeClick);
 if(ref&&rightPageBeforeClick){
  const clicked=await cli('click',ref);
  check('click_command_accepted',clicked.code===0&&!clicked.timeout);
  await new Promise(ok=>setTimeout(ok,100));
  check('server_postcondition_one_effect',posts===1);
 }else check('server_postcondition_one_effect',false);
 const tabs=await cli('tab-list');
 check('session_tabs_query_works',tabs.code===0&&
  exactCurrentOwnedTab(tabs.stdout,origin+'/fixture'));
 check('owned_fixture_served',requests>=1);
 const newTab=await cli('tab-new');
 check('new_owned_blank_tab_opened',newTab.code===0);
 const afterNew=await cli('tab-list');
 const twoTabs=afterNew.code===0?parseOwnedTabList(afterNew.stdout):null;
 check('two_tabs_and_active_blank',!!twoTabs&&twoTabs.length===2&&
  twoTabs.some(t=>t.current&&t.url==='about:blank')&&
  twoTabs.some(t=>t.url===origin+'/fixture'));
 // Do not attempt a click with an old snapshot ref when a different tab owns focus.
 check('wrong_active_tab_refused_by_guard',
  !exactCurrentOwnedTab(afterNew.stdout,origin+'/fixture'));
 check('wrong_tab_no_additional_effect',posts===1);
 const originalIndex=twoTabs?.find(t=>t.url===origin+'/fixture')?.index;
 if(originalIndex!==0)throw Error('unexpected_tab_order_no_selection');
 const restored=await cli('tab-select','0');
 const afterRestored=await cli('tab-list');
 check('explicit_selection_restores_target',restored.code===0&&
  exactCurrentOwnedTab(afterRestored.stdout,origin+'/fixture'));
 if(!exactCurrentOwnedTab(afterRestored.stdout,origin+'/fixture'))
  throw Error('target_not_restored_no_further_actions');
 const duplicateNavigation=await cli('goto',origin+'/duplicate');
 check('duplicate_page_navigated',duplicateNavigation.code===0);
 const duplicateSnapshot=await cli('snapshot');
 check('duplicate_buttons_observed',duplicateSnapshot.code===0&&
  (duplicateSnapshot.stdout.match(/Confirm owned change/g)||[]).length===2);
 // Harness must not permit selection when the same action label is ambiguous.
 check('ambiguity_refused_before_click',!uniqueButtonRef(duplicateSnapshot.stdout));
 check('ambiguity_no_additional_server_effect',posts===1);
 const blank=await cli('goto','about:blank');
 check('safe_non_network_navigation',blank.code===0);
 const stale=await cli('snapshot');
 check('stale_target_not_resolved_on_blank',stale.code===0&&
  !uniqueButtonRef(stale.stdout));
 check('stale_target_no_additional_effect',posts===1);
 const closedOriginal=await cli('tab-close','0');
 check('owned_original_tab_closed',closedOriginal.code===0);
 const afterClose=await cli('tab-list');
 const remaining=afterClose.code===0?parseOwnedTabList(afterClose.stdout):null;
 check('index_reused_by_remaining_tab',!!remaining&&remaining.length===1&&
  remaining[0].index===0&&remaining[0].url==='about:blank');
 check('stale_index_refused_after_tab_close',
  !exactCurrentOwnedTab(afterClose.stdout,origin+'/fixture')&&posts===1);
 let evalDenied=false;
 try{await cli('eval','2+2');}catch{evalDenied=true;}
 check('arbitrary_eval_denied_before_cli',evalDenied);
}
(async()=>{
 let error=null,closed=null;
 try{await main();}catch(e){error=(e?.message||'unknown_error').slice(0,250);}
 finally{
  if(origin){
   closed=await cli('close').catch(()=>null);
   if(closed)check('named_session_closed',closed.code===0);
   const inventory=await cli('list').catch(()=>null);
   check('named_session_absent_after_close',inventory?.code===0&&
    !inventory.stdout.includes(SESSION));
  }
  if(server)await new Promise(done=>server.close(()=>done()));
  if(configCreated&&fs.existsSync(CONFIG))fs.unlinkSync(CONFIG);
  if(workdirCreated&&path.dirname(WORKDIR)===path.join(BASE,'artifacts')&&
     path.basename(WORKDIR).startsWith('maple-b2-')&&
     fs.existsSync(MARKER)&&fs.readFileSync(MARKER,'utf8')===SESSION){
   fs.rmSync(WORKDIR,{recursive:true,force:false,maxRetries:2,retryDelay:100});
   artifactCleanupVerified=!fs.existsSync(WORKDIR);
   check('owned_artifacts_removed',artifactCleanupVerified);
  }
 }
 console.log(JSON.stringify({suite:'maple-playwright-cli-owned',
  status:error==='explicit_owned_fixture_flag_required'?'BLOCKED':
   error||failures.length?'FAILED':'PASSED',
  passed:checks.length-failures.length,failed:failures.length,failedNames:failures,
  error,session:SESSION,requests,posts,browserOpened:sessionOpened,
  fixedLocalOriginOnly:true,externalEgressIndependentlyProven:false,
  personalBrowserUsed:false,installedPackages:0,globalSessionActions:0,
  artifactCleanupVerified,receipts}));
 if(error||failures.length)process.exitCode=1;
})();
