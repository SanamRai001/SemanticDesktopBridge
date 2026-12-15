'use strict';
// Temporary developer-only MCP adapter, not a host security boundary.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash, randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { TextDecoder } = require('node:util');
const repoConfig = require('./config-loader.cjs').loadRepoConfig();
const {scanRepositories}=require('./discovery.cjs');
let discoveredCache=null;
const CACHE_MS=30000;
function registry(refresh=false,forceScan=false){
 const now=Date.now();
 if(refresh||forceScan||!discoveredCache||now-discoveredCache.at>CACHE_MS){
  const discovery=repoConfig.discovery?.enabled===true?scanRepositories(repoConfig.discovery,{refresh:forceScan}):{repositories:{},roots:[],visited:0,ignoredSymlinks:0,errors:0,truncated:false,elapsedMs:0};
  const merged={...repoConfig.repositories};
  const normalizedPath=p=>{
   let canonical;try{canonical=fs.realpathSync.native(path.resolve(p));}
   catch{canonical=path.resolve(p)}
   return canonical.replaceAll('\\','/').toLowerCase();
  };
  const paths=new Set(Object.values(merged).map(v=>normalizedPath(v.path)));
  for(const [id,info] of Object.entries(discovery.repositories)){
   const normalized=normalizedPath(info.path);
   if(!paths.has(normalized)){merged[id]=info;paths.add(normalized);}
  }
  discoveredCache={at:now,repositories:merged,discovery};
 }
 return discoveredCache;
}
const SCHEMA='maple.dev/0.2';
const SHA=/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
const FILESHA=/^[a-f0-9]{64}$/;
const EDIT_EXT=new Set(['.js','.jsx','.ts','.tsx','.cjs','.mjs','.mts','.cts','.json','.md','.css','.scss','.html','.yml','.yaml','.sql','.txt','.ps1','.toml','.xml','.svg','.vue','.svelte','.py','.go','.rs']);
const BLOCK_SEGMENTS=new Set(['.git','node_modules','.next','dist','build','coverage','.venv','venv','.ssh','.aws','secrets','credentials','private','certs','certificates','.turbo']);
const BLOCK_FILES=/(^|[._-])(secret|credential|password|token|apikey|api-key|private[-_]?key)([._-]|$)|^\.env($|\.)|^\.npmrc$|^\.pypirc$|^id_(rsa|ed25519|ecdsa)|\.(key|pem|p12|pfx|kdbx|sqlite|db|log|map)$/i;
const decode=new TextDecoder('utf-8',{fatal:true});
const grants=Object.freeze({write:false,test:false,commit:false,push:false});
const {isAuthorized}=require('./rank-execution-context.cjs');
const {ALLOWED_BOUNDED_NPM_SCRIPTS}=require('./authz-catalog.cjs');
const ALLOWED_NPM_SCRIPT_SET=new Set(ALLOWED_BOUNDED_NPM_SCRIPTS);
const receiptDir=path.join(process.env.LOCALAPPDATA||path.join(os.homedir(),'.local','share'),'Maple','dev-bridge');
function keys(v,allowed,required=[]){return v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).every(k=>allowed.includes(k))&&required.every(k=>Object.hasOwn(v,k));}
function blocked(reason){return {schema:SCHEMA,status:'BLOCKED',reason};}
function fail(reason,meta){return {schema:SCHEMA,status:'FAILED',reason,...meta};}
function ok(meta){return {schema:SCHEMA,status:'OK',...meta};}
function sha(buf){return createHash('sha256').update(buf).digest('hex');}
function audit(tool,args,result,elapsedMs){
 try{
  fs.mkdirSync(receiptDir,{recursive:true,mode:0o700});
  const receipt={schema:'maple.dev.receipt/0.2',at:new Date().toISOString(),tool,repo:args?.repo||'maple',path:typeof args?.path==='string'?args.path:null,status:result.status,reason:result.reason||null,elapsedMs};
  fs.appendFileSync(path.join(receiptDir,'receipts.jsonl'),JSON.stringify(receipt)+'\n',{mode:0o600});
 }catch{/* best effort; receipts aren't tamper proof */}
}
function childEnvironment(){
 const env={...process.env};
 // Never hand tunnel authentication or bridge approvals to project scripts/tests.
 for(const k of Object.keys(env)){if(/(SECRET|PASSWORD|TOKEN|API_KEY|_PRIVATE_KEY|^MAPLE_DEV_.*APPROVED$)/i.test(k))delete env[k];}
 env.GIT_OPTIONAL_LOCKS='0';env.GIT_TERMINAL_PROMPT='0';env.GIT_PAGER='cat';
 return env;
}
/**
 * Resolve a repository-relative package directory that declares package.json.
 * Replaces the historical hardcoded 'apps/web' / 'apps/api' list, which made this
 * function unusable for repositories with any other layout. Containment is enforced
 * by the caller via validPath(); this only rejects unsafe *shapes*.
 */
function resolvePackageDir(rel){
 if(rel==='.')return '.';
 if(typeof rel!=='string'||rel.length<1||rel.length>240)return null;
 if(rel.includes('\\')||rel.includes('\0')||rel.startsWith('/')||/^[A-Za-z]:/.test(rel)||rel.includes('//'))return null;
 const parts=rel.split('/');
 if(parts.some(p=>!p||p==='.'||p==='..'||p.endsWith('.')))return null;
 if(parts.some(p=>BLOCK_SEGMENTS.has(p.toLowerCase())))return null;
 return parts.join('/');
}
function run(root,command,args,timeoutMs=8000){
 const began=Date.now();
 const p=spawnSync(command,args,{cwd:root,encoding:'utf8',shell:false,windowsHide:true,timeout:timeoutMs,maxBuffer:256*1024,
  env:childEnvironment()});
 const output=(p.stdout||'')+(p.stderr||'');
 return {exitCode:p.status??null,elapsedMs:Date.now()-began,timedOut:p.error?.code==='ETIMEDOUT',errorCode:p.error?.code||null,output:output.slice(0,16000),truncated:output.length>16000};
}
function repository(args,opts=null){
 if(opts&&opts.resolvedRepo){
  const rr=opts.resolvedRepo;
  const root=path.resolve(rr.root);
  if(!fs.existsSync(root)||!fs.statSync(root).isDirectory())throw Error('repo_unavailable');
  if(!fs.existsSync(path.join(root,'.git')))throw Error('repo_not_git_checkout');
  const result=run(root,'git',['rev-parse','--show-toplevel'],5000);
  const top=(result.output||'').trim().replaceAll('\\','/').replace(/\/$/,'');
  if(result.exitCode!==0||top.toLowerCase()!==root.replaceAll('\\','/').replace(/\/$/,'').toLowerCase())throw Error('repo_identity_mismatch');
  if(rr.info?.expectedRemote){
   const rem=run(root,'git',['remote','get-url','origin'],5000);
   if(rem.exitCode!==0||!safeRemoteMatch(rem.output.trim(),rr.info.expectedRemote))throw Error('remote_identity_mismatch');
  }
  return {id:rr.id,root,info:rr.info||{path:root}};
 }
 const repo=args.repo??'maple';
 const registered=registry().repositories;
 if(typeof repo!=='string'||!Object.hasOwn(registered,repo))throw Error('repo_not_registered');
 const info=registered[repo];
 const root=path.resolve(info.path);
 if(!fs.existsSync(root)||!fs.statSync(root).isDirectory())throw Error('repo_unavailable');
 // Accept normal Git repositories and Git worktrees (whose .git is a file).
 if(!fs.existsSync(path.join(root,'.git')))throw Error('repo_not_git_checkout');
 const result=run(root,'git',['rev-parse','--show-toplevel'],5000);
 const top=(result.output||'').trim().replaceAll('\\','/').replace(/\/$/,'');
 if(result.exitCode!==0||top.toLowerCase()!==root.replaceAll('\\','/').replace(/\/$/,'').toLowerCase())throw Error('repo_identity_mismatch');
 if(info.expectedRemote){
  const rem=run(root,'git',['remote','get-url','origin'],5000);
  if(rem.exitCode!==0||!safeRemoteMatch(rem.output.trim(),info.expectedRemote))throw Error('remote_identity_mismatch');
 }
 return {id:repo,root,info};
}
function safeRemoteMatch(raw,expected){
 // Accept normal github HTTPS and SSH remotes, never print credential-bearing URLs.
 try{
  const url=raw.startsWith('git@github.com:')?'https://github.com/'+raw.slice('git@github.com:'.length):raw;
  const u=new URL(url);
  return ['https:','ssh:'].includes(u.protocol)&&u.hostname.toLowerCase()==='github.com'&&
    (u.username===''||(u.protocol==='ssh:'&&u.username==='git'))&&!u.password&&('github.com'+u.pathname.replace(/\.git$/,'').replace(/\/$/,'')).toLowerCase()===expected.toLowerCase();
 }catch{return false;}
}
function validPath(root,rel,writable=false){
 if(typeof rel!=='string'||!rel||rel.length>240||rel.includes('\\')||rel.includes('\0')||/[:*?"<>|]/.test(rel)||path.isAbsolute(rel))throw Error('invalid_path');
 const seg=rel.split('/');
 if(seg.some(x=>!x||x==='.'||x==='..'||BLOCK_SEGMENTS.has(x.toLowerCase())))throw Error('blocked_path');
 if(BLOCK_FILES.test(seg[seg.length-1]))throw Error('sensitive_file');
 const abs=path.resolve(root,...seg);
 const rel2=path.relative(root,abs);
 if(!rel2||rel2.startsWith('..')||path.isAbsolute(rel2))throw Error('out_of_scope');
 if(writable&&!EDIT_EXT.has(path.extname(abs).toLowerCase()))throw Error('file_type_not_allowed');
 const parent=fs.realpathSync(path.dirname(abs));
 const actualRoot=fs.realpathSync(root);
 const parentRel=path.relative(actualRoot,parent);
 if(parentRel.startsWith('..')||path.isAbsolute(parentRel))throw Error('symlink_escape');
 if(fs.existsSync(abs)&&fs.lstatSync(abs).isSymbolicLink())throw Error('symlink_file');
 return abs;
}
function readUtf8(abs,max=1024*1024){
 const st=fs.lstatSync(abs);
 if(!st.isFile()||st.size>max)throw Error('file_too_large_or_not_regular');
 const buf=fs.readFileSync(abs);const text=decode.decode(buf);
 if(text.includes('\0'))throw Error('binary_file');return {buf,text};
}
function repoList(args){
 if(!keys(args,['refresh'])||(Object.hasOwn(args,'refresh')&&typeof args.refresh!=='boolean'))return blocked('invalid_arguments');
 const current=registry(true,args.refresh===true);
 const repos=[];
 for(const [id,info] of Object.entries(current.repositories)){
  // Only the pinned aliases need an up-front remote-identity attestation.
  // Discovered paths are validated as exact Git roots on each subsequent action.
  if(Object.hasOwn(repoConfig.repositories,id)){
   try{const r=repository({repo:id});repos.push({id,path:r.root,status:'AVAILABLE'});}
   catch(e){repos.push({id,path:info.path,status:'UNAVAILABLE',reason:e.message});}
  }else repos.push({id,path:info.path,status:'DISCOVERED_UNVERIFIED_GIT_IDENTITY'});
 }
 return ok({execution:'REGISTERED_AND_DISCOVERED_GIT_CHECKOUTS',repos,grants,configStatus:repoConfig.configStatus||null,configWarning:repoConfig.configWarning||null,discovery:{scannedRoots:current.discovery.roots,visitedDirectories:current.discovery.visited,ignoredSymlinks:current.discovery.ignoredSymlinks,scanErrors:current.discovery.errors,truncated:current.discovery.truncated,fromCache:current.discovery.fromCache===true,elapsedMs:current.discovery.elapsedMs}});
}
function gitRead(args,ctx){
 if(!keys(args,['repo','operation','path'],['operation']))return blocked('invalid_arguments');
 let argv;
 switch(args.operation){
  case 'status':argv=['status','--short','--branch','--untracked-files=normal'];break;
  case 'log':argv=['log','-8','--format=%H %s'];break;
  case 'branches':argv=['branch','--no-color','--list'];break;
  case 'worktrees':argv=['worktree','list','--porcelain'];break;
  case 'head':argv=['rev-parse','HEAD'];break;
  case 'diff':case 'staged_diff':
   if(typeof args.path!=='string')return blocked('path_required_for_diff');
   validPath(ctx.root,args.path);
   argv=['diff','--no-ext-diff','--no-textconv','--no-color'];
   if(args.operation==='staged_diff')argv.push('--cached');
   argv.push('--',args.path);break;
  default:return blocked('invalid_arguments');
 }
 if(!['diff','staged_diff'].includes(args.operation)&&args.path!==undefined)return blocked('path_not_supported');
 const res=run(ctx.root,'git',argv,8000);
 return res.exitCode===0?ok({repo:ctx.id,execution:'GIT_READONLY',...res}):fail('git_command_failed',res);
}
function search(args,ctx){
 if(!keys(args,['repo','operation','query','prefix'],['operation','query'])||typeof args.query!=='string'||
  args.query.length<1||args.query.length>120||!['files','text'].includes(args.operation))return blocked('invalid_arguments');
 if(args.prefix!==undefined){
  if(typeof args.prefix!=='string'||!args.prefix.endsWith('/'))return blocked('invalid_prefix');
  validPath(ctx.root,args.prefix+'dummy.js');
 }
 if(args.operation==='files'){
  const res=run(ctx.root,'git',['ls-files','--cached','--others','--exclude-standard'],8000);
  if(res.exitCode!==0)return fail('file_index_unavailable');
  const files=[];
  for(const p of res.output.split(/\r?\n/)){
   if(!p||!p.toLowerCase().includes(args.query.toLowerCase()))continue;
   if(args.prefix&&!p.startsWith(args.prefix))continue;
   try{validPath(ctx.root,p);files.push(p)}catch{}
   if(files.length>=40)break;
  }
  return ok({repo:ctx.id,execution:'BOUNDED_FILE_SEARCH',files,truncated:res.truncated||files.length===40});
 }
 const argv=['grep','--line-number','--no-color','-F','-I','-e',args.query,'--'];
 if(args.prefix)argv.push(args.prefix);
 const res=run(ctx.root,'git',argv,8000);
 if(res.exitCode!==0&&res.exitCode!==1)return fail('git_grep_failed');
 const matches=[];
 for(const line of res.output.split(/\r?\n/)){
  const m=line.match(/^([^:]+):(\d+):(.*)$/);
  if(!m)continue;
  try{validPath(ctx.root,m[1]);matches.push({path:m[1],line:Number(m[2]),text:m[3].slice(0,250)})}catch{}
  if(matches.length>=40)break;
 }
 return ok({repo:ctx.id,execution:'BOUNDED_TEXT_SEARCH',matches,truncated:res.truncated||matches.length===40});
}
function fileRead(args,ctx){
 if(!keys(args,['repo','path','startLine','endLine','offset','maxBytes','expectedSha256'],['path']))return blocked('invalid_arguments');
 const abs=validPath(ctx.root,args.path);
 if(['startLine','endLine','offset','maxBytes','expectedSha256'].some(k=>Object.hasOwn(args,k))){
  const r=require('./dev-range-read.cjs').rangeRead(ctx.root,abs,args);
  if(r.status!=='OK')return blocked(r.reason);
  const {status,...page}=r;return ok({repo:ctx.id,execution:'READONLY_FILE',path:args.path,...page});
 }
 const d=readUtf8(abs,256*1024);
 return ok({repo:ctx.id,execution:'READONLY_FILE',path:args.path,sha256:sha(d.buf),bytes:d.buf.length,content:d.text.slice(0,32000),truncated:d.text.length>32000});
}
function replaceText(args,ctx){
 if(!isAuthorized('write'))return blocked('session_write_grant_missing');
 if(!keys(args,['repo','path','expectedSha256','oldText','newText'],['path','expectedSha256','oldText','newText'])||
  typeof args.oldText!=='string'||args.oldText.length<1||args.oldText.length>40000||typeof args.newText!=='string'||args.newText.length>40000||
  typeof args.expectedSha256!=='string'||!FILESHA.test(args.expectedSha256))return blocked('invalid_arguments');
 const abs=validPath(ctx.root,args.path,true),before=readUtf8(abs);
 if(sha(before.buf)!==args.expectedSha256)return blocked('file_changed_since_read');
 const idx=before.text.indexOf(args.oldText);
 if(idx<0)return blocked('old_text_not_found');
 if(before.text.indexOf(args.oldText,idx+args.oldText.length)>=0)return blocked('old_text_not_unique');
 const next=before.text.slice(0,idx)+args.newText+before.text.slice(idx+args.oldText.length);
 if(next===before.text)return blocked('no_change');
 if(Buffer.byteLength(next)>1024*1024)return blocked('result_too_large');
 const temp=path.join(path.dirname(abs),`.maple-dev-${randomUUID()}.tmp`);
 try{
  fs.writeFileSync(temp,next,{flag:'wx',mode:fs.statSync(abs).mode&0o777});
  if(sha(fs.readFileSync(abs))!==args.expectedSha256)return blocked('file_changed_during_edit');
  fs.renameSync(temp,abs);
  return ok({repo:ctx.id,execution:'SCOPED_FILE_EDIT',path:args.path,beforeSha256:args.expectedSha256,afterSha256:sha(Buffer.from(next))});
 }finally{try{fs.unlinkSync(temp)}catch{}}
}
function createFile(args,ctx){
 if(!isAuthorized('write'))return blocked('session_write_grant_missing');
 if(!keys(args,['repo','path','content'],['path','content'])||typeof args.content!=='string'||Buffer.byteLength(args.content)>128*1024)return blocked('invalid_arguments');
 const abs=validPath(ctx.root,args.path,true);
 fs.writeFileSync(abs,args.content,{flag:'wx',mode:0o600});
 return ok({repo:ctx.id,execution:'SCOPED_FILE_CREATE',path:args.path,sha256:sha(Buffer.from(args.content))});
}
function check(args,ctx){
 if(!keys(args,['repo','operation','path','cwd','script'],['operation']))return blocked('invalid_arguments');
 let argv,exe,timeout=8000;
 if(args.operation==='git_diff_check'){
  if(typeof args.path!=='string')return blocked('path_required');
  validPath(ctx.root,args.path);argv=['diff','--check','--',args.path];exe='git';
 }else if(args.operation==='node_syntax'||args.operation==='node_test'){
  if(typeof args.path!=='string')return blocked('path_required');
  const abs=validPath(ctx.root,args.path);if(!fs.existsSync(abs))return blocked('file_not_found');
  if(!/\.(cjs|mjs|js)$/i.test(abs))return blocked('node_file_required');
  if(args.operation==='node_test'){
   if(!isAuthorized('test'))return blocked('session_test_grant_missing');
   if(!/(^|[\\/])[^\\/]+(?:\.test|\.spec)\.(cjs|mjs|js)$/i.test(abs))return blocked('named_test_file_required');
   argv=['--test',abs];timeout=20000;
  }else argv=['--check',abs];
  exe=process.execPath;
 }else if(args.operation==='npm_script'){
  if(!isAuthorized('test'))return blocked('session_test_grant_missing');
  const relDir=resolvePackageDir(args.cwd);
  if(!relDir||typeof args.script!=='string'||!ALLOWED_NPM_SCRIPT_SET.has(args.script))return blocked('unsupported_script');
  let abs;
  if(relDir==='.')abs=ctx.root;
  else abs=validPath(ctx.root,relDir+'/package.json');
  const pkgDir=relDir==='.'?ctx.root:path.dirname(abs);
  if(!fs.existsSync(path.join(pkgDir,'package.json')))return blocked('package_json_missing');
  const pkg=JSON.parse(readUtf8(path.join(pkgDir,'package.json')).text);
  if(!Object.hasOwn(pkg.scripts||{},args.script))return blocked('script_not_configured');
  const wd=pkgDir;
  // No shell input; npm executes repository-defined script, which is trusted local code.
  const npmCli=path.join(path.dirname(process.execPath),'node_modules','npm','bin','npm-cli.js');
  if(process.platform==='win32'&&!fs.existsSync(npmCli))return blocked('npm_cli_missing');
  const res=run(wd,process.platform==='win32'?process.execPath:'npm',process.platform==='win32'?[npmCli,'run',args.script]:['run',args.script],45000);
  return res.exitCode===0&&!res.timedOut?ok({repo:ctx.id,execution:'APPROVED_PROJECT_SCRIPT',...res}):fail(res.timedOut?'deadline_exceeded':'script_failed',res);
 }else return blocked('invalid_operation');
 if(args.cwd!==undefined||args.script!==undefined)return blocked('extraneous_parameters');
 const res=run(ctx.root,exe,argv,timeout);
 return res.exitCode===0&&!res.timedOut?ok({repo:ctx.id,execution:'BOUNDED_CHECK',...res}):fail(res.timedOut?'deadline_exceeded':'check_failed',res);
}
function branchAndHead(root,expectedBranch,expectedHead){
 if(typeof expectedBranch!=='string'||!expectedBranch||expectedBranch.length>160||typeof expectedHead!=='string'||!SHA.test(expectedHead))return false;
 const br=run(root,'git',['branch','--show-current'],5000);const head=run(root,'git',['rev-parse','HEAD'],5000);
 return br.exitCode===0&&head.exitCode===0&&br.output.trim()===expectedBranch&&head.output.trim()===expectedHead;
}
function gitStage(args,ctx){
 if(!isAuthorized('stage')&&!isAuthorized('write'))return blocked('session_write_grant_missing');
 if(!keys(args,['repo','paths','expectedBranch','expectedHead'],['paths','expectedBranch','expectedHead'])||
  !Array.isArray(args.paths)||!args.paths.length||args.paths.length>10||args.paths.some(p=>typeof p!=='string'))return blocked('invalid_arguments');
 if(!branchAndHead(ctx.root,args.expectedBranch,args.expectedHead))return blocked('git_state_changed');
 if(!require('./git-stage-scope.cjs').stagePin(ctx.root,args))return blocked('stage_scope_unverified');
 for(const p of args.paths)validPath(ctx.root,p,true);
 const res=run(ctx.root,'git',['--literal-pathspecs','add','--',...args.paths],8000);
 return res.exitCode===0?ok({repo:ctx.id,execution:'SCOPED_GIT_STAGE',...res}):fail('git_stage_failed',res);
}
function isProtectedBranchName(branch){
 if(typeof branch!=='string'||!branch.trim())return true;
 const low=branch.trim().toLowerCase();
 return ['main','master','production','release'].includes(low)||low.startsWith('release/');
}
function gitCommit(args,ctx){
 if(!isAuthorized('commit')&&!grants.commit)return blocked('local_commit_approval_missing');
 if(!keys(args,['repo','paths','message','expectedBranch','expectedHead'],['message','expectedBranch','expectedHead'])||
  typeof args.message!=='string'||!args.message.trim()||args.message.length>150||/[\r\n]/.test(args.message))return blocked('invalid_arguments');
 if(args.paths!==undefined&&(!Array.isArray(args.paths)||!args.paths.length||args.paths.length>20||args.paths.some(p=>typeof p!=='string')))return blocked('invalid_arguments');
 if(isProtectedBranchName(args.expectedBranch))return blocked('protected_branch_blocked');
 if(!branchAndHead(ctx.root,args.expectedBranch,args.expectedHead))return blocked('git_state_changed');
 let commitArgs;
 if(Array.isArray(args.paths)&&args.paths.length>0){
  for(const p of args.paths)validPath(ctx.root,p,true);
  // --only prevents unrelated staged edits from being included in this commit.
  commitArgs=['commit','--only','-m',args.message.trim(),'--',...args.paths];
 }else{
  commitArgs=['commit','-m',args.message.trim()];
 }
 const res=run(ctx.root,'git',commitArgs,15000);
 if(res.exitCode!==0)return fail('git_commit_failed',res);
 const after=run(ctx.root,'git',['rev-parse','HEAD'],5000);
 const afterHead=after.exitCode===0?after.output.trim():null;
 return ok({repo:ctx.id,execution:'SCOPED_GIT_COMMIT',beforeHead:args.expectedHead,afterHead,commitMessage:args.message.trim(),...res});
}
function gitPushReview(args,ctx){
 if(!isAuthorized('push')&&!grants.push)return blocked('local_push_approval_missing');
 if(!keys(args,['repo','expectedBranch','expectedHead','reviewBranch'],['expectedBranch','expectedHead']))return blocked('invalid_arguments');
 if(isProtectedBranchName(args.expectedBranch))return blocked('protected_branch_blocked');
 const reviewBranch=typeof args.reviewBranch==='string'&&args.reviewBranch.trim()
  ?args.reviewBranch.trim()
  :`review/${args.expectedBranch.replace(/[^a-zA-Z0-9._/-]/g,'-')}`;
 if(!/^review\/[a-zA-Z0-9][a-zA-Z0-9._\/-]{1,100}$/.test(reviewBranch)||reviewBranch.includes('..')||reviewBranch.endsWith('.lock')||reviewBranch.startsWith('+'))return blocked('invalid_arguments');
 if(!branchAndHead(ctx.root,args.expectedBranch,args.expectedHead))return blocked('git_state_changed');
 // Strictly non-force push (no --force, no '+' refspec prefix).
 const res=run(ctx.root,'git',['push','origin',`${args.expectedHead}:refs/heads/${reviewBranch}`],30000);
 return res.exitCode===0?ok({repo:ctx.id,execution:'NON_FORCE_REVIEW_PUSH',reviewBranch,pushedHead:args.expectedHead,...res}):fail(res.timedOut?'deadline_exceeded':'review_push_failed',res);
}
function invoke(name,args,opts=null){
 const started=Date.now();let result;
 try{
  if(name==='maple_dev_repos')result=repoList(args);
  else if(!keys(args,['repo','operation','path','expectedSha256','oldText','newText','content','cwd','script','paths','message','expectedBranch','expectedHead','reviewBranch','query','prefix','startLine','endLine','offset','maxBytes']))result=blocked('invalid_arguments');
  else{
   const ctx=repository(args,opts);
   if(name==='maple_dev_git')result=gitRead(args,ctx);
   else if(name==='maple_dev_search')result=search(args,ctx);
   else if(name==='maple_dev_read_file')result=fileRead(args,ctx);
   else if(name==='maple_dev_replace_text')result=replaceText(args,ctx);
   else if(name==='maple_dev_create_file')result=createFile(args,ctx);
   else if(name==='maple_dev_check')result=check(args,ctx);
   else if(name==='maple_dev_git_stage')result=gitStage(args,ctx);
   else if(name==='maple_dev_git_commit')result=gitCommit(args,ctx);
   else if(name==='maple_dev_git_push_review')result=gitPushReview(args,ctx);
   else result=blocked('unknown_tool');
  }
 }catch(e){
  const c=e.code||e.message;
  const allow=new Set(['repo_not_registered','repo_unavailable','repo_not_git_checkout','repo_identity_mismatch','remote_identity_mismatch','invalid_path','blocked_path','sensitive_file','out_of_scope','file_type_not_allowed','symlink_escape','symlink_file','file_too_large_or_not_regular','binary_file','ENOENT','EEXIST','EACCES']);
  result=blocked(allow.has(c)?c:'operation_failed');
 }
 audit(name,args,result,Date.now()-started);
 return {...result,elapsedMs:Date.now()-started};
}
module.exports={invoke,grants,repoConfig};
