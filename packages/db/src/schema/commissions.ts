import { sql } from 'drizzle-orm';
import {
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
  uuid,
} from 'drizzle-orm/pg-core';
import { v7 as uuidv7 } from 'uuid';
import { journalEntries } from './accounting.ts';
import { categories, products } from './catalog.ts';
import { employees } from './hr.ts';
import { users } from './identity.ts';
import { branches, organizations } from './organization.ts';
import { payrollRunEmployees } from './payroll.ts';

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
 * Effective-dated commission rule version (spec §10.3). Scope fields are optional; the most
 * specific matching version wins (product > category > employee > branch), then the latest
 * effective date. Identical scope + date is rejected, so ties are impossible. Versions are
 * immutable once created; a newer effective date supersedes, `INACTIVE` retires.
 */
export const commissionRules = pgTable(
  'commission_rules',
  {
    id: id(),
    orgId: orgRef(),
    name: text('name').notNull(),
    employeeId: uuid('employee_id'),
    branchId: uuid('branch_id'),
    categoryId: uuid('category_id'),
    productId: uuid('product_id'),
    basis: text('basis').notNull(),
    rate: numeric('rate', { precision: 9, scale: 4 }),
    fixedPerUnit: money('fixed_per_unit'),
    effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
    status: text('status').notNull().default('ACTIVE'),
    scopeKey: text('scope_key').notNull(),
    createdBy: userRef('created_by').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    unique('commission_rules_org_id_uq').on(t.orgId, t.id),
    unique('commission_rules_scope_uq').on(t.orgId, t.scopeKey, t.effectiveFrom),
    foreignKey({
      name: 'commission_rules_employee_fk',
      columns: [t.orgId, t.employeeId],
      foreignColumns: [employees.orgId, employees.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'commission_rules_branch_fk',
      columns: [t.orgId, t.branchId],
      foreignColumns: [branches.orgId, branches.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'commission_rules_category_fk',
      columns: [t.orgId, t.categoryId],
      foreignColumns: [categories.orgId, categories.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'commission_rules_product_fk',
      columns: [t.orgId, t.productId],
      foreignColumns: [products.orgId, products.id],
    }).onDelete('restrict'),
    check(
      'commission_rules_basis_chk',
      sql`${t.basis} in ('NET_REVENUE', 'GROSS_PROFIT', 'FIXED_PER_UNIT')`,
    ),
    check(
      'commission_rules_value_chk',
      sql`(${t.basis} = 'FIXED_PER_UNIT' and ${t.fixedPerUnit} >= 0 and ${t.rate} is null) or (${t.basis} <> 'FIXED_PER_UNIT' and ${t.rate} >= 0 and ${t.rate} <= 100 and ${t.fixedPerUnit} is null)`,
    ),
    check('commission_rules_status_chk', sql`${t.status} in ('ACTIVE', 'INACTIVE')`),
  ],
);

/**
 * Immutable commission event per sale line (EARNED, positive) or return line (REVERSED,
 * negative, prorated from the original event with the final residual on the last unit).
 */
export const commissionEvents = pgTable(
  'commission_events',
  {
    id: id(),
    orgId: orgRef(),
    employeeId: uuid('employee_id').notNull(),
    ruleId: uuid('rule_id').notNull(),
    kind: text('kind').notNull(),
    sourceType: text('source_type').notNull(),
    sourceId: uuid('source_id').notNull(),
    sourceLineId: uuid('source_line_id').notNull(),
    invoiceLineId: uuid('invoice_line_id').notNull(),
    documentNumber: text('document_number').notNull(),
    businessDate: date('business_date', { mode: 'string' }).notNull(),
    branchId: uuid('branch_id'),
    basis: text('basis').notNull(),
    basisAmount: money('basis_amount').notNull(),
    rate: numeric('rate', { precision: 9, scale: 4 }),
    amount: money('amount').notNull(),
    settledAmount: money('settled_amount').notNull().default('0'),
    journalEntryId: uuid('journal_entry_id').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('commission_events_org_id_uq').on(t.orgId, t.id),
    unique('commission_events_source_uq').on(t.orgId, t.sourceType, t.sourceLineId),
    foreignKey({
      name: 'commission_events_employee_fk',
      columns: [t.orgId, t.employeeId],
      foreignColumns: [employees.orgId, employees.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'commission_events_rule_fk',
      columns: [t.orgId, t.ruleId],
      foreignColumns: [commissionRules.orgId, commissionRules.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'commission_events_journal_fk',
      columns: [t.orgId, t.journalEntryId],
      foreignColumns: [journalEntries.orgId, journalEntries.id],
    }).onDelete('restrict'),
    index('commission_events_employee_idx').on(t.orgId, t.employeeId, t.businessDate),
    index('commission_events_invoice_line_idx').on(t.orgId, t.invoiceLineId),
    check('commission_events_kind_chk', sql`${t.kind} in ('EARNED', 'REVERSED')`),
    check(
      'commission_events_sign_chk',
      sql`(${t.kind} = 'EARNED' and ${t.amount} >= 0) or (${t.kind} = 'REVERSED' and ${t.amount} <= 0)`,
    ),
    check(
      'commission_events_settled_chk',
      sql`${t.settledAmount} = 0 or ${t.settledAmount} = ${t.amount}`,
    ),
  ],
);

/** Settlement of commission events through an approved payroll line (each event once). */
export const commissionSettlements = pgTable(
  'commission_settlements',
  {
    id: id(),
    orgId: uuid('org_id').notNull(),
    eventId: uuid('event_id').notNull(),
    runEmployeeId: uuid('run_employee_id').notNull(),
    amount: money('amount').notNull(),
  },
  (t) => [
    unique('commission_settlements_event_uq').on(t.eventId),
    foreignKey({
      name: 'commission_settlements_event_fk',
      columns: [t.orgId, t.eventId],
      foreignColumns: [commissionEvents.orgId, commissionEvents.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'commission_settlements_run_employee_fk',
      columns: [t.orgId, t.runEmployeeId],
      foreignColumns: [payrollRunEmployees.orgId, payrollRunEmployees.id],
    }).onDelete('restrict'),
  ],
);

export type CommissionRuleRow = typeof commissionRules.$inferSelect;
export type CommissionEventRow = typeof commissionEvents.$inferSelect;
