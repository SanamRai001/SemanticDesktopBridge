'use strict';
// Local test evidence only. No caller-selected output paths or arbitrary
// file reader. A screenshot may still reveal visible application data.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex'),ID=/^[a-f0-9]{32}$/,HASH=/^[a-f0-9]{64}$/,MAX=196608;
const canonical=p=>process.platform==='win32'?path.resolve(p).toLowerCase():path.resolve(p);
function safeDir(dir){const st=fs.lstatSync(dir);if(!st.isDirectory()||st.isSymbolicLink()||canonical(fs.realpathSync.native(dir))!==canonical(dir))throw Error('unsafe_evidence_directory')}
function evidencePath(id){if(typeof id!=='string'||!ID.test(id))throw Error('invalid_evidence_id');const base=fs.realpathSync.native(os.tmpdir());safeDir(base);return path.join(base,'maple-qa-evidence-'+id)}
async function capture(page,assertPage){
 await assertPage();
 const viewport=page.viewportSize();
 if(!viewport||viewport.width<320||viewport.width>1920||viewport.height<480||viewport.height>1200)throw Error('unsupported_evidence_viewport');
 const url=page.url();
 const bytes=await page.screenshot({type:'jpeg',quality:60,animations:'disabled',caret:'hide',scale:'css',timeout:4000,
  mask:[page.locator('input,textarea,select,[contenteditable],[data-private],[autocomplete="current-password"],[autocomplete="new-password"],iframe')],maskColor:'#111111'});
 await assertPage();if(page.url()!==url)throw Error('evidence_page_changed');
 if(bytes.length<4||bytes.length>MAX||bytes[0]!==255||bytes[1]!==216||bytes.at(-2)!==255||bytes.at(-1)!==217)throw Error('evidence_size_or_format_invalid');
 const id=crypto.randomBytes(16).toString('hex'),dir=evidencePath(id);fs.mkdirSync(dir);safeDir(dir);
 const file=path.join(dir,'viewport.jpg');fs.writeFileSync(file,bytes,{flag:'wx'});
 return {id,sha256:sha(bytes),bytes:bytes.length,mime:'image/jpeg',viewport,scope:'OWNED_LOCAL_TEST_PAGE',maskedControls:true,localPath:file};
}
function readEvidence(id,pin){
 if(typeof pin!=='string'||!HASH.test(pin))throw Error('invalid_evidence_pin');
 const dir=evidencePath(id);safeDir(dir);const file=path.join(dir,'viewport.jpg'),st=fs.lstatSync(file);
 if(!st.isFile()||st.isSymbolicLink()||st.size<4||st.size>MAX||canonical(fs.realpathSync.native(file))!==canonical(file))throw Error('unsafe_evidence_file');
 const b=fs.readFileSync(file);if(sha(b)!==pin||b[0]!==255||b[1]!==216||b.at(-2)!==255||b.at(-1)!==217)throw Error('evidence_integrity_mismatch');
 return b;
}
function createDiagnostics(){
 const counts=new Map();
 function record(kind,reason,detail=''){
  const k=JSON.stringify({kind,reason,...(detail?{detail}:{})});
  if(counts.has(k))counts.set(k,counts.get(k)+1);else if(counts.size<24)counts.set(k,1);
  else{const overflow=JSON.stringify({kind:'diagnostic',reason:'additional_categories'});counts.set(overflow,(counts.get(overflow)||0)+1)}
 }
 function consoleError(message){
  // Never return raw page logs, stack traces, URLs, headers or values.
  const text=String(message||'');
  const code=text.match(/\bERR_(BLOCKED_BY_CLIENT|FAILED|CONNECTION_REFUSED|CONNECTION_RESET|TIMED_OUT|ABORTED|NAME_NOT_RESOLVED)\b/)?.[0];
  record('console',code||(/Failed to load resource/i.test(text)?'RESOURCE_LOAD_ERROR':'APPLICATION_CONSOLE_ERROR'));
 }
 function pageError(error){const name=String(error?.name||'');record('page',['TypeError','ReferenceError','SyntaxError','RangeError','Error'].includes(name)?name:'UNCAUGHT_ERROR')}
 return {record,consoleError,pageError,summary:()=>[...counts].map(([k,count])=>({...JSON.parse(k),count}))};
}
module.exports={capture,readEvidence,createDiagnostics};
