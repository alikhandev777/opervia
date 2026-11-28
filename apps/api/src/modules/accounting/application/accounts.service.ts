import { Injectable } from '@nestjs/common';
import type { Account, AccountList, AccountMapping, AccountMappingList } from '@erp/contracts';
import type { AccountRow, TransactionContext } from '@erp/db';
import { isPgError, PG } from '../../../core/db/pg-errors.ts';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import type { PageRequest } from '../../../core/http/pagination.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import {
  type AccountType,
  DEFAULT_NORMAL_BALANCE,
  type NormalBalance,
} from '../domain/chart-template.ts';
import { MAPPING_BY_KEY, MAPPING_CATALOG } from '../domain/mapping-catalog.ts';
import { type AccountFilters, AccountsRepository } from '../infrastructure/accounts.repository.ts';
import { MappingsRepository } from '../infrastructure/mappings.repository.ts';
import { presentAccount } from './presenters.ts';

export interface CreateAccountInput {
  code: string;
  name: string;
  accountType: AccountType;
  normalBalance?: NormalBalance;
  subtype?: string | null;
  parentId?: string | null;
  isPosting: boolean;
  isControl?: boolean;
}

@Injectable()
export class AccountsService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly repository: AccountsRepository,
    private readonly mappings: MappingsRepository,
    private readonly audit: AuditService,
  ) {}

  async list(
    auth: OrgAuthContext,
    filters: AccountFilters,
    page: PageRequest,
  ): Promise<AccountList> {
    const { rows, total } = await this.repository.list(
      this.uow.db,
      auth.organizationId,
      filters,
      page,
    );
    return { items: rows.map(presentAccount), ...page, total };
  }

  async get(auth: OrgAuthContext, id: string): Promise<Account> {
    const row = await this.repository.get(this.uow.db, auth.organizationId, id);
    if (!row) throw AppError.notFound('Account');
    return presentAccount(row);
  }

  private async validateParent(
    tx: TransactionContext,
    orgId: string,
    parentId: string,
    accountType: string,
    selfId?: string,
  ) {
    const parent = await this.repository.get(tx, orgId, parentId);
    if (!parent)
      throw AppError.unprocessable('INVALID_PARENT', 'The parent account does not exist.');
    if (parent.isPosting)
      throw AppError.unprocessable(
        'INVALID_PARENT',
        'The parent must be a header (non-posting) account.',
      );
    if (parent.accountType !== accountType) {
      throw AppError.unprocessable('INVALID_PARENT', 'The parent must have the same account type.');
    }
    if (
      selfId &&
      (parentId === selfId ||
        (await this.repository.ancestorIds(tx, orgId, parentId)).includes(selfId))
    ) {
      throw AppError.unprocessable(
        'INVALID_PARENT',
        'An account cannot be placed under itself or its descendants.',
      );
    }
  }

  /** Inside an existing transaction (provisioning + API). */
  async createInTx(
    tx: TransactionContext,
    orgId: string,
    input: CreateAccountInput,
  ): Promise<AccountRow> {
    if (input.isControl && !input.isPosting) {
      throw AppError.unprocessable(
        'INVALID_ACCOUNT',
        'A control account must be a posting account.',
      );
    }
    if (input.parentId) await this.validateParent(tx, orgId, input.parentId, input.accountType);
    try {
      return await this.repository.insert(tx, {
        orgId,
        code: input.code,
        name: input.name.trim(),
        accountType: input.accountType,
        normalBalance: input.normalBalance ?? DEFAULT_NORMAL_BALANCE[input.accountType],
        subtype: input.subtype ?? null,
        parentId: input.parentId ?? null,
        isPosting: input.isPosting,
        isControl: input.isControl ?? false,
      });
    } catch (error) {
      if (isPgError(error, PG.uniqueViolation, 'accounts_org_code_uq')) {
        throw AppError.conflict('DUPLICATE_CODE', `Account code "${input.code}" already exists.`);
      }
      throw error;
    }
  }

  create(auth: OrgAuthContext, input: CreateAccountInput): Promise<Account> {
    return this.uow.run(async (tx) => {
      const row = await this.createInTx(tx, auth.organizationId, input);
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'account.created',
        entityType: 'account',
        entityId: row.id,
        correlationId: auth.requestId ?? null,
        after: presentAccount(row) as unknown as Record<string, unknown>,
      });
      return presentAccount(row);
    });
  }

  update(
    auth: OrgAuthContext,
    id: string,
    input: {
      name?: string;
      subtype?: string | null;
      parentId?: string | null;
      status?: 'ACTIVE' | 'INACTIVE';
      version: number;
    },
  ): Promise<Account> {
    return this.uow.run(async (tx) => {
      const before = await this.repository.get(tx, auth.organizationId, id);
      if (!before) throw AppError.notFound('Account');
      if (input.parentId)
        await this.validateParent(tx, auth.organizationId, input.parentId, before.accountType, id);
      if (input.status === 'INACTIVE' && before.status === 'ACTIVE') {
        if (await this.repository.isMapped(tx, auth.organizationId, id)) {
          throw AppError.unprocessable(
            'ACCOUNT_MAPPED',
            'Remap the posting keys that use this account before deactivating it.',
          );
        }
        if (await this.repository.hasDraftLines(tx, auth.organizationId, id)) {
          throw AppError.unprocessable(
            'ACCOUNT_IN_DRAFTS',
            'Draft journals still use this account.',
          );
        }
      }
      const updated = await this.repository.update(tx, auth.organizationId, id, input.version, {
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.subtype !== undefined ? { subtype: input.subtype } : {}),
        ...(input.parentId !== undefined ? { parentId: input.parentId } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
      });
      if (!updated) throw AppError.staleVersion();
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'account.updated',
        entityType: 'account',
        entityId: id,
        correlationId: auth.requestId ?? null,
        before: presentAccount(before) as unknown as Record<string, unknown>,
        after: presentAccount(updated) as unknown as Record<string, unknown>,
      });
      return presentAccount(updated);
    });
  }

  // --- Posting key mappings -----------------------------------------------------------------

  async listMappings(auth: OrgAuthContext): Promise<AccountMappingList> {
    const current = new Map(
      (await this.mappings.list(this.uow.db, auth.organizationId)).map((m) => [m.key, m]),
    );
    return {
      items: MAPPING_CATALOG.map((def): AccountMapping => {
        const mapped = current.get(def.key);
        return {
          key: def.key,
          description: def.description,
          expectedAccountType: def.expectedAccountType,
          accountId: mapped?.accountId ?? null,
          accountCode: mapped?.accountCode ?? null,
          accountName: mapped?.accountName ?? null,
        };
      }),
    };
  }

  async setMappingInTx(
    tx: TransactionContext,
    orgId: string,
    key: string,
    accountId: string,
  ): Promise<void> {
    const definition = MAPPING_BY_KEY.get(key);
    if (!definition) throw AppError.notFound('Posting key');
    const account = await this.repository.get(tx, orgId, accountId);
    if (
      !account ||
      account.status !== 'ACTIVE' ||
      !account.isPosting ||
      account.accountType !== definition.expectedAccountType
    ) {
      throw AppError.unprocessable(
        'MAPPING_ACCOUNT_INVALID',
        `${key} requires an active ${definition.expectedAccountType} posting account.`,
      );
    }
    await this.mappings.upsert(tx, orgId, key, accountId);
  }

  setMapping(auth: OrgAuthContext, key: string, accountId: string): Promise<AccountMapping> {
    return this.uow.run(async (tx) => {
      const before = await this.mappings.get(tx, auth.organizationId, key);
      await this.setMappingInTx(tx, auth.organizationId, key, accountId);
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'account_mapping.changed',
        entityType: 'account_mapping',
        entityId: key,
        correlationId: auth.requestId ?? null,
        before: before ? { accountId: before.accountId } : null,
        after: { accountId },
      });
      const account = (await this.repository.get(tx, auth.organizationId, accountId))!;
      const definition = MAPPING_BY_KEY.get(key)!;
      return {
        key,
        description: definition.description,
        expectedAccountType: definition.expectedAccountType,
        accountId,
        accountCode: account.code,
        accountName: account.name,
      };
    });
  }
}
