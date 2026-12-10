'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const {checkReady,connectionMessage}=require('../src/connection-check.cjs');
const origin='https://localhost:8443';
test('readiness distinguishes proxy, certificate, non ERP and successful endpoint',async()=>{
 const response=(body,status=200)=>new Response(body,{status,headers:{'content-type':'application/json'}});
 await checkReady(origin,async(url,options)=>{assert.equal(url,origin+'/health/ready');assert.equal(options.redirect,'error');assert.equal(options.credentials,'omit');return response('{"status":"ok"}');});
 for(const [code,fetcher] of [['PROXY',async()=>response('{}',502)],['NOT_READY',async()=>response('{}',503)],['NOT_ERP',async()=>response('bad')],['TLS',async()=>{throw Error('ERR_CERT_AUTHORITY_INVALID secret');}],['NETWORK',async()=>{throw Error('ECONNREFUSED');}]]) await assert.rejects(checkReady(origin,fetcher),e=>e.code===code&&!connectionMessage(e).includes('secret'));
});
