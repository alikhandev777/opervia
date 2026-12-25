import { Injectable } from '@nestjs/common';
import type { TransactionContext } from '@erp/db';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import { AccountingProvisioningService } from '../../accounting/public.ts';
import { CatalogMastersService } from '../../catalog/public.ts';
import { PartiesService } from '../../parties/public.ts';
import { RolesService } from '../../roles/public.ts';
import { TreasuryService } from '../../treasury/public.ts';
import { HrService } from '../../hr/public.ts';
import { UsersService } from '../../users/public.ts';
import { OrganizationRepository } from '../infrastructure/organization.repository.ts';
import { isValidTimezone } from './organization.service.ts';

export interface ProvisionTenantInput {
  code: string;
  name: string;
  baseCurrency: string;
  timezone: string;
  currencyMinorUnits?: number;
  fiscalYearStartMonth?: number;
  /** Fiscal year to create; defaults to the year containing today (from fiscalYearStartMonth). */
  fiscalYear?: { code: string; startDate: string };
  /** Applications store only the Argon2id hash, so the owner may carry it instead of a password. */
  owner: { email: string; displayName: string } & ({ password: string } | { passwordHash: string });
}

export interface ProvisionedTenant {
  orgId: string;
  ownerUserId: string;
  branchId: string;
  warehouseId: string;
  registerId: string;
  created: true;
}

function defaultFiscalYear(startMonth: number, timezone: string) {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: timezone,
    year: 'numeric',
    month: 'numeric',
  }).formatToParts(new Date());
  const localYear = Number(parts.find((part) => part.type === 'year')!.value);
  const localMonth = Number(parts.find((part) => part.type === 'month')!.value);
  const year = localMonth >= startMonth ? localYear : localYear - 1;
  const startDate = `${year}-${String(startMonth).padStart(2, '0')}-01`;
  return {
    code: startMonth === 1 ? `FY${year}` : `FY${year}-${String((year + 1) % 100).padStart(2, '0')}`,
    startDate,
  };
}

/**
 * Creates a complete, usable organization in ONE transaction: organization + settings, a default
 * branch/warehouse/register, system roles, the owner (membership + owner role), the template chart
 * of accounts with posting key mappings, and the first fiscal year. Idempotent by organization code.
 * Platform-level use case: exposed through the CLI only in Phase 1 (no public API).
 */
@Injectable()
export class TenantProvisioningService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly repository: OrganizationRepository,
    private readonly roles: RolesService,
    private readonly users: UsersService,
    private readonly accounting: AccountingProvisioningService,
    private readonly catalog: CatalogMastersService,
    private readonly parties: PartiesService,
    private readonly treasury: TreasuryService,
    private readonly hr: HrService,
    private readonly audit: AuditService,
  ) {}

  provision(
    input: ProvisionTenantInput,
  ): Promise<ProvisionedTenant | { orgId: string; created: false }> {
    if (!isValidTimezone(input.timezone)) {
      return Promise.reject(
        AppError.unprocessable('INVALID_TIMEZONE', `Unknown timezone ${input.timezone}`),
      );
    }
    return this.uow.run((tx) => this.provisionInTransaction(tx, input));
  }

  /**
   * Same as provision(), inside the caller's transaction (platform approval records its decision
   * atomically with the new organization). Returns created: false when the code already exists.
   */
  async provisionInTransaction(
    tx: TransactionContext,
    input: ProvisionTenantInput,
  ): Promise<ProvisionedTenant | { orgId: string; created: false }> {
    if (!isValidTimezone(input.timezone)) {
      throw AppError.unprocessable('INVALID_TIMEZONE', `Unknown timezone ${input.timezone}`);
    }
    {
      const startMonth = input.fiscalYearStartMonth ?? 1;
      const { org, initialized } = await this.repository.initializeOrganization(tx, {
        code: input.code,
        name: input.name,
        baseCurrency: input.baseCurrency,
        timezone: input.timezone,
        currencyMinorUnits: input.currencyMinorUnits ?? 2,
        fiscalYearStartMonth: startMonth,
      });
      if (!initialized) return { orgId: org.id, created: false };
      const branch = await this.repository.insertBranch(tx, org.id, {
        code: 'MAIN',
        name: 'Main branch',
      });
      const warehouse = await this.repository.insertWarehouse(tx, org.id, {
        branchId: branch.id,
        code: 'MAIN',
        name: 'Main warehouse',
      });
      const register = await this.repository.insertRegister(tx, org.id, {
        branchId: branch.id,
        warehouseId: warehouse.id,
        code: 'POS-01',
        name: 'Register 1',
      });
      const roleIds = await this.roles.provisionSystemRoles(tx, org.id);
      const ownerUserId = await this.users.provisionOwner(
        tx,
        org.id,
        input.owner,
        roleIds.get('owner') as string,
      );
      const fiscalYear = input.fiscalYear ?? defaultFiscalYear(startMonth, org.timezone);
      await this.accounting.provision(tx, org.id, {
        fiscalYearCode: fiscalYear.code,
        fiscalYearStart: fiscalYear.startDate,
      });
      await this.catalog.provisionDefaults(tx, org.id);
      await this.parties.provisionDefaults(tx, org.id);
      await this.treasury.provisionDefaults(tx, org.id);
      await this.hr.provisionDefaults(tx, org.id);
      await this.audit.record(tx, {
        orgId: org.id,
        actorUserId: null,
        action: 'organization.provisioned',
        entityType: 'organization',
        entityId: org.id,
        after: {
          code: org.code,
          name: org.name,
          baseCurrency: org.baseCurrency,
          fiscalYear: fiscalYear.code,
        },
      });
      return {
        orgId: org.id,
        ownerUserId,
        branchId: branch.id,
        warehouseId: warehouse.id,
        registerId: register.id,
        created: true,
      };
    }
  }
}
