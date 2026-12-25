import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { defineConfig, devices } from '@playwright/test';

/**
 * E2E against the real API and a real, freshly reset PostgreSQL database (spec §16).
 * Ports differ from `pnpm dev` so both can run side by side.
 * Set PLAYWRIGHT_CHANNEL=chrome or msedge to use an installed browser instead of the
 * downloaded Chromium (`pnpm exec playwright install chromium`).
 */
const root = resolve(import.meta.dirname, '../..');
const envFile = resolve(root, '.env');
const fileEnv: Record<string, string | undefined> = existsSync(envFile)
  ? parseEnv(readFileSync(envFile, 'utf8'))
  : {};
const adminUrl = process.env.TEST_DATABASE_ADMIN_URL ?? fileEnv.TEST_DATABASE_ADMIN_URL;
if (!adminUrl) throw new Error('TEST_DATABASE_ADMIN_URL is required for E2E (see .env.example).');

const e2eDatabaseUrl = new URL(adminUrl);
e2eDatabaseUrl.pathname = '/erp_e2e';

const API_PORT = 3100;
const WEB_PORT = 5174;
const WEB_ORIGIN = `http://127.0.0.1:${WEB_PORT}`;
const channel = process.env.PLAYWRIGHT_CHANNEL;
// Workers inherit the same temporary password as the seed process.
process.env.ERP_E2E_PASSWORD ??= randomUUID();

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: WEB_ORIGIN,
    trace: 'retain-on-failure',
    ...(channel ? { channel } : {}),
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], ...(channel ? { channel } : {}) } },
  ],
  webServer: [
    {
      // Reset the disposable database, seed it, grant the platform operator, then start the API.
      command:
        'node ../../packages/db/src/cli/reset-database.ts && node ../api/dist/cli/seed-dev.js && node ../api/dist/cli/grant-platform-admin.js && node ../api/dist/main.js',
      url: `http://127.0.0.1:${API_PORT}/health/ready`,
      reuseExistingServer: false,
      timeout: 120_000,
      stdout: 'pipe',
      env: {
        NODE_ENV: 'test',
        DATABASE_URL: e2eDatabaseUrl.toString(),
        SEED_ADMIN_EMAIL: 'owner@erp.example',
        SEED_ADMIN_PASSWORD: process.env.ERP_E2E_PASSWORD,
        ERP_PLATFORM_ADMIN_EMAIL: 'platform@erp.example',
        ERP_PLATFORM_ADMIN_NAME: 'Platform Operator',
        ERP_PLATFORM_ADMIN_PASSWORD: process.env.ERP_E2E_PASSWORD,
        TEST_DATABASE_ADMIN_URL: adminUrl,
        API_HOST: '127.0.0.1',
        API_PORT: String(API_PORT),
        LOG_LEVEL: 'warn',
        CSRF_SECRET: 'e2e-only-csrf-secret-0123456789abcdefghij',
        COOKIE_SECURE: 'false',
        CONTRACT_PROBE_ENABLED: 'true',
        CONTRACT_RESPONSE_VALIDATION: 'strict',
        API_DOCS_ENABLED: 'false',
      },
    },
    {
      command: `pnpm exec vite --host 127.0.0.1 --port ${WEB_PORT} --strictPort`,
      url: WEB_ORIGIN,
      reuseExistingServer: false,
      timeout: 120_000,
      env: { API_PROXY_TARGET: `http://127.0.0.1:${API_PORT}`, WEB_PORT: String(WEB_PORT) },
    },
  ],
});
