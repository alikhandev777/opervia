/**
 * Root contract generation orchestrator (`pnpm contracts:generate`):
 *   Redocly lint -> Redocly bundle -> Orval (types, Zod, fetch client + Query hooks, MSW mocks)
 *   -> operation map.
 * Each generated directory has exactly one writer; Orval's duplicate model copy for the api-client
 * project is written to a temp directory and discarded.
 */
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const contractsDir = join(root, 'packages', 'contracts');

// Run pnpm through its JS entrypoint when available (set by `pnpm run`), avoiding a shell.
const pnpmEntrypoint = process.env.npm_execpath;
const viaPnpmJs = Boolean(pnpmEntrypoint && /\.(c?js|mjs)$/.test(pnpmEntrypoint));

function step(label: string, command: string, args: string[], cwd: string): void {
  console.log(`\n[contracts] ${label}`);
  const [cmd, argv] =
    command === 'pnpm' && viaPnpmJs
      ? [process.execPath, [pnpmEntrypoint as string, ...args]]
      : [command, args];
  const result = spawnSync(cmd, argv, {
    cwd,
    stdio: 'inherit',
    shell: command === 'pnpm' && !viaPnpmJs && process.platform === 'win32',
  });
  if (result.status !== 0) {
    console.error(`[contracts] step failed: ${label}`);
    process.exit(result.status ?? 1);
  }
}

step(
  'lint (redocly)',
  'pnpm',
  ['exec', 'redocly', 'lint', 'openapi/openapi.yaml', '--config', 'redocly.yaml'],
  contractsDir,
);
step(
  'bundle (redocly)',
  'pnpm',
  [
    'exec',
    'redocly',
    'bundle',
    'openapi/openapi.yaml',
    '--config',
    'redocly.yaml',
    '--output',
    'dist/openapi.json',
    '--ext',
    'json',
  ],
  contractsDir,
);
// Clean each owned output once, before Orval starts its projects. In particular, do not
// let concurrent Orval cleaners unlink the same files (ENOENT on Windows).
// Keep contract-info.ts and operation-map.ts outside these owned directories intact.
const generatedDirectories = [
  join(contractsDir, 'src', 'generated', 'types'),
  join(contractsDir, 'src', 'generated', 'zod'),
  join(root, 'packages', 'api-client', 'src', 'generated'),
  join(root, 'packages', 'api-client', 'test', 'mocks', 'generated'),
  join(contractsDir, '.generated-tmp'),
];
console.log('\n[contracts] clean owned generated directories');
for (const directory of generatedDirectories) {
  rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
step('generate (orval)', 'pnpm', ['exec', 'orval', '--config', 'orval.config.ts'], contractsDir);
rmSync(join(contractsDir, '.generated-tmp'), { recursive: true, force: true, maxRetries: 5 });
step('operation map', process.execPath, [join(root, 'scripts', 'generate-operation-map.ts')], root);
console.log('\n[contracts] generation complete');
