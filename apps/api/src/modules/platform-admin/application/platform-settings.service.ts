import { Injectable } from '@nestjs/common';
import type { PlatformSettings, UpdatePlatformSettingsRequest } from '@erp/contracts';
import type { PlatformSettingsRow } from '@erp/db';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import type { AuthContext } from '../../../core/security/auth-context.ts';
import { PlatformOperationsRepository } from '../infrastructure/platform-operations.repository.ts';

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function present(row: PlatformSettingsRow): PlatformSettings {
  return {
    signupsEnabled: row.signupsEnabled,
    supportEmail: row.supportEmail,
    updatedAt: row.updatedAt.toISOString(),
    version: row.version,
  };
}

@Injectable()
export class PlatformSettingsService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly repository: PlatformOperationsRepository,
    private readonly audit: AuditService,
  ) {}

  async get(): Promise<PlatformSettings> {
    const row = await this.repository.getSettings(this.uow.db);
    if (!row) throw AppError.notFound('Platform settings');
    return present(row);
  }

  /** Whether public workspace sign-up is open, with the contact shown when it is closed. */
  async signupPolicy(): Promise<{ open: boolean; supportEmail: string | null }> {
    const row = await this.repository.getSettings(this.uow.db);
    return { open: row?.signupsEnabled ?? true, supportEmail: row?.supportEmail ?? null };
  }

  update(auth: AuthContext, input: UpdatePlatformSettingsRequest): Promise<PlatformSettings> {
    const supportEmail = input.supportEmail?.trim() || null;
    if (supportEmail && !EMAIL.test(supportEmail)) {
      throw AppError.unprocessable('INVALID_SUPPORT_EMAIL', 'Enter a valid support email.', [
        { field: 'body.supportEmail', code: 'invalid', message: 'Not a valid email address.' },
      ]);
    }
    return this.uow.run(async (tx) => {
      const current = await this.repository.lockSettings(tx);
      if (!current) throw AppError.notFound('Platform settings');
      if (current.version !== input.version) throw AppError.staleVersion();
      const row = await this.repository.updateSettings(tx, {
        signupsEnabled: input.signupsEnabled,
        supportEmail,
        updatedByUserId: auth.userId,
      });
      await this.audit.record(tx, {
        orgId: null,
        actorUserId: auth.userId,
        action: 'platform.settings_updated',
        entityType: 'platform_settings',
        entityId: 'singleton',
        correlationId: auth.requestId ?? null,
        before: { ...present(current) },
        after: { ...present(row) },
      });
      return present(row);
    });
  }
}
