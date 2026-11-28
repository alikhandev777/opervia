import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { Database } from './client.ts';

/** Absolute path of the committed, reviewed SQL migrations. */
export const migrationsFolder = fileURLToPath(new URL('../migrations', import.meta.url));

/** Applies pending committed migrations. Never pushes schema diffs. */
export async function runMigrations(db: Database): Promise<void> {
  await migrate(db, { migrationsFolder });
}

/** Number of applied migrations, or null when the migrations table does not exist yet. */
export async function countAppliedMigrations(db: Database): Promise<number | null> {
  const exists = await db.execute<{ present: boolean }>(
    sql`select to_regclass('drizzle.__drizzle_migrations') is not null as present`,
  );
  if (!exists.rows[0]?.present) return null;
  const result = await db.execute<{ count: string }>(
    sql`select count(*)::text as count from drizzle.__drizzle_migrations`,
  );
  return Number(result.rows[0]?.count ?? 0);
}
