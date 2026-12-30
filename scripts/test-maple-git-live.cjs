'use strict';
// Real fixed-root Git status equivalence. No repository filenames, diffs, or file writes.
const {spawnSync}=require('node:child_process');
const path=require('node:path');
const {parseGitStatus}=require('../packages/maple-gateway/src/scripts/maple-git-status.cjs');
const root=path.resolve(__dirname,'..');
const git=(args)=>spawnSync('git',['-C',root,...args],{
 cwd:root,encoding:'utf8',windowsHide:true,shell:false,timeout:5000,maxBuffer:65536
});
const a=git(['status','--porcelain=v2','--branch','-z']);
const b=git(['rev-parse','HEAD']);
const raw=a.stdout||'';
const parsed=parseGitStatus(raw);
const first=raw.split('\0')[0]||'';
const prefix=/^(?:# [^\n]*\n)*/.exec(first)?.[0]||'';
const tokens=[first.slice(prefix.length),...raw.split('\0').slice(1)];
const sampleTypes=tokens.filter(Boolean).slice(0,8).map(t=>t.slice(0,2));
const checks={
 gitStatusExit:a.status===0,
 parsed:!!parsed,
 matchingHead:parsed?.head===b.stdout?.trim()&&b.status===0,
 nonnegativeCount:Number.isInteger(parsed?.changedEntries)&&parsed.changedEntries>=0,
 noPathsOrDiffs:parsed&&!('files' in parsed)&&!('diff' in parsed)
};
const failed=Object.keys(checks).filter(k=>!checks[k]);
console.log(JSON.stringify({suite:'maple-git-live',status:failed.length?'FAILED':'PASSED',
 passed:Object.keys(checks).length-failed.length,failed:failed.length,failedNames:failed,
 diagnosis:failed.length?{rawBytes:Buffer.byteLength(raw),prefixLines:prefix.split('\n').filter(Boolean).map(l=>l.split(' ').slice(0,2).join(' ')),firstRecordType:first.slice(prefix.length, prefix.length+2),
 sampleTypes,hasNul:raw.includes('\0'),firstRemainderLength:first.slice(prefix.length).length}:null,
 evidence:'REAL_FIXED_REPO_READONLY',writes:0}));
if(failed.length)process.exitCode=1;
