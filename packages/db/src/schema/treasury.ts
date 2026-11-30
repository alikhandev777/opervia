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
import { accounts, journalEntries, journalLines, openItems } from './accounting.ts';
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
const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => organizations.id, { onDelete: 'restrict' });
const userRef = (name: string) => uuid(name).references(() => users.id, { onDelete: 'restrict' });

export const FINANCIAL_ACCOUNT_KINDS = [
  'CASH',
  'BANK',
  'WALLET',
  'CARD_CLEARING',
  'WALLET_CLEARING',
] as const;

/**
 * Financial account (spec §12.4): a drawer/safe, bank account, owned wallet or merchant clearing
 * account, each linked to exactly one GL posting account. Its balance is always the GL balance of
 * that account; there is no stored mutable balance.
 */
export const financialAccounts = pgTable(
  'financial_accounts',
  {
    id: id(),
    orgId: orgRef(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    kind: text('kind').notNull(),
    glAccountId: uuid('gl_account_id').notNull(),
    branchId: uuid('branch_id'),
    bankName: text('bank_name'),
    accountNumberLast4: text('account_number_last4'),
    allowNegative: boolean('allow_negative').notNull().default(false),
    status: text('status').notNull().default('ACTIVE'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    unique('financial_accounts_org_id_uq').on(t.orgId, t.id),
    unique('financial_accounts_code_uq').on(t.orgId, t.code),
    unique('financial_accounts_gl_uq').on(t.orgId, t.glAccountId),
    foreignKey({
      name: 'financial_accounts_gl_fk',
      columns: [t.orgId, t.glAccountId],
      foreignColumns: [accounts.orgId, accounts.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'financial_accounts_branch_fk',
      columns: [t.orgId, t.branchId],
      foreignColumns: [branches.orgId, branches.id],
    }).onDelete('restrict'),
    check(
      'financial_accounts_kind_chk',
      sql`${t.kind} in ('CASH', 'BANK', 'WALLET', 'CARD_CLEARING', 'WALLET_CLEARING')`,
    ),
    check('financial_accounts_status_chk', sql`${t.status} in ('ACTIVE', 'INACTIVE')`),
    check('financial_accounts_code_chk', sql`${t.code} ~ '^[A-Z0-9][A-Z0-9_-]{1,19}$'`),
    check('financial_accounts_name_chk', sql`length(btrim(${t.name})) between 1 and 120`),
    check(
      'financial_accounts_last4_chk',
      sql`${t.accountNumberLast4} is null or ${t.accountNumberLast4} ~ '^[0-9A-Za-z]{1,4}$'`,
    ),
  ],
);

/**
 * Customer receipt/refund or vendor payment/refund (spec §11–12). Money moves through one financial
 * account; the party side goes through the AR/AP control account with the party dimension.
 * Allocations settle open items; an unallocated receipt/payment becomes an advance open item.
 */
export const payments = pgTable(
  'payments',
  {
    id: id(),
    orgId: orgRef(),
    documentNumber: text('document_number').notNull(),
    direction: text('direction').notNull(),
    partyId: uuid('party_id').notNull(),
    financialAccountId: uuid('financial_account_id').notNull(),
    branchId: uuid('branch_id'),
    businessDate: date('business_date', { mode: 'string' }).notNull(),
    amount: money('amount').notNull(),
    allocatedAmount: money('allocated_amount').notNull(),
    reference: text('reference'),
    notes: text('notes'),
    journalEntryId: uuid('journal_entry_id').notNull(),
    createdBy: userRef('created_by').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('payments_org_id_uq').on(t.orgId, t.id),
    unique('payments_number_uq').on(t.orgId, t.documentNumber),
    foreignKey({
      name: 'payments_party_fk',
      columns: [t.orgId, t.partyId],
      foreignColumns: [parties.orgId, parties.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'payments_financial_account_fk',
      columns: [t.orgId, t.financialAccountId],
      foreignColumns: [financialAccounts.orgId, financialAccounts.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'payments_journal_fk',
      columns: [t.orgId, t.journalEntryId],
      foreignColumns: [journalEntries.orgId, journalEntries.id],
    }).onDelete('restrict'),
    index('payments_party_idx').on(t.orgId, t.partyId, t.businessDate),
    index('payments_account_idx').on(t.orgId, t.financialAccountId, t.businessDate),
    uniqueIndex('payments_reference_uq')
      .on(t.orgId, t.financialAccountId, t.direction, t.reference)
      .where(sql`${t.reference} is not null`),
    check(
      'payments_direction_chk',
      sql`${t.direction} in ('CUSTOMER_RECEIPT', 'CUSTOMER_REFUND', 'VENDOR_PAYMENT', 'VENDOR_REFUND')`,
    ),
    check(
      'payments_amount_chk',
      sql`${t.amount} > 0 and ${t.allocatedAmount} >= 0 and ${t.allocatedAmount} <= ${t.amount}`,
    ),
  ],
);

/** Settlement of one open item by a payment (positive amount, in the item's direction). */
export const paymentAllocations = pgTable(
  'payment_allocations',
  {
    id: id(),
    orgId: uuid('org_id').notNull(),
    paymentId: uuid('payment_id').notNull(),
    openItemId: uuid('open_item_id').notNull(),
    amount: money('amount').notNull(),
  },
  (t) => [
    unique('payment_allocations_item_uq').on(t.paymentId, t.openItemId),
    foreignKey({
      name: 'payment_allocations_payment_fk',
      columns: [t.orgId, t.paymentId],
      foreignColumns: [payments.orgId, payments.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'payment_allocations_item_fk',
      columns: [t.orgId, t.openItemId],
      foreignColumns: [openItems.orgId, openItems.id],
    }).onDelete('restrict'),
    index('payment_allocations_item_idx').on(t.orgId, t.openItemId),
    check('payment_allocations_amount_chk', sql`${t.amount} > 0`),
  ],
);

/**
 * Applies a party's credit item (customer credit / vendor debit) against an outstanding item of the
 * same party and control account. No GL entry: both sides sit on the same control account and party.
 */
export const creditAllocations = pgTable(
  'credit_allocations',
  {
    id: id(),
    orgId: orgRef(),
    kind: text('kind').notNull(),
    partyId: uuid('party_id').notNull(),
    debitItemId: uuid('debit_item_id').notNull(),
    creditItemId: uuid('credit_item_id').notNull(),
    amount: money('amount').notNull(),
    businessDate: date('business_date', { mode: 'string' }).notNull(),
    createdBy: userRef('created_by').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'credit_allocations_debit_fk',
      columns: [t.orgId, t.debitItemId],
      foreignColumns: [openItems.orgId, openItems.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'credit_allocations_credit_fk',
      columns: [t.orgId, t.creditItemId],
      foreignColumns: [openItems.orgId, openItems.id],
    }).onDelete('restrict'),
    index('credit_allocations_party_idx').on(t.orgId, t.kind, t.partyId),
    check('credit_allocations_kind_chk', sql`${t.kind} in ('AR', 'AP')`),
    check('credit_allocations_amount_chk', sql`${t.amount} > 0`),
    check('credit_allocations_items_chk', sql`${t.debitItemId} <> ${t.creditItemId}`),
  ],
);

/**
 * Internal movement between financial accounts: cash deposit, bank withdrawal, float transfer or
 * merchant settlement (card/wallet clearing -> bank with a fee). Never revenue.
 * Dr destination (amount - fee), Dr BANK_CHARGES fee / Cr source amount.
 */
export const fundTransfers = pgTable(
  'fund_transfers',
  {
    id: id(),
    orgId: orgRef(),
    documentNumber: text('document_number').notNull(),
    kind: text('kind').notNull(),
    fromAccountId: uuid('from_account_id').notNull(),
    toAccountId: uuid('to_account_id').notNull(),
    businessDate: date('business_date', { mode: 'string' }).notNull(),
    amount: money('amount').notNull(),
    fee: money('fee').notNull().default('0'),
    reference: text('reference'),
    notes: text('notes'),
    journalEntryId: uuid('journal_entry_id').notNull(),
    createdBy: userRef('created_by').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('fund_transfers_org_id_uq').on(t.orgId, t.id),
    unique('fund_transfers_number_uq').on(t.orgId, t.documentNumber),
    foreignKey({
      name: 'fund_transfers_from_fk',
      columns: [t.orgId, t.fromAccountId],
      foreignColumns: [financialAccounts.orgId, financialAccounts.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'fund_transfers_to_fk',
      columns: [t.orgId, t.toAccountId],
      foreignColumns: [financialAccounts.orgId, financialAccounts.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'fund_transfers_journal_fk',
      columns: [t.orgId, t.journalEntryId],
      foreignColumns: [journalEntries.orgId, journalEntries.id],
    }).onDelete('restrict'),
    index('fund_transfers_date_idx').on(t.orgId, t.businessDate),
    check('fund_transfers_kind_chk', sql`${t.kind} in ('TRANSFER', 'SETTLEMENT')`),
    check('fund_transfers_accounts_chk', sql`${t.fromAccountId} <> ${t.toAccountId}`),
    check(
      'fund_transfers_amount_chk',
      sql`${t.amount} > 0 and ${t.fee} >= 0 and ${t.fee} < ${t.amount}`,
    ),
  ],
);

/** Bank reconciliation close: statement balance agreed to GL with explained items (spec §12.4). */
export const bankReconciliations = pgTable(
  'bank_reconciliations',
  {
    id: id(),
    orgId: orgRef(),
    financialAccountId: uuid('financial_account_id').notNull(),
    statementDate: date('statement_date', { mode: 'string' }).notNull(),
    statementBalance: money('statement_balance').notNull(),
    glBalance: money('gl_balance').notNull(),
    unclearedNet: money('uncleared_net').notNull(),
    notes: text('notes'),
    closedBy: userRef('closed_by').notNull(),
    closedAt: ts('closed_at').notNull().defaultNow(),
  },
  (t) => [
    unique('bank_reconciliations_org_id_uq').on(t.orgId, t.id),
    unique('bank_reconciliations_date_uq').on(t.orgId, t.financialAccountId, t.statementDate),
    foreignKey({
      name: 'bank_reconciliations_account_fk',
      columns: [t.orgId, t.financialAccountId],
      foreignColumns: [financialAccounts.orgId, financialAccounts.id],
    }).onDelete('restrict'),
    check(
      'bank_reconciliations_balanced_chk',
      sql`${t.glBalance} = ${t.statementBalance} + ${t.unclearedNet}`,
    ),
  ],
);

/**
 * Imported bank statement line. `fingerprint` deduplicates re-imports. A line clears exactly one
 * posted journal line of the account's GL account (one-to-one matching).
 */
export const bankStatementLines = pgTable(
  'bank_statement_lines',
  {
    id: id(),
    orgId: orgRef(),
    financialAccountId: uuid('financial_account_id').notNull(),
    statementDate: date('statement_date', { mode: 'string' }).notNull(),
    amount: money('amount').notNull(),
    reference: text('reference'),
    description: text('description'),
    fingerprint: text('fingerprint').notNull(),
    journalLineId: uuid('journal_line_id'),
    reconciliationId: uuid('reconciliation_id'),
    importedBy: userRef('imported_by').notNull(),
    importedAt: ts('imported_at').notNull().defaultNow(),
  },
  (t) => [
    unique('bank_statement_lines_org_id_uq').on(t.orgId, t.id),
    unique('bank_statement_lines_fingerprint_uq').on(t.orgId, t.financialAccountId, t.fingerprint),
    uniqueIndex('bank_statement_lines_journal_uq')
      .on(t.orgId, t.journalLineId)
      .where(sql`${t.journalLineId} is not null`),
    foreignKey({
      name: 'bank_statement_lines_account_fk',
      columns: [t.orgId, t.financialAccountId],
      foreignColumns: [financialAccounts.orgId, financialAccounts.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'bank_statement_lines_journal_line_fk',
      columns: [t.journalLineId],
      foreignColumns: [journalLines.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'bank_statement_lines_reconciliation_fk',
      columns: [t.orgId, t.reconciliationId],
      foreignColumns: [bankReconciliations.orgId, bankReconciliations.id],
    }).onDelete('restrict'),
    index('bank_statement_lines_account_idx').on(t.orgId, t.financialAccountId, t.statementDate),
    check('bank_statement_lines_amount_chk', sql`${t.amount} <> 0`),
    check(
      'bank_statement_lines_reconciled_chk',
      sql`${t.reconciliationId} is null or ${t.journalLineId} is not null`,
    ),
  ],
);

export type FinancialAccountRow = typeof financialAccounts.$inferSelect;
export type PaymentRow = typeof payments.$inferSelect;
export type FundTransferRow = typeof fundTransfers.$inferSelect;
export type BankStatementLineRow = typeof bankStatementLines.$inferSelect;
