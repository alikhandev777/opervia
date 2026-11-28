/**
 * Disposable, project-local PostgreSQL cluster for development and integration tests.
 *
 * Uses the PostgreSQL server binaries already installed on the machine (initdb, pg_ctl),
 * stores data under `.local/postgres` (git-ignored) and listens on 127.0.0.1 only.
 * It never touches any other PostgreSQL cluster. Docker users can use docker-compose.yml instead.
 *
 * Usage: node scripts/local-postgres.ts <init|start|stop|status|ensure|destroy>
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const root = resolve(import.meta.dirname, '..');
const baseDir = join(root, '.local', 'postgres');
const dataDir = join(baseDir, 'data');
const logFile = join(baseDir, 'postgres.log');
const port = process.env.LOCAL_PG_PORT ?? '54329';
const user = process.env.LOCAL_PG_USER ?? 'erp';
const password = process.env.LOCAL_PG_PASSWORD ?? 'erp_dev_password';
const databases = ['erp'];

function findBinDir(): string {
  if (process.env.LOCAL_PG_BIN) return process.env.LOCAL_PG_BIN;
  if (process.platform === 'win32') {
    const base = 'C:/Program Files/PostgreSQL';
    if (existsSync(base)) {
      const versions = readdirSync(base)
        .filter((v) => existsSync(join(base, v, 'bin', 'pg_ctl.exe')))
        .sort((a, b) => Number(b) - Number(a));
      if (versions[0]) return join(base, versions[0], 'bin');
    }
  }
  return ''; // rely on PATH
}

const binDir = findBinDir();
const exe = (name: string) =>
  binDir ? join(binDir, process.platform === 'win32' ? `${name}.exe` : name) : name;

function run(
  name: string,
  args: string[],
  opts: { allowFail?: boolean; detachOutput?: boolean } = {},
): number {
  const result = spawnSync(exe(name), args, {
    // pg_ctl start hands inherited handles to the postmaster on Windows, which would block
    // spawnSync until the server exits; server output goes to the log file instead.
    stdio: opts.detachOutput ? 'ignore' : 'inherit',
    env: { ...process.env, PGPASSWORD: password },
  });
  if (result.error) throw result.error;
  if (result.status !== 0 && !opts.allowFail) {
    throw new Error(`${name} exited with status ${String(result.status)}`);
  }
  return result.status ?? 1;
}

function isRunning(): boolean {
  if (!existsSync(dataDir)) return false;
  const result = spawnSync(exe('pg_ctl'), ['status', '-D', dataDir], { stdio: 'ignore' });
  return result.status === 0;
}

function init(): void {
  if (existsSync(join(dataDir, 'PG_VERSION'))) {
    console.log(`[local-postgres] cluster already initialised at ${dataDir}`);
    return;
  }
  mkdirSync(baseDir, { recursive: true });
  const pwFile = join(tmpdir(), `erp-pg-pw-${process.pid}.txt`);
  writeFileSync(pwFile, password, { mode: 0o600 });
  try {
    run('initdb', [
      '-D',
      dataDir,
      '-U',
      user,
      '--pwfile',
      pwFile,
      '--auth=scram-sha-256',
      '--encoding=UTF8',
      '--locale-provider=builtin',
      '--builtin-locale=C.UTF-8',
    ]);
  } finally {
    rmSync(pwFile, { force: true });
  }
  console.log(`[local-postgres] initialised cluster at ${dataDir}`);
}

function start(): void {
  if (isRunning()) {
    console.log(`[local-postgres] already running on port ${port}`);
    return;
  }
  run(
    'pg_ctl',
    [
      'start',
      '-D',
      dataDir,
      '-l',
      logFile,
      '-w',
      '-t',
      '60',
      '-o',
      `-p ${port} -c listen_addresses=127.0.0.1`,
    ],
    { detachOutput: true },
  );
  for (const db of databases) {
    const exists = execFileSync(
      exe('psql'),
      [
        '-h',
        '127.0.0.1',
        '-p',
        port,
        '-U',
        user,
        '-d',
        'postgres',
        '-tAc',
        `SELECT 1 FROM pg_database WHERE datname = '${db}'`,
      ],
      { env: { ...process.env, PGPASSWORD: password } },
    )
      .toString()
      .trim();
    if (exists !== '1') run('createdb', ['-h', '127.0.0.1', '-p', port, '-U', user, db]);
  }
  console.log(`[local-postgres] running: postgres://${user}:***@127.0.0.1:${port}/erp`);
}

function stop(): void {
  if (!isRunning()) {
    console.log('[local-postgres] not running');
    return;
  }
  run('pg_ctl', ['stop', '-D', dataDir, '-m', 'fast', '-w']);
}

const command = process.argv[2] ?? 'status';
switch (command) {
  case 'init':
    init();
    break;
  case 'start':
    start();
    break;
  case 'ensure':
    init();
    start();
    break;
  case 'stop':
    stop();
    break;
  case 'status':
    console.log(isRunning() ? `running (port ${port})` : 'stopped');
    break;
  case 'destroy':
    stop();
    rmSync(baseDir, { recursive: true, force: true });
    console.log('[local-postgres] destroyed');
    break;
  default:
    console.error(`Unknown command "${command}". Use init|start|stop|status|ensure|destroy.`);
    process.exit(1);
}
