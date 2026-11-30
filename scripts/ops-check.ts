import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { connection, query } from './db-tools.ts';
import { reconciliation } from './restore-checks.ts';

/** Read-only, aggregate operational evidence. No organization identifiers or business values. */
const problems: string[] = [];
let checks: Record<string, number> | null = null;
let outbox: { pending: number; oldestSeconds: number; attempted: number } | null = null;
let backup: { ageMinutes: number; includesMedia: boolean } | null = null;
try {
  const conn = connection(process.env.DATABASE_URL);
  checks = reconciliation(conn);
  for (const [key, count] of Object.entries(checks)) {
    if (count !== 0) problems.push(`${key}: ${count}`);
  }
  outbox = JSON.parse(
    query(
      conn,
      `select json_build_object('pending',count(*),
      'oldestSeconds',coalesce(greatest(0,extract(epoch from now()-min(created_at)))::bigint,0),
      'attempted',count(*) filter(where attempts>0)) from outbox_events where published_at is null`,
    ),
  );
  // Outbox has no active consumer in this release: report backlog without treating it as lost work.
  // When a real consumer is deployed, explicitly configure its agreed latency threshold.
  const outboxLimit = process.env.OPS_OUTBOX_MAX_AGE_SECONDS;
  if (outboxLimit !== undefined) {
    const limit = Number(outboxLimit);
    if (!Number.isFinite(limit) || limit <= 0) throw Error('Invalid outbox age threshold.');
    if (outbox && outbox.oldestSeconds > limit) problems.push('Outbox backlog exceeds threshold.');
  }
} catch {
  problems.push('Database operational checks failed.');
}
try {
  const dir = resolve(process.env.OPS_BACKUP_DIR ?? join(import.meta.dirname, '../backups'));
  const maxAge = Number(process.env.OPS_BACKUP_MAX_AGE_MINUTES ?? 1440);
  if (!Number.isFinite(maxAge) || maxAge <= 0) throw Error('Invalid backup age threshold.');
  const latest = existsSync(dir)
    ? readdirSync(dir)
        .filter((file) => file.endsWith('.dump'))
        .sort()
        .at(-1)
    : undefined;
  if (!latest) throw Error('No completed backup found.');
  const dump = join(dir, latest);
  const manifest = JSON.parse(readFileSync(dump + '.json', 'utf8')) as {
    version: number;
    file: string;
    bytes: number;
    createdAt: string;
    sha256: string;
    media?: unknown[];
  };
  const ageMinutes = (Date.now() - Date.parse(manifest.createdAt)) / 60_000;
  if (
    manifest.version !== 1 ||
    manifest.file !== basename(dump) ||
    manifest.bytes !== statSync(dump).size ||
    !/^[0-9a-f]{64}$/.test(manifest.sha256) ||
    !Number.isFinite(ageMinutes) ||
    ageMinutes < 0
  )
    throw Error('Invalid backup manifest.');
  const includesMedia = Array.isArray(manifest.media) && existsSync(dump + '.media');
  backup = { ageMinutes: Math.floor(ageMinutes), includesMedia };
  if (ageMinutes > maxAge) problems.push('Backup exceeds configured age threshold.');
  if (process.env.OPS_REQUIRE_MEDIA === '1' && !includesMedia)
    problems.push('Latest backup has no media archive.');
} catch {
  problems.push('Backup freshness or manifest check failed.');
}
console.log(
  JSON.stringify({
    event: 'ops_check',
    checkedAt: new Date().toISOString(),
    result: problems.length ? 'FAILED' : 'PASSED',
    checks,
    outbox,
    backup,
    problems,
  }),
);
if (problems.length) process.exitCode = 1;
