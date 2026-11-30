import { Controller } from '@nestjs/common';
import type {
  OpenItemList,
  Account,
  AccountList,
  AccountMapping,
  AccountMappingList,
  FiscalPeriod,
  FiscalYear,
  FiscalYearList,
  JournalEntry,
  JournalEntryList,
} from '@erp/contracts';
import { ContractInput } from '../../../core/contract/contract-input.decorator.ts';
import { ContractRoute } from '../../../core/contract/contract-route.decorator.ts';
import type { OperationInput } from '../../../core/contract/contract-types.ts';
import { pageRequest } from '../../../core/http/pagination.ts';
import { CurrentAuth, type OrgAuthContext } from '../../../core/security/auth-context.ts';
import { AccountsService } from '../application/accounts.service.ts';
import { FiscalCalendarService } from '../application/fiscal-calendar.service.ts';
import { JournalsService } from '../application/journals.service.ts';
import { OpenItemsService } from '../application/open-items.service.ts';
import { PeriodEndService } from '../application/period-end.service.ts';

@Controller()
export class AccountingController {
  constructor(
    private readonly fiscal: FiscalCalendarService,
    private readonly accounts: AccountsService,
    private readonly journals: JournalsService,
    private readonly openItems: OpenItemsService,
    private readonly periodEnd: PeriodEndService,
  ) {}

  @ContractRoute('createPartyOpeningBalance')
  createPartyOpeningBalance(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'createPartyOpeningBalance'>,
  ) {
    return this.periodEnd.partyOpeningBalance(auth, input.body, input.headers['Idempotency-Key']);
  }

  @ContractRoute('closeFiscalYear')
  closeFiscalYear(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'closeFiscalYear'>,
  ) {
    return this.periodEnd.closeYear(auth, input.params.id, input.body.reason);
  }

  @ContractRoute('listOpenItems')
  listOpenItems(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listOpenItems'>,
  ): Promise<OpenItemList> {
    const { kind, partyId, status } = input.query;
    return this.openItems.list(
      auth,
      { ...(kind ? { kind } : {}), ...(partyId ? { partyId } : {}), ...(status ? { status } : {}) },
      pageRequest(input.query),
    );
  }

  // --- Fiscal calendar ---------------------------------------------------------------------
  @ContractRoute('listFiscalYears')
  listFiscalYears(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listFiscalYears'>,
  ): Promise<FiscalYearList> {
    return this.fiscal.list(auth, pageRequest(input.query));
  }

  @ContractRoute('createFiscalYear')
  createFiscalYear(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'createFiscalYear'>,
  ): Promise<FiscalYear> {
    return this.fiscal.createYear(auth, input.body);
  }

  @ContractRoute('closeFiscalPeriod')
  closeFiscalPeriod(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'closeFiscalPeriod'>,
  ): Promise<FiscalPeriod> {
    return this.fiscal.changeStatus(
      auth,
      input.params.id,
      input.body.targetStatus,
      input.body.reason,
      input.body.version,
    );
  }

  @ContractRoute('reopenFiscalPeriod')
  reopenFiscalPeriod(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'reopenFiscalPeriod'>,
  ): Promise<FiscalPeriod> {
    return this.fiscal.changeStatus(
      auth,
      input.params.id,
      'OPEN',
      input.body.reason,
      input.body.version,
    );
  }

  // --- Chart of accounts and mappings --------------------------------------------------------
  @ContractRoute('listAccounts')
  listAccounts(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listAccounts'>,
  ): Promise<AccountList> {
    const { status, accountType, postingOnly, q } = input.query;
    return this.accounts.list(
      auth,
      {
        ...(status ? { status } : {}),
        ...(accountType ? { accountType } : {}),
        ...(postingOnly !== undefined ? { postingOnly } : {}),
        ...(q ? { q } : {}),
      },
      pageRequest(input.query),
    );
  }

  @ContractRoute('createAccount')
  createAccount(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'createAccount'>,
  ): Promise<Account> {
    return this.accounts.create(auth, input.body);
  }

  @ContractRoute('getAccount')
  getAccount(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'getAccount'>,
  ): Promise<Account> {
    return this.accounts.get(auth, input.params.id);
  }

  @ContractRoute('updateAccount')
  updateAccount(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'updateAccount'>,
  ): Promise<Account> {
    return this.accounts.update(auth, input.params.id, input.body);
  }

  @ContractRoute('listAccountMappings')
  listAccountMappings(@CurrentAuth() auth: OrgAuthContext): Promise<AccountMappingList> {
    return this.accounts.listMappings(auth);
  }

  @ContractRoute('setAccountMapping')
  setAccountMapping(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'setAccountMapping'>,
  ): Promise<AccountMapping> {
    return this.accounts.setMapping(auth, input.params.key, input.body.accountId);
  }

  // --- Journals ---------------------------------------------------------------------------
  @ContractRoute('listJournalEntries')
  listJournalEntries(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listJournalEntries'>,
  ): Promise<JournalEntryList> {
    const { status, kind, fromDate, toDate, q } = input.query;
    return this.journals.list(
      auth,
      {
        ...(status ? { status } : {}),
        ...(kind ? { kind } : {}),
        ...(fromDate ? { fromDate } : {}),
        ...(toDate ? { toDate } : {}),
        ...(q ? { q } : {}),
      },
      pageRequest(input.query),
    );
  }

  @ContractRoute('createJournalEntry')
  createJournalEntry(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'createJournalEntry'>,
  ): Promise<JournalEntry> {
    return this.journals.create(auth, input.body);
  }

  @ContractRoute('getJournalEntry')
  getJournalEntry(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'getJournalEntry'>,
  ): Promise<JournalEntry> {
    return this.journals.get(auth, input.params.id);
  }

  @ContractRoute('updateJournalEntry')
  updateJournalEntry(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'updateJournalEntry'>,
  ): Promise<JournalEntry> {
    return this.journals.update(auth, input.params.id, input.body);
  }

  @ContractRoute('cancelJournalEntry')
  cancelJournalEntry(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'cancelJournalEntry'>,
  ): Promise<JournalEntry> {
    return this.journals.cancel(auth, input.params.id, input.body.version);
  }

  @ContractRoute('postJournalEntry')
  postJournalEntry(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'postJournalEntry'>,
  ): Promise<JournalEntry> {
    return this.journals.post(
      auth,
      input.params.id,
      input.body.version,
      input.headers['Idempotency-Key'],
    );
  }

  @ContractRoute('reverseJournalEntry')
  reverseJournalEntry(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'reverseJournalEntry'>,
  ): Promise<JournalEntry> {
    return this.journals.reverse(
      auth,
      input.params.id,
      input.body,
      input.headers['Idempotency-Key'],
    );
  }
}
