import { NestFactory } from '@nestjs/core';
import { z } from 'zod';
import { AppModule } from '../app.ts';
import { loadConfig } from '../core/config/app-config.ts';
import { TenantProvisioningService } from '../modules/organization/public.ts';

const input = z
  .object({
    ERP_ORG_CODE: z.string().regex(/^[A-Z0-9][A-Z0-9_-]{1,31}$/),
    ERP_ORG_NAME: z.string().trim().min(1).max(200),
    ERP_CURRENCY: z.string().regex(/^[A-Z]{3}$/),
    ERP_CURRENCY_MINOR_UNITS: z
      .string()
      .regex(/^[0-4]$/)
      .transform(Number),
    ERP_TIMEZONE: z.string().trim().min(1),
    ERP_FISCAL_START_MONTH: z.coerce.number().int().min(1).max(12),
    ERP_OWNER_NAME: z.string().trim().min(1).max(120),
    ERP_OWNER_EMAIL: z.email(),
    ERP_OWNER_PASSWORD: z.string().min(12).max(128),
  })
  .safeParse(process.env);
if (!input.success)
  throw new Error(
    'Check onboarding settings: ' +
      input.error.issues.map((issue) => issue.path.join('.')).join(', '),
  );
const values = input.data;
const app = await NestFactory.createApplicationContext(AppModule.forRoot(loadConfig()), {
  logger: ['warn', 'error'],
});
try {
  const service = app.get(TenantProvisioningService, { strict: false });
  const result = await service.provision({
    code: values.ERP_ORG_CODE,
    name: values.ERP_ORG_NAME,
    baseCurrency: values.ERP_CURRENCY,
    currencyMinorUnits: values.ERP_CURRENCY_MINOR_UNITS,
    timezone: values.ERP_TIMEZONE,
    fiscalYearStartMonth: values.ERP_FISCAL_START_MONTH,
    owner: {
      email: values.ERP_OWNER_EMAIL,
      displayName: values.ERP_OWNER_NAME,
      password: values.ERP_OWNER_PASSWORD,
    },
  });
  console.log(result.created ? 'Organization provisioned.' : 'Organization already provisioned.');
} finally {
  await app.close();
}
