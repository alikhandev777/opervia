import { Injectable } from '@nestjs/common';
import type { TransactionContext } from '@erp/db';
import { RETAIL_BASIC_CHART } from '../domain/chart-template.ts';
import { MAPPING_CATALOG } from '../domain/mapping-catalog.ts';
import { AccountsService } from './accounts.service.ts';
import { FiscalCalendarService } from './fiscal-calendar.service.ts';

/**
 * Sets up the accounting kernel for a new organization inside the caller's transaction:
 * template chart of accounts (illustrative; accountant review required), default posting key
 * mappings and the first fiscal year with twelve monthly periods.
 */
@Injectable()
export class AccountingProvisioningService {
  constructor(
    private readonly accounts: AccountsService,
    private readonly fiscal: FiscalCalendarService,
  ) {}

  async provision(
    tx: TransactionContext,
    orgId: string,
    options: { fiscalYearCode: string; fiscalYearStart: string },
  ): Promise<void> {
    const idsByCode = new Map<string, string>();
    for (const template of RETAIL_BASIC_CHART) {
      const row = await this.accounts.createInTx(tx, orgId, {
        code: template.code,
        name: template.name,
        accountType: template.type,
        ...(template.normalBalance ? { normalBalance: template.normalBalance } : {}),
        subtype: template.subtype ?? null,
        parentId: template.parentCode ? (idsByCode.get(template.parentCode) ?? null) : null,
        isPosting: template.isPosting,
        isControl: template.isControl ?? false,
      });
      idsByCode.set(template.code, row.id);
    }
    for (const mapping of MAPPING_CATALOG) {
      const accountId = idsByCode.get(mapping.defaultAccountCode);
      if (accountId) await this.accounts.setMappingInTx(tx, orgId, mapping.key, accountId);
    }
    await this.fiscal.createYearInTx(tx, orgId, options.fiscalYearCode, options.fiscalYearStart);
  }
}
