'use strict';
// Maple Media visual-review adapter (source candidate). No live Maple registration.
// The trusted host supplies a pre-authorized managed review-root and an existing
// LOCAL Windows owner approval broker. Model input never selects a filesystem path.
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {validDirectory,within}=require('./media-review.cjs');

const SCHEMA='maple.media.bridge/0.1';
const MAX_MANIFEST=256*1024;
const MAX_FRAME=750*1024;
const MAX_BATCH=6;
const MAX_FRAME_TOTAL=2*1024*1024;
const PROJECT=/^review-[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const CLIP=/^clip_\d{3}$/;
const SHA=/^[a-f0-9]{64}$/;
const TOOL_LIST='maple_media_review_catalog';
const TOOL_FRAMES='maple_media_review_frames';
const PNG=Buffer.from('89504e470d0a1a0a','hex');
const JPEG=Buffer.from('ffd8ff','hex');
const tools=Object.freeze([
  Object.freeze({name:TOOL_LIST,
    description:'Read a bounded privacy-filtered catalog of an already created local Maple review pack. Fresh Windows approval is required before metadata is returned to ChatGPT. No raw source paths or filenames.',
    inputSchema:{type:'object',additionalProperties:false,required:['projectId'],properties:{
      projectId:{type:'string',pattern:PROJECT.source},
    }}}),
  Object.freeze({name:TOOL_FRAMES,
    description:'Return 1-6 exact timestamped JPEG preview frames as MCP ImageContent after ONE fresh Windows approval to share this batch with ChatGPT. Requires catalog-provided SHA-256 pin for each frame. No raw video or original files.',
    inputSchema:{type:'object',additionalProperties:false,required:['projectId','frames'],properties:{
      projectId:{type:'string',pattern:PROJECT.source},
      frames:{type:'array',minItems:1,maxItems:MAX_BATCH,items:{type:'object',additionalProperties:false,
        required:['clipId','frameIndex','sha256'],properties:{
          clipId:{type:'string',pattern:CLIP.source},
          frameIndex:{type:'integer',minimum:1,maximum:3},
          sha256:{type:'string',pattern:SHA.source},
        }
      }}
    }}})
]);
function plain(o,props){return o!==null&&typeof o==='object'&&!Array.isArray(o)&&
 Object.getPrototypeOf(o)===Object.prototype&&Object.keys(o).sort().join(',')===[...props].sort().join(',');}
function blocked(reason){return {isError:true,content:[{type:'text',text:JSON.stringify({schema:SCHEMA,status:'BLOCKED',reason,shared:false})}]};}
function receipt(status,details){return {type:'text',text:JSON.stringify({schema:SCHEMA,status,...details})};}
function h(buf){return createHash('sha256').update(buf).digest('hex');}
function rootOnly(root){
 if(typeof root!=='string'||!path.isAbsolute(root))throw Error('review_root_not_configured');
 return validDirectory(root);
}
function regularFile(file,max){
 const s=fs.lstatSync(file);
 if(!s.isFile()||s.isSymbolicLink()||s.size<=0||s.size>max||
   fs.realpathSync.native(file).toLowerCase()!==path.resolve(file).toLowerCase())
   throw Error('unsafe_review_file');
 return s;
}
function projectDir(root,projectId){
 if(typeof projectId!=='string'||!PROJECT.test(projectId))throw Error('invalid_project_id');
 const dir=path.join(root,projectId);
 if(!within(root,dir)||dir===root)throw Error('invalid_project_id');
 if(validDirectory(dir)!==dir && validDirectory(dir).toLowerCase()!==dir.toLowerCase())throw Error('unsafe_review_project');
 return dir;
}
function inspect(root,id){
 const dir=projectDir(root,id),p=path.join(dir,'review.json');
 regularFile(p,MAX_MANIFEST);
 const raw=fs.readFileSync(p);let parsed;
 try{parsed=JSON.parse(raw.toString('utf8'));}catch{throw Error('invalid_review_manifest');}
 if(!parsed||parsed.schema!=='maple.media.review/0.1'||parsed.version!==1||
   !Number.isInteger(parsed.sourceCount)||parsed.sourceCount<1||parsed.sourceCount>30||
   parsed.frameWidth!==320||!Array.isArray(parsed.clips)||
   parsed.clips.length!==parsed.sourceCount)throw Error('invalid_review_manifest');
 const seen=new Set(),clips=[];
 for(const clip of parsed.clips){
  if(!clip||!CLIP.test(clip.id)||seen.has(clip.id)||!Array.isArray(clip.frames)||clip.frames.length!==3)
   throw Error('invalid_review_manifest');
  seen.add(clip.id);
  const m=clip.metadata;
  if(!m||!Number.isFinite(m.durationSeconds)||m.durationSeconds<=0||
    !Number.isInteger(m.width)||m.width<1||m.width>16384||
    !Number.isInteger(m.height)||m.height<1||m.height>16384||
    !(m.fps===null||(Number.isFinite(m.fps)&&m.fps>0&&m.fps<=240))||
    ![true,false].includes(m.hasAudio))throw Error('invalid_review_manifest');
  const frames=[];
  for(let i=0;i<3;i++){
   const f=clip.frames[i],filename=`${clip.id}_frame_${i+1}.jpg`;
   if(!f||f.file!==filename||!Number.isFinite(f.atSeconds)||f.atSeconds<0||f.atSeconds>m.durationSeconds+.1)
    throw Error('invalid_review_manifest');
   const frameFile=path.join(dir,filename);
   regularFile(frameFile,MAX_FRAME);
   const buff=fs.readFileSync(frameFile);
   if(buff.length<32||buff.length>MAX_FRAME||!buff.subarray(0,3).equals(JPEG)||
     !buff.subarray(-2).equals(Buffer.from('ffd9','hex')))throw Error('invalid_review_frame');
   frames.push({clipId:clip.id,frameIndex:i+1,atSeconds:f.atSeconds,sha256:h(buff),bytes:buff.length});
  }
  clips.push({id:clip.id,metadata:{durationSeconds:m.durationSeconds,width:m.width,height:m.height,fps:m.fps,hasAudio:m.hasAudio},frames});
 }
 return {dir,manifestSha256:h(raw),clips};
}
function validBatch(args){
 if(!plain(args,['projectId','frames'])||!PROJECT.test(args.projectId)||
    !Array.isArray(args.frames)||args.frames.length<1||args.frames.length>MAX_BATCH)return false;
 const ids=new Set();
 for(const x of args.frames){
  if(!plain(x,['clipId','frameIndex','sha256'])||!CLIP.test(x.clipId)||
    !Number.isInteger(x.frameIndex)||x.frameIndex<1||x.frameIndex>3||
    typeof x.sha256!=='string'||!SHA.test(x.sha256)||ids.has(`${x.clipId}-${x.frameIndex}`))return false;
  ids.add(`${x.clipId}-${x.frameIndex}`);
 }
 return true;
}
async function localApproval(approve,prompt){
 if(typeof approve!=='function')return 'UNAVAILABLE';
 try{const r=await approve(prompt);return r?.status==='APPROVED'?'APPROVED':r?.status==='DENIED'?'DENIED':'UNAVAILABLE';}
 catch{return 'UNAVAILABLE';}
}
function makeMediaBridge({reviewRoot,approveShare}={}){
 let active=false;
 async function call(name,args){
  if(name!==TOOL_LIST&&name!==TOOL_FRAMES)return blocked('unknown_media_tool');
  if(active)return blocked('media_share_busy');
  if(name===TOOL_LIST && (!plain(args,['projectId'])||!PROJECT.test(args.projectId)))
    return blocked('invalid_request');
  if(name===TOOL_FRAMES && !validBatch(args))return blocked('invalid_request');
  active=true;
  try{
   let root,project;
   try{root=rootOnly(reviewRoot);project=inspect(root,args.projectId);}
   catch{return blocked('review_unavailable_or_unsafe');}
   const catalog=project.clips;
   if(name===TOOL_LIST){
    const prompt=`Maple media privacy approval\n\nShare only the review metadata (durations, sizes and timestamped image SHA-256 IDs) with ChatGPT?\nProject: ${args.projectId}\nClips: ${catalog.length}\nManifest SHA-256: ${project.manifestSha256}\n\nNo source filenames or video bytes are included. This transmits metadata outside the PC.\nYES = share this catalog once; NO = cancel.`;
    const approval=await localApproval(approveShare,prompt);
    if(approval==='DENIED')return blocked('owner_declined');
    if(approval!=='APPROVED')return blocked('local_approval_unavailable');
    // A project cannot be substituted between permission and disclosure.
    let current;try{current=inspect(root,args.projectId);}catch{return blocked('review_changed_since_approval');}
    if(current.manifestSha256!==project.manifestSha256||JSON.stringify(current.clips)!==JSON.stringify(catalog))
      return blocked('review_changed_since_approval');
    return {isError:false,content:[receipt('SHARED_CATALOG',{
      projectId:args.projectId,clips:catalog,sharedMetadata:true,sharedFrames:0,sourcePathsShared:false})]};
   }
   const selected=[],index=new Map(catalog.flatMap(c=>c.frames.map(f=>[`${f.clipId}-${f.frameIndex}`,f])));
   for(const f of args.frames){
    const entry=index.get(`${f.clipId}-${f.frameIndex}`);
    if(!entry||entry.sha256!==f.sha256)return blocked('unrecognized_or_changed_frame');
    selected.push(entry);
   }
   const size=selected.reduce((s,f)=>s+f.bytes,0);
   if(size>MAX_FRAME_TOTAL)return blocked('frame_batch_too_large');
   const frameNames=selected.map(f=>`${f.clipId} frame ${f.frameIndex} at ${f.atSeconds}s (${f.sha256.slice(0,12)})`).join('\n');
   const prompt=`Maple media privacy approval\n\nShare exactly ${selected.length} preview JPEG frame(s) with ChatGPT?\nProject: ${args.projectId}\n${frameNames}\n\nApproximately ${size} bytes of image content will leave this PC. Photos may include people or confidential client material. NO original videos or source paths are sent.\nYES = share this exact batch once; NO = cancel.`;
   if(prompt.length>3300)return blocked('approval_prompt_too_large');
   const approval=await localApproval(approveShare,prompt);
   if(approval==='DENIED')return blocked('owner_declined');
   if(approval!=='APPROVED')return blocked('local_approval_unavailable');
   // Check every file, source identity and manifest again after the dialog.
   let current;try{current=inspect(root,args.projectId);}catch{return blocked('review_changed_since_approval');}
   if(current.manifestSha256!==project.manifestSha256||
     JSON.stringify(current.clips)!==JSON.stringify(catalog))return blocked('review_changed_since_approval');
   const contents=[];
   for(const f of selected){
    const p=path.join(current.dir,`${f.clipId}_frame_${f.frameIndex}.jpg`);
    // Re-check file identity and exact digest just before returning ImageContent.
    let bytes;try{regularFile(p,MAX_FRAME);bytes=fs.readFileSync(p);}catch{return blocked('review_changed_since_approval');}
    if(bytes.length!==f.bytes||h(bytes)!==f.sha256)return blocked('review_changed_since_approval');
    contents.push({type:'image',mimeType:'image/jpeg',data:bytes.toString('base64')});
   }
   return {isError:false,content:[receipt('SHARED_FRAMES',{
     projectId:args.projectId,frames: selected.map(f=>({clipId:f.clipId,frameIndex:f.frameIndex,atSeconds:f.atSeconds,sha256:f.sha256})),
     sharedMetadata:true,sharedFrames:contents.length,sourcePathsShared:false}),...contents]};
  }finally{active=false;}
 }
 return Object.freeze({tools,call});
}
module.exports={makeMediaBridge,tools,TOOL_LIST,TOOL_FRAMES,SCHEMA};
