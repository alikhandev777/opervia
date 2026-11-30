import { Injectable } from '@nestjs/common';
import {
  departments,
  employeeCompensation,
  employees,
  leaveRequests,
  leaveTypes,
  organizationMemberships,
  salaryComponents,
  type Database,
  type TransactionContext,
} from '@erp/db';
import { and, asc, count, desc, eq, gte, ilike, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { likePattern, offsetOf, type PageRequest } from '../../../core/http/pagination.ts';

type Db = Database | TransactionContext;

@Injectable()
export class HrRepository {
  listDepartments(db: Db, orgId: string) {
    return db
      .select()
      .from(departments)
      .where(eq(departments.orgId, orgId))
      .orderBy(asc(departments.code));
  }

  async insertDepartment(tx: TransactionContext, values: typeof departments.$inferInsert) {
    const [row] = await tx.insert(departments).values(values).returning();
    return row!;
  }

  private employeeSelect(db: Db) {
    return db
      .select({
        e: employees,
        departmentName: departments.name,
        currentBasic: sql<
          string | null
        >`(select c.basic_salary::text from employee_compensation c where c.org_id = "employees"."org_id" and c.employee_id = "employees"."id" and c.effective_from <= current_date order by c.effective_from desc limit 1)`,
      })
      .from(employees)
      .leftJoin(
        departments,
        and(eq(departments.orgId, employees.orgId), eq(departments.id, employees.departmentId)),
      );
  }

  async listEmployees(
    db: Db,
    orgId: string,
    f: { q?: string; status?: string; branchId?: string | null },
    page: PageRequest,
  ) {
    const where = and(
      eq(employees.orgId, orgId),
      f.branchId ? or(isNull(employees.branchId), eq(employees.branchId, f.branchId)) : undefined,
      f.status ? eq(employees.status, f.status) : undefined,
      f.q
        ? or(
            ilike(employees.code, likePattern(f.q.toUpperCase(), 'contains')),
            ilike(employees.fullName, likePattern(f.q, 'contains')),
          )
        : undefined,
    );
    const rows = await this.employeeSelect(db)
      .where(where)
      .orderBy(asc(employees.code))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [total] = await db.select({ n: count() }).from(employees).where(where);
    return { rows, total: Number(total?.n ?? 0) };
  }

  async getEmployee(db: Db, orgId: string, id: string) {
    const [row] = await this.employeeSelect(db).where(
      and(eq(employees.orgId, orgId), eq(employees.id, id)),
    );
    return row ?? null;
  }

  async employeeByUser(db: Db, orgId: string, userId: string) {
    const [row] = await db
      .select()
      .from(employees)
      .where(and(eq(employees.orgId, orgId), eq(employees.userId, userId)));
    return row ?? null;
  }

  async isActiveMember(db: Db, orgId: string, userId: string) {
    const [row] = await db
      .select({ userId: organizationMemberships.userId })
      .from(organizationMemberships)
      .where(
        and(
          eq(organizationMemberships.orgId, orgId),
          eq(organizationMemberships.userId, userId),
          eq(organizationMemberships.status, 'ACTIVE'),
        ),
      );
    return Boolean(row);
  }

  async insertEmployee(tx: TransactionContext, values: typeof employees.$inferInsert) {
    const [row] = await tx.insert(employees).values(values).returning();
    return row!;
  }

  async updateEmployee(
    tx: TransactionContext,
    orgId: string,
    id: string,
    version: number,
    values: Partial<typeof employees.$inferInsert>,
  ) {
    const [row] = await tx
      .update(employees)
      .set({ ...values, updatedAt: new Date(), version: sql`${employees.version} + 1` })
      .where(and(eq(employees.orgId, orgId), eq(employees.id, id), eq(employees.version, version)))
      .returning();
    return row ?? null;
  }

  /** Active employees for a payroll period (employed at some point in the period). */
  employeesForPeriod(
    db: Db,
    orgId: string,
    f: { periodStart: string; periodEnd: string; branchId?: string | null; ids?: string[] },
  ) {
    return db
      .select()
      .from(employees)
      .where(
        and(
          eq(employees.orgId, orgId),
          eq(employees.status, 'ACTIVE'),
          lte(employees.hireDate, f.periodEnd),
          or(isNull(employees.terminationDate), gte(employees.terminationDate, f.periodStart)),
          f.branchId ? eq(employees.branchId, f.branchId) : undefined,
          f.ids?.length ? inArray(employees.id, f.ids) : undefined,
        ),
      )
      .orderBy(asc(employees.code));
  }

  listComponents(db: Db, orgId: string) {
    return db
      .select()
      .from(salaryComponents)
      .where(eq(salaryComponents.orgId, orgId))
      .orderBy(asc(salaryComponents.code));
  }

  async insertComponent(tx: TransactionContext, values: typeof salaryComponents.$inferInsert) {
    const [row] = await tx.insert(salaryComponents).values(values).returning();
    return row!;
  }

  listCompensation(db: Db, orgId: string, employeeId: string) {
    return db
      .select()
      .from(employeeCompensation)
      .where(
        and(eq(employeeCompensation.orgId, orgId), eq(employeeCompensation.employeeId, employeeId)),
      )
      .orderBy(desc(employeeCompensation.effectiveFrom));
  }

  async compensationAt(db: Db, orgId: string, employeeId: string, date: string) {
    const [row] = await db
      .select()
      .from(employeeCompensation)
      .where(
        and(
          eq(employeeCompensation.orgId, orgId),
          eq(employeeCompensation.employeeId, employeeId),
          lte(employeeCompensation.effectiveFrom, date),
        ),
      )
      .orderBy(desc(employeeCompensation.effectiveFrom))
      .limit(1);
    return row ?? null;
  }

  async insertCompensation(
    tx: TransactionContext,
    values: typeof employeeCompensation.$inferInsert,
  ) {
    const [row] = await tx.insert(employeeCompensation).values(values).returning();
    return row!;
  }

  listLeaveTypes(db: Db, orgId: string) {
    return db
      .select()
      .from(leaveTypes)
      .where(eq(leaveTypes.orgId, orgId))
      .orderBy(asc(leaveTypes.code));
  }

  async insertLeaveType(tx: TransactionContext, values: typeof leaveTypes.$inferInsert) {
    const [row] = await tx.insert(leaveTypes).values(values).onConflictDoNothing().returning();
    return row ?? null;
  }

  private leaveSelect(db: Db) {
    return db
      .select({
        r: leaveRequests,
        employeeName: employees.fullName,
        typeName: leaveTypes.name,
        paid: leaveTypes.paid,
      })
      .from(leaveRequests)
      .innerJoin(
        employees,
        and(eq(employees.orgId, leaveRequests.orgId), eq(employees.id, leaveRequests.employeeId)),
      )
      .innerJoin(
        leaveTypes,
        and(
          eq(leaveTypes.orgId, leaveRequests.orgId),
          eq(leaveTypes.id, leaveRequests.leaveTypeId),
        ),
      );
  }

  async listLeave(
    db: Db,
    orgId: string,
    f: { employeeId?: string; status?: string },
    page: PageRequest,
  ) {
    const where = and(
      eq(leaveRequests.orgId, orgId),
      f.employeeId ? eq(leaveRequests.employeeId, f.employeeId) : undefined,
      f.status ? eq(leaveRequests.status, f.status) : undefined,
    );
    const rows = await this.leaveSelect(db)
      .where(where)
      .orderBy(desc(leaveRequests.createdAt), desc(leaveRequests.id))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [total] = await db.select({ n: count() }).from(leaveRequests).where(where);
    return { rows, total: Number(total?.n ?? 0) };
  }

  async getLeave(db: Db, orgId: string, id: string, lock = false) {
    const q = this.leaveSelect(db).where(
      and(eq(leaveRequests.orgId, orgId), eq(leaveRequests.id, id)),
    );
    const [row] = await (lock ? q.for('update', { of: leaveRequests }) : q);
    return row ?? null;
  }

  async insertLeave(tx: TransactionContext, values: typeof leaveRequests.$inferInsert) {
    const [row] = await tx.insert(leaveRequests).values(values).returning();
    return row!;
  }

  async overlappingLeave(db: Db, orgId: string, employeeId: string, start: string, end: string) {
    const [row] = await db
      .select({ n: count() })
      .from(leaveRequests)
      .where(
        and(
          eq(leaveRequests.orgId, orgId),
          eq(leaveRequests.employeeId, employeeId),
          inArray(leaveRequests.status, ['PENDING', 'APPROVED']),
          lte(leaveRequests.startDate, end),
          gte(leaveRequests.endDate, start),
        ),
      );
    return Number(row?.n ?? 0);
  }

  async decideLeave(
    tx: TransactionContext,
    id: string,
    values: { status: string; decidedBy: string; decisionNote: string | null },
  ) {
    await tx
      .update(leaveRequests)
      .set({ ...values, decidedAt: new Date() })
      .where(eq(leaveRequests.id, id));
  }

  /** Approved unpaid leave rows overlapping a period (for payroll proration). */
  unpaidLeave(db: Db, orgId: string, employeeIds: string[], start: string, end: string) {
    if (!employeeIds.length) return Promise.resolve([]);
    return db
      .select({
        employeeId: leaveRequests.employeeId,
        startDate: leaveRequests.startDate,
        endDate: leaveRequests.endDate,
      })
      .from(leaveRequests)
      .innerJoin(
        leaveTypes,
        and(
          eq(leaveTypes.orgId, leaveRequests.orgId),
          eq(leaveTypes.id, leaveRequests.leaveTypeId),
        ),
      )
      .where(
        and(
          eq(leaveRequests.orgId, orgId),
          inArray(leaveRequests.employeeId, employeeIds),
          eq(leaveRequests.status, 'APPROVED'),
          eq(leaveTypes.paid, false),
          lte(leaveRequests.startDate, end),
          gte(leaveRequests.endDate, start),
        ),
      );
  }
}
