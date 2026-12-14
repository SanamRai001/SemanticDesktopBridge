'use strict';
// Standalone optional Maple MCP adapter for sharing an existing local audio context.
// Generates no transcription itself. Trusted host binds ONE configured export root.
// No filesystem path supplied by GPT; user must approve the exact disclosure.
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {validDirectory,within}=require('./media-review.cjs');
const SCHEMA='maple.media.audio-share/0.1';
const TOOL='maple_media_audio_context';
const PROJECT=/^review-[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const AUDIO=/^audio-[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const SHA=(b)=>createHash('sha256').update(b).digest('hex');
const MAX_BYTES=128*1024;
const tool=Object.freeze({name:TOOL,description:'Share already-generated timecoded local audio context (speech transcript and audio measurements) with this AI client after fresh local Yes/No approval. Source recordings are never uploaded.',inputSchema:{type:'object',additionalProperties:false,required:['projectId','audioId'],properties:{projectId:{type:'string',pattern:PROJECT.source},audioId:{type:'string',pattern:AUDIO.source}}}});
function block(reason){return {isError:true,content:[{type:'text',text:JSON.stringify({schema:SCHEMA,status:'BLOCKED',reason,shared:false})}]};}
function verifiedContent(root,projectId,audioId){
 const dir=path.join(root,audioId);
 if(!within(root,dir)||validDirectory(dir).toLowerCase()!==dir.toLowerCase())throw Error('unsafe');
 const file=path.join(dir,'audio-context.json');
 const stat=fs.lstatSync(file);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.size<=0||stat.size>MAX_BYTES||
    fs.realpathSync.native(file).toLowerCase()!==path.resolve(file).toLowerCase())throw Error('unsafe');
 const bytes=fs.readFileSync(file);
 if(bytes.length>MAX_BYTES)throw Error('unsafe');
 const ctx=JSON.parse(bytes.toString('utf8'));
 if(!ctx||ctx.schema!=='maple.media.audio-context/0.1'||ctx.status!=='VERIFIED_LOCAL'||
   ctx.projectId!==projectId||ctx.uploaded!==false||ctx.sharing!=='NOT_AUTHORIZED'||
   !Array.isArray(ctx.clips)||ctx.clips.length<1||ctx.clips.length>3)throw Error('invalid_context');
 for(const clip of ctx.clips){
  if(!/^clip_\d{3}$/.test(clip.clipId)||!Number.isFinite(clip.durationSeconds)||
    !clip.transcript||!Array.isArray(clip.transcript.segments)||clip.transcript.segments.length>3000||
    !['NOT_RUN','TRANSCRIBED','NO_AUDIO'].includes(clip.transcript.status))throw Error('invalid_context');
  for(const s of clip.transcript.segments){
   if(typeof s.text!=='string'||s.text.length>1600||!Number.isFinite(s.startSeconds)||
     !Number.isFinite(s.endSeconds)||s.startSeconds<0||s.endSeconds<s.startSeconds||
     s.endSeconds>clip.durationSeconds+0.15)throw Error('invalid_context');
  }
 }
 const clips=ctx.clips.map(clip=>{
  // Do not return arbitrary properties from a locally written JSON record.
  // Validate and copy only the known, privacy-reviewed fields.
  if(!['ANALYZED','NO_AUDIO'].includes(clip.status) ||
      clip.durationSeconds<=0 || clip.durationSeconds>86400 ||
      !['NO_AUDIO','NOT_RUN','TRANSCRIBED'].includes(clip.transcript.status))throw Error('invalid_context');
  const transcript={status:clip.transcript.status,
    segments:clip.transcript.segments.map(segment=>({
      startSeconds:segment.startSeconds,endSeconds:segment.endSeconds,text:segment.text
    }))};
  if(clip.transcript.status==='TRANSCRIBED'){
    if(clip.transcript.engine!=='whisper.cpp' && clip.transcript.engine!==undefined)throw Error('invalid_context');
    if(clip.transcript.engine==='whisper.cpp')transcript.engine='whisper.cpp';
    if(clip.transcript.language!==undefined && clip.transcript.language!==null){
      if(typeof clip.transcript.language!=='string'|| !/^[a-z]{2,3}$/.test(clip.transcript.language))throw Error('invalid_context');
      transcript.language=clip.transcript.language;
    }
  }
  let audio=null;
  if(clip.audio!==null&&clip.audio!==undefined){
    if(!Array.isArray(clip.audio.silenceIntervals)||clip.audio.silenceIntervals.length>512)throw Error('invalid_context');
    const intervals=clip.audio.silenceIntervals.map(interval=>{
      if(!Number.isFinite(interval.startSeconds)||!Number.isFinite(interval.endSeconds)||
         interval.startSeconds<0||interval.endSeconds<interval.startSeconds||
         interval.endSeconds>Math.min(clip.durationSeconds,120)+0.15)throw Error('invalid_context');
      return {startSeconds:interval.startSeconds,endSeconds:interval.endSeconds};
    });
    for(const k of ['meanDbfs','peakDbfs']){
      if(clip.audio[k]!==null&&clip.audio[k]!==undefined&&!Number.isFinite(clip.audio[k]))throw Error('invalid_context');
    }
    audio={silenceIntervals:intervals,
      meanDbfs:clip.audio.meanDbfs??null,
      peakDbfs:clip.audio.peakDbfs??null,
      peakNearCeiling:clip.audio.peakNearCeiling===true};
  }
  const projected={clipId:clip.clipId,status:clip.status,durationSeconds:clip.durationSeconds,
    transcript,audio};
  if(Number.isFinite(clip.analyzedSeconds))projected.analyzedSeconds=clip.analyzedSeconds;
  if(typeof clip.truncated==='boolean')projected.truncated=clip.truncated;
  return projected;
 });
 return {hash:SHA(bytes),clips};
}
function makeAudioContextBridge({outputRoot,approveShare}={}){
 let busy=false;
 async function call(name,args){
  if(name!==TOOL)return block('unknown_tool');
  if(!args||typeof args!=='object'||Array.isArray(args)||
     Object.keys(args).sort().join(',')!=='audioId,projectId'||
     typeof args.projectId!=='string'||!PROJECT.test(args.projectId)||
     typeof args.audioId!=='string'||!AUDIO.test(args.audioId))return block('invalid_request');
  if(busy)return block('audio_share_busy');
  busy=true;
  try{
   let root,before;
   try{root=validDirectory(outputRoot);before=verifiedContent(root,args.projectId,args.audioId);}
   catch{return block('audio_context_unavailable');}
   if(typeof approveShare!=='function')return block('local_approval_unavailable');
   const prompt=`Maple audio privacy approval\nShare a timecoded transcript and audio measurements with this GPT session?\nProject: ${args.projectId}\nAudio output: ${args.audioId}\nClips: ${before.clips.length}\nSHA-256: ${before.hash}\n\nSpoken words may contain private information. No original audio/video files or source paths are shared. YES = share this context once; NO = deny.`;
   let approval;
   try{approval=await approveShare(prompt);}catch{return block('local_approval_unavailable');}
   if(approval?.status==='DENIED')return block('owner_declined');
   if(approval?.status!=='APPROVED')return block('local_approval_unavailable');
   let after;
   try{after=verifiedContent(root,args.projectId,args.audioId);}catch{return block('audio_context_changed_since_approval');}
   if(after.hash!==before.hash)return block('audio_context_changed_since_approval');
   // Transmit an allowlisted data projection; never raw manifests, local paths or WAV files.
   const result={schema:SCHEMA,status:'SHARED_CONTEXT',projectId:args.projectId,audioId:args.audioId,
     clips:after.clips,sourcePathsShared:false,rawAudioShared:false,rawVideoShared:false};
   return {isError:false,content:[{type:'text',text:JSON.stringify(result)}]};
  }finally{busy=false;}
 }
 return Object.freeze({tools:[tool],call});
}
module.exports={makeAudioContextBridge,TOOL};
