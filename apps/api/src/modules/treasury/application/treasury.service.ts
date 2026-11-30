import { Injectable } from '@nestjs/common';
import type {
  AccountStatement,
  CreateCreditAllocationRequest,
  CreateFinancialAccountRequest,
  CreateFundTransferRequest,
  CreatePaymentRequest,
  CreditAllocation,
  FinancialAccount,
  FinancialAccountList,
  FundTransfer,
  FundTransferList,
  ListFundTransfersParams,
  ListPaymentsParams,
  Payment,
  PaymentList,
  UpdateFinancialAccountRequest,
} from '@erp/contracts';
import {
  creditAllocations,
  newId,
  type FinancialAccountRow,
  type TransactionContext,
} from '@erp/db';
import { DECIMAL_STRING_PATTERN, ExactDecimal, toDecimalString } from '@erp/domain';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { isPgError, PG } from '../../../core/db/pg-errors.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import type { PageRequest } from '../../../core/http/pagination.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import { IdempotencyService } from '../../../core/platform/idempotency.service.ts';
import { NumberingService } from '../../../core/platform/numbering.service.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import {
  businessToday,
  TenantSettingsService,
} from '../../../core/tenancy/tenant-settings.service.ts';
import {
  FinancialReportsService,
  OpenItemsService,
  PostingService,
} from '../../accounting/public.ts';
import { PartiesService } from '../../parties/public.ts';
import { TreasuryRepository } from '../infrastructure/treasury.repository.ts';

type D = InstanceType<typeof ExactDecimal>;
const d = (v: string | number) => new ExactDecimal(v);
const ZERO = d(0);
const INCOMING = new Set(['CUSTOMER_RECEIPT', 'VENDOR_REFUND']);
const REFUNDS = new Set(['CUSTOMER_REFUND', 'VENDOR_REFUND']);
const PREFIX: Record<string, string> = {
  CUSTOMER_RECEIPT: 'RC',
  CUSTOMER_REFUND: 'RF',
  VENDOR_PAYMENT: 'PV',
  VENDOR_REFUND: 'VR',
};
const DEFAULT_ACCOUNTS = [
  { gl: '1000', code: 'CASH', name: 'Cash on hand', kind: 'CASH', allowNegative: false },
  { gl: '1010', code: 'BANK', name: 'Main bank account', kind: 'BANK', allowNegative: true },
  { gl: '1020', code: 'CARD', name: 'Card clearing', kind: 'CARD_CLEARING', allowNegative: true },
  {
    gl: '1030',
    code: 'WALLET-CLR',
    name: 'Wallet clearing',
    kind: 'WALLET_CLEARING',
    allowNegative: true,
  },
] as const;

/** Financial accounts, receipts/payments with allocations and fund transfers (spec §11–12.4). */
@Injectable()
export class TreasuryService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly repo: TreasuryRepository,
    private readonly idem: IdempotencyService,
    private readonly numbering: NumberingService,
    private readonly posting: PostingService,
    private readonly openItems: OpenItemsService,
    private readonly reports: FinancialReportsService,
    private readonly parties: PartiesService,
    private readonly tenant: TenantSettingsService,
    private readonly audit: AuditService,
  ) {}

  private async money(db: Parameters<TenantSettingsService['get']>[0], orgId: string) {
    const settings = await this.tenant.get(db, orgId);
    const minor = settings.currencyMinorUnits;
    return {
      settings,
      minor,
      fmt: (v: D | string) => toDecimalString(typeof v === 'string' ? d(v) : v, minor),
      parse: (v: string, field: string, allowZero = false) => {
        if (!DECIMAL_STRING_PATTERN.test(v))
          throw AppError.unprocessable('INVALID_AMOUNT', `${field} must be a positive decimal.`);
        const x = d(v);
        if ((allowZero ? x.lt(0) : x.lte(0)) || x.decimalPlaces() > minor)
          throw AppError.unprocessable(
            'INVALID_AMOUNT',
            `${field} must be ${allowZero ? 'zero or more' : 'positive'} with at most ${minor} decimals.`,
          );
        return x;
      },
    };
  }

  // --- Financial accounts ------------------------------------------------------------------------
  /** Default drawer, bank and clearing accounts for a new organization (provisioning tx). */
  async provisionDefaults(tx: TransactionContext, orgId: string) {
    for (const a of DEFAULT_ACCOUNTS) {
      const gl = await this.repo.glAccountByCode(tx, orgId, a.gl);
      if (gl)
        await this.repo.insertAccount(tx, {
          orgId,
          code: a.code,
          name: a.name,
          kind: a.kind,
          glAccountId: gl.id,
          allowNegative: a.allowNegative,
        });
    }
  }

  /** GL account ids of cash-equivalent accounts (cash flow statement). */
  async cashAccountIds(orgId: string) {
    return (await this.repo.listAccounts(this.uow.db, orgId))
      .filter(({ fa }) => ['CASH', 'BANK', 'WALLET'].includes(fa.kind))
      .map(({ fa }) => fa.glAccountId);
  }

  /** Banks without a closed reconciliation on or after a date (close checklist). */
  async unreconciledBanks(orgId: string, asOf: string) {
    return (await this.repo.listAccounts(this.uow.db, orgId))
      .filter(
        ({ fa, lastReconciledDate }) =>
          fa.kind === 'BANK' && fa.status === 'ACTIVE' && (lastReconciledDate ?? '') < asOf,
      )
      .map(({ fa }) => fa.code);
  }

  private present(
    row: Awaited<ReturnType<TreasuryRepository['listAccounts']>>[number],
    fmt: (v: string) => string,
  ): FinancialAccount {
    const { fa } = row;
    return {
      id: fa.id,
      code: fa.code,
      name: fa.name,
      kind: fa.kind as FinancialAccount['kind'],
      glAccountId: fa.glAccountId,
      glAccountCode: row.glCode,
      glAccountName: row.glName,
      branchId: fa.branchId,
      bankName: fa.bankName,
      accountNumberLast4: fa.accountNumberLast4,
      allowNegative: fa.allowNegative,
      status: fa.status as FinancialAccount['status'],
      balance: fmt(row.balance),
      lastReconciledDate: row.lastReconciledDate,
      version: fa.version,
    };
  }

  async listAccounts(auth: OrgAuthContext): Promise<FinancialAccountList> {
    const { fmt } = await this.money(this.uow.db, auth.organizationId);
    const rows = await this.repo.listAccounts(this.uow.db, auth.organizationId);
    return {
      items: rows
        .filter(({ fa }) => !auth.branchId || !fa.branchId || fa.branchId === auth.branchId)
        .map((r) => this.present(r, fmt)),
    };
  }

  async getAccount(auth: OrgAuthContext, id: string): Promise<FinancialAccount> {
    const { fmt } = await this.money(this.uow.db, auth.organizationId);
    const [row] = await this.repo.listAccounts(this.uow.db, auth.organizationId, id);
    if (!row || (auth.branchId && row.fa.branchId && row.fa.branchId !== auth.branchId))
      throw AppError.notFound('Financial account');
    return this.present(row, fmt);
  }

  async createAccount(
    auth: OrgAuthContext,
    input: CreateFinancialAccountRequest,
  ): Promise<FinancialAccount> {
    const orgId = auth.organizationId;
    const id = await this.uow.run(async (tx) => {
      const gl = await this.repo.glAccount(tx, orgId, input.glAccountId);
      if (
        !gl ||
        gl.accountType !== 'ASSET' ||
        !gl.isPosting ||
        gl.isControl ||
        gl.status !== 'ACTIVE'
      )
        throw AppError.unprocessable(
          'INVALID_GL_ACCOUNT',
          'Choose an active ASSET posting account that is not a control account.',
        );
      try {
        const row = await this.repo.insertAccount(tx, {
          orgId,
          code: input.code,
          name: input.name.trim(),
          kind: input.kind,
          glAccountId: gl.id,
          branchId: input.branchId ?? null,
          bankName: input.bankName?.trim() || null,
          accountNumberLast4: input.accountNumberLast4 ?? null,
          allowNegative: input.allowNegative ?? false,
        });
        await this.audit.record(tx, {
          orgId,
          actorUserId: auth.userId,
          action: 'financial_account.created',
          entityType: 'financial_account',
          entityId: row.id,
          correlationId: auth.requestId ?? null,
          after: { code: row.code, kind: row.kind, glAccountId: row.glAccountId },
        });
        return row.id;
      } catch (e) {
        if (isPgError(e, PG.uniqueViolation, 'financial_accounts_gl_uq'))
          throw AppError.conflict(
            'GL_ACCOUNT_IN_USE',
            'This GL account already backs another financial account.',
          );
        if (isPgError(e, PG.uniqueViolation))
          throw AppError.conflict('DUPLICATE_CODE', 'A financial account with this code exists.');
        if (isPgError(e, PG.foreignKeyViolation))
          throw AppError.unprocessable('INVALID_BRANCH', 'The branch does not exist.');
        throw e;
      }
    });
    return this.getAccount(auth, id);
  }

  async updateAccount(
    auth: OrgAuthContext,
    id: string,
    input: UpdateFinancialAccountRequest,
  ): Promise<FinancialAccount> {
    await this.getAccount(auth, id);
    await this.uow.run(async (tx) => {
      const row = await this.repo.updateAccount(tx, auth.organizationId, id, input.version, {
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.bankName !== undefined ? { bankName: input.bankName?.trim() || null } : {}),
        ...(input.accountNumberLast4 !== undefined
          ? { accountNumberLast4: input.accountNumberLast4 }
          : {}),
        ...(input.allowNegative !== undefined ? { allowNegative: input.allowNegative } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
      });
      if (!row) throw AppError.staleVersion();
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'financial_account.updated',
        entityType: 'financial_account',
        entityId: id,
        correlationId: auth.requestId ?? null,
        after: { ...input },
      });
    });
    return this.getAccount(auth, id);
  }

  async statement(
    auth: OrgAuthContext,
    id: string,
    fromDate: string,
    toDate: string,
  ): Promise<AccountStatement> {
    const account = await this.getAccount(auth, id);
    const ledger = await this.reports.accountLedger(
      auth.organizationId,
      account.glAccountId,
      fromDate,
      toDate,
    );
    const cleared = await this.repo.clearedJournalLineIds(this.uow.db, auth.organizationId, id);
    return {
      financialAccountId: id,
      fromDate,
      toDate,
      openingBalance: ledger.openingBalance,
      closingBalance: ledger.closingBalance,
      totalDebit: ledger.totalDebit,
      totalCredit: ledger.totalCredit,
      lines: ledger.lines.map((l) => ({ ...l, cleared: cleared.has(l.journalLineId) })),
    };
  }

  /**
   * For other modules paying out money (payroll, advances): validates the date, locks the account,
   * checks scope, status and available funds, and returns the account to post against.
   */
  async prepareOutgoing(
    tx: TransactionContext,
    auth: OrgAuthContext,
    accountId: string,
    amount: InstanceType<typeof ExactDecimal>,
    date: string,
  ): Promise<FinancialAccountRow> {
    await this.assertDate(tx, auth, date);
    const fa = (await this.lockForMovement(tx, auth, [accountId])).get(accountId)!;
    await this.assertFunds(tx, auth.organizationId, fa, amount);
    return fa;
  }

  /** Locks accounts, checks scope/status and (for outgoing money) available funds. */
  private async lockForMovement(
    tx: TransactionContext,
    auth: OrgAuthContext,
    ids: string[],
  ): Promise<Map<string, FinancialAccountRow>> {
    const rows = await this.repo.lockAccounts(tx, auth.organizationId, [...new Set(ids)]);
    const map = new Map(rows.map((r) => [r.id, r]));
    for (const id of ids) {
      const fa = map.get(id);
      if (!fa || (auth.branchId && fa.branchId && fa.branchId !== auth.branchId))
        throw AppError.notFound('Financial account');
      if (fa.status !== 'ACTIVE')
        throw AppError.unprocessable('ACCOUNT_INACTIVE', `${fa.name} is inactive.`);
    }
    return map;
  }

  private async assertFunds(
    tx: TransactionContext,
    orgId: string,
    fa: FinancialAccountRow,
    out: D,
  ) {
    if (fa.allowNegative) return;
    const balance = d(await this.repo.glBalance(tx, orgId, fa.glAccountId));
    if (out.gt(balance))
      throw AppError.unprocessable(
        'INSUFFICIENT_FUNDS',
        `${fa.name} has ${balance.toFixed()} available; overdraft is not allowed.`,
      );
  }

  private async assertDate(tx: TransactionContext, auth: OrgAuthContext, date: string) {
    const settings = await this.tenant.get(tx, auth.organizationId);
    if (date > businessToday(settings.timezone))
      throw AppError.unprocessable(
        'INVALID_BUSINESS_DATE',
        'Future-dated entries are not allowed.',
      );
    await this.posting.assertPostingDate(tx, auth.organizationId, date, auth);
  }

  // --- Payments ----------------------------------------------------------------------------------
  async createPayment(auth: OrgAuthContext, input: CreatePaymentRequest, key: string) {
    const orgId = auth.organizationId;
    const id = await this.idem.execute(
      { orgId, actorUserId: auth.userId, operationId: 'createPayment', key, request: input },
      async (tx) => {
        const { parse } = await this.money(tx, orgId);
        const amount = parse(input.amount, 'Amount');
        const kind = input.direction.startsWith('CUSTOMER') ? 'AR' : 'AP';
        const party = await this.parties.ledgerParty(tx, orgId, input.partyId, kind);
        if (party.isWalkIn)
          throw AppError.unprocessable('WALK_IN_NOT_ALLOWED', 'Walk-in customers have no ledger.');
        await this.assertDate(tx, auth, input.businessDate);
        const fa = (await this.lockForMovement(tx, auth, [input.financialAccountId])).get(
          input.financialAccountId,
        )!;
        const allocations = input.allocations ?? [];
        if (new Set(allocations.map((a) => a.openItemId)).size !== allocations.length)
          throw AppError.unprocessable('DUPLICATE_ALLOCATION', 'Allocate to each item once.');
        const refund = REFUNDS.has(input.direction);
        const items = new Map(
          (
            await this.openItems.lockMany(
              tx,
              orgId,
              allocations.map((a) => a.openItemId),
            )
          ).map((i) => [i.id, i]),
        );
        let allocated = ZERO;
        const prepared = allocations.map((a) => {
          const item = items.get(a.openItemId);
          if (!item || item.kind !== kind || item.partyId !== party.id || item.status !== 'OPEN')
            throw AppError.unprocessable(
              'INVALID_ALLOCATION',
              'Allocate only to open items of this party and ledger.',
            );
          const value = parse(a.amount, 'Allocation');
          const outstanding = d(item.originalAmount).minus(item.settledAmount);
          const room = refund ? outstanding.negated() : outstanding;
          if (room.lte(0) || value.gt(room))
            throw AppError.unprocessable(
              'ALLOCATION_EXCEEDS_OUTSTANDING',
              `Allocation to ${item.documentNumber} exceeds its ${refund ? 'credit' : 'outstanding'} amount.`,
            );
          allocated = allocated.plus(value);
          return { item, value };
        });
        if (allocated.gt(amount))
          throw AppError.unprocessable('OVER_ALLOCATED', 'Allocations exceed the payment amount.');
        if (refund && !allocated.eq(amount))
          throw AppError.unprocessable(
            'REFUND_UNALLOCATED',
            'Refunds must be fully allocated to credit items of the party.',
          );
        const incoming = INCOMING.has(input.direction);
        if (!incoming) await this.assertFunds(tx, orgId, fa, amount);
        const paymentId = newId();
        const documentNumber = await this.numbering.next(tx, {
          orgId,
          documentType: `PAYMENT_${input.direction}`,
          prefix: PREFIX[input.direction]!,
          periodKey: input.businessDate.slice(0, 4),
        });
        const faAmount = incoming ? amount : amount.negated();
        const journal = await this.posting.postSystem(
          tx,
          orgId,
          {
            businessDate: input.businessDate,
            description: `${documentNumber} ${party.name}${input.reference ? ` ${input.reference}` : ''}`,
            branchId: fa.branchId,
            sourceType: 'payment',
            sourceId: paymentId,
            sourceEvent: input.direction,
            lines: [
              { accountId: fa.glAccountId, amount: faAmount },
              {
                mappingKey: kind === 'AR' ? 'ACCOUNTS_RECEIVABLE' : 'ACCOUNTS_PAYABLE',
                amount: faAmount.negated(),
                partyId: party.id,
              },
            ],
          },
          auth,
        );
        try {
          await this.repo.insertPayment(
            tx,
            {
              id: paymentId,
              orgId,
              documentNumber,
              direction: input.direction,
              partyId: party.id,
              financialAccountId: fa.id,
              branchId: fa.branchId,
              businessDate: input.businessDate,
              amount: amount.toFixed(6),
              allocatedAmount: allocated.toFixed(6),
              reference: input.reference?.trim() || null,
              notes: input.notes?.trim() || null,
              journalEntryId: journal.entry.id,
              createdBy: auth.userId,
            },
            prepared.map((p) => ({
              orgId,
              paymentId,
              openItemId: p.item.id,
              amount: p.value.toFixed(6),
            })),
          );
        } catch (e) {
          if (isPgError(e, PG.uniqueViolation, 'payments_reference_uq'))
            throw AppError.conflict(
              'DUPLICATE_REFERENCE',
              'This reference was already used on this account.',
            );
          throw e;
        }
        for (const p of prepared)
          await this.openItems.settle(
            tx,
            orgId,
            p.item.id,
            (refund ? p.value.negated() : p.value).toFixed(6),
          );
        const unallocated = amount.minus(allocated);
        if (unallocated.gt(0))
          await this.openItems.record(tx, orgId, {
            kind,
            partyId: party.id,
            branchId: fa.branchId,
            sourceType: 'payment',
            sourceId: paymentId,
            documentNumber,
            reference: input.reference?.trim() || null,
            journalEntryId: journal.entry.id,
            documentDate: input.businessDate,
            dueDate: input.businessDate,
            originalAmount: unallocated.negated().toFixed(6),
          });
        await this.audit.record(tx, {
          orgId,
          actorUserId: auth.userId,
          action: 'payment.posted',
          entityType: 'payment',
          entityId: paymentId,
          correlationId: auth.requestId ?? null,
          after: {
            direction: input.direction,
            amount: amount.toFixed(),
            allocated: allocated.toFixed(),
            financialAccountId: fa.id,
          },
        });
        return paymentId;
      },
    );
    return this.getPayment(auth, id);
  }

  async getPayment(auth: OrgAuthContext, id: string): Promise<Payment> {
    const { fmt } = await this.money(this.uow.db, auth.organizationId);
    const row = await this.repo.getPayment(this.uow.db, auth.organizationId, id);
    if (!row || (auth.branchId && row.p.branchId && row.p.branchId !== auth.branchId))
      throw AppError.notFound('Payment');
    const p = row.p;
    return {
      id: p.id,
      documentNumber: p.documentNumber,
      direction: p.direction as Payment['direction'],
      partyId: p.partyId,
      partyName: row.partyName,
      financialAccountId: p.financialAccountId,
      financialAccountName: row.accountName,
      businessDate: p.businessDate,
      amount: fmt(p.amount),
      allocatedAmount: fmt(p.allocatedAmount),
      unallocatedAmount: fmt(d(p.amount).minus(p.allocatedAmount)),
      reference: p.reference,
      notes: p.notes,
      allocations: row.allocations.map(({ a, documentNumber }) => ({
        id: a.id,
        openItemId: a.openItemId,
        documentNumber,
        amount: fmt(a.amount),
      })),
      journalEntryId: p.journalEntryId,
      createdAt: p.createdAt.toISOString(),
    };
  }

  async listPayments(
    auth: OrgAuthContext,
    q: ListPaymentsParams,
    page: PageRequest,
  ): Promise<PaymentList> {
    const { fmt } = await this.money(this.uow.db, auth.organizationId);
    const { rows, total } = await this.repo.listPayments(
      this.uow.db,
      auth.organizationId,
      {
        ...(q.direction ? { direction: q.direction } : {}),
        ...(q.partyId ? { partyId: q.partyId } : {}),
        ...(q.financialAccountId ? { financialAccountId: q.financialAccountId } : {}),
        ...(q.fromDate ? { fromDate: q.fromDate } : {}),
        ...(q.toDate ? { toDate: q.toDate } : {}),
      },
      page,
    );
    return {
      ...page,
      total,
      items: rows.map(({ p, partyName, accountName }) => ({
        id: p.id,
        documentNumber: p.documentNumber,
        direction: p.direction as Payment['direction'],
        partyName,
        financialAccountName: accountName,
        businessDate: p.businessDate,
        amount: fmt(p.amount),
        allocatedAmount: fmt(p.allocatedAmount),
        reference: p.reference,
      })),
    };
  }

  // --- Credit allocation -------------------------------------------------------------------------
  async createCreditAllocation(
    auth: OrgAuthContext,
    input: CreateCreditAllocationRequest,
    key: string,
  ): Promise<CreditAllocation> {
    const orgId = auth.organizationId;
    return this.idem.execute(
      {
        orgId,
        actorUserId: auth.userId,
        operationId: 'createCreditAllocation',
        key,
        request: input,
      },
      async (tx) => {
        const { parse, fmt, settings } = await this.money(tx, orgId);
        const amount = parse(input.amount, 'Amount');
        if (input.businessDate > businessToday(settings.timezone))
          throw AppError.unprocessable(
            'INVALID_BUSINESS_DATE',
            'Future-dated entries are not allowed.',
          );
        const items = new Map(
          (await this.openItems.lockMany(tx, orgId, [input.debitItemId, input.creditItemId])).map(
            (i) => [i.id, i],
          ),
        );
        const debit = items.get(input.debitItemId);
        const credit = items.get(input.creditItemId);
        if (
          !debit ||
          !credit ||
          debit.id === credit.id ||
          debit.kind !== credit.kind ||
          debit.partyId !== credit.partyId ||
          debit.status !== 'OPEN' ||
          credit.status !== 'OPEN'
        )
          throw AppError.unprocessable(
            'INVALID_ALLOCATION',
            'Both items must be open and belong to the same party and ledger.',
          );
        const owed = d(debit.originalAmount).minus(debit.settledAmount);
        const available = d(credit.originalAmount).minus(credit.settledAmount).negated();
        if (owed.lte(0) || available.lte(0) || amount.gt(owed) || amount.gt(available))
          throw AppError.unprocessable(
            'ALLOCATION_EXCEEDS_OUTSTANDING',
            'The amount exceeds the outstanding item or the available credit.',
          );
        const [row] = await tx
          .insert(creditAllocations)
          .values({
            orgId,
            kind: debit.kind,
            partyId: debit.partyId,
            debitItemId: debit.id,
            creditItemId: credit.id,
            amount: amount.toFixed(6),
            businessDate: input.businessDate,
            createdBy: auth.userId,
          })
          .returning();
        await this.openItems.settle(tx, orgId, debit.id, amount.toFixed(6));
        await this.openItems.settle(tx, orgId, credit.id, amount.negated().toFixed(6));
        await this.audit.record(tx, {
          orgId,
          actorUserId: auth.userId,
          action: 'credit_allocation.posted',
          entityType: 'credit_allocation',
          entityId: row!.id,
          correlationId: auth.requestId ?? null,
          after: { debitItemId: debit.id, creditItemId: credit.id, amount: amount.toFixed() },
        });
        return {
          id: row!.id,
          kind: debit.kind as CreditAllocation['kind'],
          partyId: debit.partyId,
          debitItemId: debit.id,
          creditItemId: credit.id,
          amount: fmt(amount),
          businessDate: input.businessDate,
        };
      },
    );
  }

  // --- Fund transfers ----------------------------------------------------------------------------
  async createTransfer(auth: OrgAuthContext, input: CreateFundTransferRequest, key: string) {
    const orgId = auth.organizationId;
    const id = await this.idem.execute(
      { orgId, actorUserId: auth.userId, operationId: 'createFundTransfer', key, request: input },
      async (tx) => {
        const { parse } = await this.money(tx, orgId);
        const amount = parse(input.amount, 'Amount');
        const fee = parse(input.fee ?? '0', 'Fee', true);
        const kind = input.kind ?? 'TRANSFER';
        if (input.fromAccountId === input.toAccountId)
          throw AppError.unprocessable('SAME_ACCOUNT', 'Choose two different accounts.');
        if (fee.gte(amount))
          throw AppError.unprocessable('INVALID_FEE', 'The fee must be less than the amount.');
        await this.assertDate(tx, auth, input.businessDate);
        const accounts = await this.lockForMovement(tx, auth, [
          input.fromAccountId,
          input.toAccountId,
        ]);
        const from = accounts.get(input.fromAccountId)!;
        const to = accounts.get(input.toAccountId)!;
        if (
          kind === 'SETTLEMENT' &&
          (!['CARD_CLEARING', 'WALLET_CLEARING'].includes(from.kind) || to.kind !== 'BANK')
        )
          throw AppError.unprocessable(
            'INVALID_SETTLEMENT',
            'A settlement moves a card or wallet clearing account into a bank account.',
          );
        await this.assertFunds(tx, orgId, from, amount);
        const transferId = newId();
        const documentNumber = await this.numbering.next(tx, {
          orgId,
          documentType: 'FUND_TRANSFER',
          prefix: kind === 'SETTLEMENT' ? 'ST' : 'FT',
          periodKey: input.businessDate.slice(0, 4),
        });
        const journal = await this.posting.postSystem(
          tx,
          orgId,
          {
            businessDate: input.businessDate,
            description: `${documentNumber} ${from.name} -> ${to.name}`,
            branchId: from.branchId ?? to.branchId,
            sourceType: 'fund_transfer',
            sourceId: transferId,
            sourceEvent: kind,
            lines: [
              { accountId: to.glAccountId, amount: amount.minus(fee) },
              { mappingKey: 'BANK_CHARGES', amount: fee },
              { accountId: from.glAccountId, amount: amount.negated() },
            ],
          },
          auth,
        );
        await this.repo.insertTransfer(tx, {
          id: transferId,
          orgId,
          documentNumber,
          kind,
          fromAccountId: from.id,
          toAccountId: to.id,
          businessDate: input.businessDate,
          amount: amount.toFixed(6),
          fee: fee.toFixed(6),
          reference: input.reference?.trim() || null,
          notes: input.notes?.trim() || null,
          journalEntryId: journal.entry.id,
          createdBy: auth.userId,
        });
        await this.audit.record(tx, {
          orgId,
          actorUserId: auth.userId,
          action: 'fund_transfer.posted',
          entityType: 'fund_transfer',
          entityId: transferId,
          correlationId: auth.requestId ?? null,
          after: { kind, from: from.id, to: to.id, amount: amount.toFixed(), fee: fee.toFixed() },
        });
        return transferId;
      },
    );
    const list = await this.listTransfers(auth, {}, { page: 1, pageSize: 1 }, id);
    return list.items[0]!;
  }

  async listTransfers(
    auth: OrgAuthContext,
    q: ListFundTransfersParams,
    page: PageRequest,
    id?: string,
  ): Promise<FundTransferList> {
    const { fmt } = await this.money(this.uow.db, auth.organizationId);
    const { rows, total } = await this.repo.listTransfers(
      this.uow.db,
      auth.organizationId,
      {
        ...(id ? { id } : {}),
        ...(q.financialAccountId ? { financialAccountId: q.financialAccountId } : {}),
        ...(q.fromDate ? { fromDate: q.fromDate } : {}),
        ...(q.toDate ? { toDate: q.toDate } : {}),
      },
      page,
    );
    return {
      ...page,
      total,
      items: rows.map(({ t, fromName, toName }): FundTransfer => ({
        id: t.id,
        documentNumber: t.documentNumber,
        kind: t.kind as FundTransfer['kind'],
        fromAccountId: t.fromAccountId,
        fromAccountName: fromName,
        toAccountId: t.toAccountId,
        toAccountName: toName,
        businessDate: t.businessDate,
        amount: fmt(t.amount),
        fee: fmt(t.fee),
        netAmount: fmt(d(t.amount).minus(t.fee)),
        reference: t.reference,
        notes: t.notes,
        journalEntryId: t.journalEntryId,
        createdAt: t.createdAt.toISOString(),
      })),
    };
  }
}
