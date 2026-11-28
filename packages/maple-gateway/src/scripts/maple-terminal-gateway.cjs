'use strict';

const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {createTerminalBoundary}=require('./maple-terminal-boundary.cjs');

const descriptor={
 name:'maple_terminal',
 description:'Open a locally approved interactive PowerShell session in the configured checkout. Read output by byte offset. Use consecutive sequence numbers for input and retain request keys for retries.',
 annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:true},
 inputSchema:{type:'object',required:['action'],additionalProperties:false,properties:{
  action:{type:'string',enum:['open','status','read','write','resize','interrupt','close']},
  requestKey:{type:'string',pattern:'^[a-f0-9]{32}$'},sessionId:{type:'string',pattern:'^[a-f0-9]{64}$'},
  cols:{type:'integer',minimum:20,maximum:300},rows:{type:'integer',minimum:5,maximum:120},
  offset:{type:'integer',minimum:0},length:{type:'integer',minimum:1,maximum:4096},
  sequence:{type:'integer',minimum:0},text:{type:'string',maxLength:4096}
 }}
};

function configure({scheduler,resolveTransport,approveExact,cwd,dependencies}){
 if(!dependencies||!scheduler?.reserveTerminal||!resolveTransport())return createTerminalBoundary();
 // Admission retries recovery on each request while a previous owner's job drains.
 const program=fs.realpathSync.native(path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'));
 const identity=()=>createHash('sha256').update(fs.readFileSync(program)).digest('hex');
 const profile={program,args:['-NoLogo','-NoProfile'],cwd:fs.realpathSync.native(cwd),identity:identity()};
 const runtime=require('./maple-native-supervisor-feasibility.cjs').createNativeTerminalLab(dependencies,{requireLaunchPermit:true});
 return createTerminalBoundary({enabled:true,profile,resolveTransport,approveExact,
  verifyProfile:p=>p.identity===identity(),otherScopesClear:()=>true,
  reserve:input=>scheduler.reserveTerminal(input),start:runtime.start});
}

function coordinate({boundary,scheduler,browser,existing,managed}) {
 let opening=false, otherStarts=0;
 const busy=reason=>({status:'BLOCKED',reason,dispatchAttempted:false});
 async function terminal(args){
  if(args?.action!=='open')return boundary.handle(args);
  if(opening||otherStarts)return busy('interactive_start_pending');
  opening=true;
  try{
   const browserState=browser.permissionStatus(),existingState=existing.status();
   if(browserState.active||browserState.pending||existingState.active||existingState.opening)return busy('browser_session_active');
   const services=await managed?.handle({action:'list'});
   if(services?.status!=='OK'||services.activeCount!==0)return busy('managed_services_active_or_unverified');
   return await boundary.handle(args);
  }finally{opening=false}
 }
 async function route(start,invoke,blockedReply){
  if(!start)return invoke();
  if(opening||scheduler?.terminalOccupied?.())return blockedReply(busy('interactive_terminal_reserved'));
  otherStarts++;
  try{return await invoke()}finally{otherStarts--}
 }
 return {terminal,route};
}

function integrateCombinedGateway(original){
 let source=require('./maple-terminal-lifecycle-integration.cjs').integrateTerminalLifecycle(original);
 function patch(anchor,replacement){
  if(source.split(anchor).length!==2)throw Error('terminal gateway anchor changed');
  source=source.replace(anchor,()=>replacement);
 }
 const terminal="const terminalBoundary=require('./scripts/maple-terminal-boundary.cjs').createTerminalBoundary();";
 patch(terminal,[
  "const terminalModule=require('./scripts/maple-terminal-gateway.cjs');",
  "const terminalBoundary=terminalModule.configure({scheduler:baseLongJob,resolveTransport:()=>gatewayRankIdentity,approveExact:require('./ranked-exact-approval.cjs').requestExactApproval,cwd:repoConfig.repositories.maple.path,dependencies:process.env.MAPLE_TERMINAL_DEPENDENCIES});",
  "const terminalRoutes=terminalModule.coordinate({boundary:terminalBoundary,scheduler:baseLongJob,browser:browserTool,existing:existingBrowser,managed:managedProcesses});"
 ].join('\n'));
 const list="if(names.has(browserDescriptor.name))throw Error('browser_tool_collision');";
 patch(list,"if(names.has(terminalModule.descriptor.name))throw Error('terminal_tool_collision');\nnames.add(terminalModule.descriptor.name);extra.push(terminalModule.descriptor);\n"+list);
 const entry="  if(canonical==='maple_browser'){";
 patch(entry,"  if(canonical==='maple_terminal'){\n   const reply=r=>output({jsonrpc:'2.0',id:msg.id,result:{content:[{type:'text',text:JSON.stringify(r)}],isError:['BLOCKED','DENIED','UNKNOWN'].includes(r.status)}});\n   void terminalRoutes.terminal(msg.params.arguments??{}).then(reply,()=>reply({status:'UNKNOWN',reason:'terminal_dispatch_failed'}));return;\n  }\n"+entry);
 const browser="browserRoute(msg.params.arguments??{})";
 patch(browser,"terminalRoutes.route(['open','existing_begin'].includes(msg.params.arguments?.action),()=>"+browser+",r=>({content:[{type:'text',text:JSON.stringify(r)}],isError:true}))");
 const managed="reviewedService.route(msg.params.arguments??{})";
 patch(managed,"terminalRoutes.route(['start','start_reviewed'].includes(msg.params.arguments?.action),()=>"+managed+",r=>r)");
 return source;
}
module.exports={configure,descriptor,coordinate,integrateCombinedGateway};
