'use strict';
// Explicit opt-in for CLI-shaped requests that exactly match an existing
// typed developer job. Never interpret arbitrary shell text. No new grant,
// execution engine or caller-supplied authorization. All target and rank
// preflights remain in the existing typed route.
const fs=require('node:fs'),path=require('node:path');
const allowed=new Set(['action','program','args','cwd','timeoutMs','requestKey','approvalMode','scheduling']);
const scripts=new Set(['test','lint','typecheck','build','test:unit','test:ci']);
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype;
const fail=reason=>({schema:'maple.host-job/0.1',status:'BLOCKED',reason});
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
function absolute(p){
 return typeof p==='string'&&p.length>0&&p.length<=500&&path.isAbsolute(p)&&!p.startsWith('\\\\')&&!/[\0-\x1f*?"<>|]/.test(p)&&same(path.resolve(p),p);
}
function relativeFile(root,arg){
 if(typeof arg!=='string'||arg.length<1||arg.length>500||arg.startsWith('-')||/[\0-\x1f*?"<>|]/.test(arg))return null;
 // Permit native separators, but reject traversal, drive-relative paths,
 // and any path syntax that could be interpreted as CLI options or a glob.
 const parts=arg.replace(/\\/g,'/').split('/');
 if(parts.some(x=>x==='..')||(!path.isAbsolute(arg)&&arg.includes(':')))return null;
 const rel=path.relative(root,path.resolve(root,arg)).split(path.sep).join('/');
 if(!rel||rel.length>240||path.isAbsolute(rel)||rel.startsWith('../')||!/\.(?:cjs|mjs|js)$/i.test(rel))return null;
 if(rel.split('/').some(x=>!x||x==='.'||x==='..'||x.endsWith('.')||/[:\\]|^(?:\.git|\.ssh|node_modules|dist|build|coverage|\.aws|secrets|credentials)$|secret|credential|password|token|api[-_]?key|private[-_]?key/i.test(x)))return null;
 return rel;
}
function normalizeRank2Launch(input,{nodeExe=process.execPath,hasGitRoot=root=>fs.existsSync(path.join(root,'.git'))}={}){
 if(!plain(input)||input.action!=='start'||input.approvalMode!=='rank2'||Object.keys(input).some(k=>!allowed.has(k))||
 !absolute(input.program)||!absolute(nodeExe)||!same(input.program,nodeExe)||!absolute(input.cwd)||
 !Array.isArray(input.args)||!input.args.every(x=>typeof x==='string')||
 !Number.isInteger(input.timeoutMs)||input.timeoutMs<1000||input.timeoutMs>86400000||
 !/^[a-f0-9]{32,64}$/.test(input.requestKey??''))return fail('invalid_rank2_cli_request');
 const a=input.args;let check;
 if(a.length===2&&a[0]==='--test'){
  const file=relativeFile(input.cwd,a[1]);
  if(!file||!hasGitRoot(input.cwd))return fail('rank2_cli_target_unverified');
  check={repo:input.cwd,operation:'node_test',path:file};
 }else if(a.length===3&&absolute(a[0])&&same(a[0],path.join(path.dirname(nodeExe),'node_modules','npm','bin','npm-cli.js'))&&a[1]==='run'&&scripts.has(a[2])){
  let root=input.cwd,cwd='.';
  if(!hasGitRoot(root)){
   const app=path.basename(root),parent=path.dirname(root),candidate=path.dirname(parent);
   if(path.basename(parent)!=='apps'||!['web','api'].includes(app)||!hasGitRoot(candidate))return fail('rank2_cli_target_unverified');
   root=candidate;cwd='apps/'+app;
  }
  check={repo:root,operation:'npm_script',cwd,script:a[2]};
 }else return fail('rank2_cli_not_equivalent_to_typed_check');
 return {status:'OK',args:{action:'start_dev',check,timeoutMs:input.timeoutMs,requestKey:input.requestKey,...(Object.hasOwn(input,'scheduling')?{scheduling:structuredClone(input.scheduling)}:{})}};
}
function createRank2CliRoute({projectRouter,typedRoute,genericRoute,normalize=normalizeRank2Launch,enabled=true}={}){
 if(typeof projectRouter?.route!=='function'||typeof typedRoute!=='function'||typeof genericRoute!=='function'||typeof normalize!=='function')throw Error('trusted_rank2_route_dependencies_required');
 return async input=>{
  if(input?.approvalMode!=='rank2')return genericRoute(input);
  if(!enabled)return fail('rank2_cli_not_enabled');
  let mapped;try{mapped=normalize(input)}catch{return fail('rank2_cli_target_unverified')}
  if(mapped.status!=='OK')return mapped;
  const r=await projectRouter.route('maple_host_job',mapped.args);
  if(r?.status!=='OK')return r??fail('rank2_cli_target_unverified');
  // Same typed job, including queue, request key, authorization continuation,
  // deadlines and resource scheduling. Never fall back to generic on denial.
  return typedRoute(r.args);
 };
}
function patchGateway(s){
 const a="const jobRoute=input=>genericCooperation&&input?.action==='start'&&Object.hasOwn(input,'scheduling')?genericCooperation.handle(input):longJob.handle(input);";
 const b="const genericJobRoute=input=>genericCooperation&&input?.action==='start'&&Object.hasOwn(input,'scheduling')?genericCooperation.handle(input):longJob.handle(input);\nconst jobRoute=require('./rank2-cli-routing.cjs').createRank2CliRoute({projectRouter,typedRoute:input=>longJob.handle(input),genericRoute:genericJobRoute,enabled:!!devJob});";
 const replace=(old,next)=>{if(s.split(old).length!==2)throw Error('rank2_cli_anchor:'+old.slice(0,80));s=s.replace(old,()=>next)};
 replace(a,b);
 replace("enum:['once','repeat_exact'],description:'Optional for generic start only. repeat_exact requires explicit local consent to repeated identical launches; never use for consequential actions.'","enum:['once','repeat_exact','rank2'],description:'Optional for generic start only. Prefer start_dev for tests/builds. rank2 explicitly routes an equivalent canonical Node single-test or Node npm-cli supported script invocation through existing validated typed Rank 2 checks; unsupported commands are refused, never fall back. once/repeat_exact preserve exact local approval.'");
 replace("start requires exact local command approval.","start requires exact local command approval unless explicitly using approvalMode rank2 for an equivalent typed test/build command. Do not use generic start or short host_command for supported typed checks; prefer start_dev/dev_check to reuse Rank 2.");
 return s;
}
module.exports={normalizeRank2Launch,createRank2CliRoute,patchGateway};
