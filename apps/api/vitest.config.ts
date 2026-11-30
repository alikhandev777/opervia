import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// Only the test database admin URL is taken from the root .env; tests build their own AppConfig.
const envFile = resolve(import.meta.dirname, '../../.env');
const fileEnv = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {};
const TEST_DATABASE_ADMIN_URL =
  process.env.TEST_DATABASE_ADMIN_URL ?? fileEnv.TEST_DATABASE_ADMIN_URL ?? '';

export default defineConfig({
  // SWC emits legacy decorators + decorator metadata, which NestJS DI relies on (esbuild does not).
  plugins: [
    swc.vite({
      jsc: {
        parser: { syntax: 'typescript', decorators: true },
        transform: { legacyDecorator: true, decoratorMetadata: true },
        target: 'es2024',
      },
      module: { type: 'es6' },
    }),
  ],
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'load',
          include: ['test/load/*.load.ts'],
          env: { TEST_DATABASE_ADMIN_URL },
          testTimeout: 600_000,
          hookTimeout: 120_000,
        },
      },
      { extends: true, test: { name: 'unit', include: ['src/**/*.test.ts'] } },
      {
        extends: true,
        test: {
          name: 'integration',
          include: ['test/**/*.int.test.ts'],
          env: { TEST_DATABASE_ADMIN_URL },
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
