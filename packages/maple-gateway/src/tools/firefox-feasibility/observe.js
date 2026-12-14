'use strict';
// One bounded semantic observation from the selected document. No forms,
// passwords, input values, cookies, history, raw HTML, or link destinations.
// The extension owns tab selection/permission; this has no browser privileges.
(() => {
 const result={schema:'maple.selected-tab-observation/0.1',
  observations:[],readOnly:true,pageContentIncluded:true,
  inputValuesIncluded:false};
 const root=document.querySelector('main,[role="main"],article')||document.body;
 if(!root)return result;
 const selector='h1,h2,h3,[role="heading"],a[href],[role="link"],li,[role="listitem"],button,[role="button"],p';
 const forbidden='form,nav,header,footer,aside,[hidden],[aria-hidden="true"],[contenteditable],input,textarea,select,[type="password"],[autocomplete="current-password"],[autocomplete="new-password"],[data-private]';
 const seen=new Set();
 for(const node of root.querySelectorAll(selector)){
  if(result.observations.length===12)break;
  if(node.closest(forbidden)||node.getClientRects().length===0)continue;
  const kind=node.matches('h1,h2,h3,[role="heading"]')?'heading':
   node.matches('a[href],[role="link"]')?'link':
   node.matches('button,[role="button"]')?'button':
   node.matches('li,[role="listitem"]')?'listitem':'text';
  // Rendered text only, not input values, aria labels, URLs or title.
  const raw=typeof node.innerText==='string'?node.innerText:'';
  const text=raw.replace(/[\u0000-\u001f\u007f]/g,' ')
   .replace(/\s+/g,' ').trim().slice(0,100).trim();
  if(!text||seen.has(kind+':'+text))continue;
  // Containers with nested controls can include controls' text; skip them.
  if(kind==='listitem'&&node.querySelector('input,textarea,select,[contenteditable]'))continue;
  seen.add(kind+':'+text);
  result.observations.push({kind,text});
 }
 return result;
})();
