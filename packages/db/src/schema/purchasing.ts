import { sql } from 'drizzle-orm';
import {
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
import { journalEntries } from './accounting.ts';
import { productVariants, units } from './catalog.ts';
import { users } from './identity.ts';
import { inventoryLots } from './inventory.ts';
import { branches, organizations, warehouses } from './organization.ts';
import { parties } from './parties.ts';
import { taxGroups } from './tax.ts';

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

const header = () => ({
  id: id(),
  orgId: orgRef(),
  documentNumber: text('document_number'),
  vendorId: uuid('vendor_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  businessDate: date('business_date', { mode: 'string' }).notNull(),
  status: text('status').notNull().default('DRAFT'),
  reference: text('reference'),
  notes: text('notes'),
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id, { onDelete: 'restrict' }),
  postedBy: uuid('posted_by').references(() => users.id, { onDelete: 'restrict' }),
  postedAt: ts('posted_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  version: integer('version').notNull().default(1),
});

type H = { orgId: never; vendorId: never; branchId: never };
const headerFks = (prefix: string, t: H) => [
  foreignKey({
    name: `${prefix}_vendor_fk`,
    columns: [t.orgId, t.vendorId],
    foreignColumns: [parties.orgId, parties.id],
  }).onDelete('restrict'),
  foreignKey({
    name: `${prefix}_branch_fk`,
    columns: [t.orgId, t.branchId],
    foreignColumns: [branches.orgId, branches.id],
  }).onDelete('restrict'),
];
const variantFk = (name: string, orgId: never, variantId: never) =>
  foreignKey({
    name,
    columns: [orgId, variantId],
    foreignColumns: [productVariants.orgId, productVariants.id],
  }).onDelete('restrict');
const unitFk = (name: string, orgId: never, unitId: never) =>
  foreignKey({ name, columns: [orgId, unitId], foreignColumns: [units.orgId, units.id] }).onDelete(
    'restrict',
  );

/**
 * Purchase order (spec §9.2): DRAFT -> APPROVED -> PARTIALLY_RECEIVED -> RECEIVED, or CLOSED
 * (short-closed) / CANCELLED (only before any receipt). Never posts stock or GL.
 */
export const purchaseOrders = pgTable(
  'purchase_orders',
  {
    ...header(),
    warehouseId: uuid('warehouse_id').notNull(),
    expectedDate: date('expected_date', { mode: 'string' }),
    approvedBy: uuid('approved_by').references(() => users.id, { onDelete: 'restrict' }),
    approvedAt: ts('approved_at'),
  },
  (t) => [
    unique('purchase_orders_org_id_uq').on(t.orgId, t.id),
    unique('purchase_orders_number_uq').on(t.orgId, t.documentNumber),
    ...headerFks('purchase_orders', t as never),
    foreignKey({
      name: 'purchase_orders_warehouse_fk',
      columns: [t.orgId, t.warehouseId],
      foreignColumns: [warehouses.orgId, warehouses.id],
    }).onDelete('restrict'),
    index('purchase_orders_vendor_idx').on(t.orgId, t.vendorId, t.status),
    check(
      'purchase_orders_status_chk',
      sql`${t.status} in ('DRAFT', 'APPROVED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED', 'CANCELLED')`,
    ),
  ],
);

export const purchaseOrderLines = pgTable(
  'purchase_order_lines',
  {
    id: id(),
    orgId: uuid('org_id').notNull(),
    purchaseOrderId: uuid('purchase_order_id').notNull(),
    lineNo: integer('line_no').notNull(),
    variantId: uuid('variant_id').notNull(),
    unitId: uuid('unit_id').notNull(),
    /** Base units per order unit, snapshotted from the product conversion. */
    unitFactor: num('unit_factor').notNull(),
    orderedQuantity: num('ordered_quantity').notNull(),
    receivedQuantity: num('received_quantity').notNull().default('0'),
    unitPrice: num('unit_price').notNull(),
    discount: num('discount').notNull().default('0'),
    taxGroupId: uuid('tax_group_id'),
    description: text('description').notNull(),
  },
  (t) => [
    unique('purchase_order_lines_org_id_uq').on(t.orgId, t.id),
    unique('purchase_order_lines_no_uq').on(t.purchaseOrderId, t.lineNo),
    foreignKey({
      name: 'purchase_order_lines_po_fk',
      columns: [t.orgId, t.purchaseOrderId],
      foreignColumns: [purchaseOrders.orgId, purchaseOrders.id],
    }).onDelete('cascade'),
    variantFk('purchase_order_lines_variant_fk', t.orgId as never, t.variantId as never),
    unitFk('purchase_order_lines_unit_fk', t.orgId as never, t.unitId as never),
    foreignKey({
      name: 'purchase_order_lines_tax_fk',
      columns: [t.orgId, t.taxGroupId],
      foreignColumns: [taxGroups.orgId, taxGroups.id],
    }).onDelete('restrict'),
    check(
      'purchase_order_lines_qty_chk',
      sql`${t.orderedQuantity} > 0 and ${t.receivedQuantity} >= 0 and ${t.unitFactor} > 0 and ${t.unitPrice} >= 0 and ${t.discount} >= 0`,
    ),
  ],
);

/**
 * Goods receipt note (spec §9.2): DRAFT -> POSTED. Posting adds accepted (+ bonus) stock at the
 * provisional capitalisable cost and credits GRNI; no AP or recoverable tax until the invoice.
 */
export const goodsReceipts = pgTable(
  'goods_receipts',
  {
    ...header(),
    warehouseId: uuid('warehouse_id').notNull(),
    purchaseOrderId: uuid('purchase_order_id'),
    journalEntryId: uuid('journal_entry_id'),
  },
  (t) => [
    unique('goods_receipts_org_id_uq').on(t.orgId, t.id),
    unique('goods_receipts_number_uq').on(t.orgId, t.documentNumber),
    ...headerFks('goods_receipts', t as never),
    foreignKey({
      name: 'goods_receipts_warehouse_fk',
      columns: [t.orgId, t.warehouseId],
      foreignColumns: [warehouses.orgId, warehouses.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'goods_receipts_po_fk',
      columns: [t.orgId, t.purchaseOrderId],
      foreignColumns: [purchaseOrders.orgId, purchaseOrders.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'goods_receipts_journal_fk',
      columns: [t.orgId, t.journalEntryId],
      foreignColumns: [journalEntries.orgId, journalEntries.id],
    }).onDelete('restrict'),
    index('goods_receipts_vendor_idx').on(t.orgId, t.vendorId, t.status),
    index('goods_receipts_date_idx').on(t.orgId, t.businessDate),
    check('goods_receipts_status_chk', sql`${t.status} in ('DRAFT', 'POSTED', 'CANCELLED')`),
  ],
);

export const goodsReceiptLines = pgTable(
  'goods_receipt_lines',
  {
    id: id(),
    orgId: uuid('org_id').notNull(),
    goodsReceiptId: uuid('goods_receipt_id').notNull(),
    lineNo: integer('line_no').notNull(),
    purchaseOrderLineId: uuid('purchase_order_line_id'),
    variantId: uuid('variant_id').notNull(),
    unitId: uuid('unit_id').notNull(),
    unitFactor: num('unit_factor').notNull(),
    description: text('description').notNull(),
    /** Quantities in the receipt unit. */
    receivedQuantity: num('received_quantity').notNull(),
    acceptedQuantity: num('accepted_quantity').notNull(),
    rejectedQuantity: num('rejected_quantity').notNull().default('0'),
    bonusQuantity: num('bonus_quantity').notNull().default('0'),
    /** Net unit price per receipt unit (expected invoice price after discount). */
    unitPrice: num('unit_price').notNull(),
    discount: num('discount').notNull().default('0'),
    taxGroupId: uuid('tax_group_id'),
    /** Tax typed by the user for the whole line (claimable input tax); null = from the tax group. */
    taxAmount: num('tax_amount'),
    lotNumber: text('lot_number'),
    expiryDate: date('expiry_date', { mode: 'string' }),
    manufactureDate: date('manufacture_date', { mode: 'string' }),
    lotId: uuid('lot_id'),
    /** Posted snapshot: capitalisable value credited to GRNI (net + non-recoverable taxes). */
    receiptValue: num('receipt_value'),
    /** Matching state (receipt units). */
    invoicedQuantity: num('invoiced_quantity').notNull().default('0'),
    grniRelievedValue: num('grni_relieved_value').notNull().default('0'),
    returnedUnbilledQuantity: num('returned_unbilled_quantity').notNull().default('0'),
    returnedBilledQuantity: num('returned_billed_quantity').notNull().default('0'),
  },
  (t) => [
    unique('goods_receipt_lines_org_id_uq').on(t.orgId, t.id),
    unique('goods_receipt_lines_no_uq').on(t.goodsReceiptId, t.lineNo),
    foreignKey({
      name: 'goods_receipt_lines_grn_fk',
      columns: [t.orgId, t.goodsReceiptId],
      foreignColumns: [goodsReceipts.orgId, goodsReceipts.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'goods_receipt_lines_po_line_fk',
      columns: [t.orgId, t.purchaseOrderLineId],
      foreignColumns: [purchaseOrderLines.orgId, purchaseOrderLines.id],
    }).onDelete('restrict'),
    variantFk('goods_receipt_lines_variant_fk', t.orgId as never, t.variantId as never),
    unitFk('goods_receipt_lines_unit_fk', t.orgId as never, t.unitId as never),
    foreignKey({
      name: 'goods_receipt_lines_tax_fk',
      columns: [t.orgId, t.taxGroupId],
      foreignColumns: [taxGroups.orgId, taxGroups.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'goods_receipt_lines_lot_fk',
      columns: [t.orgId, t.lotId],
      foreignColumns: [inventoryLots.orgId, inventoryLots.id],
    }).onDelete('restrict'),
    check(
      'goods_receipt_lines_qty_chk',
      sql`${t.receivedQuantity} > 0 and ${t.acceptedQuantity} >= 0 and ${t.rejectedQuantity} >= 0 and ${t.bonusQuantity} >= 0
        and ${t.acceptedQuantity} + ${t.rejectedQuantity} = ${t.receivedQuantity} and ${t.acceptedQuantity} + ${t.bonusQuantity} > 0
        and ${t.unitFactor} > 0 and ${t.unitPrice} >= 0 and ${t.discount} >= 0`,
    ),
    check(
      'goods_receipt_lines_matching_chk',
      sql`${t.invoicedQuantity} >= 0 and ${t.returnedUnbilledQuantity} >= 0 and ${t.returnedBilledQuantity} >= 0
        and ${t.invoicedQuantity} + ${t.returnedUnbilledQuantity} <= ${t.acceptedQuantity}
        and ${t.returnedBilledQuantity} <= ${t.invoicedQuantity}`,
    ),
  ],
);

/**
 * Supplier invoice (spec §9.2): matched to posted GRN lines. Posting relieves GRNI at the receipt's
 * provisional value, books recoverable input tax, posts any price difference to purchase price
 * variance and credits AP (party dimension + AP open item). Supplier invoice numbers are unique per
 * vendor after normalisation (upper-case, no whitespace).
 */
export const purchaseInvoices = pgTable(
  'purchase_invoices',
  {
    ...header(),
    supplierInvoiceNumber: text('supplier_invoice_number').notNull(),
    supplierInvoiceNumberNormalized: text('supplier_invoice_number_normalized').notNull(),
    dueDate: date('due_date', { mode: 'string' }).notNull(),
    currency: text('currency').notNull(),
    netTotal: num('net_total'),
    taxTotal: num('tax_total'),
    grossTotal: num('gross_total'),
    journalEntryId: uuid('journal_entry_id'),
  },
  (t) => [
    unique('purchase_invoices_org_id_uq').on(t.orgId, t.id),
    unique('purchase_invoices_number_uq').on(t.orgId, t.documentNumber),
    uniqueIndex('purchase_invoices_supplier_number_uq')
      .on(t.orgId, t.vendorId, t.supplierInvoiceNumberNormalized)
      .where(sql`${t.status} <> 'CANCELLED'`),
    ...headerFks('purchase_invoices', t as never),
    foreignKey({
      name: 'purchase_invoices_journal_fk',
      columns: [t.orgId, t.journalEntryId],
      foreignColumns: [journalEntries.orgId, journalEntries.id],
    }).onDelete('restrict'),
    index('purchase_invoices_vendor_idx').on(t.orgId, t.vendorId, t.status),
    check('purchase_invoices_status_chk', sql`${t.status} in ('DRAFT', 'POSTED', 'CANCELLED')`),
    check('purchase_invoices_due_chk', sql`${t.dueDate} >= ${t.businessDate}`),
  ],
);

export const purchaseInvoiceLines = pgTable(
  'purchase_invoice_lines',
  {
    id: id(),
    orgId: uuid('org_id').notNull(),
    purchaseInvoiceId: uuid('purchase_invoice_id').notNull(),
    lineNo: integer('line_no').notNull(),
    goodsReceiptLineId: uuid('goods_receipt_line_id').notNull(),
    variantId: uuid('variant_id').notNull(),
    description: text('description').notNull(),
    /** Receipt units. */
    quantity: num('quantity').notNull(),
    unitPrice: num('unit_price').notNull(),
    discount: num('discount').notNull().default('0'),
    taxGroupId: uuid('tax_group_id'),
    /** Typed input tax carried from the receipt line (pro-rata); null = from the tax group. */
    taxAmount: num('tax_amount'),
    /** Posted snapshots. */
    netAmount: num('net_amount'),
    recoverableTax: num('recoverable_tax'),
    nonRecoverableTax: num('non_recoverable_tax'),
    grossAmount: num('gross_amount'),
    grniRelief: num('grni_relief'),
    priceVariance: num('price_variance'),
    taxSnapshot: jsonb('tax_snapshot'),
    creditedQuantity: num('credited_quantity').notNull().default('0'),
  },
  (t) => [
    unique('purchase_invoice_lines_org_id_uq').on(t.orgId, t.id),
    unique('purchase_invoice_lines_no_uq').on(t.purchaseInvoiceId, t.lineNo),
    foreignKey({
      name: 'purchase_invoice_lines_invoice_fk',
      columns: [t.orgId, t.purchaseInvoiceId],
      foreignColumns: [purchaseInvoices.orgId, purchaseInvoices.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'purchase_invoice_lines_grn_line_fk',
      columns: [t.orgId, t.goodsReceiptLineId],
      foreignColumns: [goodsReceiptLines.orgId, goodsReceiptLines.id],
    }).onDelete('restrict'),
    variantFk('purchase_invoice_lines_variant_fk', t.orgId as never, t.variantId as never),
    foreignKey({
      name: 'purchase_invoice_lines_tax_fk',
      columns: [t.orgId, t.taxGroupId],
      foreignColumns: [taxGroups.orgId, taxGroups.id],
    }).onDelete('restrict'),
    index('purchase_invoice_lines_grn_line_idx').on(t.orgId, t.goodsReceiptLineId),
    check(
      'purchase_invoice_lines_qty_chk',
      sql`${t.quantity} > 0 and ${t.unitPrice} >= 0 and ${t.discount} >= 0 and ${t.creditedQuantity} >= 0 and ${t.creditedQuantity} <= ${t.quantity}`,
    ),
  ],
);

/**
 * Purchase return (spec §9.2): one posted receipt per return. Each line consumes the uninvoiced
 * accepted quantity first (GRNI relief at provisional cost) and then invoiced quantity (vendor
 * credit at the original invoice net + tax, AP debit open item). Stock leaves at the current
 * weighted-average carrying value; differences go to purchase price variance.
 */
export const purchaseReturns = pgTable(
  'purchase_returns',
  {
    ...header(),
    goodsReceiptId: uuid('goods_receipt_id').notNull(),
    reason: text('reason').notNull(),
    creditTotal: num('credit_total'),
    journalEntryId: uuid('journal_entry_id'),
  },
  (t) => [
    unique('purchase_returns_org_id_uq').on(t.orgId, t.id),
    unique('purchase_returns_number_uq').on(t.orgId, t.documentNumber),
    ...headerFks('purchase_returns', t as never),
    foreignKey({
      name: 'purchase_returns_grn_fk',
      columns: [t.orgId, t.goodsReceiptId],
      foreignColumns: [goodsReceipts.orgId, goodsReceipts.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'purchase_returns_journal_fk',
      columns: [t.orgId, t.journalEntryId],
      foreignColumns: [journalEntries.orgId, journalEntries.id],
    }).onDelete('restrict'),
    check('purchase_returns_status_chk', sql`${t.status} in ('DRAFT', 'POSTED', 'CANCELLED')`),
    check('purchase_returns_reason_chk', sql`length(btrim(${t.reason})) between 1 and 300`),
  ],
);

export const purchaseReturnLines = pgTable(
  'purchase_return_lines',
  {
    id: id(),
    orgId: uuid('org_id').notNull(),
    purchaseReturnId: uuid('purchase_return_id').notNull(),
    lineNo: integer('line_no').notNull(),
    goodsReceiptLineId: uuid('goods_receipt_line_id').notNull(),
    variantId: uuid('variant_id').notNull(),
    /** Receipt units. */
    quantity: num('quantity').notNull(),
    /** Posted snapshots. */
    unbilledQuantity: num('unbilled_quantity'),
    billedQuantity: num('billed_quantity'),
    carryingValue: num('carrying_value'),
    grniRelief: num('grni_relief'),
    creditNet: num('credit_net'),
    creditTax: num('credit_tax'),
    priceVariance: num('price_variance'),
  },
  (t) => [
    unique('purchase_return_lines_no_uq').on(t.purchaseReturnId, t.lineNo),
    foreignKey({
      name: 'purchase_return_lines_return_fk',
      columns: [t.orgId, t.purchaseReturnId],
      foreignColumns: [purchaseReturns.orgId, purchaseReturns.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'purchase_return_lines_grn_line_fk',
      columns: [t.orgId, t.goodsReceiptLineId],
      foreignColumns: [goodsReceiptLines.orgId, goodsReceiptLines.id],
    }).onDelete('restrict'),
    variantFk('purchase_return_lines_variant_fk', t.orgId as never, t.variantId as never),
    check('purchase_return_lines_qty_chk', sql`${t.quantity} > 0`),
  ],
);

export type PurchaseOrderRow = typeof purchaseOrders.$inferSelect;
export type PurchaseOrderLineRow = typeof purchaseOrderLines.$inferSelect;
export type GoodsReceiptRow = typeof goodsReceipts.$inferSelect;
export type GoodsReceiptLineRow = typeof goodsReceiptLines.$inferSelect;
export type PurchaseInvoiceRow = typeof purchaseInvoices.$inferSelect;
export type PurchaseInvoiceLineRow = typeof purchaseInvoiceLines.$inferSelect;
export type PurchaseReturnRow = typeof purchaseReturns.$inferSelect;
export type PurchaseReturnLineRow = typeof purchaseReturnLines.$inferSelect;
