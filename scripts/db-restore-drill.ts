import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { connection, query, run, checksum } from './db-tools.ts';
import { inventory, mediaSnapshot, reconciliation } from './restore-checks.ts';
import { restoreMedia, type MediaArchiveEntry } from './media-recovery.ts';

const args = process.argv.slice(2),
  keep = args.includes('--keep');
const dir = join(import.meta.dirname, '../backups');
const latest = existsSync(dir)
  ? readdirSync(dir)
      .filter((f) => f.endsWith('.dump'))
      .sort()
      .at(-1)
  : undefined;
const input = args.find((a) => !a.startsWith('--')) ?? (latest ? join(dir, latest) : undefined);
if (!input) throw Error('Supply a dump path or run pnpm db:backup first.');
const dump = resolve(input);
const started = Date.now();
const manifest = JSON.parse(readFileSync(dump + '.json', 'utf8')) as {
  version: number;
  sha256: string;
  expected: ReturnType<typeof inventory>;
  media?: MediaArchiveEntry[];
};
if (manifest.version !== 1 || !manifest.expected || manifest.sha256 !== (await checksum(dump)))
  throw Error('Invalid manifest version or archive checksum.');
const target =
  process.env.RESTORE_DRILL_ADMIN_URL ??
  (process.env.NODE_ENV !== 'production' ? process.env.TEST_DATABASE_ADMIN_URL : undefined);
if (!target) throw Error('Set RESTORE_DRILL_ADMIN_URL to a dedicated drill server.');
if (process.env.NODE_ENV === 'production' && process.env.DATABASE_URL) {
  const source = connection(process.env.DATABASE_URL).url;
  const dest = connection(target).url;
  if (source.hostname === dest.hostname && (source.port || '5432') === (dest.port || '5432'))
    throw Error('Production restore drill must use a separate PostgreSQL server.');
}
const name = 'erp_restore_drill_' + randomUUID().replaceAll('-', '');
const admin = connection(target),
  drill = connection(target, name);
const problems: string[] = [];
let restoreMs: number | null = null,
  checks: Record<string, number> | null = null,
  created = false;
let mediaDrill: string | undefined;
let mediaVerified: number | null = null;
try {
  query(admin, `create database "${name}" template template0`);
  created = true;
  if (query(drill, 'select current_database()') !== name)
    throw Error('Restore target is not the newly created drill database.');
  const restoring = Date.now();
  run(
    'pg_restore',
    ['--single-transaction', '--no-owner', '--no-privileges', '--dbname', drill.safe, dump],
    drill,
  );
  restoreMs = Date.now() - restoring;
  const restored = inventory(drill);
  if (!isDeepStrictEqual(restored, manifest.expected))
    problems.push(
      'Row counts, migration history or trigger definitions differ from the backup snapshot.',
    );
  if (
    !restored.triggers.some(
      ([table, name, enabled]) =>
        table === 'stock_movements' &&
        name === 'stock_movements_append_only' &&
        ['O', 'A'].includes(enabled),
    )
  )
    problems.push('Required stock immutability trigger missing or disabled.');
  if (manifest.media !== undefined) {
    const expectedMedia = manifest.media.map(({ key, bytes }) => ({ key, bytes }));
    if (!isDeepStrictEqual(mediaSnapshot(drill), expectedMedia))
      throw Error('Restored media metadata differs from backup manifest.');
    mediaDrill = mkdtempSync(join(tmpdir(), 'erp-media-drill-'));
    await restoreMedia(dump + '.media', join(mediaDrill, 'objects'), manifest.media);
    mediaVerified = manifest.media.length;
  }
  checks = reconciliation(drill);
  for (const [key, n] of Object.entries(checks)) if (n !== 0) problems.push(key + ': ' + n);
} catch (error) {
  problems.push(error instanceof Error ? error.message : 'Restore failed');
} finally {
  if (mediaDrill && !keep) {
    try {
      rmSync(mediaDrill, { recursive: true, force: true });
    } catch {
      problems.push('Media drill cleanup failed.');
    }
  }
  if (created && !keep) {
    try {
      query(admin, `drop database "${name}"`);
    } catch {
      problems.push('Cleanup failed for ' + name);
    }
  }
}
const result = problems.length ? 'FAILED' : 'PASSED';
const report = {
  result,
  finishedAt: new Date().toISOString(),
  sha256: manifest.sha256,
  drillDatabase: name,
  restoreMs,
  totalMs: Date.now() - started,
  checks,
  mediaVerified,
  ...(keep && mediaDrill ? { retainedMediaDirectory: mediaDrill } : {}),
  problems,
};
writeFileSync(dump + '.restore-drill.json', JSON.stringify(report, null, 2) + '\n', {
  mode: 0o600,
});
console.log(JSON.stringify(report));
if (problems.length) process.exitCode = 1;
