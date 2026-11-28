'use strict';
// Additive SQLite metadata: existing groups and reports remain rollback-compatible.
// A reviewed verification is an owner-approved assertion, not an automated proof.
const {createHash}=require('node:crypto');
const PRIORITIES=['P0','P1','P2','P3'],STAGES=['reported','reproduced','implemented','tested','live_verified'];
const hex=(v,n)=>typeof v==='string'&&v.length===n&&/^[a-f0-9]+$/.test(v);
const releaseId=v=>typeof v==='string'&&/^w1-[a-z0-9-]{1,100}$/.test(v)?v:'unknown';
const sha=s=>createHash('sha256').update(s).digest('hex');
function createTriage(db,{timestamp,sanitize,release,maxReports,maxHourly}){
 const runtimeRelease=releaseId(release);
 db.exec("CREATE TABLE IF NOT EXISTS feedback_provenance(request_key TEXT PRIMARY KEY REFERENCES reports(request_key),release TEXT NOT NULL) STRICT; CREATE TABLE IF NOT EXISTS feedback_events(request_key TEXT PRIMARY KEY,group_id TEXT NOT NULL REFERENCES groups(id),kind TEXT NOT NULL,body_hash TEXT NOT NULL,created INTEGER NOT NULL,body TEXT NOT NULL) STRICT; CREATE INDEX IF NOT EXISTS feedback_events_group ON feedback_events(group_id,created); CREATE INDEX IF NOT EXISTS feedback_events_created ON feedback_events(created); CREATE TABLE IF NOT EXISTS feedback_review_current(group_id TEXT PRIMARY KEY REFERENCES groups(id),request_key TEXT NOT NULL REFERENCES feedback_events(request_key)) STRICT;");
 const find=db.prepare('SELECT * FROM groups WHERE id=?'), provenance=db.prepare('INSERT INTO feedback_provenance VALUES(?,?)');
 const pfind=db.prepare('SELECT release FROM feedback_provenance WHERE request_key=?');
 const severity=db.prepare("SELECT max(CASE json_extract(body,'$.severity') WHEN 'critical' THEN 3 WHEN 'high' THEN 2 WHEN 'medium' THEN 1 ELSE 0 END) AS peak FROM reports WHERE group_id=?");
 const current=db.prepare('SELECT e.body,e.created FROM feedback_review_current c JOIN feedback_events e ON e.request_key=c.request_key WHERE c.group_id=?');
 const notes=db.prepare("SELECT kind,body,created FROM feedback_events WHERE group_id=? ORDER BY created DESC,request_key LIMIT ?");
 const ncount=db.prepare('SELECT count(*) n FROM feedback_events WHERE group_id=?');
 const releases=db.prepare("SELECT coalesce(p.release,'unknown') AS release,count(*) AS reports FROM reports r LEFT JOIN feedback_provenance p ON p.request_key=r.request_key WHERE r.group_id=? GROUP BY coalesce(p.release,'unknown') ORDER BY release LIMIT 20");
 const setState=db.prepare('UPDATE groups SET state=?,updated=? WHERE id=?');
 const eventPrior=db.prepare('SELECT body_hash,group_id FROM feedback_events WHERE request_key=?');
 const eventCount=db.prepare('SELECT count(*) n FROM feedback_events');
 const recent=db.prepare('SELECT count(*) n FROM feedback_events WHERE created>=?');
 const insert=db.prepare('INSERT INTO feedback_events VALUES(?,?,?,?,?,?)');
 const mark=db.prepare('INSERT INTO feedback_review_current VALUES(?,?) ON CONFLICT(group_id) DO UPDATE SET request_key=excluded.request_key');
 function decorate(g){
  const row=current.get(g.id),review=row?JSON.parse(row.body):null;
  const peak=['low','medium','high','critical'][severity.get(g.id).peak??0];
  const suggestedPriority=g.kind==='positive'?'P3':({critical:'P0',high:'P1',medium:'P2',low:'P3'})[peak];
  const expectedState=review?.stage==='live_verified'?'resolved':review?.stage==='reported'?'open':'investigating';
  const stale=!!review&&(review.expectedOccurrences!==g.occurrences||g.state!==expectedState);
  const stage=review&&!stale?review.stage:'reported';
  const done=g.state==='resolved'&&stage==='live_verified'&&review?.verifiedRelease!=='unknown';
  return {...g,peak_reported_severity:peak,suggestedPriority,reviewedPriority:review&&!stale?review.priority:null,priority:review&&!stale?review.priority:suggestedPriority,priorityBasis:review&&!stale?'OWNER_APPROVED_REVIEW':'REPORTED_SEVERITY',fixStage:stage,done,reviewStale:stale,verifiedRelease:done?review.verifiedRelease:null,reviewEvidence:review&&!stale?review.note:null,verificationBasis:done?'OWNER_APPROVED_REVIEW_ASSERTION':null,investigationEvents:ncount.get(g.id).n,reportedReleases:releases.all(g.id)};
 }
 function validateEvent(a,kind){
  if(!a||!hex(a.id,64)||!hex(a.requestKey,32))throw Error('invalid_feedback');
  const note=sanitize(a.note,400,true);
  if(kind==='review'){
   if(!PRIORITIES.includes(a.priority)||!STAGES.includes(a.stage)||!Number.isSafeInteger(a.expectedOccurrences)||a.expectedOccurrences<1||a.expectedOccurrences>5000)throw Error('invalid_feedback');
   if(a.stage==='live_verified'&&runtimeRelease==='unknown')throw Error('feedback_release_unverified');
   return {id:a.id,requestKey:a.requestKey,note,priority:a.priority,stage:a.stage,expectedOccurrences:a.expectedOccurrences};
  }
  return {id:a.id,requestKey:a.requestKey,note};
 }
 function addEvent(a,kind){
  const normalized=validateEvent(a,kind),{requestKey,...core}=normalized,t=timestamp(),h=sha(JSON.stringify({kind,...core}));
  db.exec('BEGIN IMMEDIATE');
  try{
   const old=eventPrior.get(requestKey);
   if(old){if(old.body_hash!==h)throw Error('feedback_request_conflict');db.exec('COMMIT');return {status:'ALREADY_RECORDED',id:old.group_id}}
   const g=find.get(core.id);if(!g){db.exec('COMMIT');return {status:'NOT_FOUND'}}
   if(kind==='review'&&g.occurrences!==core.expectedOccurrences)throw Error('feedback_review_stale');
   if(eventCount.get().n>=maxReports)throw Error('feedback_events_full');
   if(recent.get(Math.max(0,t-3600000)).n>=maxHourly)throw Error('feedback_rate_limited');
   const body={...core,release:runtimeRelease,...(kind==='review'?{verifiedRelease:core.stage==='live_verified'?runtimeRelease:null,source:'OWNER_APPROVED_REVIEW_ASSERTION'}:{source:'AGENT_NOTE_UNATTESTED'})};
   insert.run(requestKey,g.id,kind,h,t,JSON.stringify(body));
   if(kind==='review'){mark.run(g.id,requestKey);setState.run(core.stage==='live_verified'?'resolved':core.stage==='reported'?'open':'investigating',t,g.id)}
   db.exec('COMMIT');
   return {status:'RECORDED',id:g.id,eventKind:kind,release:runtimeRelease};
  }catch(e){db.exec('ROLLBACK');throw e}
 }
 function detail(g,limit){return {...decorate(g),events:notes.all(g.id,limit).map(x=>({kind:x.kind,...JSON.parse(x.body),created:x.created}))}}
 function overview(groups){
  const byPriority={},byStage={};let done=0,dismissed=0,legacyResolvedUnverified=0;
  for(const g of groups){if(g.done){done++;continue}if(g.state==='dismissed'){dismissed++;continue}if(g.state==='resolved')legacyResolvedUnverified++;byPriority[g.priority]=(byPriority[g.priority]??0)+1;byStage[g.fixStage]=(byStage[g.fixStage]??0)+1}
  return {issues:groups.length,done,dismissed,unresolved:groups.length-done-dismissed,legacyResolvedUnverified,byPriority,byStage,investigationEvents:eventCount.get().n};
 }
 return Object.freeze({runtimeRelease,recordProvenance:key=>provenance.run(key,runtimeRelease),reportRelease:key=>pfind.get(key)?.release??'unknown',decorate,detail,overview,validateEvent,note:a=>addEvent(a,'note'),review:a=>addEvent(a,'review')});
}
module.exports={createTriage,PRIORITIES,STAGES};
