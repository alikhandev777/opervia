import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

const folder = dirname(fileURLToPath(import.meta.url));
const entry = join(folder, 'vercel.mjs');

function configFor(value) {
  const env = { ...process.env };
  if (value === undefined) delete env.OPERVIA_API_ORIGIN;
  else env.OPERVIA_API_ORIGIN = value;
  const expression =
    'import(process.argv[1]).then(({ config }) => process.stdout.write(JSON.stringify(config)))';
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', expression, entry], {
    encoding: 'utf8',
    env,
  });
  return result;
}

test('missing or unsafe backend origin fails closed', () => {
  for (const origin of [
    undefined,
    '',
    'http://api.example.com',
    'https://api.example.com/',
    'https://api.example.com/path',
    'https://user:pass@api.example.com',
    'https://api.example.com?x=1',
    'https://api.example.com#fragment',
  ]) {
    const result = configFor(origin);
    assert.notEqual(result.status, 0, `should reject ${origin}`);
    assert.match(result.stderr, /OPERVIA_API_ORIGIN/);
  }
});

test('valid origin proxies the API/health before SPA fallback and never caches API data', () => {
  const result = configFor('https://api.example.com');
  assert.equal(result.status, 0, result.stderr);
  const config = JSON.parse(result.stdout);
  assert.equal(config.framework, 'vite');
  assert.equal(config.outputDirectory, 'dist');
  assert.match(config.buildCommand, /contracts:generate/);
  assert.match(config.buildCommand, /--filter=@erp\/web/);
  assert.deepEqual(config.rewrites, [
    { source: '/api/:path*', destination: 'https://opervia-preview-api-ali-khan12.vercel.app/api/:path*' },
    { source: '/health/ready', destination: 'https://opervia-preview-api-ali-khan12.vercel.app/health/ready' },
    { source: '/health/live', destination: 'https://opervia-preview-api-ali-khan12.vercel.app/health/live' },
    { source: '/(.*)', destination: '/index.html' },
  ]);
  for (const rule of config.headers) {
    assert.ok(
      rule.headers.some(
        (header) => header.key === 'x-vercel-enable-rewrite-caching' && header.value === '0',
      ),
    );
    assert.ok(
      rule.headers.some((header) => header.key === 'Cache-Control' && header.value === 'no-store'),
    );
  }
});
