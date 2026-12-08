import { Injectable } from '@nestjs/common';
import type { FiscalPeriod, FiscalYear, FiscalYearList } from '@erp/contracts';
import type { TransactionContext } from '@erp/db';
import { isPgError, PG } from '../../../core/db/pg-errors.ts';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import type { PageRequest } from '../../../core/http/pagination.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import { FiscalRepository } from '../infrastructure/fiscal.repository.ts';
import { presentPeriod, presentYear } from './presenters.ts';

const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Twelve calendar-month periods starting at `startDate` (which must be the 1st of a month). */
export function monthlyPeriods(startDate: string) {
  const [y, m, d] = startDate.split('-').map(Number) as [number, number, number];
  if (d !== 1) {
    throw AppError.unprocessable(
      'INVALID_FISCAL_YEAR_START',
      'A fiscal year must start on the first day of a month.',
    );
  }
  return Array.from({ length: 12 }, (_, i) => ({
    periodNo: i + 1,
    startDate: iso(new Date(Date.UTC(y, m - 1 + i, 1))),
    endDate: iso(new Date(Date.UTC(y, m + i, 0))),
  }));
}

@Injectable()
export class FiscalCalendarService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly repository: FiscalRepository,
    private readonly audit: AuditService,
  ) {}

  async list(auth: OrgAuthContext, page: PageRequest): Promise<FiscalYearList> {
    const { years, periods, total } = await this.repository.listYears(
      this.uow.db,
      auth.organizationId,
      page,
    );
    return { items: years.map((y) => presentYear(y, periods)), ...page, total };
  }

  /** Inside an existing transaction (used by provisioning and the API use case). */
  async createYearInTx(tx: TransactionContext, orgId: string, code: string, startDate: string) {
    const periods = monthlyPeriods(startDate);
    const endDate = periods[11]?.endDate as string;
    try {
      return await this.repository.insertYear(tx, orgId, { code, startDate, endDate }, periods);
    } catch (error) {
      if (isPgError(error, PG.uniqueViolation, 'fiscal_years_org_code_uq')) {
        throw AppError.conflict('DUPLICATE_CODE', `Fiscal year "${code}" already exists.`);
      }
      if (isPgError(error, PG.exclusionViolation)) {
        throw AppError.conflict(
          'FISCAL_YEAR_OVERLAP',
          'The fiscal year overlaps an existing fiscal year.',
        );
      }
      throw error;
    }
  }

  createYear(
    auth: OrgAuthContext,
    input: { code: string; startDate: string },
  ): Promise<FiscalYear> {
    return this.uow.run(async (tx) => {
      const year = await this.createYearInTx(tx, auth.organizationId, input.code, input.startDate);
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'fiscal_year.created',
        entityType: 'fiscal_year',
        entityId: year.id,
        correlationId: auth.requestId ?? null,
        after: { code: year.code, startDate: year.startDate, endDate: year.endDate },
      });
      const created = await this.repository.getYear(tx, auth.organizationId, year.id);
      return presentYear(created!.year, created!.periods);
    });
  }

  changeStatus(
    auth: OrgAuthContext,
    periodId: string,
    target: 'OPEN' | 'SOFT_CLOSED' | 'CLOSED',
    reason: string,
    version: number,
  ): Promise<FiscalPeriod> {
    return this.uow.run(async (tx) => {
      // FOR UPDATE conflicts with the FOR SHARE lock every posting takes on its period.
      const period = await this.repository.lockPeriod(tx, auth.organizationId, periodId);
      if (!period) throw AppError.notFound('Fiscal period');
      const year = await this.repository.getYear(tx, auth.organizationId, period.fiscalYearId);
      if (!year) throw AppError.notFound('Fiscal year');
      if (year.year.status === 'CLOSED')
        throw AppError.conflict('FISCAL_YEAR_CLOSED', 'A period in a closed fiscal year cannot be reopened or changed.');
      const allowed =
        target === 'OPEN'
          ? period.status !== 'OPEN'
          : period.status === 'OPEN' || (period.status === 'SOFT_CLOSED' && target === 'CLOSED');
      if (!allowed) {
        throw AppError.conflict(
          'INVALID_STATE',
          `Cannot change a ${period.status} period to ${target}.`,
        );
      }
      const updated = await this.repository.setPeriodStatus(
        tx,
        auth.organizationId,
        periodId,
        version,
        target,
        auth.userId,
      );
      if (!updated) throw AppError.staleVersion();
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: target === 'OPEN' ? 'fiscal_period.reopened' : 'fiscal_period.closed',
        entityType: 'fiscal_period',
        entityId: periodId,
        reason,
        correlationId: auth.requestId ?? null,
        before: { status: period.status },
        after: { status: target },
      });
      return presentPeriod(updated);
    });
  }
}
