import { randomUUID } from 'node:crypto';
import {
  closeSync,
  openSync,
  mkdirSync,
  renameSync,
  statSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import { join, resolve, basename } from 'node:path';
import { withBackupSnapshot } from '../packages/db/src/cli/backup-snapshot.ts';
import { connection, run, checksum } from './db-tools.ts';
import { inventory } from './restore-checks.ts';

const out = resolve(process.argv[2] ?? join(import.meta.dirname, '../backups'));
mkdirSync(out, { recursive: true, mode: 0o700 });
const conn = connection(process.env.DATABASE_URL);
const file = join(
  out,
  'erp-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID() + '.dump',
);
const started = Date.now();
const partial = file + '.partial';
closeSync(openSync(partial, 'wx', 0o600));
try {
  const expected = await withBackupSnapshot(conn.url.toString(), (snapshot) => {
    const state = inventory(conn, snapshot);
    run(
      'pg_dump',
      [
        '--format=custom',
        '--no-owner',
        '--no-privileges',
        '--snapshot',
        snapshot,
        '--file',
        partial,
        '--dbname',
        conn.safe,
      ],
      conn,
    );
    return state;
  });
  const manifest = {
    version: 1,
    file: basename(file),
    createdAt: new Date(started).toISOString(),
    bytes: statSync(partial).size,
    sha256: await checksum(partial),
    durationMs: Date.now() - started,
    expected,
  };
  writeFileSync(file + '.json', JSON.stringify(manifest, null, 2) + '\n', {
    mode: 0o600,
    flag: 'wx',
  });
  renameSync(partial, file);
  console.log(`[db:backup] ${file} (${manifest.bytes} bytes, ${manifest.durationMs} ms)`);
} finally {
  rmSync(partial, { force: true });
}
