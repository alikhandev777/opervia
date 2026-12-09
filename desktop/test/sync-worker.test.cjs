'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { randomUUID } = require('node:crypto');
const { QueueStore, newCommand } = require('../src/queue-store.cjs');
const { SyncWorker } = require('../src/sync-worker.cjs');
const scope = { organizationId: randomUUID(), userId: randomUUID(), branchId: randomUUID(), deviceId: randomUUID() };
function fixture(t) { const root = mkdtempSync(join(tmpdir(), 'opervia-sync-')); const store = new QueueStore(root, scope, 'test-passphrase-123'); t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); }); return store; }
const ack = (c, extra = {}) => ({ commandId: c.commandId, scope, status: 'ACCEPTED', receiptId: c.commandId, ...extra });
test('lost acknowledgement retries same ID, dependency waits, no duplicate effect in mock idempotent authority', async (t) => {
  const store = fixture(t);
  const first = newCommand(scope, 'CREATE_CUSTOMER', {});
  const second = newCommand(scope, 'SAVE_DRAFT', {}, [first.commandId]);
  store.enqueue(first); store.enqueue(second);
  let now = 1000; let lose = true; const committed = new Map(); const attempts = [];
  const worker = new SyncWorker(store, async (command) => {
    attempts.push(command.commandId);
    if (!committed.has(command.commandId)) committed.set(command.commandId, ack(command));
    if (lose) { lose = false; throw new Error('Lost acknowledgement'); }
    return committed.get(command.commandId);
  }, { clock: () => now });
  assert.equal((await worker.runOnce()).status, 'PENDING'); assert.equal(store.get(first.commandId).state, 'PENDING'); assert.equal(store.get(second.commandId).state, 'PENDING');
  await worker.runOnce(); assert.equal(attempts.length, 1);
  now += 1000; await worker.runOnce();
  assert.deepEqual(attempts, [first.commandId, first.commandId, second.commandId]); assert.equal(committed.size, 2);
  assert.ok(store.list().every((row) => row.state === 'ACCEPTED'));
});
test('conflict preserved and dependent command blocked; unrelated command continues', async (t) => {
  const store = fixture(t); const a = newCommand(scope, 'SAVE_DRAFT', {}); const b = newCommand(scope, 'SAVE_DRAFT', {}, [a.commandId]); const c = newCommand(scope, 'SAVE_DRAFT', {});
  [a,b,c].forEach((command) => store.enqueue(command));
  const worker = new SyncWorker(store, async (command) => command.commandId === a.commandId ? ack(command, { status: 'CONFLICT', code: 'VERSION_MISMATCH' }) : ack(command));
  assert.equal((await worker.runOnce()).status, 'PENDING'); assert.equal(store.get(a.commandId).state, 'CONFLICT'); assert.equal(store.get(a.commandId).result.code, 'VERSION_MISMATCH'); assert.equal(store.get(b.commandId).state, 'PENDING'); assert.equal(store.get(c.commandId).state, 'ACCEPTED');
});
test('authentication failure pauses and mismatched acknowledgement cannot settle a command', async (t) => {
  const store = fixture(t); const a = newCommand(scope, 'SAVE_DRAFT', {}); store.enqueue(a);
  const worker = new SyncWorker(store, async (command) => ack(command, { status: 'AUTH_REQUIRED' }));
  assert.equal((await worker.runOnce()).status, 'AUTH_REQUIRED');
  const bad = new SyncWorker(store, async (command) => ack(command, { scope: { ...scope, userId: randomUUID() } }));
  await assert.rejects(bad.runOnce(), /mismatched/); assert.equal(store.get(a.commandId).state, 'PENDING');
});
