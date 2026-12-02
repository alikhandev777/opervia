/** Explicit local maintenance for an existing organization; no stock or GL writes. */
import { randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { organizations, users } from '@erp/db';
import { and, eq } from 'drizzle-orm';
import { AppModule } from '../app.ts';
import { loadConfig } from '../core/config/app-config.ts';
import { UnitOfWork } from '../core/db/unit-of-work.ts';
import { PartiesService } from '../modules/parties/public.ts';
import { RolesRepository } from '../modules/roles/public.ts';

const config = loadConfig({ ...process.env, LOG_LEVEL: process.env.LOG_LEVEL ?? 'warn' });
if (config.env === 'production')
  throw new Error('Use an approved maintenance procedure in production.');
const code = process.env.POS_ORG_CODE?.trim().toUpperCase();
const email = process.env.POS_OPERATOR_EMAIL?.trim().toLowerCase();
if (!code || !email) throw new Error('Set POS_ORG_CODE and POS_OPERATOR_EMAIL.');
const app = await NestFactory.createApplicationContext(AppModule.forRoot(config), {
  logger: ['error', 'warn'],
});
try {
  const { db } = app.get(UnitOfWork, { strict: false });
  const [org] = await db
    .select()
    .from(organizations)
    .where(and(eq(organizations.code, code), eq(organizations.status, 'ACTIVE')));
  const [user] = await db
    .select()
    .from(users)
    .where(and(eq(users.emailNormalized, email), eq(users.status, 'ACTIVE')));
  if (!org || !user) throw new Error('Choose an existing active organization and operator.');
  const roles = app.get(RolesRepository, { strict: false });
  const permissions = new Set(await roles.effectivePermissions(db, org.id, user.id, null));
  const parties = app.get(PartiesService, { strict: false });
  const result = await parties.repairWalkIn({
    organizationId: org.id,
    branchId: null,
    userId: user.id,
    sessionId: randomUUID(),
    sessionExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
    permissions,
    requestId: `walk-in-${randomUUID()}`,
  });
  const customer = await app
    .get(UnitOfWork, { strict: false })
    .run((tx) => parties.customerForSale(tx, org.id, null));
  if (customer.id !== result.id || !customer.isWalkIn)
    throw new Error('Walk-in verification failed.');
  console.log(
    `[pos] Walk-in customer ${result.created ? 'created' : 'active (existing profile)'}. Organization: ${org.code}; customer: ${customer.code}. Verified through the sales lookup.`,
  );
} finally {
  await app.close();
}
