'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),sha=b=>crypto.createHash('sha256').update(b).digest('hex');
function treeDigest(dir){
  const hash=crypto.createHash('sha256');let count=0,total=0;
  function visit(d,rel=''){
   const st=fs.lstatSync(d);if(!st.isDirectory()||st.isSymbolicLink()||fs.realpathSync.native(d).toLowerCase()!==path.resolve(d).toLowerCase())throw Error('unsafe_browser_dependency');
   for(const e of fs.readdirSync(d,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name,'en'))){
    const p=path.join(d,e.name),n=rel+e.name;
    if(e.isSymbolicLink())throw Error('unsafe_browser_dependency');
    if(e.isDirectory()){visit(p,n+'/');continue}
    if(!e.isFile()||++count>10000)throw Error('browser_dependency_inventory');
    const b=fs.readFileSync(p);total+=b.length;if(total>100*1024*1024)throw Error('browser_dependency_size');
    hash.update(JSON.stringify([n,sha(b)])+'\n');
   }
  }visit(dir);return hash.digest('hex');
 }
const os=require('node:os');
const defaultSdk=path.resolve(__dirname,'../../../../tools/browser/node_modules');
const sdk=process.env.MAPLE_BROWSER_MODULES||(fs.existsSync(defaultSdk)?defaultSdk:path.resolve(__dirname,'../../node_modules'));
const cache=process.env.PLAYWRIGHT_BROWSERS_PATH||path.join(process.env.LOCALAPPDATA||path.join(os.homedir(),'AppData','Local'),'ms-playwright');
const pins={"playwright":"2528bed0ac932ea60c0c5bdb5041a9d8eea4709fd8190ebb040a0d73f97ca9e7","playwright-core":"8e05b4f42e373b38839aaef6f77f73d674d3a35ab21550762073b98d22c1b9fa"};
module.exports=()=>{if(process.env.MAPLE_BROWSER_SKIP_PIN!=='1'){for(const [n,h] of Object.entries(pins))if(treeDigest(path.join(sdk,n))!==h)throw Error('browser_dependency_drift');}process.env.PLAYWRIGHT_BROWSERS_PATH=cache;return path.join(sdk,'playwright')};
