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
import { productVariants } from './catalog.ts';
import { users } from './identity.ts';
import { organizations, warehouses } from './organization.ts';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const qty = (name: string) => numeric(name, { precision: 20, scale: 6 });
const id = () =>
  uuid('id')
    .primaryKey()
    .default(sql`uuidv7()`)
    .$defaultFn(() => uuidv7());
const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => organizations.id, { onDelete: 'restrict' });
const variantFk = (name: string, t: { orgId: never; variantId: never }) =>
  foreignKey({
    name,
    columns: [t.orgId, t.variantId],
    foreignColumns: [productVariants.orgId, productVariants.id],
  }).onDelete('restrict');
const warehouseFk = (name: string, orgId: never, warehouseId: never) =>
  foreignKey({
    name,
    columns: [orgId, warehouseId],
    foreignColumns: [warehouses.orgId, warehouses.id],
  }).onDelete('restrict');

export const MOVEMENT_TYPES = [
  'OPENING',
  'GOODS_RECEIPT',
  'PURCHASE_RETURN',
  'TRANSFER_OUT',
  'TRANSFER_IN',
  'ADJUSTMENT_GAIN',
  'ADJUSTMENT_LOSS',
  'EXPIRY_WRITE_OFF',
  'SALE_ISSUE',
  'CUSTOMER_RETURN',
  'REVALUATION',
] as const;

/**
 * Batch/lot identity (spec §9.1). Lots record origin and quantity, not an accounting cost layer:
 * value lives in valuation_balances (weighted average per warehouse/variant).
 */
export const inventoryLots = pgTable(
  'inventory_lots',
  {
    id: id(),
    orgId: orgRef(),
    variantId: uuid('variant_id').notNull(),
    lotNumber: text('lot_number').notNull(),
    expiryDate: date('expiry_date', { mode: 'string' }),
    manufactureDate: date('manufacture_date', { mode: 'string' }),
    /** First receipt date, used for FIFO/FEFO tie-breaking. */
    receivedDate: date('received_date', { mode: 'string' }).notNull(),
    status: text('status').notNull().default('ACTIVE'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('inventory_lots_org_id_uq').on(t.orgId, t.id),
    unique('inventory_lots_variant_lot_uq').on(t.orgId, t.variantId, t.lotNumber),
    variantFk('inventory_lots_variant_fk', t as never),
    index('inventory_lots_expiry_idx').on(t.orgId, t.expiryDate),
    check('inventory_lots_number_chk', sql`length(btrim(${t.lotNumber})) between 1 and 64`),
    check('inventory_lots_status_chk', sql`${t.status} in ('ACTIVE', 'QUARANTINE', 'BLOCKED')`),
    check(
      'inventory_lots_dates_chk',
      sql`${t.manufactureDate} is null or ${t.expiryDate} is null or ${t.expiryDate} >= ${t.manufactureDate}`,
    ),
  ],
);

/** Physical quantity per warehouse/variant/lot. Non-lot stock uses lot_id NULL (NULLS NOT DISTINCT). */
export const stockBalances = pgTable(
  'stock_balances',
  {
    id: id(),
    orgId: orgRef(),
    warehouseId: uuid('warehouse_id').notNull(),
    variantId: uuid('variant_id').notNull(),
    lotId: uuid('lot_id'),
    quantity: qty('quantity').notNull().default('0'),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    unique('stock_balances_key_uq')
      .on(t.orgId, t.warehouseId, t.variantId, t.lotId)
      .nullsNotDistinct(),
    warehouseFk('stock_balances_warehouse_fk', t.orgId as never, t.warehouseId as never),
    variantFk('stock_balances_variant_fk', t as never),
    foreignKey({
      name: 'stock_balances_lot_fk',
      columns: [t.orgId, t.lotId],
      foreignColumns: [inventoryLots.orgId, inventoryLots.id],
    }).onDelete('restrict'),
    index('stock_balances_variant_idx').on(t.orgId, t.variantId),
    check('stock_balances_nonnegative_chk', sql`${t.quantity} >= 0`),
  ],
);

/** Weighted-average valuation per warehouse/variant. Zero quantity always carries zero value. */
export const valuationBalances = pgTable(
  'valuation_balances',
  {
    id: id(),
    orgId: orgRef(),
    warehouseId: uuid('warehouse_id').notNull(),
    variantId: uuid('variant_id').notNull(),
    quantity: qty('quantity').notNull().default('0'),
    value: qty('value').notNull().default('0'),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    unique('valuation_balances_key_uq').on(t.orgId, t.warehouseId, t.variantId),
    warehouseFk('valuation_balances_warehouse_fk', t.orgId as never, t.warehouseId as never),
    variantFk('valuation_balances_variant_fk', t as never),
    check('valuation_balances_nonnegative_chk', sql`${t.quantity} >= 0 and ${t.value} >= 0`),
    check('valuation_balances_zero_chk', sql`${t.quantity} > 0 or ${t.value} = 0`),
  ],
);

/**
 * Append-only stock ledger (spec §7). Signed quantity and value deltas; a revaluation may carry
 * zero quantity. (source_type, source_id, source_line_id, allocation_index, movement_type) is the
 * permanent duplicate-posting guard. Update/delete is blocked by a trigger (migration 0007).
 */
export const stockMovements = pgTable(
  'stock_movements',
  {
    id: id(),
    orgId: orgRef(),
    warehouseId: uuid('warehouse_id').notNull(),
    variantId: uuid('variant_id').notNull(),
    lotId: uuid('lot_id'),
    movementType: text('movement_type').notNull(),
    quantity: qty('quantity').notNull(),
    value: qty('value').notNull(),
    unitCost: qty('unit_cost').notNull(),
    businessDate: date('business_date', { mode: 'string' }).notNull(),
    sourceType: text('source_type').notNull(),
    sourceId: uuid('source_id').notNull(),
    sourceLineId: uuid('source_line_id').notNull(),
    allocationIndex: integer('allocation_index').notNull().default(0),
    documentNumber: text('document_number').notNull(),
    reversalOfMovementId: uuid('reversal_of_movement_id'),
    journalEntryId: uuid('journal_entry_id'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('stock_movements_org_id_uq').on(t.orgId, t.id),
    unique('stock_movements_source_uq').on(
      t.orgId,
      t.sourceType,
      t.sourceId,
      t.sourceLineId,
      t.allocationIndex,
      t.movementType,
    ),
    warehouseFk('stock_movements_warehouse_fk', t.orgId as never, t.warehouseId as never),
    variantFk('stock_movements_variant_fk', t as never),
    foreignKey({
      name: 'stock_movements_lot_fk',
      columns: [t.orgId, t.lotId],
      foreignColumns: [inventoryLots.orgId, inventoryLots.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'stock_movements_journal_fk',
      columns: [t.orgId, t.journalEntryId],
      foreignColumns: [journalEntries.orgId, journalEntries.id],
    }).onDelete('restrict'),
    index('stock_movements_item_idx').on(t.orgId, t.warehouseId, t.variantId, t.businessDate),
    index('stock_movements_date_idx').on(t.orgId, t.businessDate),
    index('stock_movements_source_idx').on(t.orgId, t.sourceType, t.sourceId),
    check(
      'stock_movements_type_chk',
      sql.raw(`movement_type in (${MOVEMENT_TYPES.map((m) => `'${m}'`).join(', ')})`),
    ),
    check('stock_movements_alloc_chk', sql`${t.allocationIndex} >= 0`),
    check('stock_movements_cost_chk', sql`${t.unitCost} >= 0`),
    check(
      'stock_movements_sign_chk',
      sql`(${t.movementType} in ('OPENING', 'GOODS_RECEIPT', 'TRANSFER_IN', 'ADJUSTMENT_GAIN', 'CUSTOMER_RETURN') and ${t.quantity} > 0 and ${t.value} >= 0)
        or (${t.movementType} in ('PURCHASE_RETURN', 'TRANSFER_OUT', 'ADJUSTMENT_LOSS', 'EXPIRY_WRITE_OFF', 'SALE_ISSUE') and ${t.quantity} < 0 and ${t.value} <= 0)
        or (${t.movementType} = 'REVALUATION' and ${t.quantity} = 0)`,
    ),
  ],
);

// --- Stock documents --------------------------------------------------------------------------

const docColumns = () => ({
  id: id(),
  orgId: orgRef(),
  documentNumber: text('document_number'),
  businessDate: date('business_date', { mode: 'string' }).notNull(),
  status: text('status').notNull().default('DRAFT'),
  notes: text('notes'),
  journalEntryId: uuid('journal_entry_id'),
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id, { onDelete: 'restrict' }),
  postedBy: uuid('posted_by').references(() => users.id, { onDelete: 'restrict' }),
  postedAt: ts('posted_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  version: integer('version').notNull().default(1),
});

/**
 * Opening stock, approved adjustments (gain/loss) and expiry/damage write-offs (spec §9.1).
 * Opening offsets OPENING_BALANCE_EQUITY; adjustments and write-offs offset INVENTORY_ADJUSTMENT.
 */
export const stockAdjustments = pgTable(
  'stock_adjustments',
  {
    ...docColumns(),
    warehouseId: uuid('warehouse_id').notNull(),
    kind: text('kind').notNull(),
    reason: text('reason').notNull(),
  },
  (t) => [
    unique('stock_adjustments_org_id_uq').on(t.orgId, t.id),
    unique('stock_adjustments_number_uq').on(t.orgId, t.documentNumber),
    warehouseFk('stock_adjustments_warehouse_fk', t.orgId as never, t.warehouseId as never),
    foreignKey({
      name: 'stock_adjustments_journal_fk',
      columns: [t.orgId, t.journalEntryId],
      foreignColumns: [journalEntries.orgId, journalEntries.id],
    }).onDelete('restrict'),
    index('stock_adjustments_date_idx').on(t.orgId, t.businessDate),
    check('stock_adjustments_kind_chk', sql`${t.kind} in ('OPENING', 'ADJUSTMENT', 'WRITE_OFF')`),
    check('stock_adjustments_status_chk', sql`${t.status} in ('DRAFT', 'POSTED', 'CANCELLED')`),
    check('stock_adjustments_reason_chk', sql`length(btrim(${t.reason})) between 1 and 300`),
    check(
      'stock_adjustments_posted_chk',
      sql`${t.status} <> 'POSTED' or (${t.documentNumber} is not null and ${t.postedAt} is not null)`,
    ),
  ],
);

export const stockAdjustmentLines = pgTable(
  'stock_adjustment_lines',
  {
    id: id(),
    orgId: uuid('org_id').notNull(),
    adjustmentId: uuid('adjustment_id').notNull(),
    lineNo: integer('line_no').notNull(),
    variantId: uuid('variant_id').notNull(),
    /** Signed base-unit quantity: positive = gain/opening, negative = loss/write-off. */
    quantity: qty('quantity').notNull(),
    /** Opening and gains: unit cost to capitalise (optional for gains = current average). */
    unitCost: qty('unit_cost'),
    lotNumber: text('lot_number'),
    expiryDate: date('expiry_date', { mode: 'string' }),
    lotId: uuid('lot_id'),
    /** Posted value snapshot (signed). */
    postedValue: qty('posted_value'),
  },
  (t) => [
    unique('stock_adjustment_lines_no_uq').on(t.adjustmentId, t.lineNo),
    foreignKey({
      name: 'stock_adjustment_lines_doc_fk',
      columns: [t.orgId, t.adjustmentId],
      foreignColumns: [stockAdjustments.orgId, stockAdjustments.id],
    }).onDelete('cascade'),
    variantFk('stock_adjustment_lines_variant_fk', t as never),
    foreignKey({
      name: 'stock_adjustment_lines_lot_fk',
      columns: [t.orgId, t.lotId],
      foreignColumns: [inventoryLots.orgId, inventoryLots.id],
    }).onDelete('restrict'),
    check('stock_adjustment_lines_qty_chk', sql`${t.quantity} <> 0`),
    check('stock_adjustment_lines_cost_chk', sql`${t.unitCost} is null or ${t.unitCost} >= 0`),
  ],
);

/**
 * Warehouse transfer (spec §9.1): DRAFT -> DISPATCHED (stock leaves source; value held in transit on
 * the allocations) -> RECEIVED (stock enters destination at the carried value). Same legal entity:
 * no revenue/COGS and, with one inventory account, no journal.
 */
export const stockTransfers = pgTable(
  'stock_transfers',
  {
    ...docColumns(),
    fromWarehouseId: uuid('from_warehouse_id').notNull(),
    toWarehouseId: uuid('to_warehouse_id').notNull(),
    dispatchedAt: ts('dispatched_at'),
    dispatchedBy: uuid('dispatched_by').references(() => users.id, { onDelete: 'restrict' }),
    receivedDate: date('received_date', { mode: 'string' }),
    receivedBy: uuid('received_by').references(() => users.id, { onDelete: 'restrict' }),
  },
  (t) => [
    unique('stock_transfers_org_id_uq').on(t.orgId, t.id),
    unique('stock_transfers_number_uq').on(t.orgId, t.documentNumber),
    warehouseFk('stock_transfers_from_fk', t.orgId as never, t.fromWarehouseId as never),
    warehouseFk('stock_transfers_to_fk', t.orgId as never, t.toWarehouseId as never),
    index('stock_transfers_status_idx').on(t.orgId, t.status),
    check(
      'stock_transfers_status_chk',
      sql`${t.status} in ('DRAFT', 'DISPATCHED', 'RECEIVED', 'CANCELLED')`,
    ),
    check('stock_transfers_distinct_chk', sql`${t.fromWarehouseId} <> ${t.toWarehouseId}`),
  ],
);

export const stockTransferLines = pgTable(
  'stock_transfer_lines',
  {
    id: id(),
    orgId: uuid('org_id').notNull(),
    transferId: uuid('transfer_id').notNull(),
    lineNo: integer('line_no').notNull(),
    variantId: uuid('variant_id').notNull(),
    quantity: qty('quantity').notNull(),
    /** Optional explicit lot; otherwise FEFO allocation at dispatch. */
    lotId: uuid('lot_id'),
  },
  (t) => [
    unique('stock_transfer_lines_org_id_uq').on(t.orgId, t.id),
    unique('stock_transfer_lines_no_uq').on(t.transferId, t.lineNo),
    foreignKey({
      name: 'stock_transfer_lines_doc_fk',
      columns: [t.orgId, t.transferId],
      foreignColumns: [stockTransfers.orgId, stockTransfers.id],
    }).onDelete('cascade'),
    variantFk('stock_transfer_lines_variant_fk', t as never),
    foreignKey({
      name: 'stock_transfer_lines_lot_fk',
      columns: [t.orgId, t.lotId],
      foreignColumns: [inventoryLots.orgId, inventoryLots.id],
    }).onDelete('restrict'),
    check('stock_transfer_lines_qty_chk', sql`${t.quantity} > 0`),
  ],
);

/** Lot allocations fixed at dispatch; value is the in-transit carrying value. */
export const stockTransferAllocations = pgTable(
  'stock_transfer_allocations',
  {
    id: id(),
    orgId: uuid('org_id').notNull(),
    transferLineId: uuid('transfer_line_id').notNull(),
    allocationIndex: integer('allocation_index').notNull(),
    lotId: uuid('lot_id'),
    quantity: qty('quantity').notNull(),
    value: qty('value').notNull(),
  },
  (t) => [
    unique('stock_transfer_allocations_uq').on(t.transferLineId, t.allocationIndex),
    foreignKey({
      name: 'stock_transfer_allocations_line_fk',
      columns: [t.orgId, t.transferLineId],
      foreignColumns: [stockTransferLines.orgId, stockTransferLines.id],
    }).onDelete('restrict'),
    check('stock_transfer_allocations_chk', sql`${t.quantity} > 0 and ${t.value} >= 0`),
  ],
);

/**
 * Stock count (spec §9.1): DRAFT snapshot of expected quantities -> counted lines -> SUBMITTED ->
 * POSTED (differences post as adjustment movements). Posting rechecks under lock: if stock moved
 * since the snapshot, the count must be recounted (refreshed) before it can post.
 */
export const stockCounts = pgTable(
  'stock_counts',
  {
    ...docColumns(),
    warehouseId: uuid('warehouse_id').notNull(),
    snapshotAt: ts('snapshot_at').notNull(),
    submittedBy: uuid('submitted_by').references(() => users.id, { onDelete: 'restrict' }),
  },
  (t) => [
    unique('stock_counts_org_id_uq').on(t.orgId, t.id),
    unique('stock_counts_number_uq').on(t.orgId, t.documentNumber),
    warehouseFk('stock_counts_warehouse_fk', t.orgId as never, t.warehouseId as never),
    check(
      'stock_counts_status_chk',
      sql`${t.status} in ('DRAFT', 'SUBMITTED', 'POSTED', 'CANCELLED')`,
    ),
  ],
);

export const stockCountLines = pgTable(
  'stock_count_lines',
  {
    id: id(),
    orgId: uuid('org_id').notNull(),
    countId: uuid('count_id').notNull(),
    variantId: uuid('variant_id').notNull(),
    lotId: uuid('lot_id'),
    expectedQuantity: qty('expected_quantity').notNull(),
    countedQuantity: qty('counted_quantity'),
  },
  (t) => [
    unique('stock_count_lines_key_uq').on(t.countId, t.variantId, t.lotId).nullsNotDistinct(),
    foreignKey({
      name: 'stock_count_lines_doc_fk',
      columns: [t.orgId, t.countId],
      foreignColumns: [stockCounts.orgId, stockCounts.id],
    }).onDelete('cascade'),
    variantFk('stock_count_lines_variant_fk', t as never),
    foreignKey({
      name: 'stock_count_lines_lot_fk',
      columns: [t.orgId, t.lotId],
      foreignColumns: [inventoryLots.orgId, inventoryLots.id],
    }).onDelete('restrict'),
    check(
      'stock_count_lines_qty_chk',
      sql`${t.expectedQuantity} >= 0 and (${t.countedQuantity} is null or ${t.countedQuantity} >= 0)`,
    ),
  ],
);

export type InventoryLotRow = typeof inventoryLots.$inferSelect;
export type StockMovementRow = typeof stockMovements.$inferSelect;
export type StockAdjustmentRow = typeof stockAdjustments.$inferSelect;
export type StockTransferRow = typeof stockTransfers.$inferSelect;
export type StockCountRow = typeof stockCounts.$inferSelect;
