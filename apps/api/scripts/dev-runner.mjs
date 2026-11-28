// Development runner: (re)starts dist/main.js whenever the compiled output in dist/ changes.
// Replaces `node --watch-path`, which on Windows reacted to changes across the whole repository
// (node_modules, log files) and restarted the API in a loop. Watches ONLY apps/api/dist.
import { spawn } from 'node:child_process';
import { existsSync, watch } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = join(appDir, 'dist');
const entry = join(distDir, 'main.js');
const envFile = join(appDir, '..', '..', '.env');

let child = null;
let timer = null;

function start() {
  if (!existsSync(entry)) return;
  const args = [...(existsSync(envFile) ? [`--env-file=${envFile}`] : []), entry];
  child = spawn(process.execPath, args, { stdio: 'inherit', cwd: appDir });
  child.on('exit', (code, signal) => {
    if (signal === null && code !== 0)
      console.error(`[api-dev] exited with code ${code}; waiting for changes`);
  });
}

function restart() {
  if (child && child.exitCode === null) {
    child.once('exit', start);
    child.kill();
  } else {
    start();
  }
}

watch(distDir, { recursive: true }, (_event, file) => {
  if (!file || !String(file).endsWith('.js')) return;
  clearTimeout(timer);
  timer = setTimeout(() => {
    console.log('[api-dev] change detected, restarting');
    restart();
  }, 300);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    child?.kill();
    process.exit(0);
  });
}

start();
