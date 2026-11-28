import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.int.test.ts'],
    env: loadEnv('test', '../..', ''),
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
