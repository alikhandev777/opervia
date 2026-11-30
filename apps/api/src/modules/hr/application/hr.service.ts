import { Injectable } from '@nestjs/common';
import type {
  Compensation,
  CompensationList,
  CreateCompensationRequest,
  CreateDepartmentRequest,
  CreateEmployeeRequest,
  CreateLeaveRequestRequest,
  CreateLeaveTypeRequest,
  CreateSalaryComponentRequest,
  DecideLeaveRequestRequest,
  Department,
  DepartmentList,
  Employee,
  EmployeeList,
  LeaveRequest,
  LeaveRequestList,
  LeaveType,
  LeaveTypeList,
  SalaryComponent,
  SalaryComponentList,
  UpdateEmployeeRequest,
} from '@erp/contracts';
import type { EmployeeRow, TransactionContext } from '@erp/db';
import { ExactDecimal, inclusiveDays, overlapDays } from '@erp/domain';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { isPgError, PG } from '../../../core/db/pg-errors.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import type { PageRequest } from '../../../core/http/pagination.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import { HrRepository } from '../infrastructure/hr.repository.ts';

type CompensationItem = { componentId: string; value: string };
const DEFAULT_LEAVE = [
  { code: 'ANNUAL', name: 'Annual leave', paid: true, days: '14.00' },
  { code: 'SICK', name: 'Sick leave', paid: true, days: '8.00' },
  { code: 'UNPAID', name: 'Unpaid leave', paid: false, days: null },
];

function mask(value: string | null) {
  return value ? `****${value.slice(-4)}` : null;
}

/** Employee master, compensation versions and leave (spec §13). */
@Injectable()
export class HrService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly repo: HrRepository,
    private readonly audit: AuditService,
  ) {}

  private conflict(e: unknown, what: string): never {
    if (isPgError(e, PG.uniqueViolation, 'employees_user_uq'))
      throw AppError.conflict('USER_ALREADY_LINKED', 'That user is linked to another employee.');
    if (isPgError(e, PG.uniqueViolation))
      throw AppError.conflict('DUPLICATE_CODE', `A ${what} with this code already exists.`);
    if (isPgError(e, PG.foreignKeyViolation))
      throw AppError.unprocessable('INVALID_REFERENCE', 'A referenced record does not exist.');
    throw e;
  }

  async provisionDefaults(tx: TransactionContext, orgId: string) {
    for (const l of DEFAULT_LEAVE)
      await this.repo.insertLeaveType(tx, {
        orgId,
        code: l.code,
        name: l.name,
        paid: l.paid,
        annualEntitlementDays: l.days,
      });
  }

  // --- Departments -------------------------------------------------------------------------------
  async listDepartments(auth: OrgAuthContext): Promise<DepartmentList> {
    const rows = await this.repo.listDepartments(this.uow.db, auth.organizationId);
    return {
      items: rows.map((d) => ({
        id: d.id,
        code: d.code,
        name: d.name,
        status: d.status as Department['status'],
      })),
    };
  }

  async createDepartment(
    auth: OrgAuthContext,
    input: CreateDepartmentRequest,
  ): Promise<Department> {
    return this.uow.run(async (tx) => {
      try {
        const d = await this.repo.insertDepartment(tx, {
          orgId: auth.organizationId,
          code: input.code,
          name: input.name.trim(),
        });
        return { id: d.id, code: d.code, name: d.name, status: 'ACTIVE' as const };
      } catch (e) {
        this.conflict(e, 'department');
      }
    });
  }

  // --- Employees ---------------------------------------------------------------------------------
  private present(
    row: NonNullable<Awaited<ReturnType<HrRepository['getEmployee']>>>,
    auth: OrgAuthContext,
  ): Employee {
    const e = row.e;
    const bank = auth.permissions.has('hr.bank.read');
    return {
      id: e.id,
      code: e.code,
      fullName: e.fullName,
      email: e.email,
      phone: e.phone,
      designation: e.designation,
      departmentId: e.departmentId,
      departmentName: row.departmentName,
      branchId: e.branchId,
      userId: e.userId,
      hireDate: e.hireDate,
      terminationDate: e.terminationDate,
      payBasis: 'MONTHLY',
      status: e.status as Employee['status'],
      bankName: e.bankName,
      bankAccountTitle: e.bankAccountTitle,
      bankAccountNumber: bank ? e.bankAccountNumber : mask(e.bankAccountNumber),
      currentBasicSalary: row.currentBasic,
      version: e.version,
    };
  }

  async listEmployees(
    auth: OrgAuthContext,
    q: { q?: string | undefined; status?: string | undefined },
    page: PageRequest,
  ): Promise<EmployeeList> {
    const { rows, total } = await this.repo.listEmployees(
      this.uow.db,
      auth.organizationId,
      {
        ...(q.q ? { q: q.q } : {}),
        ...(q.status ? { status: q.status } : {}),
        branchId: auth.branchId,
      },
      page,
    );
    return { ...page, total, items: rows.map((r) => this.present(r, auth)) };
  }

  async getEmployee(auth: OrgAuthContext, id: string): Promise<Employee> {
    const row = await this.repo.getEmployee(this.uow.db, auth.organizationId, id);
    if (!row || (auth.branchId && row.e.branchId && row.e.branchId !== auth.branchId))
      throw AppError.notFound('Employee');
    return this.present(row, auth);
  }

  private async assertUser(
    tx: TransactionContext,
    orgId: string,
    userId: string | null | undefined,
  ) {
    if (userId && !(await this.repo.isActiveMember(tx, orgId, userId)))
      throw AppError.unprocessable(
        'INVALID_USER',
        'Link only an active member of this organization.',
      );
  }

  async createEmployee(auth: OrgAuthContext, input: CreateEmployeeRequest): Promise<Employee> {
    const id = await this.uow.run(async (tx) => {
      await this.assertUser(tx, auth.organizationId, input.userId);
      try {
        const row = await this.repo.insertEmployee(tx, {
          orgId: auth.organizationId,
          code: input.code,
          fullName: input.fullName.trim(),
          email: input.email?.trim() || null,
          phone: input.phone?.trim() || null,
          designation: input.designation?.trim() || null,
          departmentId: input.departmentId ?? null,
          branchId: input.branchId ?? null,
          userId: input.userId ?? null,
          hireDate: input.hireDate,
          bankName: input.bankName?.trim() || null,
          bankAccountTitle: input.bankAccountTitle?.trim() || null,
          bankAccountNumber: input.bankAccountNumber?.trim() || null,
        });
        await this.audit.record(tx, {
          orgId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'employee.created',
          entityType: 'employee',
          entityId: row.id,
          correlationId: auth.requestId ?? null,
          after: { code: row.code, hireDate: row.hireDate },
        });
        return row.id;
      } catch (e) {
        this.conflict(e, 'employee');
      }
    });
    return this.getEmployee(auth, id);
  }

  async updateEmployee(auth: OrgAuthContext, id: string, input: UpdateEmployeeRequest) {
    const current = await this.getEmployee(auth, id);
    await this.uow.run(async (tx) => {
      await this.assertUser(tx, auth.organizationId, input.userId);
      const termination =
        input.terminationDate !== undefined ? input.terminationDate : current.terminationDate;
      if (termination && termination < current.hireDate)
        throw AppError.unprocessable('INVALID_DATES', 'Termination cannot precede the hire date.');
      const { version, ...rest } = input;
      const values: Partial<EmployeeRow> = {};
      for (const [k, v] of Object.entries(rest))
        (values as Record<string, unknown>)[k] = typeof v === 'string' ? v.trim() || null : v;
      if (rest.fullName) values.fullName = rest.fullName.trim();
      try {
        const row = await this.repo.updateEmployee(tx, auth.organizationId, id, version, values);
        if (!row) throw AppError.staleVersion();
      } catch (e) {
        if (e instanceof AppError) throw e;
        this.conflict(e, 'employee');
      }
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'employee.updated',
        entityType: 'employee',
        entityId: id,
        correlationId: auth.requestId ?? null,
        // Bank details are redacted from the audit trail.
        after: { ...rest, bankAccountNumber: rest.bankAccountNumber ? '[redacted]' : undefined },
      });
    });
    return this.getEmployee(auth, id);
  }

  /** Employee linked to a login (POS salesperson attribution). */
  employeeForUser(tx: TransactionContext, orgId: string, userId: string) {
    return this.repo.employeeByUser(tx, orgId, userId);
  }

  employeesForPeriod(
    tx: TransactionContext,
    orgId: string,
    f: { periodStart: string; periodEnd: string; branchId?: string | null; ids?: string[] },
  ) {
    return this.repo.employeesForPeriod(tx, orgId, f);
  }

  async employeeRecord(tx: TransactionContext, orgId: string, id: string) {
    return (await this.repo.getEmployee(tx, orgId, id))?.e ?? null;
  }

  // --- Salary components and compensation --------------------------------------------------------
  async listComponents(auth: OrgAuthContext): Promise<SalaryComponentList> {
    const rows = await this.repo.listComponents(this.uow.db, auth.organizationId);
    return { items: rows.map((c) => this.presentComponent(c)) };
  }

  private presentComponent(
    c: Awaited<ReturnType<HrRepository['listComponents']>>[number],
  ): SalaryComponent {
    return {
      id: c.id,
      code: c.code,
      name: c.name,
      kind: c.kind as SalaryComponent['kind'],
      calculation: c.calculation as SalaryComponent['calculation'],
      status: c.status as SalaryComponent['status'],
    };
  }

  async createComponent(auth: OrgAuthContext, input: CreateSalaryComponentRequest) {
    return this.uow.run(async (tx) => {
      try {
        return this.presentComponent(
          await this.repo.insertComponent(tx, {
            orgId: auth.organizationId,
            code: input.code,
            name: input.name.trim(),
            kind: input.kind,
            calculation: input.calculation,
          }),
        );
      } catch (e) {
        this.conflict(e, 'salary component');
      }
    });
  }

  /** Resolves stored compensation items to typed component inputs (for display and payroll). */
  async resolveCompensation(
    db: TransactionContext | undefined,
    orgId: string,
    items: CompensationItem[],
  ) {
    const components = new Map(
      (await this.repo.listComponents(db ?? this.uow.db, orgId)).map((c) => [c.id, c]),
    );
    return items.flatMap((i) => {
      const c = components.get(i.componentId);
      return c
        ? [
            {
              componentId: c.id,
              code: c.code,
              name: c.name,
              kind: c.kind as 'EARNING' | 'DEDUCTION' | 'EMPLOYER_CONTRIBUTION',
              calculation: c.calculation as 'FIXED' | 'PERCENT_OF_BASIC',
              value: i.value,
            },
          ]
        : [];
    });
  }

  async compensationAt(tx: TransactionContext, orgId: string, employeeId: string, date: string) {
    const row = await this.repo.compensationAt(tx, orgId, employeeId, date);
    if (!row) return null;
    return {
      basicSalary: row.basicSalary,
      components: await this.resolveCompensation(tx, orgId, row.components as CompensationItem[]),
    };
  }

  async listCompensation(auth: OrgAuthContext, employeeId: string): Promise<CompensationList> {
    await this.getEmployee(auth, employeeId);
    const rows = await this.repo.listCompensation(this.uow.db, auth.organizationId, employeeId);
    const items: Compensation[] = [];
    for (const r of rows)
      items.push({
        id: r.id,
        employeeId: r.employeeId,
        effectiveFrom: r.effectiveFrom,
        basicSalary: r.basicSalary,
        components: await this.resolveCompensation(
          undefined,
          auth.organizationId,
          r.components as CompensationItem[],
        ),
        createdAt: r.createdAt.toISOString(),
      });
    return { items };
  }

  async createCompensation(
    auth: OrgAuthContext,
    employeeId: string,
    input: CreateCompensationRequest,
  ): Promise<Compensation> {
    const employee = await this.getEmployee(auth, employeeId);
    if (input.effectiveFrom < employee.hireDate)
      throw AppError.unprocessable(
        'INVALID_DATE',
        'Compensation cannot start before the hire date.',
      );
    const items = input.components ?? [];
    if (new Set(items.map((i) => i.componentId)).size !== items.length)
      throw AppError.unprocessable('DUPLICATE_COMPONENT', 'Use each component once.');
    const id = await this.uow.run(async (tx) => {
      const known = new Map(
        (await this.repo.listComponents(tx, auth.organizationId)).map((c) => [c.id, c]),
      );
      for (const i of items) {
        const c = known.get(i.componentId);
        if (!c || c.status !== 'ACTIVE')
          throw AppError.unprocessable('INVALID_COMPONENT', 'Use active salary components only.');
        if (c.calculation === 'PERCENT_OF_BASIC' && new ExactDecimal(i.value).gt(100))
          throw AppError.unprocessable('INVALID_COMPONENT', 'A percentage cannot exceed 100.');
      }
      try {
        const row = await this.repo.insertCompensation(tx, {
          orgId: auth.organizationId,
          employeeId,
          effectiveFrom: input.effectiveFrom,
          basicSalary: input.basicSalary,
          components: items,
          createdBy: auth.userId,
        });
        await this.audit.record(tx, {
          orgId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'employee_compensation.created',
          entityType: 'employee',
          entityId: employeeId,
          correlationId: auth.requestId ?? null,
          after: { effectiveFrom: input.effectiveFrom },
        });
        return row.id;
      } catch (e) {
        if (isPgError(e, PG.uniqueViolation))
          throw AppError.conflict(
            'COMPENSATION_EXISTS',
            'A compensation version already starts on that date.',
          );
        throw e;
      }
    });
    return (await this.listCompensation(auth, employeeId)).items.find((c) => c.id === id)!;
  }

  // --- Leave -------------------------------------------------------------------------------------
  async listLeaveTypes(auth: OrgAuthContext): Promise<LeaveTypeList> {
    const rows = await this.repo.listLeaveTypes(this.uow.db, auth.organizationId);
    return { items: rows.map((t) => this.presentLeaveType(t)) };
  }

  private presentLeaveType(
    t: Awaited<ReturnType<HrRepository['listLeaveTypes']>>[number],
  ): LeaveType {
    return {
      id: t.id,
      code: t.code,
      name: t.name,
      paid: t.paid,
      annualEntitlementDays: t.annualEntitlementDays,
      status: t.status as LeaveType['status'],
    };
  }

  async createLeaveType(auth: OrgAuthContext, input: CreateLeaveTypeRequest) {
    return this.uow.run(async (tx) => {
      const row = await this.repo.insertLeaveType(tx, {
        orgId: auth.organizationId,
        code: input.code,
        name: input.name.trim(),
        paid: input.paid,
        annualEntitlementDays: input.annualEntitlementDays ?? null,
      });
      if (!row) throw AppError.conflict('DUPLICATE_CODE', 'A leave type with this code exists.');
      return this.presentLeaveType(row);
    });
  }

  private presentLeave(
    row: NonNullable<Awaited<ReturnType<HrRepository['getLeave']>>>,
  ): LeaveRequest {
    const r = row.r;
    return {
      id: r.id,
      employeeId: r.employeeId,
      employeeName: row.employeeName,
      leaveTypeId: r.leaveTypeId,
      leaveTypeName: row.typeName,
      paid: row.paid,
      startDate: r.startDate,
      endDate: r.endDate,
      days: r.days,
      reason: r.reason,
      status: r.status as LeaveRequest['status'],
      decisionNote: r.decisionNote,
      createdAt: r.createdAt.toISOString(),
    };
  }

  async listLeave(
    auth: OrgAuthContext,
    q: { employeeId?: string | undefined; status?: string | undefined },
    page: PageRequest,
  ): Promise<LeaveRequestList> {
    const { rows, total } = await this.repo.listLeave(
      this.uow.db,
      auth.organizationId,
      {
        ...(q.employeeId ? { employeeId: q.employeeId } : {}),
        ...(q.status ? { status: q.status } : {}),
      },
      page,
    );
    return { ...page, total, items: rows.map((r) => this.presentLeave(r)) };
  }

  async createLeave(auth: OrgAuthContext, input: CreateLeaveRequestRequest): Promise<LeaveRequest> {
    if (input.endDate < input.startDate)
      throw AppError.unprocessable('INVALID_DATES', 'The end date cannot precede the start date.');
    const employee = await this.getEmployee(auth, input.employeeId);
    if (
      overlapDays(
        employee.hireDate,
        employee.terminationDate ?? '9999-12-31',
        input.startDate,
        input.endDate,
      ) === 0
    )
      throw AppError.unprocessable('INVALID_DATES', 'The leave is outside the employment period.');
    const id = await this.uow.run(async (tx) => {
      const types = await this.repo.listLeaveTypes(tx, auth.organizationId);
      const type = types.find((t) => t.id === input.leaveTypeId && t.status === 'ACTIVE');
      if (!type) throw AppError.unprocessable('INVALID_LEAVE_TYPE', 'Choose an active leave type.');
      if (
        await this.repo.overlappingLeave(
          tx,
          auth.organizationId,
          employee.id,
          input.startDate,
          input.endDate,
        )
      )
        throw AppError.conflict('LEAVE_OVERLAP', 'The employee already has leave in those dates.');
      const row = await this.repo.insertLeave(tx, {
        orgId: auth.organizationId,
        employeeId: employee.id,
        leaveTypeId: type.id,
        startDate: input.startDate,
        endDate: input.endDate,
        days: inclusiveDays(input.startDate, input.endDate).toFixed(2),
        reason: input.reason?.trim() || null,
        createdBy: auth.userId,
      });
      return row.id;
    });
    return this.presentLeave((await this.repo.getLeave(this.uow.db, auth.organizationId, id))!);
  }

  async decideLeave(
    auth: OrgAuthContext,
    id: string,
    input: DecideLeaveRequestRequest,
  ): Promise<LeaveRequest> {
    await this.uow.run(async (tx) => {
      const row = await this.repo.getLeave(tx, auth.organizationId, id, true);
      if (!row) throw AppError.notFound('Leave request');
      if (row.r.status !== 'PENDING')
        throw AppError.conflict('INVALID_STATE', 'Only pending requests can be decided.');
      await this.repo.decideLeave(tx, id, {
        status: input.decision,
        decidedBy: auth.userId,
        decisionNote: input.note?.trim() || null,
      });
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: `leave_request.${input.decision.toLowerCase()}`,
        entityType: 'leave_request',
        entityId: id,
        reason: input.note?.trim() || null,
        correlationId: auth.requestId ?? null,
      });
    });
    return this.presentLeave((await this.repo.getLeave(this.uow.db, auth.organizationId, id))!);
  }

  /** Approved unpaid-leave days per employee inside a payroll period. */
  async unpaidLeaveDays(
    tx: TransactionContext,
    orgId: string,
    employeeIds: string[],
    start: string,
    end: string,
  ) {
    const days = new Map<string, number>();
    for (const l of await this.repo.unpaidLeave(tx, orgId, employeeIds, start, end))
      days.set(
        l.employeeId,
        (days.get(l.employeeId) ?? 0) + overlapDays(l.startDate, l.endDate, start, end),
      );
    return days;
  }
}
