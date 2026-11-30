import { Controller } from '@nestjs/common';
import { ContractInput } from '../../../core/contract/contract-input.decorator.ts';
import { ContractRoute } from '../../../core/contract/contract-route.decorator.ts';
import type { OperationInput as In } from '../../../core/contract/contract-types.ts';
import { pageRequest } from '../../../core/http/pagination.ts';
import { CurrentAuth, type OrgAuthContext } from '../../../core/security/auth-context.ts';
import { PayrollService } from '../application/payroll.service.ts';

@Controller()
export class PayrollController {
  constructor(private readonly payroll: PayrollService) {}

  @ContractRoute('listPayrollRuns')
  list(@CurrentAuth() auth: OrgAuthContext, @ContractInput() input: In<'listPayrollRuns'>) {
    return this.payroll.listRuns(auth, input.query.status, pageRequest(input.query));
  }
  @ContractRoute('createPayrollRun')
  create(@CurrentAuth() auth: OrgAuthContext, @ContractInput() input: In<'createPayrollRun'>) {
    return this.payroll.createRun(auth, input.body);
  }
  @ContractRoute('getPayrollRun')
  get(@CurrentAuth() auth: OrgAuthContext, @ContractInput() input: In<'getPayrollRun'>) {
    return this.payroll.getRun(auth, input.params.id);
  }
  @ContractRoute('addPayrollAdjustment')
  adjust(@CurrentAuth() auth: OrgAuthContext, @ContractInput() input: In<'addPayrollAdjustment'>) {
    return this.payroll.addAdjustment(auth, input.params.id, input.body);
  }
  @ContractRoute('approvePayrollRun')
  approve(@CurrentAuth() auth: OrgAuthContext, @ContractInput() input: In<'approvePayrollRun'>) {
    return this.payroll.approve(auth, input.params.id, input.body.version);
  }
  @ContractRoute('cancelPayrollRun')
  cancel(@CurrentAuth() auth: OrgAuthContext, @ContractInput() input: In<'cancelPayrollRun'>) {
    return this.payroll.cancel(auth, input.params.id, input.body.version, input.body.reason);
  }
  @ContractRoute('payPayrollRun')
  pay(@CurrentAuth() auth: OrgAuthContext, @ContractInput() input: In<'payPayrollRun'>) {
    return this.payroll.pay(auth, input.params.id, input.body, input.headers['Idempotency-Key']);
  }
  @ContractRoute('getPayslip')
  payslip(@CurrentAuth() auth: OrgAuthContext, @ContractInput() input: In<'getPayslip'>) {
    return this.payroll.payslip(auth, input.params.id, input.params.employeeId);
  }
  @ContractRoute('getPayrollBankSheet')
  bankSheet(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: In<'getPayrollBankSheet'>,
  ) {
    return this.payroll.bankSheet(auth, input.params.id);
  }
  @ContractRoute('listEmployeeAdvances')
  advances(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: In<'listEmployeeAdvances'>,
  ) {
    return this.payroll.listAdvances(auth, input.query.employeeId, pageRequest(input.query));
  }
  @ContractRoute('createEmployeeAdvance')
  createAdvance(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: In<'createEmployeeAdvance'>,
  ) {
    return this.payroll.createAdvance(auth, input.body, input.headers['Idempotency-Key']);
  }
}
