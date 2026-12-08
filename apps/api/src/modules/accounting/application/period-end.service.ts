import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { CreatePartyOpeningBalanceRequest, FiscalYear, OpenItem } from '@erp/contracts';
import { fiscalYears } from '@erp/db';
import { DECIMAL_STRING_PATTERN, ExactDecimal } from '@erp/domain';
import { and, eq } from 'drizzle-orm';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { isPgError, PG } from '../../../core/db/pg-errors.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import { IdempotencyService } from '../../../core/platform/idempotency.service.ts';
import { NumberingService } from '../../../core/platform/numbering.service.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import { TenantSettingsService } from '../../../core/tenancy/tenant-settings.service.ts';
import { FinancialReportsRepository } from '../infrastructure/financial-reports.repository.ts';
import { FiscalRepository } from '../infrastructure/fiscal.repository.ts';
import { YEAR_CLOSE_SOURCE } from './financial-reports.service.ts';
import { OpenItemsService } from './open-items.service.ts';
import { PostingService } from './posting.service.ts';
import { presentYear } from './presenters.ts';

const d = (v: string | number) => new ExactDecimal(v);

/** Deterministic source id: one opening balance per organization/kind/party/reference. */
function stableId(...parts: string[]) {
  const b = createHash('sha256')
    .update(JSON.stringify(['erp.accounting.v1', ...parts]))
    .digest()
    .subarray(0, 16);
  b[6] = (b[6]! & 15) | 128;
  b[8] = (b[8]! & 63) | 128;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Party opening balances and fiscal-year close (spec §12.3). */
@Injectable()
export class PeriodEndService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly idem: IdempotencyService,
    private readonly numbering: NumberingService,
    private readonly posting: PostingService,
    private readonly openItems: OpenItemsService,
    private readonly fiscal: FiscalRepository,
    private readonly reports: FinancialReportsRepository,
    private readonly tenant: TenantSettingsService,
    private readonly audit: AuditService,
  ) {}

  async partyOpeningBalance(
    auth: OrgAuthContext,
    input: CreatePartyOpeningBalanceRequest,
    key: string,
  ): Promise<OpenItem> {
    const orgId = auth.organizationId;
    const id = await this.idem.execute(
      {
        orgId,
        actorUserId: auth.userId,
        operationId: 'createPartyOpeningBalance',
        key,
        request: input,
      },
      async (tx) => {
        const settings = await this.tenant.get(tx, orgId);
        const amount = d(input.amount);
        if (
          !DECIMAL_STRING_PATTERN.test(input.amount.replace(/^-/, '')) ||
          amount.isZero() ||
          amount.decimalPlaces() > settings.currencyMinorUnits
        )
          throw AppError.unprocessable(
            'INVALID_AMOUNT',
            `Enter a non-zero amount with at most ${settings.currencyMinorUnits} decimals.`,
          );
        const party = await this.reports.party(tx, orgId, input.partyId);
        if (!party || !(input.kind === 'AR' ? party.is_customer : party.is_vendor))
          throw AppError.notFound(input.kind === 'AR' ? 'Customer' : 'Vendor');
        const due = input.dueDate ?? input.businessDate;
        if (due < input.businessDate)
          throw AppError.unprocessable('INVALID_DUE_DATE', 'The due date cannot precede the date.');
        await this.posting.assertPostingDate(tx, orgId, input.businessDate, auth);
        const sourceId = stableId(orgId, input.kind, input.partyId, input.reference?.trim() ?? '');
        const documentNumber = await this.numbering.next(tx, {
          orgId,
          documentType: 'PARTY_OPENING',
          prefix: 'OB',
          periodKey: '-',
        });
        const control = input.kind === 'AR' ? 'ACCOUNTS_RECEIVABLE' : 'ACCOUNTS_PAYABLE';
        // AR: Dr AR / Cr opening equity. AP: Dr opening equity / Cr AP (signed by amount).
        const controlAmount = input.kind === 'AR' ? amount : amount.negated();
        let journal;
        try {
          journal = await this.posting.postSystem(
            tx,
            orgId,
            {
              businessDate: input.businessDate,
              description: `${documentNumber} opening balance ${party.name}`,
              branchId: null,
              sourceType: 'party_opening_balance',
              sourceId,
              sourceEvent: 'POSTED',
              lines: [
                { mappingKey: control, amount: controlAmount, partyId: party.id },
                { mappingKey: 'OPENING_BALANCE_EQUITY', amount: controlAmount.negated() },
              ],
            },
            auth,
          );
          const item = await this.openItems.record(tx, orgId, {
            kind: input.kind,
            partyId: party.id,
            branchId: null,
            sourceType: 'party_opening_balance',
            sourceId,
            documentNumber,
            reference: input.reference?.trim() || null,
            journalEntryId: journal.entry.id,
            documentDate: input.businessDate,
            dueDate: due,
            originalAmount: amount.toFixed(6),
          });
          await this.audit.record(tx, {
            orgId,
            actorUserId: auth.userId,
            action: 'party_opening_balance.posted',
            entityType: 'open_item',
            entityId: item.id,
            correlationId: auth.requestId ?? null,
            after: { kind: input.kind, partyId: party.id, amount: input.amount },
          });
          return item.id;
        } catch (e) {
          if (isPgError(e, PG.uniqueViolation))
            throw AppError.conflict(
              'OPENING_BALANCE_EXISTS',
              'An opening balance with this reference already exists for the party.',
            );
          throw e;
        }
      },
    );
    return (await this.openItems.get(this.uow.db, orgId, id))!;
  }

  /**
   * Year-end close: one idempotent closing journal on the year-end date moves every revenue and
   * expense balance of the year to RETAINED_EARNINGS, then the last period and the year close.
   */
  async closeYear(auth: OrgAuthContext, yearId: string, reason: string): Promise<FiscalYear> {
    const orgId = auth.organizationId;
    return this.uow.run(async (tx) => {
      const found = await this.fiscal.getYear(tx, orgId, yearId);
      if (!found) throw AppError.notFound('Fiscal year');
      // Lock all periods in deterministic order; wait for postings/reopens already in flight.
      for (const period of found.periods) {
        if (!(await this.fiscal.lockPeriod(tx, orgId, period.id)))
          throw AppError.notFound('Fiscal period');
      }
      const fresh = await this.fiscal.getYear(tx, orgId, yearId);
      if (!fresh) throw AppError.notFound('Fiscal year');
      const { year, periods } = fresh;
      if (year.status === 'CLOSED')
        throw AppError.conflict('INVALID_STATE', 'The fiscal year is already closed.');
      const locked = periods.find((p) => p.endDate === year.endDate);
      if (!locked || locked.status !== 'SOFT_CLOSED' ||
          periods.some((p) => p.id !== locked.id && p.status !== 'CLOSED'))
        throw AppError.conflict(
          'PERIODS_OPEN',
          'Close every earlier period and soft-close the year-end period before closing the year.',
        );
      const nets = (await this.reports.accountNets(tx, orgId, year.startDate, year.endDate)).filter(
        (r) => (r.account_type === 'REVENUE' || r.account_type === 'EXPENSE') && !d(r.net).isZero(),
      );
      const total = nets.reduce((s, r) => s.plus(r.net), d(0));
      let journalId: string | null = null;
      if (nets.length) {
        const journal = await this.posting.postSystem(
          tx,
          orgId,
          {
            businessDate: year.endDate,
            description: `Year-end close ${year.code}: ${reason.trim()}`.slice(0, 500),
            branchId: null,
            sourceType: YEAR_CLOSE_SOURCE,
            sourceId: year.id,
            sourceEvent: 'CLOSED',
            lines: [
              ...nets.map((r) => ({ accountId: r.account_id, amount: d(r.net).negated() })),
              { mappingKey: 'RETAINED_EARNINGS', amount: total },
            ],
          },
          auth,
        );
        journalId = journal.entry.id;
      }
      const closed = await this.fiscal.setPeriodStatus(
        tx,
        orgId,
        locked.id,
        locked.version,
        'CLOSED',
        auth.userId,
      );
      if (!closed) throw AppError.staleVersion();
      await tx
        .update(fiscalYears)
        .set({ status: 'CLOSED' })
        .where(and(eq(fiscalYears.orgId, orgId), eq(fiscalYears.id, year.id)));
      await this.audit.record(tx, {
        orgId,
        actorUserId: auth.userId,
        action: 'fiscal_year.closed',
        entityType: 'fiscal_year',
        entityId: year.id,
        reason: reason.trim(),
        correlationId: auth.requestId ?? null,
        after: { journalEntryId: journalId, netResult: total.negated().toFixed(6) },
      });
      const after = (await this.fiscal.getYear(tx, orgId, year.id))!;
      return presentYear(after.year, after.periods);
    });
  }
}
