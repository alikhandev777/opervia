import { Injectable } from '@nestjs/common';
import {
  fiscalPeriods,
  fiscalYears,
  type Database,
  type FiscalPeriodRow,
  type FiscalYearRow,
  type TransactionContext,
} from '@erp/db';
import { and, asc, count, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { offsetOf, type PageRequest } from '../../../core/http/pagination.ts';

type Db = Database | TransactionContext;

export interface PeriodWithYear extends FiscalPeriodRow {
  fiscalYearCode: string;
  fiscalYearStatus: string;
}

@Injectable()
export class FiscalRepository {
  async listYears(db: Db, orgId: string, page: PageRequest) {
    const years = await db
      .select()
      .from(fiscalYears)
      .where(eq(fiscalYears.orgId, orgId))
      .orderBy(desc(fiscalYears.startDate))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [totalRow] = await db
      .select({ n: count() })
      .from(fiscalYears)
      .where(eq(fiscalYears.orgId, orgId));
    const periods = years.length
      ? await db
          .select()
          .from(fiscalPeriods)
          .where(
            and(
              eq(fiscalPeriods.orgId, orgId),
              inArray(
                fiscalPeriods.fiscalYearId,
                years.map((y) => y.id),
              ),
            ),
          )
          .orderBy(asc(fiscalPeriods.periodNo))
      : [];
    return { years, periods, total: Number(totalRow?.n ?? 0) };
  }

  async getYear(db: Db, orgId: string, id: string) {
    const [year] = await db
      .select()
      .from(fiscalYears)
      .where(and(eq(fiscalYears.orgId, orgId), eq(fiscalYears.id, id)));
    if (!year) return null;
    const periods = await db
      .select()
      .from(fiscalPeriods)
      .where(and(eq(fiscalPeriods.orgId, orgId), eq(fiscalPeriods.fiscalYearId, id)))
      .orderBy(asc(fiscalPeriods.periodNo));
    return { year, periods };
  }

  async insertYear(
    tx: TransactionContext,
    orgId: string,
    year: { code: string; startDate: string; endDate: string },
    periods: { periodNo: number; startDate: string; endDate: string }[],
  ): Promise<FiscalYearRow> {
    const [row] = await tx
      .insert(fiscalYears)
      .values({ orgId, ...year })
      .returning();
    if (!row) throw new Error('fiscal year insert failed');
    await tx
      .insert(fiscalPeriods)
      .values(periods.map((p) => ({ orgId, fiscalYearId: row.id, ...p })));
    return row;
  }

  /**
   * Period containing a business date. `share` lock for postings (concurrent postings proceed,
   * period close waits); `update` lock for status changes.
   */
  async periodForDate(
    tx: TransactionContext,
    orgId: string,
    date: string,
  ): Promise<PeriodWithYear | null> {
    const [row] = await tx
      .select({ period: fiscalPeriods, fiscalYearCode: fiscalYears.code, fiscalYearStatus: fiscalYears.status })
      .from(fiscalPeriods)
      .innerJoin(
        fiscalYears,
        and(
          eq(fiscalYears.orgId, fiscalPeriods.orgId),
          eq(fiscalYears.id, fiscalPeriods.fiscalYearId),
        ),
      )
      .where(
        and(
          eq(fiscalPeriods.orgId, orgId),
          lte(fiscalPeriods.startDate, date),
          gte(fiscalPeriods.endDate, date),
        ),
      )
      .for('share', { of: fiscalPeriods });
    return row ? { ...row.period, fiscalYearCode: row.fiscalYearCode, fiscalYearStatus: row.fiscalYearStatus } : null;
  }

  async lockPeriod(
    tx: TransactionContext,
    orgId: string,
    id: string,
  ): Promise<FiscalPeriodRow | null> {
    const [row] = await tx
      .select()
      .from(fiscalPeriods)
      .where(and(eq(fiscalPeriods.orgId, orgId), eq(fiscalPeriods.id, id)))
      .for('update');
    return row ?? null;
  }

  async setPeriodStatus(
    tx: TransactionContext,
    orgId: string,
    id: string,
    version: number,
    status: 'OPEN' | 'SOFT_CLOSED' | 'CLOSED',
    userId: string,
  ): Promise<FiscalPeriodRow | null> {
    const [row] = await tx
      .update(fiscalPeriods)
      .set({
        status,
        statusChangedAt: new Date(),
        statusChangedBy: userId,
        version: sql`${fiscalPeriods.version} + 1`,
      })
      .where(
        and(
          eq(fiscalPeriods.orgId, orgId),
          eq(fiscalPeriods.id, id),
          eq(fiscalPeriods.version, version),
        ),
      )
      .returning();
    return row ?? null;
  }
}
