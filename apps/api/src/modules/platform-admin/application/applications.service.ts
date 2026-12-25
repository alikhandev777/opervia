import { Injectable } from '@nestjs/common';
import type {
  Tenant,
  TenantApplication,
  TenantApplicationList,
  TenantApplicationReceipt,
} from '@erp/contracts';
import type { TenantApplicationRow } from '@erp/db';
import { isPgError, PG } from '../../../core/db/pg-errors.ts';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import type { PageRequest } from '../../../core/http/pagination.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import type { AuthContext, SessionClientInfo } from '../../../core/security/auth-context.ts';
import { hashPassword } from '../../../core/security/password.ts';
import { TenantProvisioningService } from '../../organization/public.ts';
import { normalizeEmail } from '../../users/public.ts';
import { PlatformAdminRepository } from '../infrastructure/platform-admin.repository.ts';
import { presentTenant } from './tenants.service.ts';

type ApplicationStatus = TenantApplication['status'];

/** Applications accepted per client address per hour (public endpoint abuse limit). */
const APPLICATIONS_PER_IP_PER_HOUR = 5;

function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function presentApplication(
  row: TenantApplicationRow,
  ownerAccountExists: boolean,
): TenantApplication {
  return {
    id: row.id,
    organizationCode: row.orgCode,
    organizationName: row.orgName,
    baseCurrency: row.baseCurrency,
    timezone: row.timezone,
    ownerEmail: row.ownerEmail,
    ownerDisplayName: row.ownerDisplayName,
    ownerAccountExists: Boolean(ownerAccountExists),
    status: row.status as ApplicationStatus,
    decisionReason: row.decisionReason,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    organizationId: row.orgId,
    createdAt: row.createdAt.toISOString(),
    version: row.version,
  };
}

const codeTaken = (code: string) =>
  AppError.conflict(
    'ORGANIZATION_CODE_TAKEN',
    `The workspace code "${code}" is already in use. Choose another code.`,
  );

@Injectable()
export class ApplicationsService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly repository: PlatformAdminRepository,
    private readonly provisioning: TenantProvisioningService,
    private readonly audit: AuditService,
  ) {}

  async create(
    input: {
      organizationCode: string;
      organizationName: string;
      baseCurrency: string;
      timezone: string;
      ownerEmail: string;
      ownerDisplayName: string;
      ownerPassword: string;
    },
    client: SessionClientInfo,
  ): Promise<TenantApplicationReceipt> {
    if (!isValidTimezone(input.timezone)) {
      throw AppError.unprocessable(
        'INVALID_TIMEZONE',
        `Unknown IANA timezone "${input.timezone}".`,
        [{ field: 'body.timezone', code: 'invalid', message: 'Unknown timezone.' }],
      );
    }
    const db = this.uow.db;
    const since = new Date(Date.now() - 60 * 60 * 1000);
    if (
      (await this.repository.recentApplicationsFromIp(db, client.ipAddress, since)) >=
      APPLICATIONS_PER_IP_PER_HOUR
    ) {
      throw new AppError(
        429,
        'APPLICATION_THROTTLED',
        'Too many requests',
        'Too many workspace applications from this address. Try again later.',
      );
    }
    if (await this.repository.organizationCodeExists(db, input.organizationCode)) {
      throw codeTaken(input.organizationCode);
    }
    const ownerPasswordHash = await hashPassword(input.ownerPassword);
    return this.uow.run(async (tx) => {
      let row;
      try {
        row = await this.repository.insertApplication(tx, {
          orgCode: input.organizationCode,
          orgName: input.organizationName.trim(),
          baseCurrency: input.baseCurrency,
          timezone: input.timezone,
          ownerEmail: input.ownerEmail.trim(),
          ownerEmailNormalized: normalizeEmail(input.ownerEmail),
          ownerDisplayName: input.ownerDisplayName.trim(),
          ownerPasswordHash,
          ipAddress: client.ipAddress,
        });
      } catch (error) {
        if (isPgError(error, PG.uniqueViolation, 'tenant_applications_pending_code_uq')) {
          throw codeTaken(input.organizationCode);
        }
        if (isPgError(error, PG.uniqueViolation, 'tenant_applications_pending_email_uq')) {
          throw AppError.conflict(
            'APPLICATION_PENDING',
            'An application for this email is already waiting for review.',
          );
        }
        throw error;
      }
      await this.audit.record(tx, {
        orgId: null,
        actorUserId: null,
        action: 'platform.application_received',
        entityType: 'tenant_application',
        entityId: row.id,
        after: { organizationCode: row.orgCode, organizationName: row.orgName },
      });
      return { id: row.id, status: 'PENDING' as const };
    });
  }

  async list(
    status: ApplicationStatus | undefined,
    page: PageRequest,
  ): Promise<TenantApplicationList> {
    const { rows, total } = await this.repository.listApplications(this.uow.db, status, page);
    return {
      items: rows.map((r) => presentApplication(r.application, r.ownerAccountExists)),
      ...page,
      total,
    };
  }

  approve(
    auth: AuthContext,
    id: string,
    input: { planId: string; version: number },
  ): Promise<Tenant> {
    return this.uow.run(async (tx) => {
      const locked = await this.repository.lockApplication(tx, id);
      if (!locked) throw AppError.notFound('Application');
      const application = locked.application;
      if (application.status !== 'PENDING') {
        throw AppError.unprocessable(
          'APPLICATION_NOT_PENDING',
          'The application was already decided.',
        );
      }
      if (application.version !== input.version) throw AppError.staleVersion();
      const plan = await this.repository.getPlan(tx, input.planId);
      if (!plan) {
        throw AppError.unprocessable('PLAN_NOT_FOUND', 'The plan does not exist.', [
          { field: 'body.planId', code: 'not_found', message: 'Unknown plan.' },
        ]);
      }
      if (plan.plan.status !== 'ACTIVE') {
        throw AppError.unprocessable('PLAN_INACTIVE', `The ${plan.plan.name} plan is inactive.`);
      }
      const provisioned = await this.provisioning.provisionInTransaction(tx, {
        code: application.orgCode,
        name: application.orgName,
        baseCurrency: application.baseCurrency,
        timezone: application.timezone,
        owner: {
          email: application.ownerEmail,
          displayName: application.ownerDisplayName,
          passwordHash: application.ownerPasswordHash as string,
        },
      });
      if (!provisioned.created) throw codeTaken(application.orgCode);
      // The insert trigger subscribed the new organization to the default plan.
      const account = await this.repository.lockAccount(tx, provisioned.orgId);
      if (!account) throw new Error('tenant account missing after provisioning');
      if (account.planId !== plan.plan.id) {
        await this.repository.updateAccount(tx, provisioned.orgId, account.version, {
          planId: plan.plan.id,
        });
      }
      const decided = await this.repository.decideApplication(tx, id, input.version, {
        status: 'APPROVED',
        decidedByUserId: auth.userId,
        decisionReason: null,
        orgId: provisioned.orgId,
      });
      if (!decided) throw AppError.staleVersion();
      await this.audit.record(tx, {
        orgId: provisioned.orgId,
        actorUserId: auth.userId,
        action: 'platform.application_approved',
        entityType: 'tenant_application',
        entityId: id,
        correlationId: auth.requestId ?? null,
        after: {
          organizationCode: application.orgCode,
          plan: plan.plan.code,
          ownerAccountExisted: Boolean(locked.ownerAccountExists),
        },
      });
      const tenant = await this.repository.getTenant(tx, provisioned.orgId);
      return presentTenant(tenant!);
    });
  }

  reject(
    auth: AuthContext,
    id: string,
    input: { reason: string; version: number },
  ): Promise<TenantApplication> {
    return this.uow.run(async (tx) => {
      const locked = await this.repository.lockApplication(tx, id);
      if (!locked) throw AppError.notFound('Application');
      if (locked.application.status !== 'PENDING') {
        throw AppError.unprocessable(
          'APPLICATION_NOT_PENDING',
          'The application was already decided.',
        );
      }
      if (locked.application.version !== input.version) throw AppError.staleVersion();
      const reason = input.reason.trim();
      const decided = await this.repository.decideApplication(tx, id, input.version, {
        status: 'REJECTED',
        decidedByUserId: auth.userId,
        decisionReason: reason,
        orgId: null,
      });
      if (!decided) throw AppError.staleVersion();
      await this.audit.record(tx, {
        orgId: null,
        actorUserId: auth.userId,
        action: 'platform.application_rejected',
        entityType: 'tenant_application',
        entityId: id,
        reason,
        correlationId: auth.requestId ?? null,
      });
      return presentApplication(decided, locked.ownerAccountExists);
    });
  }
}
