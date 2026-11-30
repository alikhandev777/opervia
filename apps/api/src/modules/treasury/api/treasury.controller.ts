import { Controller } from '@nestjs/common';
import { ContractInput } from '../../../core/contract/contract-input.decorator.ts';
import { ContractRoute } from '../../../core/contract/contract-route.decorator.ts';
import type { OperationInput } from '../../../core/contract/contract-types.ts';
import { pageRequest } from '../../../core/http/pagination.ts';
import { CurrentAuth, type OrgAuthContext } from '../../../core/security/auth-context.ts';
import { ReconciliationService } from '../application/reconciliation.service.ts';
import { TreasuryService } from '../application/treasury.service.ts';

type In<K extends Parameters<typeof ContractRoute>[0]> = OperationInput<K>;

@Controller()
export class TreasuryController {
  constructor(
    private readonly treasury: TreasuryService,
    private readonly recon: ReconciliationService,
  ) {}

  @ContractRoute('listFinancialAccounts')
  listAccounts(@CurrentAuth() auth: OrgAuthContext) {
    return this.treasury.listAccounts(auth);
  }
  @ContractRoute('createFinancialAccount')
  createAccount(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: In<'createFinancialAccount'>,
  ) {
    return this.treasury.createAccount(auth, input.body);
  }
  @ContractRoute('getFinancialAccount')
  getAccount(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: In<'getFinancialAccount'>,
  ) {
    return this.treasury.getAccount(auth, input.params.id);
  }
  @ContractRoute('updateFinancialAccount')
  updateAccount(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: In<'updateFinancialAccount'>,
  ) {
    return this.treasury.updateAccount(auth, input.params.id, input.body);
  }
  @ContractRoute('getFinancialAccountStatement')
  statement(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: In<'getFinancialAccountStatement'>,
  ) {
    return this.treasury.statement(auth, input.params.id, input.query.fromDate, input.query.toDate);
  }
  @ContractRoute('listPayments')
  listPayments(@CurrentAuth() auth: OrgAuthContext, @ContractInput() input: In<'listPayments'>) {
    return this.treasury.listPayments(auth, input.query, pageRequest(input.query));
  }
  @ContractRoute('createPayment')
  createPayment(@CurrentAuth() auth: OrgAuthContext, @ContractInput() input: In<'createPayment'>) {
    return this.treasury.createPayment(auth, input.body, input.headers['Idempotency-Key']);
  }
  @ContractRoute('getPayment')
  getPayment(@CurrentAuth() auth: OrgAuthContext, @ContractInput() input: In<'getPayment'>) {
    return this.treasury.getPayment(auth, input.params.id);
  }
  @ContractRoute('createCreditAllocation')
  creditAllocation(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: In<'createCreditAllocation'>,
  ) {
    return this.treasury.createCreditAllocation(auth, input.body, input.headers['Idempotency-Key']);
  }
  @ContractRoute('listFundTransfers')
  listTransfers(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: In<'listFundTransfers'>,
  ) {
    return this.treasury.listTransfers(auth, input.query, pageRequest(input.query));
  }
  @ContractRoute('createFundTransfer')
  createTransfer(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: In<'createFundTransfer'>,
  ) {
    return this.treasury.createTransfer(auth, input.body, input.headers['Idempotency-Key']);
  }
  @ContractRoute('listBankStatementLines')
  listLines(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: In<'listBankStatementLines'>,
  ) {
    return this.recon.listLines(
      auth,
      input.params.id,
      input.query.status ?? 'ALL',
      pageRequest(input.query),
    );
  }
  @ContractRoute('importBankStatementLines')
  importLines(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: In<'importBankStatementLines'>,
  ) {
    return this.recon.importLines(auth, input.params.id, input.body);
  }
  @ContractRoute('matchBankStatementLine')
  match(@CurrentAuth() auth: OrgAuthContext, @ContractInput() input: In<'matchBankStatementLine'>) {
    return this.recon.match(auth, input.params.id, input.body.journalLineId);
  }
  @ContractRoute('unmatchBankStatementLine')
  unmatch(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: In<'unmatchBankStatementLine'>,
  ) {
    return this.recon.unmatch(auth, input.params.id);
  }
  @ContractRoute('adjustBankStatementLine')
  adjust(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: In<'adjustBankStatementLine'>,
  ) {
    return this.recon.adjust(auth, input.params.id, input.body, input.headers['Idempotency-Key']);
  }
  @ContractRoute('previewBankReconciliation')
  preview(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: In<'previewBankReconciliation'>,
  ) {
    return this.recon.preview(
      auth,
      input.params.id,
      input.query.statementDate,
      input.query.statementBalance,
    );
  }
  @ContractRoute('listBankReconciliations')
  listRecs(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: In<'listBankReconciliations'>,
  ) {
    return this.recon.list(auth, input.query.financialAccountId, pageRequest(input.query));
  }
  @ContractRoute('closeBankReconciliation')
  closeRec(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: In<'closeBankReconciliation'>,
  ) {
    return this.recon.close(auth, input.body);
  }
}
