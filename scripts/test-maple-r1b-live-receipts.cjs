'use strict';
// Fixture-only receipt verifier: consumes locally-sanitized WinApp observations on stdin.
// It never reads OS state, sends inputs, or opens another window.
const {resolveWinAppWindow}=require('./maple-winapp-window-reader.cjs');
let raw='',error=null;
process.stdin.setEncoding('utf8');
process.stdin.on('data',c=>{
 raw+=c;
 if(raw.length>65536){error='input_limit';process.stdin.destroy();}
});
process.stdin.on('end',()=>{
 const checks=[];
 const test=(name,ok)=>checks.push({name,ok:!!ok});
 let stage='parse_json';
 try{
  if(error)throw Error(error);
  // Windows PowerShell 5.1 may prefix piped UTF-8 JSON with a BOM.
  const samples=JSON.parse(raw.replace(/^\uFEFF/,''));
  stage='validate_samples';
  if(!Array.isArray(samples)||samples.length!==10)throw Error('expected_ten_owned_fixture_samples');
  for(let i=0;i<samples.length;i++){
   stage='sample_'+i;
   const sample=samples[i];
   const receipt=resolveWinAppWindow(sample);
   test('trial_'+i+'_scoped_winapp',
     receipt.status==='FOUND'&&receipt.execution==='NONE'&&receipt.trustedGrant===false&&
     receipt.identity.pid===sample.expected.pid&&receipt.identity.hwnd===sample.expected.hwnd&&
     receipt.identity.processStartTicks===sample.expected.processStartTicks&&
     !Object.hasOwn(receipt,'elements')&&!Object.hasOwn(receipt,'title'));
   test('trial_'+i+'_stale_rejected',resolveWinAppWindow({
     ...sample,nowMs:sample.observedAtMs+6000
   }).status==='STALE');
   test('trial_'+i+'_recycled_process_rejected',resolveWinAppWindow({
     ...sample,after:{...sample.after,processStartTicks:'1'}
   }).status==='BLOCKED');
  }
 }catch(e){test('fixture_input_invalid',false);error='invalid_at_'+stage;}
 const failures=checks.filter(x=>!x.ok).map(x=>x.name);
 console.log(JSON.stringify({suite:'maple-r1b-winapp-live-receipts',
  status:failures.length?'FAILED':'PASSED',
  passed:checks.length-failures.length,failed:failures.length,failures,
  evidence:'OWNED_OFFSCREEN_WPF_READ_ONLY',userInput:0,
  realAppControl:false,realWindowAttestationByHost:true,
  errorCode:error,
  inputLength:raw.length,firstCharCode:raw.length?raw.charCodeAt(0):null,
  exceededInputLimit:raw.length>65536
 }));
 if(failures.length)process.exitCode=1;
});
