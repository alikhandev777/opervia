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
import { inventory, mediaSnapshot } from './restore-checks.ts';
import { archiveMedia } from './media-recovery.ts';

const args = process.argv.slice(2);
const withMedia = args.includes('--with-media');
const paths = args.filter((arg) => !arg.startsWith('--'));
if (paths.length > 1 || args.some((arg) => arg.startsWith('--') && arg !== '--with-media'))
  throw Error('Usage: pnpm db:backup [directory] [--with-media]');
const mediaDir = process.env.BACKUP_MEDIA_DIR;
if (withMedia && (!mediaDir || process.env.BACKUP_QUIESCED !== '1'))
  throw Error(
    'Media backup requires BACKUP_MEDIA_DIR and BACKUP_QUIESCED=1 after stopping writers.',
  );
const out = resolve(paths[0] ?? join(import.meta.dirname, '../backups'));
mkdirSync(out, { recursive: true, mode: 0o700 });
const conn = connection(process.env.DATABASE_URL);
const file = join(
  out,
  'erp-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID() + '.dump',
);
const started = Date.now();
const partial = file + '.partial';
const mediaPartial = file + '.media.partial';
let completed = false;
closeSync(openSync(partial, 'wx', 0o600));
try {
  const { expected, media } = await withBackupSnapshot(conn.url.toString(), async (snapshot) => {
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
    const media = withMedia
      ? await archiveMedia(mediaDir!, mediaPartial, mediaSnapshot(conn, snapshot))
      : undefined;
    return { expected: state, media };
  });
  const manifest = {
    version: 1,
    file: basename(file),
    createdAt: new Date(started).toISOString(),
    bytes: statSync(partial).size,
    sha256: await checksum(partial),
    durationMs: Date.now() - started,
    expected,
    ...(media !== undefined ? { media } : {}),
  };
  writeFileSync(file + '.json', JSON.stringify(manifest, null, 2) + '\n', {
    mode: 0o600,
    flag: 'wx',
  });
  if (withMedia) renameSync(mediaPartial, file + '.media');
  renameSync(partial, file);
  completed = true;
  console.log(`[db:backup] ${file} (${manifest.bytes} bytes, ${manifest.durationMs} ms)`);
} finally {
  rmSync(partial, { force: true });
  if (withMedia) rmSync(mediaPartial, { recursive: true, force: true });
  if (!completed) {
    rmSync(file + '.json', { force: true });
    if (withMedia) rmSync(file + '.media', { recursive: true, force: true });
  }
}
