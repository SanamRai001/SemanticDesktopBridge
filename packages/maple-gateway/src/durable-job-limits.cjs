'use strict';
// Owner-local policy, never read from an MCP request. Older job records remain readable.
const LEGACY_MAX_JOB_MS=1800000;
const LEGACY_LOG_BYTES=65536;
const MAX_TIMER_MS=2147483647; // Node setTimeout's largest reliable delay.
const MAX_LOG_BYTES=2147483647; // Bounded per-stream storage and page offset.
const DEFAULT_MAX_JOB_MS=24*60*60*1000;
const DEFAULT_LOG_BYTES=32*1024*1024;
function limit(env,key,fallback,min,max){
  const raw=env[key];
  if(raw===undefined||raw==='')return fallback;
  if(typeof raw!=='string'||!/^[0-9]+$/.test(raw))throw Error('invalid_local_job_setting:'+key);
  const n=Number(raw);
  if(!Number.isSafeInteger(n)||n<min||n>max)throw Error('invalid_local_job_setting:'+key);
  return n;
}
function readLocalLimits(env=process.env){
  return Object.freeze({
    maxJobMs:limit(env,'MAPLE_JOB_MAX_MS',DEFAULT_MAX_JOB_MS,1000,MAX_TIMER_MS),
    logBytes:limit(env,'MAPLE_JOB_LOG_BYTES',DEFAULT_LOG_BYTES,LEGACY_LOG_BYTES,MAX_LOG_BYTES)
  });
}
function recordLogLimit(record){
  return record.logLimit===undefined?LEGACY_LOG_BYTES:record.logLimit;
}
module.exports={LEGACY_MAX_JOB_MS,LEGACY_LOG_BYTES,MAX_TIMER_MS,MAX_LOG_BYTES,DEFAULT_MAX_JOB_MS,DEFAULT_LOG_BYTES,readLocalLimits,recordLogLimit};
