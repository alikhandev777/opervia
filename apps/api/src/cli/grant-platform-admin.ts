/**
 * Grants platform-administrator access (the only way to create a SaaS operator; there is no API).
 *
 *   ERP_PLATFORM_ADMIN_EMAIL=ops@example.com pnpm platform:grant-admin
 *
 * When no user has the email yet, also set ERP_PLATFORM_ADMIN_NAME and
 * ERP_PLATFORM_ADMIN_PASSWORD (12+ characters) to create one without any organization membership.
 */
import { NestFactory } from '@nestjs/core';
import { z } from 'zod';
import { AppModule } from '../app.ts';
import { loadConfig } from '../core/config/app-config.ts';
import { UnitOfWork } from '../core/db/unit-of-work.ts';
import { AuditService } from '../core/platform/audit.service.ts';
import { hashPassword } from '../core/security/password.ts';
import { PlatformAdminRepository } from '../modules/platform-admin/public.ts';
import { UsersRepository } from '../modules/users/public.ts';

const input = z
  .object({
    ERP_PLATFORM_ADMIN_EMAIL: z.email(),
    ERP_PLATFORM_ADMIN_NAME: z.string().trim().min(1).max(120).optional(),
    ERP_PLATFORM_ADMIN_PASSWORD: z.string().min(12).max(256).optional(),
  })
  .safeParse(process.env);
if (!input.success) {
  throw new Error(
    'Check platform admin settings: ' +
      input.error.issues.map((issue) => issue.path.join('.')).join(', '),
  );
}
const values = input.data;
const app = await NestFactory.createApplicationContext(AppModule.forRoot(loadConfig()), {
  logger: ['warn', 'error'],
});
try {
  const uow = app.get(UnitOfWork, { strict: false });
  const users = app.get(UsersRepository, { strict: false });
  const platform = app.get(PlatformAdminRepository, { strict: false });
  const audit = app.get(AuditService, { strict: false });
  const passwordHash = values.ERP_PLATFORM_ADMIN_PASSWORD
    ? await hashPassword(values.ERP_PLATFORM_ADMIN_PASSWORD)
    : null;
  const message = await uow.run(async (tx) => {
    let user = await users.findByEmail(tx, values.ERP_PLATFORM_ADMIN_EMAIL);
    let created = false;
    if (!user) {
      if (!values.ERP_PLATFORM_ADMIN_NAME || !passwordHash) {
        throw new Error(
          'No user has this email. Set ERP_PLATFORM_ADMIN_NAME and ERP_PLATFORM_ADMIN_PASSWORD to create one.',
        );
      }
      user = await users.insertUser(tx, {
        email: values.ERP_PLATFORM_ADMIN_EMAIL,
        displayName: values.ERP_PLATFORM_ADMIN_NAME,
        passwordHash,
      });
      created = true;
    }
    const granted = await platform.grantPlatformAdmin(tx, user.id);
    if (granted) {
      await audit.record(tx, {
        orgId: null,
        actorUserId: null,
        action: 'platform.admin_granted',
        entityType: 'user',
        entityId: user.id,
        metadata: { source: 'cli', userCreated: created },
      });
    }
    return granted
      ? `Platform administrator access granted${created ? ' to a new user' : ''}.`
      : 'The user is already a platform administrator.';
  });
  console.log(message);
} finally {
  await app.close();
}
