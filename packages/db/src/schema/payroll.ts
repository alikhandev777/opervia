import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { v7 as uuidv7 } from 'uuid';
import { journalEntries } from './accounting.ts';
import { employees } from './hr.ts';
import { users } from './identity.ts';
import { branches, organizations } from './organization.ts';
import { financialAccounts } from './treasury.ts';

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

/**
 * Employee advance (spec §12.2): Dr employee advances / Cr financial account. Recovered through
 * approved payroll installments; `recovered_amount` is maintained by payroll posting only.
 */
export const employeeAdvances = pgTable(
  'employee_advances',
  {
    id: id(),
    orgId: orgRef(),
    documentNumber: text('document_number').notNull(),
    employeeId: uuid('employee_id').notNull(),
    financialAccountId: uuid('financial_account_id').notNull(),
    businessDate: date('business_date', { mode: 'string' }).notNull(),
    amount: money('amount').notNull(),
    installmentAmount: money('installment_amount').notNull(),
    recoveredAmount: money('recovered_amount').notNull().default('0'),
    reason: text('reason').notNull(),
    journalEntryId: uuid('journal_entry_id').notNull(),
    createdBy: userRef('created_by').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('employee_advances_org_id_uq').on(t.orgId, t.id),
    unique('employee_advances_number_uq').on(t.orgId, t.documentNumber),
    foreignKey({
      name: 'employee_advances_employee_fk',
      columns: [t.orgId, t.employeeId],
      foreignColumns: [employees.orgId, employees.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'employee_advances_account_fk',
      columns: [t.orgId, t.financialAccountId],
      foreignColumns: [financialAccounts.orgId, financialAccounts.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'employee_advances_journal_fk',
      columns: [t.orgId, t.journalEntryId],
      foreignColumns: [journalEntries.orgId, journalEntries.id],
    }).onDelete('restrict'),
    index('employee_advances_employee_idx').on(t.orgId, t.employeeId),
    check(
      'employee_advances_amount_chk',
      sql`${t.amount} > 0 and ${t.installmentAmount} > 0 and ${t.recoveredAmount} >= 0 and ${t.recoveredAmount} <= ${t.amount}`,
    ),
  ],
);

/** Payroll run (spec §13): DRAFT -> APPROVED (posted) or CANCELLED. Payment is tracked per line. */
export const payrollRuns = pgTable(
  'payroll_runs',
  {
    id: id(),
    orgId: orgRef(),
    documentNumber: text('document_number').notNull(),
    kind: text('kind').notNull(),
    periodStart: date('period_start', { mode: 'string' }).notNull(),
    periodEnd: date('period_end', { mode: 'string' }).notNull(),
    branchId: uuid('branch_id'),
    status: text('status').notNull().default('DRAFT'),
    notes: text('notes'),
    journalEntryId: uuid('journal_entry_id'),
    preparedBy: userRef('prepared_by').notNull(),
    approvedBy: userRef('approved_by'),
    approvedAt: ts('approved_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    unique('payroll_runs_org_id_uq').on(t.orgId, t.id),
    unique('payroll_runs_number_uq').on(t.orgId, t.documentNumber),
    foreignKey({
      name: 'payroll_runs_branch_fk',
      columns: [t.orgId, t.branchId],
      foreignColumns: [branches.orgId, branches.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'payroll_runs_journal_fk',
      columns: [t.orgId, t.journalEntryId],
      foreignColumns: [journalEntries.orgId, journalEntries.id],
    }).onDelete('restrict'),
    index('payroll_runs_period_idx').on(t.orgId, t.periodStart),
    check('payroll_runs_kind_chk', sql`${t.kind} in ('REGULAR', 'SUPPLEMENTAL')`),
    check('payroll_runs_status_chk', sql`${t.status} in ('DRAFT', 'APPROVED', 'CANCELLED')`),
    check('payroll_runs_period_chk', sql`${t.periodEnd} >= ${t.periodStart}`),
    check(
      'payroll_runs_approved_chk',
      sql`${t.status} <> 'APPROVED' or (${t.journalEntryId} is not null and ${t.approvedBy} is not null)`,
    ),
  ],
);

/**
 * One employee in a run with calculated snapshot totals. The partial unique index prevents a
 * second active REGULAR run for the same employee and period (spec §13 duplicate prevention).
 */
export const payrollRunEmployees = pgTable(
  'payroll_run_employees',
  {
    id: id(),
    orgId: uuid('org_id').notNull(),
    runId: uuid('run_id').notNull(),
    employeeId: uuid('employee_id').notNull(),
    runKind: text('run_kind').notNull(),
    periodStart: date('period_start', { mode: 'string' }).notNull(),
    periodEnd: date('period_end', { mode: 'string' }).notNull(),
    active: boolean('active').notNull().default(true),
    payableDays: numeric('payable_days', { precision: 6, scale: 2 }).notNull(),
    periodDays: integer('period_days').notNull(),
    gross: money('gross').notNull(),
    deductions: money('deductions').notNull(),
    employerCost: money('employer_cost').notNull(),
    commission: money('commission').notNull(),
    advanceRecovery: money('advance_recovery').notNull(),
    net: money('net').notNull(),
    paidAmount: money('paid_amount').notNull().default('0'),
    exception: text('exception'),
  },
  (t) => [
    unique('payroll_run_employees_org_id_uq').on(t.orgId, t.id),
    unique('payroll_run_employees_run_uq').on(t.runId, t.employeeId),
    uniqueIndex('payroll_run_employees_regular_uq')
      .on(t.orgId, t.employeeId, t.periodStart, t.periodEnd)
      .where(sql`${t.runKind} = 'REGULAR' and ${t.active}`),
    foreignKey({
      name: 'payroll_run_employees_run_fk',
      columns: [t.orgId, t.runId],
      foreignColumns: [payrollRuns.orgId, payrollRuns.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'payroll_run_employees_employee_fk',
      columns: [t.orgId, t.employeeId],
      foreignColumns: [employees.orgId, employees.id],
    }).onDelete('restrict'),
    check(
      'payroll_run_employees_amounts_chk',
      sql`${t.paidAmount} >= 0 and ${t.paidAmount} <= greatest(${t.net}, 0) and ${t.commission} >= 0 and ${t.advanceRecovery} >= 0`,
    ),
  ],
);

/** Calculated or manually adjusted line of a run employee (signed by kind, amounts positive). */
export const payrollLineItems = pgTable(
  'payroll_line_items',
  {
    id: id(),
    orgId: uuid('org_id').notNull(),
    runEmployeeId: uuid('run_employee_id').notNull(),
    kind: text('kind').notNull(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    amount: money('amount').notNull(),
    source: text('source').notNull(),
    reason: text('reason'),
    createdBy: userRef('created_by'),
  },
  (t) => [
    foreignKey({
      name: 'payroll_line_items_run_employee_fk',
      columns: [t.orgId, t.runEmployeeId],
      foreignColumns: [payrollRunEmployees.orgId, payrollRunEmployees.id],
    }).onDelete('cascade'),
    index('payroll_line_items_run_employee_idx').on(t.orgId, t.runEmployeeId),
    check(
      'payroll_line_items_kind_chk',
      sql`${t.kind} in ('EARNING', 'DEDUCTION', 'EMPLOYER_CONTRIBUTION', 'COMMISSION', 'ADVANCE_RECOVERY')`,
    ),
    check('payroll_line_items_source_chk', sql`${t.source} in ('CALCULATED', 'ADJUSTMENT')`),
    check('payroll_line_items_amount_chk', sql`${t.amount} >= 0`),
  ],
);

/** Salary payout of an approved run (Dr salary payable / Cr financial account). */
export const payrollPayments = pgTable(
  'payroll_payments',
  {
    id: id(),
    orgId: orgRef(),
    documentNumber: text('document_number').notNull(),
    runId: uuid('run_id').notNull(),
    financialAccountId: uuid('financial_account_id').notNull(),
    businessDate: date('business_date', { mode: 'string' }).notNull(),
    amount: money('amount').notNull(),
    reference: text('reference'),
    journalEntryId: uuid('journal_entry_id').notNull(),
    createdBy: userRef('created_by').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('payroll_payments_org_id_uq').on(t.orgId, t.id),
    unique('payroll_payments_number_uq').on(t.orgId, t.documentNumber),
    foreignKey({
      name: 'payroll_payments_run_fk',
      columns: [t.orgId, t.runId],
      foreignColumns: [payrollRuns.orgId, payrollRuns.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'payroll_payments_account_fk',
      columns: [t.orgId, t.financialAccountId],
      foreignColumns: [financialAccounts.orgId, financialAccounts.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'payroll_payments_journal_fk',
      columns: [t.orgId, t.journalEntryId],
      foreignColumns: [journalEntries.orgId, journalEntries.id],
    }).onDelete('restrict'),
    check('payroll_payments_amount_chk', sql`${t.amount} > 0`),
  ],
);

export const payrollPaymentAllocations = pgTable(
  'payroll_payment_allocations',
  {
    id: id(),
    orgId: uuid('org_id').notNull(),
    paymentId: uuid('payment_id').notNull(),
    runEmployeeId: uuid('run_employee_id').notNull(),
    amount: money('amount').notNull(),
  },
  (t) => [
    unique('payroll_payment_allocations_uq').on(t.paymentId, t.runEmployeeId),
    foreignKey({
      name: 'payroll_payment_allocations_payment_fk',
      columns: [t.orgId, t.paymentId],
      foreignColumns: [payrollPayments.orgId, payrollPayments.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'payroll_payment_allocations_run_employee_fk',
      columns: [t.orgId, t.runEmployeeId],
      foreignColumns: [payrollRunEmployees.orgId, payrollRunEmployees.id],
    }).onDelete('restrict'),
    check('payroll_payment_allocations_amount_chk', sql`${t.amount} > 0`),
  ],
);

/** Advance installment recovered by an approved run (consumed once). */
export const advanceRecoveries = pgTable(
  'advance_recoveries',
  {
    id: id(),
    orgId: uuid('org_id').notNull(),
    advanceId: uuid('advance_id').notNull(),
    runEmployeeId: uuid('run_employee_id').notNull(),
    amount: money('amount').notNull(),
  },
  (t) => [
    unique('advance_recoveries_uq').on(t.advanceId, t.runEmployeeId),
    foreignKey({
      name: 'advance_recoveries_advance_fk',
      columns: [t.orgId, t.advanceId],
      foreignColumns: [employeeAdvances.orgId, employeeAdvances.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'advance_recoveries_run_employee_fk',
      columns: [t.orgId, t.runEmployeeId],
      foreignColumns: [payrollRunEmployees.orgId, payrollRunEmployees.id],
    }).onDelete('restrict'),
    check('advance_recoveries_amount_chk', sql`${t.amount} > 0`),
  ],
);

export type PayrollRunRow = typeof payrollRuns.$inferSelect;
export type PayrollRunEmployeeRow = typeof payrollRunEmployees.$inferSelect;
