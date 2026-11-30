import { Injectable } from '@nestjs/common';
import type {
  CashEventRequest,
  ClosePosShiftRequest,
  ListPosShiftsParams,
  OpenPosShiftRequest,
  PosShift,
  PosShiftList,
  PosShiftSummary,
  ShiftTotals,
} from '@erp/contracts';
import type { TransactionContext } from '@erp/db';
import { ExactDecimal, toDecimalString } from '@erp/domain';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { isPgError, PG } from '../../../core/db/pg-errors.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import type { PageRequest } from '../../../core/http/pagination.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import { IdempotencyService } from '../../../core/platform/idempotency.service.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import {
  businessToday,
  TenantSettingsService,
} from '../../../core/tenancy/tenant-settings.service.ts';
import { PostingService } from '../../accounting/public.ts';
import { cashAmount, cashEventId, expectedDrawerCash } from '../domain/shift-cash.ts';
import { PosRepository } from '../infrastructure/pos.repository.ts';

type ShiftRecord = NonNullable<Awaited<ReturnType<PosRepository['shift']>>>;
const forbidden = (detail: string) => new AppError(403, 'PERMISSION_DENIED', 'Forbidden', detail);
const money = (value: string, scale: number) => toDecimalString(new ExactDecimal(value), scale);
function amount(value: string, scale: number) {
  try {
    return cashAmount(value, scale);
  } catch {
    throw AppError.unprocessable(
      'INVALID_CASH_AMOUNT',
      'Cash must be nonnegative and match the currency precision.',
    );
  }
}

@Injectable()
export class ShiftsService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly repo: PosRepository,
    private readonly tenant: TenantSettingsService,
    private readonly posting: PostingService,
    private readonly audit: AuditService,
    private readonly idem: IdempotencyService,
  ) {}

  /** Open shifts whose business date is on or before a date (period close checklist). */
  openShiftsUpTo(orgId: string, date: string) {
    return this.repo.openShiftsUpTo(this.uow.db, orgId, date);
  }

  private summary(row: ShiftRecord, scale: number): PosShiftSummary {
    const s = row.shift;
    return {
      id: s.id,
      registerId: s.registerId,
      registerCode: row.registerCode,
      cashierName: row.cashierName,
      status: s.status as PosShiftSummary['status'],
      businessDate: s.businessDate,
      openedAt: s.openedAt.toISOString(),
      closedAt: s.closedAt?.toISOString() ?? null,
      variance: s.variance === null ? null : money(s.variance, scale),
    };
  }

  private async visible(auth: OrgAuthContext, id: string) {
    const row = await this.repo.shift(this.uow.db, auth, id);
    if (!row) throw AppError.notFound('POS shift');
    return row;
  }

  /** All checkout, refund, cash-event and close writers must take this same shift row lock. */
  async lockOpen(tx: TransactionContext, auth: OrgAuthContext, id: string) {
    const row = await this.repo.shift(tx, auth, id, 'update');
    if (!row) throw AppError.notFound('POS shift');
    if (row.shift.status !== 'OPEN')
      throw AppError.conflict('SHIFT_CLOSED', 'The register shift is closed.');
    return row;
  }

  private async present(
    tx: TransactionContext,
    auth: OrgAuthContext,
    row: ShiftRecord,
  ): Promise<PosShift> {
    const settings = await this.tenant.get(tx, auth.organizationId);
    const fmt = (value: string) => money(value, settings.currencyMinorUnits);
    const { sales, tenders, events } = await this.repo.totals(
      tx,
      auth.organizationId,
      row.shift.id,
    );
    const sum = (values: string[]) =>
      fmt(values.reduce((total, value) => total.plus(value), new ExactDecimal(0)).toFixed());
    const tender = (method: string) =>
      sum(tenders.filter((t) => t.type === 'SALE' && t.method === method).map((t) => t.amount));
    const totals: ShiftTotals = {
      salesCount: sales?.salesCount ?? 0,
      salesGross: fmt(sales?.salesGross ?? '0'),
      credit: fmt(sales?.credit ?? '0'),
      cash: tender('CASH'),
      card: tender('CARD'),
      bank: tender('BANK'),
      wallet: tender('WALLET'),
      cashRefunds: sum(
        tenders.filter((t) => t.type === 'RETURN' && t.method === 'CASH').map((t) => t.amount),
      ),
      otherRefunds: sum(
        tenders.filter((t) => t.type === 'RETURN' && t.method !== 'CASH').map((t) => t.amount),
      ),
      payIns: sum(events.filter((e) => e.eventType === 'PAY_IN').map((e) => e.amount)),
      payOuts: sum(events.filter((e) => e.eventType === 'PAY_OUT').map((e) => e.amount)),
    };
    const s = row.shift;
    return {
      ...this.summary(row, settings.currencyMinorUnits),
      branchId: s.branchId,
      warehouseId: s.warehouseId,
      cashierUserId: s.cashierUserId,
      openingFloat: fmt(s.openingFloat),
      countedCash: s.countedCash === null ? null : fmt(s.countedCash),
      expectedCash: fmt(
        s.expectedCash ?? expectedDrawerCash({ openingFloat: s.openingFloat, ...totals }).toFixed(),
      ),
      totals,
      cashEvents: events.map((e) => ({
        id: e.id,
        type: e.eventType as CashEventRequest['type'],
        amount: fmt(e.amount),
        reason: e.reason,
        accountId: e.accountId,
        createdAt: e.createdAt.toISOString(),
      })),
      notes: s.notes,
      version: s.version,
    };
  }

  async list(
    auth: OrgAuthContext,
    filters: ListPosShiftsParams,
    page: PageRequest,
  ): Promise<PosShiftList> {
    const { rows, total } = await this.repo.list(this.uow.db, auth, filters, page);
    const settings = await this.tenant.get(this.uow.db, auth.organizationId);
    return {
      items: rows.map((row) => this.summary(row, settings.currencyMinorUnits)),
      total,
      ...page,
    };
  }

  get(auth: OrgAuthContext, id: string) {
    return this.uow.run(async (tx) => {
      const row = await this.repo.shift(tx, auth, id, 'share');
      if (!row) throw AppError.notFound('POS shift');
      return this.present(tx, auth, row);
    });
  }

  async open(auth: OrgAuthContext, input: OpenPosShiftRequest): Promise<PosShift> {
    try {
      return await this.uow.run(async (tx) => {
        const settings = await this.tenant.get(tx, auth.organizationId, true);
        const date = businessToday(settings.timezone);
        await this.posting.assertPostingDate(tx, auth.organizationId, date, auth);
        const automatic = input.automatic === true;
        if (automatic && !auth.permissions.has('pos.sell'))
          throw forbidden('Automatic terminal access requires pos.sell.');
        if (
          automatic
            ? input.registerId !== undefined || input.openingFloat !== undefined
            : !input.registerId || input.openingFloat === undefined
        )
          throw AppError.unprocessable(
            'INVALID_SHIFT_MODE',
            'Use automatic mode alone, or supply register and counted cash.',
          );
        let registerId = input.registerId;
        let openingSource: string | null = null;
        let opening = input.openingFloat;
        if (automatic) {
          const own = await this.repo.ownOpenShifts(tx, auth);
          if (own.length > 1)
            throw AppError.conflict(
              'TERMINAL_AMBIGUOUS',
              'More than one register is open for this cashier. Ask a manager to reconcile the extra register.',
            );
          if (own[0]) {
            if (own[0].businessDate !== date)
              throw AppError.conflict(
                'SHIFT_DATE_CHANGED',
                'A manager must reconcile the previous business day before sales can continue.',
              );
            const current = await this.repo.shift(tx, auth, own[0].id);
            if (!current || current.shift.status !== 'OPEN')
              throw AppError.conflict(
                'SHIFT_CLOSED',
                'The register was closed. Retry terminal setup.',
              );
            return this.present(tx, auth, current);
          }
          const candidates = await this.repo.terminalRegisters(tx, auth);
          if (candidates.length !== 1)
            throw AppError.unprocessable(
              'TERMINAL_REGISTER_REQUIRED',
              'Select a branch with one active register, or ask a manager to configure your terminal.',
            );
          registerId = candidates[0]!.id;
        }
        if (!registerId)
          throw AppError.unprocessable('INVALID_REGISTER', 'A register is required.');
        if (automatic) await this.repo.register(tx, auth, registerId, 'update');
        const location = await this.repo.register(tx, auth, registerId);
        if (
          !location ||
          location.register.status !== 'ACTIVE' ||
          location.branchStatus !== 'ACTIVE' ||
          location.warehouseStatus !== 'ACTIVE'
        ) {
          throw AppError.unprocessable(
            'INVALID_REGISTER',
            'Select an active register in your permitted branch.',
          );
        }
        if (automatic) {
          // Serialize automatic initialization with manual openings on the register row. Recheck after acquiring the lock.
          const previous = await this.repo.latestRegisterShift(tx, auth.organizationId, registerId);
          if (previous?.status === 'OPEN') {
            if (previous.cashierUserId !== auth.userId)
              throw AppError.conflict(
                'SHIFT_ALREADY_OPEN',
                'The register is in use by another cashier.',
              );
            if (previous.businessDate !== date)
              throw AppError.conflict(
                'SHIFT_DATE_CHANGED',
                'A manager must reconcile the previous business day before sales can continue.',
              );
            const current = await this.repo.shift(tx, auth, previous.id);
            if (!current) throw AppError.notFound('POS shift');
            return this.present(tx, auth, current);
          }
          // Operational policy: a new drawer starts empty; between shifts cash must remain unchanged.
          // This is carry-forward of the last recorded count, not a new physical count or GL movement.
          if (previous && previous.countedCash === null)
            throw AppError.conflict(
              'TERMINAL_CASH_UNKNOWN',
              'The previous register cash count is unavailable. Ask a manager to reconcile the drawer.',
            );
          opening = previous?.countedCash ?? '0';
          openingSource = previous?.id ?? null;
        }
        if (opening === undefined)
          throw AppError.unprocessable('INVALID_SHIFT_MODE', 'Opening cash is required.');
        const openingFloat = amount(opening, settings.currencyMinorUnits).toFixed(
          settings.currencyMinorUnits,
        );
        const { register } = location;
        // Existing counted cash only. Opening a shift does not create a GL deposit or income.
        const shift = await this.repo.insertShift(tx, {
          orgId: auth.organizationId,
          registerId: register.id,
          branchId: register.branchId,
          warehouseId: register.warehouseId,
          cashierUserId: auth.userId,
          businessDate: date,
          openingFloat,
        });
        await this.audit.record(tx, {
          orgId: auth.organizationId,
          branchId: shift.branchId,
          actorUserId: auth.userId,
          correlationId: auth.requestId ?? null,
          action: 'pos.shift.opened',
          entityType: 'pos_shift',
          entityId: shift.id,
          after: { openingFloat, automatic, openingSource },
        });
        const row = await this.repo.shift(tx, auth, shift.id);
        if (!row) throw AppError.notFound('POS shift');
        return this.present(tx, auth, row);
      });
    } catch (error) {
      if (isPgError(error, PG.uniqueViolation, 'pos_shifts_one_open_uq')) {
        throw AppError.conflict('SHIFT_ALREADY_OPEN', 'This register already has an open shift.');
      }
      throw error;
    }
  }

  async close(
    auth: OrgAuthContext,
    id: string,
    input: ClosePosShiftRequest,
    key: string,
  ): Promise<PosShift> {
    await this.visible(auth, id); // reauthorize before idempotent replay, including branch/owner visibility
    const orgId = auth.organizationId;
    return this.idem.execute(
      {
        orgId,
        operationId: 'closePosShift',
        key,
        actorUserId: auth.userId,
        request: {
          id,
          input,
          branchId: auth.branchId,
          journalPost: auth.permissions.has('journal.post'),
        },
      },
      async (tx) => {
        const settings = await this.tenant.get(tx, orgId, true);
        const date = businessToday(settings.timezone);
        await this.posting.assertPostingDate(tx, orgId, date, auth);
        const row = await this.lockOpen(tx, auth, id);
        if (row.shift.cashierUserId !== auth.userId && !auth.permissions.has('journal.post'))
          throw forbidden('Closing another cashier’s shift requires journal.post.');
        if (row.shift.version !== input.version) throw AppError.staleVersion();
        const report = await this.present(tx, auth, row);
        const counted = amount(input.countedCash, settings.currencyMinorUnits);
        const expected = new ExactDecimal(report.expectedCash);
        const variance = counted.minus(expected);
        const notes = input.notes?.trim() || null;
        let journalId: string | null = null;
        if (!variance.isZero()) {
          if (!auth.permissions.has('journal.post'))
            throw forbidden('A journal-authorized supervisor must approve a cash variance.');
          if (!notes)
            throw AppError.unprocessable(
              'VARIANCE_REASON_REQUIRED',
              'A reason is required for a cash variance.',
            );
          const journal = await this.posting.postSystem(
            tx,
            orgId,
            {
              businessDate: date,
              description: `Register ${row.registerCode} close: ${notes}`,
              branchId: row.shift.branchId,
              sourceType: 'pos_shift',
              sourceId: id,
              sourceEvent: 'CLOSE',
              lines: [
                { mappingKey: 'CASH_ON_HAND', amount: variance },
                {
                  mappingKey: variance.gt(0) ? 'CASH_OVERAGE' : 'CASH_SHORTAGE',
                  amount: variance.negated(),
                },
              ],
            },
            auth,
          );
          journalId = journal.entry.id;
        }
        await this.repo.closeShift(tx, orgId, id, {
          closedAt: new Date(),
          closedBy: auth.userId,
          countedCash: counted.toFixed(),
          expectedCash: expected.toFixed(),
          variance: variance.toFixed(),
          notes,
          closingJournalEntryId: journalId,
          version: row.shift.version + 1,
        });
        await this.audit.record(tx, {
          orgId,
          branchId: row.shift.branchId,
          actorUserId: auth.userId,
          correlationId: auth.requestId ?? null,
          action: 'pos.shift.closed',
          entityType: 'pos_shift',
          entityId: id,
          reason: notes,
          after: {
            countedCash: counted.toFixed(),
            expectedCash: expected.toFixed(),
            variance: variance.toFixed(),
            journalId,
          },
        });
        const closed = await this.repo.shift(tx, auth, id);
        if (!closed) throw AppError.notFound('POS shift');
        return this.present(tx, auth, closed);
      },
    );
  }

  async cashEvent(
    auth: OrgAuthContext,
    id: string,
    input: CashEventRequest,
    key: string,
  ): Promise<PosShift> {
    if (!auth.permissions.has('journal.post')) throw forbidden('Cash events require journal.post.');
    await this.visible(auth, id);
    const orgId = auth.organizationId;
    return this.idem.execute(
      {
        orgId,
        operationId: 'recordCashEvent',
        key,
        actorUserId: auth.userId,
        request: { id, input, branchId: auth.branchId },
      },
      async (tx) => {
        const settings = await this.tenant.get(tx, orgId, true);
        const date = businessToday(settings.timezone);
        await this.posting.assertPostingDate(tx, orgId, date, auth);
        const row = await this.lockOpen(tx, auth, id);
        if (row.shift.businessDate !== date)
          throw AppError.conflict(
            'SHIFT_DATE_CHANGED',
            'Close the previous business-day shift before recording cash movements.',
          );
        const value = amount(input.amount, settings.currencyMinorUnits);
        const reason = input.reason.trim();
        if (!value.gt(0) || reason.length < 3)
          throw AppError.unprocessable(
            'INVALID_CASH_EVENT',
            'Enter a positive amount and a reason of at least three characters.',
          );
        if (
          input.type === 'PAY_OUT' &&
          value.gt((await this.present(tx, auth, row)).expectedCash)
        ) {
          throw AppError.unprocessable(
            'INSUFFICIENT_DRAWER_CASH',
            'The pay-out exceeds expected cash in this drawer.',
          );
        }
        const accounts = await this.posting.cashEventAccounts(
          tx,
          orgId,
          input.accountId,
          input.type,
        );
        const signed = input.type === 'PAY_IN' ? value : value.negated();
        const eventId = cashEventId(orgId, key);
        if (await this.repo.cashEventExists(tx, orgId, eventId))
          throw AppError.conflict(
            'IDEMPOTENCY_CONFLICT',
            'This cash command has already posted; retrieve the shift instead.',
          );
        const journal = await this.posting.postSystem(
          tx,
          orgId,
          {
            businessDate: date,
            description: `Register ${row.registerCode}: ${reason}`,
            branchId: row.shift.branchId,
            sourceType: 'cash_drawer_event',
            sourceId: eventId,
            sourceEvent: 'POST',
            lines: [
              { accountId: accounts.cashAccountId, amount: signed },
              { accountId: accounts.counterAccountId, amount: signed.negated() },
            ],
          },
          auth,
        );
        await this.repo.insertCashEvent(tx, {
          id: eventId,
          orgId,
          shiftId: id,
          eventType: input.type,
          amount: value.toFixed(),
          reason,
          accountId: input.accountId,
          journalEntryId: journal.entry.id,
          createdBy: auth.userId,
        });
        await this.repo.bumpVersion(tx, orgId, id);
        await this.audit.record(tx, {
          orgId,
          branchId: row.shift.branchId,
          actorUserId: auth.userId,
          correlationId: auth.requestId ?? null,
          action: 'pos.cash.recorded',
          entityType: 'cash_drawer_event',
          entityId: eventId,
          reason,
          after: {
            type: input.type,
            amount: value.toFixed(),
            shiftId: id,
            journalId: journal.entry.id,
          },
        });
        const updated = await this.repo.shift(tx, auth, id);
        if (!updated) throw AppError.notFound('POS shift');
        return this.present(tx, auth, updated);
      },
    );
  }
}
