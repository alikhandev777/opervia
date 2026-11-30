import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { v7 as uuidv7 } from 'uuid';
import { users } from './identity.ts';
import { branches, organizations } from './organization.ts';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const money = (name: string) => numeric(name, { precision: 20, scale: 6 });
const id = () =>
  uuid('id')
    .primaryKey()
    .default(sql`uuidv7()`)
    .$defaultFn(() => uuidv7());
const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => organizations.id, { onDelete: 'restrict' });
const userRef = (name: string) => uuid(name).references(() => users.id, { onDelete: 'restrict' });

export const departments = pgTable(
  'departments',
  {
    id: id(),
    orgId: orgRef(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    status: text('status').notNull().default('ACTIVE'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('departments_org_id_uq').on(t.orgId, t.id),
    unique('departments_code_uq').on(t.orgId, t.code),
    check('departments_status_chk', sql`${t.status} in ('ACTIVE', 'INACTIVE')`),
    check('departments_code_chk', sql`${t.code} ~ '^[A-Z0-9][A-Z0-9_-]{0,19}$'`),
  ],
);

/**
 * Employee master (spec §13). Employees need not be application users; `user_id` optionally links
 * the login used for POS salesperson attribution. Deactivation keeps payroll/commission history.
 */
export const employees = pgTable(
  'employees',
  {
    id: id(),
    orgId: orgRef(),
    code: text('code').notNull(),
    fullName: text('full_name').notNull(),
    email: text('email'),
    phone: text('phone'),
    designation: text('designation'),
    departmentId: uuid('department_id'),
    branchId: uuid('branch_id'),
    userId: userRef('user_id'),
    hireDate: date('hire_date', { mode: 'string' }).notNull(),
    terminationDate: date('termination_date', { mode: 'string' }),
    payBasis: text('pay_basis').notNull().default('MONTHLY'),
    status: text('status').notNull().default('ACTIVE'),
    /** Restricted payout details (masked unless hr.bank.read). */
    bankName: text('bank_name'),
    bankAccountTitle: text('bank_account_title'),
    bankAccountNumber: text('bank_account_number'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    unique('employees_org_id_uq').on(t.orgId, t.id),
    unique('employees_code_uq').on(t.orgId, t.code),
    uniqueIndex('employees_user_uq')
      .on(t.orgId, t.userId)
      .where(sql`${t.userId} is not null`),
    foreignKey({
      name: 'employees_department_fk',
      columns: [t.orgId, t.departmentId],
      foreignColumns: [departments.orgId, departments.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'employees_branch_fk',
      columns: [t.orgId, t.branchId],
      foreignColumns: [branches.orgId, branches.id],
    }).onDelete('restrict'),
    check('employees_status_chk', sql`${t.status} in ('ACTIVE', 'INACTIVE')`),
    check('employees_pay_basis_chk', sql`${t.payBasis} in ('MONTHLY')`),
    check('employees_code_chk', sql`${t.code} ~ '^[A-Z0-9][A-Z0-9_-]{0,19}$'`),
    check('employees_name_chk', sql`length(btrim(${t.fullName})) between 1 and 160`),
    check(
      'employees_dates_chk',
      sql`${t.terminationDate} is null or ${t.terminationDate} >= ${t.hireDate}`,
    ),
  ],
);

/** Typed salary components: fixed or percent of basic; no arbitrary formulas. */
export const salaryComponents = pgTable(
  'salary_components',
  {
    id: id(),
    orgId: orgRef(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    kind: text('kind').notNull(),
    calculation: text('calculation').notNull(),
    status: text('status').notNull().default('ACTIVE'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('salary_components_org_id_uq').on(t.orgId, t.id),
    unique('salary_components_code_uq').on(t.orgId, t.code),
    check(
      'salary_components_kind_chk',
      sql`${t.kind} in ('EARNING', 'DEDUCTION', 'EMPLOYER_CONTRIBUTION')`,
    ),
    check('salary_components_calc_chk', sql`${t.calculation} in ('FIXED', 'PERCENT_OF_BASIC')`),
    check('salary_components_status_chk', sql`${t.status} in ('ACTIVE', 'INACTIVE')`),
    check('salary_components_code_chk', sql`${t.code} ~ '^[A-Z0-9][A-Z0-9_-]{0,19}$'`),
  ],
);

/**
 * Effective-dated compensation version: monthly basic plus component values
 * ([{ componentId, value }], value = amount for FIXED, percent for PERCENT_OF_BASIC).
 */
export const employeeCompensation = pgTable(
  'employee_compensation',
  {
    id: id(),
    orgId: orgRef(),
    employeeId: uuid('employee_id').notNull(),
    effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
    basicSalary: money('basic_salary').notNull(),
    components: jsonb('components')
      .notNull()
      .default(sql`'[]'::jsonb`),
    createdBy: userRef('created_by').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('employee_compensation_date_uq').on(t.orgId, t.employeeId, t.effectiveFrom),
    foreignKey({
      name: 'employee_compensation_employee_fk',
      columns: [t.orgId, t.employeeId],
      foreignColumns: [employees.orgId, employees.id],
    }).onDelete('restrict'),
    check('employee_compensation_basic_chk', sql`${t.basicSalary} >= 0`),
  ],
);

export const leaveTypes = pgTable(
  'leave_types',
  {
    id: id(),
    orgId: orgRef(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    paid: boolean('paid').notNull(),
    annualEntitlementDays: numeric('annual_entitlement_days', { precision: 6, scale: 2 }),
    status: text('status').notNull().default('ACTIVE'),
  },
  (t) => [
    unique('leave_types_org_id_uq').on(t.orgId, t.id),
    unique('leave_types_code_uq').on(t.orgId, t.code),
    check('leave_types_status_chk', sql`${t.status} in ('ACTIVE', 'INACTIVE')`),
  ],
);

export const leaveRequests = pgTable(
  'leave_requests',
  {
    id: id(),
    orgId: orgRef(),
    employeeId: uuid('employee_id').notNull(),
    leaveTypeId: uuid('leave_type_id').notNull(),
    startDate: date('start_date', { mode: 'string' }).notNull(),
    endDate: date('end_date', { mode: 'string' }).notNull(),
    days: numeric('days', { precision: 6, scale: 2 }).notNull(),
    reason: text('reason'),
    status: text('status').notNull().default('PENDING'),
    decidedBy: userRef('decided_by'),
    decidedAt: ts('decided_at'),
    decisionNote: text('decision_note'),
    createdBy: userRef('created_by').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'leave_requests_employee_fk',
      columns: [t.orgId, t.employeeId],
      foreignColumns: [employees.orgId, employees.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'leave_requests_type_fk',
      columns: [t.orgId, t.leaveTypeId],
      foreignColumns: [leaveTypes.orgId, leaveTypes.id],
    }).onDelete('restrict'),
    index('leave_requests_employee_idx').on(t.orgId, t.employeeId, t.startDate),
    check('leave_requests_dates_chk', sql`${t.endDate} >= ${t.startDate} and ${t.days} > 0`),
    check(
      'leave_requests_status_chk',
      sql`${t.status} in ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')`,
    ),
  ],
);

export type EmployeeRow = typeof employees.$inferSelect;
