'use strict';
// Public HTTPS browsing only: exact approved origins, no credentials or writes.
// Resolve once per origin and pin the actual HTTPS socket to a public IPv4.
// Browser-side network is denied by an owned proxy; this is not an OS sandbox.
const dns=require('node:dns').promises,net=require('node:net'),https=require('node:https'),http=require('node:http');
const exact=(o,keys)=>o&&Object.getPrototypeOf(o)===Object.prototype&&Object.keys(o).sort().join(',')===[...keys].sort().join(',');
function origin(value){
 if(typeof value!=='string'||value.length>160)throw Error('invalid_public_origin');
 let u;try{u=new URL(value)}catch{throw Error('invalid_public_origin')}
 if(u.protocol!=='https:'||u.origin!==value||u.username||u.password||u.port||!u.hostname.includes('.')||net.isIP(u.hostname)||!/^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(u.hostname)||/\.(local|localhost|internal|lan|home|test|invalid|onion|arpa)$/.test(u.hostname))throw Error('invalid_public_origin');
 return value;
}
function publicIPv4(ip){
 if(net.isIP(ip)!==4)return false;
 const [a,b,c]=ip.split('.').map(Number);
 return !(a===0||a===10||a===127||a>=224||a===100&&b>=64&&b<=127||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&(b===0||b===168||b===88&&c===99)||a===198&&(b===18||b===19||b===51&&c===100)||a===203&&b===0&&c===113);
}
function scope(primary,config){
 if(!exact(config,['additionalOrigins','assetOrigins'])||!Array.isArray(config.additionalOrigins)||!Array.isArray(config.assetOrigins)||config.additionalOrigins.length>5||config.assetOrigins.length>12)throw Error('invalid_public_scope');
 const nav=new Set([origin(primary),...config.additionalOrigins.map(origin)]),assets=new Set(config.assetOrigins.map(origin));
 if(nav.size!==1+config.additionalOrigins.length||assets.size!==config.assetOrigins.length||[...assets].some(x=>nav.has(x)))throw Error('duplicate_public_origin');
 return {primary,nav,assets};
}
function navigation(spec,value){
 if(typeof value!=='string'||value.length>500||/[\x00-\x20\x7f\\]/.test(value)||!(value.startsWith('/')&&!value.startsWith('//')||value.startsWith('https://')))throw Error('invalid_public_navigation');
 let u;try{u=new URL(value,spec.primary)}catch{throw Error('invalid_public_navigation')}
 if(!spec.nav.has(u.origin)||u.username||u.password||u.protocol!=='https:')throw Error('public_navigation_outside_scope');
 return u.href;
}
function allows(spec,url,method,navigate){
 if(!['GET','HEAD'].includes(method)||typeof url!=='string'||url.length>2048)return false;
 let u;try{u=new URL(url)}catch{return false}
 return u.protocol==='https:'&&!u.username&&!u.password&&(spec.nav.has(u.origin)||!navigate&&spec.assets.has(u.origin));
}
// Only explicit top-level navigation may follow a redirect. Never return a
// Location header to Chromium: its redirect chain could bypass interception.
function redirectTarget(spec,from,status,location){
 if(![301,302,303,307,308].includes(status)||typeof location!=='string'||location.length>2048||/[\x00-\x20\x7f\\]/.test(location))throw Error('public_redirect_blocked');
 let u;try{u=new URL(location,from)}catch{throw Error('public_redirect_blocked')}
 if(!allows(spec,u.href,'GET',true))throw Error('public_redirect_outside_scope');
 return u.href;
}
async function createTransport(spec){
 const pins=new Map();
 // Deny browser-native proxy traffic, including CONNECT. Only our bounded HTTPS
 // requests below may fetch web content. DNS answers are never supplied by caller.
 const proxy=http.createServer((q,r)=>{r.writeHead(403);r.end()});
 proxy.on('connect',(q,socket)=>socket.destroy());proxy.on('upgrade',(q,socket)=>socket.destroy());
 await new Promise((r,j)=>{proxy.once('error',j);proxy.listen(0,'127.0.0.1',r)});
 let closed=false,count=0,total=0;
 const active=new Set();
 async function address(host){
  if(!pins.has(host))pins.set(host,(async()=>{
   const ips=await dns.resolve4(host);
   if(!ips.length||ips.length>32||ips.some(ip=>!publicIPv4(ip)))throw Error('public_dns_rejected');
   return ips[0];
  })());
  return pins.get(host);
 }
 async function fetch(url,method,timeout,explicitNavigation=false){
  if(!allows(spec,url,method,false))throw Error('public_request_outside_scope');
  if(closed||++count>300)throw Error('public_request_budget');
  const u=new URL(url),signal=AbortSignal.timeout(Math.min(8000,timeout));
  let abort;
  const ip=await Promise.race([address(u.hostname),new Promise((_,reject)=>{abort=()=>reject(Error('public_dns_timeout'));signal.addEventListener('abort',abort,{once:true})})]).finally(()=>signal.removeEventListener('abort',abort));
  if(closed||signal.aborted)throw Error('public_request_expired');
  return new Promise((resolve,reject)=>{
   const request=https.request(u,{method,agent:false,family:4,autoSelectFamily:false,lookup:(_host,opts,cb)=>opts.all?cb(null,[{address:ip,family:4}]):cb(null,ip,4),servername:u.hostname,rejectUnauthorized:true,signal,headers:{'user-agent':'Mozilla/5.0 (compatible; Maple public browser)','accept':'*/*','accept-encoding':'identity'}},res=>{
    const status=res.statusCode||0,headers={};
    if(status>=300&&status<400&&status!==304){
     res.destroy();
     try{if(!explicitNavigation)throw Error('public_redirect_blocked');resolve({redirect:redirectTarget(spec,url,status,res.headers.location)})}catch(e){reject(e)}
     return;
    }
    if(res.headers['content-encoding']&&res.headers['content-encoding']!=='identity'){res.destroy();reject(Error('public_encoding_unsupported'));return}
    for(const key of ['content-type','content-security-policy','x-content-type-options','x-frame-options','access-control-allow-origin','access-control-allow-methods','access-control-allow-headers','cross-origin-resource-policy','cross-origin-opener-policy','cross-origin-embedder-policy'])if(typeof res.headers[key]==='string')headers[key]=res.headers[key];
    let size=0;const chunks=[];
    res.on('data',b=>{size+=b.length;total+=b.length;if(size>8*1024*1024||total>64*1024*1024){res.destroy(Error('public_response_budget'));return}chunks.push(b)});
    res.on('error',reject);res.on('end',()=>resolve({status,headers,body:Buffer.concat(chunks)}));
   });
   active.add(request);request.on('close',()=>active.delete(request));request.on('error',reject);request.end();
  });
 }
 async function close(){if(closed)return;closed=true;for(const r of active)r.destroy();proxy.closeAllConnections();await new Promise(r=>proxy.close(r))}
 return {proxy:{server:'http://127.0.0.1:'+proxy.address().port,bypass:'<-loopback>'},fetch,close};
}
module.exports={origin,publicIPv4,scope,navigation,allows,redirectTarget,createTransport};
