'use strict';
// Read-only, machine-scoped developer preflight. NOT a generic command runner.
// The model cannot supply paths, test commands, environment variables or URLs.
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {parseGitStatus} = require('../../../packages/maple-gateway/src/scripts/maple-git-status.cjs');

const REGISTERED = Object.freeze([
  Object.freeze({checkout:'dineos-food-card',root:'E:/MIHDineOS-food-card-ui-20261103'}),
  Object.freeze({checkout:'dineos-latest-ui',root:'E:/MIHDineOS-ui-latest-20261103'}),
  Object.freeze({checkout:'dineos-core',root:'E:/MIHDineOS'})
]);
const HASH = value => createHash('sha256').update(value).digest('hex');
const failure = (status,reason,extra={}) => ({
  schema:'maple.playwright-preflight/0.1', status, reason,
  execution:'NONE', testExecution:'NOT_RUN', generalActEnabled:false,
  hostEnforcement:'NOT_ATTESTED', ...extra
});
function plain(v){return v!==null && typeof v==='object' &&
  !Array.isArray(v) && Object.getPrototypeOf(v)===Object.prototype;}
function gitStatus(root){
  const proc=spawnSync('git',['-C',root,'status','--porcelain=v2','--branch','-z'],{
    shell:false,windowsHide:true,encoding:'utf8',timeout:6500,maxBuffer:131072,
    env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0'}
  });
  if(proc.error || proc.signal || proc.status!==0 || typeof proc.stdout!=='string')
    return null;
  const parsed=parseGitStatus(proc.stdout);
  if(!parsed || parsed.unborn || parsed.detached || !parsed.head ||
      !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(parsed.head) ||
      typeof parsed.branch!=='string')return null;
  return {raw:proc.stdout,parsed};
}
function isInside(root, target){
  const rel=path.relative(root,target);
  return rel!=='' && rel!=='..' && !rel.startsWith('..'+path.sep) &&
    !path.isAbsolute(rel);
}
function scopedFile(root,relative,maxSize){
  const canonicalRoot=fs.realpathSync.native(root);
  const target=path.resolve(root,relative);
  if(!isInside(root,target))throw Error('unsafe_file');
  const item=fs.lstatSync(target);
  if(!item.isFile() || item.isSymbolicLink() || item.size>maxSize || item.size===0)
    throw Error('unsafe_file');
  const actual=fs.realpathSync.native(target);
  if(!isInside(canonicalRoot,actual))throw Error('unsafe_file');
  const fd=fs.openSync(target,'r');
  try {
    const before=fs.fstatSync(fd);
    if(!before.isFile() || before.size>maxSize || before.size===0)
      throw Error('unsafe_file');
    const data=fs.readFileSync(fd);
    const after=fs.fstatSync(fd);
    if(data.length!==before.size || before.size!==after.size)throw Error('changed_file');
    return data;
  } finally {fs.closeSync(fd);}
}
function inspectSpecs(root){
  const base=fs.realpathSync.native(root);
  const dir=path.resolve(root,'apps/web/e2e');
  if(!isInside(base,fs.realpathSync.native(dir)))throw Error('unsafe_directory');
  const stat=fs.lstatSync(dir);
  if(!stat.isDirectory() || stat.isSymbolicLink())throw Error('unsafe_directory');
  const entries=fs.readdirSync(dir,{withFileTypes:true});
  if(entries.length>180)throw Error('too_many_files');
  const selected=entries.filter(e=>e.name.endsWith('.spec.ts')).sort((a,b)=>
    a.name.localeCompare(b.name,'en'));
  if(selected.length>60 || selected.some(e=>!e.isFile() || e.isSymbolicLink() ||
      !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}\.spec\.ts$/.test(e.name)))
    throw Error('unreviewed_specs');
  // List filenames only; sources and Playwright configs remain unexecuted.
  return selected.map(e=>e.name);
}
function project(root){
  const gitMarker=path.resolve(root,'.git');
  const marker=fs.lstatSync(gitMarker);
  if(marker.isSymbolicLink() || (!marker.isFile() && !marker.isDirectory()))
    throw Error('unrecognized_git_root');
  if(!fs.statSync(root).isDirectory() || fs.lstatSync(root).isSymbolicLink())
    throw Error('unsafe_project');
  const canonical=fs.realpathSync.native(root);
  const git=gitStatus(canonical);
  if(!git)return null;
  return {root:canonical,...git};
}
function inspectPlaywrightPreflight(args,{registry=REGISTERED}={}){
  if(!plain(args))return failure('BLOCKED','invalid_arguments');
  const names=Object.keys(args);
  if(names.length===0){
    const entries=registry.map(({checkout,root})=>{
      try {
        const current=project(root);
        return current?{checkout,status:'AVAILABLE',
          head:current.parsed.head,branch:current.parsed.branch,
          dirty:!current.parsed.clean,changedEntries:current.parsed.changedEntries}:
          {checkout,status:'UNAVAILABLE'};
      }catch{return {checkout,status:'UNAVAILABLE'};}
    });
    return {...failure('TARGET_SELECTION_REQUIRED','exact_checkout_and_head_required'),entries};
  }
  if(names.length!==2 || !names.includes('checkout') || !names.includes('expectedHead') ||
      typeof args.checkout!=='string' || typeof args.expectedHead!=='string' ||
      !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(args.expectedHead))
    return failure('BLOCKED','invalid_arguments');
  const item=registry.find(x=>x.checkout===args.checkout);
  if(!item)return failure('BLOCKED','checkout_not_registered');
  try {
    const before=project(item.root);
    if(!before)return failure('UNAVAILABLE','git_status_unavailable');
    if(before.parsed.head!==args.expectedHead)
      return failure('TARGET_STALE','head_changed');
    const manifest=scopedFile(before.root,'apps/web/package.json',32768);
    const config=scopedFile(before.root,'apps/web/playwright.config.ts',65536);
    const packageJson=JSON.parse(manifest.toString('utf8'));
    const scripts=inspectSpecs(before.root);
    const after=project(item.root);
    if(!after || before.root!==after.root || before.raw!==after.raw ||
      JSON.stringify(scripts)!==JSON.stringify(inspectSpecs(after.root)) ||
      HASH(manifest)!==HASH(scopedFile(after.root,'apps/web/package.json',32768)) ||
      HASH(config)!==HASH(scopedFile(after.root,'apps/web/playwright.config.ts',65536)) ||
      !Array.isArray(scripts))
      return failure('TARGET_STALE','source_or_git_changed_during_read');
    const reviewedScript=packageJson.name==='@dineos/web' && packageJson.scripts?.['test:e2e']==='playwright test';
    const completed=reviewedScript && scripts.length>0;
    return {...failure(completed?'PREFLIGHT_REVIEW_REQUIRED':'PREFLIGHT_INCOMPLETE',
      completed?'test_execution_requires_review':'test_script_or_specs_unreviewed'), checkout:item.checkout,
      target:{head:before.parsed.head,branch:before.parsed.branch,
        dirty:!before.parsed.clean, changedEntries:before.parsed.changedEntries,
        gitStatusDigest:HASH(before.raw)},
      web:{packageName:packageJson.name==='@dineos/web'?'@dineos/web':'UNRECOGNIZED',
        reviewedTestScript:reviewedScript,
        manifestSha256:HASH(manifest),configSha256:HASH(config),
        e2eSpecCount:scripts.length, e2eSpecNames:scripts,
        e2eSpecNameDigest:HASH(JSON.stringify(scripts)),
        configExecutionReviewed:false, serverMode:'REQUIRES_REVIEW',
        testSideEffects:'UNKNOWN'},
      sourceFingerprintAtomic:false, selectedTest:'NONE',
      writableProjectFilesRead:false};
  } catch {
    return failure('UNAVAILABLE','read_only_preflight_unavailable');
  }
}
module.exports={inspectPlaywrightPreflight,REGISTERED};
