'use strict';
const {resolveWinAppWindow}=require('./maple-winapp-window-reader.cjs');
let passed=0;const failed=[];
const check=(name,ok)=>{if(ok)passed++;else failed.push(name);};
const now=Date.now();
const expected={pid:4915,hwnd:328584,processStartTicks:'638970000000000000'};
const good=()=>({expected,before:{...expected},after:{...expected},
 winapp:{windows:[{hwnd:expected.hwnd,elements:[{type:'Text',name:'DO_NOT_LEAK'}]}]},
 observedAtMs:now-100,nowMs:now});
const run=changes=>resolveWinAppWindow({...good(),...changes});
const a=run();
check('found_exact',a.status==='FOUND'&&a.execution==='NONE'&&a.trustedGrant===false);
check('identity_resolved',JSON.stringify(a.identity)===JSON.stringify(expected));
check('no_winapp_text',!JSON.stringify(a).includes('DO_NOT_LEAK'));
check('no_action_methods',Object.keys(require('./maple-winapp-window-reader.cjs')).join(',')==='resolveWinAppWindow');
check('changed_pid',run({after:{...expected,pid:2}}).reason==='window_identity_changed');
check('changed_hwnd',run({after:{...expected,hwnd:222}}).reason==='window_identity_changed');
check('recycled_process',run({after:{...expected,processStartTicks:'638970000000000001'}}).status==='BLOCKED');
check('wrong_before',run({before:{...expected,pid:2}}).status==='BLOCKED');
check('missing_attestation',run({before:null}).status==='BLOCKED');
check('extra_attestation_key',run({before:{...expected,windowTitle:'private'}}).status==='BLOCKED');
check('missing_start_tick',run({expected:{pid:4915,hwnd:328584}}).status==='BLOCKED');
check('window_missing',run({winapp:{windows:[]}}).status==='BLOCKED');
check('window_ambiguous',run({winapp:{windows:[good().winapp.windows[0],good().winapp.windows[0]]}}).status==='BLOCKED');
check('wrong_window',run({winapp:{windows:[{hwnd:444,elements:[]}]}}).status==='BLOCKED');
check('malformed_children',run({winapp:{windows:[{hwnd:328584,elements:null}]}}).status==='BLOCKED');
check('numeric_string_hwnd',run({winapp:{windows:[{hwnd:'328584',elements:[]}]}}).status==='FOUND');
check('oversized_hwnd_denied',run({winapp:{windows:[{hwnd:'999999999999999999999',elements:[]}]}}).status==='BLOCKED');
check('stale_result',run({observedAtMs:now-6000}).status==='STALE');
check('future_result',run({observedAtMs:now+100}).status==='STALE');
check('bad_observation_time',run({observedAtMs:NaN}).status==='BLOCKED');
console.log(JSON.stringify({suite:'maple-winapp-window-reader',
 status:failed.length?'FAILED':'PASSED',passed,failed:failed.length,failedNames:failed,
 evidence:'SYNTHETIC_ONLY',windowsInput:0}));
if(failed.length)process.exitCode=1;
