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
import { accounts, journalEntries } from './accounting.ts';
import { catalogDiscounts, productVariants, units } from './catalog.ts';
import { users } from './identity.ts';
import { branches, organizations, registers, warehouses } from './organization.ts';
import { parties } from './parties.ts';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const num = (name: string) => numeric(name, { precision: 20, scale: 6 });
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

export const TENDER_METHODS = ['CASH', 'CARD', 'BANK', 'WALLET'] as const;

/**
 * Register shift (spec §10.1): one OPEN shift per register (partial unique index). Expected cash
 * = opening float + cash applied to sales - cash refunds + pay-ins - pay-outs; the close posts any
 * variance to CASH_SHORTAGE / CASH_OVERAGE.
 */
export const posShifts = pgTable(
  'pos_shifts',
  {
    id: id(),
    orgId: orgRef(),
    branchId: uuid('branch_id').notNull(),
    registerId: uuid('register_id').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    cashierUserId: userRef('cashier_user_id').notNull(),
    status: text('status').notNull().default('OPEN'),
    businessDate: date('business_date', { mode: 'string' }).notNull(),
    openingFloat: num('opening_float').notNull(),
    openedAt: ts('opened_at').notNull().defaultNow(),
    closedAt: ts('closed_at'),
    closedBy: userRef('closed_by'),
    countedCash: num('counted_cash'),
    expectedCash: num('expected_cash'),
    variance: num('variance'),
    notes: text('notes'),
    closingJournalEntryId: uuid('closing_journal_entry_id'),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    unique('pos_shifts_org_id_uq').on(t.orgId, t.id),
    uniqueIndex('pos_shifts_one_open_uq')
      .on(t.orgId, t.registerId)
      .where(sql`${t.status} = 'OPEN'`),
    foreignKey({
      name: 'pos_shifts_register_fk',
      columns: [t.orgId, t.registerId],
      foreignColumns: [registers.orgId, registers.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'pos_shifts_branch_fk',
      columns: [t.orgId, t.branchId],
      foreignColumns: [branches.orgId, branches.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'pos_shifts_warehouse_fk',
      columns: [t.orgId, t.warehouseId],
      foreignColumns: [warehouses.orgId, warehouses.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'pos_shifts_journal_fk',
      columns: [t.orgId, t.closingJournalEntryId],
      foreignColumns: [journalEntries.orgId, journalEntries.id],
    }).onDelete('restrict'),
    index('pos_shifts_register_idx').on(t.orgId, t.registerId, t.openedAt),
    check('pos_shifts_status_chk', sql`${t.status} in ('OPEN', 'CLOSED')`),
    check(
      'pos_shifts_float_chk',
      sql`${t.openingFloat} >= 0 and (${t.countedCash} is null or ${t.countedCash} >= 0)`,
    ),
    check(
      'pos_shifts_closed_chk',
      sql`${t.status} = 'OPEN' or (${t.closedAt} is not null and ${t.countedCash} is not null and ${t.expectedCash} is not null)`,
    ),
  ],
);

/** Cash in/out of the drawer with a reason and an explicit counter account (never a sale). */
export const cashDrawerEvents = pgTable(
  'cash_drawer_events',
  {
    id: id(),
    orgId: orgRef(),
    shiftId: uuid('shift_id').notNull(),
    eventType: text('event_type').notNull(),
    amount: num('amount').notNull(),
    reason: text('reason').notNull(),
    accountId: uuid('account_id').notNull(),
    journalEntryId: uuid('journal_entry_id'),
    createdBy: userRef('created_by').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'cash_drawer_events_shift_fk',
      columns: [t.orgId, t.shiftId],
      foreignColumns: [posShifts.orgId, posShifts.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'cash_drawer_events_account_fk',
      columns: [t.orgId, t.accountId],
      foreignColumns: [accounts.orgId, accounts.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'cash_drawer_events_journal_fk',
      columns: [t.orgId, t.journalEntryId],
      foreignColumns: [journalEntries.orgId, journalEntries.id],
    }).onDelete('restrict'),
    index('cash_drawer_events_shift_idx').on(t.orgId, t.shiftId),
    check('cash_drawer_events_type_chk', sql`${t.eventType} in ('PAY_IN', 'PAY_OUT')`),
    check('cash_drawer_events_amount_chk', sql`${t.amount} > 0`),
    check('cash_drawer_events_reason_chk', sql`length(btrim(${t.reason})) between 3 and 300`),
  ],
);

/** Held POS carts: drafts only, no stock reservation and no revenue (spec §10.1). */
export const posHeldCarts = pgTable(
  'pos_held_carts',
  {
    id: id(),
    orgId: orgRef(),
    registerId: uuid('register_id'),
    warehouseId: uuid('warehouse_id'),
    label: text('label').notNull(),
    cart: jsonb('cart').notNull(),
    createdBy: userRef('created_by').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('pos_held_carts_org_id_uq').on(t.orgId, t.id),
    foreignKey({
      name: 'pos_held_carts_register_fk',
      columns: [t.orgId, t.registerId],
      foreignColumns: [registers.orgId, registers.id],
    }).onDelete('restrict'),
    index('pos_held_carts_register_idx').on(t.orgId, t.registerId),
    foreignKey({
      name: 'pos_held_carts_warehouse_fk',
      columns: [t.orgId, t.warehouseId],
      foreignColumns: [warehouses.orgId, warehouses.id],
    }).onDelete('restrict'),
    index('pos_held_carts_warehouse_idx').on(t.orgId, t.warehouseId),
    check(
      'pos_held_carts_location_chk',
      sql`(${t.registerId} is null) <> (${t.warehouseId} is null)`,
    ),
    check('pos_held_carts_label_chk', sql`length(btrim(${t.label})) between 1 and 100`),
  ],
);

/**
 * Posted sales invoice: the canonical sale record for POS and back office (spec §15). Totals,
 * tax, COGS and tender snapshots never change after posting; returns are separate documents.
 */
export const salesInvoices = pgTable(
  'sales_invoices',
  {
    id: id(),
    orgId: orgRef(),
    documentNumber: text('document_number').notNull(),
    channel: text('channel').notNull(),
    branchId: uuid('branch_id').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    registerId: uuid('register_id'),
    shiftId: uuid('shift_id'),
    customerId: uuid('customer_id').notNull(),
    salespersonUserId: userRef('salesperson_user_id'),
    businessDate: date('business_date', { mode: 'string' }).notNull(),
    status: text('status').notNull().default('POSTED'),
    currency: text('currency').notNull(),
    lineAmountTotal: num('line_amount_total').notNull(),
    discountTotal: num('discount_total').notNull(),
    netTotal: num('net_total').notNull(),
    taxTotal: num('tax_total').notNull(),
    grossTotal: num('gross_total').notNull(),
    cogsTotal: num('cogs_total').notNull(),
    paidTotal: num('paid_total').notNull(),
    creditAmount: num('credit_amount').notNull(),
    changeGiven: num('change_given').notNull().default('0'),
    orderDiscount: num('order_discount').notNull().default('0'),
    notes: text('notes'),
    /** Exchange: the linked return this sale replaces (FK added in SQL migration 0012). */
    exchangeReturnId: uuid('exchange_return_id'),
    /** Immutable legal/receipt header captured at posting (organization, branch, customer). */
    headerSnapshot: jsonb('header_snapshot'),
    journalEntryId: uuid('journal_entry_id').notNull(),
    createdBy: userRef('created_by').notNull(),
    postedAt: ts('posted_at').notNull().defaultNow(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('sales_invoices_org_id_uq').on(t.orgId, t.id),
    unique('sales_invoices_number_uq').on(t.orgId, t.documentNumber),
    foreignKey({
      name: 'sales_invoices_branch_fk',
      columns: [t.orgId, t.branchId],
      foreignColumns: [branches.orgId, branches.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'sales_invoices_warehouse_fk',
      columns: [t.orgId, t.warehouseId],
      foreignColumns: [warehouses.orgId, warehouses.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'sales_invoices_register_fk',
      columns: [t.orgId, t.registerId],
      foreignColumns: [registers.orgId, registers.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'sales_invoices_shift_fk',
      columns: [t.orgId, t.shiftId],
      foreignColumns: [posShifts.orgId, posShifts.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'sales_invoices_customer_fk',
      columns: [t.orgId, t.customerId],
      foreignColumns: [parties.orgId, parties.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'sales_invoices_journal_fk',
      columns: [t.orgId, t.journalEntryId],
      foreignColumns: [journalEntries.orgId, journalEntries.id],
    }).onDelete('restrict'),
    index('sales_invoices_date_idx').on(t.orgId, t.businessDate),
    index('sales_invoices_customer_idx').on(t.orgId, t.customerId, t.businessDate),
    index('sales_invoices_shift_idx').on(t.orgId, t.shiftId),
    index('sales_invoices_salesperson_idx').on(t.orgId, t.salespersonUserId, t.businessDate),
    uniqueIndex('sales_invoices_exchange_uq')
      .on(t.orgId, t.exchangeReturnId)
      .where(sql`${t.exchangeReturnId} is not null`),
    check('sales_invoices_channel_chk', sql`${t.channel} in ('POS', 'BACK_OFFICE')`),
    check('sales_invoices_status_chk', sql`${t.status} in ('POSTED')`),
    check(
      'sales_invoices_pos_chk',
      sql`${t.channel} <> 'POS' or ((${t.shiftId} is null) = (${t.registerId} is null))`,
    ),
    check(
      'sales_invoices_amounts_chk',
      sql`${t.grossTotal} >= 0 and ${t.paidTotal} >= 0 and ${t.creditAmount} >= 0 and ${t.changeGiven} >= 0 and ${t.paidTotal} + ${t.creditAmount} = ${t.grossTotal}`,
    ),
  ],
);

export const salesInvoiceLines = pgTable(
  'sales_invoice_lines',
  {
    id: id(),
    orgId: uuid('org_id').notNull(),
    invoiceId: uuid('invoice_id').notNull(),
    lineNo: integer('line_no').notNull(),
    variantId: uuid('variant_id').notNull(),
    sku: text('sku').notNull(),
    description: text('description').notNull(),
    productType: text('product_type').notNull(),
    unitId: uuid('unit_id').notNull(),
    unitFactor: num('unit_factor').notNull(),
    quantity: num('quantity').notNull(),
    baseQuantity: num('base_quantity').notNull(),
    unitPrice: num('unit_price').notNull(),
    listPrice: num('list_price'),
    catalogDiscountId: uuid('catalog_discount_id'),
    catalogDiscountName: text('catalog_discount_name'),
    discount: num('discount').notNull().default('0'),
    orderDiscountShare: num('order_discount_share').notNull().default('0'),
    net: num('net').notNull(),
    tax: num('tax').notNull(),
    gross: num('gross').notNull(),
    cogs: num('cogs').notNull().default('0'),
    taxSnapshot: jsonb('tax_snapshot').notNull(),
    /** [{ lotId, quantity (base), value, returned (base) }] for stock lines. */
    lotAllocations: jsonb('lot_allocations')
      .notNull()
      .default(sql`'[]'::jsonb`),
    returnedQuantity: num('returned_quantity').notNull().default('0'),
    returnedNet: num('returned_net').notNull().default('0'),
    returnedTax: num('returned_tax').notNull().default('0'),
    returnedCogs: num('returned_cogs').notNull().default('0'),
  },
  (t) => [
    foreignKey({
      name: 'sales_invoice_lines_discount_fk',
      columns: [t.orgId, t.catalogDiscountId],
      foreignColumns: [catalogDiscounts.orgId, catalogDiscounts.id],
    }).onDelete('restrict'),
    unique('sales_invoice_lines_org_id_uq').on(t.orgId, t.id),
    unique('sales_invoice_lines_no_uq').on(t.invoiceId, t.lineNo),
    foreignKey({
      name: 'sales_invoice_lines_invoice_fk',
      columns: [t.orgId, t.invoiceId],
      foreignColumns: [salesInvoices.orgId, salesInvoices.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'sales_invoice_lines_variant_fk',
      columns: [t.orgId, t.variantId],
      foreignColumns: [productVariants.orgId, productVariants.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'sales_invoice_lines_unit_fk',
      columns: [t.orgId, t.unitId],
      foreignColumns: [units.orgId, units.id],
    }).onDelete('restrict'),
    index('sales_invoice_lines_variant_idx').on(t.orgId, t.variantId),
    check(
      'sales_invoice_lines_qty_chk',
      sql`${t.quantity} > 0 and ${t.baseQuantity} > 0 and ${t.unitPrice} >= 0 and ${t.discount} >= 0 and ${t.net} >= 0 and ${t.cogs} >= 0`,
    ),
    check(
      'sales_invoice_lines_returned_chk',
      sql`${t.returnedQuantity} >= 0 and ${t.returnedQuantity} <= ${t.quantity} and ${t.returnedNet} <= ${t.net} and ${t.returnedTax} <= ${t.tax} and ${t.returnedCogs} <= ${t.cogs}`,
    ),
  ],
);

/**
 * Tender receipts and refunds of POS/back-office sales and returns. One authority for sale-time
 * settlement until treasury payments arrive (Phase 5). Card/wallet references are unique.
 */
export const salesTenders = pgTable(
  'sales_tenders',
  {
    id: id(),
    orgId: orgRef(),
    documentType: text('document_type').notNull(),
    documentId: uuid('document_id').notNull(),
    shiftId: uuid('shift_id'),
    method: text('method').notNull(),
    amount: num('amount').notNull(),
    tendered: num('tendered'),
    changeGiven: num('change_given').notNull().default('0'),
    reference: text('reference'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'sales_tenders_shift_fk',
      columns: [t.orgId, t.shiftId],
      foreignColumns: [posShifts.orgId, posShifts.id],
    }).onDelete('restrict'),
    index('sales_tenders_document_idx').on(t.orgId, t.documentType, t.documentId),
    index('sales_tenders_shift_idx').on(t.orgId, t.shiftId, t.method),
    uniqueIndex('sales_tenders_reference_uq')
      .on(t.orgId, t.method, t.reference)
      .where(sql`${t.reference} is not null and ${t.method} in ('CARD', 'WALLET', 'BANK')`),
    check('sales_tenders_type_chk', sql`${t.documentType} in ('SALE', 'RETURN')`),
    check('sales_tenders_method_chk', sql`${t.method} in ('CASH', 'CARD', 'BANK', 'WALLET')`),
    check('sales_tenders_amount_chk', sql`${t.amount} > 0 and ${t.changeGiven} >= 0`),
    check('sales_tenders_change_chk', sql`${t.method} = 'CASH' or ${t.changeGiven} = 0`),
  ],
);

/**
 * Customer return / credit note (spec §10.2): links the original invoice lines, prorates the
 * original net/tax/COGS snapshots (final residual on the last unit), reduces the invoice's open AR
 * first, then refunds or leaves customer credit.
 */
export const salesReturns = pgTable(
  'sales_returns',
  {
    id: id(),
    orgId: orgRef(),
    documentNumber: text('document_number').notNull(),
    invoiceId: uuid('invoice_id'),
    receiptSnapshot: jsonb('receipt_snapshot'),
    branchId: uuid('branch_id').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    customerId: uuid('customer_id').notNull(),
    shiftId: uuid('shift_id'),
    /** RETURN (selected lines) or VOID (full reversal of every remaining line, restocked). */
    kind: text('kind').notNull().default('RETURN'),
    businessDate: date('business_date', { mode: 'string' }).notNull(),
    reason: text('reason').notNull(),
    netTotal: num('net_total').notNull(),
    taxTotal: num('tax_total').notNull(),
    grossTotal: num('gross_total').notNull(),
    cogsTotal: num('cogs_total').notNull(),
    arReduction: num('ar_reduction').notNull(),
    refundTotal: num('refund_total').notNull(),
    customerCredit: num('customer_credit').notNull(),
    journalEntryId: uuid('journal_entry_id').notNull(),
    createdBy: userRef('created_by').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('sales_returns_org_id_uq').on(t.orgId, t.id),
    unique('sales_returns_number_uq').on(t.orgId, t.documentNumber),
    foreignKey({
      name: 'sales_returns_invoice_fk',
      columns: [t.orgId, t.invoiceId],
      foreignColumns: [salesInvoices.orgId, salesInvoices.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'sales_returns_customer_fk',
      columns: [t.orgId, t.customerId],
      foreignColumns: [parties.orgId, parties.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'sales_returns_shift_fk',
      columns: [t.orgId, t.shiftId],
      foreignColumns: [posShifts.orgId, posShifts.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'sales_returns_journal_fk',
      columns: [t.orgId, t.journalEntryId],
      foreignColumns: [journalEntries.orgId, journalEntries.id],
    }).onDelete('restrict'),
    index('sales_returns_invoice_idx').on(t.orgId, t.invoiceId),
    index('sales_returns_date_idx').on(t.orgId, t.businessDate),
    check('sales_returns_kind_chk', sql`${t.kind} in ('RETURN', 'VOID')`),
    check('sales_returns_reason_chk', sql`length(btrim(${t.reason})) between 1 and 300`),
    check(
      'sales_returns_amounts_chk',
      sql`${t.grossTotal} > 0 and ${t.arReduction} >= 0 and ${t.refundTotal} >= 0 and ${t.customerCredit} >= 0 and ${t.arReduction} + ${t.refundTotal} + ${t.customerCredit} = ${t.grossTotal}`,
    ),
  ],
);

export const salesReturnLines = pgTable(
  'sales_return_lines',
  {
    id: id(),
    orgId: uuid('org_id').notNull(),
    returnId: uuid('return_id').notNull(),
    lineNo: integer('line_no').notNull(),
    invoiceLineId: uuid('invoice_line_id'),
    receiptLine: jsonb('receipt_line'),
    variantId: uuid('variant_id').notNull(),
    quantity: num('quantity').notNull(),
    baseQuantity: num('base_quantity').notNull(),
    restock: boolean('restock').notNull(),
    net: num('net').notNull(),
    tax: num('tax').notNull(),
    gross: num('gross').notNull(),
    cogs: num('cogs').notNull(),
  },
  (t) => [
    unique('sales_return_lines_no_uq').on(t.returnId, t.lineNo),
    foreignKey({
      name: 'sales_return_lines_return_fk',
      columns: [t.orgId, t.returnId],
      foreignColumns: [salesReturns.orgId, salesReturns.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'sales_return_lines_invoice_line_fk',
      columns: [t.orgId, t.invoiceLineId],
      foreignColumns: [salesInvoiceLines.orgId, salesInvoiceLines.id],
    }).onDelete('restrict'),
    check(
      'sales_return_lines_qty_chk',
      sql`${t.quantity} > 0 and ${t.baseQuantity} > 0 and ${t.cogs} >= 0`,
    ),
  ],
);

export type PosShiftRow = typeof posShifts.$inferSelect;
export type SalesInvoiceRow = typeof salesInvoices.$inferSelect;
export type SalesInvoiceLineRow = typeof salesInvoiceLines.$inferSelect;
export type SalesReturnRow = typeof salesReturns.$inferSelect;
