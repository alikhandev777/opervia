import { Injectable } from '@nestjs/common';
import {
  creditTerms,
  customerProfiles,
  parties,
  vendorProfiles,
  type Database,
  type TransactionContext,
} from '@erp/db';
import { and, asc, count, eq, ilike, or, sql } from 'drizzle-orm';
import { likePattern, offsetOf, type PageRequest } from '../../../core/http/pagination.ts';

type Db = Database | TransactionContext;
type Status = 'ACTIVE' | 'INACTIVE';

@Injectable()
export class PartiesRepository {
  listCreditTerms(db: Db, orgId: string) {
    return db
      .select()
      .from(creditTerms)
      .where(eq(creditTerms.orgId, orgId))
      .orderBy(asc(creditTerms.netDays), asc(creditTerms.code));
  }

  async insertCreditTerm(tx: TransactionContext, values: typeof creditTerms.$inferInsert) {
    const [row] = await tx.insert(creditTerms).values(values).returning();
    return row!;
  }

  async getParty(db: Db, orgId: string, id: string, lock = false) {
    const q = db
      .select()
      .from(parties)
      .where(and(eq(parties.orgId, orgId), eq(parties.id, id)));
    const [row] = await (lock ? q.for('update') : q);
    return row ?? null;
  }

  async insertParty(tx: TransactionContext, values: typeof parties.$inferInsert) {
    const [row] = await tx.insert(parties).values(values).returning();
    return row!;
  }

  async updateParty(
    tx: TransactionContext,
    orgId: string,
    id: string,
    version: number,
    patch: Partial<typeof parties.$inferInsert>,
  ) {
    const [row] = await tx
      .update(parties)
      .set({ ...patch, updatedAt: new Date(), version: sql`${parties.version} + 1` })
      .where(and(eq(parties.orgId, orgId), eq(parties.id, id), eq(parties.version, version)))
      .returning();
    return row ?? null;
  }

  // --- Customers -------------------------------------------------------------------------------
  async listCustomers(
    db: Db,
    orgId: string,
    filters: { status?: Status; q?: string },
    page: PageRequest,
  ) {
    const where = and(
      eq(parties.orgId, orgId),
      eq(parties.isCustomer, true),
      filters.status ? eq(parties.status, filters.status) : undefined,
      filters.q
        ? or(
            ilike(parties.name, likePattern(filters.q, 'contains')),
            ilike(parties.code, likePattern(filters.q, 'prefix')),
            ilike(parties.phone, likePattern(filters.q, 'contains')),
          )
        : undefined,
    );
    const rows = await db
      .select({ party: parties, profile: customerProfiles })
      .from(parties)
      .innerJoin(customerProfiles, eq(customerProfiles.partyId, parties.id))
      .where(where)
      .orderBy(asc(parties.name), asc(parties.id))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [total] = await db.select({ n: count() }).from(parties).where(where);
    return { rows, total: Number(total?.n ?? 0) };
  }

  async getCustomer(db: Db, orgId: string, id: string) {
    const [row] = await db
      .select({ party: parties, profile: customerProfiles })
      .from(parties)
      .innerJoin(customerProfiles, eq(customerProfiles.partyId, parties.id))
      .where(and(eq(parties.orgId, orgId), eq(parties.id, id), eq(parties.isCustomer, true)));
    return row ?? null;
  }

  async upsertCustomerProfile(
    tx: TransactionContext,
    values: typeof customerProfiles.$inferInsert,
  ) {
    const { orgId: _o, partyId: _p, ...set } = values;
    await tx
      .insert(customerProfiles)
      .values(values)
      .onConflictDoUpdate({
        target: customerProfiles.partyId,
        set: { ...set, updatedAt: new Date() },
      });
  }

  // --- Vendors ---------------------------------------------------------------------------------
  async listVendors(
    db: Db,
    orgId: string,
    filters: { status?: Status; q?: string },
    page: PageRequest,
  ) {
    const where = and(
      eq(parties.orgId, orgId),
      eq(parties.isVendor, true),
      filters.status ? eq(parties.status, filters.status) : undefined,
      filters.q
        ? or(
            ilike(parties.name, likePattern(filters.q, 'contains')),
            ilike(parties.code, likePattern(filters.q, 'prefix')),
            ilike(parties.phone, likePattern(filters.q, 'contains')),
          )
        : undefined,
    );
    const rows = await db
      .select({ party: parties, profile: vendorProfiles })
      .from(parties)
      .innerJoin(vendorProfiles, eq(vendorProfiles.partyId, parties.id))
      .where(where)
      .orderBy(asc(parties.name), asc(parties.id))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [total] = await db.select({ n: count() }).from(parties).where(where);
    return { rows, total: Number(total?.n ?? 0) };
  }

  async getVendor(db: Db, orgId: string, id: string) {
    const [row] = await db
      .select({ party: parties, profile: vendorProfiles })
      .from(parties)
      .innerJoin(vendorProfiles, eq(vendorProfiles.partyId, parties.id))
      .where(and(eq(parties.orgId, orgId), eq(parties.id, id), eq(parties.isVendor, true)));
    return row ?? null;
  }

  async upsertVendorProfile(tx: TransactionContext, values: typeof vendorProfiles.$inferInsert) {
    const { orgId: _o, partyId: _p, ...set } = values;
    await tx
      .insert(vendorProfiles)
      .values(values)
      .onConflictDoUpdate({
        target: vendorProfiles.partyId,
        set: { ...set, updatedAt: new Date() },
      });
  }

  // --- Sales integration -------------------------------------------------------------------------
  /** Customer facts for a sale; locks the customer profile (credit-limit serialisation). */
  async customerForSale(
    tx: TransactionContext,
    orgId: string,
    partyId: string,
    lock: boolean | 'share',
  ) {
    const q = tx
      .select({
        id: parties.id,
        code: parties.code,
        name: parties.name,
        status: parties.status,
        isWalkIn: parties.isWalkIn,
        legalName: parties.legalName,
        taxRegistrationNo: parties.taxRegistrationNo,
        address: sql<
          string | null
        >`nullif(concat_ws(', ', "parties"."address_line1", "parties"."address_line2", "parties"."city", "parties"."country"), '')`,
        creditLimit: customerProfiles.creditLimit,
        priceListId: customerProfiles.priceListId,
        netDays: creditTerms.netDays,
      })
      .from(parties)
      .innerJoin(customerProfiles, eq(customerProfiles.partyId, parties.id))
      .leftJoin(
        creditTerms,
        and(
          eq(creditTerms.orgId, customerProfiles.orgId),
          eq(creditTerms.id, customerProfiles.creditTermId),
        ),
      )
      .where(and(eq(parties.orgId, orgId), eq(parties.id, partyId), eq(parties.isCustomer, true)));
    const [row] = await (lock
      ? q.for(lock === 'share' ? 'share' : 'update', { of: customerProfiles })
      : q);
    return row ?? null;
  }

  /** Role and status of a party for ledger operations (payments, opening balances). */
  async ledgerParty(tx: TransactionContext, orgId: string, partyId: string) {
    const [row] = await tx
      .select({
        id: parties.id,
        code: parties.code,
        name: parties.name,
        status: parties.status,
        isCustomer: parties.isCustomer,
        isVendor: parties.isVendor,
        isWalkIn: parties.isWalkIn,
      })
      .from(parties)
      .where(and(eq(parties.orgId, orgId), eq(parties.id, partyId)));
    return row ?? null;
  }

  async walkInProfiles(tx: TransactionContext, orgId: string) {
    return tx
      .select()
      .from(parties)
      .where(and(eq(parties.orgId, orgId), eq(parties.isWalkIn, true)))
      .orderBy(asc(parties.id))
      .for('update');
  }

  async walkInId(db: Db, orgId: string) {
    const [row] = await db
      .select({ id: parties.id })
      .from(parties)
      .where(
        and(eq(parties.orgId, orgId), eq(parties.isWalkIn, true), eq(parties.status, 'ACTIVE')),
      )
      .orderBy(asc(parties.code))
      .limit(1);
    return row?.id ?? null;
  }
}
