import { createDatabase } from '../client.ts';
import { countAppliedMigrations, runMigrations } from '../migrate.ts';

const connectionString = process.env.DATABASE_MIGRATION_URL ?? process.env.DATABASE_URL;
if (!connectionString) {
  console.error('DATABASE_URL (or DATABASE_MIGRATION_URL) is required.');
  process.exit(1);
}
const { db, close } = createDatabase({
  connectionString,
  maxConnections: 1,
  applicationName: 'erp-migrate',
});
try {
  await runMigrations(db);
  console.log(`[db:migrate] applied migrations: ${String(await countAppliedMigrations(db))}`);
} finally {
  await close();
}
