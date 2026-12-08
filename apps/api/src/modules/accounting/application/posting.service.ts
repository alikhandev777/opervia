import { Injectable } from '@nestjs/common';
import type { TransactionContext } from '@erp/db';
import { ExactDecimal } from '@erp/domain';
import { AppError } from '../../../core/errors/app-error.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import { NumberingService } from '../../../core/platform/numbering.service.ts';
import { OutboxService } from '../../../core/platform/outbox.service.ts';
import { TenantSettingsService } from '../../../core/tenancy/tenant-settings.service.ts';
import {
  lineAmountErrors,
  type PostingProblem,
  postingProblems,
  reversedLines,
} from '../domain/journal-rules.ts';
import { AccountsRepository } from '../infrastructure/accounts.repository.ts';
import { MappingsRepository } from '../infrastructure/mappings.repository.ts';
import { FiscalRepository } from '../infrastructure/fiscal.repository.ts';
import { type JournalRecord, JournalsRepository } from '../infrastructure/journals.repository.ts';

/** A subledger-generated journal line addressed by semantic mapping key (spec §12.1). */
export interface SystemJournalLine {
  /** Semantic key, or an explicit posting account (e.g. a chosen cash counter account). */
  mappingKey?: string;
  accountId?: string;
  /** Signed amount at currency precision: positive = debit, negative = credit. Zero lines are dropped. */
  amount: InstanceType<typeof ExactDecimal>;
  description?: string | null;
  partyId?: string | null;
  branchId?: string | null;
}

export interface SystemJournalCommand {
  businessDate: string;
  description: string;
  branchId: string | null;
  sourceType: string;
  sourceId: string;
  sourceEvent: string;
  lines: SystemJournalLine[];
}

export interface PostingActor {
  userId: string;
  branchId: string | null;
  permissions: ReadonlySet<string>;
  requestId?: string | undefined;
}

function problemToError(problem: PostingProblem, all: PostingProblem[]): AppError {
  const fieldErrors = all.map((p) => ({
    field: 'body',
    code: p.code,
    message:
      p.code === 'UNBALANCED_JOURNAL'
        ? `Debits ${p.debit} must equal credits ${p.credit} and be greater than zero.`
        : p.code === 'TOO_FEW_LINES'
          ? 'A journal entry needs at least two lines.'
          : p.code === 'CONTROL_ACCOUNT_RESTRICTED'
            ? `Account ${p.accountCode} is a control account fed by a subledger.`
            : `Account ${p.accountCode} is not an active posting account.`,
  }));
  const code = problem.code === 'TOO_FEW_LINES' ? 'UNBALANCED_JOURNAL' : problem.code;
  return AppError.unprocessable(
    code,
    fieldErrors[0]?.message ?? 'The journal cannot be posted.',
    fieldErrors,
  );
}

/**
 * The ONLY writer of posted journals (spec §5.1 PostingService.post(tx, command)). Callers open
 * the transaction and pass it in, so stock, documents and journals of one business event commit
 * or roll back together. Lock order: entry (FOR UPDATE) -> fiscal period (FOR SHARE, conflicts with
 * period close) -> accounts (FOR SHARE, ordered by id) -> document sequence row.
 */
@Injectable()
export class PostingService {
  constructor(
    private readonly journals: JournalsRepository,
    private readonly accounts: AccountsRepository,
    private readonly fiscal: FiscalRepository,
    private readonly mappings: MappingsRepository,
    private readonly numbering: NumberingService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly tenant: TenantSettingsService,
  ) {}

  async postDraft(
    tx: TransactionContext,
    orgId: string,
    entryId: string,
    actor: PostingActor,
    options: { expectedVersion?: number; reversal?: boolean; system?: boolean } = {},
  ): Promise<JournalRecord> {
    const record = await this.journals.lock(tx, orgId, entryId, actor.branchId);
    if (!record) throw AppError.notFound('Journal entry');
    const { entry, lines } = record;
    if (entry.status !== 'DRAFT') {
      throw AppError.conflict(
        'INVALID_STATE',
        `The journal entry is ${entry.status} and cannot be posted.`,
      );
    }
    if (options.expectedVersion !== undefined && entry.version !== options.expectedVersion) {
      throw AppError.staleVersion();
    }

    const settings = await this.tenant.get(tx, orgId, true);
    if (entry.currency !== settings.baseCurrency) {
      throw AppError.unprocessable(
        'CURRENCY_MISMATCH',
        'Journal currency must equal the organization base currency.',
      );
    }
    const period = await this.fiscal.periodForDate(tx, orgId, entry.businessDate);
    if (!period) {
      throw AppError.unprocessable(
        'PERIOD_NOT_FOUND',
        `No fiscal period covers ${entry.businessDate}.`,
      );
    }
    if (period.status === 'CLOSED' || period.fiscalYearStatus === 'CLOSED') {
      throw AppError.unprocessable(
        'PERIOD_CLOSED',
        `The fiscal period containing ${entry.businessDate} is closed.`,
      );
    }
    if (period.status === 'SOFT_CLOSED' && !actor.permissions.has('journal.post_soft_closed')) {
      throw AppError.unprocessable(
        'PERIOD_CLOSED',
        `The fiscal period containing ${entry.businessDate} is soft-closed; posting requires journal.post_soft_closed.`,
      );
    }

    const amountErrors = lineAmountErrors(lines, settings.currencyMinorUnits);
    if (amountErrors.length) {
      throw AppError.unprocessable(
        'AMOUNT_PRECISION_EXCEEDED',
        'Line amounts are invalid for posting.',
        amountErrors,
      );
    }
    const accountIds = [...new Set(lines.map((l) => l.accountId))].sort();
    const accounts = new Map(
      (await this.accounts.lockForPosting(tx, orgId, accountIds)).map((a) => [a.id, a]),
    );
    const problems = postingProblems(lines, accounts, settings.currencyMinorUnits, {
      allowControlAccounts: options.reversal === true || options.system === true,
      allowInactiveAccounts: options.reversal === true,
    });
    if (problems.length) throw problemToError(problems[0] as PostingProblem, problems);

    const totals = lines.reduce(
      (acc, l) => ({ debit: acc.debit.plus(l.debit), credit: acc.credit.plus(l.credit) }),
      { debit: new ExactDecimal(0), credit: new ExactDecimal(0) },
    );
    const entryNumber = await this.numbering.next(tx, {
      orgId,
      documentType: 'JOURNAL',
      prefix: 'JV',
      periodKey: period.fiscalYearCode,
    });
    await this.journals.markPosted(tx, orgId, entryId, {
      entryNumber,
      fiscalPeriodId: period.id,
      totalDebit: totals.debit.toFixed(6),
      totalCredit: totals.credit.toFixed(6),
      postedBy: actor.userId,
    });
    await this.audit.record(tx, {
      orgId,
      branchId: entry.branchId,
      actorUserId: actor.userId,
      action: 'journal.posted',
      entityType: 'journal_entry',
      entityId: entryId,
      correlationId: actor.requestId ?? null,
      after: {
        entryNumber,
        businessDate: entry.businessDate,
        kind: entry.kind,
        totalDebit: totals.debit.toFixed(settings.currencyMinorUnits),
      },
    });
    await this.outbox.enqueue(tx, {
      orgId,
      eventType: 'accounting.journal_posted',
      aggregateType: 'journal_entry',
      aggregateId: entryId,
      payload: { entryId, entryNumber, businessDate: entry.businessDate, kind: entry.kind },
    });
    return (await this.journals.get(tx, orgId, entryId)) as JournalRecord;
  }

  /**
   * Posts a REVERSAL entry (debits/credits swapped) and links it to the original. The original
   * remains in history; an entry can be reversed once and reversals cannot be reversed.
   */
  async reverse(
    tx: TransactionContext,
    orgId: string,
    entryId: string,
    input: { businessDate: string; reason: string },
    actor: PostingActor,
  ): Promise<JournalRecord> {
    const original = await this.journals.lock(tx, orgId, entryId, actor.branchId);
    if (!original) throw AppError.notFound('Journal entry');
    const { entry } = original;
    if (entry.status !== 'POSTED') {
      throw AppError.conflict('INVALID_STATE', 'Only posted journal entries can be reversed.');
    }
    if (entry.reversedByEntryId) {
      throw AppError.conflict(
        'ALREADY_REVERSED',
        `Journal entry ${entry.entryNumber} is already reversed.`,
      );
    }
    if (entry.kind === 'SYSTEM') {
      throw AppError.unprocessable(
        'SOURCE_REVERSAL_REQUIRED',
        'Correct this posting through its originating document.',
      );
    }
    if (entry.kind === 'REVERSAL') {
      throw AppError.unprocessable(
        'CANNOT_REVERSE_REVERSAL',
        'A reversal entry cannot itself be reversed.',
      );
    }
    if (input.businessDate < entry.businessDate) {
      throw AppError.unprocessable(
        'REVERSAL_DATE_BEFORE_ORIGINAL',
        'The reversal date cannot precede the original entry date.',
      );
    }
    const draft = await this.journals.insertDraft(
      tx,
      {
        orgId,
        businessDate: input.businessDate,
        kind: 'REVERSAL',
        description: `Reversal of ${entry.entryNumber}: ${input.reason}`.slice(0, 500),
        currency: entry.currency,
        branchId: entry.branchId,
        reversalOfEntryId: entry.id,
        createdBy: actor.userId,
      },
      reversedLines(original.lines).map((l) => ({
        accountId: l.accountId,
        debit: l.debit,
        credit: l.credit,
        description: l.description,
        branchId: l.branchId,
      })),
    );
    const posted = await this.postDraft(tx, orgId, draft.id, actor, { reversal: true });
    await this.journals.linkReversal(tx, orgId, entry.id, draft.id);
    await this.audit.record(tx, {
      orgId,
      branchId: entry.branchId,
      actorUserId: actor.userId,
      action: 'journal.reversed',
      entityType: 'journal_entry',
      entityId: entry.id,
      reason: input.reason,
      correlationId: actor.requestId ?? null,
      after: {
        reversalEntryId: draft.id,
        reversalNumber: posted.entry.entryNumber,
        businessDate: input.businessDate,
      },
    });
    return posted;
  }

  /**
   * Posts a SYSTEM journal for a subledger event (GRN, supplier invoice, stock adjustment...).
   * Accounts are resolved from mapping keys inside the caller's transaction; control accounts are
   * permitted because the subledger document is the source of truth. The unique source index
   * (source_type, source_id, source_event) makes a duplicate posting impossible.
   */
  async postSystem(
    tx: TransactionContext,
    orgId: string,
    command: SystemJournalCommand,
    actor: PostingActor,
  ): Promise<JournalRecord> {
    const settings = await this.tenant.get(tx, orgId);
    const merged = new Map<string, SystemJournalLine>();
    for (const line of command.lines) {
      if (line.amount.isZero()) continue;
      const key = [
        line.mappingKey ?? line.accountId,
        line.partyId ?? '',
        line.branchId ?? command.branchId ?? '',
        line.amount.isPositive() ? 'D' : 'C',
        line.description ?? '',
      ].join('|');
      const prev = merged.get(key);
      merged.set(key, prev ? { ...prev, amount: prev.amount.plus(line.amount) } : line);
    }
    const resolved = [];
    const keys = [
      ...new Set(
        [...merged.values()].flatMap((l) => (!l.accountId && l.mappingKey ? [l.mappingKey] : [])),
      ),
    ];
    const mapped = await this.mappings.accountsForKeys(tx, orgId, keys);
    for (const line of merged.values()) {
      const accountId = line.accountId ?? mapped.get(line.mappingKey as string);
      if (!accountId) {
        throw AppError.unprocessable(
          'MAPPING_MISSING',
          `Account mapping ${line.mappingKey} is not configured for this organization.`,
        );
      }
      const abs = line.amount.abs().toFixed(settings.currencyMinorUnits);
      resolved.push({
        accountId,
        debit: line.amount.isPositive() ? abs : '0',
        credit: line.amount.isPositive() ? '0' : abs,
        description: line.description ?? null,
        branchId: line.branchId ?? command.branchId,
        partyId: line.partyId ?? null,
      });
    }
    const draft = await this.journals.insertDraft(
      tx,
      {
        orgId,
        businessDate: command.businessDate,
        kind: 'SYSTEM',
        description: command.description.slice(0, 500),
        currency: settings.baseCurrency,
        branchId: command.branchId,
        sourceType: command.sourceType,
        sourceId: command.sourceId,
        sourceEvent: command.sourceEvent,
        createdBy: actor.userId,
      },
      resolved,
    );
    return this.postDraft(tx, orgId, draft.id, { ...actor, branchId: null }, { system: true });
  }

  /** Resolve the drawer and validate an explicitly selected counter account before a cash event. */
  async cashEventAccounts(
    tx: TransactionContext,
    orgId: string,
    counterId: string,
    type: 'PAY_IN' | 'PAY_OUT',
  ) {
    const cash = await this.mappings.get(tx, orgId, 'CASH_ON_HAND');
    if (!cash) throw AppError.unprocessable('MAPPING_MISSING', 'Cash on hand is not configured.');
    const rows = await this.accounts.lockForPosting(tx, orgId, [cash.accountId, counterId]);
    const drawer = rows.find((row) => row.id === cash.accountId);
    const counter = rows.find((row) => row.id === counterId);
    const eligible =
      counter &&
      counter.status === 'ACTIVE' &&
      counter.isPosting &&
      !counter.isControl &&
      ((counter.accountType === 'ASSET' && ['CASH', 'BANK'].includes(counter.subtype ?? '')) ||
        (type === 'PAY_OUT' && counter.accountType === 'EXPENSE'));
    if (
      !drawer ||
      drawer.status !== 'ACTIVE' ||
      !drawer.isPosting ||
      drawer.isControl ||
      drawer.accountType !== 'ASSET' ||
      !eligible ||
      cash.accountId === counterId
    ) {
      throw AppError.unprocessable(
        'INVALID_CASH_ACCOUNT',
        'Select a distinct active cash/bank account, or an expense account for a pay-out.',
      );
    }
    return { cashAccountId: cash.accountId, counterAccountId: counterId };
  }

  /**
   * Period gate for subledger events that may not produce a journal (e.g. a same-account stock
   * transfer): the business date must fall in an open (or, with permission, soft-closed) period.
   */
  async assertPostingDate(
    tx: TransactionContext,
    orgId: string,
    businessDate: string,
    actor: PostingActor,
  ): Promise<void> {
    const period = await this.fiscal.periodForDate(tx, orgId, businessDate);
    if (!period)
      throw AppError.unprocessable('PERIOD_NOT_FOUND', `No fiscal period covers ${businessDate}.`);
    if (period.status === 'CLOSED' || period.fiscalYearStatus === 'CLOSED') {
      throw AppError.unprocessable(
        'PERIOD_CLOSED',
        `The fiscal period containing ${businessDate} is closed.`,
      );
    }
    if (period.status === 'SOFT_CLOSED' && !actor.permissions.has('journal.post_soft_closed')) {
      throw AppError.unprocessable(
        'PERIOD_CLOSED',
        `The fiscal period containing ${businessDate} is soft-closed; posting requires journal.post_soft_closed.`,
      );
    }
  }

  /** Validates line amounts for drafts (precision and one-sided lines). */
  async assertDraftLines(
    tx: TransactionContext,
    orgId: string,
    lines: { debit: string; credit: string }[],
  ) {
    const settings = await this.tenant.get(tx, orgId);
    const errors = lineAmountErrors(lines, settings.currencyMinorUnits);
    if (errors.length) {
      throw AppError.unprocessable(
        'INVALID_JOURNAL_LINES',
        'One or more journal lines are invalid.',
        errors,
      );
    }
    return settings;
  }
}
