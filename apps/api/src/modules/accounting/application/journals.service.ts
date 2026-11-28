import { Injectable } from '@nestjs/common';
import type { JournalEntry, JournalEntryList } from '@erp/contracts';
import type { TransactionContext } from '@erp/db';
import { isPgError, PG } from '../../../core/db/pg-errors.ts';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import type { PageRequest } from '../../../core/http/pagination.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import { IdempotencyService } from '../../../core/platform/idempotency.service.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import { TenantSettingsService } from '../../../core/tenancy/tenant-settings.service.ts';
import {
  type JournalFilters,
  type JournalLineValues,
  type JournalRecord,
  JournalsRepository,
} from '../infrastructure/journals.repository.ts';
import { PostingService } from './posting.service.ts';
import { presentJournal, presentJournalSummary } from './presenters.ts';

export interface JournalLineInput {
  accountId: string;
  debit: string;
  credit: string;
  description?: string | null;
  branchId?: string | null;
}

const toLineValues = (lines: JournalLineInput[]): JournalLineValues[] =>
  lines.map((l) => ({
    accountId: l.accountId,
    debit: l.debit,
    credit: l.credit,
    description: l.description ?? null,
    branchId: l.branchId ?? null,
  }));

/** Maps tenant-qualified FK violations on drafts to business errors. */
function mapReferenceError(error: unknown): never {
  if (isPgError(error, PG.foreignKeyViolation, 'journal_lines_account_fk')) {
    throw AppError.unprocessable(
      'ACCOUNT_NOT_FOUND',
      'A line references an account that does not exist in this organization.',
    );
  }
  if (
    isPgError(error, PG.foreignKeyViolation, 'journal_lines_branch_fk') ||
    isPgError(error, PG.foreignKeyViolation, 'journal_entries_branch_fk')
  ) {
    throw AppError.unprocessable(
      'BRANCH_NOT_FOUND',
      'The branch does not exist in this organization.',
    );
  }
  throw error;
}

function assertBranchInput(
  branchId: string | null,
  input: { branchId?: string | null; lines?: JournalLineInput[] },
) {
  if (
    branchId &&
    ((input.branchId != null && input.branchId !== branchId) ||
      input.lines?.some((line) => line.branchId && line.branchId !== branchId))
  ) {
    throw new AppError(
      403,
      'SCOPE_MISMATCH',
      'Forbidden',
      'The journal must belong to the active branch.',
    );
  }
}

@Injectable()
export class JournalsService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly repository: JournalsRepository,
    private readonly posting: PostingService,
    private readonly idempotency: IdempotencyService,
    private readonly tenant: TenantSettingsService,
    private readonly audit: AuditService,
  ) {}

  private async present(tx: TransactionContext, orgId: string, record: JournalRecord) {
    const settings = await this.tenant.get(tx, orgId);
    return presentJournal(record, settings.currencyMinorUnits);
  }

  async list(
    auth: OrgAuthContext,
    filters: JournalFilters,
    page: PageRequest,
  ): Promise<JournalEntryList> {
    const settings = await this.tenant.get(this.uow.db, auth.organizationId);
    const { rows, total } = await this.repository.list(
      this.uow.db,
      auth.organizationId,
      filters,
      page,
      auth.branchId,
    );
    return {
      items: rows.map((r) =>
        presentJournalSummary(r.entry, r.debit, r.credit, settings.currencyMinorUnits),
      ),
      ...page,
      total,
    };
  }

  async get(auth: OrgAuthContext, id: string): Promise<JournalEntry> {
    return this.uow.run(
      async (tx) => {
        const record = await this.repository.get(tx, auth.organizationId, id, auth.branchId);
        if (!record) throw AppError.notFound('Journal entry');
        return this.present(tx, auth.organizationId, record);
      },
      { isolationLevel: 'repeatable read' },
    );
  }

  create(
    auth: OrgAuthContext,
    input: {
      businessDate: string;
      description: string;
      kind: 'MANUAL' | 'OPENING';
      branchId?: string | null;
      lines: JournalLineInput[];
    },
  ): Promise<JournalEntry> {
    return this.uow.run(async (tx) => {
      assertBranchInput(auth.branchId, input);
      const settings = await this.posting.assertDraftLines(tx, auth.organizationId, input.lines);
      let entry;
      try {
        entry = await this.repository.insertDraft(
          tx,
          {
            orgId: auth.organizationId,
            businessDate: input.businessDate,
            description: input.description.trim(),
            kind: input.kind,
            currency: settings.baseCurrency,
            branchId: auth.branchId ?? input.branchId ?? null,
            createdBy: auth.userId,
          },
          toLineValues(input.lines),
        );
      } catch (error) {
        mapReferenceError(error);
      }
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'journal.draft_created',
        entityType: 'journal_entry',
        entityId: entry.id,
        correlationId: auth.requestId ?? null,
        after: {
          businessDate: input.businessDate,
          kind: input.kind,
          lineCount: input.lines.length,
        },
      });
      return this.present(
        tx,
        auth.organizationId,
        (await this.repository.get(tx, auth.organizationId, entry.id))!,
      );
    });
  }

  update(
    auth: OrgAuthContext,
    id: string,
    input: {
      businessDate?: string;
      description?: string;
      branchId?: string | null;
      lines?: JournalLineInput[];
      version: number;
    },
  ): Promise<JournalEntry> {
    return this.uow.run(async (tx) => {
      const locked = await this.repository.lock(tx, auth.organizationId, id, auth.branchId);
      if (!locked) throw AppError.notFound('Journal entry');
      if (locked.entry.status !== 'DRAFT') {
        throw AppError.conflict(
          'INVALID_STATE',
          `A ${locked.entry.status} journal entry cannot be changed.`,
        );
      }
      assertBranchInput(auth.branchId, input);
      if (input.lines) await this.posting.assertDraftLines(tx, auth.organizationId, input.lines);
      try {
        const updated = await this.repository.updateDraft(
          tx,
          auth.organizationId,
          id,
          input.version,
          {
            ...(input.businessDate !== undefined ? { businessDate: input.businessDate } : {}),
            ...(input.description !== undefined ? { description: input.description.trim() } : {}),
            ...(input.branchId !== undefined ? { branchId: auth.branchId ?? input.branchId } : {}),
          },
        );
        if (!updated) throw AppError.staleVersion();
        if (input.lines)
          await this.repository.replaceLines(
            tx,
            auth.organizationId,
            id,
            toLineValues(input.lines),
          );
      } catch (error) {
        if (error instanceof AppError) throw error;
        mapReferenceError(error);
      }
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'journal.draft_updated',
        entityType: 'journal_entry',
        entityId: id,
        correlationId: auth.requestId ?? null,
      });
      return this.present(
        tx,
        auth.organizationId,
        (await this.repository.get(tx, auth.organizationId, id))!,
      );
    });
  }

  cancel(auth: OrgAuthContext, id: string, version: number): Promise<JournalEntry> {
    return this.uow.run(async (tx) => {
      const locked = await this.repository.lock(tx, auth.organizationId, id, auth.branchId);
      if (!locked) throw AppError.notFound('Journal entry');
      if (locked.entry.status !== 'DRAFT') {
        throw AppError.conflict(
          'INVALID_STATE',
          'Only drafts can be cancelled; reverse posted entries instead.',
        );
      }
      const updated = await this.repository.updateDraft(tx, auth.organizationId, id, version, {
        status: 'CANCELLED',
      });
      if (!updated) throw AppError.staleVersion();
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'journal.cancelled',
        entityType: 'journal_entry',
        entityId: id,
        correlationId: auth.requestId ?? null,
      });
      return this.present(
        tx,
        auth.organizationId,
        (await this.repository.get(tx, auth.organizationId, id))!,
      );
    });
  }

  post(
    auth: OrgAuthContext,
    id: string,
    version: number,
    idempotencyKey: string,
  ): Promise<JournalEntry> {
    return this.idempotency.execute(
      {
        orgId: auth.organizationId,
        operationId: 'postJournalEntry',
        key: idempotencyKey,
        actorUserId: auth.userId,
        request: { id, version, ...(auth.branchId ? { branchId: auth.branchId } : {}) },
      },
      async (tx) => {
        const record = await this.posting.postDraft(tx, auth.organizationId, id, auth, {
          expectedVersion: version,
        });
        return this.present(tx, auth.organizationId, record);
      },
    );
  }

  reverse(
    auth: OrgAuthContext,
    id: string,
    input: { businessDate: string; reason: string },
    idempotencyKey: string,
  ): Promise<JournalEntry> {
    return this.idempotency.execute(
      {
        orgId: auth.organizationId,
        operationId: 'reverseJournalEntry',
        key: idempotencyKey,
        actorUserId: auth.userId,
        request: { id, ...input, ...(auth.branchId ? { branchId: auth.branchId } : {}) },
      },
      async (tx) => {
        const record = await this.posting.reverse(tx, auth.organizationId, id, input, auth);
        return this.present(tx, auth.organizationId, record);
      },
    );
  }
}
