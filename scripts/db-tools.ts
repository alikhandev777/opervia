/**
 * Shared helpers for the backup and restore-drill scripts: PostgreSQL client binaries and
 * connection handling. Passwords are passed through PGPASSWORD, never on the command line.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export function findBinDir(): string {
  if (process.env.PG_BIN) return process.env.PG_BIN;
  if (process.env.LOCAL_PG_BIN) return process.env.LOCAL_PG_BIN;
  if (process.platform === 'win32') {
    const base = 'C:/Program Files/PostgreSQL';
    if (existsSync(base)) {
      const versions = readdirSync(base)
        .filter((v) => existsSync(join(base, v, 'bin', 'pg_dump.exe')))
        .sort((a, b) => Number(b) - Number(a));
      if (versions[0]) return join(base, versions[0], 'bin');
    }
  }
  return '';
}

const binDir = findBinDir();
export const exe = (name: string) =>
  binDir ? join(binDir, process.platform === 'win32' ? `${name}.exe` : name) : name;

export interface Conn {
  url: URL;
  /** Connection string without the password (safe for argv and logs). */
  safe: string;
  env: NodeJS.ProcessEnv;
  database: string;
}

export function connection(raw: string | undefined, database?: string): Conn {
  if (!raw) throw new Error('DATABASE_URL is not set (see .env.example).');
  const url = new URL(raw);
  if (!['postgresql:', 'postgres:'].includes(url.protocol))
    throw Error('Expected a PostgreSQL URL');
  for (const key of url.searchParams.keys()) {
    if (
      ![
        'sslmode',
        'sslrootcert',
        'sslcert',
        'sslkey',
        'connect_timeout',
        'application_name',
      ].includes(key)
    )
      throw Error('Unsupported PostgreSQL connection option: ' + key);
  }
  if (database) url.pathname = `/${database}`;
  const password = decodeURIComponent(url.password);
  const safeUrl = new URL(url.toString());
  safeUrl.password = '';
  return {
    url,
    safe: safeUrl.toString(),
    env: { ...process.env, PGPASSWORD: password, PGCONNECT_TIMEOUT: '10' },
    database: url.pathname.replace(/^\//, ''),
  };
}

export function run(name: string, args: string[], conn: Conn) {
  const result = spawnSync(exe(name), args, {
    env: conn.env,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  // PostgreSQL's detailed error context can contain entire financial or personnel rows.
  if (result.status !== 0)
    throw new Error(
      `${name} failed (exit ${result.status ?? result.signal}). Check the protected PostgreSQL diagnostics.`,
    );
  return result.stdout;
}

/** Runs one SQL statement through psql and returns trimmed unaligned output. */
export function query(conn: Conn, sql: string): string {
  return run(
    'psql',
    ['--no-psqlrc', '-v', 'ON_ERROR_STOP=1', '-qAt', '-d', conn.safe, '-c', sql],
    conn,
  ).trim();
}

export async function checksum(file: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
