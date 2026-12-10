'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { randomUUID } = require('node:crypto');
const { QueueStore, newCommand, profileId } = require('../src/queue-store.cjs');
const scope = { organizationId: randomUUID(), userId: randomUUID(), branchId: randomUUID(), deviceId: randomUUID() };
const passphrase = 'test-passphrase-only-123';
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'opervia-'));
  const stores = [];
  t.after(() => {
    // Windows cannot remove SQLite files while a connection is open.
    for (const store of stores.reverse()) store.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return {
    root,
    open(profile = scope, password = passphrase) {
      const store = new QueueStore(root, profile, password);
      stores.push(store);
      return store;
    },
  };
}
test('durable encrypted payload, restart, user isolation and wrong password', (t) => {
  const { root, open } = fixture(t);
  const command = newCommand(scope, 'DRAFT', { privateText: 'sensitive-customer-data-unique' });
  let store = open();
  store.enqueue(command); store.close();
  assert.equal(readFileSync(join(root, profileId(scope), 'queue.sqlite')).includes(Buffer.from('sensitive-customer-data-unique')), false);
  assert.throws(() => open(scope, 'wrong-password-12345'));
  store = open();
  assert.deepEqual(store.get(command.commandId).command, command);
  const other = open({ ...scope, userId: randomUUID() });
  assert.deepEqual(other.list(), []);
  assert.throws(() => other.enqueue(command), /scope mismatch/);
  other.close(); store.close();
});
test('duplicate IDs are idempotent; conflicting payload and cross-scope receipt rejected', (t) => {
  const store = fixture(t).open();
  const command = newCommand(scope, 'DRAFT', { quantity: '2' });
  store.enqueue(command); store.enqueue(command);
  assert.equal(store.list().length, 1);
  assert.throws(() => store.enqueue({ ...command, payload: { quantity: '3' } }), /already used/);
  assert.throws(() => store.settle(command.commandId, 'ACCEPTED', { commandId: command.commandId, status: 'ACCEPTED', scope: { ...scope, organizationId: randomUUID() } }));
  store.retry(command.commandId, 123);
  assert.equal(store.get(command.commandId).attempts, 1);
  store.settle(command.commandId, 'ACCEPTED', { commandId: command.commandId, status: 'ACCEPTED', scope });
  assert.equal(store.get(command.commandId).state, 'ACCEPTED');
  assert.throws(() => store.enqueue(newCommand(scope, 'DRAFT', {}, [randomUUID()])), /Dependency/);
});
