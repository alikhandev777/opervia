import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema/index.ts';

export { schema };
export type Database = NodePgDatabase<typeof schema>;

/**
 * Explicit transaction context (spec §5.1): the calling use case opens one transaction and passes
 * this handle to every participating module. Mutating repositories require it; they never fall back
 * to the root connection.
 */
export type TransactionContext = Parameters<Parameters<Database['transaction']>[0]>[0];

export interface DatabaseOptions {
  connectionString: string;
  maxConnections?: number;
  applicationName?: string;
  statementTimeoutMs?: number;
}

export interface DatabaseHandle {
  db: Database;
  pool: pg.Pool;
  close: () => Promise<void>;
}

const PG_DATE_OID = 1082;
const PG_NUMERIC_OID = 1700;

/**
 * Per-pool type parsers (never global): DATE stays a 'YYYY-MM-DD' string so business dates are
 * not shifted by the server's local timezone; NUMERIC stays a string for exact decimal handling.
 */
const typeParsers = {
  getTypeParser(oid: number, format?: 'text' | 'binary') {
    if (oid === PG_DATE_OID || oid === PG_NUMERIC_OID) return (value: string) => value;
    return pg.types.getTypeParser(oid, format ?? 'text');
  },
} as pg.CustomTypesConfig;

export function createDatabase(options: DatabaseOptions): DatabaseHandle {
  const pool = new pg.Pool({
    connectionString: options.connectionString,
    max: options.maxConnections ?? 10,
    application_name: options.applicationName ?? 'erp',
    connectionTimeoutMillis: 5_000,
    statement_timeout: options.statementTimeoutMs ?? 30_000,
    types: typeParsers,
  });
  const db = drizzle({ client: pool, schema, casing: 'snake_case' });
  return {
    db,
    pool,
    close: async () => {
      await pool.end();
    },
  };
}
