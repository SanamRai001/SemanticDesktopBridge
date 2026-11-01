'use strict';
// Read-only identity observations for a caller-owned Playwright Browser instance.
// NOT a Firefox-tab attach API, action executor, authorization service or general URL opener.
const {randomUUID}=require('node:crypto');
function createManagedBrowserReader(browser,{allowedOrigin}={}){
  let parsed;
  try{parsed=new URL(allowedOrigin);}catch{throw TypeError('invalid_allowed_origin');}
  if(parsed.origin!==allowedOrigin || !(parsed.protocol==='https:' ||
     (parsed.protocol==='http:'&&parsed.hostname==='127.0.0.1')))
    throw TypeError('invalid_allowed_origin');
  if(!browser||typeof browser.isConnected!=='function'||
    typeof browser.contexts!=='function')throw TypeError('invalid_managed_browser');
  const browserId=randomUUID();
  const contextIds=new WeakMap();
  const pageIds=new WeakMap();
  const idFor=(map,obj)=>{
    if(!map.has(obj))map.set(obj,randomUUID());
    return map.get(obj);
  };
  return Object.freeze({
    // Only scans contexts/pages belonging to THIS supplied managed Browser object.
    snapshot(){
      if(!browser.isConnected())return [];
      const observedAtMs=Date.now();
      const out=[];
      for(const ctx of browser.contexts()){
        for(const page of ctx.pages()){
          if(page.isClosed())continue;
          let origin;
          try{origin=new URL(page.url()).origin;}catch{continue;}
          if(origin!==allowedOrigin)continue;
          out.push({
            kind:'browser',provider:'playwright-managed',
            identity:{browserId,contextId:idFor(contextIds,ctx),pageId:idFor(pageIds,page)},
            origin:allowedOrigin,observedAtMs
          });
          if(out.length>32)throw Error('too_many_owned_browser_pages');
        }
      }
      return out;
    }
  });
}
module.exports={createManagedBrowserReader};
