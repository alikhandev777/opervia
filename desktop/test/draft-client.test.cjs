'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, generateKeyPairSync } = require('node:crypto');
const { mkdtempSync, rmSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { DraftProfile, DesktopApi, profileRoot, validateDraft, pub, proof } = require('../src/draft-client.cjs');
const { canonical, profileId } = require('../src/queue-store.cjs');
const { verifyLease } = require('../src/offline-lease.cjs');
const protocol = () => import('../../apps/api/src/modules/desktop-sync/protocol.ts');
const origin = 'https://erp.example.test';
const scope = { organizationId: randomUUID(), userId: randomUUID(), branchId: randomUUID(), deviceId: randomUUID() };
const password = 'test-local-profile-passphrase';
const draft = () => ({ warehouseId: randomUUID(), label: 'draft pilot', cart: { lines: [{ variantId: randomUUID(), quantity: '2' }] } });
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
async function fixture(t) {
  const server = await protocol();
  const root = mkdtempSync(join(tmpdir(), 'opervia-draft-'));
  const keys = generateKeyPairSync('ed25519');
  const stores = [];
  let actor = scope.userId, registered, disabled = false;
  const receipts = new Map();
  let dropped = false;
  t.after(() => { for (const store of stores.reverse()) store.close(); rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const api = new DesktopApi(origin, async (url, options) => {
    assert.equal(new URL(url).origin, origin); assert.equal(options.redirect, 'error');
    const path = new URL(url).pathname;
    if (path.endsWith('/auth/me')) return json({ user: { id: actor }, activeOrganization: { id: scope.organizationId }, activeBranch: { id: scope.branchId }, permissions: ['pos.sell','catalog.read'] });
    if (path.endsWith('/auth/csrf')) return json({ headerName: 'X-CSRF-Token', token: 'csrf-token' });
    assert.equal(options.headers['X-CSRF-Token'], 'csrf-token');
    const body = JSON.parse(options.body);
    if (disabled) return json({ code: 'DESKTOP_PROFILE_UNAVAILABLE' }, 403);
    if (path.endsWith('/desktop/enroll')) {
      const key = server.parsePublicKey(body.publicKey);
      assert.ok(server.verifyProof(key, { purpose: 'ENROLL', scope, publicKey: body.publicKey, requestedAt: body.requestedAt }, body.signature));
      registered = key; return json({ scope, serverPublicKey: server.publicKeyText(keys.publicKey) });
    }
    if (path.endsWith('/desktop/lease')) {
      assert.ok(server.verifyProof(registered, { purpose: 'LEASE', scope, requestedAt: body.requestedAt }, body.signature));
      return json(server.issueDraftLease(keys.privateKey, scope, Date.now() - 10));
    }
    if (path.endsWith('/desktop/catalog-snapshot')) {
      assert.ok(server.verifyProof(registered, { purpose: 'CATALOG', scope, requestedAt: body.requestedAt }, body.signature));
      return json({ scope, businessDate:'2026-12-08', truncated:false, items:[{variantId:scope.deviceId,productName:'Secret catalog product',variantName:'Default',sku:'SAMPLE',barcodes:['123456']}] });
    }
    if (path.endsWith('/desktop/push-draft')) {
      const command = body.command;
      assert.ok(server.verifyProof(registered, { purpose: 'PUSH_DRAFT', command }, body.signature));
      const { lease } = command.payload;
      assert.ok(server.validDraftLease(keys.publicKey, lease.payload, lease.signature, scope, command.occurredAt, Date.now()));
      if (!receipts.has(command.commandId)) receipts.set(command.commandId, { scope, commandId: command.commandId, status: 'ACCEPTED', receiptId: randomUUID() });
      if (dropped) { dropped = false; throw new Error('lost response after commit'); }
      return json(receipts.get(command.commandId));
    }
    throw new Error('Unexpected path');
  });
  return { api, root, keys, receipts, open(passwordOverride = password, profile = scope, selectedOrigin = origin) { const store = new DraftProfile(root, selectedOrigin, profile, passwordOverride); stores.push(store); return store; }, changeActor() { actor = randomUUID(); }, disable() { disabled = true; }, dropNext() { dropped = true; } };
}
test('server and desktop agree on canonical signatures and historical draft authorization', async () => {
  const server = await protocol(); const keys = generateKeyPairSync('ed25519');
  const now = 1700000000000; const lease = server.issueDraftLease(keys.privateKey, scope, now);
  assert.equal(server.canonical(lease.payload), canonical(lease.payload));
  assert.equal(server.publicKeyText(keys.publicKey), pub(keys.publicKey));
  assert.deepEqual(verifyLease(lease, keys.publicKey, scope, { operation: 'SAVE_DRAFT', now }), lease.payload);
  assert.ok(server.validDraftLease(keys.publicKey, lease.payload, lease.signature, scope, new Date(now + 1).toISOString(), now + server.MAX_LEASE_MS + 1));
  assert.equal(server.validDraftLease(keys.publicKey, lease.payload, lease.signature, scope, new Date(now - 1).toISOString(), now), false);
  assert.equal(server.validDraftLease(keys.publicKey, { ...lease.payload, operations: ['CREATE_SALE'] }, lease.signature, scope, new Date(now).toISOString(), now), false);
  assert.equal(server.verifyProof(keys.publicKey, { data: 2 }, proof(keys.privateKey, { data: 1 })), false);
  assert.equal(server.recentProofTime(now - 300001, now), false);
  assert.throws(() => server.parsePublicKey('invalid'));
});
test('enroll, encrypt, reopen offline and synchronize a draft; wrong user cannot read or send it', async (t) => {
  const f = await fixture(t); let p = f.open();
  assert.throws(() => p.queueDraft(draft()), /authorization/);
  await p.enroll(f.api); const id = p.queueDraft(draft()); p.close();
  const file = join(profileRoot(f.root, origin), profileId(scope), 'queue.sqlite');
  assert.equal(readFileSync(file).includes(Buffer.from('draft pilot')), false);
  assert.throws(() => f.open('incorrect-passphrase'));
  p = f.open(); assert.equal(p.list()[0].state, 'PENDING');
  assert.equal((await p.sync(f.api)).status, 'COMPLETE'); assert.equal(p.list()[0].state, 'ACCEPTED'); assert.equal(f.receipts.size, 1); assert.equal(p.list()[0].commandId, id);
  assert.deepEqual(f.open(password, { ...scope, userId: randomUUID() }).list(), []);
  assert.deepEqual(f.open(password, scope, 'https://other.example.test').list(), []);
  p.queueDraft(draft()); f.changeActor(); assert.equal((await p.sync(f.api)).status, 'AUTH_REQUIRED'); assert.equal(p.list()[1].state, 'PENDING');
});
test('lost server acknowledgement retains command and retries the same UUID', async (t) => {
  const f = await fixture(t); const p = f.open(); await p.enroll(f.api); const id = p.queueDraft(draft());
  f.dropNext(); await p.sync(f.api); assert.equal(p.list()[0].state, 'PENDING'); assert.equal(f.receipts.size, 1);
  await new Promise((resolve) => setTimeout(resolve, 1100));
  await p.sync(f.api); assert.equal(p.list()[0].commandId, id); assert.equal(p.list()[0].state, 'ACCEPTED'); assert.equal(f.receipts.size, 1);
});
test('draft validation blocks financial data and zero quantities; revoked profile pauses push', async (t) => {
  assert.throws(() => validateDraft({ ...draft(), tenders: [] }), /Invalid/);
  const invalid = draft(); invalid.cart.lines[0].quantity = '0'; assert.throws(() => validateDraft(invalid), /Invalid/);
  const f = await fixture(t); const p = f.open(); await p.enroll(f.api); p.queueDraft(draft()); f.disable();
  assert.equal((await p.sync(f.api)).status, 'AUTH_REQUIRED'); assert.equal(p.list()[0].state, 'PENDING');
  assert.throws(() => p.queueDraft(draft()), /authorization/);
});

test('encrypted catalog snapshot is scoped, searchable offline and cleared after revocation',async t=>{
  const f=await fixture(t); let p=f.open(); await p.enroll(f.api);
  assert.equal((await p.refreshCatalog(f.api)).count,1);
  assert.equal(p.searchCatalog('123456')[0].productName,'Secret catalog product');
  p.close(); const file=join(profileRoot(f.root,origin),profileId(scope),'queue.sqlite');
  assert.equal(readFileSync(file).includes(Buffer.from('Secret catalog product')),false);
  p=f.open(); assert.equal(p.searchCatalog('sample').length,1);
  assert.equal(f.open(password,{...scope,userId:randomUUID()}).searchCatalog('sample').length,0);
  f.disable(); await assert.rejects(p.refreshCatalog(f.api)); assert.equal(p.searchCatalog('sample').length,0);
});

test('draft inspection preserves original cart and excludes authorization material', async t=>{
 const f=await fixture(t);const p=f.open();await p.enroll(f.api);const cart=draft();const id=p.queueDraft(cart);const detail=p.inspectDraft(id);assert.deepEqual(detail.draft,cart);assert.equal(detail.state,'PENDING');assert.ok(!JSON.stringify(detail).includes('signature'));assert.throws(()=>f.open(password,{...scope,userId:randomUUID()}).inspectDraft(id));
});
