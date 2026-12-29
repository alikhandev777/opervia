import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  CreateTenantApplicationRequest,
  Tenant,
  TenantApplication,
  TenantApplicationList,
  TenantApplicationReceipt,
} from '@erp/contracts';
import { ExactDecimal, quoteUsagePlan } from '@erp/domain';
import { PLAN_MODULES, type TenantApplicationRow } from '@erp/db';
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
import { PlatformSettingsService } from './platform-settings.service.ts';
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
    requestedPlanId: row.requestedPlanId,
    requestedPlanName: row.requestedPlanName,
    quotedPrice: row.quotedPrice,
    quotedCurrency: row.quotedCurrency,
    hasPaymentProof: Boolean(row.proofMime && row.proofBase64),
    status: row.status as ApplicationStatus,
    decisionReason: row.decisionReason,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    organizationId: row.orgId,
    createdAt: row.createdAt.toISOString(),
    version: row.version,
  };
}

function validateProof(mime?: string, base64?: string) {
  if (!mime || !base64 || base64.length > 700000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    throw AppError.unprocessable(
      'INVALID_PAYMENT_PROOF',
      'Upload a PNG, JPEG or PDF payment proof.',
    );
  }
  const bytes = Buffer.from(base64, 'base64');
  const signatures: Record<string, string> = {
    'image/png': '89504e470d0a1a0a',
    'image/jpeg': 'ffd8ff',
    'application/pdf': '255044462d',
  };
  if (
    bytes.toString('base64') !== base64 ||
    !signatures[mime] ||
    !bytes.subarray(0, 8).toString('hex').startsWith(signatures[mime])
  ) {
    throw AppError.unprocessable(
      'INVALID_PAYMENT_PROOF',
      'The payment proof file format is invalid.',
    );
  }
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
    private readonly settings: PlatformSettingsService,
  ) {}

  async create(
    input: CreateTenantApplicationRequest,
    client: SessionClientInfo,
  ): Promise<TenantApplicationReceipt> {
    if (!isValidTimezone(input.timezone)) {
      throw AppError.unprocessable(
        'INVALID_TIMEZONE',
        `Unknown IANA timezone "${input.timezone}".`,
        [{ field: 'body.timezone', code: 'invalid', message: 'Unknown timezone.' }],
      );
    }
    const policy = await this.settings.signupPolicy();
    if (!policy.open) {
      throw new AppError(
        403,
        'SIGNUPS_DISABLED',
        'Sign-up closed',
        policy.supportEmail
          ? `New workspace sign-ups are currently closed. Contact ${policy.supportEmail} for access.`
          : 'New workspace sign-ups are currently closed.',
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
      const selected = await this.repository.getPlan(tx, input.planId, true);
      let plan = selected?.plan;
      if (plan && (plan.version !== input.planVersion || plan.supersededAt)) {
        throw AppError.conflict(
          'PLAN_CHANGED',
          'The plan changed. Return to the plans page and review it again.',
        );
      }
      if (plan?.pricingModel === 'USAGE') {
        // Price the customer's own selection from the plan's rates and snapshot it as a private
        // plan, so later edits to the template never change what this customer agreed to.
        if (
          plan.status !== 'ACTIVE' ||
          !plan.isPublic ||
          !plan.usagePricing ||
          (!plan.trialDays && !plan.paymentInstructions?.trim())
        ) {
          throw AppError.unprocessable(
            'PLAN_UNAVAILABLE',
            'This plan is not available for signup.',
          );
        }
        if (!input.selection) {
          throw AppError.unprocessable(
            'SELECTION_REQUIRED',
            'Choose modules and quantities first.',
            [{ field: 'body.selection', code: 'required', message: 'Required for this plan.' }],
          );
        }
        const quote = quoteUsagePlan(plan.usagePricing, input.selection);
        const chosen = PLAN_MODULES.filter((m) => input.selection!.modules.includes(m));
        plan = await this.repository.insertPlan(tx, {
          code: `CUS-${randomBytes(6).toString('hex').toUpperCase()}`,
          name: `${plan.name} (custom)`,
          description: plan.description,
          monthlyPrice: quote.total,
          normalPrice: null,
          billingInterval: plan.billingInterval,
          isPublic: false,
          currency: plan.currency,
          trialDays: plan.trialDays,
          paymentInstructions: plan.paymentInstructions,
          maxUsers: input.selection.maxUsers,
          maxBranches: input.selection.maxBranches,
          maxParties: input.selection.maxParties,
          maxDailyTransactions: input.selection.maxDailyTransactions,
          maxStorageMb: input.selection.maxStorageMb,
          modules: chosen,
          pricingModel: 'FIXED',
          parentPlanId: plan.id,
        });
      } else if (input.selection) {
        throw AppError.unprocessable('SELECTION_NOT_ALLOWED', 'This plan has fixed terms.');
      } else if (
        !plan ||
        plan.status !== 'ACTIVE' ||
        !plan.isPublic ||
        (!plan.trialDays &&
          (plan.monthlyPrice === null ||
            (new ExactDecimal(plan.monthlyPrice).gt(0) && !plan.paymentInstructions?.trim())))
      ) {
        throw AppError.unprocessable('PLAN_UNAVAILABLE', 'This plan is not available for signup.');
      }
      if (!plan)
        throw AppError.unprocessable('PLAN_UNAVAILABLE', 'This plan is not available for signup.');
      const instant =
        Boolean(plan.trialDays) ||
        (plan.monthlyPrice !== null && new ExactDecimal(plan.monthlyPrice).isZero());
      if (instant) {
        if (await this.repository.userExists(tx, normalizeEmail(input.ownerEmail))) {
          throw AppError.conflict(
            'ACCOUNT_EXISTS',
            'This email already has an account. Sign in or contact support.',
          );
        }
      } else {
        validateProof(input.proofMime, input.proofBase64);
      }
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
          requestedPlanId: plan.id,
          requestedPlanVersion: plan.version,
          requestedPlanName: plan.name,
          quotedPrice: plan.monthlyPrice,
          quotedCurrency: plan.currency,
          proofMime: instant ? null : (input.proofMime ?? null),
          proofBase64: instant ? null : (input.proofBase64 ?? null),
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
      if (instant) {
        const provisioned = await this.provisioning.provisionInTransaction(tx, {
          code: row.orgCode,
          name: row.orgName,
          baseCurrency: row.baseCurrency,
          timezone: row.timezone,
          owner: {
            email: row.ownerEmail,
            displayName: row.ownerDisplayName,
            passwordHash: ownerPasswordHash,
          },
        });
        if (!provisioned.created) throw codeTaken(row.orgCode);
        const account = await this.repository.lockAccount(tx, provisioned.orgId);
        if (!account) throw new Error('tenant account missing after provisioning');
        await this.repository.updateAccount(tx, provisioned.orgId, account.version, {
          planId: plan.id,
          trialEndsAt: plan.trialDays ? new Date(Date.now() + plan.trialDays * 86400000) : null,
        });
        const decided = await this.repository.decideApplication(tx, row.id, row.version, {
          status: 'APPROVED',
          decidedByUserId: null,
          decisionReason: null,
          orgId: provisioned.orgId,
        });
        if (!decided) throw AppError.staleVersion();
        await this.audit.record(tx, {
          orgId: provisioned.orgId,
          actorUserId: null,
          action: plan.trialDays ? 'platform.trial_started' : 'platform.free_plan_started',
          entityType: 'tenant_application',
          entityId: row.id,
          after: { plan: plan.code, trialDays: plan.trialDays },
        });
        return { id: row.id, status: 'APPROVED' as const };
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

  async proof(id: string) {
    const proof = await this.repository.applicationProof(this.uow.db, id);
    if (!proof || !['image/png', 'image/jpeg', 'application/pdf'].includes(proof.mime)) {
      throw AppError.notFound('Payment proof');
    }
    return {
      mime: proof.mime as 'image/png' | 'image/jpeg' | 'application/pdf',
      base64: proof.base64,
    };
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
    input: { planId: string; version: number; paymentVerified?: boolean },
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
      if (application.requestedPlanId && application.requestedPlanId !== input.planId) {
        throw AppError.unprocessable(
          'PLAN_MISMATCH',
          'Approve the plan requested by the applicant.',
        );
      }
      if (
        application.requestedPlanId &&
        (!application.proofBase64 || input.paymentVerified !== true)
      ) {
        throw AppError.unprocessable('PAYMENT_PROOF_REQUIRED', 'Payment proof is required.');
      }
      const plan = await this.repository.getPlan(tx, input.planId, true);
      if (!plan) {
        throw AppError.unprocessable('PLAN_NOT_FOUND', 'The plan does not exist.', [
          { field: 'body.planId', code: 'not_found', message: 'Unknown plan.' },
        ]);
      }
      if (
        application.requestedPlanId &&
        (plan.plan.trialDays ||
          (application.requestedPlanVersion !== null &&
            application.requestedPlanVersion !== plan.plan.version) ||
          plan.plan.monthlyPrice !== application.quotedPrice ||
          plan.plan.currency !== application.quotedCurrency)
      ) {
        throw AppError.conflict(
          'PLAN_CHANGED',
          'The plan price changed. Review the application and ask the customer to apply again.',
        );
      }
      if (plan.plan.status !== 'ACTIVE') {
        throw AppError.unprocessable('PLAN_INACTIVE', `The ${plan.plan.name} plan is inactive.`);
      }
      if (plan.plan.pricingModel === 'USAGE') {
        throw AppError.unprocessable(
          'USAGE_PLAN_NOT_ASSIGNABLE',
          "Approve the customer's own plan, not the usage template.",
        );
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
