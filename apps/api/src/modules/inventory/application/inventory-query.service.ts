import { Injectable } from '@nestjs/common';
import type {
  ExpiringLotList,
  InventoryItemList,
  ItemLot,
  ListExpiringLotsParams,
  ListInventoryItemsParams,
  ListStockMovementsParams,
  StockMovementList,
} from '@erp/contracts';
import { averageCost, ExactDecimal } from '@erp/domain';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import { pageRequest } from '../../../core/http/pagination.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import {
  businessToday,
  TenantSettingsService,
} from '../../../core/tenancy/tenant-settings.service.ts';
import { InventoryRepository } from '../infrastructure/inventory.repository.ts';
import { moneyText, qtyText } from './inventory-context.ts';

@Injectable()
export class InventoryQueryService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly inventory: InventoryRepository,
    private readonly tenant: TenantSettingsService,
  ) {}

  items(auth: OrgAuthContext, query: ListInventoryItemsParams): Promise<InventoryItemList> {
    return this.uow.run(
      async (tx) => {
        const page = pageRequest(query);
        const { rows, total } = await this.inventory.listItems(
          tx,
          auth.organizationId,
          { ...query, branchId: auth.branchId },
          page,
        );
        const byItem = new Map<string, ItemLot[]>();
        for (const lot of await this.inventory.lotsFor(tx, auth.organizationId, rows)) {
          const key = lot.warehouseId + '/' + lot.variantId;
          const list = byItem.get(key) ?? [];
          list.push({
            lotId: lot.lotId,
            lotNumber: lot.lotNumber,
            expiryDate: lot.expiryDate,
            status: lot.status as ItemLot['status'],
            quantity: qtyText(lot.quantity),
          });
          byItem.set(key, list);
        }
        const costs = auth.permissions.has('inventory.cost.read');
        const settings = await this.tenant.get(tx, auth.organizationId);
        return {
          ...page,
          total,
          items: rows.map((row) => ({
            ...row,
            quantity: qtyText(row.quantity),
            value: costs ? moneyText(row.value, settings.currencyMinorUnits) : null,
            averageCost: costs
              ? averageCost({
                  quantity: new ExactDecimal(row.quantity),
                  value: new ExactDecimal(row.value),
                }).toFixed()
              : null,
            lots: byItem.get(row.warehouseId + '/' + row.variantId) ?? [],
          })),
        };
      },
      { isolationLevel: 'repeatable read' },
    );
  }

  async movements(
    auth: OrgAuthContext,
    query: ListStockMovementsParams,
  ): Promise<StockMovementList> {
    if (query.fromDate && query.toDate && query.fromDate > query.toDate)
      throw AppError.unprocessable(
        'INVALID_DATE_RANGE',
        'The start date must be on or before the end date.',
      );
    const page = pageRequest(query);
    const { rows, total } = await this.inventory.listMovements(
      this.uow.db,
      auth.organizationId,
      { ...query, branchId: auth.branchId },
      page,
    );
    const costs = auth.permissions.has('inventory.cost.read');
    const settings = await this.tenant.get(this.uow.db, auth.organizationId);
    return {
      ...page,
      total,
      items: rows.map(({ movement: m, sku, productName, warehouseCode, lotNumber }) => ({
        id: m.id,
        businessDate: m.businessDate,
        movementType: m.movementType as StockMovementList['items'][number]['movementType'],
        warehouseId: m.warehouseId,
        warehouseCode,
        variantId: m.variantId,
        sku,
        productName,
        lotNumber,
        quantity: qtyText(m.quantity),
        value: costs ? moneyText(m.value, settings.currencyMinorUnits) : null,
        unitCost: costs ? qtyText(m.unitCost) : null,
        documentNumber: m.documentNumber,
        sourceType: m.sourceType,
        sourceId: m.sourceId,
        createdAt: m.createdAt.toISOString(),
      })),
    };
  }

  async expiring(auth: OrgAuthContext, query: ListExpiringLotsParams): Promise<ExpiringLotList> {
    let before = query.expiringBefore;
    if (!before) {
      const settings = await this.tenant.get(this.uow.db, auth.organizationId);
      const end = new Date(businessToday(settings.timezone) + 'T00:00:00Z');
      end.setUTCDate(end.getUTCDate() + 30);
      before = end.toISOString().slice(0, 10);
    }
    const lots = await this.inventory.expiringLots(
      this.uow.db,
      auth.organizationId,
      before,
      query.warehouseId,
      auth.branchId,
    );
    return {
      items: lots.map((row) => ({
        ...row,
        expiryDate: row.expiryDate!,
        status: row.status as ItemLot['status'],
        quantity: qtyText(row.quantity),
      })),
    };
  }
}
