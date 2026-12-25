import { Inject, Injectable } from '@nestjs/common';
import type { Branch, Organization, Register, Warehouse } from '@erp/contracts';
import type {
  BranchRow,
  OrganizationRow,
  RegisterRow,
  TransactionContext,
  WarehouseRow,
} from '@erp/db';
import { isPgError, PG } from '../../../core/db/pg-errors.ts';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import type { Page, PageRequest } from '../../../core/http/pagination.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import {
  TENANT_ENTITLEMENTS,
  type TenantEntitlements,
} from '../../../core/tenancy/tenant-entitlements.ts';
import { JournalsRepository } from '../../accounting/public.ts';
import {
  type LocationFilters,
  OrganizationRepository,
} from '../infrastructure/organization.repository.ts';

type Status = 'ACTIVE' | 'INACTIVE';
type SettingsRow = NonNullable<
  Awaited<ReturnType<OrganizationRepository['getOrganization']>>
>['settings'];

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function presentOrganization(org: OrganizationRow, settings: SettingsRow): Organization {
  return {
    id: org.id,
    code: org.code,
    name: org.name,
    baseCurrency: org.baseCurrency,
    timezone: org.timezone,
    status: org.status as Status,
    settings: {
      currencyMinorUnits: settings.currencyMinorUnits,
      roundingMode: settings.roundingMode as Organization['settings']['roundingMode'],
      fiscalYearStartMonth: settings.fiscalYearStartMonth,
      locale: settings.locale,
    },
    version: org.version,
  };
}

const presentBranch = (r: BranchRow): Branch => ({
  id: r.id,
  code: r.code,
  name: r.name,
  status: r.status as Status,
  createdAt: r.createdAt.toISOString(),
  version: r.version,
});
const presentWarehouse = (r: WarehouseRow): Warehouse => ({
  ...presentBranch(r),
  branchId: r.branchId,
});
const presentRegister = (r: RegisterRow): Register => ({
  ...presentBranch(r),
  branchId: r.branchId,
  warehouseId: r.warehouseId,
});

function duplicateCode(error: unknown, constraint: string, code: string): void {
  if (isPgError(error, PG.uniqueViolation, constraint)) {
    throw AppError.conflict('DUPLICATE_CODE', `Code "${code}" is already used.`);
  }
}

@Injectable()
export class OrganizationService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly repository: OrganizationRepository,
    private readonly journals: JournalsRepository,
    private readonly audit: AuditService,
    @Inject(TENANT_ENTITLEMENTS) private readonly entitlements: TenantEntitlements,
  ) {}

  private async auditChange(
    tx: TransactionContext,
    auth: OrgAuthContext,
    action: string,
    entityType: string,
    entityId: string,
    before: unknown,
    after: unknown,
  ) {
    await this.audit.record(tx, {
      orgId: auth.organizationId,
      actorUserId: auth.userId,
      action,
      entityType,
      entityId,
      correlationId: auth.requestId ?? null,
      before: (before ?? null) as Record<string, unknown> | null,
      after: (after ?? null) as Record<string, unknown> | null,
    });
  }

  async getOrganization(auth: OrgAuthContext): Promise<Organization> {
    const row = await this.repository.getOrganization(this.uow.db, auth.organizationId);
    if (!row) throw AppError.notFound('Organization');
    return presentOrganization(row.org, row.settings);
  }

  updateOrganization(
    auth: OrgAuthContext,
    input: {
      name?: string;
      timezone?: string;
      settings?: Partial<{
        currencyMinorUnits: number;
        roundingMode: string;
        fiscalYearStartMonth: number;
        locale: string;
      }>;
      version: number;
    },
  ): Promise<Organization> {
    return this.uow.run(async (tx) => {
      const before = await this.repository.getOrganization(tx, auth.organizationId, true);
      if (!before) throw AppError.notFound('Organization');
      if (input.timezone !== undefined && !isValidTimezone(input.timezone)) {
        throw AppError.unprocessable(
          'INVALID_TIMEZONE',
          `Unknown IANA timezone "${input.timezone}".`,
        );
      }
      const settings = input.settings ?? {};
      if (
        settings.currencyMinorUnits !== undefined &&
        settings.currencyMinorUnits !== before.settings.currencyMinorUnits &&
        (await this.journals.hasPostedEntries(tx, auth.organizationId))
      ) {
        throw AppError.unprocessable(
          'SETTINGS_LOCKED_AFTER_POSTING',
          'Currency minor units cannot change after the first posted journal.',
        );
      }
      const updated = await this.repository.updateOrganization(
        tx,
        auth.organizationId,
        input.version,
        {
          ...(input.name !== undefined ? { name: input.name.trim() } : {}),
          ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
        },
      );
      if (!updated) throw AppError.staleVersion();
      await this.repository.updateSettings(tx, auth.organizationId, settings);
      const after = (await this.repository.getOrganization(tx, auth.organizationId))!;
      const result = presentOrganization(after.org, after.settings);
      await this.auditChange(
        tx,
        auth,
        'organization.updated',
        'organization',
        auth.organizationId,
        presentOrganization(before.org, before.settings),
        result,
      );
      return result;
    });
  }

  // --- Branches -----------------------------------------------------------------------------
  async listBranches(
    auth: OrgAuthContext,
    filters: LocationFilters,
    page: PageRequest,
  ): Promise<Page<Branch>> {
    const { rows, total } = await this.repository.listBranches(
      this.uow.db,
      auth.organizationId,
      filters,
      page,
    );
    return { items: rows.map(presentBranch), ...page, total };
  }

  async getBranch(auth: OrgAuthContext, id: string): Promise<Branch> {
    const row = await this.repository.getBranch(this.uow.db, auth.organizationId, id);
    if (!row) throw AppError.notFound('Branch');
    return presentBranch(row);
  }

  createBranch(auth: OrgAuthContext, input: { code: string; name: string }): Promise<Branch> {
    return this.uow.run(async (tx) => {
      await this.entitlements.assertCapacity(tx, auth.organizationId, 'branches');
      let row;
      try {
        row = await this.repository.insertBranch(tx, auth.organizationId, input);
      } catch (error) {
        duplicateCode(error, 'branches_org_code_uq', input.code);
        throw error;
      }
      await this.auditChange(
        tx,
        auth,
        'branch.created',
        'branch',
        row.id,
        null,
        presentBranch(row),
      );
      return presentBranch(row);
    });
  }

  updateBranch(
    auth: OrgAuthContext,
    id: string,
    input: { name?: string; status?: Status; version: number },
  ): Promise<Branch> {
    return this.uow.run(async (tx) => {
      const before = await this.repository.getBranch(tx, auth.organizationId, id);
      if (!before) throw AppError.notFound('Branch');
      if (input.status === 'ACTIVE' && before.status !== 'ACTIVE') {
        await this.entitlements.assertCapacity(tx, auth.organizationId, 'branches');
      }
      const { version, ...patch } = input;
      const row = await this.repository.updateBranch(tx, auth.organizationId, id, version, patch);
      if (!row) throw AppError.staleVersion();
      await this.auditChange(
        tx,
        auth,
        'branch.updated',
        'branch',
        id,
        presentBranch(before),
        presentBranch(row),
      );
      return presentBranch(row);
    });
  }

  // --- Warehouses ---------------------------------------------------------------------------
  async listWarehouses(
    auth: OrgAuthContext,
    filters: LocationFilters,
    page: PageRequest,
  ): Promise<Page<Warehouse>> {
    const { rows, total } = await this.repository.listWarehouses(
      this.uow.db,
      auth.organizationId,
      filters,
      page,
    );
    return { items: rows.map(presentWarehouse), ...page, total };
  }

  async getWarehouse(auth: OrgAuthContext, id: string): Promise<Warehouse> {
    const row = await this.repository.getWarehouse(this.uow.db, auth.organizationId, id);
    if (!row) throw AppError.notFound('Warehouse');
    return presentWarehouse(row);
  }

  createWarehouse(
    auth: OrgAuthContext,
    input: { branchId: string; code: string; name: string },
  ): Promise<Warehouse> {
    return this.uow.run(async (tx) => {
      let row;
      try {
        row = await this.repository.insertWarehouse(tx, auth.organizationId, input);
      } catch (error) {
        duplicateCode(error, 'warehouses_org_code_uq', input.code);
        if (isPgError(error, PG.foreignKeyViolation, 'warehouses_branch_fk')) {
          throw AppError.unprocessable(
            'BRANCH_NOT_FOUND',
            'The branch does not exist in this organization.',
          );
        }
        throw error;
      }
      await this.auditChange(
        tx,
        auth,
        'warehouse.created',
        'warehouse',
        row.id,
        null,
        presentWarehouse(row),
      );
      return presentWarehouse(row);
    });
  }

  updateWarehouse(
    auth: OrgAuthContext,
    id: string,
    input: { name?: string; status?: Status; version: number },
  ): Promise<Warehouse> {
    return this.uow.run(async (tx) => {
      const before = await this.repository.getWarehouse(tx, auth.organizationId, id);
      if (!before) throw AppError.notFound('Warehouse');
      const { version, ...patch } = input;
      const row = await this.repository.updateWarehouse(
        tx,
        auth.organizationId,
        id,
        version,
        patch,
      );
      if (!row) throw AppError.staleVersion();
      await this.auditChange(
        tx,
        auth,
        'warehouse.updated',
        'warehouse',
        id,
        presentWarehouse(before),
        presentWarehouse(row),
      );
      return presentWarehouse(row);
    });
  }

  // --- Registers ----------------------------------------------------------------------------
  async listRegisters(
    auth: OrgAuthContext,
    filters: LocationFilters,
    page: PageRequest,
  ): Promise<Page<Register>> {
    const { rows, total } = await this.repository.listRegisters(
      this.uow.db,
      auth.organizationId,
      filters,
      page,
    );
    return { items: rows.map(presentRegister), ...page, total };
  }

  async getRegister(auth: OrgAuthContext, id: string): Promise<Register> {
    const row = await this.repository.getRegister(this.uow.db, auth.organizationId, id);
    if (!row) throw AppError.notFound('Register');
    return presentRegister(row);
  }

  createRegister(
    auth: OrgAuthContext,
    input: { branchId: string; warehouseId: string; code: string; name: string },
  ): Promise<Register> {
    return this.uow.run(async (tx) => {
      let row;
      try {
        row = await this.repository.insertRegister(tx, auth.organizationId, input);
      } catch (error) {
        duplicateCode(error, 'registers_org_code_uq', input.code);
        if (isPgError(error, PG.foreignKeyViolation, 'registers_warehouse_fk')) {
          throw AppError.unprocessable(
            'WAREHOUSE_NOT_IN_BRANCH',
            'The warehouse must exist and belong to the same branch as the register.',
          );
        }
        throw error;
      }
      await this.auditChange(
        tx,
        auth,
        'register.created',
        'register',
        row.id,
        null,
        presentRegister(row),
      );
      return presentRegister(row);
    });
  }

  updateRegister(
    auth: OrgAuthContext,
    id: string,
    input: { name?: string; status?: Status; version: number },
  ): Promise<Register> {
    return this.uow.run(async (tx) => {
      const before = await this.repository.getRegister(tx, auth.organizationId, id);
      if (!before) throw AppError.notFound('Register');
      const { version, ...patch } = input;
      const row = await this.repository.updateRegister(tx, auth.organizationId, id, version, patch);
      if (!row) throw AppError.staleVersion();
      await this.auditChange(
        tx,
        auth,
        'register.updated',
        'register',
        id,
        presentRegister(before),
        presentRegister(row),
      );
      return presentRegister(row);
    });
  }
}
