'use strict';
// Scoped API rules. Exact paths or single UUID/positive integer segments only.
// No caller regex, glob, prefix, arbitrary string parameter, or query wildcard.
const METHODS=new Set(['GET','HEAD','POST','PUT','PATCH','DELETE']);
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype;
const exact=(x,keys)=>plain(x)&&Object.keys(x).sort().join(',')===[...keys].sort().join(',');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const INT=/^[1-9][0-9]{0,17}$/;
function compileRules(rules,origin){
 if(!Array.isArray(rules)||rules.length>16)throw Error('invalid_api_rules');
 const seen=new Set();
 return rules.map(r=>{
  if(!exact(r,['method','path'])||!METHODS.has(r.method)||typeof r.path!=='string'||r.path.length>240||!r.path.startsWith('/')||r.path.includes('//')||r.path.endsWith('/'))throw Error('invalid_api_rule');
  const segments=r.path.slice(1).split('/');
  if(segments.length>12||!segments.every(s=>s==='{uuid}'||s==='{int}'||/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,79}$/.test(s)))throw Error('invalid_api_rule_segment');
  const id=r.method+' '+r.path;if(seen.has(id))throw Error('duplicate_api_rule');seen.add(id);
  return {method:r.method,segments,origin};
 });
}
function matchRule(rules,method,url){
 if(!METHODS.has(method)||!rules?.length)return false;
 const u=new URL(url);
 if(u.search||u.hash||u.username||u.password||u.pathname.includes('%'))return false;
 const parts=u.pathname.slice(1).split('/');
 return rules.some(r=>r.origin===u.origin&&r.method===method&&r.segments.length===parts.length&&r.segments.every((s,i)=>s==='{uuid}'?UUID.test(parts[i]):s==='{int}'?INT.test(parts[i]):s===parts[i]));
}
function apiAllows(api,method,url){
 return (['GET','HEAD'].includes(method)&&api.reads.has(url))||(method==='POST'&&api.writes.has(url))||matchRule(api.rules,method,url);
}
module.exports={compileRules,matchRule,apiAllows};
