import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  AdjustBankStatementLineRequest,
  BankReconciliation,
  BankReconciliationList,
  BankReconciliationPreview,
  BankStatementLine,
  BankStatementLineList,
  CloseBankReconciliationRequest,
  ImportBankStatementRequest,
  ImportBankStatementResult,
} from '@erp/contracts';
import type { BankStatementLineRow, TransactionContext } from '@erp/db';
import { ExactDecimal, toDecimalString } from '@erp/domain';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { isPgError, PG } from '../../../core/db/pg-errors.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import type { PageRequest } from '../../../core/http/pagination.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import { IdempotencyService } from '../../../core/platform/idempotency.service.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import { TenantSettingsService } from '../../../core/tenancy/tenant-settings.service.ts';
import { PostingService } from '../../accounting/public.ts';
import { TreasuryRepository } from '../infrastructure/treasury.repository.ts';
import { TreasuryService } from './treasury.service.ts';

const d = (v: string | number) => new ExactDecimal(v);
const RECONCILABLE = new Set(['BANK', 'WALLET', 'CARD_CLEARING', 'WALLET_CLEARING']);

/** Bank statement import, one-to-one matching and reconciliation close (spec §12.4). */
@Injectable()
export class ReconciliationService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly repo: TreasuryRepository,
    private readonly treasury: TreasuryService,
    private readonly posting: PostingService,
    private readonly idem: IdempotencyService,
    private readonly tenant: TenantSettingsService,
    private readonly audit: AuditService,
  ) {}

  private async fmt(orgId: string) {
    const s = await this.tenant.get(this.uow.db, orgId);
    return (v: string | InstanceType<typeof ExactDecimal>) =>
      toDecimalString(typeof v === 'string' ? d(v) : v, s.currencyMinorUnits);
  }

  private async account(auth: OrgAuthContext, id: string) {
    const account = await this.treasury.getAccount(auth, id);
    if (!RECONCILABLE.has(account.kind))
      throw AppError.unprocessable(
        'NOT_RECONCILABLE',
        'Cash drawers are reconciled through register shifts, not bank statements.',
      );
    return account;
  }

  private presentLine(
    l: BankStatementLineRow,
    entryNumber: string | null,
    fmt: (v: string) => string,
  ): BankStatementLine {
    return {
      id: l.id,
      financialAccountId: l.financialAccountId,
      statementDate: l.statementDate,
      amount: fmt(l.amount),
      reference: l.reference,
      description: l.description,
      journalLineId: l.journalLineId,
      matchedEntryNumber: entryNumber,
      reconciliationId: l.reconciliationId,
    };
  }

  async listLines(
    auth: OrgAuthContext,
    id: string,
    status: 'UNMATCHED' | 'MATCHED' | 'ALL',
    page: PageRequest,
  ): Promise<BankStatementLineList> {
    await this.account(auth, id);
    const fmt = await this.fmt(auth.organizationId);
    const { rows, total } = await this.repo.listStatementLines(
      this.uow.db,
      auth.organizationId,
      id,
      status,
      page,
    );
    return {
      ...page,
      total,
      items: rows.map((r) => this.presentLine(r.line, r.entryNumber, fmt)),
    };
  }

  private async line(auth: OrgAuthContext, id: string) {
    const fmt = await this.fmt(auth.organizationId);
    const base = await this.repo.getStatementLine(this.uow.db, auth.organizationId, id);
    if (!base) throw AppError.notFound('Statement line');
    const { rows } = await this.repo.listStatementLines(
      this.uow.db,
      auth.organizationId,
      base.financialAccountId,
      'ALL',
      { page: 1, pageSize: 1 },
      id,
    );
    return this.presentLine(rows[0]!.line, rows[0]!.entryNumber, fmt);
  }

  async importLines(
    auth: OrgAuthContext,
    id: string,
    input: ImportBankStatementRequest,
  ): Promise<ImportBankStatementResult> {
    const orgId = auth.organizationId;
    await this.account(auth, id);
    const settings = await this.tenant.get(this.uow.db, orgId);
    const seen = new Map<string, number>();
    const rows = input.lines.map((l) => {
      const amount = d(l.amount);
      if (amount.isZero() || amount.decimalPlaces() > settings.currencyMinorUnits)
        throw AppError.unprocessable(
          'INVALID_AMOUNT',
          `Statement amounts must be non-zero with at most ${settings.currencyMinorUnits} decimals.`,
        );
      const base = JSON.stringify([
        l.statementDate,
        amount.toFixed(6),
        l.reference?.trim() ?? '',
        l.description?.trim() ?? '',
      ]);
      // Identical rows in one file (e.g. two equal fees) stay distinct; re-imports dedupe.
      const n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      return {
        orgId,
        financialAccountId: id,
        statementDate: l.statementDate,
        amount: amount.toFixed(6),
        reference: l.reference?.trim() || null,
        description: l.description?.trim() || null,
        fingerprint: createHash('sha256').update(`${base}#${n}`).digest('hex'),
        importedBy: auth.userId,
      };
    });
    const imported = await this.uow.run(async (tx) => {
      const count = await this.repo.insertStatementLines(tx, rows);
      await this.audit.record(tx, {
        orgId,
        actorUserId: auth.userId,
        action: 'bank_statement.imported',
        entityType: 'financial_account',
        entityId: id,
        correlationId: auth.requestId ?? null,
        after: { rows: rows.length, imported: count },
      });
      return count;
    });
    return { imported, duplicates: rows.length - imported };
  }

  private async lockLine(tx: TransactionContext, auth: OrgAuthContext, id: string) {
    const line = await this.repo.getStatementLine(tx, auth.organizationId, id, true);
    if (!line) throw AppError.notFound('Statement line');
    const account = await this.account(auth, line.financialAccountId);
    if (line.reconciliationId)
      throw AppError.conflict('LINE_RECONCILED', 'The line belongs to a closed reconciliation.');
    return { line, account };
  }

  async match(auth: OrgAuthContext, id: string, journalLineId: string) {
    await this.uow.run(async (tx) => {
      const { line, account } = await this.lockLine(tx, auth, id);
      if (line.journalLineId)
        throw AppError.conflict('LINE_MATCHED', 'Unmatch the line before matching it again.');
      const gl = await this.repo.postedJournalLine(tx, auth.organizationId, journalLineId);
      if (!gl || gl.account_id !== account.glAccountId)
        throw AppError.unprocessable(
          'INVALID_MATCH',
          'Match a posted journal line of this account’s GL account.',
        );
      if (!d(gl.net).eq(line.amount))
        throw AppError.unprocessable(
          'AMOUNT_MISMATCH',
          'The journal line amount differs from the statement amount.',
        );
      try {
        await this.repo.setStatementMatch(tx, id, journalLineId);
      } catch (e) {
        if (isPgError(e, PG.uniqueViolation))
          throw AppError.conflict('ALREADY_CLEARED', 'That journal line is already matched.');
        throw e;
      }
    });
    return this.line(auth, id);
  }

  async unmatch(auth: OrgAuthContext, id: string) {
    await this.uow.run(async (tx) => {
      const { line } = await this.lockLine(tx, auth, id);
      if (!line.journalLineId)
        throw AppError.conflict('LINE_UNMATCHED', 'The line is not matched.');
      await this.repo.setStatementMatch(tx, id, null);
    });
    return this.line(auth, id);
  }

  async adjust(
    auth: OrgAuthContext,
    id: string,
    input: AdjustBankStatementLineRequest,
    key: string,
  ) {
    const orgId = auth.organizationId;
    await this.idem.execute(
      {
        orgId,
        actorUserId: auth.userId,
        operationId: 'adjustBankStatementLine',
        key,
        request: { id, ...input },
      },
      async (tx) => {
        const { line, account } = await this.lockLine(tx, auth, id);
        if (line.journalLineId)
          throw AppError.conflict('LINE_MATCHED', 'The line is already matched.');
        const counter = await this.repo.glAccount(tx, orgId, input.accountId);
        if (
          !counter ||
          !counter.isPosting ||
          counter.isControl ||
          counter.status !== 'ACTIVE' ||
          counter.id === account.glAccountId
        )
          throw AppError.unprocessable(
            'INVALID_ACCOUNT',
            'Choose an active posting account that is not a control account.',
          );
        await this.posting.assertPostingDate(tx, orgId, line.statementDate, auth);
        const amount = d(line.amount);
        const journal = await this.posting.postSystem(
          tx,
          orgId,
          {
            businessDate: line.statementDate,
            description: input.description.trim(),
            branchId: account.branchId,
            sourceType: 'bank_statement_line',
            sourceId: line.id,
            sourceEvent: 'ADJUSTED',
            lines: [
              { accountId: account.glAccountId, amount },
              { accountId: counter.id, amount: amount.negated() },
            ],
          },
          auth,
        );
        const gl = await this.repo.journalLineOfEntry(
          tx,
          orgId,
          journal.entry.id,
          account.glAccountId,
        );
        await this.repo.setStatementMatch(tx, id, gl!.id);
        return { journalEntryId: journal.entry.id };
      },
    );
    return this.line(auth, id);
  }

  private async compute(
    db: Parameters<TreasuryRepository['glBalance']>[0],
    orgId: string,
    account: { id: string; glAccountId: string },
    statementDate: string,
    statementBalance: string,
  ) {
    const gl = d(await this.repo.glBalance(db, orgId, account.glAccountId, statementDate));
    const uncleared = await this.repo.unclearedLines(
      db,
      orgId,
      account.id,
      account.glAccountId,
      statementDate,
    );
    const net = uncleared.reduce((s, l) => s.plus(l.net), d(0));
    const unmatched = await this.repo.unmatchedStatementCount(db, orgId, account.id, statementDate);
    const difference = gl.minus(statementBalance).minus(net);
    return { gl, uncleared, net, unmatched, difference };
  }

  async preview(
    auth: OrgAuthContext,
    id: string,
    statementDate: string,
    statementBalance: string,
  ): Promise<BankReconciliationPreview> {
    const account = await this.account(auth, id);
    const fmt = await this.fmt(auth.organizationId);
    const c = await this.compute(
      this.uow.db,
      auth.organizationId,
      account,
      statementDate,
      statementBalance,
    );
    const latest = await this.repo.latestReconciliation(this.uow.db, auth.organizationId, id);
    return {
      financialAccountId: id,
      statementDate,
      statementBalance: fmt(statementBalance),
      glBalance: fmt(c.gl),
      unclearedNet: fmt(c.net),
      difference: fmt(c.difference),
      unmatchedStatementLines: c.unmatched,
      unclearedItems: c.uncleared.map((l) => ({
        journalLineId: l.journal_line_id,
        entryNumber: l.entry_number,
        businessDate: l.business_date,
        description: l.description,
        amount: fmt(l.net),
      })),
      canClose:
        c.difference.isZero() &&
        c.unmatched === 0 &&
        (!latest || latest.statementDate < statementDate),
    };
  }

  async close(auth: OrgAuthContext, input: CloseBankReconciliationRequest) {
    const orgId = auth.organizationId;
    const account = await this.account(auth, input.financialAccountId);
    const id = await this.uow.run(async (tx) => {
      await this.repo.lockAccounts(tx, orgId, [account.id]);
      const latest = await this.repo.latestReconciliation(tx, orgId, account.id);
      if (latest && latest.statementDate >= input.statementDate)
        throw AppError.conflict(
          'RECONCILIATION_EXISTS',
          `Already reconciled through ${latest.statementDate}.`,
        );
      const c = await this.compute(tx, orgId, account, input.statementDate, input.statementBalance);
      if (c.unmatched > 0)
        throw AppError.unprocessable(
          'UNMATCHED_STATEMENT_LINES',
          `${c.unmatched} statement line(s) up to this date are not matched or adjusted.`,
        );
      if (!c.difference.isZero())
        throw AppError.unprocessable(
          'RECONCILIATION_DIFFERENCE',
          `Unexplained difference of ${c.difference.toFixed()} remains.`,
        );
      const { row, cleared } = await this.repo.insertReconciliation(tx, {
        orgId,
        financialAccountId: account.id,
        statementDate: input.statementDate,
        statementBalance: d(input.statementBalance).toFixed(6),
        glBalance: c.gl.toFixed(6),
        unclearedNet: c.net.toFixed(6),
        notes: input.notes?.trim() || null,
        closedBy: auth.userId,
      });
      await this.audit.record(tx, {
        orgId,
        actorUserId: auth.userId,
        action: 'bank_reconciliation.closed',
        entityType: 'bank_reconciliation',
        entityId: row.id,
        correlationId: auth.requestId ?? null,
        after: { statementDate: input.statementDate, cleared },
      });
      return row.id;
    });
    const list = await this.list(auth, account.id, { page: 1, pageSize: 200 });
    return list.items.find((r) => r.id === id)!;
  }

  async list(
    auth: OrgAuthContext,
    financialAccountId: string | undefined,
    page: PageRequest,
  ): Promise<BankReconciliationList> {
    const fmt = await this.fmt(auth.organizationId);
    const { rows, total } = await this.repo.listReconciliations(
      this.uow.db,
      auth.organizationId,
      financialAccountId,
      page,
    );
    return {
      ...page,
      total,
      items: rows.map(({ r, cleared }): BankReconciliation => ({
        id: r.id,
        financialAccountId: r.financialAccountId,
        statementDate: r.statementDate,
        statementBalance: fmt(r.statementBalance),
        glBalance: fmt(r.glBalance),
        unclearedNet: fmt(r.unclearedNet),
        clearedLines: Number(cleared),
        notes: r.notes,
        closedAt: r.closedAt.toISOString(),
      })),
    };
  }
}
