/** Explicit local-LAN API launcher for Expo Go. Leaves the shared .env unchanged. */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';

const root = resolve(import.meta.dirname, '..');
const env = { ...parseEnv(readFileSync(resolve(root, '.env'), 'utf8')), ...process.env };
if (env.NODE_ENV && env.NODE_ENV !== 'development')
  throw new Error('The mobile LAN launcher is for local development only.');
const api = spawn(process.execPath, ['--env-file-if-exists=.env', 'apps/api/dist/main.js'], {
  cwd: root,
  stdio: 'inherit',
  windowsHide: true,
  env: { ...env, NODE_ENV: 'development', API_HOST: '0.0.0.0', COOKIE_SECURE: 'false' },
});
api.on('error', () => {
  console.error('Could not start the local API. Build the API first.');
  process.exitCode = 1;
});
api.on('exit', (code) => {
  process.exitCode = code ?? 1;
});
process.on('SIGINT', () => api.kill('SIGINT'));
process.on('SIGTERM', () => api.kill('SIGTERM'));
