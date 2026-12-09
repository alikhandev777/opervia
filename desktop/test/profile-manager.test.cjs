'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, generateKeyPairSync } = require('node:crypto');
const { mkdtempSync, rmSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { ProfileManager } = require('../src/profile-manager.cjs');
const pass = 'strong-local-passphrase';
test('profile enrollment, isolated unlock, retry enrollment and opaque index', async t => {
  const root = mkdtempSync(join(tmpdir(), 'opervia-profiles-'));
  const manager = new ProfileManager(root);
  let restored;
  t.after(() => { restored?.lock(); manager.lock(); rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const server = await import('../../apps/api/src/modules/desktop-sync/protocol.ts');
  const keys = generateKeyPairSync('ed25519');
  let user = randomUUID(); const organizationId = randomUUID(), branchId = randomUUID();
  const api = { origin: 'https://erp.example.test', getSession: async () => ({user:{id:user},activeOrganization:{id:organizationId},activeBranch:{id:branchId},permissions:['pos.sell']}), assertScope: async () => {}, post: async (path, body) => {
    const scope = { organizationId, branchId, userId:user, deviceId:body.deviceId };
    return path.endsWith('enroll') ? {scope, serverPublicKey:server.publicKeyText(keys.publicKey)} : server.issueDraftLease(keys.privateKey, scope, Date.now()-10);
  }};
  const first = (await manager.enroll(api, pass)).active;
  manager.active.profile.queueDraft({ warehouseId: randomUUID(), label:'private draft', cart:{lines:[{variantId:randomUUID(),quantity:'1'}]} });
  manager.lock(); assert.throws(() => manager.unlock(first, 'wrong-passphrase'));
  user = randomUUID(); const second = (await manager.enroll(api, pass)).active;
  assert.equal(second.commands.length,0); manager.lock();
  assert.equal(manager.unlock(first,pass).active.commands.length,1); manager.lock();
  user = first.scope.userId; assert.equal((await manager.enroll(api,pass)).active.scope.deviceId,first.scope.deviceId);
  const backup=await manager.backup(root);
  restored=new ProfileManager(join(root,'restored'));
  assert.throws(()=>restored.restore(backup,'wrong-passphrase'));
  restored.restore(backup,pass);
  assert.throws(()=>restored.restore(backup,pass),/overwritten/);
  assert.equal(restored.unlock(first,pass).active.commands.length,1);
  restored.lock();
  const index=readFileSync(join(root,'profiles.json'),'utf8'); assert.ok(!index.includes(pass)); assert.ok(!index.includes('private draft'));
});
test('profile manager serializes async profile operations', async t => {
 const root=mkdtempSync(join(tmpdir(),'opervia-busy-')); const manager=new ProfileManager(root); t.after(()=>rmSync(root,{recursive:true,force:true}));
 let release; const first=manager.run(()=>new Promise(r=>{release=r;})); await assert.rejects(manager.run(()=>{}),/running/); release(); await first;
});

test('deferred lock hides the active profile while an operation is running',async t=>{
 const root=mkdtempSync(join(tmpdir(),'opervia-lock-'));const manager=new ProfileManager(root);t.after(()=>{manager.lock();rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
 const server=await import('../../apps/api/src/modules/desktop-sync/protocol.ts');const keys=generateKeyPairSync('ed25519');const userId=randomUUID(),organizationId=randomUUID(),branchId=randomUUID();
 const api={origin:'https://erp.example.test',getSession:async()=>({user:{id:userId},activeOrganization:{id:organizationId},activeBranch:{id:branchId},permissions:['pos.sell']}),assertScope:async()=>{},post:async(path,body)=>{const scope={organizationId,branchId,userId,deviceId:body.deviceId};return path.endsWith('enroll')?{scope,serverPublicKey:server.publicKeyText(keys.publicKey)}:server.issueDraftLease(keys.privateKey,scope,Date.now()-10);}};
 await manager.enroll(api,pass);let release;const work=manager.run(()=>new Promise(r=>{release=r;}));manager.requestLock();assert.equal(manager.status().active,null);release();await work;assert.equal(manager.active,null);
});
