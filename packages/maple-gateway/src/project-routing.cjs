'use strict';
// Project identity resolver for typed developer tools only. Not an authority
// broker: every resulting request still goes through the original dispatcher.
const path=require('node:path');
const { spawnSync, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const execFileAsync = promisify(execFile);
const { canonicalizeTargetPath, sameCanonicalPath } = require('./grant-store.cjs');
const ID=/^[a-z0-9][a-z0-9_-]{0,89}$/;
const ROUTED=new Set(['maple_dev_git','maple_dev_search','maple_dev_read_file','maple_dev_replace_text','maple_dev_create_file','maple_dev_check','maple_dev_git_stage']);
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype;
const fail=reason=>({status:'BLOCKED',reason});
function createProjectRouter({selection,repoConfig,inventory}={}){
 if(typeof selection?.resolve!=='function'||!plain(repoConfig?.repositories)||typeof inventory!=='function')throw Error('trusted_project_router_dependencies_required');
 async function resolveArgs(name,input){
  if(!ROUTED.has(name))return {status:'OK',args:input};
  if(!plain(input))return fail('invalid_arguments');
  if(!Object.hasOwn(input,'repo'))return {status:'OK',args:input};
  const value=input.repo;
  if(typeof value!=='string'||value.length<1||value.length>500)return fail('invalid_project_reference');
  if(ID.test(value)&&Object.hasOwn(repoConfig.repositories,value))return {status:'OK',args:input};
  let root=value,expectedId=null;
  if(!path.isAbsolute(root)){
   if(!ID.test(value))return fail('invalid_project_reference');
   // Compatibility for IDs returned by bounded discovery. Explicit absolute
   // paths are independent of that inventory, even when it is truncated.
   const result=await inventory();
   if(result?.status!=='OK'||!Array.isArray(result.repos))return fail('project_inventory_unavailable');
   const matches=result.repos.filter(row=>row?.id===value);
   if(matches.length!==1||typeof matches[0].path!=='string')return fail('project_path_required');
   root=matches[0].path;expectedId=value;
  }
  const result=await selection.resolve(root);
  if(result?.status!=='OK')return result||fail('project_identity_unverified');
  const id=result.project?.id;
  if(!ID.test(id??'')||!Object.hasOwn(repoConfig.repositories,id)||(expectedId!==null&&expectedId!==id))return fail('project_identity_mismatch');
  return {status:'OK',args:{...input,repo:id}};
 }
 async function route(name,input){
  if(name==='maple_host_job'&&plain(input)&&input.action==='start_dev'){
   // No generic start, recover, stop or other operation receives new authority.
   // Preserve every field; the existing job adapter still validates the exact schema.
   const r=await resolveArgs('maple_dev_check',input.check);
   if(r.status!=='OK')return r;
   return {status:'OK',args:{...input,check:r.args}};
  }
  return resolveArgs(name,input);
 }
 return Object.freeze({route});
}
// Scope is selected by the host, not by caller arguments. A new broker and an
// explicit new owner grant are needed on activation; old grants cannot migrate.
function workspaceScope(repoConfig,discovery){
 if(!plain(repoConfig?.repositories)||typeof discovery?.expandRoot!=='function')throw Error('invalid_workspace_config');
 const roots=()=>[...new Set((repoConfig.discovery?.enabled===true?repoConfig.discovery.roots||[]:[]).map(x=>discovery.expandRoot(x)).filter(Boolean).map(x=>path.resolve(x).toLowerCase()))].sort();
 const initialRoots=JSON.stringify(roots());
 const aliases=Object.entries(repoConfig.repositories).map(([id,row])=>[id,path.resolve(row.path)]).sort((a,b)=>a[0].localeCompare(b[0]));
 const key=JSON.stringify({policy:'local-projects-rank2-v1',roots:initialRoots,aliases});
 // Broker's scope key has a 512-character maximum; hash the configuration.
 const digest=require('node:crypto').createHash('sha256').update(key).digest('hex');
 return Object.freeze({
  scopeForRequest:()=>JSON.stringify(roots())===initialRoots?'local-projects-rank2-v1:'+digest:null,
  approvalDetails:details=>Object.freeze({...details,workspaceLabel:'All verified Git checkouts within configured project roots and existing configured aliases. No generic shell or Git publication.'})
 });
}
// Deep plain-data-only defensive clone and freeze (never relies on Object.freeze(Map/Set)).
function deepCloneFreezePlain(value) {
 if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
  return value;
 }
 if (Array.isArray(value)) {
  return Object.freeze(value.map(deepCloneFreezePlain));
 }
 if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
  const copy = {};
  for (const [k, v] of Object.entries(value)) {
   if (v !== undefined) copy[k] = deepCloneFreezePlain(v);
  }
  return Object.freeze(copy);
 }
 throw new TypeError('resolved_execution_context_must_be_plain_data');
}

function createResolvedExecutionContext({
 repoId,
 canonicalPath,
 expectedRemote = null,
 branch,
 head,
 canonicalTool,
 resolvedArgs,
 recipeInput = null
}) {
 if (typeof repoId !== 'string' || !ID.test(repoId)) throw new TypeError('invalid_resolved_repo_id');
 if (typeof canonicalPath !== 'string' || !canonicalPath.trim()) throw new TypeError('invalid_resolved_canonical_path');
 if (typeof branch !== 'string' || !branch.trim()) throw new TypeError('invalid_resolved_branch');
 if (typeof head !== 'string' || !/^[a-f0-9]{40}$/.test(head)) throw new TypeError('invalid_resolved_head');
 if (typeof canonicalTool !== 'string' || !canonicalTool) throw new TypeError('invalid_resolved_tool');
 if (!plain(resolvedArgs)) throw new TypeError('invalid_resolved_args');

 return deepCloneFreezePlain({
  schema: 'maple.resolved-execution-context/1',
  repoId,
  canonicalPath,
  expectedRemote: expectedRemote || null,
  branch,
  head,
  canonicalTool,
  repo: {
   id: repoId,
   root: canonicalPath,
   info: {
    path: canonicalPath,
    ...(expectedRemote ? { expectedRemote } : {})
   }
  },
  target: {
   kind: 'repository',
   canonicalPath,
   branch
  },
  recipeInput: recipeInput || null,
  resolvedArgs: { ...resolvedArgs, repo: repoId }
 });
}

function defaultGitReadSync(repoPath, args) {
 const res = spawnSync('git', ['-C', repoPath, ...args], {
  encoding: 'utf8',
  windowsHide: true,
  shell: false,
  timeout: 5000,
  maxBuffer: 16384
 });
 if (res.status !== 0) return null;
 return String(res.stdout || '').trim();
}

function parseBatchedGitMetadata(stdout) {
 const raw = String(stdout || '').replace(/\r\n/g, '\n');
 const lines = raw.endsWith('\n') ? raw.slice(0, -1).split('\n') : raw.split('\n');
 if (lines.length !== 3) return null;
 const top = lines[0].trim();
 const head = lines[1].trim();
 const symRef = lines[2].trim();
 const branch = symRef.startsWith('refs/heads/') ? symRef.slice('refs/heads/'.length) : '';
 return { top, branch, head };
}

async function readGitMetadataBatchAsync(repoPath, { gitBin = 'git' } = {}) {
 try {
  const { stdout } = await execFileAsync(
   gitBin,
   ['-C', repoPath, 'rev-parse', '--show-toplevel', 'HEAD', '--symbolic-full-name', 'HEAD'],
   {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5000,
    maxBuffer: 16384,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' }
   }
  );
  return parseBatchedGitMetadata(stdout);
 } catch {
  return null;
 }
}

async function resolveExecutionContext(canonicalTool, rawInput, {
 clientId,
 overlayManager,
 inventory = null,
 gitRead = null,
 driveProbe = null
} = {}) {
 if (!plain(rawInput)) return fail('invalid_arguments');
 if (typeof clientId !== 'string' || !clientId.trim()) return fail('invalid_client_id');
 if (!overlayManager || typeof overlayManager.lookup !== 'function' || typeof overlayManager.resolveForClient !== 'function') {
  return fail('overlay_manager_required');
 }

 const requestedRepo = Object.hasOwn(rawInput, 'repo') ? rawInput.repo : 'maple';
 if (typeof requestedRepo !== 'string' || requestedRepo.length < 1 || requestedRepo.length > 500) {
  return fail('invalid_project_reference');
 }

 let entry = ID.test(requestedRepo) ? overlayManager.lookup(clientId, requestedRepo) : null;
 if (!entry) {
  let root = requestedRepo;
  let expectedId = null;
  if (!path.isAbsolute(root)) {
   if (!ID.test(requestedRepo) || typeof inventory !== 'function') {
    return fail('repo_not_registered');
   }
   const inv = await inventory();
   if (inv?.status !== 'OK' || !Array.isArray(inv.repos)) return fail('project_inventory_unavailable');
   const matches = inv.repos.filter(row => row?.id === requestedRepo);
   if (matches.length !== 1 || typeof matches[0].path !== 'string') return fail('project_path_required');
   root = matches[0].path;
   expectedId = requestedRepo;
  }
  const resolved = await overlayManager.resolveForClient(clientId, root);
  if (resolved?.status !== 'OK' || !resolved.project?.id) {
   return resolved || fail('project_identity_unverified');
  }
  if (expectedId !== null && expectedId !== resolved.project.id) {
   return fail('project_identity_mismatch');
  }
  entry = overlayManager.lookup(clientId, resolved.project.id);
  if (!entry) return fail('project_identity_unverified');
 }

 let canonicalPath;
 try {
  canonicalPath = canonicalizeTargetPath(entry.path, 'repository', { driveProbe });
 } catch (err) {
  return fail(err?.message || 'repo_unavailable');
 }

 let top, branch, head;
 if (typeof gitRead === 'function') {
  top = gitRead(canonicalPath, ['rev-parse', '--show-toplevel']);
  branch = gitRead(canonicalPath, ['branch', '--show-current']);
  head = gitRead(canonicalPath, ['rev-parse', 'HEAD']);
 } else {
  const meta = await readGitMetadataBatchAsync(canonicalPath);
  top = meta ? meta.top : null;
  branch = meta ? meta.branch : null;
  head = meta ? meta.head : null;
 }
 if (!top || !sameCanonicalPath(top, canonicalPath)) return fail('repo_identity_mismatch');
 if (!branch) return fail('repository_branch_unavailable');
 if (!head || !/^[a-f0-9]{40}$/.test(head)) return fail('git_head_unverified');

 let recipeInput = null;
 if (canonicalTool === 'maple_dev_check') {
  if (rawInput.operation === 'node_test' && typeof rawInput.path === 'string') {
   const absTest = path.resolve(canonicalPath, ...rawInput.path.split('/'));
   recipeInput = {
    executable: process.execPath,
    args: ['--test', rawInput.path],
    cwd: canonicalPath,
    repoPath: canonicalPath,
    branch,
    packageJsonPath: null,
    testFilePath: absTest
   };
  } else if (rawInput.operation === 'npm_script' && typeof rawInput.script === 'string') {
   const cwdRel = typeof rawInput.cwd === 'string' && rawInput.cwd !== '.' ? rawInput.cwd : '.';
   const absCwd = cwdRel === '.' ? canonicalPath : path.resolve(canonicalPath, ...cwdRel.split('/'));
   recipeInput = {
    executable: process.platform === 'win32' ? 'npm.cmd' : 'npm',
    args: ['run', rawInput.script],
    cwd: absCwd,
    repoPath: canonicalPath,
    branch,
    packageJsonPath: path.join(absCwd, 'package.json'),
    testFilePath: null
   };
  }
 }

 return {
  status: 'OK',
  context: createResolvedExecutionContext({
   repoId: entry.id,
   canonicalPath,
   expectedRemote: entry.expectedRemote || null,
   branch,
   head,
   canonicalTool,
   resolvedArgs: rawInput,
   recipeInput
  })
 };
}

module.exports={createProjectRouter,workspaceScope,deepCloneFreezePlain,createResolvedExecutionContext,resolveExecutionContext,parseBatchedGitMetadata,readGitMetadataBatchAsync};
