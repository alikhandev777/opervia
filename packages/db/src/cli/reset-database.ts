/**
 * Recreates a disposable E2E/test database: drop -> create -> migrate (seed via `pnpm --filter @erp/api seed:dev`).
 * Guarded: refuses NODE_ENV=production and any database whose name is not erp_e2e* / erp_test*.
 *   DATABASE_URL            target database (its name is validated)
 *   TEST_DATABASE_ADMIN_URL admin connection allowed to CREATE/DROP DATABASE
 */
import pg from 'pg';
import { createDatabase } from '../client.ts';
import { countAppliedMigrations, runMigrations } from '../migrate.ts';

const SAFE_NAME = /^erp_(e2e|test)[a-z0-9_]*$/;

const target = process.env.DATABASE_URL;
const adminUrl = process.env.TEST_DATABASE_ADMIN_URL;
if (!target || !adminUrl) {
  console.error('[db:reset] DATABASE_URL and TEST_DATABASE_ADMIN_URL are required.');
  process.exit(1);
}
if (process.env.NODE_ENV === 'production') {
  console.error('[db:reset] refusing to run with NODE_ENV=production.');
  process.exit(1);
}
const name = decodeURIComponent(new URL(target).pathname.replace(/^\//, ''));
if (!SAFE_NAME.test(name)) {
  console.error(
    `[db:reset] refusing to reset "${name}": only erp_e2e* / erp_test* databases may be reset.`,
  );
  process.exit(1);
}

const admin = new pg.Client({ connectionString: adminUrl });
await admin.connect();
try {
  await admin.query(`drop database if exists "${name}" with (force)`);
  await admin.query(`create database "${name}"`);
} finally {
  await admin.end();
}

const { db, close } = createDatabase({
  connectionString: target,
  maxConnections: 1,
  applicationName: 'erp-reset',
});
try {
  await runMigrations(db);
  console.log(
    `[db:reset] ${name}: ${String(await countAppliedMigrations(db))} migration(s) applied (run the API seed next)`,
  );
} finally {
  await close();
}
