'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const {checkLocal,localOrigin}=require('../scripts/check-local-https.cjs');
test('pilot probe checks both endpoints, never follows redirects and rejects public hosts',async()=>{
 const seen=[];const cert=Buffer.from('fixture');const origin='https://localhost:8443';
 const read=async(url,ca)=>{assert.equal(ca,cert);seen.push(url);return url.endsWith('ready')?{status:200,contentType:'application/json',text:'{"status":"ok"}'}:{status:200,contentType:'text/html',text:'<!doctype html><html></html>'};};
 assert.equal(await checkLocal(origin,cert,read),origin);assert.deepEqual(seen,[origin+'/health/ready',origin+'/']);
 await assert.rejects(checkLocal(origin,cert,async()=>({status:302,contentType:'text/html',text:''})));
 assert.throws(()=>localOrigin('https://public.example'));
});
