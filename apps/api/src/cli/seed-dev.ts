/**
 * Development seed: provisions the DEMO organization through the real TenantProvisioningService
 * (same code path as production provisioning). Idempotent. Refuses NODE_ENV=production.
 *   SEED_ADMIN_EMAIL     (default admin@demo.local)
 *   SEED_ADMIN_PASSWORD  (required, 12+ characters; development only)
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.ts';
import { loadConfig } from '../core/config/app-config.ts';
import { TenantProvisioningService } from '../modules/organization/public.ts';

const config = loadConfig({ ...process.env, LOG_LEVEL: process.env.LOG_LEVEL ?? 'warn' });
if (config.env === 'production') {
  console.error('[seed] refusing to seed development data when NODE_ENV=production');
  process.exit(1);
}
const password = process.env.SEED_ADMIN_PASSWORD;
if (!password || password.length < 12) {
  console.error('[seed] SEED_ADMIN_PASSWORD (12+ characters) is required');
  process.exit(1);
}
const email = process.env.SEED_ADMIN_EMAIL ?? 'admin@demo.local';

const app = await NestFactory.createApplicationContext(AppModule.forRoot(config), {
  logger: ['error', 'warn'],
});
try {
  const provisioning = app.get(TenantProvisioningService, { strict: false });
  const result = await provisioning.provision({
    code: 'DEMO',
    name: 'Demo Retail (Development)',
    baseCurrency: 'PKR',
    timezone: 'Asia/Karachi',
    owner: { email, displayName: 'Demo Administrator', password },
  });
  console.warn(
    result.created
      ? `[seed] provisioned DEMO organization; sign in as ${email}`
      : '[seed] DEMO organization already exists; nothing to do',
  );
} finally {
  await app.close();
}
