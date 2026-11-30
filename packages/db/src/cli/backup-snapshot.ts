import pg from 'pg';

/** Keep the exporting transaction open until both pg_dump and the manifest reader finish. */
export async function withBackupSnapshot<T>(
  connectionString: string,
  work: (snapshot: string) => T,
) {
  const client = new pg.Client({ connectionString, application_name: 'erp-backup' });
  await client.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const result = await client.query<{ snapshot: string }>(
      'SELECT pg_export_snapshot() AS snapshot',
    );
    return await work(result.rows[0]!.snapshot);
  } finally {
    await client.end();
  }
}
