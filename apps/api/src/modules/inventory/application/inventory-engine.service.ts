import { Injectable } from '@nestjs/common';
import type { TransactionContext } from '@erp/db';
import {
  allocateFefo,
  applyReceipt,
  ExactDecimal,
  InventoryError,
  issueCost,
  type RoundingMode,
  splitValue,
} from '@erp/domain';
import { AppError } from '../../../core/errors/app-error.ts';
import { InventoryRepository } from '../infrastructure/inventory.repository.ts';

type D = InstanceType<typeof ExactDecimal>;

export type InboundMovementType =
  'OPENING' | 'GOODS_RECEIPT' | 'TRANSFER_IN' | 'ADJUSTMENT_GAIN' | 'CUSTOMER_RETURN';
export type OutboundMovementType =
  'PURCHASE_RETURN' | 'TRANSFER_OUT' | 'ADJUSTMENT_LOSS' | 'EXPIRY_WRITE_OFF' | 'SALE_ISSUE';

export interface MovementSource {
  sourceType: string;
  sourceId: string;
  sourceLineId: string;
  documentNumber: string;
  businessDate: string;
  userId: string;
}

export interface ReceiveCommand extends MovementSource {
  warehouseId: string;
  variantId: string;
  lotId: string | null;
  movementType: InboundMovementType;
  /** Base units, > 0. */
  quantity: D;
  /** Capitalisable value at currency precision, >= 0. */
  value: D;
  allocationIndex?: number;
}

export interface IssueCommand extends MovementSource {
  warehouseId: string;
  variantId: string;
  movementType: OutboundMovementType;
  quantity: D;
  /** Explicit lot (string), the non-lot bucket (null) or FEFO across lots ('FEFO'). */
  lot: string | null | 'FEFO';
  /** For FEFO sales: skip expired/blocked lots as of this date. */
  sellableOn?: string;
  minorUnits: number;
  rounding: RoundingMode;
}

export interface IssueResult {
  value: D;
  allocations: { lotId: string | null; quantity: D; value: D }[];
}

const fixed = (v: D) => v.toFixed(6);

/**
 * The only writer of stock balances, valuation balances and stock movements (spec §9.1). Callers
 * pass their transaction; lock order is valuation row (warehouse, variant) -> stock rows by lot id.
 * Callers process lines in (warehouse, variant) order to keep the global lock order deterministic.
 */
@Injectable()
export class InventoryEngine {
  constructor(private readonly repository: InventoryRepository) {}

  /** Total perpetual inventory value (stock-to-GL reconciliation in the close checklist). */
  totalValue(db: Parameters<InventoryRepository['totalValue']>[0], orgId: string) {
    return this.repository.totalValue(db, orgId);
  }

  /** Historical perpetual value uses signed movements, never today's valuation balance. */
  totalValueAsOf(db: Parameters<InventoryRepository['totalValueAsOf']>[0], orgId: string, asOf: string) {
    return this.repository.totalValueAsOf(db, orgId, asOf);
  }

  ensureLot(
    tx: TransactionContext,
    orgId: string,
    values: {
      variantId: string;
      lotNumber: string;
      expiryDate: string | null;
      manufactureDate: string | null;
      receivedDate: string;
    },
  ) {
    return this.repository.ensureLot(tx, orgId, values).then((lot) => {
      if ((values.expiryDate ?? null) !== (lot.expiryDate ?? null)) {
        throw AppError.unprocessable(
          'LOT_EXPIRY_MISMATCH',
          `Lot ${values.lotNumber} already exists with expiry ${lot.expiryDate ?? 'none'}.`,
        );
      }
      return lot;
    });
  }

  private async assertChronological(
    tx: TransactionContext,
    orgId: string,
    warehouseId: string,
    variantId: string,
    businessDate: string,
  ) {
    const latest = await this.repository.latestMovementDate(tx, orgId, warehouseId, variantId);
    if (latest && businessDate < latest) {
      throw AppError.unprocessable(
        'BACKDATED_MOVEMENT',
        `Stock of this item already moved on ${latest}; earlier-dated movements would change its cost history.`,
      );
    }
  }

  async receive(tx: TransactionContext, orgId: string, cmd: ReceiveCommand) {
    if (cmd.quantity.lte(0))
      throw AppError.unprocessable('INVALID_QUANTITY', 'Quantity must be positive.');
    const valuation = await this.repository.lockValuation(
      tx,
      orgId,
      cmd.warehouseId,
      cmd.variantId,
    );
    await this.assertChronological(tx, orgId, cmd.warehouseId, cmd.variantId, cmd.businessDate);
    const stock = await this.repository.lockStock(
      tx,
      orgId,
      cmd.warehouseId,
      cmd.variantId,
      cmd.lotId,
    );
    const next = applyReceipt(
      { quantity: new ExactDecimal(valuation.quantity), value: new ExactDecimal(valuation.value) },
      cmd.quantity,
      cmd.value,
    );
    await this.repository.setValuation(tx, valuation.id, fixed(next.quantity), fixed(next.value));
    await this.repository.setStock(
      tx,
      stock.id,
      fixed(new ExactDecimal(stock.quantity).plus(cmd.quantity)),
    );
    return this.repository.insertMovement(tx, {
      orgId,
      warehouseId: cmd.warehouseId,
      variantId: cmd.variantId,
      lotId: cmd.lotId,
      movementType: cmd.movementType,
      quantity: fixed(cmd.quantity),
      value: fixed(cmd.value),
      unitCost: cmd.value
        .dividedBy(cmd.quantity)
        .toDecimalPlaces(6, ExactDecimal.ROUND_HALF_UP)
        .toFixed(6),
      businessDate: cmd.businessDate,
      sourceType: cmd.sourceType,
      sourceId: cmd.sourceId,
      sourceLineId: cmd.sourceLineId,
      allocationIndex: cmd.allocationIndex ?? 0,
      documentNumber: cmd.documentNumber,
      createdBy: cmd.userId,
    });
  }

  /** Removes stock at the pre-issue weighted average; never allows negative stock. */
  async issue(tx: TransactionContext, orgId: string, cmd: IssueCommand): Promise<IssueResult> {
    if (cmd.quantity.lte(0))
      throw AppError.unprocessable('INVALID_QUANTITY', 'Quantity must be positive.');
    const valuation = await this.repository.lockValuation(
      tx,
      orgId,
      cmd.warehouseId,
      cmd.variantId,
    );
    await this.assertChronological(tx, orgId, cmd.warehouseId, cmd.variantId, cmd.businessDate);
    const current = {
      quantity: new ExactDecimal(valuation.quantity),
      value: new ExactDecimal(valuation.value),
    };

    let parts: { stockId: string; lotId: string | null; available: D; quantity: D }[];
    try {
      if (cmd.lot === 'FEFO') {
        const rows = await this.repository.lockAllStock(tx, orgId, cmd.warehouseId, cmd.variantId);
        const allocations = allocateFefo(
          rows.map((r) => ({
            lotId: r.lotId,
            quantity: new ExactDecimal(r.quantity),
            expiryDate: r.expiryDate,
            receivedDate: r.receivedDate,
            status: r.lotStatus ?? 'ACTIVE',
          })),
          cmd.quantity,
          cmd.sellableOn,
        );
        parts = allocations.map((a) => {
          const row = rows.find((r) => r.lotId === a.lotId)!;
          return {
            stockId: row.id,
            lotId: a.lotId,
            available: new ExactDecimal(row.quantity),
            quantity: a.quantity,
          };
        });
      } else {
        const row = await this.repository.lockStock(
          tx,
          orgId,
          cmd.warehouseId,
          cmd.variantId,
          cmd.lot,
        );
        const available = new ExactDecimal(row.quantity);
        if (available.lt(cmd.quantity))
          throw new InventoryError(
            'INSUFFICIENT_STOCK',
            `Only ${available.toFixed()} available in that lot.`,
          );
        parts = [{ stockId: row.id, lotId: cmd.lot, available, quantity: cmd.quantity }];
      }
      const total = issueCost(current, cmd.quantity, cmd.minorUnits, cmd.rounding);
      const values = splitValue(
        total,
        parts.map((p) => p.quantity),
        cmd.minorUnits,
      );
      await this.repository.setValuation(
        tx,
        valuation.id,
        fixed(current.quantity.minus(cmd.quantity)),
        fixed(current.value.minus(total)),
      );
      const allocations: IssueResult['allocations'] = [];
      for (const [i, part] of parts.entries()) {
        const value = values[i] as D;
        await this.repository.setStock(
          tx,
          part.stockId,
          fixed(part.available.minus(part.quantity)),
        );
        await this.repository.insertMovement(tx, {
          orgId,
          warehouseId: cmd.warehouseId,
          variantId: cmd.variantId,
          lotId: part.lotId,
          movementType: cmd.movementType,
          quantity: fixed(part.quantity.negated()),
          value: fixed(value.negated()),
          unitCost: value
            .dividedBy(part.quantity)
            .toDecimalPlaces(6, ExactDecimal.ROUND_HALF_UP)
            .toFixed(6),
          businessDate: cmd.businessDate,
          sourceType: cmd.sourceType,
          sourceId: cmd.sourceId,
          sourceLineId: cmd.sourceLineId,
          allocationIndex: i,
          documentNumber: cmd.documentNumber,
          createdBy: cmd.userId,
        });
        allocations.push({ lotId: part.lotId, quantity: part.quantity, value });
      }
      return { value: total, allocations };
    } catch (error) {
      if (error instanceof InventoryError) throw AppError.unprocessable(error.code, error.message);
      throw error;
    }
  }

  /** Read-only sellable quantity (quotes / display only; checkout re-validates under lock). */
  sellable(
    db: Parameters<InventoryRepository['sellable']>[0],
    orgId: string,
    warehouseId: string,
    variantIds: string[],
    date: string,
  ) {
    return this.repository.sellable(db, orgId, warehouseId, variantIds, date);
  }

  async findLotId(
    tx: TransactionContext,
    orgId: string,
    variantId: string,
    lotNumber: string,
  ): Promise<string | null> {
    return (await this.repository.findLot(tx, orgId, variantId, lotNumber.trim()))?.id ?? null;
  }

  /** Standalone returns lack original cost snapshots. Use current average, or the latest
   * movement cost if the warehouse has sold out. If neither exists, accept the return
   * at zero inventory value; never guess cost from retail price. */
  async unlinkedReturnCost(tx: TransactionContext, orgId: string, warehouseId: string, variantId: string): Promise<D> {
    const v = await this.repository.lockValuation(tx, orgId, warehouseId, variantId);
    const qty = new ExactDecimal(v.quantity);
    if (qty.gt(0)) return new ExactDecimal(v.value).div(qty);
    const last = await this.repository.lastMovementCost(tx, orgId, warehouseId, variantId);
    return new ExactDecimal(last ?? 0);
  }

  /** Current valuation (locked) for gains priced at the average cost. */
  async averageCost(
    tx: TransactionContext,
    orgId: string,
    warehouseId: string,
    variantId: string,
  ): Promise<D> {
    const v = await this.repository.lockValuation(tx, orgId, warehouseId, variantId);
    const q = new ExactDecimal(v.quantity);
    return q.gt(0) ? new ExactDecimal(v.value).dividedBy(q) : new ExactDecimal(0);
  }
}
