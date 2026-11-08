'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {spawnSync}=require('node:child_process');
const {inspectPlaywrightPreflight}=require('../lib/project-preflight.cjs');

function fixture(t) {
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'maple-playwright-preflight-'));
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true,maxRetries:2}));
  const root=path.join(temp,'repo');
  const web=path.join(root,'apps','web');
  const e2e=path.join(web,'e2e');
  fs.mkdirSync(e2e,{recursive:true});
  function git(...args){
    const r=spawnSync('git',['-C',root,...args],{
      encoding:'utf8',shell:false,windowsHide:true,timeout:5000
    });
    assert.equal(r.status,0,r.stderr);
    return r.stdout.trim();
  }
  git('init','-q','-b','main');
  git('config','user.name','Maple Test');
  git('config','user.email','test@example.invalid');
  fs.writeFileSync(path.join(web,'package.json'),
    JSON.stringify({name:'@dineos/web',scripts:{'test:e2e':'playwright test'}}));
  fs.writeFileSync(path.join(web,'playwright.config.ts'),
    "export default { testDir: './e2e' };\n");
  fs.writeFileSync(path.join(e2e,'order-flow.spec.ts'),
    "test('synthetic',()=>{});\n");
  git('add','.');
  git('commit','-q','-m','local test baseline');
  const head=git('rev-parse','HEAD');
  const registry=[{checkout:'fixture',root}];
  const inspect=(args={})=>inspectPlaywrightPreflight(args,{registry});
  return {root,web,e2e,head,registry,git,inspect};
}
test('enumeration requires exact checkout and head, without revealing arbitrary paths',t=>{
  const f=fixture(t);
  const result=f.inspect();
  assert.equal(result.status,'TARGET_SELECTION_REQUIRED');
  assert.equal(result.execution,'NONE');
  assert.equal(result.testExecution,'NOT_RUN');
  assert.equal(result.entries.length,1);
  assert.equal(result.entries[0].checkout,'fixture');
  assert.equal(result.entries[0].head,f.head);
  assert.equal(result.entries[0].dirty,false);
  assert.equal(JSON.stringify(result).includes(f.root),false);
});
test('exact HEAD preflight describes sources and specs but executes nothing',t=>{
  const f=fixture(t);
  const result=f.inspect({checkout:'fixture',expectedHead:f.head});
  assert.equal(result.status,'PREFLIGHT_REVIEW_REQUIRED');
  assert.equal(result.target.head,f.head);
  assert.equal(result.target.dirty,false);
  assert.equal(result.web.packageName,'@dineos/web');
  assert.equal(result.web.reviewedTestScript,true);
  assert.deepEqual(result.web.e2eSpecNames,['order-flow.spec.ts']);
  assert.equal(result.web.serverMode,'REQUIRES_REVIEW');
  assert.equal(result.web.testSideEffects,'UNKNOWN');
  assert.equal(result.sourceFingerprintAtomic,false);
  assert.equal(result.execution,'NONE');
  assert.equal(result.testExecution,'NOT_RUN');
  assert.equal(result.selectedTest,'NONE');
  assert.equal(result.generalActEnabled,false);
  assert.equal(result.hostEnforcement,'NOT_ATTESTED');
  assert.ok(/^[a-f0-9]{64}$/.test(result.web.configSha256));
});
test('unknown checkout, injected shell arguments, malformed HEAD and extra params blocked',t=>{
  const f=fixture(t);
  for(const params of [
    null,[],{checkout:'fixture'},
    {checkout:'../../../secrets',expectedHead:f.head},
    {checkout:'fixture',expectedHead:'bad'},
    {checkout:'fixture',expectedHead:f.head,command:'powershell'},
    {checkout:'fixture',expectedHead:f.head,approved:true},
    {checkout:'fixture',expectedHead:f.head,test:'arbitrary.spec.ts'},
    {checkout:'fixture',expectedHead:f.head,profile:'Default'},
    {checkout:'fixture',expectedHead:f.head,url:'http://example.org'}
  ]) {
    const result=f.inspect(params);
    assert.equal(result.status,'BLOCKED');
    assert.equal(result.testExecution,'NOT_RUN');
  }
  assert.equal(f.inspect({checkout:'fixture',expectedHead:'f'.repeat(40)}).status,'TARGET_STALE');
});
test('changed Git status causes dirty warning and changed commit causes stale HEAD',t=>{
  const f=fixture(t);
  fs.writeFileSync(path.join(f.e2e,'order-flow.spec.ts'),'// changed\n');
  const result=f.inspect({checkout:'fixture',expectedHead:f.head});
  assert.equal(result.status,'PREFLIGHT_REVIEW_REQUIRED');
  assert.equal(result.target.dirty,true);
  assert.ok(result.target.changedEntries>=1);
  f.git('add','.');
  f.git('commit','-q','-m','second commit');
  assert.equal(f.inspect({checkout:'fixture',expectedHead:f.head}).status,'TARGET_STALE');
});
test('unreviewed package command does not become an executable test',t=>{
  const f=fixture(t);
  fs.writeFileSync(path.join(f.web,'package.json'),
    JSON.stringify({name:'@dineos/web',scripts:{'test:e2e':'dangerous-shell-command'}}));
  const result=f.inspect({checkout:'fixture',expectedHead:f.head});
  assert.equal(result.status,'PREFLIGHT_INCOMPLETE');
  assert.equal(result.web.reviewedTestScript,false);
  assert.equal(result.testExecution,'NOT_RUN');
});
test('rejects non-regular specs, excessive spec counts and missing sources',t=>{
  const f=fixture(t);
  fs.unlinkSync(path.join(f.web,'playwright.config.ts'));
  const missing=f.inspect({checkout:'fixture',expectedHead:f.head});
  assert.equal(missing.status,'UNAVAILABLE');
  fs.writeFileSync(path.join(f.web,'playwright.config.ts'),'fixture');
  fs.mkdirSync(path.join(f.e2e,'bad.spec.ts'));
  const nested=f.inspect({checkout:'fixture',expectedHead:f.head});
  assert.equal(nested.status,'UNAVAILABLE');
  fs.rmSync(path.join(f.e2e,'bad.spec.ts'),{recursive:true});
  for(let i=0;i<61;i++)fs.writeFileSync(path.join(f.e2e,'spec'+i+'.spec.ts'),'test');
  const tooMany=f.inspect({checkout:'fixture',expectedHead:f.head});
  assert.equal(tooMany.status,'UNAVAILABLE');
});
test('native MCP stdio client discovers preflight and cannot run a Playwright test',()=>{
  const server=path.resolve(__dirname,'../server.cjs');
  const messages=[
    {jsonrpc:'2.0',id:1,method:'tools/list'},
    {jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'maple_playwright_preflight',arguments:{}}},
    {jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'maple_playwright_preflight',
      arguments:{checkout:'dineos-core',expectedHead:'f'.repeat(40),command:'npm test'}}},
    {jsonrpc:'2.0',id:4,method:'tools/call',params:{name:'maple_run_playwright_test',
      arguments:{test:'billing.spec.ts',approved:true}}}
  ];
  const p=spawnSync(process.execPath,[server],{
    input:messages.map(x=>JSON.stringify(x)).join('\n')+'\n',
    encoding:'utf8',shell:false,windowsHide:true,timeout:17000,maxBuffer:20000
  });
  assert.equal(p.status,0,p.stderr);
  const replies=p.stdout.trim().split('\n').map(x=>JSON.parse(x));
  const byId=new Map(replies.map(x=>[x.id,x]));
  assert.equal(byId.size,4);
  const spec=byId.get(1).result.tools.find(x=>x.name==='maple_playwright_preflight');
  assert.equal(spec.annotations.readOnlyHint,true);
  assert.equal(spec.inputSchema.additionalProperties,false);
  const discovery=JSON.parse(byId.get(2).result.content[0].text);
  assert.equal(discovery.status,'TARGET_SELECTION_REQUIRED');
  assert.equal(discovery.entries.length,3);
  assert.equal(discovery.testExecution,'NOT_RUN');
  const refused=JSON.parse(byId.get(3).result.content[0].text);
  assert.equal(refused.status,'BLOCKED');
  assert.equal(byId.get(3).result.isError,true);
  assert.equal(byId.get(4).error.code,-32602);
});
