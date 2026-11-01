'use strict';
// Deterministic mock of the caller-owned Playwright object API. No browser/network/app is launched.
const {createManagedBrowserReader}=require('./maple-managed-browser-reader.cjs');
const {resolveSession}=require('./maple-session-core.cjs');
const origin='http://127.0.0.1:49152';
let connected=true;
let pages=[];
const context={pages:()=>pages};
const browser={isConnected:()=>connected,contexts:()=>[context]};
const reader=createManagedBrowserReader(browser,{allowedOrigin:origin});
const run=(arr,expected=null)=>resolveSession({
  kind:'browser',sessions:arr,expected,origin,nowMs:Date.now()
});
const makePage=(u)=>({url:()=>u,isClosed:()=>false});
let passed=0;const failures=[];
function assert(name,ok){if(ok)passed++;else failures.push(name);}
assert('initially_empty',reader.snapshot().length===0);
const primary=makePage(origin+'/fixture');
pages=[primary];
const s1=reader.snapshot(),sel=run(s1);
assert('single_fixture_session',sel.status==='FOUND');
assert('origin_only_no_full_url',s1[0].origin===origin&&!Object.hasOwn(s1[0],'url'));
assert('same_page_stable_id',reader.snapshot()[0].identity.pageId===sel.identity.pageId);
const spare=makePage(origin+'/other');
pages=[spare,primary];
assert('two_pages_ambiguous',run(reader.snapshot()).status==='AMBIGUOUS');
assert('focus_order_change_keeps_identity',run(reader.snapshot(),sel.identity).status==='FOUND');
pages=[primary,spare];
assert('reordered_pages_keep_identity',run(reader.snapshot(),sel.identity).status==='FOUND');
pages=[spare];
assert('page_closed_not_found',run(reader.snapshot(),sel.identity).status==='NOT_FOUND');
pages=[makePage('about:blank')];
assert('out_of_origin_skipped',reader.snapshot().length===0);
const next=makePage(origin+'/fixture');
pages=[next];
assert('new_page_gets_new_id',run(reader.snapshot(),sel.identity).status==='NOT_FOUND');
connected=false;
assert('browser_disconnect_returns_no_sessions',reader.snapshot().length===0);
assert('reject_non_origin_url',(()=>{
 try{createManagedBrowserReader(browser,{allowedOrigin:origin+'/fixture'});return false;}
 catch{return true;}
})());
assert('reject_untrusted_http_origin',(()=>{
 try{createManagedBrowserReader(browser,{allowedOrigin:'http://example.com'});return false;}
 catch{return true;}
})());
assert('reject_invalid_browser',(()=>{
 try{createManagedBrowserReader({},{allowedOrigin:origin});return false;}
 catch{return true;}
})());
assert('reader_has_no_action_methods',
 Object.keys(reader).join(',')==='snapshot'&&typeof reader.snapshot==='function');
assert('no_action_authority',sel.execution==='NONE'&&sel.trustedGrant===false);
console.log(JSON.stringify({
  suite:'maple-managed-browser-reader',status:failures.length?'FAILED':'PASSED',
  passed,failed:failures.length,failedNames:failures,
  evidence:'MOCK_ADAPTER_ONLY',personalBrowserTouched:false,osInput:0
}));
if(failures.length)process.exitCode=1;
