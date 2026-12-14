'use strict';
// Offline review-pack prototype. NOT a connected Maple tool or host security boundary.
// Maple's independently approved folder identities must be supplied by a trusted adapter.
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {randomUUID} = require('node:crypto');

const FORMATS = new Set(['.mp4','.mov','.mkv','.webm','.m4v']);
const MAX_CLIPS=30, MAX_SOURCE_BYTES=8*1024*1024*1024;
const MAX_THUMB_BYTES=2*1024*1024;
const PROBE_TIMEOUT_MS=8000, FRAME_TIMEOUT_MS=15000;
const SCHEMA='maple.media.review/0.1';
const SAFE_ERRORS=new Set([
  'absolute_directory_required','unsafe_directory','directory_not_canonical',
  'source_output_roots_overlap','explicit_executable_required','unsafe_executable',
  'folder_entry_limit_exceeded','media_count_out_of_range','unsafe_media_entry',
  'unsafe_media_file','media_escapes_approved_root','source_changed_during_review',
  'media_tool_timed_out','media_tool_failed','invalid_probe_response',
  'unsupported_media_properties','invalid_frame_output','unsafe_frame_name'
]);
function result(status,reason,extra={}){return {schema:SCHEMA,status,reason,...extra};}
function validDirectory(dir){
  if(typeof dir!=='string'||!path.isAbsolute(dir))throw Error('absolute_directory_required');
  const s=fs.lstatSync(dir);
  if(!s.isDirectory()||s.isSymbolicLink())throw Error('unsafe_directory');
  const canonical=fs.realpathSync.native(dir);
  if(canonical.toLowerCase()!==path.resolve(dir).toLowerCase())throw Error('directory_not_canonical');
  return canonical;
}
function within(parent,item){
  const relative=path.relative(parent,item);
  return relative===''||(!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative));
}
function trustedExecutable(file){
  if(typeof file!=='string'||!path.isAbsolute(file))throw Error('explicit_executable_required');
  const stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.isSymbolicLink())throw Error('unsafe_executable');
  return fs.realpathSync.native(file);
}
function run(executable,args,timeoutMs,maxBuffer){
  const proc=spawnSync(executable,args,{
    encoding:'utf8',shell:false,windowsHide:true,
    timeout:timeoutMs,maxBuffer,stdio:['ignore','pipe','pipe']
  });
  if(proc.error||proc.signal||proc.status!==0){
    throw Error(proc.error?.code==='ETIMEDOUT'?'media_tool_timed_out':'media_tool_failed');
  }
  return proc.stdout;
}
function inspectMedia(file,ffprobe){
  const raw=run(ffprobe,[
    '-v','error','-show_entries',
    'format=duration:stream=codec_type,codec_name,width,height,avg_frame_rate,channels',
    '-of','json',file
  ],PROBE_TIMEOUT_MS,256*1024);
  let parsed;
  try{parsed=JSON.parse(raw);}catch{throw Error('invalid_probe_response');}
  const video=parsed?.streams?.find(s=>s?.codec_type==='video');
  const duration=Number(parsed?.format?.duration);
  if(!video||!Number.isFinite(duration)||duration<=0||duration>8*3600||
     !Number.isInteger(video.width)||video.width<1||video.width>16384||
     !Number.isInteger(video.height)||video.height<1||video.height>16384)
    throw Error('unsupported_media_properties');
  const [n,d]=String(video.avg_frame_rate||'0/0').split('/').map(Number);
  const fps=Number.isFinite(n/d)&&n/d>0?Math.round(n/d*1000)/1000:null;
  return {
    durationSeconds:Math.round(duration*1000)/1000,
    width:video.width,height:video.height,
    fps,videoCodec:String(video.codec_name||'unknown').slice(0,32),
    hasAudio:parsed.streams.some(s=>s?.codec_type==='audio')
  };
}
function findClips(sourceRoot){
  const items=fs.readdirSync(sourceRoot,{withFileTypes:true});
  if(items.length>500)throw Error('folder_entry_limit_exceeded');
  const media=items.filter(i=>FORMATS.has(path.extname(i.name).toLowerCase()))
    .sort((a,b)=>a.name.localeCompare(b.name,'en'));
  if(media.length<1||media.length>MAX_CLIPS)throw Error('media_count_out_of_range');
  return media.map(i=>{
    if(!i.isFile()||i.isSymbolicLink())throw Error('unsafe_media_entry');
    const file=path.join(sourceRoot,i.name);
    const s=fs.lstatSync(file);
    if(!s.isFile()||s.isSymbolicLink()||s.size<1||s.size>MAX_SOURCE_BYTES)
      throw Error('unsafe_media_file');
    if(!within(sourceRoot,fs.realpathSync.native(file)))throw Error('media_escapes_approved_root');
    return Object.freeze({file,size:s.size,mtimeMs:s.mtimeMs});
  });
}
function frameAt(duration,fraction){
  // Avoid end-of-stream decode failures on short clips.
  return Math.max(0,Math.min(duration-0.1,duration*fraction));
}
function makeFrame({ffmpeg,file,output,seconds}){
  run(ffmpeg,[
    '-hide_banner','-loglevel','error','-nostdin','-n',
    '-i',file,'-ss',seconds.toFixed(3),'-frames:v','1',
    '-vf','scale=320:-2:flags=lanczos','-q:v','4',
    '-map_metadata','-1','-map_chapters','-1',
    '-an','-sn','-dn',output
  ],FRAME_TIMEOUT_MS,128*1024);
  const stat=fs.lstatSync(output);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size===0||stat.size>MAX_THUMB_BYTES)
    throw Error('invalid_frame_output');
}
function validFilename(name){return /^[a-zA-Z0-9_.-]{1,100}$/.test(name);}
function buildReviewPack({sourceRoot,outputRoot,ffprobePath,ffmpegPath}={}){
  let outputDir=null;
  try{
    const source=validDirectory(sourceRoot),target=validDirectory(outputRoot);
    if(within(source,target)||within(target,source))throw Error('source_output_roots_overlap');
    const ffprobe=trustedExecutable(ffprobePath),ffmpeg=trustedExecutable(ffmpegPath);
    const files=findClips(source);
    // New, unique output directory; do not overwrite earlier outputs or media.
    const folder='review-'+randomUUID();
    outputDir=path.join(target,folder);
    fs.mkdirSync(outputDir,{recursive:false,mode:0o700});
    const publicClips=[],localSources=[];
    for(let idx=0;idx<files.length;idx++){
      const entry=files[idx],id='clip_'+String(idx+1).padStart(3,'0');
      const before=fs.lstatSync(entry.file);
      if(!before.isFile()||before.isSymbolicLink()||before.size!==entry.size||
         before.mtimeMs!==entry.mtimeMs)throw Error('source_changed_during_review');
      const props=inspectMedia(entry.file,ffprobe);
      const images=[];
      for(const [n,fraction] of [0.12,0.5,0.88].entries()){
        const second=frameAt(props.durationSeconds,fraction);
        const name=`${id}_frame_${n+1}.jpg`;
        if(!validFilename(name))throw Error('unsafe_frame_name');
        makeFrame({ffmpeg,file:entry.file,output:path.join(outputDir,name),seconds:second});
        images.push({file:name,atSeconds:Math.round(second*1000)/1000});
      }
      publicClips.push({id,metadata:props,frames:images});
      const after=fs.lstatSync(entry.file);
      if(!after.isFile()||after.isSymbolicLink()||after.size!==entry.size||
         after.mtimeMs!==entry.mtimeMs)throw Error('source_changed_during_review');
      localSources.push({id,absolutePath:entry.file,sizeBytes:entry.size,mtimeMs:entry.mtimeMs});
    }
    const review={schema:SCHEMA,version:1,sourceCount:files.length,frameWidth:320,
      delivery:'LOCAL_ONLY_UNTIL_OWNER_APPROVES_SHARING',clips:publicClips};
    // Public manifest intentionally excludes filenames and absolute source paths.
    fs.writeFileSync(path.join(outputDir,'review.json'),JSON.stringify(review,null,2)+'\n',{flag:'wx',mode:0o600});
    fs.writeFileSync(path.join(outputDir,'local-sources.json'),
      JSON.stringify({schema:SCHEMA,private:true,sources:localSources},null,2)+'\n',
      {flag:'wx',mode:0o600});
    const cells=publicClips.flatMap(c=>c.frames.map(f=>
      `<figure><img src="${f.file}" width="320" alt="${c.id} at ${f.atSeconds}s"><figcaption>${c.id} · ${f.atSeconds}s</figcaption></figure>`));
    const html='<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Maple media review</title><style>body{font:15px system-ui;margin:2rem;background:#181818;color:#eee}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:1rem}figure{margin:0}img{width:100%;height:auto}figcaption{padding:.45rem 0}</style></head><body><h1>Maple media review</h1><p>Local preview only — no media uploaded.</p><main>'+cells.join('')+'</main></body></html>';
    fs.writeFileSync(path.join(outputDir,'index.html'),html,{flag:'wx',mode:0o600});
    return result('VERIFIED',null,{outputDir,clipsInspected:files.length,framesCreated:cells.length,
      sourceFilesModified:false,uploaded:false});
  }catch(e){
    // Never delete an uncertain or partially written output. Return its location for inspection.
    return result('FAILED',SAFE_ERRORS.has(e?.message)?e.message:'media_review_unavailable',{
      partialOutputDir:outputDir,sourceFilesModified:false,uploaded:false,
      retryDisposition:'INSPECT_BEFORE_RETRY'
    });
  }
}
module.exports={buildReviewPack,inspectMedia,findClips,within,frameAt,validDirectory,trustedExecutable,run,result,SCHEMA};
