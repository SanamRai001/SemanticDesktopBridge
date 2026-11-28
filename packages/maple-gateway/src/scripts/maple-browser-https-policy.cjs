'use strict';
// Explicit public-HTTPS test scope for the first real-site Maple browser milestone.
// A caller-selected origin must be exactly one of these. This avoids exposing an
// open URL fetcher capable of reaching LAN or local administrative services.
const PUBLIC_ORIGINS=Object.freeze([
  'https://example.com',
  'https://www.wikipedia.org'
]);
function allowedOrigin(site) {
  if(typeof site!=='string' || site.length>100 ||
     !/^https:\/\/[A-Za-z0-9.-]+\/?$/.test(site)) return null;
  let u;
  try {u=new URL(site);}catch{return null}
  if(u.protocol!=='https:' || u.username || u.password ||
     u.port || u.search || u.hash || u.pathname!=='/' ||
     !PUBLIC_ORIGINS.includes(u.origin) ||
     site!==(u.origin+'/') && site!==u.origin) return null;
  return u.origin;
}
function requestAllowed(url, method, origin) {
  if(!PUBLIC_ORIGINS.includes(origin) ||
     method!=='GET' && method!=='HEAD' ||
     typeof url!=='string' || url.length>2048) return false;
  let u;
  try {u=new URL(url)}catch{return false}
  // Avoid credentials, explicit ports, cross-origin redirects, local/HTTP
  // endpoints, non-document URLs and leaking secrets into query strings.
  return u.protocol==='https:' && u.origin===origin &&
    !u.username && !u.password && !u.search && !u.hash &&
    !u.port && u.pathname.length<=350;
}
module.exports={PUBLIC_ORIGINS,allowedOrigin,requestAllowed};
