import { Injectable } from '@nestjs/common';
import {
  taxComponentRates,
  taxComponents,
  taxGroupComponents,
  taxGroups,
  type Database,
  type TransactionContext,
} from '@erp/db';
import { and, asc, desc, eq, gte, inArray, isNull, lte, or, sql } from 'drizzle-orm';

type Db = Database | TransactionContext;

@Injectable()
export class TaxRepository {
  listComponents(db: Db, orgId: string) {
    return db
      .select()
      .from(taxComponents)
      .where(eq(taxComponents.orgId, orgId))
      .orderBy(asc(taxComponents.code));
  }

  async getComponent(db: Db, orgId: string, id: string, lock = false) {
    const q = db
      .select()
      .from(taxComponents)
      .where(and(eq(taxComponents.orgId, orgId), eq(taxComponents.id, id)));
    const [row] = await (lock ? q.for('update') : q);
    return row ?? null;
  }

  componentsByIds(db: Db, orgId: string, ids: string[]) {
    if (!ids.length) return Promise.resolve([]);
    return db
      .select()
      .from(taxComponents)
      .where(and(eq(taxComponents.orgId, orgId), inArray(taxComponents.id, ids)));
  }

  async insertComponent(tx: TransactionContext, values: typeof taxComponents.$inferInsert) {
    const [row] = await tx.insert(taxComponents).values(values).returning();
    return row!;
  }

  async updateComponent(
    tx: TransactionContext,
    orgId: string,
    id: string,
    version: number,
    patch: Partial<typeof taxComponents.$inferInsert>,
  ) {
    const [row] = await tx
      .update(taxComponents)
      .set({ ...patch, updatedAt: new Date(), version: sql`${taxComponents.version} + 1` })
      .where(
        and(
          eq(taxComponents.orgId, orgId),
          eq(taxComponents.id, id),
          eq(taxComponents.version, version),
        ),
      )
      .returning();
    return row ?? null;
  }

  ratesFor(db: Db, orgId: string, componentIds: string[]) {
    if (!componentIds.length) return Promise.resolve([]);
    return db
      .select()
      .from(taxComponentRates)
      .where(
        and(
          eq(taxComponentRates.orgId, orgId),
          inArray(taxComponentRates.componentId, componentIds),
        ),
      )
      .orderBy(desc(taxComponentRates.effectiveFrom));
  }

  ratesOn(db: Db, orgId: string, componentIds: string[], date: string) {
    if (!componentIds.length) return Promise.resolve([]);
    return db
      .select()
      .from(taxComponentRates)
      .where(
        and(
          eq(taxComponentRates.orgId, orgId),
          inArray(taxComponentRates.componentId, componentIds),
          lte(taxComponentRates.effectiveFrom, date),
          or(isNull(taxComponentRates.effectiveTo), gte(taxComponentRates.effectiveTo, date)),
        ),
      );
  }

  async openRate(tx: TransactionContext, orgId: string, componentId: string) {
    const [row] = await tx
      .select()
      .from(taxComponentRates)
      .where(
        and(
          eq(taxComponentRates.orgId, orgId),
          eq(taxComponentRates.componentId, componentId),
          isNull(taxComponentRates.effectiveTo),
        ),
      )
      .for('update');
    return row ?? null;
  }

  async closeRate(tx: TransactionContext, id: string, effectiveTo: string) {
    await tx.update(taxComponentRates).set({ effectiveTo }).where(eq(taxComponentRates.id, id));
  }

  async insertRate(tx: TransactionContext, values: typeof taxComponentRates.$inferInsert) {
    const [row] = await tx.insert(taxComponentRates).values(values).returning();
    return row!;
  }

  // --- Groups --------------------------------------------------------------------------------
  listGroups(db: Db, orgId: string) {
    return db
      .select()
      .from(taxGroups)
      .where(eq(taxGroups.orgId, orgId))
      .orderBy(asc(taxGroups.code));
  }

  async getGroup(db: Db, orgId: string, id: string, lock = false) {
    const q = db
      .select()
      .from(taxGroups)
      .where(and(eq(taxGroups.orgId, orgId), eq(taxGroups.id, id)));
    const [row] = await (lock ? q.for('update') : q);
    return row ?? null;
  }

  async insertGroup(tx: TransactionContext, values: typeof taxGroups.$inferInsert) {
    const [row] = await tx.insert(taxGroups).values(values).returning();
    return row!;
  }

  async updateGroup(
    tx: TransactionContext,
    orgId: string,
    id: string,
    version: number,
    patch: Partial<typeof taxGroups.$inferInsert>,
  ) {
    const [row] = await tx
      .update(taxGroups)
      .set({ ...patch, updatedAt: new Date(), version: sql`${taxGroups.version} + 1` })
      .where(and(eq(taxGroups.orgId, orgId), eq(taxGroups.id, id), eq(taxGroups.version, version)))
      .returning();
    return row ?? null;
  }

  /** Group → component rows (with component data) for the given groups. */
  groupComponents(db: Db, orgId: string, groupIds: string[]) {
    if (!groupIds.length) return Promise.resolve([]);
    return db
      .select({ groupId: taxGroupComponents.groupId, component: taxComponents })
      .from(taxGroupComponents)
      .innerJoin(
        taxComponents,
        and(
          eq(taxComponents.orgId, taxGroupComponents.orgId),
          eq(taxComponents.id, taxGroupComponents.componentId),
        ),
      )
      .where(
        and(eq(taxGroupComponents.orgId, orgId), inArray(taxGroupComponents.groupId, groupIds)),
      )
      .orderBy(asc(taxComponents.code));
  }

  async replaceGroupComponents(
    tx: TransactionContext,
    orgId: string,
    groupId: string,
    componentIds: string[],
  ) {
    await tx
      .delete(taxGroupComponents)
      .where(and(eq(taxGroupComponents.orgId, orgId), eq(taxGroupComponents.groupId, groupId)));
    if (componentIds.length) {
      await tx
        .insert(taxGroupComponents)
        .values(componentIds.map((componentId) => ({ orgId, groupId, componentId })));
    }
  }
}
