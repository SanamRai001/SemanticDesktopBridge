'use strict';
// Local-only feedback data layer. No MCP dispatch or implicit opt-in here.
// All report text is untrusted; never execute it or treat it as instructions.
const {DatabaseSync}=require('node:sqlite'),fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const KINDS=['bug','limitation','usability','performance','suggestion','positive'];
const SEVERITIES=['low','medium','high','critical'];
const STATES=['open','investigating','resolved','dismissed'];
const sha=s=>createHash('sha256').update(s).digest('hex');
const plain=v=>v!==null&&typeof v==='object'&&Object.getPrototypeOf(v)===Object.prototype;
const hex=(v,n)=>typeof v==='string'&&v.length===n&&/^[a-f0-9]+$/.test(v);
function invalid(){throw Error('invalid_feedback')}
function str(v,max,required=false){
 if(v===undefined&&!required)return '';
 if(typeof v!=='string'||v.length>max||/[\x00-\x1f\x7f]/.test(v))invalid();
 v=v.trim();if(required&&!v)invalid();
 // Reject obvious sensitive material. This is a guardrail, NOT DLP.
 if(/(?:https?:\/\/|[A-Za-z]:[\\/]|\\\\|(?:^|\s)\/(?:home|mnt|Users|var|tmp)\/|-----BEGIN |(?:api[_ -]?key|password|secret|token|authorization|cookie)\s*[:=]\s*\S+|bearer\s+\S+|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|\b(?:sk-|ghp_|github_pat_|AKIA)[A-Za-z0-9_-]{12,}|[A-Za-z0-9_-]{40,})/i.test(v))throw Error('feedback_sensitive_content_rejected');
 return v;
}
function normalize(a){
 const allowed=['requestKey','kind','severity','tool','code','title','expected','observed','reproduction','suggestion'];
 if(!plain(a)||Object.keys(a).some(k=>!allowed.includes(k))||!hex(a.requestKey,32)||!KINDS.includes(a.kind)||!SEVERITIES.includes(a.severity))invalid();
 const tool=str(a.tool,64,true),code=str(a.code,80);
 if(!/^maple_[a-z0-9_]+$/.test(tool)&&tool!=='connector'&&tool!=='general')invalid();
 if(code&&!/^[a-z0-9_]{2,80}$/.test(code))invalid();
 const r={requestKey:a.requestKey,kind:a.kind,severity:a.severity,tool,code,title:str(a.title,160,true),expected:str(a.expected,320),observed:str(a.observed,400,true),reproduction:str(a.reproduction,500),suggestion:str(a.suggestion,400)};
 return r;
}
function fingerprint(r){
 const title=r.title.toLowerCase().replace(/\s+/g,' ');
 // Same error code may describe distinct problems; keep title in the grouping key.
 return sha(JSON.stringify([r.kind,r.tool,r.code,title]));
}
function openFeedbackStore({filename,now=Date.now,maxReports=5000,maxHourly=100,release='unknown'}={}){
 if(typeof filename!=='string'||!path.isAbsolute(filename)||!Number.isSafeInteger(maxReports)||maxReports<1||maxReports>5000||!Number.isSafeInteger(maxHourly)||maxHourly<1||maxHourly>100)throw Error('feedback_store_configuration');
 const parent=path.dirname(filename),real=fs.realpathSync.native(parent);
 if(real.toLowerCase()!==path.resolve(parent).toLowerCase())throw Error('feedback_store_unsafe_path');
 for(const p of [filename,filename+'-wal',filename+'-shm',filename+'-journal']){
  try{const s=fs.lstatSync(p);if(!s.isFile()||s.isSymbolicLink())throw Error('feedback_store_unsafe_path')}catch(e){if(e.code!=='ENOENT')throw e}
 }
 const db=new DatabaseSync(filename);
 try{db.exec("PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF; CREATE TABLE IF NOT EXISTS groups(id TEXT PRIMARY KEY,kind TEXT NOT NULL,tool TEXT NOT NULL,code TEXT NOT NULL,title TEXT NOT NULL,state TEXT NOT NULL,created INTEGER NOT NULL,updated INTEGER NOT NULL,occurrences INTEGER NOT NULL,latest_severity TEXT NOT NULL) STRICT; CREATE TABLE IF NOT EXISTS reports(request_key TEXT PRIMARY KEY,group_id TEXT NOT NULL REFERENCES groups(id),body_hash TEXT NOT NULL,created INTEGER NOT NULL,body TEXT NOT NULL) STRICT; CREATE INDEX IF NOT EXISTS reports_created ON reports(created); CREATE INDEX IF NOT EXISTS reports_group ON reports(group_id,created);")}catch(e){db.close();throw e}
 let triage;try{triage=require('./feedback-triage.cjs').createTriage(db,{timestamp,sanitize:str,release,maxReports,maxHourly})}catch(e){db.close();throw e}
 const count=db.prepare('SELECT count(*) n FROM reports'),recent=db.prepare('SELECT count(*) n FROM reports WHERE created>=?'),prior=db.prepare('SELECT group_id,body_hash FROM reports WHERE request_key=?');
 const find=db.prepare('SELECT * FROM groups WHERE id=?');
 const insertGroup=db.prepare("INSERT INTO groups VALUES(?,?,?,?,?,'open',?,?,1,?)");
 const updateGroup=db.prepare("UPDATE groups SET occurrences=occurrences+1,updated=?,latest_severity=?,state=CASE WHEN state='resolved' THEN 'open' ELSE state END WHERE id=?");
 const insertReport=db.prepare('INSERT INTO reports VALUES(?,?,?,?,?)');
 const listAll=db.prepare('SELECT * FROM groups ORDER BY updated DESC,id LIMIT ?');
 const listState=db.prepare('SELECT * FROM groups WHERE state=? ORDER BY updated DESC,id LIMIT ?');
 const detail=db.prepare('SELECT body,created,request_key FROM reports WHERE group_id=? ORDER BY created DESC,request_key LIMIT ?');
 const updateState=db.prepare('UPDATE groups SET state=?,updated=? WHERE id=?');
 function timestamp(){const t=now();if(!Number.isSafeInteger(t)||t<0)throw Error('feedback_clock_unverified');return t}
 function submit(args,{source='AGENT_REPORTED_UNATTESTED'}={}){
  if(!['AGENT_REPORTED_UNATTESTED','RUNTIME_RECEIPT'].includes(source))invalid();
  const r=normalize(args),id=fingerprint(r),body=JSON.stringify({...r,source}),hash=sha(body),t=timestamp();
  db.exec('BEGIN IMMEDIATE');
  try{
   const p=prior.get(r.requestKey);
   if(p){if(p.body_hash!==hash)throw Error('feedback_request_conflict');db.exec('COMMIT');return {status:'ALREADY_RECORDED',id:p.group_id}}
   if(count.get().n>=maxReports)throw Error('feedback_store_full');
   if(recent.get(Math.max(0,t-3600000)).n>=maxHourly)throw Error('feedback_rate_limited');
   // Reserve most of the hourly intake for agent reports, even under a failure storm.
   if(source==='RUNTIME_RECEIPT'&&db.prepare("SELECT count(*) n FROM reports WHERE created>=? AND json_extract(body,'$.source')='RUNTIME_RECEIPT'").get(Math.max(0,t-3600000)).n>=Math.max(1,Math.floor(maxHourly/5)))throw Error('feedback_rate_limited');
   if(find.get(id))updateGroup.run(t,r.severity,id);else insertGroup.run(id,r.kind,r.tool,r.code,r.title,t,t,r.severity);
   insertReport.run(r.requestKey,id,hash,t,body);triage.recordProvenance(r.requestKey);db.exec('COMMIT');
   return {status:'RECORDED',id};
  }catch(e){db.exec('ROLLBACK');throw e}
 }
 // Only expose these review functions through a separately authorized local
 // owner/developer route. A gateway-scoped grant is not individual identity.
 function list({state='open',limit=20}={}){
  if(!Number.isInteger(limit)||limit<1||limit>50||!['all',...STATES].includes(state))invalid();
  return {status:'OK',groups:(state==='all'?listAll.all(5000):listState.all(state,5000)).map(triage.decorate).sort((a,b)=>Number(a.done)-Number(b.done)||a.priority.localeCompare(b.priority)||b.updated-a.updated||a.id.localeCompare(b.id)).slice(0,limit),untrustedReporterText:true};
 }
 function get({id,limit=5}={}){
  if(!hex(id,64)||!Number.isInteger(limit)||limit<1||limit>10)invalid();
  const g=find.get(id);if(!g)return {status:'NOT_FOUND'};
  return {status:'OK',group:triage.detail(g,limit),reports:detail.all(id,limit).map(x=>{const {requestKey,...r}=JSON.parse(x.body);return {...r,created:x.created,release:triage.reportRelease(x.request_key)}}),untrustedReporterText:true};
 }
 function setState({id,state}={}){
  if(!hex(id,64)||!STATES.includes(state))invalid();
  return {status:updateState.run(state,timestamp(),id).changes===1?'UPDATED':'NOT_FOUND'};
 }
 function summary(){
  return {status:'OK',reports:count.get().n,byState:db.prepare('SELECT state,count(*) AS issues,sum(occurrences) AS reports FROM groups GROUP BY state ORDER BY state').all(),byKind:db.prepare('SELECT kind,count(*) AS issues,sum(occurrences) AS reports FROM groups GROUP BY kind ORDER BY kind').all(),capacity:maxReports,hourlyLimit:maxHourly,triage:triage.overview(listAll.all(5000).map(triage.decorate)),runtimeRelease:triage.runtimeRelease};
 }
 return Object.freeze({submit,list,get,setState,summary,note:triage.note,review:triage.review,validateEvent:triage.validateEvent,close:()=>db.close()});
}
module.exports={openFeedbackStore,normalize,fingerprint};
