'use strict';
// Pure synthetic adapter snapshots; NEVER reads an actual browser, desktop, or account.
const {resolveSession,supportedKinds}=require('./maple-session-core.cjs');
const NOW=500_000;
const browser=(over={})=>({
  kind:'browser',provider:'playwright-managed',
  identity:{browserId:'b1',contextId:'c1',pageId:'tab-1'},
  origin:'https://music.example',observedAtMs:NOW-250,...over
});
const win=(over={})=>({
  kind:'window',provider:'windows-uia',
  identity:{pid:4880,hwnd:328584,processStartTicks:'638970000000000000'},
  observedAtMs:NOW-250,...over
});
const media=(over={})=>({
  kind:'media',provider:'windows-gsmtc',
  identity:{sourceId:'firefox',sessionKey:'synthetic-session-1'},
  observedAtMs:NOW-250,...over
});
const run=(kind,sessions,extra={})=>resolveSession({kind,sessions,nowMs:NOW,...extra});
let passed=0;const failed=[];
function check(name,value){
  if(value){passed++;return;}
  failed.push(name);
}
const kinds=supportedKinds();
check('three_typed_adapters',kinds.length===3 &&
  kinds.every(k=>k.actions===false&&k.contractOnly===true&&k.liveDiscovery===false&&k.maxAgeMs===5000));
check('browser_unique',run('browser',[browser()]).status==='FOUND');
check('browser_origin_bound',run('browser',[browser()],{origin:'https://music.example'}).status==='FOUND');
check('browser_wrong_origin',run('browser',[browser()],{origin:'https://other.example'}).status==='NOT_FOUND');
check('browser_no_session',run('browser',[]).status==='NOT_FOUND');
check('media_no_session',run('media',[]).status==='NOT_FOUND');
check('window_unique',run('window',[win()]).status==='FOUND');
check('media_unique',run('media',[media()]).status==='FOUND');
check('browser_focus_switch_same_tab',run('browser',[browser({observedAtMs:NOW-100})],{
  expected:browser().identity
}).status==='FOUND');
check('browser_selected_other_tab',run('browser',[
  browser({identity:{browserId:'b1',contextId:'c1',pageId:'tab-2'}})
],{expected:browser().identity}).status==='NOT_FOUND');
check('browser_restarted',run('browser',[
  browser({identity:{browserId:'b2',contextId:'c1',pageId:'tab-1'}})
],{expected:browser().identity}).status==='NOT_FOUND');
check('browser_context_replaced',run('browser',[
  browser({identity:{browserId:'b1',contextId:'c2',pageId:'tab-1'}})
],{expected:browser().identity}).status==='NOT_FOUND');
check('browser_origin_navigation',run('browser',[
  browser({origin:'https://new.example'})
],{expected:browser().identity,origin:'https://music.example'}).status==='NOT_FOUND');
check('browser_ambiguous_unbound',run('browser',[
  browser(),browser({identity:{browserId:'b1',contextId:'c1',pageId:'tab-2'}})
]).status==='AMBIGUOUS');
check('browser_exact_selects_one',run('browser',[
  browser(),browser({identity:{browserId:'b1',contextId:'c1',pageId:'tab-2'}})
],{expected:browser().identity}).status==='FOUND');
check('browser_duplicate_exact_denied',run('browser',[browser(),browser()],{
  expected:browser().identity
}).status==='AMBIGUOUS');
check('media_ambiguous_unbound',run('media',[
  media(),media({identity:{sourceId:'firefox',sessionKey:'synthetic-session-2'}})
]).status==='AMBIGUOUS');
check('window_changed_hwnd',run('window',[win({identity:{...win().identity,hwnd:123}})],{
  expected:win().identity
}).status==='NOT_FOUND');
check('window_recycled_pid_start_denied',run('window',[win({
  identity:{...win().identity,processStartTicks:'638970000000000001'}
})],{expected:win().identity}).status==='NOT_FOUND');
check('window_missing_start_denied',run('window',[win({
  identity:{pid:4880,hwnd:328584}
})]).status==='BLOCKED');
check('stale_browser',run('browser',[browser({observedAtMs:NOW-5100})]).status==='STALE');
check('future_browser',run('browser',[browser({observedAtMs:NOW+1})]).status==='STALE');
check('stale_other_session_fail_closed',run('browser',[
  browser(),browser({identity:{browserId:'b1',contextId:'c1',pageId:'tab-2'},observedAtMs:NOW-8000})
],{expected:browser().identity}).status==='STALE');
check('unsupported_kind',run('shell',[]).status==='BLOCKED');
check('mixed_adapter_snapshot',run('browser',[browser(),media()]).status==='BLOCKED');
check('unknown_provider_denied',run('browser',[
  browser({provider:'personal-firefox'})
]).status==='BLOCKED');
check('unapproved_metadata_denied',run('browser',[
  browser({title:'private song'})
]).status==='BLOCKED');
check('url_credential_denied',run('browser',[
  browser({origin:'https://me:pass@music.example'})
]).status==='BLOCKED');
check('non_origin_url_denied',run('browser',[
  browser({origin:'https://music.example/watch?v=123'})
]).status==='BLOCKED');
check('unapproved_http_denied',run('browser',[
  browser({origin:'http://music.example'})
]).status==='BLOCKED');
check('local_loopback_fixture_allowed',run('browser',[
  browser({origin:'http://127.0.0.1:12345'})
]).status==='FOUND');
check('invalid_expected_partial',run('window',[win()],{
  expected:{pid:4880,hwnd:328584}
}).status==='BLOCKED');
check('arbitrary_origin_on_window',run('window',[win()],{
  origin:'https://music.example'
}).status==='BLOCKED');
check('long_stale_budget_not_allowed',run('media',[media()],{
  maxAgeMs:60000
}).status==='BLOCKED');
check('negative_time_denied',run('browser',[browser()],{
  nowMs:-1
}).status==='BLOCKED');
check('too_many_sessions',run('media',Array.from({length:33},()=>media())).status==='BLOCKED');
const found=run('browser',[browser()]);
check('no_side_effect_authority',found.execution==='NONE'&&found.trustedGrant===false &&
  !Object.hasOwn(found,'authorization')&&!Object.hasOwn(found,'act'));
check('no_browser_user_data_leaked',found.status==='FOUND'&&
  !Object.hasOwn(found,'title')&&!Object.hasOwn(found,'url'));
check('session_core_does_not_expose_actions',Object.keys(require('./maple-session-core.cjs')).sort().join(',')===
  'resolveSession,supportedKinds');
console.log(JSON.stringify({
  suite:'maple-session-core',status:failed.length?'FAILED':'PASSED',
  passed,failed:failed.length,failedNames:failed,
  evidence:'SYNTHETIC_ONLY',osActions:0,actualBrowserAttached:false
}));
if(failed.length)process.exitCode=1;
