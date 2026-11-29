import { Global, Module } from '@nestjs/common';
import { UnitOfWork } from '../db/unit-of-work.ts';
import { ObjectStorageService } from '../storage/object-storage.service.ts';
import { TenantSettingsService } from '../tenancy/tenant-settings.service.ts';
import { AuditService } from './audit.service.ts';
import { IdempotencyService } from './idempotency.service.ts';
import { NumberingService } from './numbering.service.ts';
import { OutboxService } from './outbox.service.ts';

/** Cross-cutting transactional infrastructure available to every feature module. */
@Global()
@Module({
  providers: [
    UnitOfWork,
    AuditService,
    IdempotencyService,
    NumberingService,
    OutboxService,
    TenantSettingsService,
    ObjectStorageService,
  ],
  exports: [
    UnitOfWork,
    AuditService,
    IdempotencyService,
    NumberingService,
    OutboxService,
    TenantSettingsService,
    ObjectStorageService,
  ],
})
export class PlatformModule {}
