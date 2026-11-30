import { Injectable } from '@nestjs/common';
import type {
  BankSheet,
  CreateEmployeeAdvanceRequest,
  CreatePayrollRunRequest,
  EmployeeAdvance,
  EmployeeAdvanceList,
  PayPayrollRunRequest,
  PayrollAdjustmentRequest,
  PayrollLine,
  PayrollPayment,
  PayrollRun,
  PayrollRunEmployee,
  PayrollRunList,
  Payslip,
} from '@erp/contracts';
import { newId, type PayrollRunEmployeeRow, type TransactionContext } from '@erp/db';
import {
  calculatePayroll,
  DECIMAL_STRING_PATTERN,
  ExactDecimal,
  payrollTotals,
  toDecimalString,
  type PayrollLine as DomainLine,
} from '@erp/domain';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { isPgError, PG } from '../../../core/db/pg-errors.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import type { PageRequest } from '../../../core/http/pagination.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import { IdempotencyService } from '../../../core/platform/idempotency.service.ts';
import { NumberingService } from '../../../core/platform/numbering.service.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import { TenantSettingsService } from '../../../core/tenancy/tenant-settings.service.ts';
import { PostingService } from '../../accounting/public.ts';
import { CommissionsService } from '../../commissions/public.ts';
import { HrService } from '../../hr/public.ts';
import { TreasuryService } from '../../treasury/public.ts';
import { PayrollRepository } from '../infrastructure/payroll.repository.ts';

type D = InstanceType<typeof ExactDecimal>;
const d = (v: string | number) => new ExactDecimal(v);
const ZERO = d(0);
const sum = (values: (string | D)[]) => values.reduce<D>((s, v) => s.plus(v), ZERO);

function paymentStatus(net: string, paid: string): PayrollRunEmployee['paymentStatus'] {
  if (d(net).lte(0) || d(paid).gte(net)) return 'PAID';
  return d(paid).gt(0) ? 'PARTIALLY_PAID' : 'UNPAID';
}

/**
 * Payroll lifecycle (spec §13): calculate DRAFT -> review/adjust -> APPROVED (posted, commission
 * and advance installments consumed once) -> paid in full or in part. Paid payroll never mutates.
 */
@Injectable()
export class PayrollService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly repo: PayrollRepository,
    private readonly hr: HrService,
    private readonly commissions: CommissionsService,
    private readonly treasury: TreasuryService,
    private readonly posting: PostingService,
    private readonly numbering: NumberingService,
    private readonly idem: IdempotencyService,
    private readonly tenant: TenantSettingsService,
    private readonly audit: AuditService,
  ) {}

  private async minor(db: Parameters<TenantSettingsService['get']>[0], orgId: string) {
    return (await this.tenant.get(db, orgId)).currencyMinorUnits;
  }

  // --- Reads -------------------------------------------------------------------------------------
  async getRun(auth: OrgAuthContext, id: string): Promise<PayrollRun> {
    const orgId = auth.organizationId;
    const db = this.uow.db;
    const run = await this.repo.getRun(db, orgId, id);
    if (!run || (auth.branchId && run.branchId && run.branchId !== auth.branchId))
      throw AppError.notFound('Payroll run');
    const minor = await this.minor(db, orgId);
    const fmt = (v: string | D) => toDecimalString(typeof v === 'string' ? d(v) : v, minor);
    const rows = await this.repo.runEmployees(db, orgId, id);
    const lines = await this.repo.lines(
      db,
      orgId,
      rows.map((r) => r.re.id),
    );
    const employees = rows.map(({ re, code, name }): PayrollRunEmployee => ({
      id: re.id,
      employeeId: re.employeeId,
      employeeCode: code,
      employeeName: name,
      payableDays: re.payableDays,
      periodDays: re.periodDays,
      gross: fmt(re.gross),
      deductions: fmt(re.deductions),
      employerCost: fmt(re.employerCost),
      commission: fmt(re.commission),
      advanceRecovery: fmt(re.advanceRecovery),
      net: fmt(re.net),
      paidAmount: fmt(re.paidAmount),
      paymentStatus: run.status === 'APPROVED' ? paymentStatus(re.net, re.paidAmount) : 'UNPAID',
      exception: re.exception,
      lines: lines
        .filter((l) => l.runEmployeeId === re.id)
        .map((l) => ({
          id: l.id,
          kind: l.kind as PayrollLine['kind'],
          code: l.code,
          name: l.name,
          amount: fmt(l.amount),
          source: l.source as PayrollLine['source'],
          reason: l.reason,
        })),
    }));
    const total = (k: keyof PayrollRunEmployeeRow) => fmt(sum(rows.map((r) => r.re[k] as string)));
    const statuses = employees.map((e) => e.paymentStatus);
    return {
      id: run.id,
      documentNumber: run.documentNumber,
      kind: run.kind as PayrollRun['kind'],
      periodStart: run.periodStart,
      periodEnd: run.periodEnd,
      branchId: run.branchId,
      status: run.status as PayrollRun['status'],
      paymentStatus:
        run.status !== 'APPROVED'
          ? 'UNPAID'
          : statuses.every((s) => s === 'PAID')
            ? 'PAID'
            : statuses.some((s) => s !== 'UNPAID')
              ? 'PARTIALLY_PAID'
              : 'UNPAID',
      notes: run.notes,
      totals: {
        gross: total('gross'),
        deductions: total('deductions'),
        employerCost: total('employerCost'),
        commission: total('commission'),
        advanceRecovery: total('advanceRecovery'),
        net: total('net'),
        paid: total('paidAmount'),
      },
      employees,
      journalEntryId: run.journalEntryId,
      preparedBy: run.preparedBy,
      approvedBy: run.approvedBy,
      approvedAt: run.approvedAt?.toISOString() ?? null,
      createdAt: run.createdAt.toISOString(),
      version: run.version,
    };
  }

  async listRuns(
    auth: OrgAuthContext,
    status: string | undefined,
    page: PageRequest,
  ): Promise<PayrollRunList> {
    const minor = await this.minor(this.uow.db, auth.organizationId);
    const fmt = (v: string) => toDecimalString(d(v), minor);
    const { rows, total } = await this.repo.listRuns(
      this.uow.db,
      auth.organizationId,
      status,
      page,
    );
    return {
      ...page,
      total,
      items: rows.map((r) => ({
        id: r.run.id,
        documentNumber: r.run.documentNumber,
        kind: r.run.kind as PayrollRun['kind'],
        periodStart: r.run.periodStart,
        periodEnd: r.run.periodEnd,
        status: r.run.status as PayrollRun['status'],
        paymentStatus:
          r.run.status !== 'APPROVED'
            ? 'UNPAID'
            : d(r.paid).gte(r.net)
              ? 'PAID'
              : d(r.paid).gt(0)
                ? 'PARTIALLY_PAID'
                : 'UNPAID',
        employeeCount: Number(r.employeeCount),
        totals: {
          gross: fmt(r.gross),
          deductions: fmt(r.deductions),
          employerCost: fmt(r.employerCost),
          commission: fmt(r.commission),
          advanceRecovery: fmt(r.advanceRecovery),
          net: fmt(r.net),
          paid: fmt(r.paid),
        },
      })),
    };
  }

  // --- Calculation -------------------------------------------------------------------------------
  async createRun(auth: OrgAuthContext, input: CreatePayrollRunRequest): Promise<PayrollRun> {
    const orgId = auth.organizationId;
    if (input.periodEnd < input.periodStart)
      throw AppError.unprocessable('INVALID_PERIOD', 'The period end cannot precede its start.');
    const supplemental = input.kind === 'SUPPLEMENTAL';
    const id = await this.uow.run(async (tx) => {
      const minor = await this.minor(tx, orgId);
      const branchId = input.branchId ?? auth.branchId ?? null;
      const staff = await this.hr.employeesForPeriod(tx, orgId, {
        periodStart: input.periodStart,
        periodEnd: input.periodEnd,
        branchId,
        ...(input.employeeIds?.length ? { ids: input.employeeIds } : {}),
      });
      const ids = staff.map((e) => e.id);
      const unpaid = await this.hr.unpaidLeaveDays(
        tx,
        orgId,
        ids,
        input.periodStart,
        input.periodEnd,
      );
      const advances = await this.repo.outstandingAdvances(tx, orgId, ids);
      const runId = newId();
      const documentNumber = await this.numbering.next(tx, {
        orgId,
        documentType: 'PAYROLL_RUN',
        prefix: 'PR',
        periodKey: input.periodEnd.slice(0, 4),
      });
      await this.repo.insertRun(tx, {
        id: runId,
        orgId,
        documentNumber,
        kind: input.kind,
        periodStart: input.periodStart,
        periodEnd: input.periodEnd,
        branchId,
        notes: input.notes?.trim() || null,
        preparedBy: auth.userId,
      });
      let included = 0;
      for (const e of staff) {
        const compensation = await this.hr.compensationAt(tx, orgId, e.id, input.periodEnd);
        if (!supplemental && !compensation) continue;
        const events = await this.commissions.unsettled(tx, orgId, e.id, input.periodEnd);
        const commission = sum(events.map((x) => x.amount));
        if (supplemental && !input.employeeIds?.length && commission.lte(0)) continue;
        const result = calculatePayroll({
          periodStart: input.periodStart,
          periodEnd: input.periodEnd,
          hireDate: e.hireDate,
          terminationDate: e.terminationDate,
          basicSalary: compensation?.basicSalary ?? '0',
          components: compensation?.components ?? [],
          unpaidLeaveDays: String(unpaid.get(e.id) ?? 0),
          commission: commission.toFixed(),
          advances: advances
            .filter((a) => a.employeeId === e.id)
            .map((a) => ({
              id: a.id,
              outstanding: d(a.amount).minus(a.recoveredAmount).toFixed(),
              installment: a.installmentAmount,
            })),
          minorUnits: minor,
          supplemental,
        });
        try {
          const re = await this.repo.insertRunEmployee(tx, {
            orgId,
            runId,
            employeeId: e.id,
            runKind: input.kind,
            periodStart: input.periodStart,
            periodEnd: input.periodEnd,
            payableDays: result.payableDays,
            periodDays: result.periodDays,
            ...this.totalsColumns(result.totals),
          });
          await this.repo.insertLines(
            tx,
            result.lines.map((l) => ({
              orgId,
              runEmployeeId: re.id,
              kind: l.kind,
              code: l.code,
              name: l.name,
              amount: l.amount,
              source: 'CALCULATED',
            })),
          );
        } catch (err) {
          if (isPgError(err, PG.uniqueViolation, 'payroll_run_employees_regular_uq'))
            throw AppError.conflict(
              'DUPLICATE_PAYROLL',
              `${e.code} already has a regular payroll for this period. Use a supplemental run.`,
            );
          throw err;
        }
        included++;
      }
      if (!included)
        throw AppError.unprocessable(
          'NO_EMPLOYEES',
          'No eligible employees (active, employed in the period and with compensation).',
        );
      await this.audit.record(tx, {
        orgId,
        actorUserId: auth.userId,
        action: 'payroll_run.prepared',
        entityType: 'payroll_run',
        entityId: runId,
        correlationId: auth.requestId ?? null,
        after: {
          kind: input.kind,
          periodStart: input.periodStart,
          periodEnd: input.periodEnd,
          employees: included,
        },
      });
      return runId;
    });
    return this.getRun(auth, id);
  }

  private totalsColumns(t: ReturnType<typeof payrollTotals>) {
    return {
      gross: t.gross,
      deductions: t.deductions,
      employerCost: t.employerCost,
      commission: t.commission,
      advanceRecovery: t.advanceRecovery,
      net: t.net,
      exception: t.exception,
    };
  }

  private async lockDraft(
    tx: TransactionContext,
    auth: OrgAuthContext,
    id: string,
    version: number,
  ) {
    const run = await this.repo.getRun(tx, auth.organizationId, id, true);
    if (!run || (auth.branchId && run.branchId && run.branchId !== auth.branchId))
      throw AppError.notFound('Payroll run');
    if (run.status !== 'DRAFT')
      throw AppError.conflict('INVALID_STATE', `The run is ${run.status.toLowerCase()}.`);
    if (run.version !== version) throw AppError.staleVersion();
    return run;
  }

  async addAdjustment(auth: OrgAuthContext, id: string, input: PayrollAdjustmentRequest) {
    const orgId = auth.organizationId;
    await this.uow.run(async (tx) => {
      const minor = await this.minor(tx, orgId);
      if (
        !DECIMAL_STRING_PATTERN.test(input.amount) ||
        d(input.amount).lte(0) ||
        d(input.amount).decimalPlaces() > minor
      )
        throw AppError.unprocessable(
          'INVALID_AMOUNT',
          `Enter a positive amount with at most ${minor} decimals.`,
        );
      await this.lockDraft(tx, auth, id, input.version);
      const re = (await this.repo.runEmployees(tx, orgId, id, true)).find(
        (r) => r.re.employeeId === input.employeeId,
      );
      if (!re) throw AppError.notFound('Employee in this run');
      await this.repo.insertLines(tx, [
        {
          orgId,
          runEmployeeId: re.re.id,
          kind: input.kind,
          code: 'ADJ',
          name: input.name.trim(),
          amount: d(input.amount).toFixed(minor),
          source: 'ADJUSTMENT',
          reason: input.reason.trim(),
          createdBy: auth.userId,
        },
      ]);
      const lines = await this.repo.lines(tx, orgId, [re.re.id]);
      const totals = payrollTotals(
        lines.map((l): DomainLine => ({
          kind: l.kind as DomainLine['kind'],
          code: l.code,
          name: l.name,
          amount: l.amount,
        })),
        minor,
      );
      await this.repo.updateRunEmployee(tx, re.re.id, this.totalsColumns(totals));
      await this.repo.updateRun(tx, orgId, id, {});
      await this.audit.record(tx, {
        orgId,
        actorUserId: auth.userId,
        action: 'payroll_run.adjusted',
        entityType: 'payroll_run',
        entityId: id,
        reason: input.reason.trim(),
        correlationId: auth.requestId ?? null,
        after: { employeeId: input.employeeId, kind: input.kind, amount: input.amount },
      });
    });
    return this.getRun(auth, id);
  }

  async cancel(
    auth: OrgAuthContext,
    id: string,
    version: number,
    reason: string | null | undefined,
  ) {
    await this.uow.run(async (tx) => {
      await this.lockDraft(tx, auth, id, version);
      await this.repo.deactivateRunEmployees(tx, auth.organizationId, id);
      await this.repo.updateRun(tx, auth.organizationId, id, { status: 'CANCELLED' });
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'payroll_run.cancelled',
        entityType: 'payroll_run',
        entityId: id,
        reason: reason?.trim() || null,
        correlationId: auth.requestId ?? null,
      });
    });
    return this.getRun(auth, id);
  }

  // --- Approval and posting ----------------------------------------------------------------------
  async approve(auth: OrgAuthContext, id: string, version: number) {
    const orgId = auth.organizationId;
    await this.uow.run(async (tx) => {
      const run = await this.lockDraft(tx, auth, id, version);
      const rows = (await this.repo.runEmployees(tx, orgId, id, true)).filter((r) => r.re.active);
      const blocked = rows.filter((r) => r.re.exception);
      if (blocked.length)
        throw AppError.unprocessable(
          'PAYROLL_EXCEPTIONS',
          `Resolve exceptions first: ${blocked.map((r) => `${r.code} ${r.re.exception}`).join(', ')}.`,
        );
      await this.posting.assertPostingDate(tx, orgId, run.periodEnd, auth);
      const advances = await this.repo.outstandingAdvances(
        tx,
        orgId,
        rows.map((r) => r.re.employeeId),
        true,
      );
      for (const { re, code } of rows) {
        // Commission accrued earlier is settled from the payable, never expensed again.
        if (d(re.commission).gt(0)) {
          const events = await this.commissions.unsettled(
            tx,
            orgId,
            re.employeeId,
            run.periodEnd,
            true,
          );
          if (!sum(events.map((e) => e.amount)).eq(re.commission))
            throw AppError.conflict(
              'RUN_STALE',
              `Commission of ${code} changed since calculation; cancel and recalculate the run.`,
            );
          await this.commissions.settle(tx, orgId, events, re.id);
        }
        let remaining = d(re.advanceRecovery);
        for (const a of advances.filter((x) => x.employeeId === re.employeeId)) {
          if (remaining.lte(0)) break;
          const outstanding = d(a.amount).minus(a.recoveredAmount);
          const take = ExactDecimal.min(remaining, outstanding, d(a.installmentAmount));
          if (take.lte(0)) continue;
          await this.repo.recordRecovery(
            tx,
            orgId,
            a.id,
            re.id,
            take.toFixed(6),
            d(a.recoveredAmount).plus(take).toFixed(6),
          );
          remaining = remaining.minus(take);
        }
        if (remaining.gt(0))
          throw AppError.conflict(
            'RUN_STALE',
            `Advance balance of ${code} changed since calculation; cancel and recalculate the run.`,
          );
      }
      const total = (
        k: 'gross' | 'deductions' | 'employerCost' | 'commission' | 'advanceRecovery' | 'net',
      ) => sum(rows.map((r) => r.re[k]));
      const journal = await this.posting.postSystem(
        tx,
        orgId,
        {
          businessDate: run.periodEnd,
          description: `${run.documentNumber} payroll ${run.periodStart} to ${run.periodEnd}`,
          branchId: run.branchId,
          sourceType: 'payroll_run',
          sourceId: run.id,
          sourceEvent: 'APPROVED',
          lines: [
            { mappingKey: 'SALARY_EXPENSE', amount: total('gross').plus(total('employerCost')) },
            { mappingKey: 'COMMISSION_PAYABLE', amount: total('commission') },
            { mappingKey: 'SALARY_PAYABLE', amount: total('net').negated() },
            {
              mappingKey: 'PAYROLL_DEDUCTIONS_PAYABLE',
              amount: total('deductions').plus(total('employerCost')).negated(),
            },
            { mappingKey: 'EMPLOYEE_ADVANCES', amount: total('advanceRecovery').negated() },
          ],
        },
        auth,
      );
      await this.repo.updateRun(tx, orgId, id, {
        status: 'APPROVED',
        journalEntryId: journal.entry.id,
        approvedBy: auth.userId,
        approvedAt: new Date(),
      });
      await this.audit.record(tx, {
        orgId,
        actorUserId: auth.userId,
        action: 'payroll_run.approved',
        entityType: 'payroll_run',
        entityId: id,
        correlationId: auth.requestId ?? null,
        after: { journalEntryId: journal.entry.id, net: total('net').toFixed() },
      });
    });
    return this.getRun(auth, id);
  }

  // --- Payment -----------------------------------------------------------------------------------
  async pay(
    auth: OrgAuthContext,
    id: string,
    input: PayPayrollRunRequest,
    key: string,
  ): Promise<PayrollPayment> {
    const orgId = auth.organizationId;
    return this.idem.execute(
      {
        orgId,
        actorUserId: auth.userId,
        operationId: 'payPayrollRun',
        key,
        request: { id, ...input },
      },
      async (tx) => {
        const minor = await this.minor(tx, orgId);
        const run = await this.repo.getRun(tx, orgId, id, true);
        if (!run || (auth.branchId && run.branchId && run.branchId !== auth.branchId))
          throw AppError.notFound('Payroll run');
        if (run.status !== 'APPROVED')
          throw AppError.conflict('INVALID_STATE', 'Only approved payroll can be paid.');
        const rows = await this.repo.runEmployees(tx, orgId, id, true);
        const outstanding = (r: (typeof rows)[number]) => d(r.re.net).minus(r.re.paidAmount);
        const requested = input.allocations?.length
          ? input.allocations
          : rows
              .filter((r) => outstanding(r).gt(0))
              .map((r) => ({ employeeId: r.re.employeeId, amount: outstanding(r).toFixed() }));
        if (new Set(requested.map((a) => a.employeeId)).size !== requested.length)
          throw AppError.unprocessable(
            'DUPLICATE_ALLOCATION',
            'Pay each employee once per payment.',
          );
        const allocations = requested.map((a) => {
          const r = rows.find((x) => x.re.employeeId === a.employeeId);
          if (!r)
            throw AppError.unprocessable('INVALID_ALLOCATION', 'The employee is not in this run.');
          const amount = d(a.amount);
          if (amount.lte(0) || amount.decimalPlaces() > minor || amount.gt(outstanding(r)))
            throw AppError.unprocessable(
              'PAYMENT_EXCEEDS_NET',
              `Payment to ${r.code} exceeds the unpaid net salary.`,
            );
          return { r, amount };
        });
        const total = sum(allocations.map((a) => a.amount));
        if (total.lte(0)) throw AppError.conflict('NOTHING_TO_PAY', 'The run is fully paid.');
        const fa = await this.treasury.prepareOutgoing(
          tx,
          auth,
          input.financialAccountId,
          total,
          input.businessDate,
        );
        const paymentId = newId();
        const documentNumber = await this.numbering.next(tx, {
          orgId,
          documentType: 'PAYROLL_PAYMENT',
          prefix: 'SP',
          periodKey: input.businessDate.slice(0, 4),
        });
        const journal = await this.posting.postSystem(
          tx,
          orgId,
          {
            businessDate: input.businessDate,
            description: `${documentNumber} salary payment ${run.documentNumber}`,
            branchId: fa.branchId ?? run.branchId,
            sourceType: 'payroll_payment',
            sourceId: paymentId,
            sourceEvent: 'PAID',
            lines: [
              { mappingKey: 'SALARY_PAYABLE', amount: total },
              { accountId: fa.glAccountId, amount: total.negated() },
            ],
          },
          auth,
        );
        const payment = await this.repo.insertPayment(
          tx,
          {
            id: paymentId,
            orgId,
            documentNumber,
            runId: id,
            financialAccountId: fa.id,
            businessDate: input.businessDate,
            amount: total.toFixed(6),
            reference: input.reference?.trim() || null,
            journalEntryId: journal.entry.id,
            createdBy: auth.userId,
          },
          allocations.map((a) => ({
            orgId,
            paymentId,
            runEmployeeId: a.r.re.id,
            amount: a.amount.toFixed(6),
          })),
        );
        for (const a of allocations)
          await this.repo.updateRunEmployee(tx, a.r.re.id, {
            paidAmount: d(a.r.re.paidAmount).plus(a.amount).toFixed(6),
          });
        await this.audit.record(tx, {
          orgId,
          actorUserId: auth.userId,
          action: 'payroll_run.paid',
          entityType: 'payroll_run',
          entityId: id,
          correlationId: auth.requestId ?? null,
          after: { paymentId, amount: total.toFixed(), employees: allocations.length },
        });
        return {
          id: payment.id,
          documentNumber,
          runId: id,
          financialAccountId: fa.id,
          businessDate: input.businessDate,
          amount: toDecimalString(total, minor),
          reference: payment.reference,
          journalEntryId: journal.entry.id,
        };
      },
    );
  }

  async payslip(auth: OrgAuthContext, id: string, employeeId: string): Promise<Payslip> {
    const run = await this.getRun(auth, id);
    if (run.status === 'CANCELLED') throw AppError.notFound('Payslip');
    const e = run.employees.find((x) => x.employeeId === employeeId);
    if (!e) throw AppError.notFound('Payslip');
    const meta = (await this.repo.runEmployees(this.uow.db, auth.organizationId, id)).find(
      (r) => r.re.employeeId === employeeId,
    )!;
    const minor = await this.minor(this.uow.db, auth.organizationId);
    const earnings = e.lines.filter((l) => l.kind === 'EARNING' || l.kind === 'COMMISSION');
    const deductions = e.lines.filter(
      (l) => l.kind === 'DEDUCTION' || l.kind === 'ADVANCE_RECOVERY',
    );
    return {
      organizationName: await this.repo.organizationName(this.uow.db, auth.organizationId),
      runNumber: run.documentNumber,
      periodStart: run.periodStart,
      periodEnd: run.periodEnd,
      employeeCode: e.employeeCode,
      employeeName: e.employeeName,
      designation: meta.designation,
      departmentName: meta.departmentName,
      payableDays: e.payableDays,
      periodDays: e.periodDays,
      earnings,
      deductions,
      gross: toDecimalString(sum(earnings.map((l) => l.amount)), minor),
      totalDeductions: toDecimalString(sum(deductions.map((l) => l.amount)), minor),
      net: e.net,
      paidAmount: e.paidAmount,
      paymentStatus: run.status === 'APPROVED' ? e.paymentStatus : 'UNPAID',
      generatedAt: new Date().toISOString(),
    };
  }

  async bankSheet(auth: OrgAuthContext, id: string): Promise<BankSheet> {
    const run = await this.getRun(auth, id);
    if (run.status !== 'APPROVED')
      throw AppError.conflict('INVALID_STATE', 'Bank sheets are generated for approved runs only.');
    const minor = await this.minor(this.uow.db, auth.organizationId);
    const rows = (await this.repo.runEmployees(this.uow.db, auth.organizationId, id))
      .map((r) => ({ r, due: d(r.re.net).minus(r.re.paidAmount) }))
      .filter((x) => x.due.gt(0));
    await this.uow.run((tx) =>
      this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'payroll_run.bank_sheet_exported',
        entityType: 'payroll_run',
        entityId: id,
        correlationId: auth.requestId ?? null,
        after: { rows: rows.length },
      }),
    );
    return {
      runNumber: run.documentNumber,
      rows: rows.map(({ r, due }) => ({
        employeeCode: r.code,
        employeeName: r.name,
        bankName: r.bankName,
        accountTitle: r.bankAccountTitle,
        accountNumber: r.bankAccountNumber,
        amount: toDecimalString(due, minor),
      })),
      total: toDecimalString(sum(rows.map((x) => x.due)), minor),
    };
  }

  // --- Advances ----------------------------------------------------------------------------------
  async createAdvance(auth: OrgAuthContext, input: CreateEmployeeAdvanceRequest, key: string) {
    const orgId = auth.organizationId;
    const id = await this.idem.execute(
      {
        orgId,
        actorUserId: auth.userId,
        operationId: 'createEmployeeAdvance',
        key,
        request: input,
      },
      async (tx) => {
        const minor = await this.minor(tx, orgId);
        const amount = d(input.amount);
        const installment = d(input.installmentAmount);
        if (
          amount.lte(0) ||
          installment.lte(0) ||
          installment.gt(amount) ||
          amount.decimalPlaces() > minor ||
          installment.decimalPlaces() > minor
        )
          throw AppError.unprocessable(
            'INVALID_AMOUNT',
            'The installment must be positive and not exceed the advance.',
          );
        const employee = await this.hr.employeeRecord(tx, orgId, input.employeeId);
        if (!employee || employee.status !== 'ACTIVE') throw AppError.notFound('Employee');
        const fa = await this.treasury.prepareOutgoing(
          tx,
          auth,
          input.financialAccountId,
          amount,
          input.businessDate,
        );
        const advanceId = newId();
        const documentNumber = await this.numbering.next(tx, {
          orgId,
          documentType: 'EMPLOYEE_ADVANCE',
          prefix: 'EA',
          periodKey: input.businessDate.slice(0, 4),
        });
        const journal = await this.posting.postSystem(
          tx,
          orgId,
          {
            businessDate: input.businessDate,
            description: `${documentNumber} advance ${employee.fullName}`,
            branchId: fa.branchId ?? employee.branchId,
            sourceType: 'employee_advance',
            sourceId: advanceId,
            sourceEvent: 'PAID',
            lines: [
              { mappingKey: 'EMPLOYEE_ADVANCES', amount },
              { accountId: fa.glAccountId, amount: amount.negated() },
            ],
          },
          auth,
        );
        await this.repo.insertAdvance(tx, {
          id: advanceId,
          orgId,
          documentNumber,
          employeeId: employee.id,
          financialAccountId: fa.id,
          businessDate: input.businessDate,
          amount: amount.toFixed(6),
          installmentAmount: installment.toFixed(6),
          reason: input.reason.trim(),
          journalEntryId: journal.entry.id,
          createdBy: auth.userId,
        });
        await this.audit.record(tx, {
          orgId,
          actorUserId: auth.userId,
          action: 'employee_advance.paid',
          entityType: 'employee_advance',
          entityId: advanceId,
          reason: input.reason.trim(),
          correlationId: auth.requestId ?? null,
          after: { employeeId: employee.id, amount: amount.toFixed() },
        });
        return advanceId;
      },
    );
    const list = await this.listAdvances(auth, undefined, { page: 1, pageSize: 1 }, id);
    return list.items[0]!;
  }

  async listAdvances(
    auth: OrgAuthContext,
    employeeId: string | undefined,
    page: PageRequest,
    id?: string,
  ): Promise<EmployeeAdvanceList> {
    const minor = await this.minor(this.uow.db, auth.organizationId);
    const fmt = (v: string | D) => toDecimalString(typeof v === 'string' ? d(v) : v, minor);
    const { rows, total } = await this.repo.listAdvances(
      this.uow.db,
      auth.organizationId,
      employeeId,
      page,
      id,
    );
    return {
      ...page,
      total,
      items: rows.map(({ a, employeeName }): EmployeeAdvance => ({
        id: a.id,
        documentNumber: a.documentNumber,
        employeeId: a.employeeId,
        employeeName,
        financialAccountId: a.financialAccountId,
        businessDate: a.businessDate,
        amount: fmt(a.amount),
        installmentAmount: fmt(a.installmentAmount),
        recoveredAmount: fmt(a.recoveredAmount),
        outstanding: fmt(d(a.amount).minus(a.recoveredAmount)),
        reason: a.reason,
        journalEntryId: a.journalEntryId,
      })),
    };
  }
}
