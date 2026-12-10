'use strict';
const {test}=require('node:test'); const assert=require('node:assert/strict'); const {EventEmitter}=require('node:events');
const {waitReady,supervise}=require('../scripts/local-host-supervisor.cjs');
test('readiness waits for actual ok response and fails closed',async()=>{
 let n=0; await waitReady({attempts:3,interval:0,fetcher:async()=>({ok:++n===2,json:async()=>({status:'ok'})})}); assert.equal(n,2);
 await assert.rejects(waitReady({attempts:1,fetcher:async()=>({ok:true,json:async()=>({status:'unavailable'})})}));
});
test('child failure stops sibling without restarting or changing authority',()=>{
 const children=[];let failures=0; const s=supervise({spawnProcess:()=>{const c=new EventEmitter();c.kill=()=>{c.killed=true;};children.push(c);return c;},onFailure:()=>failures++});
 s.start('node',[],{});s.start('caddy',[],{});children[0].emit('exit',1);assert.equal(children[1].killed,true);assert.equal(failures,1);assert.equal(s.signal.aborted,true);assert.throws(()=>s.start('node',[],{}));
});
