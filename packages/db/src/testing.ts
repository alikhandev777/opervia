/**
 * Integration-test helper: creates an isolated, uniquely named PostgreSQL database, applies the
 * committed migrations and drops it afterwards. Requires TEST_DATABASE_ADMIN_URL pointing at a
 * server where the role may CREATE DATABASE (the local dev cluster or the CI service container).
 * Never point this at production.
 */
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { createDatabase, type DatabaseHandle } from './client.ts';
import { runMigrations } from './migrate.ts';

export interface TestDatabase extends DatabaseHandle {
  url: string;
  name: string;
  /** Closes the pool and drops the database. */
  destroy: () => Promise<void>;
}

export function testAdminUrl(env: NodeJS.ProcessEnv = process.env): string {
  const url = env.TEST_DATABASE_ADMIN_URL;
  if (!url) {
    throw new Error(
      'TEST_DATABASE_ADMIN_URL is not set. Start the local cluster with `pnpm db:local ensure` ' +
        'and copy .env.example to .env, or provide a disposable PostgreSQL server.',
    );
  }
  return url;
}

export async function createTestDatabase(
  options: { migrate?: boolean } = {},
): Promise<TestDatabase> {
  const adminUrl = testAdminUrl();
  const name = `erp_test_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(`create database "${name}"`);
  } finally {
    await admin.end();
  }
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const handle = createDatabase({
    connectionString: url.toString(),
    maxConnections: 5,
    applicationName: 'erp-test',
  });
  if (options.migrate !== false) await runMigrations(handle.db);
  return {
    ...handle,
    url: url.toString(),
    name,
    destroy: async () => {
      await handle.close();
      const cleanup = new pg.Client({ connectionString: adminUrl });
      await cleanup.connect();
      try {
        await cleanup.query(`drop database if exists "${name}" with (force)`);
      } finally {
        await cleanup.end();
      }
    },
  };
}
