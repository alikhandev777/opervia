import { Controller } from '@nestjs/common';
import { ContractInput } from '../../../core/contract/contract-input.decorator.ts';
import { ContractRoute } from '../../../core/contract/contract-route.decorator.ts';
import type { OperationInput as In } from '../../../core/contract/contract-types.ts';
import { pageRequest } from '../../../core/http/pagination.ts';
import { CurrentAuth, type OrgAuthContext } from '../../../core/security/auth-context.ts';
import { HrService } from '../application/hr.service.ts';

@Controller()
export class HrController {
  constructor(private readonly hr: HrService) {}

  @ContractRoute('listDepartments')
  listDepartments(@CurrentAuth() auth: OrgAuthContext) {
    return this.hr.listDepartments(auth);
  }
  @ContractRoute('createDepartment')
  createDepartment(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: In<'createDepartment'>,
  ) {
    return this.hr.createDepartment(auth, input.body);
  }
  @ContractRoute('listEmployees')
  listEmployees(@CurrentAuth() auth: OrgAuthContext, @ContractInput() input: In<'listEmployees'>) {
    return this.hr.listEmployees(auth, input.query, pageRequest(input.query));
  }
  @ContractRoute('createEmployee')
  createEmployee(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: In<'createEmployee'>,
  ) {
    return this.hr.createEmployee(auth, input.body);
  }
  @ContractRoute('getEmployee')
  getEmployee(@CurrentAuth() auth: OrgAuthContext, @ContractInput() input: In<'getEmployee'>) {
    return this.hr.getEmployee(auth, input.params.id);
  }
  @ContractRoute('updateEmployee')
  updateEmployee(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: In<'updateEmployee'>,
  ) {
    return this.hr.updateEmployee(auth, input.params.id, input.body);
  }
  @ContractRoute('listEmployeeCompensation')
  listCompensation(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: In<'listEmployeeCompensation'>,
  ) {
    return this.hr.listCompensation(auth, input.params.id);
  }
  @ContractRoute('createEmployeeCompensation')
  createCompensation(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: In<'createEmployeeCompensation'>,
  ) {
    return this.hr.createCompensation(auth, input.params.id, input.body);
  }
  @ContractRoute('listSalaryComponents')
  listComponents(@CurrentAuth() auth: OrgAuthContext) {
    return this.hr.listComponents(auth);
  }
  @ContractRoute('createSalaryComponent')
  createComponent(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: In<'createSalaryComponent'>,
  ) {
    return this.hr.createComponent(auth, input.body);
  }
  @ContractRoute('listLeaveTypes')
  listLeaveTypes(@CurrentAuth() auth: OrgAuthContext) {
    return this.hr.listLeaveTypes(auth);
  }
  @ContractRoute('createLeaveType')
  createLeaveType(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: In<'createLeaveType'>,
  ) {
    return this.hr.createLeaveType(auth, input.body);
  }
  @ContractRoute('listLeaveRequests')
  listLeave(@CurrentAuth() auth: OrgAuthContext, @ContractInput() input: In<'listLeaveRequests'>) {
    return this.hr.listLeave(auth, input.query, pageRequest(input.query));
  }
  @ContractRoute('createLeaveRequest')
  createLeave(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: In<'createLeaveRequest'>,
  ) {
    return this.hr.createLeave(auth, input.body);
  }
  @ContractRoute('decideLeaveRequest')
  decideLeave(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: In<'decideLeaveRequest'>,
  ) {
    return this.hr.decideLeave(auth, input.params.id, input.body);
  }
}
