import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { archiveMedia, restoreMedia, validateMediaEntries } from './media-recovery.ts';

const id = '0192f3c4-8a6b-7cde-9f01-23456789abcd';
const key = `org/${id}/products/${id}/${id}.png`;
const bytes = Buffer.from('synthetic-media-fixture');

test('round trip copies only selected media and verifies every checksum', async () => {
  const root = await mkdtemp(join(tmpdir(), 'erp-media-test-'));
  try {
    const source = join(root, 'source');
    await mkdir(dirname(join(source, key)), { recursive: true });
    await writeFile(join(source, key), bytes);
    await writeFile(join(source, 'unreferenced'), 'ignore');
    const archive = join(root, 'archive');
    const manifest = await archiveMedia(source, archive, [{ key, bytes: bytes.length }]);
    await restoreMedia(archive, join(root, 'restore'), manifest);
    assert.deepEqual(await readFile(join(root, 'restore', key)), bytes);
    await assert.rejects(readFile(join(archive, 'unreferenced')));
    await assert.rejects(restoreMedia(archive, join(root, 'restore'), manifest));
    await writeFile(join(archive, key), Buffer.alloc(bytes.length));
    await assert.rejects(restoreMedia(archive, join(root, 'tampered'), manifest), /checksum/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('rejects unsafe keys, duplicates and invalid sizes', () => {
  assert.throws(() => validateMediaEntries([{ key: '../secrets', bytes: 1 }]));
  assert.throws(() => validateMediaEntries([{ key, bytes: 0 }]));
  assert.throws(() =>
    validateMediaEntries([
      { key, bytes: 1 },
      { key, bytes: 1 },
    ]),
  );
});

test('missing and wrong-sized media fail the backup', async () => {
  const root = await mkdtemp(join(tmpdir(), 'erp-media-test-'));
  try {
    await assert.rejects(archiveMedia(root, join(root, 'missing'), [{ key, bytes: 1 }]));
    await mkdir(dirname(join(root, key)), { recursive: true });
    await writeFile(join(root, key), bytes);
    await assert.rejects(archiveMedia(root, join(root, 'wrong-size'), [{ key, bytes: 1 }]));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
