'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { AutoSync } = require('../src/auto-sync.cjs');
const origin = 'https://erp.example.test';
test('automatic sync skips locked, busy, disconnected and mismatched authority profiles', async () => {
 let sent=0; const manager={active:null,busy:false,run:fn=>fn()}; let api;
 const sync=new AutoSync(manager,()=>{if(!api)throw Error();return api;});
 await sync.tick(); assert.equal(sent,0);
 manager.active={origin,profile:{list:()=>[{state:'PENDING'}],sync:async()=>{sent++;return {status:'COMPLETE',sent:1};}}};
 await sync.tick(); assert.equal(sync.status.state,'DISCONNECTED');
 api={origin:'https://other.example.test'}; await sync.tick();assert.equal(sync.status.state,'AUTH_REQUIRED');
 api={origin}; manager.busy=true; await sync.tick();assert.equal(sent,0);
 manager.busy=false; await sync.tick();assert.equal(sent,1);assert.equal(sync.status.state,'COMPLETE');
});
test('automatic sync prevents overlap and cancels a pass on lock', async()=>{
 let calls=0; let finish; const manager={busy:false,run:fn=>fn(),active:{origin,profile:{list:()=>[{state:'PENDING'}],sync:async(_api,signal)=>{calls++;await new Promise(r=>{finish=r;});return{status:signal.aborted?'CANCELLED':'COMPLETE',sent:1};}}}};
 const sync=new AutoSync(manager,()=>({origin}));const first=sync.tick();await sync.tick();assert.equal(calls,1);sync.cancel();finish();await first;assert.equal(sync.status.state,'CANCELLED');
});
