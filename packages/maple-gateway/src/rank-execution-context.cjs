'use strict';
// A one-invocation, in-memory capability. No MCP arguments can create it.
const {AsyncLocalStorage}=require('node:async_hooks');
const scope=new AsyncLocalStorage();
const ACTIONS=new Set(['write','stage','test','commit','push']);
function runAuthorized(operation,fn){
 if(!ACTIONS.has(operation)||typeof fn!=='function')
   throw TypeError('invalid_runtime_grant');
 return scope.run(Object.freeze({operation}),fn);
}
function isAuthorized(operation){
 return ACTIONS.has(operation)&&scope.getStore()?.operation===operation;
}
module.exports={runAuthorized,isAuthorized};
