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
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { v7 as uuidv7 } from 'uuid';
import { users } from './identity.ts';
import { branches, organizations } from './organization.ts';
import { parties } from './parties.ts';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const money = (name: string) => numeric(name, { precision: 20, scale: 6 });
const id = () =>
  uuid('id')
    .primaryKey()
    .default(sql`uuidv7()`)
    .$defaultFn(() => uuidv7());

export const fiscalYears = pgTable(
  'fiscal_years',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    code: text('code').notNull(),
    startDate: date('start_date', { mode: 'string' }).notNull(),
    endDate: date('end_date', { mode: 'string' }).notNull(),
    status: text('status').notNull().default('OPEN'),
    createdAt: ts('created_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    unique('fiscal_years_org_id_uq').on(t.orgId, t.id),
    unique('fiscal_years_org_code_uq').on(t.orgId, t.code),
    check('fiscal_years_dates_chk', sql`${t.endDate} > ${t.startDate}`),
    check('fiscal_years_status_chk', sql`${t.status} in ('OPEN', 'CLOSED')`),
    check('fiscal_years_code_chk', sql`${t.code} ~ '^[A-Z0-9][A-Z0-9_-]{1,15}$'`),
    // No-overlap exclusion constraint is added in the custom integrity migration.
  ],
);

export const fiscalPeriods = pgTable(
  'fiscal_periods',
  {
    id: id(),
    orgId: uuid('org_id').notNull(),
    fiscalYearId: uuid('fiscal_year_id').notNull(),
    periodNo: integer('period_no').notNull(),
    startDate: date('start_date', { mode: 'string' }).notNull(),
    endDate: date('end_date', { mode: 'string' }).notNull(),
    status: text('status').notNull().default('OPEN'),
    statusChangedAt: ts('status_changed_at'),
    statusChangedBy: uuid('status_changed_by').references(() => users.id, { onDelete: 'restrict' }),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    foreignKey({
      name: 'fiscal_periods_year_fk',
      columns: [t.orgId, t.fiscalYearId],
      foreignColumns: [fiscalYears.orgId, fiscalYears.id],
    }).onDelete('restrict'),
    unique('fiscal_periods_org_id_uq').on(t.orgId, t.id),
    unique('fiscal_periods_year_no_uq').on(t.orgId, t.fiscalYearId, t.periodNo),
    check('fiscal_periods_dates_chk', sql`${t.endDate} >= ${t.startDate}`),
    check('fiscal_periods_status_chk', sql`${t.status} in ('OPEN', 'SOFT_CLOSED', 'CLOSED')`),
    check('fiscal_periods_no_chk', sql`${t.periodNo} between 1 and 13`),
  ],
);

export const accounts = pgTable(
  'accounts',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    accountType: text('account_type').notNull(),
    subtype: text('subtype'),
    normalBalance: text('normal_balance').notNull(),
    parentId: uuid('parent_id'),
    isPosting: boolean('is_posting').notNull().default(true),
    isControl: boolean('is_control').notNull().default(false),
    status: text('status').notNull().default('ACTIVE'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    unique('accounts_org_id_uq').on(t.orgId, t.id),
    unique('accounts_org_code_uq').on(t.orgId, t.code),
    foreignKey({
      name: 'accounts_parent_fk',
      columns: [t.orgId, t.parentId],
      foreignColumns: [t.orgId, t.id],
    }).onDelete('restrict'),
    check('accounts_code_chk', sql`${t.code} ~ '^[0-9A-Za-z][0-9A-Za-z.-]{0,19}$'`),
    check('accounts_name_chk', sql`length(btrim(${t.name})) between 1 and 200`),
    check(
      'accounts_type_chk',
      sql`${t.accountType} in ('ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE')`,
    ),
    check('accounts_normal_balance_chk', sql`${t.normalBalance} in ('DEBIT', 'CREDIT')`),
    check('accounts_status_chk', sql`${t.status} in ('ACTIVE', 'INACTIVE')`),
    check('accounts_parent_not_self_chk', sql`${t.parentId} is null or ${t.parentId} <> ${t.id}`),
    check('accounts_control_is_posting_chk', sql`not ${t.isControl} or ${t.isPosting}`),
  ],
);

/** Semantic posting keys (e.g. CASH_ON_HAND) resolved to accounts; snapshotted on posted lines. */
export const accountMappings = pgTable(
  'account_mappings',
  {
    orgId: uuid('org_id').notNull(),
    mappingKey: text('mapping_key').notNull(),
    accountId: uuid('account_id').notNull(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    primaryKey({ name: 'account_mappings_pk', columns: [t.orgId, t.mappingKey] }),
    foreignKey({
      name: 'account_mappings_account_fk',
      columns: [t.orgId, t.accountId],
      foreignColumns: [accounts.orgId, accounts.id],
    }).onDelete('restrict'),
    check('account_mappings_key_chk', sql`${t.mappingKey} ~ '^[A-Z][A-Z0-9_]{2,63}$'`),
  ],
);

/**
 * Journal entries. Balance on posting is enforced by a deferred constraint trigger and
 * immutability of posted entries/lines by BEFORE triggers (custom integrity migration).
 */
export const journalEntries = pgTable(
  'journal_entries',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    entryNumber: text('entry_number'),
    branchId: uuid('branch_id'),
    businessDate: date('business_date', { mode: 'string' }).notNull(),
    status: text('status').notNull().default('DRAFT'),
    kind: text('kind').notNull().default('MANUAL'),
    description: text('description').notNull(),
    currency: text('currency').notNull(),
    sourceType: text('source_type'),
    sourceId: text('source_id'),
    sourceEvent: text('source_event'),
    reversalOfEntryId: uuid('reversal_of_entry_id'),
    reversedByEntryId: uuid('reversed_by_entry_id'),
    fiscalPeriodId: uuid('fiscal_period_id'),
    totalDebit: money('total_debit'),
    totalCredit: money('total_credit'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    postedBy: uuid('posted_by').references(() => users.id, { onDelete: 'restrict' }),
    postedAt: ts('posted_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    unique('journal_entries_org_id_uq').on(t.orgId, t.id),
    uniqueIndex('journal_entries_number_uq')
      .on(t.orgId, t.entryNumber)
      .where(sql`${t.entryNumber} is not null`),
    uniqueIndex('journal_entries_source_uq')
      .on(t.orgId, t.sourceType, t.sourceId, t.sourceEvent)
      .where(sql`${t.sourceType} is not null`),
    uniqueIndex('journal_entries_reversal_of_uq')
      .on(t.orgId, t.reversalOfEntryId)
      .where(sql`${t.reversalOfEntryId} is not null`),
    index('journal_entries_org_date_idx').on(t.orgId, t.businessDate),
    index('journal_entries_org_status_idx').on(t.orgId, t.status),
    foreignKey({
      name: 'journal_entries_branch_fk',
      columns: [t.orgId, t.branchId],
      foreignColumns: [branches.orgId, branches.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'journal_entries_period_fk',
      columns: [t.orgId, t.fiscalPeriodId],
      foreignColumns: [fiscalPeriods.orgId, fiscalPeriods.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'journal_entries_reversal_of_fk',
      columns: [t.orgId, t.reversalOfEntryId],
      foreignColumns: [t.orgId, t.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'journal_entries_reversed_by_fk',
      columns: [t.orgId, t.reversedByEntryId],
      foreignColumns: [t.orgId, t.id],
    }).onDelete('restrict'),
    check('journal_entries_status_chk', sql`${t.status} in ('DRAFT', 'POSTED', 'CANCELLED')`),
    check(
      'journal_entries_kind_chk',
      sql`${t.kind} in ('MANUAL', 'OPENING', 'REVERSAL', 'SYSTEM')`,
    ),
    check('journal_entries_currency_chk', sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check(
      'journal_entries_description_chk',
      sql`length(btrim(${t.description})) between 1 and 500`,
    ),
    check(
      'journal_entries_posted_fields_chk',
      sql`(${t.status} <> 'POSTED') or (${t.entryNumber} is not null and ${t.fiscalPeriodId} is not null and ${t.postedAt} is not null and ${t.postedBy} is not null and ${t.totalDebit} is not null and ${t.totalCredit} is not null)`,
    ),
    check(
      'journal_entries_source_complete_chk',
      sql`(${t.sourceType} is null) = (${t.sourceId} is null) and (${t.sourceType} is null) = (${t.sourceEvent} is null)`,
    ),
  ],
);

export const journalLines = pgTable(
  'journal_lines',
  {
    id: id(),
    orgId: uuid('org_id').notNull(),
    journalEntryId: uuid('journal_entry_id').notNull(),
    lineNo: integer('line_no').notNull(),
    accountId: uuid('account_id').notNull(),
    debit: money('debit').notNull().default('0'),
    credit: money('credit').notNull().default('0'),
    description: text('description'),
    branchId: uuid('branch_id'),
    /** Party dimension for AR/AP control-account lines (spec §11). */
    partyId: uuid('party_id'),
  },
  (t) => [
    foreignKey({
      name: 'journal_lines_party_fk',
      columns: [t.orgId, t.partyId],
      foreignColumns: [parties.orgId, parties.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'journal_lines_entry_fk',
      columns: [t.orgId, t.journalEntryId],
      foreignColumns: [journalEntries.orgId, journalEntries.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'journal_lines_account_fk',
      columns: [t.orgId, t.accountId],
      foreignColumns: [accounts.orgId, accounts.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'journal_lines_branch_fk',
      columns: [t.orgId, t.branchId],
      foreignColumns: [branches.orgId, branches.id],
    }).onDelete('restrict'),
    unique('journal_lines_entry_line_uq').on(t.journalEntryId, t.lineNo),
    index('journal_lines_org_account_idx').on(t.orgId, t.accountId),
    check('journal_lines_line_no_chk', sql`${t.lineNo} >= 1`),
    check(
      'journal_lines_one_side_chk',
      sql`${t.debit} >= 0 and ${t.credit} >= 0 and ((${t.debit} > 0 and ${t.credit} = 0) or (${t.credit} > 0 and ${t.debit} = 0))`,
    ),
  ],
);

/**
 * Subledger obligations (spec §7 open_items): AP and, from Phase 4, AR. The signed original amount
 * is positive for an obligation in the control account's normal direction (AP: we owe the vendor)
 * and negative for a credit (vendor credit note). Allocations arrive with treasury (Phase 5); until
 * then settled_amount stays 0. Financial truth stays in posted journal lines.
 */
export const openItems = pgTable(
  'open_items',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    kind: text('kind').notNull(),
    partyId: uuid('party_id').notNull(),
    branchId: uuid('branch_id'),
    sourceType: text('source_type').notNull(),
    sourceId: uuid('source_id').notNull(),
    documentNumber: text('document_number').notNull(),
    reference: text('reference'),
    journalEntryId: uuid('journal_entry_id').notNull(),
    documentDate: date('document_date', { mode: 'string' }).notNull(),
    dueDate: date('due_date', { mode: 'string' }).notNull(),
    originalAmount: money('original_amount').notNull(),
    settledAmount: money('settled_amount').notNull().default('0'),
    status: text('status').notNull().default('OPEN'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    unique('open_items_org_id_uq').on(t.orgId, t.id),
    unique('open_items_source_uq').on(t.orgId, t.sourceType, t.sourceId),
    index('open_items_party_idx').on(t.orgId, t.kind, t.partyId, t.status),
    index('open_items_due_idx').on(t.orgId, t.kind, t.status, t.dueDate),
    foreignKey({
      name: 'open_items_party_fk',
      columns: [t.orgId, t.partyId],
      foreignColumns: [parties.orgId, parties.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'open_items_journal_fk',
      columns: [t.orgId, t.journalEntryId],
      foreignColumns: [journalEntries.orgId, journalEntries.id],
    }).onDelete('restrict'),
    check('open_items_kind_chk', sql`${t.kind} in ('AR', 'AP')`),
    check('open_items_status_chk', sql`${t.status} in ('OPEN', 'CLOSED')`),
    check('open_items_amount_chk', sql`${t.originalAmount} <> 0`),
    check('open_items_settled_chk', sql`abs(${t.settledAmount}) <= abs(${t.originalAmount})`),
    check('open_items_due_chk', sql`${t.dueDate} >= ${t.documentDate}`),
  ],
);

export type OpenItemRow = typeof openItems.$inferSelect;
export type AccountRow = typeof accounts.$inferSelect;
export type JournalEntryRow = typeof journalEntries.$inferSelect;
export type JournalLineRow = typeof journalLines.$inferSelect;
export type FiscalPeriodRow = typeof fiscalPeriods.$inferSelect;
export type FiscalYearRow = typeof fiscalYears.$inferSelect;
