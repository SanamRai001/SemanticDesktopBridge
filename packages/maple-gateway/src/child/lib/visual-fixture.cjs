'use strict';
// Read-only synthetic screenshot only. No user URLs, desktop/window selectors or files.
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'../../..');
const repoRoot=path.resolve(__dirname,'../../../../..');
const script=path.join(repoRoot,'scripts','maple-owned-visual-fixture.cjs');
const MAX_BYTES=90000;
const PNG_HEADER=Buffer.from('89504e470d0a1a0a','hex');
function blocked(reason){
 return {content:[{type:'text',text:JSON.stringify({
  schema:'maple.visual-tool/0.1',status:'BLOCKED',reason,execution:'NONE',
  hostEnforced:false,realWindow:false
 })}],isError:true};
}
function invokeVisualFixture(args,{node=process.execPath,run=spawnSync}={}){
 if(!args||typeof args!=='object'||Array.isArray(args)||
    Object.getPrototypeOf(args)!==Object.prototype||Object.keys(args).length!==0)
  return blocked('arguments_not_allowed');
 const launched=run(node,[script,'--permit-owned-visual-fixture'],{
  cwd:root,shell:false,windowsHide:true,encoding:'utf8',
  timeout:13000,maxBuffer:300000
 });
 if(launched.error||launched.signal||launched.status!==0||
    typeof launched.stdout!=='string'||launched.stdout.length>180000)
  return blocked('owned_visual_unavailable');
 try{
  const parsed=JSON.parse(launched.stdout.trim());
  if(parsed.isError!==false||!Array.isArray(parsed.content)||parsed.content.length!==2)
   return blocked('visual_result_invalid');
  const [description,image]=parsed.content;
  if(description?.type!=='text'||typeof description.text!=='string'||
     description.text.length>4096||image?.type!=='image'||
     image.mimeType!=='image/png'||typeof image.data!=='string'||
     !/^[A-Za-z0-9+/]+={0,2}$/.test(image.data))
   return blocked('visual_format_invalid');
  const receipt=JSON.parse(description.text);
  if(receipt.schema!=='maple.owned-visual/0.1'||receipt.status!=='CAPTURED'||
     receipt.source!=='EPHEMERAL_OWNED_LOOPBACK'||
     receipt.privacyScope!=='SYNTHETIC_ONLY'||receipt.realWindow!==false||
     receipt.hostEnforced!==false||receipt.cleanupVerified!==true||
     receipt.blockedRequests!==0||receipt.unexpectedPages!==0||
     receipt.serverEffects!==0||receipt.width!==480||receipt.height!==300)
   return blocked('visual_scope_invalid');
  const png=Buffer.from(image.data,'base64');
  if(png.length<33||png.length>MAX_BYTES||receipt.imageBytes!==png.length||
     !png.subarray(0,8).equals(PNG_HEADER)||
     png.toString('ascii',12,16)!=='IHDR'||
     png.readUInt32BE(16)!==480||png.readUInt32BE(20)!==300||
     png.toString('base64')!==image.data)
   return blocked('visual_image_invalid');
  // The tool returns actual MCP ImageContent; successful host rendering is still
  // a separate client/connector acceptance requirement.
  return {content:[
   {type:'text',text:description.text},
   {type:'image',mimeType:'image/png',data:image.data}
  ],isError:false};
 }catch{return blocked('visual_result_invalid');}
}
module.exports={invokeVisualFixture};
