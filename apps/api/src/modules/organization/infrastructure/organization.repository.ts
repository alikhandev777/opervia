import { Injectable } from '@nestjs/common';
import {
  branches,
  organizationMemberships,
  organizationBranding,
  organizationSettings,
  organizations,
  userRoleAssignments,
  registers,
  warehouses,
  type Database,
  type TransactionContext,
} from '@erp/db';
import { and, asc, count, eq, inArray, sql } from 'drizzle-orm';
import { offsetOf, type PageRequest } from '../../../core/http/pagination.ts';

type Db = Database | TransactionContext;
type Status = 'ACTIVE' | 'INACTIVE';

export interface LocationFilters {
  status?: Status;
  branchId?: string;
}

@Injectable()
export class OrganizationRepository {
  async getOrganization(db: Db, orgId: string, forUpdate = false) {
    const query = db
      .select({ org: organizations, settings: organizationSettings })
      .from(organizations)
      .innerJoin(organizationSettings, eq(organizationSettings.orgId, organizations.id))
      .where(eq(organizations.id, orgId));
    const [row] = await (forUpdate ? query.for('update', { of: organizationSettings }) : query);
    return row ?? null;
  }

  async getBranding(db: Db, orgId: string) {
    const [row] = await db
      .select()
      .from(organizationBranding)
      .where(eq(organizationBranding.orgId, orgId));
    return row;
  }

  async saveBranding(
    tx: TransactionContext,
    orgId: string,
    version: number,
    patch: {
      style: typeof organizationBranding.$inferSelect.style;
      logoPng?: string | null;
    },
  ) {
    await tx.insert(organizationBranding).values({ orgId }).onConflictDoNothing();
    const [row] = await tx
      .update(organizationBranding)
      .set({ ...patch, version: sql`${organizationBranding.version} + 1` })
      .where(and(eq(organizationBranding.orgId, orgId), eq(organizationBranding.version, version)))
      .returning();
    return row;
  }

  async findByCode(db: Db, code: string) {
    const [row] = await db.select().from(organizations).where(eq(organizations.code, code));
    return row ?? null;
  }

  async initializeOrganization(
    tx: TransactionContext,
    input: {
      code: string;
      name: string;
      baseCurrency: string;
      timezone: string;
      currencyMinorUnits: number;
      fiscalYearStartMonth: number;
    },
  ) {
    const [inserted] = await tx
      .insert(organizations)
      .values({
        code: input.code,
        name: input.name,
        baseCurrency: input.baseCurrency,
        timezone: input.timezone,
      })
      .onConflictDoNothing({ target: organizations.code })
      .returning();
    const org = inserted ?? (await this.findByCode(tx, input.code));
    if (!org) throw new Error('organization initialization failed');
    // Phase 0 tenants have only the root row. Claim settings in the same transaction
    // as their first owner, locations and ledger, including when two seed runs overlap.
    const [settings] = await tx
      .insert(organizationSettings)
      .values({
        orgId: org.id,
        currencyMinorUnits: input.currencyMinorUnits,
        fiscalYearStartMonth: input.fiscalYearStartMonth,
      })
      .onConflictDoNothing({ target: organizationSettings.orgId })
      .returning({ orgId: organizationSettings.orgId });
    return { org, initialized: Boolean(settings) };
  }

  async updateOrganization(
    tx: TransactionContext,
    orgId: string,
    version: number,
    patch: { name?: string; timezone?: string },
  ) {
    const [row] = await tx
      .update(organizations)
      .set({ ...patch, updatedAt: new Date(), version: sql`${organizations.version} + 1` })
      .where(and(eq(organizations.id, orgId), eq(organizations.version, version)))
      .returning();
    return row ?? null;
  }

  /** Platform-administration switch: INACTIVE removes member access (suspension). */
  async setOrganizationStatus(tx: TransactionContext, orgId: string, status: Status) {
    const [row] = await tx
      .update(organizations)
      .set({ status, updatedAt: new Date(), version: sql`${organizations.version} + 1` })
      .where(eq(organizations.id, orgId))
      .returning();
    return row ?? null;
  }

  async updateSettings(
    tx: TransactionContext,
    orgId: string,
    patch: Partial<{
      currencyMinorUnits: number;
      roundingMode: string;
      fiscalYearStartMonth: number;
      locale: string;
    }>,
  ) {
    if (!Object.keys(patch).length) return;
    await tx
      .update(organizationSettings)
      .set({ ...patch, updatedAt: new Date(), version: sql`${organizationSettings.version} + 1` })
      .where(eq(organizationSettings.orgId, orgId));
  }

  /** Active organization summaries for session/membership display. */
  orgSummaries(db: Db, ids: string[]) {
    if (!ids.length) return Promise.resolve([]);
    return db
      .select({
        id: organizations.id,
        code: organizations.code,
        name: organizations.name,
        baseCurrency: organizations.baseCurrency,
        currencyMinorUnits: organizationSettings.currencyMinorUnits,
        timezone: organizations.timezone,
      })
      .from(organizations)
      .innerJoin(organizationSettings, eq(organizationSettings.orgId, organizations.id))
      .where(and(inArray(organizations.id, ids), eq(organizations.status, 'ACTIVE')))
      .orderBy(asc(organizations.name));
  }

  async hasActiveMember(db: Db, orgId: string, userId: string) {
    const [org] = await db
      .select({ id: organizations.id })
      .from(organizations)
      .innerJoin(organizationSettings, eq(organizationSettings.orgId, organizations.id))
      .innerJoin(organizationMemberships, eq(organizationMemberships.orgId, organizations.id))
      .where(
        and(
          eq(organizations.id, orgId),
          eq(organizations.status, 'ACTIVE'),
          eq(organizationMemberships.userId, userId),
          eq(organizationMemberships.status, 'ACTIVE'),
        ),
      );
    return Boolean(org);
  }

  activeBranches(db: Db, orgIds: string[], userId: string) {
    if (!orgIds.length) return Promise.resolve([]);
    return db
      .select({ id: branches.id, orgId: branches.orgId, code: branches.code, name: branches.name })
      .from(branches)
      .where(
        and(
          inArray(branches.orgId, orgIds),
          eq(branches.status, 'ACTIVE'),
          sql`exists (
        select 1 from ${userRoleAssignments}
        where ${userRoleAssignments.orgId} = ${branches.orgId}
          and ${userRoleAssignments.userId} = ${userId}
          and (${userRoleAssignments.branchId} is null or ${userRoleAssignments.branchId} = ${branches.id})
      )`,
        ),
      )
      .orderBy(asc(branches.code));
  }

  // --- Branches -----------------------------------------------------------------------------
  async listBranches(db: Db, orgId: string, filters: LocationFilters, page: PageRequest) {
    const where = and(
      eq(branches.orgId, orgId),
      filters.status ? eq(branches.status, filters.status) : undefined,
    );
    const rows = await db
      .select()
      .from(branches)
      .where(where)
      .orderBy(asc(branches.code))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [totalRow] = await db.select({ n: count() }).from(branches).where(where);
    return { rows, total: Number(totalRow?.n ?? 0) };
  }

  async getBranch(db: Db, orgId: string, id: string) {
    const [row] = await db
      .select()
      .from(branches)
      .where(and(eq(branches.orgId, orgId), eq(branches.id, id)));
    return row ?? null;
  }

  async insertBranch(tx: TransactionContext, orgId: string, input: { code: string; name: string }) {
    const [row] = await tx
      .insert(branches)
      .values({ orgId, code: input.code, name: input.name.trim() })
      .returning();
    return row!;
  }

  async updateBranch(
    tx: TransactionContext,
    orgId: string,
    id: string,
    version: number,
    patch: { name?: string; status?: Status },
  ) {
    const [row] = await tx
      .update(branches)
      .set({ ...patch, updatedAt: new Date(), version: sql`${branches.version} + 1` })
      .where(and(eq(branches.orgId, orgId), eq(branches.id, id), eq(branches.version, version)))
      .returning();
    return row ?? null;
  }

  // --- Warehouses ---------------------------------------------------------------------------
  async listWarehouses(db: Db, orgId: string, filters: LocationFilters, page: PageRequest) {
    const where = and(
      eq(warehouses.orgId, orgId),
      filters.status ? eq(warehouses.status, filters.status) : undefined,
      filters.branchId ? eq(warehouses.branchId, filters.branchId) : undefined,
    );
    const rows = await db
      .select()
      .from(warehouses)
      .where(where)
      .orderBy(asc(warehouses.code))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [totalRow] = await db.select({ n: count() }).from(warehouses).where(where);
    return { rows, total: Number(totalRow?.n ?? 0) };
  }

  async getWarehouse(db: Db, orgId: string, id: string) {
    const [row] = await db
      .select()
      .from(warehouses)
      .where(and(eq(warehouses.orgId, orgId), eq(warehouses.id, id)));
    return row ?? null;
  }

  async insertWarehouse(
    tx: TransactionContext,
    orgId: string,
    input: { branchId: string; code: string; name: string },
  ) {
    const [row] = await tx
      .insert(warehouses)
      .values({ orgId, branchId: input.branchId, code: input.code, name: input.name.trim() })
      .returning();
    return row!;
  }

  async updateWarehouse(
    tx: TransactionContext,
    orgId: string,
    id: string,
    version: number,
    patch: { name?: string; status?: Status },
  ) {
    const [row] = await tx
      .update(warehouses)
      .set({ ...patch, updatedAt: new Date(), version: sql`${warehouses.version} + 1` })
      .where(
        and(eq(warehouses.orgId, orgId), eq(warehouses.id, id), eq(warehouses.version, version)),
      )
      .returning();
    return row ?? null;
  }

  // --- Registers ----------------------------------------------------------------------------
  async listRegisters(db: Db, orgId: string, filters: LocationFilters, page: PageRequest) {
    const where = and(
      eq(registers.orgId, orgId),
      filters.status ? eq(registers.status, filters.status) : undefined,
      filters.branchId ? eq(registers.branchId, filters.branchId) : undefined,
    );
    const rows = await db
      .select()
      .from(registers)
      .where(where)
      .orderBy(asc(registers.code))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [totalRow] = await db.select({ n: count() }).from(registers).where(where);
    return { rows, total: Number(totalRow?.n ?? 0) };
  }

  async getRegister(db: Db, orgId: string, id: string) {
    const [row] = await db
      .select()
      .from(registers)
      .where(and(eq(registers.orgId, orgId), eq(registers.id, id)));
    return row ?? null;
  }

  async insertRegister(
    tx: TransactionContext,
    orgId: string,
    input: { branchId: string; warehouseId: string; code: string; name: string },
  ) {
    const [row] = await tx
      .insert(registers)
      .values({ orgId, ...input, name: input.name.trim() })
      .returning();
    return row!;
  }

  async updateRegister(
    tx: TransactionContext,
    orgId: string,
    id: string,
    version: number,
    patch: { name?: string; status?: Status },
  ) {
    const [row] = await tx
      .update(registers)
      .set({ ...patch, updatedAt: new Date(), version: sql`${registers.version} + 1` })
      .where(and(eq(registers.orgId, orgId), eq(registers.id, id), eq(registers.version, version)))
      .returning();
    return row ?? null;
  }
}
