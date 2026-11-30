import { Injectable } from '@nestjs/common';
import {
  advanceRecoveries,
  departments,
  employeeAdvances,
  employees,
  payrollLineItems,
  payrollPaymentAllocations,
  payrollPayments,
  payrollRunEmployees,
  payrollRuns,
  type Database,
  type TransactionContext,
} from '@erp/db';
import { and, asc, count, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import { offsetOf, type PageRequest } from '../../../core/http/pagination.ts';

type Db = Database | TransactionContext;

@Injectable()
export class PayrollRepository {
  async listRuns(db: Db, orgId: string, status: string | undefined, page: PageRequest) {
    const where = and(
      eq(payrollRuns.orgId, orgId),
      status ? eq(payrollRuns.status, status) : undefined,
    );
    const rows = await db
      .select({
        run: payrollRuns,
        employeeCount: sql<number>`(select count(*)::int from payroll_run_employees e where e.org_id = "payroll_runs"."org_id" and e.run_id = "payroll_runs"."id")`,
        gross: sql<string>`(select coalesce(sum(gross), 0)::text from payroll_run_employees e where e.org_id = "payroll_runs"."org_id" and e.run_id = "payroll_runs"."id")`,
        deductions: sql<string>`(select coalesce(sum(deductions), 0)::text from payroll_run_employees e where e.org_id = "payroll_runs"."org_id" and e.run_id = "payroll_runs"."id")`,
        employerCost: sql<string>`(select coalesce(sum(employer_cost), 0)::text from payroll_run_employees e where e.org_id = "payroll_runs"."org_id" and e.run_id = "payroll_runs"."id")`,
        commission: sql<string>`(select coalesce(sum(commission), 0)::text from payroll_run_employees e where e.org_id = "payroll_runs"."org_id" and e.run_id = "payroll_runs"."id")`,
        advanceRecovery: sql<string>`(select coalesce(sum(advance_recovery), 0)::text from payroll_run_employees e where e.org_id = "payroll_runs"."org_id" and e.run_id = "payroll_runs"."id")`,
        net: sql<string>`(select coalesce(sum(net), 0)::text from payroll_run_employees e where e.org_id = "payroll_runs"."org_id" and e.run_id = "payroll_runs"."id")`,
        paid: sql<string>`(select coalesce(sum(paid_amount), 0)::text from payroll_run_employees e where e.org_id = "payroll_runs"."org_id" and e.run_id = "payroll_runs"."id")`,
      })
      .from(payrollRuns)
      .where(where)
      .orderBy(desc(payrollRuns.createdAt), desc(payrollRuns.id))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [total] = await db.select({ n: count() }).from(payrollRuns).where(where);
    return { rows, total: Number(total?.n ?? 0) };
  }

  async getRun(db: Db, orgId: string, id: string, lock = false) {
    const q = db
      .select()
      .from(payrollRuns)
      .where(and(eq(payrollRuns.orgId, orgId), eq(payrollRuns.id, id)));
    const [run] = await (lock ? q.for('update') : q);
    return run ?? null;
  }

  runEmployees(db: Db, orgId: string, runId: string, lock = false) {
    const q = db
      .select({
        re: payrollRunEmployees,
        code: employees.code,
        name: employees.fullName,
        designation: employees.designation,
        departmentName: departments.name,
        bankName: employees.bankName,
        bankAccountTitle: employees.bankAccountTitle,
        bankAccountNumber: employees.bankAccountNumber,
      })
      .from(payrollRunEmployees)
      .innerJoin(
        employees,
        and(
          eq(employees.orgId, payrollRunEmployees.orgId),
          eq(employees.id, payrollRunEmployees.employeeId),
        ),
      )
      .leftJoin(
        departments,
        and(eq(departments.orgId, employees.orgId), eq(departments.id, employees.departmentId)),
      )
      .where(and(eq(payrollRunEmployees.orgId, orgId), eq(payrollRunEmployees.runId, runId)))
      .orderBy(asc(employees.code));
    return lock ? q.for('update', { of: payrollRunEmployees }) : q;
  }

  lines(db: Db, orgId: string, runEmployeeIds: string[]) {
    if (!runEmployeeIds.length) return Promise.resolve([]);
    return db
      .select()
      .from(payrollLineItems)
      .where(
        and(
          eq(payrollLineItems.orgId, orgId),
          inArray(payrollLineItems.runEmployeeId, runEmployeeIds),
        ),
      )
      .orderBy(asc(payrollLineItems.kind), asc(payrollLineItems.code), asc(payrollLineItems.id));
  }

  async insertRun(tx: TransactionContext, values: typeof payrollRuns.$inferInsert) {
    const [row] = await tx.insert(payrollRuns).values(values).returning();
    return row!;
  }

  async insertRunEmployee(tx: TransactionContext, values: typeof payrollRunEmployees.$inferInsert) {
    const [row] = await tx.insert(payrollRunEmployees).values(values).returning();
    return row!;
  }

  async insertLines(tx: TransactionContext, rows: (typeof payrollLineItems.$inferInsert)[]) {
    if (rows.length) await tx.insert(payrollLineItems).values(rows);
  }

  async updateRunEmployee(
    tx: TransactionContext,
    id: string,
    values: Partial<typeof payrollRunEmployees.$inferInsert>,
  ) {
    await tx.update(payrollRunEmployees).set(values).where(eq(payrollRunEmployees.id, id));
  }

  async deactivateRunEmployees(tx: TransactionContext, orgId: string, runId: string) {
    await tx
      .update(payrollRunEmployees)
      .set({ active: false })
      .where(and(eq(payrollRunEmployees.orgId, orgId), eq(payrollRunEmployees.runId, runId)));
  }

  async updateRun(
    tx: TransactionContext,
    orgId: string,
    id: string,
    values: Partial<typeof payrollRuns.$inferInsert>,
  ) {
    await tx
      .update(payrollRuns)
      .set({ ...values, version: sql`${payrollRuns.version} + 1` })
      .where(and(eq(payrollRuns.orgId, orgId), eq(payrollRuns.id, id)));
  }

  /** Outstanding advances of employees, oldest first (locked when requested). */
  outstandingAdvances(db: Db, orgId: string, employeeIds: string[], lock = false) {
    if (!employeeIds.length) return Promise.resolve([]);
    const q = db
      .select()
      .from(employeeAdvances)
      .where(
        and(
          eq(employeeAdvances.orgId, orgId),
          inArray(employeeAdvances.employeeId, employeeIds),
          lt(employeeAdvances.recoveredAmount, employeeAdvances.amount),
        ),
      )
      .orderBy(asc(employeeAdvances.businessDate), asc(employeeAdvances.id));
    return lock ? q.for('update') : q;
  }

  async recordRecovery(
    tx: TransactionContext,
    orgId: string,
    advanceId: string,
    runEmployeeId: string,
    amount: string,
    recovered: string,
  ) {
    await tx.insert(advanceRecoveries).values({ orgId, advanceId, runEmployeeId, amount });
    await tx
      .update(employeeAdvances)
      .set({ recoveredAmount: recovered })
      .where(eq(employeeAdvances.id, advanceId));
  }

  async insertAdvance(tx: TransactionContext, values: typeof employeeAdvances.$inferInsert) {
    const [row] = await tx.insert(employeeAdvances).values(values).returning();
    return row!;
  }

  async listAdvances(
    db: Db,
    orgId: string,
    employeeId: string | undefined,
    page: PageRequest,
    id?: string,
  ) {
    const where = and(
      eq(employeeAdvances.orgId, orgId),
      employeeId ? eq(employeeAdvances.employeeId, employeeId) : undefined,
      id ? eq(employeeAdvances.id, id) : undefined,
    );
    const rows = await db
      .select({ a: employeeAdvances, employeeName: employees.fullName })
      .from(employeeAdvances)
      .innerJoin(
        employees,
        and(
          eq(employees.orgId, employeeAdvances.orgId),
          eq(employees.id, employeeAdvances.employeeId),
        ),
      )
      .where(where)
      .orderBy(desc(employeeAdvances.createdAt), desc(employeeAdvances.id))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [total] = await db.select({ n: count() }).from(employeeAdvances).where(where);
    return { rows, total: Number(total?.n ?? 0) };
  }

  async insertPayment(
    tx: TransactionContext,
    header: typeof payrollPayments.$inferInsert,
    allocations: (typeof payrollPaymentAllocations.$inferInsert)[],
  ) {
    const [row] = await tx.insert(payrollPayments).values(header).returning();
    await tx.insert(payrollPaymentAllocations).values(allocations);
    return row!;
  }

  async organizationName(db: Db, orgId: string) {
    const r = await db.execute<{ name: string }>(
      sql`select name from organizations where id = ${orgId}`,
    );
    return r.rows[0]?.name ?? '';
  }
}
