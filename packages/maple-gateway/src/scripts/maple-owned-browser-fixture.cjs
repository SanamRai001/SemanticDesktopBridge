'use strict';
// Ephemeral localhost-only server for a single owned Maple browser action.
const http=require('node:http');
const {randomBytes}=require('node:crypto');
const key=()=>randomBytes(12).toString('hex');

function pageHtml(requestKey,variant){
 const labels=variant==='renamed'?
  {item:'Product',units:'Quantity',review:'Check details',confirm:'Send request'}:
  {item:'Item',units:'Units',review:'Review request',confirm:'Confirm request'};
 const duplicate=variant==='ambiguous'?'<button type="button">Review request</button>':'';
 return '<!doctype html><html lang="en"><meta charset="utf-8"><title>Maple owned task</title>'
  +'<h1>Maple browser fixture</h1>'
  +'<label for="item">'+labels.item+'</label><input id="item" value="">'
  +'<label for="units">'+labels.units+'</label><input id="units" type="number" value="0">'
  +'<button type="button" id="review">'+labels.review+'</button>'+duplicate
  +'<button type="button" id="confirm" disabled>'+labels.confirm+'</button>'
  +'<p role="status" id="status">idle</p>'
  +'<script>'
  +'const item=document.getElementById("item"),units=document.getElementById("units");'
  +'document.getElementById("review").onclick=()=>{'
  +'if(item.value==="Coke"&&units.value==="1"){'
  +'document.getElementById("confirm").disabled=false;'
  +'document.getElementById("status").textContent="reviewed";}};'
  +'document.getElementById("confirm").onclick=async()=>{'
  +'const button=document.getElementById("confirm");button.disabled=true;'
  +'try{const resp=await fetch("/commit?key='+requestKey+'",{'
  +'method:"POST",headers:{"Content-Type":"application/json"},'
  +'body:JSON.stringify({item:item.value,units:Number(units.value)})});'
  +'document.getElementById("status").textContent=resp.ok?"saved":"unknown";}'
  +'catch{document.getElementById("status").textContent="unknown";}'
  +'};'
  +'</script>';
}

async function createOwnedFixture({variant='normal'}={}){
 if(!['normal','renamed','ambiguous','stale'].includes(variant))throw Error('invalid_owned_variant');
 const requestKey=key(),record={attempts:0,effects:0,item:null,units:null};
 let host=null,unexpected=0;
 const respond=(res,code,data,type='application/json')=>{
  res.writeHead(code,{'content-type':type,'cache-control':'no-store',
   'x-content-type-options':'nosniff','content-security-policy':
    "default-src 'none'; connect-src 'self'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"});
  res.end(typeof data==='string'?data:JSON.stringify(data));
 };
 const server=http.createServer((req,res)=>{
  if(!host||req.headers.host!==host){unexpected++;return respond(res,404,{error:'wrong_host'});}
  let u;try{u=new URL(req.url,'http://127.0.0.1');}
  catch{unexpected++;return respond(res,400,{error:'bad_request'});}
  if(u.searchParams.size!==1||u.searchParams.get('key')!==requestKey){
   unexpected++;return respond(res,404,{error:'not_owned'});}
  if(req.method==='GET'&&u.pathname==='/fixture')
   return respond(res,200,pageHtml(requestKey,variant),'text/html; charset=utf-8');
  if(req.method==='GET'&&u.pathname==='/state')
   return respond(res,200,{...record});
  if(req.method==='POST'&&u.pathname==='/commit'){
   let size=0,raw='';
   req.on('data',chunk=>{size+=chunk.length;if(size<=100)raw+=chunk.toString('utf8');});
   return req.on('end',()=>{
    record.attempts++;
    let value=null;try{value=JSON.parse(raw);}catch{}
    if(size>100||value?.item!=='Coke'||value?.units!==1||Object.keys(value).length!==2)
     return respond(res,422,{error:'invalid_payload'});
    if(record.effects!==0)return respond(res,409,{error:'duplicate'});
    record.effects++;record.item=value.item;record.units=value.units;
    respond(res,200,{saved:true});
   });
  }
  unexpected++;respond(res,404,{error:'unsupported_route'});
 });
 await new Promise((done,reject)=>{
  server.once('error',reject);
  server.listen(0,'127.0.0.1',()=>{
   server.off('error',reject);done();
  });
 });
 const origin='http://127.0.0.1:'+server.address().port;
 host=new URL(origin).host;
 return {
  origin,url:origin+'/fixture?key='+requestKey,
  requestKey,record,
  unexpectedRequests:()=>unexpected,
  async independentState(){
   const r=await fetch(origin+'/state?key='+requestKey,{signal:AbortSignal.timeout(1500)});
   if(r.status!==200)throw Error('fixture_state_unavailable');
   return r.json();
  },
  async close(){server.closeAllConnections();await new Promise(done=>server.close(done));}
 };
}
module.exports={createOwnedFixture};
