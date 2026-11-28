#!/usr/bin/env node
'use strict';
// Standalone STDIO MCP proxy. Existing Maple server remains an independent child.
const { spawn }=require('node:child_process');
const readline=require('node:readline');
const path=require('node:path');
const {invoke,grants,repoConfig}=require('./operations.cjs');
const {createDevRankDispatcher}=require('./dev-rank-dispatcher.cjs');
const gatewayRankMode=process.env.MAPLE_OWNER_TRANSPORT_GRANT==='1';
const gatewayRankIdentity=gatewayRankMode?require('node:crypto').randomBytes(32).toString('hex'):null;
delete process.env.MAPLE_OWNER_TRANSPORT_GRANT;
const rankDispatcher=createDevRankDispatcher({invoke,repoConfig,workspaceMode:true,...(gatewayRankMode?{resolveRequester:()=>gatewayRankIdentity}:{})});
const {createBoundedEditTest}=require('./bounded-edit-test.cjs');
const taskRunner=createBoundedEditTest({invoke,repoConfig});
const {makeMediaBridge}=require('./media/mcp-media-bridge.cjs');
const {requestLocalApproval}=require('./extended-owner-approval.cjs');
const {descriptor:feedbackDescriptor,createFeedbackTool}=require('./feedback-tool.cjs');
const feedbackTool=createFeedbackTool({enabled:process.env.MAPLE_FEEDBACK_ENABLED==='1',readEnabled:process.env.MAPLE_FEEDBACK_READ_ENABLED==='1',release:require('node:path').basename(__dirname),approve:requestLocalApproval});
const {descriptor:browserDescriptor,createBrowserTool}=require('./scripts/maple-browser-tool.cjs');
const publicBrowserRank=require('./public-browser-rank.cjs').createPublicBrowserRank({resolveTransport:gatewayRankMode?()=>gatewayRankIdentity:null,approveExact:require('./ranked-exact-approval.cjs').requestExactApproval});
const browserTool=createBrowserTool({approve:publicBrowserRank.approve});
const existingBrowser=require('./existing-browser-boundary.cjs').createExistingBrowserBoundary({resolveTransport:gatewayRankMode?()=>gatewayRankIdentity:null});
browserDescriptor.description+=' Existing-browser mode: existing_begin with exact existingOrigins, then local owner approval and pairing in the installed Maple extension; existing_status, existing_step and existing_revoke. Only tab management, no page content, existing-tab closure or credentials. Existing browser rank is gateway-scoped, not individual user attested.';
browserDescriptor.inputSchema.properties.action.enum.push('existing_begin','existing_status','existing_step','existing_revoke');
browserDescriptor.inputSchema.properties.existingOrigins={type:'array',minItems:1,maxItems:9,items:{type:'string',maxLength:160}};
browserDescriptor.inputSchema.properties.existingStep={type:'object',required:['op'],additionalProperties:false,properties:{op:{type:'string',enum:['tabs','tab_open','tab_select','tab_close']},url:{type:'string',maxLength:2048},tabRef:{type:'string',pattern:'^[a-f0-9-]{32,36}$'}}};
const browserRoute=async a=>{
 if(typeof a?.action==='string'&&a.action.startsWith('existing_')){
  if(a.action==='existing_begin'&&(browserTool.permissionStatus().active||browserTool.permissionStatus().pending))return {content:[{type:'text',text:JSON.stringify({status:'BLOCKED',reason:'isolated_browser_active'})}],isError:true};
  const r=await existingBrowser.route(a);
  return {content:[{type:'text',text:JSON.stringify(r)}],isError:['BLOCKED','DENIED','UNKNOWN'].includes(r.status)};
 }
 if(a?.action==='open'&&(existingBrowser.status().active||existingBrowser.status().opening))return {content:[{type:'text',text:JSON.stringify({status:'BLOCKED',reason:'existing_browser_active'})}],isError:true};
 return browserTool.handle(a);
};
let browserShutdown=null;const closeBrowser=()=>{publicBrowserRank.shutdown();existingBrowser.shutdown();desktopRank.shutdown();reviewedService.shutdown();projectService?.shutdown();return browserShutdown??=Promise.all([closeTerminal(),Promise.resolve().then(()=>browserTool.shutdown()).catch(()=>({cleanupVerified:false}))]).then(([terminal,browser])=>({...browser,cleanupVerified:terminal.cleanupVerified===true&&browser?.cleanupVerified===true,terminalCleanupVerified:terminal.cleanupVerified===true}))};
const desktopRank=require('./desktop-rank-approval.cjs').createDesktopRankApproval({resolveTransport:gatewayRankMode?()=>gatewayRankIdentity:null,approveExact:require('./ranked-exact-approval.cjs').requestExactApproval});
const desktopSession=require('./desktop-session.cjs').createDesktopSession({backend:require('./winapp-desktop-backend.cjs').createWinAppBackend(),approve:desktopRank.approve,onScopeEnd:desktopRank.revokeAll});
const projectSelection=require('./project-selection.cjs').createProjectSelection({repoConfig,
 discovery:require('./discovery.cjs'),refresh:()=>{if(invoke('maple_dev_repos',{}).status!=='OK')throw Error('registry_refresh_failed')}});
const projectRouter=require('./project-routing.cjs').createProjectRouter({selection:projectSelection,repoConfig,inventory:()=>invoke('maple_dev_repos',{})});
const launchApprovals=require('./exact-launch-approvals.cjs').createExactLaunchApprovals({approve:requestLocalApproval,
 ttlMs:process.env.MAPLE_REPEAT_TTL_MS===undefined?1200000:Number(process.env.MAPLE_REPEAT_TTL_MS),
 maxUses:process.env.MAPLE_REPEAT_USES===undefined?8:Number(process.env.MAPLE_REPEAT_USES)});
const permissionReplies=new Map();
const durableEnabled=process.env.MAPLE_DURABLE_JOBS==='1'&&process.env.MAPLE_LONG_TASKS==='1';
const parallelPolicy=durableEnabled?require('./parallel-dev-policy.cjs').loadParallelDevPolicy({file:process.env.MAPLE_PARALLEL_POLICY_FILE,pin:process.env.MAPLE_PARALLEL_POLICY_SHA256}):null;
delete process.env.MAPLE_PARALLEL_POLICY_FILE;delete process.env.MAPLE_PARALLEL_POLICY_SHA256;
const cooperativePlanner=durableEnabled?require('./cooperative-dev-scheduling.cjs').createCooperativePlanner({enabled:process.env.MAPLE_COOPERATIVE_DEV_SCHEDULING==='1'}):null;
delete process.env.MAPLE_COOPERATIVE_DEV_SCHEDULING;
const cooperativeScheduleSchema={type:'object',additionalProperties:false,required:['mode','sharedResources'],description:'Optional advisory scheduling for known independent developer checks. Requires owner-enabled cooperative mode; not isolation or authorization. Declare shared database, tcp-port, filesystem, device, group or gpu dependencies. Omit when unknown.',properties:{mode:{type:'string',enum:['cooperative']},sharedResources:{type:'array',maxItems:8,items:{type:'string',maxLength:160}}}};
const baseLongJob=process.env.MAPLE_LONG_TASKS==='1'?(durableEnabled?require('./parallel-job-scheduler.cjs').createParallelJobScheduler({root:path.join(process.env.LOCALAPPDATA,'Maple','owned-jobs-v1'),common:require('./durable-job-common.cjs'),createManager:require('./durable-job-command.cjs').createDurableJobCommand,createDiscovery:require('./durable-job-discovery.cjs').createJobDiscovery,validStart:require('./long-task-command.cjs').validStart,limits:require('./durable-job-limits.cjs').readLocalLimits(),approve:requestLocalApproval,approveRepeat:(prompt,core)=>launchApprovals.authorize(prompt,core,{kind:'finite'}),...require('./parallel-job-scheduler.cjs').readLocalJobCapacity(),genericAdmission:()=>waitingQueue?.genericAdmission()??null}):require('./long-task-command.cjs').createLongTaskCommand({approve:requestLocalApproval})):null;
const jobDiscovery=durableEnabled?{handle:async input=>{const r=await baseLongJob.discover(input);return input.action==='list'&&r.status==='OK'?{...r,waiting:waitingQueue?.list()??null,parallel:{...r.parallel,policyConfigured:parallelPolicy.enabled,profileCount:parallelPolicy.profileCount,cooperativeSchedulingEnabled:cooperativePlanner.enabled}}:r},shutdown:()=>{}}:process.env.MAPLE_DURABLE_JOBS==='1'?require('./durable-job-discovery.cjs').createJobDiscovery({root:path.join(process.env.LOCALAPPDATA,'Maple','owned-jobs-v1'),common:require('./durable-job-common.cjs'),approve:requestLocalApproval}):null;
const waitingQueue=baseLongJob&&durableEnabled?require('./deferred-job-queue.cjs').createDeferredJobQueue({root:path.join(process.env.LOCALAPPDATA,'Maple','owned-jobs-v1'),common:require('./durable-job-common.cjs'),canDispatch:()=>!!rankDispatcher.queueGrant()}):null;
const queuePump=waitingQueue?setInterval(()=>{void waitingQueue.drain()},1500):null;queuePump?.unref();
function suspendWaiting(){try{waitingQueue?.suspend()}catch{}}
function stopWaiting(){if(queuePump)clearInterval(queuePump);waitingQueue?.shutdown()}
const devJob=baseLongJob&&process.env.MAPLE_DURABLE_JOBS==='1'?require('./durable-dev-check.cjs').createDurableDevCheck({
 manager:baseLongJob,dispatcher:rankDispatcher,repoConfig,lookup:require('./dev-rank-dispatcher.cjs').resolveTarget,parallelPolicy,cooperativePlanner,waitingQueue,approveCustom:requestLocalApproval
}):null;
const longJob=devJob?require('./queued-dev-integration.cjs').wrapRoute(require('./durable-dev-check.cjs').attachDevCheckRoute(baseLongJob,devJob),waitingQueue):baseLongJob;
const genericCooperation=baseLongJob&&durableEnabled?require('./generic-cli-cooperation.cjs').createGenericCliCooperation({scheduler:baseLongJob,approve:requestLocalApproval,enabled:cooperativePlanner.enabled}):null;
const genericJobRoute=input=>genericCooperation&&input?.action==='start'&&Object.hasOwn(input,'scheduling')?genericCooperation.handle(input):longJob.handle(input);
const rank2CliRoute=require('./rank2-cli-routing.cjs').createRank2CliRoute({projectRouter,typedRoute:input=>longJob.handle(input),genericRoute:genericJobRoute,enabled:!!devJob});
const jobRoute=input=>{
 const resolver=require('./executable-discovery.cjs');
 if(require('./job-context.cjs').hasContext(input)&&(!durableEnabled||input.action!=='start'||Object.hasOwn(input,'scheduling')||(input.approvalMode!==undefined&&input.approvalMode!=='once')))return Promise.resolve({status:'BLOCKED',reason:'job_context_requires_exact_exclusive_start',dispatchAttempted:false});
 if(input?.action==='start'&&resolver.validName(input.program))return Promise.resolve({schema:'maple.host-job/0.1',status:'BLOCKED',reason:'executable_resolution_required',dispatchAttempted:false,...resolver.resolutionGuidance(input.program)});
 return rank2CliRoute(input);
};
const devJobBatch=devJob?require('./dev-job-batch.cjs').createDevJobBatch({route:projectRouter.route,start:longJob.handle,maxJobMs:require('./durable-job-limits.cjs').readLocalLimits().maxJobMs}):null;
const managedProcesses=devJob?require('./managed-processes.cjs').createManagedProcesses({
 root:path.join(process.env.LOCALAPPDATA,'Maple','managed-processes-v1'),
 approve:requestLocalApproval,approveRepeat:launchApprovals.authorize,createManager:require('./durable-job-command.cjs').createDurableJobCommand,
 validStart:require('./long-task-command.cjs').validStart,limits:require('./durable-job-limits.cjs').readLocalLimits(),
 common:require('./durable-job-common.cjs'),maxServices:process.env.MAPLE_MAX_SERVICES===undefined?8:Number(process.env.MAPLE_MAX_SERVICES)
}):null;
const reviewedService=require('./reviewed-service-config.cjs').createConfiguredServiceBoundary({manager:managedProcesses,resolveTransport:gatewayRankMode?()=>gatewayRankIdentity:null});
const projectService=managedProcesses?require('./rank3-project-service.cjs').createProjectServiceRoute({manager:managedProcesses,projectRouter,repoConfig,resolveTransport:gatewayRankMode?()=>gatewayRankIdentity:null}):null;
const terminalEnabled=process.env.MAPLE_TERMINAL_ENABLED==='1';
const terminalModule=require('./scripts/maple-terminal-gateway.cjs');
const terminalBoundary=terminalEnabled?terminalModule.configure({scheduler:baseLongJob,resolveTransport:()=>gatewayRankIdentity,approveExact:require('./ranked-exact-approval.cjs').requestExactApproval,cwd:repoConfig.repositories.maple.path,dependencies:process.env.MAPLE_TERMINAL_DEPENDENCIES}):require('./scripts/maple-terminal-boundary.cjs').createTerminalBoundary();
const terminalRoutes=terminalModule.coordinate({boundary:terminalBoundary,scheduler:baseLongJob,browser:browserTool,existing:existingBrowser,managed:managedProcesses});
let terminalShutdown=null;
const closeTerminal=()=>{
 if(terminalShutdown)return terminalShutdown;
 try{terminalShutdown=Promise.resolve(terminalBoundary.shutdown()).then(r=>({cleanupVerified:r?.status==='DISABLED'||(r?.status==='CLOSED'&&(r.cleanupVerified===true||(!r.sessionId&&r.leaseHeld!==true)))}),()=>({cleanupVerified:false}))}catch{terminalShutdown=Promise.resolve({cleanupVerified:false})}
 return terminalShutdown;
};
const mediaBridge=makeMediaBridge({reviewRoot:process.env.MAPLE_MEDIA_REVIEW_ROOT,approveShare:requestLocalApproval});
const {makeAudioContextBridge}=require('./media/mcp-audio-context.cjs');
const audioBridge=makeAudioContextBridge({outputRoot:process.env.MAPLE_MEDIA_REVIEW_ROOT,approveShare:requestLocalApproval});
const {createMapleDcBridge}=require('./dc-native-bridge.cjs');
const dcBridge=createMapleDcBridge();
const baseRoot=path.resolve(repoConfig.repositories.maple.path);
const childPath=(()=>{const f=require("node:fs");const p=path.join(__dirname,'child','server.cjs');const st=f.lstatSync(p);if(!st.isFile()||st.isSymbolicLink())throw Error('invalid_child_server');return p;})();
const legacyNames=['maple_dev_repos','maple_dev_git','maple_dev_search','maple_dev_read_file','maple_dev_replace_text','maple_dev_create_file','maple_dev_check','maple_dev_git_stage','maple_dev_git_commit','maple_dev_git_push_review'];
// New names invalidate ChatGPT's cached v2.1 enum on repo (maple|fms).
// The operation implementations and all existing grants remain unchanged.
const projectAliases=Object.freeze(Object.fromEntries(legacyNames.slice(1).map(name=>
 [name.replace('maple_dev_','maple_project_'),name])));
const names=new Set([...legacyNames,...Object.keys(projectAliases)]);
const repoProp={type:'string',minLength:1,maxLength:500,description:'Exact absolute local Git checkout root or existing repository ID. Validated automatically for reads, scoped edits and tests; no manual registration. Omit only for Maple itself. Rank 2 authorization remains separate.'};
const publicationRepoProp={type:'string',minLength:1,maxLength:90,description:'Exact resolved repository ID. Git publication retains separate authorization.'};
function tool(name,description,properties,required,readOnlyHint){return {name,description,inputSchema:{type:'object',additionalProperties:false,properties,required},annotations:{readOnlyHint,destructiveHint:false,openWorldHint:false}};}
const repos={repo:repoProp};
const extra=[
 tool('maple_dev_repos','List bounded repository inventory (may be truncated). Lookup validates an exact absolute Git root; select is optional identity resolution, without a separate permission prompt. For normal scoped work pass the absolute checkout path directly to developer tools; identity resolution grants no execution authority.',{action:{type:'string',enum:['lookup','select']},path:{type:'string'}},[],false),
 tool('maple_dev_git','Read-only Git operations in a validated local checkout: status, head, branches, worktrees, log, path-scoped diff. No mutations.',
  {...repos,operation:{type:'string',enum:['status','head','branches','worktrees','log','diff','staged_diff']},path:{type:'string'}},['operation'],true),
 tool('maple_dev_search','Bounded source search in a validated local checkout. files includes tracked/untracked names; text searches tracked sources; secrets excluded.',
  {...repos,operation:{type:'string',enum:['files','text']},query:{type:'string'},prefix:{type:'string'}},['operation','query'],true),
 tool('maple_dev_read_file','Bounded UTF-8 read from a validated checkout, excluding secrets/symlinks. Legacy read unchanged; for large files use startLine/endLine (one-based, inclusive, at most 500 lines) or offset:0 (byte mode). Range reads support up to 8 MiB source files and 16 KiB pages. Continue using range.nextOffset and expectedSha256 from the previous page; hash mismatch requires a fresh read. No edit authority; existing edit size limit remains.',{...repos,path:{type:'string'},startLine:{type:'integer',minimum:1,maximum:8388609},endLine:{type:'integer',minimum:1,maximum:8388609},offset:{type:'integer',minimum:0,maximum:8388608},maxBytes:{type:'integer',minimum:4,maximum:16384},expectedSha256:{type:'string',pattern:'^[a-f0-9]{64}$'}},['path'],true),
 tool('maple_dev_replace_text','Scoped SHA-256 CAS unique-substring source edit in a validated local checkout. Reuse active Rank 2; no per-project registration.',
  {...repos,path:{type:'string'},expectedSha256:{type:'string'},oldText:{type:'string'},newText:{type:'string'}},['path','expectedSha256','oldText','newText'],false),
 tool('maple_dev_create_file','Create-only UTF-8 source file inside validated local checkout; never overwrite. Reuse active Rank 2.',
  {...repos,path:{type:'string'},content:{type:'string'}},['path','content'],false),
 tool('maple_dev_check','Short checks only. Prefer maple_host_job start_dev for builds, tests and other finite checks that may exceed the synchronous budget. Use maple_managed_process for servers/watchers. Rank 2 required for project code.',
  {...repos,operation:{type:'string',enum:['git_diff_check','node_syntax','node_test','npm_script']},path:{type:'string'},cwd:{type:'string',enum:['.','apps/web','apps/api']},script:{type:'string',enum:['test','lint','typecheck','build','test:unit','test:ci']}},['operation'],false),
 tool('maple_dev_git_stage','Stage only 1-10 explicitly requested existing source files under reusable Rank 2, matching branch/HEAD and content preflight. No directories, deletion staging, wildcard, commit or push.',
  {repo:{type:'string',minLength:1,maxLength:500},paths:{type:'array',items:{type:'string'},minItems:1,maxItems:10},expectedBranch:{type:'string'},expectedHead:{type:'string'}},['paths','expectedBranch','expectedHead'],false),
 tool('maple_dev_git_commit','Commit only explicitly listed paths on expected branch/HEAD. Requires separate local COMMIT approval; never auto-commit.',
  {repo:publicationRepoProp,paths:{type:'array',items:{type:'string'},minItems:1,maxItems:10},message:{type:'string'},expectedBranch:{type:'string'},expectedHead:{type:'string'}},['paths','message','expectedBranch','expectedHead'],false),
 tool('maple_dev_git_push_review','Non-force push of exact HEAD to review/* branch only, never main. Requires separate local PUSH approval and matching branch/HEAD.',
  {repo:publicationRepoProp,expectedBranch:{type:'string'},expectedHead:{type:'string'},reviewBranch:{type:'string'}},['expectedBranch','expectedHead','reviewBranch'],false)
];
// New project tools expose unconstrained repository IDs returned by maple_dev_repos.
// Keep the old tool names so existing conversations do not lose their tools.
const projectTools=extra.filter(t=>t.name!=='maple_dev_repos').map(t=>({
 ...t,
 name:t.name.replace('maple_dev_','maple_project_'),
 description:'For discovered Git projects (including MIHDineOS). '+t.description,
 inputSchema:{...t.inputSchema,properties:{...t.inputSchema.properties}}
}));
const taskTool=tool('maple_dev_edit_test_once',
 'One fresh Windows approval for exactly one scoped source-text edit followed by one verified Node test. No standing grant, Git publication, arbitrary commands, or unregistered repos.',
 {repo:{type:'string',minLength:1,maxLength:90},
  branch:{type:'string',minLength:1,maxLength:100},
  head:{type:'string',pattern:'^[a-f0-9]{40}$'},
  path:{type:'string',minLength:1,maxLength:240},
  fileSha256:{type:'string',pattern:'^[a-f0-9]{64}$'},
  oldText:{type:'string',minLength:1,maxLength:40000},
  newText:{type:'string',maxLength:40000},
  testPath:{type:'string',minLength:1,maxLength:240},
  testSha256:{type:'string',pattern:'^[a-f0-9]{64}$'}},
 ['repo','branch','head','path','fileSha256','oldText','newText','testPath','testSha256'],false);
extra.push(taskTool);names.add(taskTool.name);
const ownerGrantTool=tool('maple_rank_session','Check Rank 2 status or preflight a validated repository before an edit/test workflow. Renew requires explicit local reusable rank approval and executes no project code. Revoke clears the process-local grant. No individual identity attestation.',{action:{type:'string',enum:['status','revoke_all','preflight','renew']},repo:{type:'string',minLength:1,maxLength:500}},['action'],false);
extra.push(ownerGrantTool);names.add(ownerGrantTool.name);
for(const descriptor of mediaBridge.tools){
 if(names.has(descriptor.name))throw Error('media_tool_collision');
 extra.push(descriptor);
 names.add(descriptor.name);
}
for(const descriptor of audioBridge.tools){
 if(names.has(descriptor.name))throw Error('audio_tool_collision');
 extra.push(descriptor);
 names.add(descriptor.name);
}
for(const descriptor of dcBridge.tools){
 if(names.has(descriptor.name))throw Error('dc_native_tool_collision');
 extra.push(descriptor);
 names.add(descriptor.name);
}
if(names.has(feedbackDescriptor.name))throw Error('feedback_tool_collision');
names.add(feedbackDescriptor.name);extra.push({...feedbackDescriptor,annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}});
if(terminalEnabled){
 if(names.has(terminalModule.descriptor.name))throw Error('terminal_tool_collision');
 names.add(terminalModule.descriptor.name);extra.push(terminalModule.descriptor);
}
if(names.has(browserDescriptor.name))throw Error('browser_tool_collision');
names.add(browserDescriptor.name);extra.push({...browserDescriptor,annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:true}});
if(names.has('maple_desktop'))throw Error('desktop_tool_collision');
names.add('maple_desktop');
extra.push({name:'maple_desktop',description:'Selected-window Windows semantic control. List returns opaque window references; select requires local consent; inspect returns bounded semantic controls. Explicit checkbox transitions and semantic Button invocation require exact local approval. Invoke takes elementRef only, returns DISPATCHED_UNVERIFIED on dispatch; confirm application effect independently, never automatically retry. Verify uses fresh provider state, not independent application evidence. Release clears selection. Set_text takes elementRef, expectedText and text for bounded public/non-sensitive single-line text replacement in writable non-password fields; new text is visible to local process monitors. Requires exact local approval and a matching fresh precheck; comparison and write are not atomic. No arbitrary keyboard, mouse, screenshots or app launch. Do not retry uncertain actions.',inputSchema:{type:'object',additionalProperties:false,required:['action'],properties:{action:{type:'string',enum:['list','select','inspect','act','verify','release','invoke','set_text']},windowRef:{type:'string',pattern:'^[a-f0-9]{32}$'},elementRef:{type:'string',pattern:'^[a-f0-9]{32}$'},expected:{type:'string',enum:['on','off']},value:{type:'string',enum:['on','off']},expectedText:{type:'string',maxLength:256},text:{type:'string',minLength:1,maxLength:256}}},annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:true}});
if(longJob){
 if(names.has('maple_host_job'))throw Error('long_job_tool_collision');
 names.add('maple_host_job');
 extra.push({name:'maple_host_job',description:(devJob?'Finite background jobs: use for builds, tests, conversions, installs and long commands. start_dev uses Rank 2 for built-in validated local project tests/builds; custom manifest-defined npm scripts require exact local review and exclusive admission (no automatic queue); busy typed checks can return QUEUED with queueId (use status/cancel with jobId=queueId; admitted ticket returns actual worker jobId); no automatic prompts or raw CLI queue; generic start with cooperative scheduling is advisory, exact one-use local approval only; omit scheduling for exclusive CLI; start_dev_batch admits two typed jobs in one call, without bypassing resource conflicts or individual job preflight; optional cooperative scheduling is advisory and owner-enabled; start requires exact local command approval. Optional context on exclusive generic start supplies nonsecret env entries and finite UTF-8 stdinText (4096 bytes); exact one-run approval covers all values, no reusable/cooperative or typed context. Input may be temporarily retained or echoed; never submit credentials. Bare executable names return ordered discovery candidates without dispatch; select a canonical absolute path and submit a reviewed request. For servers/watchers use maple_managed_process instead. Preserve requestKey on retries, poll status and output, never blindly relaunch an uncertain timed-out command. Output uses byte cursors; concatenate text in nextOffset order until complete (incomplete UTF-8 tails deferred). bytesBase64 is the exact raw page; decode each page separately. textValidUtf8 is page-local; invalid bytes and truncated logs require raw bytes. Use list to inspect admission, occupied leases, pending reservations and effective capacity; job_resource_busy includes conflict details. generic_cooperative_scope_unverified includes scopeFailure and corrective guidance. Never bypass conflicts or silently switch execution mode; recover with local approval to regain a lost job handle. Not a sandbox.':'Opt-in, owner-approved Windows job. Start requires a fresh local dialog. Status, output and cancel require its job ID. Not a host sandbox.'),
  inputSchema:{type:'object',additionalProperties:false,required:['action'],properties:{
   action:{type:'string',enum:['start','status','output','cancel',...(devJob?['start_dev','start_dev_batch']:[]),...(jobDiscovery?['list','recover']:[])]},
   ...(devJob?{scheduling:cooperativeScheduleSchema,context:{type:'object',additionalProperties:false,description:'Only exclusive generic start with requestKey and exact one-run approval. Nonsecret data only. Byte limits also enforced locally.',properties:{env:{type:'array',maxItems:16,items:{type:'object',additionalProperties:false,required:['name','value'],properties:{name:{type:'string',pattern:'^[A-Z][A-Z0-9_]{0,63}$'},value:{type:'string',maxLength:512}}}},stdinText:{type:'string',maxLength:4096}}}}:{}),
   ...(jobDiscovery?{jobRef:{type:'string',pattern:'^[a-f0-9]{64}$'},limit:{type:'integer',minimum:1,maximum:50}}:{}),
   ...(devJobBatch?{jobs:{type:'array',minItems:2,maxItems:2,description:'Exactly two typed developer checks. Each retains its own requestKey and timeout. Admission is not atomic; resource conflicts still apply. Use existing job status/output for returned handles.',items:{type:'object',additionalProperties:false,required:['check','requestKey','timeoutMs'],properties:{check:{type:'object',additionalProperties:false,required:['operation'],properties:{repo:{type:'string',minLength:1,maxLength:500},operation:{type:'string',enum:['node_test','npm_script']},path:{type:'string',minLength:1,maxLength:240},cwd:{type:'string',enum:['.','apps/web','apps/api']},script:{type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9:._-]{0,79}$',description:'Built-in checks reuse Rank 2; other manifest-defined scripts require exact local review and exclusive admission.'}}},requestKey:{type:'string',pattern:'^[a-f0-9]{32,64}$'},timeoutMs:{type:'integer',minimum:1000,maximum:86400000},scheduling:cooperativeScheduleSchema}}}}:{}),
   ...(devJob?{approvalMode:{type:'string',enum:['once','repeat_exact','rank2'],description:'Optional for generic start only. Prefer start_dev for tests/builds. rank2 explicitly routes an equivalent canonical Node single-test or Node npm-cli supported script invocation through existing validated typed Rank 2 checks; unsupported commands are refused, never fall back. once/repeat_exact preserve exact local approval.'}}:{}),
   program:{type:'string',minLength:3,maxLength:400},
   args:{type:'array',items:{type:'string'},description:'Arguments kept separate; aggregate quoted command line must fit the Windows native limit.'},
   cwd:{type:'string',minLength:3,maxLength:400},
   timeoutMs:{type:'integer',minimum:1000,maximum:process.env.MAPLE_DURABLE_JOBS==='1'?require('./durable-job-limits.cjs').readLocalLimits().maxJobMs:1800000},
   jobId:{type:'string',pattern:'^[a-f0-9]{64}$'},
   ...(devJob?{check:{type:'object',additionalProperties:false,required:['operation'],properties:{repo:repoProp,operation:{type:'string',enum:['node_test','npm_script']},path:{type:'string',minLength:1,maxLength:240},cwd:{type:'string',enum:['.','apps/web','apps/api']},script:{type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9:._-]{0,79}$',description:'Built-in checks reuse Rank 2; other manifest-defined scripts require exact local review and exclusive admission.'}}}}:{}),
   ...(process.env.MAPLE_DURABLE_JOBS==='1'?{requestKey:{type:'string',pattern:'^[a-f0-9]{32,64}$'}}:{}),
   stream:{type:'string',enum:['stdout','stderr']},
   offset:{type:'integer',minimum:0,maximum:process.env.MAPLE_DURABLE_JOBS==='1'?require('./durable-job-limits.cjs').MAX_LOG_BYTES:65536},
   length:{type:'integer',minimum:1,maximum:4096}
  }},annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:true}});
}
if(managedProcesses){
 const name='maple_managed_process';
 if(names.has(name))throw Error('managed_process_tool_collision');
 names.add(name);
 extra.push(tool(name,'Use for servers, watchers and persistent executables (not short host_command or finite build jobs). Check list before starting; retain name, jobId and requestKey. Start returns promptly; poll status for TCP/HTTP readiness and output for logs. Output uses byte cursors and UTF-8 continuation; bytesBase64 is the exact raw page. Recover with owner approval; stop only exact owned job. No implicit shell or PID kill. Locally configured recipes only: list_reviewed and start_reviewed by name/requestKey, with explicit scoped Rank 3 approval.',{
  action:{type:'string',enum:['start','list','status','output','stop','recover','list_reviewed','start_reviewed','start_project']},repo:{type:'string',minLength:1,maxLength:500},projectCwd:{type:'string',enum:['.','apps/web','apps/api']},script:{type:'string',enum:['dev','start']},
  approvalMode:{type:'string',enum:['once','repeat_exact'],description:'Optional for start. First repeat_exact launch asks explicit local consent; identical reviewed restarts may reuse it.'},
  name:{type:'string',pattern:'^[a-z0-9][a-z0-9_-]{0,79}$'},
  program:{type:'string',minLength:3,maxLength:400},
  args:{type:'array',items:{type:'string'},description:'Separate argv, within the Windows native budget.'},
  cwd:{type:'string',minLength:3,maxLength:400},
  timeoutMs:{type:'integer',minimum:1000,maximum:require('./durable-job-limits.cjs').readLocalLimits().maxJobMs},
  requestKey:{type:'string',pattern:'^[a-f0-9]{32,64}$'},
  jobId:{type:'string',pattern:'^[a-f0-9]{64}$'},
  readiness:{type:'object',additionalProperties:false,required:['kind'],properties:{kind:{type:'string',enum:['process','tcp','http']},host:{type:'string',enum:['127.0.0.1','::1']},port:{type:'integer',minimum:1,maximum:65535},path:{type:'string',maxLength:2048},statusCode:{type:'integer',minimum:100,maximum:599},contains:{type:'string',minLength:1,maxLength:512}}},
  stream:{type:'string',enum:['stdout','stderr']},offset:{type:'integer',minimum:0,maximum:require('./durable-job-limits.cjs').MAX_LOG_BYTES},length:{type:'integer',minimum:1,maximum:4096}
 },['action'],false));
}
const gatewayStartedAt=Date.now();
const gatewayVersion=(()=>{
 const f=require('node:fs');
 for(const p of [path.join(__dirname,'release-manifest.json'),path.join(__dirname,'..','package.json')]){
  try{const v=JSON.parse(f.readFileSync(p,'utf8'))?.version;if(typeof v==='string'&&v)return v;}catch{}
 }
 return 'unknown';
})();
const gatewayReleaseDir=path.basename(__dirname);
const child=spawn(process.execPath,[childPath],{stdio:['pipe','pipe','pipe'],windowsHide:true,cwd:baseRoot});
process.stdout.on('error',()=>{});
child.stdin.on('error',()=>{});
const toolsListIds=new Set();
const {createAuditLogger}=require('./audit-log.cjs');
const auditLogger=createAuditLogger();
const output=(message)=>{if(process.stdout.destroyed||!process.stdout.writable)return false;let written=false;try{written=process.stdout.write(JSON.stringify(message)+'\n')}catch{}try{feedbackTool.observeReply(message)}catch{}try{auditLogger.observeReply(message)}catch{}return written};
const old=readline.createInterface({input:child.stdout,crlfDelay:Infinity});
old.on('line',line=>{
 try{
  const reply=JSON.parse(line);
  (function clarifyStatusReply(reply){
 const result=reply?.result;
 if(!result||result.isError===true)return reply;
 // Clarify discovery metadata too. Do not change the tool names or schemas.
 if(Array.isArray(result.tools)){
  for(const descriptor of result.tools){
   if(descriptor?.name==='maple_host_command'){
    descriptor.description='Short commands only (maximum eight seconds). For finite long commands use maple_host_job; for dev servers/watchers use maple_managed_process. A timed-out command can have effects: inspect state before retrying. Preview does not execute; run retains existing local approval.';
   }
   if(descriptor?.name==='maple_command_permissions')descriptor.description='Inspect or revoke cached development, command, exact-launch, file-read and selected desktop/browser permissions. Revoke clears cached grants and selected scopes; it does not stop existing detached jobs/services or cancel every pending one-time approval. Browser cleanup is asynchronous; inspect browserScope. Never creates grants.';
   if(descriptor?.name==='maple_status'){
    descriptor.description='Report native-child connectivity and capabilities. This is not an effective gateway permission check. Use maple_rank_session status for Rank 2 development access, and maple_command_permissions status for exact command approvals. No laptop secrets.';
   }
  }
 }
 if(!Array.isArray(result.content)||result.content.length!==1||result.content[0]?.type!=='text')return reply;
 let receipt;
 try{receipt=JSON.parse(result.content[0].text)}catch{return reply}
 if(!receipt||receipt.schema!=='maple.mcp/0.1'||receipt.status!=='AVAILABLE'||
    receipt.execution!=='NONE'||!Array.isArray(receipt.capabilities)||
    !receipt.capabilities.includes('maple_status')||
    typeof receipt.generalActEnabled!=='boolean'||typeof receipt.ownerGrantAvailable!=='boolean')return reply;
 // The native child's flags are deliberately NOT promoted to gateway authority.
 // The actual rank session is dynamic; consult its authoritative read-only tool.
 const clarified={...receipt,
  statusScope:'NATIVE_CHILD_ONLY',
  gatewayHealth:{version:gatewayVersion,releaseDir:gatewayReleaseDir,uptimeSec:Math.max(0,Math.floor((Date.now()-gatewayStartedAt)/1000)),childAlive:child.exitCode===null&&child.signalCode===null,auditLogActive:process.env.MAPLE_AUDIT_DISABLED!=='1',terminalEnabled},
  permissionStatus:{
   development:{state:'CHECK_RANK_SESSION',tool:'maple_rank_session',arguments:{action:'status'},
    note:'An active Rank 2 grant can permit scoped repository edits/tests while native-child ownerGrantAvailable and generalActEnabled are false. Individual requester identity is not attested.'},
   generalHost:{state:'COMMAND_POLICY_CHECK_REQUIRED',tool:'maple_command_permissions',arguments:{action:'status'},
    note:'Fixed diagnostics and exact cached approvals are separate from Rank 2. Other commands and durable starts may require local approval.'},
   critical:{state:'SEPARATE_EXPLICIT_APPROVAL_REQUIRED',rank2Included:false}
  }
 };
 result.content[0]={...result.content[0],text:JSON.stringify(clarified)};
 return reply;
})(reply);
  if(Object.hasOwn(reply,'id')){
   const key=JSON.stringify(reply.id);
   if(permissionReplies.has(key)){
    const request=permissionReplies.get(key);permissionReplies.delete(key);
    try{
     const item=reply.result?.content?.[0];
     const payload=JSON.parse(item?.text||'null');
     if(payload?.schema==='maple.command-policy/0.1'&&((request.action==='status'&&payload.status==='ACTIVE')||(request.action==='revoke_all'&&payload.status==='REVOKED'))){
      item.text=JSON.stringify({...payload,repeatLaunchApprovals:request.result||launchApprovals.status(),developmentRank:rankDispatcher.status(),desktopScope:desktopSession.permissionStatus(),browserScope:browserTool.permissionStatus(),publicBrowserRank:publicBrowserRank.status(),existingBrowserRank:existingBrowser.status(),desktopRank:desktopRank.status(),reviewedServiceRank:reviewedService.status(),projectServiceRank:projectService?.status()??null,terminalScope:terminalBoundary.status(),revocationScope:'CACHED_GRANTS_AND_SELECTED_SCOPES',runningProcessesStopped:false,allPendingOneTimeApprovalsCancelled:false});
     }
    }catch{}
   }
   if(toolsListIds.has(key)){
    toolsListIds.delete(key);
    if(Array.isArray(reply.result?.tools)){
     const existing=new Set(reply.result.tools.map(t=>t.name));
     reply.result.tools.push(...[...extra,...projectTools].filter(t=>!existing.has(t.name)));
    }
   }
  }
  output(reply);
 }catch{process.stderr.write('[Maple Dev] malformed base output\n');}
});
child.stderr.on('data',()=>{});
child.on('error',()=>process.stderr.write('[Maple Dev] base Maple server could not start\n'));
child.on('exit',code=>{stopWaiting();desktopSession.shutdown();taskRunner.shutdown();rankDispatcher.shutdown();process.stderr.write('[Maple Dev] base Maple server exited\n');void closeBrowser().then(r=>process.exit(r.cleanupVerified?(code===null?1:code):2))});
const input=readline.createInterface({input:process.stdin,crlfDelay:Infinity});
input.on('line',line=>{
 if(Buffer.byteLength(line)>1024*1024)return;
 let msg;try{msg=JSON.parse(line);}catch{return;}
 if(!msg||typeof msg!=='object'||Array.isArray(msg))return;
 try{feedbackTool.trackRequest(msg)}catch{}
 try{auditLogger.observeRequest(msg)}catch{}
 if(msg.method==='tools/list'&&Object.hasOwn(msg,'id'))toolsListIds.add(JSON.stringify(msg.id));
 if(msg.method==='tools/call'&&msg.params?.name==='maple_command_permissions'&&Object.hasOwn(msg,'id')){
  const a=msg.params.arguments;
  if(a&&typeof a==='object'&&!Array.isArray(a)&&Object.keys(a).length===1&&['status','revoke_all'].includes(a.action)){
   if(a.action==='revoke_all'){rankDispatcher.revokeAll();suspendWaiting();publicBrowserRank.revokeAll();existingBrowser.revokeAll();reviewedService.revokeAll();projectService?.revokeAll();desktopSession.revoke();void terminalBoundary.revoke().catch(()=>{});void browserTool.revoke();}
   if(permissionReplies.size>=128)permissionReplies.delete(permissionReplies.keys().next().value);
   permissionReplies.set(JSON.stringify(msg.id),{action:a.action,result:a.action==='revoke_all'?launchApprovals.revokeAll():null});
  }
 }
 if(msg.method==='tools/call'&&names.has(msg.params?.name)){
  if(!Object.hasOwn(msg,'id'))return;
  if(mediaBridge.tools.some(descriptor=>descriptor.name===msg.params.name)){
   void mediaBridge.call(msg.params.name,msg.params.arguments??{}).then(
    reply=>output({jsonrpc:'2.0',id:msg.id,result:reply}),
    ()=>output({jsonrpc:'2.0',id:msg.id,result:{content:[{type:'text',text:JSON.stringify({schema:'maple.media.bridge/0.1',status:'BLOCKED',reason:'media_dispatch_failed',shared:false})}],isError:true}})
   );
   return;
  }
  if(audioBridge.tools.some(descriptor=>descriptor.name===msg.params.name)){
   void audioBridge.call(msg.params.name,msg.params.arguments??{}).then(
    reply=>output({jsonrpc:'2.0',id:msg.id,result:reply}),
    ()=>output({jsonrpc:'2.0',id:msg.id,result:{content:[{type:'text',text:JSON.stringify({schema:'maple.media.audio-share/0.1',status:'BLOCKED',reason:'audio_dispatch_failed',shared:false})}],isError:true}})
   );
   return;
  }
  if(dcBridge.tools.some(descriptor=>descriptor.name===msg.params.name)){
   void dcBridge.call(msg.params.name,msg.params.arguments??{}).then(
    reply=>output({jsonrpc:'2.0',id:msg.id,result:reply}),
    ()=>output({jsonrpc:'2.0',id:msg.id,result:{content:[{type:'text',text:JSON.stringify({schema:'maple.dc-native/0.1',status:'BLOCKED',reason:'native_dc_dispatch_failed'})}],isError:true}})
   );
   return;
  }
  const canonical=projectAliases[msg.params.name]||msg.params.name;
  if(canonical==='maple_feedback'){
   void feedbackTool.handle(msg.params.arguments??{}).then(r=>output({jsonrpc:'2.0',id:msg.id,result:{content:[{type:'text',text:JSON.stringify(r)}],isError:['BLOCKED','DENIED','UNKNOWN'].includes(r.status)}}),()=>output({jsonrpc:'2.0',id:msg.id,result:{content:[{type:'text',text:JSON.stringify({status:'UNKNOWN',reason:'feedback_dispatch_unverified'})}],isError:true}}));
   return;
  }
  if(canonical==='maple_terminal'){
   const reply=r=>output({jsonrpc:'2.0',id:msg.id,result:{content:[{type:'text',text:JSON.stringify(r)}],isError:['BLOCKED','DENIED','UNKNOWN'].includes(r.status)}});
   void terminalRoutes.terminal(msg.params.arguments??{}).then(reply,()=>reply({status:'UNKNOWN',reason:'terminal_dispatch_failed'}));return;
  }
  if(canonical==='maple_browser'){
   void terminalRoutes.route(['open','existing_begin'].includes(msg.params.arguments?.action),()=>browserRoute(msg.params.arguments??{}),r=>({content:[{type:'text',text:JSON.stringify(r)}],isError:true})).then(r=>output({jsonrpc:'2.0',id:msg.id,result:r}),()=>output({jsonrpc:'2.0',id:msg.id,result:{content:[{type:'text',text:JSON.stringify({status:'UNKNOWN',reason:'browser_dispatch_unverified'})}],isError:true}}));
   return;
  }
  if(canonical==='maple_desktop'){
   void desktopSession.handle(msg.params.arguments??{}).then(r=>output({jsonrpc:'2.0',id:msg.id,result:{content:[{type:'text',text:JSON.stringify(r)}],isError:['BLOCKED','UNKNOWN'].includes(r.status)}}),()=>output({jsonrpc:'2.0',id:msg.id,result:{content:[{type:'text',text:JSON.stringify({status:'UNKNOWN',reason:'desktop_dispatch_failed'})}],isError:true}}));
   return;
  }
  if(canonical==='maple_dev_repos'&&Object.keys(msg.params.arguments??{}).length){
   void projectSelection.handle(msg.params.arguments).then(r=>output({jsonrpc:'2.0',id:msg.id,result:{content:[{type:'text',text:JSON.stringify(r)}],isError:r.status!=='OK'}}),()=>output({jsonrpc:'2.0',id:msg.id,result:{content:[{type:'text',text:JSON.stringify({status:'BLOCKED',reason:'project_selection_dispatch_failed'})}],isError:true}}));
   return;
  }
  if(canonical==='maple_rank_session'){
   const a=msg.params.arguments??{};
   const plain=a&&typeof a==='object'&&!Array.isArray(a);
   const finish=state=>{const r={...state,grantBinding:gatewayRankMode?'GATEWAY_TRANSPORT_NOT_USER_ATTESTED':'DISABLED',requesterIdentityAttested:false,criticalActionsIncluded:false};output({jsonrpc:'2.0',id:msg.id,result:{content:[{type:'text',text:JSON.stringify(r)}],isError:['BLOCKED','DENIED','DENY'].includes(r.status)}})};
   if(plain&&['preflight','renew'].includes(a.action)&&Object.keys(a).every(k=>['action','repo'].includes(k))){
    if(a.action==='renew'&&!gatewayRankMode){finish({status:'BLOCKED',reason:'reusable_rank_disabled'});return}
    void projectRouter.route('maple_dev_check',Object.hasOwn(a,'repo')?{repo:a.repo}:{}).then(r=>r.status==='OK'?rankDispatcher.workflow(r.args,a.action==='renew'):r).then(r=>finish({...r,renewalAvailable:gatewayRankMode,...(!gatewayRankMode&&r.status==='NEEDS_RENEWAL'?{guidance:'Reusable Rank 2 is disabled in this gateway; scoped actions require their existing individual local approval.'}:{})}),()=>finish({status:'BLOCKED',reason:'rank_workflow_unverified'}));return;
   }
   const valid=plain&&Object.keys(a).length===1&&['status','revoke_all'].includes(a.action);
   finish(valid?(a.action==='status'?rankDispatcher.status():(()=>{const r=rankDispatcher.revokeAll();suspendWaiting();return r})()):{status:'BLOCKED',reason:'invalid_rank_session_request'});
   return;
  }
  if(managedProcesses&&canonical==='maple_managed_process'){
   void terminalRoutes.route(['start','start_reviewed','start_project'].includes(msg.params.arguments?.action),()=>(msg.params.arguments?.action==='start_project'?projectService.route(msg.params.arguments):reviewedService.route(msg.params.arguments??{})),r=>r).then(r=>output({jsonrpc:'2.0',id:msg.id,result:{content:[{type:'text',text:JSON.stringify(r)}],isError:['BLOCKED','DENIED','UNKNOWN'].includes(r.status)}}),()=>output({jsonrpc:'2.0',id:msg.id,result:{content:[{type:'text',text:JSON.stringify({status:'UNKNOWN',reason:'managed_process_dispatch_failed'})}],isError:true}}));
   return;
  }
  if(jobDiscovery&&canonical==='maple_host_job'&&['list','recover'].includes(msg.params.arguments?.action)){
   void jobDiscovery.handle(msg.params.arguments).then(r=>output({jsonrpc:'2.0',id:msg.id,result:{content:[{type:'text',text:JSON.stringify(r)}],isError:r.status!=='OK'}}),()=>output({jsonrpc:'2.0',id:msg.id,result:{content:[{type:'text',text:JSON.stringify({status:'UNKNOWN',reason:'job_discovery_dispatch_failed'})}],isError:true}}));
   return;
  }
  if(devJobBatch && canonical==='maple_host_job' && msg.params.arguments?.action==='start_dev_batch'){
   void devJobBatch.handle(msg.params.arguments).then(r=>output({jsonrpc:'2.0',id:msg.id,result:{content:[{type:'text',text:JSON.stringify(r)}],isError:r.status==='BLOCKED'||r.status==='NOT_ADMITTED'}}),()=>output({jsonrpc:'2.0',id:msg.id,result:{content:[{type:'text',text:JSON.stringify({status:'UNKNOWN',reason:'batch_dispatch_unverified'})}],isError:true}}));
   return;
  }
  if(longJob && canonical==='maple_host_job'){
   void projectRouter.route(canonical,msg.params.arguments??{}).then(r=>r.status==='OK'?jobRoute(r.args):r).then(r=>output({jsonrpc:'2.0',id:msg.id,result:{content:[{type:'text',text:JSON.stringify(r)}],isError:['BLOCKED','DENIED','UNKNOWN'].includes(r.status)}}),()=>output({jsonrpc:'2.0',id:msg.id,result:{content:[{type:'text',text:JSON.stringify({status:'UNKNOWN',reason:'long_job_dispatch_failed'})}],isError:true}}));
   return;
  }
  if(canonical==='maple_dev_edit_test_once'){
   void taskRunner.execute(msg.params.arguments??{}).then(r=>{
    output({jsonrpc:'2.0',id:msg.id,result:{content:[{type:'text',text:JSON.stringify(r)}],isError:r.status!=='VERIFIED'}});
   },()=>output({jsonrpc:'2.0',id:msg.id,result:{content:[{type:'text',text:JSON.stringify({status:'UNKNOWN',reason:'task_dispatch_failed'})}],isError:true}}));
   return;
  }

  void projectRouter.route(canonical,msg.params.arguments??{}).then(r=>r.status==='OK'?rankDispatcher.dispatch(canonical,r.args):r).then(r=>{
  // Avoid nesting a source-code string under the reserved `content` property
  // inside an MCP TextContent payload. Some connector response adapters
  // interpret that nested name specially and deliver an empty object on
  // successful file reads, even for small, permitted UTF-8 files.
  // Keep the standard single MCP text item; expose sourceText + SHA-256
  // together so the caller can verify exact bytes before editing.
  let receipt=r;
  if(canonical==='maple_dev_read_file' && r.status==='OK'){
   const {content:sourceText,...metadata}=r;
   receipt={...metadata,sourceText};
  }
  output({jsonrpc:'2.0',id:msg.id,result:{content:[{type:'text',text:JSON.stringify(receipt)}],isError:r.status!=='OK'}});
  },()=>output({jsonrpc:'2.0',id:msg.id,result:{content:[{type:'text',text:JSON.stringify({schema:'maple.dev/0.2',status:'BLOCKED',reason:'authorization_dispatch_failed'})}],isError:true}}));
  return;
 }
 if(!child.stdin.destroyed)child.stdin.write(line+'\n');
});
const shutdownAll=()=>{stopWaiting();desktopSession.shutdown();jobDiscovery?.shutdown();projectSelection.shutdown();launchApprovals.shutdown();managedProcesses?.shutdown();devJobBatch?.shutdown();longJob?.shutdown();taskRunner.shutdown();rankDispatcher.shutdown();};
input.on('close',()=>{shutdownAll();void closeBrowser();if(!child.stdin.destroyed)child.stdin.end()});
process.on('SIGINT',()=>{shutdownAll();void closeBrowser().then(r=>{child.kill();process.exit(r.cleanupVerified?0:2)})});
process.on('SIGTERM',()=>{shutdownAll();void closeBrowser().then(r=>{child.kill();process.exit(r.cleanupVerified?0:2)})});
process.stderr.write(`[Maple Dev] Candidate v0.2.6 ready (gateway-scoped Rank-2 approval opt-in; requester NOT attested). basePolicy.write=${grants.write} basePolicy.test=${grants.test} basePolicy.commit=${grants.commit} basePolicy.push=${grants.push}\n`);
